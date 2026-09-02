'use strict';

const { Pool } = require('pg');

let pool = null;

/**
 * Get or create the PostgreSQL connection pool.
 * Reads config from environment or passed options.
 */
function getPool(opts) {
  if (pool) return pool;

  const config = {
    host: opts?.host || process.env.PG_HOST || '192.168.1.5',
    port: parseInt(opts?.port || process.env.PG_PORT || '9999', 10),
    database: opts?.database || process.env.PG_DATABASE || 'snfx',
    user: opts?.user || process.env.PG_USER || 'homeadmin',
    password: opts?.password || process.env.PG_PASSWORD || '',
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  };

  pool = new Pool(config);

  pool.on('error', (err) => {
    console.error('[Social DB] Unexpected pool error:', err.message);
  });

  return pool;
}

/**
 * Run the schema migration to create all required tables.
 */
async function migrate() {
  const db = getPool();

  // uuid-ossp is required
  await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

  // pgvector is optional — only needed for embeddings
  let pgvectorAvailable = false;
  try {
    await db.query(`CREATE EXTENSION IF NOT EXISTS "vector"`);
    pgvectorAvailable = true;
  } catch (err) {
    console.warn('[Social DB] pgvector not available — embeddings table skipped');
  }

  await db.query(`
    CREATE TABLE IF NOT EXISTS social_users (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      session_username VARCHAR(255) UNIQUE NOT NULL,
      display_name VARCHAR(255),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS social_accounts (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
      provider VARCHAR(50) NOT NULL,
      provider_account_id VARCHAR(255),
      account_name VARCHAR(255),
      access_token TEXT,
      refresh_token TEXT,
      token_expires_at TIMESTAMPTZ,
      scopes TEXT,
      metadata JSONB DEFAULT '{}',
      connected_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(user_id, provider, provider_account_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS social_posts (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id UUID NOT NULL REFERENCES social_users(id) ON DELETE CASCADE,
      content TEXT NOT NULL DEFAULT '',
      media_urls TEXT[] DEFAULT '{}',
      platforms TEXT[] DEFAULT '{}',
      status VARCHAR(50) DEFAULT 'draft',
      scheduled_at TIMESTAMPTZ,
      published_at TIMESTAMPTZ,
      idempotency_key VARCHAR(255) UNIQUE,
      metadata JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS publish_logs (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      post_id UUID NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      platform VARCHAR(50) NOT NULL,
      status VARCHAR(50) NOT NULL,
      provider_post_id VARCHAR(255),
      error_message TEXT,
      attempt_number INTEGER DEFAULT 1,
      published_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // The column list must stay identical to migrate/schema.sql's. Whichever runs
  // first wins and the other no-ops, and they do NOT run in a fixed order: this
  // migrate() runs on every server boot, while migrate/schema.sql is a separate
  // `npm run migrate:run` step. On a fresh database the server can boot first,
  // and this definition used to omit linkedin_url, author_id and metadata --
  // so the table would be created without them and CREATE TABLE IF NOT EXISTS
  // would never add them afterwards. Every write here that names metadata (the
  // cover image and the read position) or linkedin_url would then fail with
  // "column does not exist" on a new install while working fine on the old one.
  await db.query(`
    CREATE TABLE IF NOT EXISTS blog_posts (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id UUID REFERENCES social_users(id) ON DELETE SET NULL,
      title VARCHAR(500) NOT NULL,
      slug VARCHAR(500) UNIQUE,
      excerpt TEXT,
      content TEXT,
      published BOOLEAN DEFAULT false,
      published_at TIMESTAMPTZ,
      linkedin_url VARCHAR(500) DEFAULT '',
      author_id UUID,
      metadata JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // ...and for a database that already has the table from the old definition,
  // where the CREATE above is a no-op. Idempotent, and the mirror of the DO
  // block in migrate/schema.sql.
  await db.query(`ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS linkedin_url VARCHAR(500) DEFAULT ''`);
  await db.query(`ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS author_id UUID`);
  await db.query(`ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'`);

  if (pgvectorAvailable) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS embeddings (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        source_type VARCHAR(50) NOT NULL,
        source_id UUID NOT NULL,
        chunk_index INTEGER DEFAULT 0,
        content_preview TEXT,
        embedding vector(1536),
        metadata JSONB DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
  }

  // Indexes
  await db.query(`CREATE INDEX IF NOT EXISTS idx_social_posts_user_status ON social_posts(user_id, status)`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_social_posts_scheduled ON social_posts(scheduled_at) WHERE status = 'scheduled'`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_publish_logs_post ON publish_logs(post_id)`);
  if (pgvectorAvailable) {
    await db.query(`CREATE INDEX IF NOT EXISTS idx_embeddings_source ON embeddings(source_type, source_id)`);
  }
  await db.query(`CREATE INDEX IF NOT EXISTS idx_blog_posts_slug ON blog_posts(slug)`);

  console.log('[Social DB] Migration complete');
}

/**
 * Test the database connection.
 */
async function testConnection(opts) {
  const testPool = new Pool({
    host: opts?.host || process.env.PG_HOST || '192.168.1.5',
    port: parseInt(opts?.port || process.env.PG_PORT || '9999', 10),
    database: opts?.database || process.env.PG_DATABASE || 'snfx',
    user: opts?.user || process.env.PG_USER || 'homeadmin',
    password: opts?.password || process.env.PG_PASSWORD || '',
    connectionTimeoutMillis: 5000,
  });

  try {
    const client = await testPool.connect();
    const result = await client.query('SELECT NOW() as now, version() as version');
    client.release();
    await testPool.end();
    return { success: true, time: result.rows[0].now, version: result.rows[0].version };
  } catch (err) {
    await testPool.end().catch(() => {});
    return { success: false, error: err.message };
  }
}

/**
 * Close the pool gracefully.
 */
async function close() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

module.exports = { getPool, migrate, testConnection, close };
