'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Module = require('module');
const http = require('http');
const { EventEmitter, once } = require('events');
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
  await check('direct Chat response lifecycle is wired at the handler boundary (MUST-FAIL removal)', () => {
    const chatStart = server.indexOf("app.post('/api/ai/chat'");
    const nextRoute = server.indexOf("\napp.post('/api/ai/", chatStart + 1);
    assert.ok(chatStart >= 0 && nextRoute > chatStart, 'actual direct Chat handler anchors must exist');
    const handler = server.slice(chatStart, nextRoute);
    const binding = 'bindMcpDownstreamLifecycle(res, req.id);';
    assert.ok(handler.includes(binding), 'direct Chat must correlate downstream lifecycle with its request id');
    assert.ok(!server.slice(0, chatStart).includes(binding),
      'the observer must not be accidentally wired only to an unrelated route');
    const mutant = handler.replace(binding, '');
    assert.notStrictEqual(mutant, handler, 'observer-removal mutation anchor is active');
    assert.throws(() => assert.ok(mutant.includes(binding)), assert.AssertionError,
      'observer-removal mutant must violate the route wiring assertion');
  });
  await check('local MCP fetch and body lifecycle logs bounded request-correlated outcomes only', async () => {
    const payload = new TextEncoder().encode('synthetic SSE frame');
    const harness = lifecycleHarness(server, async (_url, init) => {
      assert.strictEqual(init.signal, requestSignal, 'the existing cancellation signal is forwarded unchanged');
      return {
        ok: true, status: 200,
        body: { getReader: () => ({
          async read() { return { done: false, value: payload }; },
          async cancel() {},
        }) },
      };
    }, {
      getLocalAIKey: () => 'PRIVATE_CREDENTIAL',
      getLocalAIBase: () => 'http://PRIVATE_URL_TOKEN.invalid',
    });
    const controller = new AbortController();
    const requestSignal = controller.signal;
    const upstream = await harness.mcpUpstreamRequest('local', {
      model: 'qwen3.8:27b-q4_K_M', messages: [{ role: 'user', content: 'PRIVATE_PROMPT PRIVATE_ARGUMENT' }],
      int: {}, signal: requestSignal, requestId: 'request-123', requestIndex: 3,
    });
    const iterator = upstream.chunks[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return();
    const records = lifecycleRecords(harness.logs);
    assert.deepStrictEqual(records.map(record => record.event),
      ['fetch_start', 'headers', 'body_cancel']);
    assert.ok(records.every(record => record.requestId === 'request-123' && record.requestIndex === 3
      && record.at && Number.isFinite(Date.parse(record.at))));
    const allowedFields = new Set([
      'requestId', 'requestIndex', 'attempt', 'event', 'at', 'elapsedMs', 'status', 'outcome',
    ]);
    assert.ok(records.every(record => Object.keys(record).every(key => allowedFields.has(key))));
    assert.strictEqual(records[1].status, 200);
    assert.strictEqual(records[2].outcome, 'cancelled');
    assert.ok(!/PRIVATE_(?:PROMPT|ARGUMENT|CREDENTIAL|URL_TOKEN)/.test(harness.logs.join('')));

    let reads = 0;
    const completed = lifecycleHarness(server, async () => ({
      ok: true, status: 200, body: { getReader: () => ({
        async read() {
          reads += 1;
          return reads === 1
            ? { done: false, value: payload }
            : { done: true, value: undefined };
        },
        async cancel() {},
      }) },
    }));
    const completeResponse = await completed.mcpUpstreamRequest('local', {
      model: 'qwen3.8:27b-q4_K_M', messages: [], int: {}, requestId: 'request-complete', requestIndex: 4,
    });
    for await (const _ of completeResponse.chunks) { /* drain the synthetic body */ }
    assert.deepStrictEqual(lifecycleRecords(completed.logs).map(record => record.event),
      ['fetch_start', 'headers', 'body_complete']);
    passed++;
    console.log('  ok local fetch/body completion and cancellation carry request correlation without prompt payload');
  });
  await check('local MCP logs distinguish fetch rejection, headers, body read error and cancellation without error text', async () => {
    const fetchFailure = lifecycleHarness(server, async () => { throw new Error('PRIVATE_FETCH_ERROR'); });
    await assert.rejects(() => fetchFailure.mcpUpstreamRequest('local', {
      model: 'qwen3.8:27b-q4_K_M', messages: [], int: {}, requestId: 'fetch-fail', requestIndex: 1,
    }));
    const fetchRecords = lifecycleRecords(fetchFailure.logs);
    assert.deepStrictEqual(fetchRecords.map(record => record.event), ['fetch_start', 'fetch_error']);
    assert.strictEqual(fetchRecords[1].outcome, 'error');
    assert.ok(!fetchFailure.logs.join('').includes('PRIVATE_FETCH_ERROR'));

    const controller = new AbortController();
    let fetchEntered;
    const fetchStarted = new Promise(resolve => { fetchEntered = resolve; });
    const abortedFetch = lifecycleHarness(server, async (_url, init) => {
      assert.strictEqual(init.signal, controller.signal);
      fetchEntered();
      return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('PRIVATE_ABORT_DETAIL'), { name: 'AbortError' }));
      }, { once: true }));
    });
    const abortRequest = abortedFetch.mcpUpstreamRequest('local', {
      model: 'qwen3.8:27b-q4_K_M', messages: [], int: {}, signal: controller.signal,
      requestId: 'fetch-abort', requestIndex: 2,
    });
    await fetchStarted;
    controller.abort();
    await assert.rejects(() => abortRequest);
    assert.strictEqual(lifecycleRecords(abortedFetch.logs)[1].outcome, 'aborted');
    assert.ok(!abortedFetch.logs.join('').includes('PRIVATE_ABORT_DETAIL'));

    const bodyFailure = lifecycleHarness(server, async () => ({
      ok: true, status: 200, body: { getReader: () => ({
        async read() { throw new Error('PRIVATE_BODY_ERROR'); },
        async cancel() {},
      }) },
    }));
    const response = await bodyFailure.mcpUpstreamRequest('local', {
      model: 'qwen3.8:27b-q4_K_M', messages: [], int: {}, requestId: 'body-fail', requestIndex: 4,
    });
    await assert.rejects(async () => { for await (const _ of response.chunks) { /* no payload */ } });
    const bodyRecords = lifecycleRecords(bodyFailure.logs);
    assert.deepStrictEqual(bodyRecords.map(record => record.event), ['fetch_start', 'headers', 'body_error']);
    assert.strictEqual(bodyRecords[2].outcome, 'error');
    assert.ok(!bodyFailure.logs.join('').includes('PRIVATE_BODY_ERROR'));

    const rejectedHttp = lifecycleHarness(server, async () => ({
      ok: false, status: 503, body: null,
    }));
    const rejectedResponse = await rejectedHttp.mcpUpstreamRequest('local', {
      model: 'qwen3.8:27b-q4_K_M', messages: [], int: {}, requestId: 'http-fail', requestIndex: 5,
    });
    assert.strictEqual(rejectedResponse.ok, false);
    assert.deepStrictEqual(lifecycleRecords(rejectedHttp.logs).map(record => record.event),
      ['fetch_start', 'headers', 'body_not_read']);
    assert.strictEqual(lifecycleRecords(rejectedHttp.logs)[1].status, 503);
    assert.strictEqual(lifecycleRecords(rejectedHttp.logs)[2].outcome, 'http_error');

    const retryStatuses = [400, 200];
    const compatibilityRetry = lifecycleHarness(server, async () => {
      const status = retryStatuses.shift();
      return status === 400
        ? { ok: false, status, body: null }
        : { ok: true, status, body: { getReader: () => ({
          async read() { return { done: true }; }, async cancel() {},
        }) } };
    });
    const retryResponse = await compatibilityRetry.mcpUpstreamRequest('local', {
      model: 'qwen3.8:27b-q4_K_M', messages: [], int: {}, requestId: 'retry', requestIndex: 7,
    });
    assert.strictEqual(retryResponse.ok, true);
    for await (const _ of retryResponse.chunks) { /* drain the retried response */ }
    const retryRecords = lifecycleRecords(compatibilityRetry.logs);
    assert.deepStrictEqual(retryRecords.map(record => [record.attempt, record.event]), [
      [1, 'fetch_start'], [1, 'headers'], [1, 'body_not_read'],
      [2, 'fetch_start'], [2, 'headers'], [2, 'body_complete'],
    ]);

    const missingBody = lifecycleHarness(server, async () => ({ ok: true, status: 200, body: null }));
    const missingBodyResponse = await missingBody.mcpUpstreamRequest('local', {
      model: 'qwen3.8:27b-q4_K_M', messages: [], int: {}, requestId: 'missing-body', requestIndex: 6,
    });
    await assert.rejects(async () => { for await (const _ of missingBodyResponse.chunks) { /* no payload */ } });
    assert.deepStrictEqual(lifecycleRecords(missingBody.logs).map(record => record.event),
      ['fetch_start', 'headers', 'body_error']);
    assert.strictEqual(lifecycleRecords(missingBody.logs)[2].outcome, 'error');
    passed++;
    console.log('  ok HTTP/fetch/body failures and cancellation are typed without arbitrary error messages');
  });
  await check('downstream response reports exactly one finish-or-close classification', async () => {
    const harness = lifecycleHarness();
    const completed = Object.assign(new EventEmitter(), {
      statusCode: 200, headersSent: true, writableFinished: true,
    });
    harness.bindMcpDownstreamLifecycle(completed, 'response-finished');
    completed.emit('finish');
    completed.emit('close');
    const closed = Object.assign(new EventEmitter(), {
      statusCode: 200, headersSent: true, writableFinished: false,
    });
    harness.bindMcpDownstreamLifecycle(closed, 'response-closed');
    closed.emit('close');
    closed.emit('finish');
    const records = harness.logs.filter(line => line.startsWith('[MCP] downstream transport: '))
      .map(line => JSON.parse(line.slice('[MCP] downstream transport: '.length)));
    assert.deepStrictEqual(records.map(record => [record.requestId, record.outcome]), [
      ['response-finished', 'finished'], ['response-closed', 'closed_before_finish'],
    ]);
    assert.ok(records.every(record => record.at && Number.isFinite(Date.parse(record.at))));
    passed++;
    console.log('  ok downstream close and finish are correlated, classified and terminally deduplicated');
  });
  await check('MUST-FAIL controls detect removed request correlation and sensitive lifecycle details', async () => {
    const helperEnd = '/**\n * One upstream chat request';
    const originalHelpers = section(server, 'function logMcpLocalLifecycle(', helperEnd);
    const mutations = [
      {
        name: 'dropped request id',
        source: originalHelpers.replace('requestId: safeRequestId,', 'requestId: null,'),
        details: {},
        assertion(record, output) {
          assert.strictEqual(record.requestId, 'must-correlate');
          assert.ok(!output.includes('PRIVATE_DETAIL'));
        },
      },
      {
        name: 'raw error message',
        source: originalHelpers.replace('event,\n    at:', 'event,\n    message: details.message,\n    at:'),
        details: { message: 'PRIVATE_DETAIL' },
        assertion(record, output) {
          assert.strictEqual(record.requestId, 'must-correlate');
          assert.ok(!output.includes('PRIVATE_DETAIL'));
        },
      },
    ];
    for (const mutation of mutations) {
      assert.notStrictEqual(mutation.source, originalHelpers, `${mutation.name} mutation anchor is active`);
      const logs = [];
      const mutant = vm.runInNewContext(mutation.source + '\nlogMcpLocalLifecycle', {
        console: { log: line => logs.push(line) }, Date,
      });
      mutant('must-correlate', 1, 1, 'fetch_error', mutation.details);
      const record = lifecycleRecords(logs)[0];
      assert.throws(() => mutation.assertion(record, logs.join('')), assert.AssertionError,
        `${mutation.name} mutant must violate the production assertion`);
    }
    passed++;
    console.log('  ok MUST-FAIL mutants prove correlation and privacy assertions reject regressions');
  });
  await check('actual deployed classifier maps media and database reads to their own profiles, not prompt keywords', async () => {
    const source = section(server, 'async function classifyMcpTurn(', '\nasync function classifyHomeAssistantTurn');
    for (const [name, expected] of [[names[0], 'infrastructure-read'], [names[1], 'media-read']]) {
      const classify = vm.runInNewContext(source + '\nclassifyMcpTurn', {
        ...profiles, ...contract, ...loop, toRoutingOpenAiTool: client.toRoutingOpenAiTool,
        mcpUpstreamRequest: async () => ({ ok: true, chunks: chunks('', name) }),
      });
      const decision = await classify('local', 'test', prompt, {}, catalogue, new AbortController().signal);
      assert.strictEqual(Array.from(decision.capabilityProfiles).join(), expected);
    }
    const media = profiles.filterMcpCatalogue(catalogue, ['media-read']);
    assert.deepStrictEqual(media.tools.map(tool => tool.name), [names[1]]);
    assert.strictEqual(contract.createRoutedReadEvidence(media.tools).observe(names[0], {},
      { ok: true, text: '{"measured":true}' }), false, 'a database read outside Media cannot qualify');
    assert.deepStrictEqual(
      contract.routedReadToolRequirement({ mcp: true, requireCapabilityEvidence: true,
        capabilityProfiles: ['media-read'] }).namespaces, ['media']);
  });
  for (const trigger of ['deadline', 'response-close', 'request-aborted', 'healthy']) {
    await check('actual Chat MCP branch propagates ' + trigger + ' to real RPC without replay', () => routeCase(trigger));
  }
  await check('required catalogue preflight honors the existing request deadline without starting a model', async () => {
    const source = section(server, '  const connectorRequirement = connectorTelemetryToolRequirement(',
      '\n  const providerSettings');
    const deadline = new AbortController();
    let signal, status, frames = 0;
    const res = {
      destroyed: false, setHeader() {}, write() { frames++; }, end() {},
      status(value) { status = value; return this; }, json(value) { assert.strictEqual(value.reason, 'timeout'); },
    };
    await vm.runInNewContext('(async () => {' + source + '})()', {
      ...contract, ...profiles, ...require('../lib/unifiOpenclaw'), AbortController, AbortSignal,
      latestUserText: prompt, conversationOnly: false, mcpBoundary: { privateMcpAllowed: true },
      req: { body: { mcp: true, requireCapabilityEvidence: true, capabilityProfiles: ['media-read'] } },
      res, provider: 'local', readJSON: () => ({ integrations: {} }),
      isMcpEnabledFor: () => true, resolveMcpTimeoutMs: () => 2000, resolveMcpServers: () => [],
      bindClientAbandonment: () => () => {}, chatRequestSignal: deadline.signal,
      listMcpToolsCached: async (_servers, options) => {
        signal = options.signal;
        deadline.abort();
        return { ok: false, reason: 'cancelled', tools: [] };
      },
      stopIfChatRequestEnded: () => {
        if (!deadline.signal.aborted) return false;
        res.status(504).json({ reason: 'timeout' });
        return true;
      },
    });
    assert.strictEqual(signal.aborted, true);
    assert.strictEqual(status, 504);
    assert.strictEqual(frames, 0, 'deadline cannot masquerade as an empty evidence response');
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
  await check('real HTTP response abandonment cancels the in-flight MCP transport, not normal body completion', async () => {
    const branch = section(server, '  const mcpRequested =', '\n  try {\n    if (provider === \'openai\')');
    const binding = section(branch, '      const abort = new AbortController();', '\n      const rawCatalogue');
    let entered, release, rpcSignal, requestSignal, result, serverError;
    const ready = new Promise(resolve => { entered = resolve; });
    let finished;
    const done = new Promise(resolve => { finished = resolve; });
    let models = 0;
    const httpServer = http.createServer(async (req, res) => {
      try {
        req.resume();
        await once(req, 'end');
        const bound = vm.runInNewContext('(function () {' + binding
          + '\nreturn { mcpSignal, unbindClientAbandonment }; })()', {
          req, res, bindClientAbandonment, AbortController, AbortSignal,
          chatRequestSignal: new AbortController().signal,
        });
        requestSignal = bound.mcpSignal;
        try {
          result = await loop.runOpenAiToolLoop({
            messages: [], tools: [], routes: catalogue.routes, signal: requestSignal,
            requestUpstream: async () => { models++; return { ok: true, chunks: chunks('', names[1]) }; },
            callTool: async (target, name, args, options) => client.callTool(target, name, args, {
              ...options, timeoutMs: 2000,
              fetchImpl: async (_url, init) => {
                rpcSignal = init.signal;
                entered();
                return new Promise((resolve, reject) => {
                  release = () => resolve({ ok: true, text: async () => '{"result":{"content":[]}}' });
                  init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
                });
              },
            }),
            logger: silent, write() { assert.fail('abandoned client must receive no answer'); },
          });
        } finally { bound.unbindClientAbandonment(); }
      } catch (error) { serverError = error; entered(); }
      finally { finished(); }
    });
    httpServer.listen(0, '127.0.0.1');
    await once(httpServer, 'listening');
    const request = http.request({ host: '127.0.0.1', port: httpServer.address().port, method: 'POST' });
    request.on('error', () => {});
    try {
      request.end('complete request body');
      await ready;
      if (serverError) throw serverError;
      assert.strictEqual(requestSignal.aborted, false);
      assert.strictEqual(rpcSignal.aborted, false);
      request.destroy();
      await done;
      if (serverError) throw serverError;
      assert.strictEqual(requestSignal.aborted, true);
      assert.strictEqual(rpcSignal.aborted, true);
      assert.strictEqual(result.reason, 'cancelled');
      assert.strictEqual(models, 1);
    } finally {
      release?.();
      request.destroy();
      const closed = once(httpServer, 'close');
      httpServer.close();
      httpServer.closeAllConnections();
      await closed;
    }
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
