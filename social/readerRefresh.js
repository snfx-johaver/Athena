'use strict';

const { Queue, Worker } = require('bullmq');
const { fetchFeed, saveFeed, populateAlwaysArticles } = require('./reader');
const editions = require('./readerEditions');
const { sweepStalePodcasts } = require('./readerPodcast');
const { generateText, writeEditionNote, hidden } = require('./readerAi');
const { rebuildClusters } = require('./readerClusters');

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
      await populateAlwaysArticles(pool, feed.user_id, feed.id, { resourceOpener, active, signal });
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

async function runAiWork({ pool, getAi, getEmbeddings, active, signal }) {
  if (!active()) return;
  if (getAi()) {
    const claimed = await pool.query(`UPDATE reader_issues SET ai_note_attempt_at = NOW()
      WHERE id = (SELECT i.id FROM reader_issues i LEFT JOIN reader_preferences p ON p.user_id = i.user_id
        WHERE i.ai_note IS NULL AND i.bound_at IS NOT NULL AND cardinality(i.entry_ids) > 0
          AND NOT (COALESCE(p.preferences->'ai'->'hidden', '[]'::jsonb) ? 'today')
          AND (i.ai_note_attempt_at IS NULL OR i.ai_note_attempt_at < NOW() - INTERVAL '1 hour')
          AND NOT EXISTS (SELECT 1 FROM reader_issues newer WHERE newer.user_id = i.user_id AND newer.issue_order > i.issue_order)
        ORDER BY i.bound_at, i.id FOR UPDATE OF i SKIP LOCKED LIMIT 1)
      RETURNING id, user_id`);
    const issue = claimed.rows[0];
    if (issue) {
      try {
        await writeEditionNote({ pool, userId: issue.user_id, issueId: issue.id, active,
          generateReaderText: (source, instruction) => generateText(getAi, source, instruction),
          snapshotEdition: async (userId, { issueId }) => editions.transaction(pool, userId, async client => {
            const row = await editions.readIssue(client, userId, issueId);
            const preferences = (await client.query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [userId])).rows[0]?.preferences;
            const entries = await editions.entriesForIssue(client, userId, row);
            const edition = editions.publicIssue(row);
            const visible = new Set(entries.map(entry => entry.id));
            if (!hidden(preferences, 'today') && row.ai_note?.lines?.every(line => line.ids.every(id => visible.has(id)))) edition.ai_note = row.ai_note;
            return { edition, entries: entries.map(entry => ({ ...entry,
              title: row.cards?.[entry.id]?.title || entry.title, feed_title: row.cards?.[entry.id]?.feed_title || entry.feed_title,
              full_content: entry.fulltext_policy === 'rss_only' ? '' : entry.full_content })) };
          }) });
      } catch (error) {
        if (active()) console.error('[Reader] Edition AI note could not be generated:', error.status ? error.message : 'internal error');
      }
      return;
    }
  }
  if (!getEmbeddings() || !active()) return;
  await pool.query(`INSERT INTO reader_ai_group_jobs (user_id)
    SELECT DISTINCT user_id FROM reader_feeds WHERE kind = 'article' AND source_type = 'feed'
    ON CONFLICT (user_id) DO NOTHING`);
  const jobs = await pool.query(`UPDATE reader_ai_group_jobs SET last_attempt_at = NOW()
    WHERE user_id = (SELECT j.user_id FROM reader_ai_group_jobs j
      WHERE (j.last_attempt_at IS NULL OR j.last_attempt_at < NOW() - INTERVAL '1 hour')
        AND (j.completed_at IS NULL OR j.completed_at < NOW() - INTERVAL '1 day'
          OR EXISTS (SELECT 1 FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
            WHERE f.user_id = j.user_id AND e.arrival_seq > j.arrival_watermark))
      ORDER BY j.last_attempt_at ASC NULLS FIRST, j.user_id FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING user_id`);
  const job = jobs.rows[0];
  if (!job) return;
  const watermark = (await pool.query(`SELECT COALESCE(MAX(e.arrival_seq), 0) AS value FROM reader_entries e
    JOIN reader_feeds f ON f.id = e.feed_id WHERE f.user_id = $1`, [job.user_id])).rows[0].value;
  try {
    await rebuildClusters({ pool, userId: job.user_id, embedding: getEmbeddings(), signal });
    if (active()) await pool.query('UPDATE reader_ai_group_jobs SET completed_at = NOW(), arrival_watermark = $2 WHERE user_id = $1',
      [job.user_id, watermark]);
  } catch (error) {
    if (active()) console.error('[Reader] Story grouping could not be refreshed:', error.status ? error.message : 'internal error');
  }
}

async function runReaderRefresh({ pool, getTimeZone, active, signal, getAi = () => null, getEmbeddings = () => null }) {
  try {
    await bindDueEditions({ pool, getTimeZone, active });
  } finally {
    try { await sweepStalePodcasts({ pool, active }); }
    finally { await refreshDueFeeds({ pool, active, signal }); }
  }
  await runAiWork({ pool, getAi, getEmbeddings, active, signal });
}

async function startReaderRefresh({ connection, getPool, getTimeZone = () => 'UTC', active, getAi = () => null, getEmbeddings = () => null }) {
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
        active: () => active() && !controller.signal.aborted, signal: controller.signal, getAi, getEmbeddings });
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

module.exports = { refreshDueFeeds, bindDueEditions, runAiWork, runReaderRefresh, startReaderRefresh };
