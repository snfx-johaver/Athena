'use strict';

// REGRESSION PROBE: OpenClaw gateway + Hermes status must be FAIL-SAFE and HONEST.
//
// Two failures are guarded here, and they pull in opposite directions.
//
// 1. THE SITE MUST NOT DEPEND ON THE NAS. Both upstreams live on a LAN the
//    production container is not always on. A probe that throws, hangs, or is
//    awaited at startup converts "the NAS is off" into "snfx.nl is down".
//
// 2. THE STATUS MUST NOT LIE. The opposite fix -- swallow the error and return
//    a plausible-looking object -- is worse than an outage, because it is
//    invisible. If OpenClaw is unreachable the surface says unreachable.
//
// A third, quieter property is asserted because the payload makes it easy to
// get wrong: hello-ok carries agent heartbeat PROMPTS, session keys, container
// filesystem paths and the gateway's LAN IP. The summariser is an allowlist and
// these checks prove it behaves like one, including against a payload with a
// field nobody has seen yet.
//
// The fake gateway reproduces the two measured traps of the real host: the
// `connect.challenge`-then-`connect` handshake, and password auth in which the
// 64-char OPENCLAW_GATEWAY_TOKEN is rejected as a MISSING password. Point the
// client at token auth and the auth assertions go red, exactly as the NAS does.
//
// Run: node tests/openclaw-gateway-status.js

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const http = require('http');
const vm = require('vm');

const root = path.join(__dirname, '..');
const gateway = require(path.join(root, 'lib/openclawGateway.js'));
const hermes = require(path.join(root, 'lib/hermesAgent.js'));
const { containsPrivateHost } = require(path.join(root, 'lib/publicPayloadGuard.js'));
const {
  applyGatewaySettings,
  maskGatewaySecrets,
} = require(path.join(root, 'lib/gatewayIntegrationSettings.js'));
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const adminHtml = fs.readFileSync(path.join(root, 'public/admin/index.html'), 'utf8');
const adminJs = fs.readFileSync(path.join(root, 'public/js/admin.js'), 'utf8');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      return r.then(
        () => { passed += 1; console.log(`  ok  ${name}`); },
        (err) => { failed += 1; console.error(`  FAIL  ${name}`); console.error(`        ${err.message}`); }
      );
    }
    passed += 1;
    console.log(`  ok  ${name}`);
    return Promise.resolve();
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
    return Promise.resolve();
  }
}

// A hello-ok shaped like the one measured from OpenClaw 2026.7.1, including the
// fields that must NOT survive summarisation.
const REAL_SHAPED_HELLO = {
  type: 'hello-ok',
  protocol: 4,
  server: { version: '2026.7.1', connId: '88a4d2d0-0bed-439a-9177-8d228ea1a355' },
  auth: { role: 'operator', scopes: [] },
  policy: { maxPayload: 26214400 },
  snapshot: {
    uptimeMs: 93246135,
    updateAvailable: { currentVersion: '2026.7.1', latestVersion: '2026.9.1', channel: 'latest' },
    presence: [
      { host: 'nas-host', ip: '10.99.99.1', mode: 'gateway', reason: 'self', version: '2026.7.1' },
      { host: 'cli', ip: '10.99.99.2', mode: 'backend', reason: 'connect' },
      { host: 'cli', ip: '10.99.99.2', mode: 'backend', reason: 'disconnect' },
    ],
    health: {
      ok: true,
      eventLoop: { degraded: false, delayP99Ms: 21.2 },
      plugins: { loaded: ['canvas', 'device-pair', 'memory-core'], errors: [] },
      defaultAgentId: 'main',
      agents: [
        {
          agentId: 'main',
          name: 'Frost',
          isDefault: true,
          heartbeat: {
            enabled: true,
            prompt: 'Read HEARTBEAT.md if it exists (workspace context). Follow it strictly.',
          },
          sessions: {
            path: '/home/node/.openclaw/agents/main/sessions/sessions.json',
            count: 5,
            recent: [{ key: 'agent:main:dashboard:195b75cf-ed45', updatedAt: 1788464884965 }],
          },
        },
      ],
    },
  },
};

// ---------------------------------------------------------------------------
// A fake gateway speaking the measured protocol.
// ---------------------------------------------------------------------------
// Implemented as a raw RFC6455 server rather than a mock object so the client's
// real framing, JSON parsing and handshake sequencing are exercised. A mock
// would pass while the shipped client sent a malformed connect frame.
const crypto = require('crypto');

function encodeFrame(str) {
  const payload = Buffer.from(str, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeFrames(buf) {
  const out = [];
  let i = 0;
  while (i + 2 <= buf.length) {
    const opcode = buf[i] & 0x0f;
    const masked = (buf[i + 1] & 0x80) !== 0;
    let len = buf[i + 1] & 0x7f;
    let off = i + 2;
    if (len === 126) { len = buf.readUInt16BE(off); off += 2; }
    else if (len === 127) { len = Number(buf.readBigUInt64BE(off)); off += 8; }
    let mask = null;
    if (masked) { mask = buf.slice(off, off + 4); off += 4; }
    if (off + len > buf.length) break;
    const data = Buffer.from(buf.slice(off, off + len));
    if (mask) for (let k = 0; k < data.length; k++) data[k] ^= mask[k % 4];
    if (opcode === 1) out.push(data.toString('utf8'));
    i = off + len;
  }
  return { frames: out, consumed: i };
}

// behaviour: 'ok' | 'refuse' (close before challenge) | 'silent' (never answer)
function startFakeGateway({ password, behaviour = 'ok', hello = REAL_SHAPED_HELLO }) {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const sockets = new Set();

  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    // Reproduces /__openclaw__/ws: socket opens, then closes with no challenge.
    if (behaviour === 'refuse') { socket.end(); return; }
    if (behaviour === 'silent') return;

    socket.write(
      encodeFrame(JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'n', ts: Date.now() } }))
    );

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const { frames, consumed } = decodeFrames(buf);
      buf = buf.slice(consumed);
      for (const raw of frames) {
        let msg;
        try { msg = JSON.parse(raw); } catch { continue; }
        if (msg.method !== 'connect') continue;
        const auth = (msg.params && msg.params.auth) || {};
        // The measured rule: password mode reads auth.password ONLY. A token --
        // even the correct 64-char gateway token -- is a MISSING password.
        if (typeof auth.password !== 'string' || auth.password.length === 0) {
          socket.write(encodeFrame(JSON.stringify({
            type: 'res', id: msg.id, ok: false,
            error: { code: 'INVALID_REQUEST', message: 'unauthorized: gateway password missing (provide gateway auth password)' },
          })));
          return;
        }
        if (auth.password !== password) {
          socket.write(encodeFrame(JSON.stringify({
            type: 'res', id: msg.id, ok: false,
            error: { code: 'INVALID_REQUEST', message: 'unauthorized: gateway password mismatch (provide gateway auth password)' },
          })));
          return;
        }
        socket.write(encodeFrame(JSON.stringify({ type: 'res', id: msg.id, ok: true, payload: hello })));
      }
    });
    socket.on('error', () => {});
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      // Destroying live sockets before close() matters on Windows: leaving an
      // upgraded socket attached at process exit aborts libuv during teardown,
      // which would fail the suite with a nonzero exit after every assertion
      // had already passed.
      const stop = () =>
        new Promise((done) => {
          for (const s of sockets) { try { s.destroy(); } catch { /* already gone */ } }
          sockets.clear();
          server.close(() => done());
        });
      resolve({ server, stop, url: `ws://127.0.0.1:${port}/`, port });
    });
  });
}

(async () => {
  console.log('OpenClaw gateway status\n');

  // -------------------------------------------------------------------------
  // Configuration: absent means DISABLED, never a baked-in default.
  // -------------------------------------------------------------------------
  await check('unconfigured gateway reports not_configured, never throws', async () => {
    gateway.resetGatewayCache();
    const s = await gateway.getGatewayStatus({ env: {} });
    assert.strictEqual(s.reachable, false);
    assert.strictEqual(s.reason, gateway.REASON.DISABLED);
  });

  await check('configured URL without a password reports missing_password', async () => {
    gateway.resetGatewayCache();
    const s = await gateway.getGatewayStatus({ env: { OPENCLAW_GATEWAY_URL: 'ws://example.invalid/' } });
    assert.strictEqual(s.reachable, false);
    assert.strictEqual(s.reason, gateway.REASON.NO_PASSWORD);
  });

  await check('no LAN address is compiled into the module (default config is empty)', () => {
    const cfg = gateway.readConfig({});
    assert.strictEqual(cfg.url, '');
    assert.strictEqual(cfg.configured, false);
    const src = fs.readFileSync(path.join(root, 'lib/openclawGateway.js'), 'utf8');
    // Comments legitimately discuss the discovery, but no executable default
    // may carry an address. Assert on non-comment lines only.
    const code = src
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join('\n');
    assert.ok(!/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(code), 'IP literal in executable code');
  });

  // -------------------------------------------------------------------------
  // Fail-safe: unreachable hosts must not throw and must not stall forever.
  // -------------------------------------------------------------------------
  await check('unreachable host resolves to unreachable rather than rejecting', async () => {
    gateway.resetGatewayCache();
    const s = await gateway.getGatewayStatus({
      env: { OPENCLAW_GATEWAY_URL: 'ws://127.0.0.1:1/', OPENCLAW_GATEWAY_PASSWORD: 'x', OPENCLAW_GATEWAY_TIMEOUT_MS: '1500' },
    });
    assert.strictEqual(s.reachable, false);
    assert.ok([gateway.REASON.UNREACHABLE, gateway.REASON.TIMEOUT].includes(s.reason), `got ${s.reason}`);
  });

  await check('a socket that opens then closes without a challenge is NOT reported up', async () => {
    // This is the measured behaviour of /__openclaw__/ws. Treating "connected"
    // as "healthy" would report a live gateway on a path that refuses us.
    //
    // The assertion requires a PROMPT failure, not merely a falsy `reachable`:
    // without prompt detection the probe still ends up not-reachable, but only
    // by burning the whole timeout budget, so every refused connection would
    // cost a full stall.
    //
    // MEASURED LIMIT OF THIS CHECK, stated rather than implied: `onerror` and
    // `onclose` in the client are REDUNDANT here -- deleting either one alone
    // leaves this green, because the surviving handler still reports promptly.
    // Deleting BOTH turns it red. So this pins the property "a refused
    // handshake fails fast", which is the behaviour that matters, and does not
    // claim to pin either individual handler.
    const fake = await startFakeGateway({ password: 'pw', behaviour: 'refuse' });
    gateway.resetGatewayCache();
    const started = Date.now();
    const s = await gateway.getGatewayStatus({
      env: { OPENCLAW_GATEWAY_URL: fake.url, OPENCLAW_GATEWAY_PASSWORD: 'pw', OPENCLAW_GATEWAY_TIMEOUT_MS: '4000' },
    });
    const elapsed = Date.now() - started;
    await fake.stop();
    assert.strictEqual(s.reachable, false, 'refused handshake reported as reachable');
    assert.strictEqual(s.reason, gateway.REASON.UNREACHABLE, `expected prompt unreachable, got ${s.reason}`);
    assert.ok(elapsed < 3000, `close was not detected promptly (${elapsed}ms) -- it fell through to the timeout`);
  });

  await check('a silent peer times out within the configured budget', async () => {
    const fake = await startFakeGateway({ password: 'pw', behaviour: 'silent' });
    gateway.resetGatewayCache();
    const started = Date.now();
    const s = await gateway.getGatewayStatus({
      env: { OPENCLAW_GATEWAY_URL: fake.url, OPENCLAW_GATEWAY_PASSWORD: 'pw', OPENCLAW_GATEWAY_TIMEOUT_MS: '900' },
    });
    const elapsed = Date.now() - started;
    await fake.stop();
    assert.strictEqual(s.reason, gateway.REASON.TIMEOUT);
    assert.ok(elapsed < 5000, `timeout not bounded: ${elapsed}ms`);
  });

  // -------------------------------------------------------------------------
  // Auth: the measured discriminator.
  // -------------------------------------------------------------------------
  await check('correct password completes the handshake and reports the real version', async () => {
    const fake = await startFakeGateway({ password: 'correct-horse-battery' });
    gateway.resetGatewayCache();
    const s = await gateway.getGatewayStatus({
      env: { OPENCLAW_GATEWAY_URL: fake.url, OPENCLAW_GATEWAY_PASSWORD: 'correct-horse-battery', OPENCLAW_GATEWAY_TIMEOUT_MS: '3000' },
    });
    await fake.stop();
    assert.strictEqual(s.reachable, true, `expected reachable, got ${JSON.stringify(s)}`);
    assert.strictEqual(s.version, '2026.7.1');
    assert.strictEqual(s.protocol, 4);
  });

  await check('MUST-FAIL CONTROL: wrong password is auth_failed, not reachable', async () => {
    const fake = await startFakeGateway({ password: 'correct-horse-battery' });
    gateway.resetGatewayCache();
    const s = await gateway.getGatewayStatus({
      env: { OPENCLAW_GATEWAY_URL: fake.url, OPENCLAW_GATEWAY_PASSWORD: 'wrong-password-here', OPENCLAW_GATEWAY_TIMEOUT_MS: '3000' },
    });
    await fake.stop();
    assert.strictEqual(s.reachable, false, 'wrong password reported as reachable');
    assert.strictEqual(s.reason, gateway.REASON.AUTH_FAILED);
  });

  await check('the gateway error message is never propagated to the caller', async () => {
    const fake = await startFakeGateway({ password: 'pw' });
    gateway.resetGatewayCache();
    const s = await gateway.getGatewayStatus({
      env: { OPENCLAW_GATEWAY_URL: fake.url, OPENCLAW_GATEWAY_PASSWORD: 'nope', OPENCLAW_GATEWAY_TIMEOUT_MS: '3000' },
    });
    await fake.stop();
    assert.ok(!JSON.stringify(s).includes('gateway password'), 'remote error prose leaked into payload');
  });

  await check('client identity matches the schema the gateway actually accepts', () => {
    // Measured: mode "operator" is REJECTED; only "backend"/"node" validate.
    assert.ok(['cli', 'gateway-client'].includes(gateway.CLIENT_ID));
    assert.ok(['backend', 'node'].includes(gateway.CLIENT_MODE));
  });

  // -------------------------------------------------------------------------
  // Honesty and non-leakage of the summarised payload.
  // -------------------------------------------------------------------------
  await check('summary never invents a version when the payload has none', () => {
    const s = gateway.summariseHello({ type: 'hello-ok', snapshot: {} });
    assert.strictEqual(s.version, null);
    assert.strictEqual(s.healthy, false);
  });

  await check('summary drops heartbeat prompts, session keys and file paths', () => {
    const s = gateway.summariseHello(REAL_SHAPED_HELLO);
    const json = JSON.stringify(s);
    assert.ok(!json.includes('HEARTBEAT.md'), 'heartbeat prompt leaked');
    assert.ok(!json.includes('sessions.json'), 'filesystem path leaked');
    assert.ok(!json.includes('/home/node'), 'container path leaked');
    assert.ok(!json.includes('agent:main:'), 'session key leaked');
    assert.ok(!json.includes('connId'), 'connection id leaked');
  });

  await check('summary contains no private LAN address', () => {
    const s = gateway.summariseHello(REAL_SHAPED_HELLO);
    assert.ok(!containsPrivateHost(JSON.stringify(s)), 'private host leaked into status payload');
  });

  await check('summary is an ALLOWLIST: an unknown future field does not pass through', () => {
    const hello = JSON.parse(JSON.stringify(REAL_SHAPED_HELLO));
    hello.snapshot.health.futureSecretField = 'sk-should-never-appear';
    hello.snapshot.brandNewSection = { apiKey: 'sk-also-never' };
    const json = JSON.stringify(gateway.summariseHello(hello));
    assert.ok(!json.includes('should-never-appear'), 'denylist behaviour: unknown field passed through');
    assert.ok(!json.includes('also-never'), 'denylist behaviour: unknown section passed through');
  });

  await check('summary keeps the genuinely useful measured facts', () => {
    const s = gateway.summariseHello(REAL_SHAPED_HELLO);
    assert.strictEqual(s.healthy, true);
    assert.strictEqual(s.pluginsLoaded, 3);
    assert.strictEqual(s.pluginErrors, 0);
    assert.strictEqual(s.uptimeMs, 93246135);
    assert.strictEqual(s.connectedNodes, 1, 'only reason:"connect" records count');
    assert.strictEqual(s.updateAvailable, true);
    assert.deepStrictEqual(s.agents, [{ id: 'main', name: 'Frost', isDefault: true, sessionCount: 5 }]);
  });

  // -------------------------------------------------------------------------
  // Hermes.
  // -------------------------------------------------------------------------
  console.log('\nHermes agent status\n');

  await check('Hermes probes the AUTHENTICATED path, not /health', () => {
    // /health answers 200 without a credential, so it cannot distinguish "up"
    // from "up but rejecting our key". Aim the probe there and this goes red.
    assert.strictEqual(hermes.PROBE_PATH, '/v1/models');
  });

  await check('unconfigured Hermes reports not_configured', async () => {
    hermes.resetHermesCache();
    const s = await hermes.getHermesStatus({ env: {} });
    assert.strictEqual(s.reachable, false);
    assert.strictEqual(s.reason, hermes.REASON.DISABLED);
  });

  await check('Hermes without an API key reports missing_api_key', async () => {
    hermes.resetHermesCache();
    const s = await hermes.getHermesStatus({ env: { HERMES_BASE_URL: 'http://example.invalid' } });
    assert.strictEqual(s.reason, hermes.REASON.NO_KEY);
  });

  await check('valid key + list body is reachable and reports real model ids', async () => {
    hermes.resetHermesCache();
    const s = await hermes.getHermesStatus({
      env: { HERMES_BASE_URL: 'http://fake.test', HERMES_API_KEY: 'good-key' },
      fetchImpl: async (url, opts) => {
        assert.ok(url.endsWith('/v1/models'), `probed ${url}`);
        assert.strictEqual(opts.headers.Authorization, 'Bearer good-key');
        return { ok: true, status: 200, json: async () => ({ object: 'list', data: [{ id: 'hermes-agent' }] }) };
      },
    });
    assert.strictEqual(s.reachable, true);
    assert.deepStrictEqual(s.models, ['hermes-agent']);
  });

  await check('MUST-FAIL CONTROL: 401 is auth_failed, distinct from unreachable', async () => {
    hermes.resetHermesCache();
    const s = await hermes.getHermesStatus({
      env: { HERMES_BASE_URL: 'http://fake.test', HERMES_API_KEY: 'bad-key' },
      fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { type: 'gateway_auth_error' } }) }),
    });
    assert.strictEqual(s.reachable, false);
    assert.strictEqual(s.reason, hermes.REASON.AUTH_FAILED);
  });

  await check('a 200 that is NOT an OpenAI list is rejected, not trusted', async () => {
    // The OpenClaw HTTP surface taught this: a 200 can be a catch-all SPA.
    hermes.resetHermesCache();
    const s = await hermes.getHermesStatus({
      env: { HERMES_BASE_URL: 'http://fake.test', HERMES_API_KEY: 'good-key' },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ notAList: true }) }),
    });
    assert.strictEqual(s.reachable, false);
    assert.strictEqual(s.reason, hermes.REASON.BAD_RESPONSE);
  });

  await check('a throwing fetch resolves to unreachable rather than propagating', async () => {
    hermes.resetHermesCache();
    const s = await hermes.getHermesStatus({
      env: { HERMES_BASE_URL: 'http://fake.test', HERMES_API_KEY: 'k' },
      fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.strictEqual(s.reachable, false);
    assert.strictEqual(s.reason, hermes.REASON.UNREACHABLE);
  });

  await check('no secret is ever echoed into the Hermes payload', async () => {
    hermes.resetHermesCache();
    const s = await hermes.getHermesStatus({
      env: { HERMES_BASE_URL: 'http://fake.test', HERMES_API_KEY: 'super-secret-key-value' },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'hermes-agent' }] }) }),
    });
    assert.ok(!JSON.stringify(s).includes('super-secret-key-value'), 'API key leaked into status');
  });

  // -------------------------------------------------------------------------
  // Route wiring, asserted against the SHIPPED source.
  // -------------------------------------------------------------------------
  console.log('\nRoute wiring\n');

  const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

  await check('status route exists and is session-authenticated', () => {
    const m = serverJs.match(/app\.get\('\/api\/frost\/gateway\/status',\s*([^,]+),/);
    assert.ok(m, 'route not found');
    assert.ok(/requireAuth/.test(m[1]), 'route is not behind requireAuth');
  });

  await check('gateway status is NOT in the public settings payload', () => {
    const start = serverJs.indexOf("app.get('/api/settings/public'");
    assert.ok(start > -1, 'public settings route not found');
    const body = serverJs.slice(start, start + 4000);
    assert.ok(!/openclaw|hermes/i.test(body), 'upstream status exposed publicly');
  });

  await check('no upstream probe is awaited at startup', () => {
    // A startup await is exactly how a fail-safe probe becomes a boot
    // dependency on the NAS.
    assert.ok(
      !/await\s+get(Openclaw|Hermes)Status/.test(
        serverJs.replace(/app\.get\([\s\S]*/, '')
      ),
      'upstream probe awaited during module initialisation'
    );
  });

  await check('admin exposes the native endpoint while retiring legacy Hermes editors without deleting saved values', () => {
    for (const id of [
      'int-openclaw-enabled', 'int-openclaw-url', 'int-openclaw-password',
    ]) {
      assert.ok(adminHtml.includes(`id="${id}"`), `${id} is missing from the integrations panel`);
      assert.ok(adminJs.includes(id), `${id} is not wired in admin.js`);
    }
    for (const id of ['int-hermes-enabled', 'int-hermes-url', 'int-hermes-key']) {
      assert.ok(!adminHtml.includes(`id="${id}"`), 'retired Hermes editors must not return');
    }
    assert.match(adminJs, /'hermesEnabled', 'hermesUrl', 'hermesApiKey', 'hermesTimeoutMs'/);
    assert.match(adminJs, /for \(const key of FROST_LEGACY_KEYS\) delete payload\[key\]/);
    assert.match(serverJs, /openclawEnabled/);
    assert.match(serverJs, /hermesEnabled/);
  });

  await check('retired global provider selectors stay removed while stored-provider API compatibility remains', () => {
    assert.doesNotMatch(adminHtml, /name="cloudProvider"/);
    assert.match(adminJs, /'cloudProvider', 'aiProviderName', 'voiceChatProvider'/);
    assert.match(serverJs, /\['local', 'openai', 'anthropic', 'hermes', 'openclaw'\]/);
  });

  await check('admin integration GET masks gateway and Hermes secrets', () => {
    assert.match(serverJs, /maskGatewaySecrets/);
    const routeStart = serverJs.indexOf("app.get('/api/admin/integrations'");
    const route = serverJs.slice(routeStart, serverJs.indexOf("app.put('/api/admin/integrations'", routeStart));
    assert.doesNotMatch(route, /res\.json\(\s*integrations\s*\)/);
  });

  await check('admin integration PUT preserves blank secrets and updates runtime config', () => {
    assert.match(serverJs, /applyGatewaySettings/);
    assert.match(serverJs, /gatewayRuntimeEnv/);
    assert.match(serverJs, /verifyCsrf/);
  });

  await check('admin integration settings round-trip without disclosing secrets', () => {
    const saved = applyGatewaySettings({}, {
      openclawEnabled: true,
      openclawUrl: 'ws://gateway.example/',
      openclawPassword: 'gateway-secret-value',
      hermesEnabled: true,
      hermesUrl: 'https://hermes.example',
      hermesApiKey: 'hermes-secret-value',
    });
    const preserved = applyGatewaySettings(saved, {
      openclawPassword: '',
      hermesApiKey: '••••••••alue',
    });
    assert.strictEqual(preserved.openclawPassword, 'gateway-secret-value');
    assert.strictEqual(preserved.hermesApiKey, 'hermes-secret-value');
    const response = { ...preserved, ...maskGatewaySecrets(preserved) };
    assert.ok(response.openclawPassword.startsWith('••'));
    assert.ok(response.hermesApiKey.startsWith('••'));
    assert.ok(!JSON.stringify(response).includes('gateway-secret-value'));
    assert.ok(!JSON.stringify(response).includes('hermes-secret-value'));
  });

  await check('AI config exposes only enablement for gateway providers', () => {
    const routeStart = serverJs.indexOf("app.get('/api/ai/config'");
    const route = serverJs.slice(routeStart, serverJs.indexOf("app.get('/api/ai/models'", routeStart));
    assert.match(route, /openclawEnabled/);
    assert.match(route, /hermesEnabled/);
    assert.doesNotMatch(route, /openclawUrl|openclawPassword|hermesUrl|hermesApiKey/);
  });

  await check('Hermes is no longer a routed chat provider; native Chat always binds to OpenClaw Frost', () => {
    const route = serverJs.slice(serverJs.indexOf("app.post('/api/ai/chat'"),
      serverJs.indexOf("app.post('/api/frost/voice/events'"));
    assert.ok(route.length > 200);
    assert.doesNotMatch(route, /provider === 'hermes'|cfg\.baseUrl \+ '\/v1\/chat\/completions'/);
    assert.match(route, /const routedAgentId = fastReply\?\.text \? 'fast-path' : 'frost'/);
    assert.match(route, /agentId: routedAgentId/);
  });

  await check('OpenClaw chat uses the paired native conversation RPC without local fallback', () => {
    const route = serverJs.slice(serverJs.indexOf("app.post('/api/ai/chat'"),
      serverJs.indexOf("app.post('/api/frost/voice/events'"));
    assert.ok(route.length > 200, 'the actual OpenClaw chat route must be bounded');
    assert.match(route, /runOpenclawConversation\(modelInput\)/);
    assert.match(route, /X-SNFX-AI-Label/);
    assert.doesNotMatch(route, /LOCALAI_BASE/);
  });
  // -------------------------------------------------------------------------
  // Runtime provider switching (picker + localStorage persistence).
  //
  // The picker's stored choice is untrusted client input. `isChatProviderUsable`
  // is the single source of truth for both what the picker is allowed to offer
  // (/api/ai/config's `configuredProviders`) and what /api/ai/chat accepts at
  // request time -- executed here directly, not just pattern-matched, so a
  // regression in its actual logic (not merely its presence) is caught.
  // -------------------------------------------------------------------------
  console.log('\nRuntime provider switching\n');

  const CHAT_PROVIDER_FN_SRC = (() => {
    const start = serverJs.indexOf('function isChatProviderUsable');
    assert.ok(start > -1, 'isChatProviderUsable not found in server.js');
    const end = serverJs.indexOf('\n}\n', start) + 3;
    return serverJs.slice(start, end);
  })();

  function runIsChatProviderUsable(providerId, int, getters = {}) {
    const ctx = vm.createContext({
      getOpenAIKey: getters.getOpenAIKey || (() => ''),
      getAnthropicKey: getters.getAnthropicKey || (() => ''),
      getHermesChatConfig: getters.getHermesChatConfig || (() => ({ configured: false, apiKey: '' })),
      getGatewayEnv: getters.getGatewayEnv || (() => ({})),
      isChatProviderAllowed: require('../lib/chatProviderPolicy').isChatProviderAllowed,
      __providerId: providerId,
      __int: int,
    });
    return vm.runInContext(`${CHAT_PROVIDER_FN_SRC}\nisChatProviderUsable(__providerId, __int);`, ctx);
  }

  await check('isChatProviderUsable: local is always usable regardless of configuration', () => {
    assert.strictEqual(runIsChatProviderUsable('local', {}), true);
    assert.strictEqual(runIsChatProviderUsable('local', { openclawEnabled: false }), true);
  });

  await check('isChatProviderUsable: openai/anthropic follow whether a key is actually present', () => {
    assert.strictEqual(runIsChatProviderUsable('openai', {}, { getOpenAIKey: () => '' }), false);
    assert.strictEqual(runIsChatProviderUsable('openai', {}, { getOpenAIKey: () => 'sk-real' }), true);
    assert.strictEqual(runIsChatProviderUsable('anthropic', {}, { getAnthropicKey: () => '' }), false);
    assert.strictEqual(runIsChatProviderUsable('anthropic', {}, { getAnthropicKey: () => 'sk-ant-real' }), true);
  });

  await check('isChatProviderUsable: hermes requires BOTH configured=true and a real api key', () => {
    assert.strictEqual(
      runIsChatProviderUsable('hermes', {}, { getHermesChatConfig: () => ({ configured: false, apiKey: 'x' }) }),
      false,
      'configured=false must not be usable even with a key'
    );
    assert.strictEqual(
      runIsChatProviderUsable('hermes', {}, { getHermesChatConfig: () => ({ configured: true, apiKey: '' }) }),
      false,
      'configured=true with no key must not be usable'
    );
    assert.strictEqual(
      runIsChatProviderUsable('hermes', {}, { getHermesChatConfig: () => ({ configured: true, apiKey: 'x' }) }),
      true
    );
  });

  await check('isChatProviderUsable: openclaw requires BOTH openclawEnabled AND a gateway URL', () => {
    assert.strictEqual(
      runIsChatProviderUsable('openclaw', { openclawEnabled: false }, { getGatewayEnv: () => ({ OPENCLAW_GATEWAY_URL: 'ws://x' }) }),
      false,
      'a gateway URL alone is not enough -- the admin toggle must also be on'
    );
    assert.strictEqual(
      runIsChatProviderUsable('openclaw', { openclawEnabled: true }, { getGatewayEnv: () => ({ OPENCLAW_GATEWAY_URL: '' }) }),
      false,
      'openclawEnabled alone is not enough -- a real gateway URL is required'
    );
    assert.strictEqual(
      runIsChatProviderUsable('openclaw', { openclawEnabled: true }, { getGatewayEnv: () => ({ OPENCLAW_GATEWAY_URL: 'ws://192.168.1.5:10003' }) }),
      true
    );
  });

  await check('isChatProviderUsable: an unrecognised id is unusable, not a throw', () => {
    assert.strictEqual(runIsChatProviderUsable('not-a-real-provider', {}), false);
  });

  await check('/api/ai/chat: there is no provider selection to reject; the route binds to Frost only', () => {
    const start = serverJs.indexOf("app.post('/api/ai/chat'");
    const route = serverJs.slice(start, serverJs.indexOf("app.post('/api/frost/voice/events'", start));
    assert.ok(route.length > 200);
    assert.doesNotMatch(route, /CHAT_PROVIDERS|isChatProviderUsable|req\.body\??\.provider/);
    assert.match(route, /const routedAgentId = fastReply\?\.text \? 'fast-path' : 'frost'/);
    assert.match(route, /agentId: routedAgentId/);
  });

  await check('/api/ai/chat: an unavailable OpenClaw is an honest terminal error frame, never a silent fallback', () => {
    const start = serverJs.indexOf("app.post('/api/ai/chat'");
    const route = serverJs.slice(start, serverJs.indexOf("app.post('/api/frost/voice/events'", start));
    assert.match(route, /responseLanguage === 'nl'\s+\? 'De chatservice is niet beschikbaar\.'\s+: responseLanguage === 'en'\s+\? 'The chat service is unavailable\.'/);
    assert.match(route, /const chatUnavailable = [^]*?'OpenClaw is unavailable';/);
    assert.match(route, /error: chatUnavailable,\s*status: 424, provider: 'openclaw'/);
    assert.match(route, /reason: signal\.aborted \? 'timeout' : 'upstream_error'/);
    assert.match(route, /endChatStream\('failed'\)/);
    assert.doesNotMatch(route, /LOCALAI_BASE|fetchLocalInference/);
  });

  await check('/api/ai/chat: native and template responses have distinct labels', () => {
    const start = serverJs.indexOf("app.post('/api/ai/chat'");
    const route = serverJs.slice(start, serverJs.indexOf("app.post('/api/frost/voice/events'", start));
    assert.match(route, /res\.setHeader\('X-SNFX-AI-Label', 'Athena \/ template'\)/);
    const labelStart = route.indexOf("res.setHeader('X-SNFX-AI-Label', greeting");
    assert.notStrictEqual(labelStart, -1, 'chat label header not found');
    const labelEnd = route.indexOf(';', labelStart);
    assert.notStrictEqual(labelEnd, -1, 'chat label header statement is incomplete');
    const statement = route.slice(labelStart, labelEnd + 1);
    function assertLabels(source) {
      for (const [greeting, fastReply, recallTemplate, expected] of [
        [false, null, false, 'OpenClaw / Frost'],
        [true, { text: 'hello' }, false, 'Athena / greeting template'],
        [false, null, true, 'Athena / Keeper recall template'],
        [true, { text: 'hello' }, true, 'Athena / greeting template'],
        [false, { text: 'forecast' }, false, 'Athena / template'],
      ]) {
        const headers = {};
        vm.runInNewContext(source, {
          greeting,
          fastReply,
          recallTemplate,
          res: { setHeader: (name, value) => { headers[name] = value; } },
        });
        assert.strictEqual(headers['X-SNFX-AI-Label'], expected);
      }
    }
    assertLabels(statement);
    for (const label of [
      'OpenClaw / Frost',
      'Athena / greeting template',
      'Athena / Keeper recall template',
      'Athena / template',
    ]) {
      const mutated = statement.replace(label, 'incorrect attribution');
      assert.notStrictEqual(mutated, statement, `missing mutation target: ${label}`);
      assert.throws(() => assertLabels(mutated), assert.AssertionError);
    }
  });

  await check('/api/ai/chat exposes server-side first-turn timing without browser state', () => {
    const start = serverJs.indexOf("app.post('/api/ai/chat'");
    const route = serverJs.slice(start, serverJs.indexOf("app.post('/api/frost/voice/events'", start));
    assert.match(route, /req\.app\?\.\locals \|\| \{\}/);
    assert.match(route, /locals\.serverChatMeasurementTurn/);
    assert.match(route, /\[Frost\] server chat timing/);
    assert.match(route, /nativeToStartingModelMs:/);
    assert.match(route, /routePreDispatchMs\s*[:,]/);
    assert.match(route, /native_gateway_contract_does_not_report_separate_prompt_eval/);
    assert.match(route, /native_gateway_contract_does_not_report_separate_eval/);
    assert.match(route, /providerProcessingMs:/);
    assert.match(route, /nativeTimings/);
  });
  await check('/api/ai/config exposes configuredProviders as the single source of truth for the picker', () => {
    assert.match(serverJs, /configuredProviders: CHAT_PROVIDERS\.filter\(\(p\) => isChatProviderUsable\(p, int\)\)/);
  });

  await check('the picker (app.js) sends its choice and never overwrites localStorage on a fallback read', () => {
    const appJs = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
    assert.match(appJs, /frost-provider-select/);
    assert.match(appJs, /FROST_PROVIDER_KEY = 'frost:chatProvider'/);
    assert.match(appJs, /provider: currentProvider/, 'doChat does not send the picked provider');
    // Fallback-to-admin-default must not persist -- only an explicit user
    // pick (the change listener) may call frostWriteStoredProvider.
    const configFetchStart = appJs.indexOf("fetch('/api/ai/config')");
    const configFetchEnd = appJs.indexOf('}).catch(function() {});', configFetchStart);
    const configFetchBody = appJs.slice(configFetchStart, configFetchEnd);
    assert.doesNotMatch(configFetchBody, /frostWriteStoredProvider/, 'the config-load fallback path must not persist a provider the user did not choose');
    assert.match(appJs, /providerSelect\.addEventListener\('change'/);
  });

  await check('the picker gives an honest, provider-specific message for a 424 not_configured response', () => {
    const appJs = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
    // The classification moved OUT of app.js into public/js/chat-failure.js so
    // the SPOKEN surface renders the same sentences instead of "Chat failed".
    // Asserted where it now lives -- checking app.js would only confirm the
    // one-line delegate, which is true of a renderer that classifies nothing.
    const sharedJs = fs.readFileSync(path.join(root, 'public/js/chat-failure.js'), 'utf8');
    assert.match(sharedJs, /status === 424 && reason === 'not_configured'/);
    // ...and that app.js actually routes through it. Without this pair, the
    // classification could be present in a file nothing loads.
    assert.match(appJs, /SNFXChatFailure\.chatFailureMessage/,
      'app.js must delegate to the shared renderer, not own a second copy');
    assert.match(appJs, /httpErr\.reason = body && body\.reason/);
    assert.match(appJs, /httpErr\.provider = body && body\.provider/);
  });

  await check('diff secret scanner has a positive control and no fixture secret escapes', () => {
    const fakeSecret = 'fake-openclaw-secret-positive-control';
    function containsForbiddenSecret(text, secrets) {
      return secrets.some((secret) => secret && text.includes(secret));
    }
    assert.strictEqual(containsForbiddenSecret(fakeSecret, [fakeSecret]), true, 'positive control did not fire');
    const committedText = [
      serverJs,
      adminHtml,
      adminJs,
      fs.readFileSync(path.join(root, 'docs/openclaw-gateway.md'), 'utf8'),
      fs.readFileSync(path.join(root, 'lib/openclawGateway.js'), 'utf8'),
      fs.readFileSync(path.join(root, 'lib/hermesAgent.js'), 'utf8'),
    ].join('\n');
    assert.strictEqual(
      containsForbiddenSecret(committedText, ['gateway-secret-value', 'hermes-secret-value', fakeSecret]),
      false,
      'test fixture secret escaped outside the masking assertions'
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  // Set exitCode and let the loop drain rather than calling process.exit().
  // undici's WebSocket keeps an internal handle alive briefly after close();
  // tearing the process down on top of it trips a libuv assertion on Windows
  // and exits nonzero AFTER every assertion has already passed -- a red suite
  // that says nothing about the code under test.
  process.exitCode = failed === 0 ? 0 : 1;
  gateway.resetGatewayCache();
  hermes.resetHermesCache();
})();
