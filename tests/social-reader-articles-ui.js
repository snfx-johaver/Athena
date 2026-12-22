'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter, parseFeed, saveFeed } = require('../social/reader');
const { assertReaderThemeAppearance } = require('./helpers/reader-theme-appearance');

async function main() {
  const db = new PGlite(), user = '11111111-1111-4111-8111-111111111111';
  let server, browser;
  try {
    await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
      CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);`);
    await db.exec(socialSchemaSection('READER'));
    await db.query('INSERT INTO social_users VALUES ($1, $2)', [user, 'fixture']);
    const pool = { query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
    const feedUrl = 'https://publisher.example/feed';
    const markup = `<h2>Heading</h2><p>First <em>😀highlight</em><br>line
      <a href="https://publisher.example/related">Related story</a></p><pre>\n\npre text</pre>
      ${Array.from({ length: 60 }, () => '<p>Long readable passage for measured pagination.</p>').join('')}`;
    const feed = parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'Synthetic Science Journal',
      items: [{ id: 'one', title: 'Article fixture', url: 'https://publisher.example/article', content_html: markup,
        date_published: '2025-02-01T00:00:00Z' },
      { id: 'two', title: 'Next fixture', url: 'https://publisher.example/next', content_text: 'Next body',
        date_published: '2025-01-01T00:00:00Z' },
      { id: 'long', title: 'The long road from a promising laboratory result to a treatment that actually helps patients: a conversation about evidence, uncertainty and the next generation of clinical trials',
        url: 'https://publisher.example/long', content_text: 'A synthetic report.',
        date_published: '2024-12-01T00:00:00Z' }] }), feedUrl);
    await saveFeed(pool, user, { ...feed, url: feedUrl });
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.get('/fixture', (_req, res) => res.type('html').send(`<!doctype html><html data-theme="light"><head>
      <meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui/styles/tokens.css">
      <link rel="stylesheet" href="/ui/styles/base.css"><link rel="stylesheet" href="/css/style.css">
      <link rel="stylesheet" href="/css/social-reader.css"><link rel="stylesheet" href="/css/social-reader-today.css">
      <link rel="stylesheet" href="/css/social-reader-watch.css"><link rel="stylesheet" href="/css/social-reader-books.css"></head><body><main id="reader"></main>
      <script>window.SNFXAccountScope='fixture';window.snfxRefreshCsrfToken=async()=> 'fixture';</script>
      <script src="/js/reader-media.js"></script><script src="/js/social-reader-edition.js"></script>
      <script src="/js/social-reader-today.js"></script>
      <script src="/js/social-reader-flow.js"></script><script src="/js/social-reader-story.js"></script>
      <script src="/js/social-reader-book-content.js"></script><script src="/js/social-reader-book-tools.js"></script>
      <script src="/js/social-reader-library.js"></script><script src="/js/social-reader.js"></script>
      <script>SNFXSocialReader.mount(document.querySelector('#reader'));</script></body></html>`));
    app.use('/social/api/reader', (req, res, next) => {
      req.session = { username: 'fixture' };
      if (req.method !== 'GET' && req.get('X-CSRF-Token') !== 'fixture') return res.status(403).json({ error: 'CSRF rejected.' });
      next();
    }, createReaderRouter({ getPool: () => pool, getUser: async () => ({ id: user }),
      fetcher: async url => ({ ...feed, url }),
      resourceOpener: async url => ({ url, response: new Response(
        url.endsWith('/bad') ? '<html><body>No article.</body></html>' : '<article><h1>Saved story</h1><p>Extracted article body.</p></article>',
        { headers: { 'content-type': 'text/html' } }), close: async () => {} }) }));
    app.use(express.static(path.join(__dirname, '../public'), { index: false }));
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const listing = await (await fetch(origin + '/social/api/reader/entries')).json();
    const article = listing.entries.find(item => item.title === 'Article fixture');
    assert.ok(article.reading_content.html);
    assert.equal(listing.entries[0].id, article.id);
    if (process.argv.includes('--headed-ui')) {
      const { chromium } = require('playwright-core');
      browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: false });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true });
      const page = await context.newPage(), errors = [], external = [];
      page.on('pageerror', error => errors.push(error.message));
      await context.route('**/*', route => {
        if (new URL(route.request().url()).origin !== origin) { external.push(route.request().url()); return route.abort(); }
        return route.continue();
      });
      await page.goto(origin + '/fixture');
      await page.locator('[data-view="all"]').first().click();
      await page.locator('[data-list-tools] summary').click();
      await page.locator('[data-display-options] [name="reader"]').selectOption('beside');
      await page.locator('[data-display-options] button').click();
      await page.getByText('View layout saved.').waitFor();
      const read = page.waitForResponse(response => response.url().endsWith(`/entries/${article.id}/read`)
        && response.request().method() === 'POST');
      await page.locator(`[data-entry="${article.id}"]`).first().click();
      assert.equal((await read).status(), 200);
      const root = page.locator('[data-story] [data-paragraph="rich:0"]');
      await root.waitFor();
      await assertReaderThemeAppearance(page, '[data-story] .reader-appearance');
      assert.equal(await root.textContent(), article.reading_content.paragraphs[0].text);
      assert.equal(await root.locator('em').textContent(), '😀highlight');
      const link = root.getByRole('link', { name: 'Related story' });
      assert.equal(await link.getAttribute('href'), 'https://publisher.example/related');
      assert.equal(await link.getAttribute('target'), '_blank');
      assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
      await link.evaluate(element => element.addEventListener('click', event => {
        event.preventDefault(); element.dataset.keyboardActivation = String(event.detail === 0);
      }));
      await link.focus();
      await page.keyboard.press('Enter');
      assert.equal(await link.getAttribute('data-keyboard-activation'), 'true');
      assert.equal(await page.locator('[data-entries]').isVisible(), true);
      await page.locator(`[data-entry="${listing.entries[1].id}"]`).first().click();
      await page.locator('[data-story] h4').getByText('Next fixture').waitFor();
      await page.locator(`[data-entry="${article.id}"]`).first().click();
      await root.waitFor();
      assert.equal(await root.locator('em').textContent(), '😀highlight');
      await page.locator('[data-back-headlines]').click();
      await db.query('UPDATE reader_entries SET is_read = false WHERE id = $1', [listing.entries[1].id]);
      await page.locator('[data-view="all"]').first().click();
      await page.locator(`[data-entry="${article.id}"]`).first().waitFor();
      if (!await page.locator('[data-list-tools]').evaluate(element => element.open)) await page.locator('[data-list-tools] summary').click();
      await page.locator('[data-display-options] [name="reader"]').selectOption('paged');
      await page.locator('[data-display-options] button').click();
      await page.getByText('View layout saved.').waitFor();
      await page.locator(`[data-entry="${article.id}"]`).first().click();
      await root.waitFor();
      await page.locator('[data-story] .reader-annotations summary').click();
      await page.evaluate(() => {
        const node = document.querySelector('[data-story] em').firstChild;
        const range = document.createRange();
        range.setStart(node, 0); range.setEnd(node, node.length);
        const selected = window.getSelection(); selected.removeAllRanges(); selected.addRange(range);
      });
      const created = page.waitForResponse(response => response.url().endsWith(`/entries/${article.id}/annotations`)
        && response.request().method() === 'POST', { timeout: 5000 });
      await page.locator('[data-story-note="highlight"]').click();
      try { assert.equal((await created).status(), 201); }
      catch (error) {
        console.error('Story status:', await page.locator('[data-status]').textContent(), 'selection:', await page.evaluate(() => getSelection().toString()), 'errors:', errors);
        throw error;
      }
      const note = (await db.query('SELECT id, quote, anchor FROM reader_story_annotations WHERE entry_id = $1', [article.id])).rows[0];
      assert.equal(note.quote, '😀highlight');
      assert.equal(article.reading_content.paragraphs[0].text.slice(note.anchor.start, note.anchor.end), note.quote);
      assert.equal(await page.evaluate(() => CSS.highlights.get('reader-story-yellow')?.size), 1);
      await page.locator('[data-story] .reader-appearance summary').click();
      const theme = page.waitForResponse(response => response.url().endsWith('/preferences') && response.request().method() === 'PATCH');
      await page.locator('[data-story] [data-flow-theme]').selectOption('dark');
      assert.equal((await theme).status(), 200);
      assert.equal(await page.locator('[data-story] em').evaluate(element =>
        getComputedStyle(element, '::highlight(reader-story-yellow)').color), 'rgb(20, 26, 34)');
      if (process.argv.includes('--capture')) await page.screenshot({ path: path.join(__dirname, '../.tmp/article-dark.png') });
      if (process.argv.includes('--capture')) {
        await page.locator('[data-story] .reader-appearance summary').click();
        await page.locator('[data-story] .reader-annotations summary').click();
        await page.screenshot({ path: path.join(__dirname, '../.tmp/article-dark-reading.png') });
        await page.locator('[data-story] .reader-annotations summary').click();
      }
      page.once('dialog', dialog => dialog.accept('A reminder'));
      const edited = page.waitForResponse(response => response.url().includes('/annotations/') && response.request().method() === 'PATCH');
      await page.locator('[data-story-edit]').click();
      assert.equal((await edited).status(), 200);
      await page.locator('[data-story-jump]').click();
      await page.locator('[data-view="commonplace"]').first().click();
      await page.locator('[data-commonplace-open]').waitFor();
      await page.locator('[data-commonplace-filter] select[name="source"]').selectOption('story');
      await page.locator('[data-commonplace-filter] select[name="kind"]').selectOption('highlight');
      const filtered = page.waitForResponse(response => response.url().includes('/commonplace?') &&
        response.url().includes('source=story') && response.url().includes('kind=highlight'));
      await page.locator('[data-commonplace-filter] button').click();
      assert.equal((await filtered).status(), 200);
      await page.waitForFunction(() => document.querySelector('[data-commonplace] a[href*="format=json"]')
        ?.getAttribute('href').includes('kind=highlight'));
      const exportUrl = await page.getByRole('link', { name: 'Export JSON' }).getAttribute('href');
      assert.match(exportUrl, /source=story/);
      assert.match(exportUrl, /kind=highlight/);
      const exported = await fetch(origin + exportUrl);
      assert.equal((await exported.json()).items[0].id, note.id);
      await page.locator('[data-commonplace-open]').first().click();
      await page.locator('[data-story] .reader-annotations summary').click();
      await page.locator('[data-story-delete]').waitFor();
      await db.query(`UPDATE reader_story_annotations SET anchor = jsonb_set(anchor, '{content_revision}', '"old-revision"')
        WHERE id = $1`, [note.id]);
      await page.locator('[data-view="commonplace"]').first().click();
      await page.getByText('Original passage changed; its anchor is stale.').waitFor();
      await page.locator('[data-commonplace-open]').first().click();
      await page.locator('[data-story] .reader-annotations summary').click();
      await page.locator('[data-story-jump]:disabled').waitFor();
      const removed = page.waitForResponse(response => response.url().includes('/annotations/') && response.request().method() === 'DELETE');
      await page.locator('[data-story-delete]').click();
      assert.equal((await removed).status(), 200);
      const latest = await (await fetch(`${origin}/social/api/reader/entries/${article.id}`)).json();
      const remote = await fetch(`${origin}/social/api/reader/entries/${article.id}/state`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture' },
        body: JSON.stringify({ revision: latest.revision, progress: 0.9,
          position: { paragraph_id: 'rich:0', offset: article.reading_content.paragraphs[0].text.length - 1,
            content_revision: article.reading_content.revision } }),
      });
      assert.equal(remote.status, 200);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.locator('[data-use-further]').click();
      assert.equal(await page.locator('[data-use-further]').count(), 0);
      await page.waitForFunction(() => {
        const label = document.querySelector('[data-story] [data-flow-label]')?.textContent || '';
        return /^Page (?:[2-9]|\d{2,}) of /.test(label);
      });
      const next = page.waitForResponse(response => response.url().endsWith(`/entries/${listing.entries[1].id}/read`)
        && response.request().method() === 'POST', { timeout: 30000 });
      for (let count = 0; count < 30 && (await page.locator('[data-story] h4').textContent()) !== 'Next fixture'; count++) {
        await page.locator('[data-story] [data-flow-turn="1"]').click();
        await page.waitForTimeout(100);
      }
      try { assert.equal((await next).status(), 200); }
      catch (error) {
        console.error('Navigation:', await page.locator('[data-story] h4').textContent(),
          await page.locator('[data-flow-label]').textContent(), await page.locator('[data-status]').textContent());
        throw error;
      }
      assert.equal(await page.locator('[data-story] h4').textContent(), 'Next fixture');
      page.once('dialog', dialog => dialog.accept('https://publisher.example/saved'));
      const saved = page.waitForResponse(response => response.url().endsWith('/entries/save-url')
        && response.request().method() === 'POST');
      await page.locator('[data-save-url]').click();
      assert.equal((await saved).status(), 201);
      await page.getByText('Extracted article body.', { exact: true }).waitFor();
      page.once('dialog', dialog => dialog.accept('https://publisher.example/bad'));
      const failedSave = page.waitForResponse(response => response.url().endsWith('/entries/save-url')
        && response.request().method() === 'POST');
      await page.locator('[data-save-url]').click();
      assert.equal((await (await failedSave).json()).state, 'failed');
      await page.locator('[data-status]').filter({ hasText: /article|extract/i }).waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('.reader-mobile-tabs [data-view="today"]').click();
      await page.waitForFunction(() => document.querySelector('[data-heading]')?.textContent === 'Today'
        && document.querySelector('[data-entries] [data-entry]'));
      assert.equal(await page.locator('[data-search]').isVisible(), false,
        'Phone Today must reserve the reading stage; corpus search remains in Feeds');
      let longHeadlineVisible = false;
      for (let index = 0; index < 10; index++) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const headline = await page.locator('[data-entries]').evaluate(entries => {
          const title = [...entries.querySelectorAll('strong')].find(node => node.textContent.startsWith('The long road'));
          if (!title) return null;
          const range = document.createRange();
          range.selectNodeContents(title);
          const text = range.getBoundingClientRect();
          const stage = document.querySelector('[data-reading]').getBoundingClientRect();
          return { top: text.top, bottom: text.bottom, left: text.left, right: text.right,
            stageTop: stage.top, stageBottom: stage.bottom, stageLeft: stage.left, stageRight: stage.right };
        });
        if (headline) {
          assert.ok(headline.top >= headline.stageTop - 2 && headline.bottom <= headline.stageBottom + 2
            && headline.left >= headline.stageLeft - 2 && headline.right <= headline.stageRight + 2,
          `Phone Today must leave room for the complete headline: ${JSON.stringify(headline)}`);
          longHeadlineVisible = true;
        }
        const advance = page.locator('[data-edition-bar] [data-position-step="1"]');
        if (await advance.isDisabled()) break;
        await advance.evaluate(button => button.click());
      }
      assert.equal(longHeadlineVisible, true, 'The geometry check must encounter the long edition headline');
      await db.query('UPDATE reader_entries SET progress = 0, reading_position = NULL WHERE id = $1', [article.id]);
      await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title, content, published_at)
        SELECT $1, 'touch-' || i, 'Touch fixture ' || i, 'Fixture text', '2024-01-01'::timestamptz - i * interval '1 day'
        FROM generate_series(1, 8) AS i`, [article.feed_id]);
      await page.locator('.reader-mobile-tabs [data-view="all"]').click();
      assert.equal(await page.locator('[data-search]').isVisible(), true,
        'Phone Feeds must retain working corpus search');
      const firstRow = page.locator('[data-entries] [data-entry]').first();
      await firstRow.waitFor();
      const pane = await page.locator('[data-reading]').evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width, height: rect.height,
          scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, viewportWidth: innerWidth };
      });
      assert.ok(pane.width >= 300 && pane.height >= 160 && pane.left >= 0 && pane.right <= pane.viewportWidth,
        `Rendered phone reading pane must fit: ${JSON.stringify(pane)}`);
      assert.ok(pane.scrollHeight > pane.clientHeight, `Pull starts in a scrollable pane: ${JSON.stringify(pane)}`);
      assert.match(await firstRow.evaluate(element => getComputedStyle(element).touchAction), /pan-y/);
      await firstRow.scrollIntoViewIfNeeded();
      await page.locator('[data-reading]').evaluate(element => { element.scrollTop = 0; });
      await page.evaluate(() => {
        window.touchEvidence = [];
        for (const type of ['pointercancel', 'touchend']) document.addEventListener(type, event => {
          if (event.target.closest('[data-entries]')) window.touchEvidence.push({ type, trusted: event.isTrusted });
        }, true);
      });
      const touchBox = await firstRow.boundingBox();
      const x = touchBox.x + touchBox.width / 2, y = touchBox.y + Math.min(touchBox.height / 2, 30);
      const cdp = await context.newCDPSession(page);
      const refreshed = page.waitForResponse(response => response.url().endsWith('/feeds')
        && response.request().method() === 'POST');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
      for (let step = 1; step <= 6; step++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + step * 20, id: 1 }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      assert.equal((await refreshed).status(), 200);
      await page.getByText('Feeds refreshed.').waitFor();
      const touchEvidence = await page.evaluate(() => window.touchEvidence);
      assert.ok(touchEvidence.some(event => event.type === 'pointercancel' && event.trusted), JSON.stringify(touchEvidence));
      assert.ok(touchEvidence.some(event => event.type === 'touchend' && event.trusted), JSON.stringify(touchEvidence));
      await cdp.detach();
      await page.locator('#reader-search').fill('Article fixture');
      await page.locator('[data-search] button[type="submit"]').click();
      await page.locator(`[data-entry="${article.id}"]`).first().click();
      await page.locator('[data-story] [data-flow-viewport]').waitFor();
      await page.waitForFunction(() => {
        const match = /^Page 1 of (\d+)$/.exec(document.querySelector('[data-story] [data-flow-label]')?.textContent || '');
        return match && Number(match[1]) > 1;
      });
      const footer = await page.evaluate(() => {
        const story = document.querySelector('[data-story]').getBoundingClientRect();
        const buttons = [...document.querySelectorAll('[data-story] [data-flow-turn]')].map(button => {
          const rect = button.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        });
        return { story: { top: story.top, bottom: story.bottom }, buttons, width: innerWidth, height: innerHeight };
      });
      assert.equal(footer.buttons.length, 2);
      for (const rect of footer.buttons) {
        assert.ok(rect.left >= 0 && rect.right <= footer.width && rect.top >= footer.story.top
          && rect.bottom <= footer.story.bottom && rect.bottom <= footer.height, JSON.stringify(footer));
      }
      assert.ok(Math.abs(footer.buttons[0].top - footer.buttons[1].top) < 1, JSON.stringify(footer));
      await page.evaluate(() => getSelection().removeAllRanges());
      const viewport = page.locator('[data-story] [data-flow-viewport]');
      await viewport.dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 400 });
      await viewport.dispatchEvent('pointermove', { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 400 });
      await viewport.dispatchEvent('pointerup', { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 400 });
      await page.waitForFunction(() => /^Page 2 of /.test(document.querySelector('[data-story] [data-flow-label]')?.textContent || ''));
      if (process.argv.includes('--capture')) await page.screenshot({ path: path.join(__dirname, '../.tmp/article-mobile.png') });
      await page.locator('[data-story] .reader-annotations summary').click();
      await page.evaluate(() => {
        const node = document.querySelector('[data-story] em').firstChild;
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      });
      const finalHighlight = page.waitForResponse(response => response.url().endsWith(`/entries/${article.id}/annotations`)
        && response.request().method() === 'POST');
      await page.locator('[data-story-note="highlight"]').click();
      assert.equal((await finalHighlight).status(), 201);
      assert.equal(await page.evaluate(() => CSS.highlights.get('reader-story-yellow')?.size), 1);
      await page.evaluate(() => SNFXSocialReader.stop());
      assert.equal(await page.evaluate(() => CSS.highlights.has('reader-story-yellow')), false,
        'unmount clears the global registry holding the previous account article ranges');
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      await context.close();
    }
    console.log('Reader article UI fixture passed' + (browser ? ' (headed browser)' : ' (API contract)'));
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
