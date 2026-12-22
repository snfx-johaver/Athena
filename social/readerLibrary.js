'use strict';

const express = require('express');
const { createHash, randomUUID } = require('node:crypto');
const { XMLParser } = require('fast-xml-parser');
const sanitize = require('sanitize-html');
const { convert } = require('html-to-text');
const { MAX_ARCHIVE_BYTES, parseEpub } = require('./readerEpub');
const { readingContent, validPosition, positionState } = require('./readerContent');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const assetIdPattern = /^[0-9a-f]{64}$/;
const assetTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const maxAssetBytes = 2 * 1024 * 1024;
const failure = (status, message) => Object.assign(new Error(message), { status });
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const noTags = value => convert(sanitize(value, { allowedTags: [], allowedAttributes: {} }), { wordwrap: false }).trim();
const htmlTags = ['html', 'body', 'div', 'p', 'span', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol',
  'li', 'blockquote', 'pre', 'em', 'strong', 'b', 'i', 'u', 's', 'sup', 'sub', 'a', 'img'];
const htmlAttributes = {
  '*': ['data-epub-id', 'data-epub-paragraph'],
  a: ['data-epub-chapter', 'data-epub-fragment', 'data-epub-external'],
  img: ['data-epub-asset', 'alt'],
};
const richMarkupParser = new XMLParser({
  ignoreAttributes: false,
  preserveOrder: true,
  trimValues: false,
  parseTagValue: false,
});

function paragraphAncestors(html) {
  const tree = richMarkupParser.parse(`<reader-root>${html}</reader-root>`);
  const ancestors = new Map();
  function visit(nodes, parentIds = []) {
    for (const node of nodes || []) {
      if (typeof node['#text'] === 'string') continue;
      const tag = Object.keys(node).find(key => key !== ':@');
      if (!tag) continue;
      const idValue = node[':@']?.['@_data-epub-paragraph'];
      const id = idValue !== undefined && /^\d+$/.test(idValue) ? Number(idValue) : null;
      if (id !== null) ancestors.set(id, parentIds);
      visit(node[tag], id === null ? parentIds : [...parentIds, id]);
    }
  }
  visit(tree);
  return ancestors;
}

function nestedMatchAt(paragraph, start, match, content, hierarchy) {
  const parentId = Number(paragraph.id.slice('epub:'.length));
  for (const child of content.paragraphs) {
    const childId = Number(child.id.slice('epub:'.length));
    if (!hierarchy.get(childId)?.includes(parentId) || child.text.length > paragraph.text.length
        || child.text.length === paragraph.text.length && childId < parentId) continue;
    const expression = new RegExp(match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    let childMatch;
    while ((childMatch = expression.exec(child.text))) {
      let childOffset = paragraph.text.indexOf(child.text);
      while (childOffset >= 0) {
        if (start === childOffset + childMatch.index) return true;
        childOffset = paragraph.text.indexOf(child.text, childOffset + 1);
      }
    }
  }
  return false;
}

function safeRichHtml(html) {
  return sanitize(html, {
    allowedTags: htmlTags,
    allowedAttributes: htmlAttributes,
    nonTextTags: ['style', 'script', 'textarea', 'option', 'head'],
  });
}

function bookContent(chapter) {
  if (!Array.isArray(chapter?.paragraphs) || typeof chapter.html !== 'string') {
    return readingContent(chapter?.text);
  }
  const paragraphs = chapter.paragraphs.map(item => {
    if (!Number.isInteger(item?.id) || item.id < 0 || typeof item.text !== 'string') {
      throw failure(500, 'Stored book anchors are invalid.');
    }
    return { id: `epub:${item.id}`, text: item.text };
  });
  const ids = new Set(paragraphs.map(item => item.id));
  if (ids.size !== paragraphs.length || !ids.has('epub:0')) {
    throw failure(500, 'Stored book anchors are invalid.');
  }
  const revision = createHash('sha256').update(JSON.stringify({
    version: 1,
    html: safeRichHtml(chapter.html),
    paragraphs,
  })).digest('hex');
  return { revision, paragraphs };
}

function contentAt(chapters, index) {
  if (!Array.isArray(chapters) || index < 0 || index >= chapters.length) return null;
  return bookContent(chapters[index]);
}

function validAnchor(anchor, content) {
  if (!isObject(anchor) || typeof anchor.paragraph_id !== 'string'
      || !Number.isInteger(anchor.start) || !Number.isInteger(anchor.end)
      || anchor.start < 0 || anchor.end < anchor.start
      || anchor.content_revision !== content.revision) return false;
  const paragraph = content.paragraphs.find(item => item.id === anchor.paragraph_id);
  if (!paragraph || anchor.end > paragraph.text.length) return false;
  for (const offset of [anchor.start, anchor.end]) {
    const before = paragraph.text.charCodeAt(offset - 1);
    const after = paragraph.text.charCodeAt(offset);
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) return false;
  }
  return true;
}

function sameAnchor(left, right) {
  if (left === null || left === undefined) return right === null || right === undefined;
  return right !== null && right !== undefined
    && left.paragraph_id === right.paragraph_id
    && left.start === right.start
    && left.end === right.end
    && left.content_revision === right.content_revision;
}

function wholeProgress(chapter, progress, count) {
  return count > 0 ? Math.max(0, Math.min(1, (chapter + progress) / count)) : 0;
}

function publicMetadata(metadata) {
  const source = isObject(metadata) ? metadata : {};
  const result = {};
  for (const key of ['title', 'creators', 'authors', 'language', 'identifiers', 'series', 'cover']) {
    if (Object.hasOwn(source, key)) result[key] = source[key];
  }
  return result;
}

function bookStatus(book) {
  const count = Array.isArray(book.chapters) ? book.chapters.length : 0;
  return book.completed_at || count > 0 && book.chapter === count - 1 && book.progress >= 0.995
    ? 'completed' : book.chapter > 0 || book.progress > 0 ? 'in_progress' : 'unread';
}

function summary(book) {
  const metadata = isObject(book.metadata) ? book.metadata : {};
  const coverId = typeof metadata.cover === 'string' && assetIdPattern.test(metadata.cover) ? metadata.cover : null;
  return {
    id: book.id,
    title: book.title,
    metadata: publicMetadata(metadata),
    chapter: book.chapter,
    progress: book.progress,
    whole_progress: wholeProgress(book.chapter, book.progress, book.chapters?.length || 0),
    status: bookStatus(book),
    completed_at: book.completed_at,
    revision: book.revision,
    created_at: book.created_at,
    updated_at: book.updated_at,
    cover_url: coverId ? `/books/${book.id}/assets/${coverId}` : null,
  };
}

function publicChapter(chapter) {
  const content = bookContent(chapter);
  const safe = {
    title: typeof chapter.title === 'string' ? chapter.title : '',
    text: typeof chapter.text === 'string' ? chapter.text : '',
    reading_content: content,
  };
  if (typeof chapter.html === 'string' && Array.isArray(chapter.paragraphs)) {
    safe.html = safeRichHtml(chapter.html);
    safe.paragraphs = chapter.paragraphs;
  }
  return safe;
}

function imageMatches(type, data) {
  if (!(Buffer.isBuffer(data) || data instanceof Uint8Array) || data.length > maxAssetBytes) return false;
  data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (type === 'image/png') return data.length >= 24
    && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  if (type === 'image/jpeg') return data.length >= 4 && data[0] === 255 && data[1] === 216 && data[2] === 255;
  if (type === 'image/gif') return data.length >= 13 && /^GIF8[79]a$/.test(data.toString('ascii', 0, 6));
  return type === 'image/webp' && data.length >= 20
    && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
}

function validateStrings(value, label) {
  if (!Array.isArray(value) || value.length > 50
      || value.some(item => typeof item !== 'string' || !noTags(item) || noTags(item).length > 200)) {
    throw failure(400, `Invalid book ${label}.`);
  }
  return value.map(item => noTags(item));
}

function normalizeSeries(value) {
  if (value === null) return null;
  if (!isObject(value) || typeof value.name !== 'string') throw failure(400, 'Invalid book series.');
  const name = noTags(value.name);
  if (!name || name.length > 200) throw failure(400, 'Invalid book series.');
  let position = null;
  if (value.position !== undefined && value.position !== null && value.position !== '') {
    if (!(typeof value.position === 'string' || typeof value.position === 'number')) {
      throw failure(400, 'Invalid book series position.');
    }
    position = String(value.position).trim().slice(0, 40);
  }
  return { name, position };
}

function normalizeAnchor(anchor, content) {
  if (anchor === null) return null;
  if (!isObject(anchor) || typeof anchor.paragraph_id !== 'string'
      || !Number.isInteger(anchor.start) || !Number.isInteger(anchor.end)
      || typeof anchor.content_revision !== 'string') throw failure(400, 'Invalid annotation anchor.');
  if (anchor.content_revision !== content.revision) {
    throw failure(409, 'Book content changed. Reload before saving this annotation.');
  }
  const normalized = {
    paragraph_id: anchor.paragraph_id,
    start: anchor.start,
    end: anchor.end,
    content_revision: anchor.content_revision,
  };
  if (!validAnchor(normalized, content)) throw failure(400, 'Invalid annotation anchor.');
  return normalized;
}

function normalizeAnnotation(input, content, chapterText, defaults = {}) {
  const kind = input.kind === undefined ? defaults.kind || 'highlight' : input.kind;
  const body = input.body === undefined ? defaults.body || '' : input.body;
  const anchor = input.anchor === undefined ? defaults.anchor ?? null : normalizeAnchor(input.anchor, content);
  const quote = input.quote === undefined ? defaults.quote || '' : input.quote;
  if (!['bookmark', 'highlight', 'note'].includes(kind)
      || typeof body !== 'string' || body.length > 5000
      || typeof quote !== 'string' || quote.length > 1000) throw failure(400, 'Invalid book annotation.');
  let selected = '';
  if (anchor) {
    const paragraph = content.paragraphs.find(item => item.id === anchor.paragraph_id);
    selected = paragraph.text.slice(anchor.start, anchor.end);
    if (quote && quote !== selected) throw failure(400, 'The highlighted text does not match its anchor.');
  }
  const actualQuote = quote || selected;
  if (actualQuote) {
    const member = content.paragraphs.some(paragraph => paragraph.text.includes(actualQuote))
      || typeof chapterText === 'string' && chapterText.includes(actualQuote);
    if (!member) throw failure(400, 'The highlighted text is not in this chapter.');
  }
  return { kind, body, quote: actualQuote, anchor };
}

function safeNote(row, chapters) {
  const content = contentAt(chapters, row.chapter);
  return { ...row, anchor_stale: !!row.anchor && (!content || !validAnchor(row.anchor, content)) };
}

function createReaderLibraryRouter({ getPool, getUser }) {
  const router = express.Router();
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader] Book library request failed:', error.status ? error.message : 'internal error');
    const status = error.code === '23505' ? 409 : error.status || 500;
    const message = error.status ? error.message
      : error.code === '23505' ? 'That book or collection name already exists.' : 'Book library request failed.';
    res.status(status).json({ error: message });
  });
  const ownedBook = async (client, id, userId, lock = false) => {
    const result = await client.query(`SELECT id, user_id, title, chapters, metadata, chapter, progress, revision,
      reading_position AS position, position_device, completed_at, created_at, updated_at
      FROM reader_books WHERE id = $1 AND user_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, userId]);
    return result.rows[0] || null;
  };
  const requireBook = async (client, id, userId, lock = false) => {
    const book = await ownedBook(client, id, userId, lock);
    if (!book) throw failure(404, 'Book not found.');
    return book;
  };
  const ownedCollection = async (client, id, userId, lock = false) => {
    const result = await client.query(`SELECT id, user_id, name, revision, created_at, updated_at
      FROM reader_book_collections WHERE id = $1 AND user_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, userId]);
    return result.rows[0] || null;
  };

  router.get('/books', handle(async (req, res) => {
    const user = await getUser(req.session);
    const search = req.query.search ?? '';
    const status = req.query.status ?? '';
    const sort = req.query.sort ?? 'updated';
    const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    const collectionId = req.query.collection_id;
    if (typeof search !== 'string' || search.length > 200
        || !['', 'unread', 'in_progress', 'completed'].includes(status)
        || !['updated', 'created', 'title', 'progress', 'author'].includes(sort)
        || !Number.isInteger(limit) || limit < 1 || limit > 200
        || !Number.isInteger(offset) || offset < 0 || offset > 100000
        || collectionId !== undefined && (typeof collectionId !== 'string' || !uuid.test(collectionId))) {
      throw failure(400, 'Invalid book library filter.');
    }
    const conditions = ['b.user_id = $1'];
    const values = [user.id];
    if (search) {
      values.push(search);
      conditions.push(`position(lower($${values.length}) in lower(concat_ws(' ', b.title,
        b.metadata->'creators', b.metadata->'authors', b.metadata->'series'))) > 0`);
    }
    if (status) {
      values.push(status);
      conditions.push(`(CASE WHEN b.completed_at IS NOT NULL
        OR (jsonb_array_length(b.chapters) > 0 AND b.chapter = jsonb_array_length(b.chapters) - 1 AND b.progress >= 0.995)
        THEN 'completed' WHEN b.chapter > 0 OR b.progress > 0 THEN 'in_progress' ELSE 'unread' END) = $${values.length}`);
    }
    if (collectionId) {
      values.push(collectionId);
      conditions.push(`EXISTS (SELECT 1 FROM reader_book_collection_items ci
        WHERE ci.user_id = b.user_id AND ci.book_id = b.id AND ci.collection_id = $${values.length})`);
    }
    const order = {
      updated: 'b.updated_at DESC, b.id',
      created: 'b.created_at DESC, b.id',
      title: 'lower(b.title), b.id',
      progress: `CASE WHEN jsonb_array_length(b.chapters) > 0
        THEN (b.chapter + b.progress) / jsonb_array_length(b.chapters) ELSE 0 END DESC, b.id`,
      author: `lower(COALESCE(b.metadata->'authors'->>0, '')), lower(b.title), b.id`,
    }[sort];
    values.push(limit + 1, offset);
    const result = await getPool().query(`SELECT b.id, b.title, b.metadata, b.chapters, b.chapter, b.progress,
        b.revision, b.completed_at, b.created_at, b.updated_at
      FROM reader_books b WHERE ${conditions.join(' AND ')} ORDER BY ${order} LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
    const hasMore = result.rows.length > limit;
    const books = result.rows.slice(0, limit);
    res.json({ books: books.map(summary), next_offset: hasMore ? offset + books.length : null });
  }));

  router.post('/books', handle(async (req, res) => {
    const encoded = req.body?.epub;
    if (typeof encoded !== 'string' || encoded.length > Math.ceil(MAX_ARCHIVE_BYTES / 3) * 4
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      throw failure(400, 'Upload a valid EPUB file under 3 MiB.');
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (!bytes.length || bytes.length > MAX_ARCHIVE_BYTES || bytes.toString('base64') !== encoded) {
      throw failure(400, 'Upload a valid EPUB file under 3 MiB.');
    }
    const user = await getUser(req.session);
    const parsed = await parseEpub(bytes);
    const metadata = {
      title: parsed.title,
      creators: parsed.creators,
      authors: parsed.authors,
      language: parsed.language,
      identifiers: parsed.identifiers,
      series: parsed.series,
      cover: parsed.cover,
      toc: parsed.toc,
    };
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(`INSERT INTO reader_books (user_id, title, chapters, metadata)
        VALUES ($1, $2, $3::jsonb, $4::jsonb)
        RETURNING id, user_id, title, chapters, metadata, chapter, progress, revision, completed_at, created_at, updated_at`,
      [user.id, parsed.title, JSON.stringify(parsed.chapters), JSON.stringify(metadata)]);
      const book = inserted.rows[0];
      for (const asset of parsed.assets) {
        const data = Buffer.from(asset.data, 'base64');
        if (!assetIdPattern.test(asset.id) || !assetTypes.has(asset.type)
            || !imageMatches(asset.type, data)
            || createHash('sha256').update(data).digest('hex') !== asset.id) {
          throw failure(422, 'EPUB contains an invalid image asset.');
        }
        await client.query(`INSERT INTO reader_book_assets (user_id, book_id, asset_id, media_type, data)
          VALUES ($1, $2, $3, $4, $5)`, [user.id, book.id, asset.id, asset.type, data]);
      }
      await client.query('COMMIT');
      res.status(201).json(summary(book));
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }));

  router.get('/books/stats', handle(async (req, res) => {
    const yearText = req.query.year;
    const year = yearText === undefined ? new Date().getUTCFullYear() : Number(yearText);
    if (!Number.isInteger(year) || year < 1970 || year > 9998) throw failure(400, 'Invalid statistics year.');
    const user = await getUser(req.session);
    const [stats, preferences] = await Promise.all([
      getPool().query(`SELECT COUNT(*)::integer AS total,
          COUNT(*) FILTER (WHERE completed_at IS NOT NULL
            OR (jsonb_array_length(chapters) > 0 AND chapter = jsonb_array_length(chapters) - 1 AND progress >= 0.995))::integer AS completed,
          COUNT(*) FILTER (WHERE completed_at IS NULL AND (chapter > 0 OR progress > 0)
            AND NOT (jsonb_array_length(chapters) > 0
              AND chapter = jsonb_array_length(chapters) - 1 AND progress >= 0.995))::integer AS in_progress,
          COUNT(*) FILTER (WHERE completed_at >= $2::timestamptz AND completed_at < $3::timestamptz)::integer AS completed_this_year
        FROM reader_books WHERE user_id = $1`,
      [user.id, new Date(Date.UTC(year, 0, 1)), new Date(Date.UTC(year + 1, 0, 1))]),
      getPool().query(`SELECT COALESCE((preferences->'books'->>'annual_goal')::integer, 0) AS annual_goal
        FROM reader_preferences WHERE user_id = $1`, [user.id]),
    ]);
    res.json({ year, ...stats.rows[0], annual_goal: preferences.rows[0]?.annual_goal ?? 0 });
  }));

  router.get('/books/collections', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT c.id, c.name, c.revision, c.created_at, c.updated_at,
        COUNT(ci.book_id)::integer AS book_count
      FROM reader_book_collections c LEFT JOIN reader_book_collection_items ci
        ON ci.collection_id = c.id AND ci.user_id = c.user_id
      WHERE c.user_id = $1 GROUP BY c.id ORDER BY lower(c.name), c.id`, [user.id]);
    res.json({ collections: result.rows });
  }));

  router.post('/books/collections', handle(async (req, res) => {
    const name = typeof req.body?.name === 'string' ? noTags(req.body.name) : '';
    if (!name || name.length > 80) throw failure(400, 'Enter a collection name under 80 characters.');
    const user = await getUser(req.session);
    const result = await getPool().query(`INSERT INTO reader_book_collections (user_id, name)
      VALUES ($1, $2) RETURNING id, name, revision, created_at, updated_at`, [user.id, name]);
    res.status(201).json({ ...result.rows[0], book_count: 0 });
  }));

  router.get('/books/collections/:collectionId', handle(async (req, res) => {
    if (!uuid.test(req.params.collectionId)) throw failure(400, 'Invalid collection.');
    const user = await getUser(req.session);
    const collection = await ownedCollection(getPool(), req.params.collectionId, user.id);
    if (!collection) throw failure(404, 'Collection not found.');
    const books = await getPool().query(`SELECT b.id, b.title, b.metadata, b.chapters, b.chapter, b.progress,
        b.revision, b.completed_at, b.created_at, b.updated_at
      FROM reader_book_collection_items ci JOIN reader_books b ON b.id = ci.book_id AND b.user_id = ci.user_id
      WHERE ci.collection_id = $1 AND ci.user_id = $2 ORDER BY lower(b.title), b.id`,
    [req.params.collectionId, user.id]);
    res.json({ ...collection, books: books.rows.map(summary) });
  }));

  router.patch('/books/collections/:collectionId', handle(async (req, res) => {
    const { name, revision } = req.body || {};
    const normalized = typeof name === 'string' ? noTags(name) : '';
    if (!uuid.test(req.params.collectionId) || !normalized || normalized.length > 80
        || !Number.isInteger(revision) || revision < 0
        || Object.keys(req.body || {}).some(key => !['name', 'revision'].includes(key))) {
      throw failure(400, 'Invalid collection update.');
    }
    const user = await getUser(req.session);
    const updated = await getPool().query(`UPDATE reader_book_collections SET name = $3, revision = revision + 1,
      updated_at = NOW() WHERE id = $1 AND user_id = $2 AND revision = $4
      RETURNING id, name, revision, created_at, updated_at`, [req.params.collectionId, user.id, normalized, revision]);
    if (!updated.rows.length) {
      if (!(await ownedCollection(getPool(), req.params.collectionId, user.id))) throw failure(404, 'Collection not found.');
      throw failure(409, 'Collection changed on another device. Reload before saving.');
    }
    res.json(updated.rows[0]);
  }));

  router.delete('/books/collections/:collectionId', handle(async (req, res) => {
    const revision = req.body?.revision;
    if (!uuid.test(req.params.collectionId) || !Number.isInteger(revision) || revision < 0) {
      throw failure(400, 'Invalid collection update.');
    }
    const user = await getUser(req.session);
    const deleted = await getPool().query(`DELETE FROM reader_book_collections
      WHERE id = $1 AND user_id = $2 AND revision = $3 RETURNING id`, [req.params.collectionId, user.id, revision]);
    if (!deleted.rows.length) {
      if (!(await ownedCollection(getPool(), req.params.collectionId, user.id))) throw failure(404, 'Collection not found.');
      throw failure(409, 'Collection changed on another device. Reload before deleting.');
    }
    res.json({ id: deleted.rows[0].id });
  }));

  router.post('/books/collections/:collectionId/books', handle(async (req, res) => {
    if (!uuid.test(req.params.collectionId) || !uuid.test(req.body?.book_id || '')) throw failure(400, 'Invalid collection membership.');
    const user = await getUser(req.session);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const collection = await ownedCollection(client, req.params.collectionId, user.id, true);
      if (!collection) throw failure(404, 'Collection not found.');
      await requireBook(client, req.body.book_id, user.id);
      await client.query(`INSERT INTO reader_book_collection_items (user_id, collection_id, book_id)
        VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [user.id, collection.id, req.body.book_id]);
      await client.query('COMMIT');
      res.status(200).json({ collection_id: collection.id, book_id: req.body.book_id });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }));

  router.delete('/books/collections/:collectionId/books/:bookId', handle(async (req, res) => {
    if (!uuid.test(req.params.collectionId) || !uuid.test(req.params.bookId)) throw failure(400, 'Invalid collection membership.');
    const user = await getUser(req.session);
    const removed = await getPool().query(`DELETE FROM reader_book_collection_items ci USING reader_book_collections c
      WHERE ci.user_id = $1 AND ci.collection_id = $2 AND ci.book_id = $3
        AND c.id = ci.collection_id AND c.user_id = ci.user_id RETURNING ci.book_id`,
    [user.id, req.params.collectionId, req.params.bookId]);
    if (!removed.rows.length) throw failure(404, 'Collection membership not found.');
    res.json({ collection_id: req.params.collectionId, book_id: removed.rows[0].book_id });
  }));

  router.get('/books/:id/assets/:assetId', handle(async (req, res) => {
    if (!uuid.test(req.params.id) || !assetIdPattern.test(req.params.assetId)) throw failure(400, 'Invalid book asset.');
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT a.media_type, a.data FROM reader_book_assets a
      JOIN reader_books b ON b.id = a.book_id AND b.user_id = a.user_id
      WHERE a.book_id = $1 AND a.asset_id = $2 AND a.user_id = $3`,
    [req.params.id, req.params.assetId, user.id]);
    const asset = result.rows[0];
    if (!asset) throw failure(404, 'Book asset not found.');
    if (!assetTypes.has(asset.media_type) || !imageMatches(asset.media_type, asset.data)) {
      throw failure(404, 'Book asset not found.');
    }
    res.set({
      'Content-Type': asset.media_type,
      'Content-Length': String(asset.data.length),
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=3600, immutable',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Cookie',
    }).send(Buffer.from(asset.data));
  }));

  router.get('/books/:id/search', handle(async (req, res) => {
    const query = req.query.q;
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    if (!uuid.test(req.params.id) || typeof query !== 'string' || !query.trim() || query.length > 200
        || !Number.isInteger(limit) || limit < 1 || limit > 100) throw failure(400, 'Invalid book search.');
    const user = await getUser(req.session);
    const book = await ownedBook(getPool(), req.params.id, user.id);
    if (!book) throw failure(404, 'Book not found.');
    const matches = [];
    const expression = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    for (let chapterIndex = 0; chapterIndex < book.chapters.length && matches.length < limit; chapterIndex++) {
      const content = contentAt(book.chapters, chapterIndex);
      const hierarchy = book.chapters[chapterIndex].html
        ? paragraphAncestors(safeRichHtml(book.chapters[chapterIndex].html)) : new Map();
      for (const paragraph of content.paragraphs) {
        expression.lastIndex = 0;
        let match;
        while ((match = expression.exec(paragraph.text)) && matches.length < limit) {
          const start = match.index;
          if (nestedMatchAt(paragraph, start, match[0], content, hierarchy)) {
            if (!match[0].length) expression.lastIndex++;
            continue;
          }
          const end = start + match[0].length;
          const left = Math.max(0, start - 60), right = Math.min(paragraph.text.length, end + 100);
          matches.push({
            chapter: chapterIndex,
            paragraph_id: paragraph.id,
            offset: start,
            end_offset: end,
            content_revision: content.revision,
            preview: `${left ? '...' : ''}${paragraph.text.slice(left, right)}${right < paragraph.text.length ? '...' : ''}`,
          });
          if (!match[0].length) expression.lastIndex++;
        }
      }
    }
    res.json({ query, matches });
  }));

  router.get('/books/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid book.');
    const user = await getUser(req.session);
    const book = await ownedBook(getPool(), req.params.id, user.id);
    if (!book) throw failure(404, 'Book not found.');
    const notes = await getPool().query(`SELECT n.id, n.chapter, n.progress, n.quote, n.annotation_kind AS kind,
        n.body, n.anchor, n.revision, n.created_at
      FROM reader_book_notes n WHERE n.book_id = $1 ORDER BY n.created_at, n.id`, [book.id]);
    const assetRows = await getPool().query(`SELECT asset_id, media_type FROM reader_book_assets
      WHERE book_id = $1 AND user_id = $2 ORDER BY asset_id`, [book.id, user.id]);
    const collectionRows = await getPool().query(`SELECT c.id, c.name, c.revision
      FROM reader_book_collection_items ci JOIN reader_book_collections c
        ON c.id = ci.collection_id AND c.user_id = ci.user_id
      WHERE ci.book_id = $1 AND ci.user_id = $2 ORDER BY lower(c.name), c.id`, [book.id, user.id]);
    const metadata = isObject(book.metadata) ? book.metadata : {};
    const coverId = typeof metadata.cover === 'string' && assetRows.rows.some(row => row.asset_id === metadata.cover)
      ? metadata.cover : null;
    res.json({
      ...summary(book),
      chapters: book.chapters.map(publicChapter),
      toc: Array.isArray(metadata.toc) ? metadata.toc : [],
      position_device: book.position_device,
      cover_url: coverId ? `/books/${book.id}/assets/${coverId}` : null,
      assets: assetRows.rows.map(asset => ({
        id: asset.asset_id,
        type: asset.media_type,
        url: `/books/${book.id}/assets/${asset.asset_id}`,
      })),
      collections: collectionRows.rows,
      ...positionState(book.position, contentAt(book.chapters, book.chapter)),
      notes: notes.rows.map(row => safeNote(row, book.chapters)),
    });
  }));

  router.patch('/books/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id) || !isObject(req.body)) throw failure(400, 'Invalid book update.');
    const { revision } = req.body;
    if (!Number.isInteger(revision) || revision < 0) throw failure(400, 'Invalid book revision.');
    const allowed = ['title', 'creators', 'authors', 'series'];
    if (!allowed.some(key => Object.hasOwn(req.body, key)) || Object.keys(req.body).some(key => !allowed.includes(key) && key !== 'revision')) {
      throw failure(400, 'Invalid book metadata fields.');
    }
    const metadata = {};
    let title;
    if (Object.hasOwn(req.body, 'title')) {
      title = typeof req.body.title === 'string' ? noTags(req.body.title) : '';
      if (!title || title.length > 500) throw failure(400, 'Enter a book title under 500 characters.');
      metadata.title = title;
    }
    for (const key of ['creators', 'authors']) {
      if (Object.hasOwn(req.body, key)) metadata[key] = validateStrings(req.body[key], key);
    }
    if (Object.hasOwn(req.body, 'series')) metadata.series = normalizeSeries(req.body.series);
    const user = await getUser(req.session);
    const result = await getPool().query(`UPDATE reader_books SET title = COALESCE($3, title),
      metadata = metadata || $4::jsonb, revision = revision + 1, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND revision = $5
      RETURNING id, user_id, title, chapters, metadata, chapter, progress, revision, completed_at, created_at, updated_at`,
    [req.params.id, user.id, title ?? null, JSON.stringify(metadata), revision]);
    if (!result.rows.length) {
      if (!(await ownedBook(getPool(), req.params.id, user.id))) throw failure(404, 'Book not found.');
      throw failure(409, 'Book changed on another device. Reload before saving.');
    }
    res.json(summary(result.rows[0]));
  }));

  router.post('/books/:id/progress', handle(async (req, res) => {
    const { chapter, progress, revision, position, device } = req.body || {};
    if (!uuid.test(req.params.id) || !Number.isInteger(chapter) || chapter < 0
        || typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1
        || !Number.isInteger(revision) || revision < 0
        || device !== undefined && (typeof device !== 'string' || device.length > 80)) {
      throw failure(400, 'Invalid book progress.');
    }
    const user = await getUser(req.session);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const book = await requireBook(client, req.params.id, user.id, true);
      if (chapter >= book.chapters.length) throw failure(400, 'Invalid book chapter.');
      if (revision !== book.revision) throw failure(409, 'Book progress changed on another device. Reload before saving.');
      const content = contentAt(book.chapters, chapter);
      if (position !== undefined) {
        if (position?.content_revision !== content.revision) {
          throw failure(409, 'Book content or progress changed on another device. Reload before saving.');
        }
        if (!validPosition(position, content)) throw failure(400, 'Invalid book position.');
      }
      if (chapter === 0 && progress === 0 && position === undefined
          && book.chapter === 0 && book.progress === 0 && !book.position) {
        await client.query('COMMIT');
        return res.json({
          chapter: book.chapter, progress: book.progress, revision: book.revision,
          updated_at: book.updated_at, position: book.position, position_device: book.position_device,
          completed_at: book.completed_at, whole_progress: wholeProgress(book.chapter, book.progress, book.chapters.length),
          status: bookStatus(book),
        });
      }
      const saved = await client.query(`UPDATE reader_books SET chapter = $3, progress = $4, revision = revision + 1,
        updated_at = NOW(), reading_position = $5::jsonb, position_device = $6,
        completed_at = CASE WHEN completed_at IS NOT NULL THEN completed_at
          WHEN $3 = jsonb_array_length(chapters) - 1 AND $4 >= 0.995::real
            AND NOT (chapter = jsonb_array_length(chapters) - 1 AND progress >= 0.995::real) THEN NOW()
          ELSE completed_at END
        WHERE id = $1 AND user_id = $2
        RETURNING chapter, progress, revision, updated_at, reading_position AS position, position_device, completed_at`,
      [book.id, user.id, chapter, progress, position === undefined ? null : JSON.stringify({
        paragraph_id: position.paragraph_id, offset: position.offset, content_revision: position.content_revision,
      }), device || '']);
      await client.query('COMMIT');
      const row = saved.rows[0];
      res.json({ ...row, whole_progress: wholeProgress(row.chapter, row.progress, book.chapters.length), status: bookStatus({
        ...book, chapter: row.chapter, progress: row.progress, completed_at: row.completed_at,
      }) });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }));

  router.get('/books/:id/notes', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid book.');
    const user = await getUser(req.session);
    const book = await ownedBook(getPool(), req.params.id, user.id);
    if (!book) throw failure(404, 'Book not found.');
    const result = await getPool().query(`SELECT id, chapter, progress, quote, annotation_kind AS kind, body,
        anchor, revision, created_at FROM reader_book_notes WHERE book_id = $1 ORDER BY created_at, id`, [book.id]);
    res.json({ notes: result.rows.map(row => safeNote(row, book.chapters)) });
  }));

  router.get('/books/:id/notes/:noteId', handle(async (req, res) => {
    if (!uuid.test(req.params.id) || !uuid.test(req.params.noteId)) throw failure(400, 'Invalid book annotation.');
    const user = await getUser(req.session);
    const book = await ownedBook(getPool(), req.params.id, user.id);
    if (!book) throw failure(404, 'Book not found.');
    const result = await getPool().query(`SELECT id, chapter, progress, quote, annotation_kind AS kind,
        body, anchor, revision, created_at FROM reader_book_notes WHERE id = $1 AND book_id = $2`,
    [req.params.noteId, book.id]);
    if (!result.rows.length) throw failure(404, 'Book annotation not found.');
    res.json(safeNote(result.rows[0], book.chapters));
  }));

  router.post('/books/:id/notes', handle(async (req, res) => {
    const { chapter, progress = 0, id } = req.body || {};
    if (!uuid.test(req.params.id) || !Number.isInteger(chapter) || chapter < 0
        || typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1
        || id !== undefined && !uuid.test(id)) throw failure(400, 'Invalid book annotation.');
    const user = await getUser(req.session);
    const book = await ownedBook(getPool(), req.params.id, user.id);
    if (!book) throw failure(404, 'Book not found.');
    const content = contentAt(book.chapters, chapter);
    if (!content) throw failure(400, 'Invalid book chapter.');
    const annotation = normalizeAnnotation(req.body, content, book.chapters[chapter].text);
    const noteId = id || randomUUID();
    const inserted = await getPool().query(`INSERT INTO reader_book_notes
        (id, book_id, chapter, progress, quote, annotation_kind, body, anchor)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
      ON CONFLICT (id) DO NOTHING
      RETURNING id, chapter, progress, quote, annotation_kind AS kind, body, anchor, revision, created_at`,
    [noteId, book.id, chapter, progress, annotation.quote, annotation.kind, annotation.body,
      annotation.anchor ? JSON.stringify(annotation.anchor) : null]);
    if (inserted.rows.length) return res.status(201).json({ ...inserted.rows[0], anchor_stale: false });
    const existing = await getPool().query(`SELECT n.id, n.chapter, n.progress, n.quote, n.annotation_kind AS kind,
        n.body, n.anchor, n.revision, n.created_at
      FROM reader_book_notes n JOIN reader_books b ON b.id = n.book_id
      WHERE n.id = $1 AND n.book_id = $2 AND b.user_id = $3`,
    [noteId, book.id, user.id]);
    const row = existing.rows[0];
    if (!row || row.chapter !== chapter || Math.abs(row.progress - progress) > 0.000001
        || row.quote !== annotation.quote || row.kind !== annotation.kind || row.body !== annotation.body
        || !sameAnchor(row.anchor, annotation.anchor)) {
      throw failure(409, 'Book annotation ID is already in use.');
    }
    res.json(safeNote(row, book.chapters));
  }));

  router.patch('/books/:id/notes/:noteId', handle(async (req, res) => {
    if (!uuid.test(req.params.id) || !uuid.test(req.params.noteId) || !isObject(req.body)
        || !Number.isInteger(req.body.revision) || req.body.revision < 0) {
      throw failure(400, 'Invalid book annotation update.');
    }
    const user = await getUser(req.session);
    const book = await ownedBook(getPool(), req.params.id, user.id);
    if (!book) throw failure(404, 'Book not found.');
    const found = await getPool().query(`SELECT id, chapter, progress, quote, annotation_kind AS kind,
        body, anchor, revision, created_at FROM reader_book_notes WHERE id = $1 AND book_id = $2`,
    [req.params.noteId, book.id]);
    const old = found.rows[0];
    if (!old) throw failure(404, 'Book annotation not found.');
    if (old.revision !== req.body.revision) throw failure(409, 'Book annotation changed on another device. Reload before saving.');
    const allowed = ['kind', 'body', 'quote', 'anchor'];
    if (!allowed.some(key => Object.hasOwn(req.body, key))
        || Object.keys(req.body).some(key => !allowed.includes(key) && key !== 'revision')) {
      throw failure(400, 'Invalid book annotation fields.');
    }
    const content = contentAt(book.chapters, old.chapter);
    const anchorInput = Object.hasOwn(req.body, 'anchor')
      ? req.body.anchor : old.anchor;
    const normalized = normalizeAnnotation({
      kind: req.body.kind === undefined ? old.kind : req.body.kind,
      body: req.body.body === undefined ? old.body : req.body.body,
      quote: req.body.quote === undefined ? old.quote : req.body.quote,
      anchor: anchorInput,
    }, content, book.chapters[old.chapter].text);
    const updated = await getPool().query(`UPDATE reader_book_notes SET quote = $4, annotation_kind = $5,
        body = $6, anchor = $7::jsonb, revision = revision + 1
      WHERE id = $1 AND book_id = $2 AND revision = $3
      RETURNING id, chapter, progress, quote, annotation_kind AS kind, body, anchor, revision, created_at`,
    [old.id, book.id, old.revision, normalized.quote, normalized.kind, normalized.body,
      normalized.anchor ? JSON.stringify(normalized.anchor) : null]);
    if (!updated.rows.length) throw failure(409, 'Book annotation changed on another device. Reload before saving.');
    res.json(safeNote(updated.rows[0], book.chapters));
  }));

  router.delete('/books/:id/notes/:noteId', handle(async (req, res) => {
    if (!uuid.test(req.params.id) || !uuid.test(req.params.noteId)) throw failure(400, 'Invalid book annotation update.');
    const user = await getUser(req.session);
    const book = await ownedBook(getPool(), req.params.id, user.id);
    if (!book) throw failure(404, 'Book not found.');
    const current = await getPool().query('SELECT revision FROM reader_book_notes WHERE id = $1 AND book_id = $2',
      [req.params.noteId, req.params.id]);
    if (!current.rows.length) throw failure(404, 'Book annotation not found.');
    const revision = req.body?.revision;
    if (!Number.isInteger(revision) || revision < 0) throw failure(400, 'Invalid book annotation update.');
    const deleted = await getPool().query(`DELETE FROM reader_book_notes n USING reader_books b
      WHERE n.id = $1 AND n.book_id = $2 AND b.id = n.book_id AND b.user_id = $3 AND n.revision = $4
      RETURNING n.id`, [req.params.noteId, req.params.id, user.id, revision]);
    if (!deleted.rows.length) {
      throw failure(409, 'Book annotation changed on another device. Reload before deleting.');
    }
    res.json({ id: deleted.rows[0].id });
  }));

  router.delete('/books/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid book.');
    const user = await getUser(req.session);
    const result = await getPool().query('DELETE FROM reader_books WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Book not found.');
    res.json({ id: result.rows[0].id });
  }));

  return router;
}

module.exports = { bookContent, createReaderLibraryRouter, validAnchor, wholeProgress };
