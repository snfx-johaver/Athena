'use strict';

/**
 * Social Media Scheduling Router
 * 
 * All routes are mounted under /social and require authentication.
 * Handles: OAuth flows, posts CRUD, scheduling, accounts, admin, embeddings.
 */

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const net = require('net');
const { getPool, migrate, testConnection, getOrCreateSocialUser } = require('./db');
const { schedulePost, cancelPost, getQueueStats, assertRetryable } = require('./queue');
const sessionGuard = require('../lib/sessionGuard');
const {
  DEFAULT_REDIS_HOST,
  DEFAULT_REDIS_PORT,
  resolveRedisHost,
  resolveRedisPort,
} = require('../lib/redisDefaults');
const embeddings = require('./embeddings');
const {
  DEFAULT_EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL,
  applyEmbeddingUpdate,
  createRebuildController,
  deriveEmbeddingState,
} = require('../lib/embeddingAdmin');
const { summariseOAuthAccount } = require('../lib/oauthAccountStatus');
const { selectLinkedInAccount } = require('../lib/socialAccountSelection');
const { countAtRiskSchedules, describeScheduleWarning } = require('../lib/socialTokenPreflight');
const { describeTokenError } = require('../lib/oauthTokenError');
const postOrder = require('../lib/postOrder');
const { encrypt, decrypt } = require('./crypto');
const LinkedInProvider = require('./providers/linkedinProvider');
const InstagramProvider = require('./providers/instagramProvider');
const formatter = require('../lib/linkedinFormatter');
const { validateLinkedInUrl } = require('../lib/linkedInUrl');
const {
  createInsightsService, updateAnalyticsSettings, publicAnalyticsSettings,
} = require('../lib/socialInsights');
const rateLimit = require('express-rate-limit');

const router = express.Router();
let readerAi = null;
let readerTubeQrReadiness = () => ({ available: false, reason: 'TinyTubeQR is unavailable.' });
function configureReaderTubeQrReadiness(reader) {
  if (typeof reader !== 'function') throw new TypeError('Reader TinyTubeQR readiness reader required');
  readerTubeQrReadiness = reader;
}
let readerTimeZone = () => 'UTC';
function configureReaderTimeZone(reader) {
  if (typeof reader !== 'function') throw new TypeError('Reader timezone reader required');
  readerTimeZone = reader;
}
let readerRefreshStatus = () => ({ available: false, error: 'Reader automatic refresh is not running.' });
function configureReaderAi(value) {
  if (!value || typeof value.transform !== 'function' || typeof value.errorResponse !== 'function') {
    throw new TypeError('Reader AI integration required');
  }
  readerAi = value;
}
function configureReaderRefreshStatus(value) {
  if (typeof value !== 'function') throw new TypeError('Reader refresh status required');
  readerRefreshStatus = value;
}
const embeddingRuntime = {
  indexing: false,
  lastError: '',
  lastRunAt: null,
  lastRun: null,
  promise: null,
};
const embeddingRebuildController = createRebuildController({
  runtime: embeddingRuntime,
  rebuild(config, limit) {
    return embeddings.rebuildSiteIndex(config, {
      limit,
      onError(source, err) {
        console.warn(
          `[Embeddings] Rebuild failed for ${source.sourceType}:${source.sourceId}:`,
          err.message
        );
      },
    });
  },
  logError(error) {
    console.error('[Embeddings] Rebuild failed:', error.message);
  },
});

// ---- Auth Middleware (applied to all routes in this router) ----
// --- SECURITY: This is the same guard server.js applies at the /social mount,
// deliberately kept here as defence in depth so the router is not safe only by
// virtue of how it happens to be mounted. It shares one definition of session
// validity with requireAuth (lib/sessionGuard.js): authenticated AND within the
// absolute 24h age cap. This gate previously checked only
// req.session.authenticated and omitted the cap, so a session used exclusively
// against /social/* kept refreshing its rolling 8h idle window and never
// expired. API requests get 401, page requests get redirected. ---
router.use(sessionGuard.requireAuthOrRedirect);
function readerEmbeddings() {
  const settings = loadSocialSettings();
  if (!settings.embeddings?.enabled) return null;
  const config = embeddingConfig(settings);
  return { model: config.embeddingModel || DEFAULT_EMBEDDING_MODEL,
    embed: (text, signal) => embeddings.generateEmbedding(text, config, { signal }) };
}
router.use('/api/reader', require('./reader').createReaderRouter({
  getPool,
  getUser: session => getOrCreateSocialUser(session?.username),
  getAi: () => readerAi,
  getRefreshStatus: () => readerRefreshStatus(),
  getTimeZone: () => readerTimeZone(),
  getTubeQrReadiness: () => readerTubeQrReadiness(),
  getEmbeddings: readerEmbeddings,
}));

// ---- Helper: get or create social user from session ----
async function getOrCreateUser(session) {
  return getOrCreateSocialUser(session && session.username);
}

// ---- Helper: get provider instances from settings ----
function getProviders() {
  const settings = loadSocialSettings();
  return {
    linkedin: new LinkedInProvider({
      clientId: settings.linkedin?.clientId || '',
      clientSecret: settings.linkedin?.clientSecret || '',
      redirectUri: settings.linkedin?.redirectUri || '',
      analyticsEnabled: settings.linkedin?.analyticsEnabled === true,
      profileAccess: settings.linkedin?.profileAccess || 'openid',
    }),
    instagram: new InstagramProvider({
      clientId: settings.instagram?.clientId || '',
      clientSecret: settings.instagram?.clientSecret || '',
      redirectUri: settings.instagram?.redirectUri || '',
    }),
  };
}

// ---- Settings persistence (stored in data/social-settings.json) ----
const SETTINGS_FILE = path.join(__dirname, '..', 'data', 'social-settings.json');

// Fields that get encrypted at rest
const SENSITIVE_FIELDS = [
  ['postgres', 'password'],
  ['linkedin', 'clientSecret'],
  ['instagram', 'clientSecret'],
  ['analytics', 'serviceAccountJson'],
];

function loadSocialSettings(strict = false) {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      // Decrypt sensitive fields
      for (const [section, key] of SENSITIVE_FIELDS) {
        if (settings[section] && settings[section][key]) {
          settings[section][key] = decrypt(settings[section][key]);
          if (strict && !settings[section][key]) throw new Error('Stored settings could not be decrypted');
        }
      }
      return settings;
    }
  } catch (error) {
    if (strict) throw error;
  }
  return {
    postgres: { host: process.env.PG_HOST || 'localhost', port: Number(process.env.PG_PORT) || 5432,
      database: process.env.PG_DATABASE || 'snfx', user: process.env.PG_USER || 'snfx', password: '' },
    redis: { host: DEFAULT_REDIS_HOST, port: DEFAULT_REDIS_PORT },
    linkedin: { clientId: '', clientSecret: '', redirectUri: '' },
    instagram: { clientId: '', clientSecret: '', redirectUri: '' },
    embeddings: {
      enabled: false,
      model: DEFAULT_EMBEDDING_MODEL,
      dimensions: DEFAULT_EMBEDDING_DIMENSIONS,
    },
  };
}

let readEmbeddingIntegrations = () => ({});

function configureEmbeddingIntegrations(reader) {
  if (typeof reader !== 'function') throw new TypeError('Social embedding integrations reader required');
  readEmbeddingIntegrations = reader;
}

function embeddingConfig(settings = loadSocialSettings(), db) {
  const { embeddingEndpoint, embeddingKey } = require('../lib/llamaConnection');
  const integrations = readEmbeddingIntegrations();
  return {
    db,
    baseUrl: embeddingEndpoint(integrations, process.env),
    apiKey: embeddingKey(integrations, process.env),
    embeddingModel: settings.embeddings?.model,
    embeddingDimensions: settings.embeddings?.dimensions,
  };
}

function saveSocialSettings(settings) {
  const dir = path.dirname(SETTINGS_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  // Encrypt sensitive fields before writing
  const toWrite = JSON.parse(JSON.stringify(settings));
  for (const [section, key] of SENSITIVE_FIELDS) {
    if (toWrite[section] && toWrite[section][key]) {
      toWrite[section][key] = encrypt(toWrite[section][key]);
    }
  }
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(toWrite, null, 2));
}

function publicLinkedInSettings(settings = {}) {
  return {
    clientId: settings.clientId || '', clientSecret: settings.clientSecret ? '••••••••' : '',
    redirectUri: settings.redirectUri || '', profileAccess: settings.profileAccess || 'openid',
    analyticsEnabled: settings.analyticsEnabled === true,
    sharedConnection: settings.sharedConnection === true,
  };
}

function htmlToLinkedInText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*\/p\s*>/gi, '\n\n')
    .replace(/<\s*\/h[1-6]\s*>/gi, '\n\n')
    .replace(/<\s*li[^>]*>/gi, '- ')
    .replace(/<\s*\/li\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeSocialContent(content, htmlContent) {
  const html = String(htmlContent || '').slice(0, 100000);
  const text = formatter.normalizeForLinkedIn(content || htmlToLinkedInText(html)).slice(0, 10000).trim();
  return { text, html: '' };
}

function normalizeBlogContent(content) {
  return formatter.normalizeForLinkedIn(content || '').slice(0, 100000);
}

function normalizeBlogTitle(title) {
  return formatter.normalizeForLinkedIn(title || '').slice(0, 200);
}

// A blog post id arrives from the client on the admin cross-post path, and it
// is the only thing that later tells the publish worker which row to write the
// LinkedIn URL back to. Nothing downstream re-checks it, so its shape is
// pinned here: a UUID or nothing.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validateBlogPostId(id) {
  const str = String(id || '').trim();
  return UUID_PATTERN.test(str) ? str : '';
}

/**
 * Decide the blog title and body for a post whose text is a LinkedIn post.
 *
 * LinkedIn has no title field: the header is simply the first line, which is
 * what linkedinFormatter.composeLinkedInPost puts there. So a composed text
 * already carries its title, and storing the whole thing as the blog body
 * repeats the header as the body's opening line -- the bug splitLinkedInPost
 * was added to fix.
 *
 * When the caller ALSO sends a title, the two agree for any client that
 * composed its text (the scheduler and the admin editor both do). If they do
 * not agree, the caller sent a body that was never composed, and splitting it
 * would silently discard its first line -- so the whole text is kept as the
 * body instead. An absent title falls back to the derivation, which is what
 * every caller before this field existed relied on.
 */
function resolveBlogTitleAndContent(text, suppliedTitle) {
  const parts = formatter.splitLinkedInPost(text);
  const headline = formatter.normalizeForLinkedIn(suppliedTitle || '').split('\n')[0].trim();
  if (!headline) return { title: parts.title, content: parts.content };
  if (headline === parts.title) return { title: headline, content: parts.content };
  return { title: headline, content: formatter.normalizeForLinkedIn(text) };
}

async function createBlogCrossPost(db, {
  userId, text, title, mediaUrls, scheduledAt, linkedInUrl,
}) {
  const resolved = resolveBlogTitleAndContent(text, title);
  const blogTitle = resolved.title.substring(0, 80) || 'Social Post';
  const excerpt = formatter.deriveExcerpt(resolved.content);
  const slug = blogTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90)
    + '-' + Date.now().toString(36);
  const image = Array.isArray(mediaUrls) && mediaUrls.length ? String(mediaUrls[0]) : '';
  const result = await db.query(
    `INSERT INTO blog_posts (user_id, title, slug, excerpt, content, published, published_at, linkedin_url, metadata, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
             jsonb_set($9::jsonb, '{position}', to_jsonb(${postOrder.MIN_POSITION_SQL}), true), NOW(), NOW())
     RETURNING id`,
    [userId, blogTitle, slug, excerpt, resolved.content, !scheduledAt, scheduledAt ? null : new Date(),
      linkedInUrl, JSON.stringify(image ? { image } : {})]
  );
  if (!result.rows.length) throw new Error('Blog cross-post was not created');
  return result.rows[0].id;
}

function mapBlogPostRow(row) {
  return {
    ...row,
    title: normalizeBlogTitle(row.title),
    excerpt: formatter.normalizeForLinkedIn(row.excerpt || '').slice(0, 500),
    content: normalizeBlogContent(row.content),
  };
}

function serializeError(err) {
  // --- SECURITY: No stack trace here. This object is persisted into
  // post.metadata.lastError and returned to the client by
  // GET /api/posts/:id/error, so a stack would hand over absolute filesystem
  // paths and the internal module layout. Stacks belong in the server log. ---
  return {
    message: err.message || 'Unknown error',
    name: err.name || 'Error',
    cause: err.cause ? String(err.cause.message || err.cause) : '',
    at: new Date().toISOString(),
  };
}

function pingRedis({ host, port }, timeoutMs = 2500) {
  const redisHost = resolveRedisHost(host);
  const redisPort = resolveRedisPort(port);
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(redisPort, redisHost);
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => { sock.write('PING\r\n'); });
    sock.on('data', data => {
      const response = data.toString().trim();
      sock.destroy();
      if (response.includes('PONG')) resolve();
      else reject(new Error('Unexpected response: ' + response));
    });
    sock.on('timeout', () => { sock.destroy(); reject(new Error('Connection timed out')); });
    sock.on('error', err => { sock.destroy(); reject(err); });
  });
}

// ============================================================
// PAGE ROUTES — redirect to main site (social is now integrated)
// ============================================================

router.get('/', (req, res) => res.redirect('/#social'));
router.get('/dashboard', (req, res) => res.redirect('/#social'));
router.get('/composer', (req, res) => res.redirect('/#social'));
router.get('/calendar', (req, res) => res.redirect('/#social'));
// --- These hops used to drop the query string: '/social/accounts?connected=linkedin'
// arrived at '/admin#database' with the parameter gone, so the success message
// the OAuth callback thought it was sending has never once reached the page.
// The OAuth callbacks now redirect to /admin directly and do not depend on this
// hop, but anything else that links here deserves the parameter too. ---
function forwardQuery(req, target, category) {
  const qs = req.originalUrl.indexOf('?');
  const query = qs === -1 ? '' : req.originalUrl.slice(qs).split('#')[0];
  return `${target}${query}#integrations/${category}`;
}

router.get('/accounts', (req, res) => res.redirect(forwardQuery(req, '/admin', 'social')));
router.get('/admin', (req, res) => res.redirect(forwardQuery(req, '/admin', 'database')));

// ============================================================
// OAUTH CALLBACK GUARD
// ============================================================
//
// --- SECURITY: the previous guard was `if (!code || state !== req.session.oauthState)`.
// It had two independent faults.
//
//   1. It was BYPASSABLE. When the session held no oauthState — a session that
//      never started a flow, or one whose state had already been consumed —
//      req.session.oauthState is undefined. A request that simply omits the
//      state parameter makes req.query.state undefined too, and
//      `undefined !== undefined` is false, so the guard PASSED on any request
//      carrying a code. That is login-CSRF: a victim admin could be induced to
//      bind an attacker-controlled provider account to their own session,
//      after which the attacker's account is what this site publishes to.
//      Both sides must therefore be proven to be non-empty strings BEFORE they
//      are compared, and the state is consumed on every exit path so a value
//      cannot be replayed against a later attempt.
//
//   2. It DISCARDED the provider's own explanation. Providers signal failure by
//      redirecting back with ?error=&error_description= and NO code, which fell
//      into the `!code` branch and was reported as "Invalid OAuth state" — a
//      message that is wrong for that case and sends the reader after a
//      non-existent state bug. It also conflated a missing code with a state
//      mismatch, two genuinely different failures.
//
// express can hand back an array or an object for a repeated or bracketed query
// parameter, so the `typeof === 'string'` checks are load-bearing rather than
// decorative: without them a repeated ?state=a&state=b would reach the
// comparison as an array.
// ---

// Bound on the provider description echoed back through the URL.
const OAUTH_DETAIL_MAX = 200;

// A query parameter is only usable if express produced a single string for it.
// Arrays (repeated params) and objects (bracketed params) are treated as absent.
function firstString(value) {
  return typeof value === 'string' ? value : null;
}

// Strip control characters so nothing can inject line breaks into the server
// log. Not truncated: the full provider text is what makes the log useful.
function forLog(value) {
  const raw = firstString(value);
  if (!raw) return '';
  return raw.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
}

// --- SECURITY: `error` and `error_description` are attacker-influenceable text
// from a third party and are NEVER interpolated into HTML. They are bounded
// here, URI-encoded into a query parameter by URLSearchParams (so a '#', a CRLF
// or a quote cannot escape into the fragment, the header or the markup), and
// the admin page renders them with textContent. ---
function sanitizeOAuthCode(value) {
  const raw = firstString(value);
  if (!raw) return '';
  return raw.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
}

function sanitizeOAuthDetail(value) {
  const raw = firstString(value);
  if (!raw) return '';
  return raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, OAUTH_DETAIL_MAX);
}

/**
 * Pure verdict for an OAuth callback. Mirrors the shape of
 * lib/sessionGuard.evaluateSession: no I/O, so both providers share one
 * definition of "valid callback" and it can be exercised directly.
 *
 * @param {object} query        req.query
 * @param {*}      sessionState req.session.oauthState as it was BEFORE consumption
 */
function evaluateOAuthCallback(query, sessionState) {
  const q = query || {};

  // The provider's own failure comes first: when it redirects with an error
  // there is no code to validate, and its message is the only thing that
  // explains what happened. This path performs no privileged action — it only
  // reports — so surfacing it without a state match is safe.
  const rawError = firstString(q.error);
  if (rawError && rawError.trim()) {
    return {
      ok: false,
      reason: 'provider_error',
      code: sanitizeOAuthCode(rawError) || 'provider_error',
      detail: sanitizeOAuthDetail(q.error_description),
      logCode: forLog(rawError),
      logDetail: forLog(q.error_description) || 'provider supplied no error_description',
    };
  }

  const expected = firstString(sessionState);
  const received = firstString(q.state);
  if (!expected || !received || expected !== received) {
    return {
      ok: false,
      reason: 'invalid_state',
      code: 'invalid_state',
      detail: '',
      logCode: 'invalid_state',
      logDetail: !expected
        ? 'no OAuth state on the session (never started, or already consumed)'
        : !received
          ? 'callback carried no usable state parameter'
          : 'state did not match the session',
    };
  }

  const code = firstString(q.code);
  if (!code) {
    return {
      ok: false,
      reason: 'missing_code',
      code: 'missing_code',
      detail: '',
      logCode: 'missing_code',
      logDetail: 'provider returned neither an authorization code nor an error',
    };
  }

  return { ok: true, code };
}

// --- Failure must look like success: both are top-level browser navigations,
// so a `res.status(400).json(...)` dumped bare JSON into the address bar. Both
// now redirect to the admin page. Note the target is /admin directly rather
// than /social/accounts: that route redirects to '/admin#database' and DROPS
// the query string, so ?connected=linkedin never reached the page. ---
function oauthRedirect(params) {
  return `/admin?${new URLSearchParams(params).toString()}#integrations/social`;
}

function oauthFailureRedirect(provider, verdict) {
  const params = { oauth_error: verdict.code || 'oauth_failed', provider };
  if (verdict.detail) params.oauth_detail = verdict.detail;
  return oauthRedirect(params);
}

// ============================================================
// OAUTH ROUTES
// ============================================================

/**
 * Consume the single-use OAuth state, requiring it to have been minted for THIS
 * provider.
 *
 * --- SECURITY: the state used to be a bare string on one shared session key, so
 * a state minted by clicking "Link LinkedIn" was equally acceptable to the
 * Instagram callback and vice versa. Only one flow can be in flight per session,
 * so this is cross-flow confusion rather than a bypass -- an attacker still needs
 * the victim's own in-flight state value, which only exists in their URL bar --
 * but a state is a promise about WHICH flow it belongs to, and the guard was not
 * checking that half. Binding the provider costs nothing and removes the class. ---
 *
 * Deliberately kept OUT of evaluateOAuthCallback so that function's contract
 * (query, stateValue) is unchanged and its existing verdict tests still exercise
 * the real thing.
 *
 * Returns the usable state value, plus a `problem` string when the stored state
 * existed but was not usable. The caller logs `problem` so a refusal still names
 * the right cause -- a provider mismatch is not the same event as "no state on
 * the session", and reporting it as one is how a real defect gets investigated
 * as a phantom.
 *
 * @param {object} session  req.session
 * @param {string} provider the provider whose callback is running
 */
function consumeOAuthState(session, provider) {
  const stored = session ? session.oauthState : undefined;
  // Consume BEFORE any exit path. A state is single-use; leaving it on the
  // session after a failed attempt lets the same value be replayed later.
  if (session) delete session.oauthState;

  if (stored === undefined || stored === null) return { value: null, problem: null };

  // A bare string is the pre-scoping shape. Sessions are in-memory and a deploy
  // restarts the process, so this should only ever be a flow in flight across
  // the upgrade. Refusing is correct and costs the user one click of "Link".
  if (typeof stored !== 'object' || Array.isArray(stored)) {
    return { value: null, problem: 'stored state was not provider-scoped (pre-upgrade shape)' };
  }

  const storedProvider = firstString(stored.provider);
  const value = firstString(stored.value);
  if (!value) return { value: null, problem: 'stored state carried no usable value' };
  if (storedProvider !== provider) {
    return {
      value: null,
      problem: `state was minted for ${storedProvider || 'an unnamed provider'}, not ${provider}`,
    };
  }
  return { value, problem: null };
}

// LinkedIn OAuth start
router.get('/api/oauth/linkedin', (req, res) => {
  const providers = getProviders();
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = { provider: 'linkedin', value: state };
  const url = providers.linkedin.getAuthUrl(state);
  res.json({ url });
});

// LinkedIn OAuth callback
router.get('/api/oauth/linkedin/callback', async (req, res) => {
  const { value: expectedState, problem: stateProblem } = consumeOAuthState(req.session, 'linkedin');

  const verdict = evaluateOAuthCallback(req.query, expectedState);
  if (!verdict.ok) {
    console.error('[Social] LinkedIn OAuth callback rejected:', verdict.reason,
      '-', verdict.logCode, verdict.logDetail ? `- ${verdict.logDetail}` : '',
      stateProblem ? `- ${stateProblem}` : '');
    return res.redirect(oauthFailureRedirect('linkedin', verdict));
  }

  try {
    const providers = getProviders();
    const tokens = await providers.linkedin.exchangeCode(verdict.code);
    const profile = await providers.linkedin.getProfile(tokens.accessToken);
    const user = await getOrCreateUser(req.session);
    const db = getPool();

    // Upsert account
    const savedAccount = await db.query(
      `INSERT INTO social_accounts (user_id, provider, provider_account_id, account_name, access_token, refresh_token, token_expires_at, scopes)
       VALUES ($1, 'linkedin', $2, $3, $4, $5, NOW() + interval '1 second' * $6, $7)
       ON CONFLICT (user_id, provider, provider_account_id)
       DO UPDATE SET access_token = $4, refresh_token = $5, token_expires_at = NOW() + interval '1 second' * $6, scopes = $7, updated_at = NOW()
       RETURNING id`,
      [user.id, profile.id, profile.name, tokens.accessToken, tokens.refreshToken, tokens.expiresIn, tokens.scope || '']
    );

    const settings = loadSocialSettings(true);
    if (settings.linkedin?.sharedConnection === true) {
      if (!savedAccount.rows[0]?.id) throw new Error('LinkedIn connection was not selected');
      settings.linkedin.sharedAccountId = savedAccount.rows[0].id;
      saveSocialSettings(settings);
    }
    insights.clear();
    res.redirect(oauthRedirect({ connected: 'linkedin' }));
  } catch (err) {
    console.error('[Social] LinkedIn OAuth error:', err.message);
    // The log is unchanged and still authoritative. What the page gets is a
    // string WE authored, chosen by a closed-set lookup on the provider's error
    // code -- or '' when nothing matched, in which case oauthFailureRedirect
    // omits oauth_detail entirely and the outcome is byte-identical to before.
    res.redirect(oauthFailureRedirect('linkedin', {
      code: 'linkedin_failed',
      detail: describeTokenError(err),
    }));
  }
});

// Instagram OAuth start
router.get('/api/oauth/instagram', (req, res) => {
  const providers = getProviders();
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = { provider: 'instagram', value: state };
  const url = providers.instagram.getAuthUrl(state);
  res.json({ url });
});

// Instagram OAuth callback
router.get('/api/oauth/instagram/callback', async (req, res) => {
  // --- SECURITY: identical treatment to LinkedIn. Fixing one provider and
  // leaving the other is the same hole with a different name. ---
  const { value: expectedState, problem: stateProblem } = consumeOAuthState(req.session, 'instagram');

  const verdict = evaluateOAuthCallback(req.query, expectedState);
  if (!verdict.ok) {
    console.error('[Social] Instagram OAuth callback rejected:', verdict.reason,
      '-', verdict.logCode, verdict.logDetail ? `- ${verdict.logDetail}` : '',
      stateProblem ? `- ${stateProblem}` : '');
    return res.redirect(oauthFailureRedirect('instagram', verdict));
  }

  try {
    const providers = getProviders();
    const tokens = await providers.instagram.exchangeCode(verdict.code);
    const igAccount = await providers.instagram.getInstagramAccountId(tokens.accessToken);
    const user = await getOrCreateUser(req.session);
    const db = getPool();

    await db.query(
      `INSERT INTO social_accounts (user_id, provider, provider_account_id, account_name, access_token, token_expires_at, metadata)
       VALUES ($1, 'instagram', $2, $3, $4, NOW() + interval '1 second' * $5, $6)
       ON CONFLICT (user_id, provider, provider_account_id)
       DO UPDATE SET access_token = $4, token_expires_at = NOW() + interval '1 second' * $5, metadata = $6, updated_at = NOW()`,
      [user.id, igAccount.id, igAccount.username, tokens.accessToken, tokens.expiresIn,
       JSON.stringify({ pageId: igAccount.pageId, pageName: igAccount.pageName, picture: igAccount.picture })]
    );

    res.redirect(oauthRedirect({ connected: 'instagram' }));
  } catch (err) {
    console.error('[Social] Instagram OAuth error:', err.message);
    res.redirect(oauthFailureRedirect('instagram', { code: 'instagram_failed', detail: '' }));
  }
});

// ============================================================
// ACCOUNTS API
// ============================================================

router.get('/api/accounts', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const settings = loadSocialSettings(true);
    const shared = settings.linkedin?.sharedConnection === true;
    const result = await db.query(
      `SELECT id, provider, account_name, token_expires_at, connected_at, metadata
       FROM social_accounts WHERE ${shared
    ? "(user_id = $1 AND provider <> 'linkedin') OR (id = $2 AND provider = 'linkedin')"
    : 'user_id = $1'} ORDER BY connected_at DESC`,
      shared ? [user.id, settings.linkedin.sharedAccountId || null] : [user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[Social] Failed to load accounts:', err.message);
    res.status(500).json({ error: 'Accounts are temporarily unavailable' });
  }
});

router.delete('/api/accounts/:id', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const settings = loadSocialSettings(true);
    const shared = settings.linkedin?.sharedConnection === true
      && settings.linkedin.sharedAccountId === req.params.id;
    await db.query(
      `DELETE FROM social_accounts WHERE id = $1 AND ${shared ? "provider = 'linkedin'" : 'user_id = $2'}`,
      shared ? [req.params.id] : [req.params.id, user.id]
    );
    insights.clear();
    res.json({ success: true });
  } catch (err) {
    console.error('[Social] Failed to disconnect account:', err.message);
    res.status(500).json({ error: 'The account could not be disconnected' });
  }
});

// ============================================================
// POSTS API
// ============================================================

router.get('/api/posts', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const status = req.query.status || null;

    let sql = `SELECT * FROM social_posts WHERE user_id = $1`;
    const params = [user.id];

    if (status) {
      sql += ` AND status = $2`;
      params.push(status);
    }
    sql += ` ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 100`;

    const result = await db.query(sql, params);
    res.json(result.rows);
  } catch (err) {
    console.error('[Social] Failed to load posts:', err.message);
    res.status(500).json({ error: 'Posts are temporarily unavailable' });
  }
});

/**
 * Warnings to attach to a SUCCESSFUL create/update of a scheduled post.
 *
 * --- THE SILENCE THIS REPLACES ---
 * A post scheduled for a date after the access token dies is a failure that is
 * already certain and entirely invisible. Both numbers — the token's expiry and
 * the post's due date — are in hand right here, at the one moment when the
 * person who chose the date is present and can still choose another. Nothing
 * compared them. /api/status does compare them, for the admin badge, but a badge
 * is passive: it waits to be looked at, and by the time anyone looks the post
 * has usually already failed.
 *
 * --- WARN, NEVER REFUSE ---
 * This is called AFTER the row is written and its result rides alongside the
 * success. Scheduling a November post today and reconnecting before then is a
 * legitimate plan; rejecting it would invent an outage to prevent a hypothetical
 * one. Every decision about whether there is anything to say belongs to
 * describeScheduleWarning, which a unit suite can exercise; what stays here is
 * the query.
 *
 * --- WHY THE CATCH RETURNS [], AND WHY IT NO LONGER RETURNS IT SILENTLY ---
 * The row is already committed by the time this runs. A throw from the lookup
 * must not turn a saved post into a 500, so it cannot propagate, and failing
 * open is the right trade: scheduling must not break because a warning lookup
 * broke.
 *
 * But failing open silently is a different thing, and a worse one. If this
 * query ever stops working — a column rename, a migration, a permissions
 * change — the warning simply stops firing, and a dead check is
 * indistinguishable from a healthy token. That is the one failure mode here
 * with real consequences, because the LinkedIn re-authorisation is a manual
 * browser round trip nobody may get to in time. So the throw is LOGGED, with
 * the same '[Social]' prefix the OAuth and cross-post handlers use.
 *
 * The log is deliberately server-side only. Nothing reaches the composer,
 * because the two silences are not the same: an expiry we cannot parse is an
 * HONEST silence and describeScheduleWarning is right to say nothing about it,
 * whereas a query that threw is an ERROR currently wearing the same face. This
 * separates them for whoever reads the logs without inventing a UI state for
 * the case that does not need one.
 *
 * The honest reading of the return value is therefore "nothing to warn about"
 * and NOT "verified safe" — which is why the response field is named `warnings`
 * rather than anything that asserts a clean bill of health.
 */
async function scheduleWarningsFor(db, username, platforms, scheduledAt) {
  try {
    if (!scheduledAt) return [];
    if (!Array.isArray(platforms) || !platforms.includes('linkedin')) return [];
    const account = await selectLinkedInAccount(db, username, loadSocialSettings(true), 'a.token_expires_at');
    const warning = describeScheduleWarning(
      account?.token_expires_at || null,
      scheduledAt,
      'linkedin'
    );
    return warning ? [warning] : [];
  } catch (err) {
    console.error('[Social] Schedule-expiry warning lookup failed:', err && err.message ? err.message : err);
    return [];
  }
}

router.post('/api/posts', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const { content, htmlContent, platforms, scheduledAt, mediaUrls, postToBlog, title, linkedInUrl } = req.body;
    const normalized = normalizeSocialContent(content, htmlContent);

    // Filter out 'blog' from platforms array (handled separately)
    const socialPlatforms = (platforms || []).filter(p => p !== 'blog');
    const shouldBlog = postToBlog || (platforms || []).includes('blog');

    if (!normalized.text && (!mediaUrls || mediaUrls.length === 0)) {
      return res.status(400).json({ error: 'Content or media required' });
    }
    if (socialPlatforms.length === 0 && !shouldBlog) {
      return res.status(400).json({ error: 'At least one platform required' });
    }

    // --- SECURITY: same LinkedIn URL rule the admin editor applies, from the
    // one shared definition. Without it this path could store a value the admin
    // path would refuse -- and then silently blank on the next save there. ---
    const blogLinkedInUrl = validateLinkedInUrl(linkedInUrl);
    const composedTitle = normalizeBlogTitle(title);

    // The admin editor cross-posts an ALREADY-SAVED blog post and sends its id,
    // so the publish worker can write the LinkedIn URL back to it.
    let blogPostId = validateBlogPostId(req.body.blogPostId);

    // Cross-post to blog (PostgreSQL)
    //
    // ORDERING. This block used to run AFTER the social insert. It runs before
    // it now so the new blog row's id can go into social_posts.metadata in the
    // SAME insert, rather than in a follow-up UPDATE. The follow-up was the
    // other option and it has a real race: the statement immediately after the
    // social insert is schedulePost(), and /publish-now enqueues straight away,
    // so the worker can read the metadata before a follow-up UPDATE lands and
    // publish with nothing to link back to. The cost of reordering is that a
    // failing social insert can leave a blog post behind -- which is the same
    // row a blog-only post produces, and the artefact the author asked for, so
    // it is the better of the two failures.
    if (shouldBlog) {
      blogPostId = await createBlogCrossPost(db, {
        userId: user.id,
        text: normalized.text,
        title: composedTitle,
        mediaUrls,
        scheduledAt,
        linkedInUrl: blogLinkedInUrl,
      });
    }

    var post = null;
    // Create social post if any social platform selected
    if (socialPlatforms.length > 0) {
      const idempotencyKey = crypto.randomUUID();
      // title and linkedInUrl ride in metadata so the composer can repopulate
      // them on edit; social_posts has no column for either and needs none.
      const metadata = { htmlContent: normalized.html };
      if (composedTitle) metadata.title = composedTitle;
      if (blogLinkedInUrl) metadata.linkedInUrl = blogLinkedInUrl;
      if (blogPostId) metadata.blogPostId = blogPostId;
      const result = await db.query(
        `INSERT INTO social_posts (user_id, content, media_urls, platforms, status, scheduled_at, idempotency_key, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [user.id, normalized.text, mediaUrls || [], socialPlatforms, scheduledAt ? 'scheduled' : 'draft', scheduledAt || null, idempotencyKey,
          JSON.stringify(metadata)]
      );
      post = result.rows[0];

      // If scheduled, add to queue
      if (scheduledAt) {
        await schedulePost(post.id, scheduledAt, user.id);
      }
    }

    // Computed after the write, so a warning can never cost the author the
    // post they just composed. It rides ALONGSIDE the success, not instead of
    // it: the row below is returned whole so the composer can still read its id.
    const warnings = await scheduleWarningsFor(db, req.session && req.session.username, socialPlatforms, scheduledAt);

    res.status(201).json(post ? { ...post, warnings } : { success: true, blog: true, warnings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/api/posts/:id', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const {
      content, htmlContent, platforms, scheduledAt, mediaUrls, postToBlog, title, linkedInUrl,
    } = req.body;

    const existing = await db.query(
      `SELECT * FROM social_posts WHERE id = $1 AND user_id = $2`, [req.params.id, user.id]
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Post not found' });

    const post = existing.rows[0];
    if (post.status === 'published' || post.status === 'processing') {
      return res.status(400).json({ error: 'Cannot edit a post that is publishing or published' });
    }

    // Cancel existing schedule if any
    if (post.status === 'scheduled') {
      await cancelPost(post.id);
    }

    const normalized = normalizeSocialContent(content || post.content, htmlContent || post.metadata?.htmlContent || '');
    const newStatus = scheduledAt ? 'scheduled' : 'draft';
    // The metadata merge is `||`, so a key the client omits keeps its old value.
    // Title and LinkedIn URL are therefore written on every edit rather than
    // only when non-empty: an author who clears the field means to clear it,
    // and leaving the old value behind would make the composer repopulate
    // something the post no longer says.
    //
    // blogPostId is carried forward explicitly. This UPDATE replaces the whole
    // metadata document, so anything not named here is dropped -- and dropping
    // blogPostId would silently sever the link the publish worker uses to write
    // the LinkedIn URL back, for the entirely ordinary act of editing a post
    // before it goes out. Everything else is deliberately NOT carried forward:
    // lastError in particular should not survive an edit of the post that
    // caused it.
    const metadata = {
      htmlContent: normalized.html,
      title: normalizeBlogTitle(title),
      linkedInUrl: validateLinkedInUrl(linkedInUrl),
    };
    let blogPostId = validateBlogPostId(post.metadata && post.metadata.blogPostId);
    if (postToBlog && !blogPostId) {
      blogPostId = await createBlogCrossPost(db, {
        userId: user.id,
        text: normalized.text,
        title: metadata.title,
        mediaUrls: mediaUrls || post.media_urls,
        scheduledAt,
        linkedInUrl: metadata.linkedInUrl,
      });
    }
    if (blogPostId) metadata.blogPostId = blogPostId;
    const result = await db.query(
      `UPDATE social_posts
       SET content = $1,
           platforms = $2,
           scheduled_at = $3,
           media_urls = $4,
           status = $5,
           metadata = (COALESCE(metadata, '{}'::jsonb) - 'lastError') || $6::jsonb,
           updated_at = NOW()
       WHERE id = $7 RETURNING *`,
      [normalized.text, platforms || post.platforms, scheduledAt || null, mediaUrls || post.media_urls, newStatus,
        JSON.stringify(metadata), post.id]
    );

    // Re-schedule if needed
    if (scheduledAt) {
      await schedulePost(post.id, scheduledAt, user.id);
    }

    // Same reasoning as the create route, and here for the same reason it is
    // there: rescheduling an existing post past the expiry is the identical
    // certain failure arriving through the other door.
    const warnings = await scheduleWarningsFor(
      db, req.session && req.session.username, platforms || post.platforms, scheduledAt
    );

    res.json({ ...result.rows[0], warnings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/posts/:id', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();

    const existing = await db.query(
      `SELECT * FROM social_posts WHERE id = $1 AND user_id = $2`, [req.params.id, user.id]
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Post not found' });

    if (existing.rows[0].status === 'scheduled') {
      await cancelPost(req.params.id);
    }

    await db.query(`DELETE FROM social_posts WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Retry a failed post
router.post('/api/posts/:id/retry', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();

    const existing = await db.query(
      `SELECT * FROM social_posts WHERE id = $1 AND user_id = $2`, [req.params.id, user.id]
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Post not found' });
    const post = existing.rows[0];
    if (!['failed', 'scheduled', 'draft'].includes(post.status)) {
      return res.status(400).json({ error: 'Only failed, scheduled, or draft posts can be retried' });
    }
    if (post.status === 'scheduled') {
      await cancelPost(post.id);
    }

    assertRetryable(post.id);
    await db.query(
      `UPDATE social_posts SET metadata = COALESCE(metadata, '{}'::jsonb) - 'lastError' - 'moduleInterrupted', updated_at = NOW() WHERE id = $1`,
      [post.id]
    );

    // Schedule immediately
    await schedulePost(req.params.id, new Date().toISOString(), user.id);
    res.json({ success: true, message: 'Post queued for retry' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Publish now (skip scheduling)
router.post('/api/posts/:id/publish-now', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();

    const existing = await db.query(
      `SELECT * FROM social_posts WHERE id = $1 AND user_id = $2`, [req.params.id, user.id]
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Post not found' });

    const post = existing.rows[0];
    if (post.status === 'published' || post.status === 'processing') {
      return res.status(400).json({ error: 'Post already publishing or published' });
    }

    if (post.status === 'scheduled') {
      await cancelPost(post.id);
    }

    assertRetryable(post.id);
    if (post.metadata?.moduleInterrupted === true) {
      await db.query(
        `UPDATE social_posts SET metadata = COALESCE(metadata, '{}'::jsonb) - 'moduleInterrupted', updated_at = NOW() WHERE id = $1`,
        [post.id],
      );
    }
    await schedulePost(post.id, new Date().toISOString(), user.id);
    res.json({ success: true, message: 'Post queued for immediate publishing' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// PUBLISH LOGS
// ============================================================

router.get('/api/posts/:id/logs', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();

    // Verify post belongs to user
    const post = await db.query(
      `SELECT id FROM social_posts WHERE id = $1 AND user_id = $2`, [req.params.id, user.id]
    );
    if (post.rows.length === 0) return res.status(404).json({ error: 'Post not found' });

    const logs = await db.query(
      `SELECT * FROM publish_logs WHERE post_id = $1 ORDER BY created_at DESC`, [req.params.id]
    );
    res.json(logs.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/api/posts/:id/error', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();

    const postResult = await db.query(
      `SELECT id, content, media_urls, platforms, status, scheduled_at, published_at, metadata, created_at, updated_at
       FROM social_posts WHERE id = $1 AND user_id = $2`,
      [req.params.id, user.id]
    );
    if (postResult.rows.length === 0) return res.status(404).json({ error: 'Post not found' });

    const logs = await db.query(
      `SELECT id, platform, status, provider_post_id, error_message, attempt_number, published_at, created_at
       FROM publish_logs WHERE post_id = $1 ORDER BY created_at DESC LIMIT 25`,
      [req.params.id]
    );

    const post = postResult.rows[0];
    res.json({
      post,
      diagnostics: {
        latestError: post.metadata?.lastError || null,
        logs: logs.rows,
        validation: {
          hasContent: !!String(post.content || '').trim(),
          platforms: post.platforms || [],
          mediaUrls: post.media_urls || [],
          scheduledAt: post.scheduled_at,
        },
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// CALENDAR API
// ============================================================

router.get('/api/calendar', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const { start, end } = req.query;

    let sql = `SELECT id, content, platforms, status, scheduled_at, published_at, media_urls
               FROM social_posts WHERE user_id = $1`;
    const params = [user.id];

    if (start) {
      sql += ` AND COALESCE(scheduled_at, created_at) >= $${params.length + 1}`;
      params.push(start);
    }
    if (end) {
      sql += ` AND COALESCE(scheduled_at, created_at) <= $${params.length + 1}`;
      params.push(end);
    }
    sql += ` ORDER BY COALESCE(scheduled_at, created_at) ASC`;

    const result = await db.query(sql, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// MEDIA UPLOAD
// ============================================================

router.post('/api/upload', async (req, res) => {
  try {
    const { image } = req.body; // base64 data URL
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'No image provided' });
    }

    // Parse data URL
    const match = image.match(/^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/i);
    if (!match) return res.status(400).json({ error: 'Invalid image format' });

    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const buffer = Buffer.from(match[2], 'base64');

    // Limit size (10MB)
    if (buffer.length > 10 * 1024 * 1024) {
      return res.status(400).json({ error: 'Image too large (max 10MB)' });
    }

    const filename = `social-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const uploadDir = path.join(__dirname, '..', 'public', 'uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

    fs.writeFileSync(path.join(uploadDir, filename), buffer);
    res.json({ url: `/uploads/${filename}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// BLOG API (PostgreSQL)
// ============================================================

router.get('/api/blog', async (req, res) => {
  try {
    const db = getPool();
    const result = await db.query(
      `SELECT id, title, slug, excerpt, content, published, published_at, created_at, updated_at, metadata
       FROM blog_posts ${postOrder.ORDER_BY_SQL} LIMIT 100`
    );
    res.json(result.rows.map(mapBlogPostRow));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/blog', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const { title, slug, excerpt, content, published } = req.body;
    const safeTitle = normalizeBlogTitle(title);
    const safeContent = normalizeBlogContent(content);
    const safeExcerpt = formatter.normalizeForLinkedIn(excerpt || '').slice(0, 500);

    if (!safeTitle) return res.status(400).json({ error: 'Title required' });

    const autoSlug = slug || safeTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

    const result = await db.query(
      `INSERT INTO blog_posts (user_id, title, slug, excerpt, content, published, published_at, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7,
               jsonb_build_object('position', ${postOrder.MIN_POSITION_SQL})) RETURNING *`,
      [user.id, safeTitle, autoSlug, safeExcerpt, safeContent, !!published, published ? new Date() : null]
    );

    const post = result.rows[0];

    // Generate embedding if enabled
    const settings = loadSocialSettings();
    if (settings.embeddings?.enabled && safeContent) {
      try {
        await embeddings.embedBlogPost(post.id, safeTitle, safeContent, embeddingConfig(settings, db), {
          slug: post.slug,
          published: post.published,
          ownerUsername: req.session.username,
          updatedAt: post.updated_at,
        });
      } catch (embErr) {
        console.warn('[Social] Embedding generation failed:', embErr.message);
      }
    }

    res.status(201).json(post);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/api/blog/:id', async (req, res) => {
  try {
    const db = getPool();
    const { title, slug, excerpt, content, published } = req.body;
    const safeTitle = title === undefined ? undefined : normalizeBlogTitle(title);
    const safeContent = content === undefined ? undefined : normalizeBlogContent(content);
    const safeExcerpt = excerpt === undefined ? undefined : formatter.normalizeForLinkedIn(excerpt).slice(0, 500);

    const result = await db.query(
      `UPDATE blog_posts SET title = COALESCE($1, title), slug = COALESCE($2, slug),
       excerpt = COALESCE($3, excerpt), content = COALESCE($4, content),
       published = COALESCE($5, published),
       published_at = CASE WHEN $5 = true AND published_at IS NULL THEN NOW() ELSE published_at END,
       updated_at = NOW()
       WHERE id = $6 RETURNING *`,
      [safeTitle, slug, safeExcerpt, safeContent, published, req.params.id]
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'Blog post not found' });

    // Update embedding
    const settings = loadSocialSettings();
    if (settings.embeddings?.enabled && result.rows[0].content) {
      try {
        const post = result.rows[0];
        await embeddings.embedBlogPost(req.params.id, post.title, post.content, embeddingConfig(settings, db), {
          slug: post.slug,
          published: post.published,
          ownerUsername: req.session.username,
          updatedAt: post.updated_at,
        });
      } catch (embErr) {
        console.warn('[Social] Embedding update failed:', embErr.message);
      }
    } else if (!settings.embeddings?.enabled) {
      await embeddings.deleteEmbeddings('blog_post', req.params.id, { db });
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/blog/:id', async (req, res) => {
  try {
    const db = getPool();
    await embeddings.deleteEmbeddings('blog_post', req.params.id, { db });
    await db.query(`DELETE FROM blog_posts WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// EMBEDDINGS / SEARCH API
// ============================================================

router.post('/api/search', async (req, res) => {
  try {
    const { query, sourceType, limit } = req.body;
    if (!query) return res.status(400).json({ error: 'Query required' });

    const settings = loadSocialSettings();
    if (!settings.embeddings?.enabled) {
      return res.status(400).json({ error: 'Embeddings not enabled' });
    }

    const results = await embeddings.search(query, embeddingConfig(settings), {
      sourceType,
      limit,
      username: req.session.username,
      isAdmin: true,
    });

    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// STATUS ENDPOINT — live pool health check
// ============================================================
router.get('/api/status', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const status = {
    postgres: false, redis: false, redisError: '', redisConfig: null,
    tables: false, counts: {}, countsError: false,
    linkedin: summariseOAuthAccount(null),
    linkedinReporting: { state: 'not_linked' },
    linkedinScheduledAtRisk: null,
    embeddings: {
      state: 'disabled',
      enabled: false,
      indexedSources: 0,
      totalSources: 0,
      indexedChunks: 0,
      legacyRows: 0,
      sourceCounts: {},
      model: '',
      dimensions: 0,
      lastError: embeddingRuntime.lastError,
      lastRunAt: embeddingRuntime.lastRunAt,
      lastRun: embeddingRuntime.lastRun,
    },
  };
  try {
    const db = getPool();
    const client = await db.connect();
    await client.query('SELECT 1');
    client.release();
    status.postgres = true;
    // Check if tables exist
    const tables = await db.query(
      `SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename IN ('social_users','social_posts','social_accounts')`
    );
    status.tables = tables.rows.length === 3;
    // Get counts if tables exist
    if (status.tables) {
      try {
        const posts = await db.query('SELECT COUNT(*) FROM social_posts');
        const accounts = await db.query('SELECT COUNT(*) FROM social_accounts');
        status.counts = {
          posts: parseInt(posts.rows[0].count, 10),
          accounts: parseInt(accounts.rows[0].count, 10),
        };
      } catch (err) {
        status.countsError = true;
        console.error('[Social] Failed to load status counts:', err.message);
      }

      // LinkedIn OAuth, for the badge in the admin Database panel.
      //
      // --- SECURITY: account_name and token_expires_at ONLY. access_token and
      // refresh_token live in this table and must never leave the server; the
      // column list here is the first of the two guards, summariseOAuthAccount
      // building its result field by field is the second. ---
      //
      // Shared mode is explicitly pinned in Admin; otherwise retain ownership.
      // Status never creates an account or falls back to another connection.
      try {
        const settings = loadSocialSettings(true);
        const linkedin = await selectLinkedInAccount(db, req.session?.username, settings,
          'a.account_name, a.token_expires_at, a.scopes');
        status.linkedin = { ...summariseOAuthAccount(linkedin),
          connectionScope: settings.linkedin?.sharedConnection === true ? 'shared' : 'personal' };
        status.linkedinReporting = {
          state: !linkedin ? 'not_linked'
            : status.linkedin.state === 'unknown_expiry' ? 'unavailable'
            : !status.linkedin.connected ? 'expired'
              : String(linkedin.scopes || '').split(/[\s,]+/).includes('r_member_postAnalytics')
                ? 'granted' : 'permission_required',
        };

        // --- THE SCHEDULED POST THAT OUTLIVES ITS TOKEN ---
        //
        // A post enqueued today for a date after the token dies is a failure
        // that is ALREADY CERTAIN and completely invisible: scheduling
        // succeeds, the badge is green because the token is live today, and
        // the first symptom is a publish error weeks later. Both numbers are
        // sitting in this database and nothing compared them.
        //
        // null means CANNOT TELL and is the only value assigned outside the
        // helper. Every decision — including "the expiry itself is unreadable,
        // so no count is possible" — belongs to countAtRiskSchedules, which a
        // unit suite can actually exercise. A query that throws leaves the
        // initialised null in place. 0 is a claim that nothing is at risk, and
        // a failed count has not earned it; the badge renders null as silence.
        try {
          const due = await db.query(
            `SELECT p.scheduled_at
               FROM social_posts p
               JOIN social_users u ON u.id = p.user_id
              WHERE u.session_username = $1
                AND p.status = 'scheduled'
                AND p.scheduled_at IS NOT NULL
                AND 'linkedin' = ANY(p.platforms)`,
            [req.session && req.session.username]
          );
          status.linkedinScheduledAtRisk = countAtRiskSchedules(
            status.linkedin.expiresAt,
            due.rows.map(r => r.scheduled_at)
          );
        } catch (error) {
          console.error('[Social] Failed to check scheduled token risk:', error.message);
        }
      } catch (error) {
        console.error('[Social] Failed to check LinkedIn connection:', error.message);
        status.linkedin = { state: 'unavailable' };
        status.linkedinReporting = { state: 'unavailable' };
      }

      const settings = loadSocialSettings();
      status.embeddings.enabled = settings.embeddings?.enabled === true;
      status.embeddings.model = String(settings.embeddings?.model || DEFAULT_EMBEDDING_MODEL);
      status.embeddings.dimensions = Number.parseInt(
        settings.embeddings?.dimensions,
        10
      ) || DEFAULT_EMBEDDING_DIMENSIONS;
      if (status.embeddings.enabled) {
        try {
          const embeddingStatus = await embeddings.getStatus(embeddingConfig(settings, db));
          Object.assign(status.embeddings, embeddingStatus);
        } catch (err) {
          status.embeddings.lastError = err.message || 'Embedding status unavailable';
        }
      }
      status.embeddings.state = deriveEmbeddingState({
        enabled: status.embeddings.enabled,
        indexing: embeddingRuntime.indexing,
        lastError: status.embeddings.lastError,
        status: status.embeddings,
      });
    }
  } catch (error) {
    console.error('[Social] Failed to check storage and LinkedIn status:', error.message);
    status.linkedin = { state: 'unavailable' };
    status.linkedinReporting = { state: 'unavailable' };
  }
  // Redis check from persisted social settings
  try {
    const settings = loadSocialSettings();
    const redis = settings.redis || {};
    status.redisConfig = {
      host: resolveRedisHost(process.env.REDIS_HOST, redis.host),
      port: resolveRedisPort(process.env.REDIS_PORT, redis.port),
    };
    await pingRedis(status.redisConfig, 1500);
    status.redis = true;
  } catch (err) {
    status.redisError = err.message || 'Redis unavailable';
  }
  res.json(status);
});

// ============================================================
// ADMIN API
// ============================================================

const insights = createInsightsService({ getPool, loadSettings: () => loadSocialSettings(true) });
const insightsLimiter = rateLimit({
  windowMs: 60000, max: 20, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many report requests. Try again in a minute.' },
});
router.get('/api/insights', insightsLimiter, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    res.json(await insights.report(req.session.username, req.query.days || '28'));
  } catch (error) {
    console.warn('[Insights] Request failed:', error.statusCode === 400 ? error.message : 'Configuration or reporting error');
    res.status(error.statusCode || 500).json({ error: error.statusCode === 400
      ? error.message : 'Reports could not be loaded. Try again.' });
  }
});

router.get('/api/insights/settings', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const settings = loadSocialSettings(true);
    res.json({ ...publicAnalyticsSettings(settings.analytics),
      linkedinAnalyticsEnabled: settings.linkedin?.analyticsEnabled === true });
  } catch {
    console.warn('[Insights] Stored report access settings could not be read');
    res.status(500).json({ error: 'Stored report access settings could not be read.' });
  }
});

router.put('/api/insights/settings', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid report access settings' });
    }
    const settings = loadSocialSettings(true);
    const { linkedinAnalyticsEnabled, ...analytics } = req.body || {};
    if (linkedinAnalyticsEnabled !== undefined && typeof linkedinAnalyticsEnabled !== 'boolean') {
      return res.status(400).json({ error: 'Invalid LinkedIn analytics preference' });
    }
    settings.analytics = updateAnalyticsSettings(settings.analytics, analytics);
    if (linkedinAnalyticsEnabled !== undefined) {
      settings.linkedin = { ...settings.linkedin, analyticsEnabled: linkedinAnalyticsEnabled };
    }
    saveSocialSettings(settings);
    insights.clear();
    res.json({ ...publicAnalyticsSettings(settings.analytics),
      linkedinAnalyticsEnabled: settings.linkedin?.analyticsEnabled === true });
  } catch (error) {
    console.warn('[Insights] Settings rejected:', error.statusCode === 400 ? error.message : 'Storage failed');
    res.status(error.statusCode || 500).json({ error: error.statusCode === 400
      ? error.message : 'Analytics settings could not be saved.' });
  }
});

router.get('/api/admin/settings', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  let settings;
  try { settings = loadSocialSettings(true); } catch {
    console.warn('[Social] Stored settings could not be read');
    return res.status(500).json({ error: 'Stored social settings could not be read.' });
  }
  // Mask sensitive fields
  const masked = JSON.parse(JSON.stringify(settings));
  if (masked.postgres?.password) masked.postgres.password = '••••••••';
  masked.linkedin = publicLinkedInSettings(settings.linkedin);
  if (masked.instagram?.clientSecret) masked.instagram.clientSecret = '••••••••';
  if (masked.analytics) masked.analytics = publicAnalyticsSettings(settings.analytics);
  res.json(masked);
});

router.put('/api/admin/settings', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    let current;
    try { current = loadSocialSettings(true); } catch {
      console.warn('[Social] Stored settings could not be read before saving');
      return res.status(500).json({ error: 'Stored social settings could not be read. Nothing was written.' });
    }
    const update = req.body;
    let embeddingsRebuildStarted = false;
    if (update.linkedin !== undefined
        && (!update.linkedin || typeof update.linkedin !== 'object' || Array.isArray(update.linkedin))) {
      return res.status(400).json({ error: 'Invalid LinkedIn settings' });
    }
    if (update.linkedin && ['clientId', 'clientSecret', 'redirectUri'].some(key =>
      update.linkedin[key] !== undefined && typeof update.linkedin[key] !== 'string')) {
      return res.status(400).json({ error: 'LinkedIn credentials must be text' });
    }
    if (update.linkedin?.profileAccess !== undefined
        && !['openid', 'basic'].includes(update.linkedin.profileAccess)) {
      return res.status(400).json({ error: 'Choose OpenID Connect or Community Management profile access' });
    }
    if (update.linkedin?.analyticsEnabled !== undefined && typeof update.linkedin.analyticsEnabled !== 'boolean') {
      return res.status(400).json({ error: 'Invalid LinkedIn analytics preference' });
    }
    if (update.linkedin?.sharedConnection !== undefined && typeof update.linkedin.sharedConnection !== 'boolean') {
      return res.status(400).json({ error: 'Invalid LinkedIn connection scope' });
    }
    if (update.linkedin && Object.hasOwn(update.linkedin, 'sharedAccountId')) {
      return res.status(400).json({ error: 'Share your current connection using the connection scope setting' });
    }

    // Merge settings, preserving masked passwords
    if (update.postgres) {
      if (update.postgres.password === '••••••••') delete update.postgres.password;
      current.postgres = { ...current.postgres, ...update.postgres };
    }
    if (update.redis) {
      current.redis = { ...current.redis, ...update.redis };
    }
    if (update.linkedin) {
      if (update.linkedin.sharedConnection === true && current.linkedin?.sharedConnection !== true) {
        const account = await selectLinkedInAccount(getPool(), req.session.username, current, 'a.id');
        current.linkedin = { ...current.linkedin, sharedAccountId: account?.id || '' };
      }
      if (update.linkedin.sharedConnection === false) {
        delete current.linkedin?.sharedAccountId;
      }
      if (update.linkedin.clientSecret === '••••••••') delete update.linkedin.clientSecret;
      current.linkedin = { ...current.linkedin, ...update.linkedin };
    }
    if (update.instagram) {
      if (update.instagram.clientSecret === '••••••••') delete update.instagram.clientSecret;
      current.instagram = { ...current.instagram, ...update.instagram };
    }
    if (update.embeddings !== undefined) {
      const result = await applyEmbeddingUpdate({
        current: current.embeddings,
        update: update.embeddings,
        runtime: embeddingRuntime,
        probe(next, text) {
          return embeddings.generateEmbedding(text, embeddingConfig({ embeddings: next }));
        },
        persist(next) {
          current.embeddings = next;
          saveSocialSettings(current);
        },
        startRebuild(next) {
          embeddingRebuildController.start(embeddingConfig({ embeddings: next }), 100);
        },
      });
      embeddingsRebuildStarted = result.rebuildStarted;
    } else {
      saveSocialSettings(current);
    }

    if (update.linkedin) insights.clear();
    res.json({
      success: true,
      embeddingsRebuildStarted,
      ...(update.linkedin ? { linkedin: publicLinkedInSettings(current.linkedin) } : {}),
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.post('/api/admin/embeddings/rebuild', (req, res) => {
  const settings = loadSocialSettings();
  if (!settings.embeddings?.enabled) {
    return res.status(409).json({ error: 'Enable embeddings before rebuilding' });
  }
  const limit = Math.min(Number.parseInt(req.body?.limit, 10) || 500, 500);
  if (!embeddingRebuildController.start(embeddingConfig(settings), limit)) {
    return res.status(409).json({ error: 'Embedding rebuild already in progress' });
  }
  return res.status(202).json({ started: true });
});

router.post('/api/admin/test-db', async (req, res) => {
  try {
    // Use body params if provided (from form), else fall back to saved settings
    const settings = loadSocialSettings();
    const pgOpts = req.body?.host ? req.body : settings.postgres;
    // If password is masked placeholder, use the saved one
    if (pgOpts.password === '••••••••' || pgOpts.password === '(unchanged)') {
      pgOpts.password = settings.postgres?.password || '';
    }
    const result = await testConnection(pgOpts);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/api/admin/queue-stats', async (req, res) => {
  try {
    const stats = await getQueueStats();
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
  router,
  getReaderAi: () => readerAi,
  getReaderEmbeddings: readerEmbeddings,
  configureEmbeddingIntegrations,
  configureReaderAi,
  configureReaderRefreshStatus,
  configureReaderTimeZone,
  configureReaderTubeQrReadiness,
  getReaderTimeZone: () => readerTimeZone(),
  getProviders,
  loadSocialSettings,
  saveSocialSettings,
  htmlToLinkedInText,
  // Exported so tests/social-oauth-callback.js can assert the verdict directly
  // as well as through real HTTP, the way social-auth-boundary.js does with
  // sessionGuard.evaluateSession.
  evaluateOAuthCallback,
  // Exported for the same reason: provider scoping is a security property, so it
  // is asserted directly rather than only inferred from HTTP behaviour.
  consumeOAuthState,
  OAUTH_DETAIL_MAX,
  // Exported so tests/blog-scheduler-alignment.js can assert the title
  // resolution directly. The rule -- supplied title wins, derived title is the
  // fallback -- is the whole point of the shared blog fields, and asserting it
  // through HTTP would need a live Postgres the unit suite does not have.
  resolveBlogTitleAndContent,
  createBlogCrossPost,
};
