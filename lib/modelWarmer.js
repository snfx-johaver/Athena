'use strict';

const DEFAULT_INTERVAL_MS = 2 * 60 * 1000;
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_INTERVAL_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 60000;
const MAX_KEEP_ALIVE_LENGTH = 64;
const RETRY_DELAYS_MS = Object.freeze([15000, 30000, 60000]);
// Load options forwarded by OpenClaw's native Ollama stream adapter.
const OLLAMA_LOAD_OPTION_KEYS = Object.freeze([
  'num_batch', 'num_gpu', 'main_gpu', 'use_mmap', 'num_thread',
]);

class ModelWarmerError extends Error {
  constructor(code, modelRef = null, status = null) {
    super(code);
    this.code = code;
    this.modelRef = modelRef;
    this.status = status;
  }
}

function clampInterval(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_INTERVAL_MS;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_INTERVAL_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, parsed));
}

function primaryModelReference(value) {
  if (typeof value === 'string') return value;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value.primary : null;
}

function normalizedOllamaBaseUrl(value, modelRef) {
  if (typeof value !== 'string' || value.length > 2000) {
    throw new ModelWarmerError('ollama_base_url_unavailable', modelRef);
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ModelWarmerError('ollama_base_url_invalid', modelRef);
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname
      || url.username || url.password || url.search || url.hash) {
    throw new ModelWarmerError('ollama_base_url_invalid', modelRef);
  }
  url.pathname = url.pathname.replace(/\/v1\/?$/i, '').replace(/\/+$/, '');
  return url.toString().replace(/\/$/, '');
}

async function loadOpenclawWarmupTarget(connect, credential) {
  const connection = await connect({
    // Stock read/model-list projections omit endpoints and native load parameters.
    scopes: ['operator.admin'],
    requireExistingScopes: true,
    clientDisplayName: 'Athena native model warmer',
  });
  try {
    return resolveOpenclawWarmupTarget(await connection.request('config.get', {}), credential);
  } finally {
    await connection.stop();
  }
}

function resolveOpenclawWarmupTarget(response, credential) {
  if (!response || response.valid !== true || !response.config
      || typeof response.config !== 'object') {
    throw new ModelWarmerError('native_config_unavailable');
  }
  const config = response.config;
  const agents = config.agents;
  const listedMain = Array.isArray(agents?.list)
    ? agents.list.find(agent => agent?.id === 'main') : null;
  const mappedMain = agents?.entries?.main;
  const main = listedMain || mappedMain;
  const mainModel = main && Object.hasOwn(main, 'model')
    ? main.model : agents?.defaults?.model;
  const modelRef = primaryModelReference(mainModel);
  if (typeof modelRef !== 'string' || !modelRef.trim() || modelRef.length > 300) {
    throw new ModelWarmerError('primary_model_unavailable');
  }
  const separator = modelRef.indexOf('/');
  if (separator <= 0 || separator === modelRef.length - 1) {
    throw new ModelWarmerError('primary_model_reference_invalid', modelRef);
  }
  const providerName = modelRef.slice(0, separator);
  const model = modelRef.slice(separator + 1);
  if (providerName !== 'ollama') {
    throw new ModelWarmerError('primary_provider_not_ollama', modelRef);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)
      || model.split('/').some(part => part === '.' || part === '..')) {
    throw new ModelWarmerError('primary_model_reference_invalid', modelRef);
  }

  const provider = config.models?.providers?.ollama;
  if (!provider || !Array.isArray(provider.models)) {
    throw new ModelWarmerError('ollama_model_catalogue_unavailable', modelRef);
  }
  const entries = provider.models.filter(entry => entry?.id === model);
  if (entries.length !== 1) {
    throw new ModelWarmerError('ollama_primary_model_not_unique', modelRef);
  }
  const entry = entries[0];
  const modelSettings = agents?.defaults?.models?.[modelRef];
  const params = {
    ...(entry.params && typeof entry.params === 'object' ? entry.params : {}),
    ...(agents?.defaults?.params || {}),
    ...(modelSettings?.params && typeof modelSettings.params === 'object' ? modelSettings.params : {}),
    ...(main?.models?.[modelRef]?.params || {}),
    ...(main?.params || {}),
  };
  const options = Object.fromEntries(OLLAMA_LOAD_OPTION_KEYS
    .filter(key => params[key] !== undefined).map(key => [key, params[key]]));
  const numCtx = typeof params.num_ctx === 'number' && Number.isFinite(params.num_ctx)
    && params.num_ctx > 0 ? Math.floor(params.num_ctx) : undefined;
  if (numCtx !== undefined) options.num_ctx = numCtx;
  if (numCtx === undefined || numCtx <= 0) {
    throw new ModelWarmerError('ollama_context_unavailable', modelRef);
  }
  if (!Number.isSafeInteger(options.num_batch) || options.num_batch <= 0) {
    throw new ModelWarmerError('ollama_batch_unavailable', modelRef);
  }
  const keepAlive = params?.keep_alive;
  if (keepAlive !== undefined && keepAlive !== null
      && !((typeof keepAlive === 'string' && keepAlive.length > 0
        && keepAlive.length <= MAX_KEEP_ALIVE_LENGTH)
        || (typeof keepAlive === 'number' && Number.isFinite(keepAlive)))) {
    throw new ModelWarmerError('ollama_keep_alive_invalid', modelRef);
  }
  const baseUrl = normalizedOllamaBaseUrl(provider.baseUrl, modelRef);
  let apiKey = provider.apiKey;
  if (apiKey !== undefined && apiKey !== null && (typeof apiKey !== 'string'
      || /(__OPENCLAW_REDACTED__|^\*+$|^\$\{)/.test(apiKey))) {
    if (!credential || typeof credential.apiKey !== 'string' || !credential.apiKey
        || /(__OPENCLAW_REDACTED__|^\*+$|^\$\{)/.test(credential.apiKey)) {
      throw new ModelWarmerError('ollama_api_key_unavailable', modelRef);
    }
    let credentialBaseUrl;
    try {
      credentialBaseUrl = normalizedOllamaBaseUrl(credential.baseUrl, modelRef);
    } catch {
      throw new ModelWarmerError('ollama_credential_endpoint_invalid', modelRef);
    }
    if (credentialBaseUrl !== baseUrl) {
      throw new ModelWarmerError('ollama_credential_endpoint_mismatch', modelRef);
    }
    apiKey = credential.apiKey;
  }

  return {
    modelRef,
    model,
    baseUrl,
    options,
    ...(keepAlive !== undefined && keepAlive !== null ? { keepAlive } : {}),
    ...(params?.thinking === false ? { thinking: false } : {}),
    ...(typeof apiKey === 'string' && apiKey ? { apiKey } : {}),
  };
}

function buildWarmupBody(target) {
  const body = {
    model: target.model,
    messages: [{ role: 'user', content: 'ping' }],
    stream: false,
    options: { ...target.options, num_predict: 1 },
  };
  if (target.model === 'qwen3.8:27b-q4_K_M') body.keep_alive = -1;
  else if (target.keepAlive !== undefined) body.keep_alive = target.keepAlive;
  if (target.thinking === false) body.think = false;
  return body;
}

function safeFailureCode(error) {
  if (error instanceof ModelWarmerError) return error.code;
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return 'request_timeout';
  const code = error?.code || error?.cause?.code;
  if (['gateway_not_configured', 'gateway_timeout', 'gateway_read_scope_required',
    'gateway_scope_required', 'native_config_unavailable', 'native_api_unavailable'].includes(code)) {
    return code;
  }
  if (['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENOTFOUND', 'ETIMEDOUT'].includes(code)) {
    return 'ollama_unavailable';
  }
  return 'request_failed';
}

function createModelWarmer({
  resolveTarget,
  intervalMs = DEFAULT_INTERVAL_MS,
  fetchImpl = globalThis.fetch,
  onResult = () => {},
  requestTimeoutMs = REQUEST_TIMEOUT_MS,
  clock = Date.now,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  const period = clampInterval(intervalMs);
  const residentFreshnessMs = period + requestTimeoutMs;
  let timer = null;
  let retryTimer = null;
  let inFlight = false;
  const status = {
    state: 'unknown',
    purpose: 'model_warm',
    targetModel: null,
    model: null,
    lastAttemptAt: null,
    lastAttemptReason: null,
    lastLatencyMs: null,
    lastResult: null,
    lastHttpStatus: null,
    lastFailureReason: null,
    lastSuccessfulWarmAt: null,
    lastObservedResidentAt: null,
    residentFreshnessMs,
    consecutiveFailures: 0,
    nextRetryAt: null,
  };

  function snapshot() {
    const result = { ...status };
    const observedAt = Date.parse(result.lastObservedResidentAt || '');
    if (result.state === 'resident' && Number.isFinite(observedAt)
        && clock() - observedAt > residentFreshnessMs) {
      result.state = 'stale';
    }
    return result;
  }

  function clearRetry() {
    if (retryTimer === null) return;
    clearTimeoutImpl(retryTimer);
    retryTimer = null;
    status.nextRetryAt = null;
  }

  function scheduleRetry() {
    if (!timer || retryTimer !== null || status.state !== 'degraded'
        || status.consecutiveFailures > RETRY_DELAYS_MS.length) return;
    const retryIndex = Math.min(Math.max(0, status.consecutiveFailures - 1), RETRY_DELAYS_MS.length - 1);
    const delayMs = RETRY_DELAYS_MS[retryIndex];
    status.nextRetryAt = new Date(clock() + delayMs).toISOString();
    retryTimer = setTimeoutImpl(() => {
      retryTimer = null;
      status.nextRetryAt = null;
      void warmOnce('retry').then(result => {
        if (result?.skipped === 'in-flight') scheduleRetry();
      });
    }, delayMs);
    if (typeof retryTimer?.unref === 'function') retryTimer.unref();
  }

  function publish(result) {
    onResult({ ...result, ...snapshot() });
    return result;
  }

  async function fetchJson(url, init) {
    let response;
    try {
      response = await fetchImpl(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (error) {
      throw new ModelWarmerError(safeFailureCode(error));
    }
    if (!response || typeof response.ok !== 'boolean'
        || !Number.isInteger(response.status)) {
      throw new ModelWarmerError('invalid_http_response');
    }
    status.lastHttpStatus = response.status;
    if (!response.ok) {
      throw new ModelWarmerError(`ollama_http_${response.status}`, status.targetModel, response.status);
    }
    try {
      return await response.json();
    } catch {
      throw new ModelWarmerError('invalid_json_response', status.targetModel, response.status);
    }
  }

  async function isResident(target) {
    const response = await fetchJson(`${target.baseUrl}/api/ps`, {
      method: 'GET',
      headers: target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {},
    });
    if (!response || !Array.isArray(response.models)
        || response.models.some(row => !row || typeof row !== 'object'
          || (row.name !== undefined && typeof row.name !== 'string')
          || (row.model !== undefined && typeof row.model !== 'string'))) {
      throw new ModelWarmerError('invalid_residency_response', target.modelRef);
    }
    return response.models.some(row => row.name === target.model || row.model === target.model);
  }

  function finishAttempt(result, startedAt, reason) {
    status.lastLatencyMs = Math.max(0, clock() - startedAt);
    status.lastAttemptReason = reason;
    status.lastResult = result.outcome || (result.ok ? 'warmed' : 'failed');
    status.lastFailureReason = result.failureReason || null;
    return publish({
      ok: result.ok,
      outcome: result.outcome || (result.ok ? 'warmed' : 'failed'),
      latencyMs: status.lastLatencyMs,
      failureReason: status.lastFailureReason,
      modelRef: status.targetModel,
      model: status.model,
      purpose: 'model_warm',
      reason,
      httpStatus: status.lastHttpStatus,
    });
  }

  async function warmOnce(reason = 'manual') {
    if (inFlight) return { skipped: 'in-flight' };
    clearRetry();
    inFlight = true;
    const startedAt = clock();
    const attemptAt = new Date(startedAt).toISOString();
    status.lastAttemptAt = attemptAt;
    status.lastHttpStatus = null;
    status.targetModel = null;
    status.model = null;
    status.state = 'resolving';
    status.lastResult = 'in_progress';
    status.lastFailureReason = null;
    let target;
    try {
      if (typeof resolveTarget !== 'function') {
        throw new ModelWarmerError('native_config_unavailable');
      }
      target = await resolveTarget();
      if (!target || typeof target.modelRef !== 'string' || typeof target.model !== 'string'
          || typeof target.baseUrl !== 'string') {
        throw new ModelWarmerError('primary_model_unavailable');
      }
      status.targetModel = target.modelRef;
      status.model = target.model;
      status.state = 'checking_residency';
      const resident = await isResident(target);
      const pinned = target.model === 'qwen3.8:27b-q4_K_M'
        || target.keepAlive === -1 || target.keepAlive === '-1';
      if (resident && !(reason === 'startup' && pinned)) {
        status.state = 'resident';
        status.lastObservedResidentAt = new Date(clock()).toISOString();
        status.consecutiveFailures = 0;
        return finishAttempt({ ok: true, outcome: 'already_resident' }, startedAt, reason);
      }

      status.state = 'warming';
      const headers = { 'Content-Type': 'application/json' };
      if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;
      const response = await fetchJson(`${target.baseUrl}/api/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildWarmupBody(target)),
      });
      if (response?.model !== target.model || response.done !== true) {
        throw new ModelWarmerError('invalid_warmup_response', target.modelRef, status.lastHttpStatus);
      }
      if (!await isResident(target)) {
        throw new ModelWarmerError('model_not_resident_after_warm', target.modelRef, status.lastHttpStatus);
      }
      status.state = 'resident';
      status.lastObservedResidentAt = new Date(clock()).toISOString();
      status.lastSuccessfulWarmAt = status.lastObservedResidentAt;
      status.consecutiveFailures = 0;
      return finishAttempt({ ok: true, outcome: 'warmed' }, startedAt, reason);
    } catch (error) {
      const failureReason = safeFailureCode(error);
      if (error?.modelRef && !status.targetModel) status.targetModel = error.modelRef;
      status.state = failureReason === 'primary_provider_not_ollama' ? 'not_applicable' : 'degraded';
      status.consecutiveFailures += status.state === 'degraded' ? 1 : 0;
      return finishAttempt({ ok: false, outcome: status.state, failureReason }, startedAt, reason);
    } finally {
      inFlight = false;
      if (status.state === 'degraded') scheduleRetry();
      else if (status.state === 'resident' || status.state === 'not_applicable') clearRetry();
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { void warmOnce('interval'); }, period);
    if (typeof timer.unref === 'function') timer.unref();
    if (status.state === 'degraded') scheduleRetry();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    clearRetry();
  }

  return { warmOnce, start, stop, getStatus: snapshot, intervalMs: period };
}

module.exports = {
  DEFAULT_INTERVAL_MS,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
  clampInterval,
  primaryModelReference,
  loadOpenclawWarmupTarget,
  resolveOpenclawWarmupTarget,
  buildWarmupBody,
  createModelWarmer,
};
