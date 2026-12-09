// ---------------------------------------------------------------------------
// The "Link" buttons must save the credentials sitting next to them BEFORE
// starting the OAuth flow.
//
// The bug this pins: db-li-link-btn fetched /social/api/oauth/linkedin and
// redirected, without ever saving the Client ID / Secret / Redirect URI typed
// into the fields directly above it. The browser showed the new client id while
// the server built the authorization URL from the previously saved one, so the
// flow failed with an error from LinkedIn that pointed at nothing visible on
// screen. It only ever succeeded if the author happened to press "Save Database
// Settings" first.
//
// The handler already carried the string "save credentials first" as a
// fallback, so the failure mode had been ANTICIPATED and then handled after the
// fact instead of prevented. That is the tell this suite exists to catch.
//
// Second property, equally important: Link must save ONLY its own provider's
// section. PUT /social/api/admin/settings merges per section and skips sections
// the body omits, so sending the whole form would persist half-edited Postgres
// and Redis fields as a side effect of clicking "Link" -- silent damage of
// exactly the kind this fix is meant to remove.
//
// Section 7 covers the RETURN leg of the same round trip: showOAuthResult
// renders what the provider sent back. Both oauth_detail and oauth_error are
// provider-supplied and therefore attacker-influenceable, and until this suite
// existed no test referenced that function at all -- its textContent guarantee
// was held up by a comment and by review alone.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'social/router.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, name, detail) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}${detail ? ' -- ' + detail : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

console.log('\nsocial Link flow: saving, redirecting and rendering the result\n' + '\u2500'.repeat(52));

function lift(src, re, label) {
  const hit = re.exec(src);
  ok(hit !== null, `${label} was lifted out of admin.js`,
    'renamed or reindented -- every assertion below would be vacuous');
  return hit ? hit[0] : null;
}

const LINK_SRC = lift(ADMIN_JS,
  /^  async function linkSocialAccount\(provider, opts\)[^]*?^  \}$/m, 'linkSocialAccount');
const HEADERS_SRC = lift(ADMIN_JS, /^  function headers\(\)[^]*?^  \}$/m, 'headers');
const REPORT_BEGIN = ADMIN_JS.indexOf('  const socialReportState = {');
const REPORT_END = ADMIN_JS.indexOf('  // ---- DATABASE & SERVICES PANEL ----', REPORT_BEGIN);
ok(REPORT_BEGIN > 0 && REPORT_END > REPORT_BEGIN, 'the real unified settings controller is available');

// A DOM only as large as the handler touches. Field values are supplied by the
// test so "what the browser shows" is explicit.
function sandboxFor(fields, opts) {
  const options = opts || {};
  const calls = [];
  const status = { textContent: '', className: '' };
  const els = {
    'db-li-link-status': status,
    'db-li-client-id': { value: fields.clientId },
    'db-li-client-secret': { value: fields.clientSecret },
    'db-li-redirect-uri': { value: fields.redirectUri },
    'db-li-profile-access': { value: fields.profileAccess || 'openid' },
    'db-li-analytics': { checked: fields.analyticsEnabled === true },
  };
  const sandbox = {
    calls, status, console, JSON,
    csrfToken: 'test-csrf-token',
    initAdminHelp() {},
    compactAdminHelp() {},
    initAdminActions() {},
    checkDbStatus() {},
    document: { getElementById: id => {
      const el = els[id] ||= { value: '', checked: false, textContent: '', className: '' };
      el.addEventListener ||= () => {};
      return el;
    } },
    fetch: (url, init) => {
      calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null });
      if (/\/admin\/settings$/.test(url)) {
        if (options.saveFails || options.reportSaveFails) {
          return Promise.resolve({ ok: false, json: async () => ({ error: 'disk full' }) });
        }
        const body = JSON.parse(init.body);
        return Promise.resolve({ ok: true, json: async () => ({ success: true,
          linkedin: { ...body.linkedin, clientSecret: '••••••••' } }) });
      }
      if (options.noUrl) return Promise.resolve({ ok: true, json: async () => ({ error: 'not configured' }) });
      return Promise.resolve({ ok: true, json: async () => ({ url: 'https://linkedin.test/auth?x=1' }) });
    },
    window: {},
  };
  sandbox.window = sandbox;
  sandbox.location = { href: '' };
  sandbox.window.location = sandbox.location;
  vm.createContext(sandbox);
  vm.runInContext([ADMIN_JS.slice(REPORT_BEGIN, REPORT_END), HEADERS_SRC, LINK_SRC].join('\n'), sandbox);
  sandbox.socialReportState = vm.runInContext('socialReportState', sandbox);
  sandbox.socialReportState.linkedin.loaded = true;
  return sandbox;
}

const LI = {
  label: 'LinkedIn',
  statusId: 'db-li-link-status',
  clientIdId: 'db-li-client-id',
  clientSecretId: 'db-li-client-secret',
  redirectUriId: 'db-li-redirect-uri',
};

const READY = LINK_SRC && HEADERS_SRC;

(async () => {
  if (READY) {
    // -----------------------------------------------------------------------
    // 1. The defect itself: the credentials on screen must reach the server
    // before the authorization URL is requested.
    // -----------------------------------------------------------------------
    {
      const s = sandboxFor({ clientId: 'new-id', clientSecret: 'new-secret', redirectUri: 'https://snfx.nl/cb' });
      await s.linkSocialAccount('linkedin', LI);

      eq(s.calls.length, 2, 'two requests are made: save, then start');
      ok(/\/admin\/settings$/.test(s.calls[0].url),
        'the FIRST request saves the settings',
        'if the OAuth start goes first, the server builds the URL from stale credentials');
      eq(s.calls[0].init.method, 'PUT', 'the save is a PUT');
      ok(/\/oauth\/linkedin$/.test(s.calls[1].url),
        'the SECOND request starts the OAuth flow');
      eq(s.location.href, 'https://linkedin.test/auth?x=1',
        'the browser is then sent to the provider');
    }
    {
      const fields = { clientId: 'new-id', clientSecret: 'new-secret', redirectUri: '',
        profileAccess: 'basic', analyticsEnabled: true };
      const s = sandboxFor(fields);
      s.socialReportState.linkedin.dirty = true;
      await s.linkSocialAccount('linkedin', LI);
      eq(s.calls.length, 2, 'edited credentials and analytics permission share one save before OAuth');
      eq(s.calls[0].url, '/social/api/admin/settings', 'the unified save precedes OAuth scope selection');
      eq(s.calls[0].body.linkedin.profileAccess, 'basic', 'the Community Management profile mode is saved');
      eq(s.calls[0].body.linkedin.analyticsEnabled, true, 'the analytics preference travels with the credentials');
      const failed = sandboxFor(fields, { reportSaveFails: true });
      failed.socialReportState.linkedin.dirty = true;
      await failed.linkSocialAccount('linkedin', LI);
      eq(failed.calls.length, 1, 'failed unified save stops OAuth');
      eq(failed.location.href, '', 'failed permission save never redirects');
      ok(failed.status.textContent.includes('Connection was not started'), 'permission save failure is visible');
      const unreadable = sandboxFor(fields);
      unreadable.socialReportState.linkedin.loaded = false;
      await unreadable.linkSocialAccount('linkedin', LI);
      eq(unreadable.calls.length, 0, 'unreadable permissions cannot silently select an OAuth scope');
    }

    // -----------------------------------------------------------------------
    // 2. It sends what the author typed, and ONLY this provider's section.
    // -----------------------------------------------------------------------
    {
      const s = sandboxFor({ clientId: 'typed-id', clientSecret: 'typed-secret', redirectUri: 'https://snfx.nl/cb' });
      await s.linkSocialAccount('linkedin', LI);
      const body = s.calls[0].body;

      eq(body.linkedin.clientId, 'typed-id',
        'the client id the browser is showing is the one saved');
      eq(body.linkedin.clientSecret, 'typed-secret',
        'the secret the browser is showing is the one saved');
      eq(body.linkedin.redirectUri, 'https://snfx.nl/cb',
        'the redirect URI is saved too');
      eq(Object.keys(body).length, 1,
        'exactly one settings section is sent');
      eq(body.postgres, undefined,
        'Postgres settings are NOT written as a side effect of linking');
      eq(body.redis, undefined,
        'Redis settings are NOT written as a side effect of linking');

      // The server side of that promise: the PUT must skip absent sections.
      ok(/if \(update\.postgres\) \{/.test(ROUTER_JS),
        'the settings PUT only touches postgres when the body contains it',
        'a replace-style handler would blank Postgres the moment Link sends only linkedin');
      ok(/if \(update\.redis\) \{/.test(ROUTER_JS),
        'the settings PUT only touches redis when the body contains it');
      ok(/current\.linkedin = \{ \.\.\.current\.linkedin, \.\.\.update\.linkedin \}/.test(ROUTER_JS),
        'and the provider section is merged rather than replaced');
    }

    // -----------------------------------------------------------------------
    // 3. An incomplete form is refused BEFORE anything is written. Saving empty
    // credentials would destroy the working ones already stored.
    // -----------------------------------------------------------------------
    for (const missing of [
      { clientId: '', clientSecret: 's', redirectUri: '' },
      { clientId: 'i', clientSecret: '', redirectUri: '' },
      { clientId: '', clientSecret: '', redirectUri: '' },
    ]) {
      const s = sandboxFor(missing);
      await s.linkSocialAccount('linkedin', LI);
      eq(s.calls.length, 0,
        `an incomplete form (id=${JSON.stringify(missing.clientId)}, secret=${JSON.stringify(missing.clientSecret)}) writes nothing`);
      ok(s.status.className.includes('error'),
        'and the refusal is shown as an error');
      ok(/Client ID and Client Secret/.test(s.status.textContent),
        'and it names the fields that are missing',
        `status read ${JSON.stringify(s.status.textContent)}`);
      eq(s.location.href, '',
        'and the browser is not redirected');
    }

    // -----------------------------------------------------------------------
    // 4. If the save fails, the flow STOPS. Continuing would redirect using the
    // old credentials and produce the original confusing failure.
    // -----------------------------------------------------------------------
    {
      const s = sandboxFor({ clientId: 'i', clientSecret: 's', redirectUri: '' }, { saveFails: true });
      await s.linkSocialAccount('linkedin', LI);
      eq(s.calls.length, 1, 'a failed save does not go on to start the OAuth flow');
      eq(s.location.href, '', 'and does not redirect');
      ok(s.status.textContent.includes('disk full'),
        'the server\'s reason for refusing the save is surfaced',
        `status read ${JSON.stringify(s.status.textContent)}`);
    }

    // -----------------------------------------------------------------------
    // 5. Credentials saved but the server still cannot build a URL.
    // -----------------------------------------------------------------------
    {
      const s = sandboxFor({ clientId: 'i', clientSecret: 's', redirectUri: '' }, { noUrl: true });
      await s.linkSocialAccount('linkedin', LI);
      eq(s.calls.length, 2, 'the save still happened');
      eq(s.location.href, '', 'but no redirect occurs without a URL');
      ok(s.status.className.includes('error'), 'and the failure is visible');
      ok(!/save credentials first/i.test(s.status.textContent),
        'the message no longer tells the author to do the thing the button just did',
        `status read ${JSON.stringify(s.status.textContent)} -- that advice was the tell that ` +
        'the button was known not to save');
    }

    // -----------------------------------------------------------------------
    // 6. Both buttons use the shared handler, so neither can drift.
    // -----------------------------------------------------------------------
    ok(/db-li-link-btn'\)\.addEventListener\('click', \(\) =>\s*\n\s*linkSocialAccount\('linkedin'/.test(ADMIN_JS),
      'the LinkedIn button is wired to the saving handler');
    ok(/db-ig-link-btn'\)\.addEventListener\('click', \(\) =>\s*\n\s*linkSocialAccount\('instagram'/.test(ADMIN_JS),
      'the Instagram button is wired to the same saving handler',
      'fixing one provider and leaving the other is the same trap with a different name');
    ok(!/const res = await fetch\('\/social\/api\/oauth\/linkedin', \{ headers: headers\(\) \}\);\s*\n\s*const data/.test(ADMIN_JS),
      'the old redirect-without-saving handler is gone, not merely bypassed');

    // -----------------------------------------------------------------------
    // 7. The other half of the same round trip: rendering what the provider
    // sent back.
    //
    // showOAuthResult writes `oauth_detail` and `oauth_error` into the page.
    // Both are text the OAuth PROVIDER supplied, so both are
    // attacker-influenceable. Until now NO test referenced this function at
    // all -- the textContent guarantee was held up by a comment and by review.
    // A later edit to bold a provider name with innerHTML would have gone
    // green.
    //
    // Defence in depth does hold: the server sanitises too, and that is pinned
    // by mutations elsewhere. So this is regression prevention, not an open
    // hole -- but it is the most security-relevant line on the client.
    // -----------------------------------------------------------------------
    const SHOW_SRC = lift(ADMIN_JS,
      /^  \(function showOAuthResult\(\)[^]*?^  \}\)\(\);$/m, 'showOAuthResult');

    // Source level: textContent is a guarantee the DOM enforces; escaping via
    // a template is a convention someone can forget. Assert the guarantee.
    ok(SHOW_SRC && !/\.innerHTML\s*=/.test(SHOW_SRC),
      'showOAuthResult never assigns innerHTML',
      'provider-supplied text must reach the DOM as text, not as markup');
    ok(SHOW_SRC && /statusEl\.textContent\s*=/.test(SHOW_SRC),
      'showOAuthResult writes the outcome with textContent');

    // Behavioural: run it with a hostile payload and see where the payload
    // lands. A source assertion alone would not notice a helper that built
    // markup somewhere else.
    const render = (search) => {
      let htmlAssigned = false;
      const el = { className: '', _text: '', _html: '' };
      Object.defineProperty(el, 'textContent', {
        get() { return el._text; }, set(v) { el._text = String(v); },
      });
      Object.defineProperty(el, 'innerHTML', {
        get() { return el._html; }, set(v) { htmlAssigned = true; el._html = String(v); },
      });
      let replaced = null;
      const sandbox = {
        console, URLSearchParams,
        document: {
          getElementById: (id) =>
            (id === 'db-li-link-status' || id === 'db-ig-link-status') ? el : null,
        },
      };
      sandbox.window = {
        location: { search, pathname: '/admin/', hash: '' },
        history: { replaceState: (...a) => { replaced = a; } },
      };
      vm.createContext(sandbox);
      vm.runInContext(SHOW_SRC, sandbox);
      return { el, htmlAssigned: () => htmlAssigned, replaced: () => replaced };
    };

    const XSS = '<img src=x onerror=alert(1)>';
    {
      const r = render('?oauth_error=linkedin_failed&provider=linkedin&oauth_detail=' +
        encodeURIComponent(XSS));
      ok(!r.htmlAssigned(),
        'a hostile oauth_detail never reaches innerHTML',
        'the payload was written as markup rather than text');
      ok(r.el.textContent.includes(XSS),
        'the hostile oauth_detail is present verbatim as TEXT',
        `textContent was ${JSON.stringify(r.el.textContent)} -- if the payload is absent ` +
        'entirely this assertion is not proving textContent, it is proving nothing');
      ok(r.el.className === 'status-msg error', 'and the element is marked as an error');
    }

    // A provider-supplied error CODE is also interpolated, on the unknown
    // branch. Same source, same rule.
    {
      const r = render('?oauth_error=' + encodeURIComponent(XSS) + '&provider=linkedin');
      ok(!r.htmlAssigned(), 'an unknown oauth_error code never reaches innerHTML');
      ok(r.el.textContent.includes(XSS.slice(0, 64)),
        'the unknown error code is rendered as text');
    }

    // The bounds are re-applied client-side so they hold whatever reaches the
    // page. Long input, so truncation is observable.
    {
      const r = render('?oauth_error=missing_code&provider=linkedin&oauth_detail=' + 'A'.repeat(500));
      ok(!r.el.textContent.includes('A'.repeat(201)),
        'oauth_detail is bounded at 200 characters on the client too',
        `rendered ${r.el.textContent.length} characters`);
    }

    // The success branch, and the query-string cleanup that stops a refresh
    // re-showing a stale outcome.
    {
      const r = render('?connected=linkedin');
      ok(!r.htmlAssigned(), 'the success branch does not use innerHTML either');
      ok(/LinkedIn/.test(r.el.textContent) && r.el.className === 'status-msg success',
        'a successful link is reported as success');
      ok(r.replaced() !== null,
        'the OAuth parameters are stripped from the URL afterwards',
        'without this, a refresh re-shows a stale outcome');
    }

    // Anti-vacuous: with no OAuth parameters it must do nothing at all, so the
    // assertions above are reacting to the input rather than to a function
    // that always writes something.
    {
      const r = render('');
      ok(r.el.textContent === '' && !r.htmlAssigned() && r.replaced() === null,
        'with no OAuth parameters nothing is rendered (negative control)');
    }
  }

  console.log(`\npassed ${passed}   failed ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})();
