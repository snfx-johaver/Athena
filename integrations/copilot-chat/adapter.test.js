'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { resolve } = require('node:path');
const { ChatError, catalogue, configuration, createAdapter, validateRequest } = require('./adapter');

const home = resolve(__dirname, 'not-a-live-home');
const body = { model: 'copilot/test-model', stream: true, messages: [{ role: 'user', content: 'Hello' }] };
const tokenEnv = {
  COPILOT_CHAT_AUTH_MODE: 'token',
  COPILOT_CHAT_HOME: home,
  COPILOT_GITHUB_TOKEN: 'github_pat_testfixtureonly',
};
const message = content => ({ type: 'assistant.message', data: { content } });
const delta = content => ({ type: 'assistant.message_delta', data: { deltaContent: content } });
const idle = { type: 'session.idle', data: {} };

function mock({ auth, models, events = [delta('Hello'), message('Hello'), idle], sendError, stopErrors = [] } = {}) {
  const calls = [];
  let listener;
  const session = {
    sessionId: 'mock-session',
    on(fn) { listener = fn; calls.push(['subscribe']); return () => { listener = undefined; calls.push(['unsubscribe']); }; },
    async send(input) {
      calls.push(['send', input]);
      for (const event of events) listener(event);
      if (sendError) throw sendError;
      return 'message-id';
    },
    async abort() { calls.push(['abort']); },
    async disconnect() { calls.push(['disconnect']); },
  };
  const client = {
    async start() { calls.push(['start']); },
    async getAuthStatus() { calls.push(['auth']); return auth || { isAuthenticated: true, authType: 'token' }; },
    async listModels() {
      calls.push(['models']);
      return models === undefined ? [{ id: 'test-model', name: 'Test Model', policy: { state: 'enabled' } }] : models;
    },
    async createSession(config) { calls.push(['create', config]); session.sessionId = config.sessionId; return session; },
    async deleteSession(id) { calls.push(['delete', id]); },
    async stop() { calls.push(['stop']); return stopErrors; },
    async forceStop() { calls.push(['forceStop']); },
  };
  const errors = [];
  const adapter = createAdapter({
    options: configuration(tokenEnv),
    authMode: 'token',
    createClient: options => { calls.push(['client', options]); return client; },
    onError: error => errors.push(error),
  });
  return { adapter, client, session, calls, errors };
}

test('configuration requires explicit mode, home, and token; no credential fallback', () => {
  assert.throws(() => configuration({}), /Choose COPILOT_CHAT_AUTH_MODE/);
  assert.throws(() => configuration({ ...tokenEnv, COPILOT_CHAT_HOME: 'relative' }), /absolute/);
  assert.throws(() => configuration({ ...tokenEnv, COPILOT_GITHUB_TOKEN: '', GH_TOKEN: 'gho_ambient' }), /explicit/);
  assert.throws(() => configuration({ ...tokenEnv, COPILOT_GITHUB_TOKEN: 'ghp_classic' }), /supported/);
  const options = configuration({
    ...tokenEnv, GH_TOKEN: 'ambient', GITHUB_TOKEN: 'ambient',
    GITHUB_COPILOT_API_TOKEN: 'ambient', COPILOT_API_URL: 'https://invalid.test',
    COPILOT_PROVIDER_BASE_URL: 'https://invalid.test', OPENAI_API_KEY: 'ambient',
  });
  assert.equal(options.useLoggedInUser, false);
  assert.equal(options.gitHubToken, tokenEnv.COPILOT_GITHUB_TOKEN);
  assert.equal(options.mode, 'empty');
  assert.equal(options.env.HOME, home);
  assert.equal(options.env.COPILOT_HOME, home);
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GITHUB_COPILOT_API_TOKEN', 'COPILOT_API_URL',
    'COPILOT_PROVIDER_BASE_URL', 'OPENAI_API_KEY', 'COPILOT_GITHUB_TOKEN']) {
    assert.equal(options.env[key], undefined);
  }
  const cli = configuration({ COPILOT_CHAT_AUTH_MODE: 'cli', COPILOT_CHAT_HOME: home, GH_TOKEN: 'ignored' });
  assert.equal(cli.useLoggedInUser, true);
  assert.equal(cli.gitHubToken, undefined);
  assert.throws(() => configuration({ ...tokenEnv, COPILOT_CHAT_AUTH_MODE: 'cli' }), /Unset/);
});

test('real catalog IDs only, disabled policies excluded, invalid/empty catalogs fail', () => {
  assert.deepEqual(catalogue([
    { id: 'model-a', name: 'Model A' },
    { id: 'blocked', name: 'Blocked', policy: { state: 'disabled' } },
    { id: 'unconfigured', name: 'Unconfigured', policy: { state: 'unconfigured' } },
  ]).map(model => model.id), ['copilot/model-a']);
  for (const invalid of [null, {}, [{}], [{ id: 'a', name: 'A', policy: { state: 'invented' } }],
    [{ id: 'a', name: 'A' }, { id: 'a', name: 'A' }]]) {
    assert.throws(() => catalogue(invalid), error => error.code === 'invalid_model_catalog');
  }
  assert.throws(() => catalogue([]), error => error.code === 'no_models_available');
});

test('request rejects tools, attachments, extra parameters, non-streaming and malformed messages', () => {
  assert.equal(validateRequest(body), body);
  for (const invalid of [
    { ...body, tools: [] }, { ...body, temperature: 0 }, { ...body, stream: false },
    { ...body, model: 'test-model' }, { ...body, messages: [] },
    { ...body, messages: [{ role: 'tool', content: 'tool' }] },
    { ...body, messages: [{ role: 'user', content: [] }] },
    { ...body, messages: [{ role: 'user', content: 'Hello', attachments: [] }] },
    { ...body, messages: [{ role: 'assistant', content: 'No user' }] },
    { ...body, messages: [{ role: 'user', content: 'Hello' }, { role: 'system', content: 'Late' }] },
  ]) assert.throws(() => validateRequest(invalid), error => error.status === 400);
  assert.throws(() => validateRequest({
    ...body, messages: [{ role: 'user', content: 'x'.repeat(128 * 1024) }],
  }), error => error.status === 413);
});

test('catalog checks authentication before discovery and stops its runtime', async () => {
  const { adapter, calls } = mock();
  const result = await adapter.listModels();
  assert.deepEqual(result.data.map(model => model.id), ['copilot/test-model']);
  assert.deepEqual(calls.map(call => call[0]), ['client', 'start', 'auth', 'models', 'stop']);
});

test('both auth modes reject unavailable or wrong-source authentication without inference', async () => {
  for (const mode of ['cli', 'token']) {
    for (const auth of [{ isAuthenticated: false }, { isAuthenticated: true, authType: 'gh-cli' },
      { isAuthenticated: true, authType: mode === 'cli' ? 'env' : 'user' }]) {
      const state = mock({ auth });
      const adapter = createAdapter({
        options: configuration(mode === 'cli'
          ? { COPILOT_CHAT_AUTH_MODE: 'cli', COPILOT_CHAT_HOME: home } : tokenEnv),
        authMode: mode, createClient: () => state.client, onError: () => {},
      });
      await assert.rejects(adapter.listModels(), error => error.code === 'copilot_auth_required');
      assert.equal(state.calls.some(call => call[0] === 'models'), false);
      assert.equal(state.calls.at(-1)[0], 'stop');
    }
  }
  const state = mock({ auth: { isAuthenticated: true, authType: 'user' } });
  const adapter = createAdapter({
    options: configuration({ COPILOT_CHAT_AUTH_MODE: 'cli', COPILOT_CHAT_HOME: home }),
    authMode: 'cli', createClient: () => state.client, onError: () => {},
  });
  assert.equal((await adapter.listModels()).data[0].id, body.model);
});

test('stream uses a unique tools-disabled session and finally disconnects, deletes, and stops', async () => {
  const { adapter, calls } = mock();
  const output = [];
  await adapter.chat(body, { onDelta: value => output.push(value) });
  assert.deepEqual(output, ['Hello']);
  const config = calls.find(call => call[0] === 'create')[1];
  assert.match(config.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(config.model, 'test-model');
  assert.deepEqual(config.availableTools, []);
  assert.deepEqual(config.tools, []);
  assert.deepEqual(config.excludedTools, ['*']);
  assert.deepEqual(config.mcpServers, {});
  assert.deepEqual(config.onPermissionRequest({ kind: 'write' }), { kind: 'denied-by-rules', rules: [] });
  for (const option of ['enableConfigDiscovery', 'enableSkills', 'enableFileHooks', 'enableHostGitOperations',
    'enableSessionStore', 'enableGitHubCacheStore', 'enableSessionTelemetry']) assert.equal(config[option], false);
  assert.equal(config.skipCustomInstructions, true);
  assert.equal(config.remoteSession, 'off');
  assert.deepEqual(calls.slice(-4).map(call => call[0]), ['unsubscribe', 'disconnect', 'delete', 'stop']);
  assert.equal(calls.find(call => call[0] === 'delete')[1], config.sessionId);
});

test('system instructions are separate and prior conversation is explicitly serialized context', async () => {
  const { adapter, calls } = mock();
  await adapter.chat({ ...body, messages: [
    { role: 'system', content: 'Be concise.' }, { role: 'user', content: 'First' },
    { role: 'assistant', content: 'Previous response' }, { role: 'user', content: 'Next' },
  ] }, { onDelta: () => {} });
  assert.match(calls.find(call => call[0] === 'create')[1].systemMessage.content, /Be concise/);
  const prompt = calls.find(call => call[0] === 'send')[1].prompt;
  assert.doesNotMatch(prompt, /Be concise/);
  assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)), [
    { role: 'user', content: 'First' }, { role: 'assistant', content: 'Previous response' },
    { role: 'user', content: 'Next' },
  ]);
});

test('missing model or broken catalog never creates a session or substitutes another model', async () => {
  for (const models of [[], [{ id: 'other', name: 'Other' }], [{}]]) {
    const { adapter, calls } = mock({ models });
    await assert.rejects(adapter.chat(body, { onDelta: () => {} }));
    assert.equal(calls.some(call => call[0] === 'create'), false);
    assert.equal(calls.at(-1)[0], 'stop');
  }
});

test('final-message-only response is streamed once; subagent and reasoning text are excluded', async () => {
  const { adapter } = mock({ events: [
    { ...delta('Wrong'), agentId: 'subagent' }, { type: 'assistant.reasoning_delta', data: { deltaContent: 'Private' } },
    message('Final'), idle,
  ] });
  const output = [];
  await adapter.chat(body, { onDelta: value => output.push(value) });
  assert.deepEqual(output, ['Final']);
});

test('empty, aborted, mismatched, malformed, tool-execution, quota, and session errors fail closed', async () => {
  for (const [events, code] of [
    [[idle], 'empty_response'],
    [[message('Hello'), { ...idle, data: { aborted: true } }], 'copilot_aborted'],
    [[delta('Partial'), message('Different'), idle], 'stream_mismatch'],
    [[{ ...delta('x'), data: {} }], 'invalid_stream'],
    [[{ type: 'tool.execution_start', data: {} }], 'tool_policy_violation'],
    [[{ type: 'session.error', data: { errorType: 'quota', message: 'sensitive details' } }], 'copilot_quota_exceeded'],
    [[{ type: 'session.error', data: { errorType: 'authentication' } }], 'copilot_session_error'],
  ]) {
    const { adapter, calls } = mock({ events });
    await assert.rejects(adapter.chat(body, { onDelta: () => {} }), error => error.code === code);
    assert.deepEqual(calls.slice(-4).map(call => call[0]), ['abort', 'disconnect', 'delete', 'stop']);
  }
});

test('send failures and cleanup failures are not converted to successful responses', async () => {
  const sendState = mock({ events: [], sendError: new Error('send failed') });
  await assert.rejects(sendState.adapter.chat(body, { onDelta: () => {} }), /send failed/);
  assert.equal(sendState.calls.some(call => call[0] === 'abort'), true);
  const cleanupState = mock({ stopErrors: [new Error('stop failed')] });
  await assert.rejects(cleanupState.adapter.chat(body, { onDelta: () => {} }),
    error => error.code === 'runtime_cleanup_failed');
  assert.equal(cleanupState.calls.at(-1)[0], 'forceStop');
  assert.deepEqual(cleanupState.errors, [{ code: 'runtime_cleanup_failed' }]);
});

test('timeout and caller cancellation abort, disconnect, delete the session and stop runtime', async () => {
  for (const cancel of [false, true]) {
    const state = mock({ events: [] });
    const adapter = createAdapter({
      options: configuration(tokenEnv), authMode: 'token', timeoutMs: cancel ? 1000 : 20,
      createClient: () => state.client, onError: () => {},
    });
    const controller = new AbortController();
    const started = new Promise(resolve => {
      state.session.send = async () => { resolve(); return 'id'; };
    });
    const pending = adapter.chat(body, { signal: controller.signal, onDelta: () => {} });
    await started;
    if (cancel) controller.abort();
    await assert.rejects(pending, error => error.code === (cancel ? 'request_cancelled' : 'request_timeout'));
    assert.deepEqual(state.calls.slice(-4).map(call => call[0]), ['abort', 'disconnect', 'delete', 'stop']);
  }
});

test('pre-aborted request does not instantiate SDK or access credentials', async () => {
  const { adapter, calls } = mock();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(adapter.listModels({ signal: controller.signal }), error => error.code === 'request_cancelled');
  assert.deepEqual(calls, []);
});

test('cancellation while starting forces owned runtime shutdown', async () => {
  const state = mock();
  const controller = new AbortController();
  state.client.start = () => new Promise(() => {});
  const pending = state.adapter.listModels({ signal: controller.signal });
  controller.abort(new ChatError(499, 'test_cancel', 'Cancelled.'));
  await assert.rejects(pending, error => error.code === 'test_cancel');
  assert.equal(state.calls.at(-1)[0], 'forceStop');
});

test('a late-created cancelled session is aborted and deleted without sending a prompt', async () => {
  const state = mock();
  const controller = new AbortController();
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let release;
  state.client.createSession = config => {
    state.session.sessionId = config.sessionId;
    entered();
    return new Promise(resolve => { release = resolve; });
  };
  const pending = state.adapter.chat(body, { signal: controller.signal, onDelta: () => {} });
  await started;
  controller.abort();
  await assert.rejects(pending, error => error.code === 'request_cancelled');
  release(state.session);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.calls.slice(-3).map(call => call[0]), ['abort', 'disconnect', 'delete']);
  assert.equal(state.calls.some(call => call[0] === 'send'), false);
  assert.deepEqual(state.errors, []);
});

test('failed disconnect still attempts deletion and reports cleanup failure', async () => {
  const state = mock();
  state.session.disconnect = async () => { throw new Error('disconnect failed'); };
  await assert.rejects(state.adapter.chat(body, { onDelta: () => {} }),
    error => error.code === 'session_cleanup_failed');
  assert.equal(state.calls.some(call => call[0] === 'delete'), true);
  assert.deepEqual(state.errors, [{ code: 'session_cleanup_failed' }]);
});

test('a terminal session error suppresses any subsequent deltas or idle success', async () => {
  const state = mock({ events: [
    { type: 'session.error', data: { errorType: 'authentication' } },
    delta('must not stream'), message('must not stream'), idle,
  ] });
  const output = [];
  await assert.rejects(state.adapter.chat(body, { onDelta: value => output.push(value) }),
    error => error.code === 'copilot_session_error');
  assert.deepEqual(output, []);
});
