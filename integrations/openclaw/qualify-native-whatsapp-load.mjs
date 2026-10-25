import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function qualifyNativeWhatsAppLoad(candidateRoot, hostRoot) {
  const root = fs.realpathSync(candidateRoot), host = fs.realpathSync(hostRoot);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  const native = JSON.parse(fs.readFileSync(path.join(host, 'package.json')));
  assert.equal(pkg.name, '@openclaw/whatsapp');
  assert.equal(pkg.version, '2026.10.6');
  assert.equal(native.name, 'openclaw');
  assert.equal(native.version, '2026.10.6');
  const lockHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'package-lock.json'))).digest('hex');
  assert.equal(lockHash, '6c7b25e93a92cedf6c05cc781252a16a77f96590cc81fbdf5b16581497881617');
  const require = createRequire(path.join(root, 'package.json'));
  assert.equal(fs.realpathSync(require.resolve('openclaw/plugin-sdk/channel-entry-contract')),
    fs.realpathSync(path.join(host, 'dist', 'plugin-sdk', 'channel-entry-contract.js')));
  const quotePath = path.join(root, 'dist', '.setup', 'group-session-key-BbTPosdy.mjs');
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(quotePath)).digest('hex'),
    '562056af50d705f84e78c755f33d1fa2dc3aba1552aa7c7acd937d501d53fe9c');
  const entries = {
    'index.js': 'default', 'setup-entry.js': 'default',
    'channel-plugin-api.js': 'whatsappPlugin', 'runtime-setter-api.js': 'setWhatsAppRuntime',
    'action-runtime-api.js': 'handleWhatsAppAction',
  };
  for (const [name, exported] of Object.entries(entries)) {
    const loaded = await import(pathToFileURL(path.join(root, 'dist', name)));
    assert.notEqual(loaded[exported], undefined, name);
    if (name === 'index.js') assert.equal(loaded.default.id, 'whatsapp');
  }
  const quote = (await import(pathToFileURL(quotePath))).r;
  assert.equal(quote({}), undefined);
  assert.throws(() => quote({ messageId: 'synthetic', remoteJid: '123@s.whatsapp.net' }), /Explicit WhatsApp reply/);
  assert.equal(quote({ messageId: 'synthetic', remoteJid: '123@s.whatsapp.net', messageText: 'synthetic' })
    .quoted.key.id, 'synthetic');
  return { hostVersion: native.version, importedEntries: Object.keys(entries),
    dependencyLockSha256: lockHash,
    registrationQualified: false, accountAccessed: false, effectsQualified: false };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: qualify-native-whatsapp-load.mjs <candidate-package> <native-host-root>');
    console.log(JSON.stringify(await qualifyNativeWhatsAppLoad(process.argv[2], process.argv[3])));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
