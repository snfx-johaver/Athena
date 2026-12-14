'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

function getBuildIdentity({ readFile = fs.readFileSync } = {}) {
  let identity;
  try {
    identity = JSON.parse(readFile(path.join(__dirname, '..', 'build-identity.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { version, sourceRevision: null };
    throw new Error('Packaged build identity is unreadable');
  }
  if (identity?.version !== version || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(identity.sourceRevision || '')) {
    throw new Error('Packaged build identity does not match this application');
  }
  return { version, sourceRevision: identity.sourceRevision };
}

module.exports = { getBuildIdentity };
