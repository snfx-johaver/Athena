'use strict';

const assert = require('node:assert/strict');
const { configureModelEfficiency } = require('../integrations/openclaw/configure-model-efficiency.cjs');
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
console.log('Model efficiency: exact narrow delta, native thinking ownership, alias handling, preservation and rejection controls passed');
