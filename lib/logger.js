'use strict';

/**
 * Athena Logger — Safe, batched, self-maintaining logging system.
 *
 * Features:
 *   - Batched async writes (flushes every 5s or at 20 entries)
 *   - File fallback when PG is unavailable (capped at 5MB)
 *   - Auto-cleanup: retains 30 days, hard cap 50,000 rows
 *   - Message truncation (4KB message, 8KB metadata)
 *   - Categories: app, security, scheduler, ai, voice
 *   - Levels: error, warn, info
 *
 * TWO KINDS OF ROW LIVE HERE, AND THEY NEED OPPOSITE POLICIES.
 *
 * Most of this table is operational noise: what happened, recently, so somebody
 * can debug it. Thirty-day retention is exactly right for that, because old
 * noise is worthless and unbounded growth is not.
 *
 * `voice` is not that. Those rows are the measured corpus behind
 * SPEECH_LEVEL_THRESHOLD, a constant that lives for years, and for a corpus
 * "retention" is simply deletion on a timer. This store was chosen BECAUSE it
 * already had a retention policy and a row cap, and that policy is what made it
 * the wrong home -- so the exemption below is not a nicety, it is the thing that
 * makes the choice correct.
 *
 * The failure it prevents is quiet, which is why it is worth the words. A
 * container rebuild destroying the corpus was discrete and noticeable: it
 * happened, and it was found. A 30-day rolling window ALWAYS RETURNS ROWS AND
 * NEVER REPORTS THAT IT IS TRUNCATED. The next person to tune the threshold
 * queries this table, gets data, and has no signal they are looking at one
 * month instead of the whole history.
 *
 * Usage:
 *   const logger = require('./lib/logger');
 *   await logger.init(dal.getPool());
 *   logger.error('app', 'Something broke', { route: '/api/foo', stack: err.stack });
 *   logger.security('warn', 'Rate limited', { ip: '1.2.3.4' });
 */

const fs = require('fs');
const path = require('path');

const MAX_MESSAGE_LEN = 4096;
const MAX_META_LEN = 8192;
const BATCH_SIZE = 20;
const FLUSH_INTERVAL_MS = 5000;
const MAX_ROWS = 50000;
const RETENTION_DAYS = 30;
const DEFAULT_VOICE_TEXT_RETENTION_DAYS = 90;
const MAX_VOICE_TEXT_RETENTION_DAYS = 3650;
let voiceTextRetentionDays = DEFAULT_VOICE_TEXT_RETENTION_DAYS;

function validateVoiceTextRetentionDays(value) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_VOICE_TEXT_RETENTION_DAYS) {
    throw new RangeError(`Voice text retention must be a whole number from 1 to ${MAX_VOICE_TEXT_RETENTION_DAYS} days`);
  }
  return value;
}

function withoutVoiceText(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return metadata;
  const measurements = { ...metadata };
  delete measurements.text;
  return measurements;
}

function voiceTextRetentionPlan(days = voiceTextRetentionDays) {
  return {
    sql: `UPDATE logs SET metadata = metadata - 'text'
      WHERE category = 'voice' AND metadata ? 'text'
        AND created_at < NOW() - ($1 * INTERVAL '1 day')`,
    params: [validateVoiceTextRetentionDays(days)],
  };
}

// Categories that are EVIDENCE rather than operational noise, and so are exempt
// from row age-based retention. Voice transcript text has a separate expiry.
//
// Exported, and every consumer reads THIS list. A second copy in server.js or in
// a test would be a list that drifts, and the failure mode of a drifted copy is
// that the exemption silently stops covering the category it was written for --
// which is the same defect as the one it exists to prevent, one layer up.
const DURABLE_CATEGORIES = Object.freeze(['voice']);

// Exempt from age, NOT from bounds. "Keep forever" is how a log table becomes a
// disk-space incident, and a corpus does not need to be infinite to be useful --
// it needs to outlive the constant it justifies. At the measured ~41 rows/day
// across ALL categories, 5,000 voice turns is years of speaking, and evicting
// oldest-first past that keeps the recent corpus, which is the one that
// describes the microphone and room as they are now.
const MAX_DURABLE_ROWS = 5000;
const FALLBACK_MAX_BYTES = 5 * 1024 * 1024; // 5MB
const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // Every 6 hours

const FALLBACK_PATH = path.join(__dirname, '..', 'data', 'logs-fallback.jsonl');

let pool = null;
let pgReady = false;
let buffer = [];
let flushTimer = null;
let cleanupTimer = null;
let tableCreated = false;

// ---- Schema (applied on init) ----
const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS logs (
  id BIGSERIAL PRIMARY KEY,
  level VARCHAR(10) NOT NULL DEFAULT 'info',
  category VARCHAR(30) NOT NULL DEFAULT 'app',
  message TEXT NOT NULL,
  metadata JSONB,
  ip VARCHAR(45),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_logs_created_at ON logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_level_cat ON logs(level, category);
`;

// ---- Helpers ----
function truncate(str, max) {
  if (!str) return '';
  if (typeof str !== 'string') str = String(str);
  return str.length > max ? str.slice(0, max) + '…[truncated]' : str;
}

function safeMeta(obj) {
  if (!obj) return null;
  let json;
  try {
    json = JSON.stringify(obj);
  } catch {
    console.error('[LOGGER] Metadata serialization failed; storing an error marker');
    return { _serialization_error: true };
  }
  if (json === undefined) {
    console.error('[LOGGER] Metadata is not JSON serializable; storing an error marker');
    return { _serialization_error: true };
  }
  const normalized = JSON.parse(json);
  if (Buffer.byteLength(json, 'utf8') <= MAX_META_LEN) return normalized;

  const fields = ['"_truncated":true'];
  let bytes = Buffer.byteLength(`{${fields[0]}}`, 'utf8');
  const entries = typeof normalized === 'object' && normalized !== null
    ? Object.entries(normalized) : [['value', normalized]];
  for (const [key, value] of entries) {
    if (key === '_truncated') continue;
    const field = `${JSON.stringify(key)}:${JSON.stringify(
      typeof value === 'string' ? value.slice(0, 200) : value
    )}`;
    const size = Buffer.byteLength(field, 'utf8') + 1;
    if (bytes + size <= MAX_META_LEN) {
      fields.push(field);
      bytes += size;
    }
  }
  return JSON.parse(`{${fields.join(',')}}`);
}

// ---- File fallback ----
function writeToFallback(entry) {
  if (entry.category === 'voice') entry = { ...entry, metadata: withoutVoiceText(entry.metadata) };
  try {
    // Check size
    let size = 0;
    try { size = fs.statSync(FALLBACK_PATH).size; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (size >= FALLBACK_MAX_BYTES) {
      // Truncate to last half
      const content = fs.readFileSync(FALLBACK_PATH, 'utf8');
      const lines = content.split('\n');
      const half = lines.slice(Math.floor(lines.length / 2));
      fs.writeFileSync(FALLBACK_PATH, half.join('\n'));
    }
    fs.appendFileSync(FALLBACK_PATH, JSON.stringify(entry) + '\n');
  } catch (error) {
    console.error('[LOGGER] Fallback write failed; log entry lost:', error.code || 'unknown error');
  }
}

// ---- Flush buffer to PG ----
async function flush() {
  if (buffer.length === 0) return;

  const batch = buffer.splice(0, buffer.length);

  if (!pgReady || !pool) {
    batch.forEach(writeToFallback);
    return;
  }

  try {
    // Build multi-row INSERT
    const values = [];
    const params = [];
    let idx = 1;
    for (const entry of batch) {
      values.push(`($${idx}, $${idx + 1}, $${idx + 2}, $${idx + 3}, $${idx + 4}, $${idx + 5})`);
      params.push(entry.level, entry.category, entry.message, JSON.stringify(entry.metadata), entry.ip || null, entry.created_at);
      idx += 6;
    }

    await pool.query(
      `INSERT INTO logs (level, category, message, metadata, ip, created_at) VALUES ${values.join(', ')}`,
      params
    );
  } catch (err) {
    // PG write failed — fallback to file
    console.error('[LOGGER] Flush failed:', err.message);
    batch.forEach(writeToFallback);
    pgReady = false;
    // Try to recover on next flush
    setTimeout(() => { pgReady = !!pool; }, 30000);
  }
}

// ---- Cleanup: retention + cap ----
//
// Three evictions, and the split is the point. Before this, both evictions were
// category-blind: age deleted anything older than 30 days, and the row cap
// deleted oldest-first across the whole table. Either one destroys the voice
// corpus on a timer, and neither reports having done it.
//
// The decision is a PURE FUNCTION of the two population counts, so it can be
// exercised without a database, without timers, and without `init()` -- which
// drains and unlinks data/logs-fallback.jsonl, a real file under the live
// content mount that no test should be able to touch. The queries below are the
// exact strings that reach Postgres; the test asserts on those rather than on a
// paraphrase of them.
const RETENTION_SQL =
  `DELETE FROM logs
    WHERE created_at < NOW() - INTERVAL '${RETENTION_DAYS} days'
      AND category <> ALL($1)`;

// Oldest-first within one population. The subquery repeats the population
// filter: an eviction that counts one set and deletes from another is a bound
// on one population enforced against a different one.
const OPERATIONAL_CAP_SQL =
  `DELETE FROM logs WHERE id IN (
     SELECT id FROM logs WHERE category <> ALL($2)
      ORDER BY created_at ASC LIMIT $1
   )`;

const DURABLE_CAP_SQL =
  `DELETE FROM logs WHERE id IN (
     SELECT id FROM logs WHERE category = ANY($2)
      ORDER BY created_at ASC LIMIT $1
   )`;

/**
 * Which eviction queries to run, given how many rows are in each population.
 * Returns them in execution order; element 0 is always the age retention.
 */
function cleanupPlan({ operationalCount = 0, durableCount = 0 } = {}) {
  const ops = [
    { name: 'retention', sql: RETENTION_SQL, params: [DURABLE_CATEGORIES] },
  ];
  if (operationalCount > MAX_ROWS) {
    ops.push({
      name: 'operational-cap',
      sql: OPERATIONAL_CAP_SQL,
      params: [operationalCount - MAX_ROWS, DURABLE_CATEGORIES],
    });
  }
  if (durableCount > MAX_DURABLE_ROWS) {
    ops.push({
      name: 'durable-cap',
      sql: DURABLE_CAP_SQL,
      params: [durableCount - MAX_DURABLE_ROWS, DURABLE_CATEGORIES],
    });
  }
  return ops;
}

/**
 * The WHERE clause for an admin log clear.
 *
 * An UNFILTERED clear means the operational noise, not the evidence. The admin
 * "Clear All" button posts no body at all, so before this the query was a bare
 * `DELETE FROM logs` and routine log hygiene also destroyed the measured corpus
 * behind SPEECH_LEVEL_THRESHOLD. Naming a category explicitly still deletes it:
 * this is a footgun guard, not a permission boundary. `kept` is returned so the
 * caller can say what survived instead of implying "All" was literal.
 */
function clearPlan({ before, category } = {}) {
  const conditions = [];
  const params = [];
  let idx = 1;
  if (before) { conditions.push(`created_at < $${idx++}`); params.push(before); }
  if (category) { conditions.push(`category = $${idx++}`); params.push(category); }

  const kept = (!category && DURABLE_CATEGORIES.length > 0) ? DURABLE_CATEGORIES : [];
  if (kept.length > 0) { conditions.push(`category <> ALL($${idx++})`); params.push(DURABLE_CATEGORIES); }

  const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
  return { sql: `DELETE FROM logs ${where} RETURNING id`, params, kept };
}

async function cleanup() {
  if (!pgReady || !pool) return;
  try {
    await logger.expireVoiceText();
    // Retention FIRST, then count what remains. Counting before deleting would
    // let the cap evict `excess` rows that retention had already removed,
    // taking the table below its own limit.
    const [retention] = cleanupPlan();
    await pool.query(retention.sql, retention.params);

    const operational = await pool.query(
      'SELECT COUNT(*) as cnt FROM logs WHERE category <> ALL($1)',
      [DURABLE_CATEGORIES]
    );
    const durable = await pool.query(
      'SELECT COUNT(*) as cnt FROM logs WHERE category = ANY($1)',
      [DURABLE_CATEGORIES]
    );

    const caps = cleanupPlan({
      operationalCount: parseInt(operational.rows[0].cnt),
      durableCount: parseInt(durable.rows[0].cnt),
    }).slice(1); // element 0 is the retention already run above
    for (const op of caps) await pool.query(op.sql, op.params);
  } catch (err) {
    console.error('[LOGGER] Cleanup failed:', err.message);
  }
}

// ---- Public API ----
// --- SECURITY: The caller's "ip" ultimately derives from request headers and
// is rendered in the admin log tables. Anything that is not an address shape is
// an injection attempt, not an address, so drop it here rather than storing it
// and relying on every consumer to escape correctly. ---
function sanitiseIp(ip) {
  if (typeof ip !== 'string') return null;
  const trimmed = ip.trim();
  if (!trimmed || trimmed.length > 45) return null;
  return /^[0-9a-fA-F:.]+$/.test(trimmed) ? trimmed : null;
}

function log(level, category, message, metadata, ip) {
  const entry = {
    level,
    category,
    message: truncate(message, MAX_MESSAGE_LEN),
    metadata: safeMeta(metadata),
    ip: sanitiseIp(ip),
    created_at: new Date().toISOString(),
  };

  buffer.push(entry);

  if (buffer.length >= BATCH_SIZE) {
    flush();
  }
}

const logger = {
  /**
   * Initialize the logger with a PG pool.
   * Creates the logs table if it doesn't exist.
   */
  async init(pgPool, options = {}) {
    voiceTextRetentionDays = validateVoiceTextRetentionDays(
      options.voiceTextRetentionDays === undefined
        ? DEFAULT_VOICE_TEXT_RETENTION_DAYS : options.voiceTextRetentionDays
    );
    pool = pgPool;
    if (pool) {
      try {
        await pool.query(CREATE_TABLE_SQL);
        pgReady = true;
        tableCreated = true;

        // Drain any fallback file entries into PG
        if (fs.existsSync(FALLBACK_PATH)) {
          const lines = fs.readFileSync(FALLBACK_PATH, 'utf8').trim().split('\n').filter(Boolean);
          if (lines.length > 0) {
            for (const line of lines) {
              try {
                const entry = JSON.parse(line);
                if (entry.category === 'voice') entry.metadata = withoutVoiceText(entry.metadata);
                buffer.push(entry);
              } catch {}
            }
            fs.unlinkSync(FALLBACK_PATH);
            console.log(`[LOGGER] Drained ${lines.length} fallback entries into PG`);
          }
        }
        await logger.expireVoiceText();
      } catch (err) {
        console.warn('[LOGGER] PG init failed — file-only mode:', err.message);
        pgReady = false;
      }
    }

    // Start periodic flush
    flushTimer = setInterval(flush, FLUSH_INTERVAL_MS);

    // Start periodic cleanup
    cleanupTimer = setInterval(cleanup, CLEANUP_INTERVAL_MS);
    // Run initial cleanup after 30s
    setTimeout(cleanup, 30000);
  },

  /** Shut down: flush remaining entries and clear timers */
  async shutdown() {
    if (flushTimer) clearInterval(flushTimer);
    if (cleanupTimer) clearInterval(cleanupTimer);
    await flush();
  },

  // ---- Convenience methods ----
  info(category, message, meta, ip) { log('info', category, message, meta, ip); },
  warn(category, message, meta, ip) { log('warn', category, message, meta, ip); },
  error(category, message, meta, ip) { log('error', category, message, meta, ip); },

  // Category shortcuts
  security(level, message, meta, ip) { log(level, 'security', message, meta, ip); },
  scheduler(level, message, meta) { log(level, 'scheduler', message, meta); },
  ai(level, message, meta) { log(level, 'ai', message, meta); },

  /** Express error-logging middleware (use AFTER routes) */
  expressErrorHandler() {
    return (err, req, res, next) => {
      log('error', 'app', `${req.method} ${req.originalUrl} — ${err.message}`, {
        stack: err.stack ? err.stack.split('\n').slice(0, 5).join('\n') : undefined,
        status: err.status || err.statusCode || 500,
      }, req.ip);
      next(err);
    };
  },

  /** Whether PG logging is active */
  get isReady() { return pgReady; },
  get voiceTextRetentionDays() { return voiceTextRetentionDays; },
  configureVoiceTextRetention(days) {
    voiceTextRetentionDays = validateVoiceTextRetentionDays(days);
  },
  async expireVoiceText() {
    if (!pgReady || !pool) throw new Error('Database logging is unavailable');
    const plan = voiceTextRetentionPlan();
    return pool.query(plan.sql, plan.params);
  },
  DEFAULT_VOICE_TEXT_RETENTION_DAYS,
  MAX_VOICE_TEXT_RETENTION_DAYS,
  validateVoiceTextRetentionDays,
  voiceTextRetentionPlan,
  withoutVoiceText,

  // Exported so server.js and the tests read the SAME list rather than each
  // keeping a copy. See the DURABLE_CATEGORIES declaration.
  DURABLE_CATEGORIES,
  MAX_DURABLE_ROWS,
  MAX_ROWS,
  RETENTION_DAYS,

  // Pure decision functions, exported for exercise rather than for use
  // elsewhere: they let a test run the real query strings and the real
  // branching without a database, without timers, and without init().
  cleanupPlan,
  clearPlan,
};

module.exports = logger;
