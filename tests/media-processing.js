'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const processing = require('../lib/mediaProcessing');
const { createWorker, configuration, hash, bind } = require('../apps/media-worker/runner');
const view = require('../public/js/media-processing');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-media-worker-'));
  let checks = 0;
  const check = async (label, run) => { await run(); checks++; console.log('  ok ' + label); };
  try {
    const library = path.join(root, 'library'), state = path.join(root, 'state'), scratch = path.join(root, 'scratch');
    await fs.mkdir(library); await fs.mkdir(scratch);
    const source = path.join(library, 'Title, with comma.mkv');
    await fs.writeFile(source, 'original fixture bytes');
    const owner = 'a'.repeat(64);
    const config = { image: 'sha256:' + 'b'.repeat(64), profile: 'cpu',
      roots: [{ provider: '/movies', local: library, host: '/host/movies' }],
      state, scratch, hostScratch: '/host/scratch', models: path.join(root, 'models'), hostModels: '/host/models' };
    await fs.mkdir(config.models);
    const calls = [];
    let launchCount = 0, keepRunning = false, runningChild;
    const command = async (file, args) => {
      calls.push({ file, args });
      if (file === 'nvidia-smi') return { stdout: '1000, 0\n' };
      if (file === 'python3') {
        const value = JSON.parse(args[1]);
        assert(!(await fs.readdir(value.directory)).some(name => /\.athena-[a-f0-9]{32}\.tmp$/.test(name)),
          'Acceptance must not stage library files before its directory-pinned helper');
        const backup = path.join(value.directory, value.backup);
        await fs.mkdir(backup);
        await fs.copyFile(value.output, path.join(backup, 'output'), require('node:fs').constants.COPYFILE_EXCL);
        if (value.targetSha256) await fs.rename(path.join(value.directory, value.target), path.join(backup, 'original'));
        await fs.link(path.join(backup, 'output'), path.join(value.directory, value.target));
        await fs.unlink(path.join(backup, 'output'));
        return { stdout: '{"applied":true}' };
      }
      if (args[0] === 'create') {
        assert(args.includes('none') && args.includes('--read-only'));
        assert(args.includes('6g') && args.includes('--cpus'));
        assert(!args.includes('--gpus'), 'CPU jobs never receive a GPU');
        assert.equal(args.at(-4), config.image);
      }
      if (args[0] === 'rm' && runningChild) {
        runningChild.emit('close', 143); runningChild = null;
      }
      return { stdout: '' };
    };
    const launch = (_command, args, options) => {
      launchCount++;
      assert.equal(options.shell, false);
      assert.deepEqual(args.slice(0, 2), ['start', '--attach']);
      const id = args.at(-1).slice('athena-media-'.length);
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      runningChild = child;
      if (!keepRunning) setImmediate(async () => {
        try {
          const output = path.join(scratch, id, 'output.mkv');
          await fs.writeFile(output, 'reviewed smaller fixture');
          const receipt = { output: 'output.mkv', sourceSha256: await hash(source), outputSha256: await hash(output),
            sourceBytes: (await fs.stat(source)).size, outputBytes: (await fs.stat(output)).size, metrics: {} };
          await fs.writeFile(path.join(scratch, id, 'result.json'), JSON.stringify(receipt));
          child.stdout.end('{"phase":"review","percent":100}\n');
          child.stderr.end(); child.emit('close', 0);
        } catch (error) { child.emit('error', error); }
      });
      return child;
    };
    const memoryAvailable = async () => 16 * 1024 ** 3;
    const worker = createWorker(config, { command, launch, memoryAvailable });
    const wait = async (id, status) => {
      for (let count = 0; count < 200; count++) {
        const job = await worker.read(id);
        if (job.status === status) return job;
        if (job.status === 'failed') throw Error(job.message);
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw Error('Fixture job did not reach ' + status);
    };
    await check('idle startup loads no model, scans no media and makes no GPU/Docker requests', async () => {
      await worker.init();
      assert.equal(calls.length, 0);
      assert.equal(launchCount, 0);
      assert.deepEqual(await worker.list(owner), []);
      assert.throws(() => configuration({ ...config, scratch: library }), /isolated/);
      assert.throws(() => configuration({ ...config, image: 'unreviewed:latest' }), /configuration/);
    });
    await check('provider paths stay inside configured roots and comma-containing bind paths are quoted rather than interpreted as flags', async () => {
      assert.equal((await worker.resolveSource('/movies/Title, with comma.mkv')).local, source);
      for (const value of ['/etc/passwd', '/movies/../outside', '/movies//Title', '/movies/x\nbad']) {
        await assert.rejects(worker.resolveSource(value));
      }
      assert.equal(bind('/host/a,b".mkv', '/input/source', true),
        'type=bind,"src=/host/a,b"".mkv",dst=/input/source,readonly');
    });
    const input = { source: '/movies/Title, with comma.mkv', title: 'Fixture', operation: 'transcode',
      language: 'nl', confirm: true };
    let job;
    await check('one explicit processing job preserves source and yields held hash-verified review output; no queued automatic follow-up', async () => {
      await assert.rejects(worker.start({ ...input, confirm: false }, owner));
      job = await worker.start(input, owner);
      await assert.rejects(worker.start(input, owner), /already active/);
      const held = await wait(job.id, 'review');
      assert.equal(await fs.readFile(source, 'utf8'), 'original fixture bytes');
      assert.equal(held.result.sourceSha256, await hash(source));
      assert(calls.some(call => call.file === 'docker' && call.args[0] === 'rm'
        && call.args.at(-1) === 'athena-media-' + job.id));
      assert.equal(launchCount, 1);
      const projected = (await worker.list(owner))[0];
      assert(!JSON.stringify(projected).includes(root));
      assert.equal(projected.status, 'review');
    });
    await check('acceptance requires the reviewed output hash, retains original backup and never accepts a changed original', async () => {
      const held = await worker.read(job.id);
      await assert.rejects(worker.review(job.id, 'accept', 'a'.repeat(64), owner), /receipt changed/);
      await fs.writeFile(source, 'externally changed');
      await assert.rejects(worker.review(job.id, 'accept', held.result.outputSha256, owner), /Original changed/);
      await fs.writeFile(source, 'original fixture bytes');
      const receipt = await worker.review(job.id, 'accept', held.result.outputSha256, owner);
      assert.equal(receipt.status, 'accepted');
      assert.equal(await fs.readFile(source, 'utf8'), 'reviewed smaller fixture');
      assert.equal(await fs.readFile(path.join(source + '.athena-' + job.id + '.original', 'original'), 'utf8'), 'original fixture bytes');
      await assert.rejects(worker.review(job.id, 'accept', held.result.outputSha256, owner), /receipt changed/);
      await assert.rejects(worker.preview(job.id, 'c'.repeat(64)), { status: 409 });
      assert.equal((await worker.list('c'.repeat(64)))[0].id, job.id);
      await assert.rejects(worker.preview(job.id, ''), { status: 403 });
    });
    await check('decline removes only that private output and leaves the original unchanged', async () => {
      const next = await worker.start(input, owner);
      const held = await wait(next.id, 'review');
      const before = await hash(source);
      await worker.review(next.id, 'decline', held.result.outputSha256, owner);
      assert.equal(await hash(source), before);
      await assert.rejects(fs.stat(path.join(scratch, next.id)), { code: 'ENOENT' });
      assert.equal((await worker.read(next.id)).status, 'declined');
    });
    await check('low GPU headroom refuses before starting a processor; no model is evicted or native service altered', async () => {
      const gpu = createWorker({ ...config, profile: 'nvenc-1080-sdr' }, { command, launch, memoryAvailable });
      const before = launchCount;
      await assert.rejects(gpu.start(input, owner), /1280 MiB/);
      assert.equal(launchCount, before);
      assert(!calls.some(call => call.args.includes('ollama') || call.args.includes('restart')));
      const lowMemory = createWorker(config, { command, launch, memoryAvailable: async () => 1024 ** 3 });
      await assert.rejects(lowMemory.start(input, owner), /8 GiB/);
      assert.equal(launchCount, before);
    });
    await check('resource reserves are observed during input snapshotting, before any processor can start', async () => {
      const previous = global.setInterval;
      let observed = 0, memoryReads = 0;
      const guarded = createWorker({ ...config, state: path.join(root, 'snapshot-state') }, {
        command, launch, memoryAvailable: async () => (++memoryReads === 1 ? 16 : 1) * 1024 ** 3,
      });
      await guarded.init();
      const before = launchCount;
      global.setInterval = callback => { observed++; queueMicrotask(callback); return 0; };
      try {
        const job = await guarded.start(input, owner);
        let terminal;
        for (let count = 0; count < 200; count++) {
          terminal = await guarded.read(job.id);
          if (['canceled', 'failed', 'review'].includes(terminal.status)) break;
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.equal(observed, 1);
        assert.equal(terminal.status, 'canceled');
        assert.match(terminal.message, /memory reserve/);
        assert.equal(launchCount, before);
      } finally { global.setInterval = previous; }
    });
    await check('stop addresses only the current job container and produces a persistent canceled receipt', async () => {
      keepRunning = true;
      const next = await worker.start(input, owner);
      await wait(next.id, 'running');
      for (let count = 0; count < 200 && launchCount < 3; count++) await new Promise(resolve => setTimeout(resolve, 5));
      const result = await worker.cancel(next.id, 'c'.repeat(64));
      assert.equal(result.status, 'canceled');
      assert(calls.some(call => call.args[0] === 'rm' && call.args.at(-1) === 'athena-media-' + next.id));
      assert.equal(await fs.readFile(source, 'utf8'), 'reviewed smaller fixture');
    });
    await check('application action validation refuses arbitrary paths, unconfirmed writes and invalid review identities before network access', async () => {
      for (const input of [{}, { kind: 'movie', fileId: 1, libraryId: 1, operation: 'transcode', confirm: false },
        { kind: 'movie', fileId: 1, libraryId: 1, operation: 'transcode', confirm: true, source: '/etc/passwd' }]) {
        assert.throws(() => processing.validateStart(input), { code: 'MEDIA_INVALID_INPUT' });
      }
      await assert.rejects(processing.action({ id: '../1', action: 'accept', confirm: true }, {}),
        { code: 'MEDIA_INVALID_INPUT' });
      assert.throws(() => processing.config({}), { code: 'MEDIA_UNCONFIGURED' });
      for (const property of ['image', 'command', 'env', 'privileged', 'mounts', 'network']) {
        await assert.rejects(worker.start({ ...input, [property]: 'not-allowed' }, owner), /Invalid/);
      }
    });
    await check('existing full target sidecars win; multi-episode inputs never reuse a different episode subtitle', async () => {
      const track = (code2, path) => ({ code2, path, forced: false, hi: false });
      const row = { subtitles: [track('en', '/movies/English.srt'), track('nl', '/movies/Dutch.srt')] };
      assert.deepEqual(processing.chooseSidecar([row], 'nl', 'subtitle-pipeline'),
        { subtitle: '/movies/Dutch.srt', subtitleLanguage: 'nl' });
      assert.deepEqual(processing.chooseSidecar([row, { subtitles: [track('nl', '/movies/Other.srt')] }], 'nl', 'sync'), {});
      assert.deepEqual(processing.chooseSidecar([{ subtitles: [track('en', '/movies/English.srt')] }], 'nl', 'clean'), {});
    });
    await check('review presentation escapes provider text, reports measured output and distinguishes DV remux from HDR encoding', async () => {
      const controls = view.controls({ kind: 'movie', fileId: 1, libraryId: 2, title: '<script>', dynamicRange: 'Dolby Vision HDR' }, 'optimize');
      assert.match(controls, /dv7-to-p8/);
      assert.doesNotMatch(controls, /transcode|<script>/);
      const html = view.renderJobs([{ id: 'a'.repeat(32), operation: 'dv7-to-p8', title: '<script>',
        status: 'review', result: { sourceBytes: 200, outputBytes: 100, outputSha256: 'b'.repeat(64),
          metrics: { enhancementLayerDiscarded: true } } }]);
      assert.match(html, /50\.0% measured size reduction/);
      assert.match(html, /Not lossless FEL/);
      assert.match(html, /data-mp-action="accept"/);
      assert.doesNotMatch(html, /<script>|predicted/);
    });
    await check('idle views make one bounded status read without timers, and uncertain writes stay blocked across remounts', async () => {
      const key = JSON.stringify({ kind: 'movie', fileId: 1, libraryId: 2, operation: 'transcode' });
      const control = { dataset: { mpStart: key }, disabled: true };
      const panel = { innerHTML: '', querySelectorAll: () => [] };
      const handlers = new Map();
      const element = { isConnected: true, querySelector: () => panel, querySelectorAll: () => [control],
        addEventListener: (name, callback) => handlers.set(name, callback), removeEventListener: name => handlers.delete(name) };
      let reads = 0, writes = 0, scheduled = 0;
      const previous = global.setTimeout;
      global.setTimeout = () => { scheduled++; return 0; };
      const controller = view.createController({ confirmImpl: () => true, fetchImpl: async (_url, options) => {
        if (options.method === 'POST') { writes++; throw Error('Fixture uncertain outcome'); }
        reads++;
        return { ok: true, json: async () => ({ jobs: [], capabilities: { profile: 'cpu', operations: ['transcode'] } }) };
      } });
      const actionScope = {};
      try {
        await controller.mount(element, { configured: true, actionScope, csrfToken: async () => 'fixture' });
        assert.equal(reads, 1); assert.equal(scheduled, 0); assert.equal(control.disabled, false);
        const event = { target: { closest: selector => selector === '[data-mp-start]' ? control : null } };
        await handlers.get('click')(event);
        assert.equal(writes, 1);
        assert.equal(control.disabled, true);
        assert.match(panel.innerHTML, /No automatic retry/);
        await controller.mount(element, { configured: true, actionScope, csrfToken: async () => 'fixture' });
        await handlers.get('click')(event);
        assert.equal(writes, 1);
        assert.equal(scheduled, 0);
      } finally { global.setTimeout = previous; }
    });
    await check('a confirmed terminal receipt permits a new explicit run without clearing uncertain outcomes', async () => {
      const key = JSON.stringify({ kind: 'movie', fileId: 1, libraryId: 2, operation: 'transcode' });
      const control = { dataset: { mpStart: key }, disabled: true };
      const panel = { innerHTML: '', querySelectorAll: () => [] };
      const element = { isConnected: true, querySelector: () => panel, querySelectorAll: () => [control],
        addEventListener() {}, removeEventListener() {} };
      const id = 'a'.repeat(32);
      const receipts = new Map([[key, id], ['uncertain-operation', 'unknown']]);
      let reads = 0;
      const controller = view.createController({ fetchImpl: async (_url, options) => {
        assert.notEqual(options.method, 'POST', 'Refreshing a terminal receipt must never submit a job');
        reads++;
        return { ok: true, json: async () => ({
          jobs: [{ id, status: 'declined' }], capabilities: { profile: 'cpu' },
        }) };
      } });
      await controller.mount(element, { configured: true,
        actionScope: { mediaProcessing: { jobs: [], receipts, pending: false, message: '' } } });
      assert.equal(reads, 1);
      assert.equal(control.disabled, false);
      assert.equal(receipts.get('uncertain-operation'), 'unknown');
    });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
  console.log(`Media processing: ${checks} checks passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
