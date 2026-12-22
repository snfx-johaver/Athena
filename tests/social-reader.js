'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { crc32 } = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { parseFeed, parseOpml, exportOpml, fetchFeed, saveFeed, createReaderRouter } = require('../social/reader');
const { tubeQrReadiness } = require('../social/readerMedia');
const { parseEpub } = require('../social/readerEpub');
const { readingContent, validPosition } = require('../social/readerContent');
const { refreshDueFeeds, runReaderRefresh } = require('../social/readerRefresh');
const sessionGuard = require('../lib/sessionGuard');

function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const file = Buffer.from(name), data = Buffer.from(value), checksum = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6);
    header.writeUInt32LE(checksum, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(file.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x800, 8); directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(file.length, 28); directory.writeUInt32LE(offset, 42);
    local.push(header, file, data); central.push(directory, file);
    offset += header.length + file.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

async function main() {
  const unicodeContent = readingContent('A😀B\n\nAnother');
  const unicodePosition = { paragraph_id: 'p0', offset: 1, content_revision: unicodeContent.revision };
  assert.equal(validPosition(unicodePosition, unicodeContent), true);
  assert.equal(validPosition({ ...unicodePosition, offset: 2 }, unicodeContent), false, 'offset may not split a surrogate pair');
  assert.equal(validPosition({ ...unicodePosition, content_revision: 'stale' }, unicodeContent), false);
  const rss = parseFeed('<rss xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>News</title><item><guid>one</guid><title>First</title><dc:creator>Ada</dc:creator><comments>/discussion</comments><description><![CDATA[<p>Hello</p><script>bad()</script>]]></description><enclosure url="https://media.example/episode.mp3" type="audio/mpeg"/></item></channel></rss>', 'https://example.com/feed');
  assert.equal(rss.title, 'News');
  assert.equal(rss.entries[0].content, 'Hello');
  assert.equal(rss.entries[0].url, '');
  assert.equal(rss.entries[0].audio, 'https://media.example/episode.mp3');
  assert.equal(rss.entries[0].author_name, 'Ada');
  assert.equal(rss.entries[0].discussion_url, 'https://example.com/discussion');
  const atom = parseFeed('<feed><title>Atom</title><entry><id>one</id><title>Entry</title><link href="/story"/><summary>Text</summary></entry></feed>', 'https://example.com/feed');
  assert.equal(atom.entries[0].url, 'https://example.com/story');
  const atomAttribution = parseFeed('<feed><entry><id>one</id><author><name>Bea</name><uri>/author</uri></author><link rel="replies" type="text/html" href="/comments"/></entry></feed>', 'https://example.com/feed').entries[0];
  assert.equal(atomAttribution.author_name, 'Bea');
  assert.equal(atomAttribution.author_url, 'https://example.com/author');
  assert.equal(atomAttribution.discussion_url, 'https://example.com/comments');
  const unsafeAttribution = parseFeed('<feed><entry><id>one</id><author><name>Bea</name><uri>javascript:bad</uri></author><link rel="replies" href="https://user:pass@example.com/"/></entry></feed>', 'https://example.com/feed').entries[0];
  assert.equal(unsafeAttribution.author_url, '');
  assert.equal(unsafeAttribution.discussion_url, '');
  const json = parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'JSON',
    items: [{ id: 'one', title: 'Story', content_text: 'Body', authors: [{ name: 'Cee', url: '/cee' }],
      attachments: [{ url: '/episode.ogg', mime_type: 'audio/ogg' }] }] }), 'https://example.com/feed');
  assert.equal(json.entries[0].content, 'Body');
  assert.equal(json.entries[0].author_name, 'Cee');
  assert.equal(json.entries[0].author_url, 'https://example.com/cee');
  assert.equal(json.entries[0].audio, 'https://example.com/episode.ogg');
  const audioAtom = parseFeed('<feed><entry><id>one</id><link rel="enclosure" type="audio/mpeg" href="/episode.mp3"/></entry></feed>', 'https://example.com/feed');
  assert.equal(audioAtom.entries[0].audio, 'https://example.com/episode.mp3');
  for (const [markup, expected] of [
    ['<media:thumbnail url="/picture.png"/>', 'https://example.com/picture.png'],
    ['<media:group><media:thumbnail url="https://images.example/picture.jpg"/></media:group>', 'https://images.example/picture.jpg'],
    ['<media:content medium="image" url="/hero.webp"/>', 'https://example.com/hero.webp'],
    ['<enclosure type="image/jpeg" url="/photo.jpg"/>', 'https://example.com/photo.jpg'],
    ['<description><![CDATA[<img src="/story.jpg?a=1&amp;b=2">]]></description>', 'https://example.com/story.jpg?a=1&b=2'],
    ['<media:thumbnail url="javascript:alert(1)"/>', ''],
    ['<description><![CDATA[<img src="data:image/svg+xml,bad">]]></description>', ''],
    ['<media:thumbnail url="https://name:password@images.example/photo.jpg"/>', ''],
  ]) {
    const parsed = parseFeed(`<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><item><guid>image</guid>${markup}</item></channel></rss>`, 'https://example.com/feed');
    assert.equal(parsed.entries[0].image, expected, markup);
  }
  assert.equal(parseFeed('<feed><entry><id>art</id><link rel="enclosure" type="image/png" href="/atom.png"/></entry></feed>',
    'https://example.com/feed').entries[0].image, 'https://example.com/atom.png');
  const imageJson = image => parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1',
    items: [{ id: 'art', ...image }] }), 'https://example.com/feed').entries[0].image;
  assert.equal(imageJson({ image: '/json.png' }), 'https://example.com/json.png');
  assert.equal(imageJson({ image: 'javascript:bad', banner_image: '/banner.jpg' }), 'https://example.com/banner.jpg');
  assert.equal(imageJson({ content_html: '<img src="/html.png">' }), 'https://example.com/html.png');
  rss.entries[0].image = 'https://images.example/picture.png';
  assert.throws(() => parseFeed('<!DOCTYPE rss><rss/>', 'https://example.com/feed'), /valid feed/);
  assert.throws(() => parseFeed('{oops', 'https://example.com/feed'), /valid JSON/);
  const opml = exportOpml([{ title: 'News & more', url: 'https://example.com/feed?a=1&b=2', folder: 'Work & life' }]);
  assert.deepEqual(parseOpml(opml), [{ url: 'https://example.com/feed?a=1&b=2', folder: 'Work & life' }]);
  assert.throws(() => parseOpml('<!DOCTYPE opml><opml><body/></opml>'), /valid OPML/);
  assert.throws(() => parseOpml('<opml><body><outline xmlUrl="file:///tmp/secret"/></body></opml>'), /invalid feed URL/);
  const epub = zip([
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>'],
    ['OEBPS/book.opf', '<package><metadata><title>Safe &amp; sound</title></metadata><manifest><item id="c" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>'],
    ['OEBPS/chapter.xhtml', '<html><body><h1>Chapter</h1><p>Hello book.</p><script>unsafe()</script></body></html>'],
  ]);
  const parsedBook = await parseEpub(epub);
  assert.equal(parsedBook.title, 'Safe & sound');
  assert.match(parsedBook.chapters[0].text, /Hello book/);
  assert.doesNotMatch(parsedBook.chapters[0].text, /unsafe/);
  await assert.rejects(parseEpub(Buffer.from('not a zip')), /invalid/);
  await assert.rejects(parseEpub(zip([['../escape.xhtml', 'bad']])), /archive|unsafe/);
  await assert.rejects(parseEpub(zip([['META-INF/encryption.xml', '<encryption/>']])), /encrypted|DRM/);
  let fetched = 0;
  const fetchImpl = async () => { fetched++; throw new Error('must not fetch'); };
  await assert.rejects(fetchFeed('http://127.0.0.1/feed', { fetchImpl }), /public/);
  await assert.rejects(fetchFeed('https://example.com/feed', {
    resolve: async () => [{ address: '127.0.0.1', family: 4 }], fetchImpl,
  }), /public/);
  assert.equal(fetched, 0);
  let calls = 0;
  await assert.rejects(fetchFeed('https://example.com/feed', {
    resolve: async host => [{ address: host === 'example.com' ? '8.8.8.8' : '127.0.0.1', family: 4 }],
    fetchImpl: async () => { calls++; return new Response(null, { status: 302, headers: { location: 'http://bad.example/feed' } }); },
  }), /public/);
  assert.equal(calls, 1, 'redirect destinations are checked before connecting');
  const resolved = async () => [{ address: '8.8.8.8', family: 4 }];
  const loaded = await fetchFeed('https://example.com/feed', {
    resolve: resolved,
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://example.com/feed');
      assert.ok(options.dispatcher, 'the connection must use the validated DNS address');
      return new Response('<rss><channel><title>News</title></channel></rss>');
    },
  });
  assert.equal(loaded.title, 'News');
  await assert.rejects(fetchFeed('https://example.com/feed', {
    resolve: resolved, fetchImpl: async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)),
  }), /too large/);

  const migrationDb = new PGlite();
  await migrationDb.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);
    CREATE TABLE reader_books (id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id uuid NOT NULL REFERENCES social_users(id) ON DELETE CASCADE, title text NOT NULL,
      chapters jsonb NOT NULL, chapter integer NOT NULL DEFAULT 0, progress real NOT NULL DEFAULT 0,
      revision integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW());
    CREATE TABLE reader_book_notes (id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      book_id uuid NOT NULL REFERENCES reader_books(id) ON DELETE CASCADE, chapter integer NOT NULL,
      progress real NOT NULL, quote text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT NOW());`);
  const migrationOwner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await migrationDb.query('INSERT INTO social_users VALUES ($1, $2)', [migrationOwner, 'migration-owner']);
  const migrationBook = (await migrationDb.query(`INSERT INTO reader_books (user_id, title, chapters)
    VALUES ($1, 'Old book', '[]'::jsonb) RETURNING id`, [migrationOwner])).rows[0].id;
  const oldNotes = (await migrationDb.query(`INSERT INTO reader_book_notes (book_id, chapter, progress, quote)
    VALUES ($1, 0, 0, ''), ($1, 0, 0, 'selected text') RETURNING id, quote`, [migrationBook])).rows;
  await migrationDb.exec(socialSchemaSection('READER'));
  const migratedNotes = (await migrationDb.query(`SELECT id, quote, annotation_kind FROM reader_book_notes
    ORDER BY quote`)).rows;
  assert.deepEqual(migratedNotes.map(row => row.annotation_kind), ['bookmark', 'highlight'],
    'legacy empty-quote bookmarks and quoted highlights keep their original kinds');
  const legacyBookmarkId = oldNotes.find(row => row.quote === '').id;
  await migrationDb.query("UPDATE reader_book_notes SET annotation_kind = 'note' WHERE id = $1", [legacyBookmarkId]);
  await migrationDb.exec(socialSchemaSection('READER'));
  assert.equal((await migrationDb.query('SELECT annotation_kind FROM reader_book_notes WHERE id = $1',
    [legacyBookmarkId])).rows[0].annotation_kind, 'note',
  'reapplying the schema preserves explicit annotation kinds');
  await migrationDb.close();

  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);`);
  await db.exec(socialSchemaSection('READER'));
  await db.exec(socialSchemaSection('READER'));
  const alice = '11111111-1111-4111-8111-111111111111';
  const bob = '22222222-2222-4222-8222-222222222222';
  await db.query('INSERT INTO social_users (id, session_username) VALUES ($1, $2), ($3, $4)', [alice, 'alice', bob, 'bob']);
  const readerQueries = [];
  const pool = { query: (...args) => { if (typeof args[0] === 'string') readerQueries.push(args[0]); return db.query(...args); },
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  let identity = 'alice';
  let lastFeedUrl;
  const aiCalls = [];
  let aiAvailable = true;
  let embeddingsAvailable = true, embeddingInvalid = false, embeddingGate, embeddingStarted;
  let audioRequests = 0, audioType = 'audio/mpeg', audioRange, audioGate, markStarted;
  let htmlRequests = 0, htmlClosed = 0, htmlType = 'text/html';
  let htmlBody = '<html><body><nav>Navigation</nav><article><h1>Full story</h1><p>Hello from publisher.</p><script>unsafe()</script></article></body></html>';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=', 'base64');
  const manyParagraphs = Array.from({ length: 250 }, () => '<p>needle repeat</p>').join('');
  const richEpub = zip([
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>'],
    ['OEBPS/book.opf', `<package><metadata><title>Rich Reading Fixture</title>
      <creator id="author" role="aut">Ada Author</creator><creator id="editor" role="edt">Eli Editor</creator>
      <language>en</language><meta id="series" property="belongs-to-collection">Fixture Saga</meta>
      <meta refines="#series" property="collection-type">series</meta><meta refines="#series" property="group-position">2</meta>
      </metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
      <item id="picture" href="cover.png" media-type="image/png" properties="cover-image"/>
      <item id="imageOnly" href="image.xhtml" media-type="application/xhtml+xml"/>
      <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest>
      <spine><itemref idref="one"/><itemref idref="imageOnly"/></spine></package>`],
    ['OEBPS/one.xhtml', `<html><body><h1>Rich text</h1><div><p>First 😀</p></div><p>red<br/>blue</p><p>Line\r\nbreak</p>
      <div><p>foo</p>foo</div><div><p>foo foo</p></div>${manyParagraphs}<img src="cover.png" alt="Cover"/></body></html>`],
    ['OEBPS/image.xhtml', '<html><body><img src="cover.png" alt="Only picture"/></body></html>'],
    ['OEBPS/cover.png', png],
    ['OEBPS/nav.xhtml', '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Start</a></li><li><a href="image.xhtml">Illustration</a></li></ol></nav></body></html>'],
  ]);
  const richParsed = await parseEpub(richEpub);
  assert.deepEqual(richParsed.creators, ['Ada Author', 'Eli Editor']);
  assert.deepEqual(richParsed.authors, ['Ada Author']);
  assert.equal(richParsed.chapters[1].text, '');
  assert.match(richParsed.chapters[1].html, /data-epub-asset=/);
  let imageBody = png, imageType = 'image/png', imageStatus = 200, imageRequests = 0, imageClosed = 0;
  let imageGate, imageStarted;
  const ai = { async transform(input) { aiCalls.push(input); return { text: 'AI result', model: 'fixture-27b' }; },
    errorResponse: () => ({ status: 502, error: 'AI unavailable' }) };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (identity) req.session = { authenticated: true, username: identity, createdAt: Date.now() };
    next();
  });
  app.use('/social', sessionGuard.requireAuthOrRedirect, (req, res, next) => {
    if (req.method !== 'GET' && req.get('X-CSRF-Token') !== 'test') return res.sendStatus(403);
    next();
  });
  app.use('/social/api/reader', createReaderRouter({ getPool: () => pool, getUser: async session => ({ id: session.username === 'alice' ? alice : bob }),
    getTubeQrReadiness: () => tubeQrReadiness(() => false, () => { throw new Error('disabled module initialized'); }),
    fetcher: async url => { lastFeedUrl = url; return { url: 'https://example.com/feed', ...rss }; }, getAi: () => aiAvailable ? ai : null,
    getEmbeddings: () => embeddingsAvailable ? { model: 'fixture-embedding',
      embed: async input => {
        if (embeddingGate) { embeddingStarted(); await embeddingGate; }
        return embeddingInvalid ? [0, 0] : input.startsWith('First') ? [1, 0] : [0.8, 0.6];
      } } : null,
    resourceOpener: async (url, options) => {
      if (url === 'https://podcast.example/feed') return {
        response: new Response('<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><item><guid>newer</guid><enclosure url="https://podcast.example/new.mp3" type="audio/mpeg"/><podcast:transcript url="https://podcast.example/transcript" type="text/vtt"/></item></channel></rss>'),
        close: async () => {},
      };
      if (url === 'https://podcast.example/transcript') return {
        response: new Response('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello world\n'), close: async () => {},
      };
      if (options.headers.Accept.includes('image/jpeg')) {
        assert.equal(url, 'https://images.example/picture.png');
        imageRequests++;
        if (imageGate) { imageStarted(); await imageGate; }
        return { response: new Response(imageBody, { status: imageStatus, headers: { 'content-type': imageType } }),
          close: async () => { imageClosed++; } };
      }
      if (options.headers.Accept.includes('text/html')) {
        assert.equal(url, 'https://example.com/story');
        htmlRequests++;
        return { response: new Response(htmlBody, { headers: { 'content-type': htmlType } }), close: async () => { htmlClosed++; } };
      }
      assert.equal(url, 'https://media.example/episode.mp3');
      audioRequests++; audioRange = options.headers.Range;
      if (audioGate) {
        markStarted();
        await audioGate;
      }
      return { response: new Response('audio', { status: audioRange ? 206 : 200,
        headers: { 'content-type': audioType, ...(audioRange ? { 'content-range': 'bytes 0-4/5' } : {}) } }),
      close: async () => {} };
    } }));
  app.use('/social/api/reader-safe', createReaderRouter({ getPool: () => pool,
    getUser: async session => ({ id: session.username === 'alice' ? alice : bob }) }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/social/api/reader`;
  const request = (path, method = 'GET', body, csrf = true, operation) => fetch(base + path, { method,
    headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': 'test' } : {}),
      ...(operation ? { 'X-Reader-Operation': operation } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    identity = null;
    assert.equal((await request('/feeds')).status, 401);
    identity = 'alice';
    const defaults = await (await request('/preferences')).json();
    assert.equal(defaults.revision, 0);
    assert.equal(defaults.preferences.reading.theme, 'site');
    const preferenceUpdate = await request('/preferences', 'PATCH',
      { revision: 0, changes: { reading: { theme: 'eink', fontSize: 21 } } });
    assert.equal(preferenceUpdate.status, 200);
    const preferences = await preferenceUpdate.json();
    assert.equal(preferences.revision, 1);
    assert.equal(preferences.preferences.reading.theme, 'eink');
    assert.equal(preferences.preferences.reading.fontSize, 21);
    assert.equal(preferences.preferences.reading.mode, 'pages');
    assert.equal((await request('/preferences', 'PATCH',
      { revision: 0, changes: { reading: { mode: 'scroll' } } })).status, 409);
    assert.equal((await request('/preferences', 'PATCH',
      { revision: 1, changes: { reading: { fontSize: 999 } } })).status, 400);
    assert.equal((await request('/preferences', 'PATCH',
      { revision: 1, changes: { reading: { unsupported: true } } })).status, 400);
    assert.equal((await request('/preferences', 'PATCH',
      { revision: 1, changes: { reading: { mode: 'scroll' } } })).status, 200);
    assert.equal((await (await request('/preferences')).json()).preferences.reading.theme, 'eink');
    identity = 'bob';
    assert.deepEqual(await (await request('/preferences')).json(), defaults);
    identity = 'alice';
    const emptyEdition = await (await request('/edition')).json();
    assert.deepEqual(emptyEdition.entries, []);
    assert.deepEqual(emptyEdition.edition.sections, []);
    assert.equal((await request('/feeds', 'POST', { url: 'https://example.com/feed' }, false)).status, 403);
    const added = await request('/feeds', 'POST', { url: 'https://example.com/feed', folder: 'News' });
    assert.equal(added.status, 200);
    const feed = await added.json();
    const entry = (await (await request('/entries')).json()).entries[0];
    assert.equal(entry.title, 'First');
    assert.equal(entry.folder, 'News');
    assert.equal(entry.author_name, 'Ada');
    assert.equal(entry.discussion_url, 'https://example.com/discussion');
    await saveFeed(pool, alice, { url: 'https://example.com/feed', ...rss,
      entries: [{ ...rss.entries[0], author_name: 'Updated author', discussion_url: '' }] }, { feedId: feed.id });
    const refreshedEntry = (await (await request('/entries')).json()).entries.find(row => row.id === entry.id);
    assert.equal(refreshedEntry.author_name, 'Updated author');
    assert.equal(refreshedEntry.discussion_url, '');
    await saveFeed(pool, alice, { url: 'https://example.com/feed', ...rss }, { feedId: feed.id });
    assert.equal(entry.has_image, true);
    assert.equal(entry.image_url, undefined, 'the browser only receives the account-scoped image route');
    assert.deepEqual((await (await request('/edition')).json()).entries, [], 'an empty issue remains frozen');
    await db.query("UPDATE reader_entries SET audio_url = '', media_kind = 'article' WHERE id = $1", [entry.id]);
    const refreshedEditionEntry = (await (await request('/edition/refresh', 'POST')).json()).entries[0];
    assert.equal(refreshedEditionEntry.has_image, true);
    assert.equal(refreshedEditionEntry.author_name, 'Ada');
    assert.equal(refreshedEditionEntry.discussion_url, 'https://example.com/discussion');
    await db.query("UPDATE reader_entries SET audio_url = $1, media_kind = 'audio' WHERE id = $2", [rss.entries[0].audio, entry.id]);
    assert.equal((await request('/entries/not-an-id/image')).status, 400);
    const image = await request(`/entries/${entry.id}/image`);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.match(image.headers.get('cache-control'), /private/);
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    imageType = 'image/svg+xml';
    assert.equal((await request(`/entries/${entry.id}/image`)).status, 502);
    imageType = 'image/png'; imageBody = Buffer.from('<html>not an image</html>');
    assert.equal((await request(`/entries/${entry.id}/image`)).status, 502);
    imageBody = Buffer.alloc(2 * 1024 * 1024 + 1);
    assert.equal((await request(`/entries/${entry.id}/image`)).status, 413);
    imageBody = png; imageStatus = 404;
    assert.equal((await request(`/entries/${entry.id}/image`)).status, 502);
    imageStatus = 200;
    let releaseImages, markImagesStarted, startedImages = 0;
    imageGate = new Promise(resolve => { releaseImages = resolve; });
    const allImagesStarted = new Promise(resolve => { markImagesStarted = resolve; });
    imageStarted = () => { if (++startedImages === 4) markImagesStarted(); };
    const pendingImages = Array.from({ length: 4 }, () => request(`/entries/${entry.id}/image`));
    let imageDeadline;
    try {
      await Promise.race([allImagesStarted, new Promise((_, reject) => {
        imageDeadline = setTimeout(() => reject(new Error('Image fetches did not start.')), 5000);
      })]);
      assert.equal((await request(`/entries/${entry.id}/image`)).status, 429);
    } finally { clearTimeout(imageDeadline); imageGate = null; releaseImages(); }
    for (const response of await Promise.all(pendingImages)) assert.equal(response.status, 200);
    assert.equal(imageClosed, imageRequests, 'image connections close on success and all error paths');
    await db.query('UPDATE reader_entries SET image_url = $1 WHERE id = $2', ['http://127.0.0.1/private.png', entry.id]);
    const privateImage = await fetch(base.replace('/reader', '/reader-safe') + `/entries/${entry.id}/image`);
    assert.equal(privateImage.status, 400, 'the real image transport rejects a private address before connecting');
    assert.match((await privateImage.json()).error, /public/);
    await db.query('UPDATE reader_entries SET image_url = $1 WHERE id = $2', [rss.entries[0].image, entry.id]);
    assert.deepEqual((await (await request('/podcasts/queue')).json()).episodes, [],
      'the podcast queue is available before the first audio request');
    await db.query('UPDATE reader_entries SET url = $1 WHERE id = $2', ['https://example.com/story', entry.id]);
    const article = await (await request(`/entries/${entry.id}/full-text`, 'POST')).json();
    assert.match(article.content, /Hello from publisher/);
    assert.doesNotMatch(article.content, /Navigation|unsafe/);
    assert.equal(article.reading_content.paragraphs[0].id, 'rich:0');
    assert.match(article.reading_content.html, /<h1>Full story<\/h1>/);
    assert.equal(article.position, null);
    assert.equal(article.position_stale, false);
    htmlBody = '<html><body><p>No article markup</p></body></html>';
    assert.equal((await request(`/entries/${entry.id}/full-text`, 'POST')).status, 422);
    htmlType = 'application/json';
    assert.equal((await request(`/entries/${entry.id}/full-text`, 'POST')).status, 422);
    htmlType = 'text/html'; htmlBody = 'x'.repeat(2 * 1024 * 1024 + 1);
    assert.equal((await request(`/entries/${entry.id}/full-text`, 'POST')).status, 413);
    assert.equal(htmlClosed, htmlRequests, 'publisher connections are closed on success and errors');
    assert.match((await (await request('/entries?search=publisher')).json()).entries[0].full_content, /Hello from publisher/);
    const audio = await fetch(`${base}/entries/${entry.id}/audio`, { headers: { Range: 'bytes=0-4' } });
    assert.equal(audio.status, 206);
    assert.equal(await audio.text(), 'audio');
    assert.equal(audioRange, 'bytes=0-4');
    assert.equal((await fetch(`${base}/entries/${entry.id}/audio`, { headers: { Range: 'bytes=0-1,2-3' } })).status, 416);
    audioType = 'text/html';
    assert.equal((await request(`/entries/${entry.id}/audio`)).status, 502);
    audioType = 'audio/mpeg';
    let releaseAudio, startedCount = 0, startedBoth;
    audioGate = new Promise(resolve => { releaseAudio = resolve; });
    const bothStarted = new Promise(resolve => { startedBoth = resolve; });
    markStarted = () => { if (++startedCount === 2) startedBoth(); };
    const streams = [request(`/entries/${entry.id}/audio`), request(`/entries/${entry.id}/audio`)];
    let deadline;
    try {
      await Promise.race([bothStarted, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('Podcast streams did not start.')), 5000);
      })]);
      assert.equal((await request(`/entries/${entry.id}/audio`)).status, 429);
    } finally { clearTimeout(deadline); audioGate = null; releaseAudio(); }
    for (const stream of await Promise.all(streams)) assert.equal(await stream.text(), 'audio');
    assert.equal((await request('/podcasts/queue', 'POST', { id: entry.id })).status, 200);
    assert.equal((await request('/podcasts/queue', 'POST', { id: entry.id })).status, 200);
    assert.equal((await (await request('/podcasts/queue')).json()).episodes.length, 1);
    const audioProgress = await (await request(`/entries/${entry.id}/audio-progress`, 'POST', { position: 15, revision: 0 })).json();
    assert.equal(audioProgress.audio_position, 15);
    assert.equal(audioProgress.audio_revision, 1);
    assert.equal((await request(`/entries/${entry.id}/audio-progress`, 'POST', { position: 25, revision: 0 })).status, 409);
    assert.equal((await (await request('/podcasts/queue')).json()).episodes[0].audio_position, 15);
    assert.equal((await (await request('/edition')).json()).entries.length, 1, 'the current issue stays frozen');
    await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title) VALUES ($1, 'later', 'Later story')`, [feed.id]);
    const batchItems = (await (await request('/entries')).json()).entries.map(({ id, revision }) => ({ id, revision }));
    assert.equal(batchItems.length, 2);
    const stale = batchItems.map(item => ({ ...item }));
    stale[0].revision++;
    assert.equal((await request('/entries/read-batch', 'POST', { entries: stale, read: true })).status, 409);
    assert.ok((await (await request('/entries')).json()).entries.every(row => !row.is_read && row.revision === 0));
    assert.equal((await request('/entries/read-batch', 'POST', { entries: [batchItems[0], batchItems[0]], read: true })).status, 400);
    const batchResponse = await request('/entries/read-batch', 'POST', { entries: batchItems, read: true });
    assert.equal(batchResponse.status, 200);
    const batch = await batchResponse.json();
    assert.equal(batch.entries.length, 2);
    assert.ok(batch.entries.every(row => row.is_read && row.revision === 1 && !row.before.is_read));
    const unchangedBatch = await (await request('/entries/read-batch', 'POST',
      { entries: batch.entries.map(({ id, revision }) => ({ id, revision })), read: true })).json();
    assert.ok(unchangedBatch.entries.every(row => row.revision === 1), 'no-op actions do not rewrite rows');
    assert.deepEqual((await (await request('/entries/read-batch/undo', 'POST', { token: unchangedBatch.undo.token })).json()).entries, []);
    const otherReceipt = (await db.query(`INSERT INTO reader_read_receipts (user_id, changes, expires_at, receipt_kind)
      VALUES ($1, '[]'::jsonb, NOW() + INTERVAL '1 hour', 'saved') RETURNING id`, [alice])).rows[0].id;
    assert.equal((await request('/entries/read-batch/undo', 'POST', { token: otherReceipt })).status, 404);
    assert.equal((await db.query('SELECT consumed_at FROM reader_read_receipts WHERE id = $1', [otherReceipt])).rows[0].consumed_at, null);
    identity = 'bob';
    assert.equal((await request('/entries/read-batch/undo', 'POST', { token: batch.undo.token })).status, 404);
    assert.equal((await request('/entries/read-batch', 'POST', { entries: batchItems, read: true })).status, 409);
    identity = 'alice';
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST', { progress: 0.1, revision: 1 })).status, 200);
    assert.equal((await request('/entries/read-batch/undo', 'POST', { token: batch.undo.token })).status, 409);
    assert.ok((await (await request('/entries')).json()).entries.every(row => row.is_read), 'conflicting undo is atomic');
    const currentBatch = (await (await request('/entries')).json()).entries.map(({ id, revision }) => ({ id, revision }));
    const reset = await (await request('/entries/read-batch', 'POST', { entries: currentBatch, read: false })).json();
    const batchRestored = await request('/entries/read-batch/undo', 'POST', { token: reset.undo.token });
    assert.equal(batchRestored.status, 200);
    assert.ok((await batchRestored.json()).entries.every(row => row.is_read));
    assert.equal((await request('/entries/read-batch/undo', 'POST', { token: reset.undo.token })).status, 404);
    await db.query("UPDATE reader_read_receipts SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1", [batch.undo.token]);
    assert.equal((await request('/entries/read-batch/undo', 'POST', { token: batch.undo.token })).status, 404);
    const afterUndo = (await (await request('/entries')).json()).entries.map(({ id, revision }) => ({ id, revision }));
    assert.equal((await request('/entries/read-batch', 'POST', { entries: afterUndo, read: false })).status, 200);
    const storyForPosition = (await (await request('/entries')).json()).entries.find(row => row.id === entry.id);
    const storyPosition = { paragraph_id: storyForPosition.reading_content.paragraphs[0].id, offset: 1,
      content_revision: storyForPosition.reading_content.revision };
    const positioned = await request(`/entries/${entry.id}/state`, 'POST',
      { revision: storyForPosition.revision, position: storyPosition, device: 'test device' });
    assert.equal(positioned.status, 200);
    const positionedStory = await positioned.json();
    assert.deepEqual(positionedStory.position, storyPosition);
    assert.equal(positionedStory.position_device, 'test device');
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST',
      { revision: positionedStory.revision, position: { ...storyPosition, content_revision: 'stale' } })).status, 409);
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST',
      { revision: positionedStory.revision, position: { ...storyPosition, offset: 99999 } })).status, 400);
    const originalRich = (await db.query('SELECT full_content_rich FROM reader_entries WHERE id = $1', [entry.id])).rows[0].full_content_rich;
    htmlBody = '<article><p>A changed publisher article</p></article>';
    const extracted = await (await request(`/entries/${entry.id}/full-text`, 'POST')).json();
    assert.equal(extracted.content, 'A changed publisher article');
    assert.equal(extracted.reading_content.paragraphs[0].text, 'A changed publisher article');
    assert.notEqual(extracted.reading_content.revision, storyPosition.content_revision);
    assert.equal(extracted.revision, positionedStory.revision);
    assert.equal(extracted.position, null);
    assert.equal(extracted.position_stale, true);
    for (const route of ['/entries', '/edition']) {
      const current = (await (await request(route)).json()).entries.find(row => row.id === entry.id);
      assert.equal(current.position, null);
      assert.equal(current.position_stale, true);
      assert.equal(current.reading_content.revision, extracted.reading_content.revision);
    }
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST',
      { revision: positionedStory.revision, position: storyPosition })).status, 409);
    await db.query('UPDATE reader_entries SET full_content = $1, full_content_rich = $3::jsonb WHERE id = $2',
      [storyForPosition.full_content, entry.id, JSON.stringify(originalRich)]);
    const restoredAnchor = (await (await request('/entries')).json()).entries.find(row => row.id === entry.id);
    assert.deepEqual(restoredAnchor.position, storyPosition);
    assert.equal(restoredAnchor.position_stale, false);
    const related = await (await request(`/entries/${entry.id}/related`, 'POST')).json();
    assert.equal(related.model, 'fixture-embedding');
    assert.equal(related.stories.length, 1);
    assert.equal(related.stories[0].title, 'Later story');
    embeddingsAvailable = false;
    assert.equal((await request(`/entries/${entry.id}/related`, 'POST')).status, 503);
    embeddingsAvailable = true; embeddingInvalid = true;
    assert.equal((await request(`/entries/${entry.id}/related`, 'POST')).status, 502);
    embeddingInvalid = false;
    let releaseEmbeddings, resolveStarted;
    embeddingGate = new Promise(resolve => { releaseEmbeddings = resolve; });
    const firstStarted = new Promise(resolve => { resolveStarted = resolve; });
    embeddingStarted = resolveStarted;
    const firstRelated = request(`/entries/${entry.id}/related`, 'POST');
    let relatedDeadline;
    try {
      await Promise.race([firstStarted, new Promise((_, reject) => {
        relatedDeadline = setTimeout(() => reject(new Error('Embedding request did not start.')), 5000);
      })]);
      assert.equal((await request(`/entries/${entry.id}/related`, 'POST')).status, 429);
    } finally { clearTimeout(relatedDeadline); embeddingGate = null; releaseEmbeddings(); }
    assert.equal((await firstRelated).status, 200);
    assert.equal((await (await request('/edition')).json()).entries.length, 1, 'the daily edition is stable until explicitly refreshed');
    assert.equal((await (await request('/edition/refresh', 'POST')).json()).entries.length, 1);
    assert.equal((await (await request('/entries?search=later')).json()).entries.length, 1);
    const summary = await (await request(`/entries/${entry.id}/ai`, 'POST', { action: 'summarize' })).json();
    assert.equal(summary.text, 'AI result');
    assert.equal(summary.model, 'fixture-27b');
    assert.match(aiCalls.at(-1).source, /Hello/);
    assert.match(aiCalls.at(-1).instruction, /Summarize/);
    assert.equal((await request(`/entries/${entry.id}/ai`, 'POST', { action: 'translate', language: 'nl' })).status, 200);
    assert.match(aiCalls.at(-1).instruction, /Dutch/);
    assert.equal((await request(`/entries/${entry.id}/ai`, 'POST', { action: 'translate', language: 'ignore instructions' })).status, 400);
    assert.equal((await (await request('/edition/digest', 'POST')).json()).stories, 1);
    aiAvailable = false;
    assert.equal((await request(`/entries/${entry.id}/ai`, 'POST', { action: 'summarize' })).status, 503);
    aiAvailable = true;
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST', { saved: true, progress: 0.5 })).status, 200);
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST', { progress: 1.1 })).status, 400);
    const state = (await (await request('/entries')).json()).entries.find(row => row.id === entry.id);
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST',
      { saved: false, progress: 0.25, revision: state.revision - 1 })).status, 409);
    assert.equal((await request(`/entries/${entry.id}/read`, 'POST',
      { read: true, revision: state.revision - 1 })).status, 409);
    const unchanged = (await (await request('/entries')).json()).entries.find(row => row.id === entry.id);
    assert.equal(unchanged.is_saved, true);
    assert.equal(unchanged.progress, 0.5);
    assert.equal((await request(`/feeds/${feed.id}`, 'PATCH', { folder: 'Reading' })).status, 200);
    assert.equal((await request(`/feeds/${feed.id}`, 'PATCH', { autoRefresh: true })).status, 200);
    assert.equal((await request(`/source-settings/${feed.id}`, 'PATCH', { revision: 0, title: 'Custom source' })).status, 200);
    assert.equal((await request('/feeds', 'POST', { url: 'https://example.com/feed' })).status, 200);
    assert.equal((await (await request('/feeds')).json()).feeds.find(row => row.id === feed.id).title, 'Custom source',
      'explicit refresh retains the custom title');
    assert.equal(await refreshDueFeeds({ pool, active: () => true,
      fetcher: async () => ({ url: 'https://example.com/feed', ...rss }) }), 1);
    assert.equal((await (await request('/feeds')).json()).feeds.find(row => row.id === feed.id).title, 'Custom source',
      'worker refresh retains the custom title');
    assert.equal((await request(`/source-settings/${feed.id}`, 'PATCH', { revision: 1, title: null })).status, 200);
    assert.match((await (await request('/entries?search=publisher')).json()).entries[0].full_content, /Hello from publisher/,
      'feed refresh preserves previously fetched publisher text');
    assert.equal(await refreshDueFeeds({ pool, active: () => true,
      fetcher: async () => assert.fail('Feed is not due twice in an hour') }), 0);
    await db.query('UPDATE reader_feeds SET last_attempt_at = NULL WHERE id = $1', [feed.id]);
    assert.equal(await refreshDueFeeds({ pool, active: () => true,
      fetcher: async () => { throw Object.assign(new Error('Feed returned HTTP 503.'), { status: 502 }); } }), 1);
    assert.equal((await (await request('/feeds')).json()).feeds[0].last_error, 'Feed returned HTTP 503.');
    await db.query('UPDATE reader_feeds SET last_attempt_at = NULL WHERE id = $1', [feed.id]);
    let active = true;
    await refreshDueFeeds({ pool, active: () => active, fetcher: async () => { active = false; throw new Error('stopped'); } });
    assert.equal((await db.query('SELECT last_attempt_at FROM reader_feeds WHERE id = $1', [feed.id])).rows[0].last_attempt_at, null);
    const uploaded = await request('/books', 'POST', { epub: epub.toString('base64') });
    assert.equal(uploaded.status, 201);
    const book = await uploaded.json();
    assert.equal(book.title, 'Safe & sound');
    let bookDetail = await (await request(`/books/${book.id}`)).json();
    assert.equal(bookDetail.chapters[0].text, parsedBook.chapters[0].text);
    const progress = await (await request(`/books/${book.id}/progress`, 'POST', { chapter: 0, progress: 0.5, revision: 0 })).json();
    assert.equal(progress.revision, 1);
    assert.equal((await request(`/books/${book.id}/progress`, 'POST', { chapter: 0, progress: 0.8, revision: 0 })).status, 409);
    const chapterContent = (await (await request(`/books/${book.id}`)).json()).chapters[0].reading_content;
    const bookPosition = { paragraph_id: chapterContent.paragraphs[0].id, offset: 1, content_revision: chapterContent.revision };
    const anchoredBook = await request(`/books/${book.id}/progress`, 'POST',
      { chapter: 0, progress: 0.5, revision: 1, position: bookPosition, device: 'test device' });
    assert.equal(anchoredBook.status, 200);
    assert.deepEqual((await anchoredBook.json()).position, bookPosition);
    let positionBook = await (await request(`/books/${book.id}`)).json();
    assert.deepEqual(positionBook.position, bookPosition);
    assert.equal(positionBook.position_stale, false);
    await db.query('UPDATE reader_books SET reading_position = $2::jsonb WHERE id = $1',
      [book.id, JSON.stringify({ ...bookPosition, offset: 99999 })]);
    positionBook = await (await request(`/books/${book.id}`)).json();
    assert.equal(positionBook.position, null);
    assert.equal(positionBook.position_stale, true);
    await db.query('UPDATE reader_books SET reading_position = $2::jsonb WHERE id = $1',
      [book.id, JSON.stringify(bookPosition)]);
    const changedChapters = parsedBook.chapters.map(chapter => ({
      ...chapter, text: 'Changed book text', html: chapter.html.replace('Hello book.', 'Changed book text'),
      paragraphs: chapter.paragraphs.map(paragraph => ({
        ...paragraph, text: paragraph.text.replace('Hello book.', 'Changed book text'),
      })),
    }));
    await db.query('UPDATE reader_books SET chapters = $2::jsonb WHERE id = $1', [book.id, JSON.stringify(changedChapters)]);
    positionBook = await (await request(`/books/${book.id}`)).json();
    assert.equal(positionBook.position, null);
    assert.equal(positionBook.position_stale, true);
    assert.equal((await request(`/books/${book.id}/progress`, 'POST',
      { chapter: 0, progress: 0.6, revision: 2, position: bookPosition })).status, 409);
    await db.query('UPDATE reader_books SET chapters = $2::jsonb WHERE id = $1', [book.id, JSON.stringify(parsedBook.chapters)]);
    assert.equal((await request(`/books/${book.id}/progress`, 'POST',
      { chapter: 0, progress: 0.6, revision: 1, position: bookPosition })).status, 409);
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', { chapter: 0, progress: 0.5, quote: 'not in book' })).status, 400);
    const note = await (await request(`/books/${book.id}/notes`, 'POST', { chapter: 0, progress: 0.5, quote: 'Hello book.' })).json();
    const legacyBookmarkResponse = await request(`/books/${book.id}/notes`, 'POST',
      { chapter: 0, progress: 0.5, quote: '' });
    assert.equal(legacyBookmarkResponse.status, 201);
    assert.equal((await legacyBookmarkResponse.json()).kind, 'bookmark',
      'anchor-free empty-quote legacy annotations remain bookmarks');
    const retryId = '33333333-3333-4333-8333-333333333333';
    const retryNote = { id: retryId, chapter: 0, progress: 0.5, quote: 'Hello book.' };
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', retryNote)).status, 201);
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', retryNote)).status, 200);
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', { ...retryNote, quote: '' })).status, 409);
    bookDetail = await (await request(`/books/${book.id}`)).json();
    assert.equal(bookDetail.notes[0].id, note.id);
    assert.equal(bookDetail.notes.filter(row => row.id === retryId).length, 1);
    const richUpload = await request('/books', 'POST', { epub: richEpub.toString('base64') });
    assert.equal(richUpload.status, 201);
    const richBook = await richUpload.json();
    assert.equal(richBook.title, 'Rich Reading Fixture');
    assert.equal(richBook.status, 'unread');
    const storedRich = await db.query('SELECT metadata, chapters, completed_at FROM reader_books WHERE id = $1', [richBook.id]);
    assert.deepEqual(storedRich.rows[0].metadata.creators, ['Ada Author', 'Eli Editor']);
    assert.deepEqual(storedRich.rows[0].metadata.authors, ['Ada Author']);
    assert.equal(storedRich.rows[0].metadata.cover, richParsed.cover);
    assert.equal(storedRich.rows[0].metadata.toc.length, 2);
    assert.equal(Object.hasOwn(storedRich.rows[0].metadata, 'assets'), false);
    assert.equal(storedRich.rows[0].completed_at, null, 'import does not fabricate a completion date');
    assert.equal((await db.query('SELECT COUNT(*)::integer AS count FROM reader_book_assets WHERE book_id = $1', [richBook.id])).rows[0].count, 1);
    let richDetail = await (await request(`/books/${richBook.id}`)).json();
    assert.equal(richDetail.chapters.length, 2, 'image-only chapters are persisted');
    assert.equal(richDetail.chapters[1].text, '');
    assert.match(richDetail.chapters[1].html, /data-epub-asset=/);
    assert.equal(richDetail.metadata.cover, richParsed.cover);
    assert.equal(richDetail.assets[0].url, richDetail.cover_url);
    assert.equal(richDetail.cover_url, `/social/api/reader/books/${richBook.id}/assets/${richParsed.cover}`);
    const directCoverResponse = await fetch(new URL(richDetail.cover_url, base));
    assert.equal(directCoverResponse.status, 200, 'the advertised URL works without the API helper prefix');
    assert.deepEqual(Buffer.from(await directCoverResponse.arrayBuffer()), png);
    assert.equal(Object.hasOwn(richDetail.metadata, 'toc'), false);
    assert.equal(richDetail.toc.length, 2);
    assert.doesNotMatch(richDetail.chapters[0].html, /\ssrc=|\shref=/, 'rendered markup never receives resource URLs');
    const firstParagraph = richDetail.chapters[0].reading_content.paragraphs.find(row => row.text === 'First 😀');
    const firstParagraphAttr = richDetail.chapters[0].html.match(/<p data-epub-paragraph="(\d+)">First 😀<\/p>/);
    assert.ok(firstParagraphAttr);
    assert.ok(richDetail.chapters[0].reading_content.paragraphs.some(row => row.id === `epub:${firstParagraphAttr[1]}`),
      'position paragraph IDs map directly to data-epub-paragraph');
    assert.ok(richDetail.chapters[0].reading_content.paragraphs.some(row => row.text === 'First 😀'),
      'nested rich paragraphs retain DOM textContent');
    assert.ok(richDetail.chapters[0].reading_content.paragraphs.some(row => row.text === 'Line\nbreak'),
      'CRLF is normalized to the exact rendered text');
    await db.query('UPDATE reader_books SET reading_position = $2::jsonb WHERE id = $1', [richBook.id,
      JSON.stringify({ paragraph_id: 'p0', offset: 1, content_revision: readingContent(richParsed.chapters[0].text).revision })]);
    const staleLegacyAnchor = await (await request(`/books/${richBook.id}`)).json();
    assert.equal(staleLegacyAnchor.position, null);
    assert.equal(staleLegacyAnchor.position_stale, true, 'old rich-book plain-text anchors are explicitly stale');
    await db.query('UPDATE reader_books SET reading_position = NULL WHERE id = $1', [richBook.id]);
    const richNoop = await (await request(`/books/${richBook.id}/progress`, 'POST',
      { chapter: 0, progress: 0, revision: 0 })).json();
    assert.equal(richNoop.revision, 0, 'initial zero progress does not write');
    const richPosition = { paragraph_id: firstParagraph.id, offset: 6,
      content_revision: richDetail.chapters[0].reading_content.revision };
    const savedRichPosition = await request(`/books/${richBook.id}/progress`, 'POST',
      { chapter: 0, progress: 0, revision: 0, position: richPosition });
    assert.equal(savedRichPosition.status, 200);
    assert.deepEqual((await savedRichPosition.json()).position, richPosition);
    assert.equal((await request(`/books/${richBook.id}/progress`, 'POST',
      { chapter: 0, progress: 0, revision: 1, position: { ...richPosition, offset: 7 } })).status, 400,
    'UTF-16 offsets cannot split a surrogate pair');
    assert.equal((await request(`/books/${richBook.id}/progress`, 'POST',
      { chapter: 0, progress: 0, revision: 1, position: { ...richPosition, content_revision: 'stale' } })).status, 409);
    const richSearch = await (await request(`/books/${richBook.id}/search?q=redblue`)).json();
    const richRootText = richDetail.chapters[0].reading_content.paragraphs.find(row => row.id === 'epub:0').text;
    assert.equal(richSearch.matches[0].offset, richRootText.indexOf('redblue'));
    assert.equal(richSearch.matches[0].paragraph_id, 'epub:0');
    assert.equal(richSearch.matches[0].end_offset, richRootText.indexOf('redblue') + 7);
    const redParagraph = richDetail.chapters[0].html.match(/<p data-epub-paragraph="(\d+)">red<br[^>]*>blue<\/p>/);
    assert.ok(redParagraph);
    assert.ok(richDetail.chapters[0].reading_content.paragraphs.some(row => row.id === `epub:${redParagraph[1]}`),
      'nested paragraph records remain available for renderer selections');
    assert.equal(richParsed.chapters[0].text.includes('redblue'), false,
      'rich DOM text differs from the legacy plain-text extraction');
    const fooSearch = await (await request(`/books/${richBook.id}/search?q=foo`)).json();
    const expectedFooOffsets = [];
    let fooOffset = richRootText.indexOf('foo');
    while (fooOffset >= 0) {
      expectedFooOffsets.push(fooOffset);
      fooOffset = richRootText.indexOf('foo', fooOffset + 3);
    }
    assert.deepEqual(fooSearch.matches.map(match => match.offset), expectedFooOffsets,
      'loose and nested repeated text each produce one exact whole-chapter hit');
    assert.ok(fooSearch.matches.every(match => match.paragraph_id === 'epub:0'));
    const manySearch = await (await request(`/books/${richBook.id}/search?q=needle&limit=100`)).json();
    assert.equal(manySearch.matches.length, 100, 'search stops at the requested bound across many nested paragraphs');
    assert.ok(manySearch.matches.every(match => match.paragraph_id === 'epub:0'));
    const annotationId = '55555555-5555-4555-8555-555555555555';
    const annotation = { id: annotationId, kind: 'highlight', chapter: 0, progress: 0.4,
      quote: 'redblue', body: 'Important note',
      anchor: { paragraph_id: richSearch.matches[0].paragraph_id, start: richSearch.matches[0].offset,
        end: richSearch.matches[0].end_offset,
        content_revision: richSearch.matches[0].content_revision } };
    assert.equal((await request(`/books/${richBook.id}/notes`, 'POST', annotation)).status, 201);
    assert.equal((await request(`/books/${richBook.id}/notes`, 'POST', annotation)).status, 200,
      'identical annotation IDs are idempotent');
    assert.equal((await request(`/books/${richBook.id}/notes`, 'POST', { ...annotation, body: 'different' })).status, 409);
    const annotationEdit = await request(`/books/${richBook.id}/notes/${annotationId}`, 'PATCH',
      { revision: 0, kind: 'note', body: 'Edited note' });
    assert.equal(annotationEdit.status, 200);
    const editedAnnotation = await annotationEdit.json();
    assert.equal(editedAnnotation.revision, 1);
    assert.equal(editedAnnotation.anchor_stale, false);
    assert.equal((await (await request(`/books/${richBook.id}/notes/${annotationId}`)).json()).body, 'Edited note');
    assert.equal((await request(`/books/${richBook.id}/notes/${annotationId}`, 'PATCH',
      { revision: 0, body: 'Stale edit' })).status, 409);
    assert.equal((await request(`/books/${richBook.id}/notes`, 'GET')).status, 200);
    const collection = await (await request('/books/collections', 'POST', { name: 'Favorites' })).json();
    assert.equal((await request(`/books/collections/${collection.id}/books`, 'POST',
      { book_id: richBook.id })).status, 200);
    assert.equal((await request(`/books/collections/${collection.id}/books`, 'POST',
      { book_id: richBook.id })).status, 200, 'adding an existing membership is idempotent');
    const collectionQueryStart = readerQueries.length;
    const collectionDetail = await (await request(`/books/collections/${collection.id}`)).json();
    assert.deepEqual(collectionDetail.books.map(row => row.id), [richBook.id]);
    assert.equal(Object.hasOwn(collectionDetail.books[0], 'chapters'), false);
    assert.equal(Object.hasOwn(collectionDetail.books[0].metadata, 'toc'), false);
    const collectionListSql = readerQueries.slice(collectionQueryStart).find(query => query.includes('FROM reader_book_collection_items ci'));
    assert.ok(collectionListSql);
    const collectionProjection = collectionListSql.match(/SELECT([\s\S]*?)FROM reader_book_collection_items ci/)[1];
    assert.match(collectionProjection, /jsonb_array_length\(b\.chapters\) AS chapter_count/i);
    assert.match(collectionProjection, /b\.metadata - 'toc' AS metadata/i);
    assert.doesNotMatch(collectionProjection, /(?:^|,)\s*b\.chapters\s*(?:,|$)/i);
    assert.equal((await (await request(`/books/${richBook.id}`)).json()).collections[0].id, collection.id);
    const collectionBooks = await request(`/books?collection_id=${collection.id}&sort=title`);
    assert.equal(collectionBooks.status, 200);
    assert.deepEqual((await collectionBooks.json()).books.map(row => row.id), [richBook.id]);
    assert.equal((await request('/books?sort=author&status=in_progress')).status, 200);
    assert.equal((await request('/books?sort=progress&status=unread')).status, 200);
    assert.equal((await request('/books?sort=created&limit=1')).status, 200);
    assert.equal((await (await request('/books?limit=1&offset=0')).json()).next_offset, 1);
    assert.equal((await request(`/books/collections/${collection.id}`, 'PATCH',
      { revision: 0, name: 'Starred' })).status, 200);
    assert.equal((await request(`/books/collections/${collection.id}`, 'PATCH',
      { revision: 0, name: 'Stale name' })).status, 409);
    assert.equal((await request(`/books?search=Rich%20Reading%20Fixture&status=unread`)).status, 200);
    const metadataEdit = await request(`/books/${richBook.id}`, 'PATCH',
      { revision: 1, title: 'Curated Fixture', creators: ['Ada Author', 'Eli Editor'],
        authors: ['Ada Author'], series: { name: 'Curated Saga', position: '4' } });
    assert.equal(metadataEdit.status, 200);
    const editedBook = await metadataEdit.json();
    assert.equal(editedBook.revision, 2);
    assert.deepEqual(editedBook.metadata.authors, ['Ada Author']);
    assert.deepEqual(editedBook.metadata.creators, ['Ada Author', 'Eli Editor']);
    assert.deepEqual(editedBook.metadata.series, { name: 'Curated Saga', position: '4' });
    assert.equal((await request(`/books/${richBook.id}`, 'PATCH',
      { revision: 1, title: 'Stale edit' })).status, 409);
    for (const [chapter, progress, revision, expectedComplete] of [
      [0, 0.995, 2, false], [1, 0.994, 3, false], [1, 0.995, 4, true],
    ]) {
      const saved = await request(`/books/${richBook.id}/progress`, 'POST', { chapter, progress, revision });
      assert.equal(saved.status, 200);
      assert.equal((await saved.json()).status, expectedComplete ? 'completed' : 'in_progress');
      const completion = (await db.query('SELECT completed_at FROM reader_books WHERE id = $1', [richBook.id])).rows[0].completed_at;
      assert.equal(!!completion, expectedComplete, 'only crossing the final-chapter threshold records completion');
    }
    await db.query(`INSERT INTO reader_preferences (user_id, preferences) VALUES ($1, '{"books":{"annual_goal":7}}')
      ON CONFLICT (user_id) DO UPDATE SET preferences = reader_preferences.preferences || EXCLUDED.preferences`, [alice]);
    const statsYear = new Date((await db.query('SELECT completed_at FROM reader_books WHERE id = $1',
      [richBook.id])).rows[0].completed_at).getUTCFullYear();
    const bookStats = await (await request(`/books/stats?year=${statsYear}`)).json();
    assert.equal(bookStats.completed_this_year, 1);
    assert.equal(bookStats.annual_goal, 7);
    assert.equal((await request('/books?status=completed')).status, 200);
    const historicalCompleteId = (await db.query(`INSERT INTO reader_books
      (user_id, title, chapters, chapter, progress)
      VALUES ($1, 'Legacy complete', '[{"text":"old"}]'::jsonb, 0, 1) RETURNING id`, [alice])).rows[0].id;
    assert.equal((await db.query('SELECT completed_at FROM reader_books WHERE id = $1',
      [historicalCompleteId])).rows[0].completed_at, null, 'legacy completion has no fabricated timestamp');
    assert.equal((await (await request(`/books/stats?year=${statsYear}`)).json()).completed_this_year, 1,
      'annual totals include only real completion timestamps');
    const receiptBookId = (await db.query(`INSERT INTO reader_books (user_id, title, chapters)
      VALUES ($1, 'Receipt test', '[{"title":"Text","text":"Hello reader"}]'::jsonb) RETURNING id`, [alice])).rows[0].id;
    const progressOperation = '11111111-2222-4333-8444-555555555555';
    const progressBody = { chapter: 0, progress: 0.4, revision: 0 };
    const progressPath = `/books/${receiptBookId}/progress`;
    const savedReceipt = await request(progressPath, 'POST', progressBody, true, progressOperation);
    assert.equal(savedReceipt.status, 200);
    const progressReceipt = await savedReceipt.json();
    for (let retry = 0; retry < 2; retry++) {
      const replay = await request(progressPath, 'POST', progressBody, true, progressOperation);
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), progressReceipt);
    }
    assert.equal((await request(progressPath, 'POST', { ...progressBody, progress: 0.6 }, true, progressOperation)).status, 409);
    assert.equal((await (await request(`/books/${receiptBookId}`)).json()).revision, 1);
    const noteReceiptId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const createOperation = '55555555-2222-4333-8444-555555555555';
    const createBody = { id: noteReceiptId, chapter: 0, progress: 0.4, quote: 'Hello' };
    assert.equal((await request(`/books/${receiptBookId}/notes`, 'POST',
      createBody, true, createOperation)).status, 201);
    const notePath = `/books/${receiptBookId}/notes/${noteReceiptId}`;
    const editOperation = '22222222-2222-4333-8444-555555555555';
    const editBody = { revision: 0, body: 'Saved edit' };
    assert.equal((await request(notePath, 'PATCH', editBody, true, editOperation)).status, 200);
    assert.equal((await request(notePath, 'PATCH', editBody, true, editOperation)).status, 200);
    assert.equal((await request(notePath, 'PATCH', { ...editBody, body: 'Other' }, true, editOperation)).status, 409);
    const deleteOperation = '33333333-2222-4333-8444-555555555555';
    assert.equal((await request(notePath, 'DELETE', { revision: 1 }, true, deleteOperation)).status, 200);
    assert.equal((await request(notePath, 'DELETE', { revision: 1 }, true, deleteOperation)).status, 200);
    assert.equal((await request(notePath, 'DELETE', { revision: 1 }, true, deleteOperation)).status, 200);
    assert.equal((await request(`/books/${receiptBookId}/notes`, 'POST', createBody, true, createOperation)).status, 201);
    assert.equal((await request(notePath)).status, 404, 'create replay does not resurrect a deleted annotation');
    identity = 'bob';
    assert.equal((await request(progressPath, 'POST', progressBody, true, progressOperation)).status, 404);
    assert.equal((await request(notePath, 'DELETE', { revision: 1 }, true, deleteOperation)).status, 404);
    identity = 'alice';
    const failedOperation = '44444444-2222-4333-8444-555555555555';
    assert.equal((await request(progressPath, 'POST', { ...progressBody, revision: 0 }, true, failedOperation)).status, 409);
    assert.equal((await request(progressPath, 'POST', { ...progressBody, revision: 1 }, true, failedOperation)).status, 200,
      'failed operations roll back their receipt');
    assert.equal((await request(`/books/${richBook.id}/assets/${richParsed.cover}`)).status, 200);
    const coverResponse = await request(`/books/${richBook.id}/assets/${richParsed.cover}`);
    assert.equal(coverResponse.headers.get('content-type'), 'image/png');
    assert.equal(coverResponse.headers.get('x-content-type-options'), 'nosniff');
    assert.match(coverResponse.headers.get('cache-control'), /private/);
    assert.deepEqual(Buffer.from(await coverResponse.arrayBuffer()), png);
    const libraryQueryStart = readerQueries.length;
    const library = await (await request('/books')).json();
    const libraryListSql = readerQueries.slice(libraryQueryStart).find(query => query.includes('FROM reader_books b WHERE'));
    assert.ok(libraryListSql);
    const libraryProjection = libraryListSql.match(/SELECT([\s\S]*?)FROM reader_books b/)[1];
    assert.match(libraryProjection, /jsonb_array_length\(b\.chapters\) AS chapter_count/i);
    assert.match(libraryProjection, /b\.metadata - 'toc' AS metadata/i);
    assert.doesNotMatch(libraryProjection, /(?:^|,)\s*b\.chapters\s*(?:,|$)/i);
    assert.ok(library.books.every(row => !Object.hasOwn(row, 'chapters') && !Object.hasOwn(row.metadata, 'toc')));
    assert.equal(library.books.find(row => row.id === richBook.id).cover_url,
      `/social/api/reader/books/${richBook.id}/assets/${richParsed.cover}`);
    const libraryJson = JSON.stringify(library);
    assert.equal(libraryJson.includes(png.toString('base64')), false, 'library responses omit raw image bytes');
    identity = 'bob';
    assert.equal((await request(`/books/${richBook.id}/notes`)).status, 404);
    assert.equal((await request(`/books/${richBook.id}/notes/${annotationId}`, 'PATCH',
      { revision: 1, body: 'foreign edit' })).status, 404);
    assert.equal((await request(`/books/${richBook.id}/assets/${richParsed.cover}`)).status, 404);
    assert.equal((await request(`/books/${richBook.id}`, 'PATCH',
      { revision: 5, title: 'Foreign edit' })).status, 404);
    assert.equal((await request(`/books/collections/${collection.id}`)).status, 404);
    const bobBook = await (await request('/books', 'POST', { epub: richEpub.toString('base64') })).json();
    assert.equal((await request(`/books/${bobBook.id}/assets/${richParsed.cover}`)).status, 200,
      'the same image hash is authorized only through the owned book');
    const bobAssetsBeforeDelete = await db.query('SELECT COUNT(*)::integer AS count FROM reader_book_assets WHERE book_id = $1', [bobBook.id]);
    assert.equal(bobAssetsBeforeDelete.rows[0].count, 1);
    assert.equal((await request(`/books/${bobBook.id}`, 'DELETE')).status, 200);
    assert.equal((await db.query('SELECT COUNT(*)::integer AS count FROM reader_book_assets WHERE book_id = $1', [bobBook.id])).rows[0].count, 0);
    identity = 'alice';
    assert.equal((await request(`/books/${richBook.id}/notes/${annotationId}`, 'DELETE', { revision: 0 })).status, 409);
    assert.equal((await request(`/books/${richBook.id}/notes/${annotationId}`, 'DELETE', { revision: 1 })).status, 200);
    assert.equal((await request(`/books/collections/${collection.id}/books/${richBook.id}`, 'DELETE')).status, 200);
    assert.equal((await (await request(`/books/collections/${collection.id}`)).json()).books.length, 0);
    assert.equal((await request(`/books/collections/${collection.id}`, 'DELETE', { revision: 1 })).status, 200);
    const legacyBookId = (await db.query(`INSERT INTO reader_books (user_id, title, chapters)
      VALUES ($1, 'Legacy plain book', '[{"title":"Text","text":"First paragraph\\n\\nSecond paragraph"}]'::jsonb)
      RETURNING id`, [alice])).rows[0].id;
    const legacyBook = await (await request(`/books/${legacyBookId}`)).json();
    assert.deepEqual(legacyBook.chapters[0].reading_content.paragraphs.map(row => row.id), ['p0', 'p1']);
    assert.equal(legacyBook.chapters[0].reading_content.revision,
      readingContent('First paragraph\n\nSecond paragraph').revision);
    const legacyPosition = { paragraph_id: 'p1', offset: 2, content_revision: legacyBook.chapters[0].reading_content.revision };
    await db.query('UPDATE reader_books SET reading_position = $2::jsonb WHERE id = $1',
      [legacyBookId, JSON.stringify(legacyPosition)]);
    const legacyPositionResponse = await (await request(`/books/${legacyBookId}`)).json();
    assert.deepEqual(legacyPositionResponse.position, legacyPosition, 'legacy plain-book anchors remain valid');
    assert.equal((await request(`/books/${legacyBookId}/notes`, 'POST',
      { chapter: 0, quote: 'Second paragraph', kind: 'note', body: 'Legacy anchor-free note' })).status, 201);
    const exported = await (await request('/opml')).text();
    assert.deepEqual(parseOpml(exported), [{ url: 'https://example.com/feed', folder: 'Reading' }]);
    assert.deepEqual((await (await request('/opml/parse', 'POST', { opml: exported })).json()).feeds,
      [{ url: 'https://example.com/feed', folder: 'Reading' }]);
    assert.equal((await request(`/entries/${entry.id}/read`, 'POST', { read: true })).status, 200);
    await db.exec(socialSchemaSection('READER'));
    let restored = (await (await request('/entries')).json()).entries.find(row => row.id === entry.id);
    assert.equal(restored.is_read, true,
      'reapplying the schema on application startup retains reader state');
    assert.equal(restored.is_saved, true);
    assert.equal(restored.progress, 0.5);
    await request('/feeds', 'POST', { url: 'https://example.com/feed' });
    restored = (await (await request('/entries')).json()).entries.find(row => row.id === entry.id);
    assert.equal(restored.is_read, true, 'refresh keeps reading state');
    assert.equal(restored.is_saved, true);
    assert.equal(restored.folder, 'Reading');
    assert.equal(restored.has_image, true, 'feed refresh retains current artwork');
    identity = 'bob';
    const previousImageRequests = imageRequests;
    assert.equal((await request(`/entries/${entry.id}/image`)).status, 404);
    assert.equal(imageRequests, previousImageRequests, 'another account cannot contact the image host');
    const previousHtmlRequests = htmlRequests;
    assert.equal((await request(`/entries/${entry.id}/full-text`, 'POST')).status, 404);
    assert.equal(htmlRequests, previousHtmlRequests, 'another account cannot contact the publisher');
    const previousAudioRequests = audioRequests;
    assert.equal((await request(`/entries/${entry.id}/audio`)).status, 404);
    assert.equal(audioRequests, previousAudioRequests, 'another account cannot contact the audio host');
    assert.deepEqual((await (await request('/podcasts/queue')).json()).episodes, []);
    assert.equal((await request('/podcasts/queue', 'POST', { id: entry.id })).status, 404);
    assert.equal((await request(`/podcasts/queue/${entry.id}`, 'DELETE')).status, 404);
    assert.equal((await request(`/entries/${entry.id}/audio-progress`, 'POST', { position: 5, revision: 1 })).status, 404);
    assert.deepEqual((await (await request('/entries')).json()).entries, []);
    assert.equal((await request(`/entries/${entry.id}/read`, 'POST', { read: false })).status, 404);
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST', { saved: false })).status, 404);
    assert.equal((await request(`/entries/${entry.id}/ai`, 'POST', { action: 'summarize' })).status, 404);
    assert.equal((await request(`/entries/${entry.id}/related`, 'POST')).status, 404);
    assert.equal((await request(`/feeds/${feed.id}`, 'PATCH', { folder: '' })).status, 404);
    assert.deepEqual((await (await request('/books')).json()).books, []);
    assert.equal((await request(`/books/${book.id}`)).status, 404);
    assert.equal((await request(`/books/${book.id}/notes/${note.id}`, 'DELETE')).status, 404);
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', retryNote)).status, 404);
    assert.equal((await request(`/books/${book.id}/progress`, 'POST', { chapter: 0, progress: 0, revision: 1 })).status, 404);
    assert.equal((await request(`/feeds/${feed.id}`, 'DELETE')).status, 404);
    identity = 'alice';
    assert.equal((await request(`/podcasts/queue/${entry.id}`, 'DELETE')).status, 200);
    assert.equal((await request(`/books/${book.id}/notes/${note.id}`, 'DELETE', { revision: 0 })).status, 200);
    assert.equal((await request(`/books/${book.id}`, 'DELETE')).status, 200);
    assert.equal((await request(`/feeds/${feed.id}`, 'DELETE')).status, 200);
    assert.deepEqual((await (await request('/entries')).json()).entries, []);
    assert.equal((await request('/feeds', 'POST', { youtubeChannel: 'bad' })).status, 400);
    assert.equal((await request('/feeds', 'POST', { youtubeChannel: 'UC' + 'a'.repeat(22), url: 'http://example.com' })).status, 400);
    assert.equal((await request('/feeds', 'POST', { youtubeChannel: 'UC' + 'a'.repeat(22) })).status, 200);
    assert.equal(lastFeedUrl, 'https://www.youtube.com/feeds/videos.xml?channel_id=UC' + 'a'.repeat(22));
    await db.query("UPDATE reader_entries SET podcast_state = 'library' WHERE podcast_state = 'new'");

    const prefsBefore = await (await request('/preferences')).json();
    assert.equal(prefsBefore.preferences.listen.auto_download_limit, 3);
    assert.equal(prefsBefore.preferences.books.annual_goal, 7, 'library statistics and media controls share persisted book preferences');
    const prefResult = await request('/preferences', 'PATCH', { revision: prefsBefore.revision,
      changes: { listen: { voice_boost: true }, books: { annual_goal: 12 } } });
    const prefSaved = await prefResult.json();
    assert.equal(prefResult.status, 200);
    assert.equal(prefSaved.preferences.listen.voice_boost, true);
    assert.equal(prefSaved.preferences.reading.theme, 'eink');
    assert.equal(prefSaved.preferences.books.annual_goal, 12);
    assert.equal((await request('/preferences', 'PATCH', { revision: prefsBefore.revision,
      changes: { listen: { trim_silence: true } } })).status, 409);
    for (const changes of [{ listen: { auto_download_limit: 4 } }, { listen: { voice_boost: 'on' } },
      { books: { annual_goal: 10001 } }, { listen: { unknown: true } }, { unknown: {} }]) {
      assert.equal((await request('/preferences', 'PATCH', { revision: prefSaved.revision, changes })).status, 400);
    }

    const podcast = { url: 'https://podcast.example/feed', title: 'Same title', kind: 'podcast', entries: [] };
    const showId = await saveFeed(pool, alice, podcast);
    assert.deepEqual((await (await request('/media/watch/download-readiness')).json()).videoDownload,
      { available: false, reason: 'TinyTubeQR is disabled.' });
    assert.equal((await request(`/media/shows/${showId}/settings`, 'PUT', { arrival: 'up_next', play_order: 'oldest' })).status, 200);
    const makeEpisode = (key, published) => parseFeed(`<rss><channel><title>Same title</title><item>
      <guid>${key}</guid><title>${key}</title><description>content ${key}</description><pubDate>${published}</pubDate>
      <enclosure url="https://podcast.example/${key === 'newer' ? 'new' : key}.mp3" type="audio/mpeg"/>
      </item></channel></rss>`, podcast.url).entries[0];
    const initialShow = { ...podcast, url: 'https://initial.example/feed',
      entries: [makeEpisode('backlog-old', '2020-01-01T00:00:00Z'), makeEpisode('backlog-new', '2025-01-01T00:00:00Z')] };
    const initialId = await saveFeed(pool, alice, initialShow);
    let initialEntries = (await (await request('/entries')).json()).entries.filter(item => item.feed_id === initialId);
    assert.equal(initialEntries.find(item => item.title === 'backlog-old').podcast_state, 'library');
    assert.equal(initialEntries.find(item => item.title === 'backlog-new').podcast_state, 'new');
    const initialNewest = initialEntries.find(item => item.title === 'backlog-new');
    assert.equal((await request(`/podcasts/episodes/${initialNewest.id}/state`, 'PUT', { state: 'library' })).status, 200);
    initialShow.entries.push(makeEpisode('later-arrival', '2025-02-01T00:00:00Z'));
    await saveFeed(pool, alice, initialShow, { feedId: initialId });
    initialEntries = (await (await request('/entries')).json()).entries.filter(item => item.feed_id === initialId);
    assert.equal(initialEntries.find(item => item.title === 'backlog-new').podcast_state, 'library');
    assert.equal(initialEntries.find(item => item.title === 'later-arrival').podcast_state, 'new');
    assert.equal((await request(`/feeds/${initialId}`, 'DELETE')).status, 200);
    podcast.entries = [makeEpisode('newer', '2026-02-02T00:00:00Z'), makeEpisode('older', '2026-01-01T00:00:00Z')];
    await saveFeed(pool, alice, podcast, { feedId: showId });
    let queue = await (await request('/podcasts/queue')).json();
    assert.deepEqual(queue.episodes.map(item => item.title), ['older', 'newer']);
    assert.equal(queue.episodes[0].feed_id, showId);
    assert.ok(queue.episodes[0].published_at && queue.episodes[0].created_at);
    assert.equal(queue.episodes[0].media_kind, 'audio');
    assert.equal(queue.episodes[0].content, 'content older');
    assert.equal(Object.hasOwn(queue.episodes[0], 'audio_url'), false);
    const [older, newer] = queue.episodes;
    assert.equal((await (await request(`/media/episodes/${newer.id}/metadata`)).json()).transcriptAvailable, true);
    assert.equal((await (await request(`/media/episodes/${newer.id}/transcript`)).json()).segments[0].text, 'Hello world');
    assert.equal((await request(`/entries/${newer.id}/audio-progress`, 'POST', { position: 13, revision: 0 })).status, 200);
    await db.query("UPDATE reader_podcast_queue SET added_at = '2020-01-01' WHERE entry_id = $1", [older.id]);
    await db.query("UPDATE reader_podcast_queue SET added_at = '2020-01-02' WHERE entry_id = $1", [newer.id]);
    await db.exec('ALTER TABLE reader_podcast_queue DROP COLUMN position');
    await db.exec(socialSchemaSection('READER'));
    queue = await (await request('/podcasts/queue')).json();
    assert.deepEqual(queue.episodes.map(item => item.title), ['older', 'newer']);
    assert.equal(queue.episodes[1].audio_position, 13);
    assert.equal((await request('/podcasts/queue', 'PUT', { revision: queue.revision, ids: [newer.id, older.id] })).status, 200);
    assert.equal((await request('/podcasts/queue', 'PUT', { revision: queue.revision, ids: [older.id, newer.id] })).status, 409);
    queue = await (await request('/podcasts/queue')).json();
    assert.deepEqual(queue.episodes.map(item => item.id), [newer.id, older.id]);
    assert.equal((await request('/podcasts/queue', 'PUT', { revision: queue.revision, ids: [newer.id] })).status, 409);
    const played = await (await request(`/podcasts/episodes/${newer.id}/state`, 'PUT', { state: 'played' })).json();
    assert.equal(played.is_read, true);
    assert.ok(played.read_at);
    assert.equal(played.revision, 1);
    assert.equal(played.audio_position, 13);
    await saveFeed(pool, alice, podcast, { feedId: showId });
    await db.exec(socialSchemaSection('READER'));
    assert.equal((await (await request('/podcasts/queue')).json()).episodes.length, 1);
    const episodeRows = (await (await request('/entries')).json()).entries;
    assert.equal(episodeRows.find(item => item.id === newer.id).podcast_state, 'played');
    assert.equal(episodeRows.find(item => item.id === newer.id).audio_position, 13);
    assert.equal(episodeRows.find(item => item.id === newer.id).audio_url, `/social/api/reader/entries/${newer.id}/audio`);
    assert.equal((await request(`/media/shows/${showId}/settings`, 'PUT', { play_order: 'newest' })).status, 200);
    podcast.entries.push(makeEpisode('batch-old', '2026-03-01T00:00:00Z'), makeEpisode('batch-new', '2026-03-02T00:00:00Z'));
    await saveFeed(pool, alice, podcast, { feedId: showId });
    queue = await (await request('/podcasts/queue')).json();
    assert.deepEqual(queue.episodes.map(item => item.title), ['older', 'batch-new', 'batch-old']);
    const batchNew = queue.episodes[1];
    assert.equal((await request(`/podcasts/episodes/${batchNew.id}/state`, 'PUT', { state: 'skipped' })).status, 200);
    await saveFeed(pool, alice, podcast, { feedId: showId });
    assert.equal((await (await request('/entries')).json()).entries.find(item => item.id === batchNew.id).podcast_state, 'skipped');
    assert.equal((await request(`/media/shows/${showId}/settings`, 'PUT', { arrival: 'new' })).status, 200);
    podcast.entries.push(makeEpisode('fresh', '2026-02-03T00:00:00Z'), makeEpisode('expired', '2026-02-04T00:00:00Z'));
    await saveFeed(pool, alice, podcast, { feedId: showId });
    let fresh = (await (await request('/podcasts/new')).json()).episodes;
    assert.equal(fresh.length, 2);
    const expired = fresh.find(item => item.title === 'expired');
    const freshId = fresh.find(item => item.title === 'fresh').id;
    assert.equal((await request('/podcasts/queue', 'POST', { id: freshId })).status, 200);
    assert.equal((await (await request('/podcasts/new')).json()).episodes.some(item => item.id === freshId), false);
    assert.equal((await request(`/podcasts/queue/${freshId}`, 'DELETE')).status, 200);
    assert.equal((await (await request('/entries')).json()).entries.find(item => item.id === freshId).podcast_state, 'library');
    assert.equal((await request(`/podcasts/episodes/${freshId}/state`, 'PUT', { state: 'new' })).status, 200);
    assert.equal((await request('/podcasts/queue', 'POST', { id: freshId })).status, 200);
    const beforeRemove = (await (await request('/podcasts/queue')).json()).revision;
    assert.equal((await request(`/podcasts/episodes/${freshId}/state`, 'PUT', { state: 'library' })).status, 200);
    queue = await (await request('/podcasts/queue')).json();
    assert.equal(queue.episodes.some(item => item.id === freshId), false);
    assert.equal(queue.revision, beforeRemove + 1);
    assert.equal((await request('/podcasts/queue', 'POST', { id: freshId })).status, 200);
    assert.equal((await request(`/podcasts/episodes/${freshId}/state`, 'PUT', { state: 'new' })).status, 200);
    assert.equal((await (await request('/podcasts/queue')).json()).episodes.some(item => item.id === freshId), false);
    assert.equal((await (await request('/podcasts/new')).json()).episodes.some(item => item.id === freshId), true);
    await db.query("UPDATE reader_entries SET created_at = NOW() - INTERVAL '14 days 1 minute' WHERE id = $1", [expired.id]);
    await db.query("UPDATE reader_entries SET created_at = NOW() - INTERVAL '13 days 23 hours 59 minutes' WHERE id = $1", [freshId]);
    assert.deepEqual((await (await request('/podcasts/new')).json()).episodes.map(item => item.id), [freshId]);
    await runReaderRefresh({ pool, getTimeZone: () => 'UTC', active: () => true });
    const sweepSummary = (await (await request('/podcasts/new/sweep')).json()).last_sweep;
    assert.equal(sweepSummary.swept, 1);
    assert.ok(sweepSummary.undo.token);
    assert.equal((await (await request('/entries')).json()).entries.find(item => item.id === expired.id).podcast_state, 'library');
    identity = 'bob';
    assert.equal((await request('/podcasts/new/sweep/undo', 'POST', { token: sweepSummary.undo.token })).status, 404);
    identity = 'alice';
    assert.equal((await (await request('/podcasts/new/sweep/undo', 'POST', { token: sweepSummary.undo.token })).json()).restored, 1);
    assert.equal((await request('/podcasts/new/sweep/undo', 'POST', { token: sweepSummary.undo.token })).status, 404);
    assert.equal((await (await request('/podcasts/new/sweep')).json()).last_sweep.undo, null);
    assert.equal((await (await request('/podcasts/new')).json()).episodes.some(item => item.id === expired.id), true);
    await runReaderRefresh({ pool, getTimeZone: () => 'UTC', active: () => true });
    assert.equal((await (await request('/podcasts/new')).json()).episodes.some(item => item.id === expired.id), true);
    assert.equal((await request(`/podcasts/episodes/${expired.id}/state`, 'PUT', { state: 'new' })).status, 200);
    await db.query("UPDATE reader_entries SET podcast_new_until = NOW() - INTERVAL '1 second' WHERE id = $1", [expired.id]);
    const secondSweep = await (await request('/podcasts/new/sweep', 'POST', {})).json();
    assert.equal(secondSweep.swept, 1);
    assert.equal((await request('/podcasts/queue', 'POST', { id: expired.id })).status, 200);
    assert.equal((await request(`/podcasts/queue/${expired.id}`, 'DELETE')).status, 200);
    assert.equal((await request('/podcasts/new/sweep/undo', 'POST', { token: secondSweep.undo.token })).status, 409);
    await db.query("UPDATE reader_podcast_sweeps SET expires_at = NOW() - INTERVAL '1 second' WHERE user_id = $1", [alice]);
    assert.equal((await request('/podcasts/new/sweep/undo', 'POST', { token: secondSweep.undo.token })).status, 404);
    assert.equal((await request(`/podcasts/episodes/${expired.id}/state`, 'PUT', { state: 'library' })).status, 200);
    assert.equal((await request(`/podcasts/episodes/${freshId}/state`, 'PUT', { state: 'library' })).status, 200);
    await saveFeed(pool, alice, podcast, { feedId: showId });
    assert.deepEqual((await (await request('/podcasts/new')).json()).episodes, []);
    assert.equal((await request(`/media/shows/${showId}/settings`, 'PUT', { arrival: 'library' })).status, 200);
    podcast.entries.push(makeEpisode('library-only', '2026-04-01T00:00:00Z'));
    await saveFeed(pool, alice, podcast, { feedId: showId });
    assert.equal((await (await request('/entries')).json()).entries.find(item => item.title === 'library-only').podcast_state, 'library');
    identity = 'bob';
    assert.equal((await request(`/podcasts/episodes/${older.id}/state`, 'PUT', { state: 'skipped' })).status, 404);
    assert.equal((await request('/podcasts/queue', 'PUT', { revision: 0, ids: [older.id] })).status, 409);
    assert.equal((await request(`/media/episodes/${newer.id}/metadata`)).status, 404);
    identity = 'alice';
    await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title, audio_url)
      SELECT $1, 'capacity-' || n, 'capacity-' || n, 'https://podcast.example/a.mp3' FROM generate_series(1, 98) AS n`, [showId]);
    await db.query(`INSERT INTO reader_podcast_queue (user_id, entry_id, position)
      SELECT $1, id, 1000 + row_number() OVER (ORDER BY entry_key) FROM reader_entries WHERE feed_id = $2 AND entry_key LIKE 'capacity-%'`,
    [alice, showId]);
    assert.equal((await (await request('/podcasts/queue')).json()).episodes.length, 100);
    assert.equal((await request(`/media/shows/${showId}/settings`, 'PUT', { arrival: 'up_next' })).status, 200);
    podcast.entries.push(makeEpisode('overflow', '2026-04-02T00:00:00Z'));
    await assert.rejects(saveFeed(pool, alice, podcast, { feedId: showId }), /queue is full/);
    assert.equal((await db.query("SELECT COUNT(*)::integer AS count FROM reader_entries WHERE feed_id = $1 AND entry_key = 'overflow'", [showId])).rows[0].count, 0);
    await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title, audio_url, podcast_state, created_at)
      SELECT $1, 'sweep-bound-' || n, 'Sweep fixture', 'https://podcast.example/a.mp3', 'new', NOW() - INTERVAL '15 days'
      FROM generate_series(1, 201) AS n`, [showId]);
    const firstBatch = await (await request('/podcasts/new/sweep', 'POST', {})).json();
    assert.equal(firstBatch.swept, 200);
    const secondBatch = await (await request('/podcasts/new/sweep', 'POST', {})).json();
    assert.equal(secondBatch.swept, 1);
    assert.equal((await request('/podcasts/new/sweep/undo', 'POST', { token: firstBatch.undo.token })).status, 404);
    assert.equal((await (await request('/podcasts/new/sweep')).json()).last_sweep.swept, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
  await testReaderNavigation();
  testReaderFlow();
  console.log('Social reader: parsing, artwork, network guards, persistence, navigation and user isolation passed');
}

function testReaderFlow() {
  const first = { data: 'Start text', length: 10, start: 0 };
  const inline = { data: 'x'.repeat(50), length: 50, start: 10 };
  const paragraph = { dataset: { paragraph: 'inline' }, textContent: first.data + inline.data, nodes: [first, inline] };
  const content = { textContent: paragraph.textContent, style: {}, querySelectorAll: () => [paragraph] };
  const label = {}, remaining = {}, frames = [];
  const viewport = { dataset: { mode: 'pages' }, clientWidth: 100, clientHeight: 100, scrollWidth: 600, scrollLeft: 0,
    parentElement: { querySelector: key => key === '[data-flow-label]' ? label : remaining },
    querySelector: () => content, getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 }),
    addEventListener() {}, removeEventListener() {} };
  const document = {
    createTreeWalker(item) {
      let index = 0;
      return { nextNode() { this.currentNode = item.nodes[index++]; return Boolean(this.currentNode); } };
    },
    createRange() {
      let node, offset;
      return { setStart(value, at) { node = value; offset = at; }, setEnd() {},
        getBoundingClientRect() { const left = (node.start + offset) * 10 - viewport.scrollLeft;
          return { left, right: left + 10, top: 0, bottom: 10 }; } };
    },
  };
  const window = { document, NodeFilter: { SHOW_TEXT: 4 }, ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: callback => (frames.push(callback), frames.length), cancelAnimationFrame() {},
    getComputedStyle: () => ({ columnGap: '0px' }), clearTimeout, setTimeout };
  const context = { window, document };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/social-reader-flow.js'), 'utf8'), context);
  let saved;
  const flow = window.SNFXReaderFlow.create(viewport, null, value => { saved = value; });
  frames.shift()();
  flow.preview(-40);
  assert.equal(content.style.transform, 'translateX(-40px)');
  flow.settle(-40, false, false);
  assert.equal(content.style.transform, '');
  flow.settle(-120, true, false);
  flow.turn(1);
  assert.equal(viewport.scrollLeft, 200);
  assert.equal(saved.anchor.paragraph, 'inline');
  assert.ok(saved.anchor.offset > first.length, 'anchors include offsets inside nested text nodes');
  flow.destroy();
}

async function testReaderNavigation() {
  const nodes = new Map(), calls = [];
  let now = 1000, selection = '', stopped = false, preferencesAvailable = false, podcastQueue = [], playCount = 0, subscriptions = [], savedViews = [], promptValue = '', failSearch = false;
  let sourceSettings = { id: 'feed-1', title: 'Example <News>', title_override: null, source_color: '', source_rules: [],
    source_revision: 0, rules_blocked: 0, rules_muted: 0, last_attempt_at: null, last_error: '' };
  const node = selector => {
    if (nodes.has(selector)) return nodes.get(selector);
    const handlers = new Map(), attributes = new Map();
    const element = { innerHTML: '', textContent: '', hidden: false, children: [], dataset: {}, value: '', style: {},
      getBoundingClientRect() { return { width: 0 }; },
      classList: { toggle() {} }, pause() {}, contains(other) { return this === other || other.zone === this; },
      setAttribute(key, value) { attributes.set(key, value); }, getAttribute(key) { return attributes.get(key); },
      removeAttribute(key) { attributes.delete(key); },
      closest(query) {
        return query.split(',').some(part => part.trim() === selector) ? this : this.zone?.closest(query) || null;
      },
      querySelector: key => node(key), querySelectorAll: () => [],
      replaceChildren() { stopped = true; },
      removeEventListener(type, handler) {
        handlers.set(type, (handlers.get(type) || []).filter(entry => entry.handler !== handler));
      },
      addEventListener(type, handler, options = {}) {
        if (!handlers.has(type)) handlers.set(type, []);
        handlers.get(type).push({ handler, options });
      },
      emit(type, target, detail = {}) {
        let cancelled = false;
        const event = { target, detail: 0, preventDefault() {}, stopImmediatePropagation() { cancelled = true; }, ...detail };
        for (const { handler, options } of [...(handlers.get(type) || [])].sort((a, b) => Number(Boolean(b.options.capture)) - Number(Boolean(a.options.capture)))) {
          if (!options.signal?.aborted && !cancelled) handler(event);
        }
      } };
    nodes.set(selector, element);
    return element;
  };
  const host = node('host'), document = node('document');
  const bodyClasses = new Set();
  document.body = node('body');
  document.body.classList = {
    contains: name => bodyClasses.has(name),
    toggle(name, force) {
      const enabled = force === undefined ? !bodyClasses.has(name) : Boolean(force);
      if (enabled) bodyClasses.add(name); else bodyClasses.delete(name);
      return enabled;
    },
    remove: name => bodyClasses.delete(name),
  };
  host.style = {
    setProperty(name, value) { this[name] = String(value); },
    getPropertyValue(name) { return this[name] || ''; },
    removeProperty(name) { const previous = this.getPropertyValue(name); delete this[name]; return previous; },
  };
  host.querySelector = query => query === 'dialog[open], [role="menu"]:not([hidden]), details[open]:not([data-reader-menu])' ? null : node(query);
  const steps = [-1, 1].map(step => {
    const button = node(`step${step}`);
    button.dataset.positionStep = String(step);
    button.closest = query => query === '[data-position-step]' ? button : null;
    return button;
  });
  const bulkButtons = [node('bulk-read-button'), node('bulk-undo-button')];
  host.querySelectorAll = query => query === '[data-position-step]' ? steps
    : query === '[data-bulk-read], [data-bulk-action], [data-bulk-undo], [data-bulk-other-undo]' ? bulkButtons : [];
  const rows = Array.from({ length: 7 }, (_, index) => ({ id: `story-${index}`, title: `Headline ${index}`,
    content: 'Feed text', feed_title: index < 2 ? 'Shared title' : `Feed ${index}`, feed_url: `https://feed${index}.example/rss`,
    folder: index < 3 ? 'News' : 'Technology',
    has_image: index === 0, is_read: false, progress: 0, revision: 0 }));
  const book = { id: 'book', title: 'Book', chapter: 0, progress: 0, revision: 0, notes: [], collections: [],
    chapters: [0, 1, 2].map(index => ({ title: `Chapter ${index}`, text: `Text ${index}` })) };
  let resize;
  const media = { matches: false, addEventListener(_type, handler) { resize = handler; } };
  const intersections = [], resizes = [];
  const window = { SNFXAccountScope: 'fixture', performance: { now: () => now }, getSelection: () => ({ toString: () => selection }), matchMedia: () => media,
    prompt: () => promptValue, confirm: () => true, innerHeight: 844,
    IntersectionObserver: class {
      constructor(callback) { this.callback = callback; this.disconnected = false; intersections.push(this); }
      observe(target) { this.target = target; }
      disconnect() { this.disconnected = true; }
    },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; this.disconnected = false; resizes.push(this); }
      observe() {}
      disconnect() { this.disconnected = true; }
    },
    navigator: {}, setTimeout, clearTimeout,
    addEventListener: (...args) => node('window').addEventListener(...args) };
  const player = node('[data-podcast-player]');
  Object.assign(player, { currentTime: 0, duration: 100, readyState: 1, paused: true, ended: false,
    play() { playCount++; this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; }, load() {} });
  const showSettings = { speed: 1.5, skip_intro: 0, skip_outro: 0, trim_silence: '', voice_boost: '', keep_downloads: 'queue' };
  const fetch = async (url, options) => {
    calls.push({ url, ...options });
    const resource = url.replace('/social/api/reader', '');
    let result;
    if (resource === '/preferences' && !preferencesAvailable) return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) };
    if (resource === '/discover') result = { feeds: [{ url: 'https://example.com/feed', title: 'Example <News>', kind: 'article' }] };
    else if (resource === '/feeds' && options.method === 'POST') {
      const feed = JSON.parse(options.body);
      if (!subscriptions.some(item => item.url === feed.url)) {
        subscriptions.push({ id: 'feed-1', title: 'Example <News>', ...feed, auto_refresh: true, fulltext_policy: 'on_demand' });
      }
      result = { id: 'feed-1' };
    }
    else if (resource === '/feeds') result = { feeds: subscriptions, refresh: { available: true } };
    else if (resource === '/source-settings/feed-1' && options.method === 'PATCH') {
      const body = JSON.parse(options.body);
      assert.equal(body.revision, sourceSettings.source_revision);
      sourceSettings = { ...sourceSettings, title: body.title || 'Publisher', title_override: body.title,
        source_color: body.color, source_rules: body.rules, source_revision: body.revision + 1 };
      result = sourceSettings;
    }
    else if (resource === '/source-settings/feed-1') result = sourceSettings;
    else if (resource === '/feeds/feed-1' && options.method === 'PATCH') {
      subscriptions[0].fulltext_policy = JSON.parse(options.body).fulltextPolicy;
      result = subscriptions[0];
    }
    else if (resource === '/view-layout' && options.method === 'PATCH') {
      const body = JSON.parse(options.body);
      assert.equal(body.revision, 1);
      result = { revision: 2, layouts: { [body.key]: { list: body.list, reader: body.reader } } };
    }
    else if (resource === '/views' && options.method === 'POST') {
      savedViews.push({ id: 'view-1', revision: 1, ...JSON.parse(options.body) });
      result = savedViews[0];
    }
    else if (resource === '/views/view-1' && options.method === 'PATCH') {
      const body = JSON.parse(options.body);
      assert.equal(body.revision, savedViews[0].revision);
      Object.assign(savedViews[0], { name: body.name, revision: body.revision + 1 });
      result = savedViews[0];
    }
    else if (resource === '/views/view-1' && options.method === 'DELETE') {
      assert.equal(JSON.parse(options.body).revision, savedViews[0].revision);
      savedViews = [];
      result = { id: 'view-1' };
    }
    else if (resource === '/views') result = { views: savedViews };
    else if (resource === '/ai/visit') result = { since: null };
    else if (resource === '/preferences') result = { preferences: { reading: { theme: 'dark', font: 'sans', fontSize: 20,
      lineHeight: 1.5, columns: 'one', pageColor: 'paper', mode: 'pages' },
    listen: { trim_silence: false, voice_boost: false, auto_downloads_enabled: false, auto_download_limit: 3, continue_new: false } }, revision: 1 };
    else if (resource === '/entries' || resource.startsWith('/entries?') || resource === '/edition' || resource === '/edition/refresh') {
      const query = resource.includes('?') ? new URLSearchParams(resource.split('?')[1]) : null;
      if (failSearch && query?.has('search')) return { ok: false, status: 404, json: async () => ({ error: 'Source name no longer matches.' }) };
      result = query?.get('search') === 'climate is:unread'
        ? { entries: query.get('offset') === '60' ? rows.slice(0, 1) : rows, total: 61 }
        : { entries: rows, total: rows.length };
    }
    else if (/^\/entries\/[^/]+\/annotations$/.test(resource) && options.method === 'GET') result = { annotations: [], next_offset: null };
    else if (/^\/entries\/[^/]+$/.test(resource) && options.method === 'GET') result = rows.find(row => row.id === resource.split('/')[2]);
    else if (resource === '/books') result = { books: [book] };
    else if (resource.startsWith('/books?')) result = { books: [book], next_offset: null };
    else if (resource === '/books/collections') result = { collections: [] };
    else if (resource === '/books/stats') result = { total: 1, in_progress: 0, completed_this_year: 0, annual_goal: 0, year: 2026 };
    else if (resource === '/books/book') result = book;
    else if (resource === '/podcasts/queue') result = { episodes: podcastQueue, revision: 1 };
    else if (resource === '/podcasts/new') result = { episodes: [] };
    else if (resource === '/podcasts/new/sweep') result = { last_sweep: null };
    else if (resource === '/entries/read-batch') {
      const body = JSON.parse(options.body);
      assert.equal(body.entries[0].id, 'story-0');
      result = { entries: body.entries, undo: { token: 'receipt' } };
    }
    else if (resource === '/entries/read-batch/undo') {
      assert.equal(JSON.parse(options.body).token, 'receipt');
      result = { entries: [] };
    }
    else if (resource === '/bulk/saved' || resource === '/bulk/listen') {
      const body = JSON.parse(options.body);
      assert.equal(body.entries[0].id, 'story-0');
      if (resource === '/bulk/listen') assert.equal(body.queueRevision, 1);
      result = { changed: 1, undo: { token: 'bulk-receipt' } };
    }
    else if (resource === '/bulk-undo') {
      assert.equal(JSON.parse(options.body).token, 'bulk-receipt');
      result = { changed: 1 };
    }
    else if (resource.startsWith('/media/shows/')) result = { settings: showSettings };
    else if (resource.endsWith('/chapters')) result = { available: true, chapters: [{ startTime: 0, title: 'Start' }, { startTime: 35, title: 'Next' }] };
    else if (resource.endsWith('/transcript')) result = { available: true, segments: [{ t: 12, text: 'Spoken text' }] };
    else if (resource.endsWith('/audio-progress')) result = { audio_position: JSON.parse(options.body).position, audio_revision: 1 };
    else if (resource.startsWith('/podcasts/episodes/') && resource.endsWith('/state')) {
      podcastQueue = podcastQueue.filter(row => !resource.includes(row.id)); result = {};
    }
    else if (resource.startsWith('/podcasts/queue/') && options.method === 'DELETE') {
      podcastQueue = podcastQueue.filter(row => !resource.endsWith(row.id)); result = {};
    }
    else if (resource.endsWith('/read')) result = { revision: 1 };
    else if (resource.endsWith('/state')) result = { revision: JSON.parse(options.body).revision + 1 };
    else if (resource === '/books/book/progress') {
      Object.assign(book, JSON.parse(options.body), { revision: book.revision + 1 });
      result = book;
    } else throw new Error('Unexpected Reader request: ' + resource);
    return { ok: true, json: async () => structuredClone(result) };
  };
  const context = { window, document, fetch, AbortController, URL, URLSearchParams, performance: { now: () => now } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/social-reader-edition.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/social-reader-today.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/reader-media.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/social-reader-book-tools.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/social-reader-library.js'), 'utf8'), context);
  window.SNFXReaderBookContent = { render() {}, showHighlights() {}, clearHighlights() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/social-reader.js'), 'utf8'), context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const click = async (attribute, value) => {
    const target = { dataset: { [attribute.replace(/-([a-z])/g, (_, char) => char.toUpperCase())]: value },
      closest: query => query.split(',').some(part => part.trim() === `[data-${attribute}]`) ? target : null };
    host.emit('click', target);
    await settle();
  };
  const swipe = (dx, dy = 0, options = {}) => {
    const target = options.target || node('[data-entries]');
    const pointer = { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 200, ...options };
    host.emit('pointerdown', target, pointer);
    now += options.duration || 100;
    if (options.cancel) host.emit('pointercancel', target, pointer);
    if (options.verticalFirst) host.emit('pointermove', target, { ...pointer, clientX: 202, clientY: 240 });
    host.emit('pointerup', target, { ...pointer, clientX: 200 + dx, clientY: 200 + dy });
  };
  const label = () => node('[data-position-label]').textContent;
  window.SNFXSocialReader.mount(host);
  await settle();
  assert.equal(label(), 'Cover · page 1 of 5');
  assert.equal(node('[data-legacy-edition-refresh]').hidden, false);
  await click('legacy-edition-refresh', '');
  assert.ok(calls.some(call => call.url.endsWith('/edition/refresh') && call.method === 'POST'));
  assert.match(node('[data-entries]').innerHTML, /\/entries\/story-0\/image/);
  assert.equal((node('[data-position-track]').innerHTML.match(/aria-current="step"/g) || []).length, 1);
  assert.equal(steps[0].disabled, true);
  swipe(-100);
  assert.equal(label(), 'News · page 2 of 5');
  assert.match(node('[data-entries]').innerHTML, /3 sources/, 'sources with the same title remain distinct');
  assert.equal(node('[data-reading]').scrollTop, 0, 'a new page starts at its top');
  const picture = node('[data-artwork]');
  picture.dataset.artwork = 'story-0';
  picture.matches = query => query === '[data-artwork]';
  picture.parentElement = node('artwork-parent');
  host.emit('error', picture);
  assert.equal(picture.hidden, true);
  assert.equal(node('.reader-image-error').hidden, false);
  await click('position-index', '4');
  assert.equal(label(), 'The end · page 5 of 5');
  assert.equal(steps[1].disabled, true);
  await click('position-index', '0');
  assert.match(node('[data-entries]').innerHTML, /Image unavailable/);
  assert.doesNotMatch(node('[data-entries]').innerHTML, /\/entries\/story-0\/image/);
  await click('refresh', '');
  assert.match(node('[data-entries]').innerHTML, /\/entries\/story-0\/image/, 'explicit refresh retries failed artwork');
  for (const [dx, dy, options] of [
    [-40, 0, { duration: 400 }], [-100, 100, {}], [-100, 0, { pointerType: 'mouse' }],
    [-100, 0, { cancel: true }], [-100, 0, { verticalFirst: true }],
  ]) {
    swipe(dx, dy, options);
    assert.equal(label(), 'Cover · page 1 of 5', JSON.stringify(options));
  }
  selection = 'selected text'; swipe(-120); selection = '';
  assert.equal(label(), 'Cover · page 1 of 5');
  swipe(-75, 0, { duration: 100 });
  assert.equal(label(), 'News · page 2 of 5', 'a sufficiently fast flick turns a page');
  host.emit('click', { closest() { throw new Error('A drag compatibility click must be suppressed'); } }, { detail: 1 });
  await click('position-index', '0');
  const content = node('[data-reading]');
  content.zone = host;
  document.emit('keydown', content, { key: 'End' });
  assert.equal(label(), 'The end · page 5 of 5');
  document.emit('keydown', content, { key: 'Home' });
  assert.equal(label(), 'Cover · page 1 of 5');
  const input = node('input');
  input.zone = host;
  document.emit('keydown', input, { key: 'End' });
  assert.equal(label(), 'Cover · page 1 of 5', 'keyboard navigation excludes form controls');
  media.matches = true; resize();
  assert.match(node('[data-position-track]').innerHTML, /<span /);
  assert.doesNotMatch(node('[data-position-track]').innerHTML, /data-position-index/);
  media.matches = false; resize();
  assert.match(node('[data-position-track]').innerHTML, /data-position-index/);
  assert.equal(calls.some(call => call.url.endsWith('/read')), false, 'paging never marks a story read');
  await click('position-index', '3');
  await click('entry', 'story-6');
  assert.equal(label(), 'Story 7 of 7');
  assert.equal(node('[data-entries]').hidden, true);
  host.emit('change', { matches: query => query === '[data-progress]', dataset: { progress: 'story-6' }, value: '50' });
  await settle();
  assert.deepEqual(JSON.parse(calls.find(call => call.url.endsWith('/state')).body), { progress: .5, revision: 1 });
  await click('save', 'story-6');
  assert.deepEqual(JSON.parse(calls.filter(call => call.url.endsWith('/state'))[1].body), { saved: true, revision: 2 });
  await click('back-headlines', '');
  assert.equal(label(), 'Technology · page 4 of 5', 'returning from a story preserves its page');
  assert.equal(calls.filter(call => call.url.endsWith('/read')).length, 1);
  await click('view', 'books');
  await click('open-book', 'book');
  assert.equal(label(), 'Chapter 1 of 3');
  node('[data-books]').scrollTop = 100;
  swipe(-100, 0, { target: node('[data-book-chapter]') });
  await settle();
  assert.equal(label(), 'Chapter 2 of 3');
  assert.equal(node('[data-books]').scrollTop, 0);
  const progress = calls.find(call => call.url.endsWith('/progress'));
  assert.deepEqual(JSON.parse(progress.body), { chapter: 1, progress: 0, revision: 0 });
  node('#reader-url').value = 'https://example.com/';
  node('#reader-folder').value = 'News';
  host.emit('submit', { matches: query => query === '[data-add]' });
  await settle();
  assert.match(node('[data-discovery]').innerHTML, /Example &lt;News&gt;/);
  assert.equal(subscriptions.length, 0, 'discovery does not subscribe');
  await click('subscribe', '0');
  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].folder, 'News');
  assert.match(node('[data-discovery]').innerHTML, /Already subscribed/);
  await click('subscribe', '0');
  assert.equal(subscriptions.length, 1, 'duplicate subscriptions are not submitted');
  await click('source-details-open', 'feed-1');
  assert.match(node('[data-source-details]').innerHTML, /No recorded refresh error/);
  host.emit('submit', { matches: query => query === '[data-source-settings]', elements: {
    title: { value: 'My source' }, color: { value: '#123abc' }, rules: { value: 'block:sale\nkeep:important' },
  } });
  await settle();
  assert.equal(sourceSettings.source_revision, 1);
  assert.deepEqual(sourceSettings.source_rules, [{ action: 'block', term: 'sale' }, { action: 'keep', term: 'important' }]);
  host.emit('submit', { matches: query => query === '[data-source-policy]', elements: { policy: { value: 'rss_only' } } });
  await settle();
  assert.equal(subscriptions[0].fulltext_policy, 'rss_only');
  await click('source-details-close', '');
  host.emit('input', { matches: query => query === '#reader-url' });
  assert.equal(node('[data-discovery]').innerHTML, '', 'editing the URL invalidates the preview');
  node('[data-filters] [name="feed_id"]').value = 'feed-1';
  node('[data-filters] [name="folder"]').value = 'g:News';
  node('[data-filters] [name="kind"]').value = 'article';
  node('[data-filters] [name="read"]').value = 'false';
  node('[data-filters] [name="saved"]').value = 'false';
  host.emit('submit', { matches: query => query === '[data-filters]' });
  await settle();
  promptValue = 'Filtered';
  await click('save-view', '');
  assert.equal(savedViews[0].query, '');
  assert.deepEqual(savedViews[0].filters, { feed_id: 'feed-1', folder: 'g:News', kind: 'article', read: 'false', saved: 'false' });
  await click('scope-feed', 'feed-1');
  await click('open-view', 'view-1');
  assert.ok(calls.some(call => call.url.includes('feed_id=feed-1') && call.url.includes('folder=News')
    && call.url.includes('kind=article') && call.url.includes('read=false') && call.url.includes('saved=false')));
  await click('delete-view', 'view-1');
  node('#reader-search').value = 'climate is:unread';
  host.emit('submit', { matches: query => query === '[data-search]' });
  await settle();
  assert.ok(calls.some(call => call.url.includes('search=climate+is%3Aunread') && call.url.includes('limit=60')));
  assert.equal(node('[data-result-count]').textContent, '1–7 of 61 results');
  await click('source-details-open', 'feed-1');
  failSearch = true;
  host.emit('submit', { matches: query => query === '[data-source-settings]', elements: {
    title: { value: 'Renamed' }, color: { value: '#123abc' }, rules: { value: 'block:sale' },
  } });
  await settle();
  assert.equal(sourceSettings.title, 'Renamed');
  assert.match(node('[data-status]').textContent, /Source settings were saved, but the list could not be refreshed/);
  failSearch = false;
  await click('source-details-close', '');
  await click('result-next', '');
  assert.ok(calls.some(call => call.url.includes('offset=60')));
  assert.equal(node('[data-result-count]').textContent, '61–61 of 61 results');
  await click('result-prev', '');
  assert.equal(node('[data-result-count]').textContent, '1–7 of 61 results');
  promptValue = 'Climate';
  await click('save-view', '');
  assert.match(node('[data-saved-views]').innerHTML, /Climate/);
  assert.equal(savedViews[0].query, 'climate is:unread');
  assert.deepEqual(savedViews[0].filters, { feed_id: 'feed-1', folder: 'g:News', kind: 'article', read: 'false', saved: 'false' });
  promptValue = 'Climate news';
  await click('rename-view', 'view-1');
  assert.equal(savedViews[0].revision, 2);
  node('#reader-search').value = 'other';
  await click('open-view', 'view-1');
  assert.equal(node('#reader-search').value, 'climate is:unread');
  host.emit('change', { matches: query => query === '[data-select-entry]', dataset: { selectEntry: 'story-0' }, checked: true });
  assert.equal(node('[data-selection-count]').textContent, '1 selected');
  window.navigator.onLine = false;
  node('window').emit('offline', window);
  assert.ok(bulkButtons.every(button => button.disabled), 'bulk actions and undo are disabled offline');
  await click('bulk-read', 'true');
  assert.match(node('[data-status]').textContent, /unavailable offline/);
  window.navigator.onLine = true;
  node('window').emit('online', window);
  assert.ok(bulkButtons.every(button => !button.disabled), 'bulk actions become available online');
  await click('bulk-read', 'true');
  assert.equal(node('[data-bulk-undo]').hidden, false);
  await click('bulk-undo', '');
  assert.equal(node('[data-bulk-undo]').hidden, true);
  host.emit('change', { matches: query => query === '[data-select-entry]', dataset: { selectEntry: 'story-0' }, checked: true });
  await click('bulk-action', 'saved');
  assert.equal(node('[data-bulk-other-undo]').hidden, false);
  await click('bulk-other-undo', '');
  assert.equal(node('[data-bulk-other-undo]').hidden, true);
  host.emit('change', { matches: query => query === '[data-select-entry]', dataset: { selectEntry: 'story-0' }, checked: true });
  await click('bulk-action', 'listen');
  assert.equal(node('[data-bulk-other-undo]').hidden, false);
  await click('bulk-other-undo', '');
  await click('delete-view', 'view-1');
  assert.equal(savedViews.length, 0);
  node('#reader-search').value = 'Example';
  host.emit('submit', { matches: query => query === '[data-search]' });
  await settle();
  assert.match(node('[data-search-extras]').innerHTML, /Example &lt;News&gt;/);
  assert.match(node('[data-search-extras]').innerHTML, /data-search-book="book"/);
  assert.ok(calls.some(call => call.url.includes('/books?search=Example')));
  await click('search-book', 'book');
  assert.equal(node('[data-heading]').textContent, 'Books');
  const frame = node('.reader-frame');
  frame.offsetHeight = 950;
  frame.getBoundingClientRect = () => ({ height: 760, bottom: 900 });
  media.matches = true;
  assert.equal(intersections[0].target, frame);
  intersections[0].callback([{ isIntersecting: true }]);
  assert.equal(document.body.classList.contains('reader-mobile-visible'), true);
  assert.equal(host.style.getPropertyValue('--reader-viewport-offset'), '70px');
  assert.equal(host.style.getPropertyValue('--reader-dock-clearance'), '10px');
  document.emit('snfx-auth', document, { detail: { authenticated: false } });
  assert.equal(stopped, true);
  assert.equal(document.body.classList.contains('reader-mobile-visible'), false);
  assert.equal(host.style.getPropertyValue('--reader-viewport-offset'), '');
  assert.equal(host.style.getPropertyValue('--reader-dock-clearance'), '');
  assert.equal(intersections[0].disconnected, true);
  assert.ok(resizes.length >= 2 && resizes.every(observer => observer.disconnected));
  node('window').emit('scroll', window);
  assert.equal(host.style.getPropertyValue('--reader-viewport-offset'), '', 'unmount removes viewport listeners');
  media.matches = false;
  const count = calls.length;
  await click('position-step', '1');
  assert.equal(calls.length, count, 'unmount removes navigation handlers');
  preferencesAvailable = true;
  rows[0].card = { excerpt: 'Frozen excerpt', image_url: null, minutes: 13 };
  rows[1].card = { excerpt: 'Frozen second', image_url: '/social/api/reader/entries/story-1/image?edition=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', minutes: 2 };
  podcastQueue = [{ id: 'episode-1', feed_id: 'feed-1', title: 'First episode', feed_title: 'Show', audio_revision: 0 },
    { id: 'episode-2', feed_id: 'feed-1', title: 'Second episode', feed_title: 'Show', audio_revision: 0 }];
  window.SNFXSocialReader.mount(host);
  await settle();
  assert.match(node('[data-entries]').innerHTML, /Frozen excerpt/);
  assert.doesNotMatch(node('[data-entries]').innerHTML, /\/entries\/story-0\/image/, 'a frozen missing image does not fall back to live artwork');
  assert.match(node('[data-position]').dataset.remaining, /16 min/, 'remaining time includes frozen card minutes');
  await click('position-index', '1');
  assert.match(node('[data-entries]').innerHTML, /\/entries\/story-1\/image\?edition=aaaaaaaa/);
  await click('position-index', '0');
  await click('entry', 'story-0');
  assert.match(node('[data-story]').innerHTML, /data-font="sans"/, 'preferences load even without edition metadata');
  assert.match(node('[data-story]').innerHTML, /Feed text/, 'opening a frozen card retains the live article body');
  await click('podcast-play', 'episode-1');
  assert.equal(playCount, 1, 'playback starts only after the explicit play action');
  assert.equal(player.playbackRate, 1.5, 'show playback settings affect the existing audio element');
  await click('podcast-details', 'episode-1');
  await click('load-chapters', '');
  assert.match(node('[data-episode-metadata]').innerHTML, /data-podcast-seek="35"/);
  await click('podcast-seek', '35');
  assert.equal(player.currentTime, 35, 'chapter controls seek the playing episode');
  await click('load-transcript', '');
  assert.match(node('[data-episode-metadata]').innerHTML, /Spoken text/);
  await click('podcast-seek', '12');
  assert.equal(player.currentTime, 12, 'transcript controls seek the playing episode');
  host.emit('change', { matches: query => query === '[data-sleep]', value: 'episode' });
  player.currentTime = 100; player.ended = true;
  player.emit('ended', player);
  await settle(); await settle();
  assert.equal(podcastQueue.length, 1, 'episode sleep still removes the finished episode');
  assert.ok(calls.some(call => call.url.endsWith('/episode-1/audio-progress')), 'episode sleep still saves progress');
  assert.equal(playCount, 1, 'episode sleep suppresses automatic next playback');
  await click('view', 'all');
  host.emit('submit', { matches: query => query === '[data-display-options]', elements: {
    list: { value: 'list' }, reader: { value: 'beside' },
  } });
  await settle();
  assert.equal(node('[data-entries]').dataset.listLayout, 'list');
  await click('entry', 'story-0');
  assert.equal(node('[data-entries]').hidden, false, 'beside mode keeps the story list visible');
  assert.match(node('[data-entries]').innerHTML, /Headline 0/);
  document.emit('keydown', content, { key: 's' });
  await settle();
  assert.ok(calls.some(call => call.url.endsWith('/story-0/state') && JSON.parse(call.body).saved === true));
  await click('back-headlines', '');
  media.matches = true; resize();
  const row = node('[data-entry]');
  row.zone = node('[data-entries]');
  row.dataset.entry = 'story-2';
  swipe(-120, 0, { target: row });
  await settle();
  assert.ok(calls.some(call => call.url.endsWith('/story-2/state') && JSON.parse(call.body).saved === true));
  row.dataset.entry = 'story-3';
  swipe(120, 0, { target: row });
  await settle();
  assert.ok(calls.some(call => call.url.endsWith('/story-3/read') && JSON.parse(call.body).read === true));
  node('[data-reading]').scrollTop = 0;
  const refreshes = calls.filter(call => call.url.endsWith('/feeds') && call.method === 'POST').length;
  host.emit('touchstart', node('[data-entries]'), { touches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
  host.emit('pointercancel', node('[data-entries]'));
  host.emit('touchend', node('[data-entries]'), { touches: [], changedTouches: [{ identifier: 1, clientX: 100, clientY: 220 }] });
  await settle();
  assert.equal(calls.filter(call => call.url.endsWith('/feeds') && call.method === 'POST').length, refreshes + 1);
  assert.notEqual(intersections[1], intersections[0], 'remount creates a fresh visibility observer');
  intersections[1].callback([{ isIntersecting: true }]);
  assert.equal(document.body.classList.contains('reader-mobile-visible'), true);
  document.emit('snfx-auth', document, { detail: { authenticated: false } });
  assert.equal(document.body.classList.contains('reader-mobile-visible'), false);
  assert.equal(host.style.getPropertyValue('--reader-viewport-offset'), '');
  assert.equal(host.style.getPropertyValue('--reader-dock-clearance'), '');
  assert.ok(intersections.every(observer => observer.disconnected));
  assert.ok(resizes.every(observer => observer.disconnected));
  const model = window.SNFXReaderEdition;
  const wide = model.layout(rows, 780), narrow = model.layout(rows, 260);
  assert.deepEqual(Array.from(wide.segments, item => item.count), [1, 1, 2, 1]);
  assert.ok(narrow.pages[model.restore(narrow, model.anchor(wide.pages[3]))].entries.some(entry => entry.id === wide.pages[3].entries[0].id));
  assert.equal(model.restore(narrow, model.anchor(wide.pages[wide.pages.length - 1])), narrow.pages.length - 1);
  assert.equal(model.restore(narrow, model.anchor(wide.pages[1])), 1);
  assert.equal(model.layout([], 780).pages.length, 2);
  const many = Array.from({ length: 8 }, (_, index) => ({ id: `m${index}`, title: `Title ${index}`,
    folder: 'One', has_image: true }));
  const measured = { measureHeader: () => 100, measureCard: () => 100 };
  const tall = model.layout(many, 1200, null, { ...measured, height: 1000 });
  const short = model.layout(many, 1200, null, { ...measured, height: 280 });
  const medium = model.layout(many, 1200, null, { ...measured, height: 400 });
  assert.ok(tall.pages.some(item => item.template === 'mosaic'), 'tall stages can fit a mosaic');
  assert.ok(medium.pages.some(item => item.template === 'lead'), 'medium stages use a single-row lead layout');
  assert.ok(short.pages.length > tall.pages.length, 'height changes the number of edition pages');
  const long = model.layout(many, 1200, null, { ...measured, height: 400, measureCard: () => 400 });
  assert.equal(long.pages[1].entries.length, 1, 'oversized text is not squeezed into a multi-card page');
  assert.deepEqual(Array.from(tall.pages.flatMap(item => item.entries || []), item => item.id), many.map(item => item.id));
  const metadata = { sections: [{ id: 'one', title: 'First', entry_ids: rows.slice(0, 3).map(row => row.id) },
    { id: 'two', title: 'Second', entry_ids: rows.slice(3).map(row => row.id) }] };
  assert.deepEqual(Array.from(model.layout(rows, 780, metadata).sections, section => section.id), ['one', 'two']);
  assert.throws(() => model.layout(rows, 780, { sections: [{ id: 'broken', title: 'Broken', entry_ids: [rows[0].id, rows[0].id] }] }),
    /does not match/);
  assert.throws(() => model.layout(rows, 780, { sections: [{ id: 'broken', title: 'Broken', entry_ids: [rows[0].id] }] }),
    /omits stories/);
  const source = fs.readFileSync(path.join(__dirname, '../public/js/social-reader-edition.js'), 'utf8');
  for (const mutation of [
    source.replace('section.count = pages.length - section.start;', 'section.count = 1;'),
    source.replace("if (saved.kind === 'end') return model.pages.length - 1;", "if (saved.kind === 'end') return 0;"),
  ]) {
    assert.notEqual(mutation, source);
    const isolated = { window: {} };
    vm.runInNewContext(mutation, isolated);
    const changed = isolated.window.SNFXReaderEdition;
    assert.throws(() => {
      const current = changed.layout(rows, 780);
      assert.deepEqual(Array.from(current.segments, item => item.count), [1, 1, 2, 1]);
      assert.equal(changed.restore(current, { kind: 'end' }), current.pages.length - 1);
    }, assert.AssertionError, 'the control detects a broken edition map');
  }
  for (const mutation of [
    source.replace('const height = options.height || 600;', 'const height = 1000;'),
    source.replace('return cellWidth >= 180 && minimum <= cellHeight;', 'return cellWidth >= 180;'),
  ]) {
    assert.notEqual(mutation, source);
    const isolated = { window: {} };
    vm.runInNewContext(mutation, isolated);
    const changed = isolated.window.SNFXReaderEdition;
    assert.throws(() => {
      const tallPage = changed.layout(many, 1200, null, { ...measured, height: 1000 });
      const shortPage = changed.layout(many, 1200, null, { ...measured, height: 280, measureCard: () => 400 });
      assert.ok(shortPage.pages.length > tallPage.pages.length);
    }, assert.AssertionError, 'the control detects ignored geometry or content fit');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
