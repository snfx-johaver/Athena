// Regression probe for LinkedIn token expiry: degrees, honesty, and the
// scheduled post that outlives its own credential.
//
// ---------------------------------------------------------------------------
// THE SITUATION THIS WAS WRITTEN FOR
// ---------------------------------------------------------------------------
// The stored LinkedIn access token expires 2026-10-31T11:36Z. `refresh_token`
// is NULL and always will be: LinkedIn issues refresh tokens only to approved
// Marketing Developer Platform partners, so renewal is necessarily a manual
// browser round trip by the site owner. No code anywhere can fix that, and code
// that appeared to would be the most expensive lie in the repository.
//
// lib/oauthAccountStatus.js already made the expiry legible in the admin badge,
// with degrees rather than a boolean, and tests/linkedin-status.js pins it. The
// badge was honest. The PUBLISH WORKER was not, and the worker is what actually
// runs at the moment a scheduled post fires. social/queue.js read:
//
//     if (account.token_expires_at && new Date(account.token_expires_at) < new Date()) {
//       const refreshed = await provider.refreshToken(account.refresh_token || account.access_token);
//
// Three defects, all of which this file exercises BEHAVIOURALLY:
//
//   1. `|| account.access_token` sends an EXPIRED ACCESS TOKEN to the token
//      endpoint dressed as a refresh token, and reports the rejection as
//      "Token refresh failed" -- naming a mechanism this application does not
//      have. That is worse than a generic error, because it sends the reader
//      somewhere specific and wrong.
//   2. The failure is thrown as an ordinary Error, so the queue retries it five
//      times with exponential backoff. An expired token does not un-expire over
//      eight minutes.
//   3. `new Date('not-a-date') < new Date()` is FALSE, like every comparison
//      with NaN. So a corrupt token_expires_at took the same branch as a
//      comfortably valid one -- a probe that cannot tell, reporting fine. A
//      NULL expiry did the same via the `account.token_expires_at &&`
//      short-circuit. Exactly the shape tts-provider-health, tts-fallback-
//      honesty, frost-error-honesty and oauth-token-error all exist to forbid.
//
// ---------------------------------------------------------------------------
// WHY THIS SUITE LIFTS AND EXECUTES THE OLD CODE
// ---------------------------------------------------------------------------
// A guard that goes red against the pre-fix tree because an export is missing
// has tested exactly one thing: that the export is missing. It proves nothing
// about behaviour and it would pass against a fix that was wired up but wrong.
//
// So the decision core below is dual-sourced. When lib/socialTokenPreflight.js
// is present the assertions run against it. When it is NOT -- i.e. against the
// pre-fix tree -- the harness LIFTS THE TWO ORIGINAL EXPRESSIONS OUT OF THE
// SHIPPED social/queue.js AND EVALUATES THEM, with `Date` replaced by a clocked
// stand-in so the ambient-clock read is controlled rather than avoided. Every
// assertion below therefore runs real code on both trees, and against the old
// tree it runs and returns the WRONG ANSWER. That is the only kind of red worth
// having.
//
// Anti-vacuity is asserted before anything else: if neither source can be
// obtained, the harness has nothing to judge and that is CANNOT TELL, reported
// as a failure rather than skipped into a green run.
//
// ---------------------------------------------------------------------------
// NO REAL CLOCK, ANYWHERE
// ---------------------------------------------------------------------------
// Every time in this file is injected. The token expires in October; a suite
// that read the wall clock would be green today, red in November, and would
// have been proving nothing in between.
//
// Run: node tests/linkedin-token-expiry.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const siteTime = require('../public/utils/siteTime');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nLinkedIn token expiry: degrees, honesty, scheduling\n' + '\u2500'.repeat(58));

const QUEUE_JS = fs.readFileSync(path.join(ROOT, 'social/queue.js'), 'utf8');
const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'social/router.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');
const PROVIDER_JS = fs.readFileSync(path.join(ROOT, 'social/providers/linkedinProvider.js'), 'utf8');

const DAY = 24 * 60 * 60 * 1000;
// A fixed instant. Chosen to sit before the real token's 2026-10-31 expiry so
// the fixtures read like the situation they were written for, but nothing here
// depends on the wall clock agreeing.
const NOW = Date.parse('2026-09-17T12:00:00Z');
const REAL_EXPIRY = '2026-10-31T11:36:00Z';

// ---------------------------------------------------------------------------
// The clocked Date. `new Date()` with no arguments yields the injected instant;
// every other construction behaves normally. This is what lets the ORIGINAL
// expression -- which reads the ambient clock -- be tested deterministically
// instead of being rewritten into something testable and therefore no longer
// the thing under test.
// ---------------------------------------------------------------------------
function clockedDate(nowMs) {
  return new Proxy(Date, {
    construct(target, args) {
      return args.length === 0 ? new target(nowMs) : new target(...args);
    },
  });
}

// ---------------------------------------------------------------------------
// 0. Which decision core are we judging?
// ---------------------------------------------------------------------------
console.log('\n  the harness (anti-vacuity)');

let preflight = null;
try {
  preflight = require('../lib/socialTokenPreflight');
} catch { preflight = null; }

const LEGACY_GUARD = (/if \((account\.token_expires_at && new Date\(account\.token_expires_at\) < new Date\(\))\)/
  .exec(QUEUE_JS) || [null, null])[1];
const LEGACY_REFRESH_ARG = (/refreshToken\((account\.refresh_token \|\| account\.access_token)\)/
  .exec(QUEUE_JS) || [null, null])[1];

const HAVE_NEW = Boolean(preflight && typeof preflight.decidePublishToken === 'function');
const HAVE_LEGACY = Boolean(LEGACY_GUARD && LEGACY_REFRESH_ARG);

ok(HAVE_NEW || HAVE_LEGACY,
  'a decision core was obtained to judge (new module, or the shipped legacy expressions)',
  'neither lib/socialTokenPreflight.js nor the original queue.js expressions could be '
  + 'located. Every behavioural assertion below would be vacuous. This is CANNOT TELL, '
  + 'not a pass.');

/**
 * The pre-fix decision, reconstructed from EXECUTED shipped source rather than
 * re-described in prose. Only the two expressions are lifted; the branching
 * around them is what the worker literally did with their values.
 */
function legacyDecide(account, now) {
  const sandbox = { account, Date: clockedDate(now) };
  const expired = vm.runInNewContext(`(${LEGACY_GUARD})`, sandbox);
  if (!expired) {
    // The worker fell straight through to publishing, having established
    // nothing. It did not distinguish "checked and fine" from "could not
    // check", which is the defect.
    return { action: 'publish', verified: true, permanent: false, refreshTokenSent: null };
  }
  const refreshTokenSent = vm.runInNewContext(`(${LEGACY_REFRESH_ARG})`, { account });
  return { action: 'refresh', verified: true, permanent: false, refreshTokenSent };
}

function decide(account, now) {
  if (HAVE_NEW) {
    const d = preflight.decidePublishToken(account, now, 'linkedin');
    return {
      action: d.action,
      verified: d.verified,
      permanent: d.permanent,
      reason: d.reason,
      state: d.state,
      message: d.message,
      // The new core reaches REFRESH only on a real refresh token, so this is
      // the value it would hand the provider.
      refreshTokenSent: d.action === 'refresh' ? account.refresh_token : null,
    };
  }
  return legacyDecide(account, now);
}

// Positive control on the harness itself. Without this, a `decide` that threw
// for every fixture would turn every assertion below into a caught failure that
// looked like a real verdict.
{
  let sane = null;
  try { sane = decide({ token_expires_at: new Date(NOW + 40 * DAY).toISOString() }, NOW); } catch {}
  ok(sane && typeof sane.action === 'string',
    'the decision core returns a decision for an ordinary live token (positive control)',
    `got ${JSON.stringify(sane)}`);
}

// ---------------------------------------------------------------------------
// 1. The boundaries, by name.
// ---------------------------------------------------------------------------
console.log('\n  boundaries: comfortably valid \u2192 near \u2192 exactly at \u2192 past \u2192 unknown');

const account = (over) => Object.assign({
  account_name: 'Joris Haverkort',
  access_token: 'AQV-live-access-token',
  refresh_token: null,
  provider_account_id: 'abc',
}, over);

{
  // -- comfortably valid --------------------------------------------------
  const valid = decide(account({ token_expires_at: new Date(NOW + 44 * DAY).toISOString() }), NOW);
  ok(valid.action === 'publish', 'comfortably valid: publishes', `got ${valid.action}`);
  ok(valid.verified === true,
    'comfortably valid: reported as actually checked',
    'this is the positive half of the honesty pair -- if this cannot be true, `verified` is meaningless');

  // -- near expiry --------------------------------------------------------
  const near = decide(account({ token_expires_at: new Date(NOW + 5 * DAY).toISOString() }), NOW);
  ok(near.action === 'publish',
    'near expiry: still publishes, because the token still works',
    `got ${near.action} -- refusing here would invent an outage`);
  ok(near.verified === true, 'near expiry: reported as checked');
  ok(HAVE_NEW ? near.reason === preflight.REASONS.EXPIRING : true,
    'near expiry: distinguishable from comfortably valid',
    `40 days and 5 days are different operational situations; got reason=${near.reason}`);
  ok(HAVE_NEW ? near.reason !== valid.reason : true,
    'near expiry and comfortably valid do not collapse into one state',
    `both reported reason=${near.reason}`);

  // -- exactly at expiry --------------------------------------------------
  // The pre-fix guard is `stored < now`, so at the exact instant it is FALSE
  // and the worker published as though nothing were wrong. The badge's
  // summariser calls that same instant expired. The two disagreed.
  const exact = decide(account({ token_expires_at: new Date(NOW).toISOString() }), NOW);
  ok(exact.action === 'refuse',
    'exactly at expiry: refused',
    `got ${exact.action}. The instant of expiry is not a live token, and `
    + 'lib/oauthAccountStatus.js already treats it as expired -- a worker that disagrees '
    + 'with the badge means one of the two is lying to the operator.');
  ok(exact.permanent === true,
    'exactly at expiry: the refusal is permanent, so no retries are scheduled',
    `got permanent=${exact.permanent}`);

  // -- already expired ----------------------------------------------------
  const dead = decide(account({ token_expires_at: new Date(NOW - 3 * DAY).toISOString() }), NOW);
  ok(dead.action === 'refuse',
    'already expired: refused, NOT sent to a refresh that cannot work',
    `got action=${dead.action}. refresh_token is NULL and LinkedIn will never issue one `
    + 'to this app, so a refresh attempt is a guaranteed failure reported as the wrong cause.');
  ok(dead.permanent === true,
    'already expired: marked permanent, so the five doomed retries do not run',
    `got permanent=${dead.permanent}. An expired token does not un-expire over 8 minutes `
    + 'of exponential backoff.');
  ok(dead.refreshTokenSent === null,
    'already expired: nothing is offered to the token endpoint as a refresh token',
    `got ${JSON.stringify(dead.refreshTokenSent)} -- the old code sent the EXPIRED ACCESS `
    + 'TOKEN here, which is how "cannot be renewed" became "renewal failed".');

  // -- expiry unknown: NULL -----------------------------------------------
  const nulled = decide(account({ token_expires_at: null }), NOW);
  ok(nulled.verified === false,
    'expiry unknown (NULL): NOT reported as a checked, healthy token',
    `got verified=${nulled.verified}. A missing date reads as "fine" in a naive `
    + 'implementation, which is where honesty rules usually break.');
  ok(nulled.action === 'publish',
    'expiry unknown (NULL): still attempts the post',
    `got ${nulled.action}. "Cannot tell" means do not CLAIM a verdict -- it does not `
    + 'mean assume the worst and invent an outage.');

  // -- expiry unknown: unparseable ----------------------------------------
  // The headline case. `new Date('not-a-date') < new Date()` is false, so the
  // pre-fix worker treated a corrupt column exactly like a healthy one.
  const junk = decide(account({ token_expires_at: 'not-a-date' }), NOW);
  ok(junk.verified === false,
    'expiry unparseable: NOT reported as a checked, healthy token',
    `got verified=${junk.verified}. NaN comparisons are all false, so the original `
    + 'guard silently classified garbage as "not expired".');
  ok(junk.action === 'publish',
    'expiry unparseable: still attempts the post rather than blocking on a bad column',
    `got ${junk.action}`);
  ok(nulled.verified === junk.verified,
    'NULL and unparseable expiries are treated alike: both are "cannot tell"');

  // -- the real, measured token -------------------------------------------
  const real = decide(account({ token_expires_at: REAL_EXPIRY }), NOW);
  ok(real.action === 'publish' && real.verified === true,
    `the production token (${REAL_EXPIRY}) publishes today, as it should`,
    `got ${JSON.stringify(real)}`);
  const realAfter = decide(account({ token_expires_at: REAL_EXPIRY }), Date.parse('2026-11-01T00:00:00Z'));
  ok(realAfter.action === 'refuse' && realAfter.permanent === true,
    'the production token is refused the day after it expires, permanently',
    `got ${JSON.stringify(realAfter)}`);
}

// ---------------------------------------------------------------------------
// 2. The refresh path is not deleted -- it is gated on a REAL refresh token.
// ---------------------------------------------------------------------------
console.log('\n  refresh is gated, not removed');

if (HAVE_NEW) {
  const refreshable = decide(account({
    token_expires_at: new Date(NOW - DAY).toISOString(),
    refresh_token: 'AQW-a-genuine-refresh-token',
  }), NOW);
  ok(refreshable.action === 'refresh',
    'an expired token WITH a stored refresh token is refreshed',
    `got ${refreshable.action}. Instagram does issue refresh tokens, and deleting the `
    + 'path would be a different kind of dishonesty.');
  ok(refreshable.refreshTokenSent === 'AQW-a-genuine-refresh-token',
    'the refresh token sent is the refresh token, not the access token');
  ok(refreshable.permanent === false,
    'a refreshable expiry is not a permanent failure');

  for (const empty of ['', '   ', null, undefined, 0, {}]) {
    const d = decide(account({ token_expires_at: new Date(NOW - DAY).toISOString(), refresh_token: empty }), NOW);
    ok(d.action === 'refuse',
      `refresh_token = ${JSON.stringify(empty)} does not count as a refresh token`,
      `got ${d.action}`);
  }

  ok(preflight.hasUsableRefreshToken({ refresh_token: 'x' }) === true
    && preflight.hasUsableRefreshToken({ refresh_token: '' }) === false
    && preflight.hasUsableRefreshToken({ access_token: 'x' }) === false
    && preflight.hasUsableRefreshToken(null) === false,
    'hasUsableRefreshToken never accepts an access token as a substitute');
}

// ---------------------------------------------------------------------------
// 3. The message names the right problem.
// ---------------------------------------------------------------------------
console.log('\n  the failure says what actually happened');

if (HAVE_NEW) {
  const dead = preflight.decidePublishToken(
    account({ token_expires_at: REAL_EXPIRY }), Date.parse('2026-11-05T00:00:00Z'), 'linkedin');

  ok(/expired/i.test(dead.message), 'the refusal says the token expired', dead.message);
  ok(/2026-10-31/.test(dead.message),
    'the refusal names the date, so the reader does not have to go and look it up',
    dead.message);
  ok(/reconnect/i.test(dead.message) && /admin/i.test(dead.message),
    'the refusal says what to do and where',
    dead.message);
  ok(/LinkedIn/.test(dead.message), 'the refusal names the provider', dead.message);
  ok(!/refresh failed/i.test(dead.message),
    'the refusal does NOT claim a refresh was attempted and failed',
    `"${dead.message}" -- naming a mechanism this app does not have sends the reader `
    + 'debugging the wrong thing, which is worse than a generic error.');
  ok(/cannot be renewed automatically|manual|Retrying before then cannot succeed/i.test(dead.message),
    'the refusal says renewal is not automatic, so nobody waits for one',
    dead.message);

  // Provider-generic, because Instagram uses the same worker.
  const ig = preflight.decidePublishToken(
    account({ token_expires_at: REAL_EXPIRY }), Date.parse('2026-11-05T00:00:00Z'), 'instagram');
  ok(/Instagram/.test(ig.message) && !/LinkedIn/.test(ig.message),
    'the message names the provider it is actually about',
    ig.message);

  const unlinked = preflight.decidePublishToken(null, NOW, 'linkedin');
  ok(unlinked.action === 'refuse' && unlinked.permanent === true,
    'no linked account at all is a permanent refusal, not a retry loop');
}

// ---------------------------------------------------------------------------
// 4. describePublishFailure -- the closed set, marker-gated.
// ---------------------------------------------------------------------------
console.log('\n  a rejected token at publish time (lib/socialTokenPreflight.js)');

if (HAVE_NEW) {
  const { describePublishFailure, PUBLISH_FAILURE_DESCRIPTIONS } = preflight;
  const AUTHORED = Object.values(PUBLISH_FAILURE_DESCRIPTIONS);

  const unauth = describePublishFailure(Object.assign(new Error('LinkedIn post failed: {"x":1}'), {
    httpStatus: 401, responseBody: '{"x":1}',
  }));
  ok(unauth !== '' && /401/.test(unauth) && /reconnect/i.test(unauth),
    'a 401 at publish time is described as an authorisation problem, not a post problem',
    `got "${unauth}". When the stored expiry is absent or wrong, this 401 is the ONLY signal.`);

  const forbidden = describePublishFailure(Object.assign(new Error('x'), { httpStatus: 403 }));
  ok(/403/.test(forbidden) && /permission|permitted/i.test(forbidden),
    'a 403 is described as a permissions problem, distinctly from a 401',
    `got "${forbidden}"`);
  ok(forbidden !== unauth, '401 and 403 do not collapse into the same sentence');

  // Nothing that is not a provider verdict may produce one.
  const NOT_VERDICTS = [
    null, undefined, 'a string', 42, [],
    new Error('ENOTFOUND api.linkedin.com'),
    Object.assign(new Error('x'), { httpStatus: 500 }),
    Object.assign(new Error('x'), { httpStatus: 502 }),
    Object.assign(new Error('x'), { httpStatus: 200 }),
    Object.assign(new Error('x'), { httpStatus: '401' }),
    Object.assign(new Error('x'), { httpStatus: 401.5 }),
    Object.assign(new TypeError('cannot read properties of undefined'), {}),
  ];
  for (const bad of NOT_VERDICTS) {
    const out = describePublishFailure(bad);
    ok(out === '',
      `nothing is claimed for ${bad === null ? 'null' : (bad && bad.httpStatus !== undefined ? `httpStatus=${JSON.stringify(bad.httpStatus)}` : typeof bad)}`,
      `got "${out}" -- a DNS failure, a proxy 5xx or one of our own TypeErrors reaches the `
      + 'same catch block and carries no verdict about our credentials.');
  }

  // Identity, not shape: the output is one of the authored strings or ''. A
  // implementation that interpolated provider text would break this while still
  // "containing 401".
  const FUZZ = [
    { httpStatus: 401, responseBody: '{"error":"<img src=x onerror=alert(1)>"}' },
    { httpStatus: 403, responseBody: 'not json at all' },
    { httpStatus: 401, responseBody: null },
    { httpStatus: 401 },
  ];
  for (const f of FUZZ) {
    const out = describePublishFailure(Object.assign(new Error('boom'), f));
    ok(out === '' || AUTHORED.includes(out),
      `the description is an authored string or nothing (httpStatus=${f.httpStatus})`,
      `got "${out}" -- nothing the provider sent may reach the operator through here.`);
  }

  ok(Object.isFrozen(PUBLISH_FAILURE_DESCRIPTIONS),
    'the description table is frozen');

  // Must not throw: its only caller is inside a catch block in the worker.
  let threw = false;
  for (const nasty of [Object.create(null), new Proxy({}, { get() { throw new Error('boom'); } })]) {
    try { describePublishFailure(nasty); } catch { threw = true; }
  }
  ok(!threw, 'describePublishFailure cannot throw; its only caller is a catch block');
}

// ---------------------------------------------------------------------------
// 5. The scheduled post that outlives its token.
// ---------------------------------------------------------------------------
console.log('\n  a scheduled post due after the token dies');

if (HAVE_NEW) {
  const { assessScheduleRisk } = preflight;

  ok(assessScheduleRisk(REAL_EXPIRY, '2026-10-15T09:00:00Z') === 'safe',
    'a post due before the expiry is safe');
  ok(assessScheduleRisk(REAL_EXPIRY, '2026-11-15T09:00:00Z') === 'expires_first',
    'a post due after the expiry is flagged as a certain failure, at scheduling time',
    'this is the nasty case: enqueued now, fires later, token dies in between. '
    + 'Both numbers are in the database today and nothing compared them.');
  ok(assessScheduleRisk(REAL_EXPIRY, REAL_EXPIRY) === 'expires_first',
    'a post due at the exact instant of expiry is at risk, not "safe"',
    'summariseOAuthAccount calls that instant expired; these two must not disagree');
  ok(assessScheduleRisk(REAL_EXPIRY, '2026-10-31T11:35:59Z') === 'safe',
    'one second before the expiry is safe (the boundary is pinned from both sides)');

  for (const [exp, due, why] of [
    [null, '2026-11-15T09:00:00Z', 'no expiry recorded'],
    ['not-a-date', '2026-11-15T09:00:00Z', 'unparseable expiry'],
    [REAL_EXPIRY, null, 'no scheduled time'],
    [REAL_EXPIRY, 'whenever', 'unparseable scheduled time'],
    [undefined, undefined, 'neither known'],
  ]) {
    ok(assessScheduleRisk(exp, due) === 'unknown',
      `${why} \u2192 "unknown", never "safe"`,
      `got "${assessScheduleRisk(exp, due)}". The tri-state exists so that a missing date `
      + 'cannot be read as a clean bill of health.');
  }

  ok(!['safe', 'expires_first'].includes(assessScheduleRisk(null, null)),
    'the unknown case is a distinct value, not an alias of safe');

  // -- the count the badge actually renders --------------------------------
  const { countAtRiskSchedules } = preflight;

  ok(countAtRiskSchedules(REAL_EXPIRY, []) === 0,
    'no scheduled posts counts as zero at risk, not as unknown',
    'an empty list IS information: there is genuinely nothing to warn about');
  ok(countAtRiskSchedules(REAL_EXPIRY, [
    '2026-10-01T09:00:00Z', '2026-11-15T09:00:00Z', '2026-12-01T09:00:00Z',
  ]) === 2,
    'only the posts due after the expiry are counted',
    `got ${countAtRiskSchedules(REAL_EXPIRY, ['2026-10-01T09:00:00Z', '2026-11-15T09:00:00Z', '2026-12-01T09:00:00Z'])}`);
  ok(countAtRiskSchedules(REAL_EXPIRY, [REAL_EXPIRY]) === 1,
    'the exact-instant boundary is counted the same way assessScheduleRisk judges it');

  // The honesty cases. These are the ones a naive implementation gets wrong by
  // returning a number that looks complete.
  ok(countAtRiskSchedules(null, ['2026-11-15T09:00:00Z']) === null,
    'an unknown expiry produces NO COUNT, not zero',
    `got ${countAtRiskSchedules(null, ['2026-11-15T09:00:00Z'])}. 0 is the positive claim `
    + 'that nothing is at risk; a comparison that could not be made has not earned it.');
  ok(countAtRiskSchedules('not-a-date', ['2026-11-15T09:00:00Z']) === null,
    'an unparseable expiry produces NO COUNT, not zero');
  ok(countAtRiskSchedules(REAL_EXPIRY, ['2026-10-01T09:00:00Z', 'whenever']) === null,
    'one unreadable scheduled time spoils the whole count rather than being dropped',
    `got ${countAtRiskSchedules(REAL_EXPIRY, ['2026-10-01T09:00:00Z', 'whenever'])}. A total `
    + 'that silently omits the rows it could not judge looks complete and is not.');
  for (const bad of [null, undefined, 'rows', 42, {}]) {
    ok(countAtRiskSchedules(REAL_EXPIRY, bad) === null,
      `a non-array of scheduled times (${typeof bad}) produces no count`,
      `got ${countAtRiskSchedules(REAL_EXPIRY, bad)}`);
  }
}

// ---------------------------------------------------------------------------
// 6. The worker actually uses it (social/queue.js).
// ---------------------------------------------------------------------------
console.log('\n  the wiring (social/queue.js)');
{
  const src = QUEUE_JS.replace(/^\s*(\/\/.*|\*.*|\/\*.*)$/gm, '');

  ok(/require\('\.\.\/lib\/socialTokenPreflight'\)/.test(QUEUE_JS),
    'the worker imports the preflight',
    'without this every assertion about the worker is about a module nothing calls');
  ok(/decidePublishToken\(/.test(src),
    'the worker calls decidePublishToken before publishing');

  ok(!/account\.refresh_token \|\| account\.access_token/.test(src),
    'the access-token-as-refresh-token fallback is gone',
    'this single expression is what turned "cannot be renewed" into "renewal failed"');
  ok(!/new Date\(account\.token_expires_at\) < new Date\(\)/.test(src),
    'the NaN-blind inline expiry comparison is gone',
    'it classified an unparseable date as healthy');

  ok(/UnrecoverableError/.test(src),
    'a refusal is thrown as UnrecoverableError so BullMQ does not retry it',
    'five doomed attempts over eight minutes delay the honest verdict');
  ok(/permanent:\s*true/.test(src),
    'the thrown refusal is tagged permanent for the failed handler');

  const FAILED = (/worker\.on\('failed'[^]*?^  \}\);$/m.exec(QUEUE_JS) || [null])[0];
  ok(FAILED !== null, 'the failed handler was located',
    'the assertions below would be vacuous');
  if (FAILED) {
    ok(/permanent/.test(FAILED),
      'the failed handler knows about permanent failures',
      'UnrecoverableError stops at attemptsMade = 1, so a bare attempt-count test takes '
      + 'the else branch and emits retry_scheduled for a retry that will never happen');
    const finalBranch = (/if \(permanent \|\| job\.attemptsMade/.exec(FAILED) || [null])[0];
    ok(finalBranch !== null,
      'permanence is checked FIRST and independently of the attempt count',
      'otherwise the UI waits for an attempt BullMQ has already cancelled');
  }

  ok(/describePublishFailure\(/.test(src),
    'a failed publish call is passed through describePublishFailure',
    'when the stored expiry is wrong, the API 401 is the only signal there is');
}

// ---------------------------------------------------------------------------
// 6b. Permanence survives the per-platform aggregation -- EXECUTED.
//
// This property did not exist until social/queue.js was rebased onto the
// double-post guard (#223). That change wrapped every platform in its own
// try/catch and rebuilt ONE aggregate Error at the end of the loop. Both halves
// are right on their own, and together they silently destroyed permanence: an
// UnrecoverableError raised by the preflight was caught, summarised into a
// plain Error, and BullMQ went back to retrying a refusal that cannot change
// its mind. No test failed, because no test existed for a seam that had only
// just been created.
//
// The expression is lifted out of the shipped file and EXECUTED, so this
// cannot pass by matching a comment.
// ---------------------------------------------------------------------------
console.log('\n  permanence survives aggregation (social/queue.js)');
{
  const EVERY = (/const allPermanent = ([^;]+);/.exec(QUEUE_JS) || [null, null])[1];
  ok(EVERY !== null, 'the aggregation verdict was lifted out of queue.js',
    'renamed or reshaped -- the assertions below would be vacuous');

  if (EVERY) {
    let verdict = null;
    try {
      verdict = vm.runInNewContext(`(function (failures) { return ${EVERY}; })`, {});
    } catch (e) {
      ok(false, 'the lifted aggregation expression evaluates', e.message);
    }

    if (typeof verdict === 'function') {
      const perm = (p) => ({ platform: p, error: Object.assign(new Error('expired'), { permanent: true }) });
      const tran = (p) => ({ platform: p, error: new Error('socket hang up') });

      ok(verdict([perm('linkedin')]) === true,
        'one permanently-failed platform aggregates to permanent',
        'the single-platform case is the production case today');

      ok(verdict([perm('linkedin'), perm('instagram')]) === true,
        'two permanently-failed platforms aggregate to permanent');

      ok(verdict([tran('linkedin')]) === false,
        'a transient failure does NOT aggregate to permanent',
        'marking a socket error permanent would discard a post that a retry would have saved');

      ok(verdict([perm('linkedin'), tran('instagram')]) === false,
        'a mixed batch is NOT permanent -- unanimity, not any',
        'the retry exists for the leg that might still succeed; the refused leg costs '
        + 'nothing on that retry because the preflight refuses it before any network call');

      ok(verdict([tran('linkedin'), perm('instagram')]) === false,
        'mixed is not permanent regardless of order',
        'an order-dependent verdict would be a coin flip in production');

      // The honesty boundary: a failure that carries no verdict at all must not
      // be counted as permanent. This is the same rule as unknown_expiry -- an
      // absent claim is not a claim, and treating it as one discards posts.
      ok(verdict([{ platform: 'linkedin', error: new Error('no marker') }]) === false,
        'an unmarked failure is not treated as permanent',
        'absence of evidence read as evidence is exactly what this change exists to stop');

      ok(verdict([{ platform: 'linkedin', error: Object.assign(new Error('x'), { permanent: 'yes' }) }]) === false,
        'a truthy-but-not-true permanent flag is rejected',
        'strict === true, so a string, 1, or {} cannot smuggle a permanent verdict in');

      ok(verdict([{ platform: 'linkedin', error: null }]) === false,
        'a failure with no error object at all does not throw and is not permanent');
    }
  }

  // The aggregate must be constructible as an UnrecoverableError, otherwise the
  // verdict above is computed and then thrown away.
  const AGG = (/if \(failures\.length > 0\) \{[^]*?^    \}$/m.exec(QUEUE_JS) || [null])[0];
  ok(AGG !== null, 'the aggregate throw block was located');
  if (AGG) {
    ok(/allPermanent[\s\S]*?new UnrecoverableError\(/.test(AGG),
      'a unanimously-permanent batch is thrown as UnrecoverableError',
      'computing the verdict and then throwing a plain Error would be decoration');
    ok(/err\.permanent = true/.test(AGG),
      'the aggregate carries permanent so the failed handler can read it',
      'UnrecoverableError alone stops BullMQ but tells the handler nothing');
    ok(/tokenState/.test(AGG) && /tokenReason/.test(AGG),
      'the aggregate preserves the token verdict for the UI');
  }
}

// ---------------------------------------------------------------------------
// 6c. The double-post guard is not weakened by the preflight sitting near it.
//
// #223 owns this property and tests it. What is asserted here is only the thing
// MY change could break: the order of the two guards. Their guard must be able
// to skip a platform without the preflight having run at all, because a leg
// that is already out must not be re-judged by a token that has since died.
// ---------------------------------------------------------------------------
console.log('\n  the two guards coexist (social/queue.js)');
{
  const idxGuard = QUEUE_JS.indexOf('alreadyPublished.has(platform)');
  const idxPreflight = QUEUE_JS.indexOf('decidePublishToken(');
  ok(idxGuard !== -1, 'the double-post guard is still present in the worker loop',
    'if this is gone, #223 was undone by the rebase');
  ok(idxPreflight !== -1, 'the token preflight is still present');

  const FN = (/async function publishToPlatform\([^]*?^\}$/m.exec(QUEUE_JS) || [null])[0];
  ok(FN !== null, 'publishToPlatform was located');
  if (FN) {
    ok(/decidePublishToken\(/.test(FN),
      'the preflight lives INSIDE publishToPlatform',
      'which is what makes it unreachable for a platform the guard skipped -- a leg that '
      + 'already published must not be failed by a token that expired afterwards');
    const idxPub = FN.indexOf('provider.publishPost(');
    const idxPre = FN.indexOf('decidePublishToken(');
    ok(idxPre !== -1 && idxPub !== -1 && idxPre < idxPub,
      'the preflight runs BEFORE the provider call, not after',
      'a check that runs after the post is out is not a check');
  }
}

// ---------------------------------------------------------------------------
console.log('\n  the marker (social/providers/linkedinProvider.js)');
{
  for (const label of ['LinkedIn post failed', 'LinkedIn image register failed', 'LinkedIn image post failed']) {
    const idx = PROVIDER_JS.indexOf(label);
    ok(idx !== -1, `the ${label} throw was located`);
    if (idx !== -1) {
      const window = PROVIDER_JS.slice(Math.max(0, idx - 200), idx + 200);
      ok(/httpStatus:/.test(window) && /responseBody:/.test(window),
        `${label} carries httpStatus and responseBody`,
        'without the marker, describePublishFailure has nothing it is willing to trust, '
        + 'and the alternative -- matching err.message -- means trusting provider text to '
        + 'identify itself');
    }
  }
  ok(!/refreshToken\(refreshToken\)[^]*?httpStatus/.test(PROVIDER_JS.slice(0, PROVIDER_JS.indexOf('getProfile'))),
    'no marker was added where nothing consumes it (an unread claim is not evidence)');
}

// ---------------------------------------------------------------------------
// 8. The at-risk count on the existing status surface.
// ---------------------------------------------------------------------------
console.log('\n  the status surface (social/router.js)');
{
  const STATUS_RAW = (/router\.get\('\/api\/status'[^]*?^\}\);$/m.exec(ROUTER_JS) || [null])[0];
  ok(STATUS_RAW !== null, 'the status route was located');
  if (STATUS_RAW) {
    ok(/linkedinScheduledAtRisk/.test(STATUS_RAW),
      'the status route reports how many scheduled posts are due after the token expires');
    ok(/linkedinScheduledAtRisk:\s*null/.test(STATUS_RAW),
      'the at-risk count defaults to null, which means CANNOT TELL',
      'defaulting to 0 would let a failed query render as "nothing at risk" -- the exact '
      + 'blank-output-is-not-a-pass rule, in the product rather than in the harness');
    ok(/countAtRiskSchedules\(/.test(STATUS_RAW),
      'the count is delegated to the helper the boundary assertions pin, so it cannot drift');

    // The route cannot be executed without Postgres, so the honesty property
    // is pinned structurally instead: every value this field is ever given must
    // be either `null` or the helper's return value. That forbids the whole
    // family of quiet repairs -- `|| 0`, `?? 0`, `Number(...)`, a bare count --
    // any of which turns "could not tell" into "nothing at risk" without
    // touching a single assertion about the helper itself.
    const assignments = STATUS_RAW.match(/linkedinScheduledAtRisk\s*[:=]\s*[^,;\n]*/g) || [];
    ok(assignments.length >= 2,
      'the at-risk field has a default AND a computed assignment',
      `found ${assignments.length}: ${JSON.stringify(assignments)} -- fewer means this check is vacuous`);
    for (const a of assignments) {
      const rhs = a.replace(/^linkedinScheduledAtRisk\s*[:=]\s*/, '').trim();
      ok(rhs === 'null' || /^countAtRiskSchedules\($/.test(rhs),
        `the at-risk field is only ever set to null or the helper (saw "${rhs}")`,
        'a numeric fallback here would render a failed count as "0 at risk"');
    }

    const scheduleQuery = (/SELECT\s+p\.scheduled_at[^`]*/i.exec(STATUS_RAW) || [null])[0];
    ok(scheduleQuery !== null, 'the scheduled-post query was located');
    if (scheduleQuery) {
      ok(!/select\s+\*/i.test(scheduleQuery), 'the query does not SELECT *');
      ok(!/access_token|refresh_token/.test(scheduleQuery),
        'the query reads no secrets');
      ok(/session_username\s*=\s*\$1/.test(scheduleQuery),
        'the query is scoped to the signed-in admin');
      ok(/status = 'scheduled'/.test(scheduleQuery),
        'only posts that are actually still scheduled are counted',
        'counting published or failed posts would manufacture a permanent warning');
    }
  }
}

// ---------------------------------------------------------------------------
// 9. The badge renders it -- EXECUTED.
// ---------------------------------------------------------------------------
console.log('\n  the badge, executed (public/js/admin.js)');
{
  function liftFn(re, label) {
    const hit = re.exec(ADMIN_JS);
    ok(hit !== null, `${label} was lifted out of admin.js`,
      'renamed or reindented -- the assertions using it would be vacuous');
    return hit ? hit[0] : null;
  }

  const RENDER_SRC = liftFn(/^  function renderLinkedInStatus\([^]*?^  \}$/m, 'renderLinkedInStatus');
  const FORMAT_SRC = liftFn(/^  function formatTokenExpiry\(iso\)[^]*?^  \}$/m, 'formatTokenExpiry');
  const ESCAPE_SRC = liftFn(/^  function escapeHtml\(str\)[^]*?^  \}$/m, 'escapeHtml');

  if (RENDER_SRC && FORMAT_SRC && ESCAPE_SRC) {
    function badge(summary, atRisk) {
      const el = { innerHTML: '', className: '' };
      const sandbox = {
        window: { SNFXTime: siteTime },
        document: {
          createElement: () => {
            let text = '';
            return {
              set textContent(v) { text = String(v); },
              get innerHTML() {
                return text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
                  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
              },
            };
          },
        },
      };
      vm.createContext(sandbox);
      vm.runInContext([ESCAPE_SRC, FORMAT_SRC, RENDER_SRC].join('\n'), sandbox);
      sandbox.renderLinkedInStatus(el, summary, atRisk);
      return el;
    }

    const live = { state: 'connected', accountName: 'Joris Haverkort', expiresAt: REAL_EXPIRY, expiresInDays: 44 };

    const clean = badge(live, 0);
    ok(!/at risk|will fail/i.test(clean.innerHTML),
      'zero posts at risk adds no noise to a healthy badge',
      `got: ${clean.innerHTML}`);
    ok(clean.className === 'integration-status connected',
      'a healthy badge with nothing at risk is still green',
      `got '${clean.className}'`);

    const cannotTell = badge(live, null);
    ok(!/at risk|will fail|0 /i.test(cannotTell.innerHTML),
      'an unavailable count renders as silence, never as "0 at risk"',
      `got: ${cannotTell.innerHTML}. null means the count could not be taken; printing a `
      + 'zero would be a claim nothing earned.');
    ok(cannotTell.className === 'integration-status connected',
      'an unavailable count does not colour the badge');

    const risky = badge(live, 3);
    ok(/3 scheduled posts/.test(risky.innerHTML) && /will fail/i.test(risky.innerHTML),
      'posts due after the expiry are named on the badge, in the count',
      `got: ${risky.innerHTML}`);
    ok(risky.className === 'integration-status warning',
      'a green token with doomed scheduled posts is NOT a plain green badge',
      `got '${risky.className}' -- the token is live, the situation is not fine, and the `
      + 'badge has to be able to say both.');

    const one = badge(live, 1);
    ok(/1 scheduled post is/.test(one.innerHTML),
      'the singular reads as English',
      `got: ${one.innerHTML}`);

    // Degrees survive the addition.
    const expiring = badge({ state: 'expiring', accountName: 'J', expiresAt: REAL_EXPIRY, expiresInDays: 7 }, 2);
    ok(/status-dot yellow/.test(expiring.innerHTML) && /7 days/.test(expiring.innerHTML),
      'the expiring badge still counts down in days');
    const expired = badge({ state: 'expired', expiresAt: REAL_EXPIRY, expiresInDays: 0 }, 2);
    ok(/status-dot red/.test(expired.innerHTML) && /reconnect/i.test(expired.innerHTML),
      'the expired badge is still red and still says what to do');
    ok(expired.className === 'integration-status error',
      'an expired token is never rendered as a healthy integration');

    // Backwards compatibility: an older server sends no count.
    const legacyShape = badge(live);
    ok(/status-dot green/.test(legacyShape.innerHTML),
      'a response with no at-risk field still renders a badge',
      'a deploy where the page is newer than the API must not throw');

    // The count is interpolated raw (it is a number by construction), so a
    // non-number must not reach innerHTML.
    for (const bad of ['<img src=x onerror=alert(1)>', { toString: () => '<b>x</b>' }, NaN, Infinity, '5']) {
      const out = badge(live, bad);
      ok(!/<img|<b>/.test(out.innerHTML),
        `a non-numeric at-risk value (${typeof bad}) cannot inject markup`,
        `got: ${out.innerHTML}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 10. Cache busting.
// ---------------------------------------------------------------------------
console.log('\n  cache busting (public/admin/index.html)');
{
  const adminJs = /\/js\/admin\.js\?v=(\d+)/.exec(ADMIN_HTML);
  ok(adminJs && Number(adminJs[1]) >= 56,
    'admin.js is referenced at v=56 or later',
    `this change edits admin.js; a cached copy renders the old badge with no at-risk `
    + `warning at all (found v=${adminJs && adminJs[1]})`);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
