'use strict';
const crypto = require('node:crypto');

const REVISION = 'fe06181dc5ecc01cf8904abbfc26925925efefbc';
const PIN = '797c250a3103dccb632d5935778146d66f4dfaef8ba6f44df54e3c836e1f5fbc';
const BEFORE = `  // Baileys needs quote content; a cache miss uses the ordinary unquoted send.
  if (!id || !quotedRemoteJid || !previewText) {
    return undefined;
  }`;
const AFTER = `  if (!id) {
    return undefined;
  }
  if (!quotedRemoteJid || !previewText) {
    throw new Error("Explicit WhatsApp reply requires the original quoted message; no message was sent");
  }`;

function remediateNativeWhatsApp(bytes) {
  if (!Buffer.isBuffer(bytes) || crypto.createHash('sha256').update(bytes).digest('hex') !== PIN) {
    throw new Error(`Native WhatsApp source does not match reviewed ${REVISION}`);
  }
  const source = bytes.toString('utf8'), at = source.indexOf(BEFORE);
  if (at < 0 || source.indexOf(BEFORE, at + BEFORE.length) >= 0) {
    throw new Error('Native WhatsApp quote patch anchor is missing or ambiguous');
  }
  const output = source.slice(0, at) + AFTER + source.slice(at + BEFORE.length);
  if (crypto.createHash('sha256').update(output.replace(AFTER, BEFORE)).digest('hex') !== PIN) {
    throw new Error('Native WhatsApp quote patch does not restore the reviewed source');
  }
  return output;
}

module.exports = { remediateNativeWhatsApp, REVISION, PIN };
if (require.main === module) {
  try {
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== '--source-file' || args[2] !== '--output-file') {
      throw new Error('Usage: remediate-native-whatsapp.cjs --source-file <quoted-message.ts> --output-file <new-file>');
    }
    const output = remediateNativeWhatsApp(fs.readFileSync(args[1]));
    fs.writeFileSync(args[3], output, { flag: 'wx', mode: 0o600 });
    console.log('Created native WhatsApp source candidate only; no installation, pairing or message send.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
