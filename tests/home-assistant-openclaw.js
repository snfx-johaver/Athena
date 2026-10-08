'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  HOME_ASSISTANT_AGENT_ID,
  HOME_ASSISTANT_RECEIPT_MARKER,
  HOME_ASSISTANT_ROUTE_TOOL,
  hasHomeAssistantProfile,
  homeAssistantContext,
  homeAssistantSystemPrompt,
  parseHomeAssistantReceipt,
  storeHomeAssistantContext,
} = require('../lib/homeAssistantOpenclaw');
const { filterMcpCatalogue } = require('../lib/capabilityProfiles');
const {
  HOME_ASSISTANT_OPENCLAW_CUTOVER_ENV,
  isHomeAssistantOpenclawCutoverEnabled,
} = require('../lib/frostCutoverFlags');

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
        after: { rgb_color: [255, 0, 0] },
        status: 'verified',
      },
    ],
    summary: 'The office desk light is red.',
    ...overrides,
  };
}

console.log('Authoritative OpenClaw Home Assistant routing\n');

check('the dedicated HEARTH route is selected only by HA profiles', () => {
  assert.strictEqual(HOME_ASSISTANT_AGENT_ID, 'hearth');
  assert.strictEqual(hasHomeAssistantProfile(['conversation-basic']), false);
  assert.strictEqual(hasHomeAssistantProfile(['home-read']), true);
  assert.strictEqual(hasHomeAssistantProfile(['home-control']), true);
});

check('the Home Assistant strangler flag is default-off and reversible OFF ON OFF ON', () => {
  const sequence = [undefined, 'true', 'false', 'true'].map((value) =>
    isHomeAssistantOpenclawCutoverEnabled(
      value === undefined ? {} : { [HOME_ASSISTANT_OPENCLAW_CUTOVER_ENV]: value },
    ));
  assert.deepStrictEqual(sequence, [false, true, false, true]);
  assert.throws(
    () => assert.deepStrictEqual(sequence, [true, true, true, true]),
    assert.AssertionError,
    'must-fail control: a stuck-on flag must be detected',
  );
});

check('the legacy MCP catalogue and HEARTH catalogue switch without duplication', () => {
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
  const legacy = filterMcpCatalogue(catalogue, ['home-read', 'home-control'], {
    allowHomeAssistant: true,
  });
  const hearth = filterMcpCatalogue(catalogue, ['home-read', 'home-control'], {
    allowHomeAssistant: false,
  });
  assert.deepStrictEqual(
    legacy.tools.map((tool) => tool.name),
    ['homeassistant__get_entity', 'homeassistant__call_service_tool'],
  );
  assert.deepStrictEqual(hearth.tools, []);
  assert.throws(
    () => assert.deepStrictEqual(legacy.tools, hearth.tools),
    assert.AssertionError,
    'must-fail control: the route switch must change the executable catalogue',
  );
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
  assert.deepStrictEqual(homeAssistantContext(session), {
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
  const profileRoute = server.indexOf(
    'if (homeAssistantOpenclawCutoverEnabled && hasHomeAssistantProfile(requestedProfiles))',
  );
  const boardContext = server.indexOf('const boardMessages = await withAgentBoardContext');
  assert.ok(profileRoute > 0 && profileRoute < boardContext);
  assert.match(server, /if \(homeAssistantOpenclawCutoverEnabled\) \{[\s\S]*?classifyHomeAssistantTurn\(/);
  assert.match(server, /allowHomeAssistant:\s*!homeAssistantOpenclawCutoverEnabled/);
  assert.match(server, /homeAssistantOpenclawCutoverEnabled:\s*isHomeAssistantOpenclawCutoverEnabled\(\)/);
  assert.match(server, /agentId:\s*HOME_ASSISTANT_AGENT_ID/);
  assert.match(server, /parseHomeAssistantReceipt\(result\.text\)/);
  assert.match(server, /reason:\s*parsed\.reason/);
});

if (failed) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
