'use strict';

/**
 * SNFX Data Access Layer (DAL)
 * 
 * PostgreSQL is the SINGLE source of truth for:
 *   - Users (admin_users table)
 *   - Blog posts (blog_posts table)
 *   - Audit log (audit_log table)
 *   - Logs, social data, publish logs
 * 
 * JSON files are ONLY used for:
 *   - content.json (site content/layout)
 *   - settings.json (site settings)
 * 
 * Usage:
 *   const dal = require('./migrate/dal');
 *   await dal.init();
 *   const posts = await dal.posts.list();
 */

const { Pool } = require('pg');
const { createHash } = require('node:crypto');
const bcrypt = require('bcrypt');
const formatter = require('../lib/linkedinFormatter');
const postOrder = require('../lib/postOrder');
const postGallery = require('../lib/postGallery');
const { createFrostActionStore } = require('../lib/frostActionStore');
const boardFramework = require('../lib/boardFramework');

let pool = null;
let pgAvailable = false;

// ---- PostgreSQL Pool ----
function getPool() {
  if (pool) return pool;
  pool = new Pool({
    host: process.env.PG_HOST || '127.0.0.1',
    port: parseInt(process.env.PG_PORT || '5432', 10),
    database: process.env.PG_DATABASE || 'snfx',
    user: process.env.PG_USER || 'snfx',
    password: process.env.PG_PASSWORD || '',
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  pool.on('error', (err) => {
    console.error('[DAL] Pool error:', err.message);
    pgAvailable = false;
  });

  return pool;
}

// ---- Initialization ----
async function init() {
  try {
    const db = getPool();
    await db.query('SELECT 1');
    pgAvailable = true;
    console.log('[DAL] PostgreSQL connected');
  } catch (err) {
    pgAvailable = false;
    console.error('[DAL] PostgreSQL unavailable — application cannot start:', err.message);
    throw err;
  }
  return { pgAvailable };
}

// ---- USERS (admin_users table) ----
const users = {
  async getByUsername(username) {
    const { rows } = await getPool().query(
      'SELECT id, username, password_hash, role, allowed_emails, created_at, updated_at, must_change_credentials, credential_version FROM admin_users WHERE username = $1',
      [username]
    );
    return rows[0] || null;
  },

  async rotateCredentials(user, newUsername, newPassword) {
    const hash = newPassword ? await bcrypt.hash(newPassword, 12) : user.password_hash;
    const { rows } = await getPool().query(
      `UPDATE admin_users SET username = $1, password_hash = $2,
         must_change_credentials = FALSE, credential_version = credential_version + 1, updated_at = NOW()
       WHERE id = $3 AND credential_version = $4
       RETURNING username, credential_version`,
      [newUsername || user.username, hash, user.id, user.credential_version]
    );
    if (!rows[0]) throw new Error('Credentials changed concurrently; sign in again');
    return rows[0];
  },

  async verifyPassword(username, password) {
    const user = await users.getByUsername(username);
    if (!user) return null;
    const valid = await bcrypt.compare(password, user.password_hash);
    return valid ? user : null;
  },

  async list() {
    const { rows } = await getPool().query(
      'SELECT id, username, role, created_at, must_change_credentials FROM admin_users ORDER BY created_at, username'
    );
    return rows;
  },

  async createUser(username, password, role = 'admin', mustChangeCredentials = false) {
    const hash = await bcrypt.hash(password, 12);
    const { rows } = await getPool().query(
      `INSERT INTO admin_users (username, password_hash, role, must_change_credentials)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (username) DO NOTHING
       RETURNING id, username, role, created_at`,
      [username, hash, role, mustChangeCredentials]
    );
    return rows[0] || null;
  },

  async updatePassword(username, newPassword) {
    const hash = await bcrypt.hash(newPassword, 12);
    await getPool().query(
      'UPDATE admin_users SET password_hash = $1, updated_at = NOW() WHERE username = $2',
      [hash, username]
    );
  },

  async updateUsername(oldUsername, newUsername) {
    await getPool().query(
      'UPDATE admin_users SET username = $1, updated_at = NOW() WHERE username = $2',
      [newUsername, oldUsername]
    );
  },

  async getAllowedEmails(username) {
    const { rows } = await getPool().query(
      'SELECT allowed_emails FROM admin_users WHERE username = $1',
      [username]
    );
    if (rows.length === 0) return [];
    return rows[0].allowed_emails || [];
  },

  async addAllowedEmail(username, email) {
    const { rowCount } = await getPool().query(
      `UPDATE admin_users 
       SET allowed_emails = allowed_emails || $1::jsonb, updated_at = NOW()
       WHERE id = (SELECT id FROM admin_users WHERE role = 'admin'
         ORDER BY (username = $2) DESC, created_at, id LIMIT 1)`,
      [JSON.stringify([{ email, addedAt: new Date().toISOString() }]), username]
    );
    if (rowCount !== 1) throw new Error('No local administrator is available to own this linked account');
  },

  async removeAllowedEmail(username, email) {
    await getPool().query(
      `UPDATE admin_users SET allowed_emails = COALESCE(
        (SELECT jsonb_agg(entry) FROM jsonb_array_elements(allowed_emails) entry
          WHERE lower(btrim(entry->>'email')) <> $1), '[]'::jsonb), updated_at = NOW()
       WHERE allowed_emails @> $2::jsonb`,
      [email, JSON.stringify([{ email }])]
    );
  },

  async ensureAdmin() {
    // Create default admin if no users exist
    const { rows } = await getPool().query('SELECT COUNT(*) as count FROM admin_users');
    if (parseInt(rows[0].count) === 0) {
      // --- SECURITY: Fail closed. This previously fell back to a password
      // literal committed to this repository, so a fresh database silently
      // seeded a publicly-known admin credential and booted normally, with only
      // a warning on stdout that nobody reads. Refusing to start is the correct
      // outcome: it affects a first install only, and the alternative is an
      // internet-facing admin account whose password is on GitHub. ---
      const defaultPw = process.env.INITIAL_ADMIN_PASSWORD;
      if (!defaultPw) {
        throw new Error(
          'INITIAL_ADMIN_PASSWORD must be set to seed the first admin account. ' +
          'Set it in .env, start once, then change the password in the admin panel.'
        );
      }
      const username = process.env.INITIAL_ADMIN_USERNAME || 'admin';
      if (!/^[A-Za-z0-9_.-]{1,50}$/.test(username) || defaultPw.length < 8
        || Buffer.byteLength(defaultPw, 'utf8') > 72) {
        throw new Error('Initial username must be 1-50 safe characters and INITIAL_ADMIN_PASSWORD must be 8-72 UTF-8 bytes');
      }
      await users.createUser(username, defaultPw, 'admin', true);
      console.log(`[DAL] Default admin user created: ${username}`);
    }
  },

  async getAllAllowedEmails() {
    // Get all allowed emails across all admin users
    const { rows } = await getPool().query(
      'SELECT allowed_emails FROM admin_users'
    );
    const all = [];
    for (const row of rows) {
      if (Array.isArray(row.allowed_emails)) {
        all.push(...row.allowed_emails);
      }
    }
    return all;
  },

  // The account a Microsoft email is linked to; ambiguous links return null. When the link records the
  // Microsoft issuer and subject, a different identity with the same email returns { mismatch: true }.
  async getLinkedAdmin(email, identity = null) {
    const { rows } = await getPool().query(
      `SELECT id, username, credential_version, must_change_credentials,
          (SELECT jsonb_agg(entry) FROM jsonb_array_elements(allowed_emails) AS entry
            WHERE lower(btrim(entry->>'email')) = $1) AS entries
        FROM admin_users
        WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(allowed_emails) AS entry
          WHERE lower(btrim(entry->>'email')) = $1) LIMIT 2`,
      [email]
    );
    if (rows.length !== 1) return null;
    const { entries, ...account } = rows[0];
    const bound = entries.filter(entry => entry.microsoftSubject);
    if (bound.length && !bound.some(entry => identity && entry.microsoftSubject === identity.subject
        && entry.microsoftIssuer === identity.issuer)) return { mismatch: true };
    return account;
  },

  async isAdminAllowedEmail(email) {
    const { rows } = await getPool().query(
      `SELECT EXISTS (
        SELECT 1 FROM admin_users
        CROSS JOIN LATERAL jsonb_array_elements(allowed_emails) AS entry
        WHERE role = 'admin' AND lower(btrim(entry->>'email')) = $1
      ) AS allowed`,
      [email]
    );
    return rows[0].allowed;
  },
};

// ---- BLOG POSTS ----
// A blog post is deliberately shaped exactly like a LinkedIn post: a picture,
// a header and the body text. LinkedIn has no title field — its "header" is
// just the first line of the post text — so `title` here is what becomes that
// first line when the post is published to LinkedIn (see
// formatter.composeLinkedInPost). `excerpt` is never authored; it is derived
// from the content so the editor has no field LinkedIn lacks.
function mapPostRow(row) {
  const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const content = formatter.normalizeForLinkedIn(row.content || '');
  return {
    id: row.id,
    title: formatter.normalizeForLinkedIn(row.title || ''),
    excerpt: formatter.normalizeForLinkedIn(row.excerpt || '') || formatter.deriveExcerpt(content),
    content: content,
    image: metadata.image || '',
    // Same allow-list as `image` above (same-origin /uploads/... or https:),
    // via the shared validator -- these are admin-written today, but String()
    // alone would preserve a javascript:/data: payload intact into an
    // <img>/<source> context. One URL rule, no second path around it. Absent
    // (rather than empty-string) when unset or invalid, so the front end's
    // `post.imageWebp ?` stays a clean presence check and an invalid stored
    // value degrades to "no variant" -- the PNG -- not a broken source.
    ...(postGallery.isPostImageUrl(metadata.imageWebp) ? { imageWebp: postGallery.normalizePostImageUrl(metadata.imageWebp) } : {}),
    ...(postGallery.isPostImageUrl(metadata.imageWebpThumb) ? { imageWebpThumb: postGallery.normalizePostImageUrl(metadata.imageWebpThumb) } : {}),
    // Site-only inline images. Read through the shared validator rather than
    // handed out raw: metadata is a jsonb document that predates every rule in
    // postGallery.js, so an entry stored before a rule tightened must not reach
    // an <img src> just because it is already on disk.
    gallery: postGallery.readGallery(metadata.gallery),
    linkedInUrl: row.linkedin_url || '',
    date: row.published_at ? row.published_at.toISOString().split('T')[0] : row.created_at.toISOString().split('T')[0],
    published: row.published,
    // Explicit list position, stored in metadata rather than a column of its
    // own -- see lib/postOrder.js for why. Null on a post that has never been
    // reordered; the ordering treats that as "last".
    position: postOrder.positionFrom(row.metadata),
  };
}

// The picture lives in the existing `metadata` JSONB column rather than a new
// column so no schema migration is needed on the deployed database. The inline
// gallery lives there for the same reason and under the same discipline.
//
// PATCH BY KEY. Both writers below merge this fragment into the stored
// document (`metadata || $7::jsonb`), so a key that is absent HERE is a key the
// write leaves alone. That is the entire mechanism protecting a caller that
// knows nothing about a field from destroying it -- adding a key
// unconditionally would silently convert "I did not mention it" into "delete
// it". Every key must therefore be guarded by hasOwnProperty, and a fragment
// with no keys at all must be null rather than '{}' so the COALESCE in the SQL
// has something to fall through on.
function postMetadataPatch(post) {
  const patch = {};
  if (Object.prototype.hasOwnProperty.call(post, 'image')) {
    patch.image = String(post.image || '');
  }
  if (Object.prototype.hasOwnProperty.call(post, 'gallery')) {
    patch.gallery = postGallery.readGallery(post.gallery);
  }
  return Object.keys(patch).length ? JSON.stringify(patch) : null;
}

const posts = {
  async list() {
    const { rows } = await getPool().query(`
      SELECT id, title, slug, excerpt, content, linkedin_url, published,
             published_at, created_at, updated_at, metadata
      FROM blog_posts
      ${postOrder.ORDER_BY_SQL}
    `);
    return rows.map(mapPostRow);
  },

  async get(id) {
    const { rows } = await getPool().query(
      'SELECT * FROM blog_posts WHERE id = $1', [id]
    );
    if (rows.length === 0) return null;
    return mapPostRow(rows[0]);
  },

  async getIndexSource(id) {
    const { rows } = await getPool().query(
      `SELECT bp.id, bp.title, bp.slug, bp.content, bp.published, bp.updated_at,
              su.session_username AS owner_username
         FROM blog_posts bp
         LEFT JOIN social_users su ON su.id = bp.user_id
        WHERE bp.id = $1`,
      [id]
    );
    return rows[0] || null;
  },

  async create(post) {
    const id = post.id || require('crypto').randomUUID();
    const title = formatter.normalizeForLinkedIn(post.title || '');
    const content = formatter.normalizeForLinkedIn(post.content || '');
    // A new post lands at the TOP, which is what "newest first" used to do for
    // free. MIN - 1 keeps that without renumbering the table.
    //
    // jsonb_set MERGES into the caller's metadata rather than replacing it, so
    // the picture and anything else postMetadataPatch() supplies survives and
    // the post simply gains a position alongside it.
    const { rows } = await getPool().query(`
      INSERT INTO blog_posts (id, title, slug, excerpt, content, linkedin_url, published, published_at, metadata, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
              jsonb_set(COALESCE($9::jsonb, '{}'::jsonb), '{position}', to_jsonb(${postOrder.MIN_POSITION_SQL}), true),
              NOW(), NOW())
      RETURNING id
    `, [
      id,
      title,
      slugify(title),
      formatter.deriveExcerpt(content),
      content,
      post.linkedInUrl || '',
      !!post.published,
      post.date || new Date().toISOString().split('T')[0],
      postMetadataPatch(post),
    ]);
    return { id: rows[0].id, ...post };
  },

  async update(id, data) {
    const title = Object.prototype.hasOwnProperty.call(data, 'title') ? formatter.normalizeForLinkedIn(data.title || '') : null;
    const content = Object.prototype.hasOwnProperty.call(data, 'content') ? formatter.normalizeForLinkedIn(data.content || '') : null;
    // Derived, so it can never drift from the content it summarises.
    const excerpt = content === null ? null : formatter.deriveExcerpt(content);
    await getPool().query(`
      UPDATE blog_posts SET
        title = COALESCE($2, title),
        excerpt = COALESCE($3, excerpt),
        content = COALESCE($4, content),
        linkedin_url = COALESCE($5, linkedin_url),
        published = COALESCE($6, published),
        metadata = COALESCE(metadata, '{}'::jsonb) || COALESCE($7::jsonb, '{}'::jsonb),
        updated_at = NOW()
      WHERE id = $1
    `, [
      id,
      title,
      excerpt,
      content,
      data.linkedInUrl,
      data.published,
      postMetadataPatch(data),
    ]);
  },

  /**
   * Move a post one place up or down the list.
   *
   * The whole read-decide-write cycle runs inside one transaction: two admins
   * clicking at the same time would otherwise both compute their new order
   * from the same starting list and the second write would quietly undo the
   * first. The SELECT takes FOR UPDATE so the second caller waits for the
   * first to commit and then re-reads the order it is actually moving within.
   *
   * Positions are rewritten densely (1..N) rather than swapped — see
   * lib/postOrder.js for why.
   */
  async move(id, direction) {
    if (!postOrder.isDirection(direction)) {
      return { moved: false, reason: 'bad_direction' };
    }
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(`
        SELECT id FROM blog_posts
        ${postOrder.ORDER_BY_SQL}
        FOR UPDATE
      `);
      const verdict = postOrder.reorderIds(rows.map(r => r.id), id, direction);
      if (!verdict.moved) {
        await client.query('ROLLBACK');
        return { moved: false, reason: verdict.reason };
      }
      await client.query(`
        UPDATE blog_posts
           SET metadata = jsonb_set(COALESCE(blog_posts.metadata, '{}'::jsonb), '{position}', to_jsonb(seq.pos), true),
               updated_at = NOW()
          FROM (SELECT * FROM unnest($1::uuid[], $2::int[]) AS t(id, pos)) AS seq
         WHERE blog_posts.id = seq.id
           AND COALESCE(blog_posts.metadata, '{}'::jsonb)->'position' IS DISTINCT FROM to_jsonb(seq.pos)
      `, [verdict.ids, postOrder.positionsFor(verdict.ids)]);
      await client.query('COMMIT');
      return { moved: true, reason: 'ok', from: verdict.from, to: verdict.to, order: verdict.ids };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  },

  async delete(id) {
    await getPool().query('DELETE FROM blog_posts WHERE id = $1', [id]);
  },
};

// ---- AUDIT LOG ----
const audit = {
  async log(username, action, details, ip) {
    try {
      await getPool().query(
        'INSERT INTO audit_log (username, action, details, ip) VALUES ($1, $2, $3, $4)',
        [username || null, action, details ? JSON.stringify(details) : null, ip || null]
      );
      return true;
    } catch (err) {
      console.error('[DAL] Audit log write failed:', err.message);
      return false;
    }
  },

  // Entries written under a linked Microsoft login email (before one account was enforced) are shown
  // as the account that owns the link. The stored rows are never rewritten.
  async linkedLoginAccounts() {
    const { rows } = await getPool().query(
      `SELECT lower(btrim(entry->>'email')) AS email, array_agg(DISTINCT username) AS usernames
         FROM admin_users CROSS JOIN LATERAL jsonb_array_elements(allowed_emails) AS entry
        WHERE btrim(coalesce(entry->>'email', '')) <> ''
        GROUP BY 1 HAVING count(DISTINCT id) = 1`
    );
    return new Map(rows.map(row => [row.email, row.usernames[0]]));
  },

  async list({ limit = 100, offset = 0, action, username } = {}) {
    let query = 'SELECT * FROM audit_log WHERE 1=1';
    const params = [];
    let idx = 1;
    const linked = await audit.linkedLoginAccounts();

    if (action) {
      query += ` AND action = $${idx++}`;
      params.push(action);
    }
    if (username) {
      const names = [username, ...[...linked].filter(([, account]) => account === username).map(([email]) => email)];
      query += ` AND lower(username) = ANY($${idx++}::text[])`;
      params.push(names.map(name => name.toLowerCase()));
    }

    // Get total count
    const countQuery = query.replace('SELECT *', 'SELECT COUNT(*) as total');
    const { rows: countRows } = await getPool().query(countQuery, params);
    const total = parseInt(countRows[0].total);

    query += ` ORDER BY timestamp DESC LIMIT $${idx++} OFFSET $${idx++}`;
    params.push(limit, offset);

    const { rows } = await getPool().query(query, params);
    const entries = rows.map(row => {
      const account = typeof row.username === 'string' ? linked.get(row.username.trim().toLowerCase()) : undefined;
      return account && account !== row.username ? { ...row, username: account, recorded_username: row.username } : row;
    });
    return { entries, total };
  },

  async delete(id) {
    const { rowCount } = await getPool().query('DELETE FROM audit_log WHERE id = $1', [id]);
    return rowCount;
  },

  async clear() {
    const { rowCount } = await getPool().query('DELETE FROM audit_log');
    return rowCount;
  },
};

// ---- FROST COMMAND CENTER ----
// Roles and presentation are instance configuration, never startup seeds.
// Content (boards) is pushed in by an external producer and is private by default.
const frost = {
  async agents({ includeHidden = false } = {}) {
    const where = includeHidden ? '' : "WHERE COALESCE((presentation->>'visible')::boolean, visible) = TRUE";
    // COALESCE, not a bare select: a row that somehow missed the role_key
    // backfill degrades to being its own role, which renders as an ungrouped
    // agent. A NULL reaching the client would instead collapse every such row
    // into one bogus shared group -- a wrong answer dressed as a confident one.
    const { rows } = await getPool().query(
      `SELECT key, name, tagline, accent_color, image_url, sort_order, visible, presentation,
              COALESCE(role_key, key) AS role_key,
              COALESCE(runtimes, '[]'::jsonb) AS runtimes,
              COALESCE(tools, '[]'::jsonb) AS tools
       FROM frost_agents ${where}
       ORDER BY COALESCE((presentation->>'sort_order')::integer, sort_order) ASC, key ASC`
    );
    return rows.map(row => boardFramework.effective(row, 'role'));
  },

  async listBoards({ visibility, agentKey, limit = 200, presentation = true } = {}) {
    const params = [];
    let query = `SELECT id, slug, agent_key, title, summary, body_md, body_html, visibility,
                        source_path, checksum, published_at, updated_at, metadata,
                        category, pinned, sort_order, synopsis, created_at, presentation, history_limit,
                        (SELECT MAX(received_at) FROM athena_board_publications
                         WHERE board_slug = frost_boards.slug) AS last_received_at
                 FROM frost_boards WHERE 1=1`;
    let idx = 1;
    if (visibility) { query += ` AND visibility = $${idx++}`; params.push(visibility); }
    if (agentKey) { query += ` AND agent_key = $${idx++}`; params.push(agentKey); }
    // Pinned first, then the producer's explicit order, then newest.
    query += ` ORDER BY COALESCE((presentation->>'pinned')::boolean, pinned) DESC,
                        COALESCE((presentation->>'sort_order')::integer, sort_order) ASC,
                        published_at DESC NULLS LAST, updated_at DESC LIMIT $${idx}`;
    params.push(Math.min(Math.max(parseInt(limit, 10) || 200, 1), 500));
    const { rows } = await getPool().query(query, params);
    return presentation ? rows.map(row => boardFramework.effective(row, 'board')) : rows;
  },

  async boardAgentKeys() {
    const { rows } = await getPool().query('SELECT DISTINCT agent_key FROM frost_boards WHERE agent_key IS NOT NULL');
    return rows.map(row => row.agent_key);
  },

  async getBoard(slug, { presentation = true } = {}) {
    const { rows } = await getPool().query('SELECT * FROM frost_boards WHERE slug = $1', [slug]);
    return rows[0] ? (presentation ? boardFramework.effective(rows[0], 'board') : rows[0]) : null;
  },

  // Upsert by slug. The caller is responsible for having already resolved
  // visibility (default-deny) and rendered body_html safely.
  async upsertBoard(board, { createOnly = false } = {}) {
    if (board.visibility && board.visibility !== 'private') throw new Error('All boards must remain private');
    const { rows } = await getPool().query(
      `INSERT INTO frost_boards
         (slug, agent_key, title, summary, body_md, body_html, visibility,
          source_path, checksum, published_at, updated_at, metadata,
          category, pinned, sort_order, synopsis)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW(),$11,$12,$13,$14,$15)
       ON CONFLICT (slug) ${createOnly ? 'DO NOTHING' : `DO UPDATE SET
         agent_key    = EXCLUDED.agent_key,
         title        = EXCLUDED.title,
         summary      = EXCLUDED.summary,
         body_md      = EXCLUDED.body_md,
         body_html    = EXCLUDED.body_html,
         visibility   = 'private',
         source_path  = EXCLUDED.source_path,
         checksum     = EXCLUDED.checksum,
         published_at = EXCLUDED.published_at,
         updated_at   = NOW(),
         metadata     = EXCLUDED.metadata,
         category     = EXCLUDED.category,
         pinned       = EXCLUDED.pinned,
         sort_order   = EXCLUDED.sort_order,
         synopsis     = EXCLUDED.synopsis`}
       RETURNING id, slug, agent_key, visibility, published_at, updated_at,
                 (xmax = 0) AS inserted`,
      [
        board.slug, board.agentKey || null, board.title || '', board.summary || '',
        board.bodyMd || '', board.bodyHtml || '', board.visibility || 'private',
        board.sourcePath || '', board.checksum
          || createHash('sha256').update(board.bodyMd || '', 'utf8').digest('hex'),
        board.publishedAt || new Date(), JSON.stringify(board.metadata || {}),
        board.category || '', board.pinned === true, board.sortOrder || 0,
        JSON.stringify(board.synopsis || {}),
      ]
    );
    return rows[0] || null;
  },

  async setVisibility(slug, visibility) {
    if (visibility !== 'private') throw new Error('All boards must remain private');
    const { rows } = await getPool().query(
      `UPDATE frost_boards SET visibility = $2,
         presentation = presentation || jsonb_build_object('visibility', $2::text)
       WHERE slug = $1 RETURNING slug, visibility`,
      [slug, visibility]
    );
    return rows[0] || null;
  },

  async deleteBoard(slug) {
    const { rowCount } = await getPool().query('DELETE FROM frost_boards WHERE slug = $1', [slug]);
    return rowCount;
  },

  async registerRole(config) {
    const { rows } = await getPool().query(
      `INSERT INTO frost_agents(key, role_key, name, tagline, image_url, accent_color, sort_order, visible)
       VALUES ($1,$1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, tagline = EXCLUDED.tagline,
         image_url = EXCLUDED.image_url, accent_color = EXCLUDED.accent_color,
         sort_order = EXCLUDED.sort_order, visible = EXCLUDED.visible
       RETURNING *`,
      [config.key, config.name, config.tagline, config.image_url, config.accent_color, config.sort_order, config.visible],
    );
    return boardFramework.effective(rows[0], 'role');
  },

  async setRolePresentation(key, overrides) {
    const { rows } = await getPool().query(
      'UPDATE frost_agents SET presentation = $2::jsonb WHERE key = $1 RETURNING *',
      [key, JSON.stringify(overrides)],
    );
    return rows[0] ? boardFramework.effective(rows[0], 'role') : null;
  },

  async setBoardPresentation(slug, overrides, historyLimit) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `UPDATE frost_boards SET presentation = $2::jsonb, history_limit = $3,
         visibility = COALESCE($2::jsonb->>'visibility', visibility)
         WHERE slug = $1 RETURNING *`,
        [slug, JSON.stringify(overrides), historyLimit],
      );
      await client.query(
        `DELETE FROM athena_board_publications WHERE board_slug = $1 AND id NOT IN (
          SELECT id FROM athena_board_publications WHERE board_slug = $1 ORDER BY id DESC LIMIT $2
        )`, [slug, historyLimit],
      );
      await client.query('COMMIT');
      return rows[0] ? boardFramework.effective(rows[0], 'board') : null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async publications(slug) {
    const { rows } = await getPool().query(
      `SELECT id, received_at, snapshot FROM athena_board_publications
       WHERE board_slug = $1 ORDER BY id DESC LIMIT 100`, [slug],
    );
    return rows;
  },

  async boardSettings() {
    const { rows } = await getPool().query("SELECT value FROM athena_board_settings WHERE key = 'presentation'");
    if (!rows.length) throw new Error('Board presentation configuration is missing');
    return rows[0].value;
  },

  async setBoardSettings(settings) {
    await getPool().query("UPDATE athena_board_settings SET value = $1::jsonb WHERE key = 'presentation'", [JSON.stringify(settings)]);
    return this.boardSettings();
  },

  async stats() {
    const { rows } = await getPool().query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE visibility = 'public')::int AS public,
              COUNT(*) FILTER (WHERE visibility = 'private')::int AS private,
              MAX(updated_at) AS last_push
       FROM frost_boards`
    );
    return rows[0] || { total: 0, public: 0, private: 0, last_push: null };
  },
};

const frostActions = createFrostActionStore(getPool);

const knowledge = {
  async upsert(document) {
    const { rows } = await getPool().query(
      `INSERT INTO knowledge_documents
         (source_system, source_key, document_type, agent_key, title, content,
          visibility, trust_domain, source_path, source_hash, source_updated_at, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (source_system, source_key) DO UPDATE SET
         document_type = EXCLUDED.document_type,
         agent_key = EXCLUDED.agent_key,
         title = EXCLUDED.title,
         content = EXCLUDED.content,
         visibility = EXCLUDED.visibility,
         trust_domain = EXCLUDED.trust_domain,
         source_path = EXCLUDED.source_path,
         source_hash = EXCLUDED.source_hash,
         source_updated_at = EXCLUDED.source_updated_at,
         metadata = EXCLUDED.metadata,
         updated_at = NOW()
       RETURNING *, (xmax = 0) AS inserted`,
      [
        document.sourceSystem,
        document.sourceKey,
        document.documentType,
        document.agentKey || null,
        document.title,
        document.content,
        document.visibility,
        document.trustDomain,
        document.sourcePath,
        document.sourceHash,
        document.sourceUpdatedAt || null,
        JSON.stringify(document.metadata || {}),
      ]
    );
    return rows[0];
  },

  async get(id) {
    const { rows } = await getPool().query(
      'SELECT * FROM knowledge_documents WHERE id = $1',
      [id]
    );
    return rows[0] || null;
  },

  async getBySource(sourceSystem, sourceKey, trustDomains) {
    const { rows } = await getPool().query(
      `SELECT * FROM knowledge_documents
        WHERE source_system = $1
          AND source_key = $2
          AND trust_domain = ANY($3::text[])`,
      [sourceSystem, sourceKey, trustDomains]
    );
    return rows[0] || null;
  },

  async list({ trustDomains, sourceSystem, limit = 500 } = {}) {
    const params = [trustDomains || ['work', 'private', 'shared']];
    let query = 'SELECT * FROM knowledge_documents WHERE trust_domain = ANY($1::text[])';
    if (sourceSystem) {
      params.push(sourceSystem);
      query += ` AND source_system = $${params.length}`;
    }
    params.push(Math.min(Math.max(parseInt(limit, 10) || 500, 1), 1000));
    query += ` ORDER BY updated_at DESC LIMIT $${params.length}`;
    const { rows } = await getPool().query(query, params);
    return rows;
  },

  async deleteMissing(sourceSystem, sourceKeys) {
    const { rows } = await getPool().query(
      `DELETE FROM knowledge_documents
        WHERE source_system = $1
          AND NOT (source_key = ANY($2::text[]))
       RETURNING id, source_key`,
      [sourceSystem, sourceKeys]
    );
    return rows;
  },

  async keywordSearch(queryText, trustDomains, limit = 6, includeBoards = false) {
    const query = String(queryText || '').trim();
    if (!query) return [];
    const { rows } = await getPool().query(
      `WITH candidates AS (
         SELECT id, source_system, source_key, document_type, agent_key, title,
                LEFT(content, 1600) AS content, visibility, trust_domain,
                source_path, source_hash, source_updated_at, metadata, updated_at
           FROM knowledge_documents
          WHERE trust_domain = ANY($1::text[])
            AND (
              title ILIKE '%' || $2 || '%'
              OR content ILIKE '%' || $2 || '%'
              OR agent_key ILIKE '%' || $2 || '%'
            )
         UNION ALL
         SELECT id,
                COALESCE(metadata->>'producer', metadata->>'action_runtime', '') AS source_system,
                slug AS source_key,
                'frost_board' AS document_type,
                agent_key,
                title,
                LEFT(CONCAT_WS(E'\n', summary, body_md), 1600) AS content,
                visibility,
                metadata->>'trust_domain' AS trust_domain,
                source_path,
                checksum AS source_hash,
                published_at AS source_updated_at,
                metadata,
                updated_at
           FROM frost_boards
          WHERE $4::boolean = true
            AND metadata->>'trust_domain' = ANY($1::text[])
            AND (
              title ILIKE '%' || $2 || '%'
              OR summary ILIKE '%' || $2 || '%'
              OR body_md ILIKE '%' || $2 || '%'
              OR agent_key ILIKE '%' || $2 || '%'
            )
       )
       SELECT *
         FROM candidates
        ORDER BY
          CASE WHEN title ILIKE '%' || $2 || '%' THEN 0 ELSE 1 END,
          updated_at DESC
        LIMIT $3`,
      [
        trustDomains,
        query.slice(0, 200),
        Math.min(Math.max(parseInt(limit, 10) || 6, 1), 12),
        includeBoards === true,
      ]
    );
    return rows;
  },
};

// ---- SHORT LINKS ----
// Admin-managed URL shortener backing GET /:slug. Slug and target-URL validation
// live in lib/shortLinks.js; this module only talks to the database.
const shortLinks = {
  async list() {
    const { rows } = await getPool().query(
      `SELECT id, slug, target_url, note, enabled, hit_count, last_used_at,
              created_at, updated_at, created_by
       FROM short_links ORDER BY created_at DESC`
    );
    return rows;
  },

  // The redirect path's only read. Case-sensitive on purpose: the slug stored is
  // the slug the admin typed, and two spellings must not resolve to one link.
  async getBySlug(slug) {
    const { rows } = await getPool().query(
      'SELECT id, slug, target_url, enabled FROM short_links WHERE slug = $1',
      [slug]
    );
    return rows[0] || null;
  },

  async getById(id) {
    const { rows } = await getPool().query('SELECT * FROM short_links WHERE id = $1', [id]);
    return rows[0] || null;
  },

  async create({ slug, targetUrl, note, createdBy }) {
    const { rows } = await getPool().query(
      `INSERT INTO short_links (slug, target_url, note, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, slug, target_url, note, enabled, hit_count, last_used_at,
                 created_at, updated_at, created_by`,
      [slug, targetUrl, note || null, createdBy || null]
    );
    return rows[0];
  },

  // Partial update. Every field is COALESCEd against its own column, so omitting
  // one leaves it alone rather than nulling it -- a partial submit from the admin
  // panel must never wipe a field it did not carry.
  async update(id, { slug, targetUrl, note, enabled }) {
    const { rows } = await getPool().query(
      `UPDATE short_links SET
         slug       = COALESCE($2, slug),
         target_url = COALESCE($3, target_url),
         note       = COALESCE($4, note),
         enabled    = COALESCE($5, enabled),
         updated_at = NOW()
       WHERE id = $1
       RETURNING id, slug, target_url, note, enabled, hit_count, last_used_at,
                 created_at, updated_at, created_by`,
      [
        id,
        slug === undefined ? null : slug,
        targetUrl === undefined ? null : targetUrl,
        note === undefined ? null : note,
        enabled === undefined ? null : enabled,
      ]
    );
    return rows[0] || null;
  },

  async remove(id) {
    const { rowCount } = await getPool().query('DELETE FROM short_links WHERE id = $1', [id]);
    return rowCount > 0;
  },

  // Incremented IN SQL, never read-modify-written in JS: two concurrent hits
  // would otherwise both read N and both write N+1, losing a count.
  //
  // The caller does NOT await this -- see the redirect route. A shortener that
  // stopped redirecting because its analytics write failed would be a
  // self-inflicted outage.
  async recordHit(id) {
    await getPool().query(
      'UPDATE short_links SET hit_count = hit_count + 1, last_used_at = NOW() WHERE id = $1',
      [id]
    );
  },
};

// ---- HELPERS ----
function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200);
}

// ---- CLOSE ----
async function close() {
  if (pool) {
    await pool.end();
    pool = null;
    pgAvailable = false;
  }
}

module.exports = {
  init,
  close,
  getPool,
  users,
  posts,
  audit,
  frost,
  frostActions,
  knowledge,
  shortLinks,
  // Exported for tests only: lets a test call the real row->API-object mapper
  // with a synthetic Postgres row, so a test can catch a field silently
  // dropped by this function without needing a live database connection.
  mapPostRow,
  get pgAvailable() { return pgAvailable; },
};
