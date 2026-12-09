// Mutation matrix for tests/kometa-galaxy.js.
//
// A test suite that has never been seen to fail is not evidence. Every
// assertion in kometa-galaxy.js was written believing it was load-bearing;
// this file checks that belief by breaking the real code, one defect at a
// time, and requiring the suite to notice.
//
// The failure this defends against is the one the repo keeps meeting: a
// mechanism that reports success while doing nothing. A source-level rule
// whose regex no longer matches its target, or a parser assertion pinned to a
// value the mutation does not disturb, passes for ever and guards nothing.
//
// Every mutation is applied to the REAL file, and every restore is verified by
// SHA-256 rather than by length or by exit code -- a restore that writes the
// right number of bytes in the wrong order would otherwise pass. The restore
// runs in a finally block, so an abort mid-run still leaves the tree as it was
// found.
//
// Run: node tests/kometa-galaxy.mutations.js

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const TARGET = path.join(__dirname, 'kometa-galaxy.js');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nkometa media galaxy -- mutation matrix\n' + '\u2500'.repeat(52));

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function runGuard() {
  const run = spawnSync(process.execPath, [TARGET], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  return { status: run.status, out: (run.stdout || '') + (run.stderr || '') };
}

// The baseline matters as much as the mutations: if the suite is red before
// anything is touched, every "the guard noticed" below is meaningless.
const baseline = runGuard();
ok(baseline.status === 0, 'the guard is GREEN before anything is mutated',
  baseline.out.split('\n').filter(l => l.includes('\u2717')).join('\n      '));

const MUTATIONS = [
  {
    name: 'the label goes back to a fixed offset and cuts through its own stars',
    file: 'public/js/app.js',
    from: '      ? points.reduce((y, p) => (p.y > y ? p.y : y), -Infinity)',
    to: '      ? centre.y',
  },
  {
    name: 'the invisible hit target is dropped, leaving only 3px stars to click',
    file: 'public/js/app.js',
    from: '      hit + unsized + joins + stars +',
    to: '      unsized + joins + stars +',
  },
  {
    name: 'the hit target is given a fill, so it paints over the sky as a fake blob',
    file: 'public/css/style.css',
    from: '.kmt-galaxy-hit { fill: transparent; pointer-events: fill; }',
    to: '.kmt-galaxy-hit { fill: rgba(108,99,255,.12); pointer-events: fill; }',
  },
  {
    name: 'the crowding scale loses its floor, collapsing a large sky into dots',
    file: 'public/js/app.js',
    from: '    return Math.min(3, Math.max(0.6, Math.sqrt(90 / n)));',
    to: '    return Math.min(3, Math.sqrt(90 / n));',
  },
  {
    // Duration is the only magnitude in the sky. If an unmeasured collection is
    // quietly given a middling spread it looks exactly like a measured one,
    // which is the precise failure this whole codebase is built against.
    name: 'a collection with no measured duration is spread to a plausible middle value',
    file: 'public/js/app.js',
    from: "    if (seconds === null || seconds === undefined || !isFinite(seconds) || seconds < 0) return 1;",
    to: "    if (seconds === null || seconds === undefined || !isFinite(seconds) || seconds < 0) return 1.45;",
  },
  {
    name: 'the dashed join marking an unmeasured duration is dropped',
    file: 'public/js/app.js',
    from: "      joins += '<line class=\"kmt-galaxy-join' + (measured ? '' : ' is-unmeasured') +",
    to: "      joins += '<line class=\"kmt-galaxy-join' + '' +",
  },
  {
    name: 'the duration spread is accepted and then ignored, so every constellation is the same size',
    file: 'public/js/app.js',
    from: '    const dist = (9 + ((h >>> 12) % 13)) * (isFinite(spread) && spread > 0 ? spread : 1);',
    to: '    const dist = (9 + ((h >>> 12) % 13));',
  },
  {
    // The budget's whole defence is that it costs decoration and nothing else.
    // If it ever starts dropping stars to buy frames, that is the site telling
    // a comfortable lie about how much the log recorded, and it must go red.
    name: 'the animation budget buys frames by dropping stars instead of the twinkle',
    file: 'public/js/app.js',
    from: '    const sky = list.map((col, i) => kometaGalaxyConstellation(',
    to: '    const sky = list.slice(0, 200).map((col, i) => kometaGalaxyConstellation(',
  },
  {
    // The defect that started this work. Size is now the primary magnitude, and
    // if the coefficient is flattened the galaxy silently returns to the state
    // where a 47-film collection and a 2-film one are the same size on screen.
    name: 'the size magnitude is flattened, so a huge collection stops standing out',
    file: 'public/js/app.js',
    from: '    return 1 + 2.6 * Math.sqrt(Math.min(1, itemCount / largest));',
    to: '    return 1 + 0.02 * Math.sqrt(Math.min(1, itemCount / largest));',
  },
  {
    // The honesty rule, in its sharpest form. A collection whose size the log
    // never recorded must sit at the FLOOR, not at a plausible middle -- a
    // middling magnitude is a positive claim about a quantity nobody measured.
    name: 'a collection with no item count is sized to a plausible middle value',
    file: 'public/js/app.js',
    from: '    if (itemCount === null || itemCount === undefined || !isFinite(itemCount) || itemCount < 0) return 1;',
    to: '    if (itemCount === null || itemCount === undefined || !isFinite(itemCount) || itemCount < 0) return 2.1;',
  },
  {
    name: 'the dashed ring marking an unknown item count is dropped',
    file: 'public/js/app.js',
    from: "    const unsized = sized ? '' :",
    to: "    const unsized = true ? '' :",
  },
  {
    // The parser half of the same rule. Coercing an absent count to 0 makes an
    // uncounted collection indistinguishable from a genuinely empty one, and
    // both would then draw at the floor with no ring to tell them apart.
    name: 'an absent item count is coerced to zero instead of staying absent',
    file: 'lib/kometaLog.js',
    from: '    itemCount: collectionItemCount(run),',
    to: '    itemCount: collectionItemCount(run) === null ? 0 : collectionItemCount(run),',
  },
  {
    // A collection FILE defines collections; it is not one, holds no items and
    // can never have a size. Drawing it puts a permanently unsized constellation
    // in the sky next to the collections it defines.
    name: 'a "Collection File" announcement is counted as a collection again',
    file: 'lib/kometaLog.js',
    from: '/\\b(Running|Finished)\\s+(.+?)\\s+Collection\\b(?!\\s+File)/i',
    to: '/\\b(Running|Finished)\\s+(.+?)\\s+Collection\\b/i',
  },
  {
    // The second half of "I cannot find Marvel". Even drawn large, the biggest
    // collection was anonymous above the label limit because EVERY name was
    // hidden. This restores that behaviour.
    name: 'every name is hidden above the label limit, so the largest is anonymous again',
    file: 'public/js/app.js',
    from: '      col, i, count, labelled === null || labelled.has(col.name), longest, largest)).join(\'\');',
    to: '      col, i, count, showLabels, longest, largest)).join(\'\');',
  },
  {
    // The top-N budget must be spent on SIZE. Spending it on log order names an
    // arbitrary dozen collections and leaves the biggest hidden, which looks
    // like it works while failing at the exact thing it exists for.
    name: 'the surviving labels are chosen by log order rather than by size',
    file: 'public/js/app.js',
    from: '      .sort((a, b) => (b.itemCount - a.itemCount) || (a.order - b.order))',
    to: '      .sort((a, b) => (a.order - b.order))',
  },
  {
    name: 'the summary row\u2019s "kept" column is dropped, undercounting every collection',
    file: 'lib/kometaLog.js',
    from: '  return added + unchanged;',
    to: '  return added;',
  },
  {
    name: 'the animation budget stops being applied, so a huge sky keeps twinkling',
    file: 'public/js/app.js',
    from: '    const still = stars > KOMETA_GALAXY_ANIMATE_LIMIT;',
    to: '    const still = false;',
  },
  {
    name: 'the still class is set but the stylesheet no longer acts on it',
    file: 'public/css/style.css',
    from: '.kmt-galaxy.is-still .kmt-galaxy-star { animation: none; }',
    to: '.kmt-galaxy.is-still .kmt-galaxy-star { opacity: 1; }',
  },
  {
    name: 'a collection that never finished is reported as finished',
    file: 'lib/kometaLog.js',
    from: "status: run.finished ? 'finished' : (run.started ? 'unfinished' : 'unknown'),",
    to: "status: 'finished',",
  },
  {
    name: 'a missing timestamp yields a plausible zero duration instead of nothing',
    file: 'lib/kometaLog.js',
    from: '  if (a === null || b === null) return null;',
    to: '  if (a === null || b === null) return 0;',
  },
  {
    name: 'a truncated event list stops admitting it was truncated',
    file: 'lib/kometaLog.js',
    from: '    run.eventsTruncated = true;',
    to: '    run.eventsTruncated = false;',
  },
  {
    // Chosen after a weaker mutation proved to be a no-op: dropping the
    // `&& acc.openCollection` guard changes nothing, because the lookup that
    // follows it returns undefined for a null key and the branch exits anyway.
    // This one breaks real behaviour -- the block never closes, so every later
    // error is attributed to the last collection that ran.
    name: 'a collection block never closes, so later errors are attributed to it',
    file: 'lib/kometaLog.js',
    from: '        if (acc.openCollection === name) acc.openCollection = null;',
    to: '        if (false) acc.openCollection = null;',
  },
  {
    name: 'reduced motion stops disabling the star animation',
    file: 'public/css/style.css',
    from: '  .kmt-galaxy-star { animation: none; }',
    to: '  .kmt-galaxy-star { opacity: 1; }',
  },
  {
    name: 'the constellation layout is randomised, so the sky reshuffles on every reload',
    file: 'public/js/app.js',
    from: '    const radius = Math.sqrt((order + 0.5) / n);',
    to: '    const radius = Math.sqrt((order + 0.5) / n) * (0.9 + Math.random() * 0.2);',
  },
  {
    name: 'the collections route loses its authentication',
    file: 'server.js',
    from: "app.get('/api/kometa/collections', requireAuth, async (req, res) => {",
    to: "app.get('/api/kometa/collections', async (req, res) => {",
  },
  {
    name: 'the stat card\u2019s collection COUNT is replaced by the list',
    file: 'lib/kometaLog.js',
    from: '    collections: acc.collections.size,',
    to: '    collections: [...acc.collections],',
  },
  {
    // This mutant SURVIVED review: the guard had zero coverage and could be
    // deleted with every suite still green. Measured effect on the fixture --
    // "Tiny Shorts" 2 items -> 77, taking a playlist's numbers, and
    // summaryOnlyCollections 0 -> 1, blunting the gap diagnostic.
    name: 'the playlist guard is dropped, so a playlist row overwrites a collection of the same name',
    file: 'lib/kometaLog.js',
    from: '  if (summary && !acc.inPlaylistSummary) {',
    to: '  if (summary) {',
  },

  // --- the poster / 3D / search surface -------------------------------------
  // Each of these was first run as a planted positive control and confirmed to
  // turn tests/kometa-galaxy.js red before being fixed here as a permanent arm.
  {
    name: 'disposed galaxies retain their independent WebGL contexts',
    file: 'public/js/galaxy3d.js',
    from: '    this.renderer.forceContextLoss();',
    to: '',
  },
  {
    name: 'repeated disposal releases the same context more than once',
    file: 'public/js/galaxy3d.js',
    from: '    if (this.disposed) return;',
    to: '',
  },
  {
    name: 'the page remounts a force-lost canvas',
    file: 'public/js/app.js',
    from: '      canvas.replaceWith(canvas.cloneNode(false));',
    to: '',
  },
  {
    name: 'a failed page mount leaks its allocated galaxy',
    file: 'public/js/app.js',
    from: '      // A WebGL failure is reported, not swallowed into an empty black box.\n      kometaGalaxyUnmount3D();',
    to: '      // A WebGL failure is reported, not swallowed into an empty black box.',
  },
  {
    name: 'poster requests consume the global navigation rate-limit pool',
    file: 'server.js',
    from: '  skip: skipGlobalRateLimit,',
    to: '  skip: () => false,',
  },
  {
    name: 'ordinary API writes bypass the global navigation rate-limit pool',
    file: 'server.js',
    from: '  skip: skipGlobalRateLimit,',
    to: '  skip: () => true,',
  },
  {
    name: 'the Plex token moves into a query string, where access logs would keep it',
    file: 'lib/plex.js',
    from: "    'X-Plex-Token': token,",
    to: '      query_token: `?X-Plex-Token=${token}`,',
  },
  {
    name: 'a redirect from the Plex host is followed to an unknown origin',
    file: 'lib/plex.js',
    from: "    redirect: 'error',",
    to: "    redirect: 'follow',",
  },
  {
    // The poster proxy forwards a caller-supplied path upstream, so this
    // allowlist is the whole of its SSRF defence.
    name: 'the thumb-path allowlist accepts anything',
    file: 'lib/plex.js',
    from: 'function isSafeThumbPath(value) {',
    to: 'function isSafeThumbPath(value) {\n  if (value) return true;',
  },
  {
    // Guarded structurally rather than by presence: an earlier draft of the
    // check looked only for the identifier and this mutation sailed past it.
    name: 'the poster proxy keeps the allowlist call but disables the branch',
    file: 'server.js',
    from: '  if (!plex.isSafeThumbPath(thumb)) {',
    to: '  if (false && !plex.isSafeThumbPath(thumb)) {',
  },
  {
    name: 'the poster proxy relays whatever the upstream returns, image or not',
    file: 'server.js',
    from: '    if (!/^image\\//i.test(type)) {',
    to: '    if (false) {',
  },
  {
    // The case the brief singled out. A title that exists in the data but is
    // not drawn must SAY so; collapsing it into the "no match" branch turns a
    // known gap into a false statement.
    name: 'a title present in data but not drawn is reported as an ordinary miss',
    file: 'public/js/app.js',
    from: "    if (result.status === 'unrendered') {",
    to: '    if (false) {',
  },
  {
    // A stand-in panel would make an absent poster indistinguishable from a
    // present one, which is precisely the dishonesty the brief forbade.
    name: 'a missing poster is given an opaque stand-in instead of staying hollow',
    file: 'public/js/galaxy3d.js',
    from: '    wireframe: true,',
    to: '    wireframe: false,',
  },
  {
    name: 'the camera flight ignores the reduced-motion preference',
    file: 'public/js/galaxy3d.js',
    from: "'(prefers-reduced-motion: reduce)'",
    to: "'(prefers-nothing: reduce)'",
  },
  {
    name: 'the collection lookup goes back to the endpoint that really returns 404',
    file: 'lib/plex.js',
    from: "'/library/sections/' + section.key + '/collections'",
    to: "'/library/sections/all/collections'",
  },
  {
    name: 'one unreadable section discards the sections that did answer',
    file: 'lib/plex.js',
    from: '  if (unreadable.length === sections.length) {',
    to: '  if (unreadable.length > 0) {',
  },
  {
    name: 'a partial library read reports itself as complete',
    file: 'lib/plex.js',
    from: '  return { collections, sections, unreadable, partial: unreadable.length > 0 };',
    to: '  return { collections, sections, unreadable, partial: false };',
  },
  {
    name: 'a collection reachable from two sections is counted twice',
    file: 'lib/plex.js',
    from: '      if (!ratingKey || !title || seen.has(ratingKey)) continue;',
    to: '      if (!ratingKey || !title) continue;',
  },
  {
    name: 'the items route claims a complete search it did not perform',
    file: 'server.js',
    from: '        searchComplete: !found.partial,',
    to: '        searchComplete: true,',
  },
  {
    name: 'an unread library section is reported as missing artwork instead',
    file: 'public/js/app.js',
    from: '    if (Number.isFinite(status.searchIncomplete) && status.searchIncomplete > 0) {',
    to: '    if (Number.isFinite(status.searchIncomplete) && status.searchIncomplete < 0) {',
  },
  {
    name: 'collection rows are read from Metadata only, the key the real server does not use',
    file: 'lib/plex.js',
    from: '    : Array.isArray(container.Directory) ? container.Directory',
    to: '    : Array.isArray(container.NotTheRealKey) ? container.NotTheRealKey',
  },
  {
    name: 'a container that claims rows but yields none is reported as an empty library',
    file: 'lib/plex.js',
    from: '  if (!rows.length && Number.isFinite(size) && size > 0) {',
    to: '  if (!rows.length && Number.isFinite(size) && size < 0) {',
  },
  {
    name: 'a collection Plex measured as empty is redrawn from the log count instead',
    file: 'public/js/galaxy3d.js',
    from: '        : (plexAnswered ? 0 : (Number.isFinite(col.itemCount) ? col.itemCount : 0));',
    to: '        : (Number.isFinite(col.itemCount) ? col.itemCount : 0);',
  },
  {
    name: 'the log and Plex disagreeing about a collection is not counted',
    file: 'public/js/galaxy3d.js',
    from: '      if (plexAnswered && !items.length &&',
    to: '      if (false && plexAnswered && !items.length &&',
  },
  {
    name: 'a collection Plex reports as empty is never mentioned on the page',
    file: 'public/js/app.js',
    from: '    if (Number.isFinite(status.emptyInPlex) && status.emptyInPlex > 0) {',
    to: '    if (Number.isFinite(status.emptyInPlex) && status.emptyInPlex < 0) {',
  },
];

for (const m of MUTATIONS) {
  const file = path.join(ROOT, m.file);
  const original = fs.readFileSync(file);
  const text = original.toString('utf8');
  const before = sha(original);

  // The search must be asserted to have found something. A mutation that
  // silently applies nothing produces a green run, which would be recorded
  // here as "the guard failed to notice" when in fact nothing was broken --
  // exactly the wrong conclusion, drawn confidently.
  const hits = text.split(m.from).length - 1;
  ok(hits === 1, `mutation target is present exactly once in ${m.file}: ${m.name}`,
    `found ${hits} occurrence(s) of the anchor`);
  if (hits !== 1) continue;

  let result;
  try {
    writeMutation(file, text.replace(m.from, m.to), { restoreTo: original });
    result = runGuard();
  } finally {
    // `finally` only guarantees the restore is ATTEMPTED. restoreFile retries
    // the write, reads it back, and exits non-zero naming the repair command
    // if the bytes still are not on disk -- because on a OneDrive-synced
    // Windows checkout this write is itself what throws.
    restoreFile(file, original);
  }

  ok(result.status !== 0, `the guard goes RED when: ${m.name}`,
    'the suite passed against broken code');
  ok(sha(fs.readFileSync(file)) === before,
    `${m.file} is restored byte-identically (sha256) after: ${m.name}`);
}

// One last full run, so the file the next reader picks up is provably the file
// the baseline was measured against.
const after = runGuard();
ok(after.status === 0, 'the guard is GREEN again once every mutation is reverted',
  after.out.split('\n').filter(l => l.includes('\u2717')).join('\n      '));

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
