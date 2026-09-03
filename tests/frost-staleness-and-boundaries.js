/**
 * Staleness, and the two boundaries the site actually owns.
 *
 * ---- STALENESS ----
 *
 * Every board card already printed its age. What was missing was any
 * CONSEQUENCE attached to that age: "8d ago" and "2h ago" rendered in the same
 * muted grey, so a board whose producer had DIED was pixel-identical to one
 * whose producer simply had nothing to report. Detecting staleness is not the
 * same as accounting for it.
 *
 * The thresholds here are a first instrument, not a validated bound -- the same
 * status as the speech gate. Live boards span eight days; a daily brief three
 * days old is dead, an opportunity backlog eight days old may be perfectly
 * healthy. The right answer is a per-agent expected cadence declared by the
 * producer that knows it. Until that exists, one global threshold is what makes
 * the failure visible at all, and being visible is the precondition for tuning.
 *
 * The load-bearing property is NEGATIVE: nothing is ever hidden at any age. A
 * board that disappears is a worse signal than a stale one, because absence
 * reads as "nothing to report" -- the exact ambiguity this feature removes.
 *
 * ---- THE BOUNDARIES ----
 *
 * "Raw LAN addresses and ports are never sent to the browser."
 *
 * That rule currently holds for the integration URLs by CONSTRUCTION, and it is
 * worth understanding why, because the reason is the reusable part:
 * /api/settings/public is an explicit ALLOWLIST. It names the fields that go
 * out. A denylist would have to be updated every time a secret is added to
 * settings.json and would fail open when someone forgot; an allowlist fails
 * closed by default. `integrations.localaiUrl`, `searxngUrl` and `coquiTtsUrl`
 * are not leaked because nobody had to remember to exclude them.
 *
 * These checks pin that. An allowlist only fails closed while it stays an
 * allowlist, and the way it stops being one is a single well-meaning spread.
 *
 * The second boundary is private-life separation. HEARTH and KEEPER-LIFE are
 * private-life agents and must not reach a public surface. Note carefully what
 * is and is not testable HERE: the site does not assemble the work briefing --
 * briefings arrive as finished boards pushed by NEXUS -- so work-vs-private
 * separation INSIDE the authenticated view lives in the producer, not in this
 * repo. Writing a site-side test for it would be a test that cannot fail, which
 * is worse than no test because it reads as coverage. What the site does own is
 * the public/authenticated line, and that is what is asserted below.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const styleCss = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Extract the real implementation and RUN it.
//
// Source matching would only prove the text is present. These are behavioural
// claims -- "a two-day-old board is not marked" is about what the function
// RETURNS -- so the function is lifted out and executed against real clock
// arithmetic. If the extraction ever stops finding it, that is a hard failure
// rather than a silently skipped suite.
// ---------------------------------------------------------------------------
function extract(pattern, label) {
  const m = appJs.match(pattern);
  assert.ok(m, `could not extract ${label} from app.js -- the test cannot run, ` +
    'which is a failure and not a pass');
  return m[0];
}

const stalenessSrc = [
  extract(/const FROST_AGING_MS = [^;]+;/, 'FROST_AGING_MS'),
  extract(/const FROST_STALE_MS = [^;]+;/, 'FROST_STALE_MS'),
  extract(/function frostStaleness\(value\) \{[\s\S]*?\n {2}\}/, 'frostStaleness'),
].join('\n');

// eslint-disable-next-line no-new-func
const sandbox = new Function(`${stalenessSrc}
  return { frostStaleness, FROST_AGING_MS, FROST_STALE_MS };`)();

const { frostStaleness, FROST_AGING_MS, FROST_STALE_MS } = sandbox;
const DAY = 24 * 60 * 60 * 1000;
const ago = ms => new Date(Date.now() - ms).toISOString();

console.log('\nfrost staleness + owned boundaries\n');

// ---- thresholds -----------------------------------------------------------

check('the two thresholds are ordered, so "aging" is reachable', () => {
  assert.ok(FROST_AGING_MS < FROST_STALE_MS,
    `aging (${FROST_AGING_MS}) must be strictly less than stale (${FROST_STALE_MS}); ` +
    'if they cross or coincide the middle band silently disappears');
});

check('a fresh board is not marked at all', () => {
  assert.strictEqual(frostStaleness(ago(2 * 60 * 60 * 1000)), '');
});

check('a two-day-old board is still not marked', () => {
  assert.strictEqual(frostStaleness(ago(2 * DAY)), '',
    'marking normal cadence as a problem trains the reader to ignore the mark');
});

check('a four-day-old board is aging', () => {
  assert.strictEqual(frostStaleness(ago(4 * DAY)), 'aging');
});

check('an eight-day-old board is stale -- the live worst case', () => {
  // Boards on production span Aug 27 - Sep 3. This is the case that motivated
  // the feature, so it is pinned explicitly rather than left to the arithmetic.
  assert.strictEqual(frostStaleness(ago(8 * DAY)), 'stale');
});

check('the boundary is inclusive, so nothing falls between the bands', () => {
  assert.strictEqual(frostStaleness(ago(FROST_AGING_MS + 1000)), 'aging');
  assert.strictEqual(frostStaleness(ago(FROST_STALE_MS + 1000)), 'stale');
});

check('a missing or unparseable timestamp yields no claim, not a false "fresh"', () => {
  // Returning '' for absent input is right, but for a DIFFERENT reason than
  // returning '' for a recent one: there is no evidence, rather than evidence
  // of health. The value is the same; conflating the two would be the bug.
  assert.strictEqual(frostStaleness(null), '');
  assert.strictEqual(frostStaleness(''), '');
  assert.strictEqual(frostStaleness('not a date'), '');
  assert.strictEqual(frostStaleness(undefined), '');
});

check('a future timestamp is not marked stale by sign error', () => {
  assert.strictEqual(frostStaleness(new Date(Date.now() + 5 * DAY).toISOString()), '');
});

// ---- the negative property: nothing is ever hidden ------------------------

check('NOTHING IS HIDDEN -- staleness never filters a board out of a list', () => {
  // The whole point. A disappearing board reads as "nothing to report", which
  // is the ambiguity this feature exists to remove. Any filter keyed on the
  // staleness helper would rebuild the blindness it was added to fix.
  const filters = appJs.match(/\.filter\([^)]*frostStaleness[^)]*\)/g) || [];
  assert.strictEqual(filters.length, 0,
    `staleness is used in ${filters.length} filter expression(s): ${filters.join(' | ')}`);
  const guards = appJs.match(/if\s*\(\s*frostStaleness\([^)]*\)\s*(===|==)\s*['"]stale['"]\s*\)\s*return\s*''/g) || [];
  assert.strictEqual(guards.length, 0, 'a stale board must still render');
});

check('staleness is legible without colour', () => {
  // ~8% of male readers have a colour deficiency, and the dashboard gets
  // projected. A status carried only by hue is not a status for everyone.
  const rule = styleCss.match(/\.fcc-card-time\.is-stale\s*\{[^}]*\}/);
  assert.ok(rule, '.fcc-card-time.is-stale rule is missing');
  assert.ok(/text-decoration/.test(rule[0]),
    'is-stale carries colour only -- it needs a second, non-colour signal');
});

check('both bands are actually styled, so the JS class has a visual effect', () => {
  ['is-aging', 'is-stale'].forEach(cls => {
    assert.ok(styleCss.includes(`.fcc-card-time.${cls}`),
      `.fcc-card-time.${cls} has no rule -- the class would be inert`);
  });
});

// ---- the rollup -----------------------------------------------------------

check('an agent tile rolls up its NEWEST board, not its oldest', () => {
  // One abandoned board must not mark a live agent. The reduce keeps the max.
  const m = appJs.match(/const newest = mine\.reduce\([\s\S]*?\}, 0\);/);
  assert.ok(m, 'the newest-board rollup is missing from the tile renderer');
  assert.ok(/t > acc/.test(m[0]),
    'the rollup must keep the maximum timestamp; taking the minimum would mark ' +
    'every agent stale as soon as it had one old board');
});

check('the tile caption is emitted ON the staleness value, not merely computed', () => {
  // NAMED AFTER A MUTANT THAT SURVIVED. The first version of this check grepped
  // for the class name anywhere in app.js, which passes just as happily against
  // `false ? '<span class="fcc-agent-stale">' : ''` -- caption dead, token still
  // present. Presence of a string is not liveness of a branch.
  //
  // So the condition itself is asserted: the caption must be gated on `fresh`,
  // which is the staleness value, and nothing else.
  const m = appJs.match(/\(([A-Za-z0-9_]+)\s*\?\s*'<span class="fcc-agent-stale">'/);
  assert.ok(m, 'the fcc-agent-stale caption is not emitted from a conditional');
  assert.strictEqual(m[1], 'fresh',
    `the caption is gated on "${m[1]}" rather than the staleness value, so it ` +
    'cannot track staleness');
  assert.ok(/const fresh = newest \? frostStaleness\(newest\) : '';/.test(appJs),
    '`fresh` is not derived from frostStaleness(newest)');
  assert.ok(/\.fcc-agent-stale\s*\{/.test(styleCss), 'the caption has no styling');
});

check('the tile class is gated on the same value as the caption', () => {
  // Border and caption must agree; a tile that colours its border without
  // saying why is a status with no reading attached to it.
  assert.ok(/is-' \+ fresh/.test(appJs) || /' is-' \+ fresh/.test(appJs),
    'the tile modifier class is not derived from the staleness value');
});

// ---------------------------------------------------------------------------
// BOUNDARY 1 -- the public allowlist
// ---------------------------------------------------------------------------

const publicSettings = (() => {
  const start = serverJs.indexOf("app.get('/api/settings/public'");
  assert.ok(start > -1, "/api/settings/public not found -- cannot assert the boundary");
  const end = serverJs.indexOf('\n});', start);
  return serverJs.slice(start, end);
})();

function leaksIntegrations(src) {
  return /integrations/.test(src) || /localaiUrl|searxngUrl|coquiTtsUrl/.test(src);
}

check('the public settings payload carries no integration URLs', () => {
  assert.ok(!leaksIntegrations(publicSettings),
    'an internal service URL is reachable from an unauthenticated browser');
});

check('MUST-FAIL CONTROL: the leak detector actually detects a leak', () => {
  // Without this, the check above passes just as happily against a detector
  // that can never fire. A control has to be able to fail for the same reason
  // the test can.
  const mutated = publicSettings.replace(
    'siteName: settings.siteName,',
    'siteName: settings.siteName,\n    integrations: settings.integrations,');
  assert.notStrictEqual(mutated, publicSettings, 'the mutation did not apply');
  assert.ok(leaksIntegrations(mutated),
    'the detector missed an injected leak, so its silence proves nothing');
});

check('the public payload is an allowlist, not a spread of the settings object', () => {
  // The failure mode that would undo all of the above in one line.
  assert.ok(!/\.\.\.settings\b/.test(publicSettings),
    'spreading the whole settings object turns the allowlist into a denylist ' +
    'and leaks every field added from then on');
});

check('MUST-FAIL CONTROL: the spread detector detects a spread', () => {
  const mutated = publicSettings.replace('res.json({', 'res.json({\n    ...settings,');
  assert.notStrictEqual(mutated, publicSettings, 'the mutation did not apply');
  assert.ok(/\.\.\.settings\b/.test(mutated), 'the spread detector is inert');
});

// ---------------------------------------------------------------------------
// BOUNDARY 2 -- private-life agents never reach a public surface
// ---------------------------------------------------------------------------

check('the boards endpoint is authenticated', () => {
  const m = serverJs.match(/app\.get\('\/api\/frost\/boards',\s*([A-Za-z0-9_]+)/);
  assert.ok(m, 'GET /api/frost/boards not found');
  assert.strictEqual(m[1], 'requireAuth',
    `guarded by "${m[1]}" -- every private-life board travels through this route`);
});

check('MUST-FAIL CONTROL: the auth check reads the real guard', () => {
  // Proves the regex is reading the guard position rather than matching
  // anything that happens to sit on that line.
  const mutated = serverJs.replace(
    "app.get('/api/frost/boards', requireAuth",
    "app.get('/api/frost/boards', wideOpen");
  const m = mutated.match(/app\.get\('\/api\/frost\/boards',\s*([A-Za-z0-9_]+)/);
  assert.strictEqual(m[1], 'wideOpen',
    'the check does not actually read the guard name, so it cannot detect its removal');
});

check('the ingest route requires a token of real length', () => {
  const m = serverJs.match(/function frostIngestToken\(\)[\s\S]*?\n\}/);
  assert.ok(m, 'frostIngestToken not found');
  assert.ok(/length >= 32/.test(m[0]),
    'a short or unset token must disable ingest entirely rather than falling ' +
    'back to something guessable');
});

console.log(`\n  passed ${passed}  failed ${failed}\n`);
if (failed) process.exit(1);
