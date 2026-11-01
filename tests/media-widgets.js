'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { requireAuth } = require('../lib/sessionGuard');
const { createMediaWidgetsRouter, projectMediaReceipt } = require('../lib/mediaWidgets');
const { validateWidgetLayout } = require('../lib/widgetLayout');
const { createMediaClient, validateRequest, validateSpeakers, projectSearch, projectStatus, validArtwork, artworkUrl, MAX_ARTWORK_BYTES } =
  require('../integrations/openclaw/snfx-media/client.cjs');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const uri = 'spotify:album:2noRn2Aes5aoNVsU6iWThc';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=', 'base64');
const artwork = 'data:image/png;base64,' + png.toString('base64');
const speakers = [{ id: 'office', name: 'Office', ip: '192.168.50.20' }];
const sonosStatus = { transport: { State: 'PLAYING' }, nowPlaying: { title: 'A song', artist: 'An artist' }, volume: 20, mute: false };
const spotifyStatus = { is_playing: false, device: { id: 'connect-device', volume_percent: 12 },
  item: { name: 'Music', artists: [{ name: 'Artist' }] } };
function fixture() {
  const calls = [];
  let fail = false;
  const client = createMediaClient({ speakers: () => speakers, defaultSpeakerId: () => 'office',
    stateDir: '/private/native', run: async (binary, args, options) => {
      calls.push({ binary, args, options });
      if (fail) throw new Error('Planted command failure');
      if (binary === 'sonos') return JSON.stringify(sonosStatus);
      if (args.includes('search')) return JSON.stringify({ type: args[args.indexOf('search') + 1], offset: 0, total: 1,
        items: [{ name: 'Discovery', uri, artists: ['Daft Punk'], secret: 'never-project' }] });
      if (args.includes('list')) return JSON.stringify([{ id: 'connect-device', name: 'Desktop',
        is_active: true, is_restricted: false, volume_percent: 12 }]);
      return JSON.stringify(spotifyStatus);
    } });
  return { calls, client, fail() { fail = true; } };
}
test('music requests reject arbitrary commands, option injection, URI injection and invalid volumes before execution', () => {
  for (const input of [
    { provider: 'homeassistant', operation: 'snapshot' },
    { provider: 'spotify', operation: 'search', type: 'album', query: '--config=/private/token' },
    { provider: 'spotify', operation: 'search', type: 'album', query: 'x', offset: -1 },
    { provider: 'sonos', operation: 'control', action: 'exec', deviceId: 'office' },
    { provider: 'sonos', operation: 'control', action: 'volume', deviceId: 'office', value: 101 },
    { provider: 'sonos', operation: 'control', action: 'volume', deviceId: 'office', value: '20' },
    { provider: 'sonos', operation: 'control', action: 'mute', deviceId: 'office', value: 1 },
    { provider: 'spotify', operation: 'control', action: 'play', deviceId: 'x', uri: 'https://evil.invalid/' },
    { provider: 'spotify', operation: 'control', action: 'play', deviceId: 'x', uri: uri + ';rm -rf /' },
    { provider: 'sonos', operation: 'snapshot', command: 'whoami' },
  ]) assert.throws(() => validateRequest(input));
  assert.equal(validateRequest({ provider: 'sonos', operation: 'control', action: 'play', deviceId: 'office', uri }).uri, uri);
  for (const ip of ['127.0.0.1', '8.8.8.8', '169.254.169.254', '192.168.1.1;echo x', 'localhost']) {
    assert.throws(() => validateSpeakers([{ ...speakers[0], ip }]));
  }
  assert.throws(() => validateSpeakers([...speakers, ...speakers]));
});
test('Sonos uses the configured private default with direct IP, never discovery or Home Assistant', async () => {
  const f = fixture();
  const result = await f.client.execute({ provider: 'sonos', operation: 'snapshot' });
  assert.equal(result.selectedDeviceId, 'office');
  assert.equal(result.status.title, 'A song');
  assert.equal(result.status.volume, 20);
  assert.deepEqual(result.devices.map(item => item.id), ['office']);
  assert(!JSON.stringify(result).includes('192.168'));
  assert(f.calls.every(call => call.binary === 'sonos' && call.args.includes('192.168.50.20')));
  assert(f.calls.every(call => !call.args.includes('discover') && !call.args.includes('--name')));
});
test('Spotify searches use persistent OAuth, all categories and bounded pagination without leaking raw fields', async () => {
  for (const type of ['track', 'album', 'playlist', 'artist', 'episode', 'show']) {
    const f = fixture();
    if (type !== 'album') {
      const item = { uri: uri.replace(':album:', ':' + type + ':'), name: 'Result' };
      const result = projectSearch({ type, total: 1, offset: 0, items: [item] }, { type });
      assert.equal(result.items[0].type, type);
    } else {
      const result = await f.client.execute({ provider: 'spotify', operation: 'search', type, query: 'Discovery' });
      assert.equal(result.items[0].detail, 'Daft Punk');
      assert(!JSON.stringify(result).includes('never-project'));
      assert.deepEqual(f.calls[0].args, ['--engine', 'web', '--auth', 'oauth', '--no-input', '--json',
        'search', 'album', 'Discovery', '--limit', '10', '--offset', '0']);
      assert.equal(f.calls[0].options.env.XDG_CONFIG_HOME, path.join('/private/native', 'tool-config'));
    }
  }
  assert.throws(() => projectSearch({ type: 'album', total: 1, offset: 0, items: [] }, { type: 'album' }), /progress/);
  assert.throws(() => projectSearch({ type: 'album', total: 1, offset: 0, items: [{ name: 'x', uri: 'javascript:bad' }] },
    { type: 'album' }), /Invalid/);
  const placeholder = { id: '', uri: '', name: '', type: 'playlist' };
  const visible = { uri: uri.replace(':album:', ':playlist:'), name: 'Jazz' };
  const partial = projectSearch({ type: 'playlist', total: 4, offset: 0, items: [placeholder, visible, placeholder] }, { type: 'playlist' });
  assert.equal(partial.items.length, 1);
  assert.equal(partial.unavailableCount, 2);
  assert.equal(partial.nextOffset, 3, 'Pagination advances over raw Spotify slots, not just playable results');
});
test('Spotify lists Connect plus Sonos targets and defaults to Sonos even without an active Connect session', async () => {
  const f = fixture();
  const result = await f.client.execute({ provider: 'spotify', operation: 'snapshot' });
  assert.equal(result.selectedDeviceId, 'sonos:office');
  assert.deepEqual(result.devices.map(item => item.kind), ['spotify', 'sonos']);
  assert.equal(result.status.deviceId, 'sonos:office');
  assert.equal(result.status.title, 'A song');
  assert.deepEqual(f.calls.map(call => call.binary), ['spogo', 'sonos']);
  const connect = await f.client.execute({ provider: 'spotify', operation: 'snapshot', deviceId: 'connect-device' });
  assert.equal(connect.status.title, 'Music');
  assert.equal(connect.status.artist, 'Artist');
});
test('explicit controls execute once on the selected native target and require a real readback', async () => {
  for (const [provider, action, values, expected] of [
    ['sonos', 'volume', { value: 37 }, ['volume', 'set', '37']],
    ['sonos', 'mute', { value: true }, ['mute', 'on']],
    ['sonos', 'previous', {}, ['prev']],
    ['spotify', 'play', { uri }, ['open', uri]],
  ]) {
    const f = fixture();
    const result = await f.client.execute({ provider, operation: 'control', action,
      deviceId: provider === 'spotify' ? 'sonos:office' : 'office', ...values });
    assert.equal(result.accepted, true);
    const controls = f.calls.filter(call => call.binary === 'sonos' && call.args[0] !== 'status');
    assert.equal(controls.length, 1);
    assert.deepEqual(controls[0].args.slice(0, expected.length), expected);
    assert.equal(f.calls.at(-1).args[0], 'status');
  }
  const f = fixture();
  await f.client.execute({ provider: 'spotify', operation: 'control', action: 'play',
    deviceId: 'connect-device', uri });
  assert(f.calls.some(call => call.binary === 'spogo' && call.args.includes(uri)
    && call.args.includes('--device') && call.args.includes('connect-device')));
});
test('website projection cannot expose native credentials, command output or private speaker addresses', async () => {
  const f = fixture();
  const input = { provider: 'sonos', operation: 'snapshot' };
  const raw = await f.client.execute(input);
  raw.token = 'private-token';
  raw.status.password = 'private-password';
  raw.devices[0].ip = '192.168.50.20';
  const projected = projectMediaReceipt(raw, input);
  assert(!JSON.stringify(projected).includes('private-token'));
  assert(!JSON.stringify(projected).includes('private-password'));
  assert(!JSON.stringify(projected).includes('192.168'));
  assert.throws(() => projectMediaReceipt({ ...raw, status: { ...raw.status, volume: 999 } }, input));
  assert.equal(projectMediaReceipt({ ...raw, status: { ...raw.status, artwork } }, input).status.artwork, artwork);
  for (const unsafe of ['http://192.168.50.20:1400/getaa', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,YmFk',
    'data:image/png;base64,' + Buffer.alloc(MAX_ARTWORK_BYTES + 1).toString('base64')]) {
    assert(!validArtwork(unsafe));
    assert.throws(() => projectMediaReceipt({ ...raw, status: { ...raw.status, artwork: unsafe } }, input));
  }
});
test('native album artwork allows only configured Sonos images or fixed Spotify sources and never follows redirects', async () => {
  const requests = [];
  const raw = { ...sonosStatus, nowPlaying: { ...sonosStatus.nowPlaying, album: 'An album' },
    albumArtURL: 'http://192.168.50.20:1400/getaa?s=1' };
  let source = raw;
  const client = createMediaClient({ speakers: () => speakers, defaultSpeakerId: () => 'office',
    run: async () => JSON.stringify(source),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(png, { headers: { 'Content-Type': 'image/png' } });
    } });
  const input = { provider: 'sonos', operation: 'snapshot' };
  const result = await client.execute(input);
  assert.equal(result.status.artwork, artwork);
  assert.equal(result.status.album, 'An album');
  for (const host of ['i.scdn.co', 'mosaic.scdn.co', 'image-cdn-ak.spotifycdn.com', 'image-cdn-fa.spotifycdn.com']) {
    assert.equal(artworkUrl('https://' + host + '/image/current', speakers), 'https://' + host + '/image/current');
  }
  assert(!JSON.stringify(result).includes('192.168'));
  assert.equal(requests[0].options.redirect, 'error');
  assert.equal(requests[0].options.credentials, 'omit');
  await client.execute(input);
  assert.equal(requests.length, 1, 'The same album is cached, not downloaded by every poll');
  for (const url of ['http://127.0.0.1:1400/getaa', 'http://192.168.50.99:1400/getaa',
    'http://192.168.50.20:1400/private', 'http://192.168.50.20:80/getaa',
    'https://i.scdn.co.evil.invalid/image/a', 'https://user:secret@example.test/image/a', 'file:///private']) {
    assert.throws(() => artworkUrl(url, speakers));
    source = { ...raw, albumArtURL: url };
    const rejected = await client.execute(input);
    assert.equal(rejected.status.artwork, null);
    assert.match(rejected.status.artworkMessage, /unavailable/);
  }
  assert.equal(requests.length, 1, 'Untrusted artwork must never cause an outbound request');
  const credentialUrl = new URL('https://i.scdn.co/image/current');
  credentialUrl.username = 'fixture';
  assert.throws(() => artworkUrl(credentialUrl.href, speakers));
  source = { ...raw, albumArtURL: 'https://i.scdn.co/image/second' };
  const tool = await client.execute(input, undefined, () => {}, false);
  assert.equal(tool.status.artwork, null);
  assert.equal(requests.length, 1, 'AI calls skip artwork fetches and base64 model payloads');
});
test('Spotify artwork resolves the exact current URI without credentials and exposes bounded raster failures', async () => {
  const requests = [];
  const client = createMediaClient({ run: async (_binary, args) => JSON.stringify(args.includes('list')
    ? [{ id: 'connect-device', name: 'Desktop', is_active: true, is_restricted: false }]
    : { ...spotifyStatus, item: { ...spotifyStatus.item, uri: uri.replace(':album:', ':track:'), album: 'An album' } }),
  fetchImpl: async (url, options) => {
    requests.push({ url, options });
    return url.startsWith('https://open.spotify.com/oembed')
      ? Response.json({ thumbnail_url: 'https://image-cdn-fa.spotifycdn.com/image/current' })
      : new Response(png, { headers: { 'Content-Type': 'image/png' } });
  } });
  const input = { provider: 'spotify', operation: 'snapshot', deviceId: 'connect-device' };
  const result = await client.execute(input);
  assert.equal(result.status.artwork, artwork);
  assert.equal(result.status.album, 'An album');
  assert.equal(new URL(requests[0].url).searchParams.get('url'), 'https://open.spotify.com/track/2noRn2Aes5aoNVsU6iWThc');
  assert(requests.every(request => !request.options.headers && request.options.credentials === 'omit'));
  for (const response of [
    new Response(png, { status: 503, headers: { 'Content-Type': 'image/png' } }),
    new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }),
    new Response(Buffer.alloc(MAX_ARTWORK_BYTES + 1), { headers: { 'Content-Type': 'image/png' } }),
    new Response('not an image', { headers: { 'Content-Type': 'image/png' } }),
  ]) {
    const failing = createMediaClient({ speakers: () => speakers, defaultSpeakerId: () => 'office',
      run: async () => JSON.stringify({ ...sonosStatus, albumArtURL: 'https://i.scdn.co/image/current' }),
      fetchImpl: async () => response });
    const snapshot = await failing.execute({ provider: 'sonos', operation: 'snapshot' });
    assert.equal(snapshot.status.artwork, null);
    assert.match(snapshot.status.artworkMessage, /unavailable/);
    assert.equal(snapshot.status.playing, true, 'Artwork errors must not fabricate a playback failure');
  }
});
test('unknown/restricted devices, cancelled authority and failing commands never produce accepted controls', async () => {
  const f = fixture();
  await assert.rejects(f.client.execute({ provider: 'spotify', operation: 'control', action: 'play', deviceId: 'unknown' }), /unavailable/);
  assert(!f.calls.some(call => call.args.includes('play')));
  await assert.rejects(f.client.execute({ provider: 'spotify', operation: 'control', action: 'transfer', deviceId: 'sonos:office' }), /transfer/);
  f.fail();
  await assert.rejects(f.client.execute({ provider: 'sonos', operation: 'control', action: 'play', deviceId: 'office' }), /failure/);
  await assert.rejects(f.client.execute({ provider: 'sonos', operation: 'snapshot' }, undefined, () => { throw new Error('Stale authority'); }), /Stale/);
  await assert.rejects(f.client.execute({ provider: 'sonos', operation: 'snapshot' }, AbortSignal.abort()), /abort/i);
  assert.throws(() => projectStatus('sonos', { ...sonosStatus, volume: null }, 'office'), /Invalid/);
});
test('floating geometry is account-persisted only for the two music widgets and stays bounded', async () => {
  const floating = { x: 20, y: 40, width: 360, height: 560 };
  const layout = { columns: { left: 1, right: 1 }, widgets: {
    spotify: { rail: 'right', column: 0, order: 0, minimized: false, removed: false, floating },
  } };
  assert.deepEqual(validateWidgetLayout(layout).widgets.spotify.floating, floating);
  const { validFloatingWidget } = await import('data:text/javascript;base64,' + Buffer.from(read('public/js/frost/floatingWidgets.js')).toString('base64'));
  assert(validFloatingWidget(floating));
  for (const invalid of [{ ...floating, x: -1 }, { ...floating, height: 0 }, { ...floating, width: Infinity },
    { ...floating, command: 'exec' }]) {
    assert(!validFloatingWidget(invalid));
    assert.throws(() => validateWidgetLayout({ ...layout, widgets: { spotify: { ...layout.widgets.spotify, floating: invalid } } }));
  }
  assert.throws(() => validateWidgetLayout({ ...layout, widgets: { clock: layout.widgets.spotify } }));
});
test('HTTP music controls require authentication and reject body/route spoofing before invoking native gateway', async () => {
  const calls = [];
  let stopped = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = req.headers['x-test-auth'] ? { authenticated: true, username: 'fixture' } : {}; next(); });
  app.use('/api/frost/media', requireAuth, createMediaWidgetsRouter({
    connect: async () => ({ methods: ['snfx.media.execute'], stop() { stopped++; },
      async request(method, input) { calls.push({ method, input }); return { provider: input.provider,
        operation: input.operation, devices: [], status: { playing: false, state: 'No active device',
          deviceId: '', title: '', artist: '', volume: null, muted: null },
        selectedDeviceId: '', checkedAt: new Date().toISOString() }; } }),
    onError() {},
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/frost/media';
  async function request(route, body = {}, auth = true) {
    return fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json',
      ...(auth ? { 'X-Test-Auth': '1' } : {}) }, body: JSON.stringify(body) });
  }
  try {
    assert.equal((await request('/sonos/snapshot', {}, false)).status, 401);
    assert.equal((await request('/sonos/snapshot', { provider: 'spotify' })).status, 400);
    assert.equal((await request('/homeassistant/snapshot')).status, 400);
    assert.equal((await request('/sonos/snapshot')).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(stopped, 1);
    const serverSource = read('server.js');
    assert.match(serverSource, /app\.use\('\/api\/frost\/media', requireAuth, verifyCsrfUnsafe/);
    const plugin = read('integrations/openclaw/snfx-media/index.mjs');
    assert.match(plugin, /context\.assertInvocationCurrent\(\)/);
    assert.match(plugin, /hasCurrentClientAuthority\(\)/);
    assert.match(plugin, /scope: 'operator.write'/);
    assert.match(plugin, /input\.deviceId = input\.provider === 'spotify' \? 'sonos:' \+ id : id/);
    assert.doesNotMatch(plugin, /homeassistant__|shell:\s*true|client.secret/i);
    const prompt = require('../lib/homeAssistantOpenclaw').homeAssistantRoutingSystemPrompt();
    assert.match(prompt, /belong to native Sonos\/Spotify skills, not Home Assistant/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('actual detach header control preserves placement, search DOM, minimize and reversible reattachment', () => {
  const frost = read('public/js/frost/Frost.js');
  const start = frost.indexOf('    function handleWidgetControl(event)');
  const end = frost.indexOf('    let draggedWidget = null;', start);
  assert(start > 0 && end > start);
  const panel = { dataset: { widgetId: 'spotify' }, getAttribute: () => 'Spotify',
    classList: { contains: () => false } };
  let detached = false;
  let saved = { spotify: { rail: 'right', column: 1, order: 4, minimized: false, removed: false } };
  let placed = 0;
  let persisted = 0;
  const geometry = { x: 40, y: 70, width: 360, height: 550 };
  const button = { dataset: { widgetAction: 'detach' }, closest: () => panel, focus() {} };
  const handler = new Function('deps', `
    const {panel,button,floatingWidgets,placeWidget,persistWidgetLayout}=deps;
    let widgetPreferencesReady=true,savedWidgetLayout=deps.saved;
    const surface={addEventListener(){}},contextNotice={},catalogButton={focus(){}};
    const refreshWidgetColumns=()=>{},setWidgetMinimized=()=>{},removeWidget=()=>{};
    ${frost.slice(start, end)}
    return handleWidgetControl;
  `)({ panel, button, saved, floatingWidgets: { host: { addEventListener() {} },
    contains: () => detached, attach() { detached = true; }, release() { detached = false; }, geometry: () => geometry },
  placeWidget() { placed++; }, persistWidgetLayout() { persisted++; } });
  const event = { target: { closest: () => button } };
  handler(event);
  assert.equal(detached, true);
  assert.deepEqual(saved.spotify.floating, geometry);
  assert.equal(saved.spotify.rail, 'right');
  assert.equal(saved.spotify.column, 1);
  assert.equal(saved.spotify.order, 4);
  handler(event);
  assert.equal(detached, false);
  assert.equal(saved.spotify.floating, undefined);
  assert.equal(placed, 2);
  assert.equal(persisted, 2);
});

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.value = ''; this.textContent = ''; }
  append(...nodes) { for (const node of nodes) { node.remove(); this.children.push(node); node.parent = this; } }
  appendChild(node) { this.append(node); return node; }
  prepend(...nodes) { for (const node of nodes.reverse()) { node.remove(); this.children.unshift(node); node.parent = this; } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this); this.parent = null; }
  insertBefore(node, before) { node.remove(); const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, node); node.parent = this; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  querySelectorAll(selector) {
    const matches = node => selector.split(',').map(value => value.trim()).some(value =>
      value.startsWith('.') ? node.className?.split(' ').includes(value.slice(1)) : node.tagName === value);
    return this.children.flatMap(node => [...(matches(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  fire(name) { if (this.disabled) return; for (const fn of this.listeners[name] || []) fn({ preventDefault() {} }); }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10));
test('real Spotify widget submits typed album/playlist searches, selected-device playback and explicit volume without duplicate actions', async () => {
  const { createMediaWidget } = await import('data:text/javascript;base64,' + Buffer.from(read('public/js/frost/mediaWidgets.js')).toString('base64'));
  const calls = [];
  let fail = false;
  let pending = null;
  const widget = createMediaWidget('spotify', { document: { createElement: tag => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag) },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      const operation = url.split('/').at(-1);
      calls.push({ operation, body });
      if (pending) await pending;
      if (fail) return new Response(JSON.stringify({ message: 'Planted native failure' }), { status: 502 });
      return new Response(JSON.stringify(operation === 'search'
        ? { provider: 'spotify', operation, items: [{ uri: uri.replace(':album:', ':' + body.type + ':'),
          type: body.type, name: 'Found music', detail: 'An artist' }], nextOffset: null }
        : { provider: 'spotify', operation, devices: [{ id: 'sonos:office', name: 'Office', kind: 'sonos',
          active: true, restricted: false, volume: null }], selectedDeviceId: 'sonos:office',
          status: { playing: true, state: 'Playing', title: 'Music', artist: 'Artist', album: 'An album', artwork, volume: 20, muted: null },
          checkedAt: new Date().toISOString(), accepted: operation === 'control' }));
    } });
  try {
    widget.start();
    await settle();
    const panel = widget.element;
    const cover = panel.querySelectorAll('img')[0];
    assert.equal(cover.getAttribute('src'), artwork);
    assert.equal(cover.hidden, false);
    assert.equal(cover.alt, 'Album cover for An album');
    assert.equal(panel.dataset.animating, 'true');
    cover.fire('error');
    assert.equal(cover.hidden, true);
    assert(panel.querySelectorAll('.frost-media-help').some(item => /could not be displayed/.test(item.textContent)));
    await widget.refresh();
    assert.equal(cover.hidden, false);
    for (const button of panel.querySelectorAll('.frost-media-icon-button')) {
      assert(button.attributes['aria-label']);
      assert.equal(button.textContent, '');
      assert.equal(button.querySelectorAll('svg').length, 1);
    }
    const form = panel.querySelectorAll('form')[0];
    const query = form.querySelectorAll('input')[0];
    const type = form.querySelectorAll('select')[0];
    query.value = 'Discovery';
    type.value = 'album';
    form.fire('submit'); await settle();
    assert.deepEqual(calls.at(-1), { operation: 'search', body: { query: 'Discovery', type: 'album', offset: 0 } });
    const results = panel.querySelectorAll('.frost-media-results')[0];
    assert.equal(results.children.length, 1);
    let release;
    pending = new Promise(resolve => { release = resolve; });
    results.querySelectorAll('button')[0].fire('click');
    results.querySelectorAll('button')[0].fire('click');
    await settle();
    assert.equal(calls.filter(call => call.operation === 'control').length, 1);
    assert.deepEqual(calls.at(-1).body, { action: 'play', deviceId: 'sonos:office', uri });
    release(); pending = null; await settle();
    const volumeRow = panel.querySelectorAll('.frost-media-volume')[0];
    const volume = volumeRow.querySelectorAll('input')[0];
    volume.value = '38'; volume.fire('input');
    assert.equal(calls.filter(call => call.operation === 'control').length, 1, 'Dragging volume alone never changes playback');
    volumeRow.querySelectorAll('button')[0].fire('click'); await settle();
    assert.equal(calls.at(-1).body.value, 38);
    type.value = 'playlist'; query.value = 'Jazz'; form.fire('submit'); await settle();
    assert.equal(calls.at(-1).body.type, 'playlist');
    fail = true;
    results.querySelectorAll('button')[0].fire('click'); await settle();
    assert.equal(panel.querySelectorAll('.frost-media-message')[0].textContent, 'Planted native failure');
    widget.clear();
    assert.equal(cover.getAttribute('src'), null);
    assert.equal(cover.hidden, true);
    assert.equal(panel.dataset.animating, 'false');
    widget.render({ devices: [], status: { title: 'A song', artist: '', playing: false, state: 'Paused',
      volume: null, artwork: 'https://evil.invalid/art.png' }, checkedAt: new Date().toISOString() });
    assert.equal(cover.getAttribute('src'), null, 'The browser never requests raw/native artwork URLs');
    assert.equal(panel.dataset.animating, 'false');
    widget.clear();
    assert.equal(results.children.length, 0);
    assert.equal(panel.querySelectorAll('select')[0].children.length, 0);
    assert.equal(query.value, '');
  } finally { widget.stop(); }
});
