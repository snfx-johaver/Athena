'use strict';

const fs = require('node:fs');
const { createConnector } = require('./communicationMessagingConnector.cjs');
let connector, queue = Promise.resolve(), queued = 0, timer, draining = false;
function current() {
  if (!connector) {
    const file = process.env.ATHENA_WHATSAPP_CORPUS_CONFIG;
    if (!file) throw new Error('connector-private-config-required');
    connector = createConnector(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (connector.config.channel !== 'whatsapp') throw new Error('connector-source-mismatch');
    timer = setInterval(() => {
      if (draining) return;
      draining = true;
      connector.drain().catch(error => console.error('[Athena corpus]', error.code || 'connector-delivery-unconfirmed'))
        .finally(() => { draining = false; });
    }, 1000);
    timer.unref();
  }
  return connector;
}
function capture(event, history) {
  if (!process.env.ATHENA_WHATSAPP_CORPUS_CONFIG) return;
  if (queued >= 25) {
    console.error('[Athena corpus] connector-capture-overflow-gap');
    return;
  }
  queued++;
  queue = queue.then(async () => {
    const result = await current().capture(event, history);
    console.error('[Athena corpus]', result.withheld ? 'withheld:' + result.withheld : 'staged');
  }).catch(error => console.error('[Athena corpus]', error.code || 'connector-capture-unconfirmed-gap'))
    .finally(() => { queued--; });
}
module.exports = { capture };
