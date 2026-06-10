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
const bcrypt = require('bcrypt');
const formatter = require('../lib/linkedinFormatter');

let pool = null;
let pgAvailable = false;

// ---- PostgreSQL Pool ----
function getPool() {
  if (pool) return pool;
  pool = new Pool({
    host: process.env.PG_HOST || '127.0.0.1',
    port: parseInt(process.env.PG_PORT || '5432', 10),
    database: process.env.PG_DATABASE || 'snfx',
    user: process.env.PG_USER || 'homeadmin',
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
      'SELECT id, username, password_hash, role, allowed_emails, created_at, updated_at FROM admin_users WHERE username = $1',
      [username]
    );
    return rows[0] || null;
  },

  async verifyPassword(username, password) {
    const user = await users.getByUsername(username);
    if (!user) return null;
    const valid = await bcrypt.compare(password, user.password_hash);
    return valid ? user : null;
  },

  async createUser(username, password, role = 'admin') {
    const hash = await bcrypt.hash(password, 12);
    const { rows } = await getPool().query(
      `INSERT INTO admin_users (username, password_hash, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (username) DO NOTHING
       RETURNING id, username, role, created_at`,
      [username, hash, role]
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
    await getPool().query(
      `UPDATE admin_users 
       SET allowed_emails = allowed_emails || $1::jsonb, updated_at = NOW()
       WHERE username = $2`,
      [JSON.stringify([{ email, addedAt: new Date().toISOString() }]), username]
    );
  },

  async removeAllowedEmail(username, email) {
    // Remove the entry matching this email from the JSONB array
    const current = await users.getAllowedEmails(username);
    const updated = current.filter(u => u.email !== email);
    await getPool().query(
      'UPDATE admin_users SET allowed_emails = $1, updated_at = NOW() WHERE username = $2',
      [JSON.stringify(updated), username]
    );
  },

  async ensureAdmin() {
    // Create default admin if no users exist
    const { rows } = await getPool().query('SELECT COUNT(*) as count FROM admin_users');
    if (parseInt(rows[0].count) === 0) {
      const defaultPw = process.env.INITIAL_ADMIN_PASSWORD || 'ChangeMe!2024';
      if (!process.env.INITIAL_ADMIN_PASSWORD) {
        console.warn('⚠️  INITIAL_ADMIN_PASSWORD not set — using temporary default. Change immediately!');
      }
      await users.createUser('homeadmin', defaultPw, 'admin');
      console.log('[DAL] Default admin user created');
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
};

// ---- BLOG POSTS ----
function mapPostRow(row) {
  return {
    id: row.id,
    title: formatter.normalizeForLinkedIn(row.title || ''),
    excerpt: formatter.normalizeForLinkedIn(row.excerpt || ''),
    content: formatter.normalizeForLinkedIn(row.content || ''),
    linkedInUrl: row.linkedin_url || '',
    date: row.published_at ? row.published_at.toISOString().split('T')[0] : row.created_at.toISOString().split('T')[0],
    published: row.published,
  };
}

const posts = {
  async list() {
    const { rows } = await getPool().query(`
      SELECT id, title, slug, excerpt, content, linkedin_url, published,
             published_at, created_at, updated_at, metadata
      FROM blog_posts
      ORDER BY created_at DESC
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

  async create(post) {
    const id = post.id || require('crypto').randomUUID();
    const title = formatter.normalizeForLinkedIn(post.title || '');
    const { rows } = await getPool().query(`
      INSERT INTO blog_posts (id, title, slug, excerpt, content, linkedin_url, published, published_at, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
      RETURNING id
    `, [
      id,
      title,
      slugify(title),
      formatter.normalizeForLinkedIn(post.excerpt || ''),
      formatter.normalizeForLinkedIn(post.content || ''),
      post.linkedInUrl || '',
      !!post.published,
      post.date || new Date().toISOString().split('T')[0],
    ]);
    return { id: rows[0].id, ...post };
  },

  async update(id, data) {
    const title = Object.prototype.hasOwnProperty.call(data, 'title') ? formatter.normalizeForLinkedIn(data.title || '') : null;
    const excerpt = Object.prototype.hasOwnProperty.call(data, 'excerpt') ? formatter.normalizeForLinkedIn(data.excerpt || '') : null;
    const content = Object.prototype.hasOwnProperty.call(data, 'content') ? formatter.normalizeForLinkedIn(data.content || '') : null;
    await getPool().query(`
      UPDATE blog_posts SET
        title = COALESCE($2, title),
        excerpt = COALESCE($3, excerpt),
        content = COALESCE($4, content),
        linkedin_url = COALESCE($5, linkedin_url),
        published = COALESCE($6, published),
        updated_at = NOW()
      WHERE id = $1
    `, [
      id,
      title,
      excerpt,
      content,
      data.linkedInUrl,
      data.published,
    ]);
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
    } catch (err) {
      console.error('[DAL] Audit log write failed:', err.message);
    }
  },

  async list({ limit = 100, offset = 0, action, username } = {}) {
    let query = 'SELECT * FROM audit_log WHERE 1=1';
    const params = [];
    let idx = 1;

    if (action) {
      query += ` AND action = $${idx++}`;
      params.push(action);
    }
    if (username) {
      query += ` AND username = $${idx++}`;
      params.push(username);
    }

    // Get total count
    const countQuery = query.replace('SELECT *', 'SELECT COUNT(*) as total');
    const { rows: countRows } = await getPool().query(countQuery, params);
    const total = parseInt(countRows[0].total);

    query += ` ORDER BY timestamp DESC LIMIT $${idx++} OFFSET $${idx++}`;
    params.push(limit, offset);

    const { rows } = await getPool().query(query, params);
    return { entries: rows, total };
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
  get pgAvailable() { return pgAvailable; },
};
