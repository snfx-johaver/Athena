'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { X509Certificate } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const { filterMcpCatalogue } = require('../lib/capabilityProfiles');
const { unifiRouteDecision, runUnifiTurn } = require('../lib/unifiOpenclaw');

function mockSettingsSdk(source, folder) {
  return source.replace(
    "import { readSecretFileSync, writePrivateSecretFileAtomic } from 'openclaw/plugin-sdk/secret-file-runtime';",
    "const readSecretFileSync = () => { throw Object.assign(Error('missing synthetic store'), { code: 'not-found' }); }; const writePrivateSecretFileAtomic = () => { throw Error('unexpected settings write'); };"
  ).replace(
    "import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';",
    "const dispatchGatewayMethod = () => { throw Error('unexpected management dispatch'); };"
  ).replace("'./native-settings.mjs'", JSON.stringify(pathToFileURL(path.join(folder, 'native-settings.mjs')).href))
    .replace("'./camera-widget.mjs'", JSON.stringify(pathToFileURL(path.join(folder, 'camera-widget.mjs')).href));
}

async function loadNativeEntry(clientUrl) {
  const folder = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-unifi');
  const source = fs.readFileSync(path.join(folder, 'index.mjs'), 'utf8');
  const importLine = "import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';";
  assert.ok(source.includes(importLine));
  assert.ok(source.includes("'./client.mjs'"));
  assert.ok(source.includes("'./controls.mjs'"));
  const moduleSource = source.replace(importLine, 'const definePluginEntry = entry => entry;')
    .replace("'./client.mjs'", JSON.stringify(clientUrl || pathToFileURL(path.join(folder, 'client.mjs')).href))
    .replace("'./controls.mjs'", JSON.stringify(pathToFileURL(path.join(folder, 'controls.mjs')).href));
  return (await import('data:text/javascript;base64,' + Buffer.from(mockSettingsSdk(moduleSource, folder)).toString('base64'))).default;
}

async function main() {
  const { createUnifiClient, createJsonTransport, projectNetwork, projectProtect, createPinnedAgent,
    loadCredentials, TOOLS, READ_TOOLS, WRITE_TOOLS, OPERATIONS, validateChange } =
    await import('../integrations/openclaw/snfx-unifi/client.mjs');
  const { createControlTool, approvalForChange } =
    await import('../integrations/openclaw/snfx-unifi/controls.mjs');
  const { patchConfig } = await import('../integrations/openclaw/configure-unifi-direct.mjs');
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  passed: ${name}`);
  }
  const health = { meta: { rc: 'ok' }, data: [{ subsystem: 'wan', status: 'ok', num_gw: 1 }] };
  await test('household network reads do not require vendor-specific words', () => {
    for (const text of ['What is my network status?', 'Ask Grid what my network status is.']) {
      assert.deepEqual(unifiRouteDecision(text), {
        route: 'unifi', provider: 'openclaw', agentId: 'grid',
        capabilityProfiles: ['network-read'], toolNames: ['unifi_network__read'],
      });
    }
    for (const text of ['Explain network status in general', 'Do not check my network status.',
      'Use this hypothetical example of my network status', 'What is my professional network?',
      '"Ask GRID what my network status is."', 'Do not ask GRID to check UniFi.',
      'Restart my network and report its status.', 'Turn off my network clients that are connected.']) {
      assert.equal(unifiRouteDecision(text), null, text);
    }
  });
  const protect = { nvr: { id: 'recorder', name: 'Console', upSince: Date.now() - 123000, isUpdating: false,
    accessKey: 'excluded' }, cameras: [{ id: 'camera', isConnected: false, name: 'Door',
    rtspUrl: 'excluded', credentials: 'excluded' }] };

  await test('Network and Protect go directly to fixed API paths, with authentication only POST', async () => {
    for (const domain of ['network', 'protect']) {
      const calls = [];
      const client = createUnifiClient({
        domain, origin: 'https://console.invalid', username: 'test-user', password: 'test-password',
        async request(method, pathname, options) {
          calls.push({ method, pathname });
          if (pathname === '/api/auth/login') return { data: { id: 'user' }, cookies: ['TOKEN=test-session; Secure; HttpOnly'] };
          assert.equal(options.headers.cookie, 'TOKEN=test-session');
          return { data: domain === 'network' ? health : protect };
        },
      });
      const first = await client.read('health');
      await client.read('health');
      assert.equal(first.source, 'unifi-direct');
      assert.equal(first.domain, domain);
      assert.equal(calls.filter(call => call.method === 'POST').length, 1);
      assert.deepEqual(calls.slice(1), Array(2).fill({
        method: 'GET', pathname: domain === 'network'
          ? '/proxy/network/api/s/default/stat/health' : '/proxy/protect/api/bootstrap',
      }));
      await assert.rejects(client.read('restart'), /unsupported_operation/);
      assert.equal(calls.length, 3);
    }
  });

  await test('Rejects success-shaped null, failed metadata, absent health and credential echoes', () => {
    for (const value of [null, {}, { meta: { rc: 'error' }, data: [] }, { meta: { rc: 'ok' }, data: [] }]) {
      assert.throws(() => projectNetwork('health', value), /invalid_network/);
    }
    for (const value of [null, {}, { nvr: {}, cameras: [] }]) {
      assert.throws(() => projectProtect('health', value), /invalid_protect/);
    }
    const result = projectProtect('health', protect);
    assert.deepEqual(result.cameras, { total: 1, connected: 0, disconnected: 1 });
    assert.doesNotMatch(JSON.stringify(result), /excluded|accessKey|rtsp|credentials/);
    assert.deepEqual(projectProtect('cameras', protect).items, [{ id: 'camera', name: 'Door', isConnected: false }]);
    const networks = projectNetwork('networks', { meta: { rc: 'ok' },
      data: [{ _id: 'lan', name: 'LAN', wlan_passphrase: 'excluded', ipsec_key: 'excluded' }] });
    assert.deepEqual(networks.items, [{ _id: 'lan', name: 'LAN' }]);
  });

  await test('Network topology projection preserves explicit join keys without private extras', () => {
    const response = item => ({ meta: { rc: 'ok' }, data: [item] });
    const device = { _id: 'ap', mac: '00:00:00:00:00:01', site_id: 'site-id',
      network_id: 'network-id', vlan: 12, uplink: { uplink_mac: '00:00:00:00:00:02', secret: 'excluded' } };
    assert.deepEqual(projectNetwork('devices', response(device)).items, [{
      _id: device._id, mac: device.mac, site_id: device.site_id, network_id: device.network_id,
      vlan: 12, uplink_mac: '00:00:00:00:00:02',
    }]);
    assert.throws(() => projectNetwork('devices', response({ ...device, uplink_mac: '00:00:00:00:00:03' })),
      /ambiguous_device_uplink/);
    assert.throws(() => projectNetwork('clients', response({ _id: 'bad', ap_mac: true })),
      /invalid_topology_field/);
    const client = { _id: 'client', ap_mac: device.mac, sw_mac: '00:00:00:00:00:02',
      network_id: 'network-id', site_id: 'site-id', vlan: 12, password: 'excluded' };
    assert.deepEqual(projectNetwork('clients', response(client)).items, [{
      _id: client._id, ap_mac: client.ap_mac, sw_mac: client.sw_mac,
      network_id: client.network_id, site_id: client.site_id, vlan: client.vlan,
    }]);
    assert.deepEqual(projectNetwork('networks', response({ _id: 'network-id', site_id: 'site-id', vlan: 12,
      wlan_passphrase: 'excluded' })).items, [{ _id: 'network-id', vlan: 12, site_id: 'site-id' }]);
  });

  await test('Authentication, concurrent reads, expired sessions and upstream failures fail explicitly', async () => {
    let logins = 0;
    let clock = Date.now();
    let fail = false;
    const client = createUnifiClient({ domain: 'network', origin: 'https://console.invalid',
      username: 'test-user', password: 'test-password', now: () => clock,
      async request(method) {
        if (method === 'POST') { logins++; return { data: { id: 'user' }, cookies: ['TOKEN=session'] }; }
        if (fail) throw new Error('upstream unavailable');
        return { data: health };
      } });
    await Promise.all([client.read('health'), client.read('health')]);
    assert.equal(logins, 1);
    clock += 6 * 60 * 1000;
    await client.read('health');
    assert.equal(logins, 2);
    fail = true;
    await assert.rejects(client.read('health'), /upstream unavailable/);
    fail = false;
    await client.read('health');
    assert.equal(logins, 3);
    const rejected = createUnifiClient({ domain: 'network', origin: 'https://console.invalid',
      username: 'test-user', password: 'test-password',
      request: async () => ({ data: { id: 'user' }, cookies: [] }) });
    await assert.rejects(rejected.read('health'), /authentication_failed/);
  });

  await test('Native cutover is exact, idempotent, GRID-owned and preserves unrelated integrations', () => {
    const original = { agents: { list: [
      { id: 'grid', tools: { allow: ['postgres__query', 'network__*', 'protect_read__read_health'] } },
      { id: 'sentinel', tools: { allow: ['signal__status', 'network_read__read_health'] } },
      { id: 'frost' },
    ] }, mcp: { servers: { network: {}, protect: {}, network_read: {}, protect_read: {}, signal: {} } } };
    const options = { pluginPath: path.resolve('integrations', 'openclaw', 'snfx-unifi'), origin: 'https://console.invalid' };
    const config = patchConfig(original, options);
    assert.deepEqual(config.agents.list[0].tools.allow, ['postgres__query', 'unifi_network__read', 'unifi_protect__read']);
    assert.deepEqual(config.agents.list[1].tools.allow, ['signal__status']);
    assert.deepEqual(config.agents.list[2].tools.deny, TOOLS);
    assert.deepEqual(config.tools.deny, ['network__*', 'protect__*', 'network_read__*', 'protect_read__*', ...WRITE_TOOLS]);
    assert.deepEqual(config.mcp.servers, { signal: {} });
    assert.deepEqual(patchConfig(config, options), config);
    assert.ok(original.mcp.servers.network);
    assert.throws(() => patchConfig({ agents: { list: [] } }, options), /Exactly one/);
    assert.throws(() => patchConfig(original, { ...options, origin: 'http://console.invalid' }), /HTTPS/);
  });

  await test('Plugin allowlist: absent stays unrestricted, explicit is extended without dropping plugins', () => {
    const base = { agents: { list: [{ id: 'grid', tools: { allow: [] } }] } };
    const options = { pluginPath: path.resolve('integrations', 'openclaw', 'snfx-unifi'), origin: 'https://console.invalid' };
    const absent = patchConfig({ ...base, plugins: { entries: { other: { enabled: true } } } }, options);
    assert.equal(absent.plugins.allow, undefined);
    assert.equal(absent.plugins.entries.other.enabled, true);
    assert.equal(absent.plugins.entries['snfx-unifi'].enabled, true);
    const explicit = patchConfig({ ...base, plugins: { allow: ['other', 'another'] } }, options);
    assert.deepEqual(explicit.plugins.allow, ['other', 'another', 'snfx-unifi']);
    assert.deepEqual(patchConfig(explicit, options).plugins.allow, explicit.plugins.allow);
    assert.throws(() => patchConfig({ ...base, plugins: { $include: './plugins.json5' } }, options), /\$include/);
  });

  await test('Agent-mode OpenClaw UniFi turns reach the direct route instead of the Frost agent task', async () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const match = app.match(/function resolveMcpTurnRoute\(text\) \{[^]*?\n      \}/);
    assert.ok(match, 'actual client router exists');
    const calls = [];
    const context = {
      window: { FrostSourcePolicy: { sourceRequestPolicy: text => ({ publicOnly: false, requestText: text }) },
        FrostPersona: { simpleCommandKind: () => null } },
      interactionMode: 'agent', currentProvider: 'openclaw', currentModel: 'm', lastDirectModel: 'm',
      isExplicitAgentDelegation: () => false,
      requiredConnectorTelemetryLabel: () => '',
      isExplicitHomeAssistantControlRequest: () => false,
      resolveMcpRoutingProvider: () => '',
      isMcpRoutingFailure: (r) => !!(r && r.route === 'routing-error'),
      requiredConnectorTelemetryCapability: () => '',
      fetch: async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        return { ok: true, json: async () => ({ route: 'unifi', provider: 'openclaw', agentId: 'grid' }) };
      },
      AbortController, setTimeout, clearTimeout, Promise,
    };
    const resolve = vm.runInNewContext(`${match[0]}\nresolveMcpTurnRoute;`, context);
    const route = await resolve("Using GRID's direct UniFi Network integration, report the current Network health summary.");
    assert.equal(route.route, 'unifi');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/ai/route');
    assert.equal(calls[0].body.provider, 'openclaw');
    assert.equal((await resolve('Summarise my open tasks')).route, 'agent');
    assert.equal(calls.length, 1);
    assert.equal((await resolve('Turn off the office lights')).route, 'agent', 'generic agent task stays a task');
    context.isExplicitAgentDelegation = () => true;
    assert.equal(await resolve('Ask GRID to check UniFi'), null, 'explicit delegation unchanged');
    assert.equal(calls.length, 1);
    context.isExplicitAgentDelegation = () => false;
    context.isExplicitHomeAssistantControlRequest = () => true;
    context.resolveMcpRoutingProvider = () => 'openclaw';
    context.fetch = async () => ({ ok: true, json: async () => ({ route: 'homeassistant', capabilityProfiles: ['home-control'] }) });
    assert.equal((await resolve('Turn off the office lights')).route, 'homeassistant');
    context.fetch = async () => ({ ok: false, status: 424, json: async () => ({ error: 'unavailable' }) });
    assert.equal((await resolve('Check UniFi status')).route, 'routing-error', 'unavailable route surfaces, not a task');
    assert.ok(!/grant/i.test(match[0]), 'no grant expansion in the client router');
  });

  await test('Actual UniFi SSE error event renders the server reason and is persisted, not "couldn\'t reach the server"', async () => {
    const { createChatStreamParser } = require('../public/js/frost/chatStream.js');
    const { chatFailureMessage } = require('../public/js/chat-failure.js');
    const sse = 'data: ' + JSON.stringify({ error: 'Direct UniFi result could not be verified',
      provider: 'openclaw', reason: 'capability_policy_unavailable', receipt: null }) + '\n\ndata: [DONE]\n\n';
    let caught;
    try {
      createChatStreamParser({ provider: 'openclaw', onDelta() {} }).push(sse);
    } catch (error) { caught = error; }
    assert.ok(caught, 'error event throws');
    assert.equal(caught.reason, 'capability_policy_unavailable');
    const message = chatFailureMessage(undefined, caught.reason, caught.provider, false, caught.message);
    assert.doesNotMatch(message, /reach the server/);
    assert.match(message, /Direct UniFi result could not be verified/);
    assert.match(message, /capability_policy_unavailable/);
    assert.match(chatFailureMessage(undefined, null, null, false), /couldn't reach the server/);
    assert.match(chatFailureMessage(undefined, 'timeout', 'openclaw', false), /timed out/);
    assert.match(chatFailureMessage(401, 'capability_policy_unavailable', 'openclaw', false), /session expired/);
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const catchStart = app.indexOf("var failureText = chatFailureMessage(undefined, reason,");
    assert.ok(catchStart > 0, 'stream failure builds a truthful message');
    const block = app.slice(catchStart, catchStart + 900);
    assert.match(block, /persistDurableMessage\('assistant', failureText/);
    assert.match(block, /failed: true/);
  });

  await test('Credential loader accepts only a scoped service file and never treats missing secrets as configured', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-unifi-credentials-'));
    const file = path.join(dir, 'test.json');
    try {
      const env = { UNIFI_PROTECT_USERNAME: 'test-user', UNIFI_PROTECT_PASSWORD: 'test-password' };
      fs.writeFileSync(file, JSON.stringify({ mcpServers: { protect: { env } } }));
      assert.deepEqual(loadCredentials('protect', file), { username: 'test-user', password: 'test-password' });
      assert.deepEqual(loadCredentials('protect', undefined, env), { username: 'test-user', password: 'test-password' });
      fs.writeFileSync(file, JSON.stringify({ mcpServers: { protect: { env }, unrelated: {} } }));
      assert.throws(() => loadCredentials('protect', file), /credential_source_not_scoped/);
      assert.throws(() => loadCredentials('protect', undefined, {}), /credentials_unavailable/);
      fs.writeFileSync(file, 'null');
      assert.throws(() => loadCredentials('protect', file), /credential_source_unavailable/);
    } finally {
      fs.rmSync(file, { force: true });
      fs.rmdirSync(dir);
    }
  });

  await test('Aggregate hub can never restore duplicate UniFi tools', () => {
    const tools = ['network__read_health', 'protect__read_health', 'media__get_library'].map(name => ({ name }));
    const catalogue = filterMcpCatalogue({ ok: true, tools,
      routes: Object.fromEntries(tools.map(tool => [tool.name, { id: 'hub' }])) },
    ['network-read', 'protect-read', 'media-read']);
    assert.deepEqual(catalogue.tools.map(tool => tool.name), ['media__get_library']);
    assert.deepEqual(Object.keys(catalogue.routes), ['media__get_library']);
  });

  await test('UniFi dispatch pins GRID and requires actual owning read events for every requested domain', async () => {
    assert.equal(unifiRouteDecision('Check UniFi Protect health').agentId, 'grid');
    assert.deepEqual(unifiRouteDecision('Check UniFi Network and Protect').toolNames,
      ['unifi_network__read', 'unifi_protect__read']);
    assert.equal(unifiRouteDecision('Protect the files in PostgreSQL'), null);
    const text = 'Check UniFi Network health';
    const receipt = { schemaVersion: 1, status: 'completed', operation: 'infrastructure.inspect',
      summary: 'WAN is ok.', evidence: ['tool:unifi_network__read'], changes: [], validation: [], handoffs: [], errors: [] };
    const output = 'WAN is ok.\nSNFX_EXECUTION_RECEIPT\n' + JSON.stringify(receipt);
    const event = { toolName: 'unifi_network__read', action: 'tool.action.finished', status: 'succeeded' };
    let observed;
    const execute = events => runUnifiTurn({ text, sessionId: 'test', run: async options => {
      observed = options;
      return { ok: true, text: output, toolEvents: events };
    } });
    assert.equal((await execute([event])).ok, true);
    assert.equal(observed.agentId, 'grid');
    assert.deepEqual(observed.allowedTools, ['unifi_network__read']);
    assert.deepEqual(observed.requiredToolPrefixes, ['unifi_network__']);
    for (const prefix of observed.requiredToolPrefixes) assert.match(prefix, /^[a-zA-Z0-9_.-]+__$/);
    assert.equal((await execute([])).ok, false);
    {
      const bare = { ...receipt, evidence: [] };
      const run = async textOut => runUnifiTurn({ text, sessionId: 'test',
        run: async () => ({ ok: true, text: textOut, toolEvents: [event] }) });
      const noEvidence = await run('WAN ok.\nSNFX_EXECUTION_RECEIPT\n' + JSON.stringify(bare));
      assert.equal(noEvidence.reason, 'missing_grounding_tool_receipt', 'valid receipt without tool evidence is not "missing"');
      assert.equal((await run('WAN ok.\r\nSNFX_EXECUTION_RECEIPT\r\n' + JSON.stringify(receipt))).ok, true, 'CRLF framing is normalized');
      assert.equal((await run('WAN ok.\n\nSNFX_EXECUTION_RECEIPT  \n' + JSON.stringify(receipt))).ok, true, 'trailing spaces after the marker are tolerated (measured native framing)');
      const json = JSON.stringify(receipt);
      for (const [label, body] of [
        ['fenced marker', 'WAN ok.\n```\nSNFX_EXECUTION_RECEIPT\n' + json + '\n```'],
        ['trailing junk', 'WAN ok.\nSNFX_EXECUTION_RECEIPT\n' + json + '\nextra'],
        ['prose around marker', 'WAN ok. see SNFX_EXECUTION_RECEIPT\n' + json],
      ]) assert.equal((await run(body)).ok, false, label + ' is not salvaged');
      assert.equal((await run('WAN ok.\r\n  SNFX_EXECUTION_RECEIPT \t\r\n' + json)).ok, true, 'horizontal whitespace + CRLF');
      assert.equal((await run('x\nSNFX_EXECUTION_RECEIPT\n{"bad":1}\nSNFX_EXECUTION_RECEIPT\n' + json)).ok, true, 'last marker wins');
      assert.equal((await run('x\nSNFX_EXECUTION_RECEIPT\n' + json + '\nSNFX_EXECUTION_RECEIPT\n{"bad":1}')).ok, false, 'last marker must carry valid JSON');
      const crlf = await run('WAN ok. SNFX_EXECUTION_RECEIPT\n' + JSON.stringify(receipt));
      assert.equal(crlf.ok, false);
      assert.equal(crlf.reason, 'unifi_receipt_missing');
      assert.deepEqual([crlf.diagnostic.markerFound, crlf.diagnostic.charBeforeMarker, crlf.diagnostic.charAfterMarker],
        [true, 32, 10], 'diagnostic pinpoints marker framing without leaking text');
      assert.ok(!JSON.stringify(crlf.diagnostic).includes('WAN'));
    }
    assert.equal((await execute([{ ...event, toolName: 'network__unifi_tool_index' }])).ok, false);
    assert.equal((await runUnifiTurn({ text: 'Check UniFi Network and Protect health', sessionId: 'test',
      run: async () => ({ ok: true, text: output, toolEvents: [event] }) })).ok, false);
    let writes;
    await runUnifiTurn({ text: 'Restart UniFi Protect', sessionId: 'test', run: async options => {
      writes = options;
      return { ok: false, reason: 'blocked' };
    } });
    assert.deepEqual(writes.allowedTools, ['unifi_protect__read']);
    assert.deepEqual(writes.requiredToolPrefixes, ['unifi_protect__']);
    assert.match(writes.messages[2].content, /Operation: change.prepare/);
    assert.match(writes.messages[2].content, /no mutation tool authority/);
    assert.match(writes.messages[1].content, /unifi_protect__read: operation is one of health, cameras/);
    assert.match(observed.messages[1].content, /"operation"/);
    assert.match(observed.messages[1].content, /evidence must list "tool:<exact tool name>"/);
    assert.match(observed.messages[1].content, /earlier turns are stale: read each needed operation in this turn/);
    assert.match(observed.messages[1].content, /unifi_network__read: operation is one of health, devices, clients, networks/);
    for (const [domain, ops] of Object.entries(require('../lib/unifiOpenclaw').UNIFI_OPERATIONS)) {
      for (const operation of ops) assert.ok(OPERATIONS[domain].includes(operation), domain);
    }
    for (const objective of ['Check Unify health', 'Check Dreamwall health']) {
      let called = false;
      await runUnifiTurn({ text: objective, sessionId: 'test', run: async options => {
        called = true;
        assert.equal(options.agentId, 'grid');
        return { ok: false, reason: 'blocked' };
      } });
      assert.equal(called, true);
    }
  });

  await test('Actual SNFX handler intercepts before model/HA/hub work and closes every terminal stream', async () => {
    const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const chatStart = serverSource.indexOf("app.post('/api/ai/chat'");
    const start = serverSource.indexOf('  const unifiDecision = !conversationOnly && mcpBoundary.privateMcpAllowed', chatStart);
    const end = serverSource.indexOf('  const selection = await resolveRequestChatModel(', start);
    assert.ok(chatStart > 0 && start > chatStart && end > start);
    const handlerSource = serverSource.slice(start, end);
    assert.doesNotMatch(handlerSource, /listMcpTools|classifyHomeAssistant|resolveRequestChatModel/);
    for (const scenario of ['success', 'missing-receipt', 'timeout', 'unconfigured', 'untrusted']) {
      const res = { headers: {}, frames: [], statusCode: 200, destroyed: false, writableEnded: false,
        setHeader(name, value) { this.headers[name] = value; },
        status(value) { this.statusCode = value; return this; },
        json(value) { this.jsonBody = value; this.writableEnded = true; return this; },
        write(frame) { this.frames.push(frame); },
        end() { this.writableEnded = true; } };
      const controller = new AbortController();
      if (scenario === 'timeout') controller.abort();
      let calls = 0;
      const context = {
        conversationOnly: false,
        mcpBoundary: { privateMcpAllowed: scenario !== 'untrusted' }, latestUserText: 'Check UniFi Network health',
        unifiRouteDecision, executionVisibility: () => ({}), setExecutionVisibilityHeaders() {},
        isChatProviderUsable: () => scenario !== 'unconfigured', providerIntegrations: {},
        startStreamingAiResponse() {}, setInterval: () => ({ unref() {} }), clearInterval() {},
        runUnifiTurn: async () => {
          calls++;
          return scenario === 'missing-receipt' ? { ok: false, reason: 'missing_grounding_tool_receipt' }
            : { ok: true, text: 'WAN ok', receipt: { valid: true } };
        },
        req: { sessionID: 'test' }, res, getGatewayEnv: () => ({}), pkg: { version: 'test' },
        chatRequestSignal: controller.signal, runOpenclawAgentTurn() {}, console,
      };
      await vm.runInNewContext(`(async () => { ${handlerSource} })()`, context);
      if (scenario === 'untrusted') {
        assert.equal(calls, 0);
        assert.equal(res.frames.length, 0);
      } else if (scenario === 'unconfigured') {
        assert.equal(calls, 0);
        assert.equal(res.statusCode, 503);
      } else {
        assert.equal(calls, 1);
        assert.equal(res.writableEnded, true);
        assert.equal(res.frames.at(-1), 'data: [DONE]\n\n');
        assert.equal(res.headers['X-SNFX-AI-Mode'], 'unifi');
        if (scenario === 'success') assert.match(res.frames.join(''), /WAN ok/);
        else assert.match(res.frames.join(''), /"error":/);
      }
    }
  });

  await test('Stale clients requiring MCP evidence cannot force UniFi back through hub preflight', async () => {
    const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = serverSource.indexOf('  const connectorRequirement = connectorTelemetryToolRequirement(');
    const end = serverSource.indexOf('\n  const providerSettings', start);
    assert.ok(start > 0 && end > start);
    for (const text of ['Check UniFi health', 'Check Unify Protect health', 'Check Dream Wall health']) {
      const result = await vm.runInNewContext(`(async () => { ${serverSource.slice(start, end)}
        return requiredTelemetryPreflight; })()`, {
        conversationOnly: false,
        mcpBoundary: { privateMcpAllowed: true }, latestUserText: text, unifiRouteDecision,
        connectorTelemetryToolRequirement: () => ({ mode: 'optional' }),
        routedReadToolRequirement: () => ({ mode: 'required', profiles: ['network-read'] }),
        req: { body: { mcp: true, requireCapabilityEvidence: true } },
        listMcpToolsCached: () => { throw new Error('UniFi must not query the hub'); },
      });
      assert.equal(result, null);
    }
  });

  await test('Real TLS rejects untrusted and wrong pins before HTTP; accepts only the configured pin', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-unifi-tls-'));
    const key = path.join(dir, 'key.pem');
    const cert = path.join(dir, 'cert.pem');
    let server;
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-days', '1'], { stdio: 'pipe' });
      const certificate = fs.readFileSync(cert);
      const pin = new X509Certificate(certificate).fingerprint256;
      let requests = 0;
      server = https.createServer({ key: fs.readFileSync(key), cert: certificate }, (_req, res) => {
        requests++;
        res.setHeader('content-type', 'application/json');
        res.end('{"ok":true}');
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const origin = `https://127.0.0.1:${server.address().port}`;
      await assert.rejects(createJsonTransport({ origin })('GET', '/'), /transport_failed/);
      await assert.rejects(createJsonTransport({ origin, fingerprint: '00'.repeat(32) })('POST', '/api/auth/login',
        { body: { password: 'never-sent' } }), /transport_failed/);
      assert.equal(requests, 0);
      assert.deepEqual((await createJsonTransport({ origin, fingerprint: pin })('GET', '/')).data, { ok: true });
      assert.equal(requests, 1);
      const transport = createJsonTransport({ origin, fingerprint: pin });
      for (const method of ['PUT', 'PATCH']) {
        assert.deepEqual((await transport(method, '/fixture', { body: { enabled: false } })).data, { ok: true });
      }
      assert.equal(requests, 3, 'real TLS transport sends supported mutation methods');
      for (const pathname of ['//console.invalid/path', '/\\console.invalid/path', '/path?secret=1']) {
        await assert.rejects(transport('POST', pathname), /invalid_request/);
      }
      const abort = new AbortController();
      abort.abort();
      await assert.rejects(transport('PATCH', '/fixture', { signal: abort.signal }));
      let checks = 0;
      await assert.rejects(transport('PUT', '/fixture', { beforeSend() {
        checks++;
        if (checks === 2) throw new Error('revoked during TLS handshake');
      } }), /transport_failed/);
      assert.equal(checks, 2);
      assert.equal(requests, 3, 'aborted or revoked effects send no HTTP bytes');
      assert.throws(() => createPinnedAgent('bad'), /certificate_pin_required/);
      const { createPinnedTunnel } = require('../lib/cameraLiveStreams');
      const source = { url: `rtsps://127.0.0.1:${server.address().port}/fixture`,
        certificateSha256: pin.replace(/:/g, '').toLowerCase() };
      await assert.rejects(createPinnedTunnel({ ...source, certificateSha256: '0'.repeat(64) }), /does not match/);
      assert.equal(requests, 3, 'wrong RTSPS pin sends no application bytes');
      const tunnel = await createPinnedTunnel(source);
      try {
        const url = new URL(tunnel.url);
        const bytes = await new Promise((resolve, reject) => {
          const socket = require('node:net').connect(Number(url.port), url.hostname);
          let text = '';
          socket.on('error', reject);
          socket.on('connect', () => socket.write('GET /fixture HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'));
          socket.on('data', chunk => { text += chunk; });
          socket.on('end', () => resolve(text));
        });
        assert.match(bytes, /200 OK/);
        assert.match(bytes, /"ok":true/);
        assert.equal(requests, 4, 'loopback bytes reach only the pinned upstream');
      } finally { await tunnel.close(); }
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      fs.rmSync(key, { force: true });
      fs.rmSync(cert, { force: true });
      fs.rmdirSync(dir);
    }
  });
  const targetId = '0123456789abcdef01234567';
  const mac = '02:11:22:33:44:55';
  const baseContext = { agentId: 'grid', sessionKey: 'agent:grid:test', sessionId: 'test',
    getRuntimeConfig: () => ({ plugins: { entries: { 'snfx-unifi': { config: { enableWrites: true } } } } }),
    assertInvocationCurrent() {} };
  function controlsFixture(domain, operation, value, overrides = {}) {
    const calls = [];
    let clientLoads = 0;
    let state = { _id: targetId, id: targetId, mac, blocked: false, enabled: false,
      adopted: true, state: 1, uptime: 3600, isAdopted: true, isConnected: true, isUpdating: false,
      useGlobal: false, featureFlags: { hasLedIr: true }, recordingSettings: { mode: 'always' },
      ispSettings: { irLedMode: 'auto' }, password: 'excluded', ...overrides.state };
    const client = createUnifiClient({ domain, origin: 'https://console.invalid',
      username: 'fixture', password: 'fixture', request: async (method, pathname, options) => {
        options.signal?.throwIfAborted();
        options.beforeSend?.();
        calls.push({ method, pathname, body: options.body, headers: options.headers });
        if (pathname === '/api/auth/login') {
          await overrides.onLogin?.();
          const jwt = ['fixture', Buffer.from(JSON.stringify({ csrfToken: 'csrf-fixture' })).toString('base64url'), 'fixture'].join('.');
          return { data: { id: 'fixture' }, cookies: [`TOKEN=${overrides.csrf === 'jwt' ? jwt : 'fixture'}`],
            csrfToken: overrides.csrf === false || overrides.csrf === 'jwt' ? undefined : 'csrf-fixture' };
        }
        if (method === 'GET') {
          await overrides.onInventory?.();
          if (overrides.readFail && calls.some(call => ['PUT', 'PATCH'].includes(call.method))) throw new Error('read failed');
          return { data: domain === 'network' ? { meta: { rc: 'ok' }, data: [structuredClone(state)] }
            : { nvr: { id: 'recorder' }, cameras: [structuredClone(state)] } };
        }
        if (overrides.beforeMutation) overrides.beforeMutation();
        if (overrides.fail) throw new Error('excluded upstream error');
        if (!overrides.mismatch) {
          if (options.body.cmd === 'block-sta') state.blocked = true;
          if (options.body.cmd === 'unblock-sta') state.blocked = false;
          if (Object.hasOwn(options.body, 'enabled')) state.enabled = options.body.enabled;
          if (options.body.recordingSettings) state.recordingSettings = options.body.recordingSettings;
          if (options.body.ispSettings) state.ispSettings = options.body.ispSettings;
        }
        return { data: domain === 'network' ? { meta: { rc: 'ok' }, data: [] }
          : { id: targetId, password: 'excluded' } };
      } });
    let mode = 'guarded', current = true, clock = 0;
    const controller = new AbortController();
    const configuration = { enableWrites: true, ...overrides.configuration };
    const context = { ...baseContext, ...overrides.context,
      getRuntimeConfig: () => ({ plugins: { entries: { 'snfx-unifi': { config: configuration } } } }),
      assertInvocationCurrent() { if (!current) throw new Error('revoked'); } };
    const hookContext = { ...context, runId: 'run', getPermissionMode: () => mode };
    const tool = createControlTool({ domain, enabled: true, context, configuration, client: () => {
      clientLoads++;
      return client;
    }, now: () => clock });
    const params = { operation, targetId, ...(value ? { value } : {}) };
    const mutations = () => calls.filter(call => call.pathname !== '/api/auth/login' && call.method !== 'GET');
    async function invoke({ adjusted, onApproval } = {}) {
      const prepared = await tool.prepareBeforeToolCallParams(params,
        { toolCallId: 'call', hookContext, signal: controller.signal });
      const event = { toolName: tool.name, params: structuredClone(prepared) };
      const approval = approvalForChange(event, { ...hookContext, toolCallId: 'call',
        abortSignal: controller.signal }, true, configuration);
      assert.equal(approval, undefined, 'bounded reversible controls never request redundant human approval');
      await onApproval?.();
      const final = tool.finalizeBeforeToolCallParams(adjusted || prepared, prepared);
      return tool.execute('call', final, controller.signal);
    }
    return { calls, client, tool, params, context, hookContext, invoke, mutations,
      clientLoads: () => clientLoads,
      controller, mode: next => { mode = next; }, revoke: () => { current = false; },
      expire: () => { clock = 120000; } };
  }
  await test('Primary Frost mode uses native main authority without granting a persona silo', async () => {
      const configuration = { authorityMode: 'frost-primary' };
      const options = { configuration, context: { agentId: 'main', sessionKey: 'agent:main:test' } };
      const f = controlsFixture('network', 'wifi-enable', undefined, options);
      assert.equal((await f.invoke()).structuredContent.status, 'verified');
      assert.equal(f.mutations().length, 1);
      await assert.rejects(f.tool.execute('call', f.params));
      for (const agentId of ['grid', 'scout', 'frost', undefined]) {
        const blocked = controlsFixture('network', 'wifi-enable', undefined,
          { ...options, context: { ...options.context, agentId } });
        await assert.rejects(blocked.invoke());
        assert.equal(blocked.calls.length, 0);
      }
      for (const action of [g => g.mode('read-only'), g => g.expire(), g => g.revoke(),
        g => g.controller.abort(), g => { g.context.getRuntimeConfig = () =>
          ({ plugins: { entries: { 'snfx-unifi': { config: { enableWrites: true } } } } }); }]) {
        const g = controlsFixture('network', 'wifi-enable', undefined, options);
        await assert.rejects(g.invoke({ onApproval: () => action(g) }));
        assert.equal(g.calls.length, 0);
      }
      const rewrite = controlsFixture('network', 'wifi-enable', undefined, options);
      await assert.rejects(rewrite.invoke({ adjusted: { ...rewrite.params, targetId: 'fedcba987654321001234567' } }));
      assert.equal(rewrite.calls.length, 0);
    });
  await test('Native v2 controls use current invocation authority without a legacy permission getter', async () => {
    const f = controlsFixture('network', 'wifi-enable', undefined, {
      configuration: { authorityMode: 'frost-primary' },
      context: { agentId: 'main', sessionKey: 'agent:main:test' },
    });
    delete f.hookContext.getPermissionMode;
    assert.equal((await f.invoke()).structuredContent.status, 'verified');
    assert.equal(f.mutations().length, 1);
    await assert.rejects(f.tool.execute('call', f.params));
  });
  await test('Native v2 approval never survives invocation, signal, configuration or deadline revocation', async () => {
    for (const revoke of [
      f => f.revoke(), f => f.controller.abort(), f => f.expire(),
      f => { f.context.getRuntimeConfig = () => ({ plugins: { entries: {
        'snfx-unifi': { config: { enableWrites: false, authorityMode: 'frost-primary' } },
      } } }); },
    ]) {
      const f = controlsFixture('network', 'wifi-enable', undefined, {
        configuration: { authorityMode: 'frost-primary' },
        context: { agentId: 'main', sessionKey: 'agent:main:test' },
      });
      delete f.hookContext.getPermissionMode;
      await assert.rejects(f.invoke({ onApproval: () => revoke(f) }));
      assert.equal(f.calls.length, 0);
      assert.equal(f.clientLoads(), 0);
    }
  });
  await test('Every bounded real mutation has exact transport and separate independent readback', async () => {
    const cases = [
      ['network', 'client-block', undefined, 'POST', 'cmd/stamgr', { cmd: 'block-sta', mac }],
      ['network', 'client-unblock', undefined, 'POST', 'cmd/stamgr', { cmd: 'unblock-sta', mac }],
      ['network', 'wifi-enable', undefined, 'PUT', `rest/wlanconf/${targetId}`, { enabled: true }],
      ['network', 'wifi-disable', undefined, 'PUT', `rest/wlanconf/${targetId}`, { enabled: false }],
      ['network', 'device-restart', undefined, 'POST', 'cmd/devmgr', { cmd: 'restart', macs: [mac], reboot_type: 'soft' }],
      ['protect', 'recording-mode', 'never', 'PATCH', `cameras/${targetId}`, { recordingSettings: { mode: 'never' } }],
      ['protect', 'ir-mode', 'off', 'PATCH', `cameras/${targetId}`, { ispSettings: { irLedMode: 'off' } }],
    ];
    for (const [domain, operation, value, method, suffix, body] of cases) {
      const f = controlsFixture(domain, operation, value);
      const result = (await f.invoke()).structuredContent;
      assert.equal(result.status, operation === 'device-restart' ? 'accepted-unverified' : 'verified');
      assert.equal(f.mutations().length, 1);
      const mutation = f.mutations()[0];
      assert.equal(mutation.method, method);
      assert.equal(mutation.pathname, domain === 'network'
        ? `/proxy/network/api/s/default/${suffix}` : `/proxy/protect/api/${suffix}`);
      assert.deepEqual(mutation.body, body);
      assert.equal(mutation.headers['x-csrf-token'], 'csrf-fixture');
      assert.equal(f.calls.at(-1).method, 'GET', 'not mutation response echo');
      assert.equal(f.calls.filter(call => call.method === 'GET').length, 2);
      assert.doesNotMatch(JSON.stringify(result), /excluded|cookie|csrf|password|TOKEN/);
    }
  });
  await test('Actual native callbacks reject cancelled, expired, rewritten and read-only calls without writes', async () => {
    for (const action of [
      f => f.mode('read-only'), f => f.mode('workspace'), f => f.mode(undefined),
      f => f.expire(), f => f.revoke(), f => f.controller.abort(),
      f => { f.context.getRuntimeConfig = () => ({}); },
      f => { f.context.getRuntimeConfig = () => ({ plugins: { entries: {
        'snfx-unifi': { config: { enableWrites: true, origin: 'https://different.invalid' } },
      } } }); },
    ]) {
      const f = controlsFixture('network', 'wifi-disable');
      await assert.rejects(f.invoke({ onApproval: () => action(f) }));
      assert.equal(f.calls.length, 0);
      assert.equal(f.clientLoads(), 0, 'revoked authority must fail before client resolution');
    }
    const f = controlsFixture('network', 'wifi-disable');
    await assert.rejects(f.invoke({ adjusted: { ...f.params, operation: 'wifi-enable' } }));
    await assert.rejects(f.tool.execute('call', f.params));
    await assert.rejects(f.client.change(f.params), /effect_authority_required/);
    assert.equal(f.calls.length, 0);
    for (const agentId of ['main', 'scout', 'frost', undefined]) {
      assert.equal(approvalForChange({ toolName: f.tool.name, params: f.params },
        { ...f.hookContext, agentId, toolCallId: 'call' }, true).block, true);
    }
    assert.equal(approvalForChange({ toolName: f.tool.name, params: f.params },
      { ...f.hookContext, toolCallId: 'call' }, false).block, true);
    await assert.rejects(f.tool.prepareBeforeToolCallParams(f.params, { toolCallId: 'call',
      hookContext: { ...f.hookContext, getPermissionMode: undefined } }));
  });
  await test('Exact approved target and camera value cannot be replaced, cloned or replayed', async () => {
    for (const adjusted of [
      { operation: 'ir-mode', targetId: 'fedcba987654321001234567', value: 'off' },
      { operation: 'ir-mode', targetId, value: 'on' },
      { operation: 'recording-mode', targetId, value: 'never' },
    ]) {
      const f = controlsFixture('protect', 'ir-mode', 'off');
      await assert.rejects(f.invoke({ adjusted }));
      assert.equal(f.clientLoads(), 0);
      assert.equal(f.calls.length, 0);
    }
    for (const variant of ['wrong-call', 'cloned-final', 'missing-final']) {
      const f = controlsFixture('network', 'wifi-enable');
      const prepared = await f.tool.prepareBeforeToolCallParams(f.params,
        { toolCallId: 'call', hookContext: f.hookContext });
      const final = f.tool.finalizeBeforeToolCallParams(prepared, prepared);
      await assert.rejects(f.tool.execute(variant === 'wrong-call' ? 'different' : 'call',
        variant === 'cloned-final' ? structuredClone(final) : variant === 'missing-final' ? f.params : final));
      assert.equal(f.clientLoads(), 0);
      assert.equal(f.calls.length, 0);
    }
  });
  await test('Cancellation and readback failure distinguish no-send from accepted-unverified', async () => {
    for (const phase of ['onLogin', 'onInventory']) {
      let f;
      f = controlsFixture('network', 'wifi-enable', undefined, {
        [phase]: () => f.controller.abort(),
      });
      await assert.rejects(f.invoke());
      assert.equal(f.mutations().length, 0);
    }
    for (const options of [{ readFail: true }, { mismatch: true }, { cancelAfterSend: true }]) {
      let f;
      f = controlsFixture('network', 'wifi-enable', undefined, options.cancelAfterSend
        ? { beforeMutation: () => f.controller.abort() } : options);
      const result = (await f.invoke()).structuredContent;
      assert.equal(f.mutations().length, 1);
      assert.equal(result.status, 'accepted-unverified');
      assert.equal(result.retrySafe, false);
      assert.equal(result.verification, options.mismatch
        ? 'state_not_observed' : 'independent_readback_unavailable');
    }
  });
  await test('Registered controls deny missing authority before credentials, client creation or transport', async () => {
    const folder = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-unifi');
    const source = fs.readFileSync(path.join(folder, 'index.mjs'), 'utf8');
    const replacements = [
      ["import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';",
        'const definePluginEntry = entry => entry;'],
      ["import { createUnifiClient, loadCredentials, OPERATIONS } from './client.mjs';",
        `import { OPERATIONS } from ${JSON.stringify(pathToFileURL(path.join(folder, 'client.mjs')).href)};
const loadCredentials = () => { probes.credentialReads++; throw Error('credential tripwire'); };
const createUnifiClient = () => { probes.clientCreations++; throw Error('client tripwire'); };`],
      ["'./controls.mjs'", JSON.stringify(pathToFileURL(path.join(folder, 'controls.mjs')).href)],
    ];
    let transformed = source;
    for (const [before, after] of replacements) {
      assert.equal(transformed.split(before).length, 2, 'entry fixture substitution must match exactly once');
      transformed = transformed.replace(before, after);
    }
    transformed = 'export const probes = { credentialReads: 0, clientCreations: 0 };\n' + mockSettingsSdk(transformed, folder);
    const module = await import('data:text/javascript;base64,' + Buffer.from(transformed).toString('base64'));
    const descriptors = [], hooks = [];
    module.default.register({ pluginConfig: { enableWrites: true }, registerGatewayMethod() {},
      on(_name, callback) { hooks.push(callback); },
      registerTool(descriptor, options) { descriptors.push({ descriptor, options }); } });
    for (const name of WRITE_TOOLS) {
      const descriptor = descriptors.find(entry => entry.options.names?.includes(name)).descriptor;
      const params = { operation: name.includes('network') ? 'wifi-enable' : 'ir-mode',
        targetId, ...(name.includes('protect') ? { value: 'off' } : {}) };
      for (const context of [
        { ...baseContext, agentId: 'main' }, { ...baseContext, sessionId: undefined },
        { ...baseContext, sessionKey: undefined }, { ...baseContext, getRuntimeConfig: undefined },
        { ...baseContext, assertInvocationCurrent: undefined },
        { ...baseContext, getRuntimeConfig: () => ({}) },
      ]) {
        const tool = descriptor.create(context);
        await assert.rejects(tool.prepareBeforeToolCallParams(params, {
          toolCallId: 'call', hookContext: { ...context, runId: 'run', getPermissionMode: () => 'guarded' },
        }), /current native invocation/);
        await assert.rejects(tool.execute('call', params), /current native invocation/);
      }
      const context = { ...baseContext, runId: 'run', toolCallId: 'call' };
      const prepared = await descriptor.create(context).prepareBeforeToolCallParams(params, {
        toolCallId: 'call', hookContext: { ...context, getPermissionMode: () => 'guarded' },
      });
      const decision = hooks[0]({ toolName: name, params: prepared }, context);
      assert.equal(decision, undefined, 'authorized reversible controls do not ask for human confirmation');
    }
    assert.deepEqual(module.probes, { credentialReads: 0, clientCreations: 0 });
    const network = descriptors.find(entry => entry.options.names?.includes(WRITE_TOOLS[0])).descriptor;
    const admitted = network.create(baseContext);
    const prepared = await admitted.prepareBeforeToolCallParams({ operation: 'wifi-enable', targetId }, {
      toolCallId: 'positive', hookContext: { ...baseContext, runId: 'run', getPermissionMode: () => 'guarded' },
    });
    const final = admitted.finalizeBeforeToolCallParams(prepared, prepared);
    await assert.rejects(admitted.execute('positive', final), /credential tripwire/);
    assert.deepEqual(module.probes, { credentialReads: 1, clientCreations: 0 },
      'positive tripwire proves an admitted callback actually attempts credential loading');
  });
  await test('Invalid schemas, missing CSRF/targets and unsupported camera state fail closed; ambiguous effects never retry', async () => {
    for (const input of [{ operation: 'POST', targetId }, { operation: 'wifi-disable', targetId: '../' },
      { operation: 'wifi-enable', targetId, approved: true }, { operation: 'wifi-enable', targetId, path: '/api' }]) {
      assert.throws(() => validateChange('network', input), /invalid_change/);
    }
    assert.throws(() => validateChange('protect', { operation: 'ir-mode', targetId, value: 'never' }));
    for (const [domain, operation, value, options] of [
      ['network', 'client-block', undefined, { csrf: false }],
      ['network', 'client-block', undefined, { state: { mac: 'not-a-mac' } }],
      ['network', 'wifi-enable', undefined, { state: { _id: 'different' } }],
      ['protect', 'recording-mode', 'never', { state: { useGlobal: true } }],
      ['protect', 'ir-mode', 'off', { state: { featureFlags: { hasLedIr: false } } }],
      ['protect', 'ir-mode', 'off', { state: { isConnected: false } }],
    ]) {
      const f = controlsFixture(domain, operation, value, options);
      await assert.rejects(f.invoke());
      assert.equal(f.mutations().length, 0);
    }
    const ambiguous = controlsFixture('network', 'wifi-enable', undefined, { fail: true });
    await assert.rejects(ambiguous.invoke(), /mutation_outcome_unknown_do_not_retry/);
    assert.equal(ambiguous.mutations().length, 1);
    for (const options of [{ mismatch: true }, { readFail: true }]) {
      const f = controlsFixture('network', 'wifi-enable', undefined, options);
      const result = (await f.invoke()).structuredContent;
      assert.equal(result.status, 'accepted-unverified');
      assert.equal(result.retrySafe, false);
      assert.equal(f.mutations().length, 1);
    }
  });
  await test('Mutation guards recheck during transport and consumed native preparations cannot replay', async () => {
    for (const phase of ['onLogin', 'onInventory']) {
      let h;
      h = controlsFixture('network', 'wifi-enable', undefined, { [phase]: () => h.mode('read-only') });
      await assert.rejects(h.invoke());
      assert.equal(h.mutations().length, 0, `${phase} revocation prevents the mutation`);
    }
    const jwt = controlsFixture('network', 'wifi-enable', undefined, { csrf: 'jwt' });
    assert.equal((await jwt.invoke()).structuredContent.status, 'verified');
    assert.equal(jwt.mutations()[0].headers['x-csrf-token'], 'csrf-fixture');
    const f = controlsFixture('network', 'wifi-enable');
    const original = await f.tool.prepareBeforeToolCallParams(f.params,
      { toolCallId: 'call', hookContext: f.hookContext });
    const final = f.tool.finalizeBeforeToolCallParams(original, original);
    await f.tool.execute('call', final);
    await assert.rejects(f.tool.execute('call', final));
    assert.throws(() => f.tool.finalizeBeforeToolCallParams(original, original));
    assert.equal(f.mutations().length, 1);
    let allowed = true;
    const g = controlsFixture('network', 'wifi-enable', undefined, { beforeMutation: () => { allowed = false; } });
    const result = await g.client.change(g.params, { assertAllowed() { if (!allowed) throw new Error('revoked'); } });
    assert.equal(result.status, 'accepted-unverified', 'revocation after send must not erase accepted/unknown outcome');
  });
  await test('Write cutover preserves MAIN inheritance, unrelated rights and frozen task caps without granting non-GRID execution', () => {
    const original = { agents: { list: [
      { id: 'main', tools: { alsoAllow: [...READ_TOOLS], deny: ['exec'] } },
      { id: 'grid', tools: { allow: [...READ_TOOLS], deny: [] } },
      { id: 'scout', tools: { allow: ['web_search'], deny: [...READ_TOOLS] } },
    ] }, taskCaps: { frozen: { allow: [...READ_TOOLS] } } };
    const options = { pluginPath: path.resolve('integrations', 'openclaw', 'snfx-unifi'),
      origin: 'https://console.invalid', enableWrites: true };
    const result = patchConfig(original, options);
    assert.deepEqual(result.agents.list[0].tools.alsoAllow, TOOLS);
    assert.deepEqual(result.agents.list[0].tools.deny, ['exec']);
    assert.deepEqual(result.agents.list[1].tools.allow, TOOLS);
    assert.deepEqual(result.agents.list[2].tools.allow, ['web_search']);
    assert.deepEqual(result.agents.list[2].tools.deny, TOOLS);
    assert.deepEqual(result.taskCaps, original.taskCaps);
    assert.deepEqual(patchConfig(result, options), result);
    assert.equal(result.plugins.entries['snfx-unifi'].config.enableWrites, true);
  });
  await test('Native entry registers authority checks without redundant reversible-action approval', async () => {
    const folder = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-unifi');
    const plugin = await loadNativeEntry();
    const hooks = [], tools = [];
    plugin.register({ pluginConfig: { enableWrites: true }, registerGatewayMethod() {},
      on(name, callback) { hooks.push({ name, callback }); },
      registerTool(tool, options) { tools.push({ tool, options }); } });
    assert.equal(hooks.length, 1);
    assert.equal(hooks[0].name, 'before_tool_call');
    assert.equal(tools.length, 5);
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'openclaw.plugin.json'), 'utf8'));
    assert.deepEqual(manifest.contracts.tools, [...TOOLS, 'unifi_camera_widget']);
    for (const { tool: descriptor, options } of tools) {
      assert.equal(descriptor.contextVersion, 2);
      assert.equal(options.optional, true);
      const tool = descriptor.create(baseContext);
      assert.deepEqual(options.names, [tool.name]);
      if (tool.name === 'unifi_camera_widget') {
        assert.deepEqual(tool.parameters.properties.operation.enum, ['status', 'view', 'privacy']);
        await assert.rejects(descriptor.create({ ...baseContext, assertInvocationCurrent: undefined })
          .execute('call', { operation: 'privacy', enabled: false }), /current-camera-invocation-required/);
        continue;
      }
      if (READ_TOOLS.includes(tool.name)) {
        assert.deepEqual(tool.parameters.properties.operation.enum, OPERATIONS[tool.name.includes('network') ? 'network' : 'protect']);
        assert.equal(hooks[0].callback({ toolName: tool.name, params: { operation: 'health' } }, baseContext), undefined);
        continue;
      }
      const params = { operation: tool.name.includes('network') ? 'wifi-disable' : 'ir-mode', targetId,
        ...(tool.name.includes('protect') ? { value: 'off' } : {}) };
      const event = { toolName: tool.name, params };
      const decision = hooks[0].callback(event, { ...baseContext, runId: 'run', toolCallId: 'call' });
      assert.equal(decision, undefined);
      await assert.rejects(tool.execute('call', params), /current native invocation/);
      assert.equal(hooks[0].callback(event, { ...baseContext, agentId: 'main' }).block, true);
    }
    assert.equal(hooks[0].callback({ toolName: READ_TOOLS[0], params: { operation: 'health' } }, baseContext), undefined);
  });
  const fixtureSource = `
    export const OPERATIONS = ${JSON.stringify(OPERATIONS)};
    export const probe = { credentials: 0, clients: 0, reads: [], beforeReturn: null };
    export function loadCredentials() { probe.credentials++; return {}; }
    export function createUnifiClient({ domain }) {
      probe.clients++;
      return { async read(operation, { signal }) {
        probe.reads.push({ domain, operation, signal });
        await probe.beforeReturn?.();
        return { source: 'unifi-direct', domain, operation, data: { status: 'ok' } };
      } };
    }`;
  const fixtureUrl = 'data:text/javascript;base64,' + Buffer.from(fixtureSource).toString('base64');
  const { probe } = await import(fixtureUrl);
  const readPlugin = await loadNativeEntry(fixtureUrl);
  function readFixture(config = {}) {
    probe.credentials = 0; probe.clients = 0; probe.reads = []; probe.beforeReturn = null;
    const tools = [], hooks = [];
    readPlugin.register({ pluginConfig: config, registerGatewayMethod() {},
      on(name, callback) { hooks.push({ name, callback }); },
      registerTool(tool, options) { tools.push({ descriptor: tool, options }); } });
    return { tools: tools.filter(({ options }) => READ_TOOLS.includes(options.names[0])), hooks };
  }
  const readContext = () => ({
    agentId: 'grid', sessionId: 'grid-session', sessionKey: 'agent:grid:read-test',
    assertInvocationCurrent() {},
  });
  const noReadIo = () => {
    assert.equal(probe.credentials, 0);
    assert.equal(probe.clients, 0);
    assert.deepEqual(probe.reads, []);
  };
  await test('Opt-in primary mode reads every native operation as main and rejects legacy/unknown owners', async () => {
    const { tools } = readFixture({ authorityMode: 'frost-primary' });
    for (const { descriptor } of tools) {
      const context = { ...readContext(), agentId: 'main', sessionKey: 'agent:main:test' };
      for (const operation of descriptor.create(context).parameters.properties.operation.enum) {
        const result = await descriptor.create(context).execute('read', { operation });
        assert.equal(result.structuredContent.operation, operation);
      }
    }
    assert.equal(probe.reads.length, Object.values(OPERATIONS).flat().length);
    for (const authorityMode of ['frost-primary', 'unrecognized']) {
      const fixture = readFixture({ authorityMode });
      for (const { descriptor } of fixture.tools) {
        for (const agentId of authorityMode === 'frost-primary' ? ['grid', 'scout', undefined] : ['grid', 'main']) {
          await assert.rejects(descriptor.create({ ...readContext(), agentId })
            .execute('read', { operation: 'health' }), /current native owning/);
          noReadIo();
        }
      }
    }
  });
  await test('Read factory metadata remains discoverable without authority and does not load credentials', async () => {
    const fixture = readFixture();
    assert.equal(fixture.tools.length, 2);
    for (const { descriptor, options } of fixture.tools) {
      for (const context of [{}, { agentId: 'main' }, readContext()]) {
        const tool = descriptor.create(context);
        assert.deepEqual(options.names, [tool.name]);
        assert.equal(descriptor.contextVersion, 2);
        assert.equal(options.optional, true);
        assert.deepEqual(tool.parameters.required, ['operation']);
        assert.equal(tool.parameters.additionalProperties, false);
      }
    }
    noReadIo();
  });
  await test('Read execution rejects wrong or missing trusted ownership and stale authority before client I/O', async () => {
    const { tools } = readFixture();
    for (const { descriptor } of tools) {
      for (const context of [
        {}, { ...readContext(), agentId: 'main' }, { ...readContext(), agentId: 'scout' },
        { ...readContext(), sessionId: '' }, { ...readContext(), sessionKey: ' ' },
        { ...readContext(), assertInvocationCurrent: undefined },
      ]) {
        await assert.rejects(descriptor.create(context).execute('read', { operation: 'health' }), /current native owning/);
        noReadIo();
      }
      const stale = descriptor.create({ ...readContext(), assertInvocationCurrent() { throw new Error('run closed'); } });
      await assert.rejects(stale.execute('read', { operation: 'health' }), /run closed/);
      noReadIo();
      const main = descriptor.create({ ...readContext(), agentId: 'main' });
      await assert.rejects(main.execute('read', { operation: 'health', agentId: 'grid' }), /Invalid UniFi read/);
      noReadIo();
      const abort = new AbortController(); abort.abort(new Error('read cancelled'));
      await assert.rejects(descriptor.create(readContext()).execute('read', { operation: 'health' }, abort.signal), /read cancelled/);
      noReadIo();
    }
  });
  await test('Trusted GRID root/child context fixtures preserve every operation without write authority or approvals', async () => {
    for (const child of [false, true]) {
      const fixture = readFixture({ enableWrites: false });
      for (const { descriptor, options } of fixture.tools) {
        const context = { ...readContext(), sessionKey: child ? 'agent:grid:subagent:child' : 'agent:grid:read-test',
          sessionId: child ? 'grid-child' : 'grid-root' };
        let checks = 0;
        context.assertInvocationCurrent = () => { checks++; };
        const tool = descriptor.create(context);
        for (const operation of tool.parameters.properties.operation.enum) {
          const signal = new AbortController().signal;
          const result = await tool.execute('read', { operation }, signal);
          assert.equal(result.structuredContent.operation, operation);
          assert.equal(result.structuredContent.domain, tool.name.includes('network') ? 'network' : 'protect');
          assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
          assert.equal(probe.reads.at(-1).signal, signal);
          assert.deepEqual(options.names, [tool.name]);
          assert.equal(fixture.hooks[0].callback({ toolName: tool.name, params: { operation } }, context), undefined);
        }
        assert.equal(checks, tool.parameters.properties.operation.enum.length * 2);
      }
      assert.equal(probe.clients, 2);
      assert.equal(probe.credentials, 2);
      assert.equal(probe.reads.length, Object.values(OPERATIONS).flat().length);
    }
  });
  await test('Read results do not escape after cancellation or current invocation authority is revoked', async () => {
    for (const mode of ['cancelled', 'revoked']) {
      const { tools } = readFixture();
      let current = true;
      const abort = new AbortController();
      const tool = tools[0].descriptor.create({ ...readContext(),
        assertInvocationCurrent() { if (!current) throw new Error('run closed'); } });
      probe.beforeReturn = () => {
        if (mode === 'cancelled') abort.abort(new Error('read cancelled'));
        else current = false;
      };
      await assert.rejects(tool.execute('read', { operation: 'health' }, abort.signal),
        mode === 'cancelled' ? /read cancelled/ : /run closed/);
      assert.equal(probe.reads.length, 1, 'a completed in-flight read is not misreported as zero I/O');
    }
  });
  console.log(`\nUniFi direct: passed ${passed}, failed 0`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
