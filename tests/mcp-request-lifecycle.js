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
const silent = { log() {}, warn() {}, error() {} };
const prompt = 'Read current UniFi Protect system health. Give only measured health and source, without changing cameras or settings.';
const names = ['network__unifi_get_incident_evidence', 'protect__protect_get_camera'];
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
let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ok ' + name); }
  catch (error) { failed++; console.error('  FAIL ' + name + '\n' + error.stack); }
}

async function routeCase(trigger) {
  const req = Object.assign(new EventEmitter(), {
    body: { mcp: true, capabilityProfiles: ['protect-read'] }, session: {}, aborted: false,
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
    mcp: true, requireCapabilityEvidence: true, capabilityProfiles: ['protect-read'],
  });
  const context = {
    ...profiles, ...contract, ...loop,
    req, res, provider: 'local', model: 'test-model', latestUserText: prompt,
    modelMessages: [{ role: 'user', content: prompt }],
    directToolRequirement: requirement, mcpBoundary: { privateMcpAllowed: true },
    requiredTelemetryPreflight: null, chatRequestSignal: deadline.signal,
    readJSON: () => ({ integrations: {} }), isMcpEnabledFor: () => true,
    resolveMcpTimeoutMs: () => 2000, resolveMcpServers: () => [],
    listMcpToolsCached: async () => catalogue, filterMcpCatalogue: profiles.filterMcpCatalogue,
    buildDirectToolPayload: client.buildDirectToolPayload,
    toOpenAiMcpTool: client.toOpenAiTool,
    bindClientAbandonment, AbortController, AbortSignal, console: silent,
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
    await ready;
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
  await check('actual deployed classifier maps Protect and Network names to their own profiles, not prompt keywords', async () => {
    const source = section(server, 'async function classifyMcpTurn(', '\nasync function classifyHomeAssistantTurn');
    for (const [name, expected] of [[names[0], 'network-read'], [names[1], 'protect-read']]) {
      const classify = vm.runInNewContext(source + '\nclassifyMcpTurn', {
        ...profiles, ...loop, toRoutingOpenAiTool: client.toRoutingOpenAiTool,
        mcpUpstreamRequest: async () => ({ ok: true, chunks: chunks('', name) }),
      });
      const decision = await classify('local', 'test', prompt, {}, catalogue, new AbortController().signal);
      assert.strictEqual(Array.from(decision.capabilityProfiles).join(), expected);
    }
    const protect = profiles.filterMcpCatalogue(catalogue, ['protect-read']);
    assert.deepStrictEqual(protect.tools.map(tool => tool.name), [names[1]]);
    assert.strictEqual(contract.createRoutedReadEvidence(protect.tools).observe(names[0], {},
      { ok: true, text: '{"measured":true}' }), false, 'a Network read outside Protect cannot qualify');
    assert.deepStrictEqual(
      contract.routedReadToolRequirement({ mcp: true, requireCapabilityEvidence: true,
        capabilityProfiles: ['protect-read'] }).namespaces, ['protect']);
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
      ...contract, ...profiles, AbortController, AbortSignal,
      latestUserText: prompt, mcpBoundary: { privateMcpAllowed: true },
      req: { body: { mcp: true, requireCapabilityEvidence: true, capabilityProfiles: ['protect-read'] } },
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
main().catch(error => { console.error(error); process.exitCode = 1; });
