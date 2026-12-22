'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter, parseFeed, saveFeed } = require('../social/reader');

async function assertHostLayout(page, today = true) {
  const result = await page.evaluate(() => {
    const box = element => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const visible = element => element && getComputedStyle(element).visibility !== 'hidden'
      && getComputedStyle(element).display !== 'none' && element.getBoundingClientRect().height > 0;
    const overlays = ['.frost-orb', '.frost-orb-label', '#nav .nav-controls']
      .map(selector => document.querySelector(selector)).filter(visible).map(box);
    const targets = [
      document.querySelector('.reader-headline strong'),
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
  });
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
    const feed = parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'Fixture source',
      items: Array.from({ length: 25 }, (_, i) => ({ id: String(i),
        title: `Synthetic headline number ${i} about the natural world`,
        url: `https://publisher.example/${i}`, content_text: 'A readable story for the edition',
        date_published: '2026-12-01T10:00:00Z' })) }), feedUrl);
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
      createReaderRouter({ getPool: () => pool, getUser: async () => ({ id: user }), fetcher: async () => ({ ...feed, url: feedUrl }) }));
    app.use(express.static(path.join(__dirname, '../public')));
    app.use('/api', (_req, res) => res.status(404).json({ error: 'fixture unavailable' }));
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const listing = await (await fetch(origin + '/social/api/reader/entries')).json();
    assert.equal(listing.entries.length, 25);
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
      for (const width of [390, 320, 280]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForTimeout(600);
        await assertHostLayout(page);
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
