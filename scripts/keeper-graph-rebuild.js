'use strict';

const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createExtractor, createEmbedder, createGraphRebuildWorker, EMBEDDING_MODEL,
  inNightWindow, whileIdle } = require('../lib/keeperGraphRebuild');
const { createGraphRebuildStore } = require('../lib/keeperGraphRebuildStore');
const { createGraphActivityPoller } = require('../lib/keeperGraphActivity');
const { readGraphConfig, createGraphRuntime } = require('../lib/keeperGraphRuntime');

async function main(args = process.argv.slice(2)) {
  if (args.length !== 2 || !['--adapter', '--config'].includes(args[0]) || !path.isAbsolute(args[1])) {
    throw new Error('Usage: node scripts/keeper-graph-rebuild.js --config ABSOLUTE_PRIVATE_JSON (or --adapter ABSOLUTE_PRIVATE_ADAPTER_PATH)');
  }
  const config = args[0] === '--config' ? await readGraphConfig(args[1]) : null;
  if (config && !inNightWindow(new Date(), config.timeZone)) {
    throw new Error('Night build cannot start outside 01:00-06:00 in the configured local timezone');
  }
  const adapter = config ? await createGraphRuntime(config) : require(args[1]);
  const activity = adapter.activity || (adapter.activityHttp && createGraphActivityPoller(adapter.activityHttp));
  for (const method of ['listSources', 'readSources', 'sourceCurrent', 'runModelCall']) {
    if (typeof adapter[method] !== 'function') throw new Error(`Private source adapter is missing ${method}`);
  }
  if (typeof activity?.snapshot !== 'function' || typeof activity?.subscribe !== 'function') {
    throw new Error('OPEN: authoritative Chat/voice/Agent activity adapter is unavailable; no staging or inference started');
  }
  const sample = adapter.mode === 'sample';
  if (!sample && !inNightWindow(new Date(), adapter.timeZone)) {
    throw new Error('Night build cannot start outside 01:00-06:00 in the configured local timezone');
  }
  const streamingMessages = !sample && adapter.sourceScope === 'messages_only';
  const store = createGraphRebuildStore(adapter);
  const worker = createGraphRebuildWorker({ store, activity,
    extract: createExtractor({ baseUrl: adapter.modelBaseUrl, runModelCall: adapter.runModelCall }),
    embed: createEmbedder({ baseUrl: adapter.embeddingBaseUrl, runModelCall: adapter.runModelCall }), embeddingModel: EMBEDDING_MODEL,
    timeZone: adapter.timeZone });
  async function admitted(action) {
    for (;;) {
      if (!sample && !inNightWindow(new Date(), adapter.timeZone)) {
        const error = new Error('Night staging window ended');
        error.code = 'GRAPH_REBUILD_WINDOW_ENDED';
        throw error;
      }
      try { return await whileIdle(activity, action); }
      catch (error) {
        if (error.code !== 'GRAPH_REBUILD_PAUSED') throw error;
        console.error(JSON.stringify({ status: 'paused', reason: error.reason || 'interactive_turn', code: error.code }));
        await delay(1000);
      }
    }
  }
  async function stagePending() {
    for (;;) {
      try {
        const result = await worker.batch({ daytimeSample: sample });
        console.log(JSON.stringify(result));
        if (sample || result.status !== 'staged') break;
      } catch (error) {
        if (error.code !== 'GRAPH_REBUILD_PAUSED') throw error;
        console.error(JSON.stringify({ status: 'paused', reason: error.reason || 'interactive_turn', code: error.code }));
        if (!sample && !inNightWindow(new Date(), adapter.timeZone)) break;
        await delay(1000);
      }
    }
  }
  async function selectScope() {
    const scope = await admitted(() => store.selectNightScope());
    if (streamingMessages && scope.scope !== 'messages_only') {
      throw new Error('OPEN: streaming messages require messages_only staging scope');
    }
    console.log(JSON.stringify({ status: 'staging_scope', ...scope }));
  }
  try {
    await admitted(() => store.initialize());
    if (typeof adapter.prepareLegacyManifest === 'function') {
      await admitted(signal => adapter.prepareLegacyManifest(store, signal));
    }
    if (streamingMessages) await selectScope();
    const sources = adapter.listSources()[Symbol.asyncIterator]();
    for (;;) {
      const page = await admitted(() => sources.next());
      if (page.done) break;
      if (Array.isArray(page.value) && !page.value.length) continue;
      await admitted(() => store.enqueue(page.value));
      if (streamingMessages) await stagePending();
    }
    if (typeof adapter.auditSources === 'function') await admitted(signal => adapter.auditSources(signal));
    if (!sample && !streamingMessages) await selectScope();
    await stagePending();
    if (typeof adapter.auditSources === 'function') await admitted(signal => adapter.auditSources(signal));
    console.log(JSON.stringify({ status: 'staging_report', ...await admitted(() => store.report()),
      staging_parity: await admitted(() => store.verifyStagingParity()) }));
  } finally { await adapter.pool.end(); }
}

if (require.main === module) main().catch(error => {
  console.error(JSON.stringify({ status: 'failed', error: error.name,
    code: error.code || 'GRAPH_REBUILD_FAILED',
    message: error.name === 'KeeperError' || error.message.startsWith('OPEN:') ? error.message
      : 'Graph rebuild failed; inspect the private adapter and database diagnostics. No migration attempted.' }));
  process.exitCode = 1;
});

module.exports = { main };
