'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const directory = process.argv[2];
if (!directory) throw new Error('Pass the patched installed @openclaw/ai/dist directory');

function load(file, name, bindings) {
  const source = fs.readFileSync(path.join(directory, file), 'utf8');
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('//#endregion', start);
  assert.ok(start >= 0 && end > start, 'Installed client function must be present');
  return vm.compileFunction(`${source.slice(start, end)}\nreturn ${name};`,
    Object.keys(bindings))(...Object.values(bindings));
}

(async () => {
  const { withNemotronExactBudget } = await import(pathToFileURL(
    path.join(directory, 'snfx-nemotron-exact-fetch.mjs')).href);
  for (const managed of [false, true]) {
    for (const { count, requestInput } of [
      { count: 24576, requestInput: false }, { count: 24577, requestInput: false },
      { count: 24576, requestInput: true }, { count: 24577, requestInput: true },
    ]) {
      let completions = 0, tokenizations = 0, observed = 0;
      const model = { api: 'openai-completions', provider: 'vllm', id: 'nemotron',
        maxTokens: 8192, contextWindow: 32768, baseUrl: 'http://127.0.0.1:12345/v1' };
      const body = JSON.stringify({ model: 'nemotron', max_tokens: 8192, stream: true,
        messages: [{ role: 'user', content: 'fixture' }],
        tools: [{ type: 'function', function: { name: 'fixture', parameters: {} } }],
        chat_template_kwargs: { enable_thinking: true } });
      const fetch = async (url, init) => {
        if (!(url instanceof Request) && new URL(url).pathname === '/tokenize') {
          tokenizations++;
          const payload = JSON.parse(init.body);
          assert.equal(payload.chat_template_kwargs.enable_thinking, true);
          assert.equal(payload.stream, false);
          assert.equal(payload.tools[0].function.name, 'fixture');
          return Response.json({ count, max_model_len: 32768, tokens: Array(count).fill(1) });
        }
        completions++;
        assert.equal(url instanceof Request ? await url.text() : init.body, body);
        return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      };
      const bindings = {
        withNemotronExactBudget,
        OpenAI: class { constructor(config) { this.fetch = config.fetch; } },
        getAiTransportHost: () => ({ buildModelFetch: () => fetch }),
        isCloudflareProvider: () => false,
        resolveOpenAIClientBaseUrl: (_model, url) => url,
        resolveProviderTransportTurnState: () => undefined,
        randomUUID: () => 'offline-fixture',
        resolveOpencodeSessionHeaders: () => ({}),
        filterProviderTurnHeadersForExplicitOpencodeSession: () => ({}),
        createSseDoneDetector: () => ({
          observe: () => { observed++; }, finish: () => {}, sawDone: () => observed > 0,
        }),
        buildGuardedModelFetch: () => fetch,
        notifyLlmRequestActivity: () => {},
        buildOpenAICompletionsClientConfig: () => ({ baseURL: model.baseUrl }),
        buildOpenAIClientHeaders: () => ({}),
        resolvePromptCacheKey: () => undefined,
        buildOpenAISdkClientOptions: () => ({}),
      };
      const create = managed
        ? load('openai-completions-transport-BV-OXX85.mjs', 'createManagedCompletionsClient', bindings)
        : load('provider-transport-turn-state-O5JWdUL4.mjs', 'createOpenAIProviderClient', bindings);
      const client = managed ? create(model, {}, {}, 'fixture', 'none').client : create(model, 'fixture', {});
      const endpoint = `${model.baseUrl}/chat/completions`;
      const response = requestInput
        ? await client.fetch(new Request(endpoint, { method: 'POST', body }))
        : await client.fetch(endpoint, { method: 'POST', body });
      await response.text();
      assert.equal(tokenizations, 1);
      assert.equal(response.status, count === 24576 ? 200 : 400);
      assert.equal(completions, count === 24576 ? 1 : 0);
      assert.equal(observed, managed && count === 24576 ? 1 : 0,
        'Tokenizer JSON must bypass the completion SSE detector');
    }
  }
  const { t: buildManagedFetch } = await import(pathToFileURL(path.resolve(directory,
    '../../../../dist/provider-transport-fetch-Cajno6BB.mjs')).href);
  let tokenizations = 0, completions = 0;
  const server = http.createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const payload = JSON.parse(raw);
    if (request.url === '/tokenize') {
      tokenizations++;
      assert.equal(payload.stream, false);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ count: 18, max_model_len: 32768, tokens: Array(18).fill(1) }));
    } else {
      completions++;
      assert.equal(payload.stream, true);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: [DONE]\n\n');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const model = { api: 'openai-completions', provider: 'vllm', id: 'nemotron',
      maxTokens: 8192, contextWindow: 32768, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
    const fetch = buildManagedFetch(model, undefined, { onSseComment: () => {} });
    const response = await withNemotronExactBudget(model, fetch, fetch)(
      new Request(`${model.baseUrl}/chat/completions`, { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'nemotron', messages: [{ role: 'user', content: 'fixture' }],
          max_tokens: 8192, stream: true }) }));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'data: [DONE]\n\n');
    assert.equal(tokenizations, 1);
    assert.equal(completions, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  console.log('Installed upgrade transports: both client paths enforce exact boundary and overflow; tokenizer bypasses SSE.');
})().catch(error => { console.error(error); process.exitCode = 1; });
