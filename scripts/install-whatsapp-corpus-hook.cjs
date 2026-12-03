'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { hash, errorCode } = require('../lib/communicationMessagingConnector.cjs');
const ANCHOR = 'const info = evt.info;';
function patched(source, expectedSha256, modulePath) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256 || '') || hash(source) !== expectedSha256) {
    throw new Error('connector-source-digest-mismatch');
  }
  if (!path.isAbsolute(modulePath) || source.split(ANCHOR).length !== 2
      || !source.includes('import { createRequire } from \'node:module\';')
      || source.includes('ATHENA_CORPUS_HOOK')) throw new Error('connector-source-boundary-mismatch');
  return source.replace(ANCHOR, '/* ATHENA_CORPUS_HOOK */\n'
    + `            try { createRequire(import.meta.url)(${JSON.stringify(modulePath)}).capture(evt, isHistorySync); }\n`
    + "            catch { console.error('[Athena corpus] connector-hook-unavailable-gap'); }\n            " + ANCHOR);
}
if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('usage: node scripts/install-whatsapp-corpus-hook.cjs PRIVATE_CONFIG');
    const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    if (!path.isAbsolute(config.clientPath) || !path.isAbsolute(config.outputPath)
        || config.clientPath === config.outputPath) throw new Error('connector-distinct-overlay-output-required');
    const output = patched(fs.readFileSync(config.clientPath, 'utf8'), config.expectedClientSha256, config.modulePath);
    fs.writeFileSync(config.outputPath, output, { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ patchedSha256: hash(output), originalSha256: config.expectedClientSha256 }));
  } catch (error) { console.error(errorCode(error)); process.exitCode = 1; }
}
module.exports = { patched };
