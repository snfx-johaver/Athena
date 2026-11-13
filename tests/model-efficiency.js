'use strict';

const assert = require('node:assert/strict');
const {
  configureModelEfficiency, configureExecutionEfficiency, NATIVE_DEFERRED_TOOL_CONTRACT, NATIVE_TOOL_GUIDANCE,
} = require('../integrations/openclaw/configure-model-efficiency.cjs');
const source = {
  models: { providers: { fixture: { baseUrl: 'http://fixture.invalid/v1', models: [
    { id: 'reasoner', reasoning: true, contextWindow: 32768, maxTokens: 8192,
      compat: { thinkingFormat: 'qwen-chat-template' } },
  ] } } },
  agents: { defaults: { model: { primary: 'fixture/reasoner', fallbacks: ['other/model'] },
    models: { 'fixture/reasoner': { alias: 'unchanged', params: {
      thinking: 'low', temperature: 0.6,
      chat_template_kwargs: { enable_thinking: true, preserve_thinking: true },
      extra_body: { seed: 3, chat_template_kwargs: { enable_thinking: true, fixture: true } },
    } }, 'other/model': { params: { thinking: 'high' } } },
    compaction: { thinkingLevel: 'off' } },
  entries: { main: { tools: { deny: ['fixture_write'] } } } },
  tools: { profile: 'full', toolSearch: { enabled: true, mode: 'tools', maxSearchLimit: 12 } },
  plugins: { entries: { fixture: { enabled: true } } }, channels: { fixture: { enabled: true } },
};
const before = structuredClone(source);
const options = { model: 'fixture/reasoner' };
const result = configureModelEfficiency(source, options);
assert.deepEqual(source, before, 'Candidate creation must not mutate the source');
const expected = structuredClone(source);
expected.agents.defaults.models['fixture/reasoner'].params.thinking = 'off';
delete expected.agents.defaults.models['fixture/reasoner'].params.chat_template_kwargs.enable_thinking;
delete expected.agents.defaults.models['fixture/reasoner'].params.extra_body.chat_template_kwargs.enable_thinking;
expected.tools.toolSearch.searchDefaultLimit = 3;
assert.deepEqual(result, expected, 'Only thinking overrides and the default result count may change');
assert.deepEqual(configureModelEfficiency(result, options), result);
assert.equal(configureModelEfficiency(source, { ...options, thinking: 'low' })
  .agents.defaults.models['fixture/reasoner'].params.thinking, 'low');
for (const key of ['chatTemplateKwargs', 'extraBody']) {
  const alias = structuredClone(source);
  if (key === 'chatTemplateKwargs') {
    alias.agents.defaults.models['fixture/reasoner'].params[key] = { enable_thinking: true, keep: 1 };
  } else {
    alias.agents.defaults.models['fixture/reasoner'].params[key] = {
      chat_template_kwargs: { enable_thinking: true, keep: 1 },
    };
  }
  const changed = configureModelEfficiency(alias, options).agents.defaults.models['fixture/reasoner'].params[key];
  assert.deepEqual(key === 'extraBody' ? changed.chat_template_kwargs : changed, { keep: 1 });
}
for (const change of [
  { model: '' }, { model: 'fixture/absent' }, { model: 'other/model' }, { thinking: 'high' },
  { searchDefaultLimit: 0 }, { searchDefaultLimit: 13 }, { searchDefaultLimit: 1.5 },
]) assert.throws(() => configureModelEfficiency(source, { ...options, ...change }));
for (const mutate of [
  config => { config.tools.toolSearch.enabled = false; },
  config => { config.tools.toolSearch.mode = 'directory'; },
  config => { config.models.providers.fixture.models[0].reasoning = false; },
  config => { config.models.providers.fixture.models.push(config.models.providers.fixture.models[0]); },
  config => { config.agents.defaults.models['fixture/reasoner'].params.chat_template_kwargs = 'invalid'; },
  config => { config.agents.defaults.models = []; },
  config => { config.agents.defaults.models['fixture/reasoner'] = 'invalid'; },
  config => { config.agents.defaults.models['fixture/reasoner'] = null; },
  config => { config.agents.defaults.models['fixture/reasoner'].params = 1; },
  config => { config.agents.defaults.models['fixture/reasoner'].params.extra_body = 'invalid'; },
  config => { config.agents.defaults.models['fixture/reasoner'].params.extraBody = []; },
  config => { config.agents.defaults.models['fixture/reasoner'].params.extra_body.chatTemplateKwargs = true; },
  config => { config.models.providers.fixture.$include = './private-provider.json'; },
]) {
  const invalid = structuredClone(source);
  mutate(invalid);
  assert.throws(() => configureModelEfficiency(invalid, options));
}
assert.throws(() => assert.deepEqual(result, source), 'The control must detect an unapplied candidate');
const execution = configureExecutionEfficiency(source);
const executionExpected = structuredClone(source);
executionExpected.tools.loopDetection = { enabled: true };
executionExpected.tools.web = { search: { maxResults: 3 }, fetch: { maxChars: 6000 } };
assert.deepEqual(execution, executionExpected);
assert.deepEqual(source, before);
assert.deepEqual(configureExecutionEfficiency(execution), execution);
const custom = structuredClone(source);
custom.tools.web = { search: { enabled: false, maxResults: 2, provider: 'fixture' },
  fetch: { maxChars: 4000, maxCharsCap: 5000, timeoutSeconds: 9 } };
custom.tools.loopDetection = { enabled: false };
custom.agents.entries.main.tools.loopDetection = { enabled: false };
const bounded = configureExecutionEfficiency(custom);
assert.deepEqual(bounded.tools.web, custom.tools.web, 'Preserve tighter bounds, providers, caps and disabled sources');
assert.equal(bounded.agents.entries.main.tools.loopDetection.enabled, false, 'Preserve explicit agent overrides');
assert.match(NATIVE_TOOL_GUIDANCE, /reuse that ID and schema for related calls in this run/i);
assert.match(NATIVE_TOOL_GUIDANCE, /args: an object matching its schema/i);
assert.match(NATIVE_TOOL_GUIDANCE, /Do not call the bare deferred name/i);
assert.match(NATIVE_DEFERRED_TOOL_CONTRACT, /exact returned ID/i);
assert.match(NATIVE_DEFERRED_TOOL_CONTRACT, /reuse that ID and schema for related calls in this run/i);
assert.match(NATIVE_DEFERRED_TOOL_CONTRACT, /correct the call from the schema instead of retrying it unchanged/i);
const authoredPrecheck = structuredClone(source);
authoredPrecheck.agents.defaults.compaction.midTurnPrecheck = { enabled: true };
assert.deepEqual(configureExecutionEfficiency(authoredPrecheck).agents.defaults.compaction,
  authoredPrecheck.agents.defaults.compaction, 'Do not change an explicitly authored precheck');
const precheckCandidate = configureExecutionEfficiency(source, { midTurnPrecheck: true });
assert.deepEqual(precheckCandidate, {
  ...executionExpected,
  agents: { ...executionExpected.agents, defaults: { ...executionExpected.agents.defaults,
    compaction: { ...executionExpected.agents.defaults.compaction, midTurnPrecheck: { enabled: true } } } },
}, 'Opt-in pressure safety must change only the supported flag in addition to existing execution bounds');
assert.deepEqual(source, before, 'Pressure safety must not mutate authored settings');
assert.deepEqual(configureExecutionEfficiency(precheckCandidate, { midTurnPrecheck: true }), precheckCandidate);
assert.equal(configureExecutionEfficiency(precheckCandidate, { midTurnPrecheck: false })
  .agents.defaults.compaction.midTurnPrecheck.enabled, false, 'Explicit rollback must remain possible');
const disabledCompaction = structuredClone(source);
disabledCompaction.agents.defaults.compaction.enabled = false;
assert.throws(() => configureExecutionEfficiency(disabledCompaction, { midTurnPrecheck: true }), /enabled native compaction/);
for (const options of [{ searchMaxResults: 0 }, { searchMaxResults: 11 },
  { fetchMaxChars: 0 }, { fetchMaxChars: 6000.5 }, { midTurnPrecheck: 'true' }]) {
  assert.throws(() => configureExecutionEfficiency(source, options));
}
for (const mutate of [
  c => { c.tools.web = []; },
  c => { c.tools.web = { fetch: false }; },
  c => { c.tools.loopDetection = false; },
  c => { c.agents.defaults.compaction = { midTurnPrecheck: 'invalid' }; },
  c => { c.agents.defaults.compaction = { midTurnPrecheck: { enabled: 'true' } }; },
  c => { c.agents.defaults.$include = '/private'; },
  c => { c.tools.web = { search: { maxResults: -1 } }; },
  c => { c.tools.web = { search: { maxResults: 4.5 } }; },
  c => { c.tools.web = { search: { maxResults: '5' } }; },
  c => { c.tools.web = { fetch: { maxChars: 6000.5 } }; },
  c => { c.tools.web = { fetch: { maxCharsCap: 9000.5 } }; },
  c => { c.tools.web = { fetch: { maxCharsCap: null } }; },
]) {
  const invalid = structuredClone(source);
  mutate(invalid);
  assert.throws(() => configureExecutionEfficiency(invalid));
}
console.log('Model efficiency: exact narrow delta, native thinking ownership, alias handling, preservation and rejection controls passed');
