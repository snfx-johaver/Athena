'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { errorCode } = require('./communicationMessagingConnector.cjs');
const { run: runSignalWorker } = require('./communicationMessagingSignalWorker.cjs');

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 60000;
const STOP_TIMEOUT_MS = 2500;

function createSignalCorpusSupervisor({
  configPath = process.env.ATHENA_SIGNAL_CORPUS_CONFIG,
  run = runSignalWorker,
  readConfig = file => JSON.parse(fs.readFileSync(file, 'utf8')),
  report = event => console.log(`[signal-corpus] ${JSON.stringify(event)}`),
  timers = { setTimeout, clearTimeout },
} = {}) {
  let started = false;
  let state = 'stopped';
  let retries = 0;
  let lastError = null;
  let activeController = null;
  let activeTask = null;
  let retryTimer = null;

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

  function launch() {
    if (!started || activeTask) return;
    const controller = new AbortController();
    activeController = controller;
    emit({ state: 'starting' });
    const task = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const config = readConfig(configPath);
      await run(config, {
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
      scheduleRetry(code);
    }).finally(() => {
      if (activeController === controller) activeController = null;
      if (activeTask === task) activeTask = null;
      if (!started && state !== 'not-configured') state = 'stopped';
    });
    activeTask = task;
  }

  function start() {
    if (started) return status();
    if (typeof configPath !== 'string' || !configPath.trim()) {
      emit({ state: 'not-configured', code: 'connector-config-not-configured' });
      return status();
    }
    if (!path.isAbsolute(configPath)) {
      emit({ state: 'failed', code: 'connector-config-path-invalid' });
      return status();
    }
    started = true;
    retries = 0;
    launch();
    return status();
  }

  async function stop() {
    started = false;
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
      if (!result.completed) emit({ state: 'failed', code: 'connector-stop-timeout' });
      else if (result.error) emit({ state: 'failed', code: errorCode(result.error) });
    }
    state = 'stopped';
    return status();
  }

  function status() {
    return { state, retries, lastError };
  }

  return { start, stop, status };
}

module.exports = { createSignalCorpusSupervisor, MIN_RETRY_MS, MAX_RETRY_MS, STOP_TIMEOUT_MS };
