'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assertChatAttribution = require('./chat-attribution-assertions.cjs');
const { loadOpenclawModels, modelRoute, normalizeModels, validateModelCatalogue } = require('../lib/openclawModels');
const { selectMediaModel } = require('../public/js/frost/mediaModelPolicy');

const row = {
  id: 'gpt-5-mini', provider: 'github-copilot', name: 'GPT-5 mini',
  available: true, input: ['text'], agentRuntime: { id: 'openclaw' },
};

(async () => {
  assert.deepEqual(modelRoute('github-copilot/gpt-5-mini'),
    { provider: 'github-copilot', model: 'gpt-5-mini' });
  for (const id of ['', 'gpt-5-mini', 'github-copilot/', 'github-copilot/../secret', 'github-copilot/x y']) {
    assert.throws(() => modelRoute(id), /Select an available/);
  }
  const models = normalizeModels({ models: [
    row, { ...row, available: false }, { ...row, available: undefined },
    { ...row, agentRuntime: { id: 'copilot' } }, { ...row, input: ['image'] },
    { id: 'vllm/local-fixture', provider: 'vllm', name: 'Local fixture', available: true },
  ] });
  assert.deepEqual(models.map(model => model.id), ['github-copilot/gpt-5-mini', 'vllm/local-fixture']);
  assert.equal(models[0].dataBoundary, 'cloud');
  assert.equal(models[1].dataBoundary, 'runtime');
  assert.deepEqual(models[0].input, ['text']);
  assert.equal(Object.hasOwn(models[1], 'input'), false);
  const visionInput = ['text', 'image', 'image'];
  const [vision] = normalizeModels({ models: [{ ...row, input: visionInput }] });
  assert.deepEqual(vision.input, ['text', 'image']);
  visionInput.pop();
  visionInput.pop();
  assert.deepEqual(vision.input, ['text', 'image'], 'catalogue metadata is not an alias');
  assert.throws(() => normalizeModels({ models: [{ ...row, input: ['text', {}] }] }), /Invalid/);
  assert.throws(() => normalizeModels({ data: [] }), /Invalid/);
  assert.throws(() => normalizeModels({ models: [row, row] }), /Duplicate/);
  assert.throws(() => normalizeModels({ models: [{ ...row, name: null }] }), /Invalid/);
  assert.throws(() => normalizeModels({ models: [{}] }), /Invalid/);

  const scenarios = [];
  class GatewayClient {
    constructor(options) {
      this.options = options;
      scenarios.push(this);
    }
    start() {
      this.options.onHelloOk({});
    }
    async request(method, params) {
      assert.equal(method, 'models.list');
      assert.deepEqual(params, { agentId: 'main', view: 'all', includeDetails: true });
      return { models: [row] };
    }
    stop() { this.stopped = true; }
  }
  const options = {
    env: { OPENCLAW_GATEWAY_URL: 'ws://fixture', OPENCLAW_GATEWAY_PASSWORD: 'fixture' },
    deviceStore: { loadOrCreateDeviceIdentity: () => ({ deviceId: 'paired' }) },
    clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
  };
  assert.equal((await loadOpenclawModels(options))[0].id, 'github-copilot/gpt-5-mini');
  assert.deepEqual(scenarios[0].options.scopes, ['operator.read']);
  assert.equal(scenarios[0].stopped, true);
  const stockRows = [
    { ...row, provider: 'fixture', id: 'multimodal', input: ['text', 'image'] },
    { ...row, provider: 'fixture', id: 'text', input: ['text'] },
    { ...row, provider: 'fixture', id: 'unmarked', input: undefined },
    { ...row, provider: 'fixture', id: 'offline', input: ['text', 'image'], available: false },
  ];
  const stockProjection = params => ({ models: stockRows.map(({ input, ...model }) => ({
    ...model, ...(params.includeDetails && input?.length ? { input } : {}),
  })) });
  const compact = normalizeModels(stockProjection({}));
  assert.equal(selectMediaModel(compact).selectedModel, null,
    'stock compact rows cannot establish vision support');
  class DetailedClient extends GatewayClient {
    async request(method, params) {
      assert.equal(method, 'models.list');
      assert.equal(params.agentId, 'main');
      return stockProjection(params);
    }
  }
  const detailed = await loadOpenclawModels({
    ...options, clientPackages: { ...options.clientPackages, GatewayClient: DetailedClient },
  });
  assert.deepEqual(detailed.find(model => model.id === 'fixture/multimodal').input, ['text', 'image']);
  assert.equal(selectMediaModel(detailed, { manualModel: 'fixture/text' }).selectedModel, 'fixture/multimodal');
  for (const experience of ['chat', 'agent', 'code']) {
    const requirements = { requiresImages: true, experience };
    assert.equal(validateModelCatalogue(detailed, 'fixture/multimodal', requirements).ok, true);
    for (const id of ['fixture/text', 'fixture/unmarked']) {
      assert.equal(validateModelCatalogue(detailed, id, requirements).reason, 'model_not_image_capable');
      assert.equal(validateModelCatalogue(detailed, id).ok, true, 'text admission unchanged');
    }
    assert.equal(validateModelCatalogue(detailed, 'fixture/offline', requirements).reason, 'model_unavailable');
  }
  assert.deepEqual(scenarios.at(-1).options.scopes, ['operator.read']);
  assert.equal(scenarios.at(-1).stopped, true);
  class FailedClient extends GatewayClient {
    async request() { throw new Error('catalogue is offline'); }
  }
  await assert.rejects(loadOpenclawModels({
    ...options, clientPackages: { ...options.clientPackages, GatewayClient: FailedClient },
  }), /catalogue is offline/);
  assert.equal(scenarios.at(-1).stopped, true);
  const controller = new AbortController();
  class PendingClient extends GatewayClient {
    async request() {
      controller.abort(new Error('caller left'));
      return new Promise(() => {});
    }
  }
  await assert.rejects(loadOpenclawModels({
    ...options, signal: controller.signal,
    clientPackages: { ...options.clientPackages, GatewayClient: PendingClient },
  }), /caller left/);
  assert.equal(scenarios.at(-1).stopped, true);
  await assert.rejects(loadOpenclawModels({ env: {} }), /not configured/);

  const root = path.join(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(app, /api\/ai\/models\?provider=openclaw/);
  assert.match(app, /taskModel \? \{ model: taskModel \}/);
  assert.match(app, /modelSelect\.hidden = interactionMode === 'agent' && currentProvider !== 'openclaw'/);
  const routeStart = app.indexOf('function resolveMcpTurnRoute(');
  const routeEnd = app.indexOf('function renderRequiredTelemetryUnavailable(', routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const routeSource = app.slice(routeStart, routeEnd);
  for (const fixture of [
    { mode: 'agent', provider: 'openclaw', model: 'github-copilot/gpt-5-mini' },
    { mode: 'agent', provider: 'openclaw', model: 'vllm/local-fixture' },
    { mode: 'agent', provider: 'openclaw', model: '' },
    { mode: 'agent', provider: 'openclaw', model: '', publicOnly: true },
    { mode: 'direct', provider: 'local', model: '', publicOnly: true },
    { mode: 'agent', provider: 'openclaw', model: '', delegation: true },
    { mode: 'agent', provider: 'openclaw', model: '', noRouter: true },
    { mode: 'direct', provider: 'local', model: 'qwen3.8:27b-q4_K_M' },
    { mode: 'agent', provider: 'copilot', model: '' },
    { mode: 'agent', provider: 'openclaw', model: 'github-copilot/gpt-5-mini', telemetry: true },
    { mode: 'agent', provider: 'openclaw', model: 'github-copilot/gpt-5-mini', homeControl: true },
    { mode: 'agent', provider: 'openclaw', model: '', telemetry: true },
    { mode: 'agent', provider: 'openclaw', model: '', homeControl: true },
  ]) {
    let calls = 0;
    const route = await vm.runInNewContext(routeSource + '; resolveMcpTurnRoute("fixture")', {
      window: { FrostPersona: { simpleCommandKind: () => null },
        FrostSourcePolicy: { sourceRequestPolicy: () => ({
          publicOnly: fixture.publicOnly === true, requestText: 'fixture',
        }) } },
      interactionMode: fixture.mode, currentProvider: fixture.provider, currentModel: fixture.model,
      lastDirectModel: 'qwen3.8:27b-q4_K_M',
      isExplicitAgentDelegation: () => fixture.delegation === true,
      requiredConnectorTelemetryLabel: () => fixture.telemetry ? 'WhatsApp' : '',
      isExplicitHomeAssistantControlRequest: () => Boolean(fixture.homeControl),
      resolveMcpRoutingProvider: () => fixture.noRouter ? '' : 'local',
      isMcpRoutingFailure: () => false,
      AbortController, setTimeout, clearTimeout,
      fetch: async () => { calls++; throw new Error('the browser must not run a routing model'); },
    });
    assert.equal(calls, 0, JSON.stringify(fixture));
    assert.deepEqual(JSON.parse(JSON.stringify(route)), { route: 'agent', provider: 'openclaw', agentId: 'frost-mind' },
      'every turn binds to native frost-mind without a client routing call: ' + JSON.stringify(fixture));
  }
  assert.match(server, /validateModel: validateOpenclawModel/);
  const chatStart = server.indexOf("app.post('/api/ai/chat'");
  const chatEnd = server.indexOf("\napp.post('/api/frost/voice/events'", chatStart);
  assert.ok(chatStart !== -1 && chatEnd > chatStart, 'native chat route must exist');
  assertChatAttribution(server.slice(chatStart, chatEnd));
  assert.match(server, /copilotAuthManager\.cancelOwner\(req\.sessionID\)/);
  assert.match(server, /name: 'copilotAuth', fn: \(\) => copilotAuthManager\.stop\(\)/);
  console.log('OpenClaw model catalogue, failures, cancellation and routing controls passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
