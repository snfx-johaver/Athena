'use strict';

const { nativeConnection, modelName, modelsPayload } = require('./llamaExplorer');
const { admitEndpoint, fetchLocalInference } = require('./llamaConnection');
const { boundedBody } = require('./architectureStatus');
const { readAvailability } = require('./llamaRuntime');
const DEFAULT_INTERVAL_MS = 120000;
const MIN_INTERVAL_MS = 60000;
const MAX_INTERVAL_MS = 3600000;
const REQUEST_TIMEOUT_MS = 60000;

function clampInterval(value) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return DEFAULT_INTERVAL_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Number(value)));
}

function primaryModelReference(value) {
  return typeof value === 'string' ? value : value?.primary;
}

function resolveOpenclawWarmupTarget(response, credential) {
  const config = response?.config;
  const frost = config?.agents?.entries?.frost || config?.agents?.entries?.main;
  let modelRef = primaryModelReference(frost?.model ?? config?.agents?.defaults?.model);
  if (typeof modelRef !== 'string' || !modelRef.startsWith('llama/')) {
    throw Object.assign(new Error('primary_provider_not_llama'), { code: 'primary_provider_not_llama' });
  }
  let slot;
  if (modelRef === 'llama/frost-live' || modelRef === 'llama/frost-bg') {
    modelRef = 'llama/frost-bg';
    slot = config.agents?.defaults?.models?.[modelRef]?.params?.extraBody?.id_slot;
    if (slot !== 1) {
      throw Object.assign(new Error('llama_background_slot_not_configured'), { code: 'llama_background_slot_not_configured' });
    }
  }
  const model = modelName(modelRef.slice(6));
  const target = nativeConnection(response, credential);
  if (config.models.providers.llama.models?.filter(row => row?.id === model).length !== 1) {
    throw Object.assign(new Error('llama_primary_model_not_unique'), { code: 'llama_primary_model_not_unique' });
  }
  return { ...target, modelRef, model, ...(slot !== undefined ? { slot } : {}) };
}

async function loadOpenclawWarmupTarget(connect, credential) {
  const connection = await connect({ scopes: ['operator.admin'], requireExistingScopes: true,
    clientDisplayName: 'Athena native model warmer' });
  try { return resolveOpenclawWarmupTarget(await connection.request('config.get', {}), credential); }
  finally { await connection.stop(); }
}

function buildWarmupBody(target) {
  return { model: target.model, messages: [{ role: 'user', content: 'ping' }],
    stream: false, max_tokens: 1, temperature: 0, reasoning_effort: 'none',
    ...(target.slot !== undefined ? { id_slot: target.slot } : {}) };
}

function createModelWarmer({ resolveTarget, intervalMs = DEFAULT_INTERVAL_MS, fetchImpl = globalThis.fetch,
  onResult = () => {}, requestTimeoutMs = REQUEST_TIMEOUT_MS, clock = Date.now, configuredEndpoint, lookupImpl } = {}) {
  const period = clampInterval(intervalMs);
  let timer = null;
  let inFlight = false;
  const status = { state: 'unknown', purpose: 'model_warm', targetModel: null, model: null,
    lastAttemptAt: null, lastSuccessfulWarmAt: null, lastObservedResidentAt: null,
    lastResult: null, lastHttpStatus: null, lastFailureReason: null, consecutiveFailures: 0 };
  async function warmOnce(reason = 'manual') {
    if (inFlight) return { skipped: 'in-flight' };
    inFlight = true;
    const started = clock();
    Object.assign(status, { state: 'resolving', targetModel: null, model: null,
      lastAttemptAt: new Date(started).toISOString(), lastHttpStatus: null });
    try {
      const target = await resolveTarget();
      const base = await admitEndpoint(target.baseUrl, { configuredEndpoint, lookupImpl });
      status.targetModel = target.modelRef;
      status.model = target.model;
      const headers = target.apiKey ? { Authorization: 'Bearer ' + target.apiKey } : {};
      const signal = AbortSignal.timeout(requestTimeoutMs);
      const availability = await readAvailability(base, { fetchImpl, headers, signal, clock, lookupImpl });
      if (availability.health.state !== 'observed' || availability.slots.state !== 'observed') {
        throw Object.assign(new Error('llama_availability_unavailable'), { code: 'llama_availability_unavailable' });
      }
      if (availability.slots.available < 1) {
        throw Object.assign(new Error('llama_slots_busy'), { code: 'llama_slots_busy' });
      }
      if (target.slot !== undefined) {
        const selected = availability.slots.entries.find(row => row.id === target.slot);
        if (!selected) {
          throw Object.assign(new Error('llama_background_slot_unavailable'), { code: 'llama_background_slot_unavailable' });
        }
        if (!selected.available) {
          throw Object.assign(new Error('llama_slots_busy'), { code: 'llama_slots_busy' });
        }
      }
      async function request(suffix, init = {}) {
        const response = await fetchLocalInference(base, suffix, { ...init, signal,
          headers: { ...headers, ...(init.headers || {}) } }, { fetchImpl, lookupImpl });
        status.lastHttpStatus = response.status;
        if (!response.ok) {
          await response.body?.cancel();
          throw Object.assign(new Error('llama_http_error'), { code: 'llama_http_' + response.status });
        }
        return boundedBody(response, true);
      }
      const models = modelsPayload(await request('/models'));
      if (!models.some(row => row.name === target.model)) {
        throw Object.assign(new Error('model_not_served'), { code: 'model_not_served' });
      }
      status.state = 'warming';
      const response = await request('/chat/completions', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(buildWarmupBody(target)) });
      if (response?.model !== target.model || !Array.isArray(response.choices)
          || response.choices.length !== 1 || !['stop', 'length'].includes(response.choices[0]?.finish_reason)
          || response.choices[0]?.message?.role !== 'assistant') {
        throw Object.assign(new Error('invalid_warmup_response'), { code: 'invalid_warmup_response' });
      }
      Object.assign(status, { state: 'warmed', lastSuccessfulWarmAt: new Date(clock()).toISOString(),
        lastResult: 'warmed', lastFailureReason: null, consecutiveFailures: 0 });
    } catch (error) {
      const code = error?.code;
      Object.assign(status, { state: code === 'primary_provider_not_llama' ? 'not_applicable' : 'degraded',
        lastResult: 'failed',
        lastFailureReason: /^(?:llama_|native_|model_|primary_provider_)[a-z0-9_]+$/.test(code || '')
          ? code : 'warmup_failed', consecutiveFailures: status.consecutiveFailures + 1 });
    } finally { inFlight = false; }
    const result = { ...status, ok: status.state === 'warmed', outcome: status.state, reason,
      modelRef: status.targetModel, failureReason: status.lastFailureReason, latencyMs: Math.max(0, clock() - started) };
    onResult(result);
    return result;
  }
  function start() {
    if (!timer) {
      timer = setInterval(() => { void warmOnce('interval'); }, period);
      timer.unref?.();
    }
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  return { warmOnce, start, stop, getStatus: () => ({ ...status }), intervalMs: period };
}

module.exports = { DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS, MAX_INTERVAL_MS, REQUEST_TIMEOUT_MS,
  clampInterval, primaryModelReference, resolveOpenclawWarmupTarget, loadOpenclawWarmupTarget,
  buildWarmupBody, createModelWarmer };
