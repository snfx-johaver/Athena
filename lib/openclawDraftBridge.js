'use strict';

const path = require('node:path');
const { createDeviceStore, readAgentConfig } = require('./openclawAgent');
const { currentActionSource } = require('./frostActionSource');
const { draftTransportReady, DRAFT_TRANSPORT_UNAVAILABLE } = require('./envoyDraftContract');

const METHOD = 'snfx.envoyDraft.prepare';
const TIMEOUT_MS = 130000;

async function prepareClaimedDraft({ actionId, workerId, signal }, options = {}) {
  const env = options.env || process.env;
  const config = readAgentConfig(env);
  if (!config.configured || !config.password) throw new Error('Authenticated ENVOY draft bridge is unavailable');
  const packages = options.clientPackages || await Promise.all([
    import('@openclaw/gateway-client'), import('@openclaw/gateway-protocol/version'),
  ]).then(([client, protocol]) => ({ ...client, ...protocol }));
  const store = options.deviceStore || createDeviceStore(
    options.dataDir || path.join(__dirname, '..', 'data'), { allowCreate: false }
  );
  const identity = store.loadOrCreateDeviceIdentity();
  let resolveConnected;
  let rejectConnected;
  const connected = new Promise((resolve, reject) => {
    resolveConnected = resolve;
    rejectConnected = reject;
  });
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const client = new packages.GatewayClient({
    url: config.url, password: config.password, role: 'operator',
    scopes: ['operator.read', 'operator.write'],
    minProtocol: packages.PROTOCOL_VERSION, maxProtocol: packages.PROTOCOL_VERSION,
    clientDisplayName: 'SNFX private draft bridge', clientVersion: '1',
    platform: 'linux', deviceFamily: 'server', mode: 'backend',
    deviceIdentity: identity, hostDeps: store,
    env: { ...env, OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: env.OPENCLAW_ALLOW_INSECURE_PRIVATE_WS || '1' },
    requestTimeoutMs: TIMEOUT_MS,
    onHelloOk: resolveConnected, onConnectError: rejectConnected,
    onReconnectPaused: info => rejectConnected(new Error(info.reason || 'Draft bridge connection paused')),
  });
  let rejectAbort;
  const aborted = new Promise((resolve, reject) => { rejectAbort = reject; });
  const abort = () => {
    rejectAbort(bounded.reason || new Error('Draft bridge caller disconnected'));
    client.stop();
  };
  bounded.addEventListener('abort', abort, { once: true });
  try {
    bounded.throwIfAborted();
    client.start();
    await Promise.race([connected, aborted]);
    return await Promise.race([
      client.request(METHOD, { action_id: actionId, worker_id: workerId }, { timeoutMs: TIMEOUT_MS }),
      aborted,
    ]);
  } finally {
    bounded.removeEventListener('abort', abort);
    client.stop();
  }
}

function createDraftBridgeHandler({ store, workerIdFor, prepare = prepareClaimedDraft, logger, env = process.env }) {
  return async (req, res) => {
    const body = req.body;
    const worker = workerIdFor(body?.worker_id);
    if (req.frostActionRuntime !== 'openclaw' || !worker
        || !/^[a-f0-9-]{36}$/i.test(req.params.id)
        || !body || typeof body.worker_id !== 'string'
        || Object.keys(body).length !== 1 || Object.keys(body).some(key => key !== 'worker_id')) {
      return res.status(400).json({ error: 'An exact OpenClaw claimed draft identity is required' });
    }
    if (!draftTransportReady(env)) return res.status(503).json({ error: DRAFT_TRANSPORT_UNAVAILABLE });
    const controller = new AbortController();
    const disconnect = () => { if (!res.writableEnded) controller.abort(new Error('Draft bridge request disconnected')); };
    res.on('close', disconnect);
    try {
      const row = await store.getClaimedSource(req.params.id, 'openclaw', worker);
      const source = currentActionSource(row, { runtime: 'openclaw', workerId: worker });
      if (!source || source.action.agent_key !== 'envoy'
          || source.action.capability !== 'linkedin.scheduler.draft'
          || source.action.authorization_mode !== 'prepare') {
        return res.status(409).json({ error: 'Current authorized ENVOY draft claim is unavailable' });
      }
      const result = await prepare({ actionId: req.params.id, workerId: worker, signal: controller.signal });
      res.json({ result });
    } catch (error) {
      logger.error('app', 'Authenticated ENVOY draft bridge failed', { message: error.message });
      if (!controller.signal.aborted) res.status(503).json({ error: 'Authenticated ENVOY draft execution is unavailable' });
    } finally {
      res.removeListener('close', disconnect);
    }
  };
}

module.exports = { METHOD, TIMEOUT_MS, prepareClaimedDraft, createDraftBridgeHandler };
