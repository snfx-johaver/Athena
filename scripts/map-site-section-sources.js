'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { mapSurfaces } = require('../lib/siteSurfaceSources');

function main(args) {
  assert.equal(args.length, 2, 'Usage: map-site-section-sources CONTENT OUTPUT');
  let content;
  try { content = JSON.parse(fs.readFileSync(args[0], 'utf8')); }
  catch { throw new Error('Cannot read valid content JSON'); }
  const report = mapSurfaces(content);
  try { fs.writeFileSync(args[1], JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch { throw new Error('Cannot create source inventory output'); }
  console.log(JSON.stringify({ status: report.status, counts: report.counts, membership: report.membership, g7Accepted: false }));
  process.exitCode = 1;
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { mapSections: mapSurfaces };
