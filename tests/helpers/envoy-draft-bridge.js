'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { AsyncLocalStorage } = require('node:async_hooks');
const { pathToFileURL } = require('node:url');
const { EventEmitter } = require('node:events');
const { prepareClaimedDraft, createDraftBridgeHandler } = require('../../lib/openclawDraftBridge');
const { createFrostActionSourceHandler } = require('../../lib/frostActionSource');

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
    llm: { async complete() {
      models++;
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
      ['wrong-model', { model: 'qwen3:8b' }],
      ['tool-bearing', { toolCalls: [{ name: 'exec' }] }],
      ['wrong-agent', { agentId: 'main' }],
    ]) {
      runtime.llm.complete = async () => { models++; return { ...structuredClone(completion), ...patch }; };
      assert.equal((await invoke(create(suffix))).ok, false);
      const count = models;
      assert.equal((await invoke(create(suffix))).payload.status, 'blocked');
      assert.equal(models, count, 'a native provenance rejection cannot retry inference');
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
        return { ok: true, json: async () => ({ result: first.payload }) };
      },
    });
    assert.equal((await bridge({ action: source.action, workerId: worker, signal: new AbortController().signal })).status, 'completed');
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
