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

// The first version of this section asserted the handler source does not
// contain the word "integrations". The peer session showed that is inert, and
// the codebase already proves it: publicGaId() returns
// settings.integrations.gaId, so a value from the object holding the LAN URLs
// is in the unauthenticated payload right now, and the check was green.
//
// Four helpers are handed the whole settings object and each decides what to
// return. A source-text check watches the handler body -- the one place a leak
// is least likely to be written. Absence of a string is not absence of the
// data, which is the exact mirror of the mutant that survived earlier today.
//
// So the protection is now a mechanism (lib/publicPayloadGuard.js) applied at
// the boundary where all four routes have converged, and these checks exercise
// that mechanism by running it. What remains a source assertion is only the
// WIRING -- whether the handler calls it -- which is genuinely a source fact
// and carries its own must-fail control.

const { guardPublicPayload, containsPrivateHost } =
  require(path.join(root, 'lib/publicPayloadGuard.js'));

const quiet = () => {};

check('the guard strips a private address regardless of which key carries it', () => {
  // Values, not key names. The guard cannot know which helper produced them,
  // which is the property that makes it survive a fifth route being added.
  const out = guardPublicPayload({
    gaId: 'http://192.168.1.5:10000',
    nested: { deep: { url: 'http://10.0.0.7:8080/x' } },
    list: ['http://172.20.4.4:99', 'https://ai.snfx.nl'],
  }, 't', quiet);
  assert.strictEqual(out.gaId, '');
  assert.strictEqual(out.nested.deep.url, '');
  assert.strictEqual(out.list[0], '');
  assert.strictEqual(out.list[1], 'https://ai.snfx.nl', 'a public host was destroyed');
});

check('THE CONTROL THE OLD TEST COULD NOT RUN: widening publicGaId is caught', () => {
  // The plausible edit: publicGaId already reaches into settings.integrations,
  // so returning the whole object is one word away. The old source-text test
  // could not see this, because the leak happens in the helper and never
  // appears in the handler body.
  const settings = {
    integrations: {
      gaId: 'G-9XT4M85PR1',
      localaiUrl: 'http://192.168.1.5:10000',
      searxngUrl: 'http://192.168.1.5:10002',
      coquiTtsUrl: 'http://192.168.1.5:10024',
    },
  };
  const widened = guardPublicPayload({ gaId: settings.integrations }, 't', quiet);
  assert.strictEqual(widened.gaId.localaiUrl, '', 'the LAN URL survived the guard');
  assert.strictEqual(widened.gaId.searxngUrl, '');
  assert.strictEqual(widened.gaId.coquiTtsUrl, '');
  assert.strictEqual(widened.gaId.gaId, 'G-9XT4M85PR1',
    'the guard destroyed a legitimate value while removing the leak');
});

check('the guard reports what it removed instead of repairing silently', () => {
  // A silent repair is how a real leak stays undiscovered. The operator has to
  // learn that something started routing internal addresses outward.
  let msg = '';
  guardPublicPayload({ a: { b: 'http://192.168.1.5:1' } }, 'X', (m) => { msg = m; });
  assert.ok(/a\.b/.test(msg), 'the log does not say which field leaked');
  assert.ok(/X/.test(msg), 'the log does not say which endpoint leaked');
  let quietMsg = null;
  guardPublicPayload({ a: 'https://snfx.nl' }, 'X', (m) => { quietMsg = m; });
  assert.strictEqual(quietMsg, null, 'the guard warns when nothing was removed');
});

check('the false-positive boundary is asserted with inputs that REACH it', () => {
  // The first version of this check used "10.2.3", "v5.4.24" and "a 10.1
  // rating". All three have three numeric groups and are rejected on octet
  // count before the anchoring logic is consulted -- so it passed for a reason
  // unrelated to its name and would have survived deleting every anchor in the
  // pattern. Third vacuous check in this change, and the most persuasive,
  // because a green NEGATIVE assertion reads as reassurance in a way a green
  // positive does not.
  //
  // These inputs all have four groups, so they exercise the real branch.
  const out = guardPublicPayload({
    publicQuad: '8.8.8.8',
    justBelow: 'http://172.15.0.1:80',
    justAbove: 'http://172.32.0.1:80',
    build: 'build 200.100.50.25',
  }, 't', quiet);
  assert.strictEqual(out.publicQuad, '8.8.8.8', 'a public address was destroyed');
  assert.strictEqual(out.justBelow, 'http://172.15.0.1:80', '172.15 is public');
  assert.strictEqual(out.justAbove, 'http://172.32.0.1:80', '172.32 is public');
  assert.strictEqual(out.build, 'build 200.100.50.25', 'a public quad was destroyed');
});

check('the 172.16-31 boundary is exact on both edges', () => {
  // The range people get wrong. Asserted in both directions in one check so a
  // pattern that matched all of 172.x would fail here rather than look correct.
  const out = guardPublicPayload({
    lo: 'http://172.16.0.1/', hi: 'http://172.31.255.1/',
    under: 'http://172.15.255.1/', over: 'http://172.32.0.1/',
  }, 't', quiet);
  assert.strictEqual(out.lo, '', '172.16 is private and survived');
  assert.strictEqual(out.hi, '', '172.31 is private and survived');
  assert.strictEqual(out.under, 'http://172.15.255.1/', '172.15 is public');
  assert.strictEqual(out.over, 'http://172.32.0.1/', '172.32 is public');
});

check('THE ACCEPTED FALSE POSITIVE is asserted, not left to be discovered', () => {
  // A bare private-range quad IS blanked even when it is a version. That is a
  // chosen trade -- dropping the ^ anchor would fix it but would also stop
  // catching a bare "192.168.1.5" with no scheme, which is a real leak shape.
  // Pinning it here means the next person meets the decision instead of the
  // symptom, and a change in the behaviour has to be deliberate.
  const out = guardPublicPayload({ ver: '10.0.1.2', bareHost: '192.168.1.5' }, 't', quiet);
  assert.strictEqual(out.ver, '',
    'the accepted false positive changed -- if that was intended, check that a ' +
    'bare "192.168.1.5" with no scheme is still caught before accepting it');
  assert.strictEqual(out.bareHost, '',
    'a bare private host with no scheme is no longer caught, which is the ' +
    'reason the false positive above is tolerated');
});

check('a private host in a KEY is removed, not just in a value', () => {
  // A key is an arrival path the guard was not inspecting at all. The entry is
  // dropped rather than the key blanked, because two blanked keys would collide
  // and silently merge unrelated subtrees.
  //
  // A mutation survivor forced the second half: asserting only that no key
  // matches /192\.168/ also passes when the key is blanked to "", which is the
  // collision case the comment above says is being avoided. A rationale in a
  // comment is not a tested property.
  const out = guardPublicPayload({ 'http://192.168.1.5': { a: 1 }, keep: 2 }, 't', quiet);
  assert.ok(!Object.keys(out).some(k => /192\.168/.test(k)), 'the key survived');
  assert.ok(!('' in out),
    'the offending key was blanked rather than dropped; two such keys would ' +
    'collide and merge unrelated subtrees');
  assert.deepStrictEqual(Object.keys(out), ['keep'], 'the entry was not dropped');
  assert.strictEqual(out.keep, 2, 'a clean sibling was dropped with it');
  // And the removal is reported, so a dropped subtree is never silent.
  let msg = '';
  guardPublicPayload({ 'http://192.168.1.5': 1 }, 'X', (m) => { msg = m; });
  assert.ok(/\(key\)/.test(msg), 'a dropped key is not named in the log');
});

check('IPv6 ULA and .local hosts are covered as declared', () => {
  const out = guardPublicPayload({
    ula: 'http://[fd00::1]:8080', mdns: 'http://tower.local:10000',
    file: 'config.local', pub: 'https://snfx.nl',
  }, 't', quiet);
  assert.strictEqual(out.ula, '', 'IPv6 ULA survived');
  assert.strictEqual(out.mdns, '', 'a .local host survived');
  // The asymmetry with the v4 rule, asserted so it stays deliberate.
  assert.strictEqual(out.file, 'config.local',
    'a bare .local string is a plausible filename and must not be blanked');
  assert.strictEqual(out.pub, 'https://snfx.nl', 'a public host was destroyed');
});

check('the guard does not touch non-strings', () => {
  const out = guardPublicPayload({ n: 5, b: true, z: null, arr: [1, 2] }, 't', quiet);
  assert.strictEqual(out.n, 5);
  assert.strictEqual(out.b, true);
  assert.strictEqual(out.z, null);
  assert.deepStrictEqual(out.arr, [1, 2]);
});

check('MUST-FAIL CONTROL: the detector is not inert', () => {
  assert.ok(containsPrivateHost('http://192.168.1.5:10000'), 'detector missed 192.168');
  assert.ok(containsPrivateHost('http://10.0.0.1/x'), 'detector missed 10.x');
  assert.ok(containsPrivateHost('http://172.16.0.1:80'), 'detector missed 172.16');
  assert.ok(!containsPrivateHost('https://nas.snfx.nl'), 'detector fires on a clean host');
});

check('the guard has a caller -- it is mounted as middleware', () => {
  // The premise of every behavioural check above is that this function runs in
  // production. A mechanism nobody calls is the dead-code class the peer and I
  // both keep finding, and it would make all of them tests of a function with no
  // caller.
  //
  // The wiring moved: the guard used to wrap this one handler's payload, and now
  // covers every unauthenticated /api response. tests/public-surface-guard.js
  // owns the detail; this asserts only the premise this file depends on.
  assert.ok(/app\.use\('\/api',\s*publicPayloadMiddleware\(\)\)/.test(serverJs),
    'the public payload guard is no longer mounted anywhere, so every ' +
    'behavioural check above is testing a function with no caller');
});

check('MUST-FAIL CONTROL: the wiring check detects an unmounted guard', () => {
  const mutated = serverJs.replace("app.use('/api', publicPayloadMiddleware())", '');
  assert.notStrictEqual(mutated, serverJs, 'the mutation did not apply');
  assert.ok(!/app\.use\('\/api',\s*publicPayloadMiddleware\(\)\)/.test(mutated),
    'the wiring check would not notice the guard being unmounted');
});

check('ONE MECHANISM: this handler does NOT also wrap its own payload', () => {
  // Belt-and-braces here would cost something real: two mechanisms guarding the
  // same bytes produce two warnings from two places if a leak ever fires, and
  // the origin has to be unambiguous at exactly that moment.
  assert.ok(!/guardPublicPayload\(/.test(publicSettings),
    '/api/settings/public wraps its payload again on top of the middleware');
});

check('the public payload is an allowlist, not a spread of the settings object', () => {
  // The failure mode that would undo all of the above in one line.
  assert.ok(!/\.\.\.settings\b/.test(publicSettings),
    'spreading the whole settings object turns the allowlist into a denylist ' +
    'and leaks every field added from then on');
});

check('MUST-FAIL CONTROL: the spread detector detects a spread', () => {
  // Re-anchored on `res.json({`, which is the opening line again now that the
  // per-route wrap is gone. This control has now failed twice on an anchor that
  // stopped existing -- both times correctly, and both times because it checks
  // that its mutation applied rather than assuming it did.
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
