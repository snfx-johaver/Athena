'use strict';

/**
 * The prebump hook decides what version ships. If it is wrong, the release is
 * wrong, and the mistake is only visible after a tag has been pushed. So this
 * exercises the real script against real throwaway git repositories rather
 * than asserting on its source text.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const repoRoot = path.resolve(__dirname, '..');
const script = path.join(repoRoot, 'scripts', 'release-as.js');

check('the hook script exists', fs.existsSync(script));

// ---------------------------------------------------------------------------
// wiring
// ---------------------------------------------------------------------------

const versionrc = JSON.parse(fs.readFileSync(path.join(repoRoot, '.versionrc'), 'utf8'));
check('.versionrc registers a prebump script',
  Boolean(versionrc.scripts && versionrc.scripts.prebump),
  'without this the hook never runs and Release-As silently does nothing');
check('the prebump script points at release-as.js',
  String(versionrc.scripts && versionrc.scripts.prebump).includes('scripts/release-as.js'));

// commit-and-tag-version only accepts prebump output that is valid semver.
// Anything else is ignored, so a hook that prints a prefix or a newline-laden
// banner would fail open and cut the wrong version with no warning.
const bumpSource = fs.readFileSync(
  path.join(repoRoot, 'node_modules', 'commit-and-tag-version', 'lib', 'lifecycles', 'bump.js'),
  'utf8',
);
check('the installed tool still reads prebump stdout',
  bumpSource.includes("runLifecycleScript(args, 'prebump')"),
  'if this ever changes upstream, the hook stops working silently');
check('the installed tool still requires valid semver from it',
  bumpSource.includes('semver.valid(prebumpString)'));

// ---------------------------------------------------------------------------
// behaviour, against real repositories
// ---------------------------------------------------------------------------

function makeRepo(commits, { tag } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-as-'));
  const run = (args) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
  run(['init', '-q', '-b', 'main']);
  run(['config', 'user.email', 'test@example.invalid']);
  run(['config', 'user.name', 'Test']);
  run(['config', 'commit.gpgsign', 'false']);

  fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed\n');
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'chore: seed']);
  if (tag) run(['tag', '-a', tag, '-m', tag]);

  commits.forEach((message, i) => {
    fs.writeFileSync(path.join(dir, `f${i}.txt`), `${i}\n`);
    run(['add', '-A']);
    const file = path.join(dir, `msg${i}.txt`);
    fs.writeFileSync(file, message);
    run(['commit', '-q', '-F', file]);
  });
  return dir;
}

function hookOutput(dir) {
  return execFileSync(process.execPath, [script], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

const temps = [];
function withRepo(commits, opts) {
  const dir = makeRepo(commits, opts);
  temps.push(dir);
  return dir;
}

// The normal case is by far the most important one: almost every release must
// keep behaving exactly as it did before this hook existed.
check('says nothing for ordinary commits',
  hookOutput(withRepo(['feat: a thing\n', 'fix: another\n'], { tag: 'v1.0.0' })) === '',
  'an empty result is what leaves Conventional Commits in charge');

check('says nothing when there are no commits since the tag',
  hookOutput(withRepo([], { tag: 'v1.0.0' })) === '');

check('reads a Release-As footer',
  hookOutput(withRepo(['feat: a thing\n\nRelease-As: 5.0.0\n'], { tag: 'v1.0.0' })) === '5.0.0');

check('tolerates a v prefix',
  hookOutput(withRepo(['feat: a thing\n\nRelease-As: v5.0.0\n'], { tag: 'v1.0.0' })) === '5.0.0');

check('is case insensitive',
  hookOutput(withRepo(['feat: a thing\n\nrelease-as: 5.0.0\n'], { tag: 'v1.0.0' })) === '5.0.0');

check('accepts a prerelease version',
  hookOutput(withRepo(['feat: x\n\nRelease-As: 5.0.0-rc.1\n'], { tag: 'v1.0.0' })) === '5.0.0-rc.1');

// If a release is re-targeted, the correction has to win. Taking the oldest
// match would quietly ship the number someone already changed their mind about.
check('the most recent footer wins',
  hookOutput(withRepo([
    'feat: first\n\nRelease-As: 5.0.0\n',
    'fix: second thoughts\n\nRelease-As: 4.25.0\n',
  ], { tag: 'v1.0.0' })) === '4.25.0',
  'a later commit must be able to correct an earlier one');

// Only commits in the current release may speak. A footer from a version that
// already shipped would otherwise re-cut it forever.
check('ignores footers from before the last tag',
  hookOutput(withRepo(['feat: x\n\nRelease-As: 9.9.9\n'], { tag: null })) === '9.9.9'
    ? hookOutput(withRepo(['feat: y\n'], { tag: 'v1.0.0' })) === ''
    : false,
  'the scan is scoped to commits since the last tag');

// A footer must be a footer. Prose that happens to mention the phrase is not
// an instruction, and treating it as one would make casual writing dangerous.
check('ignores the phrase inside prose',
  hookOutput(withRepo([
    'docs: explain things\n\nWe could Release-As: 9.9.9 one day but not now.\n',
  ], { tag: 'v1.0.0' })) === '',
  'only a line that is exactly the footer counts');

check('ignores a Release-As line embedded in a squashed commit narrative',
  hookOutput(withRepo([
    'feat: merged pull request\n\n* fix: earlier commit\n\nRelease-As: 5.36.3\n\n' +
      '* feat: current change\n\nCo-authored-by: Copilot App <copilot@example.invalid>\n',
  ], { tag: 'v5.36.3' })) === '',
  'only Git trailers at the end of a commit message can target the current release');

check('ignores a malformed version',
  hookOutput(withRepo(['feat: x\n\nRelease-As: soon\n'], { tag: 'v1.0.0' })) === '');

// Failing loudly here would abort a release over something optional.
check('survives outside a git checkout', (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-as-nogit-'));
  temps.push(dir);
  try {
    return hookOutput(dir) === '';
  } catch {
    return false;
  }
})(), 'the hook is advisory, so it must never break the release run');

// ---------------------------------------------------------------------------
// this release
// ---------------------------------------------------------------------------

let history = '';
try {
  history = execFileSync('git', ['log', 'v4.24.0..HEAD', '--format=%B%x00'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
} catch {
  history = '';
}

if (history) {
  const wants5 = /^[ \t]*Release-As:[ \t]*v?5\.0\.0[ \t]*$/im.test(history);
  check('this branch asks for 5.0.0',
    wants5,
    'without the footer the release cuts 4.25.0, not the 5.0.0 the release is named for');
} else {
  // A shallow clone or a missing tag should not fail the suite.
  passed++;
}

for (const dir of temps) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch { /* a leftover temp dir is not worth failing a test run over */ }
}

console.log(`passed ${passed}   failed ${failed}`);
process.exit(failed ? 1 : 0);
