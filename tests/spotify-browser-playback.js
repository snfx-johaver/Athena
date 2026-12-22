'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const { requireAuth } = require('../lib/sessionGuard');
const { encrypt, decrypt } = require('../social/crypto');
const { createSpotifyBrowserRouter, spotifyBrowserSettingsPatch, CALLBACK, SCOPES } = require('../lib/spotifyBrowserPlayback');
const uri = 'spotify:track:' + 'a'.repeat(22);
const clientId = 'c'.repeat(32);
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const response = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
async function fixture(t) {
  const calls = [];
  const errors = [];
  const store = new session.MemoryStore();
  let time = Date.now();
  let upstream;
  const app = express();
  app.use(express.json());
  app.use(session({ secret: crypto.randomBytes(32).toString('hex'), store, resave: false, saveUninitialized: false }));
  app.post('/fixture/login', (req, res) => {
    req.session.authenticated = true; req.session.username = 'fixture'; req.session.userId = req.body.owner || 'admin:fixture';
    res.json({});
  });
  app.use('/browser', requireAuth, createSpotifyBrowserRouter({
    getClientId: () => clientId, getOrigin: () => 'https://example.test', encrypt, decrypt, now: () => time,
    onError: value => errors.push(value),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (upstream) return upstream(url, init);
      if (url.endsWith('/api/token')) return response({ access_token: 'fixture-access', refresh_token: 'fixture-refresh',
        token_type: 'Bearer', expires_in: 3600, scope: SCOPES.join(' ') });
      if (url.includes('/me/player/queue')) return response({ currently_playing: null,
        queue: [1, 2, 3].map(i => ({ uri: 'spotify:episode:' + String(i).repeat(22), name: 'Episode ' + i })) });
      if (url.includes('/me/playlists')) return response({ offset: 0, total: 1,
        items: [{ id: 'a'.repeat(22), uri: uri.replace(':track:', ':playlist:'), name: 'Browser account playlist' }] });
      return new Response(null, { status: 204 });
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let cookie = '';
  async function request(route, body, authenticated = true) {
    const result = await fetch(origin + route, { redirect: 'manual',
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(authenticated && cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (result.headers.get('set-cookie')) cookie = result.headers.get('set-cookie').split(';')[0];
    return result;
  }
  await request('/fixture/login', {});
  const sessions = () => new Promise((resolve, reject) => store.all((error, values) => error ? reject(error) : resolve(values)));
  async function authorize() {
    const started = await request('/browser/authorize', { returnTo: '/?musicDevice=browser#social/reader' });
    assert.equal(started.status, 200);
    const url = new URL((await started.json()).url);
    const callback = await request('/browser/callback?state=' + url.searchParams.get('state') + '&code=fixture-code');
    assert.equal(callback.status, 303);
    return url;
  }
  return { calls, errors, request, authorize, sessions,
    upstream(value) { upstream = value; }, advance() { time += 3600000; } };
}
test('browser authorization uses one-time session-bound PKCE, encrypted tokens and fixed redirects', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/browser/status', undefined, false)).status, 401);
  assert.equal((await f.request('/browser/token', {}, false)).status, 401);
  for (const returnTo of ['https://evil.example/', '//evil.example/', '/admin']) {
    assert.equal((await f.request('/browser/authorize', { returnTo })).status, 400);
  }
  const started = await f.request('/browser/authorize', {});
  assert.match(started.headers.get('cache-control'), /no-store/);
  const url = new URL((await started.json()).url);
  assert.equal(url.origin, 'https://accounts.spotify.com');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://example.test' + CALLBACK);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const pending = Object.values(await f.sessions())[0].spotifyBrowserPending;
  assert.equal(url.searchParams.get('code_challenge'),
    crypto.createHash('sha256').update(pending.verifier).digest('base64url'));
  const callback = await f.request('/browser/callback?state=' + pending.state + '&code=fixture-code');
  assert.equal(callback.status, 303);
  const stored = Object.values(await f.sessions())[0];
  assert.match(stored.spotifyBrowserAuth, /^enc:/);
  assert.equal(JSON.stringify(stored).includes('fixture-access'), false);
  assert.equal(JSON.stringify(stored).includes('fixture-refresh'), false);
  assert.equal(stored.spotifyBrowserPending, undefined);
  const token = await f.request('/browser/token', {});
  assert.deepEqual(await token.json(), { accessToken: 'fixture-access' });
  assert.match(token.headers.get('cache-control'), /no-store/);
  assert.equal(token.headers.get('referrer-policy'), 'no-referrer');
  const before = f.calls.length;
  assert.equal((await f.request('/browser/callback?state=' + pending.state + '&code=fixture-code')).status, 400);
  assert.equal(f.calls.length, before, 'a consumed callback cannot exchange a second code');
  await f.request('/fixture/login', { owner: 'admin:other' });
  assert.equal((await f.request('/browser/token', {})).status, 401, 'changing the Athena owner cannot reuse a browser grant');
  assert.equal(f.calls.length, before);
  const server = read('server.js');
  assert.match(server, /app\.use\('\/api\/frost\/media\/spotify\/browser', requireAuth, verifyCsrfUnsafe/);
  assert(server.indexOf("app.use('/api/frost/media/spotify/browser'") < server.indexOf("app.use('/api/frost/media',"));
  assert.doesNotMatch(JSON.stringify(f.errors), /fixture-code|fixture-access|fixture-refresh/);
});
test('browser queue, library and play use only the browser account and validate device and item input', async t => {
  const f = await fixture(t);
  await f.authorize();
  const before = f.calls.length;
  for (const body of [{ deviceId: 'native:sonos', uri }, { deviceId: 'browser', uri: 'https://evil.example/' },
    { deviceId: ['browser'], uri }, { deviceId: 'browser', uri: [uri] }]) {
    assert.equal((await f.request('/browser/play', body)).status, 400);
  }
  assert.equal(f.calls.length, before);
  assert.equal((await f.request('/browser/play', { deviceId: 'browser-device', uri })).status, 200);
  assert.equal(f.calls.at(-1).url, 'https://api.spotify.com/v1/me/player/play?device_id=browser-device');
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { uris: [uri] });
  const queue = await f.request('/browser/queue', {});
  const data = await queue.json();
  assert.equal(data.availability, 'available');
  assert.deepEqual(data.items.map(item => item.name), ['Episode 1', 'Episode 2', 'Episode 3']);
  const library = await f.request('/browser/library', { type: 'playlist' });
  assert.equal((await library.json()).items[0].name, 'Browser account playlist');
  assert.equal(f.calls.at(-1).init.headers.Authorization, 'Bearer fixture-access');
  await f.request('/browser/disconnect', {});
  assert.equal((await f.request('/browser/token', {})).status, 401);
  assert.equal(Object.values(await f.sessions())[0].spotifyBrowserAuth, undefined);
});
test('expired, mismatched and cancelled authorization fails without exchanging credentials', async t => {
  const f = await fixture(t);
  const first = await f.request('/browser/authorize', {});
  const url = new URL((await first.json()).url);
  assert.equal((await f.request('/browser/callback?state=wrong&code=fixture-code')).status, 400);
  assert.equal(f.calls.length, 0);
  const started = await f.request('/browser/authorize', {});
  const state = new URL((await started.json()).url).searchParams.get('state');
  f.advance();
  assert.equal((await f.request('/browser/callback?state=' + state + '&code=fixture-code')).status, 400);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.request('/browser/callback?state=' + url.searchParams.get('state') + '&error=access_denied')).status, 400);
});
test('parallel refresh rotates credentials once and disconnect cannot resurrect an in-flight authorization', async t => {
  const f = await fixture(t);
  await f.authorize();
  f.advance();
  let release;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  f.upstream(async () => { entered(); await waiting; return response({ access_token: 'renewed-access', refresh_token: 'renewed-refresh',
    token_type: 'Bearer', scope: SCOPES.join(' '), expires_in: 3600 }); });
  const pending = f.request('/browser/token', {});
  await started;
  const other = f.request('/browser/token', {});
  await f.request('/browser/status');
  release();
  assert.equal((await pending).status, 200);
  assert.equal((await other).status, 200);
  assert.equal(f.calls.filter(call => new URLSearchParams(call.init.body).get('grant_type') === 'refresh_token').length, 1);
  assert.equal(decrypt(Object.values(await f.sessions())[0].spotifyBrowserAuth).includes('renewed-refresh'), true);
  f.advance();
  let releaseAgain;
  let enteredAgain;
  const startedAgain = new Promise(resolve => { enteredAgain = resolve; });
  f.upstream(async () => { enteredAgain(); await new Promise(resolve => { releaseAgain = resolve; });
    return response({ access_token: 'late-access', refresh_token: 'late-refresh', token_type: 'Bearer',
      scope: SCOPES.join(' '), expires_in: 3600 }); });
  const late = f.request('/browser/token', {});
  await startedAgain;
  await f.request('/browser/disconnect', {});
  releaseAgain();
  assert.equal((await late).status, 409);
  assert.equal(Object.values(await f.sessions())[0].spotifyBrowserAuth, undefined);
});
test('browser player reports initialization and provider failures rather than accepted playback', async t => {
  const f = await fixture(t);
  await f.authorize();
  f.upstream(() => response({ queue: null }));
  assert.equal((await f.request('/browser/queue', {})).status, 502);
  f.advance();
  f.upstream(() => new Response(null, { status: 503 }));
  assert.equal((await f.request('/browser/token', {})).status, 502);
  assert.match(Object.values(await f.sessions())[0].spotifyBrowserAuth, /^enc:/,
    'temporary authorization outages must not destroy renewable credentials');
  f.upstream(() => new Response('provider detail must not escape', { status: 400 }));
  const failed = await f.request('/browser/token', {});
  assert.equal(failed.status, 401);
  assert.doesNotMatch(await failed.text(), /provider detail/);
  assert.equal(Object.values(await f.sessions())[0].spotifyBrowserAuth, undefined);
  assert.deepEqual(spotifyBrowserSettingsPatch({ spotifyBrowserClientId: ' ' + clientId + ' ' }), { spotifyBrowserClientId: clientId });
  assert.throws(() => spotifyBrowserSettingsPatch({ spotifyBrowserClientId: 'not-an-id' }), /Invalid/);
});
test('SDK control activates in the gesture, uses readback, handles iOS and discards late private results', async () => {
  const module = await import('data:text/javascript;base64,' + Buffer.from(read('public/js/frost/spotifyBrowserPlayer.js')).toString('base64'));
  const calls = [];
  let instance;
  class Player {
    constructor(options) { this.options = options; this.events = {}; this.volume = 0.5; instance = this; }
    addListener(event, callback) { this.events[event] = callback; }
    connect() { this.events.ready({ device_id: 'browser-device' }); return Promise.resolve(true); }
    disconnect() { calls.push('disconnect'); }
    activateElement() { calls.push('activate'); return Promise.resolve(); }
    getCurrentState() { return Promise.resolve(null); }
    getVolume() { return Promise.resolve(this.volume); }
    setVolume(value) { this.volume = value; calls.push('volume'); return Promise.resolve(); }
    pause() { calls.push('pause'); return Promise.resolve(); }
    nextTrack() { calls.push('next'); return Promise.resolve(); }
    previousTrack() { calls.push('previous'); return Promise.resolve(); }
  }
  const make = navigator => module.createSpotifyBrowserPlayer({ navigator, loadSDK: async () => ({ Player }),
    fetch: async (url, init) => {
      calls.push({ url, init });
      return response(url.endsWith('/status') ? { authorized: true } : url.endsWith('/token')
        ? { accessToken: 'browser-only-access' } : { requested: true });
    } });
  const player = make({ userAgent: 'Desktop' });
  assert.equal(await player.connect(), true);
  let delivered;
  instance.options.getOAuthToken(value => { delivered = value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(delivered, 'browser-only-access');
  const play = player.control('play', { uri });
  assert.equal(calls.at(-1), 'activate', 'activation must happen before the first asynchronous step');
  const result = await play;
  assert.equal(result.status.playing, false, 'accepted Web API request is not audible playback proof');
  assert.equal(JSON.parse(calls.find(call => call.url?.endsWith('/play')).init.body).deviceId, 'browser-device');
  await player.control('volume', { value: 30 });
  assert.equal((await player.snapshot()).status.volume, 30);
  await player.control('mute', { value: true });
  await player.control('mute', { value: false });
  assert.equal((await player.snapshot()).status.volume, 30);
  await player.control('pause'); await player.control('next'); await player.control('previous');
  const paused = calls.filter(value => typeof value === 'string').slice(-3);
  assert.deepEqual(paused, ['pause', 'next', 'previous']);
  let finishState;
  instance.getCurrentState = () => new Promise(resolve => { finishState = resolve; });
  const pending = player.snapshot();
  player.reset();
  finishState({ paused: false, track_window: { current_track: { name: 'Must not reappear' } } });
  await assert.rejects(pending, /connection changed/);
  const ios = make({ userAgent: 'iPhone' });
  await ios.connect();
  assert.equal((await ios.snapshot()).status.volume, null);
  await assert.rejects(ios.control('volume', { value: 20 }), /physical volume/);
  instance.events.autoplay_failed({});
  assert.match((await ios.snapshot()).error, /blocked audio/);
  ios.reset();
  const unavailable = module.createSpotifyBrowserPlayer({ navigator: { userAgent: 'Desktop' },
    fetch: async () => response({ authorized: true }),
    loadSDK: async () => ({ Player: class extends Player { connect() { return Promise.resolve(false); } } }),
  });
  await assert.rejects(unavailable.connect(), /did not connect/);
  assert.equal((await unavailable.snapshot()).connected, false);
});
