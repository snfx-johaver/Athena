'use strict';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failure = (status, message) => Object.assign(new Error(message), { status });
const entryVector = "to_tsvector('simple'::regconfig, e.title || ' ' || e.content || ' ' || CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END)";
const feedVector = "to_tsvector('simple'::regconfig, f.title)";

function searchOptions(query, now = Date.now()) {
  const allowed = new Set(['search', 'feed_id', 'entry_ids', 'folder', 'kind', 'read', 'saved', 'after', 'before', 'limit', 'offset']);
  if (Object.keys(query).some(key => !allowed.has(key) || typeof query[key] !== 'string')) {
    throw failure(400, 'Unsupported or repeated search parameter.');
  }
  const raw = query.search || '';
  if (raw.length > 200) throw failure(400, 'Search is too long.');
  const tokens = raw.match(/(?:[^\s"]|"[^"]*")+/g) || [];
  if ((raw.match(/"/g) || []).length % 2) throw failure(400, 'Unclosed search quote.');
  const options = { ...query };
  const terms = [];
  const set = (key, value) => {
    if (options[key] !== undefined && options[key] !== value) throw failure(400, `Conflicting ${key} filters.`);
    options[key] = value;
  };
  for (const token of tokens) {
    const match = /^([a-z]+):(.+)$/i.exec(token);
    if (!match) {
      if (token.includes(':')) throw failure(400, 'Unsupported search token.');
      const term = token.replace(/"/g, '');
      if (!term) throw failure(400, 'Search term cannot be empty.');
      terms.push(term);
      continue;
    }
    const value = match[2].replace(/^"|"$/g, '');
    if (!value && match[1].toLowerCase() !== 'folder') throw failure(400, 'Search filter requires a value.');
    switch (match[1].toLowerCase()) {
      case 'feed': set('feed', value); break;
      case 'folder': set('folder', value); break;
      case 'kind': set('kind', value); break;
      case 'after': set('after', value); break;
      case 'before': set('before', value); break;
      case 'is':
        if (value === 'read' || value === 'unread') set('read', value === 'read' ? 'true' : 'false');
        else if (value === 'saved' || value === 'unsaved') set('saved', value === 'saved' ? 'true' : 'false');
        else throw failure(400, 'Unsupported is: filter.');
        break;
      default: throw failure(400, `Unsupported search token: ${match[1]}.`);
    }
  }
  options.terms = terms.join(' ').trim();
  if (options.terms.split(/\s+/).length > 20) throw failure(400, 'Search has too many terms.');
  if (options.feed_id !== undefined && !uuid.test(options.feed_id)) throw failure(400, 'Invalid feed ID.');
  if (options.entry_ids !== undefined) {
    const ids = options.entry_ids.split(',');
    if (!ids.length || ids.length > 500 || ids.some(id => !uuid.test(id))) throw failure(400, 'Invalid entry IDs.');
    options.entry_ids = [...new Set(ids.map(id => id.toLowerCase()))];
  }
  if (options.feed && options.feed_id) throw failure(400, 'Use either feed: or feed_id, not both.');
  if (options.folder !== undefined && options.folder.length > 80) throw failure(400, 'Invalid folder.');
  if (options.kind !== undefined && !['article', 'podcast', 'youtube'].includes(options.kind)) throw failure(400, 'Invalid kind.');
  for (const key of ['read', 'saved']) {
    if (options[key] !== undefined && !['true', 'false'].includes(options[key])) throw failure(400, `Invalid ${key} filter.`);
  }
  for (const key of ['after', 'before']) {
    if (options[key] === undefined) continue;
    const relative = /^([1-9]\d{0,3})d$/.exec(options[key]);
    const date = relative ? new Date(now - Number(relative[1]) * 86400000)
      : /^\d{4}-\d{2}-\d{2}$/.test(options[key]) ? new Date(`${options[key]}T00:00:00.000Z`) : new Date(NaN);
    if (!Number.isFinite(date.getTime()) || !relative && date.toISOString().slice(0, 10) !== options[key]) {
      throw failure(400, `Invalid ${key} date; use YYYY-MM-DD or Nd.`);
    }
    options[key] = date.toISOString();
  }
  for (const [key, fallback, maximum] of [['limit', 200, 200], ['offset', 0, 1000000]]) {
    if (options[key] !== undefined && (!/^\d+$/.test(options[key]) || Number(options[key]) > maximum
        || key === 'limit' && Number(options[key]) === 0)) throw failure(400, `Invalid ${key}.`);
    options[key] = options[key] === undefined ? fallback : Number(options[key]);
  }
  return options;
}

async function findEntries(pool, userId, query) {
  const options = searchOptions(query);
  if (options.feed) {
    if (uuid.test(options.feed)) {
      options.feed_id = options.feed;
    } else {
      const matches = await pool.query(`SELECT id FROM reader_feeds WHERE user_id = $1
        AND position(lower($2) in lower(title)) > 0 ORDER BY id LIMIT 2`, [userId, options.feed]);
      if (!matches.rows.length) throw failure(404, 'No matching source; use its feed ID.');
      if (matches.rows.length > 1) throw failure(400, 'Source name is ambiguous; use feed_id.');
      options.feed_id = matches.rows[0].id;
    }
  }
  const params = [userId], conditions = ['f.user_id = $1'];
  const add = (value, sql) => { params.push(value); conditions.push(sql.replace('?', `$${params.length}`)); };
  if (!options.entry_ids && options.saved !== 'true') conditions.push("(e.source_visibility <> 'blocked' OR e.is_saved)");
  if (!options.search?.trim() && !options.feed_id && !options.entry_ids && options.saved !== 'true') {
    conditions.push("f.source_type = 'feed'");
  }
  if (options.feed_id) add(options.feed_id, 'f.id = ?::uuid');
  if (options.entry_ids) add(options.entry_ids, 'e.id = ANY(?::uuid[])');
  if (options.folder !== undefined) add(options.folder, 'f.folder = ?');
  if (options.kind) add(options.kind, 'f.kind = ?');
  if (options.read !== undefined) add(options.read === 'true', 'e.is_read = ?');
  if (options.saved !== undefined) add(options.saved === 'true', 'e.is_saved = ?');
  if (options.after) add(options.after, 'e.published_at >= ?::timestamptz');
  if (options.before) add(options.before, 'e.published_at < ?::timestamptz');
  let rank = '';
  if (options.terms) {
    const terms = options.terms.split(/\s+/);
    const valid = await pool.query(`SELECT bool_and(numnode(plainto_tsquery('simple'::regconfig, term)) > 0) AS valid
      FROM unnest($1::text[]) AS term`, [terms]);
    if (!valid.rows[0].valid) throw failure(400, 'Search contains a term with no searchable words.');
    const ranks = [];
    for (const term of terms) {
      params.push(term);
      const q = `plainto_tsquery('simple'::regconfig, $${params.length})`;
      conditions.push(`e.id IN (
        SELECT matched.id FROM reader_entries matched JOIN reader_feeds owned ON owned.id = matched.feed_id
        WHERE owned.user_id = $1
          AND to_tsvector('simple'::regconfig, matched.title || ' ' || matched.content || ' ' || matched.full_content) @@ ${q}
        UNION
        SELECT sourced.id FROM reader_feeds source JOIN reader_entries sourced ON sourced.feed_id = source.id
        WHERE source.user_id = $1 AND to_tsvector('simple'::regconfig, source.title) @@ ${q}
      )`);
      conditions.push(`(${entryVector} @@ ${q} OR ${feedVector} @@ ${q})`);
      ranks.push(`ts_rank(${entryVector}, ${q}) + ts_rank(${feedVector}, ${q})`);
    }
    rank = `${ranks.join(' + ')} DESC, `;
  }
  const where = `FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id WHERE ${conditions.join(' AND ')}`;
  const count = await pool.query(`SELECT count(*)::integer AS total ${where}`, params);
  const result = await pool.query(`SELECT e.id, e.feed_id, e.media_kind, e.created_at, e.title, e.url, e.content, e.full_content,
    e.author_name, e.author_url, e.discussion_url, e.content_rich, e.full_content_rich, e.fulltext_error, e.fulltext_attempt_at,
    CASE WHEN e.audio_url <> '' THEN '/social/api/reader/entries/' || e.id::text || '/audio' ELSE '' END AS audio_url,
    e.audio_position, e.audio_revision, e.published_at, e.podcast_state, e.is_read, e.is_saved, e.progress,
    e.revision, e.reading_position AS position, e.position_updated_at, e.position_device,
    (e.image_url <> '') AS has_image, f.title AS feed_title, f.folder, f.url AS feed_url, f.fulltext_policy
    ${where} ORDER BY ${rank}e.published_at DESC NULLS LAST, e.created_at DESC, e.id DESC
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, options.limit, options.offset]);
  return { entries: result.rows, total: count.rows[0].total, limit: options.limit, offset: options.offset };
}

module.exports = { searchOptions, findEntries };
