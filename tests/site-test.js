/**
 * SNFX Online — Full Site Test Suite
 * Run: node tests/site-test.js
 * Requires server running on localhost:3000
 */

const BASE = 'http://localhost:3000';
let passed = 0, failed = 0;
let csrfToken = '';
let cookie = '';

function log(ok, msg) {
  if (ok) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.error(`  ✗ ${msg}`); }
}

async function request(method, path, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers['Cookie'] = cookie;
  if (csrfToken) headers['x-csrf-token'] = csrfToken;
  if (opts.headers) Object.assign(headers, opts.headers);
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return res;
}

async function json(method, path, body, opts) {
  const res = await request(method, path, body, opts);
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

// ---- TEST SECTIONS ----

async function testPublicEndpoints() {
  console.log('\n📡 Public Endpoints');

  // GET /api/content
  const { status, data } = await json('GET', '/api/content');
  log(status === 200, `GET /api/content → ${status}`);
  log(data && data.hero, 'Response has hero object');
  log(data && Array.isArray(data.sections), 'Response has sections array');
  log(data && data.sections.length >= 1, `Sections count: ${data?.sections?.length}`);

  // --- SECURITY: authOnly sections are private and must never be served anonymously ---
  log(data && data.authenticated === false, 'Anonymous content view is flagged unauthenticated');
  const leaked = (data?.sections || []).filter(s => s.authOnly);
  log(leaked.length === 0, `No authOnly sections leaked anonymously${leaked.length ? ` (leaked: ${leaked.map(s => s.id).join(', ')})` : ''}`);

  // Verify section structure
  if (data && data.sections.length > 0) {
    const s = data.sections[0];
    log('id' in s && 'label' in s && 'visible' in s && 'sortOrder' in s, 'Section has required fields (id, label, visible, sortOrder)');
    log('authOnly' in s, 'Section has authOnly field');
    log('template' in s, 'Section has template field');
  }

  // Sitemap must not advertise private sections either
  const sitemapRes = await request('GET', '/sitemap.xml');
  const sitemapXml = await sitemapRes.text();
  log(sitemapRes.status === 200, `GET /sitemap.xml → ${sitemapRes.status}`);
  const sitemapIds = [...sitemapXml.matchAll(/<loc>[^<]*#([^<]+)<\/loc>/g)].map(m => m[1]);
  const publicIds = new Set((data?.sections || []).filter(s => s.visible).map(s => s.id));
  log(sitemapIds.every(id => publicIds.has(id)), `Sitemap only lists publicly visible sections (${sitemapIds.join(', ') || 'none'})`);

  // Verify hero structure
  if (data && data.hero) {
    log('mainTitle' in data.hero && 'title' in data.hero && 'subtitle' in data.hero, 'Hero has mainTitle, title, subtitle');
  }

  // GET /api/posts
  const posts = await json('GET', '/api/posts');
  log(posts.status === 200, `GET /api/posts → ${posts.status}`);
  log(Array.isArray(posts.data), 'Posts is an array');

  // GET /api/settings/public (public subset)
  //
  // This probed `/api/settings` until the /api 404 guard was added. No such
  // route has ever existed -- only `/api/settings/public`, which is what every
  // real caller (app.js, admin.js, scene.js, index.html) fetches. The request
  // fell through to the SPA fallback, came back as 200 text/html, and this
  // assertion passed on the index.html shell for as long as it has existed.
  // The content-type and shape checks below exist so it cannot do that again.
  const settings = await json('GET', '/api/settings/public');
  log(settings.status === 200, `GET /api/settings/public → ${settings.status}`);
  log(
    settings.data && typeof settings.data === 'object' && !Array.isArray(settings.data),
    'Public settings is a JSON object, not the SPA shell'
  );

  // Static files
  const index = await request('GET', '/');
  log(index.status === 200, `GET / → ${index.status}`);

  const adminPage = await request('GET', '/admin/');
  log(adminPage.status === 200, `GET /admin/ → ${adminPage.status}`);
}

async function testAuthFlow() {
  console.log('\n🔒 Auth Flow');

  // CSRF token
  const csrf = await json('GET', '/api/csrf');
  log(csrf.status === 200 && csrf.data?.token, 'GET /api/csrf returns token');
  csrfToken = csrf.data?.token || '';

  // Check auth (should be unauthenticated)
  const check1 = await json('GET', '/api/auth/check');
  log(check1.status === 200 && !check1.data?.authenticated, 'Initially not authenticated');

  // Login with wrong creds
  const badLogin = await json('POST', '/api/login', { username: 'wrong', password: 'wrong' });
  log(badLogin.status === 401, `Bad login → ${badLogin.status}`);

  // Login with correct creds (uses env var credentials)
  const user = process.env.ADMIN_USER || 'homeadmin';
  const pass = process.env.ADMIN_PASS;
  if (!pass) {
    console.log('    ⚠ Set ADMIN_PASS env var to run authenticated tests');
    return false;
  }
  const login = await json('POST', '/api/login', { username: user, password: pass });
  if (login.status === 200) {
    log(true, `Login → ${login.status}`);

    // Check auth (should be authenticated)
    const check2 = await json('GET', '/api/auth/check');
    log(check2.status === 200 && check2.data?.authenticated, 'Authenticated after login');
  } else {
    log(false, `Login failed → ${login.status} (set ADMIN_USER/ADMIN_PASS env vars)`);
    console.log('    ⚠ Skipping authenticated tests');
    return false;
  }
  return true;
}

async function testAdminContent() {
  console.log('\n📝 Admin Content API');

  // GET admin content
  const get = await json('GET', '/api/content');
  log(get.status === 200, `GET /api/content → ${get.status}`);

  // PUT content with new schema
  const payload = {
    hero: { mainTitle: '<p>Test</p>', title: '<p>Title</p>', subtitle: '<p>Sub</p>' },
    sections: [
      { id: 'about', label: 'About', visible: true, authOnly: false, sortOrder: 0, template: 'about', title: '<p>About</p>', body: '<p>Bio</p>' },
      { id: 'blog', label: 'Blog', visible: true, authOnly: false, sortOrder: 1, template: 'builtin', title: '', body: '' },
      { id: 'shop', label: 'Shop', visible: true, authOnly: false, sortOrder: 2, template: 'shop', title: '<p>Shop</p>', body: '<p>Coming soon</p>' },
      { id: 'tubeqr', label: 'TubeQR', visible: true, authOnly: false, sortOrder: 3, template: 'builtin', title: '', body: '' },
      { id: 'contact', label: 'Contact', visible: true, authOnly: false, sortOrder: 4, template: 'contact', title: '<p>Contact</p>', body: '', email: 'test@test.com', socials: [{ name: 'LinkedIn', url: 'https://linkedin.com' }] },
      { id: 'infra', label: 'Systems', visible: true, authOnly: true, sortOrder: 5, template: 'builtin', title: '', body: '' },
      { id: 'social', label: 'Social', visible: true, authOnly: true, sortOrder: 6, template: 'builtin', title: '', body: '' },
    ],
  };

  const put = await json('PUT', '/api/admin/content', payload);
  log(put.status === 200 && put.data?.success, `PUT /api/admin/content → ${put.status}`);

  // Verify it was saved correctly
  const verify = await json('GET', '/api/content');
  log(verify.data?.hero?.mainTitle === '<p>Test</p>', 'Hero mainTitle saved correctly');
  log(verify.data?.sections?.length === 7, `Sections count after save: ${verify.data?.sections?.length}`);
  const infraSection = verify.data?.sections?.find(s => s.id === 'infra');
  log(infraSection?.authOnly === true, 'authOnly persisted for infra section');
  const contactSection = verify.data?.sections?.find(s => s.id === 'contact');
  log(contactSection?.email === 'test@test.com', 'Contact email persisted');
  log(contactSection?.socials?.length === 1, 'Contact socials persisted');

  // --- SECURITY: the same document must not expose authOnly sections anonymously ---
  log(verify.data?.authenticated === true, 'Authenticated content view is flagged authenticated');
  log(verify.data?.sections?.some(s => s.authOnly), 'Authenticated caller still receives authOnly sections');

  const savedCookie = cookie;
  cookie = '';
  const anon = await json('GET', '/api/content');
  cookie = savedCookie;
  const anonIds = (anon.data?.sections || []).map(s => s.id);
  log(!anonIds.includes('infra') && !anonIds.includes('social'), `Private sections withheld from anonymous callers (got: ${anonIds.join(', ') || 'none'})`);
  log((anon.data?.sections || []).every(s => !s.authOnly), 'No authOnly section reaches an anonymous caller');
  log(JSON.stringify(anon.data || {}).indexOf('"authOnly":true') === -1, 'Anonymous payload carries no private section bodies');

  // Restore original content
  if (get.data) {
    await json('PUT', '/api/admin/content', get.data);
    log(true, 'Original content restored');
  }
}

async function testAdminDashboard() {
  console.log('\n📊 Admin Dashboard');

  const dash = await json('GET', '/api/admin/dashboard');
  log(dash.status === 200, `GET /api/admin/dashboard → ${dash.status}`);
  if (dash.data) {
    log('pages' in dash.data || 'sections' in dash.data || 'posts' in dash.data, 'Dashboard returns stats');
  }
}

async function testSecurityHeaders() {
  console.log('\n🛡️ Security');

  // CSRF protection on PUT without token
  const oldCsrf = csrfToken;
  csrfToken = '';
  const noCsrf = await json('PUT', '/api/admin/content', { hero: {}, sections: [] });
  log(noCsrf.status === 403, `PUT without CSRF → ${noCsrf.status}`);
  csrfToken = oldCsrf;

  // Auth required for admin endpoints
  const oldCookie = cookie;
  cookie = '';
  const noAuth = await json('GET', '/api/admin/posts');
  log(noAuth.status === 401, `Admin endpoint without auth → ${noAuth.status}`);
  cookie = oldCookie;
}

async function testContentValidation() {
  console.log('\n✅ Content Validation');

  // These probes PUT to /api/admin/content, which REPLACES the whole document.
  // Without a restore they leave the site holding 30 placeholder sections and
  // an empty hero — harmless against a throwaway CI database, destructive
  // against any server wired to a real one, and enough to make this suite
  // non-idempotent (a second run no longer sees the content the earlier
  // assertions expect). Snapshot first and put it back in a finally.
  const snapshot = await json('GET', '/api/content');
  const original = snapshot.status === 200 && snapshot.data ? snapshot.data : null;
  if (!original) log(false, 'content snapshot taken before destructive probes');

  try {
    // XSS attempt in section id
    const xssPayload = {
      hero: { mainTitle: '', title: '', subtitle: '' },
      sections: [
        { id: '<script>alert(1)</script>', label: 'XSS', visible: true, authOnly: false, sortOrder: 0, template: 'text', title: '', body: '' },
      ],
    };
    const xss = await json('PUT', '/api/admin/content', xssPayload);
    log(xss.status === 200, 'XSS payload accepted (sanitized server-side)');
    const verify = await json('GET', '/api/content');
    // server.js reduces a section id to [a-z0-9_-], so `<script>alert(1)</script>`
    // is stored as `scriptalert1script`: no angle brackets, no parens, inert. The
    // previous assertion looked for the substring 'script', which SURVIVES that
    // correct sanitisation — it reported a pass only while the payload happened
    // not to contain the word, and failed on output that was already safe.
    // Assert the actual contract instead: nothing outside the allowed charset.
    const unsafeId = verify.data?.sections?.find(s => /[^a-z0-9_-]/i.test(String(s.id ?? '')));
    log(!unsafeId, `Section ids reduced to a safe charset${unsafeId ? ` (got: ${unsafeId.id})` : ''}`);

    // Oversized payload
    const bigPayload = {
      hero: { mainTitle: 'x'.repeat(1000), title: '', subtitle: '' },
      sections: Array.from({ length: 50 }, (_, i) => ({ id: 'p' + i, label: 'P' + i, visible: true, authOnly: false, sortOrder: i, template: 'text', title: '', body: '' })),
    };
    const big = await json('PUT', '/api/admin/content', bigPayload);
    log(big.status === 200, 'Large payload handled');
    const bigVerify = await json('GET', '/api/content');
    log(bigVerify.data?.sections?.length <= 30, `Section cap enforced: ${bigVerify.data?.sections?.length} <= 30`);
  } finally {
    if (original) {
      const restored = await json('PUT', '/api/admin/content', original);
      log(restored.status === 200, 'original content restored after destructive probes');
    }
  }
}

async function testLogout() {
  console.log('\n🚪 Logout');

  const logout = await json('POST', '/api/logout');
  log(logout.status === 200, `POST /api/logout → ${logout.status}`);

  const check = await json('GET', '/api/auth/check');
  log(!check.data?.authenticated, 'Not authenticated after logout');
}

async function testSocialAPI() {
  console.log('\n📱 Social API');

  const status = await json('GET', '/social/api/status');
  log(status.status === 200, `GET /social/api/status → ${status.status}`);
  if (status.data) {
    log('db' in status.data || 'redis' in status.data, 'Social status returns service info');
  }
}

async function testFrostCommandCenter() {
  console.log('\n🧊 Frost Command Center');

  // These assertions all resolve before the handlers touch the database, so they
  // hold whether or not the frost_* tables or FROST_INGEST_TOKEN exist yet.
  const oldCookie = cookie;
  cookie = '';

  const readAnon = await json('GET', '/api/frost/boards');
  log(readAnon.status === 401, `GET /api/frost/boards anonymously → ${readAnon.status}`);
  log(JSON.stringify(readAnon.data || {}).indexOf('body_html') === -1,
    'Anonymous board read exposes no board content');

  const ingestNoToken = await json('POST', '/api/frost/boards', { slug: 'probe', title: 'Probe' });
  log(ingestNoToken.status === 401, `Ingest without a bearer token → ${ingestNoToken.status}`);

  const ingestBadToken = await json('POST', '/api/frost/boards',
    { slug: 'probe', title: 'Probe' },
    { headers: { Authorization: 'Bearer not-the-real-token' } });
  log(ingestBadToken.status === 401 || ingestBadToken.status === 503,
    `Ingest with a wrong bearer token → ${ingestBadToken.status}`);

  const adminAnon = await json('GET', '/api/admin/frost/stats');
  log(adminAnon.status === 401, `Frost admin stats without auth → ${adminAnon.status}`);

  cookie = oldCookie;
}

async function testDeliveredAssets() {
  console.log('\n📦 Delivered Assets');

  const res = await fetch(BASE + '/js/app.js');
  const src = await res.text();

  // Auth-only sections are withheld from the anonymous payload, so the client has
  // to re-fetch and re-render on login. Those fresh nodes start at opacity 0 and
  // stay invisible unless the scroll-reveal wiring is re-run for them.
  log(/function reloadSections/.test(src), 'app.js re-fetches content on login');
  log(/wireCustomPageReveals/.test(src), 'app.js exposes re-runnable reveal wiring');
  log((src.match(/wireCustomPageReveals/g) || []).length >= 3,
    'Reveal wiring is re-invoked after a post-login re-render');

  const html = await (await fetch(BASE + '/')).text();
  const appTag = html.match(/js\/app\.js\?v=(\d+)/);
  log(!!appTag, `app.js is cache-busted (${appTag ? 'v=' + appTag[1] : 'MISSING'})`);
  const cssTag = html.match(/css\/style\.css\?v=(\d+)/);
  log(!!cssTag, `style.css is cache-busted (${cssTag ? 'v=' + cssTag[1] : 'MISSING'})`);
}

// ---- MAIN ----
// A run that silently drops most of itself must not exit 0. Without ADMIN_PASS
// the seven authenticated sections below never execute, yet the suite still
// printed "30 passed, 0 failed" and exited 0 — a green light certifying about a
// third of the site. Track the omission and surface it in both the summary and
// the exit code; ALLOW_PARTIAL=1 is the deliberate opt-out for a quick
// unauthenticated smoke run.
const AUTHENTICATED_SECTIONS = 7;
let skippedSections = 0;

async function run() {
  console.log('═══════════════════════════════════════');
  console.log(' SNFX Online — Site Test Suite');
  console.log('═══════════════════════════════════════');

  try {
    await testPublicEndpoints();
    await testFrostCommandCenter();
    await testDeliveredAssets();
    const authed = await testAuthFlow();
    if (authed) {
      await testSocialAPI();
      await testSecurityHeaders();
      await testAdminContent();
      await testAdminDashboard();
      await testContentValidation();
      await testLogout();
    } else {
      skippedSections = AUTHENTICATED_SECTIONS;
    }
  } catch (e) {
    console.error('\n💥 Test error:', e.message);
    failed++;
  }

  console.log('\n═══════════════════════════════════════');
  console.log(` Results: ${passed} passed, ${failed} failed`
    + (skippedSections ? `, ${skippedSections} SECTIONS SKIPPED` : ''));
  console.log('═══════════════════════════════════════');

  if (skippedSections && !process.env.ALLOW_PARTIAL) {
    console.error(`\n  ✗ ${skippedSections} sections never ran (no ADMIN_PASS), so this result`);
    console.error('    covers only the unauthenticated surface. Set ADMIN_PASS to test the');
    console.error('    whole site, or ALLOW_PARTIAL=1 to accept a partial run deliberately.');
    process.exit(1);
  }
  process.exit(failed > 0 ? 1 : 0);
}

run();
