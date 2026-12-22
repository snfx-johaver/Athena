'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { lookup } = require('node:dns/promises');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter, openPublicResource } = require('../social/reader');
const { parseLineup, parseGuide, rewriteManifest } = require('../social/readerTv');

const alice = '11111111-1111-4111-8111-111111111111';
const bob = '22222222-2222-4222-8222-222222222222';
const stamp = value => new Date(value).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';

async function main() {
  const now = Date.now();
  const guide = `<tv><programme channel="channel.one" start="${stamp(now - 60000)}" stop="${stamp(now + 600000)}"><title>Fixture show</title></programme></tv>`;
  const lineup = '#EXTM3U\n#EXTINF:-1 tvg-id="channel.one" group-title="A,B",Fixture channel\nhttps://tv.example/master.m3u8\n';
  assert.equal(parseLineup(lineup, 'https://tv.example/list.m3u')[0].name, 'Fixture channel');
  assert.equal(parseGuide(guide, new Set(['channel.one']), now)['channel.one'][0].title, 'Fixture show');
  const prototypeGuide = guide.replace('channel.one', '__proto__');
  assert.equal(parseGuide(prototypeGuide, new Set(['__proto__']), now).__proto__[0].title, 'Fixture show');
  assert.throws(() => parseGuide('<!DOCTYPE tv [<!ENTITY x "x">]><tv/>', new Set()), /invalid XMLTV/);
  assert.throws(() => rewriteManifest('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"', 'https://tv.example/', () => '', 0), /unsupported encryption/);
  assert.throws(() => rewriteManifest('#EXTM3U\n#EXT-X-PART:URI="segment"', 'https://tv.example/', () => '', 0), /unsupported HLS/);
  const responses = new Map([
    ['https://tv.example/list.m3u', lineup],
    ['https://tv.example/guide.xml', guide],
    ['https://tv.example/master.m3u8', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000\nsub.m3u8\n'],
    ['https://tv.example/sub.m3u8', '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nseg.ts\n'],
    ['https://tv.example/seg.ts', '1234567890'],
    ['https://tv.example/private.m3u8', '#EXTM3U\n#EXTINF:5,\nhttp://127.0.0.1/private\n'],
    ['https://tv.example/drm.m3u8', '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"\n'],
    ['https://tv.example/private-list.m3u', '#EXTM3U\n#EXTINF:-1,Private test\nhttps://tv.example/private.m3u8\n'],
    ['https://tv.example/drm-list.m3u', '#EXTM3U\n#EXTINF:-1,DRM test\nhttps://tv.example/drm.m3u8\n'],
    ['https://tv.example/redirect-list.m3u', '#EXTM3U\n#EXTINF:-1,Redirect test\nhttps://tv.example/redirect.m3u8\n'],
  ]);
  const fetched = [];
  const opener = (url, options) => openPublicResource(url, { ...options,
    resolve: async (hostname, options) => hostname === 'tv.example'
      ? [{ address: '8.8.8.8', family: 4 }] : lookup(hostname, options),
    fetchImpl: async (target, init) => {
      fetched.push(target);
      if (process.argv.includes('--live') && new URL(target).hostname !== 'tv.example') return fetch(target, init);
      if (target === 'https://tv.example/redirect.m3u8') return new Response(null, {
        status: 302, headers: { Location: 'http://127.0.0.1/private' },
      });
      if (!responses.has(target)) return new Response('missing', { status: 404 });
      const body = responses.get(target);
      const range = init.headers?.Range;
      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        const a = Number(match[1]), b = match[2] ? Number(match[2]) : body.length - 1;
        return new Response(body.slice(a, b + 1), { status: 206, headers: { 'Content-Range': `bytes ${a}-${b}/${body.length}` } });
      }
      return new Response(body);
    },
  });
  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);
    ${socialSchemaSection('READER')}`);
  await db.query("INSERT INTO social_users (id, session_username) VALUES ($1,'alice'), ($2,'bob')", [alice, bob]);
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.session = { username: req.get('x-user') || 'alice' }; next(); });
  app.use('/social/api/reader', createReaderRouter({ getPool: () => pool,
    getUser: async session => ({ id: session.username === 'bob' ? bob : alice }), resourceOpener: opener }));
  app.get('/tv-fixture', (_req, res) => res.type('html').send('<!doctype html><main id="watch"></main><script src="/js/social-reader-watch.js"></script>'));
  app.get('/js/frost/mediaWidgets.js', (_req, res) => res.type('application/javascript').send(
    'export function createMediaWidget() { return { element: document.createElement("div"), start(){}, stop(){}, clear(){}, refresh(){} }; }'));
  app.get('/reader-fixture', (_req, res) => res.type('html').send(`<!doctype html>
    <link rel="stylesheet" href="/css/social-reader.css"><link rel="stylesheet" href="/css/social-reader-today.css">
    <link rel="stylesheet" href="/css/social-reader-watch.css"><div id="reader"></div>
    <script>window.SNFXAccountScope='${'a'.repeat(64)}'</script><script src="/js/reader-media.js"></script>
    <script src="/js/social-reader-edition.js"></script><script src="/js/social-reader-flow.js"></script>
    <script src="/js/social-reader-today.js"></script><script src="/js/social-reader-book-content.js"></script>
    <script src="/js/social-reader-book-tools.js"></script><script src="/js/social-reader-library.js"></script>
    <script src="/js/social-reader-watch.js"></script><script src="/js/social-reader.js"></script>
    <script>SNFXSocialReader.mount(document.querySelector('#reader'))</script>`));
  app.use(express.static(path.join(__dirname, '../public')));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const origin = `http://127.0.0.1:${server.address().port}`, api = origin + '/social/api/reader';
  const request = (url, options = {}) => fetch(url.startsWith('/') ? origin + url : api + url, options);
  const patch = body => request('/social/api/reader/preferences', { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let response = await request('/social/api/reader/preferences');
    let data = await response.json();
    assert.deepEqual(data.preferences.watch_tv, { enabled: false, lineup_url: '', guide_url: '' });
    assert.equal((await request('/social/api/reader/media/tv/lineup')).status, 403);
    response = await patch({ revision: 0, changes: { watch_tv: { enabled: true,
      lineup_url: 'https://tv.example/list.m3u', guide_url: 'https://tv.example/guide.xml' } } });
    assert.equal(response.status, 200);
    assert.equal((await patch({ revision: 0, changes: { watch_tv: { enabled: false } } })).status, 409);
    assert.equal((await patch({ revision: 1, changes: { watch_tv: { lineup_url: 'file:///secret' } } })).status, 400);
    response = await request('/social/api/reader/media/tv/lineup');
    assert.equal(response.status, 200);
    const channel = (await response.json()).channels[0];
    assert.equal(channel.name, 'Fixture channel');
    assert.ok(!JSON.stringify(channel).includes('tv.example'), 'provider URLs do not become proxy inputs');
    data = await (await request('/social/api/reader/media/tv/guide')).json();
    assert.equal(data.programmes['channel.one'][0].title, 'Fixture show');
    assert.equal((await request(channel.stream, { headers: { 'x-user': 'bob' } })).status, 403);
    await db.query(`INSERT INTO reader_preferences (user_id, preferences) VALUES ($1,
      '{"watch_tv":{"enabled":true,"lineup_url":"https://tv.example/list.m3u"}}')`, [bob]);
    assert.equal((await request(channel.stream, { headers: { 'x-user': 'bob' } })).status, 404,
      'another enabled account cannot use the stream');
    let manifest = await (await request(channel.stream)).text();
    const sub = manifest.split('\n').find(line => line.startsWith('/social/'));
    manifest = await (await request(sub)).text();
    const segment = manifest.split('\n').find(line => line.startsWith('/social/'));
    response = await request(segment, { headers: { Range: 'bytes=2-5' } });
    assert.equal(response.status, 206); assert.equal(await response.text(), '3456');
    response = await request(segment, { headers: { Range: 'bytes=2-' } });
    assert.equal(response.status, 206); assert.equal(await response.text(), '34567890');
    assert.equal((await request(segment, { headers: { Range: 'bytes=-5' } })).status, 416);
    assert.equal((await request(segment.replace(/[a-f0-9]{36}$/, '0'.repeat(36)))).status, 404);
    assert.equal((await patch({ revision: 1, changes: { watch_tv: { enabled: false } } })).status, 200);
    assert.equal((await request(segment)).status, 403, 'disabling revokes existing stream URLs');
    await assert.rejects(() => opener('http://127.0.0.1/private', {}), /public/);
    assert.ok(!fetched.includes('http://127.0.0.1/private'), 'private addresses are rejected before network access');
    let revision = 2;
    for (const [file, expected] of [['private', 400], ['drm', 422], ['redirect', 400]]) {
      assert.equal((await patch({ revision: revision++, changes: { watch_tv: { enabled: true,
        lineup_url: `https://tv.example/${file}-list.m3u` } } })).status, 200);
      const current = (await (await request('/social/api/reader/media/tv/lineup')).json()).channels[0].stream;
      const first = await request(current);
      if (file === 'private') {
        assert.equal(first.status, 200);
        const privateSegment = (await first.text()).split('\n').find(line => line.startsWith('/social/'));
        assert.equal((await request(privateSegment)).status, expected, 'nested private URL is rejected');
      } else assert.equal(first.status, expected);
    }
    assert.ok(!fetched.includes('http://127.0.0.1/private'), 'redirects cannot reach private addresses');
    if (process.argv.includes('--headed-ui')) {
      if (process.argv.includes('--live')) responses.set('https://tv.example/list.m3u',
        '#EXTM3U\n#EXTINF:-1 tvg-id="channel.one",Fixture channel\nhttps://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8\n');
      await headed(origin, db, alice);
    }
    console.log('Reader live TV contracts passed');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

async function headed(origin, db, user) {
  const { chromium } = require('playwright-core');
  await db.query(`UPDATE reader_preferences SET preferences = jsonb_set(preferences, '{watch_tv}',
    '{"enabled":true,"lineup_url":"https://tv.example/list.m3u","guide_url":"https://tv.example/guide.xml"}'::jsonb) WHERE user_id = $1`, [user]);
  const browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: false });
  try {
    const page = await browser.newPage();
    const streamFailures = [];
    page.on('response', response => {
      if (response.url().includes('/media/tv/stream/') && response.status() >= 400) {
        streamFailures.push(`${response.status()} range=${response.request().headers().range || 'none'}`);
      }
    });
    await page.goto(origin + '/tv-fixture');
    await page.evaluate(() => {
      const request = async (path, method = 'GET', body) => {
        const result = await fetch('/social/api/reader' + path, { method,
          headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const data = await result.json(); if (!result.ok) throw new Error(data.error); return data;
      };
      window.watch = SNFXReaderWatch.mount(document.querySelector('#watch'), { request,
        onPreferences: result => { window.savedRevision = result.revision; } });
      watch.show(true);
    });
    await page.locator('[data-tv-panel] summary').click();
    await page.waitForFunction(() => document.querySelector('[data-tv-settings] [name="lineup_url"]').value.includes('list.m3u'));
    await page.locator('[data-tv-settings] [name="enabled"]').uncheck();
    await page.locator('[data-tv-settings] button').click();
    await page.getByText('Live TV is off.', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => Number.isInteger(window.savedRevision)), 'TV settings report the shared preference revision');
    await page.locator('[data-tv-settings] [name="enabled"]').check();
    await page.locator('[data-tv-settings] button').click();
    await page.getByText('TV settings saved. Load the lineup to watch.', { exact: true }).waitFor();
    await page.locator('[data-tv-load]').click();
    await page.getByText('Fixture channel', { exact: true }).waitFor();
    await page.getByText('Now: Fixture show', { exact: true }).waitFor();
    await page.locator('[data-tv-channel]').click();
    if (process.argv.includes('--live')) {
      await page.waitForFunction(() => {
        const video = document.querySelector('[data-tv-video]');
        const status = document.querySelector('[data-tv-status]').textContent;
        return video.currentTime > 0 && !video.paused || /failed|unsupported|could not|not supported/i.test(status);
      }, null, { timeout: 45000 });
      assert.equal(await page.locator('[data-tv-status]').textContent(), 'Live TV connected.',
        `public HLS playback failed (stream responses: ${streamFailures.join(', ')})`);
    } else await page.waitForFunction(() => /failed|unsupported|could not|not supported/i.test(document.querySelector('[data-tv-status]').textContent),
      null, { timeout: 30000 });
    await page.evaluate(() => window.watch.stopPlayer());
    assert.equal(await page.locator('[data-tv-player]').isVisible(), false);
    await page.evaluate(() => window.watch.destroy());
    assert.equal(await page.locator('[data-tv-player]').count(), 0);
    await db.query(`UPDATE reader_preferences SET preferences = jsonb_set(preferences, '{reading}',
      '{"theme":"eink"}'::jsonb) WHERE user_id = $1`, [user]);
    await page.goto(origin + '/reader-fixture');
    await page.locator('[data-view="watch"]:visible').first().click();
    await page.getByText('Watch is unavailable in e-ink mode.').waitFor();
    assert.equal(await page.locator('[data-tv-panel]').isVisible(), false);
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
