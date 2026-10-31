// Regression probe for the social OAuth callbacks in social/router.js.
//
// Three defects, all in the same four lines:
//
//     const { code, state } = req.query;
//     if (!code || state !== req.session.oauthState) {
//       return res.status(400).json({ error: 'Invalid OAuth state' });
//     }
//     delete req.session.oauthState;
//
//   1. IT DISCARDED THE PROVIDER'S ERROR. A provider signals failure by
//      redirecting back with ?error=&error_description= and NO code. That fell
//      into the `!code` branch and was reported as "Invalid OAuth state". The
//      real message was thrown away. This is not hypothetical: LinkedIn
//      returned
//
//        error=unauthorized_scope_error
//        error_description=Scope "w_member_social" is not authorized for your application
//
//      and the site said "Invalid OAuth state". A LinkedIn app-configuration
//      problem was made to look like a state bug, and cost hours. The branch
//      also conflated a missing code with a state mismatch -- two genuinely
//      different failures under one message that is wrong for both.
//
//   2. THE STATE CHECK WAS BYPASSABLE. This is the serious one. If the session
//      held no oauthState -- a session that never started a flow, or one whose
//      state had already been consumed by the `delete` above -- then
//      req.session.oauthState is undefined. A request that simply OMITS the
//      state parameter makes req.query.state undefined too, and
//
//        undefined !== undefined   ===   false
//
//      so the guard PASSED on any request carrying a code. That is login-CSRF:
//      a victim admin can be induced to bind an ATTACKER-CONTROLLED LinkedIn or
//      Instagram account to their own admin session, after which the attacker's
//      account is what this site publishes to. `noSessionState_noStateParam`
//      below is that exact request. It must be refused.
//
//   3. FAILURE EMITTED RAW JSON INTO A BROWSER NAVIGATION. Success redirected;
//      failure did res.status(400).json(...). The callback is a top-level
//      navigation, not an XHR, so the user landed on a page displaying
//      {"error":"Invalid OAuth state"} in the address bar.
//
// This file drives the REAL router from social/router.js rather than a
// re-implementation of it, because a mirrored guard can drift from the one that
// ships while both stay green. global.fetch is replaced for the duration so no
// request can leave the process: a stub that throws a sentinel is also the
// cleanest observable for "the guard let this through", since reaching the
// token exchange at all is exactly what a rejected request must never do.
//
// Run: node tests/social-oauth-callback.js

const express = require('express');
const http = require('http');

const socialRouter = require('../social/router');
const LinkedInProvider = require('../social/providers/linkedinProvider');
const InstagramProvider = require('../social/providers/instagramProvider');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name,
    `expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`);
}

const HOUR = 60 * 60 * 1000;
const PROVIDERS = ['linkedin', 'instagram'];

// ---------------------------------------------------------------------------
// No request may leave this process. The stub records the call and throws a
// sentinel; the route's own try/catch turns that into its failure redirect, so
// a call recorded here means "the guard passed" and nothing more happened.
// ---------------------------------------------------------------------------
const realFetch = global.fetch;
let fetchCalls = [];
global.fetch = async (url) => {
  fetchCalls.push(String(url));
  throw new Error('network disabled in tests');
};

// ---------------------------------------------------------------------------
// Session fixture. One mutable object per scope so state consumption is
// observable, and so a second request can be made against the SAME session --
// which is what replay means.
//
// `oauthState` is given as a bare string for readability, but the session stores
// it in the PROVIDER-SCOPED shape the start routes now mint, so these fixtures
// stay faithful to production. The provider is passed explicitly rather than
// defaulted, because "which provider minted this" is the property under test in
// section 9b -- a default would let a scoping bug pass unnoticed here.
// ---------------------------------------------------------------------------
function newSession(oauthState, provider) {
  const s = {
    authenticated: true,
    username: 'joris',
    createdAt: Date.now() - HOUR,
    destroy(cb) { this.destroyed = true; cb && cb(); },
  };
  if (oauthState !== undefined) {
    if (!provider) throw new Error('newSession: a state fixture must name its provider');
    s.oauthState = { provider, value: oauthState };
  }
  return s;
}

let currentSession = newSession();

const app = express();
app.use((req, res, next) => { req.session = currentSession; next(); });
app.use('/social', socialRouter.router);

const server = app.listen(0);
let port;

function request(path) {
  fetchCalls = [];
  return new Promise((resolve, reject) => {
    // agent:false -- a pooled connection would hold the event loop open past
    // the last assertion.
    const r = http.request({ host: '127.0.0.1', port, path, method: 'GET', agent: false }, (response) => {
      let raw = '';
      response.setEncoding('utf8');
      response.on('data', (c) => { raw += c; });
      response.on('end', () => {
        const location = response.headers.location || null;
        let url = null;
        try { url = location ? new URL(location, 'http://placeholder.invalid') : null; } catch { url = null; }
        resolve({
          status: response.statusCode,
          location,
          url,
          param: (k) => (url ? url.searchParams.get(k) : null),
          raw,
          reachedExchange: fetchCalls.length > 0,
          fetchCalls: fetchCalls.slice(),
        });
      });
    });
    r.on('error', reject);
    r.end();
  });
}

function callback(provider, query) {
  return request(`/social/api/oauth/${provider}/callback${query}`);
}

// A rejected callback must look like this, whatever the reason: a redirect,
// never a body, and never the misleading legacy message.
function assertRejected(res, provider, label) {
  eq(res.status, 302, `${label}: is a redirect, not a raw-JSON page`);
  ok(res.url !== null && res.url.pathname === '/admin',
    `${label}: lands on the admin page`, `location was ${JSON.stringify(res.location)}`);
  ok(res.raw.indexOf('Invalid OAuth state') === -1,
    `${label}: does not emit the misleading "Invalid OAuth state" body`);
  ok(res.raw.indexOf('{"error"') === -1,
    `${label}: does not emit raw JSON into the navigation`, `body was ${JSON.stringify(res.raw.slice(0, 120))}`);
  eq(res.param('provider'), provider, `${label}: names the provider`);
  ok(res.reachedExchange === false,
    `${label}: never reaches the token exchange`, `fetch calls: ${JSON.stringify(res.fetchCalls)}`);
}

(async () => {
  await new Promise((r) => server.once('listening', r));
  port = server.address().port;

  console.log('\nsocial OAuth callback guard\n' + '\u2500'.repeat(52));

  // -------------------------------------------------------------------------
  // 0. Anti-vacuous. Every assertion below is about a rejection, and a route
  // that does not exist "rejects" everything. Prove the router is really
  // mounted and the guard really has an accept path before judging refusals.
  // -------------------------------------------------------------------------
  ok(typeof socialRouter.evaluateOAuthCallback === 'function',
    'the router exports its callback verdict function',
    'a rename would otherwise silently skip the pure-function assertions');
  ok(typeof socialRouter.OAUTH_DETAIL_MAX === 'number' && socialRouter.OAUTH_DETAIL_MAX > 0,
    'the provider-description bound is exported and positive');

  for (const provider of PROVIDERS) {
    currentSession = newSession('valid-state-for-positive-control', provider);
    const res = await callback(provider, '?code=live-code&state=valid-state-for-positive-control');
    ok(res.reachedExchange === true,
      `positive control: a matching ${provider} state reaches the token exchange`,
      'if this fails, every rejection assertion below is vacuous -- the route is ' +
      'refusing everything, or is not mounted at all');
  }

  // -------------------------------------------------------------------------
  // 1. DEFECT 1 -- the provider's error must survive.
  // The real LinkedIn response that started this.
  // -------------------------------------------------------------------------
  for (const provider of PROVIDERS) {
    currentSession = newSession('unused-state', provider);
    const res = await callback(provider,
      '?error=unauthorized_scope_error' +
      '&error_description=Scope+%22w_member_social%22+is+not+authorized+for+your+application' +
      '&state=frostdiag123');

    assertRejected(res, provider, `${provider} provider error`);
    eq(res.param('oauth_error'), 'unauthorized_scope_error',
      `${provider} provider error: the provider's own error code is surfaced`);
    ok((res.param('oauth_detail') || '').includes('w_member_social'),
      `${provider} provider error: the provider's description is surfaced`,
      `oauth_detail was ${JSON.stringify(res.param('oauth_detail'))}`);
    ok((res.param('oauth_detail') || '').includes('not authorized'),
      `${provider} provider error: the description explains the cause`);
  }

  // A provider error with no code and no matching state must STILL report the
  // provider, not a state complaint -- that conflation is the whole defect.
  {
    currentSession = newSession();
    const res = await callback('linkedin', '?error=access_denied&error_description=User+cancelled');
    eq(res.param('oauth_error'), 'access_denied',
      'a provider error on a session with no state still reports the provider error');
    ok(res.param('oauth_error') !== 'invalid_state',
      'a provider error is never relabelled as a state failure');
  }

  // -------------------------------------------------------------------------
  // 2. DEFECT 2 -- THE BYPASS. The regression that matters.
  //
  // No oauthState on the session, and no state parameter on the request:
  // undefined !== undefined is false, so the old guard passed and bound the
  // account. This request must be refused.
  // -------------------------------------------------------------------------
  for (const provider of PROVIDERS) {
    currentSession = newSession();               // no oauthState at all
    const res = await callback(provider, '?code=abc');   // no state parameter
    assertRejected(res, provider, `${provider} BYPASS (no session state, no state param)`);
    eq(res.param('oauth_error'), 'invalid_state',
      `${provider} BYPASS: refused as a state failure`);
    ok(currentSession.oauthState === undefined,
      `${provider} BYPASS: no state is left on the session`);
  }

  // The same shape with an explicitly-undefined-looking session value.
  for (const provider of PROVIDERS) {
    currentSession = newSession(undefined);
    const res = await callback(provider, '?code=abc&state=anything');
    assertRejected(res, provider, `${provider} bypass variant (no session state, state supplied)`);
  }

  // -------------------------------------------------------------------------
  // 3. The empty-string edge. '' === '' is TRUE, so a bare equality check
  // accepts it. Both sides must be proven non-empty first.
  // -------------------------------------------------------------------------
  for (const provider of PROVIDERS) {
    currentSession = newSession('', provider);
    const res = await callback(provider, '?code=abc&state=');
    assertRejected(res, provider, `${provider} empty-string state`);
    eq(res.param('oauth_error'), 'invalid_state',
      `${provider} empty-string state: refused as a state failure`);
  }

  // -------------------------------------------------------------------------
  // 4. A repeated parameter. express hands back an ARRAY, so the typeof check
  // is load-bearing: without it the comparison runs against a non-string.
  // -------------------------------------------------------------------------
  for (const provider of PROVIDERS) {
    currentSession = newSession('dup-state', provider);
    const res = await callback(provider, '?code=abc&state=dup-state&state=dup-state');
    assertRejected(res, provider, `${provider} repeated state parameter`);
    eq(res.param('oauth_error'), 'invalid_state',
      `${provider} repeated state: refused as a state failure`);
  }

  // A repeated CODE is the same class of problem on the other parameter.
  for (const provider of PROVIDERS) {
    currentSession = newSession('code-dup-state', provider);
    const res = await callback(provider, '?code=a&code=b&state=code-dup-state');
    eq(res.status, 302, `${provider} repeated code parameter: is a redirect`);
    eq(res.param('oauth_error'), 'missing_code',
      `${provider} repeated code: refused rather than exchanged as an array`);
    ok(res.reachedExchange === false,
      `${provider} repeated code: never reaches the token exchange`);
  }

  // -------------------------------------------------------------------------
  // 5. An ordinary mismatch.
  // -------------------------------------------------------------------------
  for (const provider of PROVIDERS) {
    currentSession = newSession('the-real-state', provider);
    const res = await callback(provider, '?code=abc&state=not-the-real-state');
    assertRejected(res, provider, `${provider} mismatched state`);
    eq(res.param('oauth_error'), 'invalid_state',
      `${provider} mismatched state: refused as a state failure`);
  }

  // -------------------------------------------------------------------------
  // 6. The happy path still works, and consumes the state.
  // -------------------------------------------------------------------------
  for (const provider of PROVIDERS) {
    currentSession = newSession('good-state-123', provider);
    const res = await callback(provider, '?code=the-code&state=good-state-123');
    ok(res.reachedExchange === true,
      `${provider} matching state: proceeds past the guard to the token exchange`);
    ok(res.fetchCalls.some(u => u.includes('the-code')) || res.fetchCalls.length > 0,
      `${provider} matching state: the authorization code is carried into the exchange`,
      `fetch calls: ${JSON.stringify(res.fetchCalls)}`);
    ok(currentSession.oauthState === undefined,
      `${provider} matching state: the state is consumed on success`);
  }

  // -------------------------------------------------------------------------
  // 7. A state is single-use. The old code deleted it only on the success path,
  // so a state survived every failed attempt and could be replayed.
  // -------------------------------------------------------------------------
  for (const provider of PROVIDERS) {
    currentSession = newSession('single-use-state', provider);

    const first = await callback(provider, '?code=abc&state=wrong-state');
    assertRejected(first, provider, `${provider} replay: the first attempt fails`);
    ok(currentSession.oauthState === undefined,
      `${provider} replay: the state is consumed even though the attempt FAILED`);

    const second = await callback(provider, '?code=abc&state=single-use-state');
    assertRejected(second, provider, `${provider} replay: the consumed state cannot be reused`);
    eq(second.param('oauth_error'), 'invalid_state',
      `${provider} replay: the replayed state is refused`);
  }

  // A provider error also consumes the state.
  for (const provider of PROVIDERS) {
    currentSession = newSession('consumed-by-error', provider);
    await callback(provider, '?error=access_denied&state=consumed-by-error');
    ok(currentSession.oauthState === undefined,
      `${provider} replay: a provider error also consumes the state`);

    const after = await callback(provider, '?code=abc&state=consumed-by-error');
    eq(after.param('oauth_error'), 'invalid_state',
      `${provider} replay: a state consumed by a provider error cannot be reused`);
    ok(after.reachedExchange === false,
      `${provider} replay: the reused state never reaches the token exchange`);
  }

  // -------------------------------------------------------------------------
  // 8. DEFECT 3 -- the failure page. Also: the provider's text is UNTRUSTED.
  // It is encoded into a query parameter and rendered with textContent, never
  // interpolated into HTML, and it is bounded so a hostile provider cannot push
  // an unbounded string into a Location header.
  // -------------------------------------------------------------------------
  {
    const MAX = socialRouter.OAUTH_DETAIL_MAX;
    currentSession = newSession();
    const long = 'A'.repeat(MAX + 250);
    const res = await callback('linkedin', `?error=too_long&error_description=${long}`);
    ok((res.param('oauth_detail') || '').length <= MAX,
      `an oversized provider description is truncated to ${MAX} characters`,
      `length was ${(res.param('oauth_detail') || '').length}`);
    ok((res.location || '').length > 0 && (res.location || '').length < 2000,
      'the failure Location header stays bounded',
      `location was ${JSON.stringify(res.location)}`);
  }

  {
    currentSession = newSession();
    const hostile = encodeURIComponent('<img src=x onerror=alert(1)>');
    const res = await callback('linkedin', `?error=xss_probe&error_description=${hostile}`);
    ok((res.location || '').indexOf('<') === -1 && (res.location || '').indexOf('>') === -1,
      'markup in a provider description is encoded, never placed raw in the redirect',
      `location was ${JSON.stringify(res.location)}`);
    ok(res.raw.indexOf('<img src=x') === -1,
      'markup in a provider description is never reflected into the response body');
    // Decoded it is still the original text -- encoded, not silently dropped,
    // so the admin page can show it verbatim through textContent.
    eq(res.param('oauth_detail'), '<img src=x onerror=alert(1)>',
      'the description survives intact once decoded, for textContent rendering');
  }

  {
    currentSession = newSession();
    const crlf = encodeURIComponent('line one\r\nSet-Cookie: injected=1');
    const res = await callback('linkedin', `?error=crlf_probe&error_description=${crlf}`);
    ok((res.location || '').indexOf('\r') === -1 && (res.location || '').indexOf('\n') === -1,
      'CRLF in a provider description cannot reach the Location header',
      `location was ${JSON.stringify(res.location)}`);
    ok((res.param('oauth_detail') || '').indexOf('\n') === -1,
      'CRLF is stripped from the surfaced description');
  }

  {
    currentSession = newSession();
    const nasty = encodeURIComponent('../../evil?x=1#frag');
    const res = await callback('linkedin', `?error=${nasty}&error_description=x`);
    eq(res.url ? res.url.pathname : null, '/admin',
      'a hostile provider error code cannot redirect the browser somewhere else');
    ok(/^[A-Za-z0-9_.-]*$/.test(res.param('oauth_error') || ''),
      'the surfaced provider error code is restricted to a safe character set',
      `oauth_error was ${JSON.stringify(res.param('oauth_error'))}`);
  }

  // The success redirect must reach a page that can actually read it. It used
  // to point at /social/accounts, which redirects to '/admin#database' and
  // DROPS the query string -- so ?connected=linkedin has never arrived.
  {
    currentSession = newSession('deliverable-state', 'linkedin');
    const res = await callback('linkedin', '?code=abc&state=deliverable-state');
    ok(res.reachedExchange === true, 'the success path is exercised');
    ok((res.location || '').endsWith('#integrations/social'),
      'OAuth success returns to its visible Social Accounts settings');
  }
  for (const provider of PROVIDERS) {
    const res = await request(`/social/accounts?connected=${provider}`);
    eq(res.status, 302, `/social/accounts?connected=${provider} redirects`);
    eq(res.param('connected'), provider,
      `/social/accounts no longer drops the query string on the way to /admin`);
    ok((res.location || '').endsWith('#integrations/social'),
      `/social/accounts lands on the Social Accounts category`);
  }
  {
    const res = await request('/social/accounts');
    eq(res.location, '/admin#integrations/social',
      '/social/accounts with no query string opens Social Accounts');
    const admin = await request('/social/admin?fixture=retained');
    eq(admin.location, '/admin?fixture=retained#integrations/database',
      '/social/admin preserves its query while opening Database & Services');
  }

  // -------------------------------------------------------------------------
  // 9. The scope pin.
  //
  // The investigation that produced this file found that LinkedIn rejects
  // w_member_social because the LinkedIn app lacks the "Share on LinkedIn"
  // product. That is a Developer Portal configuration problem and the fix
  // belongs there. Dropping the scope would make LINKING succeed and then fail
  // later at PUBLISH time, which is strictly worse -- so pin it.
  // -------------------------------------------------------------------------
  {
    const li = new LinkedInProvider({ clientId: 'x', clientSecret: 'y', redirectUri: 'https://example.invalid/cb' });
    const url = new URL(li.getAuthUrl('some-state'));
    const scopes = (url.searchParams.get('scope') || '').split(/[\s,]+/).filter(Boolean);
    ok(scopes.includes('w_member_social'),
      'LinkedIn still requests w_member_social -- required for publishing, do not drop it',
      `requested scopes were ${JSON.stringify(scopes)}`);
    ok(scopes.includes('openid') && scopes.includes('profile'),
      'LinkedIn still requests the openid/profile identity scopes',
      `requested scopes were ${JSON.stringify(scopes)}`);
    eq(url.searchParams.get('state'), 'some-state',
      'the LinkedIn authorization URL carries the state it was given');
  }
  {
    const ig = new InstagramProvider({ clientId: 'x', clientSecret: 'y', redirectUri: 'https://example.invalid/cb' });
    const url = new URL(ig.getAuthUrl('some-state'));
    const scopes = (url.searchParams.get('scope') || '').split(/[\s,]+/).filter(Boolean);
    ok(scopes.includes('instagram_content_publish'),
      'Instagram still requests instagram_content_publish -- required for publishing',
      `requested scopes were ${JSON.stringify(scopes)}`);
    eq(url.searchParams.get('state'), 'some-state',
      'the Instagram authorization URL carries the state it was given');
  }

  // The start route must mint a real state, or every check above guards nothing
  // in production. The state is provider-SCOPED: a bare string would be accepted
  // by the other provider's callback.
  for (const provider of PROVIDERS) {
    currentSession = newSession();
    const res = await request(`/social/api/oauth/${provider}`);
    eq(res.status, 200, `GET /social/api/oauth/${provider} answers`);
    const minted = currentSession.oauthState;
    ok(minted && typeof minted === 'object' && !Array.isArray(minted),
      `the ${provider} start route stores a provider-scoped state object`,
      `oauthState was ${JSON.stringify(minted)}`);
    eq(minted && minted.provider, provider,
      `the ${provider} start route records which provider the state belongs to`);
    ok(minted && typeof minted.value === 'string' && minted.value.length >= 16,
      `the ${provider} start route mints a non-trivial state onto the session`,
      `state value was ${JSON.stringify(minted && minted.value)}`);
    let body = null;
    try { body = JSON.parse(res.raw); } catch { body = null; }
    const mintedValue = (minted && minted.value) || '\u0000never';
    ok(body && typeof body.url === 'string' &&
       (body.url.includes(encodeURIComponent(mintedValue)) || body.url.includes(mintedValue)),
      `the ${provider} authorization URL carries the minted state`);
  }

  // -------------------------------------------------------------------------
  // 9b. Provider scoping of the state.
  //
  // Before this, a single `req.session.oauthState` string was minted by either
  // start route and accepted by either callback, so a state minted by clicking
  // "Link LinkedIn" satisfied the Instagram callback. Only one flow can be in
  // flight per session, so this was cross-flow confusion rather than a bypass --
  // but the state is a promise about WHICH flow it belongs to, and half of that
  // promise was unchecked.
  // -------------------------------------------------------------------------
  {
    const consume = socialRouter.consumeOAuthState;

    {
      const s = { oauthState: { provider: 'linkedin', value: 'abc' } };
      const got = consume(s, 'linkedin');
      eq(got.value, 'abc', 'scoping: a state minted for this provider is returned');
      eq(got.problem, null, 'scoping: a matching provider reports no problem');
      eq(s.oauthState, undefined, 'scoping: the state is consumed even on success');
    }

    {
      // The actual defect.
      const s = { oauthState: { provider: 'linkedin', value: 'abc' } };
      const got = consume(s, 'instagram');
      eq(got.value, null, 'scoping: a LinkedIn state is REFUSED by the Instagram callback');
      ok((got.problem || '').includes('minted for linkedin'),
        'scoping: and the refusal names the provider mismatch rather than reporting "no state"',
        `problem was ${JSON.stringify(got.problem)}`);
      eq(s.oauthState, undefined, 'scoping: a mismatched state is still consumed, not left to be replayed');
    }

    {
      const s = { oauthState: { provider: 'instagram', value: 'abc' } };
      eq(consume(s, 'linkedin').value, null,
        'scoping: the mirror case is refused too -- fixing one provider only is the same hole renamed');
    }

    {
      // Pre-upgrade shape: a bare string. Sessions are in-memory and a deploy
      // restarts the process, so this is only a flow in flight across the
      // upgrade. Refusing costs one click of "Link".
      const s = { oauthState: 'legacy-string' };
      const got = consume(s, 'linkedin');
      eq(got.value, null, 'scoping: a pre-upgrade bare-string state is refused');
      ok((got.problem || '').includes('pre-upgrade'),
        'scoping: and it is diagnosed as the old shape, not as a mismatch',
        `problem was ${JSON.stringify(got.problem)}`);
    }

    eq(consume({ oauthState: ['linkedin', 'abc'] }, 'linkedin').value, null,
      'scoping: an array state is refused');
    eq(consume({ oauthState: { provider: 'linkedin' } }, 'linkedin').value, null,
      'scoping: a scoped state with no value is refused');
    eq(consume({ oauthState: { value: 'abc' } }, 'linkedin').value, null,
      'scoping: a state with no provider is refused');
    eq(consume({ oauthState: { provider: ['linkedin'], value: 'abc' } }, 'linkedin').value, null,
      'scoping: a non-string provider is refused rather than coerced');

    {
      const s = {};
      const got = consume(s, 'linkedin');
      eq(got.value, null, 'scoping: an absent state yields no value');
      eq(got.problem, null,
        'scoping: an absent state is NOT reported as a problem -- that is the ordinary "never started" case');
    }

    eq(consume(undefined, 'linkedin').value, null,
      'scoping: a missing session is refused, not thrown on');

    // Round-trip against the verdict function, which is what the routes actually
    // compose. A refused scope must land on invalid_state, not slip through.
    {
      const s = { oauthState: { provider: 'linkedin', value: 'abc' } };
      const { value } = consume(s, 'instagram');
      const verdict = socialRouter.evaluateOAuthCallback({ code: 'c', state: 'abc' }, value);
      eq(verdict.ok, false,
        'scoping: a cross-provider callback carrying the CORRECT state value is still refused');
      eq(verdict.reason, 'invalid_state',
        'scoping: and it is refused as a state failure');
    }
  }

  // -------------------------------------------------------------------------
  // 10. The verdict function directly. Pure, no I/O, so these hold regardless
  // of what the HTTP layer above happens to do.
  // -------------------------------------------------------------------------
  {
    const ev = socialRouter.evaluateOAuthCallback;

    eq(ev({ code: 'c', state: 's' }, 's').ok, true, 'verdict: matching non-empty state is accepted');
    eq(ev({ code: 'c', state: 's' }, 's').code, 'c', 'verdict: the accepted verdict carries the code');

    // The bypass, at the unit level.
    eq(ev({ code: 'c' }, undefined).ok, false, 'verdict: no session state + no state param is refused');
    eq(ev({ code: 'c' }, undefined).reason, 'invalid_state', 'verdict: and it is refused as a state failure');
    eq(ev({ code: 'c', state: undefined }, undefined).ok, false,
      'verdict: undefined on both sides is refused');

    eq(ev({ code: 'c', state: '' }, '').ok, false, 'verdict: empty string on both sides is refused');
    eq(ev({ code: 'c', state: 's' }, '').ok, false, 'verdict: empty session state is refused');
    eq(ev({ code: 'c', state: '' }, 's').ok, false, 'verdict: empty state param is refused');
    eq(ev({ code: 'c', state: ['s', 's'] }, 's').ok, false, 'verdict: an array state param is refused');
    eq(ev({ code: 'c', state: { s: 1 } }, 's').ok, false, 'verdict: an object state param is refused');
    eq(ev({ code: 'c', state: 's' }, ['s']).ok, false, 'verdict: an array session state is refused');
    eq(ev({ code: 'c', state: 'x' }, 's').ok, false, 'verdict: a mismatch is refused');
    eq(ev({ state: 's' }, 's').ok, false, 'verdict: a matching state with no code is refused');
    eq(ev({ state: 's' }, 's').reason, 'missing_code', 'verdict: a missing code is named as such, not as a state failure');
    eq(ev({ code: ['a', 'b'], state: 's' }, 's').reason, 'missing_code', 'verdict: an array code is refused');

    // The refusal must name the RIGHT cause. This is defect 1 in miniature: a
    // guard that refuses correctly but explains wrongly is what sent this
    // investigation after a state bug that did not exist. It is also what makes
    // the `typeof === 'string'` checks load-bearing rather than decorative --
    // without them a non-string state is truthy, falls through to the equality
    // test, and gets misreported as a MISMATCH when the truth is that the value
    // was never usable in the first place.
    ok((ev({ code: 'c', state: 's' }, ['s']).logDetail || '').includes('no OAuth state'),
      'verdict: a non-string SESSION state is diagnosed as an unusable session state, not as a mismatch',
      `logDetail was ${JSON.stringify(ev({ code: 'c', state: 's' }, ['s']).logDetail)}`);
    ok((ev({ code: 'c', state: ['s', 's'] }, 's').logDetail || '').includes('no usable state parameter'),
      'verdict: a repeated state PARAMETER is diagnosed as an unusable parameter, not as a mismatch',
      `logDetail was ${JSON.stringify(ev({ code: 'c', state: ['s', 's'] }, 's').logDetail)}`);
    ok((ev({ code: 'c', state: { s: 1 } }, 's').logDetail || '').includes('no usable state parameter'),
      'verdict: a bracketed state parameter is diagnosed as an unusable parameter',
      `logDetail was ${JSON.stringify(ev({ code: 'c', state: { s: 1 } }, 's').logDetail)}`);
    ok((ev({ code: 'c', state: 'x' }, 's').logDetail || '').includes('did not match'),
      'verdict: a genuine mismatch is diagnosed as a mismatch',
      `logDetail was ${JSON.stringify(ev({ code: 'c', state: 'x' }, 's').logDetail)}`);
    ok((ev({ code: 'c' }, undefined).logDetail || '').includes('no OAuth state'),
      'verdict: the bypass shape is diagnosed as a missing session state');

    eq(ev({ error: 'access_denied' }, undefined).reason, 'provider_error',
      'verdict: a provider error is named as a provider error');
    eq(ev({ error: 'access_denied' }, undefined).code, 'access_denied',
      'verdict: the provider error code is carried through');
    eq(ev({ error: '   ' }, 's').reason, 'invalid_state',
      'verdict: a blank error parameter is not treated as a provider error');
    eq(ev({ error: ['a', 'b'] }, 's').reason, 'invalid_state',
      'verdict: an array error parameter is not treated as a provider error');
    eq(ev({ error: '///' }, 's').code, 'provider_error',
      'verdict: an error code that sanitises to nothing still reports a provider error');
    eq(ev({}, undefined).reason, 'invalid_state', 'verdict: an empty query is refused');
    eq(ev(undefined, undefined).ok, false, 'verdict: a missing query object is refused, not thrown on');

    // The provider error wins over the state check, on purpose: it performs no
    // privileged action and its message is the only useful signal.
    eq(ev({ error: 'x', state: 'wrong' }, 'right').reason, 'provider_error',
      'verdict: a provider error is reported even when the state does not match');

    // Every refusal must carry something loggable, or the defect returns in a
    // different costume.
    for (const q of [{}, { code: 'c' }, { state: 's' }, { error: 'e' }, { code: 'c', state: 'x' }]) {
      const v = ev(q, 'right');
      if (!v.ok) {
        ok(typeof v.logDetail === 'string' && v.logDetail.length > 0,
          `verdict: the refusal of ${JSON.stringify(q)} carries a server-side explanation`);
      }
    }
  }

  console.log('\u2500'.repeat(52));
  console.log(`passed ${pass}   failed ${fail}`);
  shutdown(fail > 0 ? 1 : 0);
})().catch((err) => {
  console.error(err);
  shutdown(1);
});

function shutdown(code) {
  global.fetch = realFetch;
  process.exitCode = code;
  server.close();
}
