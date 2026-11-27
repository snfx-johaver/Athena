'use strict';

const path = require('node:path');
const { createDeviceStore, readAgentConfig } = require('./openclawAgent');
const { supportsImages, selectMediaModel } = require('../public/js/frost/mediaModelPolicy');

function modelRoute(value) {
  if (typeof value !== 'string' || value.length > 200
      || !/^[a-z0-9][a-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value)) {
    throw new Error('Select an available OpenClaw model');
  }
  const slash = value.indexOf('/');
  if (value.slice(slash + 1).split('/').some(part => part === '.' || part === '..')) {
    throw new Error('Select an available OpenClaw model');
  }
  return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}

function normalizeModels(result) {
  if (!result || !Array.isArray(result.models)) throw new Error('Invalid OpenClaw model catalogue');
  if (result.models.some(row => !row || typeof row.provider !== 'string'
      || typeof row.id !== 'string' || typeof row.name !== 'string'
      || (row.input !== undefined && (!Array.isArray(row.input) || row.input.length > 64
        || !row.input.every(value => typeof value === 'string' && /^[a-z0-9._-]{1,64}$/i.test(value)))))) {
    throw new Error('Invalid OpenClaw model entry');
  }
  const ids = new Set();
  return result.models.filter(row => row && row.available === true
    && (!row.agentRuntime || row.agentRuntime.id === 'openclaw')
    && (!row.input || row.input.includes('text'))).map(row => {
    const id = row.id.startsWith(row.provider + '/') ? row.id : row.provider + '/' + row.id;
    modelRoute(id);
    if (ids.has(id)) throw new Error('Duplicate OpenClaw model entry');
    ids.add(id);
    return {
      id, name: row.name.slice(0, 200), owned_by: row.provider, runtime: 'openclaw',
      dataBoundary: row.provider === 'github-copilot' ? 'cloud' : 'runtime',
      ...modelMetadata(row),
    };
  });
}

function modelMetadata(row) {
  const result = {};
  if (Array.isArray(row.input)) result.input = [...new Set(row.input)];
  if (Array.isArray(row.capabilities) && row.capabilities.length <= 64
      && row.capabilities.every(value => typeof value === 'string' && /^[a-z0-9._-]{1,64}$/i.test(value))) {
    result.capabilities = [...new Set(row.capabilities)];
  } else if (row.capabilities && typeof row.capabilities === 'object' && !Array.isArray(row.capabilities)
      && Object.keys(row.capabilities).length <= 64
      && Object.entries(row.capabilities).every(([key, value]) => /^[a-z0-9._-]{1,64}$/i.test(key) && typeof value === 'boolean')) {
    result.capabilities = { ...row.capabilities };
  }
  if (Number.isFinite(row.codingPriority) && Math.abs(row.codingPriority) <= 1000000) result.codingPriority = row.codingPriority;
  for (const key of ['toolSupport', 'supportsTools']) {
    if (typeof row[key] === 'boolean') result[key] = row[key];
  }
  for (const key of ['contextWindow', 'contextLength']) {
    if (Number.isSafeInteger(row[key]) && row[key] > 0 && row[key] <= 100000000) result[key] = row[key];
  }
  if (['healthy', 'degraded', 'unhealthy', 'unavailable', 'unknown'].includes(row.health)) result.health = row.health;
  return result;
}

function validateModelCatalogue(models, model, { requiresImages = false, experience = 'chat' } = {}) {
  const entry = models.find(candidate => candidate.id === model);
  if (!entry) return { ok: false, status: 422,
    error: 'The selected OpenClaw model is unavailable', reason: 'model_unavailable' };
  if (requiresImages && !supportsImages(entry)) return { ok: false, status: 422,
    error: 'The selected OpenClaw model does not declare image input support. Select a vision model.',
    reason: 'model_not_image_capable' };
  if (requiresImages && !selectMediaModel([entry], { manualModel: model, experience }).selectedModel) {
    return { ok: false, status: 422,
      error: 'The selected image model is unhealthy or lacks usable tools for this experience.',
      reason: 'model_media_unavailable' };
  }
  return { ok: true };
}

async function loadOpenclawModels(options = {}) {
  const env = options.env || process.env;
  const config = readAgentConfig(env);
  if (!config.configured || !config.password) throw new Error('OpenClaw is not configured');
  const packages = options.clientPackages || await Promise.all([
    import('@openclaw/gateway-client'), import('@openclaw/gateway-protocol/version'),
  ]).then(([client, protocol]) => ({ ...client, ...protocol }));
  const store = options.deviceStore || createDeviceStore(
    options.dataDir || path.join(__dirname, '..', 'data'), { allowCreate: false },
  );
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(10000)])
    : AbortSignal.timeout(10000);
  let client;
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      client?.stop();
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    signal.throwIfAborted();
    let resolveConnected;
    let rejectConnected;
    const connected = new Promise((resolve, reject) => {
      resolveConnected = resolve;
      rejectConnected = reject;
    });
    client = new packages.GatewayClient({
      url: config.url, password: config.password, role: 'operator', scopes: ['operator.read'],
      minProtocol: packages.PROTOCOL_VERSION, maxProtocol: packages.PROTOCOL_VERSION,
      clientDisplayName: 'Athena model catalogue', clientVersion: '1',
      platform: 'linux', deviceFamily: 'server', mode: 'backend',
      deviceIdentity: store.loadOrCreateDeviceIdentity(), hostDeps: store,
      env: { ...env, OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: env.OPENCLAW_ALLOW_INSECURE_PRIVATE_WS || '1' },
      requestTimeoutMs: 10000, onHelloOk: resolveConnected, onConnectError: rejectConnected,
      onReconnectPaused: info => rejectConnected(new Error(info.reason || 'OpenClaw connection paused')),
    });
    client.start();
    await Promise.race([connected, aborted]);
    const result = await Promise.race([
      // Stock buildPublicModelProjection exposes native input only with includeDetails.
      client.request('models.list', { agentId: options.agentId || 'main', view: 'all', includeDetails: true },
        { timeoutMs: 10000 }),
      aborted,
    ]);
    return normalizeModels(result);
  } finally {
    signal.removeEventListener('abort', onAbort);
    client?.stop();
  }
}

module.exports = { loadOpenclawModels, modelRoute, normalizeModels, validateModelCatalogue };
