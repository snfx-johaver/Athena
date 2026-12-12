'use strict';

const express = require('express');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
}

function normalizeFinding(body) {
  if (!exactKeys(body, ['idempotencyKey', 'kind', 'evidence'])
      || typeof body.idempotencyKey !== 'string' || !UUID.test(body.idempotencyKey)) return null;
  const { kind, evidence } = body;
  if (kind === 'voice-latency' && exactKeys(evidence, ['latenciesMs'])
      && Array.isArray(evidence.latenciesMs) && evidence.latenciesMs.length === 5
      && evidence.latenciesMs.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 600000)
      && evidence.latenciesMs.filter(n => n > 500).length >= 3) {
    return { key: body.idempotencyKey.toLowerCase(), kind, evidence: { latenciesMs: evidence.latenciesMs } };
  }
  if (kind === 'playback-failure' && exactKeys(evidence, ['failedChunks'])
      && Number.isSafeInteger(evidence.failedChunks) && evidence.failedChunks >= 1 && evidence.failedChunks <= 1000) {
    return { key: body.idempotencyKey.toLowerCase(), kind, evidence: { failedChunks: evidence.failedChunks } };
  }
  if (kind === 'voice-service-failure' && exactKeys(evidence, ['status'])
      && Number.isInteger(evidence.status)
      && (evidence.status === 424 || (evidence.status >= 500 && evidence.status <= 599))) {
    return { key: body.idempotencyKey.toLowerCase(), kind, evidence: { status: evidence.status } };
  }
  return null;
}

function createGridFindingsRouter({ pool, writeLimiter, logger }) {
  const router = express.Router();
  const owner = req => typeof req.session?.username === 'string' ? req.session.username.trim() : '';

  router.get('/', async (req, res) => {
    if (!owner(req)) return res.status(401).json({ error: 'Authenticated owner required' });
    try {
      const { rows } = await pool.query(
        `SELECT id, idempotency_key, source, kind, evidence, created_at FROM frost_grid_findings
         WHERE requested_by = $1 ORDER BY created_at DESC, id DESC LIMIT 100`, [owner(req)]
      );
      res.set('Cache-Control', 'no-store');
      return res.json({ findings: rows });
    } catch (error) {
      logger.error('app', 'GRID findings read failed', { message: error.message }, req.ip);
      return res.status(500).json({ error: 'Failed to load GRID findings' });
    }
  });

  router.post('/', writeLimiter, async (req, res) => {
    const requestedBy = owner(req);
    if (!requestedBy) return res.status(401).json({ error: 'Authenticated owner required' });
    const finding = normalizeFinding(req.body);
    if (!finding) return res.status(400).json({ error: 'Invalid ECHO browser observation' });
    try {
      const inserted = await pool.query(
        `INSERT INTO frost_grid_findings (requested_by, idempotency_key, source, kind, evidence)
         VALUES ($1, $2, 'echo-browser-monitor', $3, $4::jsonb)
         ON CONFLICT (requested_by, idempotency_key) DO NOTHING
         RETURNING id, idempotency_key, source, kind, evidence, created_at`,
        [requestedBy, finding.key, finding.kind, JSON.stringify(finding.evidence)]
      );
      const row = inserted.rows[0] || (await pool.query(
        `SELECT id, idempotency_key, source, kind, evidence, created_at FROM frost_grid_findings
         WHERE requested_by = $1 AND idempotency_key = $2`, [requestedBy, finding.key]
      )).rows[0];
      if (!row || row.source !== 'echo-browser-monitor' || row.kind !== finding.kind
          || JSON.stringify(row.evidence) !== JSON.stringify(finding.evidence)) {
        return res.status(409).json({ error: 'Idempotency key already used for a different finding' });
      }
      logger.info('app', 'GRID finding queued', {
        findingId: row.id, idempotencyKey: finding.key, kind: finding.kind,
        deduplicated: !inserted.rows.length,
      }, req.ip);
      res.set('Cache-Control', 'no-store');
      return res.status(inserted.rows.length ? 201 : 200).json({ finding: row, deduplicated: !inserted.rows.length });
    } catch (error) {
      logger.error('app', 'GRID finding write failed', { message: error.message }, req.ip);
      return res.status(500).json({ error: 'Failed to queue GRID finding' });
    }
  });

  return router;
}

module.exports = { createGridFindingsRouter, normalizeFinding };
