'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { normalizeModels } = require('../lib/openclawModels');
const { selectCodeModel } = require('../lib/codeModelPolicy');
const row = (id, metadata = {}) => ({ provider: 'fixture', id, name: id, available: true, input: ['text'], ...metadata });
test('Auto Code ranks only current native models, deterministically from validated metadata', () => {
  const models = normalizeModels({ models: [
    row('general', { supportsTools: true, contextWindow: 200000 }),
    row('coding', { supportsTools: true, capabilities: ['coding'], contextWindow: 100000 }),
    row('preferred', { supportsTools: true, codingPriority: 10 }),
    row('offline', { available: false, codingPriority: 1000 }),
    row('unhealthy', { health: 'unhealthy', codingPriority: 1000 }),
    row('without-tools', { supportsTools: false, codingPriority: 1000 }),
    row('no-tool-capability', { capabilities: { tools: false }, codingPriority: 1000 }),
  ] });
  assert.equal(selectCodeModel(models).selectedModel, 'fixture/preferred');
  assert.equal(selectCodeModel([...models].reverse()).selectedModel, 'fixture/preferred');
  assert.equal(selectCodeModel(models.filter(model => model.id !== 'fixture/preferred')).selectedModel, 'fixture/coding');
  assert.equal(selectCodeModel(normalizeModels({ models: [row('zeta'), row('alpha')] })).selectedModel, 'fixture/alpha');
  assert.equal(selectCodeModel(normalizeModels({ models: [row('general'), row('code-specialist')] })).selectedModel, 'fixture/code-specialist');
});
test('healthy manual choice is never silently replaced; unavailable overrides disclose fallback', () => {
  const models = normalizeModels({ models: [row('manual'), row('code-specialist', { supportsTools: true })] });
  assert.deepEqual(selectCodeModel(models, { manualModel: 'fixture/manual' }), { selectedModel: 'fixture/manual' });
  const unavailable = selectCodeModel(models, { manualModel: 'fixture/missing' });
  assert.equal(unavailable.selectedModel, 'fixture/code-specialist');
  assert.match(unavailable.fallback, /explicit model is unavailable/);
  const empty = selectCodeModel([]);
  assert.equal(empty.selectedModel, null);
  assert.match(empty.fallback, /No available/);
});
test('model normalization preserves bounded native metadata without accepting malformed rankings', () => {
  const metadata = { capabilities: { coding: true, tools: true }, codingPriority: 4,
    toolSupport: true, contextLength: 128000, health: 'healthy' };
  const [model] = normalizeModels({ models: [row('native', metadata)] });
  for (const [key, value] of Object.entries(metadata)) assert.deepEqual(model[key], value);
  const [invalid] = normalizeModels({ models: [row('native', {
    capabilities: ['coding', {}], codingPriority: Infinity, supportsTools: 'true',
    contextWindow: -2, health: 'invented',
  })] });
  for (const key of ['capabilities', 'codingPriority', 'supportsTools', 'contextWindow', 'health']) {
    assert.equal(Object.hasOwn(invalid, key), false, key);
  }
  assert.throws(() => normalizeModels({ models: [row('same'), row('same')] }), /Duplicate/);
});
test('available native GPT Codex display names supply the coding fallback without a model inventory ranking', () => {
  const models = normalizeModels({ models: [
    row('general-fixture', { name: 'General reasoning', capabilities: ['tools'] }),
    row('specialist-fixture', { name: 'GPT Codex', capabilities: ['tools'] }),
    row('offline-specialist', { name: 'GPT Codex', capabilities: ['coding', 'tools'], available: false, codingPriority: 999 }),
  ] });
  assert.equal(selectCodeModel(models).selectedModel, 'fixture/specialist-fixture');
  assert.equal(selectCodeModel(models, { manualModel: 'fixture/general-fixture' }).selectedModel, 'fixture/general-fixture');
  const prioritized = normalizeModels({ models: [
    row('general-fixture', { capabilities: ['tools'], codingPriority: 10 }),
    row('specialist-fixture', { name: 'GPT Codex', capabilities: ['tools'] }),
  ] });
  assert.equal(selectCodeModel(prioritized).selectedModel, 'fixture/general-fixture');
});
