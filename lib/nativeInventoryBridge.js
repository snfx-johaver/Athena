'use strict';

const path = require('node:path');
const { createDeviceStore, readAgentConfig } = require('./openclawAgent');

const TIMEOUT_MS = 18000;
const MAX_BYTES = 1024 * 1024;
const PROVIDERS = Object.freeze({
  unifi: { tool: 'unifi_network__read', operation: 'devices' },
  portainer: { tool: 'portainer_inventory__read', operation: 'containers' },
});

async function callNative(method, params, { signal } = {}, options = {}) {
  const env = options.env || process.env;
  const config = readAgentConfig(env);
  if (!config.configured || !config.password) throw new Error('native-inventory-not-configured');
  const packages = options.clientPackages || await Promise.all([
    import('@openclaw/gateway-client'), import('@openclaw/gateway-protocol/version'),
  ]).then(([client, protocol]) => ({ ...client, ...protocol }));
  const store = options.deviceStore || createDeviceStore(
    options.dataDir || path.join(__dirname, '..', 'data'), { allowCreate: false }
  );
  const identity = store.loadOrCreateDeviceIdentity();
  const bounded = signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
  let resolveConnected, rejectConnected, rejectAbort;
  const connected = new Promise((resolve, reject) => { resolveConnected = resolve; rejectConnected = reject; });
  const aborted = new Promise((resolve, reject) => { rejectAbort = reject; });
  const client = new packages.GatewayClient({
    url: config.url, password: config.password, role: 'operator',
    scopes: ['operator.read', 'operator.write', 'operator.admin'],
    minProtocol: packages.PROTOCOL_VERSION, maxProtocol: packages.PROTOCOL_VERSION,
    clientDisplayName: 'Athena native inventory', clientVersion: '1',
    platform: 'linux', deviceFamily: 'server', mode: 'backend',
    deviceIdentity: identity, hostDeps: store,
    env: { ...env, OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: env.OPENCLAW_ALLOW_INSECURE_PRIVATE_WS || '1' },
    requestTimeoutMs: TIMEOUT_MS,
    onHelloOk: resolveConnected, onConnectError: rejectConnected,
    onReconnectPaused: () => rejectConnected(new Error('native-inventory-unavailable')),
  });
  const abort = () => { rejectAbort(new Error('native-inventory-cancelled')); client.stop(); };
  bounded.addEventListener('abort', abort, { once: true });
  try {
    bounded.throwIfAborted();
    client.start();
    await Promise.race([connected, aborted]);
    const result = await Promise.race([
      client.request(method, params, { timeoutMs: TIMEOUT_MS }), aborted,
    ]);
    if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_BYTES) throw new Error('native-inventory-response-too-large');
    return result;
  } finally {
    bounded.removeEventListener('abort', abort);
    client.stop();
  }
}

function createNativeInventoryBridge({ call = callNative } = {}) {
  function provider(name) {
    if (!Object.hasOwn(PROVIDERS, name)) throw new Error('invalid-inventory-provider');
    return PROVIDERS[name];
  }
  async function read(name, input) {
    const definition = provider(name);
    if (input?.toolName !== definition.tool || input.args?.operation !== definition.operation
        || Object.keys(input.args).length !== 1) throw new Error('invalid-inventory-read');
    // No guessed agent/session identity. Native tools.invoke resolves its
    // configured primary, authorizes it and enforces the current tool policy.
    const receipt = await call('tools.invoke', { name: definition.tool, args: input.args,
      conversationReadOrigin: 'direct-operator' }, { signal: input.signal });
    if (receipt?.ok !== true || receipt.toolName !== definition.tool || receipt.source !== 'plugin'
        || !receipt.output || receipt.output.isError === true) throw new Error('native-inventory-read-rejected');
    return receipt;
  }
  async function readHealth(domain, { signal }) {
    const toolName = `unifi_${domain}__read`;
    const receipt = await call('tools.invoke', { name: toolName, args: { operation: 'health' },
      conversationReadOrigin: 'direct-operator' }, { signal });
    if (receipt?.ok !== true || receipt.toolName !== toolName || receipt.source !== 'plugin'
        || !receipt.output || receipt.output.isError === true) throw new Error('native-health-read-rejected');
    return receipt;
  }
  async function manage(name, action, values, signal) {
    provider(name);
    if (!['get', 'update', 'test'].includes(action)) throw new Error('invalid-inventory-management');
    if (action === 'update') {
      const keys = name === 'unifi' ? ['origin', 'certificateSha256', 'site', 'username', 'password']
        : ['origin', 'certificateSha256', 'apiKey'];
      if (!values || typeof values !== 'object' || Array.isArray(values)
          || Object.keys(values).some(key => !['expectedRevision', 'values', 'clearCredentials', 'resetToDeployment'].includes(key))
          || typeof values.expectedRevision !== 'string' || values.expectedRevision.length > 64
          || values.values !== undefined && (!values.values || typeof values.values !== 'object'
            || Array.isArray(values.values) || Object.keys(values.values).some(key => !keys.includes(key))
            || Object.values(values.values).some(value => typeof value !== 'string' || value.length > 2048))
          || Buffer.byteLength(JSON.stringify(values), 'utf8') > 16384) throw new Error('invalid-inventory-settings');
    }
    const result = await call('snfx.inventory.' + name + '.' + action, values || {}, { signal });
    // Project a finite public schema. Even a broken native peer cannot return
    // service passwords, tokens, raw tool results or private file paths.
    if (action === 'test') {
      const expected = name === 'unifi' ? 'unifi-direct' : 'portainer-native';
      const observed = Date.parse(result?.observedAt);
      if (result?.ok !== true || result.source !== expected || result.complete !== true
          || !Number.isInteger(result.count) || result.count < 0 || result.count > 200
          || !Number.isFinite(observed) || observed > Date.now() + 60000 || observed < Date.now() - 60000) {
        throw new Error('native-inventory-test-unverified');
      }
      return { ok: true, source: expected, count: result.count, observedAt: result.observedAt,
        complete: true, scope: name === 'portainer' ? 'authorized-docker-endpoints' : 'configured-site' };
    }
    if (result?.provider !== name || result.owner !== 'openclaw-native'
        || typeof result.revision !== 'string' || result.revision.length > 64
        || !['deployment', 'override'].includes(result.mode) || typeof result.configured !== 'boolean'
        || typeof result.secretConfigured !== 'boolean') throw new Error('native-inventory-status-invalid');
    const text = (value, max) => typeof value === 'string' && value.length <= max ? value : '';
    let origin = '';
    if (result.origin) {
      let parsed;
      try { parsed = new URL(result.origin); } catch { throw new Error('native-inventory-status-invalid'); }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password
          || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('native-inventory-status-invalid');
      origin = parsed.origin;
    }
    return { provider: name, revision: result.revision, mode: result.mode, configured: result.configured,
      secretConfigured: result.secretConfigured, owner: 'openclaw-native',
      reason: result.configured ? 'configured-not-tested' : 'credentials-unavailable',
      origin, certificateSha256: text(result.certificateSha256, 64),
      ...(name === 'unifi' ? { site: text(result.site, 80), username: text(result.username, 160) } : {}) };
  }
  return { readUnifiInventory: input => read('unifi', input),
    readPortainerInventory: input => read('portainer', input),
    readUnifiHealth: input => readHealth('network', input),
    readProtectHealth: input => readHealth('protect', input), manage };
}

function createInventoryAdminHandler({ bridge, action, invalidate, audit, logError }) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!Object.hasOwn(PROVIDERS, req.params.provider)) return res.status(400).json({ error: 'Unknown inventory provider' });
    const controller = new AbortController();
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', disconnect);
    try {
      const result = await bridge.manage(req.params.provider, action,
        action === 'update' ? req.body : {}, controller.signal);
      if (action === 'update') invalidate();
      if (action !== 'get') audit(req, action, req.params.provider);
      res.json(result);
    } catch (error) {
      const invalid = error.message === 'invalid-inventory-settings';
      logError({ provider: req.params.provider, action, reason: invalid ? 'invalid-settings' : 'native-owner-unavailable' });
      res.status(invalid ? 400 : 503).json({ error: invalid ? 'Invalid native inventory settings'
        : action === 'update'
          ? 'Native setup was not confirmed. Reload status before retrying; any committed change is retained.'
          : 'Authenticated native inventory binding unavailable. Check native plugin, paired operator authority, credentials and grants.' });
    } finally { res.removeListener('close', disconnect); }
  };
}

module.exports = { createNativeInventoryBridge, createInventoryAdminHandler, callNative, PROVIDERS, TIMEOUT_MS };
