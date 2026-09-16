// tests/release-tag-ancestry.js
//
// THE INVARIANT
// -------------
//   1. the newest v* tag is an ANCESTOR of main, and
//   2. main's package.json version EQUALS the newest v* tag.
//
// Both halves, or neither is worth much. tests/release-version-monotonic.js
// already asserts that package.json is not BEHIND the newest tag, and that is a
// strictly weaker statement: it is satisfied by a package.json that has run
// AHEAD of every tag, and it says nothing whatsoever about where the tag
// points. The 2026-09-14 outage violated both of the things it does not check.
//
// WHAT HAPPENED (2026-09-14, live outage, repaired the same session)
// ------------------------------------------------------------------
// #166 (docs) and #123 (image weight) were merged in quick succession. The
// release run for #166 built commit b5351c66 "chore(release): 5.13.2" on top of
// 20a9d9a, with package.json at 5.13.2, and PUSHED THE TAG v5.13.2 -- but its
// release commit never reached main, because #123 (87c0c611) won the race for
// the branch ref.
//
// `git push --follow-tags` updates refs independently. The branch update was
// rejected non-fast-forward; the tag update had already succeeded. So the
// newest tag was NOT an ancestor of main, while main's package.json sat at
// 5.13.1. That is the "package.json behind newest tag" class: every subsequent
// release dies on `fatal: tag already exists`, and every PR reds on
// release-version-monotonic, until a human deletes the orphaned tag.
//
// The repair at the time: confirm no GitHub Release object existed for v5.13.2
// (so nothing downstream had consumed it), delete the orphaned tag, record the
// abandoned SHA b5351c66 for recoverability, verify the invariant restored, and
// re-run the failed workflow, which cut v5.13.2 properly from b3cffa90.
//
// .github/workflows/release.yml is now hardened against recreating it -- it
// re-reads origin/main immediately before pushing and pushes --atomic, and
// tests/release-workflow-guard.js pins both. This file is the other end of that
// pair: the workflow guard asserts the MECHANISM is in place, and this asserts
// the RESULTING STATE is actually true. A mechanism can be correct and the
// repository still be corrupt from before it existed, or from a manual tag.
//
// THE SIBLING BEHAVIOUR THIS MUST NOT BREAK
// -----------------------------------------
// A change that cuts NO release is correct and common, and from a run list it
// is indistinguishable from a release that failed -- both show a green workflow
// and no new tag. This invariant is deliberately insensitive to that: when no
// release is cut, main's tip carries the same version as the newest tag and
// that tag is still an ancestor, so the invariant holds unchanged. Nothing here
// requires a tag to be NEW, only that whatever the newest one is, main agrees
// with it. Turning a legitimate no-op into a failure would be a worse defect
// than the one being fixed, so there is a MUST-PASS control for it below.
//
// VACUITY
// -------
// Every signal here is a comparison against the tag list and against a ref.
// An empty tag list, an unresolvable main, or an unreadable package.json are
// all INSTRUMENT failures that would otherwise produce the same green as a
// healthy repository -- which is precisely the shape of defect this file
// exists to catch. They are therefore failures, never skips. ci.yml carries
// fetch-depth: 0, which makes the history and tags available; this asserts it
// rather than trusting it.
//
// Run: node tests/release-tag-ancestry.js
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

function git(args) {
  const run = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (run.error) return { ok: false, status: -1, stdout: '', stderr: run.error.message };
  return { ok: run.status === 0, status: run.status, stdout: run.stdout || '', stderr: run.stderr || '' };
}

// ---------------------------------------------------------------------------
// The rule, as a pure function. Takes the three facts and returns a verdict,
// so the invariant can be exercised against states this repository does not
// have -- including the exact 2026-09-14 corruption, which cannot be recreated
// here and must still be proven to be rejected.
// ---------------------------------------------------------------------------

function parseSemver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v == null ? '' : v).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmpSemver(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

function newestTag(tags) {
  const parsed = (Array.isArray(tags) ? tags : []).map(parseSemver).filter(Boolean);
  if (parsed.length === 0) return null;
  return parsed.reduce((a, b) => (cmpSemver(a, b) >= 0 ? a : b));
}

// facts = { tags: string[], mainVersion: string, isAncestor: boolean }
function ancestryVerdict(facts) {
  if (!facts || typeof facts !== 'object') return { ok: false, why: 'no facts' };

  // Instrument floors first. Each of these would otherwise be reported as a
  // healthy repository, which is the failure mode this whole file is about.
  if (!Array.isArray(facts.tags) || facts.tags.length === 0) {
    return { ok: false, why: 'no v* tags -- a shallow checkout cannot measure this' };
  }
  const newest = newestTag(facts.tags);
  if (!newest) return { ok: false, why: 'no tag in the list parsed as semver' };
  const declared = parseSemver(facts.mainVersion);
  if (!declared) return { ok: false, why: `main package.json version is not semver: ${JSON.stringify(facts.mainVersion)}` };
  if (typeof facts.isAncestor !== 'boolean') return { ok: false, why: 'ancestry was not determined' };

  const newestStr = newest.join('.');

  // Half 1. The orphaned-tag half. This is the one release-version-monotonic
  // cannot see at all: it compares two NUMBERS and never asks where the tag is.
  if (!facts.isAncestor) {
    return {
      ok: false, newest: newestStr,
      why: `the newest tag v${newestStr} is NOT an ancestor of main -- it points at a commit that never reached main`,
    };
  }

  // Half 2. Equality, not ">=". A main that has run ahead of every tag is also
  // broken -- it means a release commit landed whose tag never did, which is
  // the same incident with the two ref updates failing the other way round.
  if (cmpSemver(declared, newest) !== 0) {
    const rel = cmpSemver(declared, newest) < 0 ? 'BEHIND' : 'AHEAD OF';
    return {
      ok: false, newest: newestStr,
      why: `main package.json (${declared.join('.')}) is ${rel} the newest tag (v${newestStr})`,
    };
  }
  return { ok: true, newest: newestStr };
}

module.exports = { ancestryVerdict, newestTag, parseSemver, cmpSemver };

if (require.main !== module) return;

console.log('\nnewest tag agrees with main\n' + '\u2500'.repeat(58));

// --- the rule engine, on synthetic input ------------------------------------

ok(ancestryVerdict({ tags: ['v5.13.1', 'v5.13.2'], mainVersion: '5.13.1', isAncestor: false }).ok === false,
  'MUST-FAIL: the exact 2026-09-14 state -- tag v5.13.2 orphaned, main still 5.13.1');
ok(ancestryVerdict({ tags: ['v5.13.1', 'v5.13.2'], mainVersion: '5.13.2', isAncestor: false }).ok === false,
  'MUST-FAIL: matching version numbers do NOT excuse a tag that is not on main');
ok(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.0', isAncestor: true }).ok === false,
  'MUST-FAIL: main behind the newest tag -- the "tag already exists" outage class');
ok(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.2', isAncestor: true }).ok === false,
  'MUST-FAIL: main AHEAD of the newest tag -- a release commit landed whose tag did not');
// These two are instrument floors, and for them `ok === false` alone is not a
// sufficient assertion: a later floor also returns false, so a guard that
// dropped the floor entirely would still look correct at that resolution while
// reporting the wrong cause. The cause is the actionable part -- "no tags were
// fetched" and "tags were fetched but none parsed" have different remedies, and
// "ancestry was never determined" must never be reported as "the tag is not an
// ancestor", which is a claim the guard did not establish.
{
  const noTags = ancestryVerdict({ tags: [], mainVersion: '5.13.1', isAncestor: true });
  ok(noTags.ok === false && /no v\* tags/.test(noTags.why),
    'MUST-FAIL: an empty tag list is a broken instrument, named as one, never a pass',
    JSON.stringify(noTags));

  const undetermined = ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.1', isAncestor: null });
  ok(undetermined.ok === false && /not determined/.test(undetermined.why),
    'MUST-FAIL: ancestry never determined is reported as undetermined, not as "not an ancestor"',
    JSON.stringify(undetermined));
}
ok(ancestryVerdict({ tags: ['not-a-tag'], mainVersion: '5.13.1', isAncestor: true }).ok === false,
  'MUST-FAIL: a tag list that parses to nothing is the same broken instrument');
ok(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: undefined, isAncestor: true }).ok === false,
  'MUST-FAIL: an unreadable main package.json is not a healthy repository');
ok(ancestryVerdict(null).ok === false, 'MUST-FAIL: no facts at all is not a pass');

ok(ancestryVerdict({ tags: ['v5.13.1', 'v5.13.2'], mainVersion: '5.13.2', isAncestor: true }).ok === true,
  'CONTROL: newest tag on main and main agreeing with it IS healthy -- the rule can return true');

// THE SIBLING BEHAVIOUR. A test-only or docs-only change that cuts no release
// leaves the tag list untouched and main's version untouched. The invariant is
// about AGREEMENT, not about movement, so it must stay green across any number
// of releaseless commits. If this ever goes red, the guard has started
// demanding a new tag per commit and will fail every correct no-op.
ok(ancestryVerdict({ tags: ['v5.24.0', 'v5.24.1'], mainVersion: '5.24.1', isAncestor: true }).ok === true,
  'MUST-PASS: a change that cuts NO release keeps the invariant -- no-ops are not failures');

// Ordering is by semver, not lexicographic: '9' > '10' as strings.
ok(newestTag(['v5.9.0', 'v5.10.0']).join('.') === '5.10.0',
  'CONTROL: newest tag is chosen by semver ordering, not string ordering');

// --- the repository, and only after proving each read is real ---------------

const tagsRun = git(['tag', '--list', 'v*']);
const tags = tagsRun.ok ? tagsRun.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];
ok(tagsRun.ok && tags.length > 0,
  'the tag list is readable and non-empty, so every comparison below means something',
  tagsRun.ok
    ? 'no v* tags found -- a shallow checkout cannot measure this. ci.yml must keep fetch-depth: 0. ' +
      'Refusing to report green off an empty list.'
    : `git tag failed: ${tagsRun.stderr.trim()}`);

// Prefer origin/main: on a pull request the local `main` (if any) is whatever
// the runner happened to check out, while origin/main is the branch this PR
// will actually land on and the branch the release workflow pushes to.
let mainRef = null;
for (const cand of ['origin/main', 'refs/heads/main', 'main']) {
  if (git(['rev-parse', '--verify', '--quiet', `${cand}^{commit}`]).ok) { mainRef = cand; break; }
}
ok(mainRef !== null,
  'a main ref resolves, so "ancestor of main" refers to something',
  'neither origin/main nor a local main could be resolved -- the ancestry question ' +
  'cannot be asked, and a green result here would mean "did not look". ' +
  'ci.yml must keep fetch-depth: 0.');

const pkgRun = mainRef ? git(['show', `${mainRef}:package.json`]) : { ok: false, stdout: '', stderr: 'no main ref' };
let mainVersion;
let pkgParseErr = null;
if (pkgRun.ok) {
  try { mainVersion = JSON.parse(pkgRun.stdout).version; } catch (e) { pkgParseErr = e.message; }
}
ok(pkgRun.ok && !pkgParseErr && typeof mainVersion === 'string',
  `main's package.json is readable and declares a version`,
  pkgParseErr || pkgRun.stderr.trim() || `got ${JSON.stringify(mainVersion)}`);

const newest = newestTag(tags);
const newestStr = newest ? `v${newest.join('.')}` : null;
ok(newestStr !== null, 'the newest tag resolves from the tag list',
  `parsed 0 semver tags out of ${tags.length} entries`);

// `git merge-base --is-ancestor` exits 0 for yes and 1 for no. Any other exit
// is the command failing, which must not be read as either answer.
let isAncestor = null;
if (newestStr && mainRef) {
  const anc = git(['merge-base', '--is-ancestor', `${newestStr}^{commit}`, `${mainRef}^{commit}`]);
  if (anc.status === 0) isAncestor = true;
  else if (anc.status === 1) isAncestor = false;
}
ok(typeof isAncestor === 'boolean',
  'the ancestry question returned a real yes or no, not a command failure',
  'git merge-base --is-ancestor did not answer 0 or 1 -- treat as INSTRUMENT failure, not as "not an ancestor"');

// --- the claim ---------------------------------------------------------------

const verdict = ancestryVerdict({ tags, mainVersion, isAncestor });
ok(verdict.ok,
  `the newest tag ${newestStr || '(unresolved)'} is on ${mainRef || 'main'} and ${mainRef || 'main'} agrees with it`,
  verdict.why &&
  `${verdict.why}\n      ` +
  'This is the 2026-09-14 outage class. It blocks EVERY subsequent release ' +
  '(`fatal: tag already exists`) and reds EVERY pull request. To repair: check ' +
  'whether a GitHub Release object exists for the newest tag -- if something ' +
  'downstream has consumed it, do NOT delete it. If nothing has, record the ' +
  'tagged SHA somewhere recoverable, delete the orphaned tag ' +
  '(`git push origin :refs/tags/<tag>`), confirm this guard goes green, then ' +
  're-run the failed release workflow so the version is cut from the current ' +
  'tip of main.');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
