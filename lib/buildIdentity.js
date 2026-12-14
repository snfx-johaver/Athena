'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const { version } = require('../package.json');

function validBuild(build) {
  return build !== null && typeof build === 'object' && !Array.isArray(build)
    && typeof build.version === 'string' && /^\d+\.\d+\.\d+$/.test(build.version)
    && typeof build.sourceRevision === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(build.sourceRevision);
}

function validateCompatibleBuilds(builds) {
  if (!Array.isArray(builds) || builds.length > 16 || builds.some(build =>
    !validBuild(build) || Object.keys(build).some(key => !['version', 'sourceRevision'].includes(key)))
      || new Set(builds.map(build => build.sourceRevision)).size !== builds.length) {
    throw new Error('Packaged source compatibility is invalid');
  }
  return builds;
}

function compatibleSourceBuilds({ sourceRevision, git = args =>
  execFileSync('git', args, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }) }) {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sourceRevision || '')) throw new Error('Exact source revision required');
  const revisions = git(['rev-list', '--max-count=16', sourceRevision]).trim().split(/\r?\n/);
  if (revisions[0] !== sourceRevision || revisions.some(value => !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value))) {
    throw new Error('Source ancestry could not be verified');
  }
  const readPackage = revision => JSON.parse(git(['show', `${revision}:package.json`]));
  const target = readPackage(sourceRevision);
  const { version: targetVersion, ...targetRest } = target;
  if (!validBuild({ version: targetVersion, sourceRevision })) throw new Error('Source package version invalid');
  const compatible = [];
  for (const revision of revisions.slice(1)) {
    const changed = git(['diff', '--name-only', '--no-renames', '-z', revision, sourceRevision])
      .split('\0').filter(Boolean);
    if (changed.some(file => !['package.json', 'CHANGELOG.md'].includes(file))) continue;
    const { version: measuredVersion, ...rest } = readPackage(revision);
    if (validBuild({ version: measuredVersion, sourceRevision: revision }) && isDeepStrictEqual(rest, targetRest)) {
      compatible.push({ version: measuredVersion, sourceRevision: revision });
    }
  }
  return validateCompatibleBuilds(compatible);
}

function getBuildIdentity({ readFile = fs.readFileSync } = {}) {
  let identity;
  try {
    identity = JSON.parse(readFile(path.join(__dirname, '..', 'build-identity.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { version, sourceRevision: null };
    throw new Error('Packaged build identity is unreadable');
  }
  if (!validBuild(identity) || identity.version !== version) {
    throw new Error('Packaged build identity does not match this application');
  }
  return { version, sourceRevision: identity.sourceRevision,
    ...(identity.compatibleSourceBuilds === undefined ? {}
      : { compatibleSourceBuilds: validateCompatibleBuilds(identity.compatibleSourceBuilds) }) };
}

module.exports = { getBuildIdentity, compatibleSourceBuilds, validateCompatibleBuilds };
