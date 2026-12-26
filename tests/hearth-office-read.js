'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

(async () => {
  const moduleUrl = pathToFileURL(path.join(
    __dirname, '..', 'integrations', 'openclaw', 'snfx-board-publisher',
    'hearth-office-read.mjs')).href;
  const { registerHearthOfficeRead } = await import(moduleUrl);
  const sensorId = process.env.HOUSEHOLD_TEST_TEMPERATURE_ENTITY || 'sensor.office_fixture_temperature';

  const baseConfig = () => ({
    plugins: { entries: { 'snfx-board-publisher': { enabled: true,
      config: { hearthAssist: true } } } },
    mcp: { servers: { homeassistant: {
      enabled: true,
      transport: 'streamable-http',
      url: 'https://ha.example.test/private',
      sslVerify: true,
      headers: { Authorization: 'Bearer SYNTHETIC_FIXTURE_ONLY' },
      toolFilter: { include: ['ha_get_state', 'ha_get_entity'] },
    } } },
  });

  let registered;
  const unconfigured = baseConfig();
  assert.equal(registerHearthOfficeRead({
    runtime: { config: { current: () => unconfigured } },
    registerTool(definition) { registered = definition; },
  }), null);
  assert.equal(registered, undefined);

  const config = baseConfig();
  config.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = [
    'light.office_fixture',
    'media_player.office_fixture_sonos',
    'climate.office_fixture',
    sensorId,
  ];
  registered = undefined;
  const calls = [];
  let mockIsError;
  let mockPayload = {
    data: { states: {
      'light.office_fixture': { state: 'off' },
      'media_player.office_fixture_sonos': { state: 'idle' },
      'climate.office_fixture': {
        state: 'auto',
        attributes: {
          current_temperature: 21.5,
          unit_of_measurement: '°C',
          battery_level: 99,
          friendly_name: 'PRIVATE_BEDROOM_NAME',
        },
      },
      [sensorId]: {
        state: '19.1',
        attributes: { device_class: 'temperature', unit_of_measurement: '°C', friendly_name: 'Office Fixture' },
      },
    } },
  };
  class Transport {
    constructor(url, options) {
      assert.equal(url.href, 'https://ha.example.test/private');
      assert.equal(options.requestInit.headers.Authorization, 'Bearer SYNTHETIC_FIXTURE_ONLY');
    }
  }
  class Client {
    async connect() {}
    async listTools() {
      return { tools: [{
        name: 'ha_get_state',
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            entity_id: { anyOf: [{ type: 'string' }, { type: 'array' }] },
            fields: { anyOf: [{ type: 'string' }, { type: 'array' }, { type: 'null' }], default: null },
            attribute_keys: { anyOf: [{ type: 'string' }, { type: 'array' }, { type: 'null' }], default: null },
          },
          required: ['entity_id'],
        },
      }] };
    }
    async callTool(params) {
      calls.push(params);
      return { content: [{ type: 'text', text: JSON.stringify(mockPayload) }], isError: mockIsError };
    }
    async close() {}
  }
  registerHearthOfficeRead({
    runtime: { config: { current: () => config } },
    registerTool(definition) { registered = definition; },
  }, {
    loadMcp: async () => ({ Client, StreamableHTTPClientTransport: Transport }),
  });
  const context = {
    agentId: 'hearth',
    sessionId: 'fixture-session',
    sessionKey: 'agent:hearth:fixture',
    assertInvocationCurrent() {},
  };
  assert.equal(registered.contextVersion, 2);
  const parentTool = registered.create({
    agentId: 'frost-mind',
    sessionId: 'parent-session',
    sessionKey: 'agent:frost-mind:parent',
    assertInvocationCurrent() {},
  });
  assert.equal(parentTool.name, 'hearth_office_read');
  assert.throws(() => parentTool.prepareBeforeToolCallParams(
    { entity_id: 'light.office_fixture' },
    { toolCallId: 'parent-call', hookContext: {
      agentId: 'frost-mind', sessionId: 'parent-session',
      sessionKey: 'agent:frost-mind:parent', runId: 'parent-run',
    } },
  ), /HEARTH authority/);

  const tool = registered.create(context);
  assert.equal(tool.name, 'hearth_office_read');
  assert.equal(tool.catalogMode, 'direct-only');
  const hook = { ...context, runId: 'fixture-run' };
  const outside = { entity_id: 'light.bedroom_fixture' };
  assert.throws(() => tool.prepareBeforeToolCallParams(outside, {
    toolCallId: 'fixture-call',
    hookContext: hook,
  }), /outside configured allowlist/);
  assert.throws(() => tool.prepareBeforeToolCallParams({ entity_id: 'sensor.other_temperature' }, {
    toolCallId: 'other-sensor-call', hookContext: hook,
  }), /outside configured allowlist/);

  const prepared = tool.prepareBeforeToolCallParams({ entity_id: [
    'light.office_fixture',
  ] }, { toolCallId: 'fixture-call', hookContext: hook });
  const finalized = tool.finalizeBeforeToolCallParams(prepared, prepared);
  const result = await tool.execute('fixture-call', finalized);
  const projected = JSON.parse(result.content[0].text);
  assert.deepEqual(projected.states, [{ entity_id: 'light.office_fixture', state: 'off' }]);
  assert.equal(projected.missing, 0);
  assert.deepEqual(calls[0], { name: 'ha_get_state', arguments: {
    entity_id: ['light.office_fixture'],
    fields: ['entity_id', 'state', 'attributes', 'last_changed', 'last_reported', 'last_updated'],
    attribute_keys: null,
  } });

  const partialPrepared = tool.prepareBeforeToolCallParams(
    { entity_id: ['light.office_fixture', 'climate.office_fixture'] },
    { toolCallId: 'partial-call', hookContext: hook },
  );
  const savedClimate = mockPayload.data.states['climate.office_fixture'];
  delete mockPayload.data.states['climate.office_fixture'];
  const partial = JSON.parse((await tool.execute('partial-call',
    tool.finalizeBeforeToolCallParams(partialPrepared, partialPrepared))).content[0].text);
  assert.deepEqual(partial, { states: [{ entity_id: 'light.office_fixture', state: 'off' }], missing: 1 });
  mockPayload.data.states['climate.office_fixture'] = savedClimate;

  for (const stage of ['source loading', 'connection', 'discovery', 'state read']) {
    let definition, release, entered, closeCalls = 0, reads = 0;
    const ready = new Promise(resolve => { entered = resolve; });
    const pause = () => { entered(); return new Promise(resolve => { release = resolve; }); };
    class StallingClient extends Client {
      async connect(...args) { return stage === 'connection' ? pause() : super.connect(...args); }
      async listTools(...args) { return stage === 'discovery' ? pause() : super.listTools(...args); }
      async callTool(...args) {
        reads++;
        return stage === 'state read' ? pause() : super.callTool(...args);
      }
      async close() { closeCalls++; }
    }
    registerHearthOfficeRead({
      runtime: { config: { current: () => config } },
      registerTool(value) { definition = value; },
    }, { loadMcp: async () => {
      if (stage === 'source loading') await pause();
      return { Client: StallingClient, StreamableHTTPClientTransport: Transport };
    } });
    const instance = definition.create(context);
    const preparedCall = instance.prepareBeforeToolCallParams({ entity_id: 'light.office_fixture' },
      { toolCallId: 'deadline-call', hookContext: hook });
    const abort = new AbortController();
    const pending = instance.execute('deadline-call',
      instance.finalizeBeforeToolCallParams(preparedCall, preparedCall), abort.signal);
    await ready;
    abort.abort();
    try {
      await assert.rejects(pending, new RegExp(`HEARTH office read ${stage} timed out or was cancelled`));
      assert.equal(reads, stage === 'state read' ? 1 : 0);
      assert.equal(closeCalls, stage === 'source loading' ? 0 : 1);
    } finally {
      release(stage === 'discovery' ? await new Client().listTools() : undefined);
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(reads, stage === 'state read' ? 1 : 0, 'Late completion cannot dispatch a new read');
  }

  {
    let definition;
    const timeouts = [];
    const originalTimeout = AbortSignal.timeout;
    AbortSignal.timeout = ms => {
      timeouts.push(ms);
      return originalTimeout(ms === 10000 ? 25 : ms);
    };
    const keepAlive = setTimeout(() => {}, 2000);
    try {
      registerHearthOfficeRead({
        runtime: { config: { current: () => config } },
        registerTool(value) { definition = value; },
      }, { loadMcp: () => new Promise(() => {}) });
      const instance = definition.create(context);
      const preparedCall = instance.prepareBeforeToolCallParams({ entity_id: 'light.office_fixture' },
        { toolCallId: 'budget-call', hookContext: hook });
      await assert.rejects(() => instance.execute('budget-call',
        instance.finalizeBeforeToolCallParams(preparedCall, preparedCall)), /source loading timed out/);
      assert.deepEqual(timeouts, [10000], 'The read owns a ten-second total source budget');
    } finally {
      clearTimeout(keepAlive);
      AbortSignal.timeout = originalTimeout;
    }
  }

  {
    let definition, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    class StallingCloseClient extends Client {
      async close() { entered(); return new Promise(() => {}); }
    }
    registerHearthOfficeRead({
      runtime: { config: { current: () => config } },
      registerTool(value) { definition = value; },
    }, { loadMcp: async () => ({ Client: StallingCloseClient, StreamableHTTPClientTransport: Transport }) });
    const instance = definition.create(context);
    const preparedCall = instance.prepareBeforeToolCallParams({ entity_id: 'light.office_fixture' },
      { toolCallId: 'cleanup-call', hookContext: hook });
    const pending = instance.execute('cleanup-call', instance.finalizeBeforeToolCallParams(preparedCall, preparedCall));
    await ready;
    const keepAlive = setTimeout(() => {}, 2000);
    try {
      await assert.rejects(pending, /HEARTH office read cleanup timed out or was cancelled/);
    } finally {
      clearTimeout(keepAlive);
    }
  }

  {
    let definition;
    class FailedCleanupClient extends Client {
      async listTools() { throw new Error('PRIVATE_SOURCE_FAILURE'); }
      async close() { throw new Error('PRIVATE_CLEANUP_FAILURE'); }
    }
    registerHearthOfficeRead({
      runtime: { config: { current: () => config } },
      registerTool(value) { definition = value; },
    }, { loadMcp: async () => ({ Client: FailedCleanupClient, StreamableHTTPClientTransport: Transport }) });
    const instance = definition.create(context);
    const preparedCall = instance.prepareBeforeToolCallParams({ entity_id: 'light.office_fixture' },
      { toolCallId: 'failed-cleanup-call', hookContext: hook });
    await assert.rejects(() => instance.execute('failed-cleanup-call',
      instance.finalizeBeforeToolCallParams(preparedCall, preparedCall)), error => {
      assert.match(error.message, /source call failed.*cleanup failed/);
      assert.doesNotMatch(error.message, /PRIVATE_/);
      assert.equal(error.errors.length, 2);
      return true;
    });
  }

  const climatePrepared = tool.prepareBeforeToolCallParams({ entity_id: 'climate.office_fixture' }, {
    toolCallId: 'fixture-call',
    hookContext: hook,
  });
  const climateResult = await tool.execute(
    'fixture-call',
    tool.finalizeBeforeToolCallParams(climatePrepared, climatePrepared),
  );
  const climateProjection = JSON.parse(climateResult.content[0].text);
  assert.deepEqual(climateProjection.states, [{
    entity_id: 'climate.office_fixture',
    state: 'auto',
    temperature: { value: 21.5, unit: '°C' },
  }]);
  assert.doesNotMatch(JSON.stringify(climateProjection), /battery_level|friendly_name|PRIVATE_BEDROOM_NAME/);

  const sensorPrepared = tool.prepareBeforeToolCallParams({ entity_id: sensorId }, {
    toolCallId: 'sensor-call', hookContext: hook,
  });
  const sensorResult = await tool.execute('sensor-call', tool.finalizeBeforeToolCallParams(sensorPrepared, sensorPrepared));
  assert.deepEqual(JSON.parse(sensorResult.content[0].text).states, [{
    entity_id: sensorId, state: '19.1', temperature: { value: 19.1, unit: '°C' },
  }]);
  assert.equal(calls.at(-1).name, 'ha_get_state');

  for (const bad of [
    { state: 'unavailable', attributes: { device_class: 'temperature', unit_of_measurement: '°C' } },
    { state: '19.1', attributes: { device_class: 'temperature' } },
    { state: '19.1', attributes: { device_class: 'humidity', unit_of_measurement: '°C' } },
  ]) {
    mockPayload.data.states[sensorId] = bad;
    const p = tool.prepareBeforeToolCallParams({ entity_id: sensorId }, {
      toolCallId: 'bad-sensor-call', hookContext: hook,
    });
    const result = await tool.execute('bad-sensor-call', tool.finalizeBeforeToolCallParams(p, p));
    const temperature = JSON.parse(result.content[0].text).states[0].temperature;
    assert.ok(!temperature || (temperature.value === null && temperature.unit === null));
  }

  const childContext = { ...context, sessionId: 'delegated-office-session',
    sessionKey: 'agent:hearth:subagent:office-fixture' };
  const childTool = registered.create(childContext);
  const childHook = { ...childContext, runId: 'delegated-office-run' };
  const childCallsStart = calls.length;
  for (const [index, entityId] of ['climate.office_fixture', 'light.office_fixture'].entries()) {
    const toolCallId = `delegated-office-${index}`;
    const childPrepared = childTool.prepareBeforeToolCallParams({ entity_id: entityId },
      { toolCallId, hookContext: childHook });
    const childFinalized = childTool.finalizeBeforeToolCallParams(childPrepared, childPrepared);
    const childResult = await childTool.execute(toolCallId, childFinalized);
    assert.equal(JSON.parse(childResult.content[0].text).states[0].entity_id, entityId);
    await assert.rejects(() => childTool.execute(toolCallId, childFinalized), /invocation missing/);
  }
  assert.deepEqual(calls.slice(childCallsStart).map(call => ({
    name: call.name, ids: call.arguments.entity_id,
  })), [
    { name: 'ha_get_state', ids: ['climate.office_fixture'] },
    { name: 'ha_get_state', ids: ['light.office_fixture'] },
  ], 'One delegated child can perform both bounded reads without a write or replay');

  for (const isError of [true, 'false', null]) {
    mockIsError = isError;
    const errorPrepared = tool.prepareBeforeToolCallParams({ entity_id: 'light.office_fixture' }, {
      toolCallId: 'error-call', hookContext: hook,
    });
    await assert.rejects(() => tool.execute('error-call',
      tool.finalizeBeforeToolCallParams(errorPrepared, errorPrepared)), /response unavailable/,
    'An MCP error or malformed error flag cannot become a successful state reading');
  }
  mockIsError = false;

  mockPayload = { data: { states: {
    'climate.office_fixture': { state: 'auto', attributes: { friendly_name: 'PRIVATE' } },
  } } };
  const missingPrepared = tool.prepareBeforeToolCallParams({ entity_id: 'climate.office_fixture' }, {
    toolCallId: 'fixture-call',
    hookContext: hook,
  });
  const missingResult = await tool.execute(
    'fixture-call',
    tool.finalizeBeforeToolCallParams(missingPrepared, missingPrepared),
  );
  assert.deepEqual(JSON.parse(missingResult.content[0].text).states, [{
    entity_id: 'climate.office_fixture',
    state: 'auto',
    temperature: { value: null, unit: null },
  }]);

  mockPayload = { data: { states: {
    'light.bedroom_fixture': { state: 'on', attributes: { battery_level: 1 } },
    'climate.office_fixture': {
      state: 'auto',
      attributes: { current_temperature: '21.5', unit_of_measurement: 'secret', battery_level: 99 },
    },
  } } };
  const malformedPrepared = tool.prepareBeforeToolCallParams({ entity_id: 'climate.office_fixture' }, {
    toolCallId: 'fixture-call',
    hookContext: hook,
  });
  const malformedResult = await tool.execute(
    'fixture-call',
    tool.finalizeBeforeToolCallParams(malformedPrepared, malformedPrepared),
  );
  const malformedProjection = JSON.parse(malformedResult.content[0].text);
  assert.deepEqual(malformedProjection.states, [{
    entity_id: 'climate.office_fixture',
    state: 'auto',
    temperature: { value: null, unit: null },
  }]);
  assert.doesNotMatch(JSON.stringify(malformedProjection), /bedroom_fixture|battery_level|secret/);

  const revocablePrepared = tool.prepareBeforeToolCallParams({ entity_id: 'light.office_fixture' }, {
    toolCallId: 'revocation-call',
    hookContext: { ...hook, runId: 'revocation-run' },
  });
  config.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = [];
  const callsBeforeRevocation = calls.length;
  await assert.rejects(() => tool.execute('revocation-call',
    tool.finalizeBeforeToolCallParams(revocablePrepared, revocablePrepared)),
  /allowlist unavailable/);
  assert.equal(calls.length, callsBeforeRevocation,
    'A prepared read cannot execute after its entity allowlist is revoked');
  config.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = [
    'light.office_fixture',
    'media_player.office_fixture_sonos',
    'climate.office_fixture',
  ];

  config.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = [];
  assert.throws(() => tool.prepareBeforeToolCallParams({ entity_id: 'light.office_fixture' }, {
    toolCallId: 'fixture-call',
    hookContext: hook,
  }), /allowlist unavailable/);

  const realConfig = baseConfig();
  realConfig.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = [
    'light.office_fixture',
  ];
  let realDefinition;
  registerHearthOfficeRead({
    runtime: { config: { current: () => realConfig } },
    registerTool(definition) { realDefinition = definition; },
  });
  const realContext = {
    agentId: 'hearth',
    sessionId: 'real-mcp-session',
    sessionKey: 'agent:hearth:real-mcp',
    assertInvocationCurrent() {},
  };
  const realRequests = [];
  let revokeAtToolsList = false;
  let toolCalls = 0;
  const realServer = http.createServer((req, res) => {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end();
      return;
    }
    realRequests.push(req.url);
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      let rpc;
      try {
        rpc = JSON.parse(body);
      } catch {
        res.statusCode = 400;
        res.end();
        return;
      }
      if (rpc.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }
      if (rpc.method === 'initialize') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          jsonrpc: '2.0', id: rpc.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'synthetic-ha-mcp', version: '1.0.0' },
          },
        }));
        return;
      }
      if (rpc.method === 'tools/list') {
        if (revokeAtToolsList) {
          realConfig.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = [];
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          jsonrpc: '2.0', id: rpc.id,
          result: { tools: [{
            name: 'ha_get_state',
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                entity_id: { anyOf: [{ type: 'string' }, { type: 'array' }] },
                fields: { anyOf: [{ type: 'string' }, { type: 'array' }, { type: 'null' }], default: null },
                attribute_keys: { anyOf: [{ type: 'string' }, { type: 'array' }, { type: 'null' }], default: null },
              },
              required: ['entity_id'],
            },
          }] },
        }));
        return;
      }
      if (rpc.method === 'tools/call') {
        toolCalls += 1;
        assert.equal(rpc.params.name, 'ha_get_state');
        assert.deepEqual(rpc.params.arguments.entity_id, ['light.office_fixture']);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          jsonrpc: '2.0', id: rpc.id,
          result: { content: [{ type: 'text', text: JSON.stringify({
            data: { states: { 'light.office_fixture': { state: 'off' } } },
          }) }] },
        }));
        return;
      }
      res.statusCode = 400;
      res.end();
    });
  });
  await new Promise(resolve => realServer.listen(0, '127.0.0.1', resolve));
  const address = realServer.address();
  realConfig.mcp.servers.homeassistant.url = `http://127.0.0.1:${address.port}/private/synthetic`;
  realConfig.mcp.servers.homeassistant.headers = { Authorization: 'Bearer SYNTHETIC_FIXTURE_ONLY' };
  try {
    const realToolInstance = realDefinition.create(realContext);
    const realHook = { ...realContext, runId: 'real-mcp-run' };
    const realPrepared = realToolInstance.prepareBeforeToolCallParams(
      { entity_id: 'light.office_fixture' },
      { toolCallId: 'real-mcp-call', hookContext: realHook },
    );
    const realResult = await realToolInstance.execute(
      'real-mcp-call',
      realToolInstance.finalizeBeforeToolCallParams(realPrepared, realPrepared),
    );
    assert.deepEqual(JSON.parse(realResult.content[0].text).states,
      [{ entity_id: 'light.office_fixture', state: 'off' }]);
    assert.equal(toolCalls, 1);
    assert.ok(realRequests.every(url => url === '/private/synthetic'),
      'Every real MCP request stays on the exact configured private endpoint path');

    realConfig.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = [
      'light.office_fixture',
    ];
    revokeAtToolsList = true;
    const revocationPrepared = realToolInstance.prepareBeforeToolCallParams(
      { entity_id: 'light.office_fixture' },
      { toolCallId: 'real-mcp-revoke-call', hookContext: realHook },
    );
    await assert.rejects(() => realToolInstance.execute(
      'real-mcp-revoke-call',
      realToolInstance.finalizeBeforeToolCallParams(revocationPrepared, revocationPrepared),
    ), /allowlist unavailable|outside configured allowlist/);
    assert.equal(toolCalls, 1,
      'An in-flight revocation during tools/list prevents the ha_get_state call');
  } finally {
    await new Promise(resolve => realServer.close(resolve));
  }

  console.log('HEARTH office read: exact entity opt-in, separate MCP route, read-only controls passed');
})().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
