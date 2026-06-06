'use strict';

/**
 * SNFX Data Access Layer (DAL)
 * 
 * Provides a unified interface for reading/writing data with dual-write support.
 * During migration transition:
 *   - Writes go to BOTH JSON and PostgreSQL
 *   - Reads prefer PostgreSQL when available, fall back to JSON
 *   - JSON remains the fallback source of truth until migration is verified
 * 
 * Usage:
 *   const dal = require('./migrate/dal');
 *   await dal.init();
 *   const posts = await dal.posts.list();
 *   await dal.posts.create({ title, content, ... });
 */

const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');

// ---- Configuration ----
const DATA_DIR = path.join(__dirname, '..', 'data');
const PREFER_PG = process.env.DAL_PREFER_PG !== 'false'; // default: prefer PG
const DUAL_WRITE = process.env.DAL_DUAL_WRITE === 'true'; // default: OFF (server.js handles JSON writes directly)

let pool = null;
let pgAvailable = false;

// ---- JSON helpers (mirror server.js) ----
const ALLOWED_FILES = ['users.json', 'posts.json', 'content.json', 'settings.json'];

function readJSON(file) {
  if (!ALLOWED_FILES.includes(file)) return null;
  const filepath = path.join(DATA_DIR, file);
  if (!fs.existsSync(filepath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filepath, 'utf8'));
  } catch (e) {
    console.error(`[DAL] Failed to parse ${file}:`, e.message);
    return null;
  }
}

function writeJSON(file, data) {
  if (!ALLOWED_FILES.includes(file)) return;
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2));
}

// ---- PostgreSQL Pool ----
function getPool() {
  if (pool) return pool;
  pool = new Pool({
    host: process.env.PG_HOST || '192.168.1.5',
    port: parseInt(process.env.PG_PORT || '9999', 10),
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
    const result = await db.query('SELECT 1');
    pgAvailable = true;
    console.log('[DAL] PostgreSQL connected');
  } catch (err) {
    pgAvailable = false;
    console.warn('[DAL] PostgreSQL unavailable — JSON-only mode:', err.message);
  }
  return { pgAvailable };
}

// ---- USERS ----
const users = {
  async get() {
    if (pgAvailable && PREFER_PG) {
      try {
        const { rows } = await getPool().query(
          'SELECT id, session_username, password_hash, display_name, role, created_at, updated_at FROM social_users WHERE session_username IS NOT NULL LIMIT 1'
        );
        if (rows.length > 0) {
          return { username: rows[0].session_username, passwordHash: rows[0].password_hash, _pgId: rows[0].id };
        }
      } catch (err) {
        console.warn('[DAL] PG users.get failed, falling back:', err.message);
      }
    }
    return readJSON('users.json');
  },

  async update(data) {
    // Always write to JSON (fallback)
    if (DUAL_WRITE) {
      writeJSON('users.json', { username: data.username, passwordHash: data.passwordHash });
    }

    if (pgAvailable) {
      try {
        await getPool().query(`
          INSERT INTO social_users (id, session_username, display_name, password_hash, role, updated_at)
          VALUES (COALESCE($1, gen_random_uuid()), $2, $2, $3, 'admin', NOW())
          ON CONFLICT (session_username) DO UPDATE SET
            password_hash = EXCLUDED.password_hash,
            updated_at = NOW()
        `, [data._pgId || null, data.username, data.passwordHash]);
      } catch (err) {
        console.error('[DAL] PG users.update failed:', err.message);
      }
    }
  },
};

// ---- BLOG POSTS ----
const posts = {
  async list() {
    if (pgAvailable && PREFER_PG) {
      try {
        const { rows } = await getPool().query(`
          SELECT id, title, slug, excerpt, content, linkedin_url, published,
                 published_at, created_at, updated_at, metadata
          FROM blog_posts
          ORDER BY created_at DESC
        `);
        if (rows.length > 0) {
          return rows.map(r => ({
            id: r.id,
            title: r.title,
            excerpt: r.excerpt || '',
            content: r.content || '',
            linkedInUrl: r.linkedin_url || '',
            date: r.published_at ? r.published_at.toISOString().split('T')[0] : r.created_at.toISOString().split('T')[0],
            published: r.published,
          }));
        }
      } catch (err) {
        console.warn('[DAL] PG posts.list failed, falling back:', err.message);
      }
    }
    return readJSON('posts.json') || [];
  },

  async get(id) {
    if (pgAvailable && PREFER_PG) {
      try {
        const { rows } = await getPool().query(
          'SELECT * FROM blog_posts WHERE id = $1', [id]
        );
        if (rows.length > 0) {
          const r = rows[0];
          return {
            id: r.id,
            title: r.title,
            excerpt: r.excerpt || '',
            content: r.content || '',
            linkedInUrl: r.linkedin_url || '',
            date: r.published_at ? r.published_at.toISOString().split('T')[0] : r.created_at.toISOString().split('T')[0],
            published: r.published,
          };
        }
      } catch (err) {
        console.warn('[DAL] PG posts.get failed, falling back:', err.message);
      }
    }
    const allPosts = readJSON('posts.json') || [];
    return allPosts.find(p => p.id === id) || null;
  },

  async create(post) {
    const newPost = {
      id: post.id || require('crypto').randomUUID(),
      title: post.title,
      excerpt: post.excerpt || '',
      content: post.content || '',
      linkedInUrl: post.linkedInUrl || '',
      date: post.date || new Date().toISOString().split('T')[0],
      published: !!post.published,
    };

    // JSON write
    if (DUAL_WRITE) {
      const allPosts = readJSON('posts.json') || [];
      allPosts.unshift(newPost);
      writeJSON('posts.json', allPosts);
    }

    // PG write
    if (pgAvailable) {
      try {
        await getPool().query(`
          INSERT INTO blog_posts (id, title, slug, excerpt, content, linkedin_url, published, published_at, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
          ON CONFLICT (id) DO UPDATE SET
            title = EXCLUDED.title,
            excerpt = EXCLUDED.excerpt,
            content = EXCLUDED.content,
            linkedin_url = EXCLUDED.linkedin_url,
            published = EXCLUDED.published,
            published_at = EXCLUDED.published_at,
            updated_at = NOW()
        `, [
          newPost.id,
          newPost.title,
          slugify(newPost.title),
          newPost.excerpt,
          newPost.content,
          newPost.linkedInUrl,
          newPost.published,
          newPost.date,
        ]);
      } catch (err) {
        console.error('[DAL] PG posts.create failed:', err.message);
      }
    }

    return newPost;
  },

  async update(id, data) {
    // JSON write
    if (DUAL_WRITE) {
      const allPosts = readJSON('posts.json') || [];
      const idx = allPosts.findIndex(p => p.id === id);
      if (idx !== -1) {
        allPosts[idx] = { ...allPosts[idx], ...data };
        writeJSON('posts.json', allPosts);
      }
    }

    // PG write
    if (pgAvailable) {
      try {
        await getPool().query(`
          UPDATE blog_posts SET
            title = COALESCE($2, title),
            excerpt = COALESCE($3, excerpt),
            content = COALESCE($4, content),
            linkedin_url = COALESCE($5, linkedin_url),
            published = COALESCE($6, published),
            updated_at = NOW()
          WHERE id = $1
        `, [id, data.title, data.excerpt, data.content, data.linkedInUrl, data.published]);
      } catch (err) {
        console.error('[DAL] PG posts.update failed:', err.message);
      }
    }
  },

  async delete(id) {
    // JSON write
    if (DUAL_WRITE) {
      let allPosts = readJSON('posts.json') || [];
      allPosts = allPosts.filter(p => p.id !== id);
      writeJSON('posts.json', allPosts);
    }

    // PG write
    if (pgAvailable) {
      try {
        await getPool().query('DELETE FROM blog_posts WHERE id = $1', [id]);
      } catch (err) {
        console.error('[DAL] PG posts.delete failed:', err.message);
      }
    }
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
  get pgAvailable() { return pgAvailable; },
};
