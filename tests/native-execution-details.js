'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { projectExecutionTrace } = require('../lib/nativeExecutionTrace');
const { append } = require('../public/js/native-execution-details');
const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
const { createAgentFabric } = require('../lib/agentFabric');
const { createAgentRouter } = require('../lib/agentRouter');
const { sessionKeyFor } = require('../lib/openclawAgent');
const { METHODS } = require('../lib/openclawConversation');

const taskId = '392d747b-b4b3-4622-97ee-a9e9b86820c1';
const runId = '415f3dde-30b2-4e36-bbd6-edc9aec35c94';
const native = { origin: 'openclaw-native-v1', transport: 'openclaw-chat-v1',
  sessionSeed: 'execution-fixture', sessionKey: sessionKeyFor('execution-fixture'), runId };
const task = { id: taskId, runtime_id: 'openclaw', owner: 'alice', status: 'completed',
  repository_context: { nativeAgent: native } };
const message = (value, run = runId) => ({ ...value, __openclaw: { runId: run } });
const history = { sessionKey: native.sessionKey, sessionId: 'physical-fixture', hasMore: false, messages: [
  message({ role: 'assistant', content: [{ type: 'thinking', thinking: 'PRIVATE_REASONING' },
    { type: 'toolCall', id: 'one', name: 'tool_search', arguments: { query: 'network' } }] }),
  message({ role: 'toolResult', toolCallId: 'one', content: [{ type: 'text', text: 'Found network tool' }] }),
  message({ role: 'assistant', content: [{ type: 'toolCall', id: 'two', name: 'network_read',
    arguments: { resource: 'health', password: 'PRIVATE_PASSWORD' } }] }),
  message({ role: 'toolResult', toolCallId: 'two', isError: true,
    content: [{ type: 'text', text: 'Invalid arguments: operation is required' }] }),
  message({ role: 'assistant', content: [{ type: 'toolCall', id: 'three', name: 'network_read',
    arguments: { operation: 'health' } }] }),
  message({ role: 'toolResult', toolCallId: 'three', content: [{ type: 'text',
    text: '{"health":"good","nested":{"apiKey":"PRIVATE_API_KEY","accessToken":"PRIVATE_ACCESS_TOKEN"}}' }] }),
  message({ role: 'assistant', content: [{ type: 'toolCall', id: 'four', name: 'network_read',
    arguments: { operation: 'devices' } }] }),
  message({ role: 'toolResult', toolCallId: 'four', isError: true, content: [{ type: 'text',
    text: 'Authorization: Bearer PRIVATE_BEARER\n<img src=x onerror=alert(1)>' }] }),
  message({ role: 'toolResult', toolCallId: 'three', content: [{ type: 'text', text: 'FOREIGN_RESULT' }] }, 'other-run'),
  message({ role: 'system', content: 'PRIVATE_SYSTEM_PROMPT' }),
] };

class Node {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  querySelector(selector) {
    return this.children.find(child => child.className === selector.slice(1)) || null;
  }
}
const doc = { createElement: tag => new Node(tag) };
const flush = () => new Promise(resolve => setImmediate(resolve));

async function main() {
  const trace = projectExecutionTrace(history, runId, native.sessionKey);
  assert.equal(trace.status, 'available');
  assert.equal(trace.truncated, false);
  assert.deepEqual(trace.steps.map(s => s.status), ['result_received', 'failed', 'result_received', 'failed']);
  const wire = JSON.stringify(trace);
  for (const privateText of ['PRIVATE_REASONING', 'PRIVATE_SYSTEM_PROMPT', 'PRIVATE_PASSWORD',
    'PRIVATE_API_KEY', 'PRIVATE_ACCESS_TOKEN', 'PRIVATE_BEARER', 'FOREIGN_RESULT']) assert(!wire.includes(privateText), privateText);
  assert(wire.includes('operation is required'));
  assert(wire.includes('<img src=x'));
  assert.throws(() => projectExecutionTrace({ ...history, sessionKey: 'foreign' }, runId, native.sessionKey));
  assert.throws(() => projectExecutionTrace(history, undefined, native.sessionKey));
  assert.equal(projectExecutionTrace(history, 'absent', native.sessionKey).status, 'unavailable');
  assert.equal(projectExecutionTrace({ ...history, hasMore: true }, runId, native.sessionKey).truncated, true);
  const huge = { ...history, messages: Array.from({ length: 100 }, (_, i) =>
    message({ role: 'assistant', content: [{ type: 'toolCall', id: String(i), name: 'bounded',
      arguments: { huge: '😀'.repeat(20000), private_key: 'PRIVATE_KEY' } }] })) };
  const bounded = projectExecutionTrace(huge, runId, native.sessionKey);
  assert(bounded.truncated && bounded.steps.length <= 80);
  assert(Buffer.byteLength(JSON.stringify(bounded)) < 162000);
  assert(!JSON.stringify(bounded).includes('PRIVATE_KEY'));

  const calls = [];
  class GatewayClient {
    constructor(options) { this.options = options; }
    start() { this.options.onHelloOk({ type: 'hello-ok', auth: { role: 'operator',
      scopes: ['operator.read', 'operator.write', 'operator.approvals'] }, features: { methods: METHODS } }); }
    stop() {}
    async request(method, params) {
      calls.push({ method, params });
      assert.equal(method, 'chat.history', 'Expanding details may only read retained history');
      return history;
    }
  }
  const adapter = createOpenClawRuntimeAdapter({ env: { OPENCLAW_GATEWAY_URL: 'ws://fixture',
    OPENCLAW_GATEWAY_PASSWORD: 'fixture' }, clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
  deviceStore: { loadOrCreateDeviceIdentity: () => ({}) } });
  const fabric = createAgentFabric({
    repository: { getTask: async (id, owner) => id === taskId && owner === 'alice' ? task : null },
    adapters: new Map([['openclaw', adapter]]),
  });
  assert.equal((await fabric.readExecutionTrace(taskId, 'bob')).status, 404);
  assert.equal(calls.length, 0, 'Another owner cannot trigger a native history read');
  assert.deepEqual((await fabric.readExecutionTrace(taskId, 'alice')).trace, trace);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, { sessionKey: native.sessionKey, agentId: 'main',
    limit: 200, maxBytes: 262144, toolResultMaxChars: 6000 });
  const router = createAgentRouter({ service: fabric });
  const route = router.stack.find(layer => layer.route?.path === '/tasks/:taskId/execution').route.stack[0].handle;
  const headers = {};
  let result;
  await route({ params: { taskId }, query: { runId: 'other-run', sessionKey: 'foreign' }, session: { username: 'alice' } },
    { set: (k, v) => { headers[k] = v; }, json: value => { result = value; } }, error => { throw error; });
  assert.equal(result.trace.runId, runId, 'Client selectors must not replace the owned native binding');
  assert.match(headers['Cache-Control'], /no-store/);
  const originalNative = task.repository_context.nativeAgent;
  task.repository_context.nativeAgent = { ...native, sessionKey: 'foreign' };
  assert.equal((await fabric.readExecutionTrace(taskId, 'alice')).status, 409);
  task.repository_context.nativeAgent = originalNative;

  let requests = 0;
  let fail = false;
  const metadata = { taskId, runtimeId: 'openclaw', nativeRootResponse: true };
  const node = new Node('div');
  const options = { document: doc, fetch: async (url, settings) => {
    requests++;
    assert.equal(url, '/api/frost/tasks/' + taskId + '/execution');
    assert.equal(settings.cache, 'no-store');
    if (fail) return { ok: false, status: 503 };
    return { ok: true, json: async () => ({ trace }) };
  } };
  const details = append(node, metadata, options);
  assert.equal(details.open, undefined, 'Details start collapsed');
  assert.equal(requests, 0, 'Rendering/reloading a reply cannot delay it with a history read');
  append(node, metadata, options);
  assert.equal(node.children.length, 1);
  details.open = true;
  details.listeners.toggle();
  details.listeners.toggle();
  await flush();
  assert.equal(requests, 1);
  assert.equal(details.children[1].children[1].children.length, 4);
  const maliciousOutput = details.children[1].children[1].children[3].children[4];
  assert(maliciousOutput.textContent.includes('<img src=x'), 'Tool output stays inert text, never HTML');
  details.open = false; details.listeners.toggle();
  details.open = true; details.listeners.toggle();
  assert.equal(requests, 1, 'Already-loaded details do not refetch on reopen');
  fail = true;
  await details.children[1].children[2].listeners.click();
  assert.match(details.children[1].children[0].textContent, /HTTP 503.*retry/);
  fail = false;
  await details.children[1].children[2].listeners.click();
  assert.match(details.children[1].children[0].textContent, /4 recorded operations/);
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  assert(!app.includes('Native root response. Task and descendant status'));
  assert(app.includes('window.SNFXNativeExecutionDetails.append(div, metadata)'));
  assert(app.includes('window.SNFXNativeExecutionDetails.append(taskMessage, {'));
  assert.match(app, /detail: \{ text: latest\.result_summary \}/,
    'Only answer content, not disclosure DOM or tool records, goes to speech');
  console.log('Native activity: exact-run ownership, four operations/two failures, redaction, bounded history, lazy/retry UI, inert output and speech isolation passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
