#!/usr/bin/env node
'use strict';

/**
 * Athena Data Migration CLI
 * 
 * Migrates legacy JSON data to PostgreSQL.
 * Idempotent and incremental; legacy source JSON may no longer be present.
 * 
 * Usage:
 *   node migrate/run.js                   # Run all phases
 *   node migrate/run.js --dry-run         # Preview without writing
 *   node migrate/run.js --phase 1         # Run phase 1 only
 *   node migrate/run.js --verify          # Verify mode (counts + diff)
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// ---- CLI Args ----
const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const VERIFY_ONLY = args.includes('--verify');
const PHASE_FILTER = args.includes('--phase')
  ? parseInt(args[args.indexOf('--phase') + 1], 10)
  : null;

// ---- Config ----
const DATA_DIR = path.join(__dirname, '..', 'data');
const POOL_CONFIG = {
  host: process.env.PG_HOST || '127.0.0.1',
  port: parseInt(process.env.PG_PORT || '5432', 10),
  database: process.env.PG_DATABASE || 'snfx',
  user: process.env.PG_USER || '',
  password: process.env.PG_PASSWORD || '',
  max: 5,
  connectionTimeoutMillis: 10000,
};

let pool = null;
const log = [];

// ---- Logging ----
function info(msg) { const line = `[INFO]  ${msg}`; console.log(line); log.push(line); }
function warn(msg) { const line = `[WARN]  ${msg}`; console.warn(line); log.push(line); }
function error(msg) { const line = `[ERROR] ${msg}`; console.error(line); log.push(line); }

// ---- JSON helpers ----
function readJSON(file) {
  const filepath = path.join(DATA_DIR, file);
  if (!fs.existsSync(filepath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filepath, 'utf8'));
  } catch (e) {
    error(`Failed to parse ${file}: ${e.message}`);
    return null;
  }
}

// ---- Slug helper ----
function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200);
}

// ---- Schema Application ----
async function applySchema() {
  info('Applying schema...');
  const schemaSQL = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  
  if (DRY_RUN) {
    info('[DRY RUN] Would apply schema.sql and communication corpus migrations 009 through 011');
    return;
  }

  // Run the full schema as one statement block (supports DO $$ blocks)
  try {
    await pool.query(schemaSQL);
    info('Schema applied successfully');
  } catch (err) {
    // If the full execution fails, try statement-by-statement
    warn(`Full schema execution failed (${err.message}), trying statement-by-statement...`);
    
    // Split on semicolons that are NOT inside $$ blocks
    const statements = [];
    let current = '';
    let inDollarBlock = false;
    for (const line of schemaSQL.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('--')) continue;
      if (trimmed.includes('$$') && !inDollarBlock) inDollarBlock = true;
      else if (trimmed.includes('$$') && inDollarBlock) inDollarBlock = false;
      
      current += line + '\n';
      
      if (trimmed.endsWith(';') && !inDollarBlock) {
        if (current.trim()) statements.push(current.trim());
        current = '';
      }
    }
    if (current.trim()) statements.push(current.trim());

    for (const stmt of statements) {
      try {
        await pool.query(stmt);
      } catch (e) {
        if (e.code === '42710' || e.code === '42P07' || e.code === '42701') continue; // already exists
        warn(`  Schema warning: ${e.message.slice(0, 120)}`);
      }
    }
    info('Schema applied (statement-by-statement)');
  }
  await pool.query(fs.readFileSync(path.join(__dirname, '009_communication_corpus.sql'), 'utf8'));
  await pool.query(fs.readFileSync(path.join(__dirname, '010_email_cache_period.sql'), 'utf8'));
  await pool.query(fs.readFileSync(path.join(__dirname, '011_whatsapp_archive_metadata.sql'), 'utf8'));
  info('Communications corpus schema applied');
}

// ---- Migration Log ----
async function logMigration(name, phase, stats) {
  if (DRY_RUN) return;
  try {
    await pool.query(`
      INSERT INTO migration_log (migration_name, phase, records_processed, records_inserted, records_updated, records_skipped, completed_at, status)
      VALUES ($1, $2, $3, $4, $5, $6, NOW(), 'completed')
      ON CONFLICT (migration_name) DO UPDATE SET
        records_processed = EXCLUDED.records_processed,
        records_inserted = EXCLUDED.records_inserted,
        records_updated = EXCLUDED.records_updated,
        records_skipped = EXCLUDED.records_skipped,
        completed_at = NOW(),
        status = 'completed'
    `, [name, phase, stats.processed, stats.inserted, stats.updated, stats.skipped]);
  } catch (err) {
    warn(`Failed to log migration: ${err.message}`);
  }
}

// ============================================================================
// PHASE 1: users.json -> social_users, legacy posts.json -> blog_posts
// ============================================================================
async function migratePhase1() {
  info('═══ PHASE 1: Users & Blog Posts ═══');

  // ---- Users ----
  const usersData = readJSON('users.json');
  const userStats = { processed: 0, inserted: 0, updated: 0, skipped: 0 };

  if (usersData) {
    userStats.processed = 1;
    info(`  Users: found 1 user (${usersData.username})`);

    if (DRY_RUN) {
      info(`  [DRY RUN] Would upsert user: ${usersData.username}`);
      userStats.skipped = 1;
    } else {
      try {
        const result = await pool.query(`
          INSERT INTO social_users (session_username, display_name, password_hash, role, created_at, updated_at)
          VALUES ($1, $2, $3, 'admin', NOW(), NOW())
          ON CONFLICT (session_username) DO UPDATE SET
            password_hash = EXCLUDED.password_hash,
            updated_at = NOW()
          RETURNING (xmax = 0) AS inserted
        `, [usersData.username, usersData.username, usersData.passwordHash]);

        if (result.rows[0]?.inserted) {
          userStats.inserted = 1;
          info(`  Users: INSERTED ${usersData.username}`);
        } else {
          userStats.updated = 1;
          info(`  Users: UPDATED ${usersData.username}`);
        }
      } catch (err) {
        error(`  Users migration failed: ${err.message}`);
      }
    }
  } else {
    warn('  Users: users.json not found or empty');
  }

  await logMigration('phase1_users', 'phase1', userStats);

  // ---- Blog Posts ----
  const postsData = readJSON('posts.json');
  const postStats = { processed: 0, inserted: 0, updated: 0, skipped: 0 };

  if (Array.isArray(postsData) && postsData.length > 0) {
    postStats.processed = postsData.length;
    info(`  Posts: found ${postsData.length} blog posts`);

    // Get author ID for linking
    let authorId = null;
    if (!DRY_RUN) {
      try {
        const { rows } = await pool.query('SELECT id FROM social_users LIMIT 1');
        if (rows.length > 0) authorId = rows[0].id;
      } catch {}
    }

    for (const post of postsData) {
      if (!post.id || !post.title) {
        postStats.skipped++;
        warn(`  Posts: skipping invalid post (no id or title)`);
        continue;
      }

      if (DRY_RUN) {
        info(`  [DRY RUN] Would upsert post: ${post.id} "${post.title.slice(0, 50)}..."`);
        postStats.skipped++;
        continue;
      }

      try {
        const result = await pool.query(`
          INSERT INTO blog_posts (id, title, slug, excerpt, content, linkedin_url, published, published_at, user_id, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
          ON CONFLICT (id) DO UPDATE SET
            title = EXCLUDED.title,
            slug = EXCLUDED.slug,
            excerpt = EXCLUDED.excerpt,
            content = EXCLUDED.content,
            linkedin_url = EXCLUDED.linkedin_url,
            published = EXCLUDED.published,
            published_at = EXCLUDED.published_at,
            user_id = COALESCE(EXCLUDED.user_id, blog_posts.user_id),
            updated_at = NOW()
          RETURNING (xmax = 0) AS inserted
        `, [
          post.id,
          post.title,
          slugify(post.title),
          post.excerpt || '',
          post.content || '',
          post.linkedInUrl || '',
          !!post.published,
          post.date || null,
          authorId,
          post.date ? new Date(post.date) : new Date(),
        ]);

        if (result.rows[0]?.inserted) {
          postStats.inserted++;
        } else {
          postStats.updated++;
        }
      } catch (err) {
        postStats.skipped++;
        error(`  Posts: failed to upsert ${post.id}: ${err.message}`);
      }
    }

    info(`  Posts: ${postStats.inserted} inserted, ${postStats.updated} updated, ${postStats.skipped} skipped`);
  } else {
    info('  Posts: legacy posts.json not found or empty; skipping JSON import');
  }

  await logMigration('phase1_posts', 'phase1', postStats);
  return { userStats, postStats };
}

// ============================================================================
// PHASE 2: Social publish logs & scheduled jobs
// ============================================================================
async function migratePhase2() {
  info('═══ PHASE 2: Social Publish Logs & Scheduled Jobs ═══');

  const stats = { processed: 0, inserted: 0, updated: 0, skipped: 0 };

  // Check if social_posts table exists (from social module)
  try {
    const { rows } = await pool.query(`
      SELECT COUNT(*) as count FROM information_schema.tables 
      WHERE table_name = 'social_posts'
    `);

    if (parseInt(rows[0].count) > 0) {
      // Publish logs already exist in the social module — no need to migrate them
      if (!DRY_RUN) {
        const { rows: logCount } = await pool.query('SELECT COUNT(*) as count FROM publish_logs');
        info(`  Publish logs: ${logCount[0].count} records already in place (managed by social module)`);
      } else {
        info(`  [DRY RUN] Would check publish logs from social module`);
      }

      // Migrate scheduled social_posts → scheduled_jobs
      if (!DRY_RUN) {
        const { rows: scheduled } = await pool.query(`
          SELECT id, content, media_urls, platforms, scheduled_at, metadata, created_at
          FROM social_posts
          WHERE status = 'scheduled' AND scheduled_at IS NOT NULL
        `);

        for (const job of scheduled) {
          stats.processed++;
          try {
            const result = await pool.query(`
              INSERT INTO scheduled_jobs (id, job_type, status, payload, scheduled_at, created_at, updated_at)
              VALUES ($1, 'social_publish', 'pending', $2, $3, $4, NOW())
              ON CONFLICT (id) DO NOTHING
              RETURNING id
            `, [
              job.id,
              JSON.stringify({ content: job.content, media_urls: job.media_urls, platforms: job.platforms, metadata: job.metadata }),
              job.scheduled_at,
              job.created_at,
            ]);
            if (result.rowCount > 0) stats.inserted++;
            else stats.skipped++;
          } catch (err) {
            stats.skipped++;
            warn(`  Scheduled jobs: skip ${job.id}: ${err.message}`);
          }
        }

        info(`  Scheduled jobs: ${stats.inserted} migrated, ${stats.skipped} already existed`);
      } else {
        info(`  [DRY RUN] Would migrate scheduled social_posts → scheduled_jobs`);
      }
    } else {
      info('  Social tables not yet created — skipping phase 2 (safe to re-run later)');
    }
  } catch (err) {
    warn(`  Phase 2 skipped: ${err.message}`);
  }

  await logMigration('phase2_social', 'phase2', stats);
  return stats;
}

// ============================================================================
// PHASE 3: Embeddings backfill (optional)
// ============================================================================
async function migratePhase3() {
  info('═══ PHASE 3: Embeddings Backfill (optional) ═══');

  const stats = { processed: 0, inserted: 0, updated: 0, skipped: 0 };

  // Check if embeddings table exists and pgvector is available
  try {
    await pool.query('SELECT 1 FROM embeddings LIMIT 0');
  } catch {
    info('  Embeddings table not available — skipping phase 3');
    return stats;
  }

  // Deterministic bounded rebuild. Existing rows are replaced because a row
  // can be present with stale content, visibility, model, or dimensions.
  const { rows: postsWithout } = await pool.query(`
    SELECT bp.id, bp.title, bp.slug, bp.content, bp.published, bp.updated_at,
           su.session_username AS owner_username
    FROM blog_posts bp
    LEFT JOIN social_users su ON su.id = bp.user_id
    WHERE bp.content IS NOT NULL AND bp.content != ''
    ORDER BY bp.id
    LIMIT 500
  `);

  stats.processed = postsWithout.length;

  if (postsWithout.length === 0) {
    info('  No blog posts require indexing');
    return stats;
  }

  info(`  Rebuilding ${postsWithout.length} blog post embeddings`);

  if (DRY_RUN) {
    info(`  [DRY RUN] Would generate embeddings for ${postsWithout.length} posts`);
    stats.skipped = postsWithout.length;
    return stats;
  }

  const { applicationEndpoint, applicationKey, fetchLocalInference } = require('../lib/llamaConnection');
  const localaiUrl = applicationEndpoint({}, process.env);
  if (!localaiUrl) {
    stats.skipped += postsWithout.length;
    warn('  Embeddings not generated: configure LLAMA_BASE_URL for this instance');
    return stats;
  }
  const localaiKey = applicationKey({}, process.env);
  const embeddingModel = process.env.EMBEDDING_MODEL || '';
  if (!embeddingModel) {
    stats.skipped += postsWithout.length;
    warn('  Embeddings not generated: configure an explicitly served EMBEDDING_MODEL');
    return stats;
  }
  const embeddingDimensions = parseInt(process.env.EMBEDDING_DIMENSIONS || '768', 10);

  for (const post of postsWithout) {
    // Strip HTML for embedding
    const plainText = post.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (plainText.length < 50) {
      stats.skipped++;
      continue;
    }

    try {
      const resp = await fetchLocalInference(localaiUrl, '/embeddings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(localaiKey ? { 'Authorization': `Bearer ${localaiKey}` } : {}),
        },
        body: JSON.stringify({ model: embeddingModel, input: plainText.slice(0, 8000) }),
      });

      if (!resp.ok) {
        stats.skipped++;
        warn(`  Embedding failed for ${post.id}: HTTP ${resp.status}`);
        continue;
      }

      const data = await resp.json();
      const embedding = data.data?.[0]?.embedding;

      if (!embedding || embedding.length !== embeddingDimensions) {
        stats.skipped++;
        warn(`  Embedding dimension mismatch for ${post.id}: expected ${embeddingDimensions}, received ${embedding?.length || 0}`);
        continue;
      }

      await pool.query(
        `DELETE FROM embeddings WHERE source_type = 'blog_post' AND source_id = $1`,
        [post.id]
      );
      await pool.query(`
        INSERT INTO embeddings (
          source_type, source_id, chunk_index, content, content_preview,
          embedding, embedding_model, embedding_dimensions, visibility,
          owner_username, title, slug, source_updated_at, metadata
        )
        VALUES ('blog_post', $1, 0, $2, $3, $4::vector, $5, $6, $7, $8, $9, $10, $11, $12)
      `, [
        post.id,
        plainText.slice(0, 8000),
        plainText.slice(0, 200),
        `[${embedding.join(',')}]`,
        embeddingModel,
        embeddingDimensions,
        post.published ? 'public' : 'private',
        post.owner_username,
        post.title,
        post.slug || '',
        post.updated_at,
        JSON.stringify({ published: post.published }),
      ]);

      stats.inserted++;
    } catch (err) {
      stats.skipped++;
      warn(`  Embedding error for ${post.id}: ${err.message}`);
    }
  }

  const stale = await pool.query(`
    DELETE FROM embeddings e
    WHERE e.source_type = 'blog_post'
      AND NOT EXISTS (SELECT 1 FROM blog_posts bp WHERE bp.id = e.source_id)
  `);
  stats.updated = stale.rowCount;

  info(`  Embeddings: ${stats.inserted} generated, ${stats.skipped} skipped, ${stats.updated} stale deleted`);
  await logMigration('phase3_embeddings', 'phase3', stats);
  return stats;
}

// ============================================================================
// VERIFICATION
// ============================================================================
async function verify() {
  info('═══ VERIFICATION ═══');
  const issues = [];

  // Users
  const usersJson = readJSON('users.json');
  const { rows: usersPg } = await pool.query('SELECT COUNT(*) as count FROM social_users');
  const jsonUserCount = usersJson ? 1 : 0;
  const pgUserCount = parseInt(usersPg[0].count);
  info(`  Users: JSON=${jsonUserCount}, PG=${pgUserCount}`);
  if (jsonUserCount > pgUserCount) issues.push(`Users count mismatch: JSON=${jsonUserCount} PG=${pgUserCount}`);

  // Blog Posts
  const postsJson = readJSON('posts.json');
  const { rows: postsPg } = await pool.query('SELECT COUNT(*) as count FROM blog_posts');
  const pgPostCount = parseInt(postsPg[0].count);
  if (!Array.isArray(postsJson)) {
    info(`  Posts: legacy JSON not present, PG=${pgPostCount}`);
  } else {
    info(`  Posts: legacy JSON=${postsJson.length}, PG=${pgPostCount}`);
    if (postsJson.length !== pgPostCount) issues.push(`Posts count mismatch: JSON=${postsJson.length} PG=${pgPostCount}`);
  }

  // Check individual post IDs exist in PG
  let missingInPg = 0;
  if (Array.isArray(postsJson)) {
    for (const post of postsJson) {
      const { rows } = await pool.query('SELECT 1 FROM blog_posts WHERE id = $1', [post.id]);
      if (rows.length === 0) missingInPg++;
    }
  }
  if (missingInPg > 0) {
    issues.push(`${missingInPg} posts in JSON not found in PG`);
    warn(`  Posts: ${missingInPg} JSON posts missing in PostgreSQL`);
  }

  // Embeddings
  try {
    const { rows: embPg } = await pool.query(
      `SELECT COUNT(*) AS count,
              COUNT(DISTINCT (source_type, source_id)) AS sources
         FROM embeddings
        WHERE source_type = ANY($1::text[])`,
      [['blog_post', 'site_content', 'frost_board', 'markdown', 'grid']]
    );
    info(`  Embeddings: ${embPg[0].sources} site knowledge sources / ${embPg[0].count} chunks`);
  } catch {
    info('  Embeddings: table not available');
  }

  // Migration log
  try {
    const { rows: migLog } = await pool.query('SELECT migration_name, status, records_processed, completed_at FROM migration_log ORDER BY completed_at DESC');
    if (migLog.length > 0) {
      info('  Migration history:');
      for (const m of migLog) {
        info(`    ${m.migration_name}: ${m.status} (${m.records_processed} records, ${m.completed_at?.toISOString() || 'n/a'})`);
      }
    }
  } catch {
    info('  Migration log: not yet created');
  }

  // Summary
  info('');
  if (issues.length === 0) {
    info('✓ VERIFICATION PASSED — all data consistent');
  } else {
    warn(`✗ VERIFICATION FOUND ${issues.length} ISSUE(S):`);
    issues.forEach(i => warn(`  - ${i}`));
  }

  return issues;
}

// ============================================================================
// MAIN
// ============================================================================
async function main() {
  if (!POOL_CONFIG.user) {
    throw new Error('PG_USER must be configured before running a data migration');
  }
  const startTime = Date.now();
  info('╔═══════════════════════════════════════════════════════╗');
  info('║   Athena Data Migration                              ║');
  info(`║   Mode: ${DRY_RUN ? 'DRY RUN' : VERIFY_ONLY ? 'VERIFY' : 'EXECUTE'}${PHASE_FILTER ? ` (Phase ${PHASE_FILTER} only)` : ''}                           ║`);
  info(`║   Target: ${POOL_CONFIG.host}:${POOL_CONFIG.port}/${POOL_CONFIG.database}     ║`);
  info('╚═══════════════════════════════════════════════════════╝');
  info('');

  // Connect
  try {
    pool = new Pool(POOL_CONFIG);
    await pool.query('SELECT 1');
    info('PostgreSQL connection established');
  } catch (err) {
    error(`Cannot connect to PostgreSQL: ${err.message}`);
    process.exit(1);
  }

  try {
    if (VERIFY_ONLY) {
      await verify();
    } else {
      // Apply schema first
      await applySchema();
      info('');

      // Run phases
      if (!PHASE_FILTER || PHASE_FILTER === 1) await migratePhase1();
      info('');
      if (!PHASE_FILTER || PHASE_FILTER === 2) await migratePhase2();
      info('');
      if (!PHASE_FILTER || PHASE_FILTER === 3) await migratePhase3();
      info('');

      // Auto-verify after migration
      await verify();
    }
  } catch (err) {
    error(`Migration failed: ${err.message}`);
    error(err.stack);
  } finally {
    await pool.end();
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
    info('');
    info(`Migration completed in ${elapsed}s`);

    // Write log file
    const logFile = path.join(__dirname, '..', 'data', `migration-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    try {
      fs.writeFileSync(logFile, log.join('\n'));
      info(`Log written to: ${logFile}`);
    } catch {}
  }
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
