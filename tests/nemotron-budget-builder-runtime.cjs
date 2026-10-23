'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { patchRelease } = require('../integrations/openclaw/upgrade-runtime.cjs');

const root = process.argv[2] && path.resolve(process.argv[2]);
if (!root) throw new Error('Pass the extracted pristine OpenClaw 2026.10.6 application root');

const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
assert.equal(packageInfo.version, '2026.10.6');
const directory = path.join(root, 'node_modules', '@openclaw', 'ai', 'dist');
const managedFile = path.join(directory, 'openai-completions-transport-BV-OXX85.mjs');
const temporaryFiles = [];

function writeTestModule(source, suffix) {
  const file = path.join(directory, `snfx-budget-qualifier-${process.pid}-${suffix}.mjs`);
  fs.writeFileSync(file, `${source}\nexport { buildOpenAICompletionsRequest as __qualifierBuildRequest, estimateOpenAICompletionsInputTokens as __qualifierEstimate };\n`);
  temporaryFiles.push(file);
  return pathToFileURL(file).href;
}

function loadFunction(file, name, bindings) {
  const source = fs.readFileSync(path.join(directory, file), 'utf8');
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('//#endregion', start);
  assert.ok(start >= 0 && end > start, `Pinned compiled ${name} function must exist`);
  return vm.compileFunction(`${source.slice(start, end)}\nreturn ${name};`,
    Object.keys(bindings))(...Object.values(bindings));
}

function toolContext(text) {
  return {
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    tools: [{ name: 'fixture', description: 'Offline fixture tool',
      parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }],
  };
}

function outputTokens(params) {
  return params.max_completion_tokens ?? params.max_tokens;
}

function requestBody(input, init) {
  return input instanceof Request ? input.clone().text() : Promise.resolve(init.body);
}

function makeFetch(count, expectedBody) {
  let tokenizations = 0;
  let completions = 0;
  const fetch = async (input, init = {}) => {
    const requestUrl = new URL(input instanceof Request ? input.url : input);
    if (requestUrl.pathname.endsWith('/tokenize')) {
      tokenizations++;
      const payload = JSON.parse(await requestBody(input, init));
      assert.equal(payload.stream, false);
      assert.equal(payload.chat_template_kwargs.enable_thinking, true);
      assert.equal(payload.tools[0].function.name, 'fixture');
      return Response.json({ count, max_model_len: 32768, tokens: Array(count).fill(1) });
    }
    completions++;
    assert.equal(await requestBody(input, init), expectedBody);
    return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch, getCounts: () => ({ tokenizations, completions }) };
}

function clientBindings(model, fetch, withNemotronExactBudget) {
  return {
    withNemotronExactBudget,
    OpenAI: class { constructor(config) { this.fetch = config.fetch; } },
    getAiTransportHost: () => ({
      buildModelFetch: () => fetch,
      resolveOpenAIStrictToolSetting: () => undefined,
    }),
    isCloudflareProvider: () => false,
    resolveOpenAIClientBaseUrl: (_model, url) => url,
    resolveProviderTransportTurnState: () => undefined,
    randomUUID: () => 'offline-qualifier',
    resolveOpencodeSessionHeaders: () => ({}),
    filterProviderTurnHeadersForExplicitOpencodeSession: () => ({}),
    createSseDoneDetector: () => ({ observe: () => {}, finish: () => {}, sawDone: () => true }),
    buildGuardedModelFetch: () => fetch,
    notifyLlmRequestActivity: () => {},
    buildOpenAICompletionsClientConfig: () => ({ baseURL: model.baseUrl }),
    buildOpenAIClientHeaders: () => ({}),
    resolvePromptCacheKey: () => undefined,
    buildOpenAISdkClientOptions: () => ({}),
  };
}

async function verifyClient({ managed, model, params, directory, count }) {
  const { withNemotronExactBudget } = await import(pathToFileURL(
    path.join(directory, 'snfx-nemotron-exact-fetch.mjs')).href);
  const body = JSON.stringify(params);
  const mock = makeFetch(count, body);
  const bindings = clientBindings(model, mock.fetch, withNemotronExactBudget);
  const create = managed
    ? loadFunction('openai-completions-transport-BV-OXX85.mjs',
      'createManagedCompletionsClient', bindings)
    : loadFunction('provider-transport-turn-state-O5JWdUL4.mjs',
      'createOpenAIProviderClient', bindings);
  const client = managed
    ? create(model, {}, {}, 'fixture', 'none').client
    : create(model, 'fixture', {});
  const response = await client.fetch(`${model.baseUrl}/chat/completions`,
    { method: 'POST', body });
  await response.text();
  assert.deepEqual(mock.getCounts(), {
    tokenizations: 1,
    completions: count + outputTokens(params) <= 32768 ? 1 : 0,
  });
  assert.equal(response.status, count + outputTokens(params) <= 32768 ? 200 : 400);
}

(async () => {
  try {
    const pristineSource = fs.readFileSync(managedFile, 'utf8');
    const pristineUrl = writeTestModule(pristineSource, 'pristine');
    patchRelease(root);
    const patchedUrl = writeTestModule(fs.readFileSync(managedFile, 'utf8'), 'patched');

    const host = await import(pathToFileURL(path.join(directory, 'host-CIzdzpBn.mjs')).href);
    let capabilityCalls = 0;
    host.t({
      resolveProviderRequestCapabilities: ({ api, capability, transport }) => {
        if (api !== undefined) {
          capabilityCalls++;
          assert.equal(api, 'openai-completions');
          assert.equal(capability, 'llm');
          assert.equal(transport, 'stream');
        }
        return {
          endpointClass: 'custom',
          knownProviderFamily: '',
          supportsNativeStreamingUsageCompat: false,
          supportsOpenAICompletionsStreamingUsageCompat: false,
          usesExplicitProxyLikeEndpoint: true,
          allowsAnthropicServiceTier: false,
        };
      },
    });
    const pristine = await import(pristineUrl);
    const patched = await import(patchedUrl);
    const compatModule = await import(pathToFileURL(
      path.join(directory, 'openai-completions-compat-CpeOT7jH.mjs')).href);
    const model = {
      api: 'openai-completions',
      provider: 'vllm',
      id: 'nemotron',
      baseUrl: 'http://127.0.0.1:12345/v1',
      maxTokens: 8192,
      contextWindow: 32768,
      contextTokens: 32768,
      reasoning: true,
      input: ['text'],
      compat: { thinkingFormat: 'qwen-chat-template' },
    };
    const options = { maxTokens: 8192, reasoning: 'high' };
    const small = pristine.s(model, toolContext('x'), options);
    const targetEstimate = 31920;
    let low = 1, high = 110000, textLength;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const payload = { ...small, messages: [{ ...small.messages[0], content: 'x'.repeat(middle) }] };
      const estimate = pristine.__qualifierEstimate(payload);
      if (estimate === targetEstimate) {
        textLength = middle;
        break;
      }
      if (estimate < targetEstimate) low = middle + 1;
      else high = middle - 1;
    }
    assert.ok(textLength, 'Compiled estimator must produce the measured 31920-token heuristic estimate');

    const context = toolContext('x'.repeat(textLength));
    const pristineParams = pristine.s(model, context, options);
    const managedParams = patched.s(model, context, options);
    assert.equal(pristine.__qualifierEstimate(pristineParams), 31920);
    assert.equal(outputTokens(pristineParams), 847,
      'Pristine compiled managed builder must reproduce the measured 31920 -> 847 clamp');
    assert.equal(outputTokens(managedParams), 8192,
      'Patched compiled managed Nemotron builder must retain the configured 8192 output ceiling');
    assert.equal(managedParams.chat_template_kwargs.enable_thinking, true);
    assert.equal(managedParams.tools[0].function.name, 'fixture');

    const directCompat = compatModule.i(model);
    const directParams = patched.__qualifierBuildRequest(model, context,
      { ...options, reasoningEffort: 'high' }, { mode: 'direct', compat: directCompat });
    assert.equal(outputTokens(directParams), 8192,
      'The pinned native direct builder does not run the managed heuristic clamp');

    for (const otherModel of [
      { ...model, id: 'other' },
      { ...model, provider: 'other' },
    ]) {
      assert.equal(outputTokens(patched.s(otherModel, context, options)), 847,
        'Non-target managed requests must retain native heuristic clamping');
    }

    await verifyClient({
      managed: true, model, params: managedParams, directory, count: 24481,
    });
    await verifyClient({
      managed: true, model, params: managedParams, directory, count: 24577,
    });
    await verifyClient({
      managed: false, model, params: directParams, directory, count: 24577,
    });
    assert.ok(capabilityCalls >= 6, 'Compiled builder must use the configured native endpoint capability');
    console.log('Pinned compiled budget qualifier: managed 31920/847 -> 8192; other managed paths clamp; actual clients accept 24481+8192 and reject 24577+8192 before completion. Direct builder has no heuristic clamp; its patched client rejects exact overflow.');
  } finally {
    for (const file of temporaryFiles) fs.rmSync(file, { force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
