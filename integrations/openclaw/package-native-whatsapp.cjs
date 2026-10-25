'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { REVISION } = require('./remediate-native-whatsapp.cjs');

const ARTIFACT = Object.freeze({
  version: '2026.10.6',
  url: 'https://clawhub.ai/api/v1/packages/%40openclaw%2Fwhatsapp/versions/2026.10.6/artifact/download',
  sha256: 'a93cec7090b93842572530b562291c3c85c86123ab0ec55ad500687942f3a44a',
  bytes: 4662191,
  files: 1680,
  unpackedBytes: 23125393,
});
const LICENSE_PIN = '9efd316ecf1c4c60f6fd5d26433142fff2b6794d7d328e9bc6179b29bf9c82a4';
const RUNTIME_LOCK_PIN = '6c7b25e93a92cedf6c05cc781252a16a77f96590cc81fbdf5b16581497881617';
const QUOTE_PATH = 'dist/.setup/group-session-key-BbTPosdy.mjs';
const QUOTE_PIN = '5846a728c848ab7226f8d381fccfa4f1f4c3a46c25db934db73d7d0f6f6be1e9';
const BEFORE = '\tif (!id || !quotedRemoteJid || !previewText) return;';
const AFTER = '\tif (!id) return;\n\tif (!quotedRemoteJid || !previewText) throw new Error("Explicit WhatsApp reply requires the original quoted message; no message was sent");';
const sha = value => crypto.createHash('sha256').update(value).digest('hex');

function unpackPinnedArtifact(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== ARTIFACT.bytes || sha(bytes) !== ARTIFACT.sha256) {
    throw new Error('WhatsApp distribution does not match the reviewed official ClawHub artifact');
  }
  const tar = zlib.gunzipSync(bytes, { maxOutputLength: 28 * 1024 * 1024 });
  const files = new Map();
  let at = 0, total = 0;
  const text = (header, start, end) => header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');
  while (at + 512 <= tar.length) {
    const header = tar.subarray(at, at + 512);
    if (header.every(byte => byte === 0)) break;
    const name = [text(header, 345, 500), text(header, 0, 100)].filter(Boolean).join('/');
    const sizeText = text(header, 124, 136).trim();
    if (!/^[0-7]+$/.test(sizeText) || header[156] !== 48
        || !name.startsWith('package/') || name.includes('\\') || name.includes(':')
        || name.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Unsupported path or entry in pinned WhatsApp archive');
    }
    const size = Number.parseInt(sizeText, 8), relative = name.slice('package/'.length);
    if (files.has(relative) || at + 512 + size > tar.length) throw new Error('Invalid pinned archive entry');
    files.set(relative, Buffer.from(tar.subarray(at + 512, at + 512 + size)));
    total += size;
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (files.size !== ARTIFACT.files || total !== ARTIFACT.unpackedBytes
      || !tar.subarray(at).every(byte => byte === 0)) {
    throw new Error('Pinned WhatsApp archive inventory mismatch');
  }
  return files;
}

function buildNativeWhatsAppPackage(archive, license) {
  const files = unpackPinnedArtifact(archive);
  if (!Buffer.isBuffer(license) || sha(license) !== LICENSE_PIN) {
    throw new Error('Retain the exact OpenClaw source MIT license with this derivative');
  }
  const pkg = JSON.parse(files.get('package.json'));
  if (pkg.name !== '@openclaw/whatsapp' || pkg.version !== ARTIFACT.version
      || pkg.openclaw?.build?.openclawVersion !== ARTIFACT.version
      || pkg.openclaw?.runtimeExtensions?.[0] !== './dist/index.js'
      || pkg.openclaw?.runtimeSetupEntry !== './dist/setup-entry.js'
      || pkg.scripts || pkg.openclaw?.compat?.pluginApi !== '>=2026.10.6') {
    throw new Error('Unexpected packaged native WhatsApp runtime contract');
  }
  const original = files.get(QUOTE_PATH);
  if (!original || sha(original) !== QUOTE_PIN) throw new Error('Packaged quote module pin mismatch');
  const source = original.toString('utf8');
  if (source.split(BEFORE).length !== 2) throw new Error('Packaged quote refusal anchor is ambiguous');
  const candidate = source.replace(BEFORE, AFTER);
  if (sha(candidate.replace(AFTER, BEFORE)) !== QUOTE_PIN) throw new Error('Packaged quote reversal mismatch');
  files.set(QUOTE_PATH, Buffer.from(candidate));
  files.set('LICENSE', license);
  const runtimeLock = fs.readFileSync(path.join(__dirname, 'whatsapp-runtime-lock.json'));
  if (sha(runtimeLock) !== RUNTIME_LOCK_PIN) throw new Error('Native WhatsApp runtime dependency lock pin mismatch');
  files.set('package-lock.json', runtimeLock);
  pkg.files = [...pkg.files, 'snfx-package-candidate.json'];
  files.set('package.json', Buffer.from(JSON.stringify(pkg, null, 2) + '\n'));
  const manifest = {
    version: 1, kind: 'native-whatsapp-package-candidate', sourceRevision: REVISION,
    officialArtifact: ARTIFACT,
    changedRuntimeFile: { path: QUOTE_PATH, originalSha256: QUOTE_PIN, candidateSha256: sha(candidate) },
    sourceLicenseSha256: LICENSE_PIN,
    runtimeLockSha256: RUNTIME_LOCK_PIN,
    packageMetadataChange: 'Include the derivative receipt in npm packs; runtime entry and compatibility fields unchanged. npm pack does not retain package-lock.json; use the locked candidate directory for reproducible dependency preparation.',
    runtimeDependencies: pkg.dependencies,
    installed: false, authenticated: false, connected: false, effectsQualified: false,
    prerequisites: [
      'Install the pinned dependency lock with lifecycle scripts disabled; qualify the actual native 2026.10.6 host SDK in an isolated no-account runtime.',
      'Use the native plugin installer only under an explicit installation lease; preserve any existing channel and auth directory.',
      'Keep the derivative manifest: this modified package no longer has the official archive integrity or provenance.',
      'Do not treat an npm pack as a dependency-locked bundle: npm excludes package-lock.json. Retain and prepare the candidate directory using its pinned lock.',
      'Native channel send/reply and separately authenticated history are different readiness surfaces.',
    ],
    files: Object.fromEntries([...files].map(([name, content]) => [name, sha(content)])),
  };
  return { files, manifest };
}

function writeNativeWhatsAppPackage(archiveFile, licenseFile, outputDirectory) {
  const candidate = buildNativeWhatsAppPackage(fs.readFileSync(archiveFile), fs.readFileSync(licenseFile));
  const output = path.resolve(outputDirectory), parent = path.dirname(output);
  if (fs.realpathSync(parent) !== parent) throw new Error('Candidate parent must not traverse symlinks');
  if (fs.existsSync(output)) throw new Error('Candidate package output must not already exist');
  fs.mkdirSync(output, { mode: 0o700 });
  for (const [name, content] of candidate.files) {
    const file = path.join(output, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
  }
  fs.writeFileSync(path.join(output, 'snfx-package-candidate.json'),
    JSON.stringify(candidate.manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return candidate.manifest;
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 6 || args[0] !== '--archive' || args[2] !== '--license' || args[4] !== '--output-directory') {
      throw new Error('Usage: package-native-whatsapp.cjs --archive <official.tgz> --license <source-LICENSE> --output-directory <new-private-directory>');
    }
    const result = writeNativeWhatsAppPackage(args[1], args[3], args[5]);
    console.log(JSON.stringify({ kind: result.kind, sourceRevision: result.sourceRevision,
      files: Object.keys(result.files).length, installed: false, authenticated: false, effectsQualified: false }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { ARTIFACT, LICENSE_PIN, RUNTIME_LOCK_PIN, QUOTE_PATH, QUOTE_PIN,
  unpackPinnedArtifact, buildNativeWhatsAppPackage, writeNativeWhatsAppPackage };
