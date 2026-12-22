'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');

const product = Object.freeze({
  name: 'Athena',
  expansion: 'AI Tool-enabled Human-centric Network Architecture OS',
  version: require('../package.json').version,
});
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const REPOSITORY = /^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?\/[a-z0-9/_-]+$/;
class ReleaseError extends Error {
  constructor(message, reasonCode = 'RELEASE_CHECK_FAILED') {
    super(message);
    this.reasonCode = reasonCode;
  }
}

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
    ...(env.ATHENA_RELEASE_GITHUB_TOKEN_FILE ? { githubTokenFile: env.ATHENA_RELEASE_GITHUB_TOKEN_FILE } : {}),
  };
}

function githubSource(url) {
  const parsed = new URL(url);
  const match = /^\/repos\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.-]+)\/releases\/latest$/.exec(parsed.pathname);
  return parsed.origin === 'https://api.github.com' && !parsed.search && !parsed.hash && match
    ? { api: `https://api.github.com/repos/${match[1]}/${match[2]}`,
      repository: `github.com/${match[1]}/${match[2]}`.toLowerCase() } : null;
}

function validArchive(value, name) {
  return value && value.name === name && /^[a-f0-9]{64}$/.test(value.sha256)
    && (value.image === undefined || /^sha256:[a-f0-9]{64}$/.test(value.image))
    && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= 2 * 1024 ** 3;
}

function validateManifest(envelope, trust) {
  const r = envelope?.release;
  const source = githubSource(trust.url);
  const archiveRelease = r?.schemaVersion === 2;
  const validImage = archiveRelease
    ? source && r.repository === source.repository && trust.repository === source.repository
      && /^sha256:[a-f0-9]{64}$/.test(r.image) && validArchive(r.archive, 'athena-app.tar.gz')
      && (!r.operator || (/^sha256:[a-f0-9]{64}$/.test(r.operator.image)
        && validArchive(r.operator.archive, 'athena-operator.tar.gz')))
    : typeof r?.image === 'string' && r.image.startsWith(`${trust.repository}@sha256:`)
      && /^[a-f0-9]{64}$/.test(r.image.slice(`${trust.repository}@sha256:`.length));
  if (!r || ![1, 2].includes(r.schemaVersion) || !SEMVER.test(r.version) || !SEMVER.test(r.minimumVersion)
      || typeof r.migrationRequired !== 'boolean'
      || typeof r.notes !== 'string' || r.notes.length > 16000
      || typeof r.publishedAt !== 'string' || !Number.isFinite(Date.parse(r.publishedAt))
      || !Array.isArray(r.warnings) || r.warnings.length > 20
      || r.warnings.some(w => typeof w !== 'string' || w.length > 1000)
      || !REPOSITORY.test(trust.repository)
      || !validImage
      || compareVersions(r.minimumVersion, r.version) > 0) {
    throw new ReleaseError('Release manifest schema, repository, digest or compatibility is invalid', 'RELEASE_MANIFEST_INVALID');
  }
  let key;
  try { key = crypto.createPublicKey(trust.publicKey); }
  catch { throw new ReleaseError('Configured release public key is invalid'); }
  if (key.asymmetricKeyType !== 'ed25519'
      || typeof envelope.signature !== 'string'
      || !crypto.verify(null, Buffer.from(JSON.stringify(r)), key, Buffer.from(envelope.signature, 'base64'))) {
    throw new ReleaseError('Release signature verification failed', 'RELEASE_SIGNATURE_INVALID');
  }
  return Object.freeze({
    schemaVersion: r.schemaVersion, version: r.version, minimumVersion: r.minimumVersion,
    image: r.image, migrationRequired: r.migrationRequired, notes: r.notes,
    publishedAt: r.publishedAt, warnings: [...r.warnings],
    ...(archiveRelease ? { repository: r.repository, archive: { ...r.archive },
      ...(r.operator ? { operator: { image: r.operator.image, archive: { ...r.operator.archive } } } : {}) } : {}),
  });
}

function githubHeaders(trust) {
  const token = trust.githubTokenFile ? fs.readFileSync(trust.githubTokenFile, 'utf8').trim() : trust.githubToken;
  if (token && (!githubSource(trust.url) || typeof token !== 'string' || token.length > 4096 || /\s/.test(token))) {
    throw new ReleaseError('GitHub credential must be a valid private token for the GitHub release API');
  }
  return { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function assetResponse(url, { fetchImpl, signal, headers }) {
  let response = await fetchImpl(url, { signal, headers: { ...headers, Accept: 'application/octet-stream' },
    redirect: 'manual', cache: 'no-store' });
  if (response.status === 302) {
    const destination = new URL(response.headers.get('location'));
    if (destination.protocol !== 'https:' || destination.username || destination.password || destination.port
        || !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(destination.hostname)) {
      await response.body?.cancel();
      throw new ReleaseError('GitHub asset redirected outside its approved storage hosts');
    }
    await response.body?.cancel();
    response = await fetchImpl(destination.href, { signal, redirect: 'error', cache: 'no-store' });
  }
  if (!response.ok) throw new ReleaseError(`Release source returned HTTP ${response.status}`);
  if (!response.body) throw new ReleaseError('Release source returned an empty body');
  return response;
}

async function readBoundedJson(url, { fetchImpl = fetch, timeoutMs = 8000, maxBytes = 65536,
  headers, githubAsset = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let reader;
  try {
    const response = githubAsset ? await assetResponse(url, { fetchImpl, signal: controller.signal, headers })
      : await fetchImpl(url, { signal: controller.signal, redirect: 'error', cache: 'no-store', headers });
    if (!response.ok) throw new ReleaseError(`Release source returned HTTP ${response.status}`);
    if (!response.body) throw new ReleaseError('Release source returned an empty body');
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
  const source = githubSource(trust.url);
  if (!source) return validateManifest(await readBoundedJson(trust.url, options), trust);
  const headers = githubHeaders(trust), started = Date.now(), timeoutMs = options?.timeoutMs ?? 8000;
  const metadata = await readBoundedJson(trust.url, { ...options, headers });
  if (metadata.draft !== false || metadata.prerelease !== false || !Array.isArray(metadata.assets)) {
    throw new ReleaseError('GitHub latest release metadata is invalid');
  }
  const assets = metadata.assets.filter(asset => asset.name === 'athena-release.json');
  if (assets.length !== 1 || !Number.isSafeInteger(assets[0].id) || assets[0].id <= 0
      || assets[0].state !== 'uploaded' || !Number.isSafeInteger(assets[0].size)
      || assets[0].size <= 0 || assets[0].size > 65536) {
    throw new ReleaseError('GitHub release has no complete bounded signed manifest');
  }
  const remaining = timeoutMs - (Date.now() - started);
  if (remaining <= 0) throw new ReleaseError('Release check exceeded total request/body deadline');
  const release = validateManifest(await readBoundedJson(`${source.api}/releases/assets/${assets[0].id}`,
    { ...options, timeoutMs: remaining, headers, githubAsset: true }), trust);
  if (metadata.tag_name !== `v${release.version}`) throw new ReleaseError('GitHub tag does not match the signed release version');
  return release;
}

module.exports = { product, SEMVER, REPOSITORY, ReleaseError, compareVersions, trustFromEnv, validateManifest,
  readBoundedJson, fetchRelease, githubSource, githubHeaders, assetResponse };
