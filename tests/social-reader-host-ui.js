'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter, parseFeed, saveFeed } = require('../social/reader');

async function assertEditionHeadline(page) {
  const result = await page.locator('[data-entries] .reader-headline strong').evaluate(title => {
    const box = element => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    const range = document.createRange();
    range.selectNodeContents(title);
    const card = title.closest('.reader-headline');
    const section = title.closest('.reader-section');
    const bounds = [card, document.querySelector('[data-reading]'), ...(section ? [section] : [])].map(box);
    bounds.push({ left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    const overlays = ['.frost-orb', '.frost-orb-label', '#nav .nav-controls']
      .map(selector => document.querySelector(selector))
      .filter(element => element && getComputedStyle(element).visibility !== 'hidden'
        && getComputedStyle(element).display !== 'none').map(box);
    const lines = [...range.getClientRects()].map(rect => {
      const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
        hit: !!hit && (hit === title || title.contains(hit)) };
    });
    const image = card.querySelector('.reader-artwork img');
    const imageBounds = image && box(image);
    const visibleImage = imageBounds && bounds.every(bound => imageBounds.bottom > bound.top && imageBounds.top < bound.bottom
      && imageBounds.right > bound.left && imageBounds.left < bound.right);
    return { text: title.textContent, bounds, overlays, lines,
      image: image && { complete: image.complete, width: image.naturalWidth, visible: visibleImage } };
  });
  assert.ok(result.lines.length > 1, `Expected a multiline headline: ${JSON.stringify(result)}`);
  for (const line of result.lines) {
    for (const bound of result.bounds) {
      assert.ok(line.left >= bound.left - 1 && line.right <= bound.right + 1
        && line.top >= bound.top - 1 && line.bottom <= bound.bottom + 1,
      `Headline must fit its card and visible reading area: ${JSON.stringify(result)}`);
    }
    for (const overlay of result.overlays) {
      assert.ok(line.right <= overlay.left || line.left >= overlay.right
        || line.bottom <= overlay.top || line.top >= overlay.bottom,
      `Headline must not be covered by host controls: ${JSON.stringify(result)}`);
    }
    assert.ok(line.hit, `Headline text must receive pointer hits: ${JSON.stringify(result)}`);
  }
  assert.ok(result.image?.complete && result.image.width > 0 && result.image.visible,
    `Expected loaded artwork on the edition card: ${JSON.stringify(result)}`);
}

async function revealEditionCard(page) {
  const section = page.locator('.reader-section');
  const dimensions = await section.evaluate(element => ({
    remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
    top: element.scrollTop,
  }));
  if (dimensions.remaining <= 1) return;
  const rect = await section.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + 20);
  await page.mouse.wheel(0, 1000);
  await page.waitForFunction(previous => document.querySelector('.reader-section').scrollTop > previous, dimensions.top);
}

async function assertHostLayout(page, today = true) {
  const result = await page.evaluate(checkToday => {
    const box = element => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const visible = element => element && getComputedStyle(element).visibility !== 'hidden'
      && getComputedStyle(element).display !== 'none' && element.getBoundingClientRect().height > 0;
    const overlays = ['.frost-orb', '.frost-orb-label', '#nav .nav-controls']
      .map(selector => document.querySelector(selector)).filter(visible).map(box);
    const targets = [
      checkToday ? document.querySelector('.reader-headline strong') : null,
      document.querySelector('[data-position]'),
      ...document.querySelectorAll('.reader-mobile-tabs button'),
    ].filter(visible).map(element => {
      const rect = box(element);
      const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
      return { name: element.textContent.trim(), rect, hit: !!hit && (element === hit || element.contains(hit)) };
    });
    const controls = [...document.querySelectorAll('.frost-orb-cloud, .frost-orb .frost-speaker-mute, .frost-orb .frost-mic-mute, #nav .nav-controls button')]
      .filter(visible).map(element => {
        const rect = box(element);
        const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
        return { name: element.getAttribute('aria-label') || element.className, rect,
          hit: !!hit && (element === hit || element.contains(hit)) };
      });
    return { targets, overlays, controls, width: innerWidth, height: innerHeight };
  }, today);
  assert.ok(result.targets.length >= (today ? 7 : 5), JSON.stringify(result));
  for (const target of result.targets) {
    assert.ok(target.hit, `Reader target must receive pointer hits: ${JSON.stringify(target)}`);
    assert.ok(target.rect.left >= 0 && target.rect.right <= result.width
      && target.rect.top >= 0 && target.rect.bottom <= result.height, JSON.stringify(target));
    for (const overlay of result.overlays) {
      assert.ok(target.rect.right <= overlay.left || target.rect.left >= overlay.right
        || target.rect.bottom <= overlay.top || target.rect.top >= overlay.bottom,
      `Reader target intersects a floating control: ${JSON.stringify({ target, overlay })}`);
    }
  }
  assert.equal(result.controls.length, 9, JSON.stringify(result.controls));
  for (const control of result.controls) {
    assert.ok(control.hit, `Floating control must receive pointer hits: ${JSON.stringify(control)}`);
    assert.ok(control.rect.left >= 0 && control.rect.right <= result.width
      && control.rect.top >= 0 && control.rect.bottom <= result.height, JSON.stringify(control));
  }
}

async function main() {
  const db = new PGlite();
  const user = '11111111-1111-4111-8111-111111111111';
  let server, browser;
  try {
    await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
      CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);`);
    await db.exec(socialSchemaSection('READER'));
    await db.query('INSERT INTO social_users VALUES ($1, $2)', [user, 'fixture']);
    const pool = { query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
    const feedUrl = 'https://publisher.example/feed';
    const longHeadlines = [
      'Researchers map a changing coastline as communities prepare for stronger storms and rising seas in the decades ahead',
      'The long road from a promising laboratory result to a treatment that actually helps patients: a conversation about evidence, uncertainty and the next generation of clinical trials',
      'Inside the international effort to restore fragile forests while protecting the people and wildlife that depend on them',
    ];
    const feed = parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'Fixture source',
      items: Array.from({ length: 25 }, (_, i) => ({ id: String(i),
        title: longHeadlines[i] || `Synthetic headline number ${i} about the natural world`,
        url: `https://publisher.example/${i}`, content_text: 'A readable story for the edition',
        image: i < longHeadlines.length ? 'https://publisher.example/landscape.webp' : undefined,
        date_published: new Date(Date.UTC(2026, 11, 25 - i, 10)).toISOString() })) }), feedUrl);
    await saveFeed(pool, user, { ...feed, url: feedUrl });
    const app = express();
    app.use(express.json());
    app.get('/api/settings/public', (_req, res) => res.json({ siteTimeZone: 'UTC', siteTimeFormat: '24',
      defaults: { theme: 'dark', frostMicEnabled: false } }));
    app.get('/api/content', (_req, res) => res.json({ authenticated: true, productModules: { social: { enabled: true } },
      sections: [{ id: 'social', label: 'Social', visible: true, authOnly: true, sortOrder: 1 }] }));
    app.get('/api/posts', (_req, res) => res.json([]));
    app.get('/api/auth/check', (_req, res) => res.json({ authenticated: true, accountScope: 'fixture' }));
    app.get('/api/csrf', (_req, res) => res.json({ token: 'fixture' }));
    app.get('/api/ai/config', (_req, res) => res.json({ nativeAgentModeEnabled: false }));
    app.use('/social/api/reader', (req, _res, next) => { req.session = { username: 'fixture' }; next(); },
      createReaderRouter({ getPool: () => pool, getUser: async () => ({ id: user }), fetcher: async () => ({ ...feed, url: feedUrl }),
        resourceOpener: async () => ({ response: new Response(fs.readFileSync(path.join(__dirname, '../public/images/fox-nature.webp')),
          { headers: { 'content-type': 'image/webp' } }), close: async () => {} }) }));
    app.use(express.static(path.join(__dirname, '../public')));
    app.use('/api', (_req, res) => res.status(404).json({ error: 'fixture unavailable' }));
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const listing = await (await fetch(origin + '/social/api/reader/entries')).json();
    assert.equal(listing.entries.length, 25);
    assert.equal(listing.entries.filter(entry => entry.has_image).length, longHeadlines.length);
    if (process.argv.includes('--headed-ui')) {
      const { chromium } = require('playwright-core');
      browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: false });
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' });
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      // The public page's CDN animation library is intentionally unavailable in this offline fixture.
      await context.addInitScript(() => {
        window.gsap = { from() {}, to() {}, fromTo() {}, set() {},
          utils: { toArray: selector => Array.from(document.querySelectorAll(selector)) } };
        window.ScrollTrigger = { create() {}, refresh() {}, getAll: () => [] };
      });
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => document.querySelector('#loader').classList.add('hidden'));
      await page.locator('.frost-orb.frost-hologram-mounted').waitFor({ state: 'visible' });
      const preferences = await page.evaluate(() => ['frost:muted', 'frost:audio-muted']
        .map(key => localStorage.getItem(key)));
      await page.locator('#menuBtn').click();
      await page.locator('#mobileMenu a[href="#social"]').click();
      await page.locator('[data-social-view="reader"]').click();
      await page.locator('.reader-frame').scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.body.classList.contains('reader-mobile-visible')
        && document.querySelector('.reader-headline strong'));
      await page.waitForTimeout(500);
      // A negative control proves that the real widgets occlude Reader without the integration.
      const baselineOverlap = await page.evaluate(() => {
        document.body.classList.remove('reader-mobile-visible');
        const tabs = document.querySelector('.reader-mobile-tabs').getBoundingClientRect();
        return ['.frost-orb', '#nav .nav-controls'].some(selector => {
          const overlay = document.querySelector(selector).getBoundingClientRect();
          return tabs.right > overlay.left && tabs.left < overlay.right && tabs.bottom > overlay.top && tabs.top < overlay.bottom;
        });
      });
      assert.equal(baselineOverlap, true, 'The fixture must reproduce the original overlap');
      await page.evaluate(() => document.body.classList.add('reader-mobile-visible'));
      await page.waitForTimeout(600);
      await page.locator('[data-reading]').focus();
      await page.evaluate(() => {
        const details = document.createElement('details');
        details.id = 'reader-keyboard-blocker';
        details.open = true;
        details.style.cssText = 'position:fixed;top:12000px;left:10px;width:200px;transition:none';
        details.innerHTML = '<summary>Unrelated module</summary><p>Open offscreen content</p>';
        document.body.append(details);
      });
      const offscreen = await page.locator('#reader-keyboard-blocker').evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { rects: element.getClientRects().length, top: rect.top, viewport: innerHeight };
      });
      assert.ok(offscreen.rects && offscreen.top > offscreen.viewport, JSON.stringify(offscreen));
      assert.equal(await page.evaluate(() => document.activeElement.matches('[data-reading]')), true);
      await page.keyboard.press('ArrowRight');
      await page.waitForSelector('.reader-section-cards .reader-headline', { timeout: 3000 });
      await page.keyboard.press('Home');
      await page.waitForSelector('.reader-edition-cover', { timeout: 3000 });
      await page.evaluate(() => {
        const style = document.querySelector('#reader-keyboard-blocker').style;
        style.top = '10px'; style.left = '12000px';
      });
      await page.keyboard.press('ArrowRight');
      await page.waitForSelector('.reader-section-cards .reader-headline', { timeout: 3000 });
      const sectionLabel = await page.locator('[data-position-label]').textContent();
      await page.evaluate(() => { document.querySelector('#reader-keyboard-blocker').style.left = '10px'; });
      await page.keyboard.press('Home');
      assert.equal(await page.locator('[data-position-label]').textContent(), sectionLabel,
        'An on-screen open details element must block Home');
      await page.evaluate(() => { document.querySelector('#reader-keyboard-blocker').style.left = '12000px'; });
      await page.keyboard.press('Home');
      await page.waitForSelector('.reader-edition-cover', { timeout: 3000 });
      const labelBeforeBlock = await page.locator('[data-position-label]').textContent();
      for (const kind of ['details', 'menu', 'dialog', 'summary-details', 'partially-clipped', 'fixed-escape']) {
        await page.evaluate(value => {
          document.querySelector('#reader-keyboard-blocker')?.remove();
          const wrapper = document.createElement('div');
          wrapper.id = 'reader-keyboard-blocker';
          wrapper.style.cssText = 'position:fixed;top:10px;left:10px;z-index:99999;transition:none';
          if (value === 'details') wrapper.innerHTML = '<details open><summary>Visible details</summary>Content</details>';
          if (value === 'menu') wrapper.innerHTML = '<div role="menu">Visible menu</div>';
          if (value === 'dialog') wrapper.innerHTML = '<dialog open style="position:static">Visible dialog</dialog>';
          if (value === 'summary-details') {
            wrapper.innerHTML = '<details><summary>Closed outer details<details open><summary>Visible nested details</summary>Content</details></summary>Hidden content</details>';
          }
          if (value === 'partially-clipped') {
            wrapper.style.cssText += ';overflow:hidden;width:120px;height:20px';
            wrapper.innerHTML = '<details open style="position:absolute;top:10px"><summary>Partially visible</summary>Content</details>';
          }
          if (value === 'fixed-escape') {
            wrapper.style.cssText = 'overflow:hidden;width:1px;height:1px';
            wrapper.innerHTML = '<details open style="position:fixed;top:10px;left:10px;z-index:99999"><summary>Visible fixed details</summary>Content</details>';
          }
          document.body.append(wrapper);
        }, kind);
        const blocker = page.locator('#reader-keyboard-blocker').locator(
          kind === 'menu' ? '[role="menu"]' : kind === 'dialog' ? 'dialog' : 'details[open]');
        assert.equal(await blocker.isVisible(), true, `${kind} control must be visible`);
        const bounds = await blocker.boundingBox();
        assert.ok(bounds.x < 390 && bounds.x + bounds.width > 0 && bounds.y < 844 && bounds.y + bounds.height > 0,
          `${kind} control must intersect the viewport: ${JSON.stringify(bounds)}`);
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('[data-position-label]').textContent(), labelBeforeBlock,
          `Visible ${kind} must block Reader keyboard navigation`);
      }
      for (const kind of ['visibility', 'opacity', 'closed-details', 'clipped']) {
        await page.evaluate(value => {
          document.querySelector('#reader-keyboard-blocker').remove();
          const wrapper = document.createElement('div');
          wrapper.id = 'reader-keyboard-blocker';
          wrapper.style.cssText = 'position:fixed;top:10px;left:10px;transition:none';
          if (value === 'visibility') wrapper.style.visibility = 'hidden';
          if (value === 'opacity') wrapper.style.opacity = '0';
          if (value === 'clipped') wrapper.style.cssText += ';overflow:hidden;width:20px;height:20px';
          wrapper.innerHTML = value === 'closed-details'
            ? '<details><summary>Closed outer details</summary><details open><summary>Hidden nested details</summary>Content</details></details>'
            : `<details open ${value === 'clipped' ? 'style="position:absolute;top:100px"' : ''}><summary>Hidden details</summary>Content</details>`;
          document.body.append(wrapper);
        }, kind);
        if (kind === 'clipped') {
          const geometry = await page.locator('#reader-keyboard-blocker details').evaluate(element => {
            const rect = element.getBoundingClientRect(), parent = element.parentElement.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom, parentBottom: parent.bottom, viewport: innerHeight };
          });
          assert.ok(geometry.top < geometry.viewport && geometry.bottom > 0 && geometry.top > geometry.parentBottom,
            `The clipped control must intersect the viewport but not its parent: ${JSON.stringify(geometry)}`);
        }
        await page.keyboard.press('ArrowRight');
        await page.waitForSelector('.reader-section-cards .reader-headline', { timeout: 3000 });
        await page.keyboard.press('Home');
        await page.waitForSelector('.reader-edition-cover', { timeout: 3000 });
      }
      await page.evaluate(() => document.querySelector('#reader-keyboard-blocker').remove());
      for (const width of [390, 320, 280]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForTimeout(600);
        await assertHostLayout(page);
        await page.locator('[data-reading]').focus();
        await page.keyboard.press('Home');
        await page.waitForSelector('.reader-edition-cover .reader-artwork img');
        await page.waitForFunction(() => document.querySelector('.reader-edition-cover img')?.naturalWidth > 0);
        await assertEditionHeadline(page);
        if (width === 390) {
          await page.locator('.reader-edition-cover .reader-cover strong').evaluate(element => {
            element.style.position = 'relative'; element.style.top = '400px';
          });
          await assert.rejects(assertEditionHeadline(page), /Headline must fit|Headline must not be covered|Headline text/);
          await page.locator('.reader-edition-cover .reader-cover strong').evaluate(element => {
            element.style.position = ''; element.style.top = '';
          });
          await assertEditionHeadline(page);
        }
        await page.locator('[data-reading]').focus();
        await page.keyboard.press('ArrowRight');
        await page.waitForSelector('.reader-section-cards .reader-headline');
        await page.waitForFunction(() => document.querySelector('.reader-section-cards img')?.naturalWidth > 0);
        await revealEditionCard(page);
        await assertHostLayout(page);
        await assertEditionHeadline(page);
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.reader-section-cards .reader-headline strong')
          ?.textContent.includes('long road'));
        await page.waitForFunction(() => document.querySelector('.reader-section-cards img')?.naturalWidth > 0);
        await revealEditionCard(page);
        await assertHostLayout(page);
        await assertEditionHeadline(page);
        await page.keyboard.press('Home');
        await page.waitForSelector('.reader-edition-cover');
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('.reader-frame').scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await page.evaluate(() => window.scrollBy(0, -100));
      await page.waitForTimeout(600);
      await assertHostLayout(page);
      for (const view of ['all', 'listen', 'watch', 'books', 'today']) {
        const tab = page.locator(`.reader-mobile-tabs [data-view="${view}"]`);
        await tab.click();
        await page.waitForFunction(value => document.querySelector(`.reader-mobile-tabs [data-view="${value}"]`)
          ?.getAttribute('aria-current') === 'page', view);
        await page.waitForTimeout(300);
        await assertHostLayout(page, view === 'today');
      }
      await page.waitForSelector('.reader-headline strong');
      await assertHostLayout(page);
      await page.locator('.frost-orb-cloud').click();
      await page.locator('.frost-panel.open').waitFor({ state: 'visible' });
      await page.locator('.frost-close-btn').click();
      await page.waitForFunction(() => !document.querySelector('.frost-panel').classList.contains('open'));
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForFunction(() => !document.body.classList.contains('reader-mobile-visible'));
      await page.locator('.reader-frame').scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.body.classList.contains('reader-mobile-visible'));
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(500);
      const desktop = await page.evaluate(() => {
        const sizes = () => ['.frost-orb', '#nav .nav-controls', '.reader-stage'].map(selector => {
          const element = document.querySelector(selector);
          const rect = element.getBoundingClientRect();
          return [rect.width, rect.height, getComputedStyle(element).paddingBottom];
        });
        const active = sizes();
        document.body.classList.remove('reader-mobile-visible');
        return { active, inactive: sizes() };
      });
      assert.deepEqual(desktop.active, desktop.inactive, 'Reader must not change desktop geometry');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('#menuBtn').click();
      await page.locator('#mobileMenu a[href="#social"]').click();
      await page.locator('[data-social-view="insights"]').click();
      await page.waitForFunction(() => !document.body.classList.contains('reader-mobile-visible'));
      assert.deepEqual(await page.evaluate(() => ['frost:muted', 'frost:audio-muted']
        .map(key => localStorage.getItem(key))), preferences);
      // Exercise the real classic launcher as well, without loading the hologram module.
      await page.route('**/js/frost/Frost.js?*', route => route.abort());
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => document.querySelector('#loader').classList.add('hidden'));
      await page.locator('.frost-orb:not(.frost-hologram-mounted)').waitFor({ state: 'visible' });
      await page.locator('#menuBtn').click();
      await page.locator('#mobileMenu a[href="#social"]').click();
      await page.locator('[data-social-view="reader"]').click();
      await page.locator('.reader-frame').scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.body.classList.contains('reader-mobile-visible')
        && document.querySelector('.reader-headline strong'));
      await page.waitForTimeout(600);
      await assertHostLayout(page);
      await page.locator('.frost-orb-label i').evaluate(element => {
        element.textContent = 'A longer voice invitation remains visible while reading';
      });
      await page.waitForTimeout(600);
      await assertHostLayout(page);
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('Reader host fixture passed' + (browser ? ' (headed browser)' : ' (API contract)'));
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
