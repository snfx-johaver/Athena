// Regression probe: scheduling a post for a date AFTER the access token dies
// must warn at the moment of scheduling, and must still accept the write.
//
// ---------------------------------------------------------------------------
// THE DEFECT
// ---------------------------------------------------------------------------
// The stored LinkedIn access token expires 2026-10-31T11:36Z and `refresh_token`
// is NULL, permanently: LinkedIn issues refresh tokens only to approved
// Marketing Developer Platform partners, so renewal is a manual browser round
// trip by a human. A post scheduled today for November is therefore a failure
// that is ALREADY CERTAIN.
//
// lib/socialTokenPreflight.js can already answer the question -- assessScheduleRisk
// does the arithmetic and countAtRiskSchedules feeds the admin badge. But the
// badge is PASSIVE: it requires someone to open the admin panel and look. The
// create/update route, which is the one place where the person doing the
// scheduling is present and the decision is still reversible, said nothing at
// all. The post went into the queue looking healthy and failed weeks later.
//
// ---------------------------------------------------------------------------
// WARN, DO NOT BLOCK -- AND WHY THAT IS THE HARD HALF
// ---------------------------------------------------------------------------
// Refusing the write would be the naive reading. It is wrong. Scheduling a
// November post today and re-authorising before then is a completely
// legitimate thing to do, and refusing it would invent an outage in order to
// prevent a hypothetical one. So every single case below asserts the write
// SUCCEEDED -- status < 400 and a row actually written -- including the cases
// that warn. A "fix" that started rejecting these would pass a naive warning
// test and would be a regression; that is the failure mode this half exists to
// catch.
//
// ---------------------------------------------------------------------------
// UNKNOWN IS NOT EXPIRED
// ---------------------------------------------------------------------------
// A missing or unparseable token_expires_at is CANNOT TELL. Warning on it would
// be a probe reporting a verdict it does not have, which is the exact shape
// tests/linkedin-token-expiry.js, tests/tts-provider-health.js and
// tests/frost-error-honesty.js all exist to forbid. assessScheduleRisk already
// returns a tri-state for precisely this reason, and this file pins that the
// route honours the third state rather than collapsing it into one of the
// other two.
//
// ---------------------------------------------------------------------------
// WHY THIS EXECUTES THE REAL ROUTE HANDLER
// ---------------------------------------------------------------------------
// There is no Postgres and no Redis here, so the obvious move is to test the
// pure helper and assert the route "mentions" it with a regex. That would be a
// guard that goes red pre-fix because an export is missing, which proves the
// export is missing and nothing else -- and it would stay green against a fix
// that was wired up backwards.
//
// So the suite LOADS social/router.js with its Postgres, Redis, queue and
// provider dependencies stubbed at the module boundary, lifts the REAL
// `/api/posts` POST and PUT handlers out of the Express router stack, and
// invokes them with a fake `db.query` that answers from fixtures. Every
// assertion below therefore runs the shipped handler. Against the pre-fix tree
// it runs, returns 201 with a perfectly valid post row, and carries no
// warning -- which is the defect, expressed as a failing assertion rather than
// as a missing symbol.
//
// No wall clock anywhere. The token expires in October; a suite that read the
// real clock would be green today, red in November, and would have been
// proving nothing in between.
//
// Run: node tests/social-schedule-expiry-warning.js

const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nScheduling past the token expiry: warn, do not block\n' + '\u2500'.repeat(58));

const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'social/router.js'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const STYLE_CSS = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');

// The real account's expiry. Fixed, not derived from today.
const REAL_EXPIRY = '2026-10-31T11:36:00Z';
const BEFORE = '2026-10-15T09:00:00Z';
const AFTER = '2026-11-15T09:00:00Z';
const ONE_SECOND_BEFORE = '2026-10-31T11:35:59Z';

// ---------------------------------------------------------------------------
// 0. Load the real router with its infrastructure stubbed out.
// ---------------------------------------------------------------------------
console.log('\n  the harness (anti-vacuity)');

// What each fake query answered, per invocation, so a test can prove the write
// really happened rather than inferring it from the status code.
let queryLog = [];
let accountRow = null;   // the social_accounts row the expiry lookup finds
let accountThrows = false; // make the expiry lookup fail, the way a renamed column would

function fakeDb() {
  return {
    query: async (sql, params) => {
      queryLog.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      const s = String(sql);
      if (/FROM social_users WHERE session_username/.test(s)) {
        return { rows: [{ id: 7, session_username: params[0] }] };
      }
      if (/INSERT INTO social_users/.test(s)) {
        return { rows: [{ id: 7 }] };
      }
      if (/FROM social_accounts/.test(s)) {
        if (accountThrows) throw new Error('column "token_expires_at" does not exist');
        return { rows: accountRow ? [accountRow] : [] };
      }
      if (/INSERT INTO social_posts/.test(s)) {
        return { rows: [{ id: 'post-1', status: params[4], scheduled_at: params[5] }] };
      }
      if (/UPDATE social_posts/.test(s)) {
        return { rows: [{ id: 'post-1', status: params[4], scheduled_at: params[2] }] };
      }
      if (/SELECT \* FROM social_posts WHERE id/.test(s)) {
        return { rows: [{ id: 'post-1', status: 'scheduled', platforms: ['linkedin'], content: 'x', media_urls: [], metadata: {} }] };
      }
      return { rows: [] };
    },
    connect: async () => ({ query: async () => ({ rows: [] }), release() {} }),
  };
}

const STUBS = {
  './db': {
    getPool: fakeDb,
    migrate: async () => {},
    testConnection: async () => ({}),
    getOrCreateSocialUser: async (username) => {
      const result = await fakeDb().query(
        'SELECT * FROM social_users WHERE session_username = $1',
        [username],
      );
      return result.rows[0];
    },
  },
  './queue': { schedulePost: async () => {}, cancelPost: async () => {}, getQueueStats: async () => ({}) },
  './embeddings': {},
  './crypto': { encrypt: x => x, decrypt: x => x },
  './providers/linkedinProvider': class {},
  './providers/instagramProvider': class {},
  '../lib/sessionGuard': { requireAuthOrRedirect: (req, res, next) => next() },
};

let router = null;
let loadError = '';
{
  const originalLoad = Module._load;
  const routerFile = path.join(ROOT, 'social', 'router.js');
  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename === routerFile && Object.hasOwn(STUBS, request)) return STUBS[request];
    return originalLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve('../social/router.js')];
    router = require('../social/router.js').router;
  } catch (err) {
    loadError = err && err.message ? err.message : String(err);
  } finally {
    Module._load = originalLoad;
  }
}

function findHandler(method, routePath) {
  if (!router || !Array.isArray(router.stack)) return null;
  const layer = router.stack.find(l => l.route && l.route.path === routePath && l.route.methods && l.route.methods[method]);
  if (!layer) return null;
  const handlers = layer.route.stack.map(s => s.handle).filter(h => typeof h === 'function');
  return handlers.length ? handlers[handlers.length - 1] : null;
}

const postHandler = findHandler('post', '/api/posts');
const putHandler = findHandler('put', '/api/posts/:id');

ok(postHandler && putHandler,
  'the real POST and PUT /api/posts handlers were lifted out of the shipped router',
  loadError
    ? `social/router.js could not be loaded: ${loadError}. Every assertion below would be `
      + 'vacuous. This is CANNOT TELL, not a pass.'
    : 'the Express router stack did not yield both handlers, so nothing below runs real code.');

/**
 * Invoke a real handler and capture what it sent.
 * Returns { statusCode, body, inserts, updates } -- never throws.
 */
async function call(handler, { body, params = {}, account = null, throws = false }) {
  queryLog = [];
  accountRow = account;
  accountThrows = throws;
  let statusCode = 200;
  let payload;
  let sent = false;
  const res = {
    status(code) { statusCode = code; return res; },
    json(obj) { payload = obj; sent = true; return res; },
  };
  const req = { session: { username: 'joris' }, body, params, query: {} };
  // Captured rather than silenced: a test that hid the log could not tell the
  // difference between a handler that logged and one that did not.
  const logged = [];
  const realError = console.error;
  console.error = (...args) => { logged.push(args.map(a => String(a)).join(' ')); };
  try {
    await handler(req, res);
  } finally {
    console.error = realError;
  }
  return {
    statusCode,
    sent,
    body: payload,
    logged,
    inserts: queryLog.filter(q => /INSERT INTO social_posts/.test(q.sql)).length,
    updates: queryLog.filter(q => /UPDATE social_posts/.test(q.sql)).length,
  };
}

function warningsOf(body) {
  if (!body || typeof body !== 'object') return [];
  return Array.isArray(body.warnings) ? body.warnings : [];
}

const LINKEDIN_POST = {
  content: 'A post about the sea.',
  platforms: ['linkedin'],
  mediaUrls: [],
};

function payload(extra) {
  return { ...LINKEDIN_POST, ...extra };
}

(async () => {
  if (!postHandler || !putHandler) {
    console.error('\n  harness unavailable -- refusing to report a green run.');
    console.log(`\n${'\u2500'.repeat(58)}\n  ${pass} passed, ${fail} failed\n`);
    process.exit(1);
  }

  // -------------------------------------------------------------------------
  // 1. The defect itself: scheduled after the token dies.
  // -------------------------------------------------------------------------
  console.log('\n  a post scheduled after the token expires');
  {
    const r = await call(postHandler, {
      body: payload({ scheduledAt: AFTER }),
      account: { token_expires_at: REAL_EXPIRY },
    });

    ok(r.statusCode === 201 && r.inserts === 1,
      'the write still SUCCEEDS -- 201, and a row was really inserted',
      `got status ${r.statusCode} with ${r.inserts} insert(s). This must WARN, not BLOCK: `
      + 'scheduling a November post today and re-authorising before then is legitimate, and '
      + 'refusing it invents an outage to prevent a hypothetical one.');

    const w = warningsOf(r.body);
    ok(w.length === 1,
      'the response carries exactly one warning',
      `got ${w.length}: ${JSON.stringify(r.body && r.body.warnings)}. The token dies `
      + `${REAL_EXPIRY} and the post is due ${AFTER}; both numbers are in hand at the moment `
      + 'of scheduling and nothing compared them. The badge knows, but the badge is passive.');

    if (w.length === 1) {
      ok(typeof w[0].message === 'string' && w[0].message.length > 20,
        'the warning carries a sentence for the human, not just a code',
        `got ${JSON.stringify(w[0].message)}`);
      ok(/reconnect|re-?authoris|re-?authoriz|link/i.test(w[0].message || ''),
        'the warning says what to DO about it, not merely that something is wrong',
        `got "${w[0].message}". Renewal is a manual consent round trip; a message that does `
        + 'not say so sends the reader looking in the wrong place.');
      ok(!/refresh failed|token refresh/i.test(w[0].message || ''),
        'the warning does not name an automatic refresh this application cannot perform',
        'refresh_token is NULL and always will be; naming a mechanism we do not have is '
        + 'worse than a generic message.');
      ok(typeof w[0].code === 'string' && w[0].code,
        'the warning has a stable machine-readable code the UI can key off');
      ok(String(w[0].expiresAt || '') !== '' && String(w[0].scheduledAt || '') !== '',
        'the warning reports both dates it compared, so the reader can check the arithmetic',
        `got expiresAt=${JSON.stringify(w[0].expiresAt)} scheduledAt=${JSON.stringify(w[0].scheduledAt)}`);
    }

    ok(r.body && r.body.id === 'post-1',
      'the created post is still returned in full -- the warning is ALONGSIDE the success',
      `got ${JSON.stringify(r.body)}. The client reads post.id to enqueue or edit; a response `
      + 'that replaced the row with a warning envelope would break the composer.');
  }

  // -------------------------------------------------------------------------
  // 2. The silent cases. These are the ones a naive implementation gets wrong
  //    by warning on everything.
  // -------------------------------------------------------------------------
  console.log('\n  the cases that must stay silent');
  {
    const cases = [
      ['due comfortably before the expiry', BEFORE, { token_expires_at: REAL_EXPIRY }],
      ['due one second before the expiry (the boundary, from the safe side)', ONE_SECOND_BEFORE, { token_expires_at: REAL_EXPIRY }],
      ['expiry is NULL -- CANNOT TELL, not expired', AFTER, { token_expires_at: null }],
      ['expiry is unparseable -- CANNOT TELL, not expired', AFTER, { token_expires_at: 'not-a-date' }],
      ['no LinkedIn account linked at all', AFTER, null],
    ];
    for (const [why, when, account] of cases) {
      const r = await call(postHandler, { body: payload({ scheduledAt: when }), account });
      const w = warningsOf(r.body);
      ok(w.length === 0,
        `${why} \u2192 no warning`,
        `got ${JSON.stringify(r.body && r.body.warnings)}. An unreadable expiry is not evidence `
        + 'of expiry. Warning on it would be a probe announcing a verdict it does not hold, '
        + 'and it would train the reader to ignore the warning that matters.');
      ok(r.statusCode === 201 && r.inserts === 1,
        `${why} \u2192 the write still succeeds`,
        `got status ${r.statusCode}, ${r.inserts} insert(s)`);
    }
  }

  // -------------------------------------------------------------------------
  // 3. The exact instant. Pinned to agree with assessScheduleRisk, which pins
  //    itself to summariseOAuthAccount. Three places, one answer.
  // -------------------------------------------------------------------------
  console.log('\n  the exact instant of expiry');
  {
    const r = await call(postHandler, {
      body: payload({ scheduledAt: REAL_EXPIRY }),
      account: { token_expires_at: REAL_EXPIRY },
    });
    ok(warningsOf(r.body).length === 1,
      'a post due at the exact instant of expiry warns, rather than being called safe',
      `got ${JSON.stringify(r.body && r.body.warnings)}. tests/linkedin-token-expiry.js pins `
      + 'assessScheduleRisk(REAL_EXPIRY, REAL_EXPIRY) === "expires_first", and '
      + 'summariseOAuthAccount calls that same instant expired. The route must not be the '
      + 'third opinion.');
    ok(r.statusCode === 201 && r.inserts === 1,
      'the boundary case is still written');
  }

  // -------------------------------------------------------------------------
  // 4. Scope. The warning is about the LinkedIn token, so it has no business
  //    firing for a post that does not go to LinkedIn, or for a draft that has
  //    no scheduled time to compare against.
  // -------------------------------------------------------------------------
  console.log('\n  scope');
  {
    const notLinkedIn = await call(postHandler, {
      body: payload({ platforms: ['instagram'], scheduledAt: AFTER }),
      account: { token_expires_at: REAL_EXPIRY },
    });
    ok(warningsOf(notLinkedIn.body).length === 0,
      'an Instagram-only post does not warn about the LinkedIn token',
      `got ${JSON.stringify(notLinkedIn.body && notLinkedIn.body.warnings)}`);

    const draft = await call(postHandler, {
      body: payload({ scheduledAt: null }),
      account: { token_expires_at: REAL_EXPIRY },
    });
    ok(warningsOf(draft.body).length === 0,
      'a draft with no scheduled time has nothing to compare and does not warn',
      `got ${JSON.stringify(draft.body && draft.body.warnings)}`);
    ok(draft.statusCode === 201 && draft.inserts === 1,
      'the draft is still written');
  }

  // -------------------------------------------------------------------------
  // 5. Editing. Moving an existing post PAST the expiry is the same defect
  //    arriving through the other door, and is easy to fix in one route only.
  // -------------------------------------------------------------------------
  console.log('\n  editing an existing post (PUT)');
  {
    const r = await call(putHandler, {
      body: payload({ scheduledAt: AFTER }),
      params: { id: 'post-1' },
      account: { token_expires_at: REAL_EXPIRY },
    });
    ok(warningsOf(r.body).length === 1,
      'rescheduling an existing post to after the expiry warns too',
      `got ${JSON.stringify(r.body && r.body.warnings)}. Fixing only the create route leaves `
      + 'the identical failure reachable by dragging a post in the calendar.');
    ok(r.statusCode < 400 && r.updates === 1,
      'the edit still SUCCEEDS -- the row was really updated',
      `got status ${r.statusCode}, ${r.updates} update(s)`);
    ok(r.body && r.body.id === 'post-1',
      'the updated row is still returned in full');

    const safe = await call(putHandler, {
      body: payload({ scheduledAt: BEFORE }),
      params: { id: 'post-1' },
      account: { token_expires_at: REAL_EXPIRY },
    });
    ok(warningsOf(safe.body).length === 0,
      'rescheduling to before the expiry stays silent');
  }

  // -------------------------------------------------------------------------
  // 5b. The lookup itself fails. Fail OPEN, but not in silence.
  // -------------------------------------------------------------------------
  console.log('\n  when the expiry lookup itself throws');
  {
    const r = await call(postHandler, {
      body: payload({ scheduledAt: AFTER }),
      account: { token_expires_at: REAL_EXPIRY },
      throws: true,
    });

    ok(r.statusCode === 201 && r.inserts === 1,
      'a broken lookup does not cost the author the post -- the write still succeeds',
      `got status ${r.statusCode}, ${r.inserts} insert(s). The row is committed before this `
      + 'runs; scheduling must not break because a WARNING lookup broke. This also guards the '
      + 'fail-open property against a future edit that decides to rethrow.');
    ok(warningsOf(r.body).length === 0,
      'a broken lookup yields no warning rather than a fabricated one');
    ok(r.logged.some(line => /\[Social\]/.test(line)),
      'the failure is LOGGED with the [Social] prefix, not swallowed',
      `console.error received ${JSON.stringify(r.logged)}. Failing open is right; failing `
      + 'open invisibly is not. If this query stops working -- a renamed column, a migration, '
      + 'a permissions change -- the warning silently stops firing and a dead check looks '
      + 'exactly like a healthy token. That is the worst failure mode in this change, because '
      + 'the LinkedIn re-authorisation is a manual browser round trip nobody may get to in time.');
    ok(r.logged.some(line => /schedule/i.test(line) && /(fail|error)/i.test(line)),
      'the log line names WHICH lookup failed',
      `got ${JSON.stringify(r.logged)}. "[Social] error" in a file with five other [Social] `
      + 'error paths sends the reader looking in the wrong place.');

    // The honest silence and the error must not be the same event. An
    // unparseable expiry is describeScheduleWarning declining to claim a
    // verdict, and there is nothing broken to report.
    const unreadable = await call(postHandler, {
      body: payload({ scheduledAt: AFTER }),
      account: { token_expires_at: 'not-a-date' },
    });
    ok(unreadable.logged.length === 0,
      'an unreadable expiry logs NOTHING -- that silence is honest, not an error',
      `got ${JSON.stringify(unreadable.logged)}. Logging it would put a routine CANNOT TELL `
      + 'in the same channel as a genuine fault and make the channel useless.');
  }

  // -------------------------------------------------------------------------
  // 6. ONE notion of "is this token expired".
  // -------------------------------------------------------------------------
  console.log('\n  one source of truth for the expiry question');
  {
    let preflight = null;
    try { preflight = require('../lib/socialTokenPreflight'); } catch { preflight = null; }

    ok(preflight && typeof preflight.assessScheduleRisk === 'function',
      'lib/socialTokenPreflight.js is present and still owns the arithmetic');

    ok(/require\('\.\.\/lib\/socialTokenPreflight'\)/.test(ROUTER_JS),
      'the router imports the preflight module rather than re-deriving the answer');

    // The specific shape of a second, parallel notion of expiry: the route
    // doing its own date comparison against the stored column. Two answers to
    // one question in one codebase is the seam that produced the original bug.
    const src = ROUTER_JS.replace(/^\s*(\/\/.*|\*.*|\/\*.*)$/gm, '');
    ok(!/new Date\([^)]*token_expires_at[^)]*\)\s*[<>]/.test(src),
      'the router does not hand-roll its own token_expires_at comparison',
      'assessScheduleRisk already answers this, and it is the answer the badge, the worker '
      + 'and tests/linkedin-token-expiry.js all use.');

    if (preflight && typeof preflight.describeScheduleWarning === 'function') {
      const { describeScheduleWarning } = preflight;
      ok(describeScheduleWarning(REAL_EXPIRY, AFTER) !== null,
        'describeScheduleWarning speaks up for a post due after the expiry');
      ok(describeScheduleWarning(REAL_EXPIRY, BEFORE) === null,
        'describeScheduleWarning is silent for a post due before the expiry');
      ok(describeScheduleWarning(REAL_EXPIRY, REAL_EXPIRY) !== null,
        'describeScheduleWarning treats the exact instant as at risk');
      for (const [exp, due, why] of [
        [null, AFTER, 'no expiry'],
        ['not-a-date', AFTER, 'unparseable expiry'],
        [REAL_EXPIRY, null, 'no scheduled time'],
        [REAL_EXPIRY, 'whenever', 'unparseable scheduled time'],
      ]) {
        ok(describeScheduleWarning(exp, due) === null,
          `describeScheduleWarning stays silent when it cannot tell (${why})`,
          `got ${JSON.stringify(describeScheduleWarning(exp, due))}`);
      }

      // Its only callers sit on a success path; a throw here would turn a
      // warning into a 500 on a write that already happened.
      let threw = false;
      for (const nasty of [Symbol('x'), new Proxy({}, { get() { throw new Error('boom'); } })]) {
        try { describeScheduleWarning(nasty, nasty); } catch { threw = true; }
      }
      ok(!threw, 'describeScheduleWarning cannot throw; it runs after the row is already written');
    }
  }

  // -------------------------------------------------------------------------
  // 7. The composer actually shows it. A warning returned to nobody is the
  //    same silence with extra steps.
  // -------------------------------------------------------------------------
  console.log('\n  the composer surfaces it (public/js/app.js)');
  {
    // Sliced to the publish/schedule click handler ONLY. app.js mentions
    // `.warnings` in three unrelated places (Kometa stats, the LinkedIn
    // readiness panel), so an unscoped regex here would have been green
    // against the pre-fix tree and would have proved nothing.
    const start = APP_JS.indexOf("getElementById('socialPublishBtn').addEventListener");
    const end = APP_JS.indexOf("getElementById('socialCancelEditBtn')", start + 1);
    const slice = start !== -1 && end > start ? APP_JS.slice(start, end) : '';

    ok(slice.length > 500,
      'the composer publish handler was located to judge',
      `sliced ${slice.length} chars. Without it the three assertions below are vacuous.`);

    ok(/\bwarnings\b/.test(slice),
      'the publish handler reads the warnings off the save response',
      'the whole point is to reach the person at the moment they schedule; a warning that '
      + 'only exists in the JSON has moved the silence, not removed it.');
    ok(/social-composer-status/.test(slice) && /['"]warn['"]/.test(slice),
      'the warning is given its own class, not shown as an error and not as a plain success',
      'it is neither: the post was saved. Painting it red would read as a failed write, and '
      + 'painting it green hides the thing worth reading.');
    // The class has to EXIST. A name that only appears in the JavaScript styles
    // nothing, and the failure is invisible: the text renders in the muted
    // default and reads as an ordinary confirmation.
    ok(/\.social-composer-status\.warn\b/.test(STYLE_CSS),
      'public/css/style.css actually defines .social-composer-status.warn',
      'otherwise the amber state is a class name with no rule behind it, and the warning '
      + 'renders indistinguishably from the success it is qualifying.');
    ok(/Scheduled!/.test(slice),
      'the success confirmation survives -- the write succeeded and must still say so');
  }

  console.log(`\n${'\u2500'.repeat(58)}\n  ${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(err => {
  console.error('\n  harness crashed:', err && err.stack ? err.stack : err);
  process.exit(1);
});
