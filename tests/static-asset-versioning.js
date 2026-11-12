// Regression probe for the cache-busting version parameters on static assets.
//
// The bug this defends against: 0dcce19 fixed a fatal parse error in
// public/js/frost/VoiceController.js and shipped it to production. The origin
// served the corrected file, `node --check` was clean, CI was green -- and not
// one existing visitor received the fix.
//
// Static assets are served with `Cache-Control: public, max-age=604800,
// immutable`. `immutable` tells the browser never to revalidate, so anyone who
// had loaded the site in the previous seven days kept the BROKEN copy. The
// only way to reach them is to change the URL, and the URL is versioned by
// hand with a `?v=N` query parameter. 0dcce19 changed the file and did not
// touch any `?v=`, so the deploy was silently inert. It took a second commit
// (7535f52) to actually deliver it.
//
// That is the same failure shape as the outage it was fixing: a mechanism that
// reports success while doing nothing. Nothing in CI looked at it, because the
// coupling lives between a file's CONTENT and a version number written in a
// DIFFERENT file. Neither file is wrong on its own; only the pair is wrong.
//
// So: if a file under public/ changes, every `?v=` reference to it must go up
// in the same change. That naturally cascades -- bumping Frost.js's reference
// to VoiceController.js edits Frost.js, which is itself referenced from
// index.html with a `?v=`, so that must bump too. It terminates at index.html,
// which nothing references with a version (it is served `no-store`, including
// direct static HTML URLs; tests/static-html-cache.js exercises that policy).
//
// That rule is enforced twice, against two different comparisons, because they
// catch the mistake at two different moments:
//
//   * BASE..HEAD  -- the committed diff. This is the CI check.
//   * HEAD..worktree -- uncommitted edits. This is the check that fires when a
//     developer runs `npm test` before committing, which is the moment the
//     guard is actually consulted.
//
// Only the first existed at first, and the gap was not theoretical: a security
// fix to public/js/app.js passed a full `npm test` with no version bump, and the
// guard printed "every changed asset under public/ had its ?v= reference
// bumped" while the unbumped file sat in the working tree. It did not fail to
// check -- it asserted the opposite of the truth, which is the same
// report-success-while-doing-nothing shape as the outage described above. Had
// it been believed, returning visitors would have kept the vulnerable script for
// seven days.
//
// The working-tree half carries its own vacuity probe: it plants a file under
// public/ and requires the scan to notice it, because "no uncommitted changes"
// and "I failed to look at the working tree" produce identical output and must
// not be allowed to.
//
// The guard can itself be born vacuous, which is the trap worth naming.
// `actions/checkout` defaults to `fetch-depth: 1`; with no history
// `git merge-base` finds nothing, the diff is empty, and a naive
// implementation reports GREEN -- reproducing exactly the silent success it
// exists to prevent. Base resolution therefore FAILS LOUDLY and never skips,
// and ci.yml carries `fetch-depth: 0` to make the history available.
//
// For the same reason the rule engine is a pure function exercised against
// synthetic fixtures below, including a step-by-step walk of the real
// VoiceController -> Frost -> index.html cascade. Those assertions hold
// regardless of what the working diff happens to contain, so a run with an
// empty diff still proves the engine works rather than proving nothing.
//
// Run: node tests/static-asset-versioning.js
//
// Environment overrides (used by the mutation matrix, not by CI):
//   ASSET_VERSION_GUARD_BASE   revision to diff from (default: merge base)
//   ASSET_VERSION_GUARD_HEAD   revision to diff to   (default: HEAD)
//   ASSET_VERSION_GUARD_STRICT set to 0 to disable the requirement that every
//                              REACHABLE asset carries a version at all. This
//                              is ON by default (see the reachability note).

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nstatic asset cache-busting\n' + '\u2500'.repeat(52));

// ---- git plumbing ----

function git(args) {
  const run = spawnSync('git', args, {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error) return { ok: false, status: -1, stdout: '', stderr: run.error.message };
  return { ok: run.status === 0, status: run.status, stdout: run.stdout || '', stderr: run.stderr || '' };
}

// Only files that a browser actually loads can carry a reference that matters,
// so the scan is confined to public/. Restricting it is not just an
// optimisation: prose elsewhere in the repo legitimately quotes specifiers
// like `./VoiceController.js?v=3` -- this file does, a few lines below -- and
// scanning repo-wide turns that documentation into a phantom reference
// pointing at a file that does not exist. -I keeps git from matching stray
// bytes inside binaries; public/models/*.glb contain sequences that look like
// `?v=3`.
const REF_PATHSPEC = ['public/'];
const REF_EXTENSIONS = /\.(html|js|css)$/;
const REF_PATTERN = '[A-Za-z0-9_./-]+\\?v=[0-9]+';
const REF_RE = /([A-Za-z0-9_./-]+)\?v=(\d+)/;

// A reference is written either absolute from the web root (`/js/app.js?v=18`,
// where the web root is public/) or relative to the file holding it
// (`./VoiceController.js?v=3`). Both must land on the same repo path.
function resolveRef(fromFile, spec) {
  if (spec.startsWith('/')) return path.posix.normalize('public' + spec);
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
}

function shippedReference(reference, tracked) {
  if (tracked.has(reference.target)) return true;
  // This authenticated vendor bundle is served by a router, not express.static.
  // Its actual bytes, authentication and cache contract are exercised by unifi-camera-widget.js.
  return reference.spec === '/api/frost/cameras/player.js'
    && ['lib/unifiCameraWidget.js', 'server.js', 'package.json', 'package-lock.json'].every(file => tracked.has(file));
}

function collectRefs(rev) {
  const run = git(['grep', '-I', '-n', '-o', '-E', REF_PATTERN, rev, '--', ...REF_PATHSPEC]);
  // git grep exits 1 for "no matches", which is a legitimate empty result.
  // Anything above that is a real failure and must not look like "no refs".
  if (!run.ok && run.status !== 1) {
    return { ok: false, error: run.stderr.trim() || `git grep exited ${run.status}` };
  }
  const refs = [];
  for (const line of run.stdout.split(/\r?\n/)) {
    if (!line.startsWith(rev + ':')) continue;
    const m = /^(.+?):(\d+):(.+)$/.exec(line.slice(rev.length + 1));
    if (!m) continue;
    if (!REF_EXTENSIONS.test(m[1])) continue;
    const hit = REF_RE.exec(m[3]);
    if (!hit) continue;
    refs.push({
      from: m[1], line: Number(m[2]), spec: hit[1],
      version: Number(hit[2]), target: resolveRef(m[1], hit[1]),
    });
  }
  return { ok: true, refs };
}

function indexRefs(refs) {
  const map = new Map();
  for (const r of refs) {
    if (!map.has(r.target)) map.set(r.target, []);
    map.get(r.target).push(r);
  }
  return map;
}

function changedUnderPublic(base, head) {
  const run = git(['diff', '--name-status', base, head, '--', 'public/']);
  if (!run.ok) return { ok: false, error: run.stderr.trim() || `git diff exited ${run.status}` };
  const changed = [];
  for (const line of run.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const status = parts[0][0];
    // Renames and copies report the destination last. A rename changes the URL
    // outright, so it mints a fresh cache key and needs no bump.
    const file = parts[parts.length - 1];
    changed.push({ status, path: file });
  }
  return { ok: true, changed };
}

// ---- uncommitted changes ----
//
// Everything above compares two COMMITS. That is the right check for CI, and it
// is exactly the wrong check for the moment a developer actually consults this
// guard: `npm test` before committing. With the change still in the working
// tree the committed diff is empty, so the guard printed
//
//     verified: every changed asset under public/ had its ?v= reference bumped
//
// while the edited file sat right there unbumped. Not "didn't check" -- it
// asserted the opposite of the truth, which is the same report-success-while-
// doing-nothing shape described at the top of this file. It was found the
// honest way: a security fix to public/js/app.js passed `npm test` with no bump,
// and only a manual look caught it before returning visitors -- the population
// most worth protecting -- kept the vulnerable copy for seven days.
//
// So the working tree is compared against HEAD using the SAME rule engine. A
// modified asset must carry a version strictly greater than the one committed
// at HEAD.

function worktreeChangedUnderPublic(head) {
  // --name-status against HEAD covers staged and unstaged together, which is
  // what "what would I be shipping" means.
  const run = git(['diff', '--name-status', head, '--', ...REF_PATHSPEC]);
  if (!run.ok) return { ok: false, error: run.stderr.trim() || `git diff exited ${run.status}` };
  const changed = [];
  for (const line of run.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    changed.push({ status: parts[0][0], path: parts[parts.length - 1] });
  }
  // Untracked files are additions: nobody holds a cached copy of a URL that has
  // never been served, so they need no bump. Listed anyway so the count the
  // guard prints matches what the developer sees in `git status`.
  const others = git(['ls-files', '--others', '--exclude-standard', '--', ...REF_PATHSPEC]);
  if (others.ok) {
    for (const p of others.stdout.split(/\r?\n/)) {
      if (p.trim()) changed.push({ status: 'A', path: p.trim() });
    }
  }
  return { ok: true, changed };
}

// Same scan as collectRefs, against the working tree instead of a revision.
// `git grep` with no rev reads the files on disk, and its output carries no
// `rev:` prefix -- that difference is the only reason this is not one function.
function collectWorktreeRefs() {
  const run = git(['grep', '-I', '-n', '-o', '-E', REF_PATTERN, '--', ...REF_PATHSPEC]);
  if (!run.ok && run.status !== 1) {
    return { ok: false, error: run.stderr.trim() || `git grep exited ${run.status}` };
  }
  const refs = [];
  for (const line of run.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^(.+?):(\d+):(.+)$/.exec(line);
    if (!m) continue;
    if (!REF_EXTENSIONS.test(m[1])) continue;
    const hit = REF_RE.exec(m[3]);
    if (!hit) continue;
    refs.push({
      from: m[1], line: Number(m[2]), spec: hit[1],
      version: Number(hit[2]), target: resolveRef(m[1], hit[1]),
    });
  }
  return { ok: true, refs };
}

// ---- the rule engine (pure; unit-tested against fixtures below) ----
//
// Only status M matters. An added file has never been cached by anyone, and a
// deleted one cannot be served, so neither needs a bump.

function evaluate({ changed, baseIndex, headIndex }) {
  const violations = [];
  const unversioned = [];
  for (const f of changed) {
    if (f.status !== 'M') continue;
    const before = baseIndex.get(f.path) || [];
    const after = headIndex.get(f.path) || [];
    if (before.length === 0 && after.length === 0) { unversioned.push(f.path); continue; }
    if (after.length === 0) {
      violations.push({ file: f.path, kind: 'reference-lost',
        detail: 'was referenced with ?v= before this change, but no longer is' });
      continue;
    }
    // -1 when the file gains its first reference in this change: any version
    // then counts as an increase, which is right because the old URL was
    // unversioned and is not what we are trying to displace.
    const was = before.length ? Math.max(...before.map(r => r.version)) : -1;
    const now = Math.min(...after.map(r => r.version));
    if (!(now > was)) {
      violations.push({ file: f.path, kind: 'not-bumped', was, now,
        detail: after.map(r => `${r.from}:${r.line} -> ${r.spec}?v=${r.version}`) });
    }
  }
  return { violations, unversioned };
}

// One file referenced at two different versions means the cache is already
// split: some pages serve v=17 while others serve v=18, so a visitor's copy
// depends on which page they landed on first.
function findDivergent(index) {
  const out = [];
  for (const [target, refs] of index) {
    const versions = [...new Set(refs.map(r => r.version))].sort((a, b) => a - b);
    if (versions.length > 1) {
      out.push({ target, versions, refs: refs.map(r => `${r.from}:${r.line} (v=${r.version})`) });
    }
  }
  return out;
}

// The stricter variant: an asset referenced with no version at all can never be
// invalidated, because there is no parameter to change. It remains OPT-IN via
// ASSET_VERSION_GUARD_STRICT=1 (see below) -- it is not on by default.
//
// This allowlist is now EMPTY. It previously held
// public/js/frost/wake-word-processor.js, which was a real instance of the bug:
// loaded via audioWorklet.addModule() with no version, while production serves
// static files `immutable, max-age=604800` (verified against the live site), so
// a change to it could not reach a returning browser for seven days and no
// revalidation would even be attempted. That was fixed by versioning the
// addModule() call, which let the entry come off this list rather than be
// documented forever.
//
// Emptying the list did NOT immediately make strict mode pass: it then reported
// fifteen more unversioned assets, and the earlier note claiming this check
// "starts red on a known file" understated it by fifteen. Seven of those were
// genuinely served pages assets (public/ui/{theme,audio,utils}.js,
// public/ui/styles/{tokens,base,components}.css, public/apps/tubeqr/tubeqr.css)
// and now carry ?v=1. The other eight were never reachable from any page at
// all -- public/js/FoxHead.js (removed from scene.js), public/js/theme.js (a
// shim that nothing loads) and the six public/ui/animations/*.js ES modules,
// which were a parallel implementation of the shipped public/ui/animations.js
// IIFE and were imported by nothing. Those were excluded by REACHABILITY
// rather than by an allowlist entry, so no policy exception was needed and
// this list stayed empty. All eight were deleted outright in a later change,
// once a live browser confirmed none of them was ever requested.
//
// Keep this list empty. Adding an entry re-opens a permanent staleness hole.
const UNVERSIONED_ALLOWLIST = [];

function findUnversionedAssets(assets, index, allowlist) {
  const allowed = new Set(allowlist);
  return assets.filter(a => !allowed.has(a) && !index.has(a));
}

// ---- reachability ----
//
// "Shipped asset" cannot mean "file on disk under public/". A file that no page
// loads is not shipped to anybody, and requiring a ?v= on it would be pure
// ceremony: the guard would go green having asserted nothing about any real
// request. That is the same vacuity this file exists to prevent, so the strict
// set is the set of assets a browser can actually REACH.
//
// Reachability starts at the HTML pages and follows references transitively,
// because an ES module graph has depth: public/ui/animations/bubbles.js was
// imported by animationManager.js, which nothing imported, so bubbles.js was
// reachable only from an unreachable root and no browser ever requested it.
// "Is it mentioned somewhere" would get that wrong. (Those files have since
// been deleted; the transitive walk is what proved they were safe to delete.)
//
// The JS extractor is deliberately GENEROUS -- any quoted string that looks
// like an asset path counts, which also catches loads that are not imports at
// all, such as audioWorklet.addModule('...'). The bias matters: a false
// "reachable" merely demands a version parameter, which is harmless, whereas a
// false "unreachable" would silently excuse an asset that really is served.
// When in doubt this errs toward demanding the version.
const ASSET_IN_STRING = /['"`]([A-Za-z0-9_./-]+\.(?:js|css))(\?[^'"`]*)?['"`]/g;
const HTML_ATTR_REF = /(?:src|href)\s*=\s*["']([^"'>]+\.(?:js|css))(\?[^"'>]*)?["']/gi;
const CSS_REF = /(?:@import\s+|url\(\s*)["']?([A-Za-z0-9_./-]+\.css)(\?[^"')]*)?["']?/gi;

function refsWithin(file, body) {
  const out = new Map();
  const patterns = /\.html?$/i.test(file) ? [HTML_ATTR_REF, ASSET_IN_STRING]
    : /\.css$/i.test(file) ? [CSS_REF]
      : [ASSET_IN_STRING];
  // Line-wise, so a reference sitting in a comment can be skipped. These files
  // document their own usage -- public/ui/theme.js's docblock contains
  // `<script src="/ui/theme.js"></script>` -- and counting that as a real
  // reference reports a phantom unversioned load against a file that is
  // correctly versioned everywhere it is actually loaded. Same phantom-prose
  // hazard the pathspec note above describes, one scope in.
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('*') || line.startsWith('//') || line.startsWith('<!--')) continue;
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let m;
      while ((m = pattern.exec(line)) !== null) {
        const spec = m[1];
        if (/^(?:https?:)?\/\//.test(spec)) continue; // external origin, not ours
        const target = resolveRef(file, spec);
        if (target === file) continue; // a file does not load itself
        const versioned = /[?&]v=\d+/.test(m[2] || '');
        // A target seen twice counts as versioned only if EVERY sighting was:
        // one bare reference is enough to serve a cacheable URL.
        out.set(target, (out.get(target) !== false) && versioned);
      }
    }
  }
  return [...out].map(([target, versioned]) => ({ target, versioned }));
}

// Returns { reachable, unversionedSites, ok, entries }. ok is false if a file
// could not be read, because a partial walk under-reports reachability and
// would excuse real assets -- the caller must not treat that as "nothing to
// report".
function computeReachable(rev, trackedSet) {
  const entries = [...trackedSet].filter(p => p.startsWith('public/') && /\.html?$/i.test(p));
  const reachable = new Set();
  const unversionedSites = new Map();
  const queue = [...entries];
  const seen = new Set(entries);
  let ok = true;
  while (queue.length) {
    const file = queue.shift();
    const show = git(['show', `${rev}:${file}`]);
    if (!show.ok) { ok = false; continue; }
    for (const { target, versioned } of refsWithin(file, show.stdout)) {
      if (!trackedSet.has(target)) continue;
      if (/\.(js|css)$/.test(target)) {
        reachable.add(target);
        if (!versioned) {
          if (!unversionedSites.has(target)) unversionedSites.set(target, []);
          unversionedSites.get(target).push(file);
        }
      }
      if (!seen.has(target)) { seen.add(target); queue.push(target); }
    }
  }
  return { reachable, unversionedSites, ok, entries };
}

// ---- self tests: prove the engine distinguishes the cases ----
//
// Without these, an engine that returned "no violations" unconditionally would
// make the real check below silently green -- the bug, again.

function fixture(entries) {
  return indexRefs(entries.map(([target, from, version]) => ({
    target, from, line: 1, spec: target, version,
  })));
}

const M = p => ({ status: 'M', path: p });

{
  const base = fixture([['public/js/app.js', 'public/index.html', 18]]);
  const head = fixture([['public/js/app.js', 'public/index.html', 18]]);
  const r = evaluate({ changed: [M('public/js/app.js')], baseIndex: base, headIndex: head });
  ok(r.violations.length === 1 && r.violations[0].kind === 'not-bumped',
    'a changed asset whose version stayed the same is a violation',
    'the engine waved through the exact shape of the production bug');
}

{
  const base = fixture([['public/js/app.js', 'public/index.html', 18]]);
  const head = fixture([['public/js/app.js', 'public/index.html', 19]]);
  const r = evaluate({ changed: [M('public/js/app.js')], baseIndex: base, headIndex: head });
  ok(r.violations.length === 0, 'the same change with the version bumped is clean',
    'the engine rejects a correct change, so it can never be satisfied');
}

{
  const base = fixture([['public/js/app.js', 'public/index.html', 18]]);
  const head = fixture([['public/js/app.js', 'public/index.html', 17]]);
  const r = evaluate({ changed: [M('public/js/app.js')], baseIndex: base, headIndex: head });
  ok(r.violations.length === 1, 'a version that goes DOWN is still a violation',
    'a decrease can collide with a version a browser already holds');
}

{
  const empty = fixture([]);
  const r = evaluate({ changed: [M('public/index.html')], baseIndex: empty, headIndex: empty });
  ok(r.violations.length === 0 && r.unversioned.includes('public/index.html'),
    'a changed file that nothing references with ?v= is reported, not failed',
    'index.html is served no-store and has no version to bump');
}

{
  const base = fixture([]);
  const head = fixture([['public/js/new.js', 'public/index.html', 1]]);
  const r = evaluate({ changed: [{ status: 'A', path: 'public/js/new.js' }], baseIndex: base, headIndex: head });
  ok(r.violations.length === 0, 'a newly added asset needs no bump',
    'nobody can hold a cached copy of a file that did not exist');
}

{
  const base = fixture([['public/js/app.js', 'public/index.html', 18]]);
  const head = fixture([]);
  const r = evaluate({ changed: [M('public/js/app.js')], baseIndex: base, headIndex: head });
  ok(r.violations.length === 1 && r.violations[0].kind === 'reference-lost',
    'dropping the ?v= from a changed asset is a violation',
    'deleting the parameter would silently disable busting for that file');
}

// ---- the cascade, walked one step at a time ----
//
// This is the real graph from 0dcce19. Each step is the state of the tree
// after the previous fix, so the walk shows the guard demanding each link in
// turn and then, crucially, letting go.

const CASCADE_BASE = fixture([
  ['public/js/frost/VoiceController.js', 'public/js/frost/Frost.js', 2],
  ['public/js/frost/config.js', 'public/js/frost/Frost.js', 2],
  ['public/js/frost/config.js', 'public/js/frost/VoiceController.js', 2],
  ['public/js/frost/WakeWordDetector.js', 'public/js/frost/VoiceController.js', 2],
  ['public/js/frost/Frost.js', 'public/index.html', 2],
]);

{
  // Step 0: exactly what 0dcce19 did -- edit the file, bump nothing.
  const r = evaluate({
    changed: [M('public/js/frost/VoiceController.js')],
    baseIndex: CASCADE_BASE, headIndex: CASCADE_BASE,
  });
  ok(r.violations.length === 1 && r.violations[0].file === 'public/js/frost/VoiceController.js',
    'cascade step 0: editing VoiceController.js alone is rejected',
    'this is the 0dcce19 shape -- if it passes here the guard is pointless');
}

{
  // Step 1: bump the specifier inside Frost.js. That edits Frost.js, which is
  // itself versioned from index.html -- so stopping here is still wrong.
  const head = fixture([
    ['public/js/frost/VoiceController.js', 'public/js/frost/Frost.js', 3],
    ['public/js/frost/config.js', 'public/js/frost/Frost.js', 3],
    ['public/js/frost/config.js', 'public/js/frost/VoiceController.js', 3],
    ['public/js/frost/WakeWordDetector.js', 'public/js/frost/VoiceController.js', 3],
    ['public/js/frost/Frost.js', 'public/index.html', 2],
  ]);
  const r = evaluate({
    changed: [M('public/js/frost/VoiceController.js'), M('public/js/frost/Frost.js')],
    baseIndex: CASCADE_BASE, headIndex: head,
  });
  ok(r.violations.length === 1 && r.violations[0].file === 'public/js/frost/Frost.js',
    'cascade step 1: bumping only VoiceController.js and stopping is still rejected',
    'Frost.js was edited by the bump, so its own reference is now stale');
}

{
  // Step 2: bump Frost.js in index.html. index.html is referenced by nothing
  // with a version, so the chain ends here rather than running forever.
  const head = fixture([
    ['public/js/frost/VoiceController.js', 'public/js/frost/Frost.js', 3],
    ['public/js/frost/config.js', 'public/js/frost/Frost.js', 3],
    ['public/js/frost/config.js', 'public/js/frost/VoiceController.js', 3],
    ['public/js/frost/WakeWordDetector.js', 'public/js/frost/VoiceController.js', 3],
    ['public/js/frost/Frost.js', 'public/index.html', 3],
  ]);
  const r = evaluate({
    changed: [
      M('public/js/frost/VoiceController.js'),
      M('public/js/frost/Frost.js'),
      M('public/index.html'),
    ],
    baseIndex: CASCADE_BASE, headIndex: head,
  });
  ok(r.violations.length === 0, 'cascade step 2: bumping the whole chain is accepted',
    'a guard that cannot be satisfied is as useless as one that always passes');
  ok(r.unversioned.includes('public/index.html'),
    'cascade terminates: index.html is the end of the chain, not another link',
    'if index.html demanded a bump the cascade could never close');
}

{
  const divergent = findDivergent(fixture([
    ['public/js/app.js', 'public/index.html', 18],
    ['public/js/app.js', 'public/admin/index.html', 17],
  ]));
  ok(divergent.length === 1 && divergent[0].versions.join(',') === '17,18',
    'the same asset referenced at two versions is detected',
    'a split cache serves different copies depending on the entry page');
}

{
  const consistent = findDivergent(fixture([
    ['public/images/favicon.svg', 'public/index.html', 2],
    ['public/images/favicon.svg', 'public/admin/index.html', 2],
  ]));
  ok(consistent.length === 0, 'the same asset at the same version everywhere is not flagged',
    'favicon.svg is referenced from three pages and is legitimately uniform');
}

{
  // Uses a SYNTHETIC allowlist, not UNVERSIONED_ALLOWLIST. The mechanism and the
  // policy are separate things: this proves allowlisting works even though the
  // real list is (deliberately) empty, so emptying it cannot silently delete
  // coverage of the feature.
  const index = fixture([['public/js/app.js', 'public/index.html', 18]]);
  const found = findUnversionedAssets(
    ['public/js/app.js', 'public/js/orphan.js', 'public/js/excused.js'],
    index, ['public/js/excused.js']);
  ok(found.length === 1 && found[0] === 'public/js/orphan.js',
    'the strict variant finds unversioned assets and honours the allowlist',
    'excused.js is allowlisted, so only the genuine orphan is reported');
}

{
  // Targeted regression guard for the AudioWorklet. Strict mode is opt-in, so
  // without this assertion the worklet could quietly lose its version again and
  // nothing in the default run would notice -- which is how it went unversioned
  // in the first place. addModule() takes a URL, so it is subject to exactly the
  // same immutable-cache trap as a <script src>, but it does not look like one.
  const src = fs.readFileSync(
    path.join(ROOT, 'public/js/frost/WakeWordDetector.js'), 'utf8');
  const call = /addModule\(\s*(['"])([^'"]+)\1\s*\)/.exec(src);
  ok(call !== null, 'WakeWordDetector still loads the worklet via addModule()',
    'if this moved, the assertion below is measuring nothing');
  ok(call !== null && /\?v=\d+/.test(call[2]),
    'the AudioWorklet module URL carries a ?v= cache-busting parameter',
    call ? `addModule('${call[2]}')` : 'no addModule() call found');
}

{
  // The real allowlist should stay empty. If someone re-adds an entry, this says
  // so out loud rather than letting a permanent staleness hole back in quietly.
  ok(UNVERSIONED_ALLOWLIST.length === 0,
    'the unversioned allowlist is empty, so no asset is individually excused',
    `allowlisted: ${UNVERSIONED_ALLOWLIST.join(', ') || '(none)'}`);
}

// ---- resolve the revisions to compare ----
//
// Loud on failure, never skipped. A guard that cannot find its base has not
// "found no problems"; it has failed to look, and those are different results.

const HEAD_REV = process.env.ASSET_VERSION_GUARD_HEAD || 'HEAD';

function resolveBase() {
  const explicit = process.env.ASSET_VERSION_GUARD_BASE;
  const candidates = [...new Set(explicit ? [explicit]
    : [process.env.GITHUB_BASE_REF && `origin/${process.env.GITHUB_BASE_REF}`, 'origin/main', 'main']
      .filter(Boolean))];
  const tried = [];
  for (const ref of candidates) {
    if (!git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok) {
      tried.push(`${ref} (no such commit)`); continue;
    }
    const mb = git(['merge-base', ref, HEAD_REV]);
    if (mb.ok && mb.stdout.trim()) return { ok: true, ref, base: mb.stdout.trim() };
    tried.push(`${ref} (no merge base with ${HEAD_REV})`);
  }
  return { ok: false, tried };
}

const resolved = resolveBase();
ok(resolved.ok, 'the base revision to compare against is resolvable',
  resolved.ok ? '' : [
    'could not determine a base, so NO diff was examined.',
    `tried: ${resolved.tried.join('; ')}`,
    'in CI this usually means a shallow clone -- actions/checkout defaults to',
    'fetch-depth: 1, which leaves no history for git merge-base. Set',
    'fetch-depth: 0 on the checkout step. Failing rather than passing here is',
    'deliberate: a guard that cannot see the diff must not report success.',
  ].join('\n      '));

// ---- the actual check ----

const headRefs = collectRefs(HEAD_REV);
ok(headRefs.ok, `the reference scan at ${HEAD_REV} completed`,
  headRefs.ok ? '' : headRefs.error);

const headIndex = headRefs.ok ? indexRefs(headRefs.refs) : new Map();

// Anti-vacuous: an empty scan would make every assertion below trivially true,
// which is the failure mode this whole file exists to prevent.
//
// The floor is a COARSE BACKSTOP, not the load-bearing check. The sentinel
// assertions below pin specific reference relationships and also fail when a
// scan collapses, so this count is a cheap proxy for "the scan is working"
// while they assert that property directly. That is precisely why the message
// must name both causes: a count cannot know WHY it dropped.
//
// Headroom is comfortable now but was not always. The real total is 35, up
// from 20 once public/ui/**, tubeqr.css and the design-system scripts were
// versioned. Deleting or reworking public/index.html alone still removes
// roughly a third of them, so re-baselining this floor remains an ordinary
// thing to do -- and it is safe, because the sentinels keep the vacuity
// guarantee either way.
ok(headRefs.ok && headRefs.refs.length >= 15,
  `the scan found a meaningful number of versioned references (${headRefs.ok ? headRefs.refs.length : 0})`,
  'either the scan broke (pattern or pathspec wrong, or git returned nothing), or versioned\n      ' +
  'references were legitimately removed -- e.g. a page was deleted. Check which: if the scan is\n      ' +
  'fine and the drop is real, re-baseline this floor deliberately in the same commit.');

// Sentinels across both reference styles, so a resolver that handles only one
// form cannot pass. The first is absolute from the web root, the second is
// relative to the importing module.
for (const [target, from] of [
  ['public/js/frost/Frost.js', 'public/index.html'],
  ['public/js/frost/VoiceController.js', 'public/js/frost/Frost.js'],
]) {
  ok((headIndex.get(target) || []).some(r => r.from === from),
    `resolved the reference to ${target} from ${from}`,
    'the reference exists in the tree but the resolver did not land on it');
}

// Every versioned reference must point at a file that is actually shipped. A
// typo here is a 404 that no amount of version bumping will fix.
const tracked = git(['ls-tree', '-r', '--name-only', HEAD_REV]);
const trackedSet = new Set(tracked.ok ? tracked.stdout.split(/\r?\n/).filter(Boolean) : []);
const routedFixture = new Set(['lib/unifiCameraWidget.js', 'server.js', 'package.json', 'package-lock.json']);
ok(shippedReference({ spec: '/api/frost/cameras/player.js', target: 'public/api/frost/cameras/player.js' }, routedFixture),
  'the registered camera vendor bundle is recognized without inventing a public file');
ok(!shippedReference({ spec: '/api/frost/cameras/missing.js', target: 'public/api/frost/cameras/missing.js' }, routedFixture)
  && !shippedReference({ spec: '/api/frost/cameras/player.js', target: 'public/api/frost/cameras/player.js' }, new Set()),
  'unknown API assets and missing route/dependency sources still fail');
const dangling = headRefs.ok
  ? headRefs.refs.filter(r => !shippedReference(r, trackedSet)).map(r => `${r.from}:${r.line} -> ${r.spec}`)
  : [];
ok(tracked.ok && dangling.length === 0, 'every versioned reference has a tracked file or registered server bundle',
  dangling.join('\n      '));

const divergent = findDivergent(headIndex);
ok(divergent.length === 0, 'no asset is referenced at two different versions',
  divergent.map(d => `${d.target} at v=${d.versions.join(' and v=')}\n      ${d.refs.join('\n      ')}`).join('\n      '));

// ---- the working tree, checked against HEAD with the same engine ----
//
// Deliberately OUTSIDE the base-resolution block below: this check needs no
// merge base, so it still runs on a shallow clone or a detached HEAD, exactly
// the situations where the committed-diff check has to bail out.
//
// Skipped only when ASSET_VERSION_GUARD_HEAD points somewhere other than HEAD,
// because then "the working tree vs that revision" is not a question anyone is
// asking -- that override exists for the mutation matrix. The skip is printed,
// never silent.
if (HEAD_REV === 'HEAD') {
  const wtRefs = collectWorktreeRefs();
  ok(wtRefs.ok, 'the working-tree reference scan completed', wtRefs.ok ? '' : wtRefs.error);

  // Anti-vacuous, same reasoning as the floor on the HEAD scan: a scan that
  // silently returned nothing would make the violation check below pass by
  // having looked at nothing at all.
  ok(wtRefs.ok && wtRefs.refs.length >= 15,
    `the working-tree scan found a meaningful number of versioned references (${wtRefs.ok ? wtRefs.refs.length : 0})`,
    'the scan returned little or nothing, so the uncommitted-change check below would be vacuous');

  const wtDiff = worktreeChangedUnderPublic(HEAD_REV);
  ok(wtDiff.ok, 'the working tree was comparable against HEAD', wtDiff.ok ? '' : wtDiff.error);

  // Prove the scan really reads the working tree. If worktreeChangedUnderPublic
  // ever came back empty for the wrong reason -- a pathspec typo, a git that
  // changed its output shape -- the violation check below would pass having
  // inspected nothing, which is this file's founding failure mode wearing a new
  // hat. A count cannot tell "nothing changed" from "I failed to look", so
  // plant a file under public/ and require the scan to notice it.
  const PROBE_REL = 'public/.asset-guard-probe.tmp';
  const probeAbs = path.join(ROOT, PROBE_REL);
  let probeSeen = false;
  try {
    fs.writeFileSync(probeAbs, 'asset guard vacuity probe\n');
    const probed = worktreeChangedUnderPublic(HEAD_REV);
    probeSeen = probed.ok && probed.changed.some(f => f.path === PROBE_REL);
  } catch (e) {
    probeSeen = false;
  } finally {
    try { fs.unlinkSync(probeAbs); } catch { /* already gone; nothing to undo */ }
  }
  ok(probeSeen, 'the working-tree scan really reads the working tree (vacuity probe)',
    `a file planted at ${PROBE_REL} was not reported as changed, so the uncommitted-change\n      `
    + 'check above is inspecting nothing and would pass no matter what you edited');

  if (wtRefs.ok && wtDiff.ok) {
    const wtModified = wtDiff.changed.filter(f => f.status === 'M');
    if (wtDiff.changed.length) {
      console.log(`\n  working tree vs HEAD: ${wtDiff.changed.length} changed under public/, `
        + `${wtModified.length} modified`);
    }

    const wtResult = evaluate({
      changed: wtDiff.changed,
      baseIndex: headIndex,
      headIndex: indexRefs(wtRefs.refs),
    });

    ok(wtResult.violations.length === 0,
      'every UNCOMMITTED change under public/ has a bumped ?v=',
      wtResult.violations.map(v => v.kind === 'not-bumped'
        ? `${v.file} is modified in your working tree but its version is still v=${v.now} (HEAD has v=${v.was})\n      `
          + `${[].concat(v.detail).join('\n      ')}\n      `
          + 'bump it now: once this is committed and deployed, anyone holding a cached\n      '
          + 'copy keeps the OLD file for seven days (immutable, max-age=604800)'
        : `${v.file}: ${v.detail}`).join('\n      '));
  }
} else {
  console.log(`\n  note: working-tree check skipped, ASSET_VERSION_GUARD_HEAD=${HEAD_REV} (not HEAD)`);
}

if (resolved.ok && headRefs.ok) {
  const baseRefs = collectRefs(resolved.base);
  ok(baseRefs.ok, 'the reference scan at the base revision completed',
    baseRefs.ok ? '' : baseRefs.error);

  const diff = changedUnderPublic(resolved.base, HEAD_REV);
  ok(diff.ok, 'the diff against the base revision was readable',
    diff.ok ? '' : diff.error);

  if (baseRefs.ok && diff.ok) {
    const result = evaluate({
      changed: diff.changed,
      baseIndex: indexRefs(baseRefs.refs),
      headIndex,
    });

    const modified = diff.changed.filter(f => f.status === 'M').length;
    console.log(`\n  comparing ${resolved.base.slice(0, 7)} (${resolved.ref}) -> ${HEAD_REV}: `
      + `${diff.changed.length} changed under public/, ${modified} modified`);
    for (const u of result.unversioned) {
      console.log(`  note: ${u} changed but nothing references it with ?v= -- nothing to bump`);
    }

    ok(result.violations.length === 0,
      'every changed asset under public/ had its ?v= reference bumped',
      result.violations.map(v => v.kind === 'not-bumped'
        ? `${v.file} changed but its version stayed at v=${v.now} (was v=${v.was})\n      `
          + `${[].concat(v.detail).join('\n      ')}\n      `
          + 'bump it, or the deploy will not reach anyone holding a cached copy'
        : `${v.file}: ${v.detail}`).join('\n      '));

    // Strict mode is now ON BY DEFAULT; set ASSET_VERSION_GUARD_STRICT=0 to
    // disable it. It became defensible to default on once "shipped asset"
    // meant "reachable from a page" rather than "present under public/".
    if (process.env.ASSET_VERSION_GUARD_STRICT !== '0') {
      const walk = computeReachable(HEAD_REV, trackedSet);

      // A walk that failed to read a file under-reports reachability, which
      // would EXCUSE assets rather than flag them. Fail instead of proceeding.
      ok(walk.ok, 'the reachability walk read every file it followed',
        'at least one tracked file could not be read at ' + HEAD_REV + ', so the reachable\n      '
        + 'set is incomplete and would wrongly excuse assets it failed to reach');

      // Anti-vacuous, and pointed at the specific way this can rot: if the
      // extractor stops matching, the reachable set collapses toward empty and
      // every assertion below passes while checking nothing.
      ok(walk.entries.length >= 3,
        `the walk started from a meaningful number of HTML entry points (${walk.entries.length})`,
        'no HTML pages were found under public/, so nothing was walked at all');
      for (const sentinel of ['public/js/app.js', 'public/css/style.css', 'public/js/frost/Frost.js']) {
        ok(walk.reachable.has(sentinel), `the walk reaches ${sentinel}`,
          'this asset is loaded by the live site, so failing to reach it means the\n      '
          + 'extractor is broken and the reachable set cannot be trusted');
      }

      // The strongest self-check available: anything already carrying a ?v=
      // was version-controlled by a human who believed it ships, so the walk
      // must agree. A disagreement means the walk is under-reporting -- which
      // is the direction that silently excuses assets.
      const versionedButUnreachable = [...headIndex.keys()]
        .filter(t => /\.(js|css)$/.test(t) && trackedSet.has(t) && !walk.reachable.has(t));
      ok(versionedButUnreachable.length === 0,
        'every asset that already carries a version is reachable by the walk',
        versionedButUnreachable.join('\n      ') + '\n      '
        + 'these are referenced with ?v= yet the walk could not reach them, so the walk\n      '
        + 'is missing a reference form (a dynamic load, or a syntax the extractor skips).\n      '
        + 'Fix the extractor -- do NOT relax the check, because the same blind spot is\n      '
        + 'what would let a genuinely served asset escape the strict rule below.');

      const assets = [...trackedSet].filter(p => p.startsWith('public/')
        && /\.(js|css)$/.test(p) && !p.includes('/wakeword/'));
      const unreachable = assets.filter(a => !walk.reachable.has(a));
      for (const u of unreachable) {
        console.log(`  note: ${u} is not reachable from any page -- not required to carry a version`);
      }

      const orphans = findUnversionedAssets(
        assets.filter(a => walk.reachable.has(a)), headIndex, UNVERSIONED_ALLOWLIST);
      ok(orphans.length === 0, 'every reachable asset carries a version parameter (strict)',
        orphans.join('\n      '));

      // PARTIAL versioning is its own bug, and the check above cannot see it.
      // findUnversionedAssets asks whether an asset is versioned ANYWHERE, so
      // an asset referenced as `?v=1` on one page and bare on another looks
      // fine while every visitor who lands on the second page caches the bare
      // URL `immutable` for seven days. Found by mutation: dropping the version
      // from one of /ui/theme.js's two reference sites left the suite green.
      const partial = [...walk.unversionedSites]
        .filter(([target]) => walk.reachable.has(target))
        .map(([target, from]) => `${target} is referenced without ?v= by: ${from.join(', ')}`);
      ok(partial.length === 0, 'every reference to a reachable asset carries a version',
        partial.join('\n      ') + '\n      '
        + 'one bare reference is enough to serve an unversionable URL, so this must hold at\n      '
        + 'EVERY reference site, not just one of them');
    }
  }
}

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
