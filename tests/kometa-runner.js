'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const { createRequire } = require('module');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');
const vm = require('vm');
const log = require('../lib/kometaLog');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const runnerPath = path.join(root, 'apps', 'kometa-runner', 'runner.js');
const runnerSource = fs.readFileSync(runnerPath, 'utf8');
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
let passed = 0;
function compileRemote(source) {
  if (!process.argv.includes('--integration')) return;
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-c', 'import sys;compile(sys.argv[1], "<remote-kometa>", "exec")', source], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
}

async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  \u2713 ${name}`);
}

async function run({ stdout = '', stderr = '', exitCode = 0, canceled = false,
  timedOut = false, chunks = null, spawnError = false, remoteControl = false, remoteStopError = false } = {}) {
  const state = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-runner-'));
  try {
    const filePath = path.join(state, 'test.json');
    await fs.promises.writeFile(filePath, JSON.stringify({
      id: 'test', kind: 'collections', status: 'queued',
    }));
    let timeout;
    let cancelTimer;
    let harnessError;
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    const context = {
      require: (name) => {
        if (name === '../../lib/kometaLog') return log;
        if (name !== 'child_process') return require(name);
        return { execFile: (command, args, options, callback) => {
          assert.equal(command, 'docker');
          assert.deepEqual(args.slice(0, 4), ['exec', 'kometa', 'python3', '-c']);
          assert.match(args[4], /os\.killpg/);
          compileRemote(args[4]);
          assert.equal(args[5], 'test');
          assert.equal(options.timeout, 15000);
          callback(remoteStopError ? new Error('Planted remote stop failure') : null);
        }, spawn: (command, args, options) => {
          assert.strictEqual(command, 'docker');
          assert.strictEqual(options.shell, false);
          assert.ok(args.includes('--collections-only'));
          if (remoteControl) compileRemote(args[4]);
          setImmediate(async () => {
            try {
              if (canceled) {
                await fs.promises.writeFile(path.join(state, 'test.cancel'), '');
                await cancelTimer();
              }
              if (timedOut) timeout();
              if (spawnError) child.emit('error', new Error('docker not found'));
              for (const chunk of chunks || [stdout]) child.stdout.write(chunk);
              child.stderr.write(stderr);
              child.stdout.end();
              child.stderr.end();
              // Docker's close event follows both output streams closing.
              setImmediate(() => child.emit('close', exitCode));
            } catch (error) {
              harnessError = error;
              child.emit('error', error);
              child.stdout.end();
              child.stderr.end();
              child.emit('close', null);
            }
          });
          return child;
        } };
      },
      module: { exports: {} },
      process: { env: { KOMETA_JOB_DIR: state, KOMETA_REMOTE_CONTROL: String(remoteControl) }, pid: process.pid },
      Buffer,
      console,
      setTimeout: (fn) => { timeout = fn; return 1; },
      setInterval: (fn) => { cancelTimer = fn; return 2; },
      clearTimeout: () => {},
      clearInterval: () => {},
    };
    vm.runInNewContext(runnerSource, context, { filename: runnerPath });
    await context.module.exports.execute(filePath);
    if (harnessError) throw harnessError;
    return {
      job: JSON.parse(await fs.promises.readFile(filePath, 'utf8')),
      output: await fs.promises.readFile(path.join(state, 'test.log'), 'utf8'),
    };
  } finally {
    await fs.promises.rm(state, { recursive: true, force: true });
  }
}

async function main() {
  console.log('\nkometa runner status decisions\n' + '\u2500'.repeat(52));

  await check('real finished-with-errors excerpts fail despite Docker exit 0', async () => {
    for (const [name, errors] of [
      ['kometa-fullrun-excerpt.log', 3],
      ['kometa-meta-excerpt.log', 2],
    ]) {
      const stdout = fixture(name);
      assert.doesNotMatch(stdout, /Critical Summary|Config Error/);
      const stats = log.analyze(stdout.split(/\r?\n/)).stats;
      assert.strictEqual(stats.status, 'Finished (errors)');
      assert.strictEqual(stats.errors, errors);
      const { job, output } = await run({ stdout });
      assert.strictEqual(job.status, 'failed', name);
      assert.strictEqual(job.exitCode, 0);
      assert.match(output, /run failed at .* \(exit 0\)/);
      assert.ok(job.finishedAt);
    }
  });

  await check('warning-only summary succeeds without mistaking Plex Error text for ERROR', async () => {
    const stdout = fixture('kometa-summary-synthetic.log');
    assert.doesNotMatch(stdout, /Critical Summary|Config Error/);
    assert.strictEqual(log.analyze(stdout.split(/\r?\n/)).stats.status, 'Finished');
    assert.match(stdout, /\[WARNING\].*Plex Error/);
    const { job } = await run({ stdout });
    assert.strictEqual(job.status, 'succeeded');
    assert.strictEqual(job.exitCode, 0);
  });

  await check('CRITICAL before a finish banner, split chunks and unterminated stderr fail', async () => {
    const critical = '[2026-10-09 00:00:00,000] [config.py:1] [CRITICAL] | Invalid configuration |';
    assert.strictEqual(log.analyze([critical]).stats.errors, 1);
    assert.strictEqual((await run({ stdout: critical })).job.status, 'failed');
    const error = Buffer.from('[ERROR] | Collection failed: \u00e9 |');
    const split = error.indexOf(Buffer.from('\u00e9')) + 1;
    assert.strictEqual((await run({
      chunks: [error.subarray(0, 3), error.subarray(3, split), error.subarray(split)],
    })).job.status, 'failed');
    assert.strictEqual((await run({
      stdout: '[INFO] | Finished Libraries Run |\n', stderr: '[ERROR] | Collection failed |',
    })).job.status, 'failed');
  });

  await check('classification continues after persisted output reaches its size cap', async () => {
    const { job, output } = await run({
      chunks: ['[INFO] | filler |\n'.repeat(330000), '[ERROR] | Late collection error |\n'],
    });
    assert.strictEqual(job.status, 'failed');
    assert.strictEqual(job.exitCode, 0);
    assert.match(output, /Runner log limit reached/);
    assert.doesNotMatch(output, /Late collection error/);
    assert.ok(Buffer.byteLength(output) <= 5 * 1024 * 1024);
  });

  await check('nonzero and null exits fail while preserving the raw exit code', async () => {
    for (const exitCode of [1, null]) {
      const { job } = await run({ stdout: fixture('kometa-summary-synthetic.log'), exitCode });
      assert.strictEqual(job.status, 'failed');
      assert.strictEqual(job.exitCode, exitCode);
    }
    const { job, output } = await run({ spawnError: true, exitCode: null });
    assert.strictEqual(job.status, 'failed');
    assert.match(output, /Runner execution error: docker not found/);
  });

  await check('cancellation and timeout take precedence over log errors and exit 0', async () => {
    for (const [canceled, timedOut, status] of [
      [true, false, 'canceled'], [false, true, 'timed_out'], [true, true, 'canceled'],
    ]) {
      const { job } = await run({ stdout: fixture('kometa-meta-excerpt.log'), canceled, timedOut });
      assert.strictEqual(job.status, status);
      assert.strictEqual(job.exitCode, 0);
    }
  });

  await check('operator cancellation terminates the remote process group and never reports an unconfirmed stop as canceled', async () => {
    assert.equal((await run({ remoteControl: true, canceled: true })).job.status, 'canceled');
    const result = await run({ remoteControl: true, canceled: true, remoteStopError: true });
    assert.equal(result.job.status, 'interrupted');
    assert.match(result.output, /Remote Kometa stop unconfirmed/);
  });

  await check('Compose supplies the shared authoritative parser with targeted image copies', async () => {
    const yaml = require('yaml');
    const compose = yaml.parse(fs.readFileSync(path.join(root, 'docker-compose.legacy.yml'), 'utf8'));
    const build = compose.services['kometa-runner'].build;
    assert.strictEqual(build.context, '.');
    assert.strictEqual(build.dockerfile, 'apps/kometa-runner/Dockerfile');
    const dockerfile = fs.readFileSync(path.join(root, build.dockerfile), 'utf8');
    assert.match(dockerfile, /^WORKDIR \/app\/apps\/kometa-runner$/m);
    assert.match(dockerfile, /^COPY apps\/kometa-runner\/runner\.js \.\/$/m);
    assert.match(dockerfile, /^COPY lib\/kometaLog\.js \/app\/lib\/kometaLog\.js$/m);
    assert.doesNotMatch(dockerfile, /^COPY \. /m);
    assert.match(runnerSource, /require\('\.\.\/\.\.\/lib\/kometaLog'\)/);
    const image = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-runner-image-'));
    try {
      const entry = path.join(image, 'app', 'apps', 'kometa-runner', 'runner.js');
      await fs.promises.mkdir(path.dirname(entry), { recursive: true });
      await fs.promises.mkdir(path.join(image, 'app', 'lib'));
      await fs.promises.copyFile(runnerPath, entry);
      await fs.promises.copyFile(
        path.join(root, 'lib', 'kometaLog.js'), path.join(image, 'app', 'lib', 'kometaLog.js')
      );
      assert.strictEqual(typeof createRequire(entry)(entry).execute, 'function');
    } finally {
      await fs.promises.rm(image, { recursive: true, force: true });
    }
  });

  console.log(`\n${passed} passed, 0 failed`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
