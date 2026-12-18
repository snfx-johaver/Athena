'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const moduleUrl = pathToFileURL(path.join(
    __dirname, '..', 'integrations', 'openclaw', 'snfx-board-publisher',
    'hearth-office-read.mjs')).href;
  const { registerHearthOfficeRead } = await import(moduleUrl);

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
  ];
  registered = undefined;
  const calls = [];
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
          },
          required: ['entity_id'],
        },
      }] };
    }
    async callTool(params) {
      calls.push(params);
      return { content: [{ type: 'text', text: JSON.stringify(mockPayload) }] };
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
  const tool = registered.create(context);
  assert.equal(tool.name, 'hearth_office_read');
  assert.equal(tool.catalogMode, 'direct-only');
  const hook = { ...context, runId: 'fixture-run' };
  const outside = { entity_id: 'light.bedroom_fixture' };
  assert.throws(() => tool.prepareBeforeToolCallParams(outside, {
    toolCallId: 'fixture-call',
    hookContext: hook,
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

  config.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = [];
  assert.throws(() => tool.prepareBeforeToolCallParams({ entity_id: 'light.office_fixture' }, {
    toolCallId: 'fixture-call',
    hookContext: hook,
  }), /allowlist unavailable/);

  console.log('HEARTH office read: exact entity opt-in, separate MCP route, read-only controls passed');
})().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
