'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extractFactory, qualifyGitHubContract } = require('../integrations/openclaw/qualify-github-contract.cjs');

async function main() {
  const source = [
    'function fixtureFactory(options = {}) {',
    '  return { options };',
    '}',
    '//#endregion',
  ].join('\n');
  assert.equal(extractFactory(source, 'fixtureFactory'),
    'function fixtureFactory(options = {}) {\n  return { options };\n}');
  assert.throws(() => extractFactory('', 'fixtureFactory'), /exactly one/);
  assert.throws(() => extractFactory(source + '\n' + source, 'fixtureFactory'), /exactly one/);
  assert.throws(() => extractFactory(source.replace('//#endregion', ''), 'fixtureFactory'), /boundary/);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-github-contract-'));
  const sourcePath = path.join(directory, 'inert-source.mjs');
  fs.writeFileSync(sourcePath, source);
  const expectedSha256 = crypto.createHash('sha256').update(source).digest('hex');
  try {
    await assert.rejects(qualifyGitHubContract({ sourcePath }), /independently pinned/);
    await assert.rejects(qualifyGitHubContract({ sourcePath, expectedSha256: '0'.repeat(64) }),
      /does not match/);
    await assert.rejects(qualifyGitHubContract({ sourcePath, expectedSha256 }),
      /createGitHubIdentityStatusTool/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  console.log('Native GitHub qualifier: extraction, missing/duplicate/truncated source, pin mismatch and missing-factory controls passed.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
