'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');

const product = Object.freeze({
  name: 'ATHENA OS',
  expansion: 'AI Tool-enabled Human-centric Network Architecture OS',
  version: require('../package.json').version,
});
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const REPOSITORY = /^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?\/[a-z0-9/_-]+$/;
class ReleaseError extends Error {}

function compareVersions(a, b) {
  if (!SEMVER.test(a) || !SEMVER.test(b)) throw new Error('Invalid semantic version');
  const aa = a.split('.').map(BigInt), bb = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (aa[i] !== bb[i]) return aa[i] > bb[i] ? 1 : -1;
  }
  return 0;
}

function trustFromEnv(env = process.env) {
  if (!env.ATHENA_RELEASE_URL || !env.ATHENA_RELEASE_REPOSITORY || !env.ATHENA_RELEASE_PUBLIC_KEY_FILE) {
    throw new ReleaseError('Release source unavailable: configure URL, pinned repository and public key file');
  }
  let url;
  try { url = new URL(env.ATHENA_RELEASE_URL); }
  catch { throw new ReleaseError('Configured release URL is invalid'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new ReleaseError('Release source must be a credential-free HTTPS URL without query or fragment');
  }
  if (!REPOSITORY.test(env.ATHENA_RELEASE_REPOSITORY)) throw new ReleaseError('Invalid pinned image repository');
  return {
    url: url.href,
    repository: env.ATHENA_RELEASE_REPOSITORY,
    publicKey: fs.readFileSync(env.ATHENA_RELEASE_PUBLIC_KEY_FILE, 'utf8'),
  };
}

function validateManifest(envelope, trust) {
  const r = envelope?.release;
  if (!r || r.schemaVersion !== 1 || !SEMVER.test(r.version) || !SEMVER.test(r.minimumVersion)
      || typeof r.migrationRequired !== 'boolean'
      || typeof r.notes !== 'string' || r.notes.length > 16000
      || typeof r.publishedAt !== 'string' || !Number.isFinite(Date.parse(r.publishedAt))
      || !Array.isArray(r.warnings) || r.warnings.length > 20
      || r.warnings.some(w => typeof w !== 'string' || w.length > 1000)
      || !REPOSITORY.test(trust.repository)
      || typeof r.image !== 'string'
      || !r.image.startsWith(`${trust.repository}@sha256:`)
      || !/^[a-f0-9]{64}$/.test(r.image.slice(`${trust.repository}@sha256:`.length))
      || compareVersions(r.minimumVersion, r.version) > 0) {
    throw new ReleaseError('Release manifest schema, repository, digest or compatibility is invalid');
  }
  let key;
  try { key = crypto.createPublicKey(trust.publicKey); }
  catch { throw new ReleaseError('Configured release public key is invalid'); }
  if (key.asymmetricKeyType !== 'ed25519'
      || typeof envelope.signature !== 'string'
      || !crypto.verify(null, Buffer.from(JSON.stringify(r)), key, Buffer.from(envelope.signature, 'base64'))) {
    throw new ReleaseError('Release signature verification failed');
  }
  return Object.freeze({
    schemaVersion: 1, version: r.version, minimumVersion: r.minimumVersion,
    image: r.image, migrationRequired: r.migrationRequired, notes: r.notes,
    publishedAt: r.publishedAt, warnings: [...r.warnings],
  });
}

async function readBoundedJson(url, { fetchImpl = fetch, timeoutMs = 8000, maxBytes = 65536 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let reader;
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'error', cache: 'no-store' });
    if (!response.ok) throw new ReleaseError(`Release source returned HTTP ${response.status}`);
    reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new ReleaseError('Release response exceeds size limit');
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new ReleaseError('Release response is not valid JSON'); }
  } catch (e) {
    if (controller.signal.aborted) throw new ReleaseError('Release check exceeded total request/body deadline');
    throw e;
  } finally {
    clearTimeout(timer);
    if (reader) await reader.cancel();
  }
}

async function fetchRelease(trust, options) {
  return validateManifest(await readBoundedJson(trust.url, options), trust);
}

module.exports = { product, SEMVER, REPOSITORY, ReleaseError, compareVersions, trustFromEnv, validateManifest, readBoundedJson, fetchRelease };
