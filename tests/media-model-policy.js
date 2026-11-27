'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const { normalizeModels, validateModelCatalogue, modelRoute } = require('../lib/openclawModels');
const { supportsImages, selectMediaModel } = require('../public/js/frost/mediaModelPolicy');
const row = (id, extra = {}) => ({ provider: 'fixture', id, name: id, available: true,
  input: ['text', 'image'], ...extra });

test('vision requires native input evidence, never a name, provider or capability guess', () => {
  for (const model of [{ id: 'vision', name: 'Vision', capabilities: ['image'] },
    { input: ['text'] }, { input: 'image' }, null]) assert.equal(supportsImages(model), false);
  assert.equal(supportsImages({ input: ['text', 'image'] }), true);
  const models = normalizeModels({ models: [row('text', { input: ['text'] }), row('unmarked', { input: undefined })] });
  for (const model of models) {
    assert.equal(validateModelCatalogue(models, model.id).ok, true, 'normal text admission unchanged');
    assert.equal(validateModelCatalogue(models, model.id, { requiresImages: true }).reason, 'model_not_image_capable');
  }
  assert.equal(selectMediaModel(models).selectedModel, null);
  assert.match(selectMediaModel(models).fallback, /No available/);
});

test('all native experiences retain eligible manual vision, preferring provider and data boundary for fallback', () => {
  const models = normalizeModels({ models: [
    row('text', { input: ['text'] }), row('local-vision'),
    row('cloud-vision', { provider: 'github-copilot', codingPriority: 100 }),
    row('offline', { available: false }), row('unhealthy', { health: 'unhealthy' }),
    row('no-tools', { supportsTools: false }),
  ] });
  for (const experience of ['chat', 'agent', 'code']) {
    assert.deepEqual(selectMediaModel(models, { manualModel: 'fixture/local-vision', experience }),
      { selectedModel: 'fixture/local-vision' });
    const fallback = selectMediaModel(models, { manualModel: 'fixture/text', experience });
    assert.equal(fallback.selectedModel, 'fixture/local-vision');
    assert.match(fallback.fallback, /cannot accept images/);
    assert.equal(selectMediaModel([...models].reverse(), { manualModel: 'fixture/text', experience }).selectedModel,
      fallback.selectedModel);
    assert.equal(validateModelCatalogue(models, 'fixture/unhealthy', { requiresImages: true, experience }).reason,
      'model_media_unavailable');
  }
  assert.equal(selectMediaModel(models, { manualModel: 'fixture/no-tools', experience: 'chat' }).selectedModel,
    'fixture/no-tools');
  for (const field of [{ supportsTools: false }, { toolSupport: false }, { capabilities: { tools: false } },
    { capabilities: { 'tool-use': false } }]) {
    const restricted = normalizeModels({ models: [row('restricted', field)] });
    for (const experience of ['agent', 'code']) {
      assert.equal(selectMediaModel(restricted, { manualModel: 'fixture/restricted', experience }).selectedModel, null);
      assert.equal(validateModelCatalogue(restricted, 'fixture/restricted', { requiresImages: true, experience }).ok, false);
    }
  }
  const cloud = models.filter(model => model.owned_by === 'github-copilot' || model.id === 'fixture/text');
  assert.match(selectMediaModel(cloud, { manualModel: 'fixture/text' }).fallback, /Data boundary changes to cloud/);
  assert.equal(validateModelCatalogue(models, 'fixture/missing', { requiresImages: true }).reason, 'model_unavailable');
  assert.throws(() => selectMediaModel(models, { experience: 'invented' }), /Invalid Frost/);
});

test('browser UMD exports the same pure selection policy', () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('../public/js/frost/mediaModelPolicy'), 'utf8'), context);
  assert.equal(context.SNFXMediaModelPolicy.supportsImages({ input: ['image'] }), true);
  assert.equal(context.SNFXMediaModelPolicy.selectMediaModel([row('fixture/vision')]).selectedModel, 'fixture/vision');
});

test('must-fail mutation controls detect fabricated vision and ignored tool refusal', () => {
  const source = fs.readFileSync(require.resolve('../public/js/frost/mediaModelPolicy'), 'utf8');
  for (const [needle, replacement, model, experience] of [
    ["model.input.includes('image')", 'true', row('text', { input: ['text'] }), 'chat'],
    ["experience === 'chat' ||", 'true ||', row('no-tools', { supportsTools: false }), 'agent'],
  ]) {
    assert.ok(source.includes(needle), 'mutation must actually match');
    const context = vm.createContext({});
    vm.runInContext(source.replace(needle, replacement), context);
    assert.throws(() => assert.equal(context.SNFXMediaModelPolicy.selectMediaModel([model], { experience }).selectedModel,
      null), assert.AssertionError, 'negative fixture must reject the planted bypass');
  }
});

test('server model admission always loads authoritative catalogue and fails closed on errors', async () => {
  const source = fs.readFileSync(require.resolve('../server'), 'utf8');
  const start = source.indexOf('async function validateOpenclawModel(');
  const end = source.indexOf('\nfunction sendChatModelSelectionError', start);
  assert.ok(start >= 0 && end > start);
  let calls = 0;
  let catalogue = normalizeModels({ models: [row('selected', { input: ['text'] })] });
  const signal = new AbortController().signal;
  const validate = vm.runInNewContext(source.slice(start, end) + '; validateOpenclawModel', {
    openclawModelRoute: modelRoute, validateModelCatalogue, getGatewayEnv: () => ({ fixture: true }),
    console: { error() {} },
    loadOpenclawModels: async options => {
      calls++;
      assert.equal(options.agentId, 'main');
      assert.equal(options.signal, signal);
      if (catalogue instanceof Error) throw catalogue;
      return catalogue;
    },
  });
  const requirements = { requiresImages: true, experience: 'agent' };
  assert.equal((await validate('fixture/selected', 'main', signal, requirements)).reason, 'model_not_image_capable');
  catalogue = normalizeModels({ models: [row('selected')] });
  assert.equal((await validate('fixture/selected', 'main', signal, requirements)).ok, true);
  catalogue = [];
  assert.equal((await validate('fixture/selected', 'main', signal, requirements)).reason, 'model_unavailable');
  catalogue = new Error('catalogue offline');
  assert.equal((await validate('fixture/selected', 'main', signal, requirements)).status, 503);
  assert.equal(calls, 4);
  assert.equal((await validate('bad-route', 'main', signal, requirements)).status, 422);
  assert.equal(calls, 4, 'invalid routes never contact native');
});
