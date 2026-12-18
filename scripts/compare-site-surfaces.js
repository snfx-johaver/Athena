'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { capture, compareSurfaces } = require('../lib/siteSurfaceSnapshot');

async function main(args) {
  const [mode, ...files] = args;
  if (mode === 'snapshot' && [4, 5].includes(files.length)) {
    const [contentFile, publicRoot, keyFile, output, rootsFile] = files;
    // Stock pg environment configuration; no application boot, migrations,
    // settings loader, credential inspection or HTTP endpoints.
    const { Client } = require('pg');
    const client = new Client({ application_name: 'athena-g7-readonly', connectionTimeoutMillis: 10000 });
    try {
      await client.connect();
      const result = await capture({ contentFile, publicRoot,
        repoRoot: path.join(__dirname, '..'), client, key: fs.readFileSync(keyFile),
        fileRoots: rootsFile ? JSON.parse(fs.readFileSync(rootsFile)) : {} });
      fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.log(JSON.stringify({ status: 'private-snapshot-written', counts: result.map.counts,
        unavailableSources: Object.values(result.sources).filter(source => source.status !== 'captured').length,
        g7Accepted: false }));
    } finally { await client.end(); }
  } else if (mode === 'compare' && files.length === 4) {
    const [before, after, keyFile, output] = files;
    const report = compareSurfaces(JSON.parse(fs.readFileSync(before)), JSON.parse(fs.readFileSync(after)), fs.readFileSync(keyFile));
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(report));
    process.exitCode = 1;
  } else {
    throw new Error('Usage: snapshot CONTENT PUBLIC_ROOT KEY OUTPUT [FILE_ROOTS] | compare BEFORE AFTER KEY REPORT');
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(/^Surface capture failed: [a-zA-Z0-9:-]+$/.test(error.message) ? error.message
    : 'Site surface operation failed; inspect private inputs and source contract (no source values logged).');
  process.exitCode = 1;
});

module.exports = { main };
