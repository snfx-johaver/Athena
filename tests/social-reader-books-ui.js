'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter } = require('../social/reader');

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
  let server, browser;
  try {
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
      <link rel="stylesheet" href="/css/social-reader-books.css"><link rel="stylesheet" href="/css/social-reader-today.css"></head><body><main id="reader"></main>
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
    }, createReaderRouter({ getPool: () => pool, getUser: async () => ({ id: user }),
      resourceOpener: async () => { throw new Error('External requests are disabled.'); } }));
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
      assert.equal(await page.evaluate(() => CSS.highlights.get('reader-book-highlights')?.size), 0);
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
      await page.locator('summary').filter({ hasText: 'Book details' }).click();
      await page.locator('[data-book-metadata] input[name="title"]').fill('Edited fixture');
      await page.locator('[data-book-metadata] textarea[name="authors"]').fill('New Author');
      await page.locator('[data-book-metadata] input[name="series"]').fill('A series');
      const savedMetadata = page.waitForResponse(result => result.url().endsWith(`/books/${book.id}`) && result.request().method() === 'PATCH');
      await page.locator('[data-book-metadata] button').click();
      assert.equal((await savedMetadata).status(), 200);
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
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    }
    console.log('Books UI fixture passed' + (browser ? ' with mounted headed browser' : ' (API contracts)'));
  } finally {
    await browser?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
