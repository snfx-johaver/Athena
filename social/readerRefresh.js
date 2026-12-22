'use strict';

const { Queue, Worker } = require('bullmq');
const { fetchFeed, saveFeed, populateAlwaysArticles } = require('./reader');
const editions = require('./readerEditions');
const { sweepStalePodcasts } = require('./readerPodcast');

async function refreshDueFeeds({ pool, fetcher = fetchFeed, resourceOpener, active, signal, limit = 20 }) {
  let processed = 0;
  while (processed < limit && active()) {
    const claimed = await pool.query(`UPDATE reader_feeds SET last_attempt_at = NOW()
      WHERE id = (SELECT id FROM reader_feeds WHERE auto_refresh = true AND source_type = 'feed'
        AND (last_attempt_at IS NULL OR last_attempt_at < NOW() - INTERVAL '1 hour')
        ORDER BY last_attempt_at ASC NULLS FIRST, id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id, user_id, url, last_attempt_at`);
    const feed = claimed.rows[0];
    if (!feed) break;
    try {
      const fetched = await fetcher(feed.url, { signal });
      if (!active()) throw new Error('Reader refresh stopped.');
      await saveFeed(pool, feed.user_id, fetched, { feedId: feed.id, active });
      await populateAlwaysArticles(pool, feed.user_id, feed.id, fetched.entries.map(entry => entry.key),
        { resourceOpener, active, signal });
    } catch (error) {
      if (!active()) {
        await pool.query('UPDATE reader_feeds SET last_attempt_at = NULL WHERE id = $1 AND last_attempt_at = $2',
          [feed.id, feed.last_attempt_at]);
        break;
      }
      const message = error.status ? error.message : 'Feed refresh failed.';
      await pool.query('UPDATE reader_feeds SET last_error = $2 WHERE id = $1', [feed.id, message]);
    }
    processed++;
  }
  return processed;
}

async function bindDueEditions({ pool, getTimeZone, active, now = null }) {
  const timezone = getTimeZone();
  let cursor = '00000000-0000-0000-0000-000000000000';
  let processed = 0;
  while (active()) {
    const users = await pool.query(`SELECT u.id FROM social_users u WHERE u.id > $1
      AND (EXISTS (SELECT 1 FROM reader_feeds f WHERE f.user_id = u.id)
        OR EXISTS (SELECT 1 FROM reader_issues i WHERE i.user_id = u.id))
      ORDER BY u.id LIMIT 100`, [cursor]);
    if (!users.rows.length) break;
    for (const user of users.rows) {
      if (!active()) return processed;
      await editions.transaction(pool, user.id, async client => {
        const prefs = await client.query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [user.id]);
        const instant = now ? now() : (await client.query('SELECT clock_timestamp() AS instant')).rows[0].instant;
        await editions.ensureDue(client, user.id, timezone, instant, prefs.rows[0]?.preferences?.today || {});
      });
      cursor = user.id;
      processed++;
    }
  }
  return processed;
}

async function runReaderRefresh({ pool, getTimeZone, active, signal }) {
  try {
    await bindDueEditions({ pool, getTimeZone, active });
  } finally {
    try { await sweepStalePodcasts({ pool, active }); }
    finally { await refreshDueFeeds({ pool, active, signal }); }
  }
}

async function startReaderRefresh({ connection, getPool, getTimeZone = () => 'UTC', active }) {
  const controller = new AbortController();
  const queue = new Queue('social-reader', { connection });
  let worker;
  try {
    await queue.upsertJobScheduler('feed-refresh', { every: 5 * 60 * 1000 }, {
      name: 'refresh', opts: { removeOnComplete: true, removeOnFail: { count: 10 } },
    });
    worker = new Worker('social-reader', async () => {
      if (!active() || controller.signal.aborted) return;
      await runReaderRefresh({ pool: getPool(), getTimeZone,
        active: () => active() && !controller.signal.aborted, signal: controller.signal });
    }, { connection, concurrency: 1 });
    worker.on('error', () => console.error('[Reader] Refresh worker encountered an error.'));
    worker.on('failed', () => console.error('[Reader] Feed refresh or edition binding failed.'));
  } catch (error) {
    controller.abort();
    await queue.close();
    throw error;
  }
  return {
    async close() {
      controller.abort();
      await worker.close();
      await queue.close();
    },
  };
}

module.exports = { refreshDueFeeds, bindDueEditions, runReaderRefresh, startReaderRefresh };
