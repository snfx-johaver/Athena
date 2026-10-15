'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadOpenclawModels, modelRoute, normalizeModels } = require('../lib/openclawModels');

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
    { id: 'vllm/nemotron', provider: 'vllm', name: 'Nemotron', available: true },
  ] });
  assert.deepEqual(models.map(model => model.id), ['github-copilot/gpt-5-mini', 'vllm/nemotron']);
  assert.equal(models[0].dataBoundary, 'cloud');
  assert.equal(models[1].dataBoundary, 'runtime');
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
      assert.deepEqual(params, { agentId: 'main', view: 'all' });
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
  assert.match(server, /validateModel: validateOpenclawModel/);
  assert.match(server, /modelVisibility\.privacyLabel = 'Copilot cloud via OpenClaw'/);
  assert.match(server, /copilotAuthManager\.cancelOwner\(req\.sessionID\)/);
  assert.match(server, /name: 'copilotAuth', fn: \(\) => copilotAuthManager\.stop\(\)/);
  console.log('OpenClaw model catalogue, failures, cancellation and routing controls passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
