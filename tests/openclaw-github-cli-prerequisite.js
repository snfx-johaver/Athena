'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dockerfilePath = path.join(root, 'integrations', 'openclaw', 'upgrade-runtime.Dockerfile');
const readmePath = path.join(root, 'integrations', 'openclaw', 'README.md');
const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');
const readme = fs.readFileSync(readmePath, 'utf8');
const version = '2.67.0';

function selectChecksumLines(manifest, asset) {
  const matches = manifest.split(/\r?\n/).filter((line) => {
    const match = /^([a-f\d]{64})\s+\*?(\S+)$/.exec(line);
    return match && match[2] === asset;
  });
  if (matches.length !== 1) throw new Error(`Expected exactly one checksum for ${asset}`);
  return matches;
}

console.log('\nOpenClaw native GitHub CLI image prerequisite');
assert.ok(fs.existsSync(dockerfilePath), 'the OpenClaw upgrade image definition is present');
assert.match(dockerfile, /gh_version='2\.67\.0'/, 'the upstream CLI version is pinned exactly');
assert.match(dockerfile, /https:\/\/github\.com\/cli\/cli\/releases\/download\/v\$\{gh_version\}/,
  'downloads come from the upstream cli/cli release');
assert.match(dockerfile, /gh_\$\{gh_version\}_checksums\.txt/,
  'the checksum manifest is version-matched to the release');
assert.match(dockerfile, /dpkg --print-architecture/);
assert.match(dockerfile, /amd64\|arm64/, 'only the qualified Linux architectures are accepted');
assert.match(dockerfile, /Unsupported GitHub CLI target architecture/,
  'unsupported architectures fail the image build');
assert.match(dockerfile, /count != 1/,
  'missing or ambiguous checksum entries fail instead of silently succeeding');
assert.match(dockerfile, /sha256sum --check selected-checksum\.txt/,
  'the selected upstream archive checksum is enforced');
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
assert.match(readme, /Frost's encrypted dashboard\s+widget token is a different integration credential/,
  'native and dashboard credential ownership is documented separately');

const asset = `gh_${version}_linux_amd64.tar.gz`;
const archive = Buffer.from('offline pinned GitHub CLI fixture');
const digest = crypto.createHash('sha256').update(archive).digest('hex');
const validManifest = `${digest}  ${asset}\n${'b'.repeat(64)}  gh_${version}_linux_arm64.tar.gz\n`;
assert.equal(selectChecksumLines(validManifest, asset).length, 1,
  'a unique exact upstream asset checksum is selected');
assert.equal(
  crypto.createHash('sha256').update(archive).digest('hex'),
  /^([a-f\d]{64})/.exec(selectChecksumLines(validManifest, asset)[0])[1],
  'the selected manifest digest matches the exact archive bytes'
);
assert.throws(() => selectChecksumLines(validManifest, 'gh_9.9.9_linux_amd64.tar.gz'),
  /exactly one checksum/, 'a missing checksum fails closed');
assert.throws(() => selectChecksumLines(`${validManifest}${'c'.repeat(64)}  ${asset}\n`, asset),
  /exactly one checksum/, 'duplicate checksum entries fail closed');
assert.notEqual(
  crypto.createHash('sha256').update(Buffer.from('altered archive')).digest('hex'),
  /^([a-f\d]{64})/.exec(selectChecksumLines(validManifest, asset)[0])[1],
  'altered archive bytes fail the checksum control'
);

const bash = process.platform === 'win32'
  ? [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
  ].find((candidate) => fs.existsSync(candidate))
  : 'bash';
assert.ok(bash, 'a shell is available to execute the extracted Dockerfile version guard');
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

console.log('  25 checks passed');
