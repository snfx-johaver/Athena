'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const processing = require('../lib/mediaProcessing');
const { createWorker: newWorker, configuration, hash, bind, serve } = require('../apps/media-worker/runner');
const view = require('../public/js/media-processing');
const { createBatches, inWindow } = require('../apps/media-worker/batches');
const { DEFAULT_POLICY, validatePolicy } = require('../apps/media-worker/policy');
const batchView = require('../public/js/media-batches');
const executive = require('../public/js/media-executive');
const { planTracks } = require('../apps/media-worker/tracks');
const { createCatalogue, facts } = require('../apps/media-worker/catalogue');
const { fileStamp } = require('../apps/media-worker/metadata');

const MEDIA_PYTHON_TEST_TIMEOUT_MS = 60_000;

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-media-worker-'));
  const workers = [];
  const createWorker = (...args) => { const worker = newWorker(...args); workers.push(worker); return worker; };
  let checks = 0;
  const check = async (label, run) => { await run(); checks++; console.log('  ok ' + label); };
  const integrationCheck = process.argv.includes('--integration') ? check : async () => {};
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
    const wait = async (id, status, current = worker) => {
      for (let count = 0; count < 200; count++) {
        const job = await current.read(id);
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
      const stamp = { isFile: () => true, dev: 47n, ino: 12947848953279537n, size: 20n,
        mtimeNs: 1794501623731281001n, ctimeNs: 1794501623742062301n };
      assert.equal(fileStamp(stamp).ino, '12947848953279537');
      assert.equal(fileStamp(stamp).mtimeNs, '1794501623731281001');
      assert.notDeepEqual(fileStamp(stamp), fileStamp({ ...stamp, ino: stamp.ino + 1n }));
      assert.notDeepEqual(fileStamp(stamp), fileStamp({ ...stamp, mtimeNs: stamp.mtimeNs + 1n }));
      assert.throws(() => fileStamp({ ...stamp, ino: Number(stamp.ino) }), /identity/);
    });
    await check('real durable filesystem inventory skips unchanged files, retries probe errors and never mass-marks an empty mount missing or starts media work', async () => {
      const local = path.join(root, 'catalogue-library'), directory = path.join(root, 'catalogue-state');
      await fs.mkdir(local); await fs.mkdir(directory);
      await fs.writeFile(path.join(local, 'first.mkv'), 'first fixture');
      await fs.writeFile(path.join(local, 'second.mp4'), 'second fixture');
      await fs.writeFile(path.join(local, 'first.nl.srt'), 'subtitle fixture');
      await fs.mkdir(path.join(local, '_downloads'));
      await fs.writeFile(path.join(local, '_downloads', 'not-indexed.mkv'), 'excluded fixture');
      let probes = 0, broken = true, busy = true;
      const catalogue = createCatalogue({ directory, roots: [{ provider: '/fixture', local }], isBusy: () => busy,
        probe: async (provider, settings) => {
          probes++;
          assert.equal(typeof settings.refresh, 'boolean');
          if (broken && provider.endsWith('second.mp4')) throw Error('Planted probe failure');
          const stat = await fs.stat(path.join(local, path.posix.basename(provider)), { bigint: true });
          return { sourcePin: fileStamp(stat),
            info: { format: { duration: '5' }, streams: [{ index: 0, codec_type: 'video', codec_name: 'h264',
              width: 1920, height: 1080, pix_fmt: 'yuv420p', color_transfer: 'bt709' }] } };
        } });
      await catalogue.init();
      const settle = async () => {
        for (let count = 0; count < 200; count++) {
          if (!catalogue.running()) return catalogue.status();
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        throw Error('Inventory scan did not settle');
      };
      try {
        assert.equal(catalogue.status().requiresScan, true);
        assert.equal(probes, 0);
        await assert.rejects(catalogue.scan({ full: false }), /Pause queued work/);
        busy = false;
        await catalogue.scan({ full: false });
        const first = await settle();
        assert.equal(first.total, 2); assert.equal(first.errors, 1);
        assert.equal(first.scan.status, 'degraded');
        const rows = catalogue.list({ target: 'nl' }).items;
        assert.equal(catalogue.list({ target: 'nl', codec: 'h264', sort: 'size' }).count, 1, 'Unknown probe results cannot match a known codec');
        assert.equal(catalogue.list({ target: 'nl', subtitleLanguage: 'nl', trackSource: 'sidecar' }).count, 1);
        assert.throws(() => catalogue.list({ target: 'nl', source: 'arbitrary-root' }), /supported media/);
        assert(rows.some(row => row.sidecars.some(track => track.language === 'nl')));
        assert(!JSON.stringify(rows).includes(local), 'Public catalogue rows contain no host paths');
        broken = false;
        await catalogue.scan({ full: false });
        const repaired = await settle();
        assert.equal(probes, 3, 'Unchanged success skipped; unchanged failure retried');
        assert.equal(repaired.errors, 0); assert.equal(repaired.scan.unchanged, 1);
        await fs.unlink(path.join(local, 'second.mp4'));
        await catalogue.scan({ full: false });
        assert.equal((await settle()).missing, 1);
        await fs.rename(local, local + '-offline'); await fs.mkdir(local);
        await catalogue.scan({ full: false });
        const outage = await settle();
        assert.equal(outage.missing, 1, 'Empty mount must not mark the remaining file missing');
        assert.match(outage.scan.warnings.join(' '), /no files/);
        assert.equal(catalogue.purge().removed, 1, 'Only previously missing metadata is removed');
        await fs.rmdir(local); await fs.rename(local + '-offline', local);
        await catalogue.scan({ full: true });
        assert.equal((await settle()).scan.probed, 1, 'Full scan must not reuse unchanged probe evidence');
        assert.equal(launchCount, 0);
        assert.equal(facts({ streams: [{ codec_type: 'video', tags: { BPS: '6000000' } }] }).bitrate, 6000000);
        assert.equal(facts({ streams: [{ codec_type: 'video', tags: { BPS: 'bad' } }] }).bitrate, null);
        catalogue.close();
        const remapped = createCatalogue({ directory, roots: [{ provider: '/other', local }], isBusy: () => false });
        await assert.rejects(remapped.init(), /root mappings changed/);
        const { DatabaseSync } = require('node:sqlite');
        const future = new DatabaseSync(path.join(directory, 'catalogue.sqlite'));
        future.exec('PRAGMA user_version=2'); future.close();
        const newer = createCatalogue({ directory, roots: [{ provider: '/fixture', local }], isBusy: () => false });
        await assert.rejects(newer.init(), /Unsupported catalogue schema/);
      } finally { catalogue.close(); }
    });
    const input = { source: '/movies/Title, with comma.mkv', title: 'Fixture', operation: 'transcode',
      language: 'nl', confirm: true };
    await check('legacy daily allowances retain zero/finite semantics while explicit no-cap and execution limits validate strictly', () => {
      const { maxRuntimeHours, stallMinutes, inputReadRate, ...legacy } = { ...DEFAULT_POLICY, dailyLimit: 20 };
      assert.equal(validatePolicy(legacy).dailyLimit, 20);
      assert.equal(validatePolicy(legacy).maxRuntimeHours, 0);
      assert.equal(validatePolicy(legacy).stallMinutes, 60);
      assert.equal(validatePolicy(legacy).inputReadRate, 2);
      assert.equal(validatePolicy({ ...legacy, inputReadRate: 4 }).inputReadRate, 4);
      assert.equal(validatePolicy({ ...legacy, dailyLimit: 0 }).dailyLimit, 0);
      assert.equal(validatePolicy({ ...legacy, dailyLimit: null }).dailyLimit, null);
      for (const change of [{ dailyLimit: -1 }, { dailyLimit: 501 }, { dailyLimit: 'unlimited' },
        { maxRuntimeHours: null }, { maxRuntimeHours: -1 }, { maxRuntimeHours: 169 },
        { stallMinutes: 0 }, { stallMinutes: 1441 }, { stallMinutes: 1.5 },
        { inputReadRate: 0 }, { inputReadRate: 8 }, { inputReadRate: '4' }, { inputReadRate: null }]) {
        assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, ...change }), { status: 400 });
      }
    });
    const batchState = path.join(root, 'batch-state');
    const receipts = new Map(), submitted = [];
    let clock = Date.parse('2026-11-16T12:00:00Z'), generation = 1;
    const fixturePin = () => fileStamp({ isFile: () => true, dev: 47n, ino: 12947848953279537n + BigInt(generation),
      size: 20n, mtimeNs: 1794501623731281001n, ctimeNs: 1794501623742062301n });
    const fakeWorker = {
      validateInput: worker.validateInput,
      pin: async () => fixturePin(),
      start: async (value, _owner, expected, _tracks, _subtitle, policy) => {
        assert.deepEqual(expected, fixturePin());
        assert.deepEqual(policy, validatePolicy(policy), 'Queued starts must receive the canonical saved policy');
        const receipt = { id: String(submitted.length + 1).padStart(32, 'a'), status: 'running' };
        receipts.set(receipt.id, receipt); submitted.push(value); return receipt;
      },
      read: async id => { assert(receipts.has(id)); return receipts.get(id); },
    };
    let batches = createBatches(batchState, { worker: fakeWorker, now: () => clock, timers: false });
    const selection = suffix => ({ ...input, source: '/movies/' + suffix + '.mkv' });
    const preview = inputs => batches.preview(inputs, owner, 'f'.repeat(32));
    const enqueue = async (requestId, inputs, mode = 'manual') => {
      await batches.preview(inputs, owner, requestId.repeat(32));
      const batch = await batches.submit({ requestId: requestId.repeat(32), inputs, mode, confirm: true }, owner);
      await batches.action({ id: batch.id, action: 'resume', confirm: true }, owner);
      return batch;
    };
    await check('durable batches require explicit identities, one fixed operation and bounded deduplicated files without starting during preview', async () => {
      await batches.init();
      const prepared = await preview([selection('one'), selection('two')]);
      assert.equal(prepared.length, 2);
      assert.equal(submitted.length, 0);
      await assert.rejects(preview([input, input]), /Duplicate/);
      await assert.rejects(preview(Array(501).fill(input)), /1-500/);
      await assert.rejects(preview([input, { ...selection('three'), operation: 'clean' }]), /one operation/);
      await assert.rejects(preview([{ ...input, command: 'arbitrary' }]), /Invalid/);
      const first = await enqueue('1', [selection('one'), selection('two')]);
      assert.equal(submitted.length, 0);
      assert.equal((await enqueue('1', [selection('one'), selection('two')])).id, first.id);
      await assert.rejects(enqueue('1', [selection('different')]), /reused/);
      await assert.rejects(enqueue('2', [selection('one')]), /overlaps/);
      assert.equal((await batches.list('c'.repeat(64))).batches.length, 1, 'Operators share batch authority');
      await assert.rejects(batches.list(''), { status: 403 });
      await assert.rejects(preview([{ ...input, operation: 'subtitle-pipeline' }]), /single-file only/);
      await assert.rejects(preview([{ ...input, operation: 'transcribe' }]), /single-file only/);
    });
    await check('batch preview expires and source changes between preview and queue are rejected before creating work', async () => {
      const requestId = 'e'.repeat(32), inputs = [selection('preview-control')];
      await batches.preview(inputs, owner, requestId);
      generation++;
      await assert.rejects(batches.submit({ requestId, inputs, mode: 'manual', confirm: true }, owner), /changed after preview/);
      await batches.preview(inputs, owner, requestId);
      clock += 10 * 60000;
      await assert.rejects(batches.submit({ requestId, inputs, mode: 'manual', confirm: true }, owner), /expired/);
      assert.equal(submitted.length, 0);
      generation--;
    });
    await check('one processor advances a persisted queue only within the daily cap and preserves held review instead of autoaccepting', async () => {
      await batches.setPolicy({ ...DEFAULT_POLICY, dailyLimit: 1 }, owner);
      await batches.tick();
      assert.equal(submitted.length, 1);
      await batches.tick();
      assert.equal(submitted.length, 1, 'Running item must not be submitted twice');
      receipts.get([...receipts.keys()][0]).status = 'review';
      await batches.tick();
      assert.equal(submitted.length, 1, 'Daily cap must stop the next file');
      assert.equal((await batches.list(owner)).usedToday, 1);
      clock += 24 * 3600000;
      await batches.tick();
      assert.equal(submitted.length, 2);
      assert.equal((await batches.list(owner)).batches[0].counts.review, 1);
      receipts.get([...receipts.keys()][0]).status = 'accepted';
      await batches.tick();
      assert.equal((await batches.list(owner)).batches[0].counts.accepted, 1);
    });
    await check('restart never replays running or uncertain submissions and retains exact job attribution', async () => {
      batches.close();
      batches = createBatches(batchState, { worker: fakeWorker, now: () => clock, timers: false });
      await batches.init(); await batches.tick();
      const restored = (await batches.list(owner)).batches[0];
      assert.equal(restored.counts.interrupted, 1);
      assert.equal(restored.paused, true);
      assert.equal(submitted.length, 2);
      assert(restored.items.find(item => item.status === 'interrupted').jobId);
      await batches.action({ id: restored.id, action: 'cancel', confirm: true }, owner);
    });
    await check('scheduled queues obey disabled automation, weekday/weekend and overnight windows; overrides expire without bypassing daily limits', async () => {
      const policy = { ...DEFAULT_POLICY, dailyLimit: 20, weekdays: { start: '22:00', end: '06:00' },
        weekend: { start: '10:00', end: '13:00' } };
      assert.equal(inWindow(policy, Date.parse('2026-11-16T23:00:00Z')), true);
      assert.equal(inWindow(policy, Date.parse('2026-11-17T05:59:00Z')), true);
      assert.equal(inWindow(policy, Date.parse('2026-11-17T06:00:00Z')), false);
      assert.equal(inWindow(policy, Date.parse('2026-11-21T11:00:00Z')), true);
      assert.equal(inWindow(policy, Date.parse('2026-11-21T23:00:00Z')), false);
      await batches.setPolicy(policy, owner);
      const next = await enqueue('2', [selection('scheduled')], 'scheduled');
      const before = submitted.length;
      await batches.tick(); assert.equal(submitted.length, before);
      await batches.action({ action: 'override', hours: 2, confirm: true }, owner);
      clock += 2 * 3600000;
      await batches.tick(); assert.equal(submitted.length, before, 'Expired override is not authorization');
      await batches.action({ action: 'override', hours: 8, confirm: true }, owner);
      await batches.setPolicy({ ...policy, dailyLimit: 0 }, owner);
      await batches.tick(); assert.equal(submitted.length, before, 'Override cannot bypass daily cap');
      await batches.action({ action: 'override-off', confirm: true }, owner);
      await batches.setPolicy({ ...policy, automatic: true }, owner);
      clock = Date.parse('2026-11-17T23:00:00Z');
      await batches.tick(); assert.equal(submitted.length, before + 1);
      await batches.action({ id: next.id, action: 'pause', confirm: true }, owner);
      receipts.get([...receipts.keys()].at(-1)).status = 'review';
      await batches.tick();
    });
    await check('changed queued sources block and pause atomically; cancel removes only unstarted work and never touches originals or processors', async () => {
      const next = await enqueue('3', [selection('changed'), selection('untouched')]);
      generation++;
      const before = submitted.length;
      await batches.tick();
      const blocked = (await batches.list(owner)).batches.find(batch => batch.id === next.id);
      assert.equal(blocked.paused, true); assert.equal(blocked.counts.blocked, 1);
      await assert.rejects(batches.action({ id: next.id, action: 'resume', confirm: true }, owner), /inspection/);
      assert.equal((await batches.list(owner)).batches.find(batch => batch.id === next.id).paused, true);
      await batches.action({ id: next.id, action: 'cancel', confirm: true }, owner);
      assert.equal((await batches.list(owner)).batches.find(batch => batch.id === next.id).counts.canceled, 2);
      assert.equal(submitted.length, before);
      assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, concurrency: 2 }), /single-processor/);
      assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, timeZone: 'not/a/timezone' }), /time zone/);
      assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, weekdays: { start: '25:00', end: '06:00' } }), /HH:MM/);
      assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, automatic: 'true' }), /daily cap/);
      batches.close();
    });
    await check('single-file manual starts share the durable daily budget, reject queued duplicates and refund only definite pre-start rejection', async () => {
      let outcome = 'ok', started = 0;
      const directory = path.join(root, 'manual-budget');
      let queue = createBatches(directory, { now: () => clock, timers: false, worker: {
        ...fakeWorker, start: async () => {
          if (outcome === 'denied') throw Object.assign(Error('Known pre-start refusal'), { status: 409 });
          if (outcome === 'unknown') throw Error('Unconfirmed outcome');
          started++; return { id: 'a'.repeat(32), status: 'running' };
        },
      } });
      await queue.init();
      await queue.setPolicy({ ...DEFAULT_POLICY, dailyLimit: 1 }, owner);
      await queue.start(selection('manual'), owner);
      assert.equal((await queue.list(owner)).usedToday, 1);
      await assert.rejects(queue.start(selection('manual-two'), owner), /Daily media start limit/);
      assert.equal(started, 1);
      queue.close();
      queue = createBatches(directory, { worker: fakeWorker, now: () => clock, timers: false });
      await queue.init();
      assert.equal((await queue.list(owner)).usedToday, 1, 'Manual budget survives restart');
      await queue.setPolicy({ ...DEFAULT_POLICY, dailyLimit: 20 }, owner);
      const inputs = [selection('manual-duplicate')], requestId = 'c'.repeat(32);
      await queue.preview(inputs, owner, requestId);
      await queue.submit({ requestId, inputs, mode: 'manual', confirm: true }, owner);
      await assert.rejects(queue.start(inputs[0], owner), /unresolved batch/);
      await queue.setPolicy({ ...DEFAULT_POLICY, dailyLimit: null, maxRuntimeHours: 48, stallMinutes: 45 }, owner);
      await queue.start(selection('explicit-no-cap'), owner);
      assert.equal((await queue.list(owner)).usedToday, 2, 'No daily cap must allow work past the previous allowance');
      await queue.setPolicy({ ...DEFAULT_POLICY, dailyLimit: 0 }, owner);
      await assert.rejects(queue.start(selection('zero-still-pauses'), owner), /Daily media start limit/);
      queue.close();
      const second = createBatches(path.join(root, 'manual-refunds'), { now: () => clock, timers: false, worker: {
        ...fakeWorker, start: async () => {
          throw outcome === 'denied' ? Object.assign(Error('Known pre-start refusal'), { status: 409 })
            : Error('Unconfirmed outcome');
        },
      } });
      await second.init();
      outcome = 'denied';
      await assert.rejects(second.start(input, owner), /pre-start refusal/);
      assert.equal((await second.list(owner)).usedToday, 0);
      outcome = 'unknown';
      await assert.rejects(second.start(input, owner), /Unconfirmed/);
      assert.equal((await second.list(owner)).usedToday, 1, 'An unknown result retains its durable reservation');
      second.close();
    });
    await check('failed persistence stops scheduling; explicit recovery confirms durable readback, pauses every batch and never replays or clears receipts', async () => {
      const directory = path.join(root, 'batch-recovery'), file = path.join(directory, 'batches.json');
      const queue = createBatches(directory, { worker: fakeWorker, now: () => clock, timers: false });
      await queue.init();
      const requestId = '9'.repeat(32), inputs = [selection('recovery')];
      await queue.preview(inputs, owner, requestId);
      const batch = await queue.submit({ requestId, inputs, mode: 'manual', confirm: true }, owner);
      await fs.rename(file, file + '.before'); await fs.mkdir(file);
      try {
        await assert.rejects(queue.action({ action: 'override', hours: 2, confirm: true }, owner));
        assert.match((await queue.list(owner)).schedulerError, /persistence/);
        await assert.rejects(queue.action({ action: 'resume', id: batch.id, confirm: true }, owner), /recovery required/);
        await assert.rejects(queue.start(input, owner), /recovery required/);
        const before = submitted.length;
        await queue.tick(); assert.equal(submitted.length, before);
      } finally { await fs.rmdir(file); await fs.rename(file + '.before', file); }
      const recovered = await queue.action({ action: 'recover', confirm: true }, owner);
      assert.equal(recovered.schedulerError, null);
      assert.equal(recovered.overrideUntil, 0);
      assert(recovered.batches.every(batch => batch.paused));
      const durable = JSON.parse(await fs.readFile(file, 'utf8'));
      assert(durable.batches.every(batch => batch.paused));
      queue.close();
      delete durable.batches[0].items[0].sourcePin.ino;
      await fs.writeFile(file, JSON.stringify(durable));
      const corrupted = createBatches(directory, { worker: fakeWorker, now: () => clock, timers: false });
      await assert.rejects(corrupted.init(), /Stored batch item is invalid/);
      corrupted.close();
    });
    let job;
    await check('one explicit processing job preserves source and yields held hash-verified review output; no queued automatic follow-up', async () => {
      await assert.rejects(worker.start({ ...input, confirm: false }, owner));
      job = await worker.start(input, owner, await worker.pin(input.source));
      await assert.rejects(worker.start(input, owner), /already active/);
      const held = await wait(job.id, 'review');
      await assert.rejects(worker.start(input, owner), /unresolved receipt/);
      assert.deepEqual((await worker.list(owner, { q: job.id })).jobs.map(value => value.id), [job.id]);
      assert.equal((await worker.list(owner, { q: 'f'.repeat(32) })).total, 0);
      assert.equal(await fs.readFile(source, 'utf8'), 'original fixture bytes');
      assert.equal(held.result.sourceSha256, await hash(source));
      assert(calls.some(call => call.file === 'docker' && call.args[0] === 'rm'
        && call.args.at(-1) === 'athena-media-' + job.id));
      assert.equal(launchCount, 1);
      const projected = (await worker.list(owner))[0];
      assert(!JSON.stringify(projected).includes(root));
      assert.equal(projected.status, 'review');
    });
    await integrationCheck('actual review HTTP supports HEAD/ranges and scoped expiring VLC links without exporting sessions or worker credentials', async () => {
      const express = require('express');
      const token = 'd'.repeat(64), privateConfig = path.join(root, 'http-config.json');
      await fs.writeFile(privateConfig, JSON.stringify(config));
      const workerServer = await serve(privateConfig, token, { port: 0, host: '127.0.0.1' });
      if (!workerServer.listening) await new Promise(resolve => workerServer.once('listening', resolve));
      const integrations = { mediaWorkerUrl: 'http://127.0.0.1:' + workerServer.address().port, mediaWorkerToken: token };
      const app = express(), canonical = {};
      const requireAuth = (req, res, next) => req.headers['x-fixture-user'] === 'operator'
        ? next() : res.status(401).end();
      const source = await fs.readFile(path.join(__dirname, '..', 'server.js'), 'utf8');
      const routes = source.slice(source.indexOf("app.get('/api/curator/processing/:id/playlist'"),
        source.indexOf("app.get('/api/curator/workbench'"));
      new Function('app', 'requireAuth', 'mediaProcessing', 'mediaProcessingIntegrations', 'mediaProcessingOwner',
        'mediaProcessingError', 'logger', 'require', routes)(app, requireAuth, processing, () => integrations, () => owner,
        (_req, res, error) => res.status(error.code === 'MEDIA_BUSY' ? 409 : 400).json({ error: error.message }),
        { warn() {} }, name => name === './lib/canonicalHost' ? canonical : require(name));
      const server = app.listen(0, '127.0.0.1');
      if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
      canonical.CANONICAL_ORIGIN = 'http://127.0.0.1:' + server.address().port;
      const base = canonical.CANONICAL_ORIGIN + '/api/curator/processing/' + job.id;
      const sha256 = (await worker.read(job.id)).result.outputSha256, headers = { 'x-fixture-user': 'operator' };
      try {
        assert.equal((await fetch(base + '/preview')).status, 401);
        assert.equal((await fetch(base + '/playlist?sha256=' + sha256)).status, 401);
        const head = await fetch(base + '/preview', { method: 'HEAD', headers });
        assert.equal(head.status, 200); assert.equal(await head.text(), '');
        assert(Number(head.headers.get('Content-Length')) > 0);
        assert.equal((await fetch(base + '/playlist?sha256=' + '0'.repeat(64), { headers })).status, 409);
        const playlist = await fetch(base + '/playlist?sha256=' + sha256, { headers });
        assert.equal(playlist.status, 200);
        const text = await playlist.text();
        assert.match(text, /^#EXTM3U\n/);
        assert(!text.includes(token) && !text.includes('cookie'), 'Playlist exports no worker or session credential');
        const link = text.trim().split('\n').at(-1), url = new URL(link), grant = url.searchParams.get('grant');
        const range = await fetch(link, { headers: { Range: 'bytes=0-7' } });
        assert.equal(range.status, 206); assert.equal(await range.text(), 'reviewed');
        assert.match(range.headers.get('Content-Range'), /^bytes 0-7\//);
        assert.equal((await fetch(link, { method: 'HEAD' })).status, 200);
        assert.equal((await fetch(link.replace(job.id, 'b'.repeat(32)))).status, 403);
        url.searchParams.set('grant', grant.slice(0, -1) + (grant.endsWith('0') ? '1' : '0'));
        assert.equal((await fetch(url)).status, 403);
        const pinned = processing.verifyReviewGrant(grant, integrations);
        assert.throws(() => processing.verifyReviewGrant(grant, integrations, pinned.expires), /expired/);
        assert.throws(() => processing.verifyReviewGrant(grant, { ...integrations, mediaWorkerToken: 'e'.repeat(64) }), /invalid/);
        const other = processing.createReviewGrant({ id: job.id, sha256: '0'.repeat(64), owner }, integrations);
        url.searchParams.set('grant', other);
        assert.equal((await fetch(url)).status, 409, 'A signed link cannot select bytes from a different receipt');
      } finally {
        await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => workerServer.close(resolve))]);
      }
    });
    await check('acceptance requires the reviewed output hash, retains original backup and never accepts a changed original', async () => {
      const held = await worker.read(job.id);
      await assert.rejects(worker.review(job.id, 'accept', 'a'.repeat(64), owner), /receipt changed/);
      await fs.writeFile(source, 'externally changed');
      assert.equal((await worker.review(job.id, 'accept', held.result.outputSha256, owner)).status, 'accepting');
      const refused = await wait(job.id, 'review');
      assert.equal(refused.acceptanceRefused, true);
      assert.match(refused.message, /Original changed/);
      await fs.writeFile(source, 'original fixture bytes');
      const receipt = await worker.review(job.id, 'accept', held.result.outputSha256, owner);
      assert.equal(receipt.status, 'accepting');
      await wait(job.id, 'accepted');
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
    await check('history removal is permanent, shared by operators, and preserves every movie, subtitle, backup and retained file', async () => {
      const directory = path.join(root, 'history-state'), privateScratch = path.join(root, 'history-scratch');
      let containerRows = '', duringInspection;
      const historyWorker = createWorker({ ...config, state: directory, scratch: privateScratch }, {
        memoryAvailable, launch: () => { throw Error('History cleanup must never launch work'); },
        command: async (file, args) => {
          assert.equal(file, 'docker');
          assert.deepEqual(args, ['container', 'ls', '--all', '--format', '{{json .}}'],
            'Only read-only container inspection is permitted');
          await duringInspection?.();
          return { stdout: containerRows };
        },
      });
      await historyWorker.init();
      let queue = createBatches(directory, { worker: historyWorker, timers: false });
      await queue.init();
      let sequence = 0;
      const writeReceipt = async (status, extra = {}) => {
        const id = (++sequence).toString(16).padStart(32, '0');
        const job = { id, owner, operation: 'transcode', title: 'History fixture ' + sequence, profile: 'cpu',
          createdAt: new Date(1700000000000 + sequence * 1000).toISOString(), finishedAt: '2026-11-20T12:00:00Z',
          status, source: { provider: input.source, local: source },
          directory: path.join(privateScratch, id), ...extra };
        await fs.mkdir(job.directory);
        await fs.writeFile(path.join(job.directory, 'output.mkv'), 'retained output ' + sequence);
        await fs.writeFile(path.join(job.directory, 'source'), 'retained private input ' + sequence);
        await fs.writeFile(path.join(job.directory, 'diagnostics.log'), 'retained diagnostics ' + sequence);
        await fs.writeFile(path.join(directory, id + '.json'), JSON.stringify(job));
        return job;
      };
      const removal = async job => {
        const data = await historyWorker.list(owner, { q: job.id });
        return { action: 'remove', id: job.id, revision: data.jobs[0].history.revision, confirm: true };
      };
      const files = async () => {
        const result = {};
        const walk = async folder => {
          for (const name of await fs.readdir(folder)) {
            const file = path.join(folder, name), stat = await fs.lstat(file);
            if (stat.isDirectory()) await walk(file);
            else result[file] = await hash(file);
          }
        };
        await walk(library); await walk(privateScratch);
        return result;
      };
      try {
        await fs.writeFile(path.join(library, 'history-fixture.nl.srt'), 'subtitle preserved');
        const accepted = await writeReceipt('accepted'), declined = await writeReceipt('declined');
        const failed = await writeReceipt('failed', { title: '65', message: 'Worker cleanup or persistence not confirmed.' });
        const beforeFiles = await files();
        await historyWorker.read(accepted.id); // Prime the same read cache used by admission and batch refresh.
        const request = await removal(accepted);
        assert.deepEqual(await queue.removeHistory(request, 'c'.repeat(64)), { removed: 1, protected: 0, filesPreserved: true });
        await assert.rejects(historyWorker.read(accepted.id), { status: 404 });
        await assert.rejects(fs.stat(path.join(directory, accepted.id + '.json')), { code: 'ENOENT' });
        assert.equal((await historyWorker.list(owner, { q: accepted.id })).total, 0);
        await assert.rejects(queue.removeHistory(request, owner), { status: 409 });
        await assert.rejects(queue.removeHistory(await removal(declined), ''), { status: 403 });
        for (const invalid of [{ confirm: false }, { revision: '' }, { action: 'erase-files' }, { path: source }]) {
          await assert.rejects(queue.removeHistory({ ...await removal(declined), ...invalid }, owner), { status: 400 });
        }
        await queue.removeHistory(await removal(failed), owner);
        assert.equal((await historyWorker.list(owner, { q: '65' })).total, 0,
          'A stale unconfirmed-cleanup message is not a permanent bar after execution is independently settled');
        assert.deepEqual(await files(), beforeFiles);
        const restored = createWorker({ ...config, state: directory, scratch: privateScratch }, {
          command: () => { throw Error('Settled startup must not touch containers'); },
        });
        await restored.init();
        await assert.rejects(restored.read(accepted.id), { status: 404 });
        await assert.rejects(restored.read(failed.id), { status: 404 });

        const protectedJobs = [];
        for (const status of ['starting', 'running', 'accepting', 'review', 'interrupted']) {
          protectedJobs.push(await writeReceipt(status, ['review', 'interrupted'].includes(status)
            ? { result: { sourceSha256: await hash(path.join(source + '.athena-' + job.id + '.original', 'original')),
              outputSha256: await hash(source) },
            backup: path.join(source + '.athena-' + job.id + '.original', 'original') } : {}));
        }
        protectedJobs.push(await writeReceipt('failed', { finishedAt: null }));
        protectedJobs.push(await writeReceipt('canceled', { result: { outputSha256: 'b'.repeat(64) } }));
        for (const protectedJob of protectedJobs) {
          const data = await historyWorker.list(owner, { q: protectedJob.id });
          assert.equal(data.jobs[0].history.removable, false);
          assert(data.jobs[0].history.reason);
          await assert.rejects(queue.removeHistory(await removal(protectedJob), owner), { status: 409 });
          assert(await historyWorker.receiptExists(protectedJob.id));
        }

        const retained = await writeReceipt('canceled');
        containerRows = JSON.stringify({ ID: 'b'.repeat(12), Names: 'athena-media-' + retained.id, Labels: '' });
        await assert.rejects(queue.removeHistory(await removal(retained), owner), /processor container/);
        containerRows = JSON.stringify({ ID: 'b'.repeat(12), Names: 'renamed-fixture', Labels: 'athena.media.job=' + retained.id });
        await assert.rejects(queue.removeHistory(await removal(retained), owner), /processor container/);
        containerRows = 'null';
        await assert.rejects(queue.removeHistory(await removal(retained), owner));
        assert(await historyWorker.receiptExists(retained.id));
        containerRows = '';

        const raced = await writeReceipt('failed'), stale = await removal(raced);
        duringInspection = async () => {
          await fs.writeFile(path.join(directory, raced.id + '.json'), JSON.stringify({ ...raced, status: 'review',
            result: { outputSha256: 'b'.repeat(64) } }));
        };
        await assert.rejects(queue.removeHistory(stale, owner), /changed during inspection/);
        assert.equal((await historyWorker.list(owner, { q: raced.id })).jobs[0].status, 'review');
        duringInspection = null;
        await assert.rejects(queue.removeHistory(stale, owner), /changed after confirmation/);

        const concurrent = await writeReceipt('failed');
        let inspectStarted, release;
        const inspecting = new Promise(resolve => { inspectStarted = resolve; });
        duringInspection = () => new Promise(resolve => { release = resolve; inspectStarted(); });
        const pending = queue.removeHistory(await removal(concurrent), owner);
        await inspecting;
        try {
          await assert.rejects(historyWorker.start(input, owner), /already active/);
          await assert.rejects(historyWorker.review(protectedJobs[3].id, 'decline', 'b'.repeat(64), owner), /active/);
          await assert.rejects(historyWorker.removeHistory(await removal(retained), owner, async () => {}), /still active/);
        } finally { release(); }
        assert.equal((await pending).removed, 1);
        duringInspection = null;

        const batchRace = await writeReceipt('failed'), batchFile = path.join(directory, 'batches.json');
        const batchBytes = await fs.readFile(batchFile, 'utf8');
        duringInspection = () => fs.writeFile(batchFile, batchBytes + '\n');
        await assert.rejects(queue.removeHistory(await removal(batchRace), owner), /Batch state changed/);
        assert(await historyWorker.receiptExists(batchRace.id));
        duringInspection = null;
        await fs.writeFile(batchFile, batchBytes);

        const inputs = [input], requestId = 'e'.repeat(32);
        await queue.preview(inputs, owner, requestId);
        const batch = await queue.submit({ requestId, inputs, mode: 'manual', confirm: true }, owner);
        const dependency = await writeReceipt('accepted');
        assert.match((await historyWorker.list(owner, { q: dependency.id })).jobs[0].history.reason, /Unresolved batch/);
        await assert.rejects(queue.removeHistory(await removal(dependency), owner), /Unresolved batch/);
        await queue.action({ action: 'cancel', id: batch.id, confirm: true }, owner);
        queue.close();
        const stateValue = JSON.parse(await fs.readFile(batchFile, 'utf8'));
        stateValue.batches[0].items[0].status = 'review';
        stateValue.batches[0].items[0].jobId = dependency.id;
        await fs.writeFile(batchFile, JSON.stringify(stateValue));
        queue = createBatches(directory, { worker: historyWorker, timers: false });
        await queue.init();
        // The serialized cleanup must reconcile a stale review reference before unlinking its accepted receipt.
        const budget = (await queue.list(owner)).usedToday;
        await queue.removeHistory(await removal(dependency), owner);
        let summary = (await queue.list(owner)).batches[0].items[0];
        assert.equal(summary.status, 'accepted'); assert.equal(summary.jobId, dependency.id); assert.equal(summary.historyRemoved, true);
        assert.equal((await queue.list(owner)).usedToday, budget, 'Deletion must not refund starts or replay a batch');
        queue.close();
        queue = createBatches(directory, { worker: historyWorker, timers: false });
        await queue.init();
        summary = (await queue.list(owner)).batches[0].items[0];
        assert.equal(summary.historyRemoved, true);
        assert.doesNotMatch(batchView.queueView(await queue.list(owner)), /data-mb-inspect=/);

        for (let index = 0; index < 32; index++) await writeReceipt('declined');
        const all = await historyWorker.list(owner, { q: 'no matching title', page: '1' });
        assert.equal(all.jobs.length, 0); assert(all.removableCount > 30);
        const staleClear = { action: 'clear-finished', revision: all.historyRevision, confirm: true };
        await writeReceipt('canceled');
        await assert.rejects(queue.removeHistory(staleClear, owner), /changed after confirmation/);
        const fresh = await historyWorker.list(owner, {});
        const mediaBeforeClear = await files();
        containerRows = JSON.stringify({ ID: 'b'.repeat(12), Names: 'athena-media-' + retained.id, Labels: '' });
        const cleared = await queue.removeHistory({ ...staleClear, revision: fresh.historyRevision }, owner);
        assert.equal(cleared.removed, fresh.removableCount - 1); assert(cleared.protected >= protectedJobs.length + 1);
        const remaining = await historyWorker.list(owner, {});
        assert.equal(remaining.removableCount, 1);
        assert(remaining.jobs.every(value => !value.history.removable || value.id === retained.id));
        assert.deepEqual(await files(), mediaBeforeClear);
        containerRows = '';
        await queue.removeHistory(await removal(retained), owner);

        const first = await writeReceipt('failed'), second = await writeReceipt('canceled');
        const snapshot = await historyWorker.list(owner, {});
        const unlink = fs.unlink;
        fs.unlink = async file => {
          if (file === path.join(directory, second.id + '.json')) throw Object.assign(Error('Planted deletion failure'), { code: 'EACCES' });
          return unlink(file);
        };
        try {
          await assert.rejects(queue.removeHistory({ action: 'clear-finished', revision: snapshot.historyRevision, confirm: true }, owner),
            /cleanup incomplete: 1 records removed/);
          await assert.rejects(historyWorker.read(first.id), { status: 404 });
          assert(await historyWorker.receiptExists(second.id), 'A partial write must not claim the remaining receipt was removed');
        } finally { fs.unlink = unlink; }
      } finally { queue.close(); }
    });
    await check('history client validates exact confirmation, forwards authenticated revisions and rejects success-shaped removal responses', async () => {
      const integrations = { mediaWorkerUrl: 'http://fixture.invalid', mediaWorkerToken: 'd'.repeat(64) };
      const request = { action: 'remove', id: 'a'.repeat(32), revision: 'b'.repeat(64), confirm: true };
      const originalFetch = global.fetch;
      let response = { removed: 1, protected: 0, filesPreserved: true }, calls = 0;
      global.fetch = async (url, options) => {
        calls++;
        assert.equal(url, integrations.mediaWorkerUrl + '/history/action');
        assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error');
        assert.equal(options.headers.Authorization, 'Bearer ' + integrations.mediaWorkerToken);
        assert.equal(options.headers['X-Media-Owner'], owner); assert.equal(options.headers['X-Media-Confirm'], 'true');
        assert.deepEqual(JSON.parse(options.body), request);
        return new Response(JSON.stringify(response), { headers: { 'Content-Type': 'application/json' } });
      };
      try {
        for (const invalid of [{ confirm: false }, { revision: '' }, { action: 'clear-finished' }, { source: '/movies/secret' }]) {
          await assert.rejects(processing.historyAction({ ...request, ...invalid }, integrations, owner), { code: 'MEDIA_INVALID_INPUT' });
        }
        assert.equal(calls, 0);
        assert.deepEqual(await processing.historyAction(request, integrations, owner), response);
        for (response of [{ removed: 0, protected: 0, filesPreserved: true },
          { removed: 1, protected: 0, filesPreserved: false }, { removed: '1', protected: 0, filesPreserved: true }]) {
          await assert.rejects(processing.historyAction(request, integrations, owner), { code: 'MEDIA_UPSTREAM' });
        }
      } finally { global.fetch = originalFetch; }
    });
    async function backupFixture(mode = 'success', kind = 'movie') {
      const id = require('node:crypto').randomBytes(16).toString('hex'), batchId = require('node:crypto').randomBytes(16).toString('hex');
      const directory = path.join(root, 'backup-state-' + id);
      const video = kind === 'episode' ? path.join(library, 'Series-' + id, 'Season 01', 'episode.mkv')
        : path.join(library, 'backup-' + id + '.mkv');
      await fs.mkdir(path.dirname(video), { recursive: true });
      const local = kind === 'subtitle' ? video.replace(/\.mkv$/, '.nl.srt') : video;
      if (local !== video) await fs.writeFile(video, 'preserved source video');
      const provider = kind === 'episode' ? '/tv' : '/movies';
      const backup = local + '.athena-' + id + '.original', original = path.join(backup, 'original');
      const held = path.join(scratch, id);
      await fs.mkdir(backup); await fs.writeFile(original, 'original backup fixture');
      await fs.writeFile(local, 'accepted backup fixture');
      await fs.mkdir(held); await fs.writeFile(path.join(held, 'output.mkv'), 'held output fixture');
      const other = path.join(library, 'queued-' + id + '.mkv');
      await fs.writeFile(other, 'queued source fixture');
      let release, purges = 0, rows = '';
      const gate = new Promise(resolve => { release = resolve; });
      const current = createWorker({ ...config, state: directory, roots: [{ ...config.roots[0], provider }] }, { memoryAvailable,
        launch: () => { throw Error('Backup management must not launch processing'); },
        command: async (file, args) => {
          if (file === 'docker') {
            assert.deepEqual(args, ['container', 'ls', '--all', '--format', '{{json .}}']);
            return { stdout: rows };
          }
          assert.equal(file, 'python3'); assert.equal(path.basename(args[0]), 'purge-backup.py');
          purges++;
          const value = JSON.parse(args[1]);
          if (mode === 'held') await gate;
          for (const guard of value.guards) assert.equal(await hash(guard.file), guard.sha256);
          const installed = path.join(value.directory, value.targetName), owned = path.join(value.directory, value.backupName, 'original');
          assert.equal(await hash(installed), value.targetSha256, 'Current installed hash must still match');
          assert.equal(await hash(owned), value.originalSha256, 'Only the exact original may be deleted');
          if (mode === 'before-unlink') throw Error('Planted filesystem quarantine refusal');
          await fs.unlink(owned);
          if (mode === 'unconfirmed') throw Error('Planted loss of purge confirmation after unlink');
          return { stdout: JSON.stringify({ purged: true, bytes: Buffer.byteLength('original backup fixture'),
            currentFilesPreserved: true, heldOutputsPreserved: true }) };
        },
      });
      await current.init();
      const job = { id, owner, operation: kind === 'subtitle' ? 'clean' : 'remux', title: 'Backup fixture', profile: 'cpu', status: 'accepted',
        createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
        source: { provider: provider + '/' + path.relative(library, video).split(path.sep).join('/'), local: video },
        expectedTargetSha256: local === video ? null : await hash(original),
        target: local, backup: original, originalPreserved: true,
        result: { sourceSha256: await hash(local === video ? original : video), outputSha256: await hash(local), sourceBytes: 23, outputBytes: 23 } };
      await fs.writeFile(path.join(directory, id + '.json'), JSON.stringify(job));
      await fs.writeFile(path.join(directory, 'batches.json'), JSON.stringify({
        schemaVersion: 1, policy: DEFAULT_POLICY, started: [], overrideUntil: 0,
        batches: [{ id: batchId, requestId: require('node:crypto').randomBytes(16).toString('hex'),
          operation: job.operation, owner, createdAt: job.createdAt, paused: false, mode: 'manual',
          items: [
            { id: require('node:crypto').randomBytes(16).toString('hex'), status: 'accepted', jobId: id,
              input: { ...input, operation: job.operation, source: job.source.provider }, subtitlePin: null,
              sourcePin: fileStamp(await fs.lstat(video, { bigint: true })) },
            { id: require('node:crypto').randomBytes(16).toString('hex'), status: 'queued',
              input: { ...input, operation: job.operation, source: provider + '/' + path.basename(other) }, subtitlePin: null,
              sourcePin: fileStamp(await fs.lstat(other, { bigint: true })) },
          ] }],
      }));
      const scheduler = createBatches(directory, { worker: current, timers: false });
      await scheduler.init();
      const row = async () => (await current.listBackups(owner)).backups[0];
      const settled = async () => {
        const deadline = Date.now() + 10000;
        while (current.busy() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(current.busy(), false, 'Backup operation must settle durably');
        return row();
      };
      return { id, batchId, directory, current, scheduler, job, local, video, original, held, row, settled,
        release, purges: () => purges, containers: value => { rows = value; } };
    }
    await check('owned backups survive permanent history removal and batch purge preserves installed, held and queued files', async () => {
      const fixture = await backupFixture('held');
      const { current, scheduler, id } = fixture;
      try {
        const history = (await current.list(owner, { q: id })).jobs[0].history;
        await scheduler.removeHistory({ action: 'remove', id, revision: history.revision, confirm: true }, owner);
        await assert.rejects(current.read(id), { status: 404 });
        const retained = await fixture.row();
        assert.equal(retained.state, 'retained'); assert.equal(retained.eligible, true);
        assert.equal(retained.bytes, Buffer.byteLength('original backup fixture'));
        const ownership = JSON.parse(await fs.readFile(path.join(fixture.directory, 'backups', id + '.json')));
        for (const key of ['title', 'owner', 'result', 'metrics', 'operation']) assert(!Object.hasOwn(ownership, key));
        const batch = (await scheduler.list(owner)).batches[0];
        assert.equal(batch.items[0].historyRemoved, true);
        assert.equal(batch.items[0].backup.id, id); assert.equal(batch.backupSummary.eligible, 1);
        const ack = await scheduler.purgeBackups({ action: 'purge-batch', id: fixture.batchId,
          revision: batch.backupRevision, confirm: true }, owner);
        assert.equal(ack.state, 'checking'); assert.equal(ack.selected, 1);
        assert.equal(current.activity().kind, 'backup-purge');
        assert.equal((await fixture.row()).state, 'checking');
        await scheduler.tick();
        assert.equal((await scheduler.list(owner)).batches[0].items[1].status, 'queued',
          'Purge reservation must wait, not block or start the next queued item');
        await assert.rejects(current.start(input, owner), /active/);
        fixture.release();
        assert.equal((await fixture.settled()).state, 'purged');
        assert.equal(fixture.purges(), 1);
        assert.equal(await fs.readFile(fixture.local, 'utf8'), 'accepted backup fixture');
        assert.equal(await fs.readFile(path.join(fixture.held, 'output.mkv'), 'utf8'), 'held output fixture');
        await assert.rejects(fs.stat(fixture.original), { code: 'ENOENT' });
        await scheduler.action({ action: 'cancel', id: fixture.batchId, confirm: true }, owner);
        await scheduler.action({ action: 'clear-history', confirm: true }, owner);
        assert.equal((await current.listBackups(owner)).total, 0, 'Only confirmed-purged unreferenced metadata is pruned');
      } finally { fixture.release(); await current.setEnabled(false); scheduler.close(); }
    });
    await check('episode and subtitle original backups remain manageable after history deletion without changing source videos or installed sidecars', async () => {
      for (const kind of ['episode', 'subtitle']) {
        const fixture = await backupFixture('success', kind);
        const { current, scheduler, id } = fixture;
        try {
          const video = await hash(fixture.video), target = await hash(fixture.local);
          const history = (await current.list(owner, { q: id })).jobs[0].history;
          await scheduler.removeHistory({ action: 'remove', id, revision: history.revision, confirm: true }, owner);
          const row = await fixture.row();
          assert.equal(row.eligible, true);
          await scheduler.purgeBackups({ action: 'purge', id, revision: row.revision, confirm: true }, owner);
          assert.equal((await fixture.settled()).state, 'purged');
          assert.equal(await hash(fixture.video), video);
          assert.equal(await hash(fixture.local), target);
          assert.equal(await fs.readFile(path.join(fixture.held, 'output.mkv'), 'utf8'), 'held output fixture');
        } finally { await current.setEnabled(false); scheduler.close(); }
      }
    });
    await check('batch purge stops on its first uncertain item and restores only unchanged unattempted ownership', async () => {
      const fixture = await backupFixture('unconfirmed');
      const second = require('node:crypto').randomBytes(16).toString('hex');
      const local = path.join(library, 'unattempted-' + second + '.mkv'), backup = local + '.athena-' + second + '.original';
      await fs.mkdir(backup); await fs.writeFile(path.join(backup, 'original'), 'original backup fixture');
      await fs.writeFile(local, 'accepted backup fixture');
      const secondJob = { ...fixture.job, id: second, source: { provider: '/movies/' + path.basename(local), local },
        target: local, backup: path.join(backup, 'original') };
      await fs.writeFile(path.join(fixture.directory, second + '.json'), JSON.stringify(secondJob));
      try {
        const ids = [fixture.id, second], snapshot = await fixture.current.backupStatuses(ids);
        const file = path.join(fixture.directory, 'batches.json');
        await fixture.current.purgeBackups({ action: 'purge-batch', id: fixture.batchId,
          revision: snapshot.revision, confirm: true }, owner, ids, async () => [{ file, sha256: await hash(file) }]);
        await fixture.settled();
        const result = await fixture.current.backupStatuses(ids);
        assert.equal(result.backups[0].state, 'unconfirmed');
        assert.equal(result.backups[1].state, 'retained');
        assert.equal(fixture.purges(), 1);
        assert.equal(await fs.readFile(path.join(backup, 'original'), 'utf8'), 'original backup fixture');
        const ownership = JSON.parse(await fs.readFile(path.join(fixture.directory, 'backups', second + '.json')));
        assert.equal(ownership.operationId, undefined);
      } finally { await fixture.current.setEnabled(false); fixture.scheduler.close(); }
    });
    await check('backup purge rejects stale revisions, retained containers and competing purge admission without deleting twice', async () => {
      const fixture = await backupFixture('held');
      const { current, scheduler, id } = fixture;
      try {
        const first = await fixture.row();
        await fs.writeFile(fixture.local, 'changed installed movie');
        await assert.rejects(scheduler.purgeBackups({ action: 'purge', id, revision: first.revision, confirm: true }, owner), /changed/);
        assert.equal(fixture.purges(), 0);
        await fs.writeFile(fixture.local, 'accepted backup fixture');
        fixture.containers(JSON.stringify({ ID: 'b'.repeat(12), Names: 'athena-media-' + id, Labels: 'athena.media.job=' + id }));
        const retained = await fixture.row();
        await assert.rejects(scheduler.purgeBackups({ action: 'purge', id, revision: retained.revision, confirm: true }, owner), /containers/);
        fixture.containers('');
        const currentRow = await fixture.row();
        const request = { action: 'purge', id, revision: currentRow.revision, confirm: true };
        const guards = async () => [{ file: path.join(fixture.directory, 'batches.json'),
          sha256: await hash(path.join(fixture.directory, 'batches.json')) }];
        const outcomes = await Promise.allSettled([current.purgeBackups(request, owner, [id], guards),
          current.purgeBackups(request, owner, [id], guards)]);
        assert.equal(outcomes.filter(value => value.status === 'fulfilled').length, 1);
        fixture.release(); await fixture.settled();
        assert.equal(fixture.purges(), 1);
      } finally { fixture.release(); await current.setEnabled(false); scheduler.close(); }
    });
    await check('unconfirmed backup purge remains protected across restart and cannot be retried or erased as settled history', async () => {
      const fixture = await backupFixture('unconfirmed');
      const { current, scheduler, id } = fixture;
      try {
        const retained = await fixture.row();
        await scheduler.purgeBackups({ action: 'purge', id, revision: retained.revision, confirm: true }, owner);
        assert.equal((await fixture.settled()).state, 'unconfirmed');
        const row = (await current.list(owner, { q: id })).jobs[0];
        assert.equal(row.history.removable, false);
        await assert.rejects(scheduler.removeHistory({ action: 'remove', id, revision: row.history.revision, confirm: true }, owner), /unconfirmed/);
        await assert.rejects(scheduler.purgeBackups({ action: 'purge', id, revision: (await fixture.row()).revision, confirm: true }, owner), /confirmed|missing/);
        await current.setEnabled(false);
        const restarted = createWorker({ ...config, state: fixture.directory }, { memoryAvailable,
          command: () => { throw Error('Restart must not replay a purge'); } });
        await restarted.init();
        assert.equal((await restarted.listBackups(owner)).backups[0].state, 'unconfirmed');
        assert.equal(await fs.readFile(fixture.local, 'utf8'), 'accepted backup fixture');
        const ownershipFile = path.join(fixture.directory, 'backups', id + '.json');
        const before = await fs.readFile(ownershipFile, 'utf8');
        const history = (await current.list(owner, { q: id })).jobs[0].history;
        const removed = await scheduler.removeHistory({ action: 'overwrite-clean', id, revision: history.revision, confirm: true }, owner);
        assert.equal(removed.removed, 1);
        assert.equal(await fs.readFile(ownershipFile, 'utf8'), before, 'Override must not rewrite uncertain backup facts');
        assert.equal((await current.listBackups(owner)).backups[0].state, 'unconfirmed');
        assert.equal(await fs.readFile(fixture.local, 'utf8'), 'accepted backup fixture');
        assert.equal(await fs.readFile(path.join(fixture.held, 'output.mkv'), 'utf8'), 'held output fixture');
      } finally { fixture.release(); await current.setEnabled(false); scheduler.close(); }
    });
    await check('overwrite clean after a filesystem refusal leaves the original and durable reconciliation facts untouched', async () => {
      const fixture = await backupFixture('before-unlink');
      try {
        const row = await fixture.row();
        await fixture.scheduler.purgeBackups({ action: 'purge', id: fixture.id, revision: row.revision, confirm: true }, owner);
        assert.equal((await fixture.settled()).state, 'unconfirmed');
        const ownershipFile = path.join(fixture.directory, 'backups', fixture.id + '.json');
        const before = await fs.readFile(ownershipFile, 'utf8');
        const job = (await fixture.current.list(owner, { q: fixture.id })).jobs[0];
        const input = { action: 'overwrite-clean', id: fixture.id, revision: job.history.revision, confirm: true };
        await assert.rejects(fixture.scheduler.removeHistory({ ...input, confirm: false }, owner), /Confirm/);
        await assert.rejects(fixture.scheduler.removeHistory({ ...input, revision: '0'.repeat(64) }, owner), /changed/);
        await fs.writeFile(ownershipFile, JSON.stringify({ ...JSON.parse(before), state: 'pending', operationId: undefined }));
        await assert.rejects(fixture.scheduler.removeHistory(input, owner), /unconfirmed/,
          'History-only override cannot bypass unconfirmed acceptance ownership');
        await fs.writeFile(ownershipFile, before);
        assert.equal((await fixture.scheduler.removeHistory(input, owner)).removed, 1);
        await assert.rejects(fixture.current.read(fixture.id), { status: 404 });
        assert.equal(await fs.readFile(fixture.original, 'utf8'), 'original backup fixture');
        assert.equal(await fs.readFile(ownershipFile, 'utf8'), before);
        assert.equal((await fixture.row()).state, 'unconfirmed');
      } finally { fixture.scheduler.close(); }
    });
    await integrationCheck('purge all spans backup pages, preserves protected originals and rejects changed global selections', async () => {
      const fixture = await backupFixture();
      try {
        const originals = [];
        for (let index = 0; index < 31; index++) {
          const id = index.toString(16).padStart(32, 'f'), local = path.join(library, id + '.mkv');
          const original = path.join(local + '.athena-' + id + '.original', 'original');
          await fs.mkdir(path.dirname(original));
          await fs.writeFile(original, 'original backup fixture');
          await fs.writeFile(local, 'accepted backup fixture');
          await fs.writeFile(path.join(fixture.directory, id + '.json'), JSON.stringify({ ...fixture.job, id,
            status: index === 30 ? 'review' : 'accepted', target: local, backup: original,
            source: { local, provider: '/movies/' + path.basename(local) } }));
          originals.push(original);
        }
        const evidence = await fixture.current.listBackups(owner);
        assert.equal(evidence.backups.length, 30);
        assert.equal(evidence.total, 32);
        await assert.rejects(fixture.scheduler.purgeBackups({ action: 'purge-all', revision: '0'.repeat(64), confirm: true }, owner), /changed/);
        const ack = await fixture.scheduler.purgeBackups({ action: 'purge-all', revision: evidence.allRevision, confirm: true }, owner);
        assert.equal(ack.selected, 31); assert.equal(ack.protected, 1);
        await fixture.settled();
        for (const original of [fixture.original, ...originals.slice(0, -1)]) {
          await assert.rejects(fs.lstat(original), { code: 'ENOENT' });
        }
        assert.equal(await fs.readFile(originals.at(-1), 'utf8'), 'original backup fixture');
        assert.equal(await fs.readFile(fixture.local, 'utf8'), 'accepted backup fixture');
      } finally { fixture.scheduler.close(); }
    });
    await check('stale cleanup removes only settled receipts with all referenced files gone and never bypasses review guards', async () => {
      const directory = path.join(root, 'stale-history');
      const empty = path.join(root, 'empty-media-root');
      await fs.mkdir(empty);
      const current = createWorker({ ...config, state: directory,
        roots: [...config.roots, { provider: '/empty', local: empty, host: '/host/empty' }] },
      { command: async () => ({ stdout: '' }) });
      await current.init();
      const scheduler = createBatches(directory, { worker: current, timers: false });
      await scheduler.init();
      const gone = path.join(library, 'gone.mkv'), missingOutput = path.join(scratch, 'missing-review');
      const ids = ['1', '2', '3', '4'].map(value => value.repeat(32));
      const sourceBefore = await hash(source);
      try {
        for (const [index, id] of ids.entries()) {
          await fs.writeFile(path.join(directory, id + '.json'), JSON.stringify({
            id, owner, title: 'Stale fixture', operation: 'remux', profile: 'cpu',
            status: index === 2 ? 'review' : 'accepted', createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
            source: { provider: index === 3 ? '/empty/gone.mkv' : '/movies/gone.mkv',
              local: index === 3 ? path.join(empty, 'gone.mkv') : index === 1 ? source : gone },
            target: index === 3 ? path.join(empty, 'gone.mkv') : gone, directory: missingOutput,
          }));
        }
        const data = await current.list(owner, {});
        const result = await scheduler.removeHistory({ action: 'clear-stale', revision: data.historyRevision, confirm: true }, owner);
        assert.equal(result.removed, 1); assert.equal(result.protected, 3);
        await assert.rejects(current.read(ids[0]), { status: 404 });
        assert(await current.read(ids[1]));
        assert(await current.read(ids[3]), 'An empty root cannot prove its missing files were deleted');
        const review = (await current.list(owner, { q: ids[2] })).jobs[0];
        await assert.rejects(scheduler.removeHistory({ action: 'overwrite-clean', id: review.id,
          revision: review.history.revision, confirm: true }, owner), /Held output/);
        assert.equal(await hash(source), sourceBefore, 'Existing files remain unchanged');
      } finally { scheduler.close(); }
    });
    await check('review, interrupted acceptance, failed retained output and symbolic backup evidence stay protected', async () => {
      const fixture = await backupFixture();
      const { current, scheduler, id } = fixture;
      try {
        for (const status of ['review', 'interrupted', 'failed', 'canceled']) {
          await fs.writeFile(path.join(fixture.directory, id + '.json'), JSON.stringify({ ...fixture.job, status }));
          const row = await fixture.row();
          assert.equal(row.eligible, false);
          await assert.rejects(scheduler.purgeBackups({ action: 'purge', id, revision: row.revision, confirm: true }, owner), /Unsettled|unconfirmed|acceptance/);
        }
        await fs.writeFile(path.join(fixture.directory, id + '.json'), JSON.stringify(fixture.job));
        const lstat = fs.lstat;
        fs.lstat = async (file, options) => file === fixture.original ? { isSymbolicLink: () => true } : lstat(file, options);
        try {
          const row = await fixture.row();
          assert.equal(row.eligible, false); assert.equal(row.state, 'changed');
          assert.match(row.reason, /symbolic/);
        } finally { fs.lstat = lstat; }
        assert.equal(fixture.purges(), 0);
        assert.equal(await fs.readFile(fixture.original, 'utf8'), 'original backup fixture');
      } finally { await current.setEnabled(false); scheduler.close(); }
    });
    await check('backup proxy requires exact confirmation and treats checking as acknowledgement, never completed deletion', async () => {
      const integrations = { mediaWorkerUrl: 'http://fixture.invalid', mediaWorkerToken: 'd'.repeat(64) };
      const input = { action: 'purge', id: 'a'.repeat(32), revision: 'b'.repeat(64), confirm: true };
      const original = global.fetch;
      let calls = 0, value = { operationId: 'c'.repeat(32), state: 'checking', selected: 1, protected: 0,
        currentFilesPreserved: true, heldOutputsPreserved: true };
      global.fetch = async (url, options) => {
        calls++;
        assert.equal(url, integrations.mediaWorkerUrl + '/backups');
        assert.equal(options.headers['X-Media-Owner'], owner);
        assert.equal(options.headers['X-Media-Confirm'], 'true');
        assert.deepEqual(JSON.parse(options.body), input);
        return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
      };
      try {
        await assert.rejects(processing.purgeBackups({ ...input, confirm: false }, integrations, owner), { code: 'MEDIA_INVALID_INPUT' });
        assert.equal(calls, 0);
        assert.equal((await processing.purgeBackups(input, integrations, owner)).state, 'checking');
        for (const change of [{ state: 'purged' }, { selected: 0 }, { heldOutputsPreserved: false }, { operationId: null }]) {
          const previous = value; value = { ...previous, ...change };
          await assert.rejects(processing.purgeBackups(input, integrations, owner), { code: 'MEDIA_UPSTREAM' });
          value = previous;
        }
      } finally { global.fetch = original; }
    });
    await check('shared backup controls stay confirmed, labelled and blocked across remounts after unknown outcomes', async () => {
      const id = 'a'.repeat(32), revision = 'b'.repeat(64);
      const backup = { id, revision, state: 'retained', eligible: true, bytes: 23, location: '/movies/fixture/original', reason: null };
      assert.doesNotMatch(view.renderBackup(backup), /data-mp-backup/);
      assert.match(view.backupControl(backup), /Purge backup/);
      assert.match(view.renderBackup(backup), /23 B measured/);
      assert.match(view.renderBackup({ ...backup, bytes: null }), /Size unavailable/);
      assert.match(batchView.backupsView({ backups: [backup] }), /Purge backup/);
      assert.match(view.backupControl({ ...backup, state: 'unconfirmed', eligible: false }), /disabled/);
      assert.match(view.renderBackup({ ...backup, state: 'checking', eligible: false }), /<progress/);
      assert.doesNotMatch(view.renderBackup({ ...backup, state: 'checking', eligible: false }), /progress[^>]* value=/);
      const handlers = new Map(), panel = { innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
      const element = { isConnected: true, querySelector: selector => selector === '[data-mp-panel]' ? panel : null,
        querySelectorAll: () => [], addEventListener: (name, callback) => handlers.set(name, callback),
        removeEventListener: name => handlers.delete(name) };
      let approved = false, writes = 0;
      const controller = view.createController({ confirmImpl: () => approved, fetchImpl: async (_url, options) => {
        if (options.method === 'POST') { writes++; throw Error('Planted loss of purge acknowledgement'); }
        return { ok: true, json: async () => ({ jobs: [], capabilities: { profile: 'cpu', operations: [] }, activity: { busy: false, kind: null } }) };
      } });
      const actionScope = {};
      const click = async () => {
        const control = { disabled: false, dataset: { mpBackup: 'purge', mpId: id, mpRevision: revision } };
        await handlers.get('click')({ target: { closest: selector => selector === '[data-mp-backup]' ? control : null } });
      };
      await controller.mount(element, { configured: true, actionScope, csrfToken: async () => 'fixture' });
      await click(); assert.equal(writes, 0, 'No irreversible purge without browser confirmation');
      approved = true; await click(); assert.equal(writes, 1);
      assert.equal(actionScope.mediaProcessing.backupUnknown, true);
      await controller.mount(element, { configured: true, actionScope, csrfToken: async () => 'fixture' });
      await click(); assert.equal(writes, 1, 'Tab remount must not unlock unknown purge');
    });
    await check('acceptance acknowledges durable pending work, preserves uncertain installations and never replays them or clears their history', async () => {
      for (const mode of ['success', 'unknown', 'disable']) {
        const local = path.join(library, 'async-' + mode + '.mkv'), id = String(workers.length).padStart(32, 'e');
        const directory = path.join(scratch, id), stateDirectory = path.join(root, 'acceptance-' + mode);
        await fs.writeFile(local, 'original fixture ' + mode);
        await fs.mkdir(directory);
        const output = path.join(directory, 'output.mkv');
        await fs.writeFile(output, 'reviewed installation ' + mode);
        let started, release;
        const installing = new Promise(resolve => { started = resolve; });
        const current = createWorker({ ...config, state: stateDirectory }, {
          command: async (file, args, options) => {
            assert.equal(file, 'python3', 'Acceptance must not send processor stop or cleanup commands');
            await new Promise((resolve, reject) => {
              release = resolve;
              options.signal.addEventListener('abort', () => reject(Error('Planted installer abort')), { once: true });
              started();
            });
            options.signal.throwIfAborted();
            const result = await command(file, args);
            if (mode === 'unknown') throw Error('Planted lost acknowledgement after installation');
            return result;
          },
        });
        await current.init();
        const sourceSha256 = await hash(local), outputSha256 = await hash(output);
        const receipt = { id, owner, title: 'Async fixture', operation: 'transcode', status: 'review', profile: 'cpu',
          createdAt: '2026-11-20T12:00:00Z', finishedAt: '2026-11-20T13:00:00Z', directory, target: local,
          source: { provider: '/movies/async-' + mode + '.mkv', local },
          result: { output: 'output.mkv', sourceSha256, outputSha256, outputBytes: (await fs.stat(output)).size } };
        await fs.writeFile(path.join(stateDirectory, id + '.json'), JSON.stringify(receipt));
        const acknowledged = await current.review(id, 'accept', outputSha256, owner);
        assert.equal(acknowledged.status, 'accepting');
        assert.equal(acknowledged.percent, null);
        assert.match(acknowledged.message, /not yet confirmed/);
        await installing;
        assert.equal(JSON.parse(await fs.readFile(path.join(stateDirectory, id + '.json'), 'utf8')).status, 'accepting');
        await assert.rejects(current.review(id, 'accept', outputSha256, owner), /active/);
        await assert.rejects(current.removeHistory({ id, action: 'remove', revision: 'a'.repeat(64), confirm: true }, owner,
          async () => {}), /still active/);
        if (mode === 'disable') await current.setEnabled(false);
        else release();
        const settled = await wait(id, mode === 'success' ? 'accepted' : 'interrupted', current);
        if (mode === 'success') {
          assert.equal(await hash(local), outputSha256);
          assert.equal(await hash(path.join(settled.backup)), sourceSha256);
          await assert.rejects(fs.stat(output), { code: 'ENOENT' });
        } else {
          assert.equal(await hash(output), outputSha256);
          assert.equal((await current.list(owner))[0].history.removable, false);
          if (mode === 'unknown') {
            assert.equal(await hash(local), outputSha256, 'An installed file is not proof that its receipt was finalized');
            assert.equal(await hash(settled.backup), sourceSha256);
            await assert.rejects(current.start({ ...input, source: receipt.source.provider }, owner), /unresolved receipt/);
          } else assert.equal(await hash(local), sourceSha256);
        }
      }
    });
    await integrationCheck('real worker and application history endpoints enforce auth/CSRF/confirmation and permanently remove only receipts', async () => {
      const express = require('express'), token = 'd'.repeat(64), directory = path.join(root, 'history-http-state');
      const configFile = path.join(root, 'history-http-config.json');
      await fs.writeFile(configFile, JSON.stringify({ ...config, state: directory }));
      let finishInstallation;
      const workerServer = await serve(configFile, token, { port: 0, host: '127.0.0.1',
        workerOptions: { command: async (file, args) => {
          if (file === 'python3') {
            await new Promise(resolve => { finishInstallation = resolve; });
            return command(file, args);
          }
          assert.deepEqual(args, ['container', 'ls', '--all', '--format', '{{json .}}']); return { stdout: '' };
        } } });
      const workerUrl = 'http://127.0.0.1:' + workerServer.address().port;
      const integrations = { mediaWorkerUrl: workerUrl, mediaWorkerToken: token };
      const id = 'a'.repeat(32), receiptFile = path.join(directory, id + '.json');
      await fs.writeFile(receiptFile, JSON.stringify({ id, owner, operation: 'transcode', title: 'HTTP history fixture',
        status: 'failed', source: { provider: input.source }, createdAt: '2026-11-20T12:00:00Z', finishedAt: '2026-11-20T13:00:00Z' }));
      const app = express(); app.use(express.json());
      app.use((req, _res, next) => { req.session = { username: 'operator' }; next(); });
      const requireAuth = (req, res, next) => req.headers['x-fixture-user'] === 'operator' ? next() : res.status(401).end();
      const verifyCsrf = (req, res, next) => req.headers['x-csrf-token'] === 'fixture-csrf' ? next() : res.status(403).end();
      let audited;
      const sourceCode = await fs.readFile(path.join(__dirname, '..', 'server.js'), 'utf8');
      const route = sourceCode.slice(sourceCode.indexOf("app.get('/api/curator/processing/backups'"),
        sourceCode.indexOf("app.post('/api/curator/catalogue'"));
      assert(route.includes('mediaProcessing.historyAction') && route.includes('verifyCsrf') && route.includes('dal.audit.log'));
      new Function('app', 'requireAuth', 'verifyCsrf', 'frostIngestLimiter', 'mediaProcessing', 'mediaProcessingIntegrations',
        'mediaProcessingOwner', 'mediaProcessingError', 'dal', route)(app, requireAuth, verifyCsrf, (_req, _res, next) => next(),
        processing, () => integrations, () => owner,
        (_req, res, error) => res.status(error.code === 'MEDIA_BUSY' ? 409 : 400).json({ error: error.message, retry: false }),
        { audit: { log: (...args) => { audited = args; } } });
      const server = app.listen(0, '127.0.0.1');
      if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
      const url = 'http://127.0.0.1:' + server.address().port + '/api/curator/processing/history/action';
      const headers = { 'Content-Type': 'application/json', 'x-fixture-user': 'operator', 'X-CSRF-Token': 'fixture-csrf' };
      try {
        const backupUrl = url.replace('/history/action', '/backups');
        assert.equal((await fetch(backupUrl)).status, 401);
        assert.deepEqual((await (await fetch(backupUrl, { headers })).json()).backups, []);
        const purge = { action: 'purge', id, revision: 'a'.repeat(64), confirm: true };
        assert.equal((await fetch(backupUrl, { method: 'POST', headers: { ...headers, 'X-CSRF-Token': '' },
          body: JSON.stringify(purge) })).status, 403);
        assert.equal((await fetch(backupUrl, { method: 'POST', headers,
          body: JSON.stringify({ ...purge, confirm: false }) })).status, 400);
        const data = await processing.history({}, integrations, owner);
        const input = { action: 'remove', id, revision: data.jobs[0].history.revision, confirm: true };
        assert.equal((await fetch(workerUrl + '/history/action', { method: 'POST', body: JSON.stringify(input) })).status, 401);
        assert.equal((await fetch(workerUrl + '/history/action', { method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'X-Media-Owner': owner }, body: JSON.stringify(input) })).status, 400);
        assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).status, 401);
        assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'X-CSRF-Token': '' }, body: JSON.stringify(input) })).status, 403);
        assert.equal((await fetch(url, { method: 'POST', headers, body: JSON.stringify({ ...input, confirm: false }) })).status, 400);
        const before = await hash(source);
        const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { removed: 1, protected: 0, filesPreserved: true });
        assert.equal((await processing.history({}, integrations, owner)).total, 0);
        await assert.rejects(fs.stat(receiptFile), { code: 'ENOENT' });
        assert.equal(await hash(source), before);
        assert.equal(audited[1], 'media.history.remove');
        const acceptanceId = 'b'.repeat(32), local = path.join(library, 'http-accept.mkv');
        const heldDirectory = path.join(scratch, acceptanceId), output = path.join(heldDirectory, 'output.mkv');
        await fs.writeFile(local, 'original HTTP acceptance fixture');
        await fs.mkdir(heldDirectory); await fs.writeFile(output, 'reviewed HTTP acceptance fixture');
        const sourceSha256 = await hash(local), outputSha256 = await hash(output);
        await fs.writeFile(path.join(directory, acceptanceId + '.json'), JSON.stringify({
          id: acceptanceId, owner, operation: 'transcode', title: 'HTTP acceptance fixture', status: 'review', profile: 'cpu',
          createdAt: '2026-11-20T12:00:00Z', finishedAt: '2026-11-20T13:00:00Z', target: local, directory: heldDirectory,
          source: { provider: '/movies/http-accept.mkv', local },
          result: { output: 'output.mkv', sourceSha256, outputSha256, outputBytes: (await fs.stat(output)).size },
        }));
        const acknowledgement = await processing.action({ id: acceptanceId, action: 'accept', sha256: outputSha256, confirm: true },
          integrations, owner);
        assert.equal(acknowledgement.status, 'accepting', 'HTTP must acknowledge pending work, not await the installer');
        assert.equal((await processing.jobs(integrations, owner)).jobs[0].status, 'accepting');
        assert.equal(await hash(local), sourceSha256);
        for (let attempt = 0; !finishInstallation && attempt < 200; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
        assert(finishInstallation, 'The held installer must actually run');
        finishInstallation();
        let accepted;
        for (let attempt = 0; attempt < 200; attempt++) {
          accepted = (await processing.jobs(integrations, owner)).jobs[0];
          if (accepted.status === 'accepted') break;
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.equal(accepted.status, 'accepted');
        assert.equal(await hash(local), outputSha256);
        assert.equal(await hash(path.join(local + '.athena-' + acceptanceId + '.original', 'original')), sourceSha256);
      } finally {
        finishInstallation?.();
        await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => workerServer.close(resolve))]);
      }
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
    await check('HDR jobs stay CPU-only even under an NVENC setting and retain video review destinations', async () => {
      const gpu = createWorker({ ...config, profile: 'nvenc-1080-sdr' }, { command, launch, memoryAvailable });
      for (const operation of ['hdr-transcode', 'hdr-to-sdr']) {
        const before = calls.length;
        const job = await gpu.start({ ...input, operation }, owner);
        const held = await wait(job.id, 'review', gpu);
        assert.equal(held.profile, 'cpu');
        assert.equal((await gpu.read(job.id)).target, source);
        const created = calls.slice(before).find(call => call.file === 'docker' && call.args[0] === 'create');
        assert(created);
        assert(!created.args.includes('--gpus'));
        assert(!calls.slice(before).some(call => call.file === 'nvidia-smi'));
        await gpu.review(job.id, 'decline', held.result.outputSha256, owner);
      }
    });
    await check('resource reserve failures during preparation never start a processor or yield review output', async () => {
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
        assert(memoryReads >= 2, 'The low-memory observation must actually execute');
        assert(['canceled', 'failed'].includes(terminal.status),
          'The monitor may cancel, or the pre-launch recheck may refuse first');
        if (terminal.status === 'canceled') assert.match(terminal.message, /memory reserve/);
        assert.equal(terminal.result, undefined);
        assert(!calls.some(call => call.args[0] === 'create' && call.args.includes('athena-media-' + job.id)));
        assert.equal(launchCount, before);
      } finally { global.setInterval = previous; }
    });
    const finalizationFixture = async run => {
      const originalInterval = global.setInterval, originalTimeout = global.setTimeout;
      const originalLstat = fs.lstat;
      let monitor, deadline, child, started, gpuPending, releaseGpu, cleanupPending, releaseCleanup;
      let validationPending, releaseValidation, validationHeld = false;
      const cleanupWaiters = [];
      let gpuMode = 'healthy', cleanupMode = 'healthy', gpuReads = 0, removals = 0, concurrentRemovals = 0, maximumRemovals = 0;
      const launched = new Promise(resolve => { started = resolve; });
      const bounded = async (promise, label) => {
        let timer;
        try {
          return await Promise.race([promise, new Promise((_, reject) => {
            timer = originalTimeout(() => reject(Error('Fixture timed out: ' + label)), 5000);
          })]);
        } finally { clearTimeout(timer); }
      };
      global.setInterval = callback => { monitor = callback; return originalInterval(() => {}, 3600000); };
      global.setTimeout = (callback, duration, ...args) => {
        if (duration >= 3600000) deadline = callback;
        return originalTimeout(callback, duration, ...args);
      };
      const fixture = createWorker({ ...config, profile: 'nvenc-1080-sdr',
        state: path.join(root, 'finalization-' + workers.length) }, {
        memoryAvailable,
        command: async (file, args) => {
          if (file === 'nvidia-smi') {
            gpuReads++;
            if (gpuMode === 'pending') {
              return new Promise((resolve, reject) => {
                releaseGpu = failure => failure ? reject(Error('Planted GPU observation failure')) : resolve({ stdout: '100, 0\n' });
                gpuPending?.();
              });
            }
            if (gpuMode === 'failure') throw Error('Planted GPU observation failure');
            return { stdout: (gpuMode === 'low' ? '100' : '2000') + ', 0\n' };
          }
          assert.equal(file, 'docker');
          if (args[0] === 'rm') {
            assert.equal(args.at(-1), 'athena-media-' + job.id);
            removals++; concurrentRemovals++; maximumRemovals = Math.max(maximumRemovals, concurrentRemovals);
            try {
              if (cleanupMode === 'pending') await new Promise(resolve => {
                cleanupWaiters.push(resolve);
                releaseCleanup = () => { for (const waiter of cleanupWaiters.splice(0)) waiter(); };
                cleanupPending?.();
              });
              if (cleanupMode === 'failure') throw Error('Planted cleanup failure');
              if ((cleanupMode === 'limit-once' && removals === 1)
                  || (cleanupMode === 'limit-twice' && removals <= 2)) {
                throw Object.assign(Error('spawn docker EAGAIN'), { code: 'EAGAIN' });
              }
              if (cleanupMode === 'absent') throw Object.assign(Error('Already removed'), { stderr: 'No such container' });
              if (child) { const closing = child; child = null; closing.emit('close', 143); }
            } finally { concurrentRemovals--; }
          }
          return { stdout: '' };
        },
        launch: () => {
          child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
          started(); return child;
        },
      });
      let job;
      fs.lstat = async (file, ...args) => {
        if (validationHeld && job && file === path.join(scratch, job.id, 'output.mkv')) {
          await new Promise(resolve => { releaseValidation = resolve; validationPending(); });
        }
        return originalLstat(file, ...args);
      };
      try {
        await fixture.init();
        job = await fixture.start(input, owner, undefined, undefined, undefined,
          { ...DEFAULT_POLICY, maxRuntimeHours: 1 });
        await bounded(launched, 'processor launch');
        const originalHash = await hash(source);
        const directory = path.join(scratch, job.id), output = path.join(directory, 'output.mkv');
        await fs.writeFile(output, 'inert verified output');
        const result = { output: 'output.mkv', sourceSha256: await hash(source), outputSha256: await hash(output),
          sourceBytes: (await fs.stat(source)).size, outputBytes: (await fs.stat(output)).size, metrics: {} };
        await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(result));
        const finish = (exit = 0) => {
          assert(child, 'Processor must still be active at the injected exit');
          const closing = child; child = null;
          closing.stdout.end('{"phase":"review","percent":100}\n'); closing.stderr.end(); closing.emit('close', exit);
        };
        await bounded(run({ fixture, job, result, finish, exited: () => child.emit('exit', 0),
          monitor: () => monitor(), deadline: () => deadline(),
          settle: async () => {
            for (let count = 0; count < 200; count++) {
              const terminal = await fixture.read(job.id);
              if (['review', 'failed', 'canceled'].includes(terminal.status)) return terminal;
              await new Promise(resolve => setTimeout(resolve, 5));
            }
            throw Error('Fixture did not persist a terminal receipt');
          },
          holdValidation: () => { validationHeld = true; return new Promise(resolve => { validationPending = resolve; }); },
          releaseValidation: () => { validationHeld = false; releaseValidation(); },
          changeResult: change => fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ ...result, ...change })),
          observeGpu: mode => {
            gpuMode = mode;
            const pending = new Promise(resolve => { gpuPending = resolve; });
            monitor(); return pending;
          },
          releaseGpu: failure => releaseGpu(failure),
          holdCleanup: () => { cleanupMode = 'pending'; return new Promise(resolve => { cleanupPending = resolve; }); },
          releaseCleanup: () => releaseCleanup(), cleanupMode: mode => { cleanupMode = mode; },
          counts: () => ({ gpuReads, removals, maximumRemovals }) }), 'finalization control');
        assert.equal(await hash(source), originalHash, 'Every terminal path must preserve the original');
      } finally {
        validationHeld = false; releaseValidation?.(); releaseGpu?.(true); releaseCleanup?.();
        fs.lstat = originalLstat;
        global.setInterval = originalInterval; global.setTimeout = originalTimeout;
      }
    };
    await check('GPU observations completing after processor exit cannot cancel verified output or race its cleanup', async () => {
      for (const failure of [false, true]) await finalizationFixture(async control => {
        await control.observeGpu('pending');
        control.finish();
        control.cleanupMode('absent');
        control.releaseGpu(failure);
        const held = await control.settle();
        assert.equal(held.status, 'review', held.message);
        assert.equal(held.result.outputSha256, control.result.outputSha256);
        assert.equal(control.counts().maximumRemovals, 1);
        assert.equal(control.counts().removals, 1);
        await assert.rejects(fs.stat(path.join(scratch, control.job.id, 'source')), { code: 'ENOENT' });
      });
    });
    await check('completed work stays non-review until cleanup; queued monitor/deadline callbacks cannot stop it', async () => {
      await finalizationFixture(async control => {
        const validating = control.holdValidation();
        const cleaning = control.holdCleanup();
        control.finish();
        await validating;
        const initialReads = control.counts().gpuReads;
        control.monitor(); control.deadline();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(control.counts().gpuReads, initialReads, 'Validation must not start a new resource observation');
        assert.equal(control.counts().removals, 0, 'Queued processing guards cannot abort output validation');
        control.releaseValidation();
        await cleaning;
        const before = await control.fixture.read(control.job.id);
        assert.notEqual(before.status, 'review'); assert.equal(before.result, undefined);
        const reads = control.counts().gpuReads;
        control.monitor(); control.deadline();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(control.counts().gpuReads, reads, 'No observation may start after processor exit');
        assert.equal(control.counts().removals, 1, 'No late stop may race cleanup');
        control.releaseCleanup();
        assert.equal((await wait(control.job.id, 'review', control.fixture)).result.outputSha256, control.result.outputSha256);
      });
    });
    await check('attached process exit stops resource observers before delayed pipe closure without promoting unchecked output', async () => {
      await finalizationFixture(async control => {
        await control.observeGpu('pending');
        control.exited();
        control.releaseGpu(true);
        await new Promise(resolve => setImmediate(resolve));
        const reads = control.counts().gpuReads;
        control.monitor(); control.deadline();
        assert.equal(control.counts().gpuReads, reads);
        assert.equal(control.counts().removals, 0);
        assert.equal((await control.fixture.read(control.job.id)).result, undefined);
        assert.equal(control.fixture.busy(), true);
        control.finish();
        assert.equal((await control.settle()).status, 'review');
      });
    });
    await check('spawn process-limit failures cannot leave a sticky admission lock after final removal is confirmed or promote canceled output', async () => {
      for (const mode of ['limit-once', 'limit-twice']) await finalizationFixture(async control => {
        control.cleanupMode(mode);
        void control.observeGpu('failure');
        if (mode === 'limit-twice') {
          for (let count = 0; control.counts().removals < 2 && count < 200; count++) {
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          assert.equal(control.counts().removals, 2);
          control.finish();
        }
        const terminal = await control.settle();
        assert.equal(terminal.status, 'canceled');
        assert.match(terminal.message, /capacity could not be observed/);
        assert.equal(terminal.result, undefined);
        assert.equal(control.fixture.busy(), false);
        assert.equal(control.counts().maximumRemovals, 1);
        assert.equal(control.counts().removals, mode === 'limit-once' ? 2 : 3);
        assert.equal(await hash(path.join(scratch, control.job.id, 'output.mkv')), control.result.outputSha256);
        await assert.rejects(control.fixture.preview(control.job.id, owner), /No retained review/);
      });
    });
    await check('active GPU limits and observation failures still cancel only their processor and never promote output', async () => {
      for (const mode of ['low', 'failure']) await finalizationFixture(async control => {
        void control.observeGpu(mode);
        const canceled = await wait(control.job.id, 'canceled', control.fixture);
        assert.equal(canceled.result, undefined);
        assert.match(canceled.message, mode === 'low' ? /GPU reserve/ : /capacity could not be observed/);
        assert.equal(control.counts().maximumRemovals, 1);
      });
    });
    await check('failed processors and physically mismatched output evidence never reach review; absent cleanup targets are confirmed', async () => {
      for (const mode of ['exit', 'bytes', 'hash']) await finalizationFixture(async control => {
        if (mode === 'bytes') await control.changeResult({ outputBytes: control.result.outputBytes + 1 });
        if (mode === 'hash') await control.changeResult({ outputSha256: '0'.repeat(64) });
        control.finish(mode === 'exit' ? 1 : 0);
        const terminal = await control.settle();
        assert.equal(terminal.status, 'failed', 'Invalid producer/output evidence must not be promoted');
        assert.equal(terminal.result, undefined);
      });
      await finalizationFixture(async control => {
        control.cleanupMode('absent'); control.finish();
        assert.equal((await wait(control.job.id, 'review', control.fixture)).result.outputSha256, control.result.outputSha256);
        assert.equal(control.counts().removals, 1);
      });
    });
    await check('cleanup failure withholds verified output and admission', async () => {
      await finalizationFixture(async control => {
        control.cleanupMode('failure'); control.finish();
        const failed = await control.settle();
        await assert.rejects(control.fixture.removeHistory({ action: 'remove', id: control.job.id,
          revision: 'a'.repeat(64), confirm: true }, owner, async () => {}), /still active/,
        'A live cleanup fault must not become removable merely because the receipt says failed');
        assert.equal(failed.status, 'failed');
        assert.match(failed.message, /cleanup or persistence not confirmed/);
        assert.equal(failed.result, undefined);
        await assert.rejects(control.fixture.preview(control.job.id, owner), /No retained review/);
        await assert.rejects(control.fixture.start({ ...input, operation: 'remux' }, owner), /already active/);
      });
    });
    await check('cancellation during cleanup shares removal and cannot promote output', async () => {
      await finalizationFixture(async control => {
        const cleaning = control.holdCleanup(); control.finish(); await cleaning;
        const canceled = control.fixture.cancel(control.job.id, owner);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(control.counts().removals, 1);
        control.releaseCleanup();
        assert.equal((await canceled).status, 'canceled');
        assert.equal((await control.fixture.read(control.job.id)).result, undefined);
        assert.equal(control.counts().maximumRemovals, 1);
      });
    });
    await check('processor exit during an in-flight user stop waits for removal without starting competing cleanup', async () => {
      await finalizationFixture(async control => {
        const cleaning = control.holdCleanup();
        const canceled = control.fixture.cancel(control.job.id, owner);
        await cleaning;
        control.finish();
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal((await control.fixture.read(control.job.id)).finishedAt, undefined,
          'Removal still pending must not produce a finished receipt');
        control.releaseCleanup();
        assert.equal((await canceled).status, 'canceled');
        assert.equal(control.counts().removals, 1);
        assert.equal(control.counts().maximumRemovals, 1);
        assert.equal((await control.fixture.read(control.job.id)).result, undefined);
      });
    });
    await check('stop addresses only the current job container and produces a persistent canceled receipt', async () => {
      keepRunning = true;
      const before = launchCount;
      const next = await worker.start(input, owner);
      await wait(next.id, 'running');
      for (let count = 0; count < 200 && launchCount === before; count++) await new Promise(resolve => setTimeout(resolve, 5));
      const result = await worker.cancel(next.id, 'c'.repeat(64));
      assert.equal(result.status, 'canceled');
      assert(calls.some(call => call.args[0] === 'rm' && call.args.at(-1) === 'athena-media-' + next.id));
      assert.equal(await fs.readFile(source, 'utf8'), 'reviewed smaller fixture');
    });
    await check('module disable cancels active work and refuses subsequent launches without touching source', async () => {
      const before = launchCount;
      const job = await worker.start(input, owner);
      await wait(job.id, 'running');
      for (let count = 0; count < 200 && launchCount === before; count++) await new Promise(resolve => setTimeout(resolve, 5));
      assert.deepEqual(await worker.setEnabled(false), { enabled: false });
      assert.equal((await worker.read(job.id)).status, 'canceled');
      await assert.rejects(worker.start(input, owner), /disabled/);
      assert.equal(launchCount, before + 1);
      assert.equal(await fs.readFile(source, 'utf8'), 'reviewed smaller fixture');
      await worker.setEnabled(true);
    });
    await check('jobs pin policy into both execution layers; repeated progress cannot evade the stall guard and an optional deadline stops only its job', async () => {
      const originalInterval = global.setInterval, originalTimeout = global.setTimeout;
      let monitor, deadlineCallback, elapsed = 0;
      const timers = [];
      global.setInterval = callback => { monitor = callback; return originalInterval(() => {}, 3600000); };
      global.setTimeout = (callback, duration, ...args) => {
        if (duration >= 3600000) { timers.push(duration); deadlineCallback = callback; }
        return originalTimeout(callback, duration, ...args);
      };
      const guarded = createWorker({ ...config, state: path.join(root, 'policy-state') }, {
        command, launch, memoryAvailable, clock: () => elapsed,
      });
      const launched = async before => {
        for (let count = 0; count < 200 && launchCount === before; count++) {
          await new Promise(resolve => originalTimeout(resolve, 5));
        }
        assert(launchCount > before, 'Processor must really start');
      };
      try {
        await guarded.init();
        const before = launchCount;
        const policy = { ...DEFAULT_POLICY, maxRuntimeHours: 12, stallMinutes: 2, inputReadRate: 4 };
        const job = await guarded.start(input, owner, undefined, undefined, undefined, policy);
        policy.maxRuntimeHours = 1;
        policy.inputReadRate = 2;
        await launched(before);
        assert.equal((await guarded.read(job.id)).limits.maxRuntimeHours, 12, 'Policy is pinned, not a mutable reference');
        assert.equal((await guarded.read(job.id)).limits.inputReadRate, 4, 'Pacing changes affect future starts only');
        assert.deepEqual(timers, [12 * 3600000]);
        const args = calls.findLast(call => call.args[0] === 'create').args;
        assert(args.includes('MEDIA_MAX_RUNTIME_SECONDS=43200'));
        assert(args.includes('MEDIA_STALL_SECONDS=120'));
        assert(args.includes('MEDIA_INPUT_READ_RATE=4'));
        runningChild.stdout.write('{"phase":"encoding","processed":100,"percent":99}\n');
        elapsed = 119000; monitor();
        await new Promise(resolve => originalTimeout(resolve, 20));
        assert.equal((await guarded.read(job.id)).status, 'running');
        runningChild.stdout.write('{"phase":"encoding","processed":101,"percent":99}\n');
        elapsed = 238000; monitor();
        await new Promise(resolve => originalTimeout(resolve, 20));
        assert.equal((await guarded.read(job.id)).status, 'running', 'Real advancement works beyond capped percent');
        runningChild.stdout.write('{"phase":"encoding","processed":101,"percent":99}\n');
        elapsed = 240000; monitor();
        assert.match((await wait(job.id, 'canceled', guarded)).message, /No measurable processing progress/);

        const nextBefore = launchCount;
        const next = await guarded.start({ ...input, operation: 'remux' }, owner, undefined, undefined, undefined,
          { ...DEFAULT_POLICY, maxRuntimeHours: 1 });
        await launched(nextBefore);
        deadlineCallback();
        assert.match((await wait(next.id, 'canceled', guarded)).message, /configured 1-hour deadline/);

        timers.length = 0;
        const lastBefore = launchCount;
        const unlimited = await guarded.start({ ...input, operation: 'compatibility' }, owner);
        await launched(lastBefore);
        assert.deepEqual(timers, [], 'No hidden eight-hour timer remains');
        assert(calls.findLast(call => call.args[0] === 'create').args.includes('MEDIA_MAX_RUNTIME_SECONDS=0'));
        await guarded.cancel(unlimited.id, owner);
      } finally { global.setInterval = originalInterval; global.setTimeout = originalTimeout; }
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
      assert.deepEqual(processing.chooseSidecar([{ subtitles: [track('de', '/movies/German.srt')] }], 'nl', 'translate', 'de'),
        { subtitle: '/movies/German.srt', subtitleLanguage: 'de' });
      assert.throws(() => processing.validateStart({ kind: 'movie', fileId: 1, libraryId: 1,
        operation: 'clean', stages: ['extract'], confirm: true }), { code: 'MEDIA_INVALID_INPUT' });
      assert.throws(() => processing.validateStart({ kind: 'movie', fileId: 1, libraryId: 1,
        operation: 'subtitle-pipeline', stages: ['extract', 'extract'], confirm: true }), { code: 'MEDIA_INVALID_INPUT' });
    });
    await check('bulk presentation keeps Index read-only, one-tool subtitle batches, escaped rows and explicit policy/window controls', () => {
      const index = batchView.selection('index');
      assert.match(index, /data-mb-select-page/);
      assert.doesNotMatch(index, /data-mb-preview|data-mb-operation/);
      const subtitle = batchView.selection('subtitles');
      assert.match(subtitle, /value="translate"/);
      assert.doesNotMatch(subtitle, /value="transcribe"|value="subtitle-pipeline"/);
      assert.match(subtitle, /data-mb-stage="transcribe"/);
      const queue = batchView.queueView({ batches: [{ id: 'a'.repeat(32), operation: 'transcode',
        paused: true, mode: 'manual', counts: { queued: 1 }, items: [{ title: '<script>', status: 'queued' }] }] });
      assert.match(queue, /data-mb-action="resume"/);
      assert.doesNotMatch(queue, /<script>/);
      const running = batchView.queueView({ batches: [{ id: 'a'.repeat(32), operation: 'transcode',
        paused: false, mode: 'manual', counts: { running: 1 },
        items: [{ title: 'Running fixture', status: 'running', jobId: 'b'.repeat(32) }] }] });
      assert.match(running, /data-mp-action="cancel"/);
      assert.match(running, /data-mb-inspect="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"/);
      const policy = batchView.policyView({ policy: DEFAULT_POLICY, savedPolicy: DEFAULT_POLICY,
        usedToday: 0, inWindow: false, overrideUntil: 0 });
      assert.match(policy, /data-mb-hours="2"/);
      assert.match(policy, /data-mb-hours="8"/);
      assert.match(policy, /data-mb-action="apply-policy"/);
      assert.match(policy, /Saved and active policies match/);
      const reordered = Object.fromEntries(Object.entries(DEFAULT_POLICY).reverse().map(([key, value]) =>
        [key, value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse()) : value]));
      assert.match(batchView.policyView({ policy: DEFAULT_POLICY, savedPolicy: reordered }),
        /Saved and active policies match/);
      for (const savedPolicy of [{ ...reordered, stallMinutes: 61 }, { ...reordered, dailyLimit: 0 },
        { ...reordered, weekdays: { ...reordered.weekdays, end: '08:00' } }]) {
        assert.match(batchView.policyView({ policy: DEFAULT_POLICY, savedPolicy }), /Saved Admin policy differs/);
      }
    });
    await check('shared controls distinguish Pause, Stop, Cancel, downloads and irreversible history removal with visible labels', () => {
      const id = 'a'.repeat(32), jobId = 'b'.repeat(32);
      const batch = { id, operation: 'transcode', paused: false, mode: 'manual', counts: { running: 1 },
        items: [{ title: 'Fixture', status: 'running', jobId }] };
      const markup = batchView.queueView({ batches: [batch] });
      const action = name => markup.match(new RegExp(`<button[^>]*data-m${name === 'pause' ? 'b' : 'p'}-action="${name}"[^>]*>[\\s\\S]*?<\\/button>`))[0];
      assert(action('pause').includes(executive.icon('pause')));
      assert(action('cancel').includes(executive.icon('stop')));
      assert.match(action('pause'), /<span>Pause before next item<\/span>/);
      assert.match(action('cancel'), /<span>Stop current processor<\/span>/);
      assert.match(markup, /Pause stops admission before the next item, not the current processor/);
      assert.match(batchView.queueView({ batches: [{ ...batch, paused: true, items: [{ status: 'queued' }] }] }),
        /<span>Start batch<\/span>/);
      assert.match(batchView.queueView({ batches: [{ ...batch, paused: true, mode: 'scheduled', items: [{ status: 'queued' }] }] }),
        /<span>Arm scheduled batch<\/span>/);
      assert.match(batchView.queueView({ batches: [{ ...batch, paused: true, items: [{ status: 'accepted' }] }] }),
        /data-mb-action="resume"[^>]* disabled/);
      const job = { id: jobId, status: 'review', operation: 'transcode', title: 'Fixture',
        result: { outputSha256: 'c'.repeat(64) }, history: { removable: false, revision: 'd'.repeat(64), reason: 'Review is pending.' } };
      for (const output of [view.renderJobs([job]), batchView.historyView({ jobs: [job] })]) {
        assert(output.includes(executive.icon('download')));
        assert(!output.includes(executive.icon('open')));
        assert.match(output, /<span>Accept exact reviewed output<\/span>/);
        assert.match(output, /<span>Decline held output<\/span>/);
        assert.match(output, /History protected: Review is pending/);
        for (const control of output.matchAll(/<(?:button|a)[^>]*aria-label="([^"]+)"[^>]*>/g)) {
          assert(control[0].includes(`title="${control[1]}"`), 'Accessible and tooltip action names must agree');
        }
      }
    });
    await check('settled receipt reads reflect durable reconciliation and reject invalid/deleted evidence instead of replaying cache', async () => {
      const directory = path.join(root, 'fresh-receipts');
      const fresh = createWorker({ ...config, state: directory }, { command, launch, memoryAvailable });
      await fresh.init();
      const id = '7'.repeat(32), file = path.join(directory, id + '.json');
      await fs.writeFile(file, JSON.stringify({ id, status: 'interrupted' }));
      assert.equal((await fresh.read(id)).status, 'interrupted');
      await fs.writeFile(file, JSON.stringify({ id, status: 'accepted', backup: 'verified-fixture-backup' }));
      assert.equal((await fresh.read(id)).status, 'accepted');
      assert.equal((await fresh.read(id)).backup, 'verified-fixture-backup');
      await fs.writeFile(file, '{');
      await assert.rejects(fresh.read(id), SyntaxError);
      await fs.unlink(file);
      await assert.rejects(fresh.read(id), { status: 404 });
    });
    await check('queue progress uses exact fresh receipts, preserves indeterminate values and distinguishes held output from applied acceptance', async () => {
      let exists = true, wrong = false;
      const queue = createBatches(path.join(root, 'progress-batches'), { timers: false, now: () => clock,
        worker: { ...fakeWorker, receiptExists: async () => exists,
          read: async id => ({ ...receipts.get(id), ...(wrong ? { id: '0'.repeat(32) } : {}) }) } });
      try {
        await queue.init();
        const inputs = [selection('progress')], requestId = '7'.repeat(32);
        await queue.preview(inputs, owner, requestId);
        const batch = await queue.submit({ requestId, inputs, mode: 'manual', confirm: true }, owner);
        await queue.action({ action: 'resume', id: batch.id, confirm: true }, owner);
        await queue.tick();
        let data = await queue.list(owner);
        const item = data.batches[0].items[0], job = receipts.get(item.jobId);
        job.phase = 'encoding'; job.percent = 7.6;
        job.progressUpdatedAt = new Date(clock).toISOString();
        data = await queue.list(owner);
        assert.equal(data.batches[0].items[0].receipt.percent, 7.6);
        assert.match(batchView.queueView(data), /value="7.6"/);
        job.percent = null; job.phase = 'checking-acceptance'; job.status = 'accepting';
        data = await queue.list(owner);
        assert.equal(data.batches[0].items[0].status, 'accepting');
        assert.match(batchView.queueView(data), /indeterminate/);
        assert.doesNotMatch(batchView.queueView(data), /<progress[^>]* value=/);
        exists = false;
        data = await queue.list(owner);
        assert.equal(data.batches[0].items[0].historyRemoved, false, 'Missing active receipts are not successful history removal');
        assert.match(batchView.queueView(data), /progress unavailable/);
        exists = true;
        job.status = 'review'; job.percent = 100;
        assert.match(batchView.queueView(await queue.list(owner)), /awaiting review. Output not applied/);
        job.status = 'accepted';
        assert.match(batchView.queueView(await queue.list(owner)), /reviewed output applied/);
        wrong = true;
        await assert.rejects(queue.list(owner), /receipt identity changed/);
      } finally { queue.close(); }
      for (const percent of [null, undefined, -1, 101, NaN]) {
        assert.doesNotMatch(view.renderProgress({ status: 'running', phase: 'transcribing', percent }), /<progress[^>]* value=/);
      }
      assert.match(view.renderProgress({ status: 'queued' }), /Waiting; not started/);
      assert.doesNotMatch(view.renderProgress({ status: 'queued' }), /<progress|0%|100%/);
      assert.match(view.renderProgress({ status: 'interrupted' }), /outcome unconfirmed/);
    });
    await check('batch-start events refresh an idle processing view and active progress without permanent idle polling', async () => {
      const previousTimer = global.setTimeout, previousDocument = global.document;
      const timers = [], handlers = new Map(), visibility = new Map();
      let jobs = [], reads = 0;
      const panel = { innerHTML: '', querySelectorAll: () => [] };
      const element = { isConnected: true, querySelector: () => panel, querySelectorAll: () => [],
        addEventListener: (name, callback) => handlers.set(name, callback), removeEventListener: name => handlers.delete(name) };
      global.setTimeout = (callback, milliseconds) => { timers.push({ callback, milliseconds }); return 0; };
      global.document = { hidden: false, addEventListener: (name, callback) => visibility.set(name, callback),
        removeEventListener: name => visibility.delete(name) };
      try {
        const controller = view.createController({ fetchImpl: async () => {
          reads++; return { ok: true, json: async () => ({ jobs, capabilities: { profile: 'cpu', operations: ['transcode'] } }) };
        } });
        await controller.mount(element, { configured: true, actionScope: {} });
        assert.equal(reads, 1); assert.equal(timers.length, 0);
        jobs = [{ id: 'a'.repeat(32), title: 'Started by batch', status: 'running', phase: 'encoding', percent: 7.6 }];
        await handlers.get('media-jobs-changed')();
        assert.equal(reads, 2); assert.equal(timers.length, 1); assert.equal(timers[0].milliseconds, 2000);
        assert.match(panel.innerHTML, /value="7.6"/); assert.match(panel.innerHTML, /Active processing/);
        assert.doesNotMatch(panel.innerHTML, /Idle:|Waiting for current job evidence/);
        global.document.hidden = true; visibility.get('visibilitychange')();
        jobs = [{ ...jobs[0], status: 'review', percent: 100 }];
        global.document.hidden = false; visibility.get('visibilitychange')();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(reads, 3); assert.equal(timers.length, 1, 'Review/idle evidence must stop active polling');
        assert.match(panel.innerHTML, /awaiting review. Output not applied/);
      } finally {
        global.setTimeout = previousTimer;
        if (previousDocument === undefined) delete global.document; else global.document = previousDocument;
      }
    });
    await check('shared batch controller exposes paused submission, confirms mutations and blocks unknown outcomes across tabs', async () => {
      for (const outcome of ['confirmed', 'unknown', 'invalid', 'refused']) {
        let approved = false, writes = 0;
        const handlers = new Map(), panel = { innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
        const plan = { hidden: true, innerHTML: '', querySelector: () => null,
          replaceChildren() { this.innerHTML = ''; } };
        const element = { isConnected: true, querySelectorAll: () => [],
          querySelector: selector => selector === '[data-mb-panel]' ? panel : selector === '[data-mb-plan]' ? plan
            : selector === '[data-mb-operation]' ? { value: 'transcode' }
              : selector === '[data-mb-mode]' ? { value: 'scheduled' } : null,
          addEventListener: (name, callback) => handlers.set(name, callback), removeEventListener: name => handlers.delete(name) };
        const receipt = { schemaVersion: 1, batches: [], policy: {}, totalBatches: 60, pageSize: 1 };
        const controller = batchView.createController({ confirmImpl: () => approved, fetchImpl: async (url, options) => {
          if (options.method !== 'POST') return { ok: true, json: async () => receipt };
          writes++;
          assert.equal(options.headers['X-CSRF-Token'], 'fixture');
          const input = JSON.parse(options.body);
          if (input.preview) return { ok: true, json: async () => ({ files: input.items.length }) };
          if (url.endsWith('/action')) {
            if (outcome === 'unknown') throw Error('Planted loss of acknowledgement');
            return { ok: outcome !== 'refused', status: outcome === 'refused' ? 409 : 200,
              json: async () => outcome === 'invalid' ? {} : outcome === 'refused' ? { error: 'Protected fixture' } : receipt };
          }
          return { ok: true, json: async () => ({ id: 'a'.repeat(32) }) };
        } });
        const actionScope = {};
        await controller.mount(element, { configured: true, tab: 'optimize', actionScope, csrfToken: async () => 'fixture' });
        assert.equal(writes, 0);
        actionScope.mediaBatches.selected.set('movie:1', { kind: 'movie', fileId: 1, libraryId: 1 });
        const click = async (attributes, dataset = {}) => {
          const button = { disabled: false, dataset, hasAttribute: key => attributes.includes(key) };
          await handlers.get('click')({ target: { closest: () => button } });
        };
        await click(['data-mb-preview']);
        assert.equal(writes, 1); assert.match(plan.innerHTML, /<span>Queue paused<\/span>/);
        await click(['data-mb-submit']); assert.equal(writes, 1, 'Queueing requires explicit confirmation');
        approved = true;
        await click(['data-mb-submit']); assert.equal(writes, 2);
        assert.match(panel.innerHTML, /queued paused/);
        const previous = panel.innerHTML.match(/<button[^>]*data-mb-page="-1"[^>]*>[\s\S]*?<\/button>/)[0];
        const next = panel.innerHTML.match(/<button[^>]*data-mb-page="1"[^>]*>[\s\S]*?<\/button>/)[0];
        assert(previous.includes(executive.icon('left')) && next.includes(executive.icon('right')));
        assert.match(previous, /disabled/); assert.doesNotMatch(next, / disabled/);
        await click([], { mbAction: 'pause', mbId: 'a'.repeat(32) });
        assert.equal(writes, 3);
        await controller.mount(element, { configured: true, tab: 'index', actionScope, csrfToken: async () => 'fixture' });
        if (['unknown', 'invalid'].includes(outcome)) {
          assert.equal(actionScope.mediaBatches.actionUnknown, true);
          assert.match(panel.innerHTML, /blocked until page reload/);
          await click([], { mbAction: 'pause', mbId: 'a'.repeat(32) });
          assert.equal(writes, 3, 'Tab switching cannot unlock an unknown mutation');
        } else assert.notEqual(actionScope.mediaBatches.actionUnknown, true);
      }
    });
    await check('panel repaint preserves the exact focused job/filter, typed search and disclosure state without stealing external focus', () => {
      const previous = global.document;
      let focused, selected;
      const node = (label, id, extra = {}) => ({ tagName: 'BUTTON', dataset: { mpId: id },
        getAttribute: key => key === 'aria-label' ? label : null,
        focus: options => { assert.equal(options.preventScroll, true); focused = id; }, ...extra });
      const original = node('Accept exact reviewed output', 'second');
      const first = node('Accept exact reviewed output', 'first'), second = node('Accept exact reviewed output', 'second');
      const detail = { dataset: { mbBatch: 'fixture' }, open: false }, replacementDetail = { dataset: { mbBatch: 'fixture' }, open: true };
      let replaced = false, nodes = [first, second];
      const refresh = node('Refresh processing jobs', 'refresh');
      const panel = { contains: value => value === global.document.activeElement,
        querySelector: () => refresh,
        querySelectorAll: selector => selector.startsWith('details') ? [replaced ? replacementDetail : detail] : nodes,
        set innerHTML(_value) { replaced = true; } };
      try {
        global.document = { activeElement: original };
        executive.replacePanel(panel, '<fixture>');
        assert.equal(focused, 'second', 'Identical labels must not focus a different job');
        assert.equal(replacementDetail.open, false, 'Polling must not reopen a collapsed batch');
        executive.replacePanel(panel, '<fixture>', () => { second.disabled = true; });
        assert.equal(focused, 'refresh', 'Disabled/removed actions need a safe keyboard focus target');
        const input = node('', 'filter', { tagName: 'INPUT', dataset: {}, value: 'unfinished query', selectionStart: 3, selectionEnd: 5,
          getAttribute: key => key === 'name' ? 'q' : null });
        const replacement = { ...input, value: '', setSelectionRange: (start, end) => { selected = [start, end]; } };
        nodes = [replacement]; global.document.activeElement = input;
        executive.replacePanel(panel, '<fixture>');
        assert.equal(replacement.value, 'unfinished query'); assert.deepEqual(selected, [3, 5]);
        panel.contains = () => false; focused = null;
        executive.replacePanel(panel, '<fixture>');
        assert.equal(focused, null);
      } finally { if (previous === undefined) delete global.document; else global.document = previous; }
    });
    await check('track cleanup previews keep undefined languages and fallback audio, preserve ordinary Unicode names and estimate only known removed audio payload', () => {
      const stream = (index, type, language, title = '') => ({ index, codec_type: type,
        codec_name: type === 'video' ? 'hevc' : type === 'audio' ? 'aac' : 'subrip',
        tags: { language, title }, bit_rate: '128000' });
      const info = { format: { duration: '100' }, streams: [
        stream(0, 'video', 'und'), stream(1, 'audio', 'fra', 'Original fran\u00e7ais'),
        stream(2, 'audio', 'und'), stream(3, 'subtitle', 'eng', 'Downloaded by fixture'),
        stream(4, 'subtitle', 'fra'), stream(5, 'subtitle', 'und'),
      ] };
      info.streams[2].disposition = { original: 1 };
      const planned = planTracks(info, ['en', 'nl']);
      assert.deepEqual(planned.drop.map(track => track.index), [1, 4]);
      assert.deepEqual(planned.rename.map(track => track.index), [3]);
      assert.equal(planned.knownAudioBytes, 1600000);
      assert.equal(planTracks({ streams: info.streams.slice(0, 2) }, ['nl']).drop.length, 0,
        'The first audio track stays when none match');
      const conservative = planTracks(info, []);
      assert.equal(conservative.drop.length, 0, 'Empty policy never removes tracks');
      assert(!conservative.rename.some(track => track.index === 1), 'Unicode alone is not an advertising name');
      assert.throws(() => planTracks(info, ['EN']), /unique two-letter/);
      assert.throws(() => planTracks({ streams: [info.streams[0], info.streams[0]] }, []), /inventory required/);
      assert.match(planned.sha256, /^[a-f0-9]{64}$/);
      assert(!planTracks(info, ['en', 'nl'], 'fr').drop.some(track => track.index === 1),
        'Verified original-language audio stays outside preferred languages');
      const unknownOriginal = { ...info, streams: info.streams.map(({ disposition, ...track }) => track) };
      assert(!planTracks(unknownOriginal, ['en', 'nl']).drop.some(track => track.type === 'audio'),
        'All audio stays when original audio cannot be verified');
    });
    await integrationCheck('actual Python stage controls execute offline without models, subprocess media tools or language fallbacks', () => {
      const { spawnSync } = require('node:child_process');
      const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
        [path.join(__dirname, 'media-processor.py')], {
          encoding: 'utf8', timeout: MEDIA_PYTHON_TEST_TIMEOUT_MS, maxBuffer: 1024 * 1024,
        });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stderr, /Ran 35 tests/);
    });
    await check('review presentation escapes provider text, reports measured output and distinguishes DV remux from HDR encoding', async () => {
      const controls = view.controls({ kind: 'movie', fileId: 1, libraryId: 2, title: '<script>', dynamicRange: 'Dolby Vision HDR' }, 'optimize');
      assert.match(controls, /dv7-to-p8/);
      assert.match(controls, /hdr-to-sdr/);
      assert.match(controls, /hdr-transcode/);
      assert.doesNotMatch(controls, /&quot;operation&quot;:&quot;transcode&quot;|<script>/);
      const hdrControls = view.controls({ kind: 'movie', fileId: 1, libraryId: 2, title: 'HDR', dynamicRange: 'HDR10' }, 'optimize');
      assert.match(hdrControls, /hdr-transcode/);
      const html = view.renderJobs([{ id: 'a'.repeat(32), operation: 'dv7-to-p8', title: '<script>',
        status: 'review', result: { sourceBytes: 200, outputBytes: 100, outputSha256: 'b'.repeat(64),
          metrics: { enhancementLayerDiscarded: true } } }]);
      assert.match(html, /50\.0% measured size reduction/);
      assert.match(html, /Not lossless FEL/);
      assert.match(html, /data-mp-action="accept"/);
      assert.doesNotMatch(html, /<script>|predicted/);
    });
    await check('history UI exposes Remove/Clear finished with reasons, confirms writes and never retries unknown deletion across remounts', async () => {
      const id = 'a'.repeat(32), revision = 'b'.repeat(64);
      const removable = { id, title: '<fixture>', operation: 'transcode', status: 'failed',
        history: { removable: true, reason: null, revision } };
      const protectedJob = { ...removable, status: 'interrupted',
        history: { removable: false, reason: 'Acceptance is unconfirmed.', revision } };
      assert.match(view.renderJobs([removable]), /data-mp-history="remove"/);
      assert.match(view.renderJobs([protectedJob]), /History protected: Acceptance is unconfirmed/);
      assert.doesNotMatch(view.renderJobs([protectedJob]), /data-mp-history="remove"/);
      const history = batchView.historyView({ jobs: [removable, protectedJob], historyRevision: revision, removableCount: 1 });
      assert.match(history, /Clear finished/); assert.match(history, /data-mp-history="remove"/);
      assert.doesNotMatch(history, /<fixture>/);
      for (const action of ['remove', 'clear-finished', 'clear-stale', 'overwrite-clean']) {
        for (const outcome of ['confirmed', 'unknown', 'invalid']) {
          let approved = false, writes = 0, jobs = [removable], notified = 0;
          const control = { dataset: { mpHistory: action, mpRevision: revision,
            ...(['remove', 'overwrite-clean'].includes(action) ? { mpId: id } : {}) }, disabled: false };
          const panel = { innerHTML: '', querySelectorAll: () => [] }, handlers = new Map();
          const element = { isConnected: true, querySelector: selector => selector === '[data-mp-panel]' ? panel : null,
            querySelectorAll: selector => selector === '[data-mp-history]' ? [control] : [],
            addEventListener: (name, callback) => handlers.set(name, callback), removeEventListener: name => handlers.delete(name),
            dispatchEvent: event => { assert.equal(event.type, 'media-history-changed'); notified++; } };
          const state = { jobs: [], receipts: new Map([['unconfirmed-execution', 'unknown']]), pending: false, message: '' };
          const actionScope = { mediaProcessing: state };
          const controller = view.createController({ choosePurgeImpl: async () => 'no', confirmImpl: message => {
            if (action === 'overwrite-clean') {
              assert.match(message, /WARNING: Backup removal could not be verified/);
              assert.match(message, /history ONLY/);
            } else if (action === 'clear-stale') assert.match(message, /referenced files are already gone/);
            else { assert.match(message, /Permanently/); assert.match(message, /Movies, subtitles, backups/); }
            return approved;
          }, fetchImpl: async (url, options) => {
            if (options.method !== 'POST') return { ok: true, json: async () => ({
              jobs, historyRevision: revision, removableCount: jobs.length,
              capabilities: { profile: 'cpu', operations: ['transcode'] },
            }) };
            writes++;
            assert.equal(url, '/api/curator/processing/history/action');
            assert.equal(options.headers['X-CSRF-Token'], 'fixture');
            assert.equal(options.credentials, 'same-origin'); assert.equal(options.redirect, 'error');
            assert.deepEqual(JSON.parse(options.body), { action, revision, confirm: true,
              ...(['remove', 'overwrite-clean'].includes(action) ? { id } : {}) });
            if (outcome === 'unknown') throw Error('Planted transport failure after submission');
            jobs = [];
            return { ok: true, json: async () => ({ removed: 1, protected: 0, filesPreserved: outcome !== 'invalid' }) };
          } });
          await controller.mount(element, { configured: true, actionScope, csrfToken: async () => 'fixture' });
          const event = { target: { closest: selector => selector === '[data-mp-history]' ? control : null } };
          await handlers.get('click')(event);
          assert.equal(writes, 0, 'Declining confirmation must not send a cleanup');
          approved = true;
          await handlers.get('click')(event);
          assert.equal(writes, 1); assert.equal(notified, 1);
          assert.equal(state.receipts.get('unconfirmed-execution'), 'unknown', 'History deletion cannot unlock unconfirmed execution');
          if (outcome === 'confirmed') {
            assert.match(state.message, /1 history records permanently removed/);
            assert.equal(state.jobs.length, 0, 'Acknowledged removal must be followed by fresh persisted history');
          } else {
            assert.equal(state.historyUnknown, true);
            assert.match(state.message, /No automatic retry/);
            await controller.mount(element, { configured: true, actionScope, csrfToken: async () => 'fixture' });
            await handlers.get('click')(event);
            assert.equal(writes, 1, 'Unknown cleanup must remain blocked across a remount');
          }
        }
      }
    });
    await check('clear finished offers yes/no/cancel, purges before history only on yes, and preserves uncertain purge receipts', async () => {
      for (const choice of ['no', 'yes', 'cancel', 'unknown', 'empty']) {
        const revision = 'b'.repeat(64), calls = [], handlers = new Map();
        const panel = { innerHTML: '', querySelectorAll: () => [] };
        const element = { isConnected: true, querySelector: () => panel, querySelectorAll: () => [],
          addEventListener: (name, callback) => handlers.set(name, callback), removeEventListener: name => handlers.delete(name) };
        const actionScope = {};
        const controller = view.createController({ confirmImpl: () => true,
          choosePurgeImpl: async () => ['unknown', 'empty'].includes(choice) ? 'yes' : choice,
          fetchImpl: async (url, options) => {
            calls.push([options.method || 'GET', url]);
            if (url.endsWith('/backups') && options.method !== 'POST') {
              return { ok: true, json: async () => ({ allRevision: revision, eligibleCount: choice === 'empty' ? 0 : 1 }) };
            }
            if (url.endsWith('/backups')) {
              assert.deepEqual(JSON.parse(options.body), { action: 'purge-all', revision, confirm: true });
              if (choice === 'unknown') throw Error('Planted lost purge acknowledgement');
              return { ok: true, json: async () => ({ operationId: 'c'.repeat(32), state: 'checking',
                selected: 1, protected: 0, currentFilesPreserved: true, heldOutputsPreserved: true }) };
            }
            if (options.method === 'POST') return { ok: true, json: async () => ({ removed: 1, protected: 0, filesPreserved: true }) };
            return { ok: true, json: async () => ({ jobs: [], historyRevision: revision, removableCount: 1,
              capabilities: { operations: [], profile: 'cpu' }, activity: { busy: false, kind: null } }) };
          } });
        await controller.mount(element, { configured: true, actionScope, csrfToken: async () => 'fixture' });
        const control = { dataset: { mpHistory: 'clear-finished', mpRevision: revision } };
        await handlers.get('click')({ target: { closest: selector => selector === '[data-mp-history]' ? control : null } });
        const writes = calls.filter(([method]) => method === 'POST').map(([, url]) => url);
        assert.deepEqual(writes, choice === 'cancel' ? [] : choice === 'unknown'
          ? ['/api/curator/processing/backups'] : choice === 'yes'
            ? ['/api/curator/processing/backups', '/api/curator/processing/history/action']
            : ['/api/curator/processing/history/action']);
        if (choice === 'unknown') {
          assert.equal(actionScope.mediaProcessing.backupUnknown, true);
          assert.equal(actionScope.mediaProcessing.historyUnknown, false);
        }
      }
      const backup = { id: 'a'.repeat(32), state: 'unconfirmed', revision: 'b'.repeat(64), eligible: false };
      const job = { id: backup.id, title: 'Fixture', status: 'accepted', backup,
        history: { removable: false, reason: 'Unconfirmed backup', revision: backup.revision } };
      assert.match(view.historyControls(job), /data-mp-history="overwrite-clean"/);
      const card = view.renderJobs([job]);
      assert(card.indexOf('data-mp-backup=') < card.indexOf('</header>'), 'Purge is a card-level action');
      assert.doesNotMatch(view.renderBackup(backup), /data-mp-backup/);
      for (const data of [{}, { jobs: [] }]) {
        assert.match(view.cleanupControls(backup.revision, 1), /Clear finished[\s\S]*Purge all/);
        assert.match(batchView.historyView({ ...data, historyRevision: backup.revision }), /data-mp-backup="purge-all"/);
      }
    });
    await check('idle views make one bounded status read without timers, and uncertain writes stay blocked across remounts', async () => {
      const key = JSON.stringify({ kind: 'movie', fileId: 1, libraryId: 2, operation: 'transcode' });
      const control = { dataset: { mpStart: key }, disabled: true };
      const panel = { innerHTML: '', querySelectorAll: () => [] };
      const handlers = new Map();
      const element = { isConnected: true, querySelector: () => panel,
        querySelectorAll: selector => selector === '[data-mp-start]' ? [control] : [],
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
    await check('acceptance UI polls a pending receipt without retrying installation and releases only confirmed decisions', async () => {
      for (const terminal of ['accepted', 'refused']) {
        const id = 'a'.repeat(32), sha = 'b'.repeat(64), key = id + ':accept';
        const control = { dataset: { mpId: id, mpAction: 'accept', mpSha: sha }, disabled: false };
        const panel = { innerHTML: '', querySelectorAll: selector => selector === '[data-mp-action]' ? [control] : [] };
        const handlers = new Map(), element = { isConnected: true,
          querySelector: selector => selector === '[data-mp-panel]' ? panel : null, querySelectorAll: () => [],
          addEventListener: (name, callback) => handlers.set(name, callback), removeEventListener: name => handlers.delete(name) };
        let stage = 'review', poll, writes = 0;
        const previous = global.setTimeout;
        global.setTimeout = (callback, delay) => { assert.equal(delay, 2000); poll = callback; return 0; };
        const actionScope = {};
        const controller = view.createController({ confirmImpl: () => true, fetchImpl: async (_url, options) => {
          if (options.method === 'POST') {
            writes++; stage = 'accepting';
            return { ok: true, json: async () => ({ id, status: 'accepting', originalPreserved: true,
              message: 'Acceptance requested; installation not confirmed.' }) };
          }
          return { ok: true, json: async () => ({ jobs: [{ id, status: stage === 'refused' ? 'review' : stage,
            acceptanceRefused: stage === 'refused', percent: stage === 'accepting' ? null : 100,
            result: { outputSha256: sha } }], capabilities: { profile: 'cpu', operations: ['transcode'] } }) };
        } });
        try {
          await controller.mount(element, { configured: true, actionScope, csrfToken: async () => 'fixture' });
          await handlers.get('click')({ target: { closest: selector => selector === '[data-mp-action]' ? control : null } });
          assert.equal(writes, 1); assert.equal(actionScope.mediaProcessing.receipts.get(key), id);
          assert.equal(control.disabled, true); assert(poll);
          assert.match(panel.innerHTML, /installation not confirmed/);
          stage = terminal;
          await poll();
          assert.equal(writes, 1, 'Polling must never retry a reviewed installation');
          assert.equal(actionScope.mediaProcessing.receipts.has(key), false);
        } finally { global.setTimeout = previous; }
      }
    });
    await check('a confirmed terminal receipt permits a new explicit run without clearing uncertain outcomes', async () => {
      const key = JSON.stringify({ kind: 'movie', fileId: 1, libraryId: 2, operation: 'transcode' });
      const control = { dataset: { mpStart: key }, disabled: true };
      const panel = { innerHTML: '', querySelectorAll: () => [] };
      const element = { isConnected: true, querySelector: () => panel,
        querySelectorAll: selector => selector === '[data-mp-start]' ? [control] : [],
        addEventListener() {}, removeEventListener() {} };
      const id = 'a'.repeat(32);
      const receipts = new Map([[key, id], ['uncertain-operation', 'unknown']]);
      let reads = 0;
      const controller = view.createController({ fetchImpl: async (_url, options) => {
        assert.notEqual(options.method, 'POST', 'Refreshing a terminal receipt must never submit a job');
        reads++;
        return { ok: true, json: async () => ({
          jobs: [{ id, status: 'declined' }], capabilities: { profile: 'cpu', operations: ['transcode'] },
        }) };
      } });
      await controller.mount(element, { configured: true,
        actionScope: { mediaProcessing: { jobs: [], receipts, pending: false, message: '' } } });
      assert.equal(reads, 1);
      assert.equal(control.disabled, false);
      assert.equal(receipts.get('uncertain-operation'), 'unknown');
    });
  } finally {
    for (const worker of workers) worker.catalogue.close();
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log(`Media processing: ${checks} checks passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
