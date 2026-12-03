'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { errorCode } = require('./communicationMessagingConnector.cjs');
const { run: runSignalWorker } = require('./communicationMessagingSignalWorker.cjs');

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 60000;
const STOP_TIMEOUT_MS = 2500;
const CONFIG_FAILURES = new Set(['connector-config-invalid', 'connector-config-unreadable',
  'connector-invalid-configuration', 'connector-private-https-required',
  'connector-passive-signal-json-rpc-required', 'connector-invalid-passive-receive-url']);

function createSignalCorpusSupervisor({
  dataDir = path.join(__dirname, '..', 'data'),
  env = process.env,
  configPath,
  run = runSignalWorker,
  readConfig = file => JSON.parse(fs.readFileSync(file, 'utf8')),
  report = event => console.log(`[signal-corpus] ${JSON.stringify(event)}`),
  timers = { setTimeout, clearTimeout },
} = {}) {
  const envHasPath = !!env && Object.hasOwn(env, 'ATHENA_SIGNAL_CORPUS_CONFIG');
  const explicitConfigPath = configPath !== undefined || envHasPath;
  const configuredPath = configPath !== undefined ? configPath : env?.ATHENA_SIGNAL_CORPUS_CONFIG;
  const resolvedConfigPath = explicitConfigPath ? configuredPath : path.join(dataDir, 'private', 'signal-corpus.json');
  let started = false;
  let state = 'stopped';
  let retries = 0;
  let lastError = null;
  let activeController = null;
  let activeTask = null;
  let retryTimer = null;
  let restartPending = false;
  let restartConfig;

  function configFailure(error) {
    if (error?.code === 'connector-config-invalid' || error?.code === 'connector-config-unreadable') return error;
    const code = error instanceof SyntaxError ? 'connector-config-invalid'
      : ['EACCES', 'EPERM', 'EISDIR', 'ENOENT', 'ENOTDIR'].includes(error?.code)
        ? 'connector-config-unreadable' : 'connector-config-invalid';
    return Object.assign(new Error(code), { code });
  }

  function loadConfig() {
    try {
      const config = readConfig(resolvedConfigPath);
      if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw Object.assign(new Error('connector-config-invalid'), { code: 'connector-config-invalid' });
      }
      return config;
    } catch (error) {
      if (!explicitConfigPath && error?.code === 'ENOENT') return null;
      throw configFailure(error);
    }
  }

  function emit(event) {
    if (event.state === 'subscribed') {
      retries = 0;
      lastError = null;
      state = 'subscribed';
    } else if (['starting', 'failed', 'retrying', 'stopped', 'not-configured'].includes(event.state)) {
      state = event.state;
      if (event.state === 'failed' || event.state === 'retrying') lastError = event.code || null;
    }
    report(event);
  }

  function scheduleRetry(code) {
    if (!started || retryTimer) return;
    const delayMs = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * (2 ** Math.min(retries, 6)));
    retries++;
    emit({ state: 'retrying', code, delayMs, coverage: 'PARTIAL; no provider replay guarantee' });
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      launch();
    }, delayMs);
    retryTimer?.unref?.();
  }

  function launch(config) {
    if (!started || activeTask) return;
    const controller = new AbortController();
    activeController = controller;
    emit({ state: 'starting' });
    const task = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const currentConfig = config === undefined ? loadConfig() : config;
      if (currentConfig === null) {
        started = false;
        emit({ state: 'not-configured', code: 'connector-config-not-configured' });
        return;
      }
      await run(currentConfig, {
        signal: controller.signal,
        report: event => {
          if (event?.state === 'subscribed') {
            retries = 0;
            lastError = null;
            state = 'subscribed';
          }
          report(event);
        },
      });
      if (started && !controller.signal.aborted) {
        const code = 'connector-receive-ended';
        emit({ state: 'failed', code, coverage: 'PARTIAL; no provider replay guarantee' });
        scheduleRetry(code);
      }
    }).catch(error => {
      if (!started || controller.signal.aborted) return;
      const code = errorCode(error);
      emit({ state: 'failed', code, coverage: 'PARTIAL; no provider replay guarantee' });
      if (CONFIG_FAILURES.has(code)) {
        started = false;
        restartPending = false;
        restartConfig = undefined;
      } else {
        scheduleRetry(code);
      }
    }).finally(() => {
      if (activeController === controller) activeController = null;
      if (activeTask === task) activeTask = null;
      if (restartPending && started) {
        const nextConfig = restartConfig;
        restartPending = false;
        restartConfig = undefined;
        launch(nextConfig);
      } else if (!started && state !== 'not-configured'
          && (state !== 'failed' || lastError === 'connector-stop-timeout')) {
        state = 'stopped';
      }
    });
    activeTask = task;
  }

  function start() {
    if (started) return status();
    if (typeof resolvedConfigPath !== 'string' || !resolvedConfigPath.trim()
        || !path.isAbsolute(resolvedConfigPath)) {
      emit({ state: 'failed', code: 'connector-config-path-invalid' });
      return status();
    }
    let config;
    try { config = loadConfig(); }
    catch (error) {
      emit({ state: 'failed', code: errorCode(error) });
      return status();
    }
    if (config === null) {
      emit({ state: 'not-configured', code: 'connector-config-not-configured' });
      return status();
    }
    started = true;
    retries = 0;
    if (activeTask) {
      restartPending = true;
      restartConfig = config;
    } else launch(config);
    return status();
  }

  async function stop() {
    const wasStarted = started;
    started = false;
    restartPending = false;
    restartConfig = undefined;
    if (retryTimer) {
      timers.clearTimeout(retryTimer);
      retryTimer = null;
    }
    activeController?.abort();
    const task = activeTask;
    if (task) {
      let timeout;
      const result = await Promise.race([
        task.then(() => ({ completed: true }), error => ({ completed: true, error })),
        new Promise(resolve => {
          timeout = timers.setTimeout(() => resolve({ completed: false }), STOP_TIMEOUT_MS);
        }),
      ]);
      if (timeout) timers.clearTimeout(timeout);
      if (!result.completed && activeTask === task) {
        emit({ state: 'failed', code: 'connector-stop-timeout' });
      } else if (result.error) emit({ state: 'failed', code: errorCode(result.error) });
    }
    if (!started && !activeTask && state !== 'not-configured'
        && (wasStarted || state !== 'failed' || lastError === 'connector-stop-timeout')) state = 'stopped';
    return status();
  }

  function status() {
    return { state, retries, lastError };
  }

  return { start, stop, status };
}

module.exports = { createSignalCorpusSupervisor, MIN_RETRY_MS, MAX_RETRY_MS, STOP_TIMEOUT_MS };
