#!/usr/bin/env node
'use strict';

// Mutation coverage for the FRONT-DOOR CHECK IN THE DEPLOY SCRIPT.
//
// Why this file exists as its own suite rather than as more entries in
// deploy-drift-rule.mutations.js: that file mutates pure functions, where
// neutering the function and deleting its call site are the same observable
// event -- the function's only job is to return a value the caller branches on.
// The distinction only bites when the caller does WORK between producing a value
// and handing it over, and `scripts/deploy-snfx-5.0.sh` is where that happens.
//
// It happened. The front-door check shipped with a correct classifier and a
// caller that appended to curl's own output (`|| echo 000` after
// `-w '%{http_code}'` yields "000000" on a DNS failure). Five tests drove the
// classifier from fixtures and all five passed, because none of them ran the
// caller. M-e below is that exact bug, kept alive so it cannot come back
// quietly, and it is the one mutation here that leaves every function in the
// script perfectly correct.
//
// CANNOT RUN IN PARALLEL WITH ANYTHING ELSE AGAINST THIS TREE. It mutates a
// tracked file in the shared worktree, so a concurrent reader sees a file that
// differs from HEAD. The intermediate state is actively misleading: between
// mutants the target is an LF-normalised copy of the original (see `matchable`
// below), so a concurrent reader can observe a DIFFERING file with no mutation
// active at all. That looks like corruption and is not. Run it alone.
//
// BUDGET: slow, and dominated by machine load rather than by anything
// intrinsic. Observed completed runs of THIS suite: 5519s and 6643s, both
// while sharing four cores with other node processes. Prefer no timeout at
// all for a manual run; if a runner insists on one, make it absurdly
// generous (>=10800s) and treat it as a CEILING, not a tuned p95 -- there is
// no corpus behind it. See the head of deploy-drift-rule.mutations.js for
// why erring high matters, and for the worked example of a ceiling proposed
// from measurements that the very next run exceeded. Too low a ceiling kills
// the run, and a killed run is CANNOT TELL, never a failure.
// This comment binds nothing, because no runner reads it.
//
// Run: npm run test:deploy-script-mutations

const fs = require('fs');
const path = require('path');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TARGET = path.join(ROOT, 'scripts', 'deploy-snfx-5.0.sh');
const SUITE = path.join(ROOT, 'tests', 'deploy-rollback-scripts.js');

// The checks these mutations must disturb live inside `if (bash.status === 0)`.
// Without bash the suite skips them, every mutation reports MISSED, and the
// harness would read as a catastrophic regression when in fact it measured
// nothing. Refuse to report rather than report a number that means nothing.
const bashProbe = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' });
if (bashProbe.status !== 0) {
  console.log('\ndeploy-script mutations: SKIPPED -- bash unavailable\n');
  console.log('  Every mutation below targets a check that only runs when bash');
  console.log('  is present. Reporting 0/N here would be a measurement of this');
  console.log('  machine, not of the suite. Re-run where bash exists (CI does).\n');
  process.exit(0);
}

// --- REFUSE TO START IF THE TARGET IS ALREADY DIRTY ------------------------
// Runs BEFORE `original` is read and before any restore handler is registered,
// so nothing can write to the target on this path.
//
// THE MEASURED FAILURE IT CLOSES. If an earlier run was killed between mutate
// and restore, its mutant is still on disk. This harness would read that mutant
// as `original`, restore to it faithfully, report a clean revert and exit 0 --
// adopting the corruption as the baseline and certifying it. Narrowly: this
// only bites when the graded suite CANNOT see the leftover, because a visible
// one already fails the baseline check. A benign edit, a surviving mutant, or
// damage elsewhere are the cases that get through. See the head of
// deploy-drift-rule.mutations.js for the measurement, and for the note on
// which half of it was measured and which half is read from the code.
//
// This file had a second, worse route into the same state: until recently it
// had no try/finally at all, so an ordinary throw left a mutant behind without
// any signal being involved.
//
// EXIT 3 IS DISTINCT ON PURPOSE. 1 means mutants survived, 130 means the run
// was cancelled, and 3 means the run never started. A refusal must not be
// readable as a measurement.
//
// TWO LIMITS, same as the sibling harness and stated here so this check is not
// mistaken for a general one. It is scoped to THIS target, so damage to any
// other file -- including scripts/deploy-drift.js -- is invisible to it. And
// being git-based it is blind by construction to gitignored paths, so
// node_modules damage produces no porcelain output and cannot be seen here.
const REFUSED_DIRTY_EXIT = 3;
refuseIfTargetDirty(TARGET);

function refuseIfTargetDirty(target) {
  const rel = path.relative(ROOT, target).replace(/\\/g, '/');
  // `git status --porcelain` rather than `git diff --quiet`: it also reports a
  // STAGED mutation and an untracked file, which a worktree diff calls clean.
  const probe = spawnSync('git', ['status', '--porcelain', '--', rel], {
    cwd: ROOT,
    encoding: 'utf8',
  });

  // Cannot verify is treated as refusal, not as permission.
  if (probe.error || probe.status !== 0) {
    const why = probe.error ? probe.error.message : `git exited ${probe.status}`;
    console.error('\ndeploy-script mutations: REFUSING TO START\n');
    console.error(`  Could not verify that ${rel} is clean: ${why}`);
    console.error('  The baseline is read from disk, so an unverified baseline');
    console.error('  cannot be trusted. Nothing was written.\n');
    process.exit(REFUSED_DIRTY_EXIT);
  }

  if (probe.stdout.trim() !== '') {
    console.error('\ndeploy-script mutations: REFUSING TO START\n');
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
// This repo is checked out with core.autocrlf=true, so anchors written with \n
// match zero times against the on-disk bytes and the mutation silently never
// applies. Match a normalised copy; restore from `original` either way, so the
// file goes back byte-for-byte regardless of which form matched.
const matchable = original.replace(/\r\n/g, '\n');
const isCRLF = matchable !== original;

// --- RESTORATION MUST SURVIVE A KILL, AND HERE ALSO A PLAIN THROW ----------
//
// This harness started from a WORSE position than its sibling, which is worth
// stating plainly rather than tidying away. deploy-drift-rule.mutations.js at
// least wrapped its loop in `try/finally`, so a throw restored the target.
// This file had no `try/finally` at all: its only restore was the inline write
// at the end of each iteration, so an ordinary exception between the mutating
// write and that line left the mutant on disk. No signal was required. Both
// failures are closed below -- the `finally` this file never had, and the
// signal handling neither file had.
//
// MEASURED, not theorised. Before this guard existed, a real console Ctrl+C
// mid-run (child exit 0xC000013A, STATUS_CONTROL_C_EXIT) left
// `M scripts/deploy-snfx-5.0.sh` behind, holding a live mutant.
//
// THE EXIT CODE IS PRESERVED ON PURPOSE. Swallowing a signal and exiting 0
// would turn a cancelled run into a false PASS -- strictly worse than a dirty
// file, which `git status` at least shows you.
//
// SCOPE: this protects the file, not the machine. A hard kill
// (TerminateProcess on Windows, SIGKILL on POSIX) cannot be intercepted by any
// handler and still leaves a mutant. `git status` remains the backstop.
//
// AND A MEASURED LIMIT ON THE HANDLERS. This harness is straight-line
// synchronous code built on spawnSync, so it never yields to the event loop,
// and Node can only invoke a JS signal handler when the loop turns. Probed on
// Windows: a real console Ctrl+C during a blocking child killed the CHILD with
// status 3221225786 (0xC000013A, STATUS_CONTROL_C_EXIT) while this parent's
// SIGINT handler never ran. The handlers below are real but they are not the
// mechanism that covers cancellation here; the child-death check in run() is.
const STATUS_CONTROL_C_EXIT = 3221225786; // 0xC000013A
const SIGNAL_EXIT = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143, SIGBREAK: 149 };
let restoreDone = false;
let restoreWrites = 0;
function restoreOriginal() {
  // Idempotent: a second signal, or the exit backstop firing after a signal
  // handler already restored, must not open another write window on the target.
  if (restoreDone) return;
  restoreDone = true;
  // Retried and read back before it is believed. A bare writeFileSync here can
  // throw `UNKNOWN errno -4094` on a OneDrive-synced Windows checkout, and the
  // old catch logged the failure while the run still exited clean. Failure now
  // exits non-zero -- via process.exitCode, because this also runs from the
  // 'exit' backstop where process.exit() is not safe to call again.
  const result = restoreFile(TARGET, original, { exit: (code) => { process.exitCode = code; } });
  restoreWrites += result.attempts;
}

// Synchronous backstop. On the normal path this is a no-op, because the
// `finally` around the mutation loop has already set the flag.
process.on('exit', restoreOriginal);

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => {
    restoreOriginal();
    process.removeAllListeners(sig);
    try { process.kill(process.pid, sig); } catch (_) { /* fall through */ }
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

// A run that was CANCELLED measured nothing, and must never be scored. See the
// note above for why this, and not the signal handlers, is what covers Ctrl+C.
// Without it a killed child yields passed=-1/failed=-1, which compares as
// `r.failed > base.failed` being false and is therefore recorded as MISSED --
// a cancelled run would accuse the graded suite of missing every remaining
// mutant. Scoring a cancellation is worse than not scoring at all.
function cancellationFrom(r) {
  if (!r) return null;
  if (r.signal) return `signal ${r.signal}`;
  if (r.status === STATUS_CONTROL_C_EXIT) return 'console Ctrl+C (0xC000013A)';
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
  // --- the classifier ---
  ['M-a  the not-a-status guard is removed',
    '    [1-5][0-9][0-9]) ;;\n    *) echo NOT_MEASURED; return ;;',
    '    [1-5][0-9][0-9]) ;;\n    *) ;;'],

  ['M-b  the DSM discriminator no longer matches the page',
    "if grep -q 'prefer_https' \"$2\" 2>/dev/null; then echo DSM; return; fi",
    "if grep -q 'zzz_never_present' \"$2\" 2>/dev/null; then echo DSM; return; fi"],

  ['M-c  301 stops counting as a redirect',
    '    301|308) echo REDIRECT ;;',
    '    308) echo REDIRECT ;;'],

  ['M-d  everything is classified as DSM',
    "if grep -q 'prefer_https' \"$2\" 2>/dev/null; then echo DSM; return; fi",
    'echo DSM; return'],

  // --- the caller: every function above stays correct under these ---
  ['M-e  the caller appends to curl\'s own status (the bug that shipped)',
    '"http://${FRONT_HOST}/" 2>/dev/null || true)"',
    '"http://${FRONT_HOST}/" 2>/dev/null || echo 000)"'],

  ['M-f  the caller starves the classifier of the response body',
    'case "$(front_door_verdict "$FRONT_CODE" "$FRONT_BODY")" in',
    'case "$(front_door_verdict "$FRONT_CODE" /dev/null)" in'],

  // --- Compose sidecar discovery and health -------------------------------
  //
  // `head -n 1` was the original tempting fix for generated container names.
  // It converts an ambiguous result into a plausible ID and is therefore the
  // exact success-shaped null this resolver must reject.
  ['M-fa sidecar discovery accepts any non-zero number of containers',
    '    1) COMPOSE_CONTAINER_ID="$ids" ;;',
    '    [1-9]*) COMPOSE_CONTAINER_ID="$(printf \'%s\\n\' "$ids" | head -n 1)" ;;'],

  // A health response has to be interpreted, not merely present. `unhealthy`
  // is a non-empty, successful docker-inspect result and was the missing
  // negative control in the old string-presence checks.
  ['M-fb every reported worker health state is accepted',
    '    if [ "$status" = "healthy" ]; then',
    '    if [ -n "$status" ]; then'],

  // --- retention: the only code here whose success case is `rm` -------------
  //
  // Every mutation above makes the script report something wrong. These make it
  // DELETE something, so the bar for believing the checks is higher: each one
  // below is a plausible edit that leaves the function readable, leaves
  // `bash -n` happy, and quietly widens what gets removed.
  ['M-g  retention no longer verifies the newest backup before deleting',
    'if ! gzip -t "$newest" 2>/dev/null; then',
    'if false; then'],

  ['M-h  the floor under the keep count is lowered to nothing',
    'if [ "$keep" -lt 3 ]; then',
    'if [ "$keep" -lt 0 ]; then'],

  ['M-i  retention deletes the whole list instead of the tail past keep',
    '| tail -n +"$((keep + 1))")"',
    '| tail -n +1)"'],

  ['M-j  retention orders by name instead of mtime',
    'sort -k1,1nr -k2,2r',
    'sort -k2,2'],

  ['M-k  the database dumps are never pruned',
    "prune_all_backups '.sql.gz' \"$KEEP_BACKUPS\"",
    ':'],

  // The defect a peer proved, pinned so it cannot return. `[ "$keep" -lt 3 ]`
  // on a non-numeric value returns non-zero, so the `if` is FALSE and control
  // falls through the floor into the pruning path -- and `$(( + 1))` for a
  // whitespace value is valid arithmetic evaluating to 1, so the tail is the
  // whole list. Measured: a bare space took 8 backups to 0 under an `ok:` line.
  ['M-l  the type guard is removed, leaving only the magnitude floor',
    "    ''|*[!0-9]*)",
    "    '__never__')"],

  // The post-condition. Reporting the keep count instead of the survivor count
  // is what let total destruction print as success -- the number that says what
  // happened has to be read back from the directory it happened to.
  ['M-m  the survivor recount is replaced by the intended count',
    'left="$(owned_backups "$BACKUP_DIR" "$prefix" "$stamp" "$suffix" | wc -l | tr -d \' \')"',
    'left="$keep"'],

  // Two readers of one variable must agree about its value. Without base-10
  // normalisation `[ ]` parses decimal and `$(( ))` parses a leading zero as
  // octal -- and `08`/`09` are not valid octal at all, so retention silently
  // stops running while still printing `ok`.
  ['M-n  the leading-zero normalisation is removed',
    'keep=$((10#$keep))',
    ':'],

  // A character guard plus base normalisation still does not bound magnitude.
  // `$(( ))` is 64-bit and wraps silently: 2^64+3 arrives as 3 and prunes with
  // it, under an `ok:` line whose every number is true.
  ['M-o  the magnitude bound on the keep count is removed',
    'if [ "${#sig}" -gt 9 ]; then',
    'if [ "${#sig}" -gt 99 ]; then'],

  // Leading zeros must be stripped before the width is measured, or the
  // magnitude bound contradicts the base-10 fix one line below it.
  ['M-p  the leading-zero strip before the width check is removed',
    'while [ "${#sig}" -gt 1 ] && [ "${sig#0}" != "$sig" ]; do sig="${sig#0}"; done',
    ':'],

  // `ls -1t` is not a total order: on equal mtimes GNU ls falls back to name
  // ascending, which for timestamp-bearing backup names treats the OLDEST as
  // newest and deletes the newest three.
  ['M-q  the total ordering reverts to ls -1t',
    'done | sort -k1,1nr -k2,2r | cut -f2-',
    "done | sort -k1,1nr -k2,2 | cut -f2-"],

  // The destructive set has to equal the creating set. An unscoped glob puts
  // every label family in the directory into one retention population, and
  // since retention keeps the newest, the hand-made checkpoints are what it
  // deletes. Two arms, because the prune and the recount must be scoped
  // together -- a report on a population the prune never touched is the first
  // defect in this function all over again.
  //
  // M-r now bites at the SHARED composition, so it de-scopes the prune, the
  // recount and the shape oracle in one edit. That is a stronger mutation than
  // the one it replaces, and it is the point of the helper: there is no longer
  // a way to de-scope only one of the three.
  ['M-r  the shared glob composition loses its label scoping',
    'for f in "$dir"/"$label"$shape"$suffix"; do',
    'for f in "$dir"/*"$suffix"; do'],

  ['M-s  the survivor recount is scoped differently from the prune',
    'left="$(owned_backups "$BACKUP_DIR" "$prefix" "$stamp" "$suffix" | wc -l | tr -d \' \')"',
    'left="$(owned_backups "$BACKUP_DIR" "$prefix" \'*\' "$suffix" | wc -l | tr -d \' \')"'],

  // A prefix partitions a directory only when no label is a prefix of another,
  // and `pre-` is a prefix of `pre-4.23.0-`. The stamp is what makes the
  // partition real; without it a `--backup-only pre` run prunes other labels'
  // deliberate checkpoints.
  ['M-u  the name-shape bound is removed, leaving only the label prefix',
    "local stamp='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]'",
    "local stamp='*'"],

  // The shape filter's only production oracle. A peer measured that on the live
  // directory every real archive already carries the stamp, so the REJECTING
  // branch is never taken by a real file: the filter is a no-op on production
  // data and both its failure directions are symptomless. The divergence report
  // is what gives it an oracle at all, so these two arms are the difference
  // between an instrument and a decoration.
  ['M-v  the shape divergence is computed but never reported',
    'if [ "${loose:-0}" -ne "${count:-0}" ]; then',
    'if false; then'],

  // The subtler one, and the reason the arm above is not sufficient. Comparing
  // the shaped set against itself always agrees, so the report survives, stays
  // silent forever, and looks exactly like a directory with nothing to report.
  // A guard that cannot disagree is not a guard.
  //
  // ANCHORED ON THE ARGUMENT LIST, NOT THE ASSIGNMENT. This anchor rotted once
  // already: it named the whole `loose="$(owned_backups ... | wc -l ...)"` line,
  // and the DRY_RUN rewrite split that assignment across `loose="$(`, a brace
  // group and a pipeline. The string stopped existing, the mutation stopped
  // applying, and the summary went on reporting a perfect ratio because it was
  // computed over APPLIED mutations. Undetected across four merges, because
  // this suite is not in `npm test` and CI therefore never ran it.
  //
  // `'*'` appears exactly once in the script and is the entire substance of the
  // mutation, so anchoring on the call's arguments survives any reformatting of
  // the assignment around it.
  ['M-w  the loose count is taken with the stamp, so it can never diverge',
    'owned_backups "$BACKUP_DIR" "$prefix" \'*\' "$suffix"',
    'owned_backups "$BACKUP_DIR" "$prefix" "$stamp" "$suffix"'],

  // The trailing hyphen makes the prefix a token boundary. Without it
  // `snfx-5.0*` matches `snfx-5.0.8-...`, and both labels exist in the live
  // backup directory -- so the shorter family would prune the longer one.
  // This lives in the DEFAULT for $3, which is the argument production omits:
  // both call sites at :472/:473 pass two arguments. Until an arm called the
  // function the way production calls it, this mutation was unobservable --
  // every arm supplied a third argument and so never took the default at all.
  ['M-t  the label prefix loses its trailing token boundary',
    'local prefix="${3-${LABEL}-}"',
    'local prefix="${3-${LABEL}}"'],

  // Label changes used to orphan every prior series because production passed
  // only the current LABEL into the otherwise-correct family pruner. Discovery
  // must come from the directory's exact script-shaped names, not from a
  // maintained list or the label of the invocation happening today.
  ['M-aa  historical timestamp families are replaced by the current label',
    'backup_families "$BACKUP_DIR" "$suffix"',
    'printf \'%s-\\n\' "$LABEL"'],

  // --- the wake-word graphs: presence AND identity -------------------------
  //
  // These guard a deploy that is silent when it goes wrong. PR #184 retired the
  // detector by SETTING rather than deleting, so `wake-word-model` is still a
  // selectable voiceTriggerMode; a payload without the graphs leaves that option
  // visible and broken, and it fails only for whoever chooses it. Nothing
  // asserted this until 5.24.2 -- the models were mentioned in three comments
  // and reached the host by a manual copy made in May.
  //
  // THE MUTANT THAT SURVIVED. Before this commit the deploy script had no
  // wake-word assertion at all, and tests/deploy-rollback-scripts.js passed
  // 177/0. "No guard" is therefore a mutant that provably survived the suite as
  // it stood, which is the whole reason these arms exist.

  // The floor. Without it the member list is empty, the `while` body never runs,
  // nothing mismatches, and the deploy prints a confident ok having compared
  // nothing -- on exactly the payload that ':(exclude)public/models' produces,
  // which is what readme.txt documented until this commit.
  ['M-x  the payload-shape branch is removed, so an empty set passes vacuously',
    'if [ "$WW_COUNT" -eq 0 ]; then',
    'if false; then'],

  // Identity reduced to presence. This is the arm that matters most: all four
  // names survive a truncated frost.onnx.data, so the mutant is invisible to
  // any check that asks whether the files are there.
  ['M-y  the digest comparison is neutered, leaving a presence-only check',
    'if [ "$want" != "$got" ]; then',
    'if false; then'],

  // A green line that does not say what it measured cannot be told apart from
  // one that measured nothing. Same defect as the retention survivor recount.
  ['M-z  the ok line stops reporting how many files were compared',
    'ok "wake-word models byte-identical to the payload (${WW_VERIFIED} files, sha256)"',
    'ok "wake-word models verified"'],

  // --- the backup exclude audit --------------------------------------------

  // The list is the single composition the tar flags and the audit both read.
  // Dropping a member silently widens the archive AND blinds the audit to the
  // same tree, which is why it is one list rather than two.
  ['M-aa the excluded-tree list quietly loses public/audio',
    'BACKUP_EXCLUDED_TREES=(.deploy-backup public/models public/audio public/models-alternative node_modules)',
    'BACKUP_EXCLUDED_TREES=(.deploy-backup public/models public/models-alternative node_modules)'],

  ['M-ab the tar excludes are hand-written again, free to drift from the audit',
    'for t in "${BACKUP_EXCLUDED_TREES[@]}"; do TAR_EXCLUDES+=(--exclude="./$t"); done',
    'TAR_EXCLUDES=(--exclude="./.deploy-backup" --exclude="./public/models")'],

  // "No stowaways" must mean "looked and found none". A faked entry count makes
  // an unreadable archive report clean, which is the vacuous pass that let
  // `#excluded data 0` past the drift comparator.
  ['M-ac the audit fakes its entry count, so an unread archive reads as clean',
    "entries=\"$(printf '%s' \"$listing\" | grep -c . || true)\"",
    'entries=1'],

  // --- the disk floor -------------------------------------------------------
  // The floor asserts a property of the FILESYSTEM. These four arms exist
  // because the previous version of this guard asserted a property of the
  // PAYLOAD instead, which both missed a real failure and aborted a healthy
  // deploy. M-ae is the arm that pins the surface down: it changes nothing but
  // which of the two counts is consulted.

  ['M-ad the disk floor is removed, so a box with no models deploys green',
    'if [ "$WW_REAL_COUNT" -eq 0 ]; then',
    'if false; then'],

  ['M-ae the floor reads the payload instead of the disk (the original flaw)',
    'if [ "$WW_REAL_COUNT" -eq 0 ]; then',
    'if [ "$WW_COUNT" -eq 0 ]; then'],

  ['M-af the floor is downgraded to a warning',
    '  die "there are NO wake-word graphs on disk after extraction.',
    '  warn "there are NO wake-word graphs on disk after extraction.'],

  // "Could not look" collapsed into "looked and found nothing". Note this one
  // still EXITS 1 -- it is caught by the message, not the status, which is why
  // the blindfind check asserts both.
  ['M-ag an unreadable listing is swallowed into a clean zero',
    'if ! WW_DISK="$(find "$WW_DIR" -maxdepth 1 -type f -print 2>/dev/null)"; then',
    'if ! WW_DISK="$(find "$WW_DIR" -maxdepth 1 -type f -print 2>/dev/null || true)"; then'],

  // --- the floor counts GRAPHS, not names ----------------------------------
  // `-type f` was the floor's measurement for two releases, and it is satisfied
  // by four zero-byte files. In the row where the payload carries no wake-word
  // members the identity loop is vacuous, so the floor is the only guard left
  // standing and it printed a green presence line over an unloadable model.
  // These arms separate the three things that have to hold: the measurement,
  // the verdict, and the message that tells the two disk states apart.

  ['M-ah the floor counts names again, so four zero-byte stubs satisfy it',
    'if ! WW_REAL="$(find "$WW_DIR" -maxdepth 1 -type f -size +0c -print 2>/dev/null)"; then',
    'if ! WW_REAL="$(find "$WW_DIR" -maxdepth 1 -type f -print 2>/dev/null)"; then'],

  ['M-ai the all-stubs case is downgraded to a warning',
    '  die "every wake-word file on disk is ZERO BYTES after extraction.',
    '  warn "every wake-word file on disk is ZERO BYTES after extraction.'],

  // Not a cosmetic arm. An operator told "there are NO wake-word graphs" who
  // then runs `ls` and sees four files concludes the guard is broken, and a
  // guard believed to be broken is a guard about to be commented out.
  ['M-aj the stub message is replaced by the empty-directory message',
    '  die "every wake-word file on disk is ZERO BYTES after extraction.',
    '  die "there are NO wake-word graphs on disk after extraction.'],

  ['M-ak the partial-stub warning is removed, so a dead sidecar ships silently',
    'if [ "$WW_REAL_COUNT" -gt 0 ] && [ -n "$WW_STUBS" ]; then',
    'if false; then'],

  // The same defect as M-z and as the retention survivor recount: a green line
  // that reports a different quantity from the one the guard measured.
  ['M-al the presence line reports the name count it no longer floors on',
    'ok "wake-word graphs present on disk (${WW_REAL_COUNT} non-empty files)"',
    'ok "wake-word graphs present on disk (${WW_DISK_COUNT} files)"'],

  // M-ah removes the bound. This one TIGHTENS it, which is the direction that
  // looks like an improvement in review: `+1c` reads as "and not trivially
  // small". It reclassifies a 1-byte file as absent, so a box whose models are
  // merely small is refused as one whose models are missing -- the false abort
  // #194 removed, arriving from the other side.
  //
  // Only `onebyte` can catch it. Every other scenario puts hundreds of bytes on
  // disk and passes this mutant happily, which is exactly why the scenario had
  // to be added rather than the coverage assumed from M-ah.
  //
  // Note this is NOT a byte-vs-block assertion: `-size +0` and `-size +0c` both
  // match a 1-byte file, because find rounds a partial block up. The bound
  // being moved here is 0 to 1, not `c` to blocks.
  ['M-am the floor is tightened to +1c, so a small graph reads as a missing one',
    'if ! WW_REAL="$(find "$WW_DIR" -maxdepth 1 -type f -size +0c -print 2>/dev/null)"; then',
    'if ! WW_REAL="$(find "$WW_DIR" -maxdepth 1 -type f -size +1c -print 2>/dev/null)"; then'],
];

function run() {
  const r = spawnSync(process.execPath, [SUITE], { cwd: ROOT, encoding: 'utf8' });
  // Cancellation is checked before the output is parsed: a killed child emits
  // no "passed N failed M" line, so every later judgement would be made on
  // sentinel -1 values that happen to compare as a clean MISSED.
  const cancelled = cancellationFrom(r);
  if (cancelled) abortCancelled(`the graded suite was terminated by ${cancelled}`);
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const m = out.match(/passed (\d+)\s+failed (\d+)/);
  return {
    passed: m ? Number(m[1]) : -1,
    failed: m ? Number(m[2]) : -1,
    skipped: /SKIPPED/.test(out),
    // Split on the ' -- ' separator rather than excluding '-' from the name:
    // a hyphen inside a check's name truncated the capture and hid a second
    // failing check behind the first.
    names: [...out.matchAll(/\u2717 (.+)/g)].map((x) => x[1].split(' -- ')[0].trim()),
  };
}

const base = run();
console.log('\ndeploy-script mutations: front door and backup retention\n');
console.log(`  line endings on disk           ${isCRLF ? 'CRLF (anchors normalised)' : 'LF'}`);
console.log(`  baseline                       passed=${base.passed} failed=${base.failed}`);

// A baseline that is already red makes every "CAUGHT" below meaningless: the
// harness cannot tell a mutation's failure from the one that was already there.
if (base.failed !== 0 || base.passed <= 0) {
  console.log('\n  \u2717 baseline is not clean -- refusing to report mutation results\n');
  process.exit(1);
}
if (base.skipped) {
  console.log('\n  \u2717 baseline SKIPPED checks -- the targets did not run\n');
  process.exit(1);
}
console.log('');

let applied = 0;
let caught = 0;

try {
  for (const [label, from, to] of MUTATIONS) {
    const occurrences = matchable.split(from).length - 1;
    if (occurrences !== 1) {
      // A mutation that never applied is not a passed mutation. It is an anchor
      // that has rotted away from the code it claims to be an assertion about --
      // reported as an error, never counted as caught.
      console.log(`  \u2717 ANCHOR  ${label}`);
      console.log(`              occurs ${occurrences}x, mutation never applied`);
      continue;
    }
    applied += 1;

    writeMutation(TARGET, matchable.replace(from, to), { restoreTo: original });
    const syntax = spawnSync('bash', ['-n', TARGET], { encoding: 'utf8' });
    const syntaxCancelled = cancellationFrom(syntax);
    if (syntaxCancelled) abortCancelled(`the bash syntax check was terminated by ${syntaxCancelled}`);
    const r = run();
    restoreFile(TARGET, original);

    // A mutation that breaks the shell grammar would turn the suite red for a
    // reason unrelated to the check being tested, and would be credited anyway.
    if (syntax.status !== 0) {
      console.log(`  \u2717 SYNTAX  ${label}  -- mutant does not parse, verdict discarded`);
      continue;
    }
    if (r.failed > base.failed) {
      caught += 1;
      console.log(`  \u2713 CAUGHT  ${label}  (${r.failed} failed)`);
      console.log(`              by: ${r.names.join(' | ')}`);
    } else {
      console.log(`  \u2717 MISSED  ${label}  -- suite stayed green against a broken script`);
    }
  }
} finally {
  // The `finally` this file never had. Until now the only restore was the
  // inline write inside the loop, so any throw between the mutating write and
  // that line left the mutant on disk -- no signal needed.
  restoreOriginal();
}

const restored = fs.readFileSync(TARGET, 'utf8') === original;
const after = run();
console.log('');
console.log(`  restored byte-identical        ${restored}`);
console.log(`  restoring writes               ${restoreWrites} (the exit backstop must not add another)`);
console.log(`  after restore                  passed=${after.passed} failed=${after.failed}`);
// Denominator is DEFINED, not APPLIED. Computed over applied, this line read
// `22/22 applied mutations caught (23 defined)` while an anchor had rotted --
// a perfect ratio, with the real number in a parenthetical nobody diffs. The
// exit code below was correct throughout and nobody read it, because the
// sentence above it said the score was perfect. A summary must be able to fall.
const rotted = MUTATIONS.length - applied;
console.log(`\n  ${caught}/${MUTATIONS.length} defined mutations caught`
  + (rotted ? ` -- ${rotted} ANCHOR${rotted > 1 ? 'S' : ''} ROTTED, never applied` : '')
  + '\n');

process.exit(
  restored && after.failed === 0 && caught === applied && applied === MUTATIONS.length ? 0 : 1,
);
