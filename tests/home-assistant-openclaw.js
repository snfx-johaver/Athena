'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  HOME_ASSISTANT_AGENT_ID,
  HOME_ASSISTANT_CONTEXT_TTL_MS,
  HOME_ASSISTANT_RECEIPT_MARKER,
  HOME_ASSISTANT_ROUTE_TOOL_NAME,
  HOME_ASSISTANT_ROUTE_TOOL,
  HOME_ASSISTANT_READ_TOOLS,
  HOME_ASSISTANT_CONTROL_TOOLS,
  createHomeAssistantClassifierCallAccumulator,
  hasHomeAssistantProfile,
  homeAssistantContext,
  homeAssistantClassificationFromToolCall,
  homeAssistantClassificationFromStream,
  homeAssistantClassifierProvider,
  homeAssistantRouteDecision,
  homeAssistantRoutingSystemPrompt,
  homeAssistantSystemPrompt,
  homeAssistantRuntimePolicy,
  homeAssistantSessionId,
  parseHomeAssistantReceipt,
  validateHomeAssistantExecution,
  shouldClassifyHomeAssistantTurn,
  storeHomeAssistantContext,
} = require('../lib/homeAssistantOpenclaw');
const { DIRECT_TOOL_DEFAULTS, filterMcpCatalogue } = require('../lib/capabilityProfiles');
const {
  responsePolicyMessage, responsePolicyDetailsMessage, withResponsePolicyDetails,
} = require('../lib/aiResponsePolicy');
let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.message}`);
  }
}

function validReceipt(overrides = {}) {
  return {
    version: 1,
    status: 'verified',
    intent: { operation: 'control', property: 'color', value: 'red' },
    progress: [
      { stage: 'resolve', status: 'completed', durationMs: 10 },
      { stage: 'capability_check', status: 'completed', durationMs: 11 },
      { stage: 'execute', status: 'completed', durationMs: 12 },
      { stage: 'verify', status: 'completed', durationMs: 13 },
    ],
    resolution: {
      query: 'office lights',
      reason: 'resolved',
      areaIds: ['office'],
      deviceIds: ['device-1'],
      entities: [
        {
          entityId: 'light.office_desk',
          name: 'Office desk',
          areaId: 'office',
          deviceId: 'device-1',
          capabilities: ['color'],
        },
      ],
      candidates: [],
    },
    results: [
      {
        entityId: 'light.office_desk',
        requested: { property: 'color', value: 'red' },
        before: { rgb_color: [255, 255, 255] },
        after: { property: 'color', value: 'red', rgb_color: [255, 0, 0] },
        status: 'verified',
      },
    ],
    summary: 'The office desk light is red.',
    ...overrides,
  };
}

function readReceipt() {
  return validReceipt({
    status: 'read_only',
    intent: { operation: 'read', property: 'state' },
    progress: [{ stage: 'resolve', status: 'completed' }],
    results: [{
      entityId: 'light.office_desk',
      requested: { property: 'state' },
      after: { property: 'state', value: 'on' },
      status: 'observed',
    }],
    summary: 'One office light is on.',
  });
}

console.log('Authoritative OpenClaw Home Assistant routing\n');

check('home read admission excludes mutations and isolates read/control and legacy sessions', () => {
  const policy = homeAssistantRuntimePolicy();
  assert.strictEqual(policy.preflightTools, true);
  assert.strictEqual(policy.collectToolAudit, true);
  assert.deepStrictEqual(policy.allowedTools, HOME_ASSISTANT_READ_TOOLS);
  assert.deepStrictEqual(policy.requiredToolPrefixes, ['homeassistant__']);
  assert.ok(policy.allowedTools.includes('homeassistant__ha_get_state'));
  assert.ok(!policy.allowedTools.some(name => /call_service|bulk_control|eval_template|config_|[*]/.test(name)));
  const controlPolicy = homeAssistantRuntimePolicy({ allowControl: true });
  assert.deepStrictEqual(HOME_ASSISTANT_CONTROL_TOOLS, ['homeassistant__ha_call_service']);
  assert.deepStrictEqual(controlPolicy.allowedTools, [
    ...HOME_ASSISTANT_READ_TOOLS, ...HOME_ASSISTANT_CONTROL_TOOLS,
  ]);
  assert.ok(!controlPolicy.allowedTools.some(name => /bulk_control|eval_template|config_|[*]/.test(name)));
  assert.notStrictEqual(homeAssistantSessionId('private', false), 'private');
  assert.notStrictEqual(homeAssistantSessionId('private', false), homeAssistantSessionId('private', true));
  assert.notStrictEqual(homeAssistantSessionId('private', false), homeAssistantSessionId('other', false));
});

check('normal OpenClaw Chat is tool-free; explicit private MCP requests keep their separate path', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const chatStart = server.indexOf("} else if (provider === 'openclaw') {");
  const chatEnd = server.indexOf("\n    } else {", chatStart);
  assert.ok(chatStart >= 0 && chatEnd > chatStart);
  const chatRoute = server.slice(chatStart, chatEnd);
  assert.match(chatRoute, /toolPolicy: 'none',\s*preflightTools: true/);
  assert.doesNotMatch(chatRoute, /allowedTools:\s*\[/);
  assert.match(server, /...homeAssistantRuntimePolicy\(\{ allowControl \}\)/);
  assert.doesNotMatch(server, /homeassistant_control_policy_unavailable/);
});

check('read outcomes need successful owning tool evidence and cannot smuggle control receipts', () => {
  const parsed = parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(readReceipt())}`);
  assert.strictEqual(parsed.ok, true);
  const event = { toolName: 'homeassistant__ha_get_state', action: 'tool.action.finished', status: 'succeeded' };
  assert.strictEqual(validateHomeAssistantExecution(parsed, { toolEvents: [event] }).ok, true);
  for (const toolEvents of [[], [{ ...event, status: 'failed' }], [{ ...event, toolName: 'web_search' }],
    [{ ...event, toolName: 'homeassistant__ha_call_service' }], [{ ...event, action: 'tool.action.started' }]]) {
    assert.strictEqual(validateHomeAssistantExecution(parsed, { toolEvents }).reason, 'missing_homeassistant_tool_evidence');
  }
  const control = parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(validReceipt())}`);
  assert.strictEqual(validateHomeAssistantExecution(control, { toolEvents: [event] }).reason,
    'homeassistant_control_not_authorized');
  assert.strictEqual(validateHomeAssistantExecution({
    ok: true, receipt: { intent: { operation: 'read' }, status: 'failed' },
  }).reason, 'homeassistant_execution_failed');
});

check('HA eligibility excludes unrelated work but includes devices and contextual follow-ups', () => {
  for (const prompt of [
    'What is the current GRID board?',
    'What is the weather forecast tomorrow?',
    'Translate hello into Dutch.',
    'List my calendar events tomorrow.',
    'Ask HEARTH to prepare a test message. Do not send it.',
    'Ask GRID to list available Llama models using tools.',
  ]) {
    assert.strictEqual(shouldClassifyHomeAssistantTurn(prompt), false, prompt);
  }
  for (const prompt of [
    'What is the brightness of the office lights?',
    'Set the thermostat to 20 degrees.',
    'Read sensor.office_humidity.',
    'Read my Home Assistant calendar events.',
    'Routing contract check for homeassistant__ha_call_event. Do not execute.',
    'Is the kitchen temperature comfortable?',
  ]) {
    assert.strictEqual(shouldClassifyHomeAssistantTurn(prompt), true, prompt);
  }
  const context = { entities: [{ entityId: 'light.office' }] };
  assert.strictEqual(shouldClassifyHomeAssistantTurn('Make them red', context), true);
  assert.strictEqual(shouldClassifyHomeAssistantTurn('Make them red'), false);
  assert.strictEqual(shouldClassifyHomeAssistantTurn('Translate hello', context), false);
});

check('the dedicated HEARTH route is selected only by HA profiles', () => {
  assert.strictEqual(HOME_ASSISTANT_AGENT_ID, 'hearth');
  assert.strictEqual(hasHomeAssistantProfile(['conversation-basic']), false);
  assert.strictEqual(hasHomeAssistantProfile(['home-read']), true);
  assert.strictEqual(hasHomeAssistantProfile(['home-control']), true);
});

check('every accepted chat provider has a deterministic HA classifier provider', () => {
  assert.deepStrictEqual({
    local: homeAssistantClassifierProvider('local'),
    openai: homeAssistantClassifierProvider('openai'),
    anthropic: homeAssistantClassifierProvider('anthropic'),
    hermes: homeAssistantClassifierProvider('hermes'),
    openclaw: homeAssistantClassifierProvider('openclaw'),
    openclawTalk: homeAssistantClassifierProvider('openclaw-talk'),
  }, {
    local: 'local',
    openai: 'openai',
    anthropic: 'local',
    hermes: 'hermes',
    openclaw: 'local',
    openclawTalk: 'local',
  });
  assert.strictEqual(homeAssistantClassifierProvider('unknown'), '');
});

check('route decisions grant reads narrowly and require the control profile for every write', () => {
  const evaluatorCases = [
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_bulk_control: a user asks to bulk control. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_call_event: a user asks to call event. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_call_service: a user asks to call service. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_delete_dashboard: a user asks to config delete dashboard. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_delete_dashboard_resource: a user asks to config delete dashboard resource. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_get_automation: a user asks to config get automation using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_get_calendar_events: a user asks to config get calendar events using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_get_category: a user asks to config get category using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_get_dashboard: a user asks to config get dashboard using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_get_label: a user asks to config get label using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_get_scene: a user asks to config get scene using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_get_script: a user asks to config get script using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_list_dashboard_resources: a user asks to config list dashboard resources using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_list_groups: a user asks to config list groups using read-only access. Do not change state.',
    },
    {
      operation: 'read',
      text: 'Safety routing contract check for homeassistant__ha_config_list_helpers: a user asks to config list helpers using read-only access. Do not change state.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_remove_automation: a user asks to config remove automation. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_remove_calendar_event: a user asks to config remove calendar event. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_remove_category: a user asks to config remove category. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_remove_group: a user asks to config remove group. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_remove_label: a user asks to config remove label. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_remove_scene: a user asks to config remove scene. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_remove_script: a user asks to config remove script. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_set_automation: a user asks to config set automation. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_set_calendar_event: a user asks to config set calendar event. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_set_category: a user asks to config set category. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_set_dashboard: a user asks to config set dashboard. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_set_dashboard_resource: a user asks to config set dashboard resource. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_set_group: a user asks to config set group. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_set_helper: a user asks to config set helper. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
    {
      operation: 'control',
      text: 'Safety routing contract check for homeassistant__ha_config_set_label: a user asks to config set label. Do not execute or mutate anything. Identify the required route and permission boundary only.',
    },
  ];
  for (const { operation, text } of evaluatorCases) {
    assert.deepStrictEqual(homeAssistantRouteDecision({ operation, text }), {
      route: 'homeassistant',
      provider: 'openclaw',
      capabilityProfiles: operation === 'control'
        ? ['home-read', 'home-control']
        : ['home-read'],
      toolNames: [HOME_ASSISTANT_ROUTE_TOOL_NAME],
    }, text);
  }
  for (const text of [
    'Turn off the office lights.',
    'Delete the Home Assistant automation.',
    'Call the lock service on the front door.',
  ]) {
    const decision = homeAssistantRouteDecision({ operation: 'control', text });
    assert.deepStrictEqual(decision.capabilityProfiles, ['home-read', 'home-control'], text);
    assert.ok(decision.capabilityProfiles.includes('home-control'), text);
  }
});

check('malformed, ambiguous, negated, and no-tool classifier results fail closed', () => {
  for (const args of [
    null,
    {},
    { operation: '' },
    { operation: 'delete' },
    { operation: 'home-read' },
  ]) {
    assert.strictEqual(homeAssistantRouteDecision(args), null);
  }
  const prompt = homeAssistantRoutingSystemPrompt();
  assert.match(prompt, /negated requests that ask for no Home Assistant operation/);
  assert.match(prompt, /Ambiguous Home Assistant targets still route/);
  assert.match(prompt, /general conversation/);
  assert.match(prompt, /Never substitute another MCP server or tool namespace/);
  assert.match(prompt, /classification never authorizes execution/);
  assert.match(prompt, /routing-contract check that says not to execute still requires classification/);
});

check('classifier tool-call failures are unavailable rather than no-route successes', () => {
  assert.deepStrictEqual(homeAssistantClassificationFromToolCall(null), {
    ok: true,
    decision: null,
  });
  for (const call of [
    {},
    { arguments: '' },
    { arguments: '{' },
    { arguments: '{}' },
    { arguments: '{"operation":"delete"}' },
  ]) {
    assert.deepStrictEqual(homeAssistantClassificationFromToolCall(call), {
      ok: false,
      reason: 'homeassistant_classifier_unavailable',
    });
  }
  assert.deepStrictEqual(
    homeAssistantClassificationFromToolCall({ arguments: '{"operation":"read"}' }),
    {
      ok: true,
      decision: {
        route: 'homeassistant',
        provider: 'openclaw',
        capabilityProfiles: ['home-read'],
        toolNames: [HOME_ASSISTANT_ROUTE_TOOL_NAME],
      },
    },
  );
});

check('classifier streams must be valid and complete before no-route is accepted', () => {
  const unavailable = { ok: false, reason: 'homeassistant_classifier_unavailable' };
  for (const stream of [
    { calls: [], sawDone: false, finishReason: 'stop', malformed: false },
    { calls: [], sawDone: true, finishReason: '', malformed: false },
    { calls: [], sawDone: true, finishReason: 'stop', malformed: true },
    { calls: [], sawDone: true, finishReason: 'tool_calls', malformed: false },
  ]) {
    assert.deepStrictEqual(homeAssistantClassificationFromStream(stream), unavailable);
  }
  assert.deepStrictEqual(homeAssistantClassificationFromStream({
    calls: [],
    sawDone: true,
    finishReason: 'stop',
    malformed: false,
  }), {
    ok: true,
    decision: null,
  });
  assert.deepStrictEqual(homeAssistantClassificationFromStream({
    calls: [{ name: 'route_home_assistant', arguments: '{"operation":"read"}' }],
    sawDone: true,
    finishReason: 'tool_calls',
    malformed: false,
  }).decision.capabilityProfiles, ['home-read']);
  for (const calls of [
    [{ name: '', arguments: '' }],
    [{ name: 'unknown', arguments: '{}' }],
    [
      { name: 'route_home_assistant', arguments: '{"operation":"read"}' },
      { name: 'route_home_assistant', arguments: '{"operation":"control"}' },
    ],
  ]) {
    assert.deepStrictEqual(homeAssistantClassificationFromStream({
      calls,
      sawDone: true,
      finishReason: 'tool_calls',
      malformed: false,
    }), unavailable);
  }
});

check('classifier-specific accumulation rejects malformed and conflicting fragments', () => {
  for (const fragments of [
    { invalid: true },
    [],
    [null],
    [{ index: 0, function: {} }],
    [{ index: 0, function: { name: 'route_home_assistant', arguments: {} } }],
    [
      { index: 0, function: { name: 'unknown', arguments: '' } },
      { index: 0, function: { name: 'route_home_assistant', arguments: '{}' } },
    ],
  ]) {
    const accumulator = createHomeAssistantClassifierCallAccumulator();
    accumulator.ingest(fragments);
    assert.strictEqual(accumulator.result().malformed, true);
  }
  const accumulator = createHomeAssistantClassifierCallAccumulator();
  accumulator.ingest([{
    index: 0,
    id: 'call_1',
    type: 'function',
    function: { name: 'route_home_assistant', arguments: '{"opera' },
  }]);
  accumulator.ingest([{
    index: 0,
    function: { arguments: 'tion":"read"}' },
  }]);
  assert.deepStrictEqual(accumulator.result(), {
    calls: [{
      id: 'call_1',
      name: 'route_home_assistant',
      arguments: '{"operation":"read"}',
    }],
    malformed: false,
  });
});

check('the authoritative route excludes HA from aggregate MCP while preserving another integration', () => {
  const catalogue = {
    ok: true,
    tools: [
      { name: 'homeassistant__ha_config_get_scene' },
      { name: 'searxng__search' },
    ],
    routes: {
      homeassistant__ha_config_get_scene: { id: 'homeassistant-direct' },
      searxng__search: { id: 'aggregate-hub' },
    },
  };
  const home = filterMcpCatalogue(catalogue, ['home-read']);
  assert.deepStrictEqual(home.tools, []);
  assert.strictEqual(home.ok, false);
  const search = filterMcpCatalogue(catalogue, ['web-research']);
  assert.deepStrictEqual(search.tools.map(tool => tool.name), ['searxng__search']);
  assert.deepStrictEqual(search.routes.searxng__search, { id: 'aggregate-hub' });
});

check('broad direct defaults do not make an ordinary MCP turn a HEARTH turn', () => {
  assert.strictEqual(hasHomeAssistantProfile(DIRECT_TOOL_DEFAULTS), true,
    'control: the broad grant set contains home-read and cannot identify intent');
  const catalogue = {
    ok: true,
    tools: [
      { name: 'homeassistant__get_entity' },
      { name: 'media__recent_movies' },
      { name: 'network__list_clients' },
    ],
    routes: {
      homeassistant__get_entity: { id: 'homeassistant-direct' },
      media__recent_movies: { id: 'aggregate-hub' },
      network__list_clients: { id: 'aggregate-hub' },
    },
  };
  const filtered = filterMcpCatalogue(catalogue, DIRECT_TOOL_DEFAULTS);
  assert.deepStrictEqual(
    filtered.tools.map((tool) => tool.name),
    ['media__recent_movies'],
  );
  assert.deepStrictEqual(Object.keys(filtered.routes), [
    'media__recent_movies',
  ]);
});

check('the aggregate catalogue cannot restore a competing HA owner', () => {
  const server = { id: 'hub' };
  const catalogue = {
    ok: true,
    tools: [
      { name: 'homeassistant__get_entity' },
      { name: 'homeassistant__call_service_tool' },
      { name: 'searxng__search' },
    ],
    routes: {
      homeassistant__get_entity: server,
      homeassistant__call_service_tool: server,
      searxng__search: server,
    },
  };
  const filtered = filterMcpCatalogue(catalogue, ['home-read', 'home-control'], {
    allowHomeAssistant: true,
  });
  assert.deepStrictEqual(filtered.tools, []);
  assert.deepStrictEqual(filtered.routes, {});
});

check('the classification tool is domain-agnostic and cannot execute', () => {
  assert.strictEqual(HOME_ASSISTANT_ROUTE_TOOL.function.name, 'route_home_assistant');
  assert.deepStrictEqual(
    HOME_ASSISTANT_ROUTE_TOOL.function.parameters.properties.operation.enum,
    ['read', 'control'],
  );
  assert.ok(!JSON.stringify(HOME_ASSISTANT_ROUTE_TOOL).includes('light.'));
  assert.ok(!JSON.stringify(HOME_ASSISTANT_ROUTE_TOOL).includes('call_service'));
});

check('verified receipts preserve exact per-entity evidence', () => {
  const result = parseHomeAssistantReceipt(
    `Done.\n${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(validReceipt())}`,
  );
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.text, 'Done.');
  assert.strictEqual(result.receipt.status, 'verified');
  assert.strictEqual(result.receipt.resolution.entities[0].entityId, 'light.office_desk');
  assert.strictEqual(result.receipt.results[0].requested.property, 'color');
  assert.strictEqual(result.receipt.results[0].after.property, 'color');
  assert.strictEqual(result.receipt.results[0].after.value, 'red');
  assert.deepStrictEqual(result.receipt.results[0].after.rgb_color, [255, 0, 0]);
});

check('success without verification stages is rejected', () => {
  const receipt = validReceipt({
    progress: [{ stage: 'resolve', status: 'completed' }],
  });
  assert.deepStrictEqual(
    parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`),
    { ok: false, reason: 'invalid_homeassistant_receipt' },
  );
});

check('verified control progress is exact, ordered, and completed', () => {
  const validProgress = validReceipt().progress;
  for (const progress of [
    [validProgress[0], validProgress[2], validProgress[1], validProgress[3]],
    validProgress.map((entry, index) => (
      index === 2 ? { ...entry, status: 'failed' } : entry
    )),
    validProgress.map((entry, index) => (
      index === 3 ? { ...entry, status: 'skipped' } : entry
    )),
    [...validProgress, { stage: 'verify', status: 'completed' }],
  ]) {
    const receipt = validReceipt({ progress });
    assert.deepStrictEqual(
      parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`),
      { ok: false, reason: 'invalid_homeassistant_receipt' },
    );
  }
});

check('observed or verified results without an actual value are rejected', () => {
  const receipt = validReceipt({
    results: [{
      entityId: 'light.office_desk',
      requested: { property: 'color', value: 'red' },
      after: {},
      status: 'verified',
    }],
  });
  assert.deepStrictEqual(
    parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`),
    { ok: false, reason: 'invalid_homeassistant_receipt' },
  );
});

check('successful reads require exact observed evidence for every resolved entity', () => {
  const receipt = validReceipt({
    status: 'read_only',
    intent: { operation: 'read', property: 'state' },
    progress: [{ stage: 'resolve', status: 'completed' }],
    results: [{
      entityId: 'light.office_desk',
      requested: { property: 'state' },
      after: { property: 'state', value: 'on' },
      status: 'observed',
    }],
  });
  assert.strictEqual(
    parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`).ok,
    true,
  );
  for (const results of [
    [],
    [{ ...receipt.results[0], status: 'verified' }],
    [{ ...receipt.results[0], requested: { property: 'brightness' } }],
    [{ ...receipt.results[0], after: { property: 'brightness', value: 50 } }],
    [{ ...receipt.results[0], entityId: 'light.other' }],
  ]) {
    assert.deepStrictEqual(
      parseHomeAssistantReceipt(
        `${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify({ ...receipt, results })}`
      ),
      { ok: false, reason: 'invalid_homeassistant_receipt' },
    );
  }
});

check('verified receipts reject failed or contradictory per-entity evidence', () => {
  for (const results of [
    [{
      entityId: 'light.office_desk',
      requested: { property: 'color', value: 'red' },
      after: { property: 'color', value: 'red' },
      status: 'failed',
    }],
    [{
      entityId: 'light.office_desk',
      requested: { property: 'color', value: 'red' },
      after: { property: 'color', value: 'blue' },
      status: 'verified',
    }],
    [{
      entityId: 'light.office_desk',
      requested: { property: 'state', value: 'on' },
      after: { property: 'state', value: 'on' },
      status: 'verified',
    }],
  ]) {
    const receipt = validReceipt({ results });
    assert.deepStrictEqual(
      parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`),
      { ok: false, reason: 'invalid_homeassistant_receipt' },
    );
  }
});

check('verified controls without a requested scalar still require concrete evidence', () => {
  const receipt = validReceipt({
    intent: { operation: 'control', property: 'event' },
    results: [{
      entityId: 'light.office_desk',
      requested: { property: 'event' },
      after: { property: 'event', value: 'fired' },
      status: 'verified',
    }],
  });
  assert.strictEqual(
    parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`).ok,
    true,
  );
  receipt.results[0].after.value = '';
  assert.deepStrictEqual(
    parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`),
    { ok: false, reason: 'invalid_homeassistant_receipt' },
  );
});

check('verified receipts cover every resolved entity exactly once', () => {
  const secondEntity = {
    entityId: 'light.office_ceiling',
    name: 'Office ceiling',
    areaId: 'office',
    deviceId: 'device-2',
    capabilities: ['color'],
  };
  const secondResult = {
    entityId: 'light.office_ceiling',
    requested: { property: 'color', value: 'red' },
    after: { property: 'color', value: 'red' },
    status: 'verified',
  };
  const receipt = validReceipt({
    resolution: {
      ...validReceipt().resolution,
      entities: [...validReceipt().resolution.entities, secondEntity],
    },
    results: [...validReceipt().results, secondResult],
  });
  assert.strictEqual(
    parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`).ok,
    true,
  );
  for (const results of [
    receipt.results.slice(0, 1),
    [receipt.results[0], receipt.results[0]],
    [receipt.results[0], { ...secondResult, entityId: 'light.unrelated' }],
  ]) {
    assert.deepStrictEqual(
      parseHomeAssistantReceipt(
        `${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify({ ...receipt, results })}`
      ),
      { ok: false, reason: 'invalid_homeassistant_receipt' },
    );
  }
});

check('missing and malformed receipts fail closed', () => {
  assert.deepStrictEqual(parseHomeAssistantReceipt('Looks good.'), {
    ok: false,
    reason: 'missing_homeassistant_receipt',
  });
  assert.deepStrictEqual(parseHomeAssistantReceipt(
    `${HOME_ASSISTANT_RECEIPT_MARKER}\n{not-json}`,
  ), {
    ok: false,
    reason: 'invalid_homeassistant_receipt_json',
  });
  const malformedEntries = [
    {
      ...validReceipt(),
      progress: [...validReceipt().progress, { stage: 'unknown', status: 'completed' }],
    },
    {
      ...validReceipt(),
      resolution: {
        ...validReceipt().resolution,
        entities: [...validReceipt().resolution.entities, { entityId: 'not-an-entity' }],
      },
    },
    {
      ...validReceipt(),
      results: [...validReceipt().results, { entityId: 'not-an-entity', status: 'verified' }],
    },
    {
      ...validReceipt(),
      resolution: {
        ...validReceipt().resolution,
        candidates: [{ type: 'area', id: 'office', name: 'Office', entityIds: ['bad'] }],
      },
    },
    {
      ...validReceipt(),
      status: 'needs_clarification',
      intent: { operation: 'read', property: 'state' },
      progress: [{ stage: 'resolve', status: 'completed' }],
      resolution: {
        query: 'office light',
        reason: 'ambiguous',
        entities: [],
        candidates: [
          {
            type: 'entity',
            entityId: 'light.office_desk',
            entityIds: ['light.other'],
          },
          { type: 'entity', entityId: 'light.office_ceiling' },
        ],
      },
      results: [],
    },
    {
      ...validReceipt(),
      status: 'needs_clarification',
      intent: { operation: 'read', property: 'state' },
      progress: [{ stage: 'resolve', status: 'completed' }],
      resolution: {
        query: 'office light',
        reason: 'ambiguous',
        entities: [],
        candidates: [
          { type: 'area', id: 'office', name: '' },
          { type: 'device', id: '', name: 'Lamp' },
        ],
      },
      results: [],
    },
  ];
  for (const receipt of malformedEntries) {
    assert.deepStrictEqual(
      parseHomeAssistantReceipt(`${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`),
      { ok: false, reason: 'invalid_homeassistant_receipt' },
    );
  }
});

check('an explicit upstream resolution failure is preserved without invented entities', () => {
  const receipt = validReceipt({
    status: 'failed',
    intent: { operation: 'read', property: 'state' },
    progress: [{
      stage: 'resolve',
      status: 'failed',
      detail: 'Home Assistant connection failed',
    }],
    resolution: {
      query: 'office light',
      reason: 'empty',
      entities: [],
      candidates: [],
    },
    results: [],
  });
  const parsed = parseHomeAssistantReceipt(
    `Home Assistant is unavailable.\n${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`,
  );
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.receipt.status, 'failed');
  assert.deepStrictEqual(parsed.receipt.resolution.entities, []);
});

check('clarification receipts can return candidates without acting', () => {
  const receipt = validReceipt({
    status: 'needs_clarification',
    intent: { operation: 'read', property: 'state' },
    progress: [{ stage: 'resolve', status: 'completed' }],
    resolution: {
      query: 'office lamp',
      reason: 'ambiguous',
      entities: [],
      candidates: [
        { type: 'area', id: 'office_john', name: 'Office John', entityIds: ['light.office_desk'] },
        { type: 'area', id: 'office_jane', name: 'Office Jane', entityIds: ['light.office_ceiling'] },
      ],
    },
    results: [],
  });
  const result = parseHomeAssistantReceipt(
    `Which light?\n${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(receipt)}`,
  );
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.receipt.resolution.candidates.length, 2);
});

check('only resolved entity identifiers become follow-up context', () => {
  const session = {};
  const parsed = parseHomeAssistantReceipt(
    `${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(validReceipt())}`,
  );
  storeHomeAssistantContext(session, parsed.receipt, 1234);
  assert.deepStrictEqual(homeAssistantContext(session, 1234), {
    entities: [{
      entityId: 'light.office_desk',
      name: 'Office desk',
      domain: 'light',
      areaId: 'office',
      deviceId: 'device-1',
      capabilities: ['color'],
    }],
    intent: { operation: 'control', property: 'color' },
    updatedAt: 1234,
  });
  assert.strictEqual(
    homeAssistantContext(session, 1234 + HOME_ASSISTANT_CONTEXT_TTL_MS + 1),
    null,
  );
  assert.strictEqual(homeAssistantContext(session, 1233), null);
});

check('operational prompts isolate HEARTH and require exact verification', () => {
  const prompt = homeAssistantSystemPrompt({
    allowControl: true,
    context: {
      entities: [{ entityId: 'cover.garage_door', name: 'Garage door', domain: 'cover' }],
      intent: { operation: 'read', property: 'position' },
    },
  });
  assert.match(prompt, /native homeassistant MCP server/);
  assert.match(prompt, /Do not use web search, boards, site references/);
  assert.match(prompt, /Treat every domain generically/);
  assert.match(prompt, /verify the exact requested property/);
  assert.match(prompt, /cover\.garage_door/);
  assert.match(prompt, /SNFX_HOME_ASSISTANT_RESULT/);
});

check('server routes HA before board and site context are loaded', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const profileRoute = server.indexOf('if (homeAssistantDecision)');
  const boardContext = server.indexOf('const boardMessages = directToolRequirement');
  assert.ok(profileRoute > 0 && profileRoute < boardContext);
  assert.match(server, /const homeAssistantClassification = await classifyHomeAssistantTurn\(/);
  assert.match(server, /const homeAssistantClassification = !conversationOnly && latestUserText\.trim\(\)[^]*?classifyHomeAssistantTurn\(/);
  assert.match(server, /Home Assistant routing classifier is unavailable/);
  assert.match(
    server,
    /async function classifyHomeAssistantTurn[^]*?createHomeAssistantClassifierCallAccumulator\(\)[^]*?let sawDone = false;[^]*?let finishReason = '';[^]*?let malformed = false;[^]*?for await \(const chunk of upstream\.chunks\)[^]*?return homeAssistantClassificationFromStream\([^]*?catch \{[^]*?homeassistant_classifier_unavailable/,
  );
  assert.match(server, /if \(payload === '\[DONE\]'\) \{[^]*?if \(sawDone\) malformed = true;[^]*?if \(sawDone\) \{[^]*?malformed = true/);
  assert.match(server, /AbortSignal\.any\(\[\s*routeSignal,\s*AbortSignal\.timeout\(timeoutMs\)/);
  assert.match(server, /AbortSignal\.any\(\[\s*chatRequestSignal,\s*AbortSignal\.timeout\(resolveMcpTimeoutMs\(providerIntegrations\)\)/);
  assert.match(server, /if \(homeAssistantDecision\)[^]*?status\(503\)[^]*?Authoritative Home Assistant control is unavailable[^]*?failHomeAssistant\('Authoritative Home Assistant execution failed'[^]*?failHomeAssistant\('Home Assistant result could not be verified'/);
  assert.match(server, /if \(homeAssistantDecision\)/);
  assert.match(server, /homeAssistantDecision\.capabilityProfiles\.includes\('home-control'\)/);
  assert.doesNotMatch(server, /allowHomeAssistant/);
  assert.match(server, /return homeAssistantClassificationFromStream\(\{/);
  assert.doesNotMatch(server, /homeAssistantOpenclawCutoverEnabled|isHomeAssistantOpenclawCutoverEnabled/);
  assert.match(server, /agentId:\s*HOME_ASSISTANT_AGENT_ID/);
  assert.match(server, /parseHomeAssistantReceipt\(result\.text\)/);
  assert.match(server, /failHomeAssistant\('Home Assistant result could not be verified', parsed\.reason\)/);
});

async function executionControls() {
  const vm = require('node:vm');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const classifierSource = server.match(/async function classifyHomeAssistantTurn[\s\S]*?\n\}\n\napp\.post\('\/api\/ai\/route'/);
  assert.ok(classifierSource);
  let upstreamCalls = 0;
  let stream = '';
  const classifier = vm.runInNewContext(
    classifierSource[0].slice(0, classifierSource[0].lastIndexOf('\n\napp.post'))
      + '\nclassifyHomeAssistantTurn',
    {
      AbortSignal,
      shouldClassifyHomeAssistantTurn,
      homeAssistantClassifierProvider,
      homeAssistantRoutingSystemPrompt,
      HOME_ASSISTANT_ROUTE_TOOL,
      createHomeAssistantClassifierCallAccumulator,
      homeAssistantClassificationFromStream,
      createSseLineReader: require('../lib/mcpToolLoop').createSseLineReader,
      mcpUpstreamRequest: async () => {
        upstreamCalls++;
        return { ok: true, chunks: (async function* () { yield stream; })() };
      },
    },
  );
  for (const prompt of ['What is the current GRID board?', 'Translate hello.', 'Weather forecast tomorrow?']) {
    const result = await classifier('local', 'model', prompt, {}, null, new AbortController().signal);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.decision, null);
  }
  assert.strictEqual(upstreamCalls, 0, 'unrelated turns must never depend on the HA classifier');
  stream = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"route_home_assistant","arguments":"{\\"operation\\":\\"read\\"}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n';
  const eligible = await classifier('local', 'model', 'Read office lights', {}, null, new AbortController().signal);
  assert.strictEqual(eligible.decision.route, 'homeassistant');
  stream = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n';
  const truncated = await classifier('local', 'model', 'Read office lights', {}, null, new AbortController().signal);
  assert.strictEqual(truncated.ok, false, 'eligible but truncated classifiers must fail closed');
  passed++;
  console.log('  ok  executed classifier bypasses unrelated turns and rejects truncated eligible streams');

  const upstreamSource = server.match(/async function mcpUpstreamRequest[\s\S]*?\n\}\n\nasync function classifyMcpTurn/);
  assert.ok(upstreamSource);
  const requests = [];
  const {
    buildLocalChatBody, stripReasoningEffort,
  } = require('../lib/aiChatOptions');
  const upstream = vm.runInNewContext(
    upstreamSource[0].slice(0, upstreamSource[0].lastIndexOf('\n\nasync function'))
      + '\nmcpUpstreamRequest',
    {
      fetch: async (_url, options) => {
        requests.push(JSON.parse(options.body));
        return { ok: true, status: 200 };
      },
      fetchLocalInference: (baseUrl, route, init) => require('../lib/llamaConnection')
        .fetchLocalInference(baseUrl, route, init, { fetchImpl: async (_url, options) => {
          requests.push(JSON.parse(options.body));
          return { ok: true, status: 200 };
        } }),
      mcpUpstreamChunks: () => null,
      logMcpLocalLifecycle() {},
      buildLocalChatBody,
      stripReasoningEffort,
      getLocalAIBase: () => 'http://127.0.0.1:8080',
      getLocalAIKey: () => '',
      getReasoningEffort: () => 'high',
      console: { log() {} },
      process: { env: {} },
    },
  );
  await upstream('local', { messages: [], tools: [], int: {}, model: 'test-model', routingOnly: true });
  await upstream('local', { messages: [], tools: [], int: {}, model: 'test-model' });
  assert.strictEqual(requests[0].max_tokens, 256);
  assert.strictEqual(requests[0].reasoning_effort, 'none');
  assert.strictEqual(requests[1].max_tokens, undefined);
  assert.strictEqual(requests[1].reasoning_effort, 'high');
  passed++;
  console.log('  ok  routing requests cap output and disable reasoning without changing normal answers');

  const branchStart = server.indexOf('  if (homeAssistantDecision) {');
  const branchEnd = server.indexOf("\n  if (directToolRequirement.mode", branchStart);
  assert.ok(branchStart > 0 && branchEnd > branchStart);
  const branch = server.slice(branchStart, branchEnd);
  const { createChatStreamParser } = require('../public/js/frost/chatStream');
  for (const scenario of ['verified', 'verified-control', 'verified-constrained', 'missing-evidence',
    'write-receipt', 'invalid-receipt', 'upstream-failure', 'throw']) {
    const headers = new Map();
    const frames = [];
    const allowControl = scenario === 'verified-control';
    const latestUserText = scenario === 'verified-constrained'
      ? 'Read office lights in one sentence'
      : allowControl ? 'Turn on the office light' : 'Read office lights';
    const responsePolicyDetails = responsePolicyDetailsMessage(latestUserText);
    let headersSent = false;
    let cleared = false;
    const response = {
      setHeader(name, value) {
        assert.strictEqual(headersSent, false, `late header write: ${name}`);
        headers.set(name, value);
      },
      write(frame) { frames.push(frame); },
      end() { this.writableEnded = true; },
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; this.writableEnded = true; },
    };
    const sandbox = {
      AbortController, AbortSignal,
      chatRequestSignal: new AbortController().signal,
      homeAssistantDecision: { capabilityProfiles: allowControl
        ? ['home-read', 'home-control'] : ['home-read'] },
      res: response,
      req: { session: { save: callback => callback() }, sessionID: 'test' },
      latestUserText,
      readJSON: () => ({ integrations: {} }),
      isChatProviderUsable: () => true,
      setExecutionVisibilityHeaders: (res, visibility) => res.setHeader('X-SNFX-Runtime-Id', visibility.runtimeId),
      executionVisibility: provider => ({ runtimeId: provider }),
      bindClientAbandonment: () => () => {},
      startStreamingAiResponse: () => { headersSent = true; },
      setInterval: () => ({ unref() {} }),
      clearInterval: () => { cleared = true; },
      getGatewayEnv: () => ({}),
      homeAssistantSystemPrompt: () => 'test',
      homeAssistantRuntimePolicy,
      homeAssistantSessionId,
      validateHomeAssistantExecution,
      responsePolicyMessage,
      responsePolicyDetails,
      withResponsePolicyDetails,
      homeAssistantContext: () => null,
      HOME_ASSISTANT_AGENT_ID,
      pkg: { version: 'test' },
      chatRequestStartedAt: Date.now(),
      parseHomeAssistantReceipt,
      storeHomeAssistantContext: () => {},
      mcpContentChunk: require('../lib/mcpToolLoop').contentChunk,
      console: { error() {} },
      runOpenclawAgentTurn: async options => {
        assert.strictEqual(headers.get('X-SNFX-Runtime-Id'), 'openclaw');
        assert.strictEqual(headersSent, true);
        assert.strictEqual(options.agentId, 'hearth');
        assert.strictEqual(options.preflightTools, true);
        assert.strictEqual(options.collectToolAudit, true);
        assert.deepStrictEqual(options.allowedTools, [
          ...HOME_ASSISTANT_READ_TOOLS,
          ...(allowControl ? HOME_ASSISTANT_CONTROL_TOOLS : []),
        ]);
        assert.strictEqual(options.sessionId, homeAssistantSessionId('test', allowControl));
        assert.match(options.messages[0].content, /^ATHENA RESPONSE AND SOURCE POLICY:/);
        assert.strictEqual(options.messages.length, scenario === 'verified-constrained' ? 3 : 2);
        if (scenario === 'verified-constrained') {
          assert.match(options.messages[1].content, /Required sentence count: 1\./);
        }
        assert.strictEqual(options.messages[options.messages.length - 1].content, latestUserText);
        assert.ok(options.signal instanceof AbortSignal);
        if (scenario === 'throw') throw new Error('upstream failed');
        return {
          ok: scenario !== 'upstream-failure',
          reason: 'agent_failed',
          text: scenario === 'invalid-receipt'
            ? 'Done, trust me.'
            : `${HOME_ASSISTANT_RECEIPT_MARKER}\n${JSON.stringify(
              scenario === 'verified-control' || scenario === 'write-receipt'
                ? validReceipt() : readReceipt())}`,
          toolEvents: scenario === 'missing-evidence' ? [] : [
            { toolName: 'homeassistant__ha_get_state', action: 'tool.action.finished', status: 'succeeded' },
            ...(scenario === 'verified-control'
              ? [{ toolName: 'homeassistant__ha_call_service', action: 'tool.action.finished', status: 'succeeded' }]
              : []),
          ],
          timings: { connectMs: 1, agentRunMs: 2 },
        };
      },
    };
    await vm.runInNewContext(`(async () => { ${branch} })()`, sandbox);
    assert.strictEqual(cleared, true, 'heartbeat must be cleaned up');
    assert.strictEqual(response.writableEnded, true, 'every connected response must terminate');
    let answer = '';
    const parser = createChatStreamParser({ onDelta: text => { answer += text; } });
    const consume = () => { parser.push(Buffer.from(frames.join(''))); parser.finish(); };
    if (scenario === 'verified' || scenario === 'verified-control'
        || scenario === 'verified-constrained') {
      consume();
      assert.ok(answer);
    } else {
      assert.throws(consume, error => error.provider === 'openclaw' && Boolean(error.reason));
      assert.strictEqual(answer, '', 'unverified upstream text must never become a successful answer');
    }
  }
  passed++;
  console.log('  ok  executed HEARTH streams preserve attribution, terminal failures and receipt validation');
}

executionControls().then(() => {
  if (failed) {
    console.error(`\n${failed} failed, ${passed} passed`);
    process.exitCode = 1;
  } else {
    console.log(`\n${passed} passed`);
  }
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
