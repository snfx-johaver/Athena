'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: immediate } = require('node:timers/promises');
const { createSignalCorpusSupervisor, STOP_TIMEOUT_MS } = require('../lib/communicationMessagingSupervisor.cjs');
const { createCommunicationCorpus } = require('../lib/communicationCorpus');

async function flush() { await immediate(); }

let cleanup = () => {};

async function main() {
  const configRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-signal-supervisor-'));
  cleanup = () => fs.rmSync(configRoot, { recursive: true, force: true });
  const defaultConfigPath = path.join(configRoot, 'private', 'signal-corpus.json');
  const missingReports = [];
  let configSeen;
  const missing = createSignalCorpusSupervisor({
    dataDir: configRoot, env: {}, readConfig: file => JSON.parse(fs.readFileSync(file, 'utf8')),
    run: (config, { signal }) => new Promise(resolve => {
      configSeen = config;
      signal.addEventListener('abort', resolve, { once: true });
    }),
    report: event => missingReports.push(event),
  });
  assert.equal(missing.start().state, 'not-configured');
  assert.equal(missingReports[0].code, 'connector-config-not-configured');
  assert.equal(fs.existsSync(path.dirname(defaultConfigPath)), false, 'a missing private config is not created implicitly');
  fs.mkdirSync(path.dirname(defaultConfigPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(defaultConfigPath, JSON.stringify({ channel: 'signal' }), { mode: 0o600 });
  assert.equal(missing.start().state, 'starting');
  await flush();
  assert.equal(configSeen.channel, 'signal');
  assert.equal((await missing.stop()).state, 'stopped');

  const overridePath = path.join(configRoot, 'override.json');
  fs.writeFileSync(overridePath, JSON.stringify({ channel: 'signal' }), { mode: 0o600 });
  let overrideReadPath;
  const override = createSignalCorpusSupervisor({
    dataDir: configRoot, env: { ATHENA_SIGNAL_CORPUS_CONFIG: overridePath },
    readConfig: file => { overrideReadPath = file; return JSON.parse(fs.readFileSync(file, 'utf8')); },
    run: (_config, { signal }) => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })),
    report: () => {},
  });
  assert.equal(override.start().state, 'starting');
  assert.equal(overrideReadPath, overridePath, 'the optional environment override remains supported');
  await flush();
  assert.equal((await override.stop()).state, 'stopped');

  fs.writeFileSync(defaultConfigPath, '{', { mode: 0o600 });
  const malformedReports = [];
  const malformed = createSignalCorpusSupervisor({
    dataDir: configRoot, env: {}, report: event => malformedReports.push(event),
  });
  assert.equal(malformed.start().state, 'failed');
  assert.equal(malformed.status().lastError, 'connector-config-invalid');
  assert(malformedReports.some(event => event.code === 'connector-config-invalid'));

  const unreadable = createSignalCorpusSupervisor({
    dataDir: configRoot, env: {}, readConfig: () => {
      throw Object.assign(new Error('private file denied'), { code: 'EACCES' });
    },
    report: () => {},
  });
  assert.equal(unreadable.start().state, 'failed');
  assert.equal(unreadable.status().lastError, 'connector-config-unreadable');

  const explicitMissing = createSignalCorpusSupervisor({
    dataDir: configRoot, env: {}, configPath: path.join(configRoot, 'explicit-missing.json'), report: () => {},
  });
  assert.equal(explicitMissing.start().state, 'failed');
  assert.equal(explicitMissing.status().lastError, 'connector-config-unreadable');

  const timers = [];
  const cleared = [];
  const retryReports = [];
  let attempts = 0;
  const retry = createSignalCorpusSupervisor({
    configPath: path.join(configRoot, 'explicit-signal-config.json'),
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
    configPath: path.join(configRoot, 'explicit-signal-config.json'),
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
    configPath: path.join(configRoot, 'explicit-signal-config.json'),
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
  assert.equal((await stop).state, 'failed');
  assert(boundedReports.some(event => event.code === 'connector-stop-timeout'));

  const delayedTimers = [];
  const delayedReports = [];
  let settleFirst;
  let settleSecond;
  let delayedAttempts = 0;
  const delayed = createSignalCorpusSupervisor({
    configPath: path.join(configRoot, 'explicit-signal-config.json'),
    readConfig: () => ({}),
    run: (_config, { signal }) => {
      delayedAttempts++;
      if (delayedAttempts === 1) {
        return new Promise(resolve => { settleFirst = resolve; });
      }
      return new Promise(resolve => {
        settleSecond = resolve;
        signal.addEventListener('abort', resolve, { once: true });
      });
    },
    report: event => delayedReports.push(event),
    timers: {
      setTimeout(callback, delay) {
        const timer = { callback, delay };
        delayedTimers.push(timer);
        return timer;
      },
      clearTimeout() {},
    },
  });
  delayed.start();
  await flush();
  const delayedStop = delayed.stop();
  assert.equal(delayedTimers[0].delay, STOP_TIMEOUT_MS);
  delayedTimers[0].callback();
  assert.equal((await delayedStop).state, 'failed');
  assert.equal(delayed.status().lastError, 'connector-stop-timeout');

  delayed.start();
  await flush();
  assert.equal(delayedAttempts, 1, 'restart waits for the previous worker to settle');
  settleFirst();
  await flush();
  assert.equal(delayedAttempts, 2, 'restart launches once after the previous worker settles');
  assert.equal(delayed.status().state, 'starting');
  await flush();
  assert.equal(delayedAttempts, 2, 'deferred restart does not duplicate the worker');
  const finalStop = delayed.stop();
  settleSecond();
  assert.equal((await finalStop).state, 'stopped');
  await flush();
  assert.equal(delayedAttempts, 2, 'a completed stop does not schedule another worker');
  assert(delayedReports.some(event => event.code === 'connector-stop-timeout'));
  cleanup();
}

main().catch(error => {
  console.error(error);
  cleanup();
  process.exitCode = 1;
});
