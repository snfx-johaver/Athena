'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { hash, errorCode } = require('../lib/communicationMessagingConnector.cjs');
const ANCHOR = 'const info = evt.info;';
const SEND_START = '    async sendMessage(jid, text) {';
const SEND_END = '    async getChats() {';
function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('connector-send-boundary-mismatch');
  return source.replace(anchor, replacement);
}
function patched(source, expectedSha256, modulePath) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256 || '') || hash(source) !== expectedSha256) {
    throw new Error('connector-source-digest-mismatch');
  }
  if (!path.isAbsolute(modulePath) || source.split(ANCHOR).length !== 2
      || !source.includes('import { createRequire } from \'node:module\';')
      || source.includes('ATHENA_CORPUS_HOOK')) throw new Error('connector-source-boundary-mismatch');
  const start = source.indexOf(SEND_START), end = source.indexOf(SEND_END, start);
  if (start < 0 || end < 0 || source.split(SEND_START).length !== 2) {
    throw new Error('connector-send-boundary-mismatch');
  }
  let send = source.slice(start, end);
  send = replaceOnce(send, 'return this._withRetry(async () => {',
    'let corpusEvent;\n        const sent = await this._withRetry(async () => {');
  send = replaceOnce(send, 'const result = await this.client.sendMessage(jid, { conversation: text });',
    'const result = await this.client.sendMessage(jid, { conversation: text });\n'
    + '            corpusEvent = { info: { chat: jid, sender: this.jid, isFromMe: true,\n'
    + '                id: result?.id || result?.key?.id, timestamp: result?.timestamp },\n'
    + '                message: { conversation: text } };');
  send = replaceOnce(send, "}, 'sendMessage');",
    "}, 'sendMessage');\n        /* ATHENA_CORPUS_API_SEND */\n"
    + `        try { createRequire(import.meta.url)(${JSON.stringify(modulePath)}).captureSent(corpusEvent); }\n`
    + "        catch { console.error('[Athena corpus] api-send:connector-hook-unavailable-gap'); }\n"
    + '        return sent;');
  return (source.slice(0, start) + send + source.slice(end)).replace(ANCHOR, '/* ATHENA_CORPUS_HOOK */\n'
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
