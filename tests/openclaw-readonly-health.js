'use strict';

const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const { patchConfig, verifyFacadeSchemas, READ_TOOLS } = require('../integrations/openclaw/configure-readonly-health');

async function main() {
  const moduleUrl = pathToFileURL(path.join(__dirname, '..', 'integrations', 'openclaw', 'readonly-health-facade.mjs')).href;
  const { createFacade, projectHealth, verifyReadSchema, DOMAINS } = await import(moduleUrl);
  assert.throws(() => createFacade({ domain: '__proto__', invoke() {} }), /invalid_facade_configuration/);
  const schemaFor = operation => ({
    tools: [{ name: operation, annotations: { readOnlyHint: true, destructiveHint: false },
      schema: { input: { type: 'object', properties: {} } } }],
  });
  const values = {
    unifi_get_network_health: {
      success: true, site: 'PRIVATE_SITE',
      health_summary: [{ subsystem: 'wan', status: 'ok', num_gw: 1, num_user: null, private_ip: 'PRIVATE_IP' }],
    },
    unifi_get_system_info: { success: true, site: 'PRIVATE_SITE',
      system_info: { uptime: 100, num_devices: null, num_clients: 4, hostname: 'PRIVATE_HOST' } },
    protect_get_health: { success: true, data: {
      cpu: { average_load: 0.3, temperature_c: 45 },
      memory: { available_bytes: 1, free_bytes: 1, total_bytes: 2 },
      storage: { available_bytes: 1, size_bytes: 2, used_bytes: 1 },
      is_updating: false, private_camera: 'PRIVATE_CAMERA',
    } },
    protect_get_system_info: { success: true, data: {
      id: 'PRIVATE_ID', host: 'PRIVATE_HOST', mac: 'PRIVATE_MAC', is_updating: false,
      camera_count: 3, light_count: 0, sensor_count: 0, viewer_count: 0, chime_count: 0,
    } },
  };
  for (const domain of ['network', 'protect']) {
    const calls = [];
    const facade = createFacade({
      domain,
      async invoke(name, args) {
        calls.push({ name, args });
        return { structuredContent: name.endsWith('tool_index')
          ? schemaFor(args.name) : values[args.tool] };
      },
    });
    assert.deepStrictEqual(facade.listTools().map(tool => tool.name), ['read_health', 'read_system_health']);
    verifyFacadeSchemas({ tools: facade.listTools() });
    for (const tools of [
      [facade.listTools()[0], facade.listTools()[0]],
      [facade.listTools()[0], { ...facade.listTools()[1], inputSchema: { additionalProperties: false } }],
      [facade.listTools()[0], { ...facade.listTools()[1], inputSchema: {
        type: 'object', properties: {}, additionalProperties: false, anyOf: [{}],
      } }],
    ]) assert.throws(() => verifyFacadeSchemas({ tools }), /schema verification failed/);
    for (const tool of facade.listTools()) {
      assert.strictEqual(tool.annotations.readOnlyHint, true);
      assert.strictEqual(tool.inputSchema.additionalProperties, false);
      assert.deepStrictEqual(tool.inputSchema.properties, {});
      const output = await facade.callTool(tool.name, {});
      assert.strictEqual(output.domain, domain);
      if (domain === 'network' && tool.name === 'read_health') {
        assert.strictEqual(output.subsystems[0].num_user, null, 'measured unavailable counts stay null, never fabricated zero');
      }
      assert.doesNotMatch(JSON.stringify(output), /PRIVATE_|hostname|mac|private_|"id"/);
      const last = calls.at(-1);
      assert.strictEqual(last.name, DOMAINS[domain].execute);
      assert.deepStrictEqual(last.args, { tool: DOMAINS[domain].tools[tool.name], arguments: {} });
    }
    const before = calls.length;
    for (const [name, args] of [
      ['execute', {}], ['batch', {}], ['load_tools', {}], ['read_health', { tool: 'restart' }],
      ['read_health', { confirm: true }], ['read_health', { arguments: {} }],
      ['read_health', { site: 'other' }], ['read_health', null], ['__proto__', {}],
    ]) {
      await assert.rejects(facade.callTool(name, args), /read_arguments_denied/);
    }
    assert.strictEqual(calls.length, before, 'mutation/unknown/schema requests never reach the upstream');
    for (const index of [
      { tools: [] },
      { tools: [{ ...schemaFor(DOMAINS[domain].tools.read_health).tools[0], annotations: { readOnlyHint: false } }] },
      { tools: [{ ...schemaFor(DOMAINS[domain].tools.read_health).tools[0],
        schema: { input: { type: 'object', properties: { confirm: { type: 'boolean' } } } } }] },
      { tools: schemaFor(DOMAINS[domain].tools.read_health).tools.concat(schemaFor(DOMAINS[domain].tools.read_health).tools) },
      { tools: [{ ...schemaFor(DOMAINS[domain].tools.read_health).tools[0],
        schema: { input: { type: 'object', properties: {}, allOf: [{}] } } }] },
    ]) {
      let executions = 0;
      const changed = createFacade({ domain, invoke: async name => {
        if (name === DOMAINS[domain].execute) executions++;
        return { structuredContent: index };
      } });
      await assert.rejects(changed.callTool('read_health'), /read_schema_changed/);
      assert.strictEqual(executions, 0, 'schema drift is detected before execution');
    }
  }
  assert.throws(() => verifyReadSchema(schemaFor('restart'), 'unifi_get_network_health'), /read_schema_changed/);
  assert.throws(() => projectHealth('network', 'read_health', {
    success: true, health_summary: [{ subsystem: 'wan', status: 'unexpected' }],
  }), /health_response_unrecognized/);
  for (const invalidCount of ['0', -1, 0.5, {}]) {
    assert.throws(() => projectHealth('network', 'read_health', {
      success: true, health_summary: [{ subsystem: 'wan', status: 'ok', num_user: invalidCount }],
    }), /health_response_unrecognized/);
  }
  assert.throws(() => projectHealth('network', 'read_health', {
    success: false, health_summary: values.unifi_get_network_health.health_summary,
  }), /upstream_read_failed/);
  assert.throws(() => projectHealth('protect', 'read_health', { success: true, data: {} }), /health_response_unrecognized/);
  assert.throws(() => projectHealth('protect', 'read_system_health', {
    ...values.protect_get_system_info, requires_confirmation: true,
  }), /upstream_read_failed/);

  const config = {
    mcp: { servers: {
      network: { enabled: true, transport: 'streamable-http', url: 'https://network.example.org/private' },
      protect: { enabled: true, transport: 'streamable-http', url: 'https://protect.example.org/private' },
    } },
    agents: { entries: [
      { id: 'grid', tools: { allow: ['postgres__list_schemas'], deny: ['homeassistant__*'] } },
      { id: 'sentinel', tools: { allow: ['homeassistant__ha_get_state'], deny: ['message'] } },
      { id: 'envoy', tools: { allow: ['web_search'] } },
    ] },
  };
  const options = { facade: path.resolve('readonly-health-facade.mjs'), sdkRoot: path.resolve('package.json') };
  const patched = patchConfig(config, options);
  assert.deepStrictEqual(patched.mcp.servers.network, config.mcp.servers.network);
  assert.deepStrictEqual(patched.mcp.servers.protect, config.mcp.servers.protect);
  assert.deepStrictEqual(patched.agents.entries[2], config.agents.entries[2]);
  assert.deepStrictEqual(patched.agents.entries[0].tools.deny, config.agents.entries[0].tools.deny);
  assert.deepStrictEqual(patched.agents.entries[0].tools.allow, ['postgres__list_schemas', ...READ_TOOLS]);
  assert.deepStrictEqual(patchConfig(patched, options), patched, 'migration is idempotent');
  const conflict = structuredClone(config);
  conflict.mcp.servers.network_read = { command: 'unverified' };
  assert.throws(() => patchConfig(conflict, options), /not the managed/);
  const unknownAuth = structuredClone(config);
  unknownAuth.mcp.servers.network.headers = { authorization: 'not-supported' };
  assert.throws(() => patchConfig(unknownAuth, options), /Verified existing network/);
  assert.strictEqual(config.mcp.servers.network_read, undefined, 'migration never mutates its input');

  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import {createFacade,startStdio} from ${JSON.stringify(moduleUrl)};
     let reads=0;
     startStdio(createFacade({domain:'network',invoke:async(name,args)=>{
       if(name.endsWith('tool_index')&&++reads>1){
         const error=new Error('PRIVATE_URL');error.code='PRIVATE_CODE';throw error;
       }
       return {structuredContent:name.endsWith('tool_index')?${JSON.stringify(schemaFor('unifi_get_network_health'))}
       :${JSON.stringify(values.unifi_get_network_health)}};
     }}));`], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timeout = setTimeout(() => child.kill(), 5000);
  const exited = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve(code));
  });
  const requests = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'read_health', arguments: {} } },
    { id: 4, method: 'tools/call', params: { name: 'execute', arguments: { tool: 'restart' } } },
    { id: 5, method: 'tools/call', params: { name: 'read_health', arguments: { confirm: true } } },
    { id: 6, method: 'tools/call', params: { name: 'read_health', arguments: {} } },
    { id: 7, method: 'tools/call', params: null },
    { id: 8, method: 'unknown/mutation' },
  ];
  child.stdin.end('not-json\nnull\n' + requests.map(request => JSON.stringify({ jsonrpc: '2.0', ...request })).join('\n') + '\n');
  assert.strictEqual(await exited, 0, stderr);
  clearTimeout(timeout);
  const responses = stdout.trim().split('\n').map(line => JSON.parse(line));
  const byId = new Map(responses.map(response => [response.id, response]));
  assert.strictEqual(byId.get(1).result.protocolVersion, '2025-03-26');
  assert.strictEqual(byId.get(2).result.tools.length, 2);
  assert.strictEqual(byId.get(3).result.structuredContent.subsystems[0].status, 'ok');
  assert.strictEqual(byId.get(4).result.isError, true);
  assert.strictEqual(byId.get(5).result.isError, true);
  assert.strictEqual(JSON.parse(byId.get(6).result.content[0].text).error, 'upstream_read_unavailable');
  assert.strictEqual(byId.get(7).result.isError, true);
  assert.strictEqual(byId.get(8).error.code, -32601);
  assert(responses.some(response => response.error && response.error.code === -32700));
  assert(responses.some(response => response.error && response.error.code === -32600));
  assert.doesNotMatch(stdout, /PRIVATE_/);
  console.log('Read-only health facades: exact reads, schema drift, mutation denial, aggregate privacy, additive migration and executable MCP framing passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
