'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ReleaseError, githubSource, githubHeaders, readBoundedJson, assetResponse } = require('./platformRelease');

function archiveImageId(file, tag, readEntry = entry => require('node:child_process').execFileSync(
  'tar', ['-xzOf', file, '--', entry], { timeout: 120000, maxBuffer: 1024 * 1024 })) {
  const entries = JSON.parse(readEntry('manifest.json').toString('utf8'));
  if (!Array.isArray(entries) || entries.length !== 1 || !Array.isArray(entries[0]?.RepoTags)
      || !entries[0].RepoTags.includes(tag)
      || !/^(?:blobs\/sha256\/[a-f0-9]{64}|[a-f0-9]{64}\.json)$/.test(entries[0].Config)) {
    throw new ReleaseError('Exported archive must contain exactly the selected Docker image', 'RELEASE_ARCHIVE_INVALID');
  }
  const config = entries[0].Config, id = crypto.createHash('sha256').update(readEntry(config)).digest('hex');
  if (!config.includes(id)) throw new ReleaseError('Exported Docker image configuration digest mismatch', 'RELEASE_ARCHIVE_INVALID');
  return `sha256:${id}`;
}

function releaseImageId(release, run) {
  if (release.schemaVersion !== 2) return release.image;
  const cached = run('docker', ['image', 'ls', '--quiet', '--no-trunc']).split(/\r?\n/);
  const image = [release.image, release.archive.image].find(id => id && cached.includes(id));
  if (!image) throw new ReleaseError('No locally loaded image matches the signed release identities', 'RELEASE_ARCHIVE_INVALID');
  const actual = run('docker', ['image', 'inspect', '--format', '{{.Id}}', image]);
  if (actual !== image) throw new ReleaseError('Loaded image does not match its signed immutable identity', 'RELEASE_ARCHIVE_INVALID');
  return image;
}

async function downloadArchive(trust, release, file, { fetchImpl = fetch, timeoutMs = 15 * 60000,
  component = 'app' } = {}) {
  const source = githubSource(trust.url);
  const archive = component === 'app' ? release.archive : release.operator?.archive;
  if (!source || release.schemaVersion !== 2 || release.repository !== source.repository || !archive) {
    throw new ReleaseError('Only a verified GitHub archive release may be downloaded');
  }
  const headers = githubHeaders(trust);
  const metadata = await readBoundedJson(`${source.api}/releases/tags/v${release.version}`, { fetchImpl, headers });
  if (metadata.draft !== false || metadata.prerelease !== false || metadata.tag_name !== `v${release.version}`
      || !Array.isArray(metadata.assets)) throw new ReleaseError('Selected GitHub release metadata is invalid');
  const assets = metadata.assets.filter(asset => asset.name === archive.name);
  if (assets.length !== 1 || !Number.isSafeInteger(assets[0].id) || assets[0].id <= 0
      || assets[0].state !== 'uploaded' || assets[0].size !== archive.bytes) {
    throw new ReleaseError('Selected GitHub image archive is missing or has changed size');
  }
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
  let reader, fd;
  try {
    const response = await assetResponse(`${source.api}/releases/assets/${assets[0].id}`,
      { fetchImpl, signal: controller.signal, headers });
    reader = response.body.getReader();
    fd = fs.openSync(file, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > archive.bytes) throw new ReleaseError('Image archive exceeds its signed byte count', 'RELEASE_ARCHIVE_INVALID');
      hash.update(value);
      let offset = 0;
      while (offset < value.byteLength) offset += fs.writeSync(fd, value, offset);
    }
    if (bytes !== archive.bytes || hash.digest('hex') !== archive.sha256) {
      throw new ReleaseError('Image archive does not match its signed bytes and SHA-256', 'RELEASE_ARCHIVE_INVALID');
    }
    fs.fsyncSync(fd);
  } catch (error) {
    if (controller.signal.aborted) throw new ReleaseError('Image archive download exceeded its total deadline');
    throw error;
  } finally {
    clearTimeout(timer);
    if (fd !== undefined) fs.closeSync(fd);
    if (reader) await reader.cancel();
  }
}

async function prepareReleaseImage(config, release, run, options) {
  const cached = run('docker', ['image', 'ls', '--quiet', '--no-trunc']);
  if (![release.image, release.archive.image].some(id => id && cached.split(/\r?\n/).includes(id))) {
    const file = path.join(config.root, `.athena-release-${crypto.randomUUID()}.tar.gz`);
    try {
      await downloadArchive(config, release, file, options);
      run('docker', ['load', '--input', file], { timeout: 15 * 60000 });
    } finally {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }
  const image = releaseImageId(release, run);
  return run('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node', image,
    '-p', "require('/app/package.json').version"]);
}

module.exports = { archiveImageId, releaseImageId, downloadArchive, prepareReleaseImage };
