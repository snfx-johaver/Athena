'use strict';

/**
 * SNFX Logger — Safe, batched, self-maintaining logging system.
 *
 * Features:
 *   - Batched async writes (flushes every 5s or at 20 entries)
 *   - File fallback when PG is unavailable (capped at 5MB)
 *   - Auto-cleanup: retains 30 days, hard cap 50,000 rows
 *   - Message truncation (4KB message, 8KB metadata)
 *   - Categories: app, security, scheduler, ai
 *   - Levels: error, warn, info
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
    return { _serialization_error: true };
  }
  if (json.length > MAX_META_LEN) {
    // Try to keep only top-level keys with truncated values
    const trimmed = {};
    for (const [k, v] of Object.entries(obj)) {
      trimmed[k] = typeof v === 'string' ? v.slice(0, 200) : v;
    }
    try {
      json = JSON.stringify(trimmed);
      if (json.length > MAX_META_LEN) json = json.slice(0, MAX_META_LEN);
    } catch {
      return { _truncated: true };
    }
    return JSON.parse(json);
  }
  return obj;
}

// ---- File fallback ----
function writeToFallback(entry) {
  try {
    // Check size
    let size = 0;
    try { size = fs.statSync(FALLBACK_PATH).size; } catch {}
    if (size >= FALLBACK_MAX_BYTES) {
      // Truncate to last half
      const content = fs.readFileSync(FALLBACK_PATH, 'utf8');
      const lines = content.split('\n');
      const half = lines.slice(Math.floor(lines.length / 2));
      fs.writeFileSync(FALLBACK_PATH, half.join('\n'));
    }
    fs.appendFileSync(FALLBACK_PATH, JSON.stringify(entry) + '\n');
  } catch {
    // Cannot write anywhere — silently drop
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
async function cleanup() {
  if (!pgReady || !pool) return;
  try {
    // Delete old entries
    await pool.query(
      `DELETE FROM logs WHERE created_at < NOW() - INTERVAL '${RETENTION_DAYS} days'`
    );
    // Enforce row cap
    const { rows } = await pool.query('SELECT COUNT(*) as cnt FROM logs');
    const count = parseInt(rows[0].cnt);
    if (count > MAX_ROWS) {
      const excess = count - MAX_ROWS;
      await pool.query(
        `DELETE FROM logs WHERE id IN (SELECT id FROM logs ORDER BY created_at ASC LIMIT $1)`,
        [excess]
      );
    }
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
  async init(pgPool) {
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
                buffer.push(entry);
              } catch {}
            }
            fs.unlinkSync(FALLBACK_PATH);
            console.log(`[LOGGER] Drained ${lines.length} fallback entries into PG`);
          }
        }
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
};

module.exports = logger;
