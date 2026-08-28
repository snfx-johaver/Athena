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
const { getPool, migrate, testConnection } = require('./db');
const { schedulePost, cancelPost, getQueueStats } = require('./queue');
const sessionGuard = require('../lib/sessionGuard');
const {
  DEFAULT_REDIS_HOST,
  DEFAULT_REDIS_PORT,
  resolveRedisHost,
  resolveRedisPort,
} = require('../lib/redisDefaults');
const embeddings = require('./embeddings');
const { encrypt, decrypt } = require('./crypto');
const LinkedInProvider = require('./providers/linkedinProvider');
const InstagramProvider = require('./providers/instagramProvider');
const formatter = require('../lib/linkedinFormatter');

const router = express.Router();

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

// ---- Helper: get or create social user from session ----
async function getOrCreateUser(session) {
  const db = getPool();
  const username = session.username;

  let result = await db.query(
    `SELECT * FROM social_users WHERE session_username = $1`, [username]
  );

  if (result.rows.length === 0) {
    result = await db.query(
      `INSERT INTO social_users (session_username, display_name) VALUES ($1, $2) RETURNING *`,
      [username, username]
    );
  }

  return result.rows[0];
}

// ---- Helper: get provider instances from settings ----
function getProviders() {
  const settings = loadSocialSettings();
  return {
    linkedin: new LinkedInProvider({
      clientId: settings.linkedin?.clientId || '',
      clientSecret: settings.linkedin?.clientSecret || '',
      redirectUri: settings.linkedin?.redirectUri || '',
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
];

function loadSocialSettings() {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      // Decrypt sensitive fields
      for (const [section, key] of SENSITIVE_FIELDS) {
        if (settings[section] && settings[section][key]) {
          settings[section][key] = decrypt(settings[section][key]);
        }
      }
      return settings;
    }
  } catch {}
  return {
    postgres: { host: '192.168.1.5', port: 9999, database: 'snfx', user: 'homeadmin', password: '' },
    redis: { host: DEFAULT_REDIS_HOST, port: DEFAULT_REDIS_PORT },
    linkedin: { clientId: '', clientSecret: '', redirectUri: '' },
    instagram: { clientId: '', clientSecret: '', redirectUri: '' },
    embeddings: { enabled: false, model: 'text-embedding-ada-002' },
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
router.get('/accounts', (req, res) => res.redirect('/admin#database'));
router.get('/admin', (req, res) => res.redirect('/admin#database'));

// ============================================================
// OAUTH ROUTES
// ============================================================

// LinkedIn OAuth start
router.get('/api/oauth/linkedin', (req, res) => {
  const providers = getProviders();
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const url = providers.linkedin.getAuthUrl(state);
  res.json({ url });
});

// LinkedIn OAuth callback
router.get('/api/oauth/linkedin/callback', async (req, res) => {
  try {
    const { code, state } = req.query;
    if (!code || state !== req.session.oauthState) {
      return res.status(400).json({ error: 'Invalid OAuth state' });
    }
    delete req.session.oauthState;

    const providers = getProviders();
    const tokens = await providers.linkedin.exchangeCode(code);
    const profile = await providers.linkedin.getProfile(tokens.accessToken);
    const user = await getOrCreateUser(req.session);
    const db = getPool();

    // Upsert account
    await db.query(
      `INSERT INTO social_accounts (user_id, provider, provider_account_id, account_name, access_token, refresh_token, token_expires_at, scopes)
       VALUES ($1, 'linkedin', $2, $3, $4, $5, NOW() + interval '1 second' * $6, $7)
       ON CONFLICT (user_id, provider, provider_account_id)
       DO UPDATE SET access_token = $4, refresh_token = $5, token_expires_at = NOW() + interval '1 second' * $6, scopes = $7, updated_at = NOW()`,
      [user.id, profile.id, profile.name, tokens.accessToken, tokens.refreshToken, tokens.expiresIn, tokens.scope || '']
    );

    res.redirect('/social/accounts?connected=linkedin');
  } catch (err) {
    console.error('[Social] LinkedIn OAuth error:', err.message);
    res.redirect('/social/accounts?error=linkedin_failed');
  }
});

// Instagram OAuth start
router.get('/api/oauth/instagram', (req, res) => {
  const providers = getProviders();
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const url = providers.instagram.getAuthUrl(state);
  res.json({ url });
});

// Instagram OAuth callback
router.get('/api/oauth/instagram/callback', async (req, res) => {
  try {
    const { code, state } = req.query;
    if (!code || state !== req.session.oauthState) {
      return res.status(400).json({ error: 'Invalid OAuth state' });
    }
    delete req.session.oauthState;

    const providers = getProviders();
    const tokens = await providers.instagram.exchangeCode(code);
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

    res.redirect('/social/accounts?connected=instagram');
  } catch (err) {
    console.error('[Social] Instagram OAuth error:', err.message);
    res.redirect('/social/accounts?error=instagram_failed');
  }
});

// ============================================================
// ACCOUNTS API
// ============================================================

router.get('/api/accounts', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const result = await db.query(
      `SELECT id, provider, account_name, token_expires_at, connected_at, metadata
       FROM social_accounts WHERE user_id = $1 ORDER BY connected_at DESC`,
      [user.id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/accounts/:id', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    await db.query(
      `DELETE FROM social_accounts WHERE id = $1 AND user_id = $2`,
      [req.params.id, user.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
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
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/posts', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const { content, htmlContent, platforms, scheduledAt, mediaUrls, postToBlog } = req.body;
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

    var post = null;
    // Create social post if any social platform selected
    if (socialPlatforms.length > 0) {
      const idempotencyKey = crypto.randomUUID();
      const result = await db.query(
        `INSERT INTO social_posts (user_id, content, media_urls, platforms, status, scheduled_at, idempotency_key, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [user.id, normalized.text, mediaUrls || [], socialPlatforms, scheduledAt ? 'scheduled' : 'draft', scheduledAt || null, idempotencyKey,
          JSON.stringify({ htmlContent: normalized.html })]
      );
      post = result.rows[0];

      // If scheduled, add to queue
      if (scheduledAt) {
        await schedulePost(post.id, scheduledAt, user.id);
      }
    }

    // Cross-post to blog (PostgreSQL)
    if (shouldBlog) {
      try {
        const title = normalized.text.split('\n')[0].substring(0, 80) || 'Social Post';
        const excerpt = normalized.text.substring(0, 150);
        const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90) + '-' + Date.now().toString(36);
        await db.query(
          `INSERT INTO blog_posts (user_id, title, slug, excerpt, content, published, published_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())`,
          [user.id, title, slug, excerpt, normalized.text, !scheduledAt, scheduledAt ? null : new Date()]
        );
      } catch (blogErr) {
        console.error('[Social] Blog cross-post error:', blogErr.message);
      }
    }

    res.status(201).json(post || { success: true, blog: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/api/posts/:id', async (req, res) => {
  try {
    const user = await getOrCreateUser(req.session);
    const db = getPool();
    const { content, htmlContent, platforms, scheduledAt, mediaUrls } = req.body;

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
        JSON.stringify({ htmlContent: normalized.html }), post.id]
    );

    // Re-schedule if needed
    if (scheduledAt) {
      await schedulePost(post.id, scheduledAt, user.id);
    }

    res.json(result.rows[0]);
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

    await db.query(
      `UPDATE social_posts SET metadata = COALESCE(metadata, '{}'::jsonb) - 'lastError', updated_at = NOW() WHERE id = $1`,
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
      `SELECT id, title, slug, excerpt, content, published, published_at, created_at, updated_at
       FROM blog_posts ORDER BY created_at DESC LIMIT 100`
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
      `INSERT INTO blog_posts (user_id, title, slug, excerpt, content, published, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [user.id, safeTitle, autoSlug, safeExcerpt, safeContent, !!published, published ? new Date() : null]
    );

    const post = result.rows[0];

    // Generate embedding if enabled
    const settings = loadSocialSettings();
    if (settings.embeddings?.enabled && safeContent) {
      try {
        await embeddings.embedBlogPost(post.id, safeTitle, safeContent, {
          localaiUrl: process.env.LOCALAI_BASE_URL,
          localaiKey: process.env.LOCALAI_API_KEY,
          embeddingModel: settings.embeddings.model,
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
    if (settings.embeddings?.enabled && safeContent) {
      try {
        await embeddings.embedBlogPost(req.params.id, safeTitle || result.rows[0].title, safeContent, {
          localaiUrl: process.env.LOCALAI_BASE_URL,
          localaiKey: process.env.LOCALAI_API_KEY,
          embeddingModel: settings.embeddings.model,
        });
      } catch (embErr) {
        console.warn('[Social] Embedding update failed:', embErr.message);
      }
    }

    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/blog/:id', async (req, res) => {
  try {
    const db = getPool();
    await embeddings.deleteEmbeddings('blog_post', req.params.id);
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

    const results = await embeddings.search(query, {
      localaiUrl: process.env.LOCALAI_BASE_URL,
      localaiKey: process.env.LOCALAI_API_KEY,
      embeddingModel: settings.embeddings.model,
    }, { sourceType, limit });

    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// STATUS ENDPOINT — live pool health check
// ============================================================
router.get('/api/status', async (req, res) => {
  const status = { postgres: false, redis: false, redisError: '', redisConfig: null, tables: false, counts: {} };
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
      } catch {}
    }
  } catch {}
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

router.get('/api/admin/settings', (req, res) => {
  const settings = loadSocialSettings();
  // Mask sensitive fields
  const masked = JSON.parse(JSON.stringify(settings));
  if (masked.postgres?.password) masked.postgres.password = '••••••••';
  if (masked.linkedin?.clientSecret) masked.linkedin.clientSecret = '••••••••';
  if (masked.instagram?.clientSecret) masked.instagram.clientSecret = '••••••••';
  res.json(masked);
});

router.put('/api/admin/settings', (req, res) => {
  try {
    const current = loadSocialSettings();
    const update = req.body;

    // Merge settings, preserving masked passwords
    if (update.postgres) {
      if (update.postgres.password === '••••••••') delete update.postgres.password;
      current.postgres = { ...current.postgres, ...update.postgres };
    }
    if (update.redis) {
      current.redis = { ...current.redis, ...update.redis };
    }
    if (update.linkedin) {
      if (update.linkedin.clientSecret === '••••••••') delete update.linkedin.clientSecret;
      current.linkedin = { ...current.linkedin, ...update.linkedin };
    }
    if (update.instagram) {
      if (update.instagram.clientSecret === '••••••••') delete update.instagram.clientSecret;
      current.instagram = { ...current.instagram, ...update.instagram };
    }
    if (update.embeddings !== undefined) {
      current.embeddings = { ...current.embeddings, ...update.embeddings };
    }

    saveSocialSettings(current);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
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

module.exports = { router, getProviders, loadSocialSettings, saveSocialSettings, htmlToLinkedInText };
