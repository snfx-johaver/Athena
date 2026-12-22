'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter, openPublicResource } = require('../social/reader');
const { parseCatalog, parseDefinitions, providerUrl } = require('../social/readerBookProviders');
const { assertReaderThemeAppearance } = require('./helpers/reader-theme-appearance');

function anchorVisible(anchor) {
  const viewport = document.querySelector('[data-flow-viewport]');
  const paragraph = [...viewport.querySelectorAll('[data-paragraph]')].find(node => node.dataset.paragraph === anchor.paragraph_id);
  if (!paragraph) return false;
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  let remaining = anchor.start, node;
  while ((node = walker.nextNode())) { if (remaining < node.length) break; remaining -= node.length; }
  if (!node) return false;
  const range = document.createRange(); range.setStart(node, remaining); range.setEnd(node, Math.min(remaining + 1, node.length));
  const rect = range.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
  return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 && rect.top < bounds.bottom && rect.bottom > bounds.top;
}

async function keyboardMenuCase(page) {
  await page.locator('[data-edition-count]').waitFor();
  await page.locator('[data-today-menu] > summary').click();
  await page.locator('[data-today-group="history"] > summary').click();
  const beforeMenu = await page.locator('[data-edition-count]').textContent();
  await page.locator('[data-reading]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('[data-edition-count]').textContent(), beforeMenu,
    'visible edition menus inhibit page shortcuts');
  await page.locator('[data-today-menu] > summary').click();
  const hiddenDetails = await page.locator('[data-today-group="history"]').evaluate(node => ({
    open: node.open, ancestorOpen: node.closest('[data-today-menu]').open, rects: node.getClientRects().length,
  }));
  assert.equal(hiddenDetails.open, true);
  assert.equal(hiddenDetails.ancestorOpen, false);
  assert.ok(hiddenDetails.rects > 0, 'control: Edge reports a rectangle for the hidden nested details');
  await page.evaluate(() => {
    const menu = document.createElement('div');
    menu.id = 'fixture-visible-menu'; menu.setAttribute('role', 'menu'); menu.textContent = 'Visible menu';
    document.querySelector('[data-reading]').append(menu);
  });
  await page.locator('[data-reading]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('[data-edition-count]').textContent(), beforeMenu,
    'a visible ARIA menu inhibits page shortcuts');
  await page.evaluate(() => {
    document.querySelector('#fixture-visible-menu').remove();
    const dialog = document.createElement('dialog');
    dialog.id = 'fixture-open-dialog'; dialog.textContent = 'Open dialog'; document.body.append(dialog); dialog.show();
  });
  await page.locator('[data-reading]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('[data-edition-count]').textContent(), beforeMenu,
    'a visible dialog inhibits page shortcuts');
  await page.evaluate(() => document.querySelector('#fixture-open-dialog').remove());
  await page.locator('[data-reading]').focus();
  await page.keyboard.press('ArrowRight');
  assert.notEqual(await page.locator('[data-edition-count]').textContent(), beforeMenu,
    'a nested open details under a closed menu must not inhibit page shortcuts');
}

function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const file = Buffer.from(name), data = Buffer.from(value), checksum = crc32(data);
    const header = Buffer.alloc(30), directory = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6);
    header.writeUInt32LE(checksum, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(file.length, 26);
    directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt16LE(0x800, 8);
    directory.writeUInt32LE(checksum, 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(file.length, 28); directory.writeUInt32LE(offset, 42);
    local.push(header, file, data); central.push(directory, file); offset += header.length + file.length + data.length;
  }
  const table = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(table.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, table, end]);
}

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const chapter = `<html><body><h1 id="start">Opening</h1><p>Hello &amp; <em>😀world</em><br/>again.</p><pre>
Preformatted
line &amp; text</pre><p><a href="two.xhtml#part">Next chapter</a><img src="pic.png" alt="Cover"/></p>
${Array.from({ length: 60 }, (_, index) => `<p>Passage ${index}: ${'A calm reading sentence. '.repeat(8)}</p>`).join('')}</body></html>`;
const epub = zip([
  ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>'],
  ['OEBPS/book.opf', `<package><metadata><title>Rich fixture</title><creator>Fixture Author</creator><meta name="cover" content="pic"/></metadata>
    <manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
    <item id="three" href="three.xhtml" media-type="application/xhtml+xml"/><item id="pic" href="pic.png" media-type="image/png"/></manifest><spine><itemref idref="one"/><itemref idref="two"/><itemref idref="three"/></spine></package>`],
  ['OEBPS/one.xhtml', chapter],
  ['OEBPS/two.xhtml', '<html><body><h1 id="part">Second</h1><p>Another chapter.</p></body></html>'],
  ['OEBPS/three.xhtml', '<html><body><img src="pic.png" alt="Illustration"/></body></html>'],
  ['OEBPS/pic.png', image],
]);

async function main() {
  const db = new PGlite(), user = '11111111-1111-4111-8111-111111111111';
  const providerCalls = [];
  const delayed = new Map(['delayed', 'delayedfailure', 'delayedview', 'delayedstop'].map(word => {
    const gate = {};
    gate.started = new Promise(resolve => { gate.start = resolve; });
    gate.released = new Promise(resolve => { gate.release = resolve; });
    return [word, gate];
  }));
  const catalog = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
    <title>Fixture catalog</title><link rel="next" type="application/atom+xml" href="/next"/>
    <entry><title>Rich fixture</title><author><name>Fixture Author</name></author>
      <link rel="http://opds-spec.org/acquisition/open-access" type="application/epub+zip" href="/book.epub"/></entry>
    <entry><title>Paid book</title><link rel="http://opds-spec.org/acquisition/buy"
      type="application/epub+zip" href="/paid.epub"/></entry>
    <entry><title>Priced book</title><link rel="http://opds-spec.org/acquisition/open-access"
      type="application/epub+zip" href="/priced.epub"><opds:price>5</opds:price></link></entry></feed>`;
  const resourceOpener = async url => {
    providerCalls.push(url);
    if (url === 'https://dictionary.example/unreachable') throw new Error('test network failure');
    const pending = delayed.get(url.split('/').pop());
    if (pending) { pending.start(); await pending.released; }
    const fixtures = {
      'https://catalog.example/opds': [catalog, 'application/atom+xml'],
      'https://catalog.example/next': [JSON.stringify({ metadata: { title: 'Page two' }, publications: [] }), 'application/opds+json'],
      'https://catalog.example/book.epub': [epub, 'application/epub+zip'],
      'https://dictionary.example/hello': [JSON.stringify([{ meanings: [{ partOfSpeech: 'interjection',
        definitions: [{ definition: 'A greeting.', example: 'Hello there.' }] }] }]), 'application/json'],
      'https://dictionary.example/Hello': [JSON.stringify([{ meanings: [{ partOfSpeech: 'interjection',
        definitions: [{ definition: 'A greeting.', example: 'Hello there.' }] }] }]), 'application/json'],
      'https://dictionary.example/delayed': [JSON.stringify([{ meanings: [{ partOfSpeech: 'noun',
        definitions: [{ definition: 'Late result.' }] }] }]), 'application/json'],
      'https://dictionary.example/delayedview': [JSON.stringify([{ meanings: [{ partOfSpeech: 'noun',
        definitions: [{ definition: 'Late result.' }] }] }]), 'application/json'],
      'https://dictionary.example/delayedstop': [JSON.stringify([{ meanings: [{ partOfSpeech: 'noun',
        definitions: [{ definition: 'Late result.' }] }] }]), 'application/json'],
      'https://dictionary.example/oversize': [Buffer.alloc(256 * 1024 + 1), 'application/json'],
    };
    const fixture = fixtures[url];
    return { response: fixture ? new Response(fixture[0], { headers: { 'content-type': fixture[1] } })
      : new Response('', { status: 404 }), url, close: async () => {} };
  };
  let server, browser;
  try {
    assert.equal(providerUrl('https://user:pass@example.com/'), false);
    assert.equal(providerUrl('https://dictionary.example/{word}', true), true);
    assert.equal(providerUrl('https://dictionary.example/word', true), false);
    assert.throws(() => parseCatalog('<!DOCTYPE feed><feed/>', 'https://catalog.example/'), /Invalid/);
    assert.throws(() => parseDefinitions('{}'), /unsupported/);
    const grouped = parseCatalog(JSON.stringify({ metadata: { title: 'Grouped catalog' }, groups: [
      { navigation: [{ title: 'Browse', href: '/browse', type: 'application/opds+json' }] },
      { publications: [{ metadata: { title: 'Open book' }, links: [{ href: '/open.epub',
        type: 'application/epub+zip', rel: 'http://opds-spec.org/acquisition/open-access' }] }] },
    ] }), 'https://catalog.example/opds');
    assert.equal(grouped.navigation[0].url, 'https://catalog.example/browse');
    assert.equal(grouped.books[0].acquisition_url, 'https://catalog.example/open.epub');
    await assert.rejects(() => openPublicResource('http://127.0.0.1/'), /public/);
    let redirectFetches = 0;
    await assert.rejects(() => openPublicResource('https://catalog.example/', {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      fetchImpl: async () => { redirectFetches++; return new Response(null, { status: 302,
        headers: { location: 'http://127.0.0.1/' } }); },
    }), /redirected to an invalid address/);
    assert.equal(redirectFetches, 1);
    await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
      CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);`);
    await db.exec(socialSchemaSection('READER'));
    await db.query('INSERT INTO social_users (id, session_username) VALUES ($1, $2)', [user, 'fixture']);
    const pool = { query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.get('/fixture', (_req, res) => res.type('html').send(`<!doctype html><html data-theme="light"><head>
      <meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui/styles/tokens.css">
      <link rel="stylesheet" href="/ui/styles/base.css"><link rel="stylesheet" href="/css/social-reader.css">
      <link rel="stylesheet" href="/css/social-reader-books.css"><link rel="stylesheet" href="/css/social-reader-today.css">
      <link rel="stylesheet" href="/css/social-reader-watch.css"></head><body><main id="reader"></main>
      <script>window.SNFXAccountScope='${'a'.repeat(64)}';window.snfxRefreshCsrfToken=async()=> 'fixture';</script>
      <script src="/reader-offline/storage.js"></script>
      <script src="/js/reader-media.js"></script><script src="/js/social-reader-edition.js"></script>
      <script src="/js/social-reader-today.js"></script>
      <script src="/js/social-reader-flow.js"></script><script src="/js/social-reader-book-content.js"></script>
      <script src="/js/social-reader-book-tools.js"></script><script src="/js/social-reader-library.js"></script>
      <script src="/js/social-reader.js"></script><script>SNFXSocialReader.mount(document.querySelector('#reader'));</script></body></html>`));
    app.use('/social/api/reader', (req, res, next) => {
      req.session = { authenticated: true, username: 'fixture', createdAt: Date.now() };
      if (req.method !== 'GET' && req.get('X-CSRF-Token') !== 'fixture') return res.status(403).json({ error: 'CSRF rejected.' });
      next();
    }, createReaderRouter({ getPool: () => pool, getUser: async () => ({ id: user }), resourceOpener }));
    app.use(express.static(path.join(__dirname, '../public'), { index: false }));
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const imported = await fetch(origin + '/social/api/reader/books', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture' }, body: JSON.stringify({ epub: epub.toString('base64') }) });
    assert.equal(imported.status, 201);
    const book = await imported.json();
    const response = await fetch(`${origin}/social/api/reader/books/${book.id}`);
    assert.equal(response.status, 200);
    const detail = await response.json();
    assert.ok(detail.chapters[0].reading_content.paragraphs.some(item => item.text.includes('😀world')));
    assert.ok(detail.cover_url);
    const post = (url, body) => fetch(origin + '/social/api/reader' + url, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture' }, body: JSON.stringify(body) });
    assert.equal((await post('/books/provider/catalog', {})).status, 409);
    assert.equal((await post('/books/provider/dictionary', { word: 'hello' })).status, 409);
    assert.deepEqual(providerCalls, []);
    if (process.argv.includes('--headed-ui')) {
      const { chromium } = require('playwright-core');
      browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: false });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage(), errors = [], external = [];
      page.on('pageerror', error => errors.push(error.message));
      await context.route('**/*', route => {
        if (new URL(route.request().url()).origin !== origin) { external.push(route.request().url()); return route.abort(); }
        return route.continue();
      });
      await page.goto(origin + '/fixture');
      await keyboardMenuCase(page);
      if (process.argv.includes('--keyboard-only')) {
        assert.deepEqual(errors, []);
        console.log('Reader nested-menu keyboard fixture passed');
        return;
      }
      const secondImport = await fetch(origin + '/social/api/reader/books', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture' }, body: JSON.stringify({ epub: epub.toString('base64') }) });
      assert.equal(secondImport.status, 201);
      const offlineBook = await secondImport.json();
      const offlineDetail = await (await fetch(`${origin}/social/api/reader/books/${offlineBook.id}`)).json();
      await page.evaluate(async book => {
        await window.SNFXReaderOffline.setActive(window.SNFXAccountScope);
        const registration = await navigator.serviceWorker.register('/reader-offline/sw.js', { scope: '/reader-offline/' });
        const worker = registration.installing || registration.waiting || registration.active;
        if (worker.state !== 'activated') await new Promise((resolve, reject) => {
          worker.addEventListener('statechange', () => {
            if (worker.state === 'activated') resolve();
            else if (worker.state === 'redundant') reject(new Error('Offline worker installation failed.'));
          });
        });
        await window.SNFXReaderOffline.saveBook(window.SNFXAccountScope, book);
      }, offlineDetail);
      await context.setOffline(true);
      const offlinePage = await context.newPage(), requests = [];
      offlinePage.on('request', request => requests.push(request.url()));
      await offlinePage.goto(origin + '/reader-offline/index.html');
      await offlinePage.reload();
      await offlinePage.getByRole('button', { name: 'Book: Rich fixture' }).click();
      await offlinePage.locator('[data-chapter-text] em').waitFor();
      await offlinePage.waitForFunction(() => document.querySelector('[data-chapter-text] img')?.naturalWidth > 0);
      assert.match(await offlinePage.locator('[data-chapter-text] img').getAttribute('src'), /^blob:/);
      assert.equal(requests.some(url => url.includes('/social/api/reader/books/')), false,
        'offline rich rendering never requests book assets');
      await offlinePage.evaluate(() => {
        const node = document.querySelector('[data-chapter-text] em').firstChild;
        const range = document.createRange();
        range.setStart(node, 0); range.setEnd(node, node.length);
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      });
      await offlinePage.locator('[data-note="highlight"]').click();
      await offlinePage.getByText('1 change waiting to sync.').waitFor();
      const offlinePending = await offlinePage.evaluate(() => window.SNFXReaderOffline.list('a'.repeat(64), 'pending'));
      const savedAnchor = offlinePending[0].body.anchor;
      assert.equal(offlinePending[0].body.quote, '😀world');
      assert.equal(offlineDetail.chapters[0].reading_content.paragraphs.find(row => row.id === savedAnchor.paragraph_id)
        .text.slice(savedAnchor.start, savedAnchor.end), '😀world');
      await offlinePage.waitForFunction(() => CSS.highlights.get('reader-book-highlights')?.size === 1);
      const highlightStyle = await offlinePage.locator('[data-chapter-text]').evaluate(node => ({
        background: getComputedStyle(node, '::highlight(reader-book-highlights)').backgroundColor,
        color: getComputedStyle(node, '::highlight(reader-book-highlights)').color,
      }));
      assert.equal(highlightStyle.background, 'rgba(231, 184, 99, 0.533)');
      assert.equal(highlightStyle.color, 'rgb(41, 42, 41)');
      offlinePage.once('dialog', dialog => dialog.accept('Offline edit'));
      await offlinePage.getByRole('button', { name: 'Edit note' }).click();
      await offlinePage.getByText('2 changes waiting to sync.').waitFor();
      await offlinePage.getByRole('button', { name: 'Bookmark', exact: true }).click();
      await offlinePage.getByText('3 changes waiting to sync.').waitFor();
      offlinePage.once('dialog', dialog => dialog.accept());
      await offlinePage.getByRole('button', { name: 'Delete note' }).last().click();
      await offlinePage.getByText('4 changes waiting to sync.').waitFor();
      await offlinePage.waitForFunction(() => /Page 1 of ([2-9]|[1-9]\d+)/.test(document.querySelector('[data-flow-label]')?.textContent));
      await offlinePage.getByRole('button', { name: 'Next page' }).click();
      await offlinePage.getByText('5 changes waiting to sync.').waitFor();
      let progressChange = (await offlinePage.evaluate(() => window.SNFXReaderOffline.list('a'.repeat(64), 'pending')))
        .filter(change => change.kind === 'book').sort((a, b) => b.body.revision - a.body.revision)[0];
      assert.ok(progressChange.body.position?.paragraph_id, 'page turn saves a canonical content anchor');
      await offlinePage.getByRole('button', { name: 'Bookmark', exact: true }).click();
      await offlinePage.getByText('6 changes waiting to sync.').waitFor();
      const bookmark = (await offlinePage.evaluate(() => window.SNFXReaderOffline.list('a'.repeat(64), 'pending')))
        .find(change => change.kind === 'note' && change.body.kind === 'bookmark' && change.body.anchor?.start > 0).body;
      assert.ok(bookmark.anchor?.start > 0, 'bookmark captures the visible page anchor');
      await offlinePage.setViewportSize({ width: 1100, height: 760 });
      await offlinePage.addStyleTag({ content: '.book-content { font-size: 1.3rem; }' });
      await offlinePage.locator(`[data-note-open="${bookmark.id}"]`).click();
      await offlinePage.getByText('7 changes waiting to sync.').waitFor();
      await offlinePage.waitForFunction(anchorVisible, bookmark.anchor);
      const restored = (await offlinePage.evaluate(() => window.SNFXReaderOffline.list('a'.repeat(64), 'pending')))
        .filter(change => change.kind === 'book').sort((a, b) => b.body.revision - a.body.revision)[0];
      assert.deepEqual(restored.body.position, { paragraph_id: bookmark.anchor.paragraph_id,
        offset: bookmark.anchor.start, content_revision: bookmark.anchor.content_revision });
      offlinePage.once('dialog', dialog => dialog.accept());
      await offlinePage.locator(`[data-note-open="${bookmark.id}"]`).locator('..').getByRole('button', { name: 'Delete note' }).click();
      await offlinePage.getByText('8 changes waiting to sync.').waitFor();
      await offlinePage.locator(`[data-note-open="${offlinePending[0].body.id}"]`).click();
      await offlinePage.getByText('9 changes waiting to sync.').waitFor();
      await offlinePage.waitForFunction(anchorVisible, savedAnchor);
      await offlinePage.evaluate(({ bookId, assetId }) =>
        window.SNFXReaderOffline.removeMedia('a'.repeat(64), 'book-asset', `${bookId}:${assetId}`),
      { bookId: offlineBook.id, assetId: offlineDetail.assets[0].id });
      await offlinePage.getByRole('button', { name: 'Book: Rich fixture' }).click();
      await offlinePage.getByText('1 book image(s) unavailable offline.').waitFor();
      await offlinePage.locator('[data-epub-chapter="1"]').evaluate(node => node.click());
      await offlinePage.getByRole('heading', { name: 'Second' }).waitFor();
      progressChange = (await offlinePage.evaluate(() => window.SNFXReaderOffline.list('a'.repeat(64), 'pending')))
        .filter(change => change.kind === 'book').sort((a, b) => b.body.revision - a.body.revision)[0];
      assert.equal(progressChange.body.chapter, 1);
      assert.equal(progressChange.body.position.content_revision, offlineDetail.chapters[1].reading_content.revision);
      await context.setOffline(false);
      await page.locator('[data-offline-sync]').click();
      await page.getByText('10 offline changes synced.').waitFor();
      await page.locator('[data-offline-sync]').click();
      await page.getByText('No offline changes to sync.').waitFor();
      const persistedRows = (await db.query('SELECT quote, anchor, body FROM reader_book_notes WHERE book_id=$1', [offlineBook.id])).rows;
      assert.equal(persistedRows.length, 1);
      const persisted = persistedRows[0];
      assert.equal(persisted.quote, '😀world');
      assert.equal(persisted.body, 'Offline edit');
      assert.deepEqual(persisted.anchor, savedAnchor);
      assert.deepEqual((await db.query('SELECT reading_position FROM reader_books WHERE id=$1', [offlineBook.id])).rows[0].reading_position,
        progressChange.body.position);
      await context.setOffline(true);
      await offlinePage.reload();
      await offlinePage.getByRole('button', { name: 'Book: Rich fixture' }).click();
      offlinePage.once('dialog', dialog => dialog.accept('Conflicting edit'));
      await offlinePage.getByRole('button', { name: 'Edit note' }).click();
      await offlinePage.getByText('1 change waiting to sync.').waitFor();
      offlinePage.once('dialog', dialog => dialog.accept());
      await offlinePage.getByRole('button', { name: 'Delete note' }).click();
      await offlinePage.getByText('2 changes waiting to sync.').waitFor();
      await db.query("UPDATE reader_book_notes SET body='Remote change', revision=revision+1 WHERE book_id=$1", [offlineBook.id]);
      await context.setOffline(false);
      for (let attempt = 0; attempt < 2; attempt++) {
        const conflict = page.waitForResponse(response => response.url().includes(`/books/${offlineBook.id}/notes/`)
          && response.request().method() === 'PATCH');
        await page.locator('[data-offline-sync]').click();
        assert.equal((await conflict).status(), 409);
        await page.getByText('0 synced; 2 retained offline:', { exact: false }).waitFor();
      }
      assert.equal((await offlinePage.evaluate(() => window.SNFXReaderOffline.list('a'.repeat(64), 'pending'))).length, 2);
      assert.equal((await db.query('SELECT body FROM reader_book_notes WHERE book_id=$1', [offlineBook.id])).rows[0].body,
        'Remote change', 'a conflicting predecessor blocks the dependent delete');
      await offlinePage.close();
      assert.equal((await fetch(`${origin}/social/api/reader/books/${offlineBook.id}`, {
        method: 'DELETE', headers: { 'X-CSRF-Token': 'fixture' },
      })).status, 200);
      await page.evaluate(id => window.SNFXReaderOffline.remove('a'.repeat(64), 'book', id), offlineBook.id);
      await page.locator('[data-view="books"]').first().click();
      await page.locator(`[data-library-open="${book.id}"]`).waitFor();
      if (process.argv.includes('--capture')) await page.screenshot({ path: path.join(__dirname, '../.tmp/books-library.png') });
      await page.locator(`[data-library-open="${book.id}"]`).click();
      await page.locator('[data-book-chapter] [data-epub-paragraph="0"]').waitFor();
      await assertReaderThemeAppearance(page, '[data-book-chapter] .book-appearance');
      const parity = await page.locator('[data-book-chapter] [data-paragraph]').evaluateAll(nodes =>
        nodes.map(node => ({ id: node.dataset.paragraph, text: node.textContent })));
      const expected = detail.chapters[0].reading_content.paragraphs;
      assert.equal(parity.length, expected.length);
      for (const item of parity) assert.equal(item.text, expected.find(row => row.id === item.id).text);
      assert.equal(await page.locator('[data-book-chapter] img').getAttribute('src'), detail.cover_url);
      if (process.argv.includes('--capture')) await page.screenshot({ path: path.join(__dirname, '../.tmp/books-reading.png') });
      const failures = await page.evaluate(({ chapter, book }) => {
        const probe = document.createElement('div'), content = window.SNFXReaderBookContent;
        const result = [];
        for (const changed of [
          { ...chapter, html: chapter.html.replace('Hello', 'Wrong') },
          { ...chapter, html: chapter.html.replace('<p ', '<p onclick="bad()" ') },
        ]) {
          try { content.render(probe, changed, book); result.push(false); }
          catch { result.push(true); }
        }
        return result;
      }, { chapter: detail.chapters[0], book: detail });
      assert.deepEqual(failures, [true, true]);
      assert.equal((await db.query('SELECT revision FROM reader_books WHERE id=$1', [book.id])).rows[0].revision, 0);
      await page.locator('summary').filter({ hasText: 'Bookmarks & notes' }).click();
      await page.evaluate(() => {
        const node = document.querySelector('[data-book-chapter] em').firstChild;
        const range = document.createRange();
        range.setStart(node, 0); range.setEnd(node, node.length);
        const selected = window.getSelection(); selected.removeAllRanges(); selected.addRange(range);
      });
      const savedNote = page.waitForResponse(result => result.url().endsWith(`/books/${book.id}/notes`) && result.request().method() === 'POST');
      await page.locator('[data-book-note="highlight"]').click();
      assert.equal((await savedNote).status(), 201);
      const note = (await db.query('SELECT quote, anchor FROM reader_book_notes WHERE book_id=$1', [book.id])).rows[0];
      assert.equal(note.quote, '😀world');
      assert.equal(note.anchor.paragraph_id, 'epub:0');
      assert.equal(detail.chapters[0].reading_content.paragraphs.find(item => item.id === note.anchor.paragraph_id)
        .text.slice(note.anchor.start, note.anchor.end), note.quote);
      assert.equal(await page.evaluate(() => CSS.highlights.get('reader-book-highlights')?.size), 1);
      await page.locator('[data-view="commonplace"]').first().click();
      await page.locator('[data-commonplace-filter] select[name="source"]').selectOption('book');
      await page.locator('[data-commonplace-filter] button').click();
      await page.locator('[data-commonplace-open][data-source="book"]').click();
      await page.locator('[data-book-chapter] [data-epub-paragraph="0"]').waitFor();
      assert.equal(await page.locator('[data-book] h4').textContent(), 'Rich fixture');
      assert.equal(await page.evaluate(() => CSS.highlights.get('reader-book-highlights')?.size), 1);
      await page.locator('summary').filter({ hasText: 'Bookmarks & notes' }).click();
      page.once('dialog', dialog => dialog.accept('A reminder'));
      const edited = page.waitForResponse(result => result.url().includes('/notes/') && result.request().method() === 'PATCH');
      await page.locator('[data-edit-note]').click();
      assert.equal((await edited).status(), 200);
      assert.equal((await db.query('SELECT body FROM reader_book_notes WHERE book_id=$1', [book.id])).rows[0].body, 'A reminder');
      await page.locator('summary').filter({ hasText: 'Bookmarks & notes' }).click();
      const removed = page.waitForResponse(result => result.url().includes('/notes/') && result.request().method() === 'DELETE');
      await page.locator('[data-delete-note]').click();
      assert.equal((await removed).status(), 200);
      assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM reader_book_notes WHERE book_id=$1', [book.id])).rows[0].count), 0);
      await page.waitForFunction(() => CSS.highlights.get('reader-book-highlights')?.size === 0);
      await page.evaluate(() => {
        const now = performance.now.bind(performance);
        Object.defineProperty(performance, 'now', { configurable: true, value: () => now() + 36000 });
      });
      await page.locator('[data-book-chapter] [data-flow-turn="1"]').click();
      await page.waitForFunction(() => Number(document.querySelector('[data-book-progress]').value) > 0);
      await page.getByText('At your current pace:', { exact: false }).waitFor();
      const stored = (await db.query('SELECT reading_position FROM reader_books WHERE id=$1', [book.id])).rows[0].reading_position;
      assert.ok(stored.paragraph_id && stored.content_revision);
      await page.locator('[data-books-back]').click();
      await page.locator(`[data-library-open="${book.id}"]`).click();
      await page.waitForSelector('[data-book-chapter] [data-paragraph]');
      assert.deepEqual((await db.query('SELECT reading_position FROM reader_books WHERE id=$1', [book.id])).rows[0].reading_position, stored);
      await page.setViewportSize({ width: 820, height: 900 });
      await page.locator('.book-appearance summary').click();
      const columns = page.waitForResponse(result => result.url().endsWith('/preferences') && result.request().method() === 'PATCH');
      await page.locator('[data-flow-columns]').selectOption('one');
      assert.equal((await columns).status(), 200);
      assert.deepEqual((await db.query('SELECT reading_position FROM reader_books WHERE id=$1', [book.id])).rows[0].reading_position, stored);
      const dark = page.waitForResponse(result => result.url().endsWith('/preferences') && result.request().method() === 'PATCH');
      await page.locator('[data-book-lights]').click();
      assert.equal((await dark).status(), 200);
      assert.equal(await page.locator('[data-book-chapter] [data-flow-viewport]').getAttribute('data-color'), 'black');
      await page.locator('summary').filter({ hasText: 'Search this book' }).click();
      await page.locator('[data-book-search] input').fill('Another chapter');
      await page.locator('[data-book-search] button').click();
      const jumped = page.waitForResponse(result => result.url().endsWith(`/books/${book.id}/progress`));
      await page.locator('[data-book-match="0"]').click();
      assert.equal((await jumped).status(), 200);
      assert.equal((await db.query('SELECT chapter FROM reader_books WHERE id=$1', [book.id])).rows[0].chapter, 1);
      await page.locator('summary').filter({ hasText: 'Contents' }).click();
      const tocJump = page.waitForResponse(result => result.url().endsWith(`/books/${book.id}/progress`));
      await page.locator('[data-book-toc="0"]').click();
      assert.equal((await tocJump).status(), 200);
      const fragmentJump = page.waitForResponse(result => result.url().endsWith(`/books/${book.id}/progress`));
      await page.locator('[data-epub-chapter="1"]').evaluate(node => node.click());
      assert.equal((await fragmentJump).status(), 200);
      const fragmentPosition = (await db.query('SELECT chapter, reading_position FROM reader_books WHERE id=$1', [book.id])).rows[0];
      assert.equal(fragmentPosition.chapter, 1);
      assert.ok(fragmentPosition.reading_position.paragraph_id);
      const next = page.waitForResponse(result => result.url().endsWith(`/books/${book.id}/progress`));
      await page.locator('[data-book-next]').click();
      assert.equal((await next).status(), 200);
      await page.locator('[data-book-chapter] img').waitFor();
      assert.equal(await page.locator('[data-book-chapter] [data-epub-paragraph="0"]').textContent(), '');
      await page.waitForFunction(() => document.querySelector('[data-status]').textContent !== 'Working…');
      await page.locator('summary').filter({ hasText: 'Book details' }).click();
      await page.locator('[data-book-metadata] input[name="title"]').fill('Edited fixture');
      await page.locator('[data-book-metadata] textarea[name="authors"]').fill('New Author');
      await page.locator('[data-book-metadata] input[name="series"]').fill('A series');
      assert.equal(await page.locator('[data-book-metadata]').evaluate(form => form.checkValidity()), true);
      const savedMetadata = page.waitForResponse(result => result.url().endsWith(`/books/${book.id}`) && result.request().method() === 'PATCH',
        { timeout: 8000 }).catch(() => null);
      await page.locator('[data-book-metadata] button').click();
      const metadataResult = await savedMetadata;
      assert.ok(metadataResult, `Metadata save was not sent: ${await page.locator('[data-status]').textContent()}; page errors: ${errors.join('; ')}`);
      assert.equal(metadataResult.status(), 200);
      assert.equal((await db.query('SELECT title FROM reader_books WHERE id=$1', [book.id])).rows[0].title, 'Edited fixture');
      await db.query('UPDATE reader_books SET revision=revision+1 WHERE id=$1', [book.id]);
      await page.locator('summary').filter({ hasText: 'Book details' }).click();
      await page.locator('[data-book-metadata] input[name="title"]').fill('Stale edit');
      const conflict = page.waitForResponse(result => result.url().endsWith(`/books/${book.id}`) && result.request().method() === 'PATCH');
      await page.locator('[data-book-metadata] button').click();
      assert.equal((await conflict).status(), 409);
      await page.getByText('Book changed on another device. Reload before saving.').waitFor();
      await page.locator('[data-books-back]').click();
      await page.locator('summary').filter({ hasText: 'Manage collections' }).click();
      await page.locator('[data-collection-create] input').fill('Favorites');
      const created = page.waitForResponse(result => result.url().endsWith('/books/collections') && result.request().method() === 'POST');
      await page.locator('[data-collection-create] button').click();
      assert.equal((await created).status(), 201);
      await page.locator(`[data-library-open="${book.id}"]`).click();
      await page.locator('summary').filter({ hasText: 'Book details' }).click();
      const member = page.waitForResponse(result => result.url().endsWith('/books') && result.request().method() === 'POST');
      await page.locator('[data-book-collection]').check();
      assert.equal((await member).status(), 200);
      assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM reader_book_collection_items WHERE book_id=$1', [book.id])).rows[0].count), 1);
      await page.locator('[data-books-back]').click();
      await page.evaluate(async () => {
        const current = await (await fetch('/social/api/reader/preferences')).json();
        const response = await fetch('/social/api/reader/preferences', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture' },
          body: JSON.stringify({ revision: current.revision, changes: { today: { evening: true } } }),
        });
        if (!response.ok) throw new Error(await response.text());
      });
      await page.locator('[data-library-goal] input').fill('12');
      const goal = page.waitForResponse(result => result.url().endsWith('/preferences') && result.request().method() === 'PATCH');
      await page.locator('[data-library-goal] button').click();
      assert.equal((await goal).status(), 200);
      assert.equal((await db.query('SELECT preferences FROM reader_preferences WHERE user_id=$1', [user])).rows[0].preferences.books.annual_goal, 12);
      await page.locator('[data-view="today"]').first().click();
      await page.locator('[data-today-menu] > summary').click();
      await page.locator('[data-today-group="options"] > summary').click();
      assert.equal(await page.locator('[data-today-options] [name="evening"]').isChecked(), true,
        'Books preferences refresh Today values as well as the shared revision');
      await page.locator('[data-today-options] [name="weekend"]').check();
      const todaySaved = page.waitForResponse(result => result.url().endsWith('/preferences') && result.request().method() === 'PATCH');
      await page.locator('[data-today-options] button[type="submit"]').click();
      assert.equal((await todaySaved).status(), 200);
      assert.equal((await db.query('SELECT preferences FROM reader_preferences WHERE user_id=$1', [user])).rows[0].preferences.today.evening, true);
      for (let index = 0; index < 25; index++) {
        await db.query(`INSERT INTO reader_books (user_id,title,chapters) VALUES ($1,$2,$3::jsonb)`,
          [user, `Shelf book ${index}`, JSON.stringify([{ title: 'Chapter', text: 'Plain text.' }])]);
      }
      await page.locator('[data-view="books"]').first().click();
      await page.locator('[data-library-more]').click();
      await page.waitForFunction(() => document.querySelectorAll('[data-library-open]').length === 26);
      assert.equal(await page.locator('[data-library-open]').count(), 26);
      await page.locator('[data-library-filters] input[name="search"]').fill('Edited fixture');
      await page.locator('[data-library-filters] button').click();
      await page.waitForFunction(() => document.querySelectorAll('[data-library-open]').length === 1);
      assert.equal(await page.locator('[data-library-open] strong').textContent(), 'Edited fixture');
      await page.setViewportSize({ width: 390, height: 844 });
      assert.ok(await page.locator('[data-library-open]').first().isVisible());
      if (process.argv.includes('--capture')) await page.screenshot({ path: path.join(__dirname, '../.tmp/books-mobile.png') });
      await page.locator('[data-library-filters] input[name="search"]').fill('Shelf book 0');
      await page.locator('[data-library-filters] button').click();
      await page.waitForFunction(() => document.querySelector('[data-library-open] strong')?.textContent === 'Shelf book 0');
      await page.locator('[data-library-open]').first().click();
      await page.getByText('Plain text.', { exact: true }).waitFor();
      await page.locator('summary').filter({ hasText: 'English dictionary' }).click();
      await page.getByText('English dictionary is not configured.', { exact: false }).waitFor();
      await page.locator('[data-books-back]').click();
      await page.locator('[data-provider-settings] summary').click();
      await page.locator('[data-provider-form] [name="catalog"]').fill('https://catalog.example/opds');
      await page.locator('[data-provider-form] [name="dictionary"]').fill('https://dictionary.example/{word}');
      const savedProviders = page.waitForResponse(result => result.url().endsWith('/preferences') && result.request().method() === 'PATCH');
      await page.locator('[data-provider-form] button').click();
      assert.equal((await savedProviders).status(), 200);
      await page.locator('[data-catalog-panel] summary').click();
      const openedCatalog = page.waitForResponse(result => result.url().endsWith('/books/provider/catalog'));
      await page.locator('[data-catalog-root]').click();
      assert.equal((await openedCatalog).status(), 200);
      await page.getByText('Fixture catalog', { exact: true }).waitFor();
      assert.equal(await page.locator('[data-catalog-import]').count(), 1);
      const pageTwo = page.waitForResponse(result => result.url().endsWith('/books/provider/catalog'));
      await page.locator('[data-catalog-page="0"]').click();
      assert.equal((await pageTwo).status(), 200);
      await page.getByText('Page two', { exact: true }).waitFor();
      await page.locator('[data-catalog-root]').click();
      await page.getByText('Fixture catalog', { exact: true }).waitFor();
      const importedCatalog = page.waitForResponse(result => result.url().endsWith('/books/provider/catalog/import'));
      await page.locator('[data-catalog-import="0"]').click();
      const importedResponse = await importedCatalog;
      assert.equal(importedResponse.status(), 201);
      const importedBook = await importedResponse.json();
      await page.locator('[data-book-chapter] [data-epub-paragraph="0"]').waitFor();
      assert.equal(await page.locator('[data-book-chapter] img').count(), 1);
      await page.locator('summary').filter({ hasText: 'English dictionary' }).click();
      await page.evaluate(() => {
        const node = [...document.querySelectorAll('[data-book-chapter] p')]
          .map(element => element.firstChild).find(child => child?.nodeValue?.startsWith('Hello'));
        const range = document.createRange();
        range.setStart(node, 0); range.setEnd(node, 5);
        window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
      });
      await page.locator('[data-book-dictionary-selection]').click();
      assert.equal(await page.locator('[data-book-dictionary] input').inputValue(), 'Hello');
      const lookup = page.waitForResponse(result => result.url().endsWith('/books/provider/dictionary'));
      await page.locator('[data-book-dictionary] button[type="submit"], [data-book-dictionary] button:not([type])').click();
      assert.equal((await lookup).status(), 200);
      await page.getByText('A greeting.', { exact: true }).waitFor();
      await page.locator('[data-book-dictionary] input').fill('missing');
      const failedLookup = page.waitForResponse(result => result.url().endsWith('/books/provider/dictionary'));
      await page.locator('[data-book-dictionary] button[type="submit"], [data-book-dictionary] button:not([type])').click();
      assert.equal((await failedLookup).status(), 502);
      await page.getByText('Provider returned HTTP 404.', { exact: true }).waitFor();
      assert.equal(await page.getByText('A greeting.', { exact: true }).count(), 0);
      for (const word of ['delayed', 'delayedfailure']) {
        await page.locator('[data-book-dictionary] input').fill(word);
        const lateResponse = page.waitForResponse(result => result.url().endsWith('/books/provider/dictionary'));
        await page.locator('[data-book-dictionary] button[type="submit"], [data-book-dictionary] button:not([type])').click();
        await delayed.get(word).started;
        await page.locator('[data-books-back]').click();
        await page.locator('[data-book-library]').waitFor({ state: 'visible' });
        delayed.get(word).release();
        assert.equal((await lateResponse).status(), word === 'delayed' ? 200 : 502);
        await page.waitForTimeout(250);
        assert.equal(await page.locator('[data-book]').isHidden(), true);
        assert.equal(await page.getByText('Late result.', { exact: true }).count(), 0);
        assert.doesNotMatch(await page.locator('[data-status]').textContent(), /Provider returned|Cannot read|Working/);
        await page.locator('[data-library-filters] input[name="search"]').fill('');
        await page.locator('[data-library-filters] button').click();
        await page.locator(`[data-library-open="${importedBook.id}"]`).click();
        await page.locator('summary').filter({ hasText: 'English dictionary' }).click();
      }
      await page.locator('[data-book-dictionary] input').fill('delayedview');
      const switchedLookup = page.waitForResponse(result => result.url().endsWith('/books/provider/dictionary'),
        { timeout: 10000 }).catch(() => null);
      await page.locator('[data-book-dictionary] button[type="submit"], [data-book-dictionary] button:not([type])').click();
      await delayed.get('delayedview').started;
      await page.locator('[data-view="today"]').last().click({ timeout: 5000 });
      await page.locator('[data-view="books"]').last().click({ timeout: 5000 });
      delayed.get('delayedview').release();
      const switchedResponse = await switchedLookup;
      assert.ok(switchedResponse, 'View-switch lookup did not return');
      assert.equal(switchedResponse.status(), 200);
      await page.waitForTimeout(250);
      assert.equal(await page.getByText('Late result.', { exact: true }).count(), 0);
      assert.equal(await page.locator('[data-book] details').filter({ hasText: 'English dictionary' }).getAttribute('open'), null);
      assert.doesNotMatch(await page.locator('[data-status]').textContent(), /Provider returned|Cannot read|Working/);
      await page.evaluate(async () => {
        const current = await (await fetch('/social/api/reader/preferences')).json();
        const response = await fetch('/social/api/reader/preferences', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture' },
          body: JSON.stringify({ revision: current.revision, changes: { books: { catalog_url: '' } } }),
        });
        if (!response.ok) throw new Error(await response.text());
      });
      await page.locator('[data-books-back]').click();
      await page.getByText('OPDS catalog is not configured.', { exact: true }).waitFor();
      assert.equal(await page.getByText('Fixture catalog', { exact: true }).count(), 0);
      await page.locator(`[data-library-open="${importedBook.id}"]`).click();
      await page.locator('summary').filter({ hasText: 'English dictionary' }).click();
      await page.locator('[data-book-dictionary] input').fill('delayedstop');
      const stoppedLookup = page.waitForEvent('requestfailed', request => request.url().endsWith('/books/provider/dictionary'));
      await page.locator('[data-book-dictionary] button[type="submit"], [data-book-dictionary] button:not([type])').click();
      await delayed.get('delayedstop').started;
      await page.evaluate(() => SNFXSocialReader.stop());
      delayed.get('delayedstop').release();
      assert.ok((await stoppedLookup).failure());
      await page.waitForTimeout(250);
      assert.equal(await page.locator('#reader').textContent(), '');
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    }
    const current = await (await fetch(origin + '/social/api/reader/preferences')).json();
    const configured = await fetch(origin + '/social/api/reader/preferences', { method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture' },
      body: JSON.stringify({ revision: current.revision, changes: { books: {
        catalog_url: 'https://catalog.example/opds', dictionary_url: 'https://dictionary.example/{word}' } } }) });
    assert.equal(configured.status, 200);
    assert.equal((await post('/books/provider/catalog', { url: 'https://elsewhere.example/' })).status, 400);
    assert.equal((await post('/books/provider/catalog/import',
      { acquisition_url: 'https://catalog.example/paid.epub' })).status, 400);
    assert.equal((await post('/books/provider/catalog/import',
      { acquisition_url: 'https://catalog.example/priced.epub' })).status, 400);
    assert.equal((await post('/books/provider/dictionary', { word: 'two words' })).status, 400);
    assert.equal((await post('/books/provider/dictionary', { word: 'missing' })).status, 502);
    assert.equal((await post('/books/provider/dictionary', { word: 'oversize' })).status, 413);
    const unavailable = await post('/books/provider/dictionary', { word: 'unreachable' });
    assert.equal(unavailable.status, 502);
    assert.match((await unavailable.json()).error, /could not be reached/);
    assert.ok(!providerCalls.includes('https://catalog.example/paid.epub'));
    assert.ok(!providerCalls.includes('https://catalog.example/priced.epub'));
    if (!browser) {
      const acquired = await post('/books/provider/catalog/import', { acquisition_url: 'https://catalog.example/book.epub' });
      assert.equal(acquired.status, 201);
      const acquiredBook = await acquired.json();
      const acquiredDetail = await (await fetch(`${origin}/social/api/reader/books/${acquiredBook.id}`)).json();
      assert.deepEqual(acquiredDetail.chapters, detail.chapters);
      assert.equal(acquiredDetail.assets.length, detail.assets.length);
      assert.deepEqual((await (await post('/books/provider/dictionary', { word: 'hello' })).json()).definitions,
        [{ part: 'interjection', definition: 'A greeting.', example: 'Hello there.' }]);
    }
    console.log('Books UI fixture passed' + (browser ? ' with mounted headed browser' : ' (API contracts)'));
  } finally {
    await browser?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
