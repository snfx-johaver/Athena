'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { ARTIFACT, QUOTE_PATH, QUOTE_PIN, LICENSE_PIN, RUNTIME_LOCK_PIN,
  unpackPinnedArtifact, buildNativeWhatsAppPackage, writeNativeWhatsAppPackage } =
  require('../integrations/openclaw/package-native-whatsapp.cjs');

function qualify(archive, license) {
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  const before = sha(archive);
  const original = unpackPinnedArtifact(archive);
  const { files, manifest } = buildNativeWhatsAppPackage(archive, license);
  assert.equal(before, ARTIFACT.sha256);
  assert.equal(sha(archive), before);
  assert.equal(sha(license), LICENSE_PIN);
  assert.equal(original.size, ARTIFACT.files);
  assert.equal(files.size, ARTIFACT.files + 2);
  assert.equal(sha(files.get('package-lock.json')), RUNTIME_LOCK_PIN);
  assert.equal(sha(original.get(QUOTE_PATH)), QUOTE_PIN);
  assert.equal(manifest.authenticated, false);
  assert.equal(manifest.installed, false);
  assert.equal(manifest.connected, false);
  assert.equal(manifest.effectsQualified, false);
  for (const [name, content] of original) {
    if (name !== QUOTE_PATH && name !== 'package.json') assert.deepEqual(files.get(name), content, name);
  }
  const packageBefore = JSON.parse(original.get('package.json'));
  const packageAfter = JSON.parse(files.get('package.json'));
  assert.deepEqual(packageAfter, { ...packageBefore,
    files: [...packageBefore.files, 'snfx-package-candidate.json'] });
  const extract = bytes => {
    const source = bytes.toString('utf8');
    const start = source.indexOf('function buildQuotedMessageOptions(params) {');
    const end = source.indexOf('\n//#endregion', start);
    assert(start > 0 && end > start);
    return vm.runInNewContext(source.slice(start, end) + '\n;buildQuotedMessageOptions', {
      formatMediaPlaceholderText: () => '', resolveQuotedRemoteJid: params => params.quotedRemoteJid,
    }, { timeout: 1000 });
  };
  const baseline = extract(original.get(QUOTE_PATH)), candidate = extract(files.get(QUOTE_PATH));
  assert.equal(baseline({ messageId: 'original', remoteJid: '123@s.whatsapp.net' }), undefined,
    'Published package still silently drops an explicit quote without original content');
  assert.equal(candidate({}), undefined);
  for (const params of [{ messageId: 'original' },
    { messageId: 'original', remoteJid: '123@s.whatsapp.net' }]) {
    assert.throws(() => candidate(params), /Explicit WhatsApp reply/);
  }
  const quoted = candidate({ messageId: 'original', remoteJid: '123@s.whatsapp.net', messageText: 'synthetic' });
  assert.equal(quoted.quoted.key.id, 'original');
  assert.equal(quoted.quoted.message.conversation, 'synthetic');
  for (const value of [undefined, Buffer.alloc(0), Buffer.from(archive.subarray(1))]) {
    assert.throws(() => buildNativeWhatsAppPackage(value, license), /reviewed official/);
  }
  const changed = Buffer.from(archive);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => buildNativeWhatsAppPackage(changed, license), /reviewed official/);
  assert.throws(() => buildNativeWhatsAppPackage(archive, Buffer.from('missing license')), /exact OpenClaw source MIT license/);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-whatsapp-package-'));
  const input = path.join(directory, 'official.tgz'), licenseFile = path.join(directory, 'LICENSE');
  const output = path.join(directory, 'candidate');
  try {
    fs.writeFileSync(input, archive);
    fs.writeFileSync(licenseFile, license);
    writeNativeWhatsAppPackage(input, licenseFile, output);
    for (const [name, content] of files) assert.deepEqual(fs.readFileSync(path.join(output, ...name.split('/'))), content);
    assert.throws(() => writeNativeWhatsAppPackage(input, licenseFile, output), /must not already exist/);
    assert.equal(sha(fs.readFileSync(input)), ARTIFACT.sha256);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, 'snfx-package-candidate.json'))), manifest);
  } finally {
    // The exact generated-file inventory owns this temporary tree.
    const generated = [...files.keys(), 'snfx-package-candidate.json'];
    for (const name of generated) {
      const file = path.join(output, ...name.split('/'));
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    const directories = new Set(generated.flatMap(name => {
      const parts = name.split('/'), parents = [];
      while (parts.length > 1) { parts.pop(); parents.push(path.join(output, ...parts)); }
      return parents;
    }));
    for (const child of [...directories].sort((a, b) => b.length - a.length)) {
      if (fs.existsSync(child)) fs.rmdirSync(child);
    }
    if (fs.existsSync(output)) fs.rmdirSync(output);
    fs.unlinkSync(input);
    fs.unlinkSync(licenseFile);
    fs.rmdirSync(directory);
  }
  return { officialArtifactSha256: before, candidateQuoteSha256: sha(files.get(QUOTE_PATH)),
    files: files.size, scope: 'pinned package generation and compiled quote semantics; no install, registration, account or effects' };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: qualify-native-whatsapp-package.cjs <official.tgz> <source-LICENSE>');
    console.log(JSON.stringify(qualify(fs.readFileSync(process.argv[2]), fs.readFileSync(process.argv[3]))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { qualify };
