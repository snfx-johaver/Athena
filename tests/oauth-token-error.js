// Guard for the token-exchange failure detail: lib/oauthTokenError.js, the
// marker social/providers/linkedinProvider.js attaches, the router's catch
// block, and the sentence the admin page finally renders.
//
// --- WHAT WENT WRONG, AND WHY IT TOOK SO LONG TO FIND ---
// Linking LinkedIn failed with "the token exchange with LinkedIn failed -- see
// the server log". That message is honest, and it is the reason the actual cause
// -- an empty client secret, which LinkedIn names precisely as
// `invalid_client` -- was found by reading a log over SSH instead of by reading
// the panel that holds the field. The provider had already said exactly what was
// wrong. We threw it away at the catch block and told the operator to go and
// look it up.
//
// --- WHY THE OBVIOUS FIX WAS REJECTED ---
// Forwarding the provider's `error_description` would have shipped
// attacker-influenceable bytes onto an authenticated admin page, leaving
// `textContent` as the only thing between a third party and the DOM. Instead the
// error CODE is a lookup key into a closed set (RFC 6749 s5.2, six values) and
// what reaches the page is a string we wrote. The property that buys is strong
// and testable: describeTokenError returns one of SEVEN possible values, ever.
// Section 2 asserts that by identity -- `=== TABLE[code]` -- not by regex, so
// the day someone "improves" it by appending the provider's text, this file goes
// red rather than shrugging.
//
// --- THE HAZARD BEING GUARDED IS US, NOT LINKEDIN ---
// A DNS failure, a proxy 502, an abort, and a TypeError in our own code all
// arrive at the same `catch (err)`. If any of them could be read as a provider
// verdict the page would name a cause that never happened, which is strictly
// worse than saying nothing: it sends the reader somewhere specific and wrong.
// Section 3 walks every precondition one at a time. Each was mutation-tested by
// deleting it and confirming this file goes red -- an assertion never seen to
// fail is a comment.
//
// Run: node tests/oauth-token-error.js

const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { describeTokenError, classifyTokenError, TOKEN_ERROR_DESCRIPTIONS } = require('../lib/oauthTokenError');
const socialRouter = require('../social/router');
const LinkedInProvider = require('../social/providers/linkedinProvider');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name,
    `expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`);
}

const CODES = Object.keys(TOKEN_ERROR_DESCRIPTIONS);

// The marker the provider attaches, rebuilt here so the classifier can be driven
// without a network. Section 4 proves this fixture is faithful by making the
// REAL provider construct one.
const rejection = (status, body) => Object.assign(new Error('LinkedIn token exchange failed'), {
  httpStatus: status,
  responseBody: body,
});

console.log('\nOAuth token-exchange error detail\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// 1. Anti-vacuous. Everything below is about a lookup table; a table that is
// empty, or a function that returns '' unconditionally, would satisfy most of
// the negative assertions by accident.
// ---------------------------------------------------------------------------
console.log('\n1. the table exists and is closed');
eq(CODES.length, 6, 'the table holds exactly the six RFC 6749 s5.2 codes');
ok(CODES.every((c) => /^[a-z_]+$/.test(c)), 'every key is a bare lower-snake code');
ok(Object.isFrozen(TOKEN_ERROR_DESCRIPTIONS), 'the table is frozen',
  'an unfrozen table can be edited at runtime by anything holding the module');
ok(describeTokenError(rejection(400, '{"error":"invalid_client"}')) !== '',
  'the positive control returns a description',
  'if this fails every negative assertion below is vacuous -- the function is ' +
  'refusing everything, not refusing the right things');

// ---------------------------------------------------------------------------
// 2. IDENTITY, not shape. The returned string must BE the table entry.
//
// This is the assertion that makes forwarding provider text impossible to add
// without noticing. `result.includes('invalid_client')` would still pass if the
// function appended the provider's own error_description; `result === TABLE[c]`
// cannot.
// ---------------------------------------------------------------------------
console.log('\n2. each code maps to the string we authored, by identity');
for (const code of CODES) {
  const out = describeTokenError(rejection(400, JSON.stringify({ error: code })));
  ok(out === TOKEN_ERROR_DESCRIPTIONS[code],
    `${code} returns the authored description, byte for byte`,
    `got ${JSON.stringify(out)}`);
}

// The real one. LinkedIn returns invalid_client for a missing or wrong secret,
// which is the case that motivated all of this.
{
  const REAL = '{"error":"invalid_client","error_description":"Client authentication failed"}';
  const out = describeTokenError(rejection(401, REAL));
  ok(out === TOKEN_ERROR_DESCRIPTIONS.invalid_client,
    'the real LinkedIn 401 body produces the credentials message');
  ok(/Client ID and Client Secret/.test(out) && /Save/.test(out),
    'and it names the fields on the panel rather than pointing at a log',
    `message was ${JSON.stringify(out)}`);
  ok(!/see the server log/i.test(out),
    'the message does not send the reader to the log it just replaced');
}

// ---------------------------------------------------------------------------
// 3. PRECONDITIONS. Each of these was deleted in turn and this section went
// red, so none is decorative.
//
// Driven through classifyTokenError -- the guards WITHOUT the catch-all -- and
// then through describeTokenError as well. That split is load-bearing and was
// learned the hard way: deleting the isPlainObject check originally left this
// file green, because a JSON `null` body then made Object.hasOwn throw and the
// wrapper turned the throw back into ''. Identical output, no failing test, and
// a guard that had quietly stopped being necessary for the reason it was
// written. A safety net that catches a missing guard also hides it.
// ---------------------------------------------------------------------------
console.log('\n3. everything that is not a provider verdict returns nothing');

// Both entry points must agree: the classifier because that is where the
// reasoning lives, the wrapper because that is what the router calls.
//
// A throw out of the classifier is reported as a FAILURE rather than allowed to
// abort the file. Removing a guard usually turns a clean '' into an exception,
// and "the suite exploded on line 1" names the wrong problem -- the useful
// output is which input stopped being handled.
function eqBoth(err, label) {
  let out;
  try { out = classifyTokenError(err); } catch (e) {
    ok(false, label, `classifyTokenError threw instead of returning '': ${e && e.message}`);
    eq(describeTokenError(err), '', `${label} (through the wrapper too)`);
    return;
  }
  eq(out, '', label);
  eq(describeTokenError(err), '', `${label} (through the wrapper too)`);
}

const NOT_A_VERDICT = [
  ['a plain Error (our own bug, a TypeError, an abort)', new Error('boom')],
  ['a network failure with no marker at all', Object.assign(new Error('fetch failed'), { cause: 'ENOTFOUND' })],
  ['null', null],
  ['a string that merely mentions a code', 'LinkedIn token exchange failed: {"error":"invalid_client"}'],
  ['undefined', undefined],
  ['a 500 -- a provider outage carries no verdict about our credentials', rejection(500, '{"error":"invalid_client"}')],
  ['a 502 from a proxy in front of the provider', rejection(502, '{"error":"invalid_client"}')],
  ['a 200 that somehow reached the catch block', rejection(200, '{"error":"invalid_client"}')],
  ['a 399, just below the 4xx band', rejection(399, '{"error":"invalid_client"}')],
  ['a 500, just above it', rejection(500, '{"error":"invalid_client"}')],
  ['a non-integer status', rejection(400.5, '{"error":"invalid_client"}')],
  ['a status as a STRING, which would pass a loose comparison', rejection('400', '{"error":"invalid_client"}')],
  ['a body that is not JSON at all (an HTML error page)', rejection(400, '<html>Bad Request</html>')],
  ['an empty body', rejection(400, '')],
  ['a body that is JSON but not an object', rejection(400, '"invalid_client"')],
  ['a body that is a JSON array', rejection(400, '["invalid_client"]')],
  ['a body that is JSON null', rejection(400, 'null')],
  ['a body with no error field', rejection(400, '{"message":"invalid_client"}')],
  ['a body whose error is a NUMBER', rejection(400, '{"error":190}')],
  ['a body whose error is an OBJECT -- the Facebook/Graph shape', rejection(400, '{"error":{"message":"bad","code":190}}')],
  ['a code outside s5.2', rejection(400, '{"error":"invalid_client_secret"}')],
  ['a code that is a near-miss on a real one', rejection(400, '{"error":"INVALID_CLIENT"}')],
  ['an empty code', rejection(400, '{"error":""}')],
];
for (const [label, err] of NOT_A_VERDICT) {
  eqBoth(err, label);
}

// The own-property half. `'toString' in {}` is true, so a lookup written with
// `in` -- or a bare `TABLE[code]` truthiness test against an object literal --
// would walk into Object.prototype and return a FUNCTION.
console.log('\n3b. prototype keys are not codes');
for (const key of ['toString', 'constructor', 'hasOwnProperty', 'valueOf', '__proto__', 'isPrototypeOf']) {
  eqBoth(rejection(400, JSON.stringify({ error: key })), `{"error":"${key}"} is not a description`);
}
// And the body itself cannot smuggle an own `error` through the prototype.
eqBoth(rejection(400, '{"__proto__":{"error":"invalid_client"}}'),
  'an error inherited via __proto__ in the body is not an own property');

// The two guards below are only distinguishable from their loose equivalents by
// inputs that are easy to miss, so they are given explicitly rather than assumed
// to be covered by the cases above.
//
// (a) A one-element ARRAY coerces to its element when used as a property key:
// String(['invalid_client']) === 'invalid_client'. So the closed-set lookup ALONE
// does not reject a non-string error -- `typeof body.error !== 'string'` is what
// stops an array being laundered into a match, and this is the input that proves
// it rather than assuming the lookup covers it.
eqBoth(rejection(400, '{"error":["invalid_client"]}'),
  'a single-element array does not coerce into a matching code');

// (b) Object.hasOwn versus `in` on the BODY only differs under prototype
// pollution, which no JSON body can cause by itself -- so simulate the polluted
// process directly. Without hasOwn this returns a description for a body that
// never mentioned an error at all.
{
  const before = Object.prototype.error;
  const had = Object.hasOwn(Object.prototype, 'error');
  try {
    Object.prototype.error = 'invalid_client';
    eqBoth(rejection(400, '{}'),
      'a polluted Object.prototype.error is not read as the body saying it');
    eq(describeTokenError(rejection(400, '{"error":"invalid_client"}')), TOKEN_ERROR_DESCRIPTIONS.invalid_client,
      'while a real own error still resolves, so the guard is not just refusing everything');
  } finally {
    if (had) Object.prototype.error = before; else delete Object.prototype.error;
  }
}

// Cannot throw: the only caller is inside a catch block, so an exception here
// would replace a redirect with a 500 on a top-level browser navigation.
{
  const throwing = {};
  Object.defineProperty(throwing, 'httpStatus', { get() { throw new Error('hostile getter'); } });
  let threw = false;
  let out = null;
  try { out = describeTokenError(throwing); } catch { threw = true; }
  ok(!threw, 'an error object whose properties throw does not propagate out',
    'this function runs inside the callback catch -- throwing here turns the ' +
    'failure redirect into a 500');
  eq(out, '', 'and it degrades to no detail');
}

// ---------------------------------------------------------------------------
// 4. NOTHING THE PROVIDER WROTE REACHES THE OUTPUT.
// ---------------------------------------------------------------------------
console.log('\n4. no provider byte survives into the description');
{
  const HOSTILE = '<img src=x onerror=alert(1)>PROVIDER_MARKER_9f3a';
  const out = describeTokenError(rejection(400, JSON.stringify({
    error: 'invalid_client',
    error_description: HOSTILE,
    error_uri: HOSTILE,
    hint: HOSTILE,
  })));
  ok(out === TOKEN_ERROR_DESCRIPTIONS.invalid_client,
    'a matched code with a hostile description still returns only the authored string');
  ok(!out.includes('PROVIDER_MARKER_9f3a') && !out.includes('<img'),
    'error_description is never forwarded, not even escaped',
    `output was ${JSON.stringify(out)}`);
  ok(Object.values(TOKEN_ERROR_DESCRIPTIONS).includes(out),
    'the output is one of the six table values and nothing else');
}

// The authored strings have to survive the server's own sanitiser untouched,
// otherwise the sentence that reaches the page is not the sentence written here.
console.log('\n4b. the authored strings survive the transport unchanged');
for (const code of CODES) {
  const s = TOKEN_ERROR_DESCRIPTIONS[code];
  ok(s.length <= socialRouter.OAUTH_DETAIL_MAX,
    `${code} fits inside the ${socialRouter.OAUTH_DETAIL_MAX}-character bound`,
    `it is ${s.length} characters, so the page would show it truncated mid-sentence`);
  ok(!/[\u0000-\u001F\u007F]/.test(s) && !/\s\s/.test(s) && s === s.trim(),
    `${code} carries no control characters or doubled whitespace`,
    'the sanitiser would rewrite it in transit and the rendered text would differ ' +
    'from the string in the table');
}

// ---------------------------------------------------------------------------
// 5. THE PROVIDER'S MARKER (section 5 runs inside the async block below, since
// exchangeCode is a promise). Section 3's fixtures are hand-built; that section
// proves the shipped provider builds the same thing, so they are not fiction.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 6. THROUGH THE REAL ROUTE, over real HTTP. The fetch stub is installed here
// because section 5 uses it too.
// ---------------------------------------------------------------------------
let fetchScript = null;
const outerFetch = global.fetch;
global.fetch = async () => {
  if (typeof fetchScript === 'function') return fetchScript();
  throw new Error('network disabled in tests');
};

let currentSession = null;
const app = express();
app.use((req, res, next) => { req.session = currentSession; next(); });
app.use('/social', socialRouter.router);
const server = app.listen(0);

function callback(query) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: '127.0.0.1', port: server.address().port, path: `/social/api/oauth/linkedin/callback${query}`, method: 'GET', agent: false },
      (response) => {
        response.resume();
        response.on('end', () => {
          const location = response.headers.location || null;
          let url = null;
          try { url = location ? new URL(location, 'http://placeholder.invalid') : null; } catch { url = null; }
          resolve({ status: response.statusCode, location, param: (k) => (url ? url.searchParams.get(k) : null) });
        });
      });
    r.on('error', reject);
    r.end();
  });
}

const STATE = 'state-for-the-exchange-tests';
const startFlow = () => {
  currentSession = { authenticated: true, oauthState: { provider: 'linkedin', value: STATE } };
};

(async () => {
  await new Promise((r) => server.once('listening', r));

  // -------------------------------------------------------------------------
  // 5. THE PROVIDER'S MARKER. Section 3's fixtures are hand-built; this proves
  // the shipped provider builds the same thing, so they are not fiction.
  // -------------------------------------------------------------------------
  console.log('\n5. the shipped provider attaches the marker');
  {
    const provider = new LinkedInProvider({ clientId: 'x', clientSecret: '', redirectUri: 'https://e/cb' });
    const BODY = '{"error":"invalid_client","error_description":"Client authentication failed"}';

    fetchScript = () => ({ ok: false, status: 401, text: async () => BODY });
    let caught = null;
    try { await provider.exchangeCode('code'); } catch (e) { caught = e; }
    fetchScript = null;

    ok(caught instanceof Error, 'a failed exchange still throws an Error');
    eq(caught && caught.httpStatus, 401, 'the HTTP status is attached as a number');
    eq(caught && caught.responseBody, BODY, 'the raw body is attached verbatim');
    ok(caught && caught.message.includes(BODY),
      'and the log message is unchanged, so the log still carries everything',
      'the point of this change is to ADD a channel, not to move one');
    ok(describeTokenError(caught) === TOKEN_ERROR_DESCRIPTIONS.invalid_client,
      'the classifier accepts what the real provider actually threw',
      'this is the join between the two halves -- if it fails, section 3 is testing ' +
      'a shape nothing produces');
  }

  console.log('\n6. the callback route redirects with the detail');

  // 400 with a real body: the detail is present and is our string.
  startFlow();
  fetchScript = () => ({ ok: false, status: 401, text: async () => '{"error":"invalid_client","error_description":"Client authentication failed"}' });
  let res = await callback(`?code=abc&state=${STATE}`);
  eq(res.status, 302, 'a failed exchange is still a redirect, never a JSON body');
  eq(res.param('oauth_error'), 'linkedin_failed', 'the error code is unchanged');
  eq(res.param('oauth_detail'), TOKEN_ERROR_DESCRIPTIONS.invalid_client,
    'and oauth_detail carries the authored description intact through URLSearchParams');
  const LIVE_DETAIL = res.param('oauth_detail');

  // Everything that is not a provider verdict must produce the SAME url as
  // before this change: no oauth_detail parameter at all.
  const degrades = [
    ['a 500 from the provider', () => ({ ok: false, status: 500, text: async () => '{"error":"invalid_client"}' })],
    ['a network failure', () => { throw new Error('ENOTFOUND www.linkedin.com'); }],
    ['an unknown error code', () => ({ ok: false, status: 400, text: async () => '{"error":"something_else"}' })],
    ['an HTML error page', () => ({ ok: false, status: 400, text: async () => '<html>nope</html>' })],
  ];
  for (const [label, script] of degrades) {
    startFlow();
    fetchScript = script;
    const r = await callback(`?code=abc&state=${STATE}`);
    eq(r.param('oauth_error'), 'linkedin_failed', `${label}: still reports the exchange failed`);
    eq(r.param('oauth_detail'), null,
      `${label}: adds NO detail, so the outcome is exactly what it was before`);
  }

  // A hostile description cannot reach the URL even when the code matches.
  startFlow();
  fetchScript = () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: 'invalid_grant', error_description: '"><script>alert(1)</script>' }) });
  res = await callback(`?code=abc&state=${STATE}`);
  eq(res.param('oauth_detail'), TOKEN_ERROR_DESCRIPTIONS.invalid_grant,
    'a hostile error_description alongside a valid code changes nothing');
  ok(!String(res.location).includes('script'),
    'and no part of it appears in the Location header',
    `location was ${JSON.stringify(res.location)}`);

  server.close();
  global.fetch = outerFetch;

  // -------------------------------------------------------------------------
  // 7. THE OTHER END OF THE SAME ROUND TRIP: what the operator reads.
  //
  // The server producing a good string is worth nothing if the page renders it
  // beside "see the server log" or drops it. This drives the SHIPPED
  // showOAuthResult with the query string section 6 actually produced.
  // -------------------------------------------------------------------------
  console.log('\n7. the admin page renders it as the explanation');

  const ADMIN_JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
  const hit = /^  \(function showOAuthResult\(\)[^]*?^  \}\)\(\);$/m.exec(ADMIN_JS);
  ok(hit !== null, 'showOAuthResult was lifted out of admin.js',
    'renamed or reindented -- every assertion in this section would be vacuous');
  const SHOW_SRC = hit ? hit[0] : '';

  const render = (search) => {
    let htmlAssigned = false;
    const el = { className: '', _text: '' };
    Object.defineProperty(el, 'textContent', {
      get() { return el._text; }, set(v) { el._text = String(v); },
    });
    Object.defineProperty(el, 'innerHTML', {
      get() { return ''; }, set() { htmlAssigned = true; },
    });
    const sandbox = {
      console, URLSearchParams,
      document: { getElementById: (id) => (id === 'db-li-link-status' ? el : null) },
      window: { location: { search, pathname: '/admin/', hash: '' }, history: { replaceState() {} } },
    };
    vm.createContext(sandbox);
    vm.runInContext(SHOW_SRC, sandbox);
    return { text: el._text, className: el.className, htmlAssigned };
  };

  {
    const r = render('?oauth_error=linkedin_failed&provider=linkedin&oauth_detail=' +
      encodeURIComponent(LIVE_DETAIL));
    ok(r.text.includes('Client ID and Client Secret'),
      'the named cause is on the page',
      `page read ${JSON.stringify(r.text)}`);
    ok(!/see the server log/i.test(r.text),
      'and the pointer to the server log is GONE once a cause is named',
      'an explanation followed by "see the server log" reads as an incomplete ' +
      'message and sends the reader to a machine to re-read what is on screen');
    eq(r.className, 'status-msg error', 'it is still marked as a failure');
    ok(!r.htmlAssigned, 'nothing is written as markup');
  }
  {
    // The degraded path must keep the old advice, or a failure with no detail
    // becomes a dead end.
    const r = render('?oauth_error=linkedin_failed&provider=linkedin');
    ok(/see the server log/i.test(r.text),
      'with no detail, the log hint is still offered',
      `page read ${JSON.stringify(r.text)}`);
    ok(/token exchange with LinkedIn failed/.test(r.text),
      'and the failure is still named');
  }
  {
    // Regression for the object-literal lookup this change replaced with Maps.
    //
    // Only the REASONS lookup is genuinely reachable with an arbitrary key: the
    // STATUS_EL and LABEL lookups are keyed on `provider`, and a provider that
    // is not linkedin/instagram fails to resolve a status element and returns
    // early. Those two were converted for uniformity, not because they were
    // exploitable -- worth stating rather than implying a fix that was not
    // needed. The error CODE, by contrast, is rendered on the unknown branch.
    const r = render('?oauth_error=toString&provider=linkedin');
    ok(r.text !== '',
      'the unknown-code branch actually rendered',
      'an early return here would make the next two assertions vacuous');
    ok(!/function|native code|\[object/i.test(r.text),
      'a prototype key as an error code does not render a JavaScript function',
      `page read ${JSON.stringify(r.text)} -- REASONS['toString'] on an object ` +
      'literal returns Object.prototype.toString and stringifies into the page');
    ok(r.text.includes('toString'),
      'it is reported as the unknown code it is');
  }

  console.log(`\n${'\u2500'.repeat(52)}\n  ${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
})();
