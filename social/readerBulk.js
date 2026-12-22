'use strict';

const express = require('express');
const editions = require('./readerEditions');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failure = (status, message) => Object.assign(new Error(message), { status });
const validRevision = value => Number.isInteger(value) && value >= 0 && value < 2147483647;

function createReaderBulkRouter({ getPool, getUser }) {
  const router = express.Router();
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader] Bulk request failed:', error.status ? error.message : 'internal error');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Reader bulk request failed.' });
  });
  const bumpQueue = (client, userId) => client.query(`INSERT INTO reader_podcast_queue_revisions (user_id, revision)
    VALUES ($1, 1) ON CONFLICT (user_id) DO UPDATE SET revision = reader_podcast_queue_revisions.revision + 1 RETURNING revision`, [userId]);

  router.post('/bulk/:kind', handle(async (req, res) => {
    const { entries, queueRevision } = req.body || {};
    const kind = req.params.kind;
    if (!['saved', 'listen'].includes(kind) || !Array.isArray(entries) || !entries.length || entries.length > 100
        || entries.some(item => !item || typeof item.id !== 'string' || !uuid.test(item.id) || !validRevision(item.revision))
        || new Set(entries.map(item => item.id.toLowerCase())).size !== entries.length
        || kind === 'listen' && !validRevision(queueRevision)) throw failure(400, 'Invalid bulk request.');
    const user = await getUser(req.session);
    const result = await editions.transaction(getPool(), user.id, async client => {
      const current = await client.query(`SELECT e.id, e.revision, e.is_saved, e.audio_url, e.podcast_state,
        e.podcast_state_revision, e.podcast_new_until FROM reader_entries e
        JOIN reader_feeds f ON f.id = e.feed_id WHERE f.user_id = $1 AND e.id = ANY($2::uuid[])
        ORDER BY e.id FOR UPDATE OF e`, [user.id, entries.map(item => item.id)]);
      const rows = new Map(current.rows.map(row => [row.id.toLowerCase(), row]));
      if (entries.some(item => rows.get(item.id.toLowerCase())?.revision !== item.revision)) {
        throw failure(409, 'Story state changed or is unavailable.');
      }
      const changes = [];
      let nextQueueRevision = null;
      if (kind === 'saved') {
        for (const item of entries) {
          const row = rows.get(item.id.toLowerCase());
          if (row.is_saved) continue;
          const updated = await client.query('UPDATE reader_entries SET is_saved = true, revision = revision + 1 WHERE id = $1 RETURNING revision', [row.id]);
          changes.push({ id: row.id, revision: updated.rows[0].revision, is_saved: row.is_saved });
        }
      } else {
        if (current.rows.some(row => !row.audio_url)) throw failure(400, 'Every selected story must have podcast audio.');
        const revision = await client.query('SELECT revision FROM reader_podcast_queue_revisions WHERE user_id = $1', [user.id]);
        if ((revision.rows[0]?.revision || 0) !== queueRevision) throw failure(409, 'Podcast queue changed on another device.');
        const queue = await client.query('SELECT entry_id, position FROM reader_podcast_queue WHERE user_id = $1 ORDER BY position', [user.id]);
        const queued = new Set(queue.rows.map(row => row.entry_id.toLowerCase()));
        const add = entries.filter(item => !queued.has(item.id.toLowerCase()));
        if (queue.rows.length + add.length > 100) throw failure(409, 'Podcast queue is full.');
        let position = queue.rows.reduce((max, row) => Math.max(max, Number(row.position)), 0);
        for (const item of add) {
          const row = rows.get(item.id.toLowerCase());
          await client.query('INSERT INTO reader_podcast_queue (user_id, entry_id, position) VALUES ($1,$2,$3)', [user.id, row.id, ++position]);
          const updated = await client.query(`UPDATE reader_entries SET podcast_state = 'library', podcast_new_until = NULL,
            podcast_state_revision = podcast_state_revision + 1 WHERE id = $1 RETURNING podcast_state_revision`, [row.id]);
          changes.push({ id: row.id, podcast_state: row.podcast_state, podcast_new_until: row.podcast_new_until,
            podcast_state_revision: updated.rows[0].podcast_state_revision });
        }
        nextQueueRevision = add.length ? (await bumpQueue(client, user.id)).rows[0].revision : queueRevision;
      }
      await client.query('DELETE FROM reader_read_receipts WHERE id IN (SELECT id FROM reader_read_receipts WHERE user_id = $1 AND expires_at <= NOW() ORDER BY expires_at LIMIT 100)', [user.id]);
      const receipt = await client.query(`INSERT INTO reader_read_receipts (user_id, receipt_kind, changes, expires_at)
        VALUES ($1, $2, $3::jsonb, NOW() + INTERVAL '10 minutes') RETURNING id, expires_at`,
      [user.id, kind, JSON.stringify({ changes, queueRevision: nextQueueRevision })]);
      return { changed: changes.length, queueRevision: nextQueueRevision, undo: { token: receipt.rows[0].id, expires_at: receipt.rows[0].expires_at } };
    });
    res.json(result);
  }));
  router.post('/bulk-undo', handle(async (req, res) => {
    if (typeof req.body?.token !== 'string' || !uuid.test(req.body.token)) throw failure(400, 'Invalid undo token.');
    const user = await getUser(req.session);
    const result = await editions.transaction(getPool(), user.id, async client => {
      const receipt = await client.query(`SELECT receipt_kind, changes FROM reader_read_receipts WHERE id = $1 AND user_id = $2
        AND receipt_kind IN ('saved','listen') AND consumed_at IS NULL AND expires_at > NOW() FOR UPDATE`, [req.body.token, user.id]);
      if (!receipt.rows.length) throw failure(404, 'Undo is unavailable or expired.');
      const { receipt_kind: kind, changes: snapshot } = receipt.rows[0];
      const changes = snapshot.changes;
      const current = await client.query(`SELECT e.id, e.revision, e.podcast_state_revision FROM reader_entries e
        JOIN reader_feeds f ON f.id = e.feed_id WHERE f.user_id = $1 AND e.id = ANY($2::uuid[])
        ORDER BY e.id FOR UPDATE OF e`, [user.id, changes.map(item => item.id)]);
      const rows = new Map(current.rows.map(row => [row.id, row]));
      if (changes.some(item => !rows.has(item.id) || (kind === 'saved'
        ? rows.get(item.id).revision !== item.revision : rows.get(item.id).podcast_state_revision !== item.podcast_state_revision))) {
        throw failure(409, 'Story state changed or is unavailable.');
      }
      if (kind === 'listen') {
        const revision = await client.query('SELECT revision FROM reader_podcast_queue_revisions WHERE user_id = $1', [user.id]);
        if ((revision.rows[0]?.revision || 0) !== snapshot.queueRevision) throw failure(409, 'Podcast queue changed on another device.');
        for (const item of changes) {
          const removed = await client.query('DELETE FROM reader_podcast_queue WHERE user_id = $1 AND entry_id = $2 RETURNING entry_id', [user.id, item.id]);
          if (!removed.rows.length) throw failure(409, 'Podcast queue changed on another device.');
          await client.query(`UPDATE reader_entries SET podcast_state = $2, podcast_new_until = $3,
            podcast_state_revision = podcast_state_revision + 1 WHERE id = $1`, [item.id, item.podcast_state, item.podcast_new_until]);
        }
        if (changes.length) await bumpQueue(client, user.id);
      } else {
        for (const item of changes) await client.query('UPDATE reader_entries SET is_saved = $2, revision = revision + 1 WHERE id = $1', [item.id, item.is_saved]);
      }
      await client.query('UPDATE reader_read_receipts SET consumed_at = NOW() WHERE id = $1', [req.body.token]);
      return { changed: changes.length };
    });
    res.json(result);
  }));
  return router;
}

module.exports = { createReaderBulkRouter };
