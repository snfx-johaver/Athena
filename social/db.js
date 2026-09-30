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
        content TEXT NOT NULL DEFAULT '',
        content_preview TEXT,
        embedding vector NOT NULL,
        embedding_model VARCHAR(200),
        embedding_dimensions INTEGER,
        visibility VARCHAR(20) NOT NULL DEFAULT 'legacy',
        owner_username VARCHAR(255),
        title VARCHAR(500) NOT NULL DEFAULT '',
        slug VARCHAR(500) NOT NULL DEFAULT '',
        source_updated_at TIMESTAMPTZ,
        metadata JSONB DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await db.query(`ALTER TABLE embeddings ALTER COLUMN embedding TYPE vector USING embedding::vector`);
    await db.query(`ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS content TEXT NOT NULL DEFAULT ''`);
    await db.query(`ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS embedding_model VARCHAR(200)`);
    await db.query(`ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS embedding_dimensions INTEGER`);
    await db.query(`ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'legacy'`);
    await db.query(`ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS owner_username VARCHAR(255)`);
    await db.query(`ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS title VARCHAR(500) NOT NULL DEFAULT ''`);
    await db.query(`ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS slug VARCHAR(500) NOT NULL DEFAULT ''`);
    await db.query(`ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ`);
  }

  // Indexes
  await db.query(`CREATE INDEX IF NOT EXISTS idx_social_posts_user_status ON social_posts(user_id, status)`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_social_posts_scheduled ON social_posts(scheduled_at) WHERE status = 'scheduled'`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_publish_logs_post ON publish_logs(post_id)`);

  // THE DOUBLE-POST BACKSTOP. social/queue.js's worker reads this table back
  // before publishing and skips any platform that already has a 'published'
  // row (see publishedPlatforms). That read is the guard. This index is what
  // stops the EVIDENCE the guard depends on from ever being ambiguous: one
  // proven publish per (post, platform), enforced by Postgres rather than by
  // the worker being careful. If two workers ever raced past the read -- or a
  // future caller inserted a success row by hand -- the second INSERT raises
  // instead of quietly creating a second "proof" for the same leg.
  //
  // It matches the read's predicate exactly, and it was widened when the read
  // was: an earlier version of both required a non-empty provider_post_id.
  // LinkedIn can accept a post and return no id (both header candidates
  // absent), so that narrower pair excluded our own success row from being
  // evidence and let the retry post again. The status alone is the fact here --
  // see publishedPlatforms for the full enumeration of who writes this table.
  // Failure rows are still unconstrained (the worker writes them with platform
  // 'unknown' and status 'failed'), so the audit trail still accumulates.
  //
  // NON-FATAL ON PURPOSE, and this is a real limitation rather than caution for
  // its own sake. migrate() runs on EVERY server boot. A database that already
  // contains duplicate success rows -- which the pre-guard worker could produce,
  // and which is precisely the damage this ships to prevent -- would make this
  // statement raise, and an uncaught raise here would brick the boot of a site
  // whose only fault is that it was already bitten. The read-back guard works
  // with or without this index, so refusing to start in order to install a
  // backstop would trade a working site for a stricter one. The warning names
  // the remedy instead. Widening the predicate makes a legacy clash MORE
  // likely, not less, which is exactly why it stays non-fatal.
  try {
    await db.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_publish_logs_published_platform
       ON publish_logs(post_id, platform)
       WHERE status = 'published'`
    );
  } catch (err) {
    console.warn(
      '[Social DB] uniq_publish_logs_published_platform not created:', err.message,
      '\n  The worker\'s read-back guard is unaffected. This usually means the table already',
      '\n  holds duplicate published rows for one (post_id, platform) -- i.e. a post that went',
      '\n  out twice before the guard shipped. Inspect with:',
      '\n    SELECT post_id, platform, count(*) FROM publish_logs',
      '\n     WHERE status = \'published\'',
      '\n     GROUP BY 1,2 HAVING count(*) > 1;'
    );
  }
  if (pgvectorAvailable) {
    await db.query(`CREATE INDEX IF NOT EXISTS idx_embeddings_source ON embeddings(source_type, source_id)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_embeddings_compatibility ON embeddings(source_type, embedding_model, embedding_dimensions, visibility)`);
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

async function getOrCreateSocialUser(sessionUsername) {
  const username = String(sessionUsername || '').trim();
  if (!username) throw new Error('Authenticated session username is required');

  const db = getPool();
  let result = await db.query(
    `SELECT * FROM social_users WHERE session_username = $1`,
    [username]
  );
  if (result.rows.length > 0) return result.rows[0];

  result = await db.query(
    `INSERT INTO social_users (session_username, display_name)
     VALUES ($1, $2)
     ON CONFLICT (session_username) DO NOTHING
     RETURNING *`,
    [username, username]
  );
  if (result.rows.length > 0) return result.rows[0];

  result = await db.query(
    `SELECT * FROM social_users WHERE session_username = $1`,
    [username]
  );
  if (result.rows.length === 0) {
    throw new Error('Social user could not be resolved');
  }
  return result.rows[0];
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

module.exports = { getPool, migrate, testConnection, getOrCreateSocialUser, close };
