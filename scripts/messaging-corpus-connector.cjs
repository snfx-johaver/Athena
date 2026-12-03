'use strict';

const fs = require('node:fs');
const { createConnector, errorCode } = require('../lib/communicationMessagingConnector.cjs');

async function run(config, { signal, WebSocket = require('ws'), fetchImpl,
  report = value => console.log(JSON.stringify(value)) } = {}) {
  const connector = createConnector(config, { fetchImpl });
  if (config.channel !== 'signal' || config.receiveMode !== 'json-rpc') throw new Error('connector-passive-signal-json-rpc-required');
  const endpoint = new URL(config.receiveUrl);
  if (!['ws:', 'wss:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
      || endpoint.pathname !== '/v1/receive/' + encodeURIComponent(config.signalAccount)
      || endpoint.search || endpoint.hash) throw new Error('connector-invalid-passive-receive-url');
  await connector.authorized();
  const socket = new WebSocket(endpoint, { maxPayload: 2 * 1024 * 1024 });
  let chain = Promise.resolve(), draining = false, failed = false, queued = 0;
  const counts = { staged: 0, delivered: 0, withheld: {}, gaps: 0 };
  function failure(error) {
    if (failed) return;
    failed = true; counts.gaps++;
    report({ state: 'failed', code: /^[a-z0-9-]+$/.test(error.code || '') ? error.code : 'connector-receive-unconfirmed',
      counts, coverage: 'PARTIAL; no provider replay guarantee' });
    socket.terminate();
  }
  async function drain() {
    if (draining || failed) return;
    draining = true;
    try { counts.delivered += (await connector.drain()).delivered; }
    catch (error) { failure(error); }
    finally { draining = false; }
  }
  const timer = setInterval(() => { void drain(); }, 1000);
  const abort = () => socket.close();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await new Promise((resolve, reject) => {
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
      socket.on('error', error => { failure(error); reject(new Error('connector-receive-unconfirmed')); });
      socket.on('close', () => {
        if (signal?.aborted && !failed) resolve();
        else reject(new Error('connector-receive-closed-gap'));
      });
    });
  } finally {
    clearInterval(timer); signal?.removeEventListener('abort', abort);
    socket.terminate(); await chain;
  }
}
if (require.main === module) {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort());
  Promise.resolve().then(() => {
    if (process.argv.length !== 3) throw new Error('usage: node scripts/messaging-corpus-connector.cjs PRIVATE_CONFIG');
    return run(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), { signal: controller.signal });
  }).catch(error => { console.error(errorCode(error)); process.exitCode = 1; });
}
module.exports = { run };
