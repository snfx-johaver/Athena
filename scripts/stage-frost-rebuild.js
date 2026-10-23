#!/usr/bin/env node
'use strict';

const { writeStage } = require('../integrations/openclaw/frost-core/stage.cjs');

function main(argv) {
  if (argv.length !== 4 || argv[0] !== '--source' || argv[2] !== '--output') {
    throw new Error('Usage: node scripts/stage-frost-rebuild.js --source <resolved-openclaw.json> --output <new-private-directory>');
  }
  const manifest = writeStage(argv[1], argv[3]);
  console.log(JSON.stringify({
    phase: manifest.phase,
    productionCutover: manifest.productionCutover,
    retainedAgents: manifest.retainedAgents,
    sourceSha256: manifest.sourceSha256,
    guidance: manifest.guidance,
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
