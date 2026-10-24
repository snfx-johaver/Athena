#!/usr/bin/env node
'use strict';

const { writeStage } = require('../integrations/openclaw/frost-core/stage.cjs');
const fs = require('node:fs');
const path = require('node:path');

function main(argv) {
  if (![4, 6].includes(argv.length) || argv[0] !== '--source' || argv[2] !== '--output'
      || (argv.length === 6 && (argv[4] !== '--guidance-directory' || !argv[5]))) {
    throw new Error('Usage: node scripts/stage-frost-rebuild.js --source <resolved-openclaw.json> --output <new-private-directory> [--guidance-directory <private-local-directory>]');
  }
  const guidance = argv.length === 6 ? Object.fromEntries(['FROST.md', 'VOICE.md'].map(name =>
    [name, fs.readFileSync(path.join(argv[5], name), 'utf8')])) : undefined;
  const manifest = writeStage(argv[1], argv[3], { guidance });
  console.log(JSON.stringify({
    phase: manifest.phase,
    productionCutover: manifest.productionCutover,
    retainedAgents: manifest.retainedAgents,
    sourceSha256: manifest.sourceSha256,
    guidance: manifest.guidance,
    guidanceOrigin: manifest.guidanceOrigin,
  }, null, 2));
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(`stage-frost-rebuild: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main };
