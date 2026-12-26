'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Module = require('module');
const http = require('http');
const { EventEmitter, getEventListeners, once } = require('events');
const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const read = file => process.env.MCP_LIFECYCLE_REF
  ? execFileSync('git', ['show', `${process.env.MCP_LIFECYCLE_REF}:${file}`], { cwd: root, encoding: 'utf8' })
  : fs.readFileSync(path.join(root, file), 'utf8');
const server = read('server.js');
const loopModule = new Module(path.join(root, 'lib', 'mcpToolLoop.js'), module);
loopModule.filename = path.join(root, 'lib', 'mcpToolLoop.js');
loopModule.paths = Module._nodeModulePaths(path.join(root, 'lib'));
loopModule._compile(read('lib/mcpToolLoop.js'), loopModule.filename);
const loop = loopModule.exports;
const profiles = require('../lib/capabilityProfiles');
const contract = require('../lib/mcpTelemetryContract');
const client = require('../lib/mcpClient');
const { bindClientAbandonment } = require('../lib/clientAbandonment');
const { responsePolicyDetailsMessage, withResponsePolicyDetails } = require('../lib/aiResponsePolicy');
const silent = { log() {}, warn() {}, error() {} };
const prompt = 'Read the current media library. Give only measured data and source, without changing the library.';
const names = ['postgres__list_schemas', 'media__get_library'];
const catalogue = {
  ok: true,
  tools: names.map(name => ({ name, inputSchema: { type: 'object', properties: {} } })),
  routes: Object.fromEntries(names.map(name => [name, { url: 'https://offline.invalid/mcp' }])),
};
function chunks(text, name) {
  return (async function* () {
    yield 'data: ' + JSON.stringify({ choices: [{
      delta: name ? { tool_calls: [{ index: 0, id: 'call', function: { name, arguments: '{}' } }] } : { content: text },
      finish_reason: name ? 'tool_calls' : 'stop',
    }] }) + '\n\ndata: [DONE]\n\n';
  })();
}
function section(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, 'actual source anchors must exist');
  return source.slice(a, b);
}
function lifecycleHarness(source = server, fetchImpl = async () => {
  throw new Error('unexpected fetch');
}, overrides = {}) {
  const logs = [];
  const helpers = section(source, 'function logMcpLocalLifecycle(', '/**\n * One upstream chat request');
  const upstream = section(source, 'async function mcpUpstreamRequest(', '\nasync function classifyMcpTurn');
  const functions = vm.runInNewContext(helpers + '\n' + upstream
    + '\n({ logMcpLocalLifecycle, bindMcpDownstreamLifecycle, mcpUpstreamRequest })', {
    ...require('../lib/aiChatOptions'),
    fetch: fetchImpl,
    fetchLocalInference: (baseUrl, route, init) => require('../lib/llamaConnection')
      .fetchLocalInference(baseUrl, route, init, {
        fetchImpl, lookupImpl: async () => [{ address: '127.0.0.1' }],
      }),
    getLocalAIBase: () => 'http://127.0.0.1:8080',
    getLocalAIKey: () => '',
    getReasoningEffort: () => 'none',
    mcpUpstreamChunks() { throw new Error('stub should not replace source parser'); },
    console: { log: line => logs.push(line) },
    process: { env: {} },
    TextDecoder,
    ...overrides,
  });
  return { ...functions, logs };
}
function lifecycleRecords(logs, prefix = '[MCP] local transport: ') {
  return logs.filter(line => line.startsWith(prefix))
    .map(line => JSON.parse(line.slice(prefix.length)));
}
let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ok ' + name); }
  catch (error) { failed++; console.error('  FAIL ' + name + '\n' + error.stack); }
}

async function routeCase(trigger) {
  const req = Object.assign(new EventEmitter(), {
    body: { mcp: true, capabilityProfiles: ['media-read'] }, session: {}, aborted: false,
  });
  const frames = [];
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false, destroyed: false, headersSent: false,
    setHeader() {},
    write(frame) { this.headersSent = true; frames.push(frame); },
    end() { this.writableEnded = true; this.emit('finish'); this.emit('close'); },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.jsonBody = value; this.end(); },
  });
  const deadline = new AbortController();
  let models = 0, toolOptions, rpcSignal, release;
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const source = section(server, '  const mcpRequested =', '\n  try {\n    if (provider === \'openai\')');
  const requirement = contract.routedReadToolRequirement({
    mcp: true, requireCapabilityEvidence: true, capabilityProfiles: ['media-read'],
  });
  const modelMessages = [{ role: 'user', content: prompt }];
  const responsePolicyDetails = responsePolicyDetailsMessage(prompt);
  const context = {
    ...profiles, ...contract, ...loop,
    req, res, provider: 'local', model: 'test-model', latestUserText: prompt,
    modelMessages, responsePolicyDetails, withResponsePolicyDetails,
    responseModelMessages: withResponsePolicyDetails(modelMessages, responsePolicyDetails),
    directToolRequirement: requirement, mcpBoundary: { privateMcpAllowed: true },
    instancePresentationSettings: { identity: { userDisplayName: '' } },
    requiredTelemetryPreflight: null, chatRequestSignal: deadline.signal,
    readJSON: () => ({ integrations: {} }), isMcpEnabledFor: () => true,
    resolveMcpTimeoutMs: () => 2000, resolveMcpServers: () => [],
    listMcpToolsCached: async () => catalogue, filterMcpCatalogue: profiles.filterMcpCatalogue,
    buildDirectToolPayload: client.buildDirectToolPayload,
    toOpenAiMcpTool: client.toOpenAiTool,
    bindClientAbandonment, AbortController, AbortSignal, console: silent,
    bindMcpDownstreamLifecycle: lifecycleHarness().bindMcpDownstreamLifecycle,
    stopIfChatRequestEnded() {
      if (!deadline.signal.aborted) return false;
      if (!res.headersSent) res.status(504).json({ error: 'AI service timed out', reason: 'timeout' });
      return true;
    },
    mcpUpstreamRequest: async (_provider, options) => {
      models++;
      assert.ok(!options.signal.aborted, 'must not enter upstream after cancellation');
      return { ok: true, label: 'offline', chunks: models === 1
        ? chunks('', names[1]) : chunks('Measured camera fixture') };
    },
    callMcpTool: async (target, name, args, options) => {
      toolOptions = options;
      return client.callTool(target, name, args, {
        ...options,
        fetchImpl: async (_url, init) => {
          rpcSignal = init.signal;
          entered();
          return new Promise((resolve, reject) => {
            release = () => resolve({ ok: true, text: async () => JSON.stringify({
              jsonrpc: '2.0', result: { content: [{ type: 'text', text: '{"camera":{"connected":true}}' }] },
            }) });
            if (init.signal.aborted) reject(init.signal.reason);
            else init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          });
        },
      });
    },
    mcpContentChunk: text => text,
  };
  const running = vm.runInNewContext('(async () => {' + source + '})()', context);
  try {
    await Promise.race([ready, running.then(() => {
      throw new Error('Chat branch finished before entering the MCP transport');
    })]);
    req.emit('end');
    req.emit('close');
    assert.strictEqual(rpcSignal.aborted, false, 'normal request-body completion is not abandonment');
    if (trigger === 'deadline') deadline.abort(new DOMException('Existing request deadline', 'TimeoutError'));
    if (trigger === 'response-close') { res.destroyed = true; res.emit('close'); }
    if (trigger === 'request-aborted') { req.aborted = true; req.emit('aborted'); }
    if (trigger === 'healthy') {
      assert.ok(toolOptions.signal, 'tool must receive a composed request signal even on healthy completion');
      release();
      await running;
      assert.strictEqual(models, 2);
      assert.strictEqual(toolOptions.signal.aborted, false, 'normal response close must not abort completed work');
      assert.strictEqual(res.writableEnded, true);
      assert.ok(frames.join('').includes('Measured camera fixture'));
    } else {
      assert.ok(toolOptions.signal, 'in-flight MCP transport must receive request cancellation');
      assert.strictEqual(toolOptions.signal.aborted, true);
      assert.strictEqual(rpcSignal.aborted, true, 'actual MCP RPC fetch signal must cancel');
      await running;
      assert.strictEqual(models, 1, 'cancelled tool cannot enter another model round');
      assert.ok(!frames.join('').includes('Measured camera fixture'));
      if (trigger === 'deadline') {
        assert.ok(frames.join('').includes('"reason":"timeout"'));
        assert.ok(frames.join('').includes('[DONE]'));
        assert.strictEqual(res.writableEnded, true);
      }
    }
  } finally {
    release?.();
    await running;
  }
}

async function main() {
  await check('native chat route binds client abandonment and the request deadline', () => {
    const chatStart = server.indexOf("app.post('/api/ai/chat'");
    const nextRoute = server.indexOf("app.post('/api/frost/voice/events'", chatStart + 1);
    assert.ok(chatStart >= 0 && nextRoute > chatStart, 'native chat handler anchors must exist');
    const handler = server.slice(chatStart, nextRoute);
    assert.match(handler, /bindClientAbandonment\(req, res, /);
    assert.match(handler, /AbortSignal\.timeout\(DIRECT_CHAT_TIMEOUT_MS\)/);
    assert.doesNotMatch(handler, /bindMcpDownstreamLifecycle|callMcpTool|runOpenAiToolLoop/);
  });
  await check('already cancelled loops and native batches start no model/tool work', async () => {
    const abort = new AbortController();
    abort.abort();
    let models = 0, tools = 0;
    const outcome = await loop.runOpenAiToolLoop({
      messages: [], tools: [], routes: catalogue.routes, signal: abort.signal,
      requestUpstream: async () => { models++; return { ok: true, chunks: chunks('unwanted') }; },
      callTool: async () => { tools++; }, write() {}, logger: silent,
    });
    await loop.executeToolCalls([{ id: 'call', name: names[1], arguments: '{}' }], {
      routes: catalogue.routes, signal: abort.signal,
      callTool: async () => { tools++; return { ok: true, text: '{}' }; }, logger: silent,
    });
    assert.strictEqual(outcome.reason, 'cancelled');
    assert.strictEqual(models, 0);
    assert.strictEqual(tools, 0);
  });
  await check('cancellation during a tool prevents the next batch member, model round and final synthesis', async () => {
    const abort = new AbortController();
    let models = 0, tools = 0;
    const outcome = await loop.runOpenAiToolLoop({
      messages: [], tools: [], routes: catalogue.routes, signal: abort.signal, maxIterations: 1,
      requestUpstream: async () => { models++; return { ok: true, chunks: chunks('', names[1]) }; },
      callTool: async (_server, _name, _args, options) => {
        assert.strictEqual(options.signal, abort.signal);
        tools++; abort.abort(); return { ok: true, text: '{"measured":true}' };
      },
      write() { assert.fail('no answer may be released after cancellation'); }, logger: silent,
    });
    assert.strictEqual(outcome.reason, 'cancelled');
    assert.strictEqual(models, 1);
    assert.strictEqual(tools, 1);
    const batchAbort = new AbortController();
    let batchCalls = 0;
    await loop.executeToolCalls(names.map((name, id) => ({ id: String(id), name, arguments: '{}' })), {
      routes: catalogue.routes, signal: batchAbort.signal, logger: silent,
      callTool: async () => { batchCalls++; batchAbort.abort(); return { ok: true, text: '{}' }; },
    });
    assert.strictEqual(batchCalls, 1);
  });
  await check('an aborted in-flight tool emits one unknown stage even if it has not settled', async () => {
    const abort = new AbortController();
    const logs = [];
    let release, entered, calls = 0;
    const ready = new Promise(resolve => { entered = resolve; });
    const running = loop.executeToolCalls([
      { id: 'first', name: names[1], arguments: '{}' },
      { id: 'second', name: names[1], arguments: '{}' },
    ], {
      routes: catalogue.routes, signal: abort.signal, runId: 'fixture-turn', timeoutMs: 200,
      logger: { log: line => logs.push(line), warn() {} },
      callTool: async () => {
        calls++;
        entered();
        return new Promise(resolve => { release = resolve; });
      },
    });
    await ready;
    abort.abort();
    let stages = logs.filter(line => line.startsWith('[MCP] stage=tool '));
    let result;
    try {
      assert.strictEqual(stages.length, 1, 'the abort itself emits the stage before settlement');
      assert.match(stages[0], /\bstatus=unknown\b/);
      assert.match(stages[0], /\bcensored=false\b/);
      assert.match(stages[0], /\bbudgetMs=200\b/);
      assert.doesNotMatch(stages[0], /\belapsedMs=/, 'an unfinished await has no completion latency');
    } finally {
      release({ ok: true, text: 'PRIVATE_RESULT' });
      result = await running;
    }
    assert.deepStrictEqual(result, []);
    stages = logs.filter(line => line.startsWith('[MCP] stage=tool '));
    assert.strictEqual(stages.length, 1, 'settlement does not emit a duplicate or claim success');
    assert.strictEqual(calls, 1, 'no second tool is executed');
    assert.doesNotMatch(stages[0], /PRIVATE_RESULT/);
  });
  await check('aborting post-call verification reports unknown, not a verified outcome', async () => {
    const abort = new AbortController();
    const logs = [];
    let release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const running = loop.executeToolCalls([{
      id: 'action', name: 'homeassistant__entity_action',
      arguments: '{"entity_id":"light.fixture","action":"turn_on"}',
    }], {
      routes: { homeassistant__entity_action: { url: 'http://offline.invalid' } },
      knownEntityIds: new Set(['light.fixture']), signal: abort.signal,
      logger: { log: line => logs.push(line), warn() {} },
      callTool: async (_server, name) => {
        if (name === 'homeassistant__entity_action') return { ok: true, text: 'accepted', censored: true };
        entered();
        return new Promise(resolve => { release = resolve; });
      },
    });
    await ready;
    abort.abort();
    release({ ok: true, text: '{"entity_id":"light.fixture","state":"on"}' });
    assert.deepStrictEqual(await running, []);
    const stages = logs.filter(line => line.startsWith('[MCP] stage=tool '));
    assert.strictEqual(stages.length, 1);
    assert.match(stages[0], /\bstatus=unknown\b/);
    assert.match(stages[0], /\belapsedMs=\d+\b/, 'the completed first wrapper has a measured duration');
    assert.match(stages[0], /\bcensored=true\b/, 'known payload redaction remains visible');
  });
  await check('tool abort observers are removed after completion and recovery errors', async () => {
    const signal = new AbortController().signal;
    await loop.executeToolCalls([{ id: 'normal', name: names[1], arguments: '{}' }], {
      routes: catalogue.routes, signal, logger: silent,
      callTool: async () => ({ ok: true, text: '{}' }),
    });
    assert.strictEqual(getEventListeners(signal, 'abort').length, 0);
    let calls = 0;
    const name = 'network__unifi_tool_index';
    await assert.rejects(loop.executeToolCalls([{
      id: 'recovery', name, arguments: '{"category":"health"}',
    }], {
      routes: { [name]: { url: 'http://offline.invalid' } }, signal, timeoutMs: 1000, logger: silent,
      callTool: async () => {
        calls++;
        if (calls === 1) return { ok: true, text: '{"tools":[],"categories":["system"]}' };
        throw new Error('fixture recovery failure');
      },
    }), /fixture recovery failure/);
    assert.strictEqual(getEventListeners(signal, 'abort').length, 0);
  });
  await check('the MCP timeout option is per call, not a shared multi-round deadline', async () => {
    let clock = 0, models = 0;
    const budgets = [];
    const realNow = Date.now;
    try {
      Date.now = () => clock;
      const outcome = await loop.runOpenAiToolLoop({
        messages: [], tools: [], routes: catalogue.routes, timeoutMs: 100, perToolTimeoutMs: 100,
        requestUpstream: async () => {
          models++;
          return { ok: true, chunks: models <= 2 ? chunks('', names[1]) : chunks('Finished') };
        },
        callTool: async (_server, _name, _args, options) => {
          budgets.push(options.timeoutMs);
          clock += 60;
          return { ok: true, text: '{}' };
        },
        write() {}, logger: silent,
      });
      assert.strictEqual(outcome.ok, true);
      assert.deepStrictEqual(budgets, [100, 100]);
      assert.strictEqual(clock, 120, 'two calls can consume more than the nominal per-call timeout');
      assert.strictEqual(models, 3);
    } finally {
      Date.now = realNow;
    }
  });
  await check('an external deadline aborts an in-flight second-batch MCP fetch without replay', async () => {
    const deadline = new AbortController();
    let models = 0, calls = 0, rpcSignal, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const running = loop.runOpenAiToolLoop({
      messages: [], tools: [], routes: catalogue.routes, timeoutMs: 1000, signal: deadline.signal,
      requestUpstream: async () => {
        models++;
        return { ok: true, chunks: chunks('', names[1]) };
      },
      callTool: (server, name, args, options) => client.callTool(server, name, args, {
        ...options,
        fetchImpl: async (_url, init) => {
          calls++;
          if (calls === 1) return { ok: true, text: async () => JSON.stringify({
            jsonrpc: '2.0', result: { content: [{ type: 'text', text: '{}' }] },
          }) };
          rpcSignal = init.signal;
          return new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
            entered();
          });
        },
      }),
      write() {}, logger: silent,
    });
    await ready;
    deadline.abort(new DOMException('Turn deadline', 'TimeoutError'));
    const outcome = await running;
    assert.strictEqual(rpcSignal.aborted, true);
    assert.strictEqual(outcome.reason, 'cancelled');
    assert.strictEqual(calls, 2);
    assert.strictEqual(models, 2, 'no replay or later model round starts');
  });
  await check('the loop cannot interrupt an upstream transport that does not observe the deadline', async () => {
    const deadline = new AbortController();
    let release, settled = false;
    const upstream = new Promise(resolve => { release = resolve; });
    const running = loop.runOpenAiToolLoop({
      messages: [], tools: [], routes: {}, signal: deadline.signal,
      requestUpstream: async () => upstream, callTool: async () => assert.fail('no tool should run'),
      write() {}, logger: silent,
    }).then(result => { settled = true; return result; });
    deadline.abort();
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(settled, false, 'the upstream callback must observe the signal itself');
    release({ ok: true, chunks: chunks('late') });
    assert.strictEqual((await running).reason, 'cancelled');
  });
  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
const completionDeadline = setTimeout(() => {
  console.error('FAIL request lifecycle suite did not settle within its bounded deadline');
  process.exitCode = 1;
}, 30000);
main().then(() => clearTimeout(completionDeadline), error => {
  clearTimeout(completionDeadline);
  console.error(error);
  process.exitCode = 1;
});
