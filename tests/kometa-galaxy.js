// Regression probe for the Kometa Media Galaxy: the per-collection parser, the
// route that exposes it, and the star map that draws it.
//
// The defect this feature had to fix is worth naming, because it is the reason
// the guard below looks the way it does. lib/kometaLog.js has parsed collection
// NAMES since it was written -- they sat in `acc.collections`, a Set -- and the
// only thing that ever reached a client was `collections: <count>`. A map of
// collections was impossible to draw not because the data was missing but
// because it was thrown away one line before the wire.
//
// So the first thing asserted here is that the old contract still holds. The
// count is what the Activity tab renders and what tests/kometa-log.js pins to
// exact numbers; a change that surfaced the names by REPLACING the count would
// have shipped a galaxy and broken a stat card, and nothing in the diff would
// have looked wrong.
//
// The second thing asserted is honesty of the map itself. A star map is an
// unusually easy place to fabricate: scattering background stars for
// atmosphere, sizing stars by an invented "popularity", or padding a
// two-event collection out into a seven-star shape all produce something that
// looks better and means less. Kometa's log records no per-collection item
// counts, so every one of those would be a plausible value drawn over an
// absent measurement. The source-level section refuses them mechanically.
//
// This guard can be born vacuous, which is the trap worth naming. Every
// source-level assertion here is a search, and a search that matches nothing
// returns the same zero whether the rule is honoured or the pattern is wrong.
// So each one asserts THAT IT FOUND SOMETHING before it judges what it found,
// and the fixtures are size-checked before they are parsed.
//
// Run: node tests/kometa-galaxy.js

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const log = require(path.join(ROOT, 'lib/kometaLog.js'));
const { stripComments } = require('./helpers/stripComments.js');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function same(actual, expected, name) {
  let good = true;
  try { assert.deepStrictEqual(actual, expected); } catch { good = false; }
  ok(good, name, `expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`);
}

console.log('\nkometa media galaxy\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Layer 0 -- the vacuity floor.
//
// Nothing below means anything if the inputs are empty. A parser that finds
// zero collections in an empty file is indistinguishable from a parser that
// finds zero in a real one, and a regex that matches nothing in an unread file
// passes every source rule by default.
// ---------------------------------------------------------------------------

function readFixture(name) {
  return fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8').split(/\r?\n/).filter(Boolean);
}

const FULL = readFixture('kometa-fullrun-excerpt.log');
const OVERLAYS = readFixture('kometa-meta-excerpt.log');
const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const libSrc = fs.readFileSync(path.join(ROOT, 'lib/kometaLog.js'), 'utf8');

ok(FULL.length > 30, 'the full-run fixture has lines to parse', `got ${FULL.length}`);
ok(OVERLAYS.length > 30, 'the overlays-only fixture has lines to parse', `got ${OVERLAYS.length}`);
ok(appSrc.length > 100000, 'public/js/app.js was read', `got ${appSrc.length} bytes`);
ok(cssSrc.length > 100000, 'public/css/style.css was read', `got ${cssSrc.length} bytes`);
ok(serverSrc.length > 100000, 'server.js was read', `got ${serverSrc.length} bytes`);
ok(libSrc.length > 5000, 'lib/kometaLog.js was read', `got ${libSrc.length} bytes`);

function parse(lines) {
  const acc = log.createStats();
  for (const line of lines) log.accumulateLine(acc, line);
  return acc;
}

const fullAcc = parse(FULL);
const overlaysAcc = parse(OVERLAYS);
const fullRuns = log.finalizeCollections(fullAcc);

ok(fullRuns.length > 0,
  'the full run yields collections at all -- without this every assertion below is vacuous',
  `got ${fullRuns.length}`);

// ---------------------------------------------------------------------------
// Layer 1 -- the OLD contract, unchanged.
//
// tests/kometa-log.js spreads `acc.collections` and asserts the resulting
// ORDER, and reads `stats.collections` as a number. Both are load-bearing for
// the Activity tab's stat card. Re-asserted here so that a future change to
// the galaxy that quietly repurposes either one fails in the galaxy's own
// suite rather than only in a file nobody expects to be reading.
// ---------------------------------------------------------------------------

ok(fullAcc.collections instanceof Set, 'acc.collections is still a Set');
same([...fullAcc.collections], [
  'Audio Language Collections',
  'Resolution Collections',
  'Special Collections',
  'Franchise Collections',
  'Favourite Actor Collections',
], 'acc.collections still spreads to the announced names, in order');

eq(typeof log.finalizeStats(fullAcc).collections, 'number',
  'stats.collections is still a NUMBER, not the list -- the stat card renders it directly');
eq(log.finalizeStats(fullAcc).collections, 5, 'stats.collections is still exactly five');
eq(log.finalizeStats(overlaysAcc).collections, 0,
  'an overlays-only run still counts zero collections');

// ---------------------------------------------------------------------------
// Layer 2 -- the per-collection detail, against the real logs.
// ---------------------------------------------------------------------------

same(fullRuns.map(c => c.name), [...fullAcc.collections],
  'finalizeCollections returns exactly the names the Set holds, in the same order');

same(fullRuns.map(c => c.status), [
  'finished', 'finished', 'finished', 'finished', 'unfinished',
], 'status distinguishes a collection that finished from one that only started');

const audio = fullRuns.find(c => c.name === 'Audio Language Collections');
eq(audio.startedAt, '2026-08-31 05:00:42', 'a start timestamp is read from the Running line');
eq(audio.finishedAt, '2026-08-31 05:00:42', 'a finish timestamp is read from the Finished line');
eq(audio.durationSeconds, 0, 'a duration is computed when both stamps are present');

// The unfinished case. This used to be read off "MovieCustom-Separators", which
// was never a collection at all -- it is a collection FILE, and it looked
// unfinished only because Kometa never emits a "Finished" line for a file. The
// property under test is real, so it is now read off a real collection that the
// run genuinely did not finish.
const separators = fullRuns.find(c => c.name === 'Favourite Actor Collections');
eq(separators.finishedAt, null,
  'a collection Kometa never finished has NO finish time -- not an empty string, not the start time');
eq(separators.durationSeconds, null,
  'and no duration, rather than a plausible zero');
eq(separators.status, 'unfinished',
  'an unfinished collection is reported as unfinished, not rounded up to finished');

same(log.finalizeCollections(overlaysAcc), [],
  'an overlays-only run yields no collection records, because it builds none');

// ---------------------------------------------------------------------------
// Layer 3 -- positional attribution, stated as exactly what it is.
//
// An error is attributed to the collection block it sat inside. That is a
// claim about position in the file and nothing more, and the UI copy says so.
// The cases that matter are the boundaries: before the first block, and after
// a block has closed.
// ---------------------------------------------------------------------------

const SYNTH = [
  '[2026-09-01 05:00:01,000] [kometa.py:1] [ERROR]   | Plex Error: before any collection |',
  '[2026-09-01 05:00:02,000] [kometa.py:2] [INFO]    |===== Running Alpha Collection =====|',
  '[2026-09-01 05:00:03,000] [kometa.py:3] [WARNING] | something inside Alpha |',
  '[2026-09-01 05:00:04,000] [kometa.py:4] [ERROR]   | something else inside Alpha |',
  '[2026-09-01 05:00:09,000] [kometa.py:5] [INFO]    |     Finished Alpha Collection     |',
  '[2026-09-01 05:00:10,000] [kometa.py:6] [ERROR]   | after Alpha closed, inside nothing |',
  '[2026-09-01 05:00:11,000] [kometa.py:7] [INFO]    |===== Running Beta Collection  =====|',
];
const synth = log.finalizeCollections(parse(SYNTH));

eq(synth.length, 2, 'the synthetic log yields its two collections');
const alpha = synth.find(c => c.name === 'Alpha');
eq(alpha.errors, 1, 'an error inside a collection block is attributed to it');
eq(alpha.warnings, 1, 'a warning inside a collection block is attributed to it');
eq(alpha.durationSeconds, 7, 'duration is the difference between the two stamps');
const beta = synth.find(c => c.name === 'Beta');
eq(beta.errors, 0,
  'an error logged BEFORE a collection opened is not attributed to it');
eq(beta.warnings, 0, 'and neither is a warning');
same(alpha.events.map(e => e.kind), ['start', 'warning', 'error', 'finish'],
  'the events are the real log lines, in the order the log recorded them');
eq(beta.events.length, 1,
  'a collection with only a start has exactly ONE event -- it is not padded into a shape');

// The line that sat between two blocks belongs to neither. Counting it twice,
// or silently assigning it to the next collection to open, would be an
// invented association.
eq(synth.reduce((n, c) => n + c.errors, 0), 1,
  'the error logged between two blocks is attributed to no collection at all');

// ---------------------------------------------------------------------------
// Layer 4 -- the caps, and the fact that they are reported.
// ---------------------------------------------------------------------------

ok(log.MAX_COLLECTION_EVENTS > 0, 'a per-collection event cap exists and is exported');

const noisy = ['[2026-09-01 05:00:00,000] [k.py:1] [INFO] |== Running Noisy Collection ==|'];
for (let i = 0; i < log.MAX_COLLECTION_EVENTS + 50; i++) {
  noisy.push(`[2026-09-01 05:00:01,000] [k.py:2] [WARNING] | noise ${i} |`);
}
const noisyRun = log.finalizeCollections(parse(noisy))[0];
eq(noisyRun.events.length, log.MAX_COLLECTION_EVENTS,
  'events stop at the cap rather than growing without limit');
eq(noisyRun.eventsTruncated, true,
  'and the record SAYS it was cut -- a shortened list and a short one must not look alike');
eq(noisyRun.warnings, log.MAX_COLLECTION_EVENTS + 50,
  'the counts are not capped, only the drawn events: the number stays true');

eq(log.collectionDuration('2026-09-01 05:00:00', null), null,
  'a missing stamp yields no duration');
eq(log.collectionDuration(null, '2026-09-01 05:00:00'), null,
  'and so does a missing start');
eq(log.collectionDuration('2026-09-01 05:00:10', '2026-09-01 05:00:00'), null,
  'a negative interval is not measurable and is reported as absent, not as a number');
eq(log.collectionDuration('2026-09-01 05:00:00', '2026-09-01 05:01:55'), 115,
  'a real interval is returned in seconds');

// ---------------------------------------------------------------------------
// Layer 5 -- the geometry, executed rather than eyeballed.
//
// The layout functions are pure and self-contained precisely so they can be
// lifted out of the browser file and run here. A star map that reshuffles on
// every reload is not navigable, which is the one property the feature was
// asked for, so determinism is asserted by running it.
// ---------------------------------------------------------------------------

function sliceFunction(src, name) {
  const at = src.indexOf(`function ${name}(`);
  if (at < 0) return null;
  const open = src.indexOf('{', at);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  return null;
}

const GEOMETRY = ['kometaGalaxyHash', 'kometaGalaxyPoint', 'kometaGalaxyStar',
  'kometaGalaxySpread', 'kometaGalaxyRoom', 'kometaGalaxyLongest',
  'kometaGalaxyMagnitude', 'kometaGalaxyLargest', 'kometaGalaxyLabelled'];
const geometrySrc = GEOMETRY.map(n => sliceFunction(appSrc, n));
ok(geometrySrc.every(Boolean),
  'every galaxy geometry function was located in app.js',
  GEOMETRY.filter((n, i) => !geometrySrc[i]).join(', ') || '');

const geom = new Function(
  `${geometrySrc.join('\n')}\nreturn { kometaGalaxyHash, kometaGalaxyPoint, kometaGalaxyStar, ` +
  'kometaGalaxySpread, kometaGalaxyRoom, kometaGalaxyLongest, ' +
  'kometaGalaxyMagnitude, kometaGalaxyLargest, kometaGalaxyLabelled };')();

eq(typeof geom.kometaGalaxyHash('Franchise Collections'), 'number', 'the hash returns a number');
eq(geom.kometaGalaxyHash('Franchise Collections'), geom.kometaGalaxyHash('Franchise Collections'),
  'the hash is stable for the same input');
ok(geom.kometaGalaxyHash('a') !== geom.kometaGalaxyHash('b'),
  'the hash separates two different names');

const NAMES = [...fullAcc.collections];
function skyOf() {
  return NAMES.map((name, i) => {
    const p = geom.kometaGalaxyPoint(name, i, NAMES.length);
    const s = geom.kometaGalaxyStar(name, 0);
    return [p.x, p.y, s.dx, s.dy].join(',');
  }).join('|');
}
const firstSky = skyOf();
let stable = true;
for (let i = 0; i < 100; i++) if (skyOf() !== firstSky) { stable = false; break; }
ok(stable, 'the same collections produce a byte-identical sky across 100 renders');

ok(NAMES.every((name, i) => {
  const p = geom.kometaGalaxyPoint(name, i, NAMES.length);
  return isFinite(p.x) && isFinite(p.y);
}), 'every constellation lands on a finite coordinate');

const distinct = new Set(NAMES.map((name, i) => {
  const p = geom.kometaGalaxyPoint(name, i, NAMES.length);
  return `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
}));
eq(distinct.size, NAMES.length, 'no two collections are drawn on top of each other');

const a0 = geom.kometaGalaxyStar('Alpha', 0);
const a1 = geom.kometaGalaxyStar('Alpha', 1);
ok(a0.dx !== a1.dx || a0.dy !== a1.dy,
  'two events of the same collection are offset to different points');
ok(geom.kometaGalaxyPoint('Alpha', 0, 6).x !== geom.kometaGalaxyPoint('Beta', 0, 6).x ||
   geom.kometaGalaxyPoint('Alpha', 0, 6).y !== geom.kometaGalaxyPoint('Beta', 0, 6).y,
  'two different names at the same index draw different constellations');

// ---- duration is the one magnitude in the sky, and it has to be a real one ----
eq(geom.kometaGalaxySpread(null, 100), 1,
  'a collection with no measured duration gets the base spread, not a middling plausible one');
eq(geom.kometaGalaxySpread(undefined, 100), 1, 'an absent duration is treated the same way');
eq(geom.kometaGalaxySpread(50, 0), 1,
  'with nothing to scale against every constellation keeps the base spread');
eq(geom.kometaGalaxySpread(0, 100), 1, 'a zero-second collection sits at the bottom of the scale');
ok(geom.kometaGalaxySpread(100, 100) > geom.kometaGalaxySpread(10, 100),
  'a longer collection is spread wider than a shorter one');
ok(geom.kometaGalaxySpread(10, 100) > geom.kometaGalaxySpread(0, 100),
  'and the scale is not flat between the extremes');
eq(geom.kometaGalaxySpread(500, 100), geom.kometaGalaxySpread(100, 100),
  'a duration beyond the longest is clamped rather than flying off the scale');
eq(geom.kometaGalaxySpread(50, 100), geom.kometaGalaxySpread(50, 100),
  'the spread is stable for the same input');

// An unmeasured collection must be indistinguishable from the FLOOR of the
// scale and never from the middle -- that is what makes the dashed join the
// only thing carrying the difference, and why the renderer must draw it.
eq(geom.kometaGalaxySpread(null, 100), geom.kometaGalaxySpread(0, 100),
  'unmeasured is drawn at the floor of the scale, where a dashed join distinguishes it');

const star0 = geom.kometaGalaxyStar('Alpha', 1, 1);
const star2 = geom.kometaGalaxyStar('Alpha', 1, 2);
ok(Math.abs(star2.dx) > Math.abs(star0.dx) || Math.abs(star2.dy) > Math.abs(star0.dy),
  'the spread actually moves the star further out rather than being accepted and ignored');
const starDefault = geom.kometaGalaxyStar('Alpha', 1);
eq(starDefault.dx, star0.dx, 'an omitted spread falls back to the base figure');

eq(geom.kometaGalaxyLongest([]), 0, 'an empty sky has no longest duration');
eq(geom.kometaGalaxyLongest([{ durationSeconds: null }, { durationSeconds: null }]), 0,
  'a run where nothing was measured reports 0, which is the signal the dimension is absent');
eq(geom.kometaGalaxyLongest([{ durationSeconds: 3 }, { durationSeconds: null }, { durationSeconds: 41 }]), 41,
  'the longest measured duration is found past the unmeasured ones');

// ---------------------------------------------------------------------------
// Layer 6 -- the animation budget, executed against the real renderer.
//
// The budget exists because 12000 animated stars measured 5 fps in a browser
// against 54 fps for the same 12000 held still. What makes it admissible is
// that it removes decoration and nothing else, so the assertions below check
// BOTH halves: that the twinkle stops, and that every star survives it.
// ---------------------------------------------------------------------------

const RENDER_DEPS = [
  'KOMETA_GALAXY_W', 'KOMETA_GALAXY_H', 'KOMETA_GALAXY_LABEL_LIMIT',
  'KOMETA_GALAXY_ANIMATE_LIMIT', 'KOMETA_GALAXY_TOP_LABELS',
];
const constSrc = RENDER_DEPS.map((n) => {
  const m = appSrc.match(new RegExp(`^  const ${n} = .*$`, 'm'));
  return m ? m[0] : null;
});
ok(constSrc.every(Boolean),
  'every galaxy budget constant was located in app.js',
  RENDER_DEPS.filter((n, i) => !constSrc[i]).join(', ') || '');

const RENDER_FNS = [
  'kometaGalaxyStatusLabel', 'kometaGalaxyDuration', 'kometaGalaxyConstellation',
  'kometaGalaxyCamera', 'kometaGalaxyDetail', 'kometaGalaxySearchNotice',
  'kometaGalaxyPosterNote', 'kometaRenderGalaxy', 'kometaGalaxyMoviePanel', 'kometaPlexWatchUrl',
];
const renderFnSrc = RENDER_FNS.map(n => sliceFunction(appSrc, n));
ok(renderFnSrc.every(Boolean),
  'every galaxy render function was located in app.js',
  RENDER_FNS.filter((n, i) => !renderFnSrc[i]).join(', ') || '');

const eventConstSrc = (() => {
  const from = appSrc.indexOf('  const KOMETA_GALAXY_EVENT = {');
  const to = appSrc.indexOf('\n  };', from);
  return from >= 0 && to > from ? appSrc.slice(from, to + 5) : null;
})();
ok(eventConstSrc, 'the galaxy event table was located in app.js');

const renderState = {
  galaxyConfigured: true, galaxyLoaded: true, galaxyLoading: false,
  galaxyLog: 'meta.log', galaxyCollections: [], galaxySelected: null,
  galaxyTruncated: false, galaxyMaxCollections: 0,
  galaxy3D: false, galaxyPlex: null, galaxyQuery: '', galaxySearchResult: null,
};
const render = new Function('kometaState', 'escapeHtml', 'kometaUnconfigured',
  [constSrc.join('\n'), eventConstSrc, geometrySrc.join('\n'), renderFnSrc.join('\n')].join('\n') +
  '\nreturn kometaRenderGalaxy;')(
  renderState,
  (s) => String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  () => '<div class="kmt-empty"></div>');

const widgetMovie = {
  title: 'Widget <movie>', year: 2024, duration: 6000000, rating: 8.1,
  studio: 'Studio', directors: ['Director'], genres: ['Drama'], collections: ['Collection'],
  library: 'Movies', summary: 'Full popup detail', plexUrl: 'https://app.plex.tv/desktop/#!/details/1',
};
const widgetModel = {
  galaxy3D: true, galaxyCollections: [{ name: 'Movies', items: [widgetMovie] }],
  galaxyStats: { totalMovies: 1, libraryCount: 1 }, galaxyMovie: widgetMovie, galaxyQuery: 'Widget',
};
const originalState = JSON.stringify(renderState);
const widgetHtml = render(widgetModel);
ok(['Widget &lt;movie&gt;', 'Full popup detail', '100 min', '8.1 / 10', 'Director', 'Studio',
  'Drama', 'Collection', 'Open in Plex', 'data-kmt-movie-close', 'data-kmt-galaxy-control="center"']
  .every(text => widgetHtml.includes(text)), 'widget model uses the complete section controls and movie popup');
eq(JSON.stringify(renderState), originalState, 'rendering a widget does not overwrite the main section state');
const otherHtml = render({ ...widgetModel, galaxyMovie: { title: 'Other instance', plexUrl: 'javascript:alert(1)' } });
ok(otherHtml.includes('Other instance') && !otherHtml.includes('javascript:') && !otherHtml.includes('Full popup detail'),
  'independent widget details cannot leak another selection or unsafe Plex links');
const cameraControl = new Function(sliceFunction(appSrc, 'kometaGalaxyControl') + ';return kometaGalaxyControl;')();
const cameraCalls = [];
const camera = {
  rotateBy: value => cameraCalls.push(['rotate', value]),
  zoomBy: value => cameraCalls.push(['zoom', value]),
  resetView: () => cameraCalls.push(['reset']),
};
for (const action of ['rotate-left', 'rotate-right', 'zoom-in', 'zoom-out', 'center']) {
  cameraControl(camera, action, () => cameraCalls.push(['clear']));
}
same(cameraCalls, [['rotate', -Math.PI / 12], ['rotate', Math.PI / 12], ['zoom', .78],
  ['zoom', 1.28], ['reset'], ['clear']], 'widget and section camera controls share exact movement and reset semantics');

function skyWith(collections, eventsEach, durationOf, itemsOf) {
  renderState.galaxyCollections = Array.from({ length: collections }, (unused, i) => ({
    name: 'Collection ' + i,
    order: i,
    status: 'finished',
    errors: 0,
    warnings: 0,
    durationSeconds: durationOf ? durationOf(i) : 10,
    // Absent rather than zero when no generator is given, because that is what
    // the parser produces for a collection the summary never listed, and a sky
    // built on zeros would not exercise the unsized path at all.
    itemCount: itemsOf ? itemsOf(i) : null,
    itemsAdded: null,
    itemsUnchanged: null,
    itemsRemoved: null,
    events: Array.from({ length: eventsEach }, (unused2, e) => ({
      kind: e === 0 ? 'start' : (e === eventsEach - 1 ? 'finish' : 'warning'),
      at: null,
    })),
  }));
  return render();
}

const LIMIT = Number((constSrc[3].match(/=\s*(\d+)/) || [])[1]);
ok(Number.isInteger(LIMIT) && LIMIT > 0, 'the animation limit parsed as a positive integer', String(LIMIT));

const smallStars = 6 * 6;
const small = skyWith(6, 6);
ok(small.includes('class="kmt-galaxy"'), 'a small sky renders the galaxy container');
ok(!small.includes('kmt-galaxy is-still'),
  'a sky under the animation limit keeps the twinkle', `${smallStars} stars vs limit ${LIMIT}`);
eq((small.match(/kmt-galaxy-star/g) || []).length, smallStars,
  'a small sky draws one star per logged event');

const bigCollections = Math.ceil((LIMIT + 1) / 6);
const big = skyWith(bigCollections, 6);
ok(big.includes('kmt-galaxy is-still'),
  'a sky over the animation limit is rendered still',
  `${bigCollections * 6} stars vs limit ${LIMIT}`);
eq((big.match(/kmt-galaxy-star/g) || []).length, bigCollections * 6,
  'the still sky still draws every single star -- the budget costs decoration, not data');
ok(big.includes(String(bigCollections * 6) + ' stars'),
  'the still sky states how many stars it drew rather than going quiet about it');

// The boundary itself: exactly at the limit is still animated, one past it is not.
const atLimit = skyWith(LIMIT, 1);
ok(!atLimit.includes('kmt-galaxy is-still'),
  'exactly at the limit the sky is still animated');
const overLimit = skyWith(LIMIT + 1, 1);
ok(overLimit.includes('kmt-galaxy is-still'),
  'one star past the limit the animation stops');

// ---- the label clears its own constellation, at every scale ----
// A fixed offset from the centre put a name straight through the stars of a
// long-running collection, because duration spreads the figure wider.
const labelled = skyWith(6, 4, i => (i + 1) * 40);
const groups = labelled.split('<g class="kmt-galaxy-group').slice(1);
eq(groups.length, 6, 'the labelled sky rendered one group per collection');
let labelsClear = 0;
for (const g of groups) {
  const starYs = [...g.matchAll(/class="kmt-galaxy-star[^"]*" cx="[-\d.]+" cy="([-\d.]+)"/g)]
    .map(m => Number(m[1]));
  const label = g.match(/class="kmt-galaxy-label" x="[-\d.]+" y="([-\d.]+)"/);
  if (!label || !starYs.length) continue;
  const gap = Number(label[1]) - Math.max(...starYs);
  if (gap > 0 && gap <= 20) labelsClear++;
}
eq(labelsClear, 6,
  'every label sits just below its own lowest star -- clear of the figure, not adrift from it');

renderState.galaxyCollections = [];
renderState.galaxySelected = null;

// ---- the invisible hit target ----
const hits = [...labelled.matchAll(/class="kmt-galaxy-hit" cx="[-\d.]+" cy="[-\d.]+" r="([\d.]+)"/g)]
  .map(m => Number(m[1]));
eq(hits.length, 6, 'every constellation gets a hit target, so none is unclickable');
ok(hits.every(r => r >= 12), 'each hit target is at least as large as the padding it promises',
  JSON.stringify(hits));
ok(/\.kmt-galaxy-hit\s*\{[^}]*fill:\s*transparent/.test(cssSrc),
  'the hit target never paints, so it cannot be mistaken for a star');

// ---- room is a display scale, and must behave like one ----
ok(geom.kometaGalaxyRoom(6) > geom.kometaGalaxyRoom(600),
  'a sparse sky draws larger figures than a crowded one');
eq(geom.kometaGalaxyRoom(6), geom.kometaGalaxyRoom(6), 'the room scale is stable for the same count');
ok(geom.kometaGalaxyRoom(100000) >= 0.6,
  'the room scale has a floor, so a huge sky does not collapse every figure to a dot');
ok(geom.kometaGalaxyRoom(1) <= 3,
  'and a ceiling, so one collection does not fill the sky with a single sprawling figure');

renderState.galaxyCollections = [];
renderState.galaxySelected = null;

// ---- the duration dimension, through the real renderer ----
const measuredSky = skyWith(4, 2, i => (i + 1) * 30);
eq((measuredSky.match(/is-unmeasured/g) || []).length, 0,
  'a run where every collection was measured draws no dashed joins');
ok(/the longest in this run took 2m 0s/.test(measuredSky),
  'the sky still states the longest duration, so that scale is not a mystery either',
  measuredSky.slice(measuredSky.indexOf('longest in this run'),
    measuredSky.indexOf('longest in this run') + 120));

const mixedSky = skyWith(4, 2, i => (i === 1 ? null : 30));
eq((mixedSky.match(/is-unmeasured/g) || []).length, 1,
  'the one collection with no measured duration is the one drawn dashed');
ok(mixedSky.includes('1 of these 4 collections has no measured duration'),
  'and the sky counts it out loud rather than letting it pass as a quick run');

const unmeasuredSky = skyWith(3, 2, () => null);
eq((unmeasuredSky.match(/is-unmeasured/g) || []).length, 3,
  'a run with no measured durations at all draws every join dashed');
ok(unmeasuredSky.includes('No collection in this run recorded both a start and a finish time'),
  'and says so, instead of presenting a flat sky as if every collection took the same time');
ok(!/relative to the\s+longest collection in this run \(/.test(unmeasuredSky),
  'and does not quote a longest duration it does not have');

// ---------------------------------------------------------------------------
// Layer 6b -- SIZE. The dimension the galaxy was missing.
//
// The reported complaint was that a very large collection did not stand out.
// It could not: nothing in the old encoding represented how much a collection
// holds. Duration was the only magnitude, so a 47-film collection that
// processed quickly drew smaller than a 2-film one that took a while. These
// checks pin the new magnitude to item count and, just as importantly, pin the
// floor so that "size unknown" can never be mistaken for "size small".
// ---------------------------------------------------------------------------

const mag = geom.kometaGalaxyMagnitude;

// ---- the parsed item counts, against the summary fixture ----
// This fixture is SYNTHETIC and says so on its first line. It was written from
// Kometa 2.4.8's own print_status()/logger.separator() source rather than
// captured from a run, because neither real fixture in this repo runs far
// enough to include the end-of-run summary table -- which is precisely why the
// first investigation of this bug wrongly concluded the log carried no counts
// at all. It is evidence about the FORMAT, not about any particular run.
const SUMMARY = readFixture('kometa-summary-synthetic.log');
ok(SUMMARY.length > 10, 'the summary fixture has lines to parse', `got ${SUMMARY.length}`);
const summaryRuns = log.finalizeCollections(parse(SUMMARY));
const byName = (n) => summaryRuns.find(c => c.name === n);

ok(summaryRuns.length > 0, 'the summary fixture yields collections at all');
eq(byName('Marvel Cinematic Universe').itemCount, 47,
  'the summary row is read as a real item count -- kept plus added, not the number of log lines');
eq(byName('Marvel Cinematic Universe').itemsUnchanged, 44, 'the "kept" column is read');
eq(byName('Marvel Cinematic Universe').itemsAdded, 3, 'the "added" column is read');
eq(byName('Marvel Cinematic Universe').itemsRemoved, 1, 'and the "removed" column is read');
eq(byName('Star Wars Saga').itemCount, 11, 'a second collection gets its own count, not the first one\u2019s');
eq(byName('Tiny Shorts').itemCount, 2, 'and a genuinely small collection is genuinely small');

// The honesty case, and the whole reason the parser uses null. A collection the
// summary never listed must come back absent -- not 0, which would render
// identically to the empty collection above and to a real count of zero.
const oddity = byName('Unsummarised Oddity');
ok(oddity, 'the fixture contains a collection that the summary table never lists');
eq(oddity.itemCount, null,
  'a collection absent from the summary has NO item count -- null, not a plausible zero');
eq(oddity.itemsAdded, null, 'and no added count');
eq(oddity.itemsUnchanged, null, 'and no kept count');

// Negatives, each with the line proved present so the assertion is not passing
// on an input that simply is not there.
ok(!summaryRuns.some(c => c.name === 'MovieCustom-Separators'),
  'a "Collection File" line in the summary fixture is not counted as a collection');
ok(SUMMARY.some(l => /MovieCustom-Separators Collection File/.test(l)),
  'POSITIVE CONTROL: that Collection File line really is in the fixture');
ok(!summaryRuns.some(c => c.name === 'Weekend Watchlist'),
  'a row from the PLAYLISTS summary table is not counted as a collection');
ok(SUMMARY.some(l => /\| Weekend Watchlist\s+\|/.test(l)),
  'POSITIVE CONTROL: that playlist row really is in the fixture');

// --- the playlist guard itself ---------------------------------------------
// The `!acc.inPlaylistSummary` guard in accumulateLine had ZERO coverage: it
// could be deleted and every suite stayed green. Both of its jobs are pinned
// here, because they fail in different ways.
//
// Job 1: a playlist row must not corrupt a COLLECTION that happens to share
// its name. Kometa's print_status() runs for playlists too (kometa.py:996),
// and a user may legitimately have a playlist and a collection called the same
// thing. Measured with the guard deleted, "Tiny Shorts" went from 2 items to
// 77 -- the playlist's numbers silently replacing the collection's, which is
// exactly the wrong-magnitude fault this whole encoding exists to avoid.
const tiny = byName('Tiny Shorts');
ok(tiny, 'the fixture has a collection whose name a playlist also uses');
eq(log.collectionItemCount(tiny), 2,
  'a playlist row does NOT overwrite the item count of a collection sharing its name');
eq(tiny.itemsAdded, 0, 'the collision leaves the collection\u2019s added count alone');
eq(tiny.itemsUnchanged, 2, 'the collision leaves the collection\u2019s kept count alone');
ok(SUMMARY.some(l => /\| Tiny Shorts\s+\|\s+7 \|\s+70 \|/.test(l)),
  'POSITIVE CONTROL: the colliding playlist row really is in the fixture, with different numbers');

// Job 2: summaryOnlyCollections is the diagnostic that reveals names this
// parser did not understand. Every playlist row would inflate it, which would
// defeat the diagnostic's whole purpose -- a permanently non-zero counter
// reports nothing. It must be 0 on a fixture whose collections all matched.
const summaryAcc = parse(SUMMARY);
eq(summaryAcc.summaryOnlyCollections, 0,
  'playlist rows do NOT inflate summaryOnlyCollections, which would blunt the gap diagnostic');
ok(SUMMARY.some(l => /Playlists Summary/.test(l)),
  'POSITIVE CONTROL: the Playlists Summary banner really is in the fixture');
ok(SUMMARY.filter(l => /\[kometa\.py:975\]/.test(l)).length >= 5,
  'POSITIVE CONTROL: there are enough summary rows for the counter to have been inflated');

eq(mag(null, 47), 1, 'an unknown item count draws at exactly the base magnitude');
eq(mag(undefined, 47), 1, 'and so does an undefined one');
eq(mag(0, 47), 1, 'a collection the summary says is EMPTY also draws at the base magnitude');
ok(mag(47, 47) > mag(2, 47),
  'a 47-item collection draws larger than a 2-item one',
  `${mag(47, 47)} vs ${mag(2, 47)}`);
// A bare `>` is not enough and a weaker version of this check let a flattened
// coefficient through: 1.0200 > 1.0041 is perfectly true and completely
// invisible on screen. The reported complaint was that a big collection did not
// STAND OUT, so the guard has to pin a difference large enough to see.
ok(mag(47, 47) >= 2 * mag(null, 47),
  'and at least twice the base magnitude, so the difference is visible and not merely arithmetic',
  `${mag(47, 47)} vs base ${mag(null, 47)}`);
ok(mag(47, 47) / mag(2, 47) > 1.5,
  'the largest collection is more than half again the size of a small one',
  `ratio ${(mag(47, 47) / mag(2, 47)).toFixed(3)}`);
ok(mag(47, 47) > mag(0, 47),
  'and larger than an empty one -- the whole point of the change');
// The floor is load-bearing. If an unknown count were mapped anywhere above the
// floor it would render as a positive claim about a quantity nobody measured.
ok(mag(null, 47) <= mag(1, 47),
  'an unknown count never draws larger than the smallest KNOWN collection, so it ' +
  'cannot masquerade as a measurement');
eq(mag(47, 0), 1,
  'when NO collection in the run has a count, every magnitude collapses to the base ' +
  'rather than dividing by a largest that does not exist');

eq(geom.kometaGalaxyLargest([]), 0, 'an empty sky has no largest collection');
eq(geom.kometaGalaxyLargest([{ itemCount: null }, { itemCount: null }]), 0,
  'a sky where nothing was counted reports 0 largest, which is the "absent" signal');
eq(geom.kometaGalaxyLargest([{ itemCount: 2 }, { itemCount: 47 }, { itemCount: null }]), 47,
  'and otherwise reports the real maximum, ignoring the uncounted');

// Through the real renderer, end to end.
const sizedSky = skyWith(4, 2, () => 30, i => [2, 47, 9, null][i]);
eq((sizedSky.match(/kmt-galaxy-unsized/g) || []).length, 1,
  'exactly the one collection with no item count gets the dashed unsized ring');
ok(sizedSky.includes('1 of these 4 collections has no item count'),
  'and the sky says so out loud rather than letting it pass as a small collection');
ok(/how many items the collection\s+holds/.test(sizedSky),
  'the sky states that size means items held, so the reader is not left to guess');
ok(sizedSky.includes('(47 items)'),
  'and names the largest collection the scale is relative to');

const unsizedSky = skyWith(3, 2, () => 30, () => null);
eq((unsizedSky.match(/kmt-galaxy-unsized/g) || []).length, 3,
  'a run with no item counts at all draws every constellation with the unsized ring');
ok(unsizedSky.includes('No collection in this run has an item count'),
  'and says the whole dimension is missing rather than drawing a flat sky as if ' +
  'every collection were the same size');
ok(!/\(\d+ items\)/.test(unsizedSky),
  'and does not quote a largest item count it does not have');

// ---- the label rule: the biggest stay named above the limit ----
// This is the second half of "I cannot find Marvel". Even once it is drawn
// large, the old rule hid EVERY name above 40 collections, so the biggest thing
// on screen was still anonymous.
const LABEL_LIMIT = Number((constSrc[2].match(/=\s*(\d+)/) || [])[1]);
const TOP = Number((constSrc[4].match(/=\s*(\d+)/) || [])[1]);
ok(Number.isInteger(LABEL_LIMIT) && LABEL_LIMIT > 0,
  'the label limit parsed as a positive integer', String(LABEL_LIMIT));
ok(Number.isInteger(TOP) && TOP > 0 && TOP < LABEL_LIMIT,
  'the top-label budget parsed as a positive integer below the limit', String(TOP));

const crowded = skyWith(LABEL_LIMIT + 5, 1, () => 30, i => i + 1);
const crowdedLabels = (crowded.match(/class="kmt-galaxy-label"/g) || []).length;
eq(crowdedLabels, TOP,
  'above the label limit exactly the top-N largest keep their names',
  `${crowdedLabels} labels vs budget ${TOP}`);
// Which N matters, not just how many. The largest counts are the highest
// indices, so the highest-numbered collections must be the named ones.
const biggest = 'Collection ' + (LABEL_LIMIT + 4);
ok(crowded.includes('>' + biggest + '</text>'),
  'and the single largest collection is one of them -- the exact failure reported');
ok(!crowded.includes('>Collection 0</text>'),
  'while the smallest is not, so the budget is spent on size and not on order');
ok(crowded.includes('largest, which stay named'),
  'and the sky explains the rule rather than leaving the hidden names unexplained');

const roomy = skyWith(4, 1, () => 30, i => i + 1);
eq((roomy.match(/class="kmt-galaxy-label"/g) || []).length, 4,
  'below the limit every collection is still named, top-N budget or not');

renderState.galaxyCollections = [];
renderState.galaxySelected = null;

// ---------------------------------------------------------------------------
// Layer 7 -- honesty, enforced against the source.
//
// Each rule below finds its region first and asserts the region was found.
// ---------------------------------------------------------------------------

const galaxyRegion = (() => {
  const from = appSrc.indexOf('// ---- KOMETA GALAXY ----');
  const to = appSrc.indexOf('function kometaRenderPanel(');
  return from >= 0 && to > from ? appSrc.slice(from, to) : '';
})();
ok(galaxyRegion.length > 2000, 'the galaxy region of app.js was located',
  `got ${galaxyRegion.length} bytes`);

// Comments are stripped before any "this must NOT appear" rule runs. The
// galaxy's own comments discuss Math.random by name -- they exist to say it is
// never called -- and a rule that cannot tell prose from code would fire on the
// very comment documenting the guarantee.
const galaxyCode = stripComments(galaxyRegion);
ok(galaxyCode.length > 1000 && galaxyCode.length < galaxyRegion.length,
  'the galaxy region still has code left after its comments are stripped',
  `${galaxyRegion.length} bytes -> ${galaxyCode.length}`);

ok(!/Math\.random/.test(galaxyCode),
  'the galaxy code never calls Math.random -- the layout is a function of the data');
ok(/kometaState\.galaxyCollections/.test(galaxyCode),
  'the sky is built from the fetched collections rather than from a literal');

const renderSrc = sliceFunction(appSrc, 'kometaRenderGalaxy');
ok(renderSrc && renderSrc.length > 500, 'kometaRenderGalaxy was located');
ok(/galaxyConfigured === false/.test(renderSrc || ''),
  'an unconfigured Plex host renders a configuration message, not an empty sky');
ok(/Plex is not configured/.test(renderSrc || ''),
  'the configuration message names Plex rather than blaming the Kometa log');
ok(/Plex returned no movies/.test(renderSrc || ''),
  'a readable Plex server with no movies says so explicitly instead of rendering a blank box');

const detailSrc = sliceFunction(appSrc, 'kometaGalaxyDetail');
ok(detailSrc && detailSrc.length > 400, 'kometaGalaxyDetail was located');
ok(/\\u2014/.test(detailSrc || ''),
  'the detail panel renders an em dash for values the log did not record');

const durationSrc = sliceFunction(appSrc, 'kometaGalaxyDuration');
ok(durationSrc && /return '\\u2014'/.test(durationSrc),
  'an absent duration renders as blank rather than as 0s');

const constellationSrc = sliceFunction(appSrc, 'kometaGalaxyConstellation');
ok(constellationSrc && constellationSrc.length > 500, 'kometaGalaxyConstellation was located');
ok(/col\.events/.test(constellationSrc || ''),
  'stars come from the collection\u2019s recorded events');
// The shape of the fabrication this forbids: a loop that draws a fixed number
// of stars per constellation regardless of how many events there were.
ok(!/for\s*\(\s*(?:let|var)\s+\w+\s*=\s*0\s*;\s*\w+\s*<\s*\d+\s*;/.test(stripComments(constellationSrc || '')),
  'no fixed-count star loop: the number of stars is the number of events');

ok(/data-kmt-tab="galaxy"/.test(appSrc), 'the Galaxy tab is present in the tab strip');
ok(/data-kmt-tab="overview">Overview<\/button>' \+\s*'<button[^>]+data-kmt-tab="galaxy">Galaxy/.test(appSrc),
  'Galaxy is the second Media menu option, immediately after Overview');
ok(/tabindex="0"/.test(constellationSrc || ''), 'a constellation is reachable by keyboard');
ok(/aria-label="/.test(constellationSrc || ''), 'and carries an accessible name');
ok(/keydown/.test(appSrc.slice(appSrc.indexOf('function kometaWire('))),
  'Enter and Space are wired, because an SVG group does not synthesise a click');

// ---- the stylesheet ----
const overviewScope = '.section-custom--kometa:has(.kmt-tab[data-kmt-tab="overview"][aria-selected="true"]) .section-content';
const overviewPanelScope = '.kmt-console:has(.kmt-tab[data-kmt-tab="overview"][aria-selected="true"]) .kmt-panel';
function layoutRule(selector) {
  const start = cssSrc.indexOf(selector + ' {');
  return start < 0 ? '' : cssSrc.slice(start, cssSrc.indexOf('}', start) + 1);
}
ok(/height:\s*auto;/.test(layoutRule(overviewScope)) && /max-height:\s*none;/.test(layoutRule(overviewScope)),
  'Curator Overview releases the outer viewport height for complete service cards');
ok(/overflow:\s*visible;/.test(layoutRule(overviewPanelScope)) &&
  /flex:\s*0 0 auto;/.test(layoutRule(overviewPanelScope)),
  'only the selected Overview uses document flow instead of an inner vertical scroller');
ok(/height:\s*calc\(100vh - 240px\)/.test(layoutRule('.section-custom--kometa .section-content')) &&
  /overflow-y:\s*auto;/.test(layoutRule('.kmt-panel')),
  'non-overview Curator working panels retain their viewport and scrolling');
ok(/overflow:\s*auto;/.test(layoutRule('.kmt-log')) &&
  /overflow-y:\s*auto;/.test(layoutRule('.kmt-galaxy-detail')) &&
  /overflow:\s*auto;/.test(layoutRule('.kmt-yaml-diff')),
  'activity logs, galaxy detail and YAML diffs retain intentional inner scrolling');
ok(/@media \(max-width: 768px\)[\s\S]*?\.kmt-tabstrip\s*(?:,\s*\.social-view-nav\s*)?\{[^}]*overflow-x:\s*auto;/.test(cssSrc),
  'mobile Curator tabs retain horizontal scrolling');

const cssRegion = (() => {
  const from = cssSrc.indexOf('/* ---- Galaxy (.kmt-galaxy-*) ----');
  return from >= 0 ? cssSrc.slice(from) : '';
})();
ok(cssRegion.length > 1500, 'the galaxy block of style.css was located', `got ${cssRegion.length}`);
const reduced = cssRegion.slice(cssRegion.indexOf('@media (prefers-reduced-motion: reduce)'));
ok(cssRegion.includes('@media (prefers-reduced-motion: reduce)'),
  'the galaxy honours prefers-reduced-motion');
ok(/\.kmt-galaxy-star\s*\{\s*animation:\s*none/.test(reduced),
  'and reduced motion actually stops the star animation rather than only declaring a block');
ok(/\.kmt-galaxy-camera\s*\{\s*transition:\s*none/.test(reduced),
  'and stops the camera move too');
ok(/\.kmt-galaxy\.is-still\s+\.kmt-galaxy-star\s*\{\s*animation:\s*none/.test(cssRegion),
  'the measured animation budget has a stylesheet rule to act on, not just a class name');

// ---- the route ----
const routeAt = serverSrc.indexOf("app.get('/api/kometa/collections'");
ok(routeAt > 0, 'the collections route is registered');
const routeLine = serverSrc.slice(routeAt, routeAt + 200);
ok(/requireAuth/.test(routeLine), 'the collections route is behind requireAuth');
ok(!/app\.(put|post|delete)\(\s*'\/api\/kometa\/collections'/.test(serverSrc),
  'the collections route is read-only: there is no write endpoint to leave unguarded');
const routeBody = serverSrc.slice(routeAt, serverSrc.indexOf("app.get('/api/settings/public'", routeAt));
ok(routeBody.length > 500, 'the collections route body was located');
ok(/isValidLogName/.test(routeBody),
  'a caller-supplied log name goes through the same allowlist as the log routes');
ok(/configured: false/.test(routeBody),
  'an absent Kometa install answers configured:false rather than erroring');
ok(/no-store/.test(routeBody), 'the response is not cached');

// ---- the parser's own guarantees ----
ok(/MAX_COLLECTIONS_TRACKED/.test(libSrc), 'the collection cap is still applied');
ok(/collections: acc\.collections\.size/.test(libSrc),
  'finalizeStats still returns the SIZE for the stat card, untouched by this feature');

// ---------------------------------------------------------------------------
// Layer 8 -- the search answer, the poster note, and the Plex boundary.
//
// These three are the honesty-critical surfaces of the poster/3D work. None of
// them can be verified visually (the Galaxy is behind auth), so the contract is
// pinned in text here instead: each distinguishable cause must produce a
// distinguishable sentence, and none of them may invent reassurance.
// ---------------------------------------------------------------------------

const notice = new Function(renderFnSrc[5] + '\nreturn kometaGalaxySearchNotice;')();
const posterNote = new Function(renderFnSrc[6] + '\nreturn kometaGalaxyPosterNote;')();

eq(notice(null, 'marvel'), null, 'no search state produces no notice at all');
eq(notice({ status: 'empty', matches: [] }, ''), null,
  'an empty query is silent rather than announcing zero results');

const foundNote = notice(
  { status: 'found', matches: [{ title: 'Iron Man', collection: 'Marvel Cinematic Universe' }] },
  'iron man');
eq(foundNote.tone, 'ok', 'a single hit is an ok-toned answer');
ok(foundNote.text.includes('Iron Man') && foundNote.text.includes('Marvel Cinematic Universe'),
  'a single hit names both the title and the collection it flew to', foundNote.text);

const manyNote = notice({
  status: 'multiple',
  matches: Array.from({ length: 7 }, (unused, i) => ({ title: 'Avengers ' + i, collection: 'MCU' })),
}, 'avengers');
ok(/^7 titles match/.test(manyNote.text),
  'a multiple match leads with the COUNT, so flying to the first is not mistaken for the only',
  manyNote.text);
ok(manyNote.text.includes('and 2 more'),
  'a multiple match past the listing cap says how many it did not name', manyNote.text);

// The case the brief singled out: present in the data, absent from the sky.
// A "no match" here would be a false statement, and silence would be worse.
const unrenderedNote = notice(
  { status: 'unrendered', matches: [{ title: 'Eternals', collection: 'Marvel Cinematic Universe' }] },
  'eternals');
eq(unrenderedNote.tone, 'warn', 'a known-but-undrawn title is a warning, not a success');
ok(unrenderedNote.text.includes('Eternals'),
  'a known-but-undrawn title is named rather than reported as absent', unrenderedNote.text);
ok(/not drawn|not.*in the current sky/i.test(unrenderedNote.text),
  'a known-but-undrawn title says explicitly that it is not on screen', unrenderedNote.text);
ok(!/no match|nothing .* matches/i.test(unrenderedNote.text),
  'a known-but-undrawn title is NOT reported as having no match', unrenderedNote.text);
ok(/limit/i.test(unrenderedNote.text),
  'a known-but-undrawn title points at the limit responsible, so the gap is actionable',
  unrenderedNote.text);

const noneNote = notice({ status: 'none', matches: [] }, 'zzzz');
eq(noneNote.tone, 'warn', 'a genuine miss is a warning');
ok(noneNote.text.includes('zzzz'), 'a genuine miss quotes what was searched for', noneNote.text);
ok(noneNote.text !== unrenderedNote.text,
  'a genuine miss and an undrawn title do NOT produce the same sentence');

// --- the poster note: three causes, three sentences ---
eq(posterNote(null), null, 'an unknown Plex state produces no claim about artwork');
eq(posterNote({ configured: true, rendered: 40, artless: 0, budgetApplied: false }), null,
  'a fully-covered sky says nothing, rather than congratulating itself');

const unconf = posterNote({ configured: false, missing: ['PLEX_TOKEN'] });
ok(unconf.includes('PLEX_TOKEN'),
  'an unconfigured Plex NAMES the variable that is missing', unconf);
ok(/cannot be loaded/i.test(unconf),
  'an unconfigured Plex says the galaxy cannot load rather than drawing invented empty frames', unconf);

const artless = posterNote({ configured: true, rendered: 120, artless: 17, budgetApplied: false });
ok(artless.includes('17') && artless.includes('120'),
  'missing artwork is counted out of the total rather than hand-waved', artless);
ok(/hollow|empty frame/i.test(artless) && /stand-in|placeholder/i.test(artless),
  'missing artwork is stated to be left hollow rather than given a stand-in', artless);

const budgeted = posterNote({ configured: true, rendered: 2000, artless: 0, budgetApplied: true, posterBudget: 1200 });
ok(budgeted.includes('1200'),
  'a budgeted sky states the budget figure it actually applied', budgeted);
ok(/still real titles|still searchable/i.test(budgeted),
  'a budgeted sky says the art-less panels are still real titles, not padding', budgeted);
ok(budgeted !== artless,
  'a budget ceiling and genuinely absent artwork do NOT produce the same sentence');

// --- the Plex boundary, asserted against lib/plex.js itself ---
const plexSrc = fs.readFileSync(path.join(ROOT, 'lib/plex.js'), 'utf8');
const plexLib = require(path.join(ROOT, 'lib/plex.js'));

// The comment block in lib/plex.js legitimately quotes the query-parameter form
// in order to explain why it is not used, so this scans executable lines only --
// the same treatment tests/openclaw-gateway-status.js gives lib/openclawGateway.js.
const plexCode = plexSrc
  .split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n');
ok(!/X-Plex-Token=/.test(plexCode),
  'the Plex token is never placed in a query string, where it would land in access logs');
ok(/headers/.test(plexSrc) && /'X-Plex-Token'/.test(plexSrc),
  'the Plex token travels as a header');
ok(/redirect:\s*'error'/.test(plexSrc),
  'a redirect from the Plex host is refused rather than followed to an unknown origin');

const statusOff = plexLib.plexStatus({});
eq(statusOff.configured, false, 'no Plex environment reports unconfigured rather than throwing');
same(statusOff.missing.slice().sort(), ['PLEX_TOKEN', 'PLEX_URL'],
  'an unconfigured Plex names both missing variables');
ok(!('token' in statusOff),
  'the status payload has no token field at all, so it cannot leak one by accident');
const statusOn = plexLib.plexStatus({ PLEX_URL: 'http://nas:32400', PLEX_TOKEN: 'sekrit' });
eq(statusOn.configured, true, 'a fully configured Plex reports configured');
ok(!JSON.stringify(statusOn).includes('sekrit'),
  'a configured status payload does not contain the token value anywhere');

// The poster proxy forwards a caller-supplied path to the Plex host, so the
// allowlist is the whole of its SSRF defence. Both arms are asserted: it must
// accept the real shape AND reject each escape.
ok(plexLib.isSafeThumbPath('/library/metadata/12345/thumb/1699999999'),
  'a real Plex thumb path is accepted');
for (const bad of [
  '', null, undefined, '../../etc/passwd', '/library/metadata/../../secret',
  'http://evil.example/x', '//evil.example/x', '/library/metadata/1/thumb/1?a=b',
  '\\library\\metadata\\1', '/library/metadata/%2e%2e/1', '/status/sessions',
  '/library/metadata/1/thumb/1#frag',
]) {
  ok(!plexLib.isSafeThumbPath(bad),
    'the thumb allowlist rejects ' + JSON.stringify(bad));
}

// ---- the three Plex routes ----
for (const r of ['/api/kometa/plex/status', '/api/kometa/plex/items', '/api/kometa/plex/poster']) {
  const at = serverSrc.indexOf("app.get('" + r + "'");
  ok(at > 0, r + ' is registered');
  ok(/requireAuth/.test(serverSrc.slice(at, at + 200)),
    r + ' is behind requireAuth -- the galaxy is not public and neither is its art');
}
const posterAt = serverSrc.indexOf("app.get('/api/kometa/plex/poster'");
const posterBody = serverSrc.slice(posterAt, posterAt + 2600);
const policyImport = serverSrc.match(/const \{[^}]+\} = require\('\.\/lib\/globalRateLimitPolicy'\);/);
const globalLimiterDefinition = serverSrc.match(/^const globalLimiter = rateLimit\(\{[^]*?^\}\);/m);
const globalLimiterOptions = policyImport && globalLimiterDefinition
  ? vm.runInNewContext(`${policyImport[0]}\n${globalLimiterDefinition[0]}\nglobalLimiter;`, {
    require: () => require('../lib/globalRateLimitPolicy'),
    rateLimit: options => options,
  }) : null;
ok(globalLimiterOptions && typeof globalLimiterOptions.skip === 'function'
    && globalLimiterOptions.skip({ method: 'GET', path: '/api/kometa/plex/poster' }) === true
    && globalLimiterOptions.skip({ method: 'POST', path: '/api/posts' }) === false,
  'poster fan-out does not consume the global navigation rate-limit pool');
ok(/const plexPosterLimiter = rateLimit\(\{[\s\S]{0,220}?max:\s*5000/.test(serverSrc),
  'poster traffic remains bounded in its own pool');
ok(/app\.get\('\/api\/kometa\/plex\/poster',\s*requireAuth,\s*plexPosterLimiter,/.test(serverSrc),
  'the dedicated poster limiter runs only after authentication');
// Asserted structurally, not by mere presence: an earlier draft of this check
// only looked for the string "isSafeThumbPath" in the route body, and a planted
// `if (false && !plex.isSafeThumbPath(thumb))` sailed straight past it. The
// guard must be the WHOLE condition, and it must return a 4xx.
const guardMatch = posterBody.match(/if\s*\(\s*!plex\.isSafeThumbPath\(\s*thumb\s*\)\s*\)\s*\{\s*return\s+res\s*\.status\((4\d\d)\)/);
ok(guardMatch,
  'the poster proxy refuses a path the allowlist rejects, as the entire condition and with a 4xx',
  posterBody.slice(0, 160));
// Structural for the same reason as the allowlist guard above: a presence test
// for "image/" stayed green when the check was replaced with `if (false)`,
// because the `|| 'image/jpeg'` fallback still contained the string.
const typeGuard = posterBody.match(/if\s*\(\s*!\/\^image\\\/\/i\.test\(\s*type\s*\)\s*\)\s*\{[\s\S]{0,400}?return\s+res\s*\.status\((5\d\d)\)/);
ok(typeGuard,
  'the poster proxy rejects a non-image upstream response, as a live condition with a 5xx',
  posterBody.slice(0, 160));
ok(/Cache-Control/.test(posterBody) && /private/.test(posterBody),
  'poster responses are marked private, so a shared cache cannot serve one user\u2019s art to another');
ok(/max-age=31536000/.test(posterBody) && /immutable/.test(posterBody),
  'unchanged timestamped Plex covers remain cached in the browser for one year');
ok(/removeHeader\(\s*'Pragma'\s*\)/.test(posterBody),
  'the API-wide no-cache pragma is removed from immutable poster responses');

// ---- the 3D module's honesty contract, asserted as source ----
const g3dSrc = fs.readFileSync(path.join(ROOT, 'public/js/galaxy3d.js'), 'utf8');
ok(/unrendered/.test(g3dSrc),
  'the 3D search can return the unrendered verdict the notice above depends on');
// Executable lines only: the module also DISCUSSES reduced motion in a comment,
// and an earlier draft of this check stayed green when the real matchMedia call
// was mutated away, satisfied by the prose alone.
const g3dCode = g3dSrc
  .split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n');
ok(/matchMedia\(\s*'\(prefers-reduced-motion: reduce\)'\s*\)/.test(g3dCode),
  'the camera flight actually queries prefers-reduced-motion rather than only mentioning it');
ok(/wireframe:\s*true/.test(g3dSrc),
  'a missing poster becomes a hollow wireframe frame, not an opaque stand-in panel');
ok(/this\.frameAll\(\);/.test(g3dCode) && /frameAll\(\)\s*\{/.test(g3dCode),
  'the 3D renderer fits the initial camera to the galaxy it actually built');
for (const method of ['rotateBy', 'zoomBy', 'resetView']) {
  ok(new RegExp(method + '\\([^)]*\\)\\s*\\{').test(g3dCode),
    `the 3D renderer exposes the ${method} camera control`);
}

{
  const frames = new Map(), listeners = new Map();
  let nextFrame = 0, renders = 0, traversals = 0, disconnected = false;
  const renderers = [];
  let intersect;
  const doc = {
    hidden: false,
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name, callback) {
      if (listeners.get(name) === callback) listeners.delete(name);
    },
  };
  const canvas = { isConnected: true, addEventListener() {}, removeEventListener() {} };
  const Galaxy = vm.runInNewContext(g3dSrc
    .replace(/^import .*;\r?$/gm, '')
    .replace(/^export \{[^}]*\};?\r?$/gm, '')
    .replace(/^export /gm, '') + '\nGalaxy3D;', {
    THREE: {
      PlaneGeometry: class {},
      MeshBasicMaterial: class { dispose() {} },
      WebGLRenderer: class {
        constructor() { this.cleanup = []; renderers.push(this); }
        setPixelRatio() {}
        render() { renders++; }
        dispose() { this.cleanup.push('dispose'); }
        forceContextLoss() { this.cleanup.push('lose'); }
      },
      Scene: class {
        constructor() { this.children = []; }
        traverse() { traversals++; }
      },
      PerspectiveCamera: class { constructor() { this.position = { set() {} }; } },
      Raycaster: class {},
      Vector2: class {},
    },
    OrbitControls: class { update() {} dispose() {} },
    window: { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false }) },
    document: doc,
    IntersectionObserver: class {
      constructor(callback) { intersect = value => callback([{ target: this.target, isIntersecting: value }]); }
      observe(target) { this.target = target; }
      disconnect() { disconnected = true; }
    },
    requestAnimationFrame(callback) { frames.set(nextFrame, callback); return nextFrame++; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const scene = new Galaxy(canvas);
  scene.focusedCollection = 'Retained collection';
  scene.start();
  eq(frames.size, 0, 'a galaxy outside the viewport queues no initial animation work');
  intersect(true);
  eq(frames.size, 1, 'entering the viewport starts the requested galaxy animation');
  intersect(true);
  scene.start();
  eq(frames.size, 1, 'repeated visibility and start notifications cannot duplicate the frame loop');
  intersect(false);
  eq(frames.size, 0, 'leaving the viewport cancels a queued frame with id zero');
  intersect(true);
  const draw = () => {
    const [id, callback] = frames.entries().next().value;
    frames.delete(id);
    callback();
  };
  draw();
  eq(renders, 1, 'a visible galaxy still renders through its real frame callback');
  eq(traversals, 1, 'a visible galaxy still updates its scene');
  eq(frames.size, 1, 'a visible galaxy continues animating');
  intersect(false);
  eq(frames.size, 0, 'leaving the viewport cancels the next frame');
  intersect(true);
  doc.hidden = true;
  listeners.get('visibilitychange')();
  eq(frames.size, 0, 'a hidden document cancels galaxy work even when its canvas intersects');
  doc.hidden = false;
  listeners.get('visibilitychange')();
  draw();
  eq(renders, 2, 'returning to a visible document resumes the existing scene');
  eq(scene.focusedCollection, 'Retained collection', 'viewport and tab suspension retain the collection selection');
  canvas.isConnected = false;
  draw();
  eq(renders, 2, 'a detached canvas cannot run an already queued render');
  eq(frames.size, 0, 'a detached canvas cannot perpetuate its animation loop');
  canvas.isConnected = true;
  intersect(true);
  scene.stop();
  same(renderers[0].cleanup, [], 'stopping retains the context for an explicit restart');
  intersect(true);
  listeners.get('visibilitychange')();
  eq(frames.size, 0, 'visibility changes cannot restart an explicitly stopped galaxy');
  scene.start();
  eq(frames.size, 1, 'explicitly restarting a visible galaxy remains supported');
  scene.dispose();
  eq(frames.size, 0, 'disposing the galaxy cancels its animation');
  ok(disconnected && !listeners.has('visibilitychange'),
    'disposing the galaxy disconnects its viewport observer and visibility listener');
  same(renderers[0].cleanup, ['dispose', 'lose'],
    'final disposal releases renderer resources before explicitly losing its own context');
  scene.dispose();
  scene.start();
  same(renderers[0].cleanup, ['dispose', 'lose'], 'repeated disposal releases the context only once');
  eq(frames.size, 0, 'a disposed galaxy cannot restart rendering into a lost context');
  for (let i = 0; i < 20; i++) {
    const remount = new Galaxy({ ...canvas });
    remount.start();
    intersect(true);
    draw();
    remount.dispose();
  }
  eq(renders, 22, 'twenty fresh-canvas remounts still render');
  ok(renderers.length === 21 && renderers.every(renderer =>
    JSON.stringify(renderer.cleanup) === JSON.stringify(['dispose', 'lose'])),
  'every renderer releases its independent context across repeated mount/dispose cycles');
  eq(frames.size, 0, 'repeated remount cleanup leaves no scheduled frames');
  eq(listeners.size, 0, 'repeated remount cleanup leaves no document listeners');
}

async function checkGalaxyCallerCleanup() {
  const scenes = [];
  let canvas, failBuild = false, notices = 0;
  function freshCanvas() {
    return {
      isConnected: true, lost: false,
      cloneNode(deep) { assert.strictEqual(deep, false); return freshCanvas(); },
      replaceWith(next) { this.isConnected = false; if (canvas === this) canvas = next; },
    };
  }
  class Galaxy {
    constructor(target) {
      assert(!target.lost, 'a caller must not remount a force-lost canvas');
      this.canvas = target;
      this.disposals = 0;
      scenes.push(this);
    }
    build() { if (failBuild) throw new Error('injected build failure'); return {}; }
    start() { this.started = true; }
    dispose() { this.disposals++; this.canvas.lost = true; }
  }
  const state = { galaxyCollections: [], galaxy3D: true };
  const mount = sliceFunction(appSrc, 'kometaGalaxyMount3D');
  const unmount = sliceFunction(appSrc, 'kometaGalaxyUnmount3D');
  assert(mount && unmount, 'both real page lifecycle functions must be found');
  const page = new Function('document', 'kometaState', 'loadGalaxy', 'kometaSetNotice',
    `let kometaGalaxy3D = null, kometaGalaxyMountPromise = null, kometaGalaxyGeneration = 0;
     const kometaGalaxyIsOpen = () => true;
     const kometaGalaxyPosterNote = () => '';
     const kometaGalaxyShowMovie = () => {};
     const kometaPaint = () => {};
     async ${mount.replace(/import\('[^']+'\)/, 'loadGalaxy()')}
     ${unmount}
     return { mount: kometaGalaxyMount3D, unmount: kometaGalaxyUnmount3D };`)(
    { querySelector: selector => selector.endsWith('[data-kmt-galaxy-canvas]') ? canvas : null },
    state, async () => ({ Galaxy3D: Galaxy }), () => notices++);
  canvas = freshCanvas();
  for (let i = 0; i < 3; i++) {
    const previous = canvas;
    await page.mount();
    ok(scenes.at(-1).started, 'the page mounts a working galaxy');
    page.unmount();
    ok(previous.lost && canvas !== previous && !canvas.lost,
      'page teardown leaves a fresh canvas for remount, not its force-lost context');
    page.unmount();
    eq(scenes.at(-1).disposals, 1, 'repeated page teardown disposes only once');
  }
  failBuild = true;
  await page.mount();
  eq(scenes.at(-1).disposals, 1, 'a failed page build disposes its allocated galaxy');
  eq(notices, 1, 'page startup failure is still reported');
  eq(state.galaxy3D, false, 'page startup failure retains the flat-map fallback');

  const widgetStart = appSrc.indexOf('window.mountFrostGalaxyWidget = async function');
  const widgetEnd = appSrc.indexOf('\n  };', widgetStart);
  assert(widgetStart >= 0 && widgetEnd > widgetStart, 'the real widget factory must be found');
  const windowStub = {};
  const host = {
    classList: { add() {} },
    set innerHTML(value) { assert(value); canvas = freshCanvas(); },
    querySelector(selector) {
      return selector === '[data-kmt-galaxy-canvas]' ? canvas : { addEventListener() {} };
    },
    appendChild() {}, addEventListener() {},
    replaceChildren() { canvas.isConnected = false; },
  };
  new Function('window', 'document', 'fetch', 'loadGalaxy', 'ResizeObserver',
    `const kometaGalaxyMergeLibraries = rows => rows;
     const kometaRenderGalaxy = () => '<canvas></canvas>';
     const kometaGalaxyPosterNote = () => '';
     ${appSrc.slice(widgetStart, widgetEnd + '\n  };'.length)
    .replace(/import\('[^']+'\)/, 'loadGalaxy()')}`)(
    windowStub, { createElement: () => ({}) },
    async () => ({ ok: true, json: async () => ({ libraries: [{ items: [] }] }) }),
    async () => ({ Galaxy3D: Galaxy }),
    class { observe() {} disconnect() {} });
  failBuild = false;
  for (let i = 0; i < 3; i++) {
    const view = await windowStub.mountFrostGalaxyWidget(host, new AbortController().signal);
    ok(scenes.at(-1).started, 'the widget remounts with a fresh working canvas');
    view.destroy();
    ok(canvas.lost && !canvas.isConnected, 'widget teardown disposes and removes its canvas');
  }
  failBuild = true;
  await assert.rejects(windowStub.mountFrostGalaxyWidget(host, new AbortController().signal),
    /injected build failure/);
  eq(scenes.at(-1).disposals, 1, 'a failed widget build disposes its allocated galaxy');
}

// ---- an empty title list: measured zero vs never asked ----
// This module cannot be imported here (ES module, needs THREE), so the real
// decision is lifted out of the source and evaluated. That matters: a
// re-implementation would pass while the shipped line stayed broken, which is
// precisely the mistake these checks exist to catch. Mutating the source text
// therefore changes what runs here.
const countBlock = g3dSrc.slice(
  g3dSrc.indexOf('      const plexAnswered ='),
  g3dSrc.indexOf('      const group = new THREE.Group();'));
ok(countBlock && countBlock.includes('emptyInPlex++'),
  'positive control: the size decision was actually located in the source, not silently extracted as an empty string');
const decideSize = new Function('col', 'items',
  'let emptyInPlex = 0;\n' + countBlock + '\nreturn { count, emptyInPlex };');

{
  // Plex matched this collection, answered completely, and returned nothing.
  // Real case: "Audio Language Collections" has childCount 0 on the server.
  const r = decideSize({ plexMatched: true, plexSearchComplete: true, itemCount: 12 }, []);
  eq(r.count, 0,
    'a collection Plex answered for and reported EMPTY draws nothing -- the log count does not overrule a measurement');
  eq(r.emptyInPlex, 1,
    'the log and Plex disagreeing about that collection is counted, so the page can say so instead of just drawing nothing');
}
{
  // The control that stops the check above from simply zeroing everything.
  const r = decideSize({ plexMatched: false, plexSearchComplete: true, itemCount: 12 }, []);
  eq(r.count, 12,
    'positive control: a collection Plex never matched still falls back to the log count, because nothing was measured about it');
  eq(r.emptyInPlex, 0,
    'a collection Plex never matched is not counted as a disagreement -- there is no second opinion to disagree with');
}
{
  const r = decideSize({ plexMatched: true, plexSearchComplete: false, itemCount: 12 }, []);
  eq(r.count, 12,
    'a collection whose lookup was incomplete falls back to the log count rather than being drawn as empty');
  eq(r.emptyInPlex, 0,
    'an incomplete lookup is not reported as Plex disagreeing with the log');
}
{
  const r = decideSize({ plexMatched: true, plexSearchComplete: true, itemCount: 12 },
    [{ title: 'a' }, { title: 'b' }, { title: 'c' }]);
  eq(r.count, 3,
    'when Plex returns titles they are what is drawn, not the log count');
  eq(r.emptyInPlex, 0, 'a collection with titles is not a disagreement');
}
{
  const r = decideSize({ plexMatched: true, plexSearchComplete: true, itemCount: 0 }, []);
  eq(r.emptyInPlex, 0,
    'a collection the log ALSO says is empty is not a disagreement -- both sources agree on zero');
}

// ---- the CSP the posters and the 3D module actually depend on ----
// No CSP change was needed for this feature, which is worth pinning rather than
// leaving as a happy accident: posters are same-origin because they go through
// our own proxy, and Three.js comes from a CDN that was already allowed.
const cspAt = serverSrc.indexOf('contentSecurityPolicy: {');
const cspBlock = serverSrc.slice(cspAt, serverSrc.indexOf('crossOriginEmbedderPolicy', cspAt));
ok(/imgSrc:\s*\[[^\]]*"'self'"/.test(cspBlock),
  'img-src allows self, which is how the proxied posters load at all');
ok(/connectSrc:\s*\[[^\]]*"'self'"/.test(cspBlock),
  'connect-src allows self, which is how the Plex status and item calls are made');
ok(/scriptSrc:\s*\[[^\]]*cdn\.jsdelivr\.net/.test(cspBlock),
  'script-src still allows jsdelivr, which is where the already-loaded Three.js comes from');
ok(!/plex/i.test(cspBlock),
  'no Plex host appears in the CSP: the browser never talks to Plex directly, only to us');

// ---------------------------------------------------------------------------
// Layer 9 -- the collection lookup, after a real-server measurement.
//
// The original call site asked for /library/sections/all/collections. Measured
// against a real Plex server that endpoint returns 404: it does not exist. The
// controls run alongside it are what make that a finding rather than a guess --
// /identity answered 200 unauthenticated, /library/sections answered 200 with a
// token and 401 without one, and the per-section collections endpoint answered
// 200. The 401 proves the token was being accepted on the calls that worked, so
// the 404 is the endpoint's own answer and not auth noise.
//
// WHAT THESE CHECKS DO AND DO NOT PROVE. They drive the real functions through
// a stubbed fetch, so they pin the AGGREGATION -- enumeration, per-section
// requests, de-duplication, partial success and total failure.
//
// The BODY shapes are now MEASURED for both endpoints, and the first one
// corrected this code. /library/sections/{key}/collections carries its rows as
// `Directory`, not `Metadata`, so the original reader found none and every
// section would have yielded zero collections while looking perfectly healthy.
// tests/fixtures/plex-section-collections.json is six rows lifted verbatim out
// of that response, Marvel among them.
//
// /library/collections/{key}/children was measured separately and is NOT the
// same shape: its container carries only `Metadata` and `size`. The checks
// below pin the fields actually observed -- ratingKey as a string, year and
// size as numbers, thumbs under /library/metadata/ -- rather than a confident
// fixture invented around them.
//
// What remains unverified is narrower than it was, and still worth stating:
// the XML-to-JSON key mapping is inferred from how /library/sections already
// behaves rather than observed directly, and no response has been exercised
// against a server under load or mid-scan. See the unverified list in the PR.
// ---------------------------------------------------------------------------

(async () => {
  try {
    await checkGalaxyCallerCleanup();
  } catch (err) {
    ok(false, 'Galaxy caller cleanup checks ran to completion', String(err && err.stack || err));
  }
  try {
    const PLEX_ENV = { PLEX_URL: 'http://nas:32400', PLEX_TOKEN: 'sekrit' };
    const realFetch = globalThis.fetch;

    function stub(routes) {
      const calls = [];
      globalThis.fetch = async (url) => {
        const u = String(url);
        calls.push(u);
        const hit = Object.keys(routes).find((k) => u.endsWith(k));
        if (!hit) return { ok: false, status: 404, json: async () => ({}) };
        const r = routes[hit];
        if (r.status && r.status >= 400) {
          return { ok: false, status: r.status, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => r.body };
      };
      return calls;
    }

    // Section keys are NOT contiguous on the real server: 1, 3, 4, 5, no 2.
    const SECTIONS = {
      body: { MediaContainer: { Directory: [
        { key: '1', title: 'HN-Movies', type: 'movie' },
        { key: '3', title: 'HN-Movies Dutch', type: 'movie' },
        { key: '4', title: 'HN-TV Shows', type: 'show' },
        { key: '5', title: 'HN-Music', type: 'artist' },
      ] } },
    };
    const meta = (rows) => ({ body: { MediaContainer: { Metadata: rows } } });

    // --- the dead endpoint is gone from executable code ---
    // The comment above the function quotes the 404 URL deliberately, to record
    // why it is not used, so this scans comment-stripped source. plexCode is the
    // same treatment already applied to the token check.
    ok(!/sections\/all\/collections/.test(plexCode),
      'the 404 endpoint /library/sections/all/collections is not called by any executable line');
    ok(/sections\/all\/collections/.test(plexSrc),
      'positive control: the scan CAN see that string -- it is still present in the comment that explains the 404');

    // --- enumeration, not iteration ---
    {
      const calls = stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/collections': meta([{
          ratingKey: '10', title: 'Marvel', titleSort: '_!_100 Marvel', childCount: 47,
        }]),
        '/library/sections/3/collections': meta([{ ratingKey: '30', title: 'Nederlands' }]),
        '/library/sections/4/collections': meta([]),
        '/library/sections/5/collections': meta([]),
      });
      const out = await plexLib.plexCollections(PLEX_ENV);

      ok(calls.some((c) => c.endsWith('/library/sections')),
        'the section list is read first, rather than section keys being guessed');
      ok(calls.some((c) => c.endsWith('/library/sections/3/collections')),
        'positive control: a section key returned by the server IS requested');
      ok(!calls.some((c) => c.endsWith('/library/sections/2/collections')),
        'a key the server did not return is never requested -- real section keys are not contiguous');
      eq(out.collections.length, 2,
        'collections from every readable section are aggregated into one list');
      eq(out.collections[0].sortTitle, '_!_100 Marvel',
        'the actual Plex sort title is retained for collection-order diagnostics');
      eq(out.collections[0].sectionTitle, 'HN-Movies',
        'the collection index identifies the Plex library that owns each collection');
      eq(out.partial, false, 'a library where every section answered is not reported as partial');
      same(out.unreadable, [], 'a fully readable library names no unreadable section');
    }

    // --- the same collection reachable twice is counted once ---
    {
      stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/collections': meta([{ ratingKey: '10', title: 'Marvel' }]),
        '/library/sections/3/collections': meta([{ ratingKey: '10', title: 'Marvel' }]),
        '/library/sections/4/collections': meta([]),
        '/library/sections/5/collections': meta([]),
      });
      const out = await plexLib.plexCollections(PLEX_ENV);
      eq(out.collections.length, 1,
        'one collection returned by two sections is de-duplicated by rating key, not counted twice');
    }

    // --- partial success is reported, not swallowed ---
    {
      stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/collections': meta([{ ratingKey: '10', title: 'Marvel' }]),
        '/library/sections/3/collections': { status: 500 },
        '/library/sections/4/collections': meta([]),
        '/library/sections/5/collections': meta([]),
      });
      const out = await plexLib.plexCollections(PLEX_ENV);
      eq(out.collections.length, 1,
        'one failing section does not discard the sections that answered');
      eq(out.partial, true,
        'a library read with a section missing is reported as PARTIAL, not as a complete short list');
      eq(out.unreadable.length, 1, 'the unreadable section is counted');
      eq(out.unreadable[0].title, 'HN-Movies Dutch',
        'the unreadable section is NAMED, so the gap can be reported rather than guessed at');
    }

    // --- total failure is not an empty answer ---
    {
      stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/collections': { status: 500 },
        '/library/sections/3/collections': { status: 500 },
        '/library/sections/4/collections': { status: 500 },
        '/library/sections/5/collections': { status: 500 },
      });
      let threw = null;
      try { await plexLib.plexCollections(PLEX_ENV); } catch (e) { threw = e; }
      ok(threw, 'a library where NO section could be read throws rather than returning an empty list');
      eq(threw && threw.code, 'PLEX_NO_SECTIONS_READABLE',
        'the total-failure error is identifiable, not a generic one');
    }

    // --- an unrecognised response shape is refused, not read as "empty" ---
    // This is the most likely way this feature breaks: the endpoints were
    // measured against a real server but the BODY shapes were not. Reading an
    // unexpected body as zero collections would draw an empty sky that looks
    // perfectly healthy, which is the failure mode worth the most noise.
    {
      stub({ '/library/sections': { body: { somethingElse: [] } } });
      let threw = null;
      try { await plexLib.plexCollections(PLEX_ENV); } catch (e) { threw = e; }
      eq(threw && threw.code, 'PLEX_SHAPE',
        'a response with no MediaContainer is refused, not silently read as an empty library');
    }
    {
      stub({ '/library/sections': { body: { MediaContainer: { Directory: [] } } } });
      let threw = null;
      try { await plexLib.plexCollections(PLEX_ENV); } catch (e) { threw = e; }
      eq(threw && threw.code, 'PLEX_NO_SECTIONS',
        'a server that yields no usable section keys is refused rather than reported as an empty library');
    }
    {
      // The control that keeps the check above honest: a section with genuinely
      // nothing in it omits Metadata entirely, and that IS a real zero.
      stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/collections': { body: { MediaContainer: { size: 0 } } },
        '/library/sections/3/collections': meta([{ ratingKey: '30', title: 'Nederlands' }]),
        '/library/sections/4/collections': { body: { MediaContainer: { size: 0 } } },
        '/library/sections/5/collections': { body: { MediaContainer: { size: 0 } } },
      });
      const out = await plexLib.plexCollections(PLEX_ENV);
      eq(out.collections.length, 1,
        'positive control: an EMPTY section is a real answer of zero, not a shape failure');
      eq(out.partial, false,
        'an empty section is not counted as unreadable');
    }
    {
      // And the same discipline one level down, on the children endpoint --
      // the shape this PR has least evidence for.
      stub({ '/library/collections/10/children': { body: { notWhatWeExpected: true } } });
      let threw = null;
      try { await plexLib.plexCollectionItems('10', PLEX_ENV); } catch (e) { threw = e; }
      eq(threw && threw.code, 'PLEX_SHAPE',
        'an unrecognised children response is refused rather than read as a collection with no titles');
    }

    // --- the real response shape, read off a real server ---
    // Everything above this point drove the code through bodies this repository
    // invented. This block drives it through six rows copied out of an actual
    // /library/sections/1/collections response. It is the only Plex body in the
    // suite that was not written here, and it is the one that found the bug.
    {
      const REAL = require('./fixtures/plex-section-collections.json');
      stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/collections': { body: REAL },
        '/library/sections/3/collections': { body: { MediaContainer: { size: 0 } } },
        '/library/sections/4/collections': { body: { MediaContainer: { size: 0 } } },
        '/library/sections/5/collections': { body: { MediaContainer: { size: 0 } } },
      });
      const out = await plexLib.plexCollections(PLEX_ENV);

      eq(out.collections.length, 6,
        'a real Plex collections body is read -- its rows are Directory, not Metadata, and reading only Metadata found NONE of them');

      const marvel = out.collections.find((c) => c.title === 'Marvel Cinematic Universe');
      ok(marvel,
        'the collection Joris could not find in the galaxy is present in the parse of the real response');
      eq(marvel && marvel.ratingKey, '23316',
        'the real rating key is carried through, so the children endpoint can be built from it');
      eq(marvel && marvel.childCount, 39,
        'childCount comes back as a NUMBER off the real row -- Plex reports item count itself, it does not have to be inferred from log events');
      ok(marvel && marvel.thumb,
        'the real collection thumb survives the safe-path filter rather than being discarded as unsafe');

      const small = out.collections.find((c) => c.title === '28 Days/Weeks/Years Later');
      eq(small && small.childCount, 2,
        'a genuinely small real collection reports 2, so childCount is read per row and not carried over from a neighbour');
    }

    // --- the hole the shape guard used to have ---
    // MediaContainer was present, so the guard passed; the rows were under a key
    // this code did not read, so the answer was zero. That combination is what
    // shipped, and it is indistinguishable from an empty library at the call
    // site. The container's own `size` is the discriminator: it claimed 204.
    {
      stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/collections': { body: { MediaContainer: { size: 204, SomeOtherKey: [{ ratingKey: '1', title: 'x' }] } } },
        '/library/sections/3/collections': { body: { MediaContainer: { size: 0 } } },
        '/library/sections/4/collections': { body: { MediaContainer: { size: 0 } } },
        '/library/sections/5/collections': { body: { MediaContainer: { size: 0 } } },
      });
      const out = await plexLib.plexCollections(PLEX_ENV);
      eq(out.partial, true,
        'a container claiming 204 rows while yielding none is a SHAPE failure, not a library with nothing in it');
      ok(out.unreadable.length === 1 && /size 204/.test(out.unreadable[0].reason),
        'the refusal names the count the container claimed, so the mismatch is legible rather than a bare error');
    }
    {
      // The control that stops the check above from simply refusing everything:
      // a container that claims nothing and yields nothing is a real zero. Real
      // data backs this -- section 4 and 5 hold 0 collections on the server.
      stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/collections': { body: { MediaContainer: { size: 0, SomeOtherKey: [] } } },
        '/library/sections/3/collections': { body: { MediaContainer: { size: 0 } } },
        '/library/sections/4/collections': { body: { MediaContainer: { size: 0 } } },
        '/library/sections/5/collections': { body: { MediaContainer: { size: 0 } } },
      });
      const out = await plexLib.plexCollections(PLEX_ENV);
      eq(out.partial, false,
        'positive control: a container claiming ZERO and yielding zero is an empty library, not a shape failure');
    }

    // --- the children endpoint, measured ---
    // Its container is NOT shaped like the collections container. Measured, it
    // carries ONLY `Metadata` and `size` -- no librarySectionID, no title1, no
    // viewGroup. Anything reaching for a section field off this container gets
    // undefined silently, on a 200, with a full Metadata array present. So this
    // drives the real function through a container with exactly those two keys.
    {
      stub({
        '/library/collections/23314/children': { body: { MediaContainer: { size: 2, Metadata: [
          { ratingKey: '3613', title: 'Alien', type: 'movie', year: 1979,
            thumb: '/library/metadata/3613/thumb/1788317699' },
          { ratingKey: '3614', title: 'Aliens', type: 'movie', year: 1986,
            thumb: '/library/metadata/3614/thumb/1788317700' },
        ] } } },
      });
      const out = await plexLib.plexCollectionItems('23314', PLEX_ENV);
      eq(out.items.length, 2,
        'the children endpoint is read from a container carrying ONLY Metadata and size -- no section field is required for it to work');
      eq(out.items[0].title, 'Alien', 'the measured title field is read');
      eq(out.items[0].ratingKey, '3613',
        'ratingKey arrives as a STRING on the real server and is carried as one, deliberately and not by luck');
      eq(out.items[0].year, 1979, 'year arrives as a number and is kept as one');
      eq(out.items[0].thumb, '/library/metadata/3613/thumb/1788317699',
        'the measured thumb path survives the allowlist -- every real thumb observed lives under /library/metadata/, including collections own');
    }

    // --- a collection Plex reports as genuinely empty ---
    // childCount 0 is common: the first collection in section 1 has it. An
    // empty children response is a real answer, not a shape failure.
    {
      stub({ '/library/collections/23319/children': { body: { MediaContainer: { size: 0, Metadata: [] } } } });
      const out = await plexLib.plexCollectionItems('23319', PLEX_ENV);
      eq(out.items.length, 0,
        'a collection Plex reports as empty yields no titles rather than throwing');
      eq(out.total, 0, 'and its total is reported as a real zero');
    }

    // --- the galaxy reads movie libraries directly, independent of Kometa ---
    {
      const calls = stub({
        '/library/sections': SECTIONS,
        '/identity': { body: { MediaContainer: {
          machineIdentifier: '0123456789abcdef',
        } } },
        '/library/sections/1/all?type=1&includeCollections=0': { body: { MediaContainer: { totalSize: 2, Metadata: [
          { ratingKey: '3613', title: 'Alien', type: 'movie', year: 1979,
            summary: 'A commercial crew encounters an unknown lifeform.',
            duration: 7000000, contentRating: '16', audienceRating: 8.5,
            thumb: '/library/metadata/3613/thumb/1788317699',
            Collection: [{ tag: 'Alien Collection' }],
            Genre: [{ tag: 'Science Fiction' }],
            Director: [{ tag: 'Ridley Scott' }] },
          { ratingKey: '3614', title: 'Aliens', type: 'movie', year: 1986,
            thumb: '/library/metadata/3614/thumb/1788317700',
            Collection: [{ tag: 'Alien Collection' }] },
        ] } } },
        '/library/sections/3/all?type=1&includeCollections=0': { body: { MediaContainer: { totalSize: 1, Metadata: [
          { ratingKey: '9001', title: 'Borgman', type: 'movie', year: 2013,
            thumb: '/library/metadata/9001/thumb/1788317799' },
        ] } } },
      });
      const out = await plexLib.plexMovieLibraries(PLEX_ENV);
      eq(out.libraries.length, 2,
        'each Plex movie section becomes one galaxy library');
      same(out.libraries.map((library) => library.name), ['HN-Movies', 'HN-Movies Dutch'],
        'the galaxy groups movies by the Plex library names the user sees');
      same(out.libraries[0].items.map((item) => item.title), ['Alien', 'Aliens'],
        'movie titles come directly from the Plex section, not from a Kometa run');
      same(out.libraries[0].items[0].collections, ['Alien Collection'],
        'Plex collection membership is carried with each movie for clustering');
      eq(out.libraries[0].items[0].summary,
        'A commercial crew encounters an unknown lifeform.',
        'basic movie details are carried in the bounded library response');
      same(out.libraries[0].items[0].genres, ['Science Fiction'],
        'Plex genre tags are preserved for the detail panel');
      same(out.libraries[0].items[0].directors, ['Ridley Scott'],
        'Plex director tags are preserved for the detail panel');
      eq(out.machineIdentifier, '0123456789abcdef',
        'the server identity is returned separately so the route can build Plex links');
      eq(plexLib.plexWatchUrl(out.machineIdentifier, '3613'),
        'https://app.plex.tv/desktop/#!/server/0123456789abcdef/details?key=%2Flibrary%2Fmetadata%2F3613',
        'watch links target Plex Web without exposing the Plex token');
      eq(plexLib.plexWatchUrl('https://attacker.example', '3613'), null,
        'an invalid server identity cannot become a watch-link injection');
      ok(!calls.some((call) => call.includes('/sections/4/all')),
        'show libraries are not requested for the movie galaxy');
      ok(!calls.some((call) => call.includes('/sections/5/all')),
        'music libraries are not requested for the movie galaxy');
      eq(out.partial, false, 'two readable movie libraries produce a complete galaxy');
      eq(out.libraries[0].itemCount, 2, 'library totals count movies, not collection entries');
      eq(out.libraries[0].truncated, false, 'complete movie inventory is not falsely marked truncated');
      ok(calls.filter(call => call.includes('/all?')).every(call => call.includes('includeCollections=0')),
        'exclude collection rows while retaining per-movie collection membership tags');
    }
    {
      stub({
        '/library/sections': SECTIONS,
        '/library/sections/1/all?type=1&includeCollections=0': { body: { MediaContainer: { totalSize: 27, Metadata: [
          { ratingKey: '3613', title: 'Alien', type: 'movie',
            thumb: '/library/metadata/3613/thumb/1788317699' },
        ] } } },
        '/library/sections/3/all?type=1&includeCollections=0': { status: 500 },
      });
      const out = await plexLib.plexMovieLibraries(PLEX_ENV);
      eq(out.libraries.length, 1,
        'one unreadable movie library does not discard the library that answered');
      eq(out.libraries[0].truncated, true,
        'a Plex total larger than the returned rows is reported as truncated');
      eq(out.partial, true,
        'an unreadable movie library marks the whole galaxy partial');
      eq(out.unreadable[0].title, 'HN-Movies Dutch',
        'the partial result names the movie library that could not be read');
    }
    {
      const calls = stub({
        '/library/sections': SECTIONS,
        '/library/sections/4/all?type=2&includeCollections=0': { body: { MediaContainer: { totalSize: 2, Metadata: [
          { ratingKey: '7001', title: 'Andor', type: 'show', year: 2022 },
          { ratingKey: '7002', title: 'Severance', type: 'show', year: 2022 },
        ] } } },
      });
      const out = await plexLib.plexTvLibraries(PLEX_ENV);
      eq(out.libraries.length, 1,
        'TV visibility reads Plex show sections without changing the movie galaxy');
      eq(out.libraries[0].itemCount, 2,
        'Plex series totals remain measured values');
      same(out.libraries[0].items.map((item) => item.title), ['Andor', 'Severance'],
        'TV titles come directly from the Plex show library');
      ok(calls.some((call) => call.includes('/sections/4/all?type=2')),
        'the Plex show endpoint is requested with the series media type');
      ok(!calls.some((call) => call.includes('/sections/1/all')),
        'movie sections are not requested while measuring TV visibility');
    }

    globalThis.fetch = realFetch;

    // --- the route does not claim a complete search it did not perform ---
    const itemsRouteStart = serverSrc.indexOf("'/api/kometa/plex/items'");
    const itemsRoute = serverSrc.slice(
      itemsRouteStart,
      serverSrc.indexOf("app.get('/api/kometa/plex/poster'", itemsRouteStart));
    ok(/searchComplete:\s*!found\.partial/.test(itemsRoute),
      'a "not found" answer reports whether the whole library was actually searched');
    ok(/unreadableSections/.test(itemsRoute),
      'a partial search names the sections it could not read');

    // --- the client reads the library payload directly ---
    ok(appSrc.includes("kometaFetch('/api/kometa/plex/library')"),
      'the galaxy client asks Plex for movie libraries directly');
    ok(!appSrc.includes("'/api/kometa/plex/items?collection='"),
      'the galaxy no longer depends on collection names from the latest Kometa run');
    ok(/galaxy3D:\s*true/.test(appSrc),
      'the navigable 3D movie view is the default rather than a hidden opt-in');
    const mergeSrc = sliceFunction(appSrc, 'kometaGalaxyMergeLibraries');
    ok(mergeSrc, 'the Plex-library merge function was located');
    const mergeLibraries = new Function(mergeSrc + '\nreturn kometaGalaxyMergeLibraries;')();
    const merged = mergeLibraries([
      { name: 'Movies', items: [
        { ratingKey: '1', title: 'Alien' },
        { ratingKey: '2', title: 'Aliens' },
      ] },
      { name: 'Movies Dutch', items: [
        { ratingKey: '1', title: 'Alien' },
        { ratingKey: '3', title: 'Borgman' },
      ] },
    ]);
    eq(merged.length, 1,
      'multiple Plex movie libraries become one galaxy rather than separate spheres');
    same(merged[0].items.map((item) => item.title), ['Alien', 'Aliens', 'Borgman'],
      'the one galaxy de-duplicates titles by Plex rating key');
    eq(merged[0].items[2].library, 'Movies Dutch',
      'each merged title keeps the Plex library it came from for search results');
    ok(/plexWatchUrl\(result\.machineIdentifier,\s*item\.ratingKey\)/.test(serverSrc),
      'the authenticated route builds each Plex watch link from validated server data');
    ok(appSrc.includes('data-kmt-movie-panel="1"'),
      'the 3D galaxy renders a dedicated movie detail side panel');
    ok(sliceFunction(appSrc, 'kometaGalaxyMoviePanel'),
      'the movie detail renderer is in the Kometa module scope, not trapped inside the library merge');
    ok(appSrc.includes('data-kmt-movie-close="1"'),
      'the movie detail side panel has an explicit close control');
    ok(appSrc.includes('Open in Plex'),
      'the movie detail panel exposes the validated Plex watch link');
    ok(/parsed\.protocol !== 'https:'[\s\S]{0,180}parsed\.hostname !== plexHost/.test(appSrc),
      'the client revalidates the server-provided Plex link before rendering it');
    ok(g3dSrc.includes('new THREE.LineSegments'),
      'movies sharing a Plex collection are visibly linked');
    ok(g3dSrc.includes('FOCUS_FADE') && g3dSrc.includes('focusedCollection'),
      'collection focus fades unrelated titles instead of hiding them');
    ok(g3dSrc.includes('this.raycaster.intersectObjects(this.meshes, false)'),
      'movie posters are picked through the renderer rather than overlay hitboxes');
    for (const control of ['rotate-left', 'rotate-right', 'zoom-in', 'zoom-out', 'center']) {
      ok(appSrc.includes(`data-kmt-galaxy-control="${control}"`),
        `the visible camera controls include ${control}`);
    }
    ok(/kometaState\.tab === 'galaxy' && nextTab !== 'galaxy'[\s\S]{0,100}kometaGalaxyDeactivate/.test(appSrc),
      'leaving the Galaxy tab disposes its renderer and loaded Plex data');
    ok(/MutationObserver/.test(appSrc) && /kometaGalaxyIsOpen/.test(appSrc),
      'hiding the Kometa section also deactivates the galaxy');
    ok(/visibilitychange/.test(appSrc) && /document\.visibilityState/.test(appSrc),
      'a background browser tab does not keep the galaxy active');
    const mount3d = sliceFunction(appSrc, 'kometaGalaxyMount3D');
    const mountedPath = mount3d
      ? mount3d.slice(0, mount3d.indexOf('} catch (err)'))
      : '';
    ok(mountedPath && !/kometaPaint\(\)/.test(mountedPath),
      'mounting WebGL does not repaint away the canvas it just attached to');

    // --- the page does not report an unread section as missing artwork ---
    const incomplete = posterNote({
      configured: true, rendered: 100, artless: 40, searchIncomplete: 2,
    });
    ok(incomplete && /could not/i.test(incomplete),
      'an incomplete Plex search is reported as a search failure');
    ok(incomplete && !/Plex returned no cover/.test(incomplete),
      'an unread section is NOT reported as "Plex has no artwork" -- that claim was never established');
    const artlessOnly = posterNote({
      configured: true, rendered: 100, artless: 40, searchIncomplete: 0,
    });
    ok(artlessOnly && /no cover/i.test(artlessOnly),
      'positive control: with the library fully read, genuinely artless titles ARE reported as artless');

    // --- a collection Plex reports as empty is named, not silently absent ---
    const emptied = posterNote({
      configured: true, rendered: 100, artless: 40, searchIncomplete: 0, emptyInPlex: 3,
    });
    ok(emptied && /disagree/i.test(emptied),
      'a collection the log says holds titles but Plex reports as empty is reported as a disagreement between two sources');
    ok(emptied && !/no cover/.test(emptied),
      'that disagreement outranks the hollow-frame message: a collection missing from the sky is more confusing than a visible frame without art');
    const emptiedButUnread = posterNote({
      configured: true, rendered: 100, artless: 40, searchIncomplete: 2, emptyInPlex: 3,
    });
    ok(emptiedButUnread && /could not/i.test(emptiedButUnread),
      'when a section did not answer we do not claim Plex reported a collection empty -- the incomplete search still outranks it');
    const noneEmpty = posterNote({
      configured: true, rendered: 100, artless: 40, searchIncomplete: 0, emptyInPlex: 0,
    });
    ok(noneEmpty && /no cover/i.test(noneEmpty),
      'positive control: with nothing empty in Plex, the artless message is still the one shown');
  } catch (err) {
    ok(false, 'the Plex aggregation checks ran to completion', String(err && err.stack || err));
  }

  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail ? 1 : 0);
})();
