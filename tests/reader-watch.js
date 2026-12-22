'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderWatchRouter, youtubeId, playerClassification, normalizeSegments } = require('../social/readerWatch');

const alice = '11111111-1111-4111-8111-111111111111';
const bob = '22222222-2222-4222-8222-222222222222';
const feed = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const video = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id = 'dQw4w9WgXcQ';
const player = details => `var ytInitialPlayerResponse = ${JSON.stringify({
  videoDetails: { videoId: id, isLiveContent: false, ...details },
  playabilityStatus: { status: 'OK' },
})};`;

async function main() {
  assert.equal(youtubeId(`https://www.youtube.com/watch?v=${id}`), id);
  assert.equal(youtubeId(`https://youtube.com.evil.example/watch?v=${id}`), '');
  assert.equal(youtubeId(`https://user@youtube.com/watch?v=${id}`), '');
  assert.deepEqual(playerClassification(player({}), `https://www.youtube.com/watch?v=${id}`, id),
    { broadcast: 'normal', short: false });
  assert.deepEqual(playerClassification(player({}), `https://www.youtube.com/shorts/${id}`, id),
    { broadcast: 'normal', short: true });
  assert.deepEqual(playerClassification(player({ videoId: 'other' }), `https://www.youtube.com/shorts/${id}`, id),
    { broadcast: 'unknown', short: null });
  assert.deepEqual(playerClassification('consent page', 'https://www.youtube.com/', id),
    { broadcast: 'unknown', short: null });
  const live = `ytInitialPlayerResponse = ${JSON.stringify({ videoDetails: { videoId: id, isLiveContent: true },
    playabilityStatus: { status: 'OK' }, microformat: { playerMicroformatRenderer: { liveBroadcastDetails: { isLiveNow: true } } } })};`;
  assert.equal(playerClassification(live, `https://www.youtube.com/watch?v=${id}`, id).broadcast, 'live');
  const upcoming = `ytInitialPlayerResponse = ${JSON.stringify({ videoDetails: { videoId: id, isLiveContent: true },
    playabilityStatus: { status: 'LIVE_STREAM_OFFLINE' } })};`;
  assert.equal(playerClassification(upcoming, `https://www.youtube.com/watch?v=${id}`, id).broadcast, 'upcoming');
  assert.throws(() => normalizeSegments([{ category: 'sponsor', UUID: 'x', segment: [5, 1] }]), /invalid metadata/);

  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);
    ${socialSchemaSection('READER')}`);
  await db.query('INSERT INTO social_users (id, session_username) VALUES ($1, $2), ($3, $4)', [alice, 'alice', bob, 'bob']);
  await db.query("INSERT INTO reader_feeds (id, user_id, url, title, kind) VALUES ($1, $2, 'https://www.youtube.com/feed', 'Channel', 'youtube')", [feed, alice]);
  await db.query('INSERT INTO reader_entries (id, feed_id, entry_key, title, url) VALUES ($1, $2, $3, $4, $5)',
    [video, feed, 'video', 'Video', `https://www.youtube.com/watch?v=${id}`]);
  let badMetadata = false, calls = 0, aiEnabled = false;
  const opener = async url => {
    calls++;
    if (url.startsWith('https://www.youtube.com/shorts/')) return {
      url: `https://www.youtube.com/watch?v=${id}`, response: new Response(player({})), close: async () => {},
    };
    assert.equal(new URL(url).hostname, 'sponsor.ajay.app');
    return { response: new Response(JSON.stringify(badMetadata
      ? [{ category: 'sponsor', UUID: 'abc', segment: [9, 2] }]
      : [{ category: 'sponsor', UUID: 'abc', segment: [2, 5] }])), close: async () => {} };
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: req.get('x-user') || 'alice' }; next(); });
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  app.use('/watch', createReaderWatchRouter({ getPool: () => pool,
    getUser: async session => ({ id: session.user === 'alice' ? alice : bob }), resourceOpener: opener,
    getAi: () => aiEnabled ? { transform: async ({ source }) => ({ text: `Calm ${source}` }) } : null }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}/watch`;
  const request = (path, method = 'GET', body, user = 'alice') => fetch(base + path, { method,
    headers: { 'content-type': 'application/json', 'x-user': user },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  try {
    assert.equal((await (await request('/videos?view=new')).json()).videos.length, 1);
    assert.deepEqual((await (await request('/channels')).json()).channels,
      [{ id: feed, title: 'Channel', allow_shorts: false }]);
    assert.deepEqual((await (await request('/channels', 'GET', undefined, 'bob')).json()).channels, []);
    assert.equal((await request(`/videos/${video}/classification`, 'GET', undefined, 'bob')).status, 404);
    assert.equal(calls, 0);
    assert.deepEqual(await (await request(`/videos/${video}/classification`)).json(), { broadcast: 'normal', short: false });
    assert.equal((await request(`/videos/${video}/calm-title`, 'POST', {})).status, 503);
    aiEnabled = true;
    assert.equal((await request(`/videos/${video}/calm-title`, 'POST', {}, 'bob')).status, 404);
    assert.deepEqual(await (await request(`/videos/${video}/calm-title`, 'POST', {})).json(),
      { title: 'Calm Video', generated: true });
    assert.equal((await request(`/videos/${video}/state`, 'PATCH', { revision: 0, saved: true })).status, 200);
    assert.equal((await request(`/videos/${video}/state`, 'PATCH', { revision: 0, started: true })).status, 409);
    assert.equal((await request(`/videos/${video}/state`, 'PATCH', { revision: 1, started: true, position_seconds: 4 })).status, 200);
    assert.equal((await (await request('/videos?view=new')).json()).videos.length, 0);
    assert.equal((await (await request('/videos?view=later')).json()).videos.length, 1);
    assert.equal((await (await request('/videos?view=history', 'GET', undefined, 'bob')).json()).videos.length, 0);
    assert.equal((await request(`/videos/${video}/state`, 'PATCH', { revision: 2, position_seconds: -1 })).status, 400);
    assert.deepEqual((await (await request(`/videos/${video}/segments?categories=sponsor`)).json()).segments,
      [{ id: 'abc', category: 'sponsor', start: 2, end: 5 }]);
    badMetadata = true;
    assert.equal((await request(`/videos/${video}/segments?categories=sponsor`)).status, 502);
    assert.equal((await request(`/videos/${video}/segments?categories=invalid`)).status, 400);
    badMetadata = false;
    assert.deepEqual(await (await request(`/lookup/${id}/classification`)).json(), { broadcast: 'normal', short: false });
    assert.equal((await request('/lookup/invalid/classification')).status, 400);
    assert.deepEqual((await (await request(`/lookup/${id}/segments?categories=sponsor`)).json()).segments,
      [{ id: 'abc', category: 'sponsor', start: 2, end: 5 }]);
    assert.equal((await request('/lookup/invalid/segments?categories=sponsor')).status, 400);
    await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title, url)
      SELECT gen_random_uuid(), $1, 'page-' || n, 'Page ' || n, $2 FROM generate_series(1, 21) n`,
    [feed, `https://www.youtube.com/watch?v=${id}`]);
    const first = await (await request('/videos?view=all')).json();
    const second = await (await request('/videos?view=all&offset=20')).json();
    assert.equal(first.videos.length, 20);
    assert.equal(first.nextOffset, 20);
    assert.equal(second.videos.length, 2);
    assert.equal(second.nextOffset, null);
    assert.equal(new Set([...first.videos, ...second.videos].map(row => row.id)).size, 22);
    assert.deepEqual((await (await request('/videos?view=all&offset=20', 'GET', undefined, 'bob')).json()).videos, []);
    for (const offset of ['-1', '1.5', '1000001']) {
      assert.equal((await request('/videos?view=all&offset=' + offset)).status, 400);
    }
    const searchId = 'ABCDEFGHIJK';
    const item = { video_id: searchId, title: 'Search video' };
    assert.equal((await request('/items', 'POST', { ...item, url: 'https://evil.example/' })).status, 400);
    assert.equal((await request('/items', 'POST', { ...item, video_id: 'invalid' })).status, 400);
    const saved = (await (await request('/items', 'POST', item)).json()).video;
    assert.equal(saved.video_id, searchId);
    assert.equal((await (await request('/items', 'POST', item)).json()).video.id, saved.id);
    const other = (await (await request('/items', 'POST', item, 'bob')).json()).video;
    assert.notEqual(other.id, saved.id);
    assert.equal((await request(`/videos/${saved.id}/state`, 'PATCH', { revision: 0, saved: true, started: true, position_seconds: 12 })).status, 200);
    assert.equal((await request(`/videos/${saved.id}/state`, 'PATCH', { revision: 1, saved: false }, 'bob')).status, 404);
    assert.equal((await (await request(`/videos/${saved.id}/calm-title`, 'POST', {})).json()).title, 'Calm Search video');
    assert.ok((await (await request('/videos?view=later')).json()).videos.some(row => row.id === saved.id));
    assert.ok((await (await request('/videos?view=history')).json()).videos.some(row => row.id === saved.id && row.position_seconds === 12));
    assert.ok(!(await (await request('/videos?view=history', 'GET', undefined, 'bob')).json()).videos.some(row => row.id === saved.id));
    assert.equal((await (await request('/channels')).json()).channels.length, 1, 'saved videos are not subscriptions');
    const reused = (await (await request('/items', 'POST', { video_id: id, title: 'Existing' })).json()).video.id;
    assert.ok([...first.videos, ...second.videos].some(row => row.id === reused), 'existing followed videos are reused');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
  if (process.argv.includes('--headed-ui')) await headedCases();
  console.log('Reader Watch contracts passed');
}

async function headedCases() {
  const { chromium } = require('playwright-core');
  const { createReaderRouter } = require('../social/reader');
  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);
    ${socialSchemaSection('READER')}`);
  await db.query('INSERT INTO social_users (id, session_username) VALUES ($1, $2)', [alice, 'alice']);
  await db.query("INSERT INTO reader_feeds (id, user_id, url, title, kind) VALUES ($1, $2, 'https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv', 'Fixture channel', 'youtube')", [feed, alice]);
  await db.query('INSERT INTO reader_entries (id, feed_id, entry_key, title, url) VALUES ($1, $2, $3, $4, $5)',
    [video, feed, 'video', 'Fixture video', `https://www.youtube.com/watch?v=${id}`]);
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  const opener = async url => url.startsWith('https://www.youtube.com/shorts/')
    ? { url: `https://www.youtube.com/watch?v=${id}`, response: new Response(player({})), close: async () => {} }
    : { response: new Response(JSON.stringify([{ category: 'sponsor', UUID: 'abc', segment: [2, 5] },
      { category: 'sponsor', UUID: 'outside', segment: [29, 100] }])), close: async () => {} };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { username: 'alice' }; next(); });
  let holdItemId = '', itemArrived, releaseItem;
  app.use('/social/api/reader/media/watch/items', (req, _res, next) => {
    if (req.method !== 'POST' || req.body?.video_id !== holdItemId) return next();
    let released = false;
    releaseItem = () => { if (!released) { released = true; next(); } };
    itemArrived();
  });
  app.use('/social/api/reader', createReaderRouter({ getPool: () => pool, getUser: async () => ({ id: alice }),
    resourceOpener: opener, getTubeQrReadiness: () => ({ available: true }),
    getAi: () => ({ transform: async () => ({ text: 'Neutral fixture title' }) }) }));
  const jobs = [], infoRequests = [];
  let searchResults = [], searchStatus = 200;
  app.post('/api/ai/search', (req, res) => res.status(searchStatus).json(searchStatus === 200
    ? { results: searchResults } : { error: 'Search service is not configured' }));
  const jobId = '12345678-1234-4234-8234-123456789abc';
  app.post('/tubeqr/api/video/info', (req, res) => {
    infoRequests.push(req.body);
    res.json({ descriptionAvailable: true, description: 'Fixture description',
      chaptersAvailable: true, chapters: [{ title: 'Chapter', startTime: 9 }] });
  });
  app.post('/tubeqr/api/video/download/start', (req, res) => { jobs.push(req.body); res.json({ jobId }); });
  app.get(`/tubeqr/api/video/download/status/${jobId}`, (_req, res) => res.json({ status: 'done', progress: 100 }));
  app.get('/js/frost/mediaWidgets.js', (_req, res) => res.type('application/javascript').send(
    'export function createMediaWidget() { return { element: document.createElement("div"), start(){}, stop(){}, clear(){}, refresh(){} }; }'));
  app.get('/fixture', (_req, res) => res.type('html').send(`<!doctype html><link rel="stylesheet" href="/css/social-reader.css">
    <link rel="stylesheet" href="/css/social-reader-today.css">
    <link rel="stylesheet" href="/css/social-reader-watch.css"><div id="reader"></div>
    <script>window.SNFXAccountScope = '${'a'.repeat(64)}'</script><script src="/js/reader-media.js"></script>
    <script src="/js/social-reader-edition.js"></script><script src="/js/social-reader-flow.js"></script>
    <script src="/js/social-reader-today.js"></script>
    <script src="/js/social-reader-book-content.js"></script><script src="/js/social-reader-book-tools.js"></script>
    <script src="/js/social-reader-library.js"></script>
    <script src="/js/social-reader-watch.js"></script><script src="/js/social-reader.js"></script>
    <script>SNFXSocialReader.mount(document.querySelector('#reader'))</script>`));
  app.use(express.static(path.join(__dirname, '../public')));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: false });
    const context = await browser.newContext();
    const embedHeaders = [];
    await context.route('https://www.youtube-nocookie.com/embed/**', async route => {
      embedHeaders.push(await route.request().allHeaders());
      await route.fulfill({ contentType: 'text/html',
        body: `<!doctype html><script>
          window.commands=[]; window.rejected=[]; window.subscriptions=[];
          window.addEventListener('message', e => {
            let value; try { value=JSON.parse(e.data); } catch { return; }
            if (value.event !== 'command') return;
            if (value.id !== ${JSON.stringify(id)} || value.channel !== 'widget' || !Array.isArray(value.args)) {
              rejected.push(value); return;
            }
            commands.push(value);
            if (value.func === 'addEventListener') subscriptions.push(value.args[0]);
          });
          window.emitSubscribed = (event, info) => {
            if (subscriptions.includes(event)) parent.postMessage(JSON.stringify({event, info}), '*');
          };
          parent.postMessage(JSON.stringify({event:'onReady'}),'*');
        </script>` });
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
    assert.deepEqual(pageErrors, [], 'combined Reader shell must mount without browser errors');
    await page.evaluate(async () => {
      const frame = document.createElement('iframe');
      frame.referrerPolicy = 'no-referrer';
      frame.src = 'https://www.youtube-nocookie.com/embed/control';
      await new Promise(resolve => { frame.onload = resolve; document.body.append(frame); });
      frame.remove();
    });
    assert.equal(embedHeaders[0].referer, undefined, 'no-referrer control must suppress the request header');
    await page.locator('[data-view="watch"]:visible').first().click();
    await page.locator(`[data-watch-open="${video}"]:not([disabled])`).waitFor();
    await page.locator(`[data-watch-open="${video}"]`).click();
    const iframe = page.frameLocator('[data-watch-frame] iframe');
    await iframe.locator('body').waitFor({ state: 'attached' });
    assert.equal(embedHeaders[1].referer, `http://127.0.0.1:${server.address().port}/`,
      'embed sends only the Athena origin as Referer');
    await page.waitForFunction(() => document.querySelector('[data-watch-player-status]').textContent === 'Player ready.');
    await iframe.locator('body').evaluate(() => new Promise(resolve => {
      const listener = event => {
        if (event.data === 'invalid-control-ack') { window.removeEventListener('message', listener); resolve(); }
      };
      window.addEventListener('message', listener);
      window.postMessage(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
      window.postMessage('invalid-control-ack', '*');
    }));
    assert.equal(await iframe.locator('body').evaluate(() => window.rejected.length), 1, 'fixture rejects missing widget identity');
    await iframe.locator('body').evaluate(() => new Promise(resolve => {
      const deadline = Date.now() + 2000;
      const check = () => window.subscriptions.length >= 2 || Date.now() >= deadline ? resolve() : setTimeout(check, 10);
      check();
    }));
    assert.deepEqual((await iframe.locator('body').evaluate(() => window.subscriptions)).sort(), ['onError', 'onStateChange']);
    await page.locator('[data-watch-play]').focus();
    await page.locator('[data-watch-play]').press('Enter');
    await page.waitForTimeout(100);
    assert.ok(await iframe.locator('body').evaluate(() => window.commands.some(command => command.func === 'playVideo')),
      'the focused Play control sends an accepted widget command');
    await iframe.locator('body').evaluate(() => window.emitSubscribed('onError', 153));
    await page.getByText('YouTube could not identify this player. Check the embed referrer policy.').waitFor();
    await iframe.locator('body').evaluate(() => parent.postMessage(JSON.stringify({ event: 'onReady' }), '*'));
    assert.equal(await page.locator('[data-watch-player-status]').textContent(),
      'YouTube could not identify this player. Check the embed referrer policy.');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://www.youtube-nocookie.com', source: window,
      data: JSON.stringify({ event: 'onError', info: 100 }),
    })));
    assert.equal(await page.locator('[data-watch-player-status]').textContent(),
      'YouTube could not identify this player. Check the embed referrer policy.', 'forged errors are ignored');
    await iframe.locator('body').evaluate(() => window.emitSubscribed('onError', 100));
    await page.getByText('This YouTube video is unavailable or private.').waitFor();
    assert.equal((await db.query('SELECT count(*)::int AS count FROM reader_watch_state WHERE entry_id = $1', [video])).rows[0].count, 0,
      'player errors do not mark a video watched');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://www.youtube-nocookie.com', source: window,
      data: JSON.stringify({ event: 'infoDelivery', info: { currentTime: 29, duration: 30, playerState: 1 } }),
    })));
    assert.equal(await page.locator('[data-watch-time]').textContent(), '0:00 / 0:00', 'unrelated window cannot control player state');
    await iframe.locator('body').evaluate(() => parent.postMessage(JSON.stringify({ event: 'infoDelivery',
      info: { playerState: 1, currentTime: 1, duration: 30 } }), '*'));
    await page.waitForFunction(() => document.querySelector('[data-watch-time]').textContent.includes('0:30'));
    await page.waitForFunction(async id => {
      const data = await (await fetch('/social/api/reader/media/watch/videos?view=history')).json();
      return data.videos.some(row => row.id === id);
    }, video);
    await page.locator('summary').filter({ hasText: 'Skip segments' }).click();
    await page.locator('[data-watch-load-segments]').click();
    await page.getByText('2 segments available.').waitFor();
    await iframe.locator('body').evaluate(() => parent.postMessage(JSON.stringify({ event: 'infoDelivery',
      info: { playerState: 1, currentTime: 3, duration: 30 } }), '*'));
    await page.getByText('Skipped sponsor.').waitFor();
    await page.locator('[data-watch-undo]').click();
    await iframe.locator('body').evaluate(() => parent.postMessage(JSON.stringify({ event: 'infoDelivery',
      info: { playerState: 1, currentTime: 29, duration: 30 } }), '*'));
    await page.waitForFunction(() => document.querySelector('[data-watch-time]').textContent.startsWith('0:29'));
    await page.locator('[data-watch-speed]').selectOption('1.5');
    await page.locator('[data-watch-pause]').click();
    const commands = await iframe.locator('body').evaluate(() => window.commands);
    assert.ok(commands.some(command => command.func === 'seekTo' && command.args[0] === 5));
    assert.ok(commands.some(command => command.func === 'seekTo' && command.args[0] === 3));
    assert.ok(!commands.some(command => command.func === 'seekTo' && command.args[0] === 100));
    assert.ok(commands.some(command => command.func === 'setPlaybackRate' && command.args[0] === 1.5));
    assert.ok(commands.some(command => command.func === 'pauseVideo'));
    await page.locator('[data-watch-info]').click();
    await page.getByText('Fixture description').waitFor();
    await page.locator('[data-watch-chapter="9"]').click();
    await page.locator('[data-watch-calm]').click();
    await page.getByText('Neutral fixture title').waitFor();
    assert.equal((await db.query('SELECT title FROM reader_entries WHERE id = $1', [video])).rows[0].title, 'Fixture video');
    await page.locator('[data-watch-download]').click();
    await page.getByText('Save completed video').waitFor();
    assert.deepEqual(jobs, [{ url: `https://www.youtube.com/watch?v=${id}`, quality: 'best', type: 'video', title: 'Fixture video' }]);
    assert.equal(await page.getByText('Save completed video').getAttribute('href'), `/tubeqr/api/video/download/file/${jobId}`);
    await page.locator(`[data-watch-save="${video}"]`).click();
    await page.waitForFunction(async id => {
      const data = await (await fetch('/social/api/reader/media/watch/videos?view=later')).json();
      return data.videos.some(row => row.id === id);
    }, video);
    await page.locator('[data-watch-view="later"]').click();
    await page.getByText('Remove from Watch later').waitFor();
    await page.locator(`[data-watch-open="${video}"]:not([disabled])`).waitFor();
    await iframe.locator('body').evaluate(() => parent.postMessage(JSON.stringify({ event: 'infoDelivery',
      info: { playerState: 1, currentTime: 11, duration: 30 } }), '*'));
    await page.locator('[data-watch-close]').click();
    await page.waitForFunction(async id => {
      const data = await (await fetch('/social/api/reader/media/watch/videos?view=later')).json();
      return data.videos.some(row => row.id === id && row.position_seconds === 11);
    }, video);
    await page.locator(`[data-watch-open="${video}"]`).click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator('[data-watch-browser]').evaluate(node => node.scrollWidth <= node.clientWidth), true,
      'Watch content fits the phone viewport');
    await page.locator('[data-watch-float]').click();
    await page.locator('[data-view="all"]:visible').first().click();
    assert.equal(await page.locator('[data-watch-player]').isVisible(), true);
    await page.locator('[data-view="watch"]:visible').first().click();
    await page.locator('[data-watch-close]').click();
    await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title, url)
      SELECT gen_random_uuid(), $1, 'page-' || n, 'Page ' || n, $2 FROM generate_series(1, 21) n`,
    [feed, `https://www.youtube.com/watch?v=${id}`]);
    await page.locator('[data-watch-view="all"]').click();
    await page.locator('[data-watch-next]:not([disabled])').waitFor();
    assert.equal(await page.locator('[data-watch-card]').count(), 20);
    await page.locator('[data-watch-next]').click();
    await page.waitForFunction(() => document.querySelector('[data-watch-page]').textContent === 'Page 2');
    assert.equal(await page.locator('[data-watch-card]').count(), 2);
    await page.locator('[data-watch-open]:not([disabled])').first().waitFor();
    await page.locator('[data-watch-previous]').click();
    await page.waitForFunction(() => document.querySelector('[data-watch-page]').textContent === 'Page 1');
    const searchId = 'ABCDEFGHIJK';
    const savedUrl = `https://youtu.be/${searchId}`;
    const existing = (await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title, url)
      VALUES ($1, 'existing-search', 'Previously saved video', $2) RETURNING id`, [feed, savedUrl])).rows[0].id;
    searchResults = [
      { title: 'Search result', url: `https://www.youtube.com/watch?v=${searchId}` },
      { title: 'Spoof', url: `https://youtube.com.evil.example/watch?v=${id}` },
      { title: 'Duplicate', url: `https://youtu.be/${searchId}` },
      { title: 'Credential URL', url: `https://bad@youtube.com/watch?v=${id}` },
    ];
    await page.locator('[data-watch-search] input').fill('fixture');
    await page.locator('[data-watch-search] button').click();
    await page.getByText('Search result', { exact: true }).waitFor();
    assert.equal(await page.locator('[data-watch-card]').count(), 1);
    assert.equal(await page.getByText('Spoof', { exact: true }).count(), 0);
    // Classification fixture returns unknown for a different ID; accept the explicit manual confirmation.
    page.once('dialog', dialog => dialog.accept());
    const savedItem = page.waitForResponse(response => response.url().endsWith('/media/watch/items')
      && response.request().method() === 'POST');
    await page.locator(`[data-watch-open="${searchId}"]:not([disabled])`).click();
    const savedVideo = (await (await savedItem).json()).video;
    assert.equal(savedVideo.id, existing);
    assert.equal(savedVideo.url, savedUrl);
    await page.locator('[data-watch-info]').click();
    await page.getByText('Fixture description').waitFor();
    assert.deepEqual(infoRequests.at(-1), { url: savedUrl });
    await page.locator('[data-watch-download]').click();
    await page.getByText('Save completed video').waitFor();
    assert.deepEqual(jobs.at(-1), { url: savedUrl, quality: 'best', type: 'video', title: 'Previously saved video' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('[data-watch-float]').click();
    assert.equal(await page.locator('[data-watch-calm]').isDisabled(), false);
    await page.locator('[data-watch-calm]').click();
    await page.getByText('Neutral fixture title').waitFor();
    await page.locator('[data-watch-save]').click();
    await page.getByText('Remove from Watch later').waitFor();
    const savedId = await page.locator('[data-watch-card]').getAttribute('data-watch-card');
    await iframe.locator('body').evaluate(() => parent.postMessage(JSON.stringify({ event: 'infoDelivery',
      info: { playerState: 1, currentTime: 7, duration: 30 } }), '*'));
    await page.waitForFunction(async videoId => {
      const data = await (await fetch('/social/api/reader/media/watch/videos?view=history')).json();
      return data.videos.some(row => row.id === videoId);
    }, savedId);
    holdItemId = 'LMNOPQRSTUV';
    const itemWaiting = new Promise(resolve => { itemArrived = resolve; });
    searchResults = [{ title: 'Delayed video', url: `https://youtu.be/${holdItemId}` }];
    await page.locator('[data-watch-search] button').click();
    await page.getByText('Delayed video').waitFor();
    page.once('dialog', dialog => dialog.accept());
    await page.locator(`[data-watch-open="${holdItemId}"]:not([disabled])`).click();
    await itemWaiting;
    await page.locator('[data-watch-close]').click();
    const persisted = page.waitForResponse(response => response.url().endsWith('/media/watch/items')
      && response.request().postDataJSON().video_id === holdItemId);
    releaseItem();
    assert.equal((await persisted).status(), 200);
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-watch-card]');
      return card && card.dataset.watchCard !== 'LMNOPQRSTUV';
    });
    assert.equal(await page.locator('[data-watch-player]').isVisible(), false, 'closing invalidates a delayed open');
    assert.equal(await page.locator('[data-watch-frame] iframe').count(), 0, 'delayed persistence must not reopen a player');
    await page.waitForFunction(async videoId => {
      const data = await (await fetch('/social/api/reader/media/watch/videos?view=later')).json();
      return data.videos.some(row => row.id === videoId && row.position_seconds === 7);
    }, savedId);
    holdItemId = '123456789ab';
    const firstWaiting = new Promise(resolve => { itemArrived = resolve; });
    searchResults = [
      { title: 'Earlier selection', url: `https://youtu.be/${holdItemId}` },
      { title: 'Later selection', url: 'https://youtu.be/abcdefghijk' },
    ];
    await page.locator('[data-watch-search] button').click();
    await page.getByText('Earlier selection').waitFor();
    page.once('dialog', dialog => dialog.accept());
    await page.locator(`[data-watch-open="${holdItemId}"]:not([disabled])`).click();
    await firstWaiting;
    page.once('dialog', dialog => dialog.accept());
    await page.locator('[data-watch-open="abcdefghijk"]:not([disabled])').click();
    await page.waitForFunction(() => document.querySelector('[data-watch-frame] iframe')?.getAttribute('src')?.includes('/abcdefghijk'));
    const firstResponse = page.waitForResponse(response => response.url().endsWith('/media/watch/items')
      && response.request().postDataJSON().video_id === holdItemId);
    releaseItem();
    assert.equal((await firstResponse).status(), 200);
    await page.waitForFunction(() => {
      const card = [...document.querySelectorAll('[data-watch-card]')].find(item => item.querySelector('h4')?.textContent === 'Earlier selection');
      return card && card.dataset.watchCard !== '123456789ab';
    });
    assert.ok((await page.locator('[data-watch-frame] iframe').getAttribute('src')).includes('/abcdefghijk'),
      'an older delayed selection cannot replace a newer player');
    await page.locator('[data-watch-close]').click();
    searchResults = [{ title: 'Save without opening', url: 'https://youtu.be/ZYXWVUTSRQP' }];
    await page.locator('[data-watch-search] button').click();
    await page.getByText('Save without opening').waitFor();
    await page.locator('[data-watch-save]').click();
    await page.getByText('Remove from Watch later').waitFor();
    assert.notEqual(await page.locator('[data-watch-card]').getAttribute('data-watch-card'), 'ZYXWVUTSRQP');
    searchResults = [];
    await page.locator('[data-watch-search] button').click();
    await page.getByText('No videos in this view yet.').waitFor();
    searchStatus = 424;
    await page.locator('[data-watch-search] button').click();
    await page.getByText('Search service is not configured').waitFor();
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('snfx-auth', { detail: { authenticated: false } })));
    assert.equal(await page.locator('[data-watch-frame] iframe').count(), 0);
    assert.deepEqual(pageErrors, []);
    await context.close();
  } finally {
    releaseItem?.();
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
