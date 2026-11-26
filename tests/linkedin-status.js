// The LinkedIn OAuth connection badge -- and the secret it must not leak.
//
// The Database panel showed live badges for PostgreSQL and Redis and nothing at
// all for LinkedIn, so the one connection that EXPIRES was the one with no
// indicator. A LinkedIn token lasts about 60 days; when it lapses the first
// symptom is a scheduled post failing at publish time.
//
// Two properties are worth a test, and they pull in opposite directions:
//
//   1. CONNECTED MUST MEAN A LIVE TOKEN. The tempting signal is "client id and
//      secret are filled in", because it needs no query. That badge reads green
//      forever, including the day after the token expired -- it reports that
//      the feature is configured, while claiming the feature works. The signal
//      has to be a stored token whose expiry is still in the future.
//
//   2. THE TOKEN MUST NEVER REACH THE BROWSER. access_token and refresh_token
//      live in the same row as the two columns we do want. The status endpoint
//      is authenticated, but "only admins can read the token" is not the same
//      as "the token is not in the JSON" -- it lands in browser memory, in
//      devtools, and in any error report that captures a network log.
//
// Property 2 is asserted the strong way: the summariser is handed a row that
// CONTAINS secrets, and the entire serialised output is searched for them. A
// test that merely checked `output.access_token === undefined` would pass while
// a nested copy shipped under another name.
//
// Run: node tests/linkedin-status.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const siteTime = require('../public/utils/siteTime');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}

console.log('\nLinkedIn OAuth status badge\n' + '\u2500'.repeat(52));

const { summariseOAuthAccount, STATES, EXPIRING_SOON_DAYS } = require('../lib/oauthAccountStatus');

const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'social/router.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2025-06-01T12:00:00Z');

// ---------------------------------------------------------------------------
// A. Property 1 -- connected means a live token
// ---------------------------------------------------------------------------
console.log('\n  what "connected" means (lib/oauthAccountStatus.js)');

{
  const live = summariseOAuthAccount(
    { account_name: 'Joris Haverkort', token_expires_at: '2026-10-31T00:00:00Z' }, NOW);
  ok(live.connected === true && live.state === STATES.CONNECTED,
    'a token with a future expiry reads as connected',
    `got connected=${live.connected} state=${live.state}`);
  ok(live.accountName === 'Joris Haverkort',
    'the account name is carried through for the badge');
  ok(live.expiresAt === new Date('2026-10-31T00:00:00Z').toISOString(),
    'the expiry is surfaced as an ISO string',
    `got ${live.expiresAt}`);

  const expired = summariseOAuthAccount(
    { account_name: 'Joris Haverkort', token_expires_at: '2025-05-01T00:00:00Z' }, NOW);
  ok(expired.connected === false && expired.state === STATES.EXPIRED,
    'a token whose expiry has passed does NOT read as connected',
    'this is the whole point: a green badge over a dead token is worse than no badge');
  ok(expired.linked === true,
    'an expired token is still reported as linked, so the UI can say "reconnect"',
    'collapsing expired into never-connected loses the only actionable detail');

  const none = summariseOAuthAccount(null, NOW);
  ok(none.connected === false && none.state === STATES.NOT_LINKED,
    'no row at all reads as not connected');
  ok(none.accountName === '' && none.expiresAt === null,
    'the not-linked summary has no stray fields');

  // The boundary. An expiry one second away is still valid; one second past is
  // not. Getting this backwards shows a red badge on a working connection.
  const justAlive = summariseOAuthAccount({ token_expires_at: new Date(NOW + 1000).toISOString() }, NOW);
  const justDead = summariseOAuthAccount({ token_expires_at: new Date(NOW - 1000).toISOString() }, NOW);
  ok(justAlive.connected === true, 'a token expiring in one second is still connected');
  ok(justDead.connected === false, 'a token that expired one second ago is not connected');

  // The warning window is the only moment a warning is useful: while the token
  // still works and there is time to act.
  const soon = summariseOAuthAccount({ token_expires_at: new Date(NOW + 3 * DAY).toISOString() }, NOW);
  ok(soon.state === STATES.EXPIRING && soon.connected === true,
    'a token expiring within the warning window warns while still working',
    `got state=${soon.state} connected=${soon.connected}`);
  ok(soon.expiresInDays === 3, 'the days remaining are reported', `got ${soon.expiresInDays}`);

  const far = summariseOAuthAccount({ token_expires_at: new Date(NOW + 45 * DAY).toISOString() }, NOW);
  ok(far.state === STATES.CONNECTED,
    'a token with plenty of time left does not nag',
    'a permanent warning is a warning nobody reads');

  const edge = summariseOAuthAccount(
    { token_expires_at: new Date(NOW + EXPIRING_SOON_DAYS * DAY - 1000).toISOString() }, NOW);
  ok(edge.state === STATES.EXPIRING,
    `the warning window is ${EXPIRING_SOON_DAYS} days wide, as declared`);

  // The OUTSIDE of that boundary. Without this the inside edge above is
  // one-sided: a window widened to infinity would satisfy it, and only the
  // 45-day `far` case would object. Asserting both sides pins the comparison
  // rather than merely the direction.
  const justOutside = summariseOAuthAccount(
    { token_expires_at: new Date(NOW + (EXPIRING_SOON_DAYS + 1) * DAY).toISOString() }, NOW);
  ok(justOutside.state === STATES.CONNECTED,
    'one day beyond the window does NOT warn',
    `got state=${justOutside.state} at ${EXPIRING_SOON_DAYS + 1} days`);

  // A floor on the window, not a pin of the value. The number may be tuned;
  // it may not be tuned down to something useless. The reason is operational,
  // not aesthetic: LinkedIn caps an access token at 60 days and refuses refresh
  // tokens to non-MDP apps, so renewal is a manual OAuth round trip. A warning
  // that only appears in the last few days is one a fortnight's holiday hides
  // completely, and the token dies silently.
  ok(EXPIRING_SOON_DAYS >= 14,
    'the warning window is wide enough to outlast a holiday (>= 14 days)',
    `got ${EXPIRING_SOON_DAYS}; renewal is manual, so a short window can be missed entirely`);
  ok(EXPIRING_SOON_DAYS < 60,
    'the warning window is shorter than the token lifetime, so it is not permanent',
    `got ${EXPIRING_SOON_DAYS}; a badge that is always yellow is a badge nobody reads`);

  // A linked account with no recorded expiry: not provably fine, not provably
  // broken. It must not be silently reported as verified.
  const unknown = summariseOAuthAccount({ account_name: 'x', token_expires_at: null }, NOW);
  ok(unknown.state === STATES.UNKNOWN_EXPIRY && unknown.linked === true,
    'a linked account with no expiry is flagged rather than assumed healthy',
    `got state=${unknown.state}`);

  // Garbage in the column must not throw a status endpoint.
  const bad = summariseOAuthAccount({ account_name: 'x', token_expires_at: 'not-a-date' }, NOW);
  ok(bad.state === STATES.UNKNOWN_EXPIRY,
    'an unparseable expiry degrades to unknown instead of throwing',
    `got state=${bad.state}`);
}

// ---------------------------------------------------------------------------
// B. Property 2 -- nothing secret survives the summary
// ---------------------------------------------------------------------------
console.log('\n  the secret boundary (lib/oauthAccountStatus.js)');

{
  const SECRETS = {
    access_token: 'AQV-super-secret-access-token',
    refresh_token: 'AQW-super-secret-refresh-token',
    client_secret: 'shhh-client-secret',
    token: 'bare-token-field',
  };
  const row = Object.assign({
    id: 42,
    user_id: 7,
    provider: 'linkedin',
    account_name: 'Joris Haverkort',
    token_expires_at: '2026-10-31T00:00:00Z',
  }, SECRETS);

  const summary = summariseOAuthAccount(row, NOW);

  // Positive control: the summary is not empty, so the searches below mean
  // something.
  ok(summary.connected === true && summary.accountName === 'Joris Haverkort',
    'the summary was produced from the row (positive control)');

  // The strong form: search the whole serialised output, not named fields.
  const serialised = JSON.stringify(summary);
  for (const [field, value] of Object.entries(SECRETS)) {
    ok(!serialised.includes(value),
      `the summary contains no trace of ${field}`,
      `the value leaked into the status JSON: ${serialised}`);
  }

  // And the shape is a fixed allowlist, so a column added to social_accounts
  // later cannot ride along.
  const allowed = ['linked', 'connected', 'state', 'accountName', 'expiresAt', 'expiresInDays'];
  const extra = Object.keys(summary).filter(k => !allowed.includes(k));
  ok(extra.length === 0,
    'the summary exposes only the fields the badge needs',
    `unexpected fields: ${extra.join(', ')} -- the shape is built field by field for exactly this reason`);
}

// The query must not fetch what it does not need. Selecting the row and then
// discarding the secrets in JS still pulls them into the process, and the next
// person to add a field to the response spreads the row by accident.
console.log('\n  the query (social/router.js)');
{
  const STATUS_RAW = (/router\.get\('\/api\/status'[^]*?^\}\);$/m.exec(ROUTER_JS) || [null])[0];
  ok(typeof STATUS_RAW === 'string' && /summariseOAuthAccount/.test(STATUS_RAW),
    'the status route was lifted out of router.js and uses the summariser',
    'renamed or removed -- the assertions below would be vacuous');

  // Comments are stripped before the checks below. The route documents WHY it
  // avoids getOrCreateUser and why the column list is short; a scanner that
  // reads that prose as code fails on the explanation of the thing it is
  // checking.
  const STATUS_SRC = STATUS_RAW ? STATUS_RAW.replace(/^\s*\/\/.*$/gm, '') : null;

  if (STATUS_SRC) {
    const selection = /selectLinkedInAccount\(db, req\.session\?\.username, settings,\s*'([^']+)'\)/.exec(STATUS_SRC);
    const selectorSource = fs.readFileSync(path.join(ROOT, 'lib', 'socialAccountSelection.js'), 'utf8');
    const query = selection && (/`(SELECT[^`]+)`/.exec(selectorSource)?.[1] || '').replace('${columns}', selection[1]);
    ok(Boolean(query), 'the status projection and shared selector query were located',
      'the assertions below would be vacuous');
    if (query) {
      ok(/ORDER BY a\.updated_at DESC, a\.id DESC/.test(query),
        'the badge selects the latest updated account, matching Insights');
      ok(!/select\s+\*/i.test(query),
        'the query does not SELECT *',
        'a star select pulls access_token and refresh_token into the response builder');
      for (const secret of ['access_token', 'refresh_token']) {
        ok(!query.includes(secret),
          `the query does not read ${secret}`,
          'the column list is the first of the two guards on the secret boundary');
      }
      ok(/account_name/.test(query) && /token_expires_at/.test(query),
        'the query reads the account and expiry needed by the badge',
        `got: ${query.replace(/\s+/g, ' ').slice(0, 160)}`);
      ok(/session_username\s*=\s*\$1/.test(query),
        'personal selection remains scoped to the signed-in admin');
      ok(/sharedConnection === true/.test(selectorSource) && /a\.id = \$1/.test(query),
        'cross-login selection requires explicit shared mode and an exact pinned account ID');
      ok(/provider\s*=\s*'linkedin'/.test(query),
        'the query asks for the LinkedIn account specifically');
    }

    // A status check must not have side effects. getOrCreateUser() inserts.
    ok(!/getOrCreateUser/.test(STATUS_SRC),
      'the status route does not create a user row as a side effect',
      'reading a badge should not write to the database');

    ok(/linkedin:\s*summariseOAuthAccount\(null\)/.test(STATUS_SRC),
      'the response defaults to a not-linked summary before any query runs',
      'an absent key makes the client render undefined -- the badge would vanish when Postgres is down');
  }
}

// ---------------------------------------------------------------------------
// C. The badge itself, EXECUTED (public/js/admin.js)
// ---------------------------------------------------------------------------
console.log('\n  the badge, executed (public/js/admin.js)');

function lift(re, label) {
  const hit = re.exec(ADMIN_JS);
  ok(hit !== null, `${label} was lifted out of admin.js`,
    'renamed or reindented -- the assertions that use it would be vacuous');
  return hit ? hit[0] : null;
}

const RENDER_SRC = lift(/^  function renderLinkedInStatus\(el, li[^)]*\)[^]*?^  \}$/m, 'renderLinkedInStatus');
const FORMAT_SRC = lift(/^  function formatTokenExpiry\(iso\)[^]*?^  \}$/m, 'formatTokenExpiry');
const ESCAPE_SRC = lift(/^  function escapeHtml\(str\)[^]*?^  \}$/m, 'escapeHtml');

if (RENDER_SRC && FORMAT_SRC && ESCAPE_SRC) {
  function badge(summary) {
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
    sandbox.renderLinkedInStatus(el, summary);
    return el;
  }

  // The visual treatment has to be the one already used by the PostgreSQL and
  // Redis badges, or it reads as a different kind of thing.
  const connected = badge(summariseOAuthAccount(
    { account_name: 'Joris Haverkort', token_expires_at: '2026-10-31T00:00:00Z' }, NOW));
  ok(/status-dot green/.test(connected.innerHTML),
    'a live token renders the green dot used by the other badges',
    `got: ${connected.innerHTML}`);
  ok(connected.className === 'integration-status connected',
    'a live token uses the same class as the connected PostgreSQL badge',
    `got '${connected.className}'`);
  ok(/Joris Haverkort/.test(connected.innerHTML),
    'the badge names the connected account');
  ok(/2026/.test(connected.innerHTML),
    'the badge surfaces the expiry, which is the detail the other badges cannot have',
    `got: ${connected.innerHTML}`);

  const expired = badge(summariseOAuthAccount({ token_expires_at: '2025-01-01T00:00:00Z' }, NOW));
  ok(/status-dot red/.test(expired.innerHTML) && expired.className === 'integration-status error',
    'an expired token renders red, like a failed PostgreSQL connection',
    `got '${expired.className}': ${expired.innerHTML}`);
  ok(/reconnect/i.test(expired.innerHTML),
    'the expired badge says what to do about it');

  const soon = badge(summariseOAuthAccount(
    { token_expires_at: new Date(NOW + 3 * DAY).toISOString() }, NOW));
  ok(/status-dot yellow/.test(soon.innerHTML) && soon.className === 'integration-status warning',
    'an expiring token renders the yellow warning treatment',
    `got '${soon.className}': ${soon.innerHTML}`);
  ok(/3 days/.test(soon.innerHTML), 'the warning counts down in days', `got: ${soon.innerHTML}`);

  const none = badge(summariseOAuthAccount(null, NOW));
  ok(/status-dot/.test(none.innerHTML) && /not connected/i.test(none.innerHTML),
    'an unlinked account still renders a badge rather than an empty box',
    `got: ${none.innerHTML}`);

  // The client must not fall over if the server is older than the page.
  const missing = badge(undefined);
  ok(/status-dot/.test(missing.innerHTML),
    'a response with no linkedin key renders the not-connected badge',
    'a deploy where the page is newer than the API must not throw in checkDbStatus');

  // Account names come from LinkedIn, so they are not trusted markup.
  const evil = badge(summariseOAuthAccount(
    { account_name: '<img src=x onerror=alert(1)>', token_expires_at: '2026-10-31T00:00:00Z' }, NOW));
  ok(!/<img src=x/.test(evil.innerHTML),
    'the account name is escaped before it reaches innerHTML',
    `got: ${evil.innerHTML}`);
}

// The renderer needs somewhere to render, and checkDbStatus has to call it.
console.log('\n  the wiring (public/admin/index.html + admin.js)');
{
  const LI_BLOCK = (/<table class="admin-connection-table">[^]*?id="db-li-status"[^]*?<\/td>/.exec(ADMIN_HTML) || [null])[0];
  ok(ADMIN_HTML.includes('id="db-li-status"'),
    'the LinkedIn block has a status element',
    'the renderer would have nothing to write into');
  ok(LI_BLOCK !== null && /class="integration-status"/.test(LI_BLOCK),
    'the status element uses the same integration-status class as the Redis and PostgreSQL badges',
    'a different class is a different visual treatment for the same idea');

  const CHECK_SRC = (/^  async function checkDbStatus\(\)[^]*?^  \}$/m.exec(ADMIN_JS) || [null])[0];
  ok(typeof CHECK_SRC === 'string' && /db-redis-status/.test(CHECK_SRC),
    'checkDbStatus was located');
  if (CHECK_SRC) {
    ok(/db-li-status/.test(CHECK_SRC) && /renderLinkedInStatus/.test(CHECK_SRC),
      'checkDbStatus renders the LinkedIn badge alongside the other two',
      'the badge exists but nothing ever fills it in');
    ok(/cache:\s*'no-store'/.test(CHECK_SRC), 'status refresh cannot reuse cached expiry');
    ok(/revision !== dbStatusRevision/.test(CHECK_SRC), 'older status responses cannot overwrite a newer refresh');
    const catchBlock = CHECK_SRC.slice(CHECK_SRC.lastIndexOf('} catch'));
    ok(/liStatus/.test(catchBlock),
      'a failed status check clears the LinkedIn badge too',
      'otherwise a network failure leaves a stale green badge next to a red PostgreSQL one');
  }
}

// ---------------------------------------------------------------------------
// D. Cache busting
// ---------------------------------------------------------------------------
console.log('\n  cache busting (public/admin/index.html)');
{
  const adminJs = /\/js\/admin\.js\?v=(\d+)/.exec(ADMIN_HTML);
  ok(adminJs && Number(adminJs[1]) >= 33,
    'admin.js is referenced at v=33 or later',
    `this change edits admin.js; a cached copy renders no badge at all (found v=${adminJs && adminJs[1]})`);
}

async function checkStatusRefresh() {
  const check = /^  async function checkDbStatus\(\)[^]*?^  \}$/m.exec(ADMIN_JS)?.[0];
  const elements = new Map(['db-pg-status', 'db-redis-status', 'db-li-status', 'db-li-report-access']
    .map(id => [id, { innerHTML: '', className: '', textContent: '' }]));
  const pending = [];
  const sandbox = {
    window: { SNFXTime: siteTime },
    dbStatusRevision: 0,
    document: {
      getElementById: id => elements.get(id) || null,
      createElement: () => ({
        set textContent(text) { this.innerHTML = String(text); },
      }),
    },
    moduleInstalled: () => true, headers: () => ({}), updateRedisIntegrationStatus() {},
    fetch: (url, options) => {
      ok(options.cache === 'no-store', 'each live refresh requests uncached status');
      return new Promise(resolve => pending.push(resolve));
    },
  };
  vm.createContext(sandbox);
  vm.runInContext([ESCAPE_SRC, FORMAT_SRC, RENDER_SRC, check].join('\n'), sandbox);
  const stale = sandbox.checkDbStatus();
  const fresh = sandbox.checkDbStatus();
  const current = { postgres: true, tables: true, redis: true,
    linkedin: summariseOAuthAccount({ token_expires_at: '2027-01-20T00:00:00Z' }, Date.parse('2026-11-24T00:00:00Z')),
    linkedinReporting: { state: 'granted' } };
  pending[1]({ ok: true, json: async () => current });
  await fresh;
  pending[0]({ ok: true, json: async () => ({ ...current,
    linkedin: summariseOAuthAccount({ token_expires_at: '2026-10-31T00:00:00Z' }, Date.parse('2026-11-24T00:00:00Z')) }) });
  await stale;
  ok(elements.get('db-li-status').innerHTML.includes('20 Jan 2027'),
    'an older October response cannot overwrite the refreshed January token');
  ok(elements.get('db-li-report-access').textContent.startsWith('Read permission granted'),
    'saved read permission is distinguished from verified report access');
  const failed = sandbox.checkDbStatus();
  pending[2]({ ok: false });
  await failed;
  ok(elements.get('db-li-status').className === 'integration-status error'
    && elements.get('db-li-report-access').textContent === 'Unable to check report permission',
  'a failed refresh clears both stale token and permission claims');
}

checkStatusRefresh().then(() => {
  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exitCode = fail === 0 ? 0 : 1;
}).catch(error => { console.error(error); process.exitCode = 1; });
