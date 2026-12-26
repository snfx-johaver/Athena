'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createConfig } = require('../scripts/repro/greeting-hook/config.cjs');
const { registerVoiceProfile, greetingPhrase } = require('../integrations/openclaw/snfx-board-publisher/voice-profile.cjs');
const { greetingTemplate } = require('../lib/frostGreetingTemplate');
const { configureV4 } = require('../integrations/openclaw/frost-core/v4.cjs');

async function assertRetiredRunnerDoesNotConnect() {
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('[]');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/v1`;
  const env = {
    PATH: process.env.PATH,
    OPENCLAW_ENTRY: process.execPath,
    FROST_REPRO_MIND_URL: endpoint,
    FROST_REPRO_VOICE_URL: endpoint,
    FROST_REPRO_SLOTS_URL: `http://127.0.0.1:${port}/slots`,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  let stderr = '';
  const child = spawn(process.execPath,
    [path.resolve(__dirname, '../scripts/repro/greeting-hook/run.cjs')], {
      cwd: path.resolve(__dirname, '..'), env, stdio: ['ignore', 'ignore', 'pipe'],
    });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  assert.equal(result.code, 1);
  assert.equal(result.signal, null);
  assert.equal(requests, 0, 'retired runner must not contact even a local model-service fixture');
  assert.match(stderr, /no longer starts a Gateway or contacts model services/);
}

const config = { plugins: { entries: { 'snfx-board-publisher': { config: { greetingModelRouting: true } } } } };
const hooks = {};
registerVoiceProfile({ runtime: { config: { current: () => config } },
  on(name, fn) { hooks[name] = fn; }, logger: { info() {}, error() {} } });
const ctx = { agentId: 'frost-mind', trigger: 'user', runId: 'run', sessionId: 'session', sessionKey: 'key' };
const override = { providerOverride: 'llama-voice', modelOverride: 'qwen3-4b-instruct-2507', fallbacksOverride: [] };
for (const text of ['Hey, Frost, um, HELLO!', 'Frost, please hi?', 'Hello, Frost!']) {
  assert.ok(greetingPhrase(text), text);
  assert.equal(greetingTemplate(text), 'Hello!', text);
}
for (const text of ['Hey Frost, hello and turn on the lights', 'Hello? What time is it?',
  'Frost, please do not say hello']) {
  assert.equal(greetingPhrase(text), undefined, text);
  assert.equal(greetingTemplate(text), null, text);
}
assert.equal(greetingPhrase('Hallo?'), undefined);
assert.equal(greetingTemplate('Hoi Frost!'), 'Hallo!');
assert.deepEqual(hooks.before_model_resolve({ prompt: ' Hallo! ' }, ctx), override);
for (const [event, context] of [
  [{ prompt: 'Hallo?' }, ctx], [{ prompt: 'Hallo', attachments: [{}] }, ctx],
  [{ prompt: 'Hallo' }, { ...ctx, trigger: 'cron' }], [{ prompt: 'Hallo' }, { ...ctx, agentId: 'grid' }],
  [{ prompt: 'Hallo' }, { ...ctx, sessionId: '' }],
  [{ prompt: 'Hallo' }, { ...ctx, inputProvenance: { kind: 'internal' } }],
]) assert.equal(hooks.before_model_resolve(event, context), undefined);
config.plugins.entries['snfx-board-publisher'].config.greetingModelRouting = false;
assert.equal(hooks.before_model_resolve({ prompt: 'Hallo' }, ctx), undefined);

config.plugins.entries['snfx-board-publisher'].config.greetingModelRouting = true;
hooks.before_model_resolve({ prompt: 'Hallo' }, ctx);
hooks.before_prompt_build({ currentUserMessage: 'Hallo' }, ctx);
const request = { provider: 'llama-voice', model: 'qwen3-4b-instruct-2507',
  runtime: 'embedded', requestKind: 'turn' };
for (const limits of [
  { max_tokens: 1024 }, { max_completion_tokens: 1024 },
  { max_tokens: 1024, max_completion_tokens: 512 },
]) {
  const result = hooks.before_model_request({ ...request, payload: { messages: [], ...limits } }, ctx).payload;
  for (const key of Object.keys(limits)) assert.equal(result[key], 256);
  assert.equal(Object.hasOwn(result, 'max_tokens'), Object.hasOwn(limits, 'max_tokens'));
  assert.equal(Object.hasOwn(result, 'max_completion_tokens'), Object.hasOwn(limits, 'max_completion_tokens'));
}
for (const limits of [{}, { max_completion_tokens: 0 }, { max_tokens: 256, max_completion_tokens: '256' }]) {
  assert.throws(() => hooks.before_model_request({ ...request, payload: { messages: [], ...limits } }, ctx),
    /verified current request/);
}
assert.throws(() => hooks.before_model_request({ ...request,
  payload: { messages: [], tools: [{ type: 'function' }], max_completion_tokens: 256 } }, ctx),
/zero provider-visible tools/);
hooks.agent_end({}, ctx);

const input = { agents: { defaults: {}, entries: { main: {}, grid: {}, hearth: {}, sentinel: {},
  echo: {}, curator: {}, envoy: {} } }, models: { providers: {} }, bindings: [],
plugins: { entries: { 'snfx-board-publisher': { config: { greetingModelRouting: true } } } } };
const release = configureV4(input, { mindUrl: 'http://127.0.0.1:8081/v1',
  voiceUrl: 'http://127.0.0.1:8082/v1', embeddingUrl: 'http://127.0.0.1:8083/v1',
  frontierModel: 'github-copilot/gpt-5.3-codex',
  modelCatalogs: { forge: { models: [{ key: 'github-copilot/gpt-5.3-codex', available: true }] } } });
assert.equal(release.plugins.entries['snfx-board-publisher'].config.greetingModelRouting, false);
assert.equal(release.agents.entries['frost-mind'].model.primary, 'llama/qwen3.8-27b');

const options = { workspace: path.resolve('fixture-workspace'), plugin: path.resolve('fixture-plugin'),
  mindUrl: 'http://127.0.0.1:8081/v1', voiceUrl: 'http://127.0.0.1:8082/v1', port: 18790 };
for (const scope of ['default', 'plugin']) {
  for (const modelRequest of [false, true]) for (const promptModification of [false, true]) {
    const result = createConfig({ ...options, scope, modelRequest, promptModification });
    assert.equal(result.agents.entries['frost-mind'].model.primary, 'llama/qwen3.8-27b');
    assert.deepEqual(result.plugins.entries['greeting-hook-repro'].hooks,
      scope === 'plugin' ? { allowConversationAccess: true, allowModelRequest: modelRequest, allowPromptModification: promptModification } : undefined);
    assert.deepEqual(result.tools.deny, ['*']);
    assert.equal(result.gateway.bind, 'loopback');
  }
}
assert.throws(() => createConfig({ ...options, scope: 'plugin', modelRequest: true,
  promptModification: true, voiceUrl: 'https://public.example/v1' }));
assert.throws(() => createConfig({ ...options, scope: 'plugin', modelRequest: true,
  promptModification: true, port: 18789 }));
(async () => {
  await assertRetiredRunnerDoesNotConnect();
  const { default: plugin } = await import(pathToFileURL(path.resolve(
    'scripts/repro/greeting-hook/plugin/index.mjs')));
  let handler;
  plugin.register({ on(name, fn) { assert.equal(name, 'before_model_resolve'); handler = fn; } });
  const output = [];
  const original = process.stderr.write;
  const originalOverride = process.env.FROST_REPRO_OVERRIDE;
  process.stderr.write = value => { output.push(value); return true; };
  try {
    delete process.env.FROST_REPRO_OVERRIDE;
    assert.deepEqual(handler({ prompt: 'private' }, { agentId: 'frost-mind', trigger: 'user', secret: 'private' }),
      { modelOverride: 'llama-voice/qwen3-4b-instruct-2507' });
    process.env.FROST_REPRO_OVERRIDE = 'split';
    assert.deepEqual(handler({ prompt: 'private' }, { agentId: 'frost-mind', trigger: 'user' }), override);
  } finally {
    process.stderr.write = original;
    if (originalOverride === undefined) delete process.env.FROST_REPRO_OVERRIDE;
    else process.env.FROST_REPRO_OVERRIDE = originalOverride;
  }
  assert.deepEqual(output.map(line => JSON.parse(line)), [
    { agentId: 'frost-mind', trigger: 'user' }, { agentId: 'frost-mind', trigger: 'user' },
  ]);
  console.log('Greeting routing and isolated repro policy controls passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
