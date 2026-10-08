// Regression probe for the alphabetical sort control on the Kometa people
// lists.
//
// The lists are ordered by hand -- arrows, drag and drop -- and the order is
// meaningful: it is written straight back into a YAML file that Kometa reads on
// a schedule. "Sort A-Z" is therefore an editing operation like any other, and
// the two ways it can be wrong are both quiet.
//
//   1. A FALSE DIRTY FLAG. Sorting a list that is already in order must change
//      nothing. If it sets `dirty` anyway, Save lights up over a change that
//      does not exist, and a user who trusts the button rewrites a live
//      production file with byte-identical content. Nothing errors; the damage
//      is a pointless write and a backup file for a no-op. The naive
//      implementation -- sort, then always set dirty -- has exactly this bug,
//      so the no-op assertions below are the point of the file.
//
//   2. CROSS-LIST BLEED. Actors and directors are two independent arrays
//      rendered by the same function from the same state object. A sort keyed
//      off the wrong variable, or one that rebuilds state wholesale, reorders
//      both. On screen that looks like it worked, because the list you were
//      looking at did get sorted.
//
// Sorting is also deliberately case- AND accent-folding. The server-side name
// allowlist permits accented letters, so "Émile" is expected input, and a
// plain codepoint sort would file it after "Z" where nobody would look for it.
//
// These assertions run the SHIPPED functions rather than a copy of them. The
// browser bundle is a single closure that cannot be required, so the named
// function declarations are lifted out of public/js/app.js by source and
// evaluated in a vm sandbox with the handful of collaborators they touch
// stubbed. A re-implementation in the test would pass forever while the real
// button was broken -- that is the failure mode this avoids.
//
// Run: node tests/kometa-sort.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;

function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? '\n      ' + detail : ''}`); }
}

function same(actual, expected, name) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${b}\n      actual   ${a}`); }
}

console.log('\nkometa alphabetical sort\n' + '\u2500'.repeat(52));

const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');

// ---- lifting the shipped functions ----
//
// Every Kometa helper is declared at one indent inside the page closure, so a
// declaration runs from `  function name(` to the first line that is exactly
// `  }`. Deeper closing braces carry more indentation and cannot terminate the
// match early.
function extract(name) {
  const re = new RegExp('^  function ' + name + '\\([^]*?^  \\}$', 'm');
  const hit = re.exec(APP_JS);
  return hit ? hit[0] : null;
}

// The run of `  //` lines immediately above a declaration -- the note that
// explains WHY, which lives outside the braces and so outside extract().
function docBlock(name) {
  const at = APP_JS.indexOf('  function ' + name + '(');
  if (at < 0) return '';
  const before = APP_JS.slice(0, at).split(/\r?\n/);
  // The slice ends on the newline before the declaration, so split() leaves a
  // trailing empty element. Left in place it terminates the walk immediately
  // and every doc-block assertion reads an empty string.
  if (before.length && before[before.length - 1].trim() === '') before.pop();
  const lines = [];
  for (let i = before.length - 1; i >= 0 && /^\s*\/\//.test(before[i]); i--) lines.unshift(before[i]);
  return lines.join('\n');
}

const WANTED = ['kometaCompareNames', 'kometaSameOrder', 'kometaSort', 'kometaListMarkup'];const sources = {};
for (const name of WANTED) {
  sources[name] = extract(name);
  // Anti-vacuous: if the extractor silently misses, every behavioural
  // assertion below would be testing an undefined function and the suite
  // would report success while checking nothing.
  ok(typeof sources[name] === 'string' && sources[name].length > 40,
    `${name} was lifted out of app.js`,
    'the extractor found no such function -- it was renamed, reindented, or removed');
}

if (WANTED.some(n => !sources[n])) {
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(1);
}

function escapeHtmlRef(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// A fresh sandbox per scenario, so one test cannot leak state into the next.
function harness(state) {
  const sandbox = {
    kometaState: Object.assign(
      { actors: [], directors: [], dirty: false, notice: null }, state || {}),
    paints: 0,
    notices: [],
    focused: [],
    escapeHtml: escapeHtmlRef,
    saves: 0,
    kometaPaint() { sandbox.paints++; },
    kometaSetNotice(kind, text) { sandbox.notices.push([kind, text]); },
    // Present so that an implementation which auto-saved would run rather than
    // die on a ReferenceError. A crash is a failure too, but a crash proves
    // only that the sandbox is incomplete; a counter proves the behaviour.
    kometaSave() { sandbox.saves++; },
  };
  // kometaSort restores keyboard focus after a repaint. Report a button so the
  // focus path is actually executed rather than short-circuited on a null.
  sandbox.document = {
    querySelector(sel) {
      sandbox.focused.push(sel);
      return { disabled: false, focus() { sandbox.focused.push('FOCUSED'); } };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(WANTED.map(n => sources[n]).join('\n\n'), sandbox, { filename: 'app.js:kometa' });
  return sandbox;
}

// Prove the harness itself works before trusting anything it reports.
{
  const h = harness({ actors: ['b', 'a'] });
  ok(typeof h.kometaSort === 'function', 'the sandbox exposes kometaSort as a callable',
    'the lifted source did not define the function');
  ok(typeof h.kometaCompareNames === 'function', 'the sandbox exposes kometaCompareNames as a callable');
  ok(typeof h.kometaListMarkup === 'function', 'the sandbox exposes kometaListMarkup as a callable');
}

// ---- it actually reorders ----

{
  const h = harness({ actors: ['Sigourney Weaver', 'Cate Blanchett', 'Meryl Streep'] });
  h.kometaSort('actors');
  same(h.kometaState.actors, ['Cate Blanchett', 'Meryl Streep', 'Sigourney Weaver'],
    'an out-of-order list is reordered A-Z');
  ok(h.kometaState.dirty === true, 'a real reorder marks the form dirty');
  ok(h.paints === 1, 'a real reorder repaints exactly once',
    `repainted ${h.paints} times`);
}

{
  // Reverse order is the strongest ordering signal: a comparator that returns a
  // constant, or one wired backwards, cannot survive it.
  const h = harness({ actors: ['Zoe', 'Yves', 'Xavier', 'Willem'] });
  h.kometaSort('actors');
  same(h.kometaState.actors, ['Willem', 'Xavier', 'Yves', 'Zoe'],
    'a fully reversed list comes back in ascending order');
}

{
  const h = harness({ actors: ['Bob', 'Alice'] });
  const before = h.kometaState.actors;
  h.kometaSort('actors');
  ok(h.kometaState.actors === before,
    'the list is sorted in place, keeping the array identity state holds',
    'the array was replaced, which would strand any reference taken before the sort');
}

// ---- case insensitivity ----

{
  const h = harness({ actors: ['bob', 'Alice', 'CHARLIE'] });
  h.kometaSort('actors');
  same(h.kometaState.actors, ['Alice', 'bob', 'CHARLIE'],
    'sorting ignores case rather than putting capitals first');
}

{
  const h = harness({ actors: ['alice', 'Bob'] });
  h.kometaSort('actors');
  same(h.kometaState.actors, ['alice', 'Bob'],
    'a lowercase name already before an uppercase one is left alone');
  ok(h.kometaState.dirty === false,
    'case-only ordering differences do not manufacture a dirty flag');
}

{
  const h = harness({});
  ok(h.kometaCompareNames('alice', 'ALICE') === 0,
    'the comparator treats two spellings differing only in case as equal');
  ok(h.kometaCompareNames('Alice', 'Bob') < 0,
    'the comparator orders A before B');
  ok(h.kometaCompareNames('Bob', 'Alice') > 0,
    'the comparator orders B after A');
}

// ---- accented names ----

{
  // The failure this catches: a plain codepoint sort puts every accented name
  // after "Z", because U+00C9 sorts above every ASCII letter.
  const h = harness({ actors: ['Zoe Saldana', '\u00c9mile Hirsch', 'Fabien Frankel'] });
  h.kometaSort('actors');
  same(h.kometaState.actors, ['\u00c9mile Hirsch', 'Fabien Frankel', 'Zoe Saldana'],
    'an accented initial sorts as its base letter, not after Z');
}

{
  const h = harness({ actors: ['Renee Zellweger', 'Ren\u00e9e Falconetti', 'Amy Adams'] });
  h.kometaSort('actors');
  ok(h.kometaState.actors[0] === 'Amy Adams',
    'accented names do not displace an earlier plain name');
  ok(h.kometaCompareNames('Ren\u00e9e', 'Renee') === 0,
    'the comparator folds an accent to its base letter');
  ok(h.kometaCompareNames('\u00c9mile', 'Fabien') < 0,
    'an accented E still sorts before F');
}

// ---- already sorted: the no-op ----

{
  const h = harness({ actors: ['Amy Adams', 'Bill Murray', 'Cate Blanchett'] });
  h.kometaSort('actors');
  same(h.kometaState.actors, ['Amy Adams', 'Bill Murray', 'Cate Blanchett'],
    'an already-sorted list keeps its order');
  ok(h.kometaState.dirty === false,
    'sorting an already-sorted list does NOT mark the form dirty',
    'a spurious dirty flag arms Save over a change that does not exist');
  ok(h.paints === 0,
    'sorting an already-sorted list does not repaint',
    `repainted ${h.paints} times for a no-op`);
  ok(h.notices.length === 0,
    'sorting an already-sorted list does not disturb the notice area');
}

{
  const h = harness({ actors: ['Amy Adams', 'Bill Murray'], dirty: true });
  h.kometaSort('actors');
  ok(h.kometaState.dirty === true,
    'a no-op sort leaves an existing dirty flag alone rather than clearing it');
}

{
  const h = harness({ actors: ['Solo Name'] });
  h.kometaSort('actors');
  ok(h.kometaState.dirty === false, 'sorting a one-name list does not mark the form dirty');
  const empty = harness({ actors: [] });
  empty.kometaSort('actors');
  ok(empty.kometaState.dirty === false, 'sorting an empty list does not mark the form dirty');
}

{
  // Sorting twice must settle. A comparator that is not a consistent ordering
  // could keep reshuffling and keep re-arming Save.
  const h = harness({ actors: ['Cate', 'Amy', 'Bill'] });
  h.kometaSort('actors');
  h.kometaState.dirty = false;
  h.paints = 0;
  h.kometaSort('actors');
  ok(h.kometaState.dirty === false, 'a second sort of the same list is idempotent');
  ok(h.paints === 0, 'a second sort of the same list does not repaint');
}

// ---- the two lists are independent ----

{
  const h = harness({
    actors: ['Sigourney Weaver', 'Cate Blanchett'],
    directors: ['Ridley Scott', 'Denis Villeneuve', 'Akira Kurosawa'],
  });
  h.kometaSort('actors');
  same(h.kometaState.actors, ['Cate Blanchett', 'Sigourney Weaver'],
    'sorting actors sorts the actors');
  same(h.kometaState.directors, ['Ridley Scott', 'Denis Villeneuve', 'Akira Kurosawa'],
    'sorting actors leaves directors in their hand-picked order');
}

{
  const h = harness({
    actors: ['Sigourney Weaver', 'Cate Blanchett'],
    directors: ['Ridley Scott', 'Akira Kurosawa'],
  });
  h.kometaSort('directors');
  same(h.kometaState.directors, ['Akira Kurosawa', 'Ridley Scott'],
    'sorting directors sorts the directors');
  same(h.kometaState.actors, ['Sigourney Weaver', 'Cate Blanchett'],
    'sorting directors leaves actors in their hand-picked order');
}

{
  // Only the sorted list may be able to set dirty. If directors were already
  // in order, sorting them must not be rescued into "changed" by the actors
  // list being unsorted.
  const h = harness({
    actors: ['Zoe', 'Amy'],
    directors: ['Akira Kurosawa', 'Ridley Scott'],
  });
  h.kometaSort('directors');
  ok(h.kometaState.dirty === false,
    'a no-op sort of one list is not made dirty by the other list being unsorted');
  same(h.kometaState.actors, ['Zoe', 'Amy'], 'the untouched list is genuinely untouched');
}

// ---- no auto-save ----

{
  const h = harness({ actors: ['Zoe', 'Amy'], directors: ['Ridley Scott', 'Akira Kurosawa'] });
  h.kometaSort('actors');
  ok(h.saves === 0,
    'a sort that really reorders still does not save',
    `kometaSave was called ${h.saves} time(s) -- sorting must not write to the file`);
  h.kometaSort('directors');
  ok(h.saves === 0, 'sorting both lists in turn still does not save');

  ok(!/kometaSave\s*\(/.test(sources.kometaSort),
    'kometaSort never calls kometaSave -- order is persisted only by the Save button',
    'sorting must not write to the production file on its own');
  ok(!/kometaFetch|fetch\s*\(/.test(sources.kometaSort),
    'kometaSort issues no network request of its own');
}

// ---- the control itself ----

function markupFor(kind, names) {
  const h = harness({ [kind]: names });
  return h.kometaListMarkup({ kind: kind, title: kind === 'actors' ? 'Favourite Actors' : 'Favourite Directors' });
}

function metricMarkupFor(kind, name, metric) {
  const h = harness({
    [kind]: [name],
    peopleMetrics: { [kind]: { [name]: metric } },
  });
  return h.kometaListMarkup({ kind, title: kind === 'actors' ? 'Favourite Actors' : 'Favourite Directors' });
}

{
  const actors = markupFor('actors', ['Amy Adams', 'Bill Murray']);
  const directors = markupFor('directors', ['Akira Kurosawa', 'Ridley Scott']);

  ok(/data-kmt-sort="actors"/.test(actors),
    'the actors list renders its own sort control');
  ok(!/data-kmt-sort="directors"/.test(actors),
    'the actors list does not render a control bound to directors',
    'the control must be per-list, not global');
  ok(/data-kmt-sort="directors"/.test(directors),
    'the directors list renders its own sort control');
  ok(!/data-kmt-sort="actors"/.test(directors),
    'the directors list does not render a control bound to actors');

  ok(/aria-label="Sort actors A to Z"/.test(actors),
    'the actors sort button carries a clear accessible name');
  ok(/aria-label="Sort directors A to Z"/.test(directors),
    'the directors sort button carries a clear accessible name');

  const button = /<button[^>]*data-kmt-sort="actors"[^>]*>/.exec(actors);
  ok(button && /type="button"/.test(button[0]),
    'the sort button is type="button" so it cannot submit the add-name form',
    button ? button[0] : 'no button matched');
  ok(button && !/\sdisabled/.test(button[0]),
    'the sort button is enabled when there is more than one name');
}

{
  const one = markupFor('actors', ['Amy Adams']);
  const oneButton = /<button[^>]*data-kmt-sort="actors"[^>]*>/.exec(one);
  ok(oneButton && /\sdisabled/.test(oneButton[0]),
    'the sort button is disabled when there is nothing to reorder',
    oneButton ? oneButton[0] : 'no button matched');
}

{
  const nasty = markupFor('actors', ['<img src=x onerror=alert(1)>', 'Amy Adams']);
  ok(!/<img src=x/.test(nasty),
    'a hostile stored name is still escaped in the list the sort control sits in',
    'the header rewrite must not have introduced an unescaped path');
}

{
  const complete = metricMarkupFor('actors', 'Amy Adams', {
    movies: { count: 12 },
    tv: { count: 3, unit: 'series' },
    complete: true,
  });
  ok(/15 in Plex/.test(complete),
    'a complete person metric renders the combined Plex count inline');
  ok(/Complete Plex coverage: Movies 12 · TV series 3/.test(complete),
    'the inline Plex badge preserves its movie and TV breakdown in the title');

  const partial = metricMarkupFor('directors', 'Jane Doe', {
    movies: { count: 4 },
    tv: { count: null, unit: 'episodes' },
    complete: false,
  });
  ok(/4\+ in Plex/.test(partial),
    'a partial person metric is visibly a minimum rather than a complete total');
  ok(/Partial Plex coverage: Movies 4 · TV episodes Unavailable/.test(partial),
    'a partial badge explains which Plex dimension is unavailable');
}

// ---- wiring ----

{
  ok(/e\.target\.closest\('\[data-kmt-sort\]'\)/.test(APP_JS),
    'the delegated click handler looks for the sort control',
    'matching the attribute anywhere in the file is not enough -- the handler itself must');
  ok(/closest\('\[data-kmt-sort\]'\)[^]{0,160}kometaSort\(/.test(APP_JS),
    'the click handler dispatches to kometaSort',
    'a rendered button with no handler is a dead control');
  ok(/kometaSort\(sort\.dataset\.kmtSort\)/.test(APP_JS),
    'the handler passes the kind from the button that was clicked',
    'hardcoding a kind here would sort the wrong list');
}

{
  // Requirement, not decoration: the next person needs to know that surname
  // sorting was weighed and turned down, or they will "fix" it.
  const note = docBlock('kometaCompareNames');
  ok(/surname/i.test(note),
    'the comparator records that surname sorting was considered and rejected',
    'without the note this reads as an oversight rather than a decision');
  ok(/reject|considered/i.test(note),
    'the note frames surname sorting as a decision, not a limitation');
  ok(/localeCompare/.test(sources.kometaCompareNames),
    'the comparator sorts locale-aware rather than by raw codepoint');
  ok(/sensitivity/.test(sources.kometaCompareNames),
    'the comparator passes explicit collation options');
}

// ---- cache busting ----
//
// public/js/app.js and public/css/style.css both changed for this feature.
// Served `immutable`, so an unbumped reference ships the feature to nobody.
// tests/static-asset-versioning.js proves the coupling in general; these two
// pin the specific numbers this change is responsible for.
{
  const INDEX = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const appRef = /\/js\/app\.js\?v=(\d+)/.exec(INDEX);
  const cssRef = /\/css\/style\.css\?v=(\d+)/.exec(INDEX);
  ok(appRef && Number(appRef[1]) >= 20,
    'index.html requests app.js at v20 or later',
    appRef ? `found v${appRef[1]}` : 'no versioned reference to app.js');
  ok(cssRef && Number(cssRef[1]) >= 16,
    'index.html requests style.css at v16 or later',
    cssRef ? `found v${cssRef[1]}` : 'no versioned reference to style.css');
}

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
