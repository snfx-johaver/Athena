'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createSabCollector, createConnectionCollector, probeMcpGroup } = require('../lib/serviceCollectors');

const json = (value, options) => new Response(JSON.stringify(value), options);
const queue = { slots: [], status: 'Idle', noofslots: 0, kbpersec: '0', mbleft: '0', mb: '0', diskspace1: '10' };
const slot = { nzo_id: 'SABnzbd_nzo_fixture', status: 'Failed', completed: 1, time_added: 1,
  stage_log: [{ name: 'Repair', actions: ['checked', 'failed'] }], fail_message: 'repair failed' };
const service = { sabnzbdUrl: 'https://sab.example.invalid', sabnzbdApiKey: 'test-only-key' };
const statusTool = { name: 'get_connection_status', inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true, idempotentHint: true } };

function mcpFixture({ tools = [statusTool], status = 'Connected: Yes', respond = () => undefined } = {}) {
  const methods = [];
  return { methods, fetchImpl: async (_url, options) => {
    const input = options.method === 'DELETE' ? { method: 'DELETE' } : JSON.parse(options.body);
    methods.push(input.method);
    const custom = respond(input, options);
    if (custom !== undefined) return custom;
    if (input.method === 'DELETE') return new Response(null, { status: 204 });
    if (input.method === 'notifications/initialized') return new Response(null, { status: 202 });
    const result = input.method === 'initialize' ? { protocolVersion: '2024-11-05' }
      : input.method === 'tools/list' ? { tools }
        : { content: [{ type: 'text', text: status }] };
    return json({ jsonrpc: '2.0', id: input.id, result },
      { headers: { 'mcp-session-id': 'fixture-session' } });
  } };
}

const hubGroup = id => ({ id, sourceKind: 'hub', url: 'https://hub.example.invalid/mcp', bearerToken: 'fixture-token' });
const hubHealth = () => ({ status: 'ok', upstreams: [
  { name: 'ollama', cluster: 'models', state: 'ready', tools: 3, lastConnectedAt: '2020-01-01T00:00:00.000Z' },
  { name: 'postgres', cluster: 'data', state: 'ready', tools: 9, lastConnectedAt: '2020-01-01T00:00:00.000Z' },
  { name: 'signal', cluster: 'communications', state: 'ready', tools: 8, lastConnectedAt: '2020-01-01T00:00:00.000Z' },
  { name: 'whatsapp', cluster: 'communications', state: 'ready', tools: 34, lastConnectedAt: '2020-01-01T00:00:00.000Z' },
] });
const healthResponse = (health = hubHealth(), headers = {}) =>
  json(health, { headers: { Date: new Date().toUTCString(), ...headers } });
const hubStatusTool = { ...statusTool, name: 'whatsapp__get_connection_status' };

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-service-collectors-'));
  let passed = 0;
  async function test(name, action) {
    await action();
    passed++;
    console.log(`PASS ${name}`);
  }
  try {
    await test('uninstalled collectors have no bootstrap, network, output or state effects', async () => {
      let reads = 0, calls = 0;
      const stateFile = path.join(directory, 'uninstalled', 'seen.json');
      const collector = createSabCollector({
        stateFile, enabled: () => false, readConfig: () => { reads++; return {}; },
        fetchImpl: async () => { calls++; throw new Error('Unexpected request'); },
        emit: () => { throw new Error('Unexpected output'); },
      });
      collector.start();
      await collector.poll();
      await collector.stop();
      assert.equal(reads, 0);
      assert.equal(calls, 0);
      await assert.rejects(fs.stat(path.dirname(stateFile)), { code: 'ENOENT' });
    });
    await test('SAB history deduplication and repair/failure telemetry survive restarts', async () => {
      const lines = [];
      const stateFile = path.join(directory, 'sab', 'seen.json');
      const options = {
        stateFile, enabled: () => true, readConfig: () => ({ integrations: service }),
        emit: value => lines.push(value),
        fetchImpl: async url => new URL(url).searchParams.get('mode') === 'queue'
          ? json({ queue }) : json({ history: { slots: [slot] } }),
      };
      await createSabCollector(options).poll();
      await createSabCollector(options).poll();
      const history = lines.filter(value => value.includes(' SABHISTORY '));
      assert.equal(history.length, 1);
      assert.match(history[0], /repair_actions=2 par2=1 failed=1/);
      assert.match(history[0], /bytes=unknown downloaded=unknown/);
      assert.deepEqual(JSON.parse(await fs.readFile(stateFile, 'utf8')), [slot.nzo_id]);
      await fs.writeFile(stateFile, '{"invalid":true}');
      await assert.rejects(createSabCollector(options).poll(), /deduplication state/);
      assert.equal(lines.filter(value => value.includes(' SABHISTORY ')).length, 1);
    });
    await test('stateful MCP probes initialize, inspect real tools and always close their session', async () => {
      const methods = [];
      const result = await probeMcpGroup({
        id: 'whatsapp', url: 'https://proxy.example.invalid/mcp', multiplexed: true,
      }, { fetchImpl: async (_url, options) => {
        if (options.method === 'DELETE') {
          methods.push('DELETE');
          assert.equal(options.headers['Mcp-Session-Id'], 'fixture-session');
          return new Response(null, { status: 204 });
        }
        const input = JSON.parse(options.body);
        methods.push(input.method);
        if (input.method === 'initialize') {
          return json({ jsonrpc: '2.0', id: input.id, result: { protocolVersion: '2024-11-05' } },
            { headers: { 'mcp-session-id': 'fixture-session' } });
        }
        assert.equal(options.headers['Mcp-Session-Id'], 'fixture-session');
        if (input.method === 'notifications/initialized') return new Response(null, { status: 202 });
        if (input.method === 'tools/list') {
          return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: input.id,
            result: { tools: [statusTool] } })}\n\n`);
        }
        return json({ jsonrpc: '2.0', id: input.id,
          result: { content: [{ type: 'text', text: 'Connected: Yes\nChats: 3' }] } });
      } });
      assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'DELETE']);
      assert.deepEqual(result, { routes: 1, connection: { connected: 'yes', detail: 'linked' } });
      await assert.rejects(probeMcpGroup({
        id: 'whatsapp', url: 'https://upstream.example.invalid/mcp',
      }), /multiplexing proxy/);
    });
    await test('stateless MCP works, disabled Media is never probed, failures are unknown not zero', async () => {
      const lines = [], calls = [];
      const collector = createConnectionCollector({
        enabled: () => true, mediaEnabled: () => false,
        readConfig: () => ({ groups: [
          { id: 'postgres', url: 'https://db-proxy.example.invalid/mcp' },
          { id: 'media', url: 'https://media-proxy.example.invalid/mcp' },
          { id: 'whatsapp', url: 'https://wa-proxy.example.invalid/mcp', multiplexed: true },
        ], signal: { url: 'https://signal.example.invalid' } }),
        emit: value => lines.push(value), logError: () => {},
        fetchImpl: async (url, options) => {
          calls.push(url);
          assert.notEqual(options.method, 'DELETE');
          if (url.includes('signal.')) return json({ error: 'not account evidence' });
          if (url.includes('wa-proxy.')) throw new Error('Connection refused');
          const input = JSON.parse(options.body);
          return json({ jsonrpc: '2.0', id: input.id, result: input.method === 'initialize'
            ? { protocolVersion: '2024-11-05' } : { tools: [] } });
        },
      });
      await collector.poll();
      assert.equal(calls.some(url => url.includes('media-proxy')), false);
      assert(lines.some(value => /group=postgres routes=0 state=available/.test(value)));
      assert(lines.some(value => /group=whatsapp routes=unknown state=unknown/.test(value)));
      assert(lines.some(value => /service=signal connected=unknown detail=signal_accounts_invalid_evidence/.test(value)));
      assert.equal(lines.some(value => /group=whatsapp routes=0|service=whatsapp connected=no/.test(value)), false);
    });
    await test('MCP catalogue/cleanup failures cannot report successful tool evidence', async () => {
      for (const malformed of [true, false]) {
        const methods = [];
        await assert.rejects(probeMcpGroup({ id: 'postgres', url: 'https://proxy.example.invalid/mcp' }, {
          fetchImpl: async (_url, options) => {
            methods.push(options.method);
            if (options.method === 'DELETE') return new Response(null, { status: malformed ? 204 : 500 });
            const { method, id } = JSON.parse(options.body);
            if (method === 'initialize') return json({ jsonrpc: '2.0', id, result: {} },
              { headers: { 'mcp-session-id': 'session' } });
            if (method === 'notifications/initialized') return new Response(null, { status: 202 });
            return json({ jsonrpc: '2.0', id, result: malformed ? {} : { tools: [] } });
          },
        }), { code: malformed ? 'tools_list_invalid_catalogue' : 'cleanup_http_500' });
        assert.equal(methods.at(-1), 'DELETE');
      }
    });
    await test('disable aborts in-flight collection and emits no late error/history', async () => {
      let available = true, started;
      const began = new Promise(resolve => { started = resolve; });
      const lines = [];
      const collector = createSabCollector({
        stateFile: path.join(directory, 'cancelled', 'seen.json'),
        enabled: () => available, readConfig: () => ({ integrations: service }),
        emit: value => lines.push(value), logError: () => { throw new Error('Late error'); },
        fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
          started();
          options.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
        }),
      });
      collector.start();
      await began;
      available = false;
      await collector.stop();
      await collector.poll();
      assert.deepEqual(lines, []);
      await assert.rejects(fs.stat(path.join(directory, 'cancelled')), { code: 'ENOENT' });
    });
    await test('MCP response identity must match the current probe', async () => {
      await assert.rejects(probeMcpGroup({ id: 'media', url: 'https://proxy.example.invalid/mcp' }, {
        fetchImpl: async () => json({ jsonrpc: '2.0', id: 'unrelated', result: {} }),
      }), { code: 'initialize_invalid_evidence' });
    });
    await test('configured bearer authentication reaches every request and cleanup', async () => {
      const fixture = mcpFixture({ respond: (_input, options) => {
        assert.equal(options.headers.Authorization, 'Bearer fixture-token');
        assert.equal(options.redirect, 'error');
      } });
      await probeMcpGroup({ id: 'postgres', url: 'https://proxy.example.invalid/mcp',
        bearerToken: 'fixture-token' }, fixture);
      assert.deepEqual(fixture.methods, ['initialize', 'notifications/initialized', 'tools/list', 'DELETE']);
    });
    await test('all four groups retain bounded DNS reasons without exposing provider errors', async () => {
      for (const [error, expected] of [
        [Object.assign(new TypeError('private-url private-token private-account'),
          { cause: { code: 'ENOTFOUND' } }), 'dns_not_found'],
        [Object.assign(new TypeError('private-url'), { cause: { code: 'ECONNREFUSED' } }), 'connection_refused'],
        [new DOMException('private-token', 'TimeoutError'), 'timeout'],
        [Object.assign(new Error('private-account'), { code: 'private-token' }), 'transport_failed'],
      ]) {
        const lines = [], errors = [];
        await createConnectionCollector({ enabled: () => true,
          readConfig: () => ({ groups: ['ollama', 'postgres', 'signal', 'whatsapp'].map(id => ({
            id, url: 'https://proxy.example.invalid/mcp', multiplexed: true,
          })) }), emit: value => lines.push(value), logError: value => errors.push(value),
          fetchImpl: async () => { throw error; },
        }).poll();
        assert.equal(errors.length, 4);
        assert(errors.every(value => value.code === `initialize_${expected}`));
        assert.equal(lines.filter(value => value.includes(`detail=initialize_${expected}`)).length, 5);
        assert(!/private-url|private-token|private-account/.test(JSON.stringify({ lines, errors })));
      }
    });
    await test('HTTP, framing and RPC rejection identify the failing phase', async () => {
      for (const [method, response, code] of [
        ['initialize', () => new Response('private-token', { status: 401 }), 'initialize_http_401'],
        ['notifications/initialized', () => new Response(null, { status: 403 }), 'initialized_http_403'],
        ['tools/list', () => new Response('private-account'), 'tools_list_bad_body'],
        ['tools/list', () => new Response('x'.repeat(1024 * 1024 + 1)), 'tools_list_too_large'],
        ['tools/list', input => json({ jsonrpc: '2.0', id: input.id,
          error: { code: -32601, message: 'private-token' } }), 'tools_list_rpc_error'],
      ]) {
        const fixture = mcpFixture({ respond: input => input.method === method ? response(input) : undefined });
        await assert.rejects(probeMcpGroup({ id: 'postgres', url: 'https://proxy.example.invalid/mcp' },
          fixture), { code });
        if (method !== 'initialize') assert.equal(fixture.methods.at(-1), 'DELETE');
      }
      const fixture = mcpFixture({ respond: input => input.method === 'tools/list'
        ? new Response(null, { status: 401 }) : input.method === 'DELETE'
          ? new Response(null, { status: 500 }) : undefined });
      await assert.rejects(probeMcpGroup({ id: 'postgres', url: 'https://proxy.example.invalid/mcp' },
        fixture), { code: 'tools_list_http_401', cleanupCode: 'cleanup_http_500' });
    });
    await test('WhatsApp status requires one exact read-only empty-input catalogue tool', async () => {
      for (const tools of [
        [], [statusTool, statusTool], [{ ...statusTool, name: 'whatsapp__get_connection_status' }],
        [{ ...statusTool, annotations: {} }],
        [{ ...statusTool, inputSchema: { type: 'object', properties: { account: { type: 'string' } } } }],
        [{ ...statusTool, inputSchema: { type: 'object', properties: {}, required: ['account'] } }],
        [{ ...statusTool, inputSchema: { type: 'object', properties: {}, allOf: [{}] } }],
      ]) {
        const fixture = mcpFixture({ tools });
        await assert.rejects(probeMcpGroup({ id: 'whatsapp', multiplexed: true,
          url: 'https://proxy.example.invalid/mcp' }, fixture),
        error => /connection_status_status_tool_(?:unavailable|schema)/.test(error.code));
        assert(!fixture.methods.includes('tools/call'));
        assert.equal(fixture.methods.at(-1), 'DELETE');
      }
      for (const [status, expected] of [
        ['Connected: Yes', 'yes'], ['Connected: No', 'no'],
        ['  \u2705 Connected: Yes\nChats: private-account', 'yes'],
        ['  \u274c Connected: No', 'no'],
        ['private-account', null], ['Connected: Yes\nConnected: No', null],
        ['Connected: Yes private-account', null], ['Connected: Yes\n  \u274c Connected: No', null],
      ]) {
        const fixture = mcpFixture({ status });
        const request = probeMcpGroup({ id: 'whatsapp', multiplexed: true,
          url: 'https://proxy.example.invalid/mcp' }, fixture);
        if (expected === null) {
          await assert.rejects(request, { code: 'connection_status_status_marker_missing' });
        } else {
          assert.equal((await request).connection.connected, expected);
        }
      }
    });
    await test('explicit authenticated hub observes per-upstream counts, not aggregate tools or establishment age', async () => {
      const lines = [], errors = [], requests = [];
      const mcp = mcpFixture({ tools: [hubStatusTool, { ...statusTool, name: 'signal__list_accounts' }],
        status: '\u2705 Connected: Yes\nChats: private-account',
        respond: (input, options) => {
          assert.equal(options.headers.Authorization, 'Bearer fixture-token');
          if (input.method === 'tools/call') {
            assert.equal(input.params.name, 'whatsapp__get_connection_status');
            assert.deepEqual(input.params.arguments, {});
          }
        } });
      await createConnectionCollector({ enabled: () => true,
        readConfig: () => ({ groups: ['ollama', 'postgres', 'signal', 'whatsapp'].map(hubGroup) }),
        emit: value => lines.push(value), logError: value => errors.push(value),
        fetchImpl: async (url, options) => {
          requests.push(url);
          assert.equal(options.redirect, 'error');
          if (!url.endsWith('/healthz')) return mcp.fetchImpl(url, options);
          assert.equal(options.cache, 'no-store');
          assert.equal(options.headers.Authorization, 'Bearer fixture-token');
          const health = hubHealth();
          health.toolsExposed = 66;
          health.upstreams.forEach(upstream => { upstream.url = 'private-url'; upstream.lastError = 'private-token'; });
          return healthResponse(health);
        },
      }).poll();
      assert.deepEqual(errors, []);
      for (const [id, count] of [['ollama', 3], ['postgres', 9], ['signal', 8], ['whatsapp', 34]]) {
        const row = lines.find(value => value.includes(`group=${id} `));
        assert.match(row, new RegExp(`routes=${count} state=available detail=hub_ready observed_at=`));
        assert.match(row, /connected_at=2020-01-01T00:00:00.000Z/);
      }
      assert.equal(requests.filter(url => url.endsWith('/healthz')).length, 4);
      assert.deepEqual(mcp.methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'DELETE']);
      assert(lines.some(row => row.includes('service=whatsapp connected=yes detail=linked')));
      assert(lines.some(row => row.includes('service=signal connected=unknown detail=account_not_observed')));
      assert(!/private-url|private-token|private-account|routes=66/.test(JSON.stringify({ lines, errors })));
    });
    await test('hub identity/count/state/connection evidence rejects missing, duplicate and malformed groups', async () => {
      for (const [mutate, code] of [
        [health => { health.upstreams = []; }, 'group_identity'],
        [health => { health.upstreams.push(health.upstreams[0]); }, 'group_identity'],
        [health => { health.upstreams[0].name = 'other'; }, 'group_identity'],
        [health => { health.upstreams[0].state = 'healthy'; }, 'upstream_state'],
        ...[null, '3', -1, 1.5, 1001].map(value =>
          [health => { health.upstreams[0].tools = value; }, 'invalid_evidence']),
        ...[undefined, '', 'not-a-date', '2030-01-01T00:00:00.000Z', 123].map(value =>
          [health => { health.upstreams[0].lastConnectedAt = value; }, 'invalid_evidence']),
        [health => { health.status = 'healthy'; }, 'invalid_evidence'],
        [health => { health.status = 'down'; }, 'invalid_evidence'],
      ]) {
        const health = hubHealth();
        mutate(health);
        await assert.rejects(probeMcpGroup(hubGroup('ollama'), {
          fetchImpl: async () => healthResponse(health),
        }), { code: `hub_health_${code}` });
      }
      for (const state of ['failed', 'connecting']) {
        const health = hubHealth();
        health.status = 'degraded';
        const upstream = health.upstreams.at(-1);
        upstream.state = state;
        delete upstream.lastConnectedAt;
        let calls = 0;
        const result = await probeMcpGroup(hubGroup('whatsapp'), {
          fetchImpl: async url => { calls++; assert(url.endsWith('/healthz')); return healthResponse(health); },
        });
        assert.equal(calls, 1);
        assert.equal(result.routes, 'unknown');
        assert.equal(result.state, state === 'failed' ? 'unavailable' : 'unknown');
        assert.equal(result.connection, undefined);
      }
    });
    await test('hub observation rejects stale/replayed HTTP dates, future evidence, cached age and invalid bodies', async () => {
      for (const headers of [
        { Date: '' }, { Date: 'bad' }, { Date: new Date(Date.now() - 60000).toUTCString() },
        { Date: new Date(Date.now() + 60000).toUTCString() }, { Age: '1' }, { Age: 'bad' },
      ]) {
        await assert.rejects(probeMcpGroup(hubGroup('ollama'), {
          fetchImpl: async () => healthResponse(hubHealth(), headers),
        }), { code: 'hub_health_stale_evidence' });
      }
      // Equal Date seconds on separate fresh responses are valid; no invented changing revision control.
      const headers = { Date: new Date().toUTCString() };
      for (let count = 0; count < 2; count++) {
        assert.equal((await probeMcpGroup(hubGroup('ollama'), {
          fetchImpl: async () => healthResponse(hubHealth(), headers),
        })).routes, 3);
      }
      for (const [response, code] of [
        [() => new Response('private-token', { status: 401 }), 'http_401'],
        [() => new Response('private-url', { status: 302, headers: { Location: 'https://other.example.invalid' } }), 'http_302'],
        [() => new Response('private-account'), 'bad_body'],
        [() => new Response('x'.repeat(1024 * 1024 + 1)), 'too_large'],
      ]) {
        await assert.rejects(probeMcpGroup(hubGroup('ollama'), { fetchImpl: async () => response() }),
          { code: `hub_health_${code}` });
      }
    });
    await test('hub namespaced WhatsApp gate cannot widen to bare, mutable, nonempty or ambiguous status tools', async () => {
      for (const tools of [
        [statusTool], [hubStatusTool, hubStatusTool],
        [{ ...hubStatusTool, annotations: { readOnlyHint: true, destructiveHint: true } }],
        [{ ...hubStatusTool, annotations: {} }],
        [{ ...hubStatusTool, inputSchema: { type: 'object', properties: {}, minProperties: 1 } }],
        [{ ...hubStatusTool, inputSchema: { type: 'object', properties: {}, required: ['account'] } }],
      ]) {
        const mcp = mcpFixture({ tools });
        await assert.rejects(probeMcpGroup(hubGroup('whatsapp'), {
          fetchImpl: async (url, options) => url.endsWith('/healthz') ? healthResponse() : mcp.fetchImpl(url, options),
        }), error => /^connection_status_status_tool_(unavailable|schema)$/.test(error.code));
        assert(!mcp.methods.includes('tools/call'));
        assert.equal(mcp.methods.at(-1), 'DELETE');
      }
      const mcp = mcpFixture({ tools: [hubStatusTool], status: 'Connected: Yes\n\u274c Connected: No' });
      await assert.rejects(probeMcpGroup(hubGroup('whatsapp'), {
        fetchImpl: async (url, options) => url.endsWith('/healthz') ? healthResponse() : mcp.fetchImpl(url, options),
      }), { code: 'connection_status_status_marker_missing' });
    });
    await test('hub request and stalled-body cancellation are bounded and emit no post-disable evidence', async () => {
      for (const stalledBody of [false, true]) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(new DOMException('fixture', 'TimeoutError')), 20);
        try {
          await assert.rejects(probeMcpGroup(hubGroup('ollama'), { signal: controller.signal,
            fetchImpl: async () => stalledBody
              ? new Response(new ReadableStream({ pull() { return new Promise(() => {}); } }))
              : new Promise(() => {}),
          }), { code: 'hub_health_timeout' });
        } finally { clearTimeout(timeout); }
      }
      let began;
      const started = new Promise(resolve => { began = resolve; });
      const lines = [], errors = [];
      const collector = createConnectionCollector({ enabled: () => true,
        readConfig: () => ({ groups: [hubGroup('ollama')] }), emit: value => lines.push(value),
        logError: value => errors.push(value), fetchImpl: () => { began(); return new Promise(() => {}); },
      });
      collector.start();
      await started;
      await collector.stop();
      assert.deepEqual(lines, []);
      assert.deepEqual(errors, []);
    });
    await test('hub selection retains the separately enabled Signal registration read without conflating readiness', async () => {
      for (const valid of [true, false]) {
        const lines = [], errors = [], requests = [];
        await createConnectionCollector({ enabled: () => true,
          readConfig: () => ({ groups: [hubGroup('signal')],
            signal: { url: 'https://signal.example.invalid', bearerToken: 'fixture-signal-token' } }),
          emit: value => lines.push(value), logError: value => errors.push(value),
          fetchImpl: async (url, options) => {
            requests.push(url);
            if (url.endsWith('/healthz')) return healthResponse();
            assert.equal(url, 'https://signal.example.invalid/v1/accounts');
            assert.equal(options.headers.Authorization, 'Bearer fixture-signal-token');
            return json(valid ? ['+15555550100'] : { error: 'private-account' });
          },
        }).poll();
        assert.equal(requests.length, 2);
        assert(lines.some(row => row.includes('group=signal routes=8 state=available')));
        const link = lines.filter(row => row.includes(' LINKSTAT '));
        assert.equal(link.length, 1);
        assert.match(link[0], valid ? /connected=yes detail=registered/
          : /connected=unknown detail=signal_accounts_invalid_evidence/);
        assert.equal(errors.length, valid ? 0 : 1);
        assert(!/15555550100|private-account|fixture-signal-token/.test(JSON.stringify({ lines, errors })));
      }
    });
    await test('hub default request and body deadlines fire within the configured ten-second budget', async () => {
      let watchdog;
      try {
        const deadlineFailure = new Promise((_resolve, reject) => {
          watchdog = setTimeout(() => reject(new Error('Hub internal ten-second deadline did not fire')), 12000);
        });
        const began = performance.now();
        await Promise.race([Promise.all([false, true].map(stalledBody =>
          assert.rejects(probeMcpGroup(hubGroup('ollama'), {
            fetchImpl: async () => stalledBody
              ? new Response(new ReadableStream({ pull() { return new Promise(() => {}); } }))
              : new Promise(() => {}),
          }), { code: 'hub_health_timeout' }))), deadlineFailure]);
        assert(performance.now() - began >= 9500, 'the default budget must not be an immediate failure');
      } finally { clearTimeout(watchdog); }
    });
    await test('hub mode preserves selected Media but never probes it while its module is disabled', async () => {
      const lines = [], requests = [];
      await createConnectionCollector({ enabled: () => true, mediaEnabled: () => false,
        readConfig: () => ({ groups: [hubGroup('media'), hubGroup('ollama')] }),
        emit: row => lines.push(row), logError: () => { throw new Error('Unexpected rejection'); },
        fetchImpl: async url => { requests.push(url); return healthResponse(); },
      }).poll();
      assert.equal(requests.length, 1);
      assert.equal(lines.length, 1);
      assert(lines[0].includes('group=ollama routes=3'));
    });
    await test('persisted disable suppresses a failed in-flight Core probe without a stop hook', async () => {
      let available = true, began, fail;
      const started = new Promise(resolve => { began = resolve; });
      const errors = [], lines = [];
      const collector = createConnectionCollector({
        enabled: () => available, mediaEnabled: () => false,
        readConfig: () => ({ groups: [{ id: 'postgres', url: 'https://proxy.example.invalid/mcp' }] }),
        emit: value => lines.push(value), logError: error => errors.push(error),
        fetchImpl: () => new Promise((_resolve, reject) => { fail = reject; began(); }),
      });
      collector.start();
      await started;
      available = false;
      fail(new Error('Probe failed after disable'));
      await new Promise(resolve => setImmediate(resolve));
      await collector.stop();
      assert.deepEqual(errors, []);
      assert.deepEqual(lines, []);
    });
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
  console.log(`${passed} collector groups passed`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
