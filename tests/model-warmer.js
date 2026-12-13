'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  DEFAULT_INTERVAL_MS,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
  clampInterval,
  loadOpenclawWarmupTarget,
  resolveOpenclawWarmupTarget,
  buildWarmupBody,
  createModelWarmer,
} = require('../lib/modelWarmer');

assert.equal(REQUEST_TIMEOUT_MS, 60000,
  'cold runner startup must fit inside the bounded warmup request timeout');

function nativeConfig({ primary = 'ollama/qwen3.8:27b-q4_K_M', override,
  keepAlive = '60m', numCtx = 65536 } = {}) {
  return {
    valid: true,
    config: {
      agents: {
        defaults: {
          model: { primary },
          models: {
            'ollama/qwen3.8:27b-q4_K_M': { params: { keep_alive: keepAlive, thinking: false } },
          },
        },
        list: [{ id: 'main', ...(override ? { model: { primary: override } } : {}) }],
      },
      models: {
        providers: {
          ollama: {
            baseUrl: 'http://localhost:10000/v1',
            models: [
              { id: 'qwen3.8:27b-q4_K_M', contextWindow: 262144,
                params: { num_ctx: numCtx, num_batch: 2048, keep_alive: '30m' } },
              { id: 'fallback', params: { num_ctx: 8192, num_batch: 512 } },
            ],
          },
        },
      },
    },
  };
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

async function run() {
  assert.equal(DEFAULT_INTERVAL_MS, 2 * 60 * 1000,
    'routine residency checks must bound detection of an Ollama restart');
  assert.equal(clampInterval(DEFAULT_INTERVAL_MS), DEFAULT_INTERVAL_MS);
  assert.equal(clampInterval(0), MIN_INTERVAL_MS);
  assert.equal(clampInterval(-1), MIN_INTERVAL_MS);
  assert.equal(clampInterval(MAX_INTERVAL_MS * 10), MAX_INTERVAL_MS);
  assert.equal(clampInterval('invalid'), DEFAULT_INTERVAL_MS);
  assert.equal(clampInterval(null), DEFAULT_INTERVAL_MS);

  const target = resolveOpenclawWarmupTarget(nativeConfig());
  assert.equal(target.modelRef, 'ollama/qwen3.8:27b-q4_K_M');
  assert.equal(target.model, 'qwen3.8:27b-q4_K_M');
  assert.equal(target.baseUrl, 'http://localhost:10000');
  assert.equal(target.keepAlive, '60m');
  assert.equal(target.thinking, false);
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const initializer = source.match(/^const modelWarmer = createModelWarmer\(\{[\s\S]*?^\}\);/m)?.[0];
  assert.ok(initializer, 'exercise the actual startup target wiring without starting the server');
  let connectionOptions;
  let configReads = 0;
  let closed = 0;
  let configError;
  let gatewayConfig = nativeConfig();
  const warmerEnv = {
    ATHENA_OLLAMA_WARMER_BASE_URL: 'http://localhost:10000/v1',
    ATHENA_OLLAMA_WARMER_API_KEY: 'fixture-private-key',
  };
  const loggedReports = [];
  const definition = vm.runInNewContext(initializer + '\nmodelWarmer;', {
    createModelWarmer: options => options,
    loadOpenclawWarmupTarget,
    process: { env: warmerEnv },
    // The old initializer must reach the projection failure, not a missing VM binding.
    resolveOpenclawWarmupTarget,
    getGatewayEnv: () => ({}), DATA_DIR: 'fixture-directory', pkg: { version: 'fixture' },
    console: { warn: (...args) => loggedReports.push(args), log: (...args) => loggedReports.push(args) },
    connectGateway: async options => {
      connectionOptions = options;
      return {
        request: async (method, params) => {
          assert.equal(method, 'config.get', 'the privileged connection performs only one config read');
          assert.equal(JSON.stringify(params), '{}');
          configReads++;
          if (configError) throw configError;
          if (options.scopes.includes('operator.admin')) return gatewayConfig;
          // Stock config-public-projection omits provider endpoints/models and load parameters.
          return { valid: true, config: {
            agents: { defaults: { model: { primary: target.modelRef } } },
            models: { providers: { ollama: { auth: 'api-key' } } },
          } };
        },
        stop: async () => { closed++; },
      };
    },
  });
  const { resolveTarget } = definition;
  assert.deepEqual(await resolveTarget(), target,
    'startup must request the stock configuration disclosure required for exact warming settings');
  assert.deepEqual(connectionOptions.scopes, ['operator.admin']);
  assert.equal(connectionOptions.requireExistingScopes, true);
  assert.equal(connectionOptions.dataDir, 'fixture-directory');
  assert.equal(configReads, 1);
  assert.equal(closed, 1);
  configError = new Error('fixture-private-config-and-key');
  const discoveryFailure = createModelWarmer({ ...definition,
    fetchImpl: async () => { assert.fail('failed discovery must not contact Ollama'); } });
  const failedDiscovery = await discoveryFailure.warmOnce('startup');
  assert.equal(failedDiscovery.failureReason, 'request_failed');
  assert.equal(loggedReports.length, 1, 'exercise the actual server warning callback');
  assert.doesNotMatch(JSON.stringify([failedDiscovery, discoveryFailure.getStatus(), loggedReports]),
    /fixture-private-config-and-key|localhost:10000/);
  assert.equal(configReads, 2);
  assert.equal(closed, 2, 'close the privileged connection on a rejected config read');
  configError = null;
  const deniedDiscovery = createModelWarmer({
    onResult: definition.onResult,
    resolveTarget: () => loadOpenclawWarmupTarget(async () => {
      throw Object.assign(new Error('fixture-private-auth-error'), { code: 'gateway_scope_required' });
    }),
    fetchImpl: async () => { assert.fail('scope denial must not contact Ollama'); },
  });
  const denied = await deniedDiscovery.warmOnce('startup');
  assert.equal(denied.failureReason, 'gateway_scope_required');
  assert.equal(loggedReports.length, 2);
  assert.doesNotMatch(JSON.stringify([denied, deniedDiscovery.getStatus(), loggedReports]),
    /fixture-private-auth-error/);
  gatewayConfig = nativeConfig();
  gatewayConfig.config.models.providers.ollama.apiKey = '__OPENCLAW_REDACTED__';
  assert.equal((await resolveTarget()).apiKey, warmerEnv.ATHENA_OLLAMA_WARMER_API_KEY,
    'startup wiring supplies the explicitly configured private warmer credential');
  assert.deepEqual(buildWarmupBody(target), {
    model: target.model,
    messages: [{ role: 'user', content: 'ping' }],
    stream: false,
    options: { num_ctx: 65536, num_batch: 2048, num_predict: 1 },
    keep_alive: -1,
    think: false,
  });
  const fallback = buildWarmupBody(resolveOpenclawWarmupTarget(nativeConfig({ primary: 'ollama/fallback' })));
  assert.equal(fallback.model, 'fallback');
  assert.deepEqual(fallback.options, { num_ctx: 8192, num_batch: 512, num_predict: 1 },
    'the active primary model and load sizes come from configuration, not 27B constants');
  assert.equal(buildWarmupBody({ model: 'fallback', keepAlive: '30m' }).keep_alive, '30m');
  const overridden = nativeConfig();
  overridden.config.models.providers.ollama.models[0].params = {
    num_ctx: 16384, num_batch: 256, num_gpu: -1, main_gpu: 0, use_mmap: false, num_thread: 8,
    num_predict: 1000, temperature: 0.7, secret: 'not-a-load-option',
  };
  overridden.config.agents.defaults.params = { num_ctx: 32768, num_batch: 512 };
  overridden.config.agents.defaults.models['ollama/qwen3.8:27b-q4_K_M'].params.num_ctx = 49152;
  overridden.config.agents.list[0].models = {
    'ollama/qwen3.8:27b-q4_K_M': { params: { num_ctx: 65536 } },
  };
  overridden.config.agents.list[0].params = { num_ctx: 65536.9, num_batch: 2048 };
  assert.deepEqual(buildWarmupBody(resolveOpenclawWarmupTarget(overridden)).options, {
    num_ctx: 65536, num_batch: 2048, num_gpu: -1, main_gpu: 0, use_mmap: false,
    num_thread: 8, num_predict: 1,
  }, 'native parameter precedence preserves load settings, not sampling or arbitrary fields');
  overridden.config.agents.entries = { main: overridden.config.agents.list[0] };
  delete overridden.config.agents.list;
  assert.equal(resolveOpenclawWarmupTarget(overridden).options.num_ctx, 65536,
    'native main-agent entries use the same parameter precedence');
  const fastLane = nativeConfig();
  delete fastLane.config.agents.list;
  fastLane.config.agents.entries = {
    main: {
      model: { primary: 'ollama/qwen3:4b-q4_K_M' },
      models: { 'ollama/qwen3:4b-q4_K_M': { params: {
        num_ctx: 16384, num_batch: 256, keep_alive: -1, thinking: false,
      } } },
      subagents: { model: { primary: 'ollama/qwen3.8:27b-q4_K_M' },
        delegationMode: 'prefer' },
    },
  };
  fastLane.config.models.providers.ollama.models[0].params.num_ctx = 32768;
  fastLane.config.models.providers.ollama.models.push({
    id: 'qwen3:4b-q4_K_M', params: { num_ctx: 8192, num_batch: 512, keep_alive: '5m' },
  });
  const fastTarget = resolveOpenclawWarmupTarget(fastLane);
  assert.equal(fastTarget.model, 'qwen3:4b-q4_K_M',
    'warm the main primary, not the default/depth model');
  assert.deepEqual(buildWarmupBody(fastTarget), {
    model: 'qwen3:4b-q4_K_M', messages: [{ role: 'user', content: 'ping' }],
    stream: false, options: { num_ctx: 16384, num_batch: 256, num_predict: 1 },
    keep_alive: -1, think: false,
  }, 'a fast primary uses its own native context and options, not depth model settings');
  for (const numCtx of [undefined, null, '65536', 0, 0.5, -1, NaN, Infinity]) {
    const invalid = nativeConfig();
    invalid.config.models.providers.ollama.models[0].params.num_ctx = numCtx;
    assert.throws(() => resolveOpenclawWarmupTarget(invalid),
      /ollama_context_unavailable/, 'never warm a model at an unknown/default context');
  }
  for (const numBatch of [undefined, null, '2048', 0, -1, NaN, Infinity]) {
    const invalid = nativeConfig();
    invalid.config.models.providers.ollama.models[0].params.num_batch = numBatch;
    assert.throws(() => resolveOpenclawWarmupTarget(invalid), /ollama_batch_unavailable/);
  }
  assert.equal(resolveOpenclawWarmupTarget(nativeConfig({
    primary: 'ollama/fallback',
    override: 'ollama/qwen3.8:27b-q4_K_M',
  })).model, 'qwen3.8:27b-q4_K_M', 'main-agent override takes precedence over defaults');
  assert.throws(() => resolveOpenclawWarmupTarget({ valid: false, config: {} }),
    /native_config_unavailable/);
  assert.throws(() => resolveOpenclawWarmupTarget(nativeConfig({ override: 'openai/gpt-5' })),
    /primary_provider_not_ollama/);
  assert.throws(() => resolveOpenclawWarmupTarget(nativeConfig({ override: 'ollama/missing' })),
    /ollama_primary_model_not_unique/);
  for (const apiKey of ['__OPENCLAW_REDACTED__', '*****', '${OLLAMA_API_KEY}',
    { source: 'env', provider: 'default', id: 'OLLAMA_API_KEY' }]) {
    const redacted = nativeConfig();
    redacted.config.models.providers.ollama.apiKey = apiKey;
    let report;
    const unavailable = createModelWarmer({
      resolveTarget: () => loadOpenclawWarmupTarget(async () => ({
        request: async () => redacted, stop: () => { closed++; },
      })),
      fetchImpl: async () => { assert.fail('redacted credentials must never be sent to Ollama'); },
      onResult: result => { report = result; },
    });
    const before = closed;
    assert.equal((await unavailable.warmOnce('startup')).failureReason, 'ollama_api_key_unavailable');
    assert.equal(closed, before + 1, 'close on rejected target validation');
    assert.doesNotMatch(JSON.stringify([report, unavailable.getStatus()]),
      /OLLAMA_API_KEY|REDACTED|localhost:10000/);
  }

  const redactedConfig = structuredClone(fastLane);
  redactedConfig.config.models.providers.ollama.apiKey = '__OPENCLAW_REDACTED__';
  const privateCredential = { baseUrl: 'http://localhost:10000/v1', apiKey: 'fixture-private-key' };
  for (const credential of [
    { ...privateCredential, baseUrl: 'http://localhost:10001' },
    { ...privateCredential, baseUrl: 'http://localhost:10000/other' },
  ]) {
    assert.throws(() => resolveOpenclawWarmupTarget(redactedConfig, credential),
      /ollama_credential_endpoint_mismatch/);
  }
  assert.throws(() => resolveOpenclawWarmupTarget(redactedConfig, {
    ...privateCredential, baseUrl: 'http://user:password@localhost:10000',
  }), /ollama_credential_endpoint_invalid/);
  assert.throws(() => resolveOpenclawWarmupTarget(redactedConfig, {
    ...privateCredential, apiKey: '${OLLAMA_API_KEY}',
  }), /ollama_api_key_unavailable/);
  const privateRequests = [];
  let privateReport;
  const privateWarmer = createModelWarmer({
    resolveTarget: () => loadOpenclawWarmupTarget(async () => ({
      request: async () => redactedConfig, stop: () => {},
    }), privateCredential),
    fetchImpl: async (url, init) => {
      privateRequests.push({ url, init });
      if (init.method === 'POST') return response(200, { model: fastTarget.model, done: true });
      return response(200, { models: privateRequests.length > 1 ? [{ name: fastTarget.model }] : [] });
    },
    onResult: result => { privateReport = result; },
  });
  assert.equal((await privateWarmer.warmOnce('startup')).outcome, 'warmed');
  assert.deepEqual(privateRequests.map(({ init }) => init.method), ['GET', 'POST', 'GET']);
  for (const { init } of privateRequests) {
    assert.equal(init.headers.Authorization, 'Bearer fixture-private-key');
    assert.equal(init.redirect, 'error');
  }
  assert.deepEqual(JSON.parse(privateRequests[1].init.body), buildWarmupBody(fastTarget),
    'redacted credentials still warm the configured 4B model with its native load settings');
  assert.doesNotMatch(JSON.stringify([privateReport, privateWarmer.getStatus()]),
    /fixture-private-key|localhost:10000/);
  const mismatchWarmer = createModelWarmer({
    resolveTarget: async () => resolveOpenclawWarmupTarget(redactedConfig, {
      ...privateCredential, baseUrl: 'http://different-provider',
    }),
    fetchImpl: async () => { assert.fail('endpoint mismatch must not send credentials'); },
  });
  assert.equal((await mismatchWarmer.warmOnce()).failureReason, 'ollama_credential_endpoint_mismatch');
  let rejectedRequests = 0;
  const rejectedCredential = createModelWarmer({
    resolveTarget: async () => resolveOpenclawWarmupTarget(redactedConfig, privateCredential),
    fetchImpl: async () => { rejectedRequests++; return response(401, {}); },
  });
  const rejected = await rejectedCredential.warmOnce('startup');
  assert.equal(rejected.failureReason, 'ollama_http_401');
  assert.equal(rejectedRequests, 1, 'a rejected residency request must not attempt warm-up');
  assert.doesNotMatch(JSON.stringify([rejected, rejectedCredential.getStatus()]),
    /fixture-private-key|localhost:10000/);

  let requestCount = 0;
  const noTarget = createModelWarmer({
    resolveTarget: async () => resolveOpenclawWarmupTarget({ valid: false, config: {} }),
    fetchImpl: async () => { requestCount += 1; },
  });
  const missing = await noTarget.warmOnce();
  assert.equal(missing.ok, false);
  assert.equal(missing.failureReason, 'native_config_unavailable');
  assert.equal(requestCount, 0);
  for (const [field, failureReason] of [
    ['num_ctx', 'ollama_context_unavailable'], ['num_batch', 'ollama_batch_unavailable'],
  ]) {
    const invalid = nativeConfig();
    delete invalid.config.models.providers.ollama.models[0].params[field];
    let report;
    const unavailable = createModelWarmer({
      resolveTarget: async () => resolveOpenclawWarmupTarget(invalid),
      fetchImpl: async () => { assert.fail('unresolved load settings must not contact Ollama'); },
      onResult: result => { report = result; },
    });
    assert.equal((await unavailable.warmOnce('startup')).ok, false);
    assert.equal(report.failureReason, failureReason);
    assert.equal(report.outcome, 'degraded', 'server warning path receives the skipped warm-up');
  }
  const gatewayTimeout = createModelWarmer({
    resolveTarget: async () => { throw Object.assign(new Error('timeout'), { code: 'gateway_timeout' }); },
    fetchImpl: async () => { throw new Error('must not fetch without a model target'); },
  });
  assert.equal((await gatewayTimeout.warmOnce()).failureReason, 'gateway_timeout');

  const requests = [];
  const warmed = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      if (init.method === 'GET') {
        return response(200, { models: requests.filter(row => row.init.method === 'POST')
          .map(() => ({ name: target.model })) });
      }
      return response(200, { model: target.model, done: true });
    },
  });
  const warmedResult = await warmed.warmOnce('startup');
  assert.equal(warmedResult.ok, true);
  assert.equal(warmedResult.outcome, 'warmed');
  assert.equal(requests.length, 3, 'check residency, warm once, then verify residency');
  assert.equal(requests[0].url, 'http://localhost:10000/api/ps');
  assert.equal(requests[1].url, 'http://localhost:10000/api/chat');
  assert.equal(JSON.parse(requests[1].init.body).options.num_predict, 1);
  assert.equal(JSON.parse(requests[1].init.body).keep_alive, -1);

  let authorization;
  let keyReport;
  let keyWarmupStarted = false;
  const keyedConfig = nativeConfig();
  keyedConfig.config.models.providers.ollama.apiKey = 'fixture-key';
  const keyed = createModelWarmer({
    resolveTarget: () => loadOpenclawWarmupTarget(async () => ({
      request: async () => keyedConfig, stop: () => {},
    })),
    fetchImpl: async (_url, init) => {
      if (init.method === 'GET') {
        return response(200, { models: keyWarmupStarted ? [{ name: target.model }] : [] });
      }
      authorization = init.headers.Authorization;
      keyWarmupStarted = true;
      return response(200, { model: target.model, done: true });
    },
    onResult: result => { keyReport = result; },
  });
  assert.equal((await keyed.warmOnce()).ok, true);
  assert.equal(authorization.startsWith('Bearer '), true);
  assert.doesNotMatch(JSON.stringify(keyReport), /fixture-key|Authorization|localhost:10000/);
  assert.doesNotMatch(JSON.stringify(keyed.getStatus()), /fixture-key|Authorization|localhost:10000/);

  let residentCalls = 0;
  const resident = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async () => {
      residentCalls += 1;
      return response(200, { models: [{ name: target.model }] });
    },
  });
  assert.equal((await resident.warmOnce()).outcome, 'already_resident');
  assert.equal(residentCalls, 1, 'resident model must not receive a discarded inference');

  const startupRequests = [];
  const alreadyResident = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async (_url, init) => {
      startupRequests.push(init);
      return init.method === 'GET'
        ? response(200, { models: [{ name: target.model }] })
        : response(200, { model: target.model, done: true });
    },
  });
  assert.equal((await alreadyResident.warmOnce('startup')).ok, true);
  assert.equal(startupRequests.filter(init => init.method === 'POST').length, 1);
  const startupBody = JSON.parse(startupRequests.find(init => init.method === 'POST').body);
  assert.equal(startupBody.keep_alive, -1);
  assert.equal(startupBody.options.num_ctx, 65536);
  assert.equal(startupBody.options.num_batch, 2048);
  assert.equal(startupBody.tools, undefined);

  for (const keepAlive of [-1, '-1', '30m']) {
    const fastRequests = [];
    const fastResident = createModelWarmer({
      resolveTarget: async () => ({ ...fastTarget, keepAlive }),
      fetchImpl: async (_url, init) => {
        fastRequests.push(init);
        return init.method === 'GET'
          ? response(200, { models: [{ name: fastTarget.model }] })
          : response(200, { model: fastTarget.model, done: true });
      },
    });
    const pinned = keepAlive === -1 || keepAlive === '-1';
    const startup = await fastResident.warmOnce('startup');
    assert.equal(startup.outcome, pinned ? 'warmed' : 'already_resident',
      'startup reapplies explicitly pinned primary settings without pinning generic expiring models');
    if (pinned) {
      assert.equal(fastRequests.length, 3);
      assert.deepEqual(JSON.parse(fastRequests[1].body), {
        ...buildWarmupBody(fastTarget), keep_alive: keepAlive,
      });
    } else assert.equal(fastRequests.length, 1);
    fastRequests.length = 0;
    assert.equal((await fastResident.warmOnce('interval')).outcome, 'already_resident');
    assert.equal(fastRequests.length, 1,
      'routine residency checks must not generate another discarded answer');
  }

  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const freshness = createModelWarmer({
    resolveTarget: async () => target,
    intervalMs: MIN_INTERVAL_MS,
    requestTimeoutMs: 1000,
    clock: () => now,
    fetchImpl: async () => response(200, { models: [{ name: target.model }] }),
  });
  assert.equal((await freshness.warmOnce()).ok, true);
  assert.equal(freshness.getStatus().state, 'resident');
  assert.equal(freshness.getStatus().residentFreshnessMs, MIN_INTERVAL_MS + 1000);
  now += MIN_INTERVAL_MS + 1001;
  assert.equal(freshness.getStatus().state, 'stale',
    'a resident observation expires after the next bounded probe window');

  let reported;
  const failing = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }); },
    onResult: result => { reported = result; },
  });
  const failure = await failing.warmOnce();
  assert.equal(failure.ok, false);
  assert.equal(failure.failureReason, 'ollama_unavailable');
  assert.equal(reported.ok, false);
  assert.doesNotMatch(JSON.stringify(reported), /localhost:10000|Authorization|apiKey/);

  const badHttp = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async () => response(503, {}),
  });
  assert.equal((await badHttp.warmOnce()).failureReason, 'ollama_http_503');

  const invalidResidency = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async () => response(200, { models: 'not-an-array' }),
  });
  assert.equal((await invalidResidency.warmOnce()).failureReason, 'invalid_residency_response');

  const invalidWarmup = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async (_url, init) => init.method === 'GET'
      ? response(200, { models: [] })
      : response(200, { model: 'wrong-model', done: true }),
  });
  assert.equal((await invalidWarmup.warmOnce()).failureReason, 'invalid_warmup_response');

  let postCount = 0;
  const unverifiedWarmup = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async (_url, init) => {
      if (init.method === 'POST') return response(200, { model: target.model, done: true });
      postCount += 1;
      return response(200, { models: [] });
    },
  });
  assert.equal((await unverifiedWarmup.warmOnce()).failureReason, 'model_not_resident_after_warm');
  assert.equal(postCount, 2, 'successful generation must be followed by a fresh residency check');

  const timedOut = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); },
  });
  assert.equal((await timedOut.warmOnce()).failureReason, 'request_timeout');

  let concurrent = 0;
  let maxConcurrent = 0;
  const slow = createModelWarmer({
    resolveTarget: async () => target,
    fetchImpl: async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise(resolve => setTimeout(resolve, 20));
      concurrent -= 1;
      return response(200, { models: [] });
    },
  });
  const overlap = await Promise.all([slow.warmOnce(), slow.warmOnce(), slow.warmOnce()]);
  assert.equal(maxConcurrent, 1);
  assert.equal(overlap.filter(item => item.skipped === 'in-flight').length, 2);

  const retryTimers = [];
  const retryReasons = [];
  let retryAvailable = false;
  let retryModelLoaded = false;
  const retrying = createModelWarmer({
    resolveTarget: async () => target,
    intervalMs: MIN_INTERVAL_MS,
    fetchImpl: async (_url, init) => {
      retryReasons.push(init.method);
      if (!retryAvailable) throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' });
      if (init.method === 'POST') {
        retryModelLoaded = true;
        return response(200, { model: target.model, done: true });
      }
      return response(200, { models: retryModelLoaded ? [{ name: target.model }] : [] });
    },
    setTimeoutImpl: (callback, delayMs) => {
      const handle = { callback, delayMs, unref() {} };
      retryTimers.push(handle);
      return handle;
    },
    clearTimeoutImpl: handle => { handle.cleared = true; },
  });
  retrying.start();
  assert.equal((await retrying.warmOnce('startup')).ok, false);
  assert.equal(retrying.getStatus().state, 'degraded');
  assert.equal(retrying.getStatus().nextRetryAt !== null, true);
  assert.equal(retryTimers[0].delayMs, 15000);
  retryAvailable = true;
  retryTimers[0].callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retrying.getStatus().state, 'resident');
  assert.equal(retrying.getStatus().lastAttemptReason, 'retry');
  assert.equal(retrying.getStatus().nextRetryAt, null);
  assert.deepEqual(retryReasons, ['GET', 'GET', 'POST', 'GET']);
  retrying.stop();

  const backoffTimers = [];
  const backoff = createModelWarmer({
    resolveTarget: async () => target,
    intervalMs: MIN_INTERVAL_MS,
    fetchImpl: async () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }); },
    setTimeoutImpl: (callback, delayMs) => {
      const handle = { callback, delayMs, cleared: false, unref() {} };
      backoffTimers.push(handle);
      return handle;
    },
    clearTimeoutImpl: handle => { handle.cleared = true; },
  });
  backoff.start();
  await backoff.warmOnce('startup');
  const expectedDelays = [15000, 30000, 60000];
  for (const [index, delayMs] of expectedDelays.entries()) {
    const scheduled = backoffTimers[index];
    assert.equal(scheduled.delayMs, delayMs, `retry ${index + 1} uses capped backoff`);
    scheduled.callback();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(backoffTimers.length, expectedDelays.length,
    'the fast-recovery window stops after its bounded retries');
  assert.equal(backoff.getStatus().state, 'degraded');
  assert.equal(backoff.getStatus().nextRetryAt, null);
  backoff.stop();
  assert.equal(backoff.getStatus().nextRetryAt, null);

  const timer = createModelWarmer({ intervalMs: 0 });
  assert.equal(timer.intervalMs, MIN_INTERVAL_MS);
  timer.start();
  timer.start();
  timer.stop();
  timer.stop();
  assert.doesNotThrow(() => createModelWarmer());

  console.log('model-warmer: all assertions passed');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
