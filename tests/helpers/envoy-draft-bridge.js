'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { AsyncLocalStorage } = require('node:async_hooks');
const { pathToFileURL } = require('node:url');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { prepareClaimedDraft, createDraftBridgeHandler } = require('../../lib/openclawDraftBridge');
const { createFrostActionSourceHandler } = require('../../lib/frostActionSource');
const {
  ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE,
  projectIsolatedEmptyOutputDiagnostics,
} = require('../../lib/envoyDraftContract');

async function testHeartbeatTransport({ owned, result, worker, createDraftBridgeAdapter }) {
  const action = { ...owned, claimed_by: worker };
  const request = { action, workerId: worker, signal: new AbortController().signal };
  const adapter = fetchImpl => createDraftBridgeAdapter({
    endpoint: 'http://127.0.0.1/api/frost/actions', token: 'fixture',
    verifyBeforeAck() {}, fetchImpl,
  });
  let cancelled = false;
  const unfinished = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from('\n')); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(adapter(async () => new Response(unfinished))({
    ...request, signal: AbortSignal.timeout(50),
  }), /timeout/i);
  assert.equal(cancelled, true, 'the deadline covers a body stalled after successful headers');
  for (const [name, body] of [
    ['oversize', ' '.repeat(65537)],
    ['malformed', '\n{"result":'],
    ['invalid-utf8', Buffer.from([0xff])],
    ['http200-only', '{}'],
    ['success-without-receipt', '{"result":{"status":"completed"}}'],
    ['blocked-without-receipt', JSON.stringify({ result: {
      id: action.id, worker_id: worker, operation: 'linkedin.draft', status: 'blocked',
    } })],
    ['wrong-binding', JSON.stringify({ result: { ...result, id: '00000000-0000-0000-0000-000000000000' } })],
    ['terminal-error', JSON.stringify({ error: { code: 'envoy_draft_transport_failed' } })],
    ['mixed-error-and-result', JSON.stringify({ error: {}, result })],
  ]) {
    await assert.rejects(adapter(async () => new Response(body))(request), undefined, name);
  }
  const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  let heartbeatMs = 20;
  let mode = 'success';
  let dispatches = 0;
  let aborts = 0;
  const logs = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    req.body = JSON.parse(Buffer.concat(chunks));
    req.params = { id: owned.id };
    req.frostActionRuntime = req.headers.authorization === 'Bearer fixture' ? 'openclaw' : 'scout';
    res.status = code => { res.statusCode = code; return res; };
    res.json = body => res.end(JSON.stringify(body));
    const route = createDraftBridgeHandler({
      env: { FROST_ENVOY_DRAFT_TRANSPORT_READY: mode === 'off' ? 'false' : 'true' },
      store: { getClaimedSource: async () => mode === 'no-source' ? null : action },
      workerIdFor: value => value, heartbeatMs, timeoutMs: mode === 'deadline' ? 70 : 1000,
      logger: { error: (...args) => logs.push(args) },
      prepare: async ({ signal }) => {
        dispatches++;
        signal.addEventListener('abort', () => { aborts++; }, { once: true });
        if (mode === 'deadline' || mode === 'disconnect') {
          return new Promise((resolve, reject) => signal.addEventListener('abort',
            () => reject(signal.reason), { once: true }));
        }
        await new Promise(resolve => setTimeout(resolve, mode === 'cap' ? 700 : 260));
        signal.throwIfAborted();
        if (mode === 'error') throw new Error('fixture preparation failed');
        if (mode === 'oversize') return { ...result, final_preview: 'x'.repeat(65536) };
        return result;
      },
    });
    await route(req, res);
  });
  const proxy = http.createServer((req, res) => {
    const upstream = http.request({
      hostname: '127.0.0.1', port: server.address().port, path: req.url,
      method: req.method, headers: req.headers,
    }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
      response.on('error', () => res.destroy());
    });
    upstream.setTimeout(100, () => upstream.destroy(new Error('fixture proxy idle cutoff')));
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  try {
    await listen(server);
    await listen(proxy);
    const endpoint = `http://127.0.0.1:${proxy.address().port}/api/frost/actions`;
    const bridge = createDraftBridgeAdapter({ endpoint, token: 'fixture', verifyBeforeAck() {} });
    const raw = await fetch(`${endpoint}/${owned.id}/prepare`, {
      method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ worker_id: worker }),
    });
    assert.equal(raw.headers.get('x-accel-buffering'), 'no');
    assert.match(raw.headers.get('cache-control'), /no-store.*no-transform/);
    const text = await raw.text();
    assert.ok(text.match(/^\s+/)[0].length >= 4, 'multiple actual HTTP frames must cross the idle proxy');
    assert.deepEqual(JSON.parse(text), { result });
    assert.equal((await bridge(request)).status, 'completed');
    heartbeatMs = 1;
    mode = 'cap';
    const direct = await fetch(`http://127.0.0.1:${server.address().port}/${owned.id}/prepare`, {
      method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ worker_id: worker }),
    });
    const boundedText = await direct.text();
    assert.equal(boundedText.match(/^\s+/)[0].length, 33, 'heartbeat bytes have a hard frame cap');
    assert.deepEqual(JSON.parse(boundedText), { result });
    heartbeatMs = 4000;
    mode = 'success';
    await assert.rejects(bridge(request), undefined, 'NO periodic heartbeat must fail the same proxy control');
    heartbeatMs = 20;
    mode = 'error';
    await assert.rejects(bridge(request), /no durable outcome/,
      'flushed HTTP 200 error envelope is never a successful durable receipt');
    mode = 'oversize';
    await assert.rejects(bridge(request), /no durable outcome/, 'oversized native outcome produces only a terminal error');
    mode = 'deadline';
    await assert.rejects(bridge(request), /no durable outcome/);
    assert.ok(aborts >= 1, 'server whole-response deadline aborts native work');
    mode = 'disconnect';
    const beforeAbort = aborts;
    await assert.rejects(bridge({ ...request, signal: AbortSignal.timeout(60) }), /timeout/i);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(aborts > beforeAbort, 'actual response disconnect cancels the owned Gateway request');
    const beforeGate = dispatches;
    for (const [gate, status] of [['off', 503], ['no-source', 409]]) {
      mode = gate;
      const response = await fetch(`${endpoint}/${owned.id}/prepare`, {
        method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
        body: JSON.stringify({ worker_id: worker }),
      });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('x-accel-buffering'), null, 'failed admission must not open heartbeat headers');
      await response.text();
    }
    assert.equal(dispatches, beforeGate);
    const unauthorized = await fetch(`${endpoint}/${owned.id}/prepare`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ worker_id: worker }),
    });
    assert.equal(unauthorized.status, 400);
    assert.equal(unauthorized.headers.get('x-accel-buffering'), null);
    await unauthorized.text();
    assert.equal(dispatches, beforeGate);
    assert.ok(logs.length >= 3);
    console.log('ENVOY HTTPS transport: actual idle-proxy heartbeat/NO-heartbeat control, full-body deadline, byte bound, error envelope and disconnect passed.');
  } finally {
    await close(proxy);
    await close(server);
  }
}

module.exports = async function testDraftBridge({ source, row, config, completion, createEnvoyDraftAdapter }) {
  const { createDraftRpc, createDraftBridgeAdapter } = await import(pathToFileURL(path.join(
    __dirname, '..', '..', 'integrations', 'openclaw', 'snfx-board-publisher', 'envoy-draft-rpc.mjs')).href);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'envoy-rpc-'));
  const scope = new AsyncLocalStorage();
  const deviceId = 'd'.repeat(64);
  const worker = 'openclaw:fixture:snfx-board-publisher';
  const cfg = structuredClone(config);
  cfg.plugins.entries['snfx-board-publisher'].config = { trustedSNFXDeviceId: deviceId };
  let models = 0;
  let searches = 0;
  let drift = false;
  let cancelled = false;
  let transportReady = true;
  let mutateSource;
  let hold;
  let modelStarted;
  const runtime = {
    config: { current: () => cfg },
    webSearch: { async search() {
      searches++;
      assert.equal(scope.getStore()?.current, true, 'search must execute in the fresh RPC invocation');
      return { provider: 'searxng', result: { results: [
        { url: 'https://example.org/report', title: 'Public report', snippet: 'Public evidence' },
      ] } };
    } },
    llm: { async complete(request) {
      models++;
      assert.equal(request.reasoning, 'xhigh');
      assert.equal(request.maxTokens, 1024);
      assert.equal(request.execution.timeoutMs, 90000);
      assert.equal(scope.getStore()?.current, true, 'completion must not inherit a dead service/reload caller');
      modelStarted?.();
      if (hold) await hold;
      return structuredClone(completion);
    } },
  };
  const adapter = createEnvoyDraftAdapter({ runtime, read: async filename =>
    filename.includes('SKILL') ? 'name: envoy-linkedin' : 'Public drafting voice' });
  const fetchSource = async (url, opts) => {
    assert.equal(opts.headers.authorization, 'Bearer fixture-runtime-token');
    assert.ok(opts.signal);
    if (cancelled || JSON.parse(opts.body).worker_id !== worker) {
      return { ok: false, status: 409 };
    }
    const result = structuredClone(source);
    mutateSource?.(result);
    if (drift) result.board.checksum = 'b'.repeat(64);
    return { ok: true, headers: { get: () => String(transportReady) }, json: async () => result };
  };
  const create = suffix => createDraftRpc({
    runtime, prepare: adapter, endpoint: 'https://snfx.example/api/frost/actions',
    token: 'fixture-runtime-token', trustedDeviceId: deviceId,
    spoolPath: path.join(folder, `${suffix}.jsonl`), fetchImpl: fetchSource,
  });
  const client = { connect: { role: 'operator', device: { id: deviceId } } };
  const params = { action_id: source.action.id, worker_id: worker };
  async function invoke(rpc, overrides = {}, caller = { current: true }) {
    let response;
    const controller = overrides.controller || new AbortController();
    await scope.run(caller, () => rpc.handler({
      client, params, signal: controller.signal, hasCurrentClientAuthority: () => caller.current,
      respond: (ok, payload, error) => { response = { ok, payload, error }; },
      ...overrides,
    }));
    return response;
  }
  try {
    const rpc = create('success');
    assert.equal((await invoke(rpc, { client: { connect: { role: 'operator', device: { id: 'e'.repeat(64) } } } })).ok, false);
    assert.equal((await invoke(rpc, { params: { ...params, prompt: 'arbitrary' } })).ok, false);
    cfg.plugins.entries['snfx-board-publisher'].config.trustedSNFXDeviceId = 'e'.repeat(64);
    assert.equal((await invoke(rpc)).ok, false, 'the live configured paired identity remains authoritative');
    cfg.plugins.entries['snfx-board-publisher'].config.trustedSNFXDeviceId = deviceId;
    assert.equal((await invoke(rpc, { params: { ...params, worker_id: 'wrong-worker' } })).ok, false);
    assert.equal((await invoke(rpc, {}, { current: false })).ok, false);
    assert.equal((await invoke(rpc, { signal: undefined, hasCurrentClientAuthority: undefined })).ok, false);
    assert.equal(models, 0);
    transportReady = false;
    assert.equal((await invoke(rpc)).ok, false, 'fresh authoritative source must admit transport readiness');
    assert.equal(models, 0);
    transportReady = true;
    for (const [name, mutate] of [
      ['wrong-runtime', value => { value.action.runtime = 'scout'; }],
      ['wrong-owner-agent', value => { value.action.agent_key = 'main'; }],
      ['expired', value => { value.action.expires_at = new Date(0).toISOString(); }],
      ['public-source', value => { value.board.visibility = 'public'; }],
    ]) {
      mutateSource = mutate;
      assert.equal((await invoke(create(name))).ok, false);
      assert.equal(models, 0, 'invalid native source cannot admit an inference');
    }
    mutateSource = undefined;
    const first = await invoke(rpc, { signal: undefined });
    assert.equal(first.ok, true);
    assert.equal(first.payload.status, 'completed');
    assert.equal(models, 1);
    const restarted = create('success');
    assert.equal((await invoke(restarted)).payload.status, 'completed');
    assert.equal(models, 1, 'restart/lost response replay must not infer again');
    drift = true;
    assert.equal((await invoke(restarted)).ok, false);
    assert.equal(models, 1);
    drift = false;

    const raceRpc = create('race');
    let release;
    hold = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { modelStarted = resolve; });
    const controller = new AbortController();
    const pending = invoke(raceRpc, { controller, signal: controller.signal });
    await started;
    assert.equal((await invoke(raceRpc)).ok, false, 'simultaneous callers cannot start duplicate models');
    controller.abort(new Error('paired caller disconnected'));
    release();
    assert.equal((await pending).ok, false);
    hold = undefined;
    modelStarted = undefined;
    const beforeReplay = models;
    assert.equal((await invoke(create('race'))).payload.status, 'blocked');
    assert.equal(models, beforeReplay, 'disconnected admitted attempt remains terminal without reinference');

    const nativeCaller = { current: true };
    let observedAbort = false;
    const noSignalStarted = new Promise(resolve => { modelStarted = resolve; });
    runtime.llm.complete = async ({ signal }) => {
      models++;
      modelStarted();
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => {
        observedAbort = true;
        reject(signal.reason);
      }, { once: true }));
    };
    const noSignalPending = invoke(create('native-optional-signal'), { signal: undefined }, nativeCaller);
    await noSignalStarted;
    nativeCaller.current = false;
    const noSignalResult = await Promise.race([noSignalPending, new Promise((resolve, reject) =>
      setTimeout(() => reject(new Error('native authority monitor failed to abort pending completion')), 1000))]);
    assert.equal(noSignalResult.ok, false);
    assert.equal(observedAbort, true, 'absent optional SDK signal must not lose native disconnect cancellation');
    const afterNoSignal = models;
    assert.equal((await invoke(create('native-optional-signal'), { signal: undefined })).payload.status, 'blocked');
    assert.equal(models, afterNoSignal);
    modelStarted = undefined;

    const cancelRpc = create('cancel');
    runtime.llm.complete = async () => {
      models++;
      cancelled = true;
      return structuredClone(completion);
    };
    assert.equal((await invoke(cancelRpc)).ok, false);
    cancelled = false;
    assert.equal((await invoke(create('cancel'))).payload.status, 'blocked');
    const closed = create('stopped');
    await closed.stop();
    assert.equal((await invoke(closed)).ok, false);
    cancelled = true;
    const beforeCancelled = models;
    assert.equal((await invoke(create('before-cancel'))).ok, false);
    assert.equal(models, beforeCancelled);
    cancelled = false;
    for (const [suffix, patch] of [
      ['wrong-model', { model: 'qwen3.8:27b-q4_K_M' }],
      ['tool-bearing', { toolCalls: [{ name: 'exec' }] }],
      ['wrong-agent', { agentId: 'main' }],
      ['empty-visible-output', { text: '' }],
      ['thinking-only-output', { text: '', content: [{ type: 'thinking', thinking: completion.text }] }],
    ]) {
      runtime.llm.complete = async () => { models++; return { ...structuredClone(completion), ...patch }; };
      assert.equal((await invoke(create(suffix))).ok, false);
      const count = models;
      assert.equal((await invoke(create(suffix))).payload.status, 'blocked');
      assert.equal(models, count, 'a native provenance rejection cannot retry inference');
    }
    const nativeDiagnosticError = () => Object.assign(
      new Error('native message is not used for classification'),
      {
        name: 'IsolatedCompletionError',
        code: 'output-rejected',
        diagnostics: {
          stopReason: 'length',
          textBlockCount: 1,
          textUtf16Units: 0,
          thinkingBlockCount: 1,
          thinkingUtf16Units: 6,
          usage: { input: 17, output: 1600 },
        },
      },
    );
    for (const [suffix, error] of [
      ['wrong-wrapper', Object.assign(new Error('unrelated wrapper'), {
        name: 'LlmCompleteError', code: 'LLM_COMPLETION_FAILED', cause: nativeDiagnosticError(),
      })],
      ['nested-native-error', Object.assign(new Error('outer wrapper'), {
        name: 'LlmCompleteError', code: 'LLM_COMPLETION_OUTPUT_REJECTED',
        cause: Object.assign(new Error('intermediate wrapper'), { cause: nativeDiagnosticError() }),
      })],
      ['name-code-message-only', Object.assign(new Error('unrelated outer text'), {
        name: 'LlmCompleteError', code: 'LLM_COMPLETION_OUTPUT_REJECTED',
        cause: Object.assign(new Error('Isolated completion returned empty output.'), {
          name: 'IsolatedCompletionError', code: 'output-rejected',
        }),
      })],
    ]) {
      runtime.llm.complete = async () => { models++; throw error; };
      const response = await invoke(create(suffix));
      assert.equal(response.ok, false);
      assert.equal(response.error.details, undefined,
        `${suffix} must not be attributed to the native empty-output producer`);
      const records = fs.readFileSync(path.join(folder, `${suffix}.jsonl`), 'utf8')
        .trim().split('\n').map(JSON.parse);
      assert.equal(records.at(-1).failure_diagnostics, undefined);
    }
    fs.writeFileSync(path.join(folder, 'corrupt.jsonl'), '{invalid\n');
    const beforeCorrupt = models;
    assert.equal((await invoke(create('corrupt'))).ok, false);
    assert.equal(models, beforeCorrupt, 'corrupt durable authority cannot silently permit a new inference');

    let requested;
    let stopped = 0;
    class GatewayClient {
      constructor(options) { this.options = options; }
      start() { this.options.onHelloOk({}); }
      async request(method, input) {
        requested = { method, input, options: this.options };
        return first.payload;
      }
      stop() { stopped++; }
    }
    const result = await prepareClaimedDraft({ actionId: params.action_id, workerId: worker }, {
      env: { OPENCLAW_GATEWAY_URL: 'ws://gateway.example', OPENCLAW_GATEWAY_PASSWORD: 'fixture' },
      clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
      deviceStore: { loadOrCreateDeviceIdentity: () => ({ deviceId }) },
    });
    assert.equal(result.status, 'completed');
    assert.deepEqual(requested.input, params);
    assert.equal(requested.method, 'snfx.envoyDraft.prepare');
    assert.deepEqual(requested.options.scopes, ['operator.read', 'operator.write']);
    assert.equal(stopped, 1, 'owned authenticated caller closes only after result settlement');
    const bridge = createDraftBridgeAdapter({
      endpoint: 'https://snfx.example/api/frost/actions', token: 'fixture',
      verifyBeforeAck: adapter.verifyBeforeAck,
      fetchImpl: async (url, opts) => {
        assert.deepEqual(JSON.parse(opts.body), { worker_id: worker });
        assert.equal(opts.redirect, 'error');
        return Response.json({ result: first.payload });
      },
    });
    assert.equal((await bridge({ action: { ...source.action, claimed_by: worker },
      workerId: worker, signal: new AbortController().signal })).status, 'completed');
    const missingIdentity = path.join(folder, 'missing-identity');
    await assert.rejects(prepareClaimedDraft({ actionId: params.action_id, workerId: worker }, {
      env: { OPENCLAW_GATEWAY_URL: 'ws://gateway.example', OPENCLAW_GATEWAY_PASSWORD: 'fixture' },
      clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 }, dataDir: missingIdentity,
    }), /existing valid paired/);
    assert.equal(fs.existsSync(missingIdentity), false, 'draft transport must not create a new device or credentials');
    await assert.rejects(prepareClaimedDraft({ actionId: params.action_id, workerId: worker,
      signal: AbortSignal.abort(new Error('caller gone')) }, {
      env: { OPENCLAW_GATEWAY_URL: 'ws://gateway.example', OPENCLAW_GATEWAY_PASSWORD: 'fixture' },
      clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
      deviceStore: { loadOrCreateDeviceIdentity: () => ({ deviceId }) },
    }), /caller gone/);
    let dispatches = 0;
    const route = createDraftBridgeHandler({
      store: { getClaimedSource: async () => null }, workerIdFor: value => value,
      prepare: async () => { dispatches++; }, logger: { error() {} },
    });
    const res = new EventEmitter();
    res.status = code => { res.code = code; return res; };
    res.json = body => { res.body = body; return res; };
    res.setHeader = () => {};
    res.flushHeaders = () => {};
    res.write = () => {};
    res.end = text => { res.body = JSON.parse(text); };
    await route({ frostActionRuntime: 'scout', params: { id: params.action_id }, body: { worker_id: worker } }, res);
    await route({ frostActionRuntime: 'openclaw', params: { id: params.action_id }, body: { worker_id: worker } }, res);
    assert.equal(dispatches, 0, 'wrong runtime/absent current owner-source cannot open a Gateway request');
    const owned = { ...row, claimed_by: worker };
    const authorizedRoute = createDraftBridgeHandler({
      env: { FROST_ENVOY_DRAFT_TRANSPORT_READY: 'true' },
      store: { getClaimedSource: async (id, requestedRuntime, requestedWorker) => {
        assert.equal(id, params.action_id);
        assert.equal(requestedRuntime, 'openclaw');
        assert.equal(requestedWorker, worker);
        return owned;
      } },
      workerIdFor: value => value, logger: { error() {} },
      prepare: async input => {
        dispatches++;
        assert.deepEqual(Object.keys(input).sort(), ['actionId', 'signal', 'workerId']);
        return first.payload;
      },
    });
    await authorizedRoute({ frostActionRuntime: 'openclaw', params: { id: params.action_id },
      body: { worker_id: worker } }, res);
    assert.equal(dispatches, 1, 'actual source reconstruction precedes authenticated dispatch');
    const diagnosticDetails = {
      code: ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE,
      stopReason: 'length',
      textBlockCount: 1,
      textUtf16Units: 0,
      thinkingBlockCount: 1,
      thinkingUtf16Units: 6,
      usage: { input: 17, output: 1600 },
    };
    const failureLogs = [];
    const diagnosticRoute = createDraftBridgeHandler({
      env: { FROST_ENVOY_DRAFT_TRANSPORT_READY: 'true' },
      store: { getClaimedSource: async () => owned },
      workerIdFor: value => value,
      logger: { error: (...args) => failureLogs.push(args) },
      prepare: async () => {
        throw Object.assign(new Error('provider diagnostic fixture'), { details: diagnosticDetails });
      },
    });
    await diagnosticRoute({ frostActionRuntime: 'openclaw', params: { id: params.action_id },
      body: { worker_id: worker } }, res);
    const projected = projectIsolatedEmptyOutputDiagnostics(diagnosticDetails);
    assert.deepEqual(res.body.error.details, diagnosticDetails);
    assert.deepEqual(failureLogs[0][2].failure_diagnostics, projected);
    const diagnosticAdapter = createDraftBridgeAdapter({
      endpoint: 'https://snfx.example/api/frost/actions', token: 'fixture',
      verifyBeforeAck: adapter.verifyBeforeAck,
      fetchImpl: async () => Response.json({ error: {
        code: 'envoy_draft_transport_failed',
        message: 'Authenticated ENVOY draft execution is unavailable',
        details: diagnosticDetails,
      } }),
    });
    const diagnosticError = await diagnosticAdapter({
      action: { ...source.action, claimed_by: worker },
      workerId: worker,
      signal: new AbortController().signal,
    }).catch(error => error);
    assert.equal(diagnosticError.code, ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE);
    assert.deepEqual(diagnosticError.failureDiagnostics, projected);
    const malformedAdapter = createDraftBridgeAdapter({
      endpoint: 'https://snfx.example/api/frost/actions', token: 'fixture',
      verifyBeforeAck: adapter.verifyBeforeAck,
      fetchImpl: async () => Response.json({ error: {
        code: 'envoy_draft_transport_failed',
        message: 'Authenticated ENVOY draft execution is unavailable',
        details: { ...diagnosticDetails, hiddenText: 'must not propagate' },
      } }),
    });
    await assert.rejects(malformedAdapter({
      action: { ...source.action, claimed_by: worker },
      workerId: worker,
      signal: new AbortController().signal,
    }), /no durable outcome/);
    for (const flag of [undefined, 'false', 'TRUE', '1', true, 'invalid']) {
      const unavailable = createDraftBridgeHandler({
        env: { FROST_ENVOY_DRAFT_TRANSPORT_READY: flag },
        store: { getClaimedSource: async () => { throw new Error('unready dispatch must not read a claim'); } },
        workerIdFor: value => value, logger: { error() {} },
        prepare: async () => { dispatches++; },
      });
      await unavailable({ frostActionRuntime: 'openclaw', params: { id: params.action_id },
        body: { worker_id: worker } }, res);
      assert.equal(res.code, 503);
      assert.equal(dispatches, 1);
    }
    const historicalSource = createFrostActionSourceHandler({
      store: { getClaimedSource: async () => owned }, workerIdFor: value => value,
      logger: { error() {} }, env: {},
    });
    const headers = {};
    const sourceRes = { code: 200,
      set(name, value) { headers[name] = value; return this; },
      status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await historicalSource({ frostActionRuntime: 'openclaw', params: { id: params.action_id },
      body: { worker_id: worker } }, sourceRes);
    assert.equal(sourceRes.code, 200);
    assert.equal(sourceRes.body.action.id, params.action_id, 'default-off does not suppress historical source reads');
    assert.equal(headers['X-SNFX-ENVOY-Draft-Transport-Ready'], 'false');
    await authorizedRoute({ frostActionRuntime: 'openclaw', params: { id: params.action_id },
      body: { worker_id: worker, brief: 'injected' } }, res);
    assert.equal(dispatches, 1, 'machine prepare rejects arbitrary prompt fields');
    await testHeartbeatTransport({ owned, result: first.payload, worker, createDraftBridgeAdapter });
    owned.requested_by = 'different-owner';
    await authorizedRoute({ frostActionRuntime: 'openclaw', params: { id: params.action_id },
      body: { worker_id: worker } }, res);
    assert.equal(dispatches, 1, 'a different owner cannot reconstruct the frozen direct identity');
    assert.ok(searches >= 1);
    console.log('ENVOY authenticated bridge: real adapter fresh caller scope, paired identity, closed inputs, durable replay, duplicate/disconnect/cancel/stopped lifecycle and server routing controls passed.');
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
};
