'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const source = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw',
  'install-pinned-browser.sh'), 'utf8');
const install = source.match(/^install_archive\(\) \{\r?\n[\s\S]*?^\}/m)?.[0];
const architecture = source.match(/^case "\$\(dpkg --print-architecture\)" in\r?\n[\s\S]*?^esac/m)?.[0];
assert(install && architecture, 'Require the actual installer archive and architecture guards');
const bash = process.platform === 'win32'
  ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe']
    .find(file => fs.existsSync(file))
  : 'bash';
assert(bash, 'Require a shell to execute the actual installer guards');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-browser-install-'));
const fixture = Buffer.from('offline browser archive checksum fixture');
const expected = createHash('sha256').update(fixture).digest('hex');
try {
  for (const mode of ['valid', 'altered', 'missing', 'existing']) {
    const cwd = path.join(root, mode);
    fs.mkdirSync(cwd);
    if (mode !== 'missing') fs.writeFileSync(path.join(cwd, 'fixture.zip'),
      mode === 'altered' ? Buffer.from('altered archive') : fixture);
    if (mode === 'existing') {
      fs.mkdirSync(path.join(cwd, 'installed'));
      fs.writeFileSync(path.join(cwd, 'installed', 'preserve'), 'existing browser');
    }
    const script = [
      'set -eu',
      'archive=download.zip',
      'curl() { printf "download\\n" >> events; cp fixture.zip "$archive"; }',
      'unzip() { printf "extract\\n" >> events; }',
      install,
      'install_archive https://fixture.invalid/browser "$EXPECTED" installed',
    ].join('\n');
    const result = spawnSync(bash, ['-c', script], {
      cwd, encoding: 'utf8', timeout: 5000, env: { ...process.env, EXPECTED: expected },
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, null);
    const events = fs.existsSync(path.join(cwd, 'events'))
      ? fs.readFileSync(path.join(cwd, 'events'), 'utf8') : '';
    if (mode === 'valid') {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(events, 'download\nextract\n');
      assert(fs.existsSync(path.join(cwd, 'installed', 'INSTALLATION_COMPLETE')));
    } else {
      assert.notEqual(result.status, 0, `${mode} must refuse`);
      assert(!events.includes('extract'), `${mode} must refuse before archive extraction`);
      assert(!fs.existsSync(path.join(cwd, 'installed', 'INSTALLATION_COMPLETE')));
      if (mode === 'altered') assert.match(result.stdout + result.stderr, /FAILED/);
      if (mode === 'existing') {
        assert.equal(events, '', 'An existing installation must refuse before download');
        assert.equal(fs.readFileSync(path.join(cwd, 'installed', 'preserve'), 'utf8'), 'existing browser');
      }
    }
  }
  const unsupported = spawnSync(bash, ['-c',
    'set -eu\ndpkg() { printf "unsupported-fixture\\n"; }\n' + architecture], {
    encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(unsupported.error);
  assert.notEqual(unsupported.status, null);
  assert.notEqual(unsupported.status, 0);
  assert.match(unsupported.stderr, /Unsupported browser architecture/);
  console.log('Pinned Browser installer: exact archive, altered/missing bytes, existing-state preservation and unsupported-architecture controls passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
