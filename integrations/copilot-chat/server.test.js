'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { createServer, errorPayload } = require('./server');
const { ChatError } = require('./adapter');

const apiToken = 'test-service-token-not-a-real-secret-123456';
const body = { model: 'copilot/test-model', stream: true, messages: [{ role: 'user', content: 'Hello' }] };

async function fixture(t, adapter, extra = {}) {
  const errors = [];
  const server = createServer({ adapter, apiToken, onError: error => errors.push(error), ...extra });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.cancelChats();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options = {}) => fetch(url + path, {
    ...options,
    headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json', ...options.headers },
  });
  return { request, server, errors };
}

test('bearer token is mandatory, and unauthorized requests do not call the adapter', async t => {
  let called = false;
  const { request } = await fixture(t, { listModels: async () => { called = true; } });
  for (const value of ['', 'Bearer wrong', `bearer ${apiToken}`]) {
    const response = await request('/v1/models', { headers: { Authorization: value } });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, 'unauthorized');
  }
  assert.equal(called, false);
  assert.throws(() => createServer({ adapter: {}, apiToken: '' }), /at least 32/);
});

test('models endpoint forwards authenticated catalog and returns explicit failure instead of empty success', async t => {
  let broken = false;
  const { request } = await fixture(t, {
    async listModels() {
      if (broken) throw new ChatError(503, 'copilot_auth_required', 'Login required.');
      return { object: 'list', data: [{ id: 'copilot/test-model', object: 'model', name: 'Test' }] };
    },
  });
  let response = await request('/v1/models');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data[0].id, body.model);
  broken = true;
  response = await request('/v1/models');
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'copilot_auth_required');
});

test('successful stream has OpenAI chunks and success terminal markers only after cleanup', async t => {
  const { request } = await fixture(t, {
    async chat(input, { onDelta }) { assert.deepEqual(input, body); onDelta('Hel'); onDelta('lo'); },
  });
  const response = await request('/v1/chat/completions', { method: 'POST', body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const frames = (await response.text()).trim().split('\n\n').map(frame => frame.slice('data: '.length));
  assert.equal(frames.at(-1), '[DONE]');
  const chunks = frames.slice(0, -1).map(JSON.parse);
  assert.equal(chunks[0].choices[0].delta.role, 'assistant');
  assert.equal(chunks.map(value => value.choices[0].delta.content || '').join(''), 'Hello');
  assert.equal(chunks.at(-1).choices[0].finish_reason, 'stop');
  for (const chunk of chunks) {
    assert.equal(chunk.object, 'chat.completion.chunk');
    assert.equal(chunk.model, body.model);
    assert.equal(chunk.id, chunks[0].id);
    assert.equal(chunk.created, chunks[0].created);
  }
});

test('failure before streaming uses non-2xx JSON; failure after a delta never emits stop or DONE', async t => {
  let partial = false;
  const { request, errors } = await fixture(t, {
    async chat(input, { onDelta }) {
      if (partial) onDelta('Partial');
      throw new ChatError(502, 'runtime_cleanup_failed', 'Cleanup failed.');
    },
  });
  let response = await request('/v1/chat/completions', { method: 'POST', body: JSON.stringify(body) });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, 'runtime_cleanup_failed');
  partial = true;
  response = await request('/v1/chat/completions', { method: 'POST', body: JSON.stringify(body) });
  const text = await response.text();
  assert.match(text, /Partial/);
  assert.match(text, /runtime_cleanup_failed/);
  assert.doesNotMatch(text, /\[DONE\]|"finish_reason":"stop"/);
  assert.equal(errors.length, 2);
});

test('invalid routes, media type, JSON, size and tools fail without SDK calls', async t => {
  let called = false;
  const { request } = await fixture(t, { chat: async () => { called = true; } });
  assert.equal((await request('/unknown')).status, 404);
  assert.equal((await request('/v1/models', { method: 'POST' })).status, 404);
  assert.equal((await request('/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}',
  })).status, 415);
  assert.equal((await request('/v1/chat/completions', { method: 'POST', body: 'invalid' })).status, 400);
  assert.equal((await request('/v1/chat/completions', {
    method: 'POST', body: JSON.stringify({ ...body, tools: [] }),
  })).status, 400);
  // Content-size enforcement uses bytes, not UTF-16 string length.
  const oversized = await request('/v1/chat/completions', {
    method: 'POST', body: JSON.stringify({ ...body, messages: [{ role: 'user', content: '\u00e9'.repeat(70000) }] }),
  });
  assert.equal(oversized.status, 413);
  const excessiveBody = await request('/v1/chat/completions', {
    method: 'POST', body: JSON.stringify({ ...body, messages: [{ role: 'user', content: 'x'.repeat(180000) }] }),
  });
  assert.equal(excessiveBody.status, 413);
  assert.equal(called, false);
});

test('client disconnect cancels SDK operation and releases request slot', async t => {
  let cancelled;
  const aborted = new Promise(resolve => { cancelled = resolve; });
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const { request } = await fixture(t, {
    async chat(input, { signal, onDelta }) {
      onDelta('Partial');
      entered();
      await new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => { cancelled(); reject(signal.reason); }, { once: true });
      });
    },
  });
  const controller = new AbortController();
  const response = await request('/v1/chat/completions', {
    method: 'POST', body: JSON.stringify(body), signal: controller.signal,
  });
  await started;
  const reader = response.body.getReader();
  await reader.read();
  controller.abort();
  await aborted;
});

test('concurrency is bounded and shutdown cancels active requests', async t => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const { request, server } = await fixture(t, {
    async listModels({ signal }) {
      entered();
      return new Promise((resolve, reject) => signal.addEventListener('abort',
        () => reject(signal.reason), { once: true }));
    },
  }, { maxConcurrent: 1 });
  const pending = request('/v1/models');
  await started;
  const busy = await request('/v1/models');
  assert.equal(busy.status, 429);
  assert.equal((await busy.json()).error.code, 'service_busy');
  server.cancelChats();
  const stopping = await pending;
  assert.equal(stopping.status, 503);
  assert.equal((await stopping.json()).error.code, 'service_stopping');
});

test('unexpected transport errors never leak SDK details or tokens to HTTP clients', () => {
  const payload = errorPayload(new Error('secret-token stack trace'));
  assert.equal(payload.error.code, 'copilot_transport_error');
  assert.doesNotMatch(JSON.stringify(payload), /secret-token|stack trace/);
});
