'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter, parseFeed } = require('../social/reader');
const { refreshDueFeeds } = require('../social/readerRefresh');

async function main() {
  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);`);
  await db.exec(socialSchemaSection('READER'));
  await db.exec(socialSchemaSection('READER'));
  const alice = '11111111-1111-4111-8111-111111111111';
  const bob = '22222222-2222-4222-8222-222222222222';
  await db.query('INSERT INTO social_users VALUES ($1, $2), ($3, $4)', [alice, 'alice', bob, 'bob']);
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  const feedUrl = 'https://publisher.example/feed';
  const pageUrl = 'https://publisher.example/story';
  const html = '<h2>A <em>nested &amp; 😀</em> end</h2><p>red<br>blue</p><pre>\n\nfirst\nsecond</pre>' +
    '<a href="javascript:bad">bad link</a><a href="/news">link</a><img src="/photo.png" onerror="bad()">' +
    '<script>danger()</script>';
  const feed = parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'Source',
    items: [{ id: 'one', title: 'Feed story', url: pageUrl, content_text: 'Short alternative', content_html: html }] }), feedUrl);
  let page = `<article>${html}</article>`;
  let imageRequests = 0, pageRequests = 0;
  const png = Buffer.from('89504e470d0a1a0a0000000000000000', 'hex');
  const resourceOpener = async (url, options) => {
    if (options.headers.Accept.includes('image/jpeg')) {
      imageRequests++;
      assert.equal(url, 'https://publisher.example/photo.png');
      return { response: new Response(png, { headers: { 'content-type': 'image/png' } }), close: async () => {} };
    }
    pageRequests++;
    const body = url.endsWith('/bad') ? '<html><body>No article</body></html>' : page;
    return { url, response: new Response(body, { headers: { 'content-type': 'text/html' } }), close: async () => {} };
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { username: req.get('x-user') || 'alice' }; next(); });
  app.use('/reader', createReaderRouter({ getPool: () => pool,
    getUser: async session => ({ id: session.username === 'alice' ? alice : bob }),
    fetcher: async () => ({ url: feedUrl, ...feed }), resourceOpener }));
  app.use('/reader-safe', createReaderRouter({ getPool: () => pool,
    getUser: async session => ({ id: session.username === 'alice' ? alice : bob }) }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/reader`;
  const request = (path, method = 'GET', body, user = 'alice') => fetch(base + path, { method,
    headers: { 'content-type': 'application/json', 'x-user': user }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  try {
    const added = await request('/feeds', 'POST', { url: feedUrl });
    assert.equal(added.status, 200);
    const feedId = (await added.json()).id;
    const entry = (await (await request('/entries')).json()).entries[0];
    assert.match(entry.content, /nested/);
    assert.match(entry.content, /second/);
    assert.equal(entry.content_rich, undefined);
    assert.equal(entry.full_content_rich, undefined);
    const searchedFeed = (await (await request('/entries?search=nested')).json()).entries[0];
    assert.equal(searchedFeed.reading_content.revision, entry.reading_content.revision);
    assert.doesNotMatch(JSON.stringify(searchedFeed), /publisher\.example\/photo\.png/);
    const reading = entry.reading_content;
    assert.equal(reading.paragraphs[0].text, 'A nested & 😀 endredblue\nfirst\nsecondbad linklink');
    assert.match(reading.html, /<em>nested &amp; 😀<\/em>/);
    assert.doesNotMatch(reading.html, /onerror|danger|javascript:|src="https:/);
    assert.match(reading.html, /data-reader-href="https:\/\/publisher\.example\/news"/);
    const asset = reading.html.match(/src="(\/social\/api\/reader\/entries\/[^"]+)"/)[1].replace('/social/api/reader', '');
    assert.equal((await request(asset, 'GET', undefined, 'bob')).status, 404);
    assert.equal(imageRequests, 0, 'foreign asset lookup must not contact publisher');
    assert.equal((await request(asset)).status, 200);
    assert.equal(imageRequests, 1);
    if (process.argv.includes('--browser')) {
      const { chromium } = require('playwright-core');
      const browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: false });
      try {
        const context = await browser.newContext();
        const browserPage = await context.newPage();
        await browserPage.setContent('<div id="reader"></div>');
        const actual = await browserPage.evaluate(markup => {
          const element = document.querySelector('#reader');
          element.innerHTML = markup;
          return element.textContent;
        }, reading.html);
        assert.equal(actual, reading.paragraphs[0].text, 'canonical UTF-16 DOM text must match browser textContent');
        await context.close();
      } finally { await browser.close(); }
    }
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const start = reading.paragraphs[0].text.indexOf('😀');
    const anchor = { paragraph_id: 'rich:0', start, end: start + 2, content_revision: reading.revision };
    const annotation = { id, kind: 'highlight', body: 'A note', quote: '😀', color: 'yellow', anchor };
    const route = `/entries/${entry.id}/annotations`;
    assert.equal((await request(route, 'POST', { ...annotation, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      anchor: { ...anchor, start: start + 1 }, quote: '\ude00' })).status, 400);
    assert.equal((await request(route, 'POST', { ...annotation, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', quote: 'wrong' })).status, 400);
    assert.equal((await request(route, 'POST', { ...annotation, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      anchor: { ...anchor, content_revision: 'stale' } })).status, 409);
    assert.equal((await request(route, 'POST', annotation, 'bob')).status, 404);
    assert.equal((await request(route, 'POST', annotation)).status, 201);
    assert.equal((await request(route, 'POST', annotation)).status, 200);
    assert.equal((await request(route, 'POST', { ...annotation, body: 'different' })).status, 409);
    const edited = await request(`${route}/${id}`, 'PATCH', { revision: 0, body: 'Edited', color: 'blue' });
    assert.equal(edited.status, 200);
    assert.equal((await edited.json()).revision, 1);
    assert.equal((await request(`${route}/${id}`, 'PATCH', { revision: 0, body: 'stale' })).status, 409);
    assert.equal((await request(route, 'POST', annotation)).status, 200, 'a retried create remains idempotent after edits');
    const book = (await db.query(`INSERT INTO reader_books (user_id, title, chapters)
      VALUES ($1, 'Book source', $2::jsonb) RETURNING id`, [alice, JSON.stringify([{ text: 'Book quotation' }])])).rows[0];
    await db.query(`INSERT INTO reader_book_notes (book_id, chapter, progress, quote, annotation_kind, body)
      VALUES ($1, 0, 0.2, 'Book quotation', 'note', 'Book note')`, [book.id]);
    let commonplace = await (await request('/commonplace?limit=1')).json();
    assert.equal(commonplace.items.length, 1);
    assert.equal(commonplace.next_offset, 1);
    commonplace = await (await request('/commonplace?search=Book%20note')).json();
    assert.equal(commonplace.items[0].source, 'book');
    assert.equal(commonplace.items[0].chapter, 0);
    assert.equal((await (await request('/commonplace', 'GET', undefined, 'bob')).json()).items.length, 0);
    const exported = await request('/commonplace/export?format=markdown');
    assert.match(exported.headers.get('content-disposition'), /commonplace\.md/);
    assert.match(await exported.text(), /Book quotation/);
    const jsonExport = await request('/commonplace/export?format=json');
    assert.equal((await jsonExport.json()).items.length, 2);
    assert.equal((await request(`/feeds/${feedId}`, 'PATCH', { fulltextPolicy: 'rss_only' })).status, 200);
    assert.equal((await request(`/entries/${entry.id}/full-text`, 'POST')).status, 409);
    assert.equal((await request(`/feeds/${feedId}`, 'PATCH', { fulltextPolicy: 'always', autoRefresh: true })).status, 200);
    page = '<html><head><meta name="author" content="Publisher author"><link rel="replies" href="/discussion"></head>' +
      '<body><article><p>Changed publisher body</p></article></body></html>';
    const before = pageRequests;
    await refreshDueFeeds({ pool, fetcher: async () => ({ url: feedUrl, ...feed }), resourceOpener, active: () => true, limit: 1 });
    assert.equal(pageRequests, before + 1);
    const detail = await (await request(`/entries/${entry.id}`)).json();
    assert.equal(detail.full_content, 'Changed publisher body');
    assert.equal(detail.author_name, 'Publisher author');
    assert.equal(detail.discussion_url, 'https://publisher.example/discussion');
    const stale = (await (await request(route)).json()).annotations[0];
    assert.equal(stale.anchor_stale, true);
    assert.equal((await request(route, 'POST', annotation)).status, 200, 'retry does not relocate an old anchor');
    assert.equal((await request(`/feeds/${feedId}`, 'PATCH', { fulltextPolicy: 'rss_only' })).status, 200);
    const feedOnly = await (await request(`/entries/${entry.id}`)).json();
    assert.equal(feedOnly.full_content, '');
    assert.equal(feedOnly.reading_content.revision, reading.revision);
    const listedFeedOnly = (await (await request('/entries?search=Changed')).json()).entries[0];
    assert.equal(listedFeedOnly.full_content, '');
    assert.equal(listedFeedOnly.reading_content.revision, reading.revision);
    assert.doesNotMatch(JSON.stringify(listedFeedOnly), /publisher\.example\/photo\.png/);
    assert.equal((await (await request(route)).json()).annotations[0].anchor_stale, false);
    assert.equal((await request(`/feeds/${feedId}`, 'PATCH', { fulltextPolicy: 'always' })).status, 200);
    const manualBefore = pageRequests;
    const manual = await (await request('/feeds', 'POST', { url: feedUrl })).json();
    assert.equal(manual.fulltext.attempted, 1);
    assert.equal(manual.fulltext.failures, 0);
    assert.equal(pageRequests, manualBefore + 1);
    const saved = await request('/entries/save-url', 'POST', { url: 'https://publisher.example/saved' });
    assert.equal(saved.status, 201);
    const savedResult = await saved.json();
    assert.equal(savedResult.state, 'extracted');
    const repeat = await (await request('/entries/save-url', 'POST', { url: 'https://publisher.example/saved' })).json();
    assert.equal(repeat.entry.id, savedResult.entry.id);
    const failed = await (await request('/entries/save-url', 'POST', { url: 'https://publisher.example/bad' })).json();
    assert.equal(failed.state, 'failed');
    assert.ok(failed.entry.fulltext_error);
    assert.equal((await (await request('/entries')).json()).entries.some(item => item.id === savedResult.entry.id), false);
    const listedSaved = (await (await request('/entries?search=Changed')).json()).entries.find(item => item.id === savedResult.entry.id);
    assert.ok(listedSaved);
    assert.equal(listedSaved.reading_content.revision, savedResult.entry.reading_content.revision);
    assert.doesNotMatch(JSON.stringify(listedSaved), /publisher\.example\/photo\.png/);
    assert.equal((await (await request('/edition')).json()).entries.some(item => item.id === savedResult.entry.id), false);
    const unsafe = await fetch(base.replace('/reader', '/reader-safe') + '/entries/save-url', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1/private' }),
    });
    assert.equal(unsafe.status, 400, 'private destinations are rejected before contacting them');
    assert.equal((await request(`${route}/${id}`, 'DELETE', { revision: 0 })).status, 409);
    assert.equal((await request(`${route}/${id}`, 'DELETE', { revision: 1 })).status, 200);
    assert.equal((await request(route, 'POST', annotation)).status, 409, 'replayed creates cannot resurrect deleted annotations');
    console.log('Reader articles: rich projection, ownership, anchors, Commonplace, policy and save URL passed');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
