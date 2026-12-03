'use strict';

const fs = require('node:fs');
const { createConnector } = require('./communicationMessagingConnector.cjs');
let connector, queue = Promise.resolve(), queued = 0, timer, draining = false;
function errorDetails(error) {
  const details = [];
  if (error.discardedHistory) details.push(`discarded ${error.discardedHistory} unsupported historical retry copies`);
  if (error.withheld && Object.keys(error.withheld).length) details.push(`withheld ${JSON.stringify(error.withheld)}`);
  if (error.purged && error.purged.active + error.purged.quarantined > 0) {
    details.push(`disabled-source cleanup removed ${error.purged.active} pending and ${error.purged.quarantined} quarantined events`);
  }
  return details.length ? '; ' + details.join('; ') : '';
}
function current() {
  if (!connector) {
    const file = process.env.ATHENA_WHATSAPP_CORPUS_CONFIG;
    if (!file) throw new Error('connector-private-config-required');
    connector = createConnector(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (connector.config.channel !== 'whatsapp') throw new Error('connector-source-mismatch');
    timer = setInterval(() => {
      if (draining) return;
      draining = true;
      connector.drain().then(result => {
        if (result.delivered) console.error('[Athena corpus] delivered', result.delivered);
        if (result.discardedHistory) {
          console.error('[Athena corpus] discarded unsupported historical retry copies', result.discardedHistory,
            '; reasons', JSON.stringify(result.withheld));
        }
        if (Object.keys(result.withheld).length) {
          console.error('[Athena corpus] withheld queued events', JSON.stringify(result.withheld));
        }
      }).catch(error => {
        console.error('[Athena corpus]', (error.code || 'connector-delivery-unconfirmed') + errorDetails(error));
      })
        .finally(() => { draining = false; });
    }, 1000);
    timer.unref();
  }
  return connector;
}
function capture(event, history, origin = 'live-event') {
  if (!process.env.ATHENA_WHATSAPP_CORPUS_CONFIG) {
    if (origin === 'api-send') console.error('[Athena corpus] api-send:retention-not-configured');
    return;
  }
  if (queued >= 25) {
    console.error('[Athena corpus]', origin + ':connector-capture-overflow-gap');
    return;
  }
  queued++;
  queue = queue.then(async () => {
    const result = await current().capture(event, history);
    console.error('[Athena corpus]', origin + ':' + (result.withheld ? 'withheld:' + result.withheld : 'staged'));
  }).catch(error => console.error('[Athena corpus]',
    origin + ':' + (error.code || 'connector-capture-unconfirmed-gap') + errorDetails(error)))
    .finally(() => { queued--; });
  return queue;
}
function captureSent(event) {
  return capture(event, false, 'api-send');
}
module.exports = { capture, captureSent };
