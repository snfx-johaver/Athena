'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  reportingRange, updateAnalyticsSettings, publicAnalyticsSettings, serviceAccount,
  parseGoogleReport, googleInsights, linkedinInsights, createInsightsService,
} = require('../lib/socialInsights');
const LinkedInProvider = require('../social/providers/linkedinProvider');
const fixture = require('./fixtures/social-insights.cjs');

async function main() {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../public/css/style.css'), 'utf8');
  assert.match(html, /<h2 class="section-title">Blog Scheduler<\/h2>\s*<div class="social-console">\s*<nav class="social-view-nav"/,
    'Social keeps its title above the shared panel and menu');
  assert.match(html, /<div id="socialInsights" class="social-insights" hidden><\/div>\s*<div id="socialDraftQueue" hidden><\/div>\s*<div id="socialResearchLearning" data-relocated-board="research-learning" hidden><\/div>\s*<div id="socialReader" hidden><\/div>\s*<\/div>\s*<\/div>\s*<\/section>/,
    'all Social views stay inside the same panel');
  assert.match(css, /\.kmt-console,\s*\.social-console\s*\{[^}]*background: var\(--kmt-surface\)/,
    'Social and Media share the panel background');
  assert.match(css, /\.kmt-tabstrip,\s*\.social-view-nav\s*\{/,
    'Social and Media share the menu strip');
  assert.match(css, /\.kmt-tab\.is-active,\s*\.social-view-link\[aria-current="page"\]\s*\{/,
    'Social navigation uses the Media active appearance without changing link semantics');
  const overview = /<div class="([^"]+)">\s*<div class="social-calendar" id="socialCalendar">/.exec(html);
  assert.ok(overview, 'the actual scheduler overview wraps the calendar');
  assert.equal(overview[1], 'scheduler-overview');
  // Fanboy Social/Annoyances publishes ##.social-sidebar; this is a scheduler,
  // not a sharing widget. Keep its functional panel out of that generic class.
  const socialWidgetFilterMatches = classes => classes.split(/\s+/).includes('social-sidebar');
  assert.equal(socialWidgetFilterMatches(overview[1]), false, 'social-widget filtering must not hide the calendar and accounts');
  assert.equal(socialWidgetFilterMatches('social-sidebar'), true, 'the old class is a failing filter control');
  assert.match(css, /\.scheduler-overview,\s*\.social-composer,/);
  assert.ok(!html.includes('class="social-sidebar"'), 'no scheduler panel retains the filtered class');
  const range = reportingRange('7', new Date('2026-03-01T22:30:00Z'));
  assert.deepEqual(range, { days: 7, start: '2026-02-22', end: '2026-02-28',
    exclusiveEnd: '2026-03-01', previousStart: '2026-02-15', previousEnd: '2026-02-21' });
  assert.throws(() => reportingRange('100000'), { statusCode: 400 });
  assert.throws(() => reportingRange(['7', '90']), { statusCode: 400 });
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = JSON.stringify({ type: 'service_account', client_email: 'fixture@fixture.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'https://attacker.invalid' });
  const current = updateAnalyticsSettings({}, { propertyId: '12345', serviceAccountJson: key });
  assert.equal(serviceAccount(key).token_uri, undefined, 'credential JSON cannot choose an upstream endpoint');
  assert.deepEqual(updateAnalyticsSettings(current, { serviceAccountJson: '' }), current, 'blank preserves encrypted credential intent');
  assert.equal(updateAnalyticsSettings(current, { clearCredentials: true }).serviceAccountJson, '');
  assert.deepEqual(publicAnalyticsSettings(current), { propertyId: '12345', credentialsConfigured: true });
  for (const invalid of [{ propertyId: 'G-ABC' }, { propertyId: '123/../../' }, { clearCredentials: 'true' },
    { serviceAccountJson: 'null' }, { serviceAccountJson: '{}' }, { surprise: true },
    { clearCredentials: true, serviceAccountJson: key }, { serviceAccountJson: key }]) {
    assert.throws(() => updateAnalyticsSettings({}, invalid), { statusCode: 400 });
  }
  const headers = { metricHeaders: [{ name: 'totalUsers' }], dimensionHeaders: [{ name: 'date' }] };
  assert.throws(() => parseGoogleReport({}, [], []), /unexpected/);
  assert.throws(() => parseGoogleReport({ ...headers, rows: [{ dimensionValues: [{ value: '20260222' }], metricValues: [{ value: 'NaN' }] }] }, ['date'], ['totalUsers']), /invalid metric/);
  assert.deepEqual(parseGoogleReport({ ...headers, rowCount: 101, rows: [] }, ['date'], ['totalUsers']).truncated, true);
  assert.equal((await googleInsights({}, range, () => assert.fail('unconfigured reports must not fetch'))).state, 'setup_required');
  const googleCalls = [];
  const google = await googleInsights(current, range, async (url, init) => {
    googleCalls.push({ url, init });
    if (url.endsWith('/token')) {
      const assertion = new URLSearchParams(init.body).get('assertion');
      const [head, body, signature] = assertion.split('.');
      assert.equal(crypto.verify('RSA-SHA256', Buffer.from(head + '.' + body), publicKey, Buffer.from(signature, 'base64url')), true);
      const claims = JSON.parse(Buffer.from(body, 'base64url'));
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/analytics.readonly');
      assert.equal(claims.aud, 'https://oauth2.googleapis.com/token');
      return { ok: true, json: async () => ({ access_token: 'fixture-google-token' }) };
    }
    assert.match(url, /^https:\/\/analyticsdata\.googleapis\.com\/v1beta\/properties\/12345:batchRunReports$/);
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer fixture-google-token');
    const body = JSON.parse(init.body);
    assert.ok(body.requests.length <= 5, 'GA batch size stays within its documented limit');
    return { ok: true, json: async () => ({ reports: body.requests.map(request => ({
      dimensionHeaders: [...request.dimensions, ...(request.dateRanges.length === 2 ? [{ name: 'dateRange' }] : [])],
      metricHeaders: request.metrics, rows: [], metadata: { timeZone: 'Europe/Amsterdam' },
    })) }) };
  });
  assert.equal(google.state, 'ready');
  assert.equal(googleCalls.length, 3, 'one JWT exchange and two bounded report batches');
  const first = JSON.parse(googleCalls[1].init.body).requests[0];
  assert.equal(first.dateRanges[0].startDate, '7daysAgo', 'complete days follow the property timezone');
  assert.equal(first.dateRanges[0].endDate, 'yesterday');
  assert.equal(first.dateRanges[1].startDate, '14daysAgo');
  assert.equal(google.summary.rows.length, 0, 'empty reports are represented honestly');
  await assert.rejects(() => googleInsights(current, range, async () => ({ ok: false, status: 403 })), /HTTP 403/);
  await assert.rejects(() => googleInsights(current, range, async () => ({ ok: true, json: async () => ({}) })), /no access token/);

  const baseProvider = new LinkedInProvider({ clientId: 'fixture' });
  const approvedProvider = new LinkedInProvider({ clientId: 'fixture', analyticsEnabled: true });
  assert.equal(new URL(baseProvider.getAuthUrl('state')).searchParams.get('scope').includes('r_member_postAnalytics'), false);
  assert.equal(new URL(approvedProvider.getAuthUrl('state')).searchParams.get('scope').includes('r_member_postAnalytics'), true);
  const communityProvider = new LinkedInProvider({ clientId: 'fixture', profileAccess: 'basic', analyticsEnabled: true });
  assert.equal(new URL(communityProvider.getAuthUrl('state')).searchParams.get('scope'),
    'r_basicprofile w_member_social r_member_postAnalytics', 'one Community Management app requests posting and reporting without OpenID');
  assert.equal(new URL(baseProvider.getAuthUrl('state')).searchParams.get('scope'), 'openid profile w_member_social');
  assert.equal(new URL(new LinkedInProvider({ profileAccess: 'basic' }).getAuthUrl('state')).searchParams.get('scope'),
    'r_basicprofile w_member_social', 'Community Management can also connect without analytics consent');
  assert.throws(() => new LinkedInProvider({ profileAccess: 'unsupported' }), /profile access mode/);
  const originalFetch = global.fetch;
  let profileResponse = { id: 'community-member', localizedFirstName: 'Fixture', localizedLastName: 'Member' };
  let profileStatus = 200;
  const profileCalls = [];
  global.fetch = async (url, init) => {
    profileCalls.push({ url, init });
    assert.equal(init.headers.Authorization, 'Bearer fixture-token');
    return { ok: profileStatus === 200, status: profileStatus, json: async () => profileResponse };
  };
  try {
    assert.deepEqual(await communityProvider.getProfile('fixture-token'), { id: 'community-member', name: 'Fixture Member' });
    assert.match(profileCalls.at(-1).url, /^https:\/\/api\.linkedin\.com\/v2\/me\?projection=/);
    assert.ok(profileCalls.at(-1).init.signal);
    assert.equal(profileCalls.at(-1).init.redirect, 'error');
    for (const id of [undefined, '', {}, 'x'.repeat(256)]) {
      profileResponse = { id };
      await assert.rejects(() => communityProvider.getProfile('fixture-token'), /no usable member identity/);
    }
    profileStatus = 403;
    await assert.rejects(() => communityProvider.getProfile('fixture-token'), /basic profile fetch failed: 403/);
    profileStatus = 200;
    profileResponse = { sub: 'openid-member', name: 'Existing Member' };
    assert.equal((await baseProvider.getProfile('fixture-token')).id, 'openid-member');
    assert.equal(profileCalls.at(-1).url, 'https://api.linkedin.com/v2/userinfo', 'existing installations keep OpenID identity lookup');
  } finally { global.fetch = originalFetch; }
  const account = { scopes: 'openid r_member_postAnalytics', account_name: 'fixture', access_token: 'fixture-token',
    token_expires_at: new Date(Date.now() + 86400000).toISOString() };
  assert.equal((await linkedinInsights(null, range, () => assert.fail())).state, 'not_connected');
  assert.equal((await linkedinInsights({ ...account, scopes: 'w_member_social' }, range, () => assert.fail())).state, 'permission_required');
  assert.equal((await linkedinInsights({ ...account, token_expires_at: 'bad' }, range, () => assert.fail())).state, 'expired');
  const linkedinCalls = [];
  const linkedin = await linkedinInsights(account, range, async (url, init) => {
    if (!/&dateRange=\(start:\(day:\d{1,2},month:\d{1,2},year:\d{4}\),end:\(day:\d{1,2},month:\d{1,2},year:\d{4}\)\)$/.test(url)) {
      return { ok: false, status: 400,
        json: async () => ({ message: 'Invalid param. Please see errorDetails for more information.' }) };
    }
    const q = new URL(url).searchParams;
    linkedinCalls.push(q);
    assert.equal(init.headers['LinkedIn-Version'], '202610');
    assert.equal(q.get('q'), 'me');
    if (q.get('aggregation') === 'DAILY') assert.ok(!['MEMBERS_REACHED', 'LINK_CLICKS', 'FOLLOWER_GAINED_FROM_CONTENT', 'PROFILE_VIEW_FROM_CONTENT'].includes(q.get('queryType')));
    if (q.get('queryType') === 'PREMIUM_CTA_CLICKS') return { ok: true, json: async () => ({ elements: [] }) };
    return { ok: true, json: async () => ({ elements: [{ count: 12, metricType: q.get('queryType'),
      dateRange: { start: { day: 22, month: 2, year: 2026 } } }] }) };
  });
  assert.equal(linkedin.state, 'ready');
  assert.equal(linkedinCalls.length, 16);
  assert.equal(linkedinCalls[0].get('dateRange'), '(start:(day:22,month:2,year:2026),end:(day:1,month:3,year:2026))');
  assert.equal(linkedinCalls.at(-1).get('dateRange'), '(start:(day:15,month:2,year:2026),end:(day:22,month:2,year:2026))');
  assert.equal(linkedin.totals.MEMBERS_REACHED, 12, 'unique reach is a provider total, never summed daily');
  assert.equal(linkedin.totals.PREMIUM_CTA_CLICKS, null, 'an omitted metric is not a fabricated zero');
  assert.deepEqual(linkedin.unavailable, ['PREMIUM_CTA_CLICKS']);
  await assert.rejects(() => linkedinInsights(account, range, async () => ({ ok: false, status: 400 })),
    /HTTP 400/, 'a rejected report request must not become a ready report with every metric unavailable');
  const noLinkedinData = await linkedinInsights(account, range, async () => ({
    ok: true, json: async () => ({ elements: [] }),
  }));
  assert.equal(noLinkedinData.state, 'no_data', 'a response without any measurements is not ready');
  assert.equal(noLinkedinData.totals.IMPRESSION, null, 'an absent provider total is not a measured zero');
  assert.deepEqual(noLinkedinData.daily.IMPRESSION, [], 'an empty daily report contains no measured points');
  const previousLinkedinData = await linkedinInsights(account, range, async url => ({
    ok: true, json: async () => ({ elements: new URL(url).searchParams.get('dateRange').startsWith('(start:(day:15,')
      ? [{ count: 12, metricType: 'IMPRESSION' }] : [] }),
  }));
  assert.equal(previousLinkedinData.state, 'no_data', 'a prior-period total cannot qualify an empty current report');
  const zeroLinkedinData = await linkedinInsights(account, range, async url => ({
    ok: true, json: async () => ({ elements: [{ count: 0,
      metricType: new URL(url).searchParams.get('queryType'),
      dateRange: { start: { day: 22, month: 2, year: 2026 } } }] }),
  }));
  assert.equal(zeroLinkedinData.totals.IMPRESSION, 0, 'an explicit provider zero remains a measured zero');
  assert.equal(zeroLinkedinData.state, 'ready');
  await assert.rejects(() => linkedinInsights(account, range, async url =>
    new URL(url).searchParams.get('queryType') === 'PREMIUM_CTA_CLICKS' ? { ok: false, status: 400 }
      : { ok: true, json: async () => ({ elements: [] }) }), /HTTP 400/,
  'an HTTP 400 is a rejected request, not proof that an optional metric is unsupported');
  const mixedCalls = [];
  const mixedFetch = async url => {
    const q = new URL(url).searchParams;
    mixedCalls.push(q.toString());
    if (q.get('queryType') === 'FOLLOWER_GAINED_FROM_CONTENT') return { ok: false, status: 500 };
    return { ok: true, json: async () => ({ elements: [{
      count: q.get('queryType') === 'REACTION' ? 0 : 12, metricType: q.get('queryType'),
      dateRange: { start: { day: 22, month: 2, year: 2026 } },
    }] }) };
  };
  const mixedLinkedin = await linkedinInsights(account, range, mixedFetch);
  assert.equal(mixedLinkedin.state, 'partial', 'one genuine upstream metric failure preserves other successful measurements');
  assert.equal(mixedLinkedin.totals.IMPRESSION, 12);
  assert.equal(mixedLinkedin.totals.REACTION, 0, 'measured zero survives a partial report');
  assert.equal(mixedLinkedin.totals.FOLLOWER_GAINED_FROM_CONTENT, null, 'a failed metric is missing, never zero');
  assert.equal(mixedLinkedin.daily.IMPRESSION[0].value, 12, 'collection continues after the failing total');
  assert.deepEqual(mixedLinkedin.failures, [{
    metric: 'FOLLOWER_GAINED_FROM_CONTENT', aggregation: 'TOTAL', period: 'current', status: 500,
    message: 'LinkedIn returned HTTP 500. Try again or check the report configuration.',
  }]);
  assert.equal(mixedCalls.length, 16, 'bounded report collection makes no retries');
  assert.equal(new Set(mixedCalls).size, 16, 'every requested metric and period is fetched only once');
  const failedLinkedin = await linkedinInsights(account, range, async () => ({ ok: false, status: 500 }));
  assert.equal(failedLinkedin.state, 'error', 'an entirely failed report cannot be partial or ready');
  assert.equal(failedLinkedin.failures.length, 16);
  assert.ok(Object.values(failedLinkedin.totals).every(value => value === null));
  assert.ok(Object.values(failedLinkedin.daily).every(value => value === null));
  const missingWithFailure = await linkedinInsights(account, range, async url =>
    new URL(url).searchParams.get('queryType') === 'FOLLOWER_GAINED_FROM_CONTENT' ? { ok: false, status: 500 }
      : { ok: true, json: async () => ({ elements: [] }) });
  assert.equal(missingWithFailure.state, 'error', 'empty successful responses do not turn a failed report into partial success');
  const missingDaily = await linkedinInsights(account, range, async url => {
    const q = new URL(url).searchParams;
    return q.get('queryType') === 'IMPRESSION' && q.get('aggregation') === 'DAILY' ? { ok: false, status: 500 }
      : { ok: true, json: async () => ({ elements: [{
        count: 0, metricType: q.get('queryType'), dateRange: { start: { day: 22, month: 2, year: 2026 } },
      }] }) };
  });
  assert.equal(missingDaily.state, 'partial');
  assert.equal(missingDaily.totals.IMPRESSION, 0);
  assert.equal(missingDaily.daily.IMPRESSION, null, 'a failed daily series has no invented data points');
  for (const status of [401, 403, 429]) {
    await assert.rejects(() => linkedinInsights(account, range, async url =>
      new URL(url).searchParams.get('queryType') === 'FOLLOWER_GAINED_FROM_CONTENT' ? { ok: false, status }
        : { ok: true, json: async () => ({ elements: [] }) }), new RegExp('HTTP ' + status),
    'authorization and quota failures remain source-level failures');
  }
  await assert.rejects(() => linkedinInsights(account, range, async () => { throw new Error('fixture internal failure'); }),
    /fixture internal failure/, 'unexpected internal failures are never swallowed as partial data');
  await assert.rejects(() => linkedinInsights(account, range, async () => ({ ok: true, json: async () => ({}) })), /invalid analytics report/);
  await assert.rejects(() => linkedinInsights(account, range, async () => ({ ok: false, status: 429 })), /HTTP 429/);
  const queries = [];
  const service = createInsightsService({
    now: () => new Date('2026-03-01T12:00:00Z'), loadSettings: () => ({}), log() {},
    getPool: () => ({ query: async (sql, params) => { queries.push({ sql, params }); return { rows: [] }; } }),
  });
  const [a, b] = await Promise.all([service.report('alice', '7'), service.report('alice', '7')]);
  await assert.rejects(() => service.report('', '7'), { statusCode: 401 });
  assert.deepEqual(a, b);
  assert.equal(queries.length, 2, 'concurrent report requests coalesce');
  assert.ok(queries.every(q => q.params[0] === 'alice' && /u\.session_username = \$1/.test(q.sql)), 'all database reads enforce session ownership');
  await service.report('bob', '7');
  assert.equal(queries.length, 4, 'cache cannot cross account boundaries');
  service.clear();
  await service.report('alice', '7');
  assert.equal(queries.length, 6, 'saved report settings invalidate the cache');
  {
    const settings = { linkedin: { sharedConnection: true,
      sharedAccountId: '00000000-0000-4000-8000-000000000001' } };
    const sharedQueries = [];
    const sharedService = createInsightsService({
      loadSettings: () => settings, log() {},
      getPool: () => ({ query: async (sql, params) => { sharedQueries.push({ sql, params }); return { rows: [] }; } }),
    });
    await sharedService.report('alice', '7');
    await sharedService.report('alice', '7');
    assert.equal(sharedQueries.length, 2);
    settings.linkedin.sharedAccountId = '00000000-0000-4000-8000-000000000002';
    await sharedService.report('alice', '7');
    assert.equal(sharedQueries.length, 4, 'changing the shared selection cannot reuse reports for the previous connection');
    assert.ok(sharedQueries.filter(q => q.sql.includes('FROM social_accounts')).every(q => /a\.id = \$1/.test(q.sql)));
    assert.ok(sharedQueries.filter(q => q.sql.includes('FROM social_posts')).every(q => q.params[0] === 'alice'
      && /u\.session_username = \$1/.test(q.sql)), 'only the connection is shared, never publishing counts');
    settings.linkedin.sharedAccountId = 'invalid';
    const invalidShared = (await sharedService.report('alice', '7')).linkedin;
    assert.equal(invalidShared.state, 'error');
    assert.equal(invalidShared.connectionScope, 'shared', 'failed reports retain the configured connection scope');
  }
  const broken = createInsightsService({ loadSettings: () => ({}), getPool() { throw new Error('secret db host'); }, log() {} });
  const partial = await broken.report('alice', '7');
  assert.equal(partial.website.state, 'setup_required', 'a database outage cannot hide independent Google configuration');
  assert.equal(partial.linkedin.state, 'error');
  assert.ok(!JSON.stringify(partial).includes('secret db host'));
  for (const status of [400, 500]) {
    const logs = [];
    const rejectedReport = createInsightsService({
      loadSettings: () => ({}), log: message => logs.push(message),
      getPool: () => ({ query: async sql => ({ rows: sql.includes('a.access_token') ? [account] : [] }) }),
      fetchImpl: async () => ({ ok: false, status,
        json: async () => ({ message: 'Invalid param. fixture-token must never escape upstream diagnostics.' }) }),
    });
    const rejected = await rejectedReport.report('alice', '7');
    assert.equal(rejected.linkedin.state, 'error', 'upstream rejection cannot appear as a ready source');
    assert.match(rejected.linkedin.message, new RegExp('HTTP ' + status));
    assert.ok(!JSON.stringify([rejected, logs]).includes('fixture-token'), 'error output never exposes credentials or raw upstream bodies');
  }
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    const logs = [];
    let metricRequests = 0;
    const partialService = createInsightsService({
      now: () => new Date('2026-03-01T12:00:00Z'), loadSettings: () => ({}), log: message => logs.push(message),
      getPool: () => ({ query: async sql => ({ rows: sql.includes('a.access_token') ? [account] : [] }) }),
      fetchImpl: url => { metricRequests++; return mixedFetch(url); },
    });
    assert.equal((await partialService.report('alice', '7')).linkedin.state, 'partial');
    assert.equal(metricRequests, 16);
    assert.ok(logs.some(message => message.includes('FOLLOWER_GAINED_FROM_CONTENT TOTAL (current): HTTP 500')),
      'handled provider failures remain explicit in server diagnostics');
    clock += 29999;
    await partialService.report('alice', '7');
    assert.equal(metricRequests, 16, 'partial results are cached during the error backoff');
    clock++;
    await partialService.report('alice', '7');
    assert.equal(metricRequests, 32, 'partial results do not stay cached as healthy five-minute reports');
    assert.ok(!JSON.stringify(logs).includes('fixture-token'));
  } finally { Date.now = realNow; }
  const timedOut = createInsightsService({ loadSettings: () => ({}), getPool: () => ({
    query: async () => { throw new DOMException('fixture deadline', 'TimeoutError'); },
  }), log() {} });
  assert.match((await timedOut.report('alice', '7')).linkedin.message, /timed out/);

  require('../public/js/social-insights');
  const view = globalThis.SNFXSocialInsights;
  assert.equal(view.change(20, 10).text, '+100% vs previous period');
  assert.equal(view.change(20, 0).text, 'No prior activity');
  assert.equal(view.change(null, 10).text, 'Comparison unavailable');
  const sparse = view.lineChart('Thresholded data', ['2026-01-01', '2026-01-02', '2026-01-03'],
    [{ label: 'Views', values: [1, null, 3] }], false);
  assert.equal((sparse.match(/<polyline/g) || []).length, 2, 'unavailable days break the line rather than becoming zeros');
  assert.ok(sparse.includes('\u2014'), 'unavailable chart values remain unavailable in accessible tables');
  const report = fixture();
  report.website.pages.rows[0].pageTitle = '<img src=x onerror=alert(1)>';
  for (const tab of ['overview', 'linkedin', 'website', 'articles']) {
    const html = view.buildView(report, tab, false);
    assert.ok(!html.includes('<img src=x'), 'report labels cannot inject HTML');
    assert.ok(!html.includes('NaN'));
    assert.ok(html.includes('si-card'));
  }
  assert.ok(view.buildView(report, 'overview', false).includes('1,462'), 'aggregate users come from the aggregate report, not summed daily users');
  assert.ok(view.buildView(report, 'overview', true).includes('Explore exact values'));
  const missing = { ...report, website: { state: 'setup_required', message: 'Configure reports' }, linkedin: { state: 'permission_required', message: 'Reconnect' } };
  for (const tab of ['overview', 'linkedin', 'website', 'articles']) assert.ok(!view.buildView(missing, tab, false).includes('NaN'));
  const emptyLinkedinView = view.buildView({ ...report, linkedin: noLinkedinData }, 'linkedin', false);
  assert.ok(emptyLinkedinView.includes(noLinkedinData.message), 'the actual view explains a report with no measurements');
  assert.ok(!emptyLinkedinView.includes('Additional access needed'), 'missing data does not require repeating authorization');
  assert.ok(!emptyLinkedinView.includes('Interaction rate ='), 'an empty report is not rendered as ready metrics');
  for (const tab of ['overview', 'linkedin']) {
    const partialHtml = view.buildView({ ...report, linkedin: mixedLinkedin }, tab, false);
    assert.ok(partialHtml.includes('si-kpi-value">12<'), 'confirmed metric values remain visible in partial reports');
    assert.ok(partialHtml.includes('LinkedIn impressions. Exact values'), 'successful daily measurements still render');
    assert.ok(partialHtml.includes('LinkedIn report incomplete'));
    assert.ok(partialHtml.includes('follower gained from content'));
    assert.ok(partialHtml.includes('HTTP 500'), 'the per-metric upstream failure is visible alongside measured results');
    assert.ok(partialHtml.includes('<td>\u2014</td>'), 'unreturned days remain gaps instead of zeroes');
    assert.ok(!partialHtml.includes('not supported'), 'a server error is never presented as metric incompatibility');
  }
  assert.ok(view.buildView({ ...report, linkedin: missingDaily }, 'linkedin', false).includes('Daily impressions unavailable'));

  for (const [query, hash, expectedScroll, socialEnabled = true] of [
    ['?socialView=insights&insightTab=website', '#social', 1],
    ['?socialView=insights&insightTab=website', '#blog', 0],
    ['?socialView=scheduling', '#social', 0],
    ['?socialView=draft-queue', '#social', 0],
    ['?socialView=reader', '#social', 0],
    ['?socialView=research-learning', '#social', 0],
    ['?socialView=insights&insightTab=website', '#social', 0, false],
  ]) {
    const frames = [], nodes = new Map(), events = new Map(), input = new Map(), refresh = new Map();
    const node = () => ({ dataset: {}, hidden: false, textContent: '', value: '',
      addEventListener() {}, setAttribute() {}, removeAttribute() {}, replaceChildren() {} });
    const host = { ...node(), querySelectorAll: () => [], querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, node());
      return nodes.get(selector);
    } };
    const heading = node(), scheduling = node(), queue = node(), reader = node(), research = node();
    let scrolls = 0, cancelledSnaps = 0, scrollUpdates = 0, queueMounts = 0, readerMounts = 0, researchMounts = 0;
    const section = { querySelectorAll: () => [], querySelector: selector =>
      ({ '#socialInsights': host, '.section-title': heading, '#socialScheduling': scheduling, '#socialDraftQueue': queue, '#socialReader': reader, '#socialResearchLearning': research })[selector],
    scrollIntoView(options) {
      assert.equal(options.block, 'start');
      assert.equal(options.behavior, 'instant', 'deep links do not inherit an in-flight smooth scroll');
      scrolls++;
    } };
    const context = {
      window: { SNFXProductModules: { social: { installed: true, enabled: socialEnabled } },
        mountSocialDraftQueue() { queueMounts++; },
        SNFXSocialReader: { mount(element) { assert.equal(element, reader); readerMounts++; } },
        mountRelocatedBoard(host, id) { assert.equal(host, research); assert.equal(id, 'research-learning'); researchMounts++; },
        addEventListener(name, fn) { input.set(name, fn); },
        ScrollTrigger: {
          addEventListener(name, fn) { refresh.set(name, fn); },
          removeEventListener(name, fn) { if (refresh.get(name) === fn) refresh.delete(name); },
          getAll: () => [{ getTween: () => 0 },
            { getTween: () => ({ kill() { cancelledSnaps++; } }) }],
          update() { scrollUpdates++; },
        } },
      document: { getElementById: () => section, addEventListener(name, fn) { events.set(name, fn); } },
      location: { href: 'https://fixture.invalid/' + query + hash, hash },
      URL, AbortController, AbortSignal,
      requestAnimationFrame(fn) { frames.push(fn); },
      fetch: async () => ({ ok: false, status: 503 }),
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/social-insights.js'), 'utf8'), context);
    context.window.SNFXSocialInsights.mount();
    if (socialEnabled) {
      assert.equal(queue.hidden, !query.includes('draft-queue'));
      assert.equal(scheduling.hidden, !query.includes('scheduling'));
      assert.equal(host.hidden, !query.includes('insights'));
      assert.equal(queueMounts, query.includes('draft-queue') ? 1 : 0);
      assert.equal(reader.hidden, !query.includes('reader'));
      assert.equal(readerMounts, query.includes('reader') ? 1 : 0);
      assert.equal(research.hidden, !query.includes('research-learning'));
      assert.equal(researchMounts, query.includes('research-learning') ? 1 : 0);
    }
    assert.equal(scrolls, 0, 'wait for the authenticated section and selected dashboard to finish mounting');
    frames.splice(0).forEach(fn => fn());
    assert.equal(scrolls, expectedScroll, 'restore only an Insights deep link to the auth-hidden Social section');
    context.window.SNFXSocialInsights.mount();
    assert.equal(frames.length, 0, 'refreshing an existing mount must not jump the page again');
    if (expectedScroll) {
      refresh.get('refresh')();
      frames.splice(0).forEach(fn => fn());
      assert.equal(scrolls, 2, 'late pinned-layout refresh restores the initial destination');
      refresh.get('scrollEnd')?.();
      frames.splice(0).forEach(fn => fn());
      assert.equal(scrolls, 3, 'a queued carousel snap cannot take the deep link back to Systems');
      assert.equal(cancelledSnaps, 3, 'automatic snapping is cancelled before each initial alignment');
      assert.equal(scrollUpdates, 3, 'the scroll plugin sees the corrected position immediately');
      input.get('wheel')();
      refresh.get('scrollEnd')();
      frames.splice(0).forEach(fn => fn());
      assert.equal(scrolls, 3, 'user scrolling stops subsequent automatic alignment');
      assert.equal(cancelledSnaps, 3, 'user-driven carousel snapping is left alone');
    } else {
      assert.equal(refresh.size, 0, 'unrelated views never subscribe to layout-driven scrolling');
    }
    if (socialEnabled) events.get('snfx-auth')({ detail: { authenticated: false } });
    else assert.equal(events.has('snfx-auth'), false, 'disabled Social registers no listener');
    assert.equal(refresh.size, 0, 'auth teardown removes the global layout listener');
  }

  const listeners = new Map(), intervals = new Map(), events = [];
  let intervalId = 0;
  const dom = { visibilityState: 'visible', title: 'SNFX',
    addEventListener(name, fn) { listeners.set(name, fn); },
    getElementById(id) { return id === 'blogReaderPanel' ? { scrollTop: 0, scrollHeight: 1000, clientHeight: 600 }
      : { classList: { contains: () => true } }; },
  };
  const sandbox = { document: dom, location: { origin: 'https://fixture.invalid', pathname: '/', search: '', hash: '#blog' },
    window: { SNFXAnalyticsReady: true, dataLayer: events, addEventListener() {} },
    setInterval(fn) { const id = ++intervalId; intervals.set(id, fn); return id; },
    clearInterval(id) { intervals.delete(id); } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/site-analytics.js'), 'utf8'), sandbox);
  const tick = n => { for (let i = 0; i < n; i++) [...intervals.values()].forEach(fn => fn()); };
  listeners.get('snfx-article-open')({ detail: { id: 'private-draft', title: 'Private draft', published: false } });
  assert.equal(events.length, 0, 'draft previews never leave the site through the new tracker');
  listeners.get('snfx-article-open')({ detail: { id: 'public-article', title: 'Public article', published: true } });
  tick(29);
  assert.equal(events.filter(e => e[1] === 'blog_article_read').length, 0);
  dom.visibilityState = 'hidden'; tick(100);
  assert.equal(events.filter(e => e[1] === 'blog_article_read').length, 0, 'hidden time is not engaged reading');
  dom.visibilityState = 'visible'; tick(1);
  assert.equal(events.filter(e => e[1] === 'blog_article_read').length, 1);
  tick(100);
  assert.equal(events.filter(e => e[1] === 'blog_article_read').length, 1, 'one read per reader opening');
  listeners.get('snfx-article-close')();
  assert.equal(intervals.size, 0, 'close stops counting');
  assert.equal(events.at(-1)[2].page_location, 'https://fixture.invalid/#blog');
  sandbox.window.SNFXAnalyticsReady = false;
  const beforeReady = events.length;
  listeners.get('snfx-article-open')({ detail: { id: 'later-public', title: 'Later public', published: true } });
  tick(100);
  assert.equal(events.length, beforeReady, 'no independent tracker or queue is created before existing GA is configured');
  sandbox.window.SNFXAnalyticsReady = true;
  listeners.get('snfx-analytics-ready')();
  assert.equal(events.at(-1)[2].page_location, 'https://fixture.invalid/blog/later-public', 'a reader opened during GA bootstrap is tracked once ready');
  tick(5);
  listeners.get('snfx-article-open')({ detail: { id: 'other-public', title: 'Other public', published: true } });
  tick(25);
  assert.equal(events.filter(e => e[1] === 'blog_article_read').length, 1, 'switching articles resets the engaged time');
  listeners.get('snfx-article-close')();
  assert.equal(intervals.size, 0);
  console.log('Social insights: date boundaries, provider contracts, identity cache, credentials, visuals and engaged reading passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
