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
const { planTracks } = require('../apps/media-worker/tracks');
const { createCatalogue, facts } = require('../apps/media-worker/catalogue');
const { fileStamp } = require('../apps/media-worker/metadata');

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
      const { maxRuntimeHours, stallMinutes, ...legacy } = { ...DEFAULT_POLICY, dailyLimit: 20 };
      assert.equal(validatePolicy(legacy).dailyLimit, 20);
      assert.equal(validatePolicy(legacy).maxRuntimeHours, 0);
      assert.equal(validatePolicy(legacy).stallMinutes, 60);
      assert.equal(validatePolicy({ ...legacy, dailyLimit: 0 }).dailyLimit, 0);
      assert.equal(validatePolicy({ ...legacy, dailyLimit: null }).dailyLimit, null);
      for (const change of [{ dailyLimit: -1 }, { dailyLimit: 501 }, { dailyLimit: 'unlimited' },
        { maxRuntimeHours: null }, { maxRuntimeHours: -1 }, { maxRuntimeHours: 169 },
        { stallMinutes: 0 }, { stallMinutes: 1441 }, { stallMinutes: 1.5 }]) {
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
        await bounded(run({ fixture, job, result, finish, monitor: () => monitor(), deadline: () => deadline(),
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
        const policy = { ...DEFAULT_POLICY, maxRuntimeHours: 12, stallMinutes: 2 };
        const job = await guarded.start(input, owner, undefined, undefined, undefined, policy);
        policy.maxRuntimeHours = 1;
        await launched(before);
        assert.equal((await guarded.read(job.id)).limits.maxRuntimeHours, 12, 'Policy is pinned, not a mutable reference');
        assert.deepEqual(timers, [12 * 3600000]);
        const args = calls.findLast(call => call.args[0] === 'create').args;
        assert(args.includes('MEDIA_MAX_RUNTIME_SECONDS=43200'));
        assert(args.includes('MEDIA_STALL_SECONDS=120'));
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
        [path.join(__dirname, 'media-processor.py')], { encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024 });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stderr, /Ran 20 tests/);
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
