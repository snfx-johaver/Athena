'use strict';

const { randomInt } = require('node:crypto');
const siteTime = require('../public/utils/siteTime');
const { dueEdition } = require('./readerEditionSchedule');

const error = (status, message) => Object.assign(new Error(message), { status });
const dateString = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);

function localDate(now, timezone) {
  const { siteTimeZone } = siteTime.resolve({ siteTimeZone: timezone });
  const p = siteTime.parts(now, siteTimeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

function sectionsFor(entries, kind) {
  if (!entries.length) return [];
  const wordCount = entry => (entry.full_content || entry.content || '').trim().split(/\s+/).filter(Boolean).length;
  const top = (kind === 'weekend' ? entries.filter(entry => wordCount(entry) < 1500) : entries).slice(0, 3);
  const sections = top.length ? [{ id: 'top', title: 'Top stories', kind: 'top', entry_ids: top.map(e => e.id) }] : [];
  const topIds = new Set(top.map(entry => entry.id));
  const folders = new Map(), long = [], brief = [];
  for (const entry of entries) {
    if (topIds.has(entry.id)) continue;
    const words = wordCount(entry);
    if (words >= 1500) long.push(entry.id);
    else if (words > 0 && words <= 100) brief.push(entry.id);
    else {
      const folder = entry.folder || 'Feeds';
      if (!folders.has(folder)) folders.set(folder, []);
      folders.get(folder).push(entry.id);
    }
  }
  let index = 0;
  for (const [title, entry_ids] of folders) sections.push({ id: `folder-${index++}`, title, kind: 'folder', entry_ids });
  if (long.length) sections.push({ id: 'long', title: 'Long reads', kind: 'long', entry_ids: long });
  if (brief.length) sections.push({ id: 'briefing', title: 'Briefing', kind: 'briefing', entry_ids: brief });
  return sections;
}

function publicIssue(issue) {
  return { id: issue.id, date: dateString(issue.edition_date), bound_at: issue.bound_at,
    timezone: issue.timezone, kind: issue.kind, seed: issue.seed, cover_entry_id: issue.cover_entry_id,
    sections: issue.sections, revision: issue.revision };
}

function cardSnapshot(entry) {
  const words = (entry.full_content || entry.content || '').trim().split(/\s+/).filter(Boolean).length;
  return { title: entry.title, feed_id: entry.feed_id, feed_title: entry.feed_title, folder: entry.folder, feed_url: entry.feed_url,
    excerpt: (entry.content || '').slice(0, 500), image_source: entry.image_url || '',
    minutes: Math.max(1, Math.ceil(words / 200)), published_at: entry.published_at, url: entry.url };
}

async function candidates(client, userId, today = {}, after = null, exclude = [], before = null, weekend = false) {
  const result = await client.query(`WITH stats AS (
      SELECT e.feed_id, COUNT(*) FILTER (WHERE e.progress > 0) AS started,
        COUNT(*) FILTER (WHERE e.progress >= 0.9) AS finished
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id WHERE f.user_id = $1 GROUP BY e.feed_id
    ), eligible AS (
      SELECT e.id, f.folder, f.id AS feed_id,
        COALESCE(s.started, 0) AS started, COALESCE(s.finished, 0) AS finished,
        COALESCE(($8::jsonb ->> f.id::text)::numeric, 1) AS weight,
        CASE WHEN $9::boolean
          AND (COALESCE(e.published_at, e.created_at) AT TIME ZONE $10)::date BETWEEN $6::date - 6 AND $6::date
          AND cardinality(regexp_split_to_array(
          BTRIM(CASE WHEN f.fulltext_policy = 'rss_only' THEN e.content ELSE COALESCE(NULLIF(e.full_content, ''), e.content) END),
          '\\s+')) >= 1500 THEN 2 ELSE 0 END AS long_priority,
        ROW_NUMBER() OVER (ORDER BY e.published_at DESC NULLS LAST, e.created_at DESC, e.id) AS global_rank,
        ROW_NUMBER() OVER (PARTITION BY f.id ORDER BY e.published_at DESC NULLS LAST, e.created_at DESC, e.id) AS feed_rank,
        COUNT(*) OVER (PARTITION BY f.id) AS feed_total, COUNT(*) OVER () AS total
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id LEFT JOIN stats s ON s.feed_id = f.id
      WHERE f.user_id = $1 AND f.source_type = 'feed' AND NOT e.is_read
        AND e.source_visibility = 'normal' AND f.kind = 'article' AND e.media_kind = 'article' AND e.audio_url = ''
        AND e.url !~* '^https?://(www\\.|m\\.|music\\.)?(youtube\\.com|youtu\\.be)/'
        AND NOT (f.id = ANY($2::uuid[])) AND NOT (f.folder = ANY($3::text[]))
        AND ($4::bigint IS NULL OR e.arrival_seq > $4)
        AND NOT (e.id = ANY($5::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM reader_held_entries h
          WHERE h.user_id = $1 AND h.entry_id = e.id AND h.release_date > $6::date)
        AND ($7::bigint IS NULL OR e.arrival_seq <= $7)
    ), ranked AS (
      SELECT *, -(global_rank - 1)::numeric / total +
        CASE WHEN started >= 3 AND finished * 5 >= started * 3 THEN 0.2 ELSE 0 END +
        (weight - 1) * 0.15 + long_priority AS score
      FROM eligible WHERE weight > 0 AND feed_rank <= CEIL(feed_total * LEAST(weight, 1))
    ), chosen AS (
      SELECT *, COUNT(*) OVER () AS eligible_count FROM ranked ORDER BY score DESC, id LIMIT 200
    )
    SELECT chosen.*, e.title, e.url, e.content,
      CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END AS full_content, e.image_url, e.published_at,
      f.title AS feed_title, f.url AS feed_url FROM chosen
      JOIN reader_entries e ON e.id = chosen.id JOIN reader_feeds f ON f.id = e.feed_id
      ORDER BY chosen.score DESC, chosen.id`, [
    userId, today.excluded_feed_ids || [], today.excluded_folders || [], after, exclude, today.local_date, before,
    JSON.stringify(today.feed_weights || {}), weekend, today.timezone || 'UTC',
  ]);
  return { entries: result.rows, total: Number(result.rows[0]?.eligible_count || 0) };
}

async function currentIssue(client, userId, lock = false) {
  const result = await client.query(`SELECT * FROM reader_issues WHERE user_id = $1
    ORDER BY bound_at DESC NULLS LAST, edition_date DESC, issue_order DESC LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`, [userId]);
  return result.rows[0] || null;
}

async function ensureDue(client, userId, timezone, now, today) {
  const date = localDate(now, timezone);
  today = { ...today, local_date: date };
  const result = await client.query('SELECT * FROM reader_edition_periods WHERE user_id = $1 AND period_date = $2',
    [userId, date]);
  const morning = result.rows.find(row => row.period === 'morning');
  const evening = result.rows.find(row => row.period === 'evening');
  const newCount = morning ? (await candidates(client, userId, today, morning.arrival_watermark, morning.entry_ids)).total : 0;
  const due = dueEdition(now, timezone, today, { hasMorning: !!morning, hasEvening: !!evening, newCount });
  if (!due) return null;
  return insertIssue(client, userId, timezone, due.kind, now, today,
    `${due.date}:${due.kind === 'evening' ? 'evening' : 'morning'}`);
}

async function insertIssue(client, userId, timezone, kind, now, today, scheduledKey = null) {
  const watermark = (await client.query(`SELECT COALESCE(MAX(e.arrival_seq), 0) AS value FROM reader_entries e
    JOIN reader_feeds f ON f.id = e.feed_id WHERE f.user_id = $1`, [userId])).rows[0].value;
  const selected = (await candidates(client, userId, { ...today, timezone }, null, [], watermark, kind === 'weekend'))
    .entries.slice(0, 60);
  const sections = sectionsFor(selected, kind);
  const ids = sections.flatMap(section => section.entry_ids);
  const cover = selected.find(entry => entry.image_url)?.id || selected[0]?.id || null;
  const cards = Object.fromEntries(selected.map(entry => [entry.id, cardSnapshot(entry)]));
  const inserted = await client.query(`INSERT INTO reader_issues
    (user_id, edition_date, bound_at, timezone, kind, seed, cover_entry_id, entry_ids, sections, scheduled_key, arrival_watermark, cards)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid[], $9::jsonb, $10, $11, $12::jsonb) RETURNING *`,
  [userId, localDate(now, timezone), now, timezone, kind, randomInt(0, 2147483647), cover, ids,
    JSON.stringify(sections), scheduledKey, watermark, JSON.stringify(cards)]);
  if (scheduledKey) {
    const date = localDate(now, timezone);
    await client.query(`INSERT INTO reader_edition_periods (user_id, period_date, period, bound_at, entry_ids, arrival_watermark)
      VALUES ($1,$2,$3,$4,$5::uuid[],$6)`, [userId, date, kind === 'evening' ? 'evening' : 'morning', now, ids, watermark]);
    await client.query('DELETE FROM reader_edition_periods WHERE user_id = $1 AND period_date < $2::date - 15', [userId, date]);
  }
  await client.query(`DELETE FROM reader_issues WHERE user_id = $1 AND id IN (
    SELECT id FROM reader_issues WHERE user_id = $1
    ORDER BY bound_at DESC NULLS LAST, edition_date DESC, issue_order DESC OFFSET 15)`, [userId]);
  return inserted.rows[0];
}

async function transaction(pool, userId, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM social_users WHERE id = $1 FOR UPDATE', [userId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally { client.release(); }
}

async function readIssue(client, userId, issueId) {
  const result = await client.query('SELECT * FROM reader_issues WHERE id = $1 AND user_id = $2', [issueId, userId]);
  if (!result.rows.length) throw error(404, 'Edition not found.');
  return result.rows[0];
}

async function entriesForIssue(client, userId, issue) {
  const result = await client.query(`SELECT e.id, e.feed_id, e.title, e.url, e.content, e.full_content,
      e.author_name, e.author_url, e.discussion_url, e.content_rich, e.full_content_rich, e.audio_url,
      e.audio_position, e.audio_revision, e.published_at, e.is_read, e.is_saved, e.progress,
      e.revision, e.reading_position AS position, e.position_updated_at, e.position_device,
      e.image_url, (e.image_url <> '') AS has_image, f.title AS feed_title, f.folder, f.url AS feed_url, f.fulltext_policy
    FROM unnest($2::uuid[]) WITH ORDINALITY AS item(id, position)
    JOIN reader_entries e ON e.id = item.id JOIN reader_feeds f ON f.id = e.feed_id
    WHERE f.user_id = $1 ORDER BY item.position`, [userId, issue.entry_ids]);
  return result.rows;
}

module.exports = { candidates, currentIssue, ensureDue, entriesForIssue, insertIssue,
  cardSnapshot, localDate, publicIssue, readIssue, transaction };
