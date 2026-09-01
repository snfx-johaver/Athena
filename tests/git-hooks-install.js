'use strict';

/**
 * Tests for scripts/install-git-hooks.js and the pre-commit hook it installs.
 *
 * Two independent defects are covered here, and it is worth being explicit that
 * they are independent, because fixing only one leaves the guard useless:
 *
 *   1. Hooks were never INSTALLED on Windows. `prepare` spawned
 *      node_modules/.bin/husky.cmd, which Node 24 refuses with EINVAL, so
 *      `npm ci` exited 1 and `.husky/_` was never generated. git then had
 *      core.hooksPath pointing at a directory that did not exist and ran
 *      nothing at all.
 *
 *   2. Even where hooks DID run, the pre-commit .env guard could never fire.
 *      `grep -q ... | grep -v ...` -- `grep -q` prints nothing, so the second
 *      grep saw empty input and exited 1, and a pipeline takes its last
 *      command's status. The `if` was false with a real .env staged.
 *
 * Both are "reports success while doing nothing", which is why the installer
 * re-checks its own post-condition instead of trusting husky's exit code, and
 * why the sections below run the real hook against a real staged file rather
 * than asserting on its source text.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const installer = require(path.join(ROOT, 'scripts', 'install-git-hooks.js'));

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    failures.push(`${name}: ${err.message}`);
  }
}

function section(title) {
  console.log(`\n-- ${title}`);
}

/**
 * Resolves a POSIX shell. Deliberately FAILS rather than skipping when none is
 * found: a silently skipped hook test is precisely the defect under test.
 */
function findShell() {
  for (const candidate of ['sh', 'bash']) {
    const probe = spawnSync(candidate, ['-c', 'echo ok'], { encoding: 'utf8' });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return null;
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
}

// ---------------------------------------------------------------------------
section('1. planInstall decides correctly, and skips only for the two legitimate reasons');
// ---------------------------------------------------------------------------

check('runs when husky and .git are both present', () => {
  const plan = installer.planInstall({ huskyBinExists: true, gitEntryExists: true });
  assert.strictEqual(plan.action, installer.ACTIONS.RUN);
  assert.strictEqual(plan.reason, installer.REASONS.READY);
});

check('skips when husky is absent (npm ci --omit=dev, and the Docker image)', () => {
  const plan = installer.planInstall({ huskyBinExists: false, gitEntryExists: true });
  assert.strictEqual(plan.action, installer.ACTIONS.SKIP);
  assert.strictEqual(plan.reason, installer.REASONS.NO_HUSKY);
});

check('skips when .git is absent (the Docker build context excludes it)', () => {
  const plan = installer.planInstall({ huskyBinExists: true, gitEntryExists: false });
  assert.strictEqual(plan.action, installer.ACTIONS.SKIP);
  assert.strictEqual(plan.reason, installer.REASONS.NO_GIT);
});

check('missing husky is reported ahead of missing .git', () => {
  const plan = installer.planInstall({ huskyBinExists: false, gitEntryExists: false });
  assert.strictEqual(plan.reason, installer.REASONS.NO_HUSKY);
});

check('every plan carries a human-readable message', () => {
  for (const facts of [
    { huskyBinExists: true, gitEntryExists: true },
    { huskyBinExists: false, gitEntryExists: true },
    { huskyBinExists: true, gitEntryExists: false }
  ]) {
    const plan = installer.planInstall(facts);
    assert.ok(plan.message.length > 10, `message too short for ${JSON.stringify(facts)}`);
  }
});

check('undefined facts are treated as absent rather than throwing', () => {
  assert.strictEqual(installer.planInstall().action, installer.ACTIONS.SKIP);
  assert.strictEqual(installer.planInstall({}).reason, installer.REASONS.NO_HUSKY);
});

// ---------------------------------------------------------------------------
section('2. interpretHuskyResult treats husky\'s exit-0 failure as a failure');
// ---------------------------------------------------------------------------

check('exit 0 with no output is the only success', () => {
  assert.strictEqual(installer.interpretHuskyResult({ status: 0, stdout: '' }).ok, true);
});

check('whitespace-only output is still success', () => {
  assert.strictEqual(installer.interpretHuskyResult({ status: 0, stdout: '\n  \n' }).ok, true);
});

check('THE BUG: exit 0 with output is a FAILURE, because husky reports errors on stdout', () => {
  const verdict = installer.interpretHuskyResult({ status: 0, stdout: ".git can't be found" });
  assert.strictEqual(verdict.ok, false, 'husky said it failed and we called it a success');
  assert.ok(/can't be found/.test(verdict.message));
});

check('git-not-found, also delivered on stdout with exit 0, is a failure', () => {
  const verdict = installer.interpretHuskyResult({ status: 0, stdout: 'git command not found' });
  assert.strictEqual(verdict.ok, false);
});

check('a non-zero status is a failure and the status appears in the message', () => {
  const verdict = installer.interpretHuskyResult({ status: 3, stdout: '' });
  assert.strictEqual(verdict.ok, false);
  assert.ok(verdict.message.includes('3'));
});

check('a null status (killed by signal) is a failure, not a pass', () => {
  assert.strictEqual(installer.interpretHuskyResult({ status: null, stdout: '' }).ok, false);
});

check('a spawn error (the original EINVAL) is a failure and names the cause', () => {
  const verdict = installer.interpretHuskyResult({ error: new Error('spawnSync husky.cmd EINVAL') });
  assert.strictEqual(verdict.ok, false);
  assert.ok(verdict.message.includes('EINVAL'));
});

check('a Buffer stdout is read, not stringified into "[object Object]"', () => {
  const verdict = installer.interpretHuskyResult({ status: 0, stdout: Buffer.from('boom') });
  assert.strictEqual(verdict.ok, false);
  assert.ok(verdict.message.includes('boom'));
});

check('a missing result object does not throw', () => {
  assert.strictEqual(installer.interpretHuskyResult().ok, false);
});

// ---------------------------------------------------------------------------
section('3. verifyInstalled re-checks the post-condition rather than trusting exit 0');
// ---------------------------------------------------------------------------

const GOOD_STATE = { hooksPath: '.husky/_\n', hookDirExists: true, proofHookExists: true };

check('a fully installed state passes', () => {
  assert.strictEqual(installer.verifyInstalled(GOOD_STATE).ok, true);
});

check('THE ORIGINAL FAILURE: hooksPath set but the directory missing is caught', () => {
  const verdict = installer.verifyInstalled({ ...GOOD_STATE, hookDirExists: false });
  assert.strictEqual(verdict.ok, false);
  assert.ok(verdict.message.includes('does not exist'));
});

check('a directory that exists but holds no hook is caught', () => {
  const verdict = installer.verifyInstalled({ ...GOOD_STATE, proofHookExists: false });
  assert.strictEqual(verdict.ok, false);
  assert.ok(verdict.message.includes(installer.PROOF_HOOK));
});

check('an unset core.hooksPath is caught and reported as unset', () => {
  const verdict = installer.verifyInstalled({ ...GOOD_STATE, hooksPath: '' });
  assert.strictEqual(verdict.ok, false);
  assert.ok(verdict.message.includes('(unset)'));
});

check('a hooksPath pointing somewhere else is caught', () => {
  const verdict = installer.verifyInstalled({ ...GOOD_STATE, hooksPath: '.git/hooks' });
  assert.strictEqual(verdict.ok, false);
});

check('a backslash hooksPath from Windows git is accepted', () => {
  assert.strictEqual(installer.verifyInstalled({ ...GOOD_STATE, hooksPath: '.husky\\_' }).ok, true);
});

check('a missing state object does not throw', () => {
  assert.strictEqual(installer.verifyInstalled().ok, false);
});

// ---------------------------------------------------------------------------
section('4. package.json is wired to the script and no longer spawns a .cmd shim');
// ---------------------------------------------------------------------------

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

check('prepare invokes the installer script', () => {
  assert.strictEqual(pkg.scripts.prepare, 'node scripts/install-git-hooks.js');
});

check('REGRESSION: prepare never references a .cmd shim (Node 24 throws EINVAL)', () => {
  assert.ok(!/\.cmd/.test(pkg.scripts.prepare), 'prepare is back to spawning a .cmd');
});

check('REGRESSION: no script spawns husky through node_modules/.bin', () => {
  for (const [name, body] of Object.entries(pkg.scripts)) {
    assert.ok(
      !/node_modules[\\/]\.bin[\\/]husky/.test(body),
      `${name} spawns husky via the .bin shim`
    );
  }
});

check('the installer file the prepare script names actually exists', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'install-git-hooks.js')));
});

check('husky is still a devDependency, so prepare has something to run', () => {
  assert.ok(pkg.devDependencies && pkg.devDependencies.husky, 'husky is not a devDependency');
});

// ---------------------------------------------------------------------------
section('5. install() acts on BOTH of its checks, not just the first');
// ---------------------------------------------------------------------------

// These drive install() through states husky will not produce on demand: it
// always installs when it can run at all, so "reported success but the hooks
// are absent" -- the historical bug -- is unreachable through the real binary.
// Mutation testing found that deleting the verification call, and swallowing an
// interpret failure, both left every other test green.

const QUIET = { log() {}, error() {} };
const ALL_PRESENT = { fileExists: () => true };

check('a clean run with hooks genuinely present returns 0', () => {
  const code = installer.install({ cwd: '/anywhere' }, QUIET, {
    ...ALL_PRESENT,
    runHusky: () => ({ status: 0, stdout: '' }),
    readHooksPath: () => '.husky/_\n'
  });
  assert.strictEqual(code, 0);
});

check('husky "succeeds" but the hook directory is missing -> exit 1', () => {
  // The exact historical failure: core.hooksPath set, nothing behind it.
  const code = installer.install({ cwd: '/anywhere' }, QUIET, {
    fileExists: (p) => !String(p).includes(installer.HOOK_DIR),
    runHusky: () => ({ status: 0, stdout: '' }),
    readHooksPath: () => '.husky/_\n'
  });
  assert.strictEqual(code, 1, 'verification was skipped or its result ignored');
});

check('husky "succeeds" but core.hooksPath points elsewhere -> exit 1', () => {
  const code = installer.install({ cwd: '/anywhere' }, QUIET, {
    ...ALL_PRESENT,
    runHusky: () => ({ status: 0, stdout: '' }),
    readHooksPath: () => '.git/hooks\n'
  });
  assert.strictEqual(code, 1);
});

check('husky reports a failure on stdout -> exit 1, and husky is not re-run', () => {
  let verified = false;
  const code = installer.install({ cwd: '/anywhere' }, QUIET, {
    ...ALL_PRESENT,
    runHusky: () => ({ status: 0, stdout: ".git can't be found" }),
    readHooksPath: () => {
      verified = true;
      return '.husky/_';
    }
  });
  assert.strictEqual(code, 1, 'an interpret failure was swallowed');
  assert.strictEqual(verified, false, 'verification ran after husky had already failed');
});

check('a husky spawn error (the original EINVAL) -> exit 1', () => {
  const code = installer.install({ cwd: '/anywhere' }, QUIET, {
    ...ALL_PRESENT,
    runHusky: () => ({ error: new Error('spawnSync husky.cmd EINVAL') }),
    readHooksPath: () => '.husky/_'
  });
  assert.strictEqual(code, 1);
});

check('a skip does not run husky at all', () => {
  let ran = false;
  const code = installer.install({ cwd: '/anywhere' }, QUIET, {
    fileExists: () => false,
    runHusky: () => {
      ran = true;
      return { status: 0, stdout: '' };
    },
    readHooksPath: () => ''
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(ran, false, 'husky was run despite the plan saying skip');
});

check('the real defaults are wired in when no deps are injected', () => {
  assert.strictEqual(typeof installer.defaultDeps.runHusky, 'function');
  assert.strictEqual(typeof installer.defaultDeps.readHooksPath, 'function');
  assert.strictEqual(typeof installer.defaultDeps.fileExists, 'function');
  assert.strictEqual(installer.defaultDeps.fileExists(__filename), true);
  assert.strictEqual(installer.defaultDeps.fileExists(`${__filename}.nope`), false);
});

// ---------------------------------------------------------------------------
section('6. END TO END: the installer really installs hooks into a real repository');
// ---------------------------------------------------------------------------

/** Copies the four files husky needs to run standalone into a temp tree. */
function stageHusky(dir) {
  const src = path.join(ROOT, 'node_modules', 'husky');
  const dest = path.join(dir, 'node_modules', 'husky');
  fs.mkdirSync(dest, { recursive: true });
  for (const file of ['bin.js', 'index.js', 'husky', 'package.json']) {
    fs.copyFileSync(path.join(src, file), path.join(dest, file));
  }
}

const huskyPresent = fs.existsSync(path.join(ROOT, 'node_modules', 'husky', 'bin.js'));

check('husky is installed here, so the end-to-end sections below are not vacuous', () => {
  assert.ok(huskyPresent, 'node_modules/husky is missing; run npm install');
});

if (huskyPresent) {
  const repo = makeTempDir('hooks-e2e-');
  try {
    spawnSync('git', ['init', '-q'], { cwd: repo });
    stageHusky(repo);

    const quiet = { log() {}, error() {} };
    const code = installer.install({ cwd: repo }, quiet);

    check('install() returns 0 in a real repository', () => {
      assert.strictEqual(code, 0);
    });

    check('the hook directory is actually created', () => {
      assert.ok(fs.existsSync(path.join(repo, installer.HOOK_DIR)));
    });

    check('the directory is populated, not merely present', () => {
      assert.ok(fs.existsSync(path.join(repo, installer.HOOK_DIR, installer.PROOF_HOOK)));
    });

    check('core.hooksPath actually points at it', () => {
      const got = spawnSync('git', ['config', 'core.hooksPath'], { cwd: repo, encoding: 'utf8' });
      assert.strictEqual(String(got.stdout).trim().replace(/\\/g, '/'), '.husky/_');
    });

    check('running it a second time is idempotent and still returns 0', () => {
      assert.strictEqual(installer.install({ cwd: repo }, quiet), 0);
    });
  } finally {
    rmTempDir(repo);
  }

  // The skip path must be a real skip: exit 0 AND no hooks written.
  const notARepo = makeTempDir('hooks-nogit-');
  try {
    stageHusky(notARepo);
    const quiet = { log() {}, error() {} };
    const code = installer.install({ cwd: notARepo }, quiet);

    check('a directory that is not a repository skips with exit 0', () => {
      assert.strictEqual(code, 0);
    });

    check('and writes no hook directory, so the skip really skipped', () => {
      assert.ok(!fs.existsSync(path.join(notARepo, installer.HOOK_DIR)));
    });
  } finally {
    rmTempDir(notARepo);
  }
}

// ---------------------------------------------------------------------------
section('7. END TO END: the pre-commit hook actually blocks a staged .env');
// ---------------------------------------------------------------------------

const HOOK_PATH = path.join(ROOT, '.husky', 'pre-commit');
const hookSource = fs.readFileSync(HOOK_PATH, 'utf8');

check('REGRESSION: the hook no longer pipes grep -q into another grep', () => {
  // Comments are stripped first: this file's own commentary quotes the broken
  // pipeline verbatim, and an assertion that a defect is absent must look at
  // what the shell executes, not at prose describing it.
  const code = hookSource
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  assert.ok(
    !/grep\s+-qE[^\n|]*\|\s*grep/.test(code),
    'the unfireable "grep -q | grep" pipeline is back'
  );
  assert.ok(!/grep\s+-q/.test(code), 'grep -q produces no output and cannot feed a pipeline');
});

check('the hook still exits 1 somewhere, i.e. it can refuse a commit at all', () => {
  assert.ok(/exit 1/.test(hookSource));
});

const shell = findShell();

check('a POSIX shell is available, so the hook run below is not vacuous', () => {
  assert.ok(shell, 'neither sh nor bash could be run; the hook cannot be tested');
});

if (shell) {
  /**
   * Runs the REAL shipped hook in a throwaway repository with `files` staged.
   *
   * The `-e` matters and is not decoration: husky's wrapper invokes hooks as
   * `sh -e "$hook"`. Without it, a command substitution ending in a
   * non-matching grep exits 1 silently and the script carries on; with it, that
   * aborts the hook and rejects a perfectly clean commit. An earlier version of
   * this helper omitted `-e`, passed every assertion below, and shipped a hook
   * that refused every clean commit. Test the hook the way it is actually run.
   *
   * @returns {number} the hook's exit status
   */
  function runHookWith(files) {
    const repo = makeTempDir('hooks-precommit-');
    try {
      spawnSync('git', ['init', '-q'], { cwd: repo });
      for (const file of files) {
        const full = path.join(repo, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, 'SECRET=1\n');
        spawnSync('git', ['add', '-f', file], { cwd: repo });
      }
      const hookCopy = path.join(repo, 'pre-commit');
      fs.copyFileSync(HOOK_PATH, hookCopy);
      const run = spawnSync(shell, ['-e', 'pre-commit'], { cwd: repo, encoding: 'utf8' });
      return run.status;
    } finally {
      rmTempDir(repo);
    }
  }

  check('POSITIVE CONTROL: errexit is genuinely in effect in this harness', () => {
    // If this passes trivially, every hook assertion below is weaker than it
    // looks. Under `sh -e` a non-matching grep must abort the script.
    const probe = spawnSync(shell, ['-e', '-c', 'x=$(echo a | grep zzz); echo reached'], {
      encoding: 'utf8'
    });
    assert.notStrictEqual(probe.status, 0, 'errexit is not active; the -e flag is not working');
    assert.ok(!String(probe.stdout).includes('reached'), 'the script continued past the failure');
  });

  check('THE BUG: a staged .env is now BLOCKED (the old hook allowed it)', () => {
    assert.strictEqual(runHookWith(['.env']), 1);
  });

  check('REGRESSION: a clean commit is NOT rejected under errexit', () => {
    // The first version of this fix aborted here: `offenders=$(... | grep ...)`
    // exits 1 when nothing matches, and `sh -e` treats that as fatal. It
    // refused every clean commit until `|| true` was added.
    assert.strictEqual(runHookWith(['server.js']), 0, 'the hook rejects clean commits');
  });

  check('a staged .env.local is blocked', () => {
    assert.strictEqual(runHookWith(['.env.local']), 1);
  });

  check('a staged config/.env is blocked, not just one at the root', () => {
    assert.strictEqual(runHookWith(['config/.env']), 1);
  });

  check('a conventionally named production.env is still blocked, as before the fix', () => {
    assert.strictEqual(runHookWith(['production.env']), 1);
  });

  check('.env.example is allowed, since the repo tracks one', () => {
    assert.strictEqual(runHookWith(['.env.example']), 0);
  });

  check('an ordinary source file is allowed', () => {
    assert.strictEqual(runHookWith(['server.js']), 0);
  });

  check('a commit staging nothing at all is allowed', () => {
    assert.strictEqual(runHookWith([]), 0);
  });

  check('one offender among innocents is still caught', () => {
    assert.strictEqual(runHookWith(['server.js', 'readme.txt', '.env']), 1);
  });

  check('.envrc is not an env file and is allowed', () => {
    assert.strictEqual(runHookWith(['.envrc']), 0);
  });

  check('the old unescaped exclusion would have let this through; it no longer does', () => {
    // "aXenvYexample.env" matches the old `grep -v '.env.example'` because each
    // unescaped dot is a wildcard, so a real env file was excluded from the
    // offender list. Anchoring and escaping the exclusion closes that.
    assert.strictEqual(runHookWith(['aXenvYexample.env']), 1);
  });
}

// ---------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  for (const line of failures) console.error(`FAIL ${line}`);
  process.exit(1);
}
