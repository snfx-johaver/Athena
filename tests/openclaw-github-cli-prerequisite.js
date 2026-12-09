'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dockerfilePath = path.join(root, 'integrations', 'openclaw', 'upgrade-runtime.Dockerfile');
const readmePath = path.join(root, 'integrations', 'openclaw', 'README.md');
const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');
const readme = fs.readFileSync(readmePath, 'utf8');
const version = '2.67.0';

console.log('\nOpenClaw native GitHub CLI image prerequisite');
assert.ok(fs.existsSync(dockerfilePath), 'the OpenClaw upgrade image definition is present');
assert.match(dockerfile, /gh_version='2\.67\.0'/, 'the upstream CLI version is pinned exactly');
assert.match(dockerfile, /https:\/\/github\.com\/cli\/cli\/releases\/download\/v\$\{gh_version\}/,
  'downloads come from the upstream cli/cli release');
assert.match(dockerfile, /dpkg --print-architecture/);
assert.match(dockerfile, /amd64\) gh_arch=amd64; gh_sha256=d77623479bec017ef8eebadfefc785bafd4658343b3eb6d3f3e26fd5e11368d5/);
assert.match(dockerfile, /arm64\) gh_arch=arm64; gh_sha256=d286ed158b629cefe4732b4b6865a7e0f763164477e42b91ea4494c1bb241ae0/);
assert.match(dockerfile, /Unsupported GitHub CLI target architecture/,
  'unsupported architectures fail the image build');
assert.match(dockerfile, /sha256sum --check -/,
  'the pinned archive checksum is enforced');
assert.match(dockerfile, /gh --version/,
  'the built binary version is checked');
assert.match(dockerfile, /gh version \$\{gh_version\}/,
  'a different binary version fails the image build');
assert.match(dockerfile, /"gh version \$\{gh_version\} "\*/,
  'the version guard requires a token boundary after the exact version');
assert.doesNotMatch(dockerfile, /(?:COPY|ADD).*(?:gh|github).*(?:config|token|credential)/i,
  'native image build does not copy GitHub credentials');
assert.doesNotMatch(dockerfile, /GH_TOKEN|GITHUB_TOKEN|GH_CONFIG_DIR|githubTokenEncrypted/i,
  'native image build does not configure or copy GitHub credentials');
assert.match(readme, /Native GitHub skill CLI prerequisite/);
assert.match(readme, /Athena's shared encrypted GitHub\s+token .* is a different integration credential/,
  'native and dashboard credential ownership is documented separately');

const bash = process.platform === 'win32'
  ? [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
  ].find((candidate) => fs.existsSync(candidate))
  : 'bash';
assert.ok(bash, 'a shell is available to execute the extracted Dockerfile version guard');
const checksumGuard = dockerfile.split(/\r?\n/).find(line => line.includes('sha256sum --check -;'));
assert.ok(checksumGuard, 'the actual Dockerfile checksum guard is extractable');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-gh-check-'));
try {
  const asset = `gh_${version}_linux_amd64.tar.gz`;
  const archive = Buffer.from('offline pinned GitHub CLI fixture');
  const digest = crypto.createHash('sha256').update(archive).digest('hex');
  const archivePath = path.join(tempDir, asset);
  fs.writeFileSync(archivePath, archive);
  const runChecksum = () => childProcess.spawnSync(bash, ['-c', checksumGuard.replace(/\\\s*$/, '')], {
    cwd: tempDir, encoding: 'utf8',
    env: { ...process.env, gh_sha256: digest, gh_asset: asset },
  });
  assert.equal(runChecksum().status, 0, 'exact bytes pass the extracted image checksum guard');
  fs.writeFileSync(archivePath, 'altered archive');
  assert.notEqual(runChecksum().status, 0, 'altered bytes fail the extracted image checksum guard');
  fs.unlinkSync(archivePath);
  assert.notEqual(runChecksum().status, 0, 'a missing archive fails the extracted image checksum guard');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
const guardStart = dockerfile.indexOf('gh_version_output="$(gh --version)";');
const guardEnd = dockerfile.indexOf('rm -rf /usr/local/src/github-cli', guardStart);
assert.ok(guardStart >= 0 && guardEnd > guardStart, 'the actual Dockerfile version guard is extractable');
const extractedGuard = dockerfile.slice(guardStart, guardEnd)
  .replace(/\\\r?\n\s*/g, ' ');

function runVersionGuard(mode) {
  const script = [
    'set -eu',
    "gh_version='2.67.0'",
    'gh() {',
    '  case "$GH_TEST_MODE" in',
    '    exact) printf "%s\\n" "gh version ${gh_version} (fixture)" ;;',
    '    near) printf "%s\\n" "gh version ${gh_version}1 (fixture)" ;;',
    '    wrong) printf "%s\\n" "gh version 2.66.9 (fixture)" ;;',
    '    absent) echo "gh: command not found" >&2; return 127 ;;',
    '  esac',
    '}',
    extractedGuard,
  ].join('\n');
  return childProcess.spawnSync(bash, ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, GH_TEST_MODE: mode },
  });
}

const exactVersion = runVersionGuard('exact');
assert.equal(exactVersion.status, 0, 'the exact pinned gh version passes the extracted image guard');
for (const [mode, description] of [
  ['near', 'a numeric-prefix near miss fails the extracted image guard'],
  ['wrong', 'a different gh version fails the extracted image guard'],
  ['absent', 'a missing gh executable fails the extracted image guard'],
]) {
  const result = runVersionGuard(mode);
  assert.notEqual(result.status, 0, description);
}

console.log('  GitHub CLI prerequisite controls passed');
