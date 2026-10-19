'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { X509Certificate } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const { filterMcpCatalogue } = require('../lib/capabilityProfiles');
const { unifiRouteDecision, runUnifiTurn } = require('../lib/unifiOpenclaw');

async function main() {
  const { createUnifiClient, createJsonTransport, projectNetwork, projectProtect, createPinnedAgent, loadCredentials } =
    await import('../integrations/openclaw/snfx-unifi/client.mjs');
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
    assert.deepEqual(config.agents.list[2].tools.deny, ['unifi_network__read', 'unifi_protect__read']);
    assert.deepEqual(config.tools.deny, ['network__*', 'protect__*', 'network_read__*', 'protect_read__*']);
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
    const pluginOps = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-unifi', 'client.mjs'), 'utf8');
    for (const [domain, ops] of Object.entries(require('../lib/unifiOpenclaw').UNIFI_OPERATIONS)) {
      assert.ok(pluginOps.includes(`${domain}: Object.freeze([${ops.map(o => `'${o}'`).join(', ')}])`), domain);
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
      assert.throws(() => createPinnedAgent('bad'), /certificate_pin_required/);
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      fs.rmSync(key, { force: true });
      fs.rmSync(cert, { force: true });
      fs.rmdirSync(dir);
    }
  });
  console.log(`\nUniFi direct: passed ${passed}, failed 0`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
