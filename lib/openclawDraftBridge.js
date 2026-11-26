'use strict';

const path = require('node:path');
const { createDeviceStore, readAgentConfig } = require('./openclawAgent');
const { currentActionSource } = require('./frostActionSource');
const {
  draftTransportReady, DRAFT_TRANSPORT_UNAVAILABLE, ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE,
  projectIsolatedEmptyOutputDiagnostics,
} = require('./envoyDraftContract');

const METHOD = 'snfx.envoyDraft.prepare';
const TIMEOUT_MS = 130000;
const MAX_RESPONSE_BYTES = 65536;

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
    clientDisplayName: 'Athena private draft bridge', clientVersion: '1',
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

function createDraftBridgeHandler({
  store, workerIdFor, prepare = prepareClaimedDraft, logger, env = process.env,
  heartbeatMs = 4000, timeoutMs = TIMEOUT_MS,
}) {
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
    let heartbeat;
    let deadline;
    let streaming = false;
    let abortRequest;
    const disconnect = () => { if (!res.writableEnded) controller.abort(new Error('Draft bridge request disconnected')); };
    res.on('close', disconnect);
    const finish = body => {
      const text = JSON.stringify(body);
      if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES - 64) {
        throw new Error('Authenticated draft response exceeds its transport bound');
      }
      if (!res.destroyed && !controller.signal.aborted) res.end(text);
    };
    try {
      const row = await store.getClaimedSource(req.params.id, 'openclaw', worker);
      const source = currentActionSource(row, { runtime: 'openclaw', workerId: worker });
      if (!source || source.action.agent_key !== 'envoy'
          || source.action.capability !== 'linkedin.scheduler.draft'
          || source.action.authorization_mode !== 'prepare') {
        return res.status(409).json({ error: 'Current authorized ENVOY draft claim is unavailable' });
      }
      controller.signal.throwIfAborted();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      streaming = true;
      res.write('\n');
      let frames = 1;
      heartbeat = setInterval(() => {
        if (!res.destroyed && !res.writableEnded && !controller.signal.aborted && frames < 33) {
          res.write('\n');
          frames++;
        }
      }, Math.min(heartbeatMs, 4000));
      deadline = setTimeout(() => controller.abort(new Error('Draft bridge response timed out')),
        Math.min(timeoutMs, TIMEOUT_MS));
      const aborted = new Promise((resolve, reject) => {
        abortRequest = () => reject(controller.signal.reason);
        controller.signal.addEventListener('abort', abortRequest, { once: true });
      });
      const result = await Promise.race([
        prepare({ actionId: req.params.id, workerId: worker, signal: controller.signal }), aborted,
      ]);
      finish({ result });
    } catch (error) {
      const diagnostics = projectIsolatedEmptyOutputDiagnostics(error?.details);
      logger.error('app', 'Authenticated ENVOY draft bridge failed', {
        message: error.message,
        ...(diagnostics ? { failure_diagnostics: diagnostics } : {}),
      });
      if (streaming) {
        if (!res.destroyed && !res.writableEnded) {
          res.end(JSON.stringify({ error: {
            code: 'envoy_draft_transport_failed',
            message: 'Authenticated ENVOY draft execution is unavailable',
            ...(diagnostics ? {
              details: { code: ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE, ...diagnostics },
            } : {}),
          } }));
        }
      } else if (!controller.signal.aborted) {
        res.status(503).json({ error: 'Authenticated ENVOY draft execution is unavailable' });
      }
    } finally {
      clearInterval(heartbeat);
      clearTimeout(deadline);
      if (abortRequest) controller.signal.removeEventListener('abort', abortRequest);
      res.removeListener('close', disconnect);
    }
  };
}

module.exports = { METHOD, TIMEOUT_MS, MAX_RESPONSE_BYTES, prepareClaimedDraft, createDraftBridgeHandler };
