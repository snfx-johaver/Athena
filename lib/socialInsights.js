'use strict';

const crypto = require('node:crypto');
const { selectLinkedInAccount } = require('./socialAccountSelection');

const LINKEDIN_SCOPE = 'r_member_postAnalytics';
const METRICS = ['IMPRESSION', 'MEMBERS_REACHED', 'REACTION', 'COMMENT', 'RESHARE',
  'POST_SAVE', 'POST_SEND', 'LINK_CLICKS', 'FOLLOWER_GAINED_FROM_CONTENT',
  'PROFILE_VIEW_FROM_CONTENT', 'PREMIUM_CTA_CLICKS'];
const DAY = 86400000;

function reportingRange(days = '28', now = new Date()) {
  if (!['string', 'number'].includes(typeof days) || !['7', '28', '90'].includes(String(days))) {
    throw Object.assign(new Error('Choose a 7, 28 or 90 day reporting period'), { statusCode: 400 });
  }
  const count = Number(days);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const iso = time => new Date(time).toISOString().slice(0, 10);
  return {
    days: count, start: iso(end - count * DAY), end: iso(end - DAY),
    exclusiveEnd: iso(end), previousStart: iso(end - count * 2 * DAY),
    previousEnd: iso(end - (count + 1) * DAY),
  };
}

function serviceAccount(value) {
  let account;
  try { account = JSON.parse(value); } catch {
    throw Object.assign(new Error('Paste a valid Google service-account JSON key'), { statusCode: 400 });
  }
  if (!account || account.type !== 'service_account'
      || !/^[^@\s]+@[^@\s]+\.gserviceaccount\.com$/.test(account.client_email || '')
      || typeof account.private_key !== 'string' || account.private_key.length > 20000) {
    throw Object.assign(new Error('Use a Google service-account JSON key with an email and private key'), { statusCode: 400 });
  }
  try {
    const key = crypto.createPrivateKey(account.private_key);
    if (key.asymmetricKeyType !== 'rsa') throw new Error('Not RSA');
  } catch {
    throw Object.assign(new Error('The service-account private key is invalid'), { statusCode: 400 });
  }
  return { client_email: account.client_email, private_key: account.private_key, type: 'service_account' };
}

function updateAnalyticsSettings(current = {}, update = {}) {
  if (!update || typeof update !== 'object' || Array.isArray(update)
      || Object.keys(update).some(key => !['propertyId', 'serviceAccountJson', 'clearCredentials'].includes(key))) {
    throw Object.assign(new Error('Invalid analytics settings'), { statusCode: 400 });
  }
  const next = { ...current };
  if ('propertyId' in update) {
    if (typeof update.propertyId !== 'string' || !/^\d{1,20}$/.test(update.propertyId)) {
      throw Object.assign(new Error('Enter the numeric GA4 Property ID, not the G- tracking ID'), { statusCode: 400 });
    }
    next.propertyId = update.propertyId;
  }
  if ('clearCredentials' in update && typeof update.clearCredentials !== 'boolean') {
    throw Object.assign(new Error('Invalid credential removal request'), { statusCode: 400 });
  }
  if (update.clearCredentials) next.serviceAccountJson = '';
  if ('serviceAccountJson' in update) {
    if (typeof update.serviceAccountJson !== 'string' || update.serviceAccountJson.length > 30000) {
      throw Object.assign(new Error('The service-account key must be JSON text below 30 KB'), { statusCode: 400 });
    }
    if (update.serviceAccountJson.trim()) {
      if (update.clearCredentials) {
        throw Object.assign(new Error('Remove or replace credentials, not both'), { statusCode: 400 });
      }
      next.serviceAccountJson = JSON.stringify(serviceAccount(update.serviceAccountJson));
    }
  }
  if (next.serviceAccountJson && !next.propertyId) {
    throw Object.assign(new Error('Enter a GA4 Property ID before adding a report key'), { statusCode: 400 });
  }
  return next;
}

function publicAnalyticsSettings(settings = {}) {
  return { propertyId: settings.propertyId || '', credentialsConfigured: Boolean(settings.serviceAccountJson) };
}

class ReportError extends Error {
  constructor(state, message, status = null) {
    super(message);
    this.state = state;
    this.status = status;
  }
}

async function jsonRequest(fetchImpl, url, options, provider) {
  const response = await fetchImpl(url, {
    ...options, signal: AbortSignal.timeout(12000), redirect: 'error',
  });
  if (!response.ok) {
    const status = response.status;
    const state = status === 401 ? 'expired' : status === 403 ? 'permission_required'
      : status === 429 ? 'rate_limited' : 'error';
    const instruction = status === 401 ? 'Reconnect or replace the report credentials.'
      : status === 403 ? 'Grant read-only analytics access in the provider settings.'
        : status === 429 ? 'Reporting quota reached. Try again later.' : 'Try again or check the report configuration.';
    throw new ReportError(state, `${provider} returned HTTP ${status}. ${instruction}`, status);
  }
  try { return await response.json(); } catch (error) {
    if (error instanceof SyntaxError) throw new ReportError('error', `${provider} returned an invalid report.`);
    throw error;
  }
}

function numeric(value) {
  if (!['string', 'number'].includes(typeof value) || String(value).trim() === ''
      || !Number.isFinite(Number(value)) || Number(value) < 0) {
    throw new ReportError('error', 'The analytics provider returned an invalid metric.');
  }
  return Number(value);
}

function parseGoogleReport(report, dimensions, metrics) {
  if (!report || !Array.isArray(report.metricHeaders) || !Array.isArray(report.dimensionHeaders)
      || !metrics.every((name, i) => report.metricHeaders[i]?.name === name)
      || !dimensions.every((name, i) => report.dimensionHeaders[i]?.name === name)
      || (report.rows !== undefined && !Array.isArray(report.rows))) {
    throw new ReportError('error', 'Google Analytics returned an unexpected report shape.');
  }
  const rows = (report.rows || []).map(row => Object.fromEntries([
    ...dimensions.map((name, i) => {
      if (typeof row.dimensionValues?.[i]?.value !== 'string') throw new ReportError('error', 'Invalid report dimension.');
      return [name, row.dimensionValues[i].value];
    }),
    ...metrics.map((name, i) => [name, numeric(row.metricValues?.[i]?.value)]),
  ]));
  return {
    rows, truncated: Number(report.rowCount || 0) > rows.length,
    thresholded: report.metadata?.subjectToThresholding === true,
    sampled: Boolean(report.metadata?.samplingMetadatas?.length),
    timeZone: report.metadata?.timeZone || null,
  };
}

const exactFilter = (fieldName, value) => ({ filter: { fieldName, stringFilter: { matchType: 'EXACT', value } } });

async function googleInsights(settings, range, fetchImpl) {
  if (!settings.propertyId || !settings.serviceAccountJson) return {
    state: 'setup_required', message: 'Connect Google Analytics to explore your existing website history.',
  };
  if (!/^\d{1,20}$/.test(settings.propertyId)) throw new ReportError('error', 'The saved GA4 Property ID is invalid.');
  const account = serviceAccount(settings.serviceAccountJson);
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claim = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
    iss: account.client_email, scope: 'https://www.googleapis.com/auth/analytics.readonly',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  });
  const assertion = claim + '.' + crypto.sign('RSA-SHA256', Buffer.from(claim), account.private_key).toString('base64url');
  const token = await jsonRequest(fetchImpl, 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  }, 'Google authorization');
  if (typeof token.access_token !== 'string' || !token.access_token) throw new ReportError('error', 'Google returned no access token.');
  const ranges = [{ startDate: `${range.days}daysAgo`, endDate: 'yesterday' }];
  const specs = [
    { key: 'summary', dimensions: [], metrics: ['totalUsers', 'sessions', 'screenPageViews', 'engagementRate', 'averageSessionDuration'],
      dateRanges: [...ranges, { startDate: `${range.days * 2}daysAgo`, endDate: `${range.days + 1}daysAgo` }] },
    { key: 'daily', dimensions: ['date'], metrics: ['totalUsers', 'sessions', 'screenPageViews'], orderBys: [{ dimension: { dimensionName: 'date' } }] },
    { key: 'channels', dimensions: ['sessionDefaultChannelGroup'], metrics: ['sessions', 'totalUsers'] },
    { key: 'pages', dimensions: ['pagePath', 'pageTitle'], metrics: ['screenPageViews', 'totalUsers', 'userEngagementDuration'] },
    { key: 'devices', dimensions: ['deviceCategory'], metrics: ['sessions'] },
    { key: 'countries', dimensions: ['country'], metrics: ['totalUsers'] },
    { key: 'articles', dimensions: ['pagePath'], metrics: ['screenPageViews', 'totalUsers', 'userEngagementDuration'],
      dimensionFilter: { filter: { fieldName: 'pagePath', stringFilter: { matchType: 'BEGINS_WITH', value: '/blog/' } } } },
    { key: 'reads', dimensions: ['pagePath'], metrics: ['eventCount'], dimensionFilter: exactFilter('eventName', 'blog_article_read') },
    { key: 'hours', dimensions: ['dayOfWeek', 'hour'], metrics: ['sessions'] },
    { key: 'sources', dimensions: ['sessionSourceMedium'], metrics: ['sessions', 'totalUsers', 'engagementRate'] },
  ];
  const result = {};
  for (let offset = 0; offset < specs.length; offset += 5) {
    const batch = specs.slice(offset, offset + 5);
    const response = await jsonRequest(fetchImpl,
      `https://analyticsdata.googleapis.com/v1beta/properties/${settings.propertyId}:batchRunReports`, {
        method: 'POST', headers: { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: batch.map(spec => ({
          dateRanges: spec.dateRanges || ranges,
          dimensions: spec.dimensions.map(name => ({ name })), metrics: spec.metrics.map(name => ({ name })),
          limit: spec.key === 'hours' ? '168' : '100',
          orderBys: spec.orderBys || [{ metric: { metricName: spec.metrics[0] }, desc: true }],
          ...(spec.dimensionFilter ? { dimensionFilter: spec.dimensionFilter } : {}),
        })) }),
      }, 'Google Analytics');
    if (!Array.isArray(response.reports) || response.reports.length !== batch.length) {
      throw new ReportError('error', 'Google Analytics returned an incomplete report batch.');
    }
    batch.forEach((spec, i) => {
      const dimensions = spec.key === 'summary' ? ['dateRange'] : spec.dimensions;
      result[spec.key] = parseGoogleReport(response.reports[i], dimensions, spec.metrics);
    });
  }
  for (const article of result.articles.rows) {
    article.pageTitle = result.pages.rows.find(page => page.pagePath === article.pagePath)?.pageTitle || article.pagePath;
  }
  const propertyParts = result.summary.timeZone
    ? Object.fromEntries(new Intl.DateTimeFormat('en', {
      timeZone: result.summary.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date()).map(part => [part.type, part.value])) : null;
  const propertyDate = propertyParts ? `${propertyParts.year}-${propertyParts.month}-${propertyParts.day}` : null;
  return { state: 'ready', ...result, range: propertyDate
    ? reportingRange(range.days, new Date(propertyDate + 'T12:00:00Z')) : range };
}

function linkedinDate(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  return `(day:${day},month:${month},year:${year})`;
}

async function linkedinInsights(account, range, fetchImpl) {
  if (!account) return { state: 'not_connected', message: 'Connect your LinkedIn account in Admin.' };
  if (!String(account.scopes || '').split(/[\s,]+/).includes(LINKEDIN_SCOPE)) return {
    state: 'permission_required', message: 'LinkedIn posting is connected. Analytics needs app approval and a separate read permission.',
  };
  const expiry = new Date(account.token_expires_at).getTime();
  if (!account.access_token || !account.token_expires_at || !Number.isFinite(expiry) || expiry <= Date.now()) {
    return { state: 'expired', message: 'Reconnect LinkedIn in Admin to renew report access.' };
  }
  async function metric(queryType, aggregation, start, end) {
    const query = new URLSearchParams({ q: 'me', queryType, aggregation });
    // Rest.li record delimiters must remain literal, not form-encoded.
    const dateRange = `(start:${linkedinDate(start)},end:${linkedinDate(end)})`;
    const data = await jsonRequest(fetchImpl,
      'https://api.linkedin.com/rest/memberCreatorPostAnalytics?' + query + '&dateRange=' + dateRange, {
        headers: { Authorization: `Bearer ${account.access_token}`, 'LinkedIn-Version': '202610',
          'X-Restli-Protocol-Version': '2.0.0' },
      }, 'LinkedIn');
    if (!Array.isArray(data.elements) || data.elements.length > 1000
        || data.paging?.links?.some(link => link.rel === 'next')) {
      throw new ReportError('error', 'LinkedIn returned an incomplete or invalid analytics report.');
    }
    if (aggregation === 'TOTAL' && data.elements.length > 1) {
      throw new ReportError('error', 'LinkedIn returned multiple totals for one metric.');
    }
    return data.elements.map(item => {
      if (item.metricType !== queryType) throw new ReportError('error', 'LinkedIn returned an unexpected metric.');
      const date = item.dateRange?.start;
      if (aggregation === 'DAILY' && (!date || !Number.isInteger(date.year) || !Number.isInteger(date.month) || !Number.isInteger(date.day))) {
        throw new ReportError('error', 'LinkedIn returned an invalid daily report.');
      }
      return { value: numeric(item.count), ...(date ? {
        date: `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`,
      } : {}) };
    });
  }
  const totals = {}, daily = {}, unavailable = [], failures = [];
  const work = [
    ...METRICS.map(name => ({ name, aggregation: 'TOTAL', destination: totals })),
    ...['IMPRESSION', 'REACTION', 'COMMENT', 'RESHARE'].map(name => ({ name, aggregation: 'DAILY', destination: daily })),
    { name: 'previousImpressions', queryType: 'IMPRESSION', aggregation: 'TOTAL', destination: totals, previous: true },
  ];
  for (let i = 0; i < work.length; i += 3) {
    await Promise.all(work.slice(i, i + 3).map(async job => {
      try {
        const rows = await metric(job.queryType || job.name, job.aggregation,
          job.previous ? range.previousStart : range.start, job.previous ? range.start : range.exclusiveEnd);
        job.destination[job.name] = job.aggregation === 'TOTAL' ? rows[0]?.value ?? null : rows;
        if (!rows.length) unavailable.push(job.name);
      } catch (error) {
        if (!(error instanceof ReportError) || error.status < 500 || error.status >= 600) throw error;
        job.destination[job.name] = null;
        unavailable.push(job.name);
        failures.push({ metric: job.queryType || job.name, aggregation: job.aggregation,
          period: job.previous ? 'previous' : 'current', status: error.status, message: error.message });
      }
    }));
  }
  const report = { accountName: account.account_name, totals, daily, unavailable, failures,
    note: 'LinkedIn reports in UTC. Reactions, comments and reposts can differ from LinkedIn UI totals. Network split is not exposed.' };
  if (!METRICS.some(name => totals[name] !== null)
      && !Object.values(daily).some(rows => rows?.length)) {
    return { state: failures.length ? 'error' : 'no_data',
      message: failures.length ? 'No current LinkedIn measurements are available. ' + failures[0].message
        : 'LinkedIn returned no metric values for this period.', ...report };
  }
  return { state: failures.length ? 'partial' : 'ready',
    ...(failures.length ? { message: 'Some LinkedIn metric requests failed. Confirmed results are shown; failed values remain unavailable.' } : {}),
    ...report };
}

function createInsightsService({ getPool, loadSettings, fetchImpl = (...args) => fetch(...args), log = console.warn, now = () => new Date() }) {
  const cache = new Map();
  async function source(name, fn) {
    try { return await fn(); } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        log(`[Insights] ${name}: Report request exceeded its deadline`);
        return { state: 'error', message: `${name} reporting timed out. Try again later.` };
      }
      log(`[Insights] ${name}: ${error instanceof ReportError ? error.message : 'Report request failed'}`);
      return { state: error instanceof ReportError ? error.state : 'error',
        message: error instanceof ReportError ? error.message : `${name} reporting failed. Check access and try again.` };
    }
  }
  return {
    clear() { cache.clear(); },
    async report(username, days) {
      if (typeof username !== 'string' || !username.trim()) {
        throw Object.assign(new Error('An authenticated account is required'), { statusCode: 401 });
      }
      const range = reportingRange(days, now());
      const settings = loadSettings();
      const key = JSON.stringify([username, range.start, range.end,
        settings.linkedin?.sharedConnection === true, settings.linkedin?.sharedAccountId || '']);
      const saved = cache.get(key);
      if (saved && Date.now() - saved.at < saved.ttl) return saved.promise;
      const promise = (async () => {
        const [website, linkedin, publishing] = await Promise.all([
          source('Google Analytics', () => googleInsights(settings.analytics || {}, range, fetchImpl)),
          source('LinkedIn', async () => {
            const account = await selectLinkedInAccount(getPool(), username, settings,
              'a.account_name, a.access_token, a.scopes, a.token_expires_at');
            const report = await linkedinInsights(account, range, fetchImpl);
            for (const failure of report.failures || []) {
              log(`[Insights] LinkedIn ${failure.metric} ${failure.aggregation} (${failure.period}): HTTP ${failure.status}`);
            }
            return { ...report, accountName: account?.account_name || '' };
          }),
          source('Publishing', async () => {
            const result = await getPool().query(
              `SELECT p.status, COUNT(*)::int AS count FROM social_posts p
               JOIN social_users u ON u.id = p.user_id
               WHERE u.session_username = $1 AND p.created_at >= ($2::timestamp AT TIME ZONE 'UTC')
                 AND p.created_at < ($3::timestamp AT TIME ZONE 'UTC') GROUP BY p.status`, [username, range.start, range.exclusiveEnd]);
            return { state: 'ready', rows: result.rows };
          }),
        ]);
        return { range, generatedAt: now().toISOString(), website,
          linkedin: { ...linkedin, connectionScope: settings.linkedin?.sharedConnection === true ? 'shared' : 'personal' },
          publishing };
      })();
      if (cache.size >= 16) cache.delete(cache.keys().next().value);
      cache.set(key, { at: Date.now(), ttl: 300000, promise });
      try {
        const result = await promise;
        if ([result.website, result.linkedin, result.publishing].some(s => ['error', 'expired', 'rate_limited', 'partial'].includes(s.state))) {
          const entry = cache.get(key);
          if (entry?.promise === promise) entry.ttl = 30000;
        }
        return result;
      } catch (error) { cache.delete(key); throw error; }
    },
  };
}

module.exports = {
  reportingRange, updateAnalyticsSettings, publicAnalyticsSettings, serviceAccount,
  parseGoogleReport, googleInsights, linkedinInsights, createInsightsService, LINKEDIN_SCOPE,
};
