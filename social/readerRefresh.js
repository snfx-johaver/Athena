'use strict';

const { Queue, Worker } = require('bullmq');
const { fetchFeed, saveFeed } = require('./reader');

async function refreshDueFeeds({ pool, fetcher = fetchFeed, active, signal, limit = 20 }) {
  let processed = 0;
  while (processed < limit && active()) {
    const claimed = await pool.query(`UPDATE reader_feeds SET last_attempt_at = NOW()
      WHERE id = (SELECT id FROM reader_feeds WHERE auto_refresh = true
        AND (last_attempt_at IS NULL OR last_attempt_at < NOW() - INTERVAL '1 hour')
        ORDER BY last_attempt_at ASC NULLS FIRST, id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id, user_id, url, last_attempt_at`);
    const feed = claimed.rows[0];
    if (!feed) break;
    try {
      const fetched = await fetcher(feed.url, { signal });
      if (!active()) throw new Error('Reader refresh stopped.');
      await saveFeed(pool, feed.user_id, fetched, { feedId: feed.id, active });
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

async function startReaderRefresh({ connection, getPool, active }) {
  const controller = new AbortController();
  const queue = new Queue('social-reader', { connection });
  let worker;
  try {
    await queue.upsertJobScheduler('feed-refresh', { every: 15 * 60 * 1000 }, {
      name: 'refresh', opts: { removeOnComplete: true, removeOnFail: { count: 10 } },
    });
    worker = new Worker('social-reader', async () => {
      if (!active() || controller.signal.aborted) return;
      await refreshDueFeeds({ pool: getPool(), active: () => active() && !controller.signal.aborted, signal: controller.signal });
    }, { connection, concurrency: 1 });
    worker.on('error', () => console.error('[Reader] Refresh worker encountered an error.'));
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

module.exports = { refreshDueFeeds, startReaderRefresh };
