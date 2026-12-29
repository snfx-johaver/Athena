'use strict';

const express = require('express');
const { verifyOwnerAccount } = require('./ownerAccount');

function createFrostEffectsAdminRouter({ getPool, onError = () => {} }) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    next();
  });
  async function checkOwner(client, req) {
    try {
      return (await verifyOwnerAccount(client, { session: req.session, sessionId: req.sessionID })).id;
    } catch (error) {
      if (error.code !== 'owner-account-required') throw error;
      throw Object.assign(new Error('A current administrator account is required.'), { status: 403 });
    }
  }
  async function transaction(work) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  function failure(res, error) {
    onError({ code: 'effects-admin-unavailable' });
    return res.status(error.status || 503).json({ error: error.status ? error.message : 'Effect review was not confirmed.' });
  }
  router.get('/', async (req, res) => {
    try {
      const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset % 100 !== 0) {
        return res.status(400).json({ error: 'Invalid effect review page.' });
      }
      const rows = await transaction(async client => {
        await checkOwner(client, req);
        const { rows } = await client.query(`SELECT action_id, tool, task_id, tool_call_id, state, external_ref,
          attempt_count, created_at, updated_at, updated_at::text AS version FROM frost_effects
          WHERE state IN ('intended','attempting','unknown') ORDER BY updated_at ASC, action_id LIMIT 101 OFFSET $1`, [offset]);
        return rows;
      });
      res.json({ effects: rows.slice(0, 100), hasMore: rows.length > 100 });
    } catch (error) { failure(res, error); }
  });
  router.post('/:id/resolve', async (req, res) => {
    const { state, version, decision, note, confirmation } = req.body || {};
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(req.params.id)
        || !['intended', 'attempting', 'unknown'].includes(state)
        || typeof version !== 'string' || version.length > 100
        || !['succeeded', 'failed'].includes(decision) || typeof note !== 'string'
        || !note.trim() || note.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)
        || confirmation !== 'I VERIFIED THIS EFFECT IS NOT RUNNING') {
      return res.status(400).json({ error: 'A current effect, decision, note and explicit confirmation are required.' });
    }
    try {
      const effect = await transaction(async client => {
        const ownerId = await checkOwner(client, req);
        const result = await client.query(`UPDATE frost_effects SET state=$4, updated_at=clock_timestamp()
          WHERE action_id=$1 AND state=$2 AND updated_at=$3::timestamptz RETURNING action_id,tool,state`,
        [req.params.id, state, version, decision]);
        if (!result.rows.length) throw Object.assign(new Error('Effect changed. Refresh before deciding.'), { status: 409 });
        await client.query(`INSERT INTO frost_effect_resolutions
          (action_id,previous_state,decision,owner_id,owner_username,note) VALUES ($1,$2,$3,$4,$5,$6)`,
        [req.params.id, state, decision, ownerId, req.session.username, note.trim()]);
        await client.query(`INSERT INTO audit_log(username,action,details,ip) VALUES ($1,$2,$3,$4)`,
          [req.session.username, 'frost.effect.resolve', JSON.stringify({
            actionId: req.params.id, previousState: state, decision, note: note.trim(),
          }), req.ip || null]);
        return result.rows[0];
      });
      res.json({ effect });
    } catch (error) { failure(res, error); }
  });
  return router;
}

module.exports = { createFrostEffectsAdminRouter };
