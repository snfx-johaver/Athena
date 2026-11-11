'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { EventEmitter } = require('node:events');
const { createNativeInventoryBridge, createInventoryAdminHandler, callNative } = require('../lib/nativeInventoryBridge');
const { discoverInfrastructure } = require('../lib/architecture/discovery');
const { createArchitectureService } = require('../lib/architectureService');
const { applyDiscoverySettings } = require('../lib/architecture/instance');

async function main() {
  const { createSettingsStore, registerSettingsMethods, validateSettings } =
    await import('../integrations/openclaw/snfx-unifi/native-settings.mjs');
  const { createPortainerClient } = await import('../integrations/openclaw/snfx-portainer/client.mjs');
  let passed = 0;
  async function test(name, run) { await run(); console.log('  passed: ' + name); passed++; }
  const clock = Date.now();
  const container = { Id: 'a'.repeat(64), Names: ['/fixture'], State: 'running', Env: ['SECRET_SENTINEL'],
    Labels: { credential: 'SECRET_SENTINEL' }, Status: 'Up (healthy)' };
  const endpoint = { Id: 1, Name: 'Fixture environment', Type: 1, Status: 1, URL: 'SECRET_SENTINEL' };
  const receipt = (items = [{ key: '1:' + 'a'.repeat(64), endpointId: 1, endpointName: 'Fixture',
    containerId: 'a'.repeat(64), name: 'Fixture', state: 'running', applicationHealth: 'not-measured' }]) => ({
    ok: true, toolName: 'portainer_inventory__read', source: 'plugin',
    output: { structuredContent: { source: 'portainer-native', operation: 'containers',
      observedAt: new Date(clock).toISOString(), scope: 'authorized-docker-endpoints', complete: true,
      truncated: false, endpointCount: 1, endpointPages: 1, count: items.length, items } },
  });
  const credentials = { origin: 'https://fixture.invalid', apiKey: 'SYNTHETIC_KEY', certificateSha256: '' };
  function fixtureRequest(endpoints = [endpoint], containers = [container]) {
    const calls = [];
    const request = async (method, route, options) => {
      calls.push({ method, route });
      assert.equal(method, 'GET');
      assert.equal(options.headers['x-api-key'], 'SYNTHETIC_KEY');
      options.beforeSend();
      if (route.startsWith('/api/endpoints?')) {
        const url = new URL(route, 'https://fixture.invalid');
        const start = Number(url.searchParams.get('start')), limit = Number(url.searchParams.get('limit'));
        return { data: endpoints.slice(start, start + limit), totalCount: String(endpoints.length) };
      }
      return { data: containers };
    };
    return { request, calls };
  }
  const read = request => createPortainerClient({ ...credentials, request, now: () => clock })
    .read({ assertCurrent() {} });
  await test('Portainer uses authenticated fixed GET routes and projects no credentials, labels or health assertions', async () => {
    const fixture = fixtureRequest();
    const result = await read(fixture.request);
    assert.equal(result.count, 1);
    assert.equal(result.complete, true);
    assert.equal(result.items[0].state, 'running');
    assert.equal(result.items[0].applicationHealth, 'not-measured');
    assert.doesNotMatch(JSON.stringify(result), /SECRET_SENTINEL|healthy|SYNTHETIC_KEY/);
    assert.deepEqual(fixture.calls.map(call => call.route),
      ['/api/endpoints?start=0&limit=10', '/api/endpoints/1/docker/containers/json?all=1&limit=201']);
  });
  await test('endpoint pagination is bounded, counted and complete across multiple pages and empty inventories', async () => {
    const endpoints = Array.from({ length: 12 }, (_, i) => ({ ...endpoint, Id: i + 1 }));
    const fixture = fixtureRequest(endpoints, []);
    const result = await read(fixture.request);
    assert.equal(result.endpointCount, 12);
    assert.equal(result.endpointPages, 2);
    assert.equal(result.count, 0);
    assert.equal(fixture.calls.length, 14);
    const empty = await read(fixtureRequest([], []).request);
    assert.equal(empty.endpointCount, 0);
    assert.equal(empty.complete, true);
  });
  await test('missing counts, changed pages, duplicate endpoints, unsupported or down endpoints fail closed', async () => {
    for (const value of [null, {}, '<html>200 OK</html>']) {
      await assert.rejects(read(async () => ({ data: value })));
    }
    for (const endpoints of [[endpoint, endpoint], [{ ...endpoint, Type: 5 }], [{ ...endpoint, Status: 2 }],
      Array.from({ length: 21 }, (_, i) => ({ ...endpoint, Id: i + 1 }))]) {
      await assert.rejects(read(fixtureRequest(endpoints).request));
    }
    await assert.rejects(read(async () => ({ data: [endpoint], totalCount: '2' })));
    let pages = 0;
    await assert.rejects(read(async () => ({ data: Array.from({ length: 10 }, (_, i) => ({ ...endpoint, Id: i + 1 })),
      totalCount: String(++pages === 1 ? 12 : 11) })));
  });
  await test('container truncation sentinel, duplicate IDs, malformed state and total limit cannot report complete', async () => {
    for (const containers of [[container, container], [{ ...container, State: 'healthy' }],
      [{ ...container, Id: 'invalid' }], [{ ...container, Names: ['<script>'] }],
      Array.from({ length: 201 }, (_, i) => ({ ...container, Id: i.toString(16).padStart(64, '0') }))]) {
      await assert.rejects(read(fixtureRequest([endpoint], containers).request));
    }
  });
  await test('native authority revocation, abort and authentication errors propagate without retry or actions', async () => {
    let count = 0;
    const revoked = createPortainerClient({ ...credentials, request: async () => { count++; throw Error('unauthorized'); } });
    await assert.rejects(revoked.read({ assertCurrent() {} }), /unauthorized/);
    assert.equal(count, 1);
    count = 0;
    await assert.rejects(revoked.read({ assertCurrent() { throw Error('revoked'); } }), /revoked/);
    assert.equal(count, 0);
    const signal = AbortSignal.abort();
    await assert.rejects(revoked.read({ signal, assertCurrent() {} }));
    assert.equal(count, 0);
  });
  function memoryStore(provider = 'portainer', fallback = () => credentials) {
    let bytes, writes = 0;
    const store = createSettingsStore({ provider, fallback, rootDir: path.resolve('synthetic-native-secret-root'),
      readFile() { if (!bytes) throw Object.assign(Error('absent'), { code: 'not-found' }); return bytes; },
      async writeFile(params) {
        assert.equal(params.durable, true);
        assert.equal(path.dirname(params.filePath), params.rootDir);
        bytes = params.content; writes++;
      },
    });
    return { store, writes: () => writes, raw: () => bytes };
  }
  await test('native-only override uses revision CAS, secret-safe status, blank-retain, clear and explicit deployment reset', async () => {
    const fixture = memoryStore();
    const before = fixture.store.status();
    assert.equal(before.mode, 'deployment');
    assert.equal(before.secretConfigured, true);
    assert.doesNotMatch(JSON.stringify(before), /SYNTHETIC_KEY|apiKey/);
    let saved = await fixture.store.update({ expectedRevision: before.revision,
      values: { ...credentials, apiKey: '' } }, () => {});
    assert.equal(fixture.store.effective().apiKey, 'SYNTHETIC_KEY');
    await assert.rejects(fixture.store.update({ expectedRevision: before.revision, values: credentials }, () => {}), /settings-conflict/);
    saved = await fixture.store.update({ expectedRevision: saved.revision, values: { apiKey: '' }, clearCredentials: true }, () => {});
    assert.equal(saved.secretConfigured, false);
    assert.equal(fixture.store.effective().apiKey, '');
    saved = await fixture.store.update({ expectedRevision: saved.revision, resetToDeployment: true }, () => {});
    assert.equal(saved.mode, 'deployment');
    assert.equal(fixture.store.effective().apiKey, 'SYNTHETIC_KEY');
    assert.doesNotMatch(fixture.raw(), /SYNTHETIC_KEY/);
    assert.equal(fixture.writes(), 3);
  });
  await test('new targets require explicit new credentials; invalid input and revoked calls cannot save', async () => {
    const fixture = memoryStore();
    await assert.rejects(fixture.store.update({ expectedRevision: 'deployment',
      values: { origin: 'https://other.invalid', apiKey: '' } }, () => {}), /new-target-requires-new-credential/);
    for (const origin of ['http://fixture.invalid', 'https://user:pass@fixture.invalid', 'https://fixture.invalid/path']) {
      assert.throws(() => validateSettings('portainer', { ...credentials, origin }));
    }
    await assert.rejects(fixture.store.update({ expectedRevision: 'deployment', values: credentials },
      () => { throw Error('revoked'); }), /revoked/);
    assert.equal(fixture.writes(), 0);
    const competing = await Promise.allSettled([1, 2].map(() =>
      fixture.store.update({ expectedRevision: 'deployment', values: credentials }, () => {})));
    assert.equal(competing.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(fixture.writes(), 1);
  });
  await test('UniFi setup retains mounted deployment credentials without changing write-plane configuration', async () => {
    const legacy = { origin: 'https://console.invalid', username: 'local-read', password: 'SYNTHETIC_PASSWORD',
      site: 'default', certificateSha256: '' };
    const fixture = memoryStore('unifi', () => ({ ...legacy }));
    const result = await fixture.store.update({ expectedRevision: 'deployment',
      values: { site: 'other', password: '' } }, () => {});
    assert.equal(result.site, 'other');
    assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_PASSWORD|password/);
    assert.deepEqual(legacy, { origin: 'https://console.invalid', username: 'local-read', password: 'SYNTHETIC_PASSWORD',
      site: 'default', certificateSha256: '' });
  });
  await test('native management RPC requires current root admin authority and never exposes raw failures', async () => {
    const methods = new Map(), warnings = [];
    const fixture = memoryStore();
    registerSettingsMethods({ registerGatewayMethod(name, handler, options) {
      assert.equal(options.scope, 'operator.admin'); methods.set(name, handler);
    }, logger: { warn: value => warnings.push(value) } }, 'portainer', fixture.store,
    async () => { throw Error('SECRET_SENTINEL'); });
    const invoke = async (action, extra = {}) => {
      let result;
      await methods.get('snfx.inventory.portainer.' + action)({ params: {},
        client: { connect: { role: 'operator', scopes: ['operator.admin'] } },
        hasCurrentClientAuthority: () => true,
        respond: (...args) => { result = args; }, ...extra });
      return result;
    };
    assert.equal((await invoke('get'))[0], true);
    for (const extra of [{ client: { connect: { role: 'operator', scopes: ['operator.read'] } } },
      { hasCurrentClientAuthority: () => false }, { hasCurrentClientAuthority: undefined }, { params: { secret: 'x' } }]) {
      assert.equal((await invoke('get', extra))[0], false);
    }
    const failed = await invoke('test');
    assert.equal(failed[0], false);
    assert.doesNotMatch(JSON.stringify([failed, warnings]), /SECRET_SENTINEL|SYNTHETIC_KEY/);
  });
  await test('Athena exact read seam delegates identity resolution and native policy; no generic invoke or copied credentials', async () => {
    const calls = [];
    const bridge = createNativeInventoryBridge({ call: async (...args) => { calls.push(args); return receipt(); } });
    await bridge.readPortainerInventory({ toolName: 'portainer_inventory__read', args: { operation: 'containers' } });
    assert.deepEqual(calls[0].slice(0, 2), ['tools.invoke', { name: 'portainer_inventory__read',
      args: { operation: 'containers' }, conversationReadOrigin: 'direct-operator' }]);
    assert.doesNotMatch(JSON.stringify(calls), /agentId|sessionKey|SYNTHETIC_KEY/);
    await assert.rejects(bridge.readPortainerInventory({ toolName: 'exec', args: { operation: 'containers' } }));
    await assert.rejects(bridge.manage('other', 'get'));
    assert.equal(calls.length, 1);
  });
  await test('health reads use only fixed native read operations with cancellation and existing admission', async () => {
    const calls = [];
    const bridge = createNativeInventoryBridge({ call: async (...args) => {
      calls.push(args);
      return { ok: true, source: 'plugin', toolName: args[1].name, output: {} };
    } });
    const signal = new AbortController().signal;
    await bridge.readUnifiHealth({ signal });
    await bridge.readProtectHealth({ signal });
    assert.deepEqual(calls.map(call => call.slice(0, 2)), ['network', 'protect'].map(domain => [
      'tools.invoke', { name: `unifi_${domain}__read`, args: { operation: 'health' }, conversationReadOrigin: 'direct-operator' },
    ]));
    assert.ok(calls.every(call => call[2].signal === signal));
    assert.doesNotMatch(JSON.stringify(calls), /agentId|sessionKey|password|manage|configure/);
    const rejected = createNativeInventoryBridge({ call: async () => ({ ok: false, error: 'SECRET_SENTINEL' }) });
    await assert.rejects(rejected.readUnifiHealth({ signal }), /native-health-read-rejected/);
  });
  await test('paired native client never creates a new device and stops on completion and caller cancellation', async () => {
    const clientOptions = [], calls = [];
    let stops = 0;
    class GatewayClient {
      constructor(options) { this.options = options; clientOptions.push(options); }
      start() { this.options.onHelloOk({}); }
      stop() { stops++; }
      async request(...args) { calls.push(args); return receipt(); }
    }
    const options = { env: { OPENCLAW_GATEWAY_URL: 'ws://native.invalid', OPENCLAW_GATEWAY_PASSWORD: 'synthetic' },
      deviceStore: { loadOrCreateDeviceIdentity: () => ({ id: 'paired-existing' }) },
      clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 } };
    await callNative('tools.invoke', {}, {}, options);
    assert.equal(clientOptions[0].deviceIdentity.id, 'paired-existing');
    assert.equal(stops, 1);
    assert.equal(calls.length, 1);
    await assert.rejects(callNative('tools.invoke', {}, { signal: AbortSignal.abort() }, options));
    assert.equal(calls.length, 1);
    assert.equal(stops, 2);
  });
  await test('credential status/test projection removes unexpected secret fields and rejects HTTP200-only tests', async () => {
    let reply = { provider: 'portainer', owner: 'openclaw-native', revision: 'r1', mode: 'override',
      configured: true, secretConfigured: true, origin: 'https://fixture.invalid', apiKey: 'SECRET_SENTINEL' };
    const bridge = createNativeInventoryBridge({ call: async () => reply });
    assert.doesNotMatch(JSON.stringify(await bridge.manage('portainer', 'get')), /SECRET_SENTINEL|apiKey/);
    await assert.rejects(bridge.manage('portainer', 'test'));
    reply = { ok: true, source: 'portainer-native', complete: true, count: 1,
      observedAt: new Date(clock).toISOString(), apiKey: 'SECRET_SENTINEL' };
    assert.doesNotMatch(JSON.stringify(await bridge.manage('portainer', 'test')), /SECRET_SENTINEL|apiKey/);
    reply.observedAt = new Date(clock - 60001).toISOString();
    await assert.rejects(bridge.manage('portainer', 'test'));
  });
  await test('Architecture validates provenance, freshness, duplicate identity and completion before publishing container nodes', async () => {
    const settings = { integrations: { architectureDiscovery: { unifi: false, portainer: true } } };
    const discovered = await discoverInfrastructure({ settings, now: clock, readPortainerInventory: async () => receipt() });
    assert.equal(discovered.sources[1].complete, true);
    assert.equal(discovered.nodes[0].facts.container_state, 'running');
    assert.equal(discovered.nodes[0].facts.application_health, 'not-measured');
    for (const mutate of [r => { r.ok = false; }, r => { r.output.structuredContent.truncated = true; },
      r => { r.output.structuredContent.observedAt = new Date(clock - 60001).toISOString(); },
      r => { r.output.structuredContent.items.push(r.output.structuredContent.items[0]); r.output.structuredContent.count++; },
      r => { r.output.structuredContent.items[0].applicationHealth = 'healthy'; }]) {
      const invalid = receipt(); mutate(invalid);
      const result = await discoverInfrastructure({ settings, now: clock, readPortainerInventory: async () => invalid });
      assert.equal(result.sources[1].state, 'error');
      assert.deepEqual(result.nodes, []);
    }
    let signal;
    const timeout = await discoverInfrastructure({ settings, now: clock, timeoutMs: 5,
      readPortainerInventory: async input => { signal = input.signal; return new Promise(() => {}); } });
    assert.equal(signal.aborted, true);
    assert.equal(timeout.sources[1].reason, 'source-deadline');
  });
  await test('one failing source retains only its own stale nodes, not successful other-source data', async () => {
    let broken = false, name = 'first';
    const service = createArchitectureService({
      env: {}, readSettings: () => ({ integrations: { architectureDiscovery: { unifi: true, portainer: true } } }),
      resolveMcpServers: () => [], endpointsFromApp: () => ({}),
      probeAll: async ({ now }) => ({ checkedAt: now, probes: {}, loki: { ok: false } }),
      readUnifiInventory: async () => {
        if (broken) throw Error('SECRET_SENTINEL');
        return { ok: true, toolName: 'unifi_network__read', output: { structuredContent: {
          source: 'unifi-direct', domain: 'network', operation: 'devices', observedAt: new Date().toISOString(),
          data: { count: 1, truncated: false, items: [{ _id: 'switch', name: 'Switch' }] },
        } } };
      },
      readPortainerInventory: async () => { const result = receipt(); result.output.structuredContent.items[0].name = name; return result; },
    });
    await service.getSection(true);
    broken = true; name = 'second';
    const refreshed = await service.getSection(true);
    assert.equal(refreshed.topology.discovery.nodes.find(node => node.source === 'portainer').label, 'second');
    assert.equal(refreshed.topology.discovery.nodes.find(node => node.source === 'unifi-network').stale, true);
    assert.equal(refreshed.topology.discovery.nodes.length, 2);
    assert.doesNotMatch(JSON.stringify(refreshed), /SECRET_SENTINEL/);
  });
  await test('Admin handlers cancel disconnected calls, hide native errors, and audit no credential content', async () => {
    const audit = [], errors = [];
    const req = { params: { provider: 'portainer' }, body: { secret: 'SECRET_SENTINEL' } };
    function response() {
      const res = new EventEmitter();
      res.setHeader = () => {};
      res.status = code => { res.code = code; return res; };
      res.json = value => { res.body = value; res.writableEnded = true; };
      return res;
    }
    const handler = createInventoryAdminHandler({ bridge: { manage: async () => { throw Error('SECRET_SENTINEL'); } },
      action: 'update', invalidate() {}, audit: (...args) => audit.push(args), logError: error => errors.push(error) });
    const res = response();
    await handler(req, res);
    assert.equal(res.code, 503);
    assert.doesNotMatch(JSON.stringify([res.body, audit, errors]), /SECRET_SENTINEL/);
    assert.equal(res.listenerCount('close'), 0);
  });
  await test('Admin/discovery server wiring, source toggles and enrolled tests preserve native credential ownership', () => {
    const integrations = {};
    applyDiscoverySettings({ architectureDiscovery: { unifi: true, portainer: true } }, integrations);
    assert.deepEqual(integrations.architectureDiscovery, { unifi: true, portainer: true });
    assert.throws(() => applyDiscoverySettings({ architectureDiscovery: { unifi: false, portainer: 'true' } }, {}));
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /readUnifiInventory: nativeInventory\.readUnifiInventory/);
    assert.match(server, /readPortainerInventory: nativeInventory\.readPortainerInventory/);
    assert.match(server, /app\.put\('\/api\/admin\/architecture\/bindings\/:provider', requireAuth, verifyCsrf/);
    assert.match(server, /app\.post\('\/api\/admin\/architecture\/bindings\/:provider\/test', requireAuth, architectureRefreshLimiter/);
    const admin = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
    assert.match(admin, /secret\.value = ''/);
    assert.match(admin, /nativeInventoryRevisions/);
    assert.doesNotMatch(admin.slice(admin.indexOf('const nativeInventoryRevisions'), admin.indexOf('function updateSearchIntegrationStatus')),
      /localStorage|sessionStorage|console\./);
    assert.match(require('../package.json').scripts['test:unifi'], /native-inventory-bindings\.js/);
  });
  await test('actual Portainer entry requires the SDK raw envelope, root authority and complete fresh proof', async () => {
    const entry = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-portainer', 'index.mjs');
    let response = { ok: true, payload: receipt() };
    const methods = new Map(), toolDefinitions = [];
    globalThis.__inventoryEntryFixture = {
      read() { const error = Error('absent'); error.code = 'not-found'; throw error; },
      write: async () => { throw Error('Unexpected credential write'); },
      dispatch: async (method, params) => {
        assert.equal(method, 'tools.invoke');
        assert.equal(params.name, 'portainer_inventory__read');
        assert.equal(params.agentId, undefined);
        assert.equal(params.sessionKey, undefined);
        return response;
      },
    };
    const source = fs.readFileSync(entry, 'utf8')
      .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = value => value;')
      .replace("import { readSecretFileSync, writePrivateSecretFileAtomic } from 'openclaw/plugin-sdk/secret-file-runtime';",
        'const {read:readSecretFileSync,write:writePrivateSecretFileAtomic}=globalThis.__inventoryEntryFixture;')
      .replace("import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';",
        'const dispatchGatewayMethod=globalThis.__inventoryEntryFixture.dispatch;')
      .replace(/from '(\.[^']+)'/g, (_, relative) => `from '${pathToFileURL(path.resolve(path.dirname(entry), relative)).href}'`);
    try {
      const { default: plugin } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
      plugin.register({ registerGatewayMethod: (name, handler) => methods.set(name, handler),
        registerTool: definition => toolDefinitions.push(definition), logger: { warn() {} } });
      assert.equal(methods.size, 3);
      assert.equal(toolDefinitions[0].contextVersion, 2);
      async function invoke(scopes = ['operator.admin']) {
        let result;
        await methods.get('snfx.inventory.portainer.test')({ params: {},
          client: { connect: { role: 'operator', scopes } }, hasCurrentClientAuthority: () => true,
          respond: (ok, payload, error) => { result = { ok, payload, error }; } });
        return result;
      }
      assert.equal((await invoke()).payload.count, 1);
      assert.equal((await invoke(['operator.read'])).ok, false);
      response = receipt();
      assert.equal((await invoke()).ok, false, 'direct client receipt is not the SDK raw envelope');
      response = { ok: true, payload: receipt() };
      response.payload.output.structuredContent.observedAt = new Date(clock - 120000).toISOString();
      assert.equal((await invoke()).ok, false);
    } finally { delete globalThis.__inventoryEntryFixture; }
  });
  await test('inventory-only delta preserves avatars, providers, Workshop, persona policy and unrelated configuration', () => {
    const { enabledConfiguration, assertExactDelta, PATHS } = require('../integrations/openclaw/inventory-configuration.cjs');
    const before = { plugins: { allow: ['snfx-unifi'], load: { paths: ['/native/extensions/snfx-unifi'] },
      entries: { 'snfx-unifi': { enabled: true, config: { credentialFiles: { network: '/private/existing.json' } } } } },
    tools: { alsoAllow: ['snfx-unifi'] }, agents: { entries: { main: { identity: { avatar: 'avatars/main.png' } } } },
    skills: { workshop: { autonomous: { mode: 'auto' } } }, gateway: { auth: { password: 'SECRET_SENTINEL' } } };
    const after = enabledConfiguration(before);
    assert.deepEqual(PATHS, ['plugins.allow', 'plugins.load.paths', 'plugins.entries.snfx-portainer', 'tools.alsoAllow']);
    assertExactDelta(before, after);
    assert.deepEqual(after.agents, before.agents);
    assert.deepEqual(after.gateway, before.gateway);
    assert.deepEqual(after.skills, before.skills);
    const changed = structuredClone(after);
    changed.skills.workshop.autonomous.mode = 'off';
    assert.throws(() => assertExactDelta(before, changed), /unrelated/);
    assert.throws(() => enabledConfiguration(after), /absent Portainer/);
    const denied = structuredClone(before); denied.tools.deny = ['portainer_inventory__read'];
    assert.throws(() => enabledConfiguration(denied), /authority decision/);
  });
  await test('stopped-owner batch rejects running writers, stale hashes, unrelated edits and unowned rollback targets', () => {
    const os = require('node:os'), { createHash } = require('node:crypto');
    const { enabledConfiguration, runStoppedInventoryBatch, comparable } = require('../integrations/openclaw/inventory-configuration.cjs');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-batch-test-'));
    const file = path.join(root, 'openclaw.json');
    const before = { plugins: { allow: ['snfx-unifi'], load: { paths: ['/native/extensions/snfx-unifi'] },
      entries: { 'snfx-unifi': { enabled: true } } }, tools: { alsoAllow: ['snfx-unifi'] },
    agents: { entries: { main: { identity: { avatar: 'avatars/main.png' } } } } };
    const bytes = Buffer.from(JSON.stringify(before)), sha = data => createHash('sha256').update(data).digest('hex');
    const proof = { ownerKind: 'native-inventory', ownerCurrent: true, containerId: 'a'.repeat(64),
      image: 'sha256:' + 'b'.repeat(64), running: false, restarting: false, pid: 0,
      otherConfigWriters: 0, backupVerified: true, restoreVerified: true };
    let writes = 0;
    const runNative = args => {
      if (args[0] !== '--batch-file') {
        assert.equal(args[0], 'plugins.allow');
        assert(args.includes('--expect-current-json'));
        return { status: 0 };
      }
      if (!args.includes('--dry-run')) {
        writes++;
        const operations = JSON.parse(fs.readFileSync(args[1]));
        const next = JSON.parse(fs.readFileSync(file));
        for (const operation of operations) {
          const keys = operation.path.split('.'); let parent = next;
          for (const key of keys.slice(0, -1)) parent = parent[key];
          parent[keys.at(-1)] = operation.value;
        }
        fs.writeFileSync(file, JSON.stringify(next));
      }
      return { status: 0 };
    };
    const options = { configPath: file, baselineBytes: bytes, expectedHash: sha(bytes),
      assertStoppedOwner: () => proof, runNative };
    try {
      fs.writeFileSync(file, bytes, { mode: 0o600 }); fs.chmodSync(file, 0o600);
      proof.running = true;
      assert.throws(() => runStoppedInventoryBatch(options), /stopped Gateway/);
      proof.running = false;
      assert.throws(() => runStoppedInventoryBatch({ ...options, expectedHash: '0'.repeat(64) }), /revision changed/);
      const enabled = runStoppedInventoryBatch(options);
      assert.equal(writes, 1);
      assert.deepEqual(comparable(JSON.parse(fs.readFileSync(file))), comparable(enabledConfiguration(before)));
      const edited = JSON.parse(fs.readFileSync(file)); edited.agents.entries.main.identity.avatar = 'avatars/changed.png';
      const changed = Buffer.from(JSON.stringify(edited)); fs.writeFileSync(file, changed);
      assert.throws(() => runStoppedInventoryBatch({ ...options, reverse: true, expectedHash: enabled.hash }), /revision changed/);
      assert.throws(() => runStoppedInventoryBatch({ ...options, reverse: true, expectedHash: sha(changed) }), /unrelated source/);
      fs.writeFileSync(file, JSON.stringify(enabledConfiguration(before)));
      const reversed = runStoppedInventoryBatch({ ...options, reverse: true, expectedHash: enabled.hash });
      assert.equal(reversed.verified, true);
      assert.deepEqual(comparable(JSON.parse(fs.readFileSync(file))), comparable(before));
      assert.equal(writes, 2);
    } finally { fs.rmSync(file, { force: true }); fs.rmdirSync(root); }
  });
  console.log(`Native inventory bindings: ${passed} controls passed`);
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
