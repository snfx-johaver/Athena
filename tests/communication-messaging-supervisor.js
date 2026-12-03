'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { setImmediate: immediate } = require('node:timers/promises');
const { createSignalCorpusSupervisor, STOP_TIMEOUT_MS } = require('../lib/communicationMessagingSupervisor.cjs');
const { createCommunicationCorpus } = require('../lib/communicationCorpus');

async function flush() { await immediate(); }

async function main() {
  const missingReports = [];
  const missing = createSignalCorpusSupervisor({
    configPath: '', run: () => { throw new Error('must-not-run'); },
    report: event => missingReports.push(event),
  });
  assert.equal(missing.start().state, 'not-configured');
  assert.equal(missingReports[0].code, 'connector-config-not-configured');

  const timers = [];
  const cleared = [];
  const retryReports = [];
  let attempts = 0;
  const retry = createSignalCorpusSupervisor({
    configPath: path.resolve('private-signal-config.json'),
    readConfig: () => ({ channel: 'signal' }),
    run: async () => {
      attempts++;
      throw Object.assign(new Error('sensitive details must not be logged'), { code: 'EHOSTUNREACH' });
    },
    report: event => retryReports.push(event),
    timers: {
      setTimeout(callback, delay) {
        const timer = { callback, delay };
        timers.push(timer);
        return timer;
      },
      clearTimeout(timer) { cleared.push(timer); },
    },
  });
  retry.start();
  await flush();
  assert.equal(attempts, 1);
  assert.equal(timers[0].delay, 1000);
  timers[0].callback();
  await flush();
  assert.equal(attempts, 2);
  assert.equal(timers[1].delay, 2000);
  assert(retryReports.some(event => event.state === 'retrying'
    && event.coverage === 'PARTIAL; no provider replay guarantee'));
  assert(!JSON.stringify(retryReports).includes('sensitive details'));
  for (const delay of [4000, 8000, 16000, 32000, 60000, 60000]) {
    timers.at(-1).callback();
    await flush();
    assert.equal(timers.at(-1).delay, delay);
  }
  await retry.stop();
  assert(cleared.includes(timers.at(-1)));

  let aborted = false;
  const stopping = createSignalCorpusSupervisor({
    configPath: path.resolve('private-signal-config.json'),
    readConfig: () => ({}),
    run: (_config, { signal }) => new Promise(resolve => {
      signal.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true });
    }),
    report: () => {},
  });
  stopping.start();
  await flush();
  assert.equal((await stopping.stop()).state, 'stopped');
  assert.equal(aborted, true);

  let starts = 0, stops = 0;
  const corpus = createCommunicationCorpus({
    repository: {}, accounts: {}, enabled: () => true,
    signalConnector: { start() { starts++; }, async stop() { stops++; } },
  });
  corpus.start();
  await corpus.pause();
  corpus.start();
  assert.equal(starts, 2, 'the connector restarts after a module pause even with maintenance already running');
  await corpus.stop();
  assert.equal(stops, 2, 'pause and shutdown both stop the connector');

  const boundedTimers = [];
  const boundedReports = [];
  const bounded = createSignalCorpusSupervisor({
    configPath: path.resolve('private-signal-config.json'),
    readConfig: () => ({}),
    run: () => new Promise(() => {}),
    report: event => boundedReports.push(event),
    timers: {
      setTimeout(callback, delay) {
        const timer = { callback, delay };
        boundedTimers.push(timer);
        return timer;
      },
      clearTimeout() {},
    },
  });
  bounded.start();
  await flush();
  const stop = bounded.stop();
  assert.equal(boundedTimers[0].delay, STOP_TIMEOUT_MS);
  boundedTimers[0].callback();
  assert.equal((await stop).state, 'stopped');
  assert(boundedReports.some(event => event.code === 'connector-stop-timeout'));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
