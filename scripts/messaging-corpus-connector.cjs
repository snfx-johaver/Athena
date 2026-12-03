'use strict';

const fs = require('node:fs');
const { errorCode } = require('../lib/communicationMessagingConnector.cjs');
const { run } = require('../lib/communicationMessagingSignalWorker.cjs');

if (require.main === module) {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  Promise.resolve().then(() => {
    if (process.argv.length !== 3) throw new Error('usage: node scripts/messaging-corpus-connector.cjs PRIVATE_CONFIG');
    return run(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), { signal: controller.signal });
  }).catch(error => { console.error(errorCode(error)); process.exitCode = 1; });
}

module.exports = { run };
