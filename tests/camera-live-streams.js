'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createCameraLiveStreams } = require('../lib/cameraLiveStreams');
const { createUnifiCameraRouter } = require('../lib/unifiCameraWidget');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const cameraId = 'a'.repeat(24), revision = 'fixture-revision';
function managerFixture(options = {}) {
  const calls = [], errors = [];
  const manager = createCameraLiveStreams({ tunnel: async () => ({ url: 'rtsp://127.0.0.1:12345/private-alias', close: async () => {} }),
    onError: error => errors.push(error),
    spawnProcess(binary, args, options) {
      calls.push({ binary, args, options });
      const child = new EventEmitter();
      child.exitCode = child.signalCode = null;
      child.stderr = { resume() {} };
      child.kill = signal => { child.signalCode = signal; queueMicrotask(() => child.emit('close')); };
      return child;
    }, ...options });
  const start = () => manager.start({ owner: 'owner-a', cameraId, revision,
    expiresAt: Date.now() + 600000, source: { url: 'rtsps://console.invalid/private-alias' } });
  return { manager, start, calls, errors };
}
test('bounded owner-scoped HLS sessions use verified TLS, no audio, private temporary files and exact shutdown', async () => {
  const f = managerFixture();
  try {
    const stream = await f.start();
    assert.equal(f.manager.get(stream.id, 'owner-b'), null);
    assert.equal(f.manager.get(stream.id, 'owner-a'), stream);
    const { args, options } = f.calls[0];
    assert.equal(args[args.indexOf('-i') + 1], 'rtsp://127.0.0.1:12345/private-alias');
    assert(!args.some(arg => arg.startsWith('rtsps:')));
    assert(args.includes('-an'));
    assert.equal(args[args.indexOf('-c:v') + 1], 'libx264');
    assert.match(args[args.indexOf('-vf') + 1], /^fps=12,scale=.*1280.*720/);
    assert.equal(args[args.indexOf('-profile:v') + 1], 'baseline');
    assert.deepEqual(options.stdio, ['ignore', 'ignore', 'pipe']);
    assert.equal((await fs.stat(stream.directory)).mode & 0o777, process.platform === 'win32' ? 0o666 : 0o700);
    await fs.writeFile(path.join(stream.directory, 'live.m3u8'),
      '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\nsegment-0.m4s\n');
    await fs.writeFile(path.join(stream.directory, 'segment-0.m4s'), 'fixture-video');
    assert.match((await f.manager.read(stream, 'live.m3u8')).toString(), /segment-0.m4s/);
    assert.equal((await f.manager.read(stream, 'segment-0.m4s')).toString(), 'fixture-video');
    await assert.rejects(f.manager.read(stream, '../console.pem'), /Invalid stream file/);
    await fs.writeFile(path.join(stream.directory, 'live.m3u8'), '#EXTM3U\nhttps://outside.invalid/video\n');
    await assert.rejects(f.manager.read(stream, 'live.m3u8'), /Invalid camera stream playlist/);
    await fs.writeFile(path.join(stream.directory, 'live.m3u8'),
      '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-KEY:METHOD=AES-128,URI="https://outside.invalid/key"\nsegment-0.m4s\n');
    await assert.rejects(f.manager.read(stream, 'live.m3u8'), /Invalid camera stream playlist/);
    await f.manager.stop(stream);
    assert.equal(f.manager.get(stream.id, 'owner-a'), null);
    await assert.rejects(fs.stat(stream.directory), { code: 'ENOENT' });
    await f.manager.stop(stream);
  } finally { await f.manager.close(); }
});
test('module shutdown invalidates pending camera starts without preventing a later re-enable', async () => {
  let started, release, closed = 0;
  const starting = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const f = managerFixture({ tunnel: async () => {
    started();
    await blocked;
    return { url: 'rtsp://127.0.0.1:12345/private-alias', close: async () => { closed++; } };
  } });
  try {
    const pending = f.start();
    await starting;
    await f.manager.close();
    release();
    await assert.rejects(pending, /closed during stream startup/);
    assert.equal(f.calls.length, 0, 'Shutdown must not start a late FFmpeg process');
    assert.equal(closed, 1, 'The late TLS tunnel must be closed');
    const restored = await f.start();
    assert.equal(f.manager.get(restored.id, 'owner-a'), restored);
    await f.manager.close();
    assert.equal(f.manager.get(restored.id, 'owner-a'), null);
    await assert.rejects(fs.stat(restored.directory), { code: 'ENOENT' });
  } finally { release(); await f.manager.close(); }
});
test('six-stream account limit and process failure cannot turn into a live success response', async () => {
  const f = managerFixture();
  try {
    const streams = await Promise.all(Array.from({ length: 6 }, f.start));
    await assert.rejects(f.start(), /stream limit/);
    streams[0].process.emit('error', new Error('Planted missing ffmpeg'));
    await assert.rejects(f.manager.read(streams[0], 'live.m3u8'), /unavailable/);
    assert.equal(f.errors[0].operation, 'stream-process');
  } finally { await f.manager.close(); }
});
test('live HTTP routes isolate owners and revoke media when native privacy changes during a read', async () => {
  const express = require('express');
  const app = express(); app.use(express.json());
  const f = managerFixture();
  let allowed = true, revokeDuringRead = false, readFailure = false, moduleEnabled = true, disableDuringNative = false;
  app.use((req, _res, next) => { req.sessionID = req.headers['x-owner']; next(); });
  const media = { ...f.manager, async read(stream, filename, signal) {
    if (readFailure) throw new Error('private upstream details');
    const bytes = await f.manager.read(stream, filename, signal);
    if (revokeDuringRead) allowed = false;
    return bytes;
  } };
  app.use('/api/frost/cameras', createUnifiCameraRouter({ streams: media, enabled: () => moduleEnabled, onError() {},
    connect: async () => ({ methods: ['snfx.cameras.execute'], stop() {}, async request(_method, input) {
      if (!allowed) throw new Error('camera-preview-private');
      if (disableDuringNative) moduleEnabled = false;
      return { source: 'unifi-protect-widget', operation: input.operation, cameraId,
        state: { privacy: false, revision, expiresAt: Date.now() + 600000 },
        stream: { url: 'rtsps://console.invalid/private-alias' } };
    } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url, body, owner = 'owner-a') => fetch(base + url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Owner': owner }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/api/frost/cameras', { operation: 'stream', cameraId, expectedRevision: revision })).status, 400);
    const response = await post('/api/frost/cameras/live', { cameraId, expectedRevision: revision });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(Object.keys(result).sort(), ['id', 'url']);
    const stream = f.manager.get(result.id, 'owner-a');
    await fs.writeFile(path.join(stream.directory, 'live.m3u8'), '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\nsegment-0.m4s\n');
    assert.equal((await fetch(base + result.url, { headers: { 'X-Owner': 'owner-b' } })).status, 404);
    const playlist = await fetch(base + result.url, { headers: { 'X-Owner': 'owner-a' } });
    assert.equal(playlist.status, 200);
    assert.match(playlist.headers.get('cache-control'), /private/);
    assert(!JSON.stringify(result).includes('private-alias'));
    revokeDuringRead = true;
    const denied = await fetch(base + result.url, { headers: { 'X-Owner': 'owner-a' } });
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { code: 'camera_view_authority_changed',
      message: 'Camera viewing permission changed or expired. Refresh the viewer to review its state.' });
    assert.equal(f.manager.get(result.id, 'owner-a'), null);
    assert.equal((await fetch(base + result.url, { headers: { 'X-Owner': 'owner-a' } })).status, 404);
    allowed = true;
    revokeDuringRead = false;
    const newStream = await (await post('/api/frost/cameras/live', { cameraId, expectedRevision: revision })).json();
    readFailure = true;
    const upstream = await fetch(base + newStream.url, { headers: { 'X-Owner': 'owner-a' } });
    assert.equal(upstream.status, 502);
    assert.doesNotMatch(JSON.stringify(await upstream.json()), /private upstream details/);
    assert.equal(f.manager.get(newStream.id, 'owner-a'), null);
    readFailure = false;
    disableDuringNative = true;
    const processCount = f.calls.length;
    assert.equal((await post('/api/frost/cameras/live', { cameraId, expectedRevision: revision })).status, 502);
    assert.equal(f.calls.length, processCount, 'An in-flight native receipt must not start playback after module disable');
    moduleEnabled = true;
    disableDuringNative = false;
    assert.equal((await post('/api/frost/cameras/live', { cameraId, expectedRevision: revision })).status, 200);
  } finally {
    await f.manager.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
test('terminal nonfatal HLS network responses stop retries without reacting to retired callbacks', async () => {
  const dom = fixtureDom(), video = dom.document.createElement('video'), instances = [], errors = [], calls = [];
  video.pause = video.load = () => {};
  video.play = async () => {};
  video.canPlayType = () => '';
  class Hls {
    static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest' };
    static ErrorTypes = { NETWORK_ERROR: 'networkError' };
    static isSupported() { return true; }
    constructor() { this.handlers = new Map(); this.destroyed = 0; instances.push(this); }
    on(name, callback) { this.handlers.set(name, callback); }
    loadSource() {}
    attachMedia() {}
    destroy() { this.destroyed++; }
  }
  const id = 'e'.repeat(48);
  const player = dom.load('cameraLivePlayer.js', ['createCameraLivePlayer']).createCameraLivePlayer({
    video, document: dom.document, load: async () => Hls, onPlaying() {}, onError: error => errors.push(error.message),
    fetcher: async url => {
      calls.push(url);
      return new Response(JSON.stringify(url.endsWith('/live') ? { id, url: `/api/frost/cameras/live/${id}/live.m3u8` } : { stopped: true }));
    },
  });
  await player.start(cameraId, revision);
  const first = instances[0];
  const report = first.handlers.get('error');
  report('error', { type: 'networkError', fatal: false, response: { code: 502 } });
  assert.equal(first.destroyed, 0, 'Transient upstream errors retain HLS retry behavior');
  report('error', { type: 'networkError', fatal: false, response: { code: 403 } });
  await settle();
  assert.equal(first.destroyed, 1);
  assert.equal(calls.filter(url => url.endsWith('/stop')).length, 1);
  assert.match(errors[0], /permission changed/);
  await player.start(cameraId, 'new-revision');
  report('error', { type: 'networkError', fatal: false, response: { code: 404 } });
  assert.equal(instances[1].destroyed, 0, 'An old callback cannot stop a newer player');
  assert.equal(errors.length, 1);
  instances[1].handlers.get('error')('error', { type: 'networkError', fatal: false, response: { code: 404 } });
  assert.equal(instances[1].destroyed, 1, 'An expired session is terminal even when HLS marks it nonfatal');
  assert.equal(errors.length, 2);
  player.stop();
  await settle();
});
test('actual live player autoplays muted, destroys buffers on stop and stops late stream creation', async () => {
  const dom = fixtureDom();
  const video = dom.document.createElement('video');
  let paused = 0, loaded = 0, played = 0;
  video.pause = () => { paused++; };
  video.load = () => { loaded++; };
  video.play = async () => { played++; };
  video.canPlayType = () => 'probably';
  const calls = [], id = 'a'.repeat(48), errors = [];
  let release;
  const factory = dom.load('cameraLivePlayer.js', ['createCameraLivePlayer']).createCameraLivePlayer;
  let delayed = false;
  const player = factory({ video, document: dom.document, onError: error => errors.push(error), onPlaying() {},
    fetcher: async (url, init) => {
      calls.push({ url, init });
      if (delayed && url.endsWith('/live')) await new Promise(resolve => { release = resolve; });
      return new Response(JSON.stringify(url.endsWith('/live') ? { id, url: `/api/frost/cameras/live/${id}/live.m3u8` } : { stopped: true }));
    } });
  await player.start(cameraId, revision);
  assert.equal(played, 1); assert.equal(video.muted, true); assert.equal(video.playsInline, true);
  await player.start(cameraId, revision);
  assert.equal(calls.filter(c => c.url.endsWith('/live')).length, 1);
  player.stop(); await settle();
  assert.equal(video.src, undefined);
  assert(paused && loaded);
  assert(calls.some(c => c.url.endsWith('/stop') && c.init.keepalive));
  delayed = true;
  const pending = player.start(cameraId, revision);
  player.stop();
  release();
  await pending;
  assert.equal(calls.filter(c => c.url.endsWith('/stop')).length, 2);
  assert.equal(played, 1);
  assert.deepEqual(errors, []);
});
test('actual MediaSource player uses the local HLS library and tears down on fatal playback failure', async () => {
  const dom = fixtureDom(), video = dom.document.createElement('video'), handlers = new Map(), errors = [];
  video.pause = video.load = () => {};
  video.play = async () => {};
  video.canPlayType = () => '';
  let destroyed = 0, library;
  class Hls {
    static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest' };
    static isSupported() { return true; }
    constructor(options) { assert.equal(options.enableWorker, false); library = this; }
    on(name, callback) { handlers.set(name, callback); }
    loadSource(url) { this.url = url; }
    attachMedia(element) { assert.equal(element, video); }
    destroy() { destroyed++; }
  }
  const calls = [], id = 'b'.repeat(48);
  const player = dom.load('cameraLivePlayer.js', ['createCameraLivePlayer']).createCameraLivePlayer({
    video, document: dom.document, load: async () => Hls, onPlaying() {}, onError: error => errors.push(error.message),
    fetcher: async url => {
      calls.push(url);
      return new Response(JSON.stringify(url.endsWith('/live') ? { id, url: `/api/frost/cameras/live/${id}/live.m3u8` } : { stopped: true }));
    },
  });
  await player.start(cameraId, revision);
  assert.equal(library.url, `/api/frost/cameras/live/${id}/live.m3u8`);
  handlers.get('manifest')();
  handlers.get('error')('error', { fatal: true });
  await settle();
  assert.equal(destroyed, 1);
  assert.equal(calls.filter(url => url.endsWith('/stop')).length, 1);
  assert.match(errors[0], /interrupted/);
});
for (const nativeSupport of ['maybe', 'probably']) {
  test(`MediaSource is preferred over advertised native HLS (${nativeSupport})`, async () => {
    const dom = fixtureDom(), video = dom.document.createElement('video'), errors = [];
    dom.globals.window.MediaSource = {};
    video.pause = video.load = () => {};
    video.canPlayType = () => nativeSupport;
    let library, played = 0;
    video.play = async () => { played++; };
    class Hls {
      static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest' };
      static isSupported() { return true; }
      constructor() { library = this; this.handlers = new Map(); }
      on(name, callback) { this.handlers.set(name, callback); }
      loadSource(url) { this.url = url; }
      attachMedia(element) { assert.equal(element, video); }
      destroy() {}
    }
    const id = 'c'.repeat(48);
    const player = dom.load('cameraLivePlayer.js', ['createCameraLivePlayer']).createCameraLivePlayer({
      video, document: dom.document, load: async () => Hls, onPlaying() {}, onError: error => errors.push(error),
      fetcher: async url => new Response(JSON.stringify(url.endsWith('/live')
        ? { id, url: `/api/frost/cameras/live/${id}/live.m3u8` } : { stopped: true })),
    });
    await player.start(cameraId, revision);
    assert(library, 'Advertised native HLS must not bypass the supported MediaSource player');
    assert.equal(video.src, undefined);
    assert.equal(library.url, `/api/frost/cameras/live/${id}/live.m3u8`);
    library.handlers.get('manifest')();
    await settle();
    assert.equal(played, 1);
    assert.deepEqual(errors, []);
    player.stop();
    await settle();
  });
}
test('native HLS remains usable when MediaSource exists but its codecs are unsupported', async () => {
  const dom = fixtureDom(), video = dom.document.createElement('video'), errors = [];
  dom.globals.window.MediaSource = {};
  video.pause = video.load = () => {};
  video.canPlayType = () => 'probably';
  let played = 0;
  video.play = async () => { played++; };
  const id = 'd'.repeat(48);
  const player = dom.load('cameraLivePlayer.js', ['createCameraLivePlayer']).createCameraLivePlayer({
    video, document: dom.document, load: async () => ({ isSupported: () => false }),
    onPlaying() {}, onError: error => errors.push(error),
    fetcher: async url => new Response(JSON.stringify(url.endsWith('/live')
      ? { id, url: `/api/frost/cameras/live/${id}/live.m3u8` } : { stopped: true })),
  });
  await player.start(cameraId, revision);
  assert.equal(video.src, `/api/frost/cameras/live/${id}/live.m3u8`);
  assert.equal(played, 1);
  assert.deepEqual(errors, []);
  player.stop();
  await settle();
});
