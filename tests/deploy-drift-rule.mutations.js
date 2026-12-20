// Mutation harness for tests/deploy-drift-rule.js.
//
// A mutation harness, not a suite. It writes deliberate defects into
// scripts/deploy-drift.js, runs the real suite against each one, and reverts.
// Never wired into test:unit: CI would be mutating tracked source on every
// push, and a crash mid-run would leave the tree corrupted. Run it by hand
// when deploy-drift.js or its suite changes.
//
// It has already earned its place twice.
//
//   The FIRST version of the classifier judged each changed line on its own
//   and bailed out if the diff contained a backtick. Writing the suite killed
//   that design; writing this harness killed what replaced it.
//
//   M4 -- honour `//` inside a template literal -- was MISSED on the first
//   run, while the suite showed 24/24 green. The fixture did reach the mutated
//   code, so the usual explanation did not apply. What actually happened is
//   that the defect desynchronised the scanner, and the lost-sync guard
//   returned the correct verdict for an unrelated reason. Two mechanisms could
//   answer, the wrong one did, and the assertion I believed was load-bearing
//   was not.
//
//   The fixture that isolates it puts the comment terminator on the same line
//   as the closing backtick, so the broken scanner still ends in 'code' and
//   still reports safe. Only correct template tracking gives the right answer.
//
// CANNOT RUN IN PARALLEL WITH ANYTHING ELSE AGAINST THIS TREE. It mutates a
// tracked file in the shared worktree, so a concurrent reader sees a file that
// differs from HEAD. Worse, the intermediate state is misleading: between
// mutants the target is an LF-normalised copy of the original (see `matchable`
// below), so a concurrent reader can observe a DIFFERING file with no mutation
// active at all. That looks like corruption and is not. Run it alone.
//
// BUDGET: slow, and dominated by machine load rather than by anything
// intrinsic. Observed completed runs of THIS suite: ~1700s on an idle
// machine, 6236s sharing four cores with three other node processes, and
// 7630s under the same contention. That is a 4.5x spread across three
// observations, which is not a distribution and cannot support a tuned
// figure.
//
// Note what happened while this comment was being written: a ceiling of
// 7200s was proposed here on the strength of the first two numbers, and the
// very next run exceeded it. Three observations did not predict the fourth.
// So the honest recommendation is NOT a number: prefer no timeout at all for
// a manual run. If a runner insists on one, make it absurdly generous
// (>=10800s) and treat it as a ceiling, NOT a p95. There is no corpus here.
//
// Erring high is the safe direction because the failure modes are
// asymmetric: too high merely costs waiting, whereas too low kills the run
// and tempts the killer to record the kill as a FAILURE. That misreading is
// exactly how this repo once produced a false report that these suites
// corrupt their target. A killed run is CANNOT TELL, never a failure.
//
// And note this paragraph binds nothing. No runner reads it. If a harness
// imposes a timeout it must be set there; a comment in tests/ cannot reach it.
//
// Run: npm run test:drift-mutations
'use strict';

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const TARGET = path.join(ROOT, 'scripts', 'deploy-drift.js');
const SUITE = path.join(ROOT, 'tests', 'deploy-drift-rule.js');
// --- REFUSE TO START IF THE TARGET IS ALREADY DIRTY ------------------------
// This runs BEFORE `original` is read and before any restore handler is
// registered, so nothing can write to the target on this path.
//
// THE MEASURED FAILURE IT CLOSES, stated narrowly, because the first version
// of this comment claimed more than the evidence supported. If an earlier run
// was killed between mutate and restore, its mutant is still on disk, and this
// harness reads that file to take its baseline.
//
// What is ALREADY handled: if the graded suite can SEE the leftover, the
// pre-existing baseline check below catches it and exits 2. Measured -- a real
// leftover mutant 475AC6DD... produced exit 2.
//
// What is NOT handled, and is why this check exists: a leftover the graded
// suite CANNOT see. A benign or cosmetic edit, a mutant that survives, or
// damage to some other file. There the baseline stays green, so the harness
// adopts the mutant as `original` and mutates onward from it. Measured: a
// target poisoned to 556D053F... by a benign append was restored to
// 556D053F... and reported RESTORED_BYTE_FOR_BYTE. The restore-verification
// below cannot catch that, because it compares against the poisoned baseline
// and agrees with it.
//
// Labelled honestly: adoption and restore-to-poison were MEASURED. That a
// completed poisoned run then prints `reverted cleanly : true` and exits 0 is
// read from the code below, not observed. It is an inference, not a result.
//
// Note the asymmetry with the cancellation handling further down. That keeps a
// cancelled run from CREATING this state; this keeps a run from CONSUMING it.
// Neither alone is sufficient, because the state can also arrive from a hard
// kill, which no in-process handler can intercept.
//
// EXIT 3 IS DISTINCT ON PURPOSE. 1 means mutants survived, 2 means the graded
// suite was not green before mutating, 130 means the run was cancelled, and 3
// means the run never started at all. A refusal must not be readable as any
// kind of measurement.
//
// TWO LIMITS, both measured, both deliberate. State them here so this check is
// not mistaken for a general one -- a guard that looks broader than it is gets
// trusted for work it cannot do.
//   1. It is scoped to THIS harness's target. Damage to any other file is
//      invisible to it, including the file the sibling harness mutates
//      (measured: corrupting deploy-snfx-5.0.sh produced no output here). It
//      protects this baseline, not your worktree. A whole-tree check would
//      refuse on any branch with work in progress and would be commented out
//      within the week.
//   2. Being git-based, it is blind by construction to anything gitignored.
//      node_modules is ignored at .gitignore:2, and creating a file under it
//      produces no porcelain output at all. Damage there is undetectable here.
const REFUSED_DIRTY_EXIT = 3;
refuseIfTargetDirty(TARGET);

function refuseIfTargetDirty(target) {
  const rel = path.relative(ROOT, target).replace(/\\/g, '/');
  // `git status --porcelain` rather than `git diff --quiet`: it also reports a
  // STAGED mutation and an untracked file, both of which `git diff` against the
  // worktree would call clean.
  const probe = spawnSync('git', ['status', '--porcelain', '--', rel], {
    cwd: ROOT,
    encoding: 'utf8',
  });

  // Cannot verify is treated as refusal, not as permission. An unverifiable
  // baseline is the exact state that produced the corruption above, and this
  // repo's rule is that "cannot tell" is never scored as a pass.
  if (probe.error || probe.status !== 0) {
    const why = probe.error ? probe.error.message : `git exited ${probe.status}`;
    console.error('\ndeploy-drift mutations: REFUSING TO START\n');
    console.error(`  Could not verify that ${rel} is clean: ${why}`);
    console.error('  The baseline is read from disk, so an unverified baseline');
    console.error('  cannot be trusted. Nothing was written.\n');
    process.exit(REFUSED_DIRTY_EXIT);
  }

  if (probe.stdout.trim() !== '') {
    console.error('\ndeploy-drift mutations: REFUSING TO START\n');
    console.error(`  ${rel} already differs from git:`);
    probe.stdout.replace(/\s+$/, '').split('\n').forEach((l) => console.error(`      ${l}`));
    console.error('');
    console.error('  This harness takes its baseline by reading that file. If the');
    console.error('  difference is a mutant left by a killed run, continuing would');
    console.error('  adopt it as the original, restore to it, and report success.');
    console.error('');
    console.error('  Restore it first (git checkout -- <path>) or commit the change');
    console.error('  deliberately, then re-run. Nothing was written.\n');
    process.exit(REFUSED_DIRTY_EXIT);
  }
}

const original = fs.readFileSync(TARGET, 'utf8');
// Anchors are written with \n, but this repo is checked out with
// core.autocrlf=true so the target is CRLF on disk. A multi-line anchor then
// matches ZERO times and the mutation silently never applies -- the same
// "bytes handled were not the bytes assumed" family that has now produced five
// distinct victims in this codebase. Match against a normalised copy; revert
// from `original`, so the file is restored byte-for-byte either way.
const matchable = original.replace(/\r\n/g, '\n');

// --- RESTORATION MUST SURVIVE A KILL, NOT ONLY A THROW ---------------------
//
// The `finally` at the bottom covers a throw. It does NOT cover SIGINT,
// SIGTERM, or any external termination, so this harness was safe to RUN and
// unsafe to CANCEL. A Ctrl+C inside a mutation window left the mutant on disk,
// and every later suite in a sequential run then measured the mutant instead
// of the real file -- silently, because nothing errors.
//
// MEASURED, not theorised. Before this guard existed, a real console Ctrl+C
// mid-run (child exit 0xC000013A, STATUS_CONTROL_C_EXIT) left
// `M scripts/deploy-drift.js` behind, holding a live mutant. That is the true
// origin of every "leftDirty" observation in this repo's history: a KILLED
// run, never a completed one. A completed run has always restored
// byte-for-byte, and a hash check now proves it rather than asserting it.
//
// THE EXIT CODE IS PRESERVED ON PURPOSE. Swallowing the signal and exiting 0
// would convert a cancelled run into a false PASS, which is strictly worse
// than the old behaviour -- a dirty file is at least visible in `git status`,
// whereas a green tick over an un-run suite is invisible.
//
// A NOTE ON SCOPE, because a comment binds nothing: this guard protects the
// file. It cannot protect against a hard kill (TerminateProcess on Windows,
// SIGKILL on POSIX), which no handler can intercept. That case still leaves a
// mutant, and `git status` remains the backstop.
//
// AND A MEASURED LIMIT ON THE HANDLERS THEMSELVES. This harness is
// straight-line synchronous code built on execFileSync, so it never yields to
// the event loop, and Node can only invoke a JS signal handler when the loop
// turns. Probed directly on Windows: a real console Ctrl+C during a blocking
// child produced `status: 3221225786` (0xC000013A, STATUS_CONTROL_C_EXIT) on
// the CHILD and the parent's SIGINT handler never ran at all. So the handlers
// below are real but they are NOT the mechanism that saves this harness; they
// cover a signal delivered to this process at a moment it can act on it, such
// as a SIGTERM on POSIX. The mechanism that actually covers cancellation is
// the child-death check in runSuite(), which is why that check exists.
const STATUS_CONTROL_C_EXIT = 3221225786; // 0xC000013A
const SIGNAL_EXIT = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143, SIGBREAK: 149 };
let restoreDone = false;
let restoreWrites = 0;
function restoreOriginal() {
  // Idempotent. A second signal, or the exit handler firing after a signal
  // handler has already restored, must not open a second write window on the
  // target -- a write is exactly the state this guard exists to close.
  if (restoreDone) return;
  restoreDone = true;
  // The write is retried and read back before it is believed. A single
  // writeFileSync here was not enough: on a OneDrive-synced Windows checkout it
  // can throw `UNKNOWN errno -4094` on a transient sync lock, and a restore
  // that merely logged and carried on reported the run as a pass with the
  // target still mutated. On failure restoreFile() prints the exact
  // `git checkout --` and exits non-zero -- routed through process.exitCode
  // here because this also runs from the 'exit' backstop, where calling
  // process.exit() again is not safe.
  const result = restoreFile(TARGET, original, { exit: (code) => { process.exitCode = code; } });
  restoreWrites += result.attempts;
}

// Synchronous backstop. A verified, retrying write is legal here; anything
// async is not.
// On the normal path this is a no-op, because the `finally` below has already
// set the flag -- so a completed run performs no extra write.
process.on('exit', restoreOriginal);

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => {
    restoreOriginal();
    // Re-raise so the caller still sees a kill as a kill. Dropping our own
    // listener first is what makes the second delivery fatal rather than
    // re-entering this handler.
    process.removeAllListeners(sig);
    try { process.kill(process.pid, sig); } catch (_) { /* fall through */ }
    // Windows does not honour re-raising for every signal, so fall back to the
    // conventional 128+signo. Either way the exit code reports termination.
    process.exit(SIGNAL_EXIT[sig] || 1);
  });
}

process.on('uncaughtException', (err) => {
  restoreOriginal();
  console.error('\n  uncaught exception -- target restored, exiting non-zero\n', err);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  restoreOriginal();
  console.error('\n  unhandled rejection -- target restored, exiting non-zero\n', err);
  process.exit(1);
});

// A run that was CANCELLED measured nothing, and must never be scored.
//
// This is the check that actually covers Ctrl+C here, for the reason set out
// above: the console event reaches every process sharing the console, so the
// spawned suite dies first and execFileSync throws in this parent while this
// parent's own handler is still waiting for an event loop turn that never
// comes. Without this, the catch in runSuite() swallows the cancellation as
// "suite crashed", the loop walks on through the remaining mutants, and the
// harness can exit 0 -- reporting a cancelled run as a PASS. That is strictly
// worse than leaving a dirty file, because a dirty file is visible.
function cancellationFrom(e) {
  if (!e) return null;
  if (e.signal) return `signal ${e.signal}`;
  if (e.status === STATUS_CONTROL_C_EXIT) return 'console Ctrl+C (0xC000013A)';
  return null;
}

function abortCancelled(how) {
  restoreOriginal();
  console.error(`\n  RUN CANCELLED -- ${how}.`);
  console.error('  Target restored byte-for-byte. Exiting 130: a cancelled run is');
  console.error('  CANNOT TELL, never a pass and never a failure.\n');
  process.exit(130);
}

const MUTATIONS = [
  // M1 must keep reproducing the ORIGINAL bug -- a lockfile change classified
  // as inert. Its first form mutated NON_EXECUTABLE_FILES, and when the
  // exclusion list was replaced by a Dockerfile-derived one that constant went
  // dead: the mutation still applied, still reverted, and caught nothing. The
  // harness reported MISSED and exited 1, which is the only reason this was
  // noticed. A mutation is an assertion about live code, and it rots exactly
  // like the code it points at.
  ['M1 reinstate the package-lock exclusion (the original prose bug)',
    "if (p === 'package-lock.json') {",
    "if (p === 'package-lock.json') { inert.push({ path: p, reason: 'm1' }); continue; }\n    if (false) {"],

  ['M2 stripComments blanks everything',
    'function stripComments(source) {',
    'function stripComments(source) { if (source) return { text: "", safe: true };'],

  ['M3 drop the lost-sync guard',
    "if (!a.safe || !b.safe) return { commentsOnly: false, reason: 'comment scan lost sync (unterminated string or comment)' };",
    ''],

  ['M4 honour // inside a template literal',
    "if (state === 'template') {",
    "if (state === 'template') { if (c === '/' && d === '/') { state = 'line'; i += 2; continue; }"],

  ['M5 package.json is always version-only',
    'function packageJsonChangeIsVersionOnly(changedLines) {',
    'function packageJsonChangeIsVersionOnly(changedLines) { if (changedLines) return true;'],

  ['M6 code files with no blobs are assumed inert',
    "executable.push({ path: p, reason: 'file contents unavailable -- cannot prove comments-only' });",
    "inert.push({ path: p, reason: 'assumed inert' });"],

  ['M7 the runtime-image test swallows every path',
    'function isInRuntimeImage(p, targets) {',
    'function isInRuntimeImage(p, targets) { if (p) return false;'],

  ['M11 an empty Dockerfile parse returns empty instead of throwing',
    "if (!files.has('server.js')) {",
    'if (false) {'],

  ['M12 build inputs are no longer forced executable',
    'function isBuildInput(p) {',
    'function isBuildInput(p) { if (p) return false;'],

  ['M13 a whole-context COPY registers "." as a filename',
    "if (src === '.' || src === './') { everything = true; continue; }",
    ''],

  ['M8 quoted state ignores the closing quote',
    `if (state === 'single' && c === "'") { state = 'code'; out += c; i += 1; continue; }`,
    ''],

  // M9/M10 cover the scripts/ branch. M10 is the hole-shaped one: it makes a
  // path that really does execute during the image build invisible to the rule,
  // which is the same shape as the package-lock exclusion this file exists for.
  ['M9 all of scripts/ is treated as executable',
    "if (p.startsWith(BUILD_ONLY_PREFIX) && (p === prepareEntry || !isInRuntimeImage(p, runtime))) {",
    "if (p.startsWith(BUILD_ONLY_PREFIX)) { executable.push({ path: p, reason: 'm9' }); continue; }\n    if (false) {"],

  ['M10 the prepare entry exception is dropped',
    'if (p === prepareEntry) {',
    'if (false) {'],

  // M14-M18 cover the three defects found on the FIRST real inputs after #105.
  // Each is shaped like the bug it reproduces, not like the fix.
  ['M14 escapes are ignored in code state again (the regex tail)',
    "if (c === '\\\\') { out += c + (d === undefined ? '' : d); i += 2; continue; }\n      if (c === '/' && d === '/') { state = 'line'; i += 2; continue; }",
    "if (c === '/' && d === '/') { state = 'line'; i += 2; continue; }"],

  ['M15 the parse backstop is removed',
    'if (parsesAsScript(src) && !parsesAsScript(stripped)) {',
    'if (false) {'],

  ['M16 lifecycle hooks are inert again (only start/prepare execute)',
    'const PKG_INERT_SCRIPT_RE = /^(pre|post)?(test|lint|format|dev|watch|probe|coverage|docs)\\b/;',
    "const PKG_INERT_SCRIPT_RE = /^(?!start$|prepare$).*/;"],

  // M16's opposite. Erring strict costs only a redundant build, which is why it
  // went unpinned -- but a guard positioned to answer will answer for its
  // neighbours whichever way it errs, and the verdict is silent about who
  // spoke. Adding a `test:` script would report as drift, and the real ranges
  // that consist of exactly that would stop being suppressions.
  ['M37 no script key is inert, so adding a test: script reads as drift',
    'const PKG_INERT_SCRIPT_RE = /^(pre|post)?(test|lint|format|dev|watch|probe|coverage|docs)\\b/;',
    'const PKG_INERT_SCRIPT_RE = /^zzzz-never-matches/;'],

  ['M17 glob COPY sources go back to being literal filenames',
    "if (/[*?[]/.test(src)) { globs.push(globToRe(src)); sources.push(src); continue; }",
    'if (false) {}'],

  ['M18 an extension-less COPY source is a file only (blanks a runtime dir)',
    "if (!path.extname(src)) dirs.add(src.replace(/\\/*$/, '') + '/');",
    ''],

  ['M19 the tree verification accepts any parse',
    'function verifyRuntimeTargets(targets, tree) {',
    'function verifyRuntimeTargets(targets, tree) { if (targets) return targets;'],

  // M27 exists because M19's anchor rotted the moment verifyRuntimeTargets took
  // a tree accessor instead of a rootDir: it applied 0x, caught nothing, and the
  // suite still read 25/25. A mutation is an assertion about live code. This one
  // asserts the OTHER half -- that the accessor being used is the ref's, not the
  // working checkout's -- so a future refactor cannot quietly restore the disk
  // read while M19 goes on passing about a function that no longer decides this.
  ['M27 the manifest predicate reads the working checkout instead of the ref',
    'function compareManifest(manifestPath, ref, targets = loadRuntimeTargetsForRef(ref)) {',
    'function compareManifest(manifestPath, ref, targets = loadRuntimeTargets()) {'],

  // M28-M29 cover the exclusion declaration. `node_modules` is 2380 files and
  // 952 of them are reachable `.js`, so "not compared" has to be stated in the
  // artefact rather than known by whoever wrote the generator.
  ['M28 an undeclared exclusion is silently accepted',
    "if (!excluded.length) reasons.push('undeclared-exclusions');",
    ''],

  ['M29 directives are parsed as file rows, inflating checked and declaring nothing',
    "    if (l.startsWith('#')) {",
    '    if (false) {'],

  // M30-M32 cover the declarations themselves, which M28-M29 only required to
  // be PRESENT and well-formed. The generator in deploy-snfx-5.0.sh emits
  // `#excluded node_modules 0 da39a3ee...` from its own `else n=0` branch, so a
  // false declaration is not an adversary's input -- it is a code path we ship.
  ['M30 the tree floor never fires',
    '    if (treeFl !== null && e.count < treeFl) {',
    '    if (false) {'],

  // The defect the floor was widened to fix: gating on one hard-coded tree name
  // let `#excluded data 0 <sha1("")>` through as coherent and exit 0, while
  // `data/` is the bind-mounted live site. A failed mount produces exactly that
  // row. This mutation is the old code, so it must stay caught forever.
  ['M33 the floor is gated on one tree name again (the data/ hole)',
    '    const treeFl = treeFloor(e.tree, ref);',
    "    const treeFl = e.tree === 'node_modules' ? treeFloor(e.tree, ref) : null;"],

  // The floor is only sound while the Dockerfile still copies node_modules, so
  // the derivation is anchored here too: bypassing it makes the floor a
  // hand-written constant again, which is the failure #105 was about.
  ['M31 the floor stops following the Dockerfile',
    '  if (!runtimeInstallsNodeModules(dockerfile)) return null;',
    ''],

  ['M32 a count and a digest may describe different trees',
    '    if ((e.count === 0) !== empty) {',
    '    if (false) {'],

  ['M20 workflows are judged by where they sit, not what they do',
    'const hits = workflowDeployCapability(text);',
    'const hits = [];'],

  ['M21 EOF inside a block comment is treated as a clean scan',
    "return { text: out, safe: state === 'code' || state === 'line' };",
    'return { text: out, safe: true };'],

  // M22-M26 cover --manifest, the only entry point that reads the artefact
  // rather than a commit. It had no tests at all, and returned exit 0 for four
  // distinct ways of measuring nothing.
  ['M22 the coverage check is removed, so an empty manifest is agreement',
    'if (isInRuntimeImage(p, targets) && !seen.has(p)) unmeasured.push(p);',
    'if (false) unmeasured.push(p);'],

  ['M23 column order is assumed rather than detected',
    'if (hex(last) && !hex(first)) { sha = last; p = parts.slice(0, -1).join(\' \'); }',
    'if (true) { sha = last; p = parts.slice(0, -1).join(\' \'); }'],

  ['M24 absent files are counted but never classified',
    'if (isHotPatchSignature(r.path, mounts)) hotPatched.push(r.path);',
    'if (false) hotPatched.push(r.path);'],

  // The inversion itself. An allowlist reports what someone thought of; .wasm,
  // .node, .yml, .env and extensionless scripts were all "not on the list" and
  // therefore silently scored as clean absences.
  ['M34 hot-patch detection goes back to an allowlist',
    '  return !INERT_EXT.has(ext);',
    "  return ['.js', '.mjs', '.cjs', '.sh', '.json', '.ts'].includes(ext);"],

  // The inversion above was done correctly and then carried a wrong member
  // across: `.svg` sat in INERT_EXT justified by "images do not execute", and an
  // SVG navigated to directly is a document whose inline <script> runs in this
  // origin. server.js:732 already said so. M34 guards the polarity; this guards
  // the membership, because the polarity can be right while a member is wrong.
  ['M38 the .svg exemption returns to the inert list',
    "  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp',",
    "  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.bmp',"],

  // The live container has FOUR bind mounts and this list named three. The
  // fourth is a bind-mounted FILE under kometa/workit, which is why the property
  // is the whole kometa/ tree and not the one directory someone looked at.
  ['M39 the hot-patch fallback narrows back to the one mount someone saw',
    "  if (/^(kometa|public\\/uploads|data)\\//.test(p)) return false;",
    "  if (/^(kometa\\/logs|public\\/uploads|data)\\//.test(p)) return false;"],

  // Declared #mounted directives are unioned with the fallback so that a partial
  // declaration degrades toward today's behaviour. Dropping the declared half
  // makes the tool blind to any mount the fallback has not been taught.
  ['M40 declared #mounted directives are parsed and then ignored',
    '  for (const m of mounts) {',
    '  for (const m of []) {'],

  ['M25 unreadable manifest rows are silently dropped',
    'if (r) rows.push(r); else untrusted += 1;',
    'if (r) rows.push(r);'],

  ['M26 git C-quoted paths keep their escapes',
    'if (!(p.startsWith(\'"\') && p.endsWith(\'"\'))) return p;',
    'return p;'],

  // M26 switches the whole function off, which is the easy half. The defect this
  // repo ACTUALLY shipped was narrower and survives M26 untouched: the quotes
  // were stripped and the octal escapes were left as literal text, so the key
  // looked like a clean relative path and matched nothing. A wrong key that is
  // still obviously quoted gets noticed; a wrong key that looks right does not --
  // it just quietly fails to match, and `absent` is a free pass.
  //
  // Re-derived, not remembered: this exact defect was reconstructed by hand in a
  // throwaway script while auditing something else, ten minutes after reading the
  // comment in deploy-drift.js that explains it. The fix lives in the artefact;
  // the wrong model lives in whoever writes the next instrument.
  //
  // 92 is the backslash byte, written numerically so this line carries no
  // escaping of its own to be misread.
  ['M41 a C-quoted path is stripped of quotes but its bytes are never decoded',
    '    if (/^[0-7]{3}$/.test(oct)) { bytes.push(parseInt(oct, 8)); i += 3; continue; }',
    '    if (/^[0-7]{3}$/.test(oct)) { bytes.push(92, ...Buffer.from(oct, \'utf8\')); i += 3; continue; }'],

  // A bound the operator only sees when it has already failed cannot be told
  // apart from a bound that never ran -- the distinction this whole file
  // exists to preserve. The principle was already written above the printer;
  // these two keep the printer honouring it.
  ['M35 the per-tree floor goes back to being invisible on a passing run',
    '; ${fl}`);',
    '`);'],

  ['M36 the floor is computed but never carried to the printer',
    'e.floor = treeFl;',
    ''],

  // The duplicate-path guard exists to make ONE unverifiable premise loud: that
  // find's `-type f` and `-type l` are disjoint, which could not be measured on
  // the authoring machine because Windows refused to create a symlink. If that
  // premise fails, every link is emitted twice and both `checked` and
  // `identical` inflate -- the comparison reads as BROADER, not broken. These
  // two mutations are the assertion that the guard is load-bearing rather than
  // decorative: M42 removes the verdict, M43 removes the detection.
  ['M42 a duplicated path no longer makes the manifest untrustworthy',
    "if (duplicates.length) reasons.push('duplicate-row');",
    ''],

  ['M43 duplicate detection runs but never records anything',
    'if (firstSeen.has(r.path)) duplicates.push(r.path);',
    'if (false) duplicates.push(r.path);'],

  // M44-M45 cover the in-image probe. It is the guard on a premise that CANNOT
  // be asserted here -- find(1) in the image is BusyBox, and any measurement
  // taken on the authoring machine would be a true result about a different
  // binary. So these two mutations are the only thing standing between "the
  // premise is re-measured every run" and "the premise is assumed".
  ['probe: a non-ok status is accepted',
    "    if (p.status !== 'ok') {",
    '    if (false) {'],
  // The silent direction. A missing probe reads as a clean manifest, which is
  // exactly how an older generator -- or one that dropped the probe -- would
  // present itself.
  ['probe: a missing probe is no longer required',
    "  const REQUIRED_PROBES = ['type-disjoint'];",
    '  const REQUIRED_PROBES = [];'],

  // --- coverage contradiction (M48) ----------------------------------------
  // Numbered from 48 rather than 41: main landed M41-M43 for the duplicate-row
  // guard while this branch was in flight, and reusing an ID would make two
  // different mutations answer to one name in the log.
  //
  // The circular-coverage hole this guards is not hypothetical: with the final
  // stage reduced to two COPY lines, the real 5.7.5 artefact scored differ 0,
  // unmeasured 0, 278 identical, reasons [] and trustworthy TRUE. Every guard
  // that existed passed on a manifest certified against a two-file image.
  ['M48 the coverage contradiction is computed but never reaches the verdict',
    "if (underclaimed.length) reasons.push('coverage-contradiction');",
    ''],

  // The asymmetry is the mechanism. `identical` is evidence of PRESENCE, so the
  // check must run over rows that MATCHED; scoring differing rows too would
  // report a contradiction from a row that proves nothing about the container.
  // One comparison covers both the differing and the absent case -- an earlier
  // version had a separate `tree.has()` guard and this harness proved it was an
  // EQUIVALENT MUTANT, since tree.get() returns undefined for a missing path and
  // undefined never equals a sha. The redundant line was removed rather than
  // given a test it could not fail.
  ['M49 any manifest row is treated as evidence the file was in the container',
    '    if (tree.get(r.path) !== r.sha) continue;',
    ''],

  // --- source header (M50-M53) ---------------------------------------------
  ['M50 an unstated source stops being a reason',
    "  if (!source) reasons.push('source-unstated');",
    ''],

  // The single-arm design is load-bearing and easy to undo by accident. This
  // reintroduces exactly the legacy allowance that Lesson 173 rejected: it makes
  // the guard pass on the one real artefact, which is the only input anyone
  // would cite as evidence it works.
  ['M51 a legacy allowance is reintroduced for artefacts that predate the header',
    "  if (!source) reasons.push('source-unstated');",
    "  if (!source && !manifestPath.includes('prod-manifest-5.7.5')) reasons.push('source-unstated');"],

  // A declaration nobody checks reads as evidence. This mutation was found by
  // running the control rather than by review -- the first implementation
  // accepted `#source container-fs raw-sha1` over 278 git-blob-equal rows.
  ['M52 the declared construction is never checked against the rows',
    "  if (source && source.construction === 'raw-sha1' && identical > 0) {",
    '  if (false) {'],

  // Accepting an unrecognised value is the same failure as silently ignoring an
  // unknown directive: a claim from a newer generator, carried through unread.
  ['M53 an unrecognised source value is accepted instead of refused',
    "  if (!SOURCE_OBJECTS.has(object)) return { object, construction, ok: false };",
    ''],
];

function runSuite() {
  try {
    execFileSync(process.execPath, [SUITE], { encoding: 'utf8', cwd: ROOT, stdio: 'pipe' });
    return { failed: 0 };
  } catch (e) {
    // Cancellation is not a mutation result. Checked before the output is
    // parsed, because a killed child produces no "N passed, M failed" line and
    // would otherwise be scored as failed: -1, i.e. "suite crashed".
    const cancelled = cancellationFrom(e);
    if (cancelled) abortCancelled(`the graded suite was terminated by ${cancelled}`);
    const out = (e.stdout || '') + (e.stderr || '');
    const m = out.match(/(\d+) passed, (\d+) failed/);
    return { failed: m ? Number(m[2]) : -1, raw: out.slice(-300) };
  }
}

let caught = 0;
let applied = 0;

console.log('\ndeploy-drift mutation harness\n' + '\u2500'.repeat(52));

try {
  const base = runSuite();
  console.log(`  baseline (unmutated): ${base.failed} failed`);
  if (base.failed !== 0) {
    // A broken baseline makes every "CAUGHT" below meaningless -- the suite
    // would be red regardless of the mutation.
    console.log('\nBASELINE IS NOT GREEN -- no mutation result below would mean anything.');
    process.exit(2);
  }

  for (const [label, from, to] of MUTATIONS) {
    const occurrences = matchable.split(from).length - 1;
    if (occurrences !== 1) {
      // A mutation that never applied is not a passed mutation. Reported as an
      // error, never counted as caught.
      console.log(`  \u2717 ANCHOR  ${label}  -- occurs ${occurrences}x, mutation never applied`);
      continue;
    }
    applied += 1;
    writeMutation(TARGET, matchable.replace(from, to), { restoreTo: original });
    const r = runSuite();
    if (r.failed > 0) {
      caught += 1;
      console.log(`  \u2713 CAUGHT  ${label}  (${r.failed} failed)`);
    } else if (r.failed === 0) {
      console.log(`  \u2717 MISSED  ${label}  -- suite stayed green`);
    } else {
      console.log(`  \u2717 ERROR   ${label}  -- suite crashed: ${r.raw}`);
    }
    restoreFile(TARGET, original);
  }
} finally {
  // Unconditional. An earlier harness in this repo was aborted by a stray
  // stderr write and left the target mutated on disk. Routed through
  // restoreOriginal so the normal path performs exactly one restoring write
  // and the process-exit backstop above then finds nothing left to do.
  restoreOriginal();
}

const clean = fs.readFileSync(TARGET, 'utf8') === original;
console.log(`\n  reverted cleanly : ${clean}`);
console.log(`  restoring writes : ${restoreWrites} (the exit backstop must not add another)`);
console.log(`  ${caught}/${applied} applied mutations caught (${MUTATIONS.length} defined)\n`);
process.exit(clean && caught === applied && applied === MUTATIONS.length ? 0 : 1);
