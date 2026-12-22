'use strict';

const express = require('express');
const editions = require('./readerEditions');
const { entryFingerprint, rebuildClusters } = require('./readerClusters');
const { MAX_SOURCE_CHARS } = require('../lib/writingAssistant');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failure = (status, message) => Object.assign(new Error(message), { status });
const hidden = (preferences, kind) => Array.isArray(preferences?.ai?.hidden) && preferences.ai.hidden.includes(kind);

function citedLines(output, entries, limit) {
  let parsed;
  try { parsed = JSON.parse(output); }
  catch { throw failure(502, 'Reader AI did not return valid cited text.'); }
  if (!Array.isArray(parsed?.lines) || parsed.lines.length > limit) {
    throw failure(502, 'Reader AI did not return valid cited text.');
  }
  const allowed = new Set(entries.map(entry => entry.id));
  const lines = parsed.lines.map(line => {
    if (!line || typeof line.text !== 'string' || !line.text.trim() || line.text.length > 1000
        || !Array.isArray(line.ids) || !line.ids.length || line.ids.some(id => typeof id !== 'string' || !allowed.has(id))) {
      throw failure(502, 'Reader AI returned an invalid citation.');
    }
    return { text: line.text.trim(), ids: [...new Set(line.ids)] };
  });
  if (!lines.length) throw failure(502, 'Reader AI returned no cited text.');
  return lines;
}

function sourceText(entries) {
  return entries.map(entry => `${entry.id}\n${entry.title.slice(0, 160)}\n${entry.feed_title.slice(0, 100)}\n${(entry.full_content || entry.content || '').slice(0, 400)}`).join('\n\n');
}

async function preferences(pool, userId) {
  const result = await pool.query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [userId]);
  return result.rows[0]?.preferences || {};
}

async function representativeStories(pool, userId, entries) {
  const membership = await pool.query(`SELECT c.id AS cluster_id, e.id AS entry_id
    FROM reader_ai_clusters c JOIN reader_ai_cluster_members m ON m.cluster_id = c.id
    JOIN reader_entries e ON e.id = m.entry_id JOIN reader_feeds f ON f.id = e.feed_id
    WHERE c.user_id = $1 AND f.user_id = $1 AND e.id = ANY($2::uuid[]) AND e.source_visibility = 'normal'
      AND m.fingerprint = ${entryFingerprint('e', 'f')}`, [userId, entries.map(entry => entry.id)]);
  const groups = new Map(), membershipByEntry = new Map();
  for (const row of membership.rows) {
    if (!groups.has(row.cluster_id)) groups.set(row.cluster_id, []);
    groups.get(row.cluster_id).push(row.entry_id);
    membershipByEntry.set(row.entry_id, row.cluster_id);
  }
  const result = [], seen = new Set();
  for (const row of entries) {
    const cluster = membershipByEntry.get(row.id);
    const key = cluster && groups.get(cluster).length > 1 ? cluster : row.id;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...row, group_size: groups.get(key)?.length || 1 });
  }
  return result;
}

async function generateText(getAi, source, instruction) {
  const ai = getAi();
  if (!ai) throw failure(503, 'Reader AI is not configured.');
  const characters = Array.from(source);
  if (!source.trim()) throw failure(422, 'This content has no text to process.');
  try {
    const result = await ai.transform({ instruction, source: characters.slice(0, MAX_SOURCE_CHARS).join(''), scope: 'whole' });
    return { text: result.text, model: result.model, truncated: characters.length > MAX_SOURCE_CHARS };
  } catch (error) {
    const mapped = ai.errorResponse(error);
    throw failure(mapped.status, mapped.error);
  }
}

async function writeEditionNote({ pool, userId, issueId, generateReaderText, snapshotEdition, active = () => true }) {
  if (hidden(await preferences(pool, userId), 'today')) throw failure(409, 'Today AI text is hidden.');
  const snapshot = await snapshotEdition(userId, { issueId });
  if (snapshot.edition.ai_note) return snapshot.edition.ai_note;
  const entries = (await representativeStories(pool, userId, snapshot.entries)).slice(0, 16);
  if (!entries.length) throw failure(422, 'This edition has no stories.');
  const result = await generateReaderText(sourceText(entries),
    'Write a concise editor’s note using only the supplied stories. Return JSON only: {"lines":[{"text":"one sentence","ids":["story UUID"]}]}. Each sentence must cite one or more supplied story UUIDs. Do not invent facts.');
  const note = { lines: citedLines(result.text, entries, 8), model: result.model, generated: true };
  return editions.transaction(pool, userId, async client => {
    if (!active()) throw failure(503, 'Reader AI work stopped.');
    if (hidden(await preferences(client, userId), 'today')) throw failure(409, 'Today AI text is hidden.');
    const current = await client.query('SELECT ai_note, revision FROM reader_issues WHERE id = $1 AND user_id = $2 FOR UPDATE', [issueId, userId]);
    if (!current.rows.length) throw failure(404, 'Edition not found.');
    if (current.rows[0].revision !== snapshot.edition.revision) throw failure(409, 'Edition changed while the note was written.');
    const stillOwned = await client.query(`SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE f.user_id = $1 AND e.id = ANY($2::uuid[])`, [userId, snapshot.entries.map(entry => entry.id)]);
    const visible = new Set(stillOwned.rows.map(entry => entry.id));
    if (note.lines.some(line => line.ids.some(id => !visible.has(id)))) throw failure(409, 'Stories changed while the note was written.');
    const existing = current.rows[0].ai_note;
    if (existing?.lines?.every(line => line.ids.every(id => visible.has(id)))) return existing;
    await client.query('UPDATE reader_issues SET ai_note = $3::jsonb WHERE id = $1 AND user_id = $2',
      [issueId, userId, JSON.stringify(note)]);
    return note;
  });
}

function createReaderAiRouter({ getPool, getUser, getEmbeddings, generateReaderText, snapshotEdition, aiLimiter }) {
  const router = express.Router();
  let clustering = false;
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader AI] Request failed:', error.status ? error.message : 'internal error');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Reader AI request failed.' });
  });

  router.post('/edition-note', aiLimiter, handle(async (req, res) => {
    const { issue_id: issueId } = req.body || {};
    if (typeof issueId !== 'string' || !uuid.test(issueId)) throw failure(400, 'Invalid edition.');
    const user = await getUser(req.session);
    res.json(await writeEditionNote({ pool: getPool(), userId: user.id, issueId, generateReaderText, snapshotEdition }));
  }));

  router.post('/away-digest', aiLimiter, handle(async (req, res) => {
    const { since } = req.body || {};
    const now = Date.now();
    if (!Number.isSafeInteger(since) || since < 0 || since > now) throw failure(400, 'Invalid since timestamp.');
    const user = await getUser(req.session);
    if (hidden(await preferences(getPool(), user.id), 'digest')) throw failure(409, 'Away digest is hidden.');
    const cached = await getPool().query(`SELECT digest, fingerprints FROM reader_ai_digests
      WHERE user_id = $1 AND since_ms = $2 AND created_at >= NOW() - INTERVAL '14 days'`, [user.id, since]);
    if (cached.rows.length) {
      const digest = cached.rows[0].digest;
      const ids = digest.stories.map(story => story.id);
      const owned = await getPool().query(`SELECT e.id, ${entryFingerprint('e', 'f')} AS fingerprint
        FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE f.user_id = $1 AND e.id = ANY($2::uuid[]) AND f.source_type = 'feed' AND f.kind = 'article'
          AND e.media_kind = 'article' AND e.source_visibility = 'normal'`, [user.id, ids]);
      if (owned.rows.length === ids.length
          && owned.rows.every(row => cached.rows[0].fingerprints[row.id] === row.fingerprint)) return res.json(digest);
    }
    const start = new Date(Math.max(since, now - 14 * 86400000));
    const result = await getPool().query(`SELECT e.id, e.title, e.content,
        CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END AS full_content,
        f.title AS feed_title, ${entryFingerprint('e', 'f')} AS fingerprint
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE f.user_id = $1 AND f.source_type = 'feed' AND f.kind = 'article'
        AND e.media_kind = 'article' AND e.source_visibility = 'normal' AND e.created_at >= $2 AND e.created_at <= $3
      ORDER BY e.created_at DESC, e.id LIMIT 60`, [user.id, start, new Date(now)]);
    const entries = await representativeStories(getPool(), user.id, result.rows);
    entries.sort((a, b) => b.group_size - a.group_size);
    if (entries.length < 3) return res.json({ lines: [], stories: [] });
    const generated = await generateReaderText(sourceText(entries.slice(0, 16)),
      'Summarize what happened while the reader was away. Return JSON only: {"lines":[{"text":"one sentence","ids":["story UUID"]}]}. At most five sentences, each citing supplied story UUIDs. Do not invent facts.');
    const selected = entries.slice(0, 16);
    const lines = citedLines(generated.text, selected, 5);
    if (hidden(await preferences(getPool(), user.id), 'digest')) throw failure(409, 'Away digest is hidden.');
    const digest = { lines, model: generated.model, stories: selected.map(entry => ({ id: entry.id, title: entry.title, feed: entry.feed_title })) };
    await editions.transaction(getPool(), user.id, async client => {
      if (hidden(await preferences(client, user.id), 'digest')) throw failure(409, 'Away digest is hidden.');
      const current = await client.query(`SELECT e.id, ${entryFingerprint('e', 'f')} AS fingerprint
        FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id WHERE f.user_id = $1
          AND e.id = ANY($2::uuid[]) AND f.source_type = 'feed' AND f.kind = 'article'
          AND e.media_kind = 'article' AND e.source_visibility = 'normal'`, [user.id, selected.map(entry => entry.id)]);
      const fingerprints = Object.fromEntries(selected.map(entry => [entry.id, entry.fingerprint]));
      if (current.rows.length !== selected.length || current.rows.some(row => fingerprints[row.id] !== row.fingerprint)) {
        throw failure(409, 'Stories changed while the digest was written.');
      }
      await client.query(`INSERT INTO reader_ai_digests (user_id, since_ms, digest, fingerprints) VALUES ($1, $2, $3::jsonb, $4::jsonb)
        ON CONFLICT (user_id, since_ms) DO UPDATE SET digest = EXCLUDED.digest, fingerprints = EXCLUDED.fingerprints, created_at = NOW()`,
      [user.id, since, JSON.stringify(digest), JSON.stringify(fingerprints)]);
      await client.query(`DELETE FROM reader_ai_digests WHERE user_id = $1 AND (created_at < NOW() - INTERVAL '14 days'
        OR since_ms IN (SELECT since_ms FROM reader_ai_digests WHERE user_id = $1 ORDER BY created_at DESC OFFSET 20))`, [user.id]);
    });
    res.json(digest);
  }));

  router.post('/visit', handle(async (req, res) => {
    const user = await getUser(req.session);
    const previous = await editions.transaction(getPool(), user.id, async client => {
      const result = await client.query(`INSERT INTO reader_ai_visits (user_id, visited_at) VALUES ($1, NOW())
        ON CONFLICT (user_id) DO UPDATE SET pending_since = CASE
          WHEN reader_ai_visits.visited_at <= NOW() - INTERVAL '3 days' THEN reader_ai_visits.visited_at
          ELSE reader_ai_visits.pending_since END, visited_at = NOW() RETURNING pending_since`, [user.id]);
      return result.rows[0].pending_since;
    });
    res.json({ since: previous ? new Date(previous).getTime() : null });
  }));

  router.post('/visit/dismiss', handle(async (req, res) => {
    const user = await getUser(req.session);
    await getPool().query('UPDATE reader_ai_visits SET pending_since = NULL WHERE user_id = $1', [user.id]);
    res.json({ dismissed: true });
  }));

  router.post('/clusters', aiLimiter, handle(async (req, res) => {
    if (clustering) throw failure(429, 'Story grouping is busy.');
    clustering = true;
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    try {
      const user = await getUser(req.session);
      const groups = await rebuildClusters({ pool: getPool(), userId: user.id, embedding: getEmbeddings(), signal: controller.signal });
      if (!res.destroyed) res.json({ groups });
    } finally {
      res.off('close', onClose);
      clustering = false;
    }
  }));

  return router;
}

module.exports = { createReaderAiRouter, citedLines, hidden, generateText, writeEditionNote };
