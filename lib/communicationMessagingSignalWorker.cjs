'use strict';

const { createConnector, errorCode } = require('./communicationMessagingConnector.cjs');

async function run(config, { signal, WebSocket = require('ws'), fetchImpl,
  report = value => console.log(JSON.stringify(value)) } = {}) {
  const connector = createConnector(config, { fetchImpl, signal });
  if (config.channel !== 'signal' || config.receiveMode !== 'json-rpc') throw new Error('connector-passive-signal-json-rpc-required');
  const endpoint = new URL(config.receiveUrl);
  if (!['ws:', 'wss:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
      || endpoint.pathname !== '/v1/receive/' + encodeURIComponent(config.signalAccount)
      || endpoint.search || endpoint.hash) throw new Error('connector-invalid-passive-receive-url');
  const counts = { staged: 0, delivered: 0, discardedHistory: 0, withheld: {}, gaps: 0 };
  function addWithheld(items) {
    for (const [reason, count] of Object.entries(items || {})) {
      counts.withheld[reason] = (counts.withheld[reason] || 0) + count;
    }
  }
  function reportPurged(error) {
    if (error.purged && error.purged.active + error.purged.quarantined > 0) {
      report({ state: 'source-disabled-cleanup', purged: error.purged, coverage: 'PARTIAL' });
    }
  }
  try { await connector.authorized(); }
  catch (error) {
    reportPurged(error);
    throw error;
  }
  const socket = new WebSocket(endpoint, { maxPayload: 2 * 1024 * 1024 });
  let chain = Promise.resolve(), draining = false, failed = false, queued = 0;
  let resolveRun, rejectRun;
  function failure(error) {
    if (failed || signal?.aborted) return;
    failed = true; counts.gaps++;
    if (error.withheld) {
      addWithheld(error.withheld);
      report({ state: 'records-withheld', withheld: error.withheld, counts, coverage: 'PARTIAL' });
    }
    if (error.discardedHistory) {
      counts.discardedHistory += error.discardedHistory;
      report({ state: 'history-discarded', discarded: error.discardedHistory,
        reasons: error.withheld || {}, counts, coverage: 'PARTIAL; no historical import' });
    }
    reportPurged(error);
    report({ state: 'failed', code: errorCode(error), counts, coverage: 'PARTIAL; no provider replay guarantee' });
    socket.terminate();
    rejectRun(new Error('connector-receive-unconfirmed'));
  }
  async function drain() {
    if (draining || failed || signal?.aborted) return;
    draining = true;
    try {
      const result = await connector.drain();
      counts.delivered += result.delivered;
      counts.discardedHistory += result.discardedHistory;
      addWithheld(result.withheld);
      if (result.discardedHistory) {
        report({ state: 'history-discarded', discarded: result.discardedHistory,
          reasons: result.withheld, counts, coverage: 'PARTIAL; no historical import' });
      }
      if (Object.keys(result.withheld).length) {
        report({ state: 'records-withheld', withheld: result.withheld, counts, coverage: 'PARTIAL' });
      }
    }
    catch (error) { failure(error); }
    finally { draining = false; }
  }
  const timer = setInterval(() => { void drain(); }, 1000);
  const abort = () => {
    socket.terminate();
    resolveRun?.();
  };
  try {
    await new Promise((resolve, reject) => {
      resolveRun = resolve; rejectRun = reject;
      socket.on('open', () => { report({ state: 'subscribed', coverage: 'PARTIAL; incoming events from this connection only' }); });
      socket.on('message', data => {
        if (queued >= 25) { failure(new Error('connector-capture-overflow-gap')); return; }
        queued++;
        chain = chain.then(async () => {
          if (failed || signal?.aborted) return;
          const result = await connector.capture(JSON.parse(data.toString()));
          if (result.staged) counts.staged++;
          else counts.withheld[result.withheld] = (counts.withheld[result.withheld] || 0) + 1;
          report({ state: 'observed', counts, coverage: 'PARTIAL' });
        }).catch(failure).finally(() => { queued--; });
      });
      socket.on('error', error => {
        failure(error);
        if (signal?.aborted) resolve();
        else reject(new Error('connector-receive-unconfirmed'));
      });
      socket.on('close', () => {
        if (signal?.aborted && !failed) resolve();
        else if (!failed) {
          failed = true; counts.gaps++;
          report({ state: 'failed', code: 'connector-receive-closed-gap', counts,
            coverage: 'PARTIAL; no provider replay guarantee' });
          reject(new Error('connector-receive-closed-gap'));
        }
      });
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
  } finally {
    clearInterval(timer); signal?.removeEventListener('abort', abort);
    socket.terminate(); await chain;
  }
}

module.exports = { run };
