'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createKeeperGraphSyncService, DEFAULT_INTERVAL_MS } = require('../lib/keeperGraphSyncService');

function fakeTimers() {
  return {
    callback: null,
    intervalMs: null,
    setCalls: 0,
    cleared: [],
    setInterval(callback, intervalMs) {
      this.callback = callback;
      this.intervalMs = intervalMs;
      this.setCalls += 1;
      return 'keeper-sync';
    },
    clearInterval(id) { this.cleared.push(id); },
  };
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

async function main() {
  {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const body = source.match(/syncGraph: async owner => \{([\s\S]*?)\n    \},\n    syncEmbeddings:/);
    assert(body, 'the production Keeper sync callback must be exercised');
    const calls = [];
    const sync = vm.runInNewContext(`(async owner => {${body[1]}})`, {
      enrichKeeper: async () => { calls.push('keeper_committed'); },
      keeperContentDiscovery: { prepare: async () => { calls.push('source_work_committed'); } },
      keeperExtensions: {
        requireGraph: async () => { calls.push('age_failed'); throw new Error('fixture AGE unavailable'); },
        syncGraph: async () => { throw new Error('projection must not run after capability failure'); },
      },
      logger: { error: () => { throw new Error('unexpected preparation error'); } },
    });
    await assert.rejects(sync('private'), /fixture AGE unavailable/);
    assert.deepEqual(calls, ['keeper_committed', 'source_work_committed', 'age_failed'],
      'AGE failure rejects the graph receipt only after deterministic Keeper/source work commits');
    const embeddingsBody = source.match(/syncEmbeddings: async owner => \{([\s\S]*?)\n    \},\n    owner: PRIVATE_KEEPER_OWNER/);
    assert(embeddingsBody, 'the production embedding reconciliation callback must be exercised');
    const busy = async () => true;
    let indexedOwner, busyPredicate, summary;
    const syncEmbeddings = vm.runInNewContext(`(async owner => {${embeddingsBody[1]}})`, {
      keeperInteractiveBusy: busy,
      keeperExtensions: { reconcileIndex: async (owner, options) => {
        indexedOwner = owner;
        busyPredicate = options.isInteractiveBusy;
        return { indexed: [], model: 'fixture', dimensions: 3, deferred: 'interactive_busy' };
      } },
      logger: { info: (_category, _message, data) => { summary = data; } },
    });
    await syncEmbeddings('private');
    assert.equal(indexedOwner, 'private');
    assert.equal(busyPredicate, busy, 'the canonical indexer receives the live interactive predicate');
    assert.equal(summary.indexed, 0);
    assert.equal(summary.deferred, 'interactive_busy', 'deferral is reported, not presented as completed coverage');
  }
  {
    const timers = fakeTimers();
    const owners = [];
    const service = createKeeperGraphSyncService({
      syncGraph: async owner => { owners.push(owner); },
      owner: 'private-owner',
      onError: error => { throw error; },
      timers,
    });

    assert.equal(DEFAULT_INTERVAL_MS, 5 * 60 * 1000);
    assert.equal(service.start(), true);
    assert.equal(service.start(), false);
    await nextTurn();
    assert.equal(timers.setCalls, 1);
    assert.equal(timers.intervalMs, DEFAULT_INTERVAL_MS);
    assert.deepEqual(owners, ['private-owner']);

    timers.callback();
    await nextTurn();
    assert.deepEqual(owners, ['private-owner', 'private-owner']);
    await service.stop();
    assert.deepEqual(timers.cleared, ['keeper-sync']);
    timers.callback();
    await nextTurn();
    assert.equal(owners.length, 2, 'a stopped timer callback must not synchronize again');
  }

  {
    const timers = fakeTimers();
    const failures = [];
    const stages = [];
    let releaseIndex;
    const service = createKeeperGraphSyncService({
      syncGraph: async owner => {
        stages.push(['graph', owner]);
        throw new Error('fixture AGE failure');
      },
      syncEmbeddings: async owner => {
        stages.push(['embeddings', owner]);
        await new Promise(resolve => { releaseIndex = resolve; });
      },
      owner: 'private-owner',
      onError: (error, context) => failures.push({ error, context }),
      timers,
    });
    service.start();
    await nextTurn();
    assert.deepEqual(stages, [['graph', 'private-owner'], ['embeddings', 'private-owner']],
      'embedding reconciliation continues after AGE failure');
    timers.callback();
    const manual = service.refresh();
    await nextTurn();
    assert.equal(stages.length, 2, 'timer and manual refresh share the entire graph/embedding flight');
    let stopped = false;
    const stopping = service.stop().then(() => { stopped = true; });
    await nextTurn();
    assert.equal(stopped, false, 'shutdown also waits for the embedding stage');
    releaseIndex();
    assert.equal(await manual, null, 'AGE failure is not turned into graph success by indexing');
    await stopping;
    assert.equal(failures[0].context.stage, 'sync');
    assert.equal(failures.length, 1);
  }

  {
    const timers = fakeTimers();
    const failures = [];
    let attempts = 0;
    let enabled = false;
    const contention = Object.assign(new Error('canceling statement due to lock timeout'), {
      code: '55P03', indexedCount: 1,
    });
    const service = createKeeperGraphSyncService({
      syncGraph: async () => ({ revision: 'graph-confirmed' }),
      syncEmbeddings: async () => {
        attempts++;
        if (attempts === 1) throw contention;
      },
      enabled: () => enabled,
      owner: 'private-owner',
      onError: (error, context) => failures.push({ error, context }),
      timers,
    });
    service.start();
    await nextTurn();
    assert.equal(attempts, 0, 'architecture gating also applies to embeddings');
    enabled = true;
    assert.deepEqual(await service.refresh(), { revision: 'graph-confirmed' },
      'an embedding failure does not invalidate a committed graph receipt');
    assert.equal(failures[0].error, contention, 'the scheduler reports the original lock error and partial progress');
    assert.equal(failures[0].error.indexedCount, 1);
    assert.deepEqual(failures[0].context, { trigger: 'manual', stage: 'embeddings' });
    timers.callback();
    await nextTurn();
    assert.equal(attempts, 2, 'failed embeddings retry on the existing interval');
    assert.equal(timers.setCalls, 1, 'embedding reconciliation adds no scheduler');
    await service.stop();
  }

  {
    const timers = fakeTimers();
    const failures = [];
    let enabled = false;
    let attempts = 0;
    let releaseSync;
    let startedSync;
    const entered = new Promise(resolve => { startedSync = resolve; });
    const service = createKeeperGraphSyncService({
      syncGraph: async () => {
        attempts += 1;
        startedSync();
        return new Promise(resolve => { releaseSync = resolve; });
      },
      owner: 'private-owner',
      enabled: () => enabled,
      onError: (error, context) => failures.push({ error, context }),
      intervalMs: 100,
      timers,
    });

    service.start();
    await nextTurn();
    assert.equal(attempts, 0, 'disabled Graph Explorer must not write a projection');
    enabled = true;
    timers.callback();
    await entered;
    timers.callback();
    assert.equal(attempts, 1, 'overlapping ticks must share one in-flight synchronization');

    let stopped = false;
    const stopping = service.stop().then(() => { stopped = true; });
    await Promise.resolve();
    assert.equal(stopped, false, 'shutdown waits for the in-flight synchronization');
    releaseSync({ revision: 'confirmed' });
    await stopping;
    assert.equal(stopped, true);
    assert.deepEqual(failures, []);
  }

  {
    const timers = fakeTimers();
    const failures = [];
    let attempts = 0;
    const service = createKeeperGraphSyncService({
      syncGraph: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('fixture sync failure');
        return { revision: 'confirmed' };
      },
      owner: 'private-owner',
      onError: (error, context) => failures.push({ error, context }),
      timers,
    });

    service.start();
    await nextTurn();
    assert.equal(failures.length, 1);
    assert.equal(failures[0].error.message, 'fixture sync failure');
    assert.deepEqual(failures[0].context, { trigger: 'startup', stage: 'sync' });
    timers.callback();
    await nextTurn();
    assert.equal(attempts, 2, 'a failed startup sync is retried by the next interval');
    await service.stop();
  }

  console.log('Keeper graph sync lifecycle: startup, admin gating, single-flight, retry and shutdown controls passed');
}

main().catch(error => {
  console.error(`Keeper graph sync lifecycle failed: ${error.message}`);
  process.exitCode = 1;
});
