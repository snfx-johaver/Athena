'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createRequire } = require('node:module');
const { configuration, lanes, supervise } = require('../apps/operator/runtime');
const { hoststat, imageReport, run } = require('../apps/operator/telemetry');
const { run: runUpdateHelper } = require('../apps/operator/update-helper');
const { serve } = require('../apps/media-worker/runner');
const { waitForWorkerStartup } = require('../lib/mediaProcessing');

async function main() {
  let checks = 0;
  const check = async (name, action) => { await action(); console.log('  ok ' + name); checks++; };
  const config = { schemaVersion: 1, capabilities: {} };
  await check('only explicitly selected lanes start and stop independently', async () => {
    assert.deepEqual(lanes(config, 'private.json'), []);
    assert.throws(() => configuration({ ...config, capabilities: { executor: true } }), /Invalid/);
    assert.throws(() => configuration({ ...config, capabilities: { media: true } }), /Media/);
    const root = path.resolve('private-instance');
    const selected = { ...config, capabilities: { updates: true, events: true, kometa: true, media: true },
      updates: { hostConfig: path.join(root, 'host.json') },
      kometa: { state: path.join(root, 'kometa'), container: 'athena-test-kometa-1', libraries: 'Movies' },
      media: { config: path.join(root, 'worker.json'), token: 'a'.repeat(64) } };
    const calls = [];
    const controller = supervise(selected, 'private.json', { launch: (program, args, options) => {
      const child = new EventEmitter();
      child.kill = signal => { calls.push(signal); setImmediate(() => child.emit('close', 0)); };
      calls.push({ program, args, options });
      return child;
    } });
    assert.equal(controller.children.size, 4);
    const media = calls.find(value => value.args?.[0].endsWith(path.join('media-worker', 'runner.js')));
    assert.equal(media.options.env.MEDIA_REQUIRE_ENABLE, 'true');
    assert(calls.every(value => value.options.shell === false));
    await controller.stop();
    assert.equal(controller.children.size, 0);
    assert.equal(calls.filter(value => value === 'SIGTERM').length, 4);
    await controller.stop();
  });
  await check('targeted image source copies include the real host updater transitive imports', async () => {
    const root = path.resolve(__dirname, '..'), image = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-operator-image-'));
    try {
      const inputs = [
        'package.json', 'lib/updateSpool.js', 'lib/platformRelease.js', 'lib/platformReleaseArchive.js', 'lib/kometaLog.js',
        'scripts/athena-host.js', 'scripts/athena-existing-driver.js', 'scripts/app-deployment-readiness.cjs',
        'scripts/openclaw-native-cli.cjs', 'scripts/openclaw-native-cli-runner.cjs',
        'integrations/openclaw/guidance-sync.cjs', 'integrations/openclaw/configure-model-efficiency.cjs',
        'apps/operator/runtime.js', 'apps/operator/updates.js', 'apps/operator/update-helper.js',
        'apps/operator/telemetry.js', 'apps/operator/provisioning.js',
      ];
      for (const input of inputs) {
        const target = path.join(image, input);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(path.join(root, input), target);
      }
      const entry = path.join(image, 'apps/operator/updates.js');
      const requireImage = createRequire(entry);
      assert.equal(typeof requireImage(entry).run, 'function');
      assert.equal(typeof requireImage(path.join(image, 'scripts/athena-existing-driver.js')).createExistingDriver, 'function');
      assert.equal(typeof requireImage(path.join(image, 'scripts/openclaw-native-cli.cjs')).mainCached, 'function');
      assert.equal(typeof requireImage(path.join(image, 'apps/operator/telemetry.js')).run, 'function');
      assert.equal(typeof requireImage(path.join(image, 'lib/platformReleaseArchive.js')).prepareReleaseImage, 'function');
      const existing = requireImage(path.join(image, 'scripts/athena-existing-driver.js'));
      const compose = 'services:\n  native:\n    image: upstream:qualified\n    privileged: false\n';
      assert.throws(() => existing.composeInvariant(compose, ['native']), /Invalid reviewed Compose/,
        'An operator image without its parser must not pass review validation');
      await fs.cp(path.dirname(require.resolve('yaml/package.json')), path.join(image, 'node_modules', 'yaml'), { recursive: true });
      assert.deepEqual(existing.composeInvariant(compose, ['native']), {
        services: { native: { image: '<independently-owned-image>', privileged: false } },
      });
      await check('update helper drains exited ticks, forwards cancellation and preserves failure exits without listener leaks', async () => {
        for (const [code, signal, expected] of [[0, null, 0], [7, null, 7], [null, 'SIGTERM', 143]]) {
          const signals = new EventEmitter(), child = new EventEmitter();
          let settled = false;
          child.kill = () => assert.fail('An exited tick must not be signalled');
          const promise = runUpdateHelper(['executor.js', 'tick', 'private.json'], {
            signals, dwellMs: 20, launch: (program, args, options) => {
              assert.equal(program, process.execPath);
              assert.deepEqual(args, ['executor.js', 'tick', 'private.json']);
              assert.equal(options.shell, false);
              return child;
            },
          }).then(result => { settled = true; return result; });
          child.emit('close', code, signal);
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(settled, false, 'Auto-removal must wait for log collection after tick exit');
          assert.equal(await promise, expected);
          assert.equal(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM'), 0);
        }
        for (const signal of ['SIGINT', 'SIGTERM']) {
          for (const draining of [false, true]) {
            const signals = new EventEmitter(), child = new EventEmitter(), kills = [];
            child.kill = received => { kills.push(received); child.emit('close', null, received); return true; };
            const promise = runUpdateHelper(['executor.js'], { signals, dwellMs: 60000, launch: () => child });
            if (draining) child.emit('close', 7, null);
            signals.emit(signal);
            assert.equal(await promise, draining ? 7 : signal === 'SIGINT' ? 130 : 143);
            assert.deepEqual(kills, draining ? [] : [signal]);
            assert.equal(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM'), 0);
          }
        }
        const signals = new EventEmitter(), child = new EventEmitter();
        const promise = runUpdateHelper(['executor.js'], { signals, dwellMs: 0, launch: () => child });
        child.emit('error', new Error('planted spawn failure'));
        child.emit('close', 0);
        assert.equal(await promise, 1, 'A later close must not hide a launch failure');
        assert.equal(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM'), 0);
      });
      assert.throws(() => existing.composeInvariant(compose + '  native: {image: duplicate}\n', ['native']),
        /Invalid reviewed Compose/);
      const recipe = await fs.readFile(path.join(root, 'apps/operator/Dockerfile'), 'utf8');
      assert.match(recipe, /FROM node:24\.22\.1-bookworm-slim/);
      assert.match(recipe, /cli-plugins/);
      assert.doesNotMatch(recipe, /^COPY \. /m);
      assert.match(recipe, /COPY apps\/operator\/package\*\.json \/tmp\/athena-operator-dependencies\//);
      assert.match(recipe, /npm ci --prefix \/tmp\/athena-operator-dependencies --omit=dev --ignore-scripts/);
      assert.match(recipe, /mv \/tmp\/athena-operator-dependencies\/node_modules \.\/node_modules/);
    } finally { await fs.rm(image, { recursive: true, force: true }); }
  });
  const memory = 'MemTotal: 1000 kB\nMemAvailable: 400 kB\nSwapTotal: 200 kB\nSwapFree: 50 kB\n';
  await check('host measurements and Docker events preserve actual legacy resource output', async () => {
    assert.equal(hoststat(memory).memoryUsedBytes, 600 * 1024);
    assert.throws(() => hoststat('MemTotal: 0 kB'), /missing/);
    assert.throws(() => hoststat(memory.replace('400', '2000')), /Inconsistent/);
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => setImmediate(() => {
      child.stdout.end(); child.stderr.end(); child.emit('close', 0);
    });
    const lines = [], errors = [];
    const controller = await run({ ...config, capabilities: { events: true, hoststats: true },
      telemetry: { meminfo: path.resolve('meminfo'), host: 'test-host' } }, {
      launch: (program, args) => {
        assert.equal(program, 'docker'); assert(args.includes('event=oom')); return child;
      }, read: async () => memory, emit: line => lines.push(line), error: (...args) => errors.push(args),
    });
    child.stdout.write(JSON.stringify({ Action: 'oom', Actor: { Attributes: { name: 'athena-test-app-1' } } }) + '\n');
    child.stdout.write('{"Action":"die"}\n');
    await new Promise(resolve => setImmediate(resolve));
    assert(lines.some(line => /^HOSTSTAT mem_pct=60 swap_pct=75 host=test-host timestamp=/.test(line)));
    assert(lines.some(line => /^EVENT oom container=athena-test-app-1 exit=0 host=test-host timestamp=/.test(line)));
    assert.equal(errors.length, 1);
    await controller.stop();
  });
  await check('image reporting compares manifest-list digests and never executes updates', async () => {
    const digest = 'sha256:' + 'b'.repeat(64), calls = [];
    const command = async (program, args) => {
      calls.push(args); assert.equal(program, 'docker');
      if (args[0] === 'inspect') return { stdout: JSON.stringify({ Config: { Image: 'example.invalid/product:1' }, Image: 'sha256:' + 'a'.repeat(64) }) };
      if (args[0] === 'image') return { stdout: JSON.stringify(['example.invalid/product@' + digest]) };
      assert.deepEqual(args.slice(-2), ['--format', '{{.Manifest.Digest}}']);
      return { stdout: digest + '\n' };
    };
    assert.equal((await imageReport('athena-test-app-1', command)).status, 'current');
    assert(calls.every(args => !args.includes('pull') && !args.includes('up')));
    await assert.rejects(imageReport('athena-test-app-1', async (...args) => {
      if (args[1][0] === 'buildx') return { stdout: '' };
      return command(...args);
    }), /digest unavailable/);
    const report = await imageReport('athena-test-app-1', async (...args) => {
      if (args[1][0] === 'image') return { stdout: '[]' };
      return command(...args);
    });
    assert.equal(report.status, 'local');
  });
  await check('a blocked registry read does not block events or cancellation', async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => setImmediate(() => { child.stdout.end(); child.stderr.end(); child.emit('close', 0); });
    const lines = [];
    let started;
    const waiting = new Promise(resolve => { started = resolve; });
    const controller = await run({ ...config, capabilities: { events: true, imageReports: true },
      telemetry: { containers: ['athena-test-app-1'] } }, {
      launch: () => child, emit: line => lines.push(line), imageFirstDelayMs: 0,
      command: (_program, _args, options) => new Promise((_resolve, reject) => {
        started();
        options.signal.addEventListener('abort', () => reject(new Error('Registry read canceled')), { once: true });
      }),
    });
    await waiting;
    child.stdout.write(JSON.stringify({ Action: 'die', Actor: { Attributes: { name: 'athena-test-app-1', exitCode: '1' } } }) + '\n');
    assert(lines.some(line => line.startsWith('EVENT die ')));
    await controller.stop();
    assert(lines.some(line => line.startsWith('IMAGESTAT ') && JSON.parse(line.slice(10)).status === 'unknown'));
  });
  await check('private lifecycle endpoint fails closed, preserves reads and blocks acceptance', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-operator-'));
    const previous = process.env.MEDIA_REQUIRE_ENABLE;
    let server;
    try {
      const library = path.join(root, 'library'), models = path.join(root, 'models');
      await fs.mkdir(library); await fs.mkdir(models);
      const file = path.join(root, 'worker.json');
      await fs.writeFile(file, JSON.stringify({ image: 'sha256:' + 'a'.repeat(64), profile: 'cpu',
        roots: [{ provider: '/movies', local: library, host: '/host/movies' }],
        state: path.join(root, 'state'), scratch: path.join(root, 'scratch'), hostScratch: '/host/scratch',
        models, hostModels: '/host/models' }));
      process.env.MEDIA_REQUIRE_ENABLE = 'true';
      const token = 'b'.repeat(64);
      server = await serve(file, token, { host: '127.0.0.1', port: 0 });
      const origin = 'http://127.0.0.1:' + server.address().port;
      const request = (route, body) => fetch(origin + route, {
        method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token,
          'x-media-owner': 'c'.repeat(64), 'x-media-confirm': 'true', 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      await waitForWorkerStartup({ mediaWorkerUrl: origin, mediaWorkerToken: token }, 'c'.repeat(64), { timeoutMs: 1000 });
      assert.equal((await request('/jobs')).status, 200);
      assert.equal((await request('/jobs', { confirm: true })).status, 409, 'readiness must not enable the worker');
      assert.equal((await request('/jobs/' + 'd'.repeat(32) + '/accept', {})).status, 409);
      assert.equal((await request('/lifecycle', { enabled: true, command: 'anything' })).status, 400);
      assert.deepEqual(await (await request('/lifecycle', { enabled: true })).json(), { enabled: true });
      assert.deepEqual(await (await request('/lifecycle', { enabled: false })).json(), { enabled: false });
      assert.equal((await request('/jobs')).status, 200);
      assert.equal((await request('/batches/action', { action: 'resume', confirm: true })).status, 409);
    } finally {
      if (server) await server.operatorStop();
      if (previous === undefined) delete process.env.MEDIA_REQUIRE_ENABLE;
      else process.env.MEDIA_REQUIRE_ENABLE = previous;
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  console.log(`Operator runtime: ${checks} checks passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
