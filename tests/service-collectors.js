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
            result: { tools: [{ name: 'get_connection_status', inputSchema: {} }] } })}\n\n`);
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
      assert(lines.some(value => /service=signal connected=unknown detail=probe_failed/.test(value)));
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
        }), malformed ? /catalogue/ : /cleanup/);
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
      }), /invalid evidence/);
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
