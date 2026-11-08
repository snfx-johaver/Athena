'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

function verify(root, expected) {
  const actual = {};
  function walk(relative) {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw Error('Unexpected symlink');
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) walk(relative + '/' + name);
    } else {
      if (!stat.isFile()) throw Error('Unexpected entry');
      const bytes = fs.readFileSync(file);
      actual[relative] = { blob: crypto.createHash('sha1')
        .update('blob ' + bytes.length + '\0').update(bytes).digest('hex') };
    }
  }
  for (const dir of ['apps', 'config', 'docs', 'integrations/openclaw', 'lib', 'social', 'migrate', 'public']) walk(dir);
  for (const name of Object.keys(expected).filter(name => !name.includes('/'))) walk(name);
  assert.deepStrictEqual(actual, expected);
}

if (require.main === module) {
  const request = JSON.parse(fs.readFileSync(0, 'utf8'));
  verify('/app', request);
  assert.equal(require('/app/package.json').version, '5.48.0');
  assert.equal(require('/app/node_modules/body-parser/package.json').version, '2.4.0');
  assert.equal(process.version, 'v24.22.1');
  assert.equal(execFileSync('yt-dlp', ['--version'], { encoding: 'utf8' }).trim(), '2026.10.26');
  console.log('Exact image source and runtime identity verified');
}
module.exports = { verify };
