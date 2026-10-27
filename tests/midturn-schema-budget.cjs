'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { patchMidturnSchemaBudget, IMPORT_ANCHOR, PRESSURE_ANCHOR, OWNER_ANCHOR } =
  require('../integrations/openclaw/midturn-schema-budget.cjs');

const fixture = `${IMPORT_ANCHOR}
function installEmbeddedAttemptContextGuards(input) {
const { activeContextEngine, activeSession, attempt, settingsManager } = input;
const midTurnPrecheckOptions = attempt.config?.agents?.defaults?.compaction?.midTurnPrecheck?.enabled === true
? { midTurnPrecheck: {
${OWNER_ANCHOR}
} } : {};
return midTurnPrecheckOptions;
}
function pressure(params) {
return {
${PRESSURE_ANCHOR}
};
}
function unrelated() {
return {
${OWNER_ANCHOR}
};
}`;
const source = process.env.OPENCLAW_PROMPT_MODULE
  ? fs.readFileSync(process.env.OPENCLAW_PROMPT_MODULE, 'utf8') : fixture;
const patched = patchMidturnSchemaBudget(source);
assert(patched.includes('toolSchemaTokens: params.midTurnPrecheck.getToolSchemaTokens()'));
assert(patched.includes('getToolSchemaTokens: () => estimateToolSchemaTokens(activeSession.agent.state.tools)'));
for (const broken of [patched, source + source, source.replace(PRESSURE_ANCHOR, ''),
  source.replace(IMPORT_ANCHOR, ''), source.replace(OWNER_ANCHOR, '')]) {
  assert.throws(() => patchMidturnSchemaBudget(broken), /Expected unmodified/);
}
const prepare = vm.compileFunction(
  patchMidturnSchemaBudget(fixture).replace(/^import .*;\n/, '') + '\nreturn { installEmbeddedAttemptContextGuards, pressure, unrelated };',
  ['estimateToolSchemaTokens'])(tools => tools.reduce((sum, tool) => sum + tool.tokens, 0));
const input = { activeSession: { agent: { state: { tools: [{ tokens: 100 }] } } },
  attempt: { config: { agents: { defaults: { compaction: { midTurnPrecheck: { enabled: true } } } } } },
  settingsManager: { getCompactionReserveTokens: () => 8192 } };
const options = prepare.installEmbeddedAttemptContextGuards(input);
assert.deepEqual(prepare.pressure(options), { reserveTokens: 8192, toolSchemaTokens: 100 });
input.activeSession.agent.state.tools.push({ tokens: 250 });
assert.equal(prepare.pressure(options).toolSchemaTokens, 350, 'Read the live surface, not a stale snapshot');
input.attempt.config.agents.defaults.compaction.midTurnPrecheck.enabled = false;
assert.deepEqual(prepare.installEmbeddedAttemptContextGuards(input), {}, 'Preserve opt-out');
console.log('Mid-turn budget: live schemas included, ownership/opt-out preserved, drift and duplicate controls passed');
