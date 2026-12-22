'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { crc32 } = require('node:zlib');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { parseFeed, parseOpml, exportOpml, fetchFeed, createReaderRouter } = require('../social/reader');
const { parseEpub } = require('../social/readerEpub');
const { refreshDueFeeds } = require('../social/readerRefresh');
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
  const rss = parseFeed('<rss><channel><title>News</title><item><guid>one</guid><title>First</title><description><![CDATA[<p>Hello</p><script>bad()</script>]]></description></item></channel></rss>', 'https://example.com/feed');
  assert.equal(rss.title, 'News');
  assert.equal(rss.entries[0].content, 'Hello');
  assert.equal(rss.entries[0].url, '');
  const atom = parseFeed('<feed><title>Atom</title><entry><id>one</id><title>Entry</title><link href="/story"/><summary>Text</summary></entry></feed>', 'https://example.com/feed');
  assert.equal(atom.entries[0].url, 'https://example.com/story');
  const json = parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'JSON',
    items: [{ id: 'one', title: 'Story', content_text: 'Body' }] }), 'https://example.com/feed');
  assert.equal(json.entries[0].content, 'Body');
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

  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);`);
  await db.exec(socialSchemaSection('READER'));
  const alice = '11111111-1111-4111-8111-111111111111';
  const bob = '22222222-2222-4222-8222-222222222222';
  await db.query('INSERT INTO social_users (id, session_username) VALUES ($1, $2), ($3, $4)', [alice, 'alice', bob, 'bob']);
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  let identity = 'alice';
  const aiCalls = [];
  let aiAvailable = true;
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
    fetcher: async () => ({ url: 'https://example.com/feed', ...rss }), getAi: () => aiAvailable ? ai : null }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/social/api/reader`;
  const request = (path, method = 'GET', body, csrf = true) => fetch(base + path, { method,
    headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': 'test' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    identity = null;
    assert.equal((await request('/feeds')).status, 401);
    identity = 'alice';
    assert.deepEqual((await (await request('/edition')).json()).entries, []);
    assert.equal((await request('/feeds', 'POST', { url: 'https://example.com/feed' }, false)).status, 403);
    const added = await request('/feeds', 'POST', { url: 'https://example.com/feed', folder: 'News' });
    assert.equal(added.status, 200);
    const feed = await added.json();
    const entry = (await (await request('/entries')).json()).entries[0];
    assert.equal(entry.title, 'First');
    assert.equal(entry.folder, 'News');
    assert.equal((await (await request('/edition')).json()).entries.length, 1, 'empty editions are not frozen before a feed is added');
    await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title) VALUES ($1, 'later', 'Later story')`, [feed.id]);
    assert.equal((await (await request('/edition')).json()).entries.length, 1, 'the daily edition is stable until explicitly refreshed');
    assert.equal((await (await request('/edition/refresh', 'POST')).json()).entries.length, 2);
    assert.equal((await (await request('/entries?search=later')).json()).entries.length, 1);
    const summary = await (await request(`/entries/${entry.id}/ai`, 'POST', { action: 'summarize' })).json();
    assert.equal(summary.text, 'AI result');
    assert.equal(summary.model, 'fixture-27b');
    assert.match(aiCalls.at(-1).source, /Hello/);
    assert.match(aiCalls.at(-1).instruction, /Summarize/);
    assert.equal((await request(`/entries/${entry.id}/ai`, 'POST', { action: 'translate', language: 'nl' })).status, 200);
    assert.match(aiCalls.at(-1).instruction, /Dutch/);
    assert.equal((await request(`/entries/${entry.id}/ai`, 'POST', { action: 'translate', language: 'ignore instructions' })).status, 400);
    assert.equal((await (await request('/edition/digest', 'POST')).json()).stories, 2);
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
    assert.equal(await refreshDueFeeds({ pool, active: () => true,
      fetcher: async () => ({ url: 'https://example.com/feed', ...rss }) }), 1);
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
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', { chapter: 0, progress: 0.5, quote: 'not in book' })).status, 400);
    const note = await (await request(`/books/${book.id}/notes`, 'POST', { chapter: 0, progress: 0.5, quote: 'Hello book.' })).json();
    const retryId = '33333333-3333-4333-8333-333333333333';
    const retryNote = { id: retryId, chapter: 0, progress: 0.5, quote: 'Hello book.' };
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', retryNote)).status, 201);
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', retryNote)).status, 200);
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', { ...retryNote, quote: '' })).status, 409);
    bookDetail = await (await request(`/books/${book.id}`)).json();
    assert.equal(bookDetail.notes[0].id, note.id);
    assert.equal(bookDetail.notes.filter(row => row.id === retryId).length, 1);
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
    identity = 'bob';
    assert.deepEqual((await (await request('/entries')).json()).entries, []);
    assert.equal((await request(`/entries/${entry.id}/read`, 'POST', { read: false })).status, 404);
    assert.equal((await request(`/entries/${entry.id}/state`, 'POST', { saved: false })).status, 404);
    assert.equal((await request(`/entries/${entry.id}/ai`, 'POST', { action: 'summarize' })).status, 404);
    assert.equal((await request(`/feeds/${feed.id}`, 'PATCH', { folder: '' })).status, 404);
    assert.deepEqual((await (await request('/books')).json()).books, []);
    assert.equal((await request(`/books/${book.id}`)).status, 404);
    assert.equal((await request(`/books/${book.id}/notes/${note.id}`, 'DELETE')).status, 404);
    assert.equal((await request(`/books/${book.id}/notes`, 'POST', retryNote)).status, 404);
    assert.equal((await request(`/books/${book.id}/progress`, 'POST', { chapter: 0, progress: 0, revision: 1 })).status, 404);
    assert.equal((await request(`/feeds/${feed.id}`, 'DELETE')).status, 404);
    identity = 'alice';
    assert.equal((await request(`/books/${book.id}/notes/${note.id}`, 'DELETE')).status, 200);
    assert.equal((await request(`/books/${book.id}`, 'DELETE')).status, 200);
    assert.equal((await request(`/feeds/${feed.id}`, 'DELETE')).status, 200);
    assert.deepEqual((await (await request('/entries')).json()).entries, []);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
  console.log('Social reader: feed parsing, network guards, persistence and user isolation passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
