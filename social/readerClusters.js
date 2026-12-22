'use strict';

const { randomUUID } = require('node:crypto');
const editions = require('./readerEditions');

const WINDOW = 48 * 60 * 60 * 1000;
const MARGIN = 0.06;
const failure = (status, message) => Object.assign(new Error(message), { status });
const entryFingerprint = (entry, feed) => `md5(${entry}.feed_id::text || ':' ||
  extract(epoch FROM COALESCE(${entry}.published_at, ${entry}.created_at))::text || E'\\n' || ${entry}.title || E'\\n' ||
  left(CASE WHEN ${feed}.fulltext_policy = 'rss_only' THEN ${entry}.content ELSE COALESCE(NULLIF(${entry}.full_content, ''), ${entry}.content) END, 1000))`;

function clusterStories(rows, vectors) {
  const normalized = vectors.map(vector => {
    if (!Array.isArray(vector) || !vector.length || !vector.every(Number.isFinite)) throw new Error('Invalid embedding.');
    const length = Math.hypot(...vector);
    if (!Number.isFinite(length) || !length) throw new Error('Invalid embedding.');
    return vector.map(value => value / length);
  });
  if (normalized.some(vector => vector.length !== normalized[0]?.length)) throw new Error('Invalid embedding.');
  const scores = rows.map(() => Array(rows.length).fill(null));
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[i].feed_id === rows[j].feed_id || Math.abs(new Date(rows[i].published_at || rows[i].created_at)
          - new Date(rows[j].published_at || rows[j].created_at)) > WINDOW) continue;
      const score = normalized[i].reduce((sum, value, k) => sum + value * normalized[j][k], 0);
      scores[i][j] = scores[j][i] = score;
    }
  }
  const pairs = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (scores[i][j] === null) continue;
      const neighborsI = scores[i].filter((value, k) => k !== j && value !== null);
      const neighborsJ = scores[j].filter((value, k) => k !== i && value !== null);
      if (!neighborsI.length || !neighborsJ.length) continue;
      const avg = values => values.reduce((sum, value) => sum + value, 0) / values.length;
      if (scores[i][j] >= avg(neighborsI) + MARGIN && scores[i][j] >= avg(neighborsJ) + MARGIN) {
        pairs.push({ i, j, score: scores[i][j] });
      }
    }
  }
  pairs.sort((a, b) => b.score - a.score || a.i - b.i || a.j - b.j);
  const groups = rows.map((row, i) => new Set([i]));
  for (const { i, j } of pairs) {
    const a = groups.find(group => group.has(i)), b = groups.find(group => group.has(j));
    if (a === b) continue;
    const feeds = new Set([...a].map(index => rows[index].feed_id));
    if ([...b].some(index => feeds.has(rows[index].feed_id) || [...a].some(other =>
      Math.abs(new Date(rows[index].published_at || rows[index].created_at)
        - new Date(rows[other].published_at || rows[other].created_at)) > WINDOW))) continue;
    for (const index of b) a.add(index);
    groups.splice(groups.indexOf(b), 1);
  }
  return groups.filter(group => group.size > 1).map(group => [...group].map(index => rows[index]));
}

async function relatedCluster(pool, userId, entryId) {
  const result = await pool.query(`SELECT e.id, e.feed_id, e.title, f.title AS feed_title
    FROM reader_ai_clusters c
    JOIN reader_ai_cluster_members own ON own.cluster_id = c.id
    JOIN reader_entries original ON original.id = own.entry_id
    JOIN reader_feeds original_feed ON original_feed.id = original.feed_id
    JOIN reader_ai_cluster_members m ON m.cluster_id = c.id AND m.entry_id <> own.entry_id
    JOIN reader_entries e ON e.id = m.entry_id JOIN reader_feeds f ON f.id = e.feed_id
    WHERE c.user_id = $1 AND own.entry_id = $2 AND original_feed.user_id = $1 AND f.user_id = $1
      AND own.fingerprint = ${entryFingerprint('original', 'original_feed')}
      AND m.fingerprint = ${entryFingerprint('e', 'f')} AND original.source_visibility = 'normal' AND e.source_visibility = 'normal'
    ORDER BY COALESCE(e.published_at, e.created_at), e.id`, [userId, entryId]);
  return result.rows;
}

async function rebuildClusters({ pool, userId, embedding, signal }) {
  if (!embedding || typeof embedding.embed !== 'function') throw failure(503, 'Social embeddings are not enabled.');
  const deadline = AbortSignal.timeout(60000);
  const workSignal = AbortSignal.any([signal, deadline]);
  const found = await pool.query(`SELECT e.id, e.feed_id, e.title, e.content,
      CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END AS full_content,
      e.published_at, e.created_at, ${entryFingerprint('e', 'f')} AS fingerprint
    FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
    WHERE f.user_id = $1 AND f.source_type = 'feed' AND f.kind = 'article'
      AND e.media_kind = 'article' AND e.source_visibility = 'normal' AND e.created_at >= NOW() - INTERVAL '14 days'
    ORDER BY e.created_at DESC, e.id LIMIT 40`, [userId]);
  const rows = found.rows, vectors = [];
  let groups;
  try {
    for (const row of rows) {
      workSignal.throwIfAborted();
      vectors.push(await embedding.embed(`${row.title}\n${(row.full_content || row.content).slice(0, 1000)}`, workSignal));
    }
    workSignal.throwIfAborted();
    groups = clusterStories(rows, vectors);
  } catch (error) {
    if (signal.aborted) throw error;
    if (deadline.aborted) throw failure(504, 'Story grouping timed out.');
    throw failure(502, 'Story grouping embeddings are unavailable.');
  }
  try {
    return await editions.transaction(pool, userId, async client => {
      const current = await client.query(`SELECT e.id, ${entryFingerprint('e', 'f')} AS fingerprint FROM reader_entries e
        JOIN reader_feeds f ON f.id = e.feed_id
        WHERE f.user_id = $1 AND f.kind = 'article' AND f.source_type = 'feed'
          AND e.media_kind = 'article' AND e.source_visibility = 'normal' AND e.created_at >= NOW() - INTERVAL '14 days'
        ORDER BY e.created_at DESC, e.id LIMIT 40`, [userId]);
      if (current.rows.length !== rows.length || current.rows.some((row, i) =>
        rows[i].id !== row.id || rows[i].fingerprint !== row.fingerprint)) {
        throw failure(409, 'Stories changed while groups were calculated.');
      }
      workSignal.throwIfAborted();
      await client.query('DELETE FROM reader_ai_clusters WHERE user_id = $1', [userId]);
      for (const group of groups) {
        workSignal.throwIfAborted();
        const id = randomUUID();
        await client.query('INSERT INTO reader_ai_clusters (id, user_id, model) VALUES ($1, $2, $3)', [id, userId, embedding.model || 'unknown']);
        for (const row of group) {
          workSignal.throwIfAborted();
          await client.query('INSERT INTO reader_ai_cluster_members (cluster_id, entry_id, fingerprint) VALUES ($1, $2, $3)',
            [id, row.id, row.fingerprint]);
        }
      }
      workSignal.throwIfAborted();
      return groups.length;
    });
  } catch (error) {
    if (deadline.aborted) throw failure(504, 'Story grouping timed out.');
    throw error;
  }
}

module.exports = { clusterStories, entryFingerprint, relatedCluster, rebuildClusters };
