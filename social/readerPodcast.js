'use strict';

const editions = require('./readerEditions');
const failure = (status, message) => Object.assign(new Error(message), { status });
const SWEEP_LIMIT = 200;

async function sweepUser(client, userId) {
  const updated = await client.query(`UPDATE reader_entries e SET podcast_state = 'library',
    podcast_state_revision = podcast_state_revision + 1, podcast_new_until = NULL
    WHERE e.id IN (
      SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE f.user_id = $1 AND e.podcast_state = 'new'
        AND e.created_at < NOW() - INTERVAL '14 days'
        AND (e.podcast_new_until IS NULL OR e.podcast_new_until <= NOW())
        AND NOT EXISTS (SELECT 1 FROM reader_podcast_queue q WHERE q.user_id = $1 AND q.entry_id = e.id)
      ORDER BY e.created_at, e.id LIMIT $2
    ) RETURNING e.id, e.podcast_state_revision`, [userId, SWEEP_LIMIT]);
  if (!updated.rows.length) return { swept: 0 };
  const receipt = await client.query(`INSERT INTO reader_podcast_sweeps (user_id, changes, expires_at)
    VALUES ($1, $2::jsonb, NOW() + INTERVAL '7 days')
    ON CONFLICT (user_id) DO UPDATE SET id = uuid_generate_v4(), changes = EXCLUDED.changes,
      swept_at = NOW(), expires_at = EXCLUDED.expires_at, consumed_at = NULL
    RETURNING id, swept_at, expires_at`, [userId, JSON.stringify(updated.rows)]);
  const row = receipt.rows[0];
  return { swept: updated.rows.length, swept_at: row.swept_at, undo: { token: row.id, expires_at: row.expires_at } };
}

async function undoSweep(client, userId, token) {
  const receipt = await client.query(`SELECT changes FROM reader_podcast_sweeps
    WHERE user_id = $1 AND id = $2 AND consumed_at IS NULL AND expires_at > NOW() FOR UPDATE`, [userId, token]);
  if (!receipt.rows.length) throw failure(404, 'Sweep undo is unavailable or expired.');
  const changes = receipt.rows[0].changes;
  for (const item of changes) {
    const updated = await client.query(`UPDATE reader_entries e SET podcast_state = 'new',
      podcast_state_revision = e.podcast_state_revision + 1, podcast_new_until = NOW() + INTERVAL '14 days'
      FROM reader_feeds f WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2
        AND e.podcast_state = 'library' AND e.podcast_state_revision = $3
        AND NOT EXISTS (SELECT 1 FROM reader_podcast_queue q WHERE q.user_id = $2 AND q.entry_id = e.id)
      RETURNING e.id`, [item.id, userId, item.podcast_state_revision]);
    if (!updated.rows.length) throw failure(409, 'Swept episodes changed or are unavailable.');
  }
  await client.query('UPDATE reader_podcast_sweeps SET consumed_at = NOW() WHERE user_id = $1 AND id = $2', [userId, token]);
  return { restored: changes.length };
}

async function sweepStalePodcasts({ pool, active }) {
  let cursor = '00000000-0000-0000-0000-000000000000';
  let swept = 0;
  while (active()) {
    const users = await pool.query(`SELECT DISTINCT f.user_id AS id FROM reader_feeds f
      JOIN reader_entries e ON e.feed_id = f.id WHERE f.user_id > $1 AND e.podcast_state = 'new'
        AND e.created_at < NOW() - INTERVAL '14 days'
        AND (e.podcast_new_until IS NULL OR e.podcast_new_until <= NOW())
      ORDER BY f.user_id LIMIT 100`, [cursor]);
    if (!users.rows.length) break;
    for (const user of users.rows) {
      if (!active()) return swept;
      const result = await editions.transaction(pool, user.id, client => sweepUser(client, user.id));
      swept += result.swept;
      cursor = user.id;
    }
  }
  return swept;
}

module.exports = { sweepUser, undoSweep, sweepStalePodcasts };
