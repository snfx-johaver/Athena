'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { requireAuth } = require('../lib/sessionGuard');
const { projectCameraReceipt, createUnifiCameraRouter } = require('../lib/unifiCameraWidget');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const jpeg = Buffer.from([255, 216, 255, 224, 0, 0, 255, 217]);
const ids = Array.from({ length: 6 }, (_value, index) => String(index + 1).padStart(24, '0'));
const cameras = ids.map((id, index) => ({ id, name: 'Camera ' + (index + 1), isConnected: true, isAdopted: true }));
function fakePlayer({ video, onPlaying }) {
  return {
    async start(id) { video.src = 'fixture-live-' + id; video.hidden = false; onPlaying(); },
    stop() { video.removeAttribute('src'); video.hidden = true; },
  };
}
async function fixture() {
  const { createCameraWidgetControl } = await import('../integrations/openclaw/snfx-unifi/camera-widget.mjs');
  let clock = Date.now();
  const calls = [];
  const controls = { fail: false, delay: null, truncated: false };
  const client = {
    async read() {
      calls.push('inventory');
      if (controls.fail) throw new Error('planted inventory failure');
      return { source: 'unifi-direct', domain: 'protect', operation: 'cameras', data: {
        items: cameras, count: cameras.length, truncated: controls.truncated,
      } };
    },
    async snapshot(cameraId, { assertCurrent }) {
      calls.push(cameraId);
      assertCurrent();
      await controls.delay?.();
      assertCurrent();
      return jpeg;
    },
    async streamSource(cameraId, { assertCurrent }) {
      assertCurrent();
      await controls.delay?.();
      assertCurrent();
      return { url: 'rtsps://console.invalid:7441/' + cameraId, certificateSha256: 'a'.repeat(64) };
    },
  };
  const camera = createCameraWidgetControl({ client: () => client, now: () => clock });
  return { camera, client, calls, controls, advance: ms => { clock += ms; },
    execute: input => camera.execute(input, undefined, () => {}) };
}
test('explicit privacy locks are confirmed in private native storage and survive gateway recreation', async () => {
  const { registerCameraWidget } = await import('../integrations/openclaw/snfx-unifi/camera-widget.mjs');
  const f = await fixture();
  let saved, ignoreWrite = false;
  const store = {
    readFile() { if (saved === undefined) throw Object.assign(new Error('missing'), { code: 'not-found' }); return saved; },
    async writeFile(input) { assert.equal(input.durable, true); if (!ignoreWrite) saved = input.content; },
  };
  function restart() {
    let callback;
    registerCameraWidget({ registerTool() {}, logger: { warn() {} },
      registerGatewayMethod(_method, handler) { callback = handler; } }, () => f.client, store);
    return async params => {
      let output;
      await callback({ params, client: { connect: { role: 'operator', scopes: ['operator.write'] } },
        hasCurrentClientAuthority: () => true, respond: (ok, result, error) => { output = { ok, result, error }; } });
      return output;
    };
  }
  let execute = restart();
  assert.equal((await execute({ operation: 'open' })).result.state.privacy, false);
  assert.equal((await execute({ operation: 'privacy', enabled: true })).ok, true);
  execute = restart();
  assert.equal((await execute({ operation: 'open' })).result.state.privacy, true);
  ignoreWrite = true;
  assert.equal((await execute({ operation: 'privacy', enabled: false })).ok, false, 'ignored save is not confirmed');
  assert.equal((await execute({ operation: 'open' })).result.state.privacy, true);
  ignoreWrite = false;
  assert.equal((await execute({ operation: 'privacy', enabled: false })).ok, true);
  execute = restart();
  assert.equal((await execute({ operation: 'open' })).result.state.privacy, false);
  saved = '{"version":1,"locked":"invalid"}';
  assert.throws(restart, /invalid-camera-privacy-store/);
});
test('RTSPS sources use only exact ready cameras and existing quality channels without configuration writes', async () => {
  const { createUnifiClient } = await import('../integrations/openclaw/snfx-unifi/client.mjs');
  const camera = { ...cameras[0], channels: [
    { id: 0, isRtspEnabled: true, rtspAlias: 'fixture-high' },
    { id: 1, isRtspEnabled: false, rtspAlias: 'disabled-medium' },
    { id: 2, isRtspEnabled: true, rtspAlias: 'fixture-low' },
  ] };
  let bootstrap = { cameras: [camera], nvr: { ports: { rtsps: 7441 } } };
  const calls = [];
  const client = createUnifiClient({ domain: 'protect', origin: 'https://console.invalid',
    username: 'fixture', password: 'fixture', fingerprint: 'a'.repeat(64), request: async (method, pathname) => {
      calls.push([method, pathname]);
      return method === 'POST' ? { data: { id: 'fixture' }, cookies: ['TOKEN=fixture'] } : { data: bootstrap };
    } });
  const options = { assertCurrent() {} };
  assert.equal((await client.streamSource(ids[0], options)).url, 'rtsps://console.invalid:7441/fixture-high');
  assert.equal((await client.streamSource(ids[0], { ...options, grid: true })).url, 'rtsps://console.invalid:7441/fixture-low');
  for (const invalid of [
    { ...camera, isConnected: false }, { ...camera, isAdopted: false }, { ...camera, isUpdating: true },
    { ...camera, channels: [{ id: 0, isRtspEnabled: true, rtspAlias: '../secret?token=fixture' }] },
    { ...camera, channels: [{ id: 3, isRtspEnabled: true, rtspAlias: 'package-channel' }] },
    { ...camera, channels: [{ id: 0, isRtspEnabled: false, rtspAlias: 'disabled' }] },
  ]) {
    bootstrap = { ...bootstrap, cameras: [invalid] };
    await assert.rejects(client.streamSource(ids[0], options), /camera_not_ready|camera_stream_unavailable/);
  }
  bootstrap = { cameras: [camera], nvr: { ports: { rtsps: 65536 } } };
  await assert.rejects(client.streamSource(ids[0], options), /camera_stream_unavailable/);
  const count = calls.length;
  await assert.rejects(client.streamSource(ids[0], { assertCurrent() { throw new Error('revoked'); } }), /revoked/);
  assert.equal(calls.length, count, 'revoked ownership sends no network request');
  assert(calls.every(([method, pathname]) => method === 'POST' && pathname === '/api/auth/login'
    || method === 'GET' && pathname === '/proxy/protect/api/bootstrap'));
});
test('native camera viewer starts private and never fetches frames without an explicit viewing lease', async () => {
  const f = await fixture();
  const status = await f.execute({ operation: 'status' });
  assert.equal(status.state.privacy, true);
  assert.equal(status.cameras.length, 6);
  await assert.rejects(f.execute({ operation: 'snapshot', cameraId: ids[0], expectedRevision: status.state.revision }), /camera-preview-private/);
  assert.deepEqual(f.calls, ['inventory']);
  const view = await f.execute({ operation: 'view', mode: 'grid' });
  assert.equal(view.state.privacy, true, 'changing the view does not disable privacy');
  const visible = await f.execute({ operation: 'privacy', enabled: false });
  const frame = await f.execute({ operation: 'snapshot', cameraId: ids[0], expectedRevision: visible.state.revision });
  assert.equal(projectCameraReceipt(frame, { operation: 'snapshot', cameraId: ids[0], expectedRevision: visible.state.revision }).image,
    'data:image/jpeg;base64,' + jpeg.toString('base64'));
  f.advance(600001);
  await assert.rejects(f.execute({ operation: 'snapshot', cameraId: ids[0], expectedRevision: visible.state.revision }), /camera-preview-private/);
  assert.equal(f.calls.filter(call => call === ids[0]).length, 1);
});
test('all six cameras can be selected individually or together without changing recording or device privacy', async () => {
  const f = await fixture();
  for (const id of ids) {
    const view = await f.execute({ operation: 'view', mode: 'single', cameraId: id });
    assert.equal(view.state.cameraId, id);
    assert.equal(view.state.mode, 'single');
  }
  const grid = await f.execute({ operation: 'view', mode: 'grid' });
  assert.equal(grid.cameras.length, 6);
  assert.equal(grid.state.mode, 'grid');
  assert.deepEqual(f.calls, Array(7).fill('inventory'));
  const visible = await f.execute({ operation: 'privacy', enabled: false });
  f.controls.delay = () => f.execute({ operation: 'privacy', enabled: true });
  await assert.rejects(f.execute({ operation: 'snapshot', cameraId: ids[0], expectedRevision: visible.state.revision }), /camera-preview-private/);
  f.controls.truncated = true;
  await assert.rejects(f.execute({ operation: 'status' }), /camera-inventory-unavailable/);
});
test('camera request and receipt validation reject arbitrary URLs, injected fields, IDs and non-JPEG content', async () => {
  const { validateCameraRequest } = await import('../integrations/openclaw/snfx-unifi/camera-widget.mjs');
  for (const input of [
    { operation: 'status', url: 'https://outside.invalid' },
    { operation: 'snapshot', cameraId: '../private', expectedRevision: 'x' },
    { operation: 'privacy', enabled: 'false' }, { operation: 'view', mode: 'single' },
    { operation: 'recording', enabled: false },
  ]) assert.throws(() => validateCameraRequest(input));
  const f = await fixture();
  const enabled = await f.execute({ operation: 'privacy', enabled: false });
  const input = { operation: 'snapshot', cameraId: ids[0], expectedRevision: enabled.state.revision };
  const frame = await f.execute(input);
  assert.throws(() => projectCameraReceipt({ ...frame, image: 'data:image/svg+xml;base64,PHN2Zy8+' }, input));
  assert.throws(() => projectCameraReceipt({ ...frame, cameraId: ids[1] }, input));
  assert.throws(() => projectCameraReceipt({ ...frame, state: { ...frame.state, privacy: true } }, input));
  const projected = projectCameraReceipt({ ...(await f.execute({ operation: 'status' })), token: 'must-not-leak' }, { operation: 'status' });
  assert.equal(projected.token, undefined);
});
test('direct Protect snapshots reuse authenticated TLS transport and validate camera membership before fetching bytes', async () => {
  const { createUnifiClient } = await import('../integrations/openclaw/snfx-unifi/client.mjs');
  const calls = [];
  let beforeSendCount = 0;
  const client = createUnifiClient({ domain: 'protect', origin: 'https://console.invalid', username: 'fixture', password: 'fixture',
    request: async (method, pathname, options) => {
      options.beforeSend?.();
      calls.push({ method, pathname, options });
      if (method === 'POST') return { data: { id: 'fixture-user' }, cookies: ['TOKEN=fixture-cookie'], csrfToken: 'fixture-csrf' };
      if (pathname.endsWith('bootstrap')) return { data: { cameras } };
      return { data: jpeg };
    },
  });
  await assert.rejects(client.snapshot('bad', { assertCurrent() {} }), /invalid_camera_request/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await client.snapshot(ids[0], { assertCurrent() { beforeSendCount++; } }), jpeg);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1, 'only authentication is a POST');
  assert.match(calls[2].pathname, new RegExp('^/proxy/protect/api/cameras/' + ids[0] + '/snapshot\\?w=640&h=360&force=true&ts=\\d+$'));
  assert.equal(calls[2].options.responseType, 'jpeg');
  assert(beforeSendCount >= 6);
  const before = calls.length;
  await assert.rejects(client.snapshot('f'.repeat(24), { assertCurrent() {} }), /camera_not_ready/);
  assert.equal(calls.length, before + 1, 'unknown camera is rejected before the snapshot request');
  await assert.rejects(client.snapshot(ids[0], { assertCurrent() { throw new Error('revoked'); } }), /revoked/);
});
test('native AI and operator camera callbacks enforce authority before image access and never expose images to the model', async () => {
  const { registerCameraWidget } = await import('../integrations/openclaw/snfx-unifi/camera-widget.mjs');
  const tools = [], methods = new Map();
  let clients = 0;
  registerCameraWidget({ registerTool: descriptor => tools.push(descriptor),
    registerGatewayMethod: (name, callback) => methods.set(name, callback), logger: { warn() {} } },
  () => { clients++; throw new Error('credential tripwire'); });
  await assert.rejects(tools[0].create({}).execute('x', { operation: 'status' }), /current-camera-invocation-required/);
  await assert.rejects(tools[0].create({}).execute('x', { operation: 'snapshot', cameraId: ids[0] }), /images-not-for-model-context/);
  let response;
  await methods.get('snfx.cameras.execute')({ params: { operation: 'status' },
    client: { connect: { role: 'operator', scopes: ['operator.read'] } }, hasCurrentClientAuthority: () => true,
    respond: (...args) => { response = args; } });
  assert.equal(response[0], false);
  assert.equal(clients, 0);
});
test('snapshot transport failures invalidate cached authentication for the next explicit refresh without retrying', async () => {
  const { createUnifiClient } = await import('../integrations/openclaw/snfx-unifi/client.mjs');
  for (const failAt of ['bootstrap', 'snapshot']) {
    let logins = 0;
    let failed = false;
    let attempts = 0;
    const client = createUnifiClient({ domain: 'protect', origin: 'https://console.invalid', username: 'fixture', password: 'fixture',
      request: async (method, pathname) => {
        if (method === 'POST') { logins++; return { data: { id: 'fixture' }, cookies: ['TOKEN=fixture'] }; }
        if (pathname.includes(failAt) && !failed) { failed = true; throw new Error('expired fixture session'); }
        if (pathname.endsWith('bootstrap')) return { data: { cameras } };
        attempts++;
        return { data: jpeg };
      },
    });
    await assert.rejects(client.snapshot(ids[0], { assertCurrent() {} }), /expired fixture session/);
    assert.equal(logins, 1);
    assert.equal(attempts, 0);
    assert.deepEqual(await client.snapshot(ids[0], { assertCurrent() {} }), jpeg);
    assert.equal(logins, 2, failAt);
    assert.equal(attempts, 1);
  }
});
test('camera HTTP bridge is authenticated, bounded, private and routes all controls through OpenClaw', async () => {
  const f = await fixture();
  const vendor = require.resolve('hls.js/dist/hls.min.js');
  const temporary = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-camera-player-'));
  const fixturePlayer = path.join(temporary, 'player.js');
  fs.copyFileSync(vendor, fixturePlayer);
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.session = req.headers['x-fixture-auth'] ? { authenticated: true } : {}; next(); });
  app.use((_req, res, next) => {
    const send = res.sendFile;
    res.sendFile = function (file) {
      assert.equal(file, vendor);
      // Express otherwise hides the payload when this checkout lives under .copilot.
      return send.call(this, fixturePlayer);
    };
    next();
  });
  let connected = 0, stopped = 0;
  app.use('/cameras', requireAuth, createUnifiCameraRouter({
    connect: async () => { connected++; return { methods: ['snfx.cameras.execute'], stop() { stopped++; },
      request: (_method, input) => f.execute(input) }; }, onError() {},
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const playerUrl = 'http://127.0.0.1:' + server.address().port + '/cameras/player.js?v=1';
    const deniedPlayer = await fetch(playerUrl);
    assert.equal(deniedPlayer.status, 401);
    await deniedPlayer.arrayBuffer();
    const player = await fetch(playerUrl, { headers: { 'X-Fixture-Auth': '1' } });
    assert.equal(player.status, 200);
    assert.equal(player.headers.get('cache-control'), 'private, max-age=86400');
    assert.match(player.headers.get('content-type'), /javascript/);
    assert(Buffer.from(await player.arrayBuffer()).equals(fs.readFileSync(require.resolve('hls.js/dist/hls.min.js'))));
    assert.equal(connected, 0, 'Loading the vendor player must not start native camera work');
    const request = (body, auth = true) => fetch('http://127.0.0.1:' + server.address().port + '/cameras', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { 'X-Fixture-Auth': '1' } : {}) },
      body: JSON.stringify(body),
    });
    assert.equal((await request({ operation: 'status' }, false)).status, 401);
    assert.equal((await request({ operation: 'status', url: 'https://outside.invalid' })).status, 400);
    const response = await request({ operation: 'status' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal((await response.json()).cameras.length, 6);
    assert.equal(connected, 1); assert.equal(stopped, 1);
    assert.match(read('server.js'), /'\/api\/frost\/cameras', requireAuth, verifyCsrfUnsafe/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.unlinkSync(fixturePlayer); fs.rmdirSync(temporary);
  }
});
test('actual camera widget has all six selections, grid, icon controls and clears images on privacy and lifecycle changes', async () => {
  const f = await fixture();
  const dom = fixtureDom();
  const { createUnifiCameraWidget, defaultCameraFloatingGeometry } = dom.load('unifiCameraWidget.js',
    ['createUnifiCameraWidget', 'defaultCameraFloatingGeometry']);
  const calls = [];
  const widget = createUnifiCameraWidget({ document: dom.document, createPlayer: fakePlayer, fetch: async (_url, init) => {
    const input = JSON.parse(init.body); calls.push(input);
    return new Response(JSON.stringify(await f.execute(input)), { headers: { 'Content-Type': 'application/json' } });
  } });
  dom.document.body.appendChild(widget.element);
  widget.start(); await settle();
  assert.equal(widget.element.querySelectorAll('option').length, 6);
  assert.equal(calls.filter(input => input.operation === 'snapshot').length, 0);
  assert.equal(widget.element.dataset.privacy, 'false');
  const message = widget.element.querySelector('.frost-native-message');
  assert.equal(widget.element.querySelectorAll('.frost-native-message').length, 1);
  assert.equal(message.textContent, '');
  assert.equal(message.hidden, true);
  assert.deepEqual(defaultCameraFloatingGeometry(1400, 900), { x: 250, y: 40, width: 900, height: 720 });
  const runCycle = async () => {
    const timer = [...dom.timers.values()].find(timer => timer.delay === 0 || timer.delay === 5000);
    assert(timer, 'a real refresh timer must exist');
    timer.callback(); await settle();
  };
  dom.button(widget.element, 'Show all cameras in a grid').fire('click'); await settle();
  await runCycle();
  assert.equal(widget.element.querySelectorAll('.frost-camera-tile').length, 6);
  assert.equal(widget.element.querySelectorAll('video').filter(image => image.src).length, 6);
  assert.equal(message.textContent, '');
  assert.equal(message.hidden, true);
  assert.equal(calls.filter(input => input.operation === 'snapshot').length, 0, 'Live playback never polls JPEG snapshots');
  dom.button(widget.element, 'Hide camera previews: turn display privacy on').fire('click');
  assert.equal(widget.element.querySelectorAll('video').some(image => image.src), false, 'privacy clears immediately, before acknowledgment');
  await settle();
  assert.match(message.textContent, /Display privacy is on/);
  assert.equal(message.hidden, false);
  widget.stop();
  assert.equal(widget.element.querySelectorAll('video').some(image => image.src), false);
  widget.clear();
  assert.equal(widget.element.querySelectorAll('option').length, 0);
  assert.equal(widget.element.querySelectorAll('video').length, 0);
  assert.equal(dom.timers.size, 0);
  const source = read('public/js/frost/Frost.js');
  assert.match(source, /savedWidgetLayout\['unifi-cameras'\] = \{ rail: 'right', column: 0, order: 0, minimized: false, removed: false,\s*floating: defaultCameraFloatingGeometry/);
});
test('voice opens both widget targets while camera selection, grid and privacy requests remain native AI turns', () => {
  const source = read('public/js/frost/widgetContext.js').replace(/^export /gm, '');
  const { parseWidgetCommand, contextualWidgetIds } = new Function(source + '\nreturn {parseWidgetCommand, contextualWidgetIds};')();
  assert.deepEqual(parseWidgetCommand('Open the Microsoft To Do widget').ids, ['microsoft-todo']);
  assert.deepEqual(parseWidgetCommand('Open the To Do widget').ids, ['microsoft-todo']);
  assert.deepEqual(parseWidgetCommand('Open cameras').ids, ['unifi-cameras']);
  assert.deepEqual(parseWidgetCommand('Close the UniFi cameras widget').ids, ['unifi-cameras']);
  for (const text of ['Show all cameras in a grid', 'Show front door camera', 'Turn camera privacy off', 'Switch to the next camera']) {
    assert.equal(parseWidgetCommand(text), null, text);
    assert(contextualWidgetIds(text).includes('unifi-cameras'), text);
  }
});
test('opening starts live playback, lifecycle pauses stop it, and explicit privacy survives reopening', async () => {
  const f = await fixture();
  await f.execute({ operation: 'view', mode: 'grid' });
  await f.execute({ operation: 'privacy', enabled: false });
  const dom = fixtureDom();
  const { createUnifiCameraWidget } = dom.load('unifiCameraWidget.js', ['createUnifiCameraWidget']);
  const widget = createUnifiCameraWidget({ document: dom.document, createPlayer: fakePlayer, fetch: async (_url, init) =>
    new Response(JSON.stringify(await f.execute(JSON.parse(init.body))), { headers: { 'Content-Type': 'application/json' } }) });
  dom.document.body.appendChild(widget.element);
  widget.start();
  await settle();
  assert.equal(widget.element.querySelectorAll('video').filter(image => image.src).length, 6);
  widget.stop();
  assert.equal(widget.element.querySelectorAll('video').some(image => image.src), false);
  widget.start();
  await settle();
  assert.equal(widget.element.querySelectorAll('video').filter(image => image.src).length, 6);
  await f.execute({ operation: 'privacy', enabled: true });
  widget.stop();
  widget.start();
  await settle();
  assert.equal(widget.element.querySelectorAll('video').some(image => image.src), false);
  widget.clear();
});
test('internal stream authority is revision-bound, expires and never reaches the AI camera tool', async () => {
  const f = await fixture();
  const open = await f.execute({ operation: 'open' });
  assert.equal(projectCameraReceipt(open, { operation: 'open' }).state.privacy, false);
  const input = { operation: 'stream', cameraId: ids[0], expectedRevision: open.state.revision };
  const source = await f.execute(input);
  assert.equal(source.stream.url, 'rtsps://console.invalid:7441/' + ids[0]);
  await f.execute({ ...input, operation: 'stream-authorize' });
  f.controls.delay = () => f.execute({ operation: 'privacy', enabled: true });
  await assert.rejects(f.execute(input), /camera-preview-private/);
  const reopened = await f.execute({ operation: 'open' });
  assert.equal(reopened.state.privacy, true, 'explicit privacy cannot be undone by reopening');
  assert.match(read('integrations/openclaw/snfx-unifi/camera-widget.mjs'),
    /if \(!\['status', 'view', 'privacy'\]\.includes\(input.operation\)\) fail/);
});
