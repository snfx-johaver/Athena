import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire('/adapter/lib/agentRuntimeAdapters.js');
const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('/adapter/lib/agentRuntimeAdapters.js');
const { createDeviceStore, sessionKeyFor } = require('/adapter/lib/openclawAgent.js');
const { GatewayClient } = await import('/adapter/node_modules/@openclaw/gateway-client/dist/index.mjs');
const { PROTOCOL_VERSION } = await import('/adapter/node_modules/@openclaw/gateway-protocol/dist/version.mjs');
const report = value => {
  console.log(JSON.stringify(value));
  fs.appendFileSync('/work/results.jsonl', JSON.stringify(value) + '\n');
};
const env = { ...process.env, OPENCLAW_GATEWAY_URL: 'ws://127.0.0.1:18789',
  OPENCLAW_GATEWAY_PASSWORD: 'exec-fixture-not-a-secret', OPENCLAW_AGENT_TIMEOUT_MS: '60000',
  OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: '1' };
const dataDir = '/work/adapter-data';
const store = createDeviceStore(dataDir);
store.loadOrCreateDeviceIdentity();
const clients = [];
async function connect(label, scopes, caps, deviceStore = store) {
  let ready, reject;
  const hello = new Promise((resolve, fail) => { ready = resolve; reject = fail; });
  const client = new GatewayClient({
    url: env.OPENCLAW_GATEWAY_URL, password: env.OPENCLAW_GATEWAY_PASSWORD,
    role: 'operator', scopes, caps, minProtocol: PROTOCOL_VERSION, maxProtocol: PROTOCOL_VERSION,
    clientDisplayName: label, mode: 'backend', platform: 'linux', deviceFamily: 'server',
    deviceIdentity: deviceStore.loadOrCreateDeviceIdentity(), hostDeps: deviceStore, env,
    onHelloOk(value) { report({ kind: 'hello', label, requestedScopes: scopes, caps,
      grantedScopes: value.auth?.scopes, server: value.server }); ready(value); },
    onConnectError: reject,
    onEvent(frame) { if (frame.event.includes('approval')) report({ kind: 'event', label, frame }); },
  });
  clients.push(client);
  client.start();
  await hello;
  return client;
}
class RecordedGatewayClient extends GatewayClient {
  constructor(options) {
    super({ ...options, onHelloOk(value) {
      report({ kind: 'adapter-hello', requestedScopes: options.scopes, caps: options.caps,
        grantedScopes: value.auth?.scopes, server: value.server });
      options.onHelloOk(value);
    }, onEvent(frame) {
      if (frame.event.includes('approval')) report({ kind: 'adapter-event', frame });
      options.onEvent(frame);
    } });
  }
  async request(method, params, options) {
    try {
      const result = await super.request(method, params, options);
      if (method.includes('approval') || method === 'sessions.messages.subscribe') {
        report({ kind: 'adapter-rpc', method, params, result });
      }
      return result;
    } catch (error) {
      report({ kind: 'adapter-error', method, message: error.message, code: error.code });
      throw error;
    }
  }
}
const options = { env, dataDir, deviceStore: store,
  clientPackages: { GatewayClient: RecordedGatewayClient, PROTOCOL_VERSION } };
const adapter = createOpenClawRuntimeAdapter({ ...options,
  nativeAgentAdmission: createNativeAgentAdmission(options) });
try {
  const requester = await connect('exec-api-requester',
    ['operator.read', 'operator.write', 'operator.approvals'], []);
  const controlKey = sessionKeyFor('exec-api-controls', 'main');
  await requester.request('sessions.create', { key: controlKey, agentId: 'main' });
  const missingRoute = await requester.request('exec.approval.request', {
    id: crypto.randomUUID(), command: "printf 'unrouted-control\\n'", host: 'gateway',
    agentId: 'main', sessionKey: controlKey, timeoutMs: 3000, twoPhase: true,
    requireDeliveryRoute: true,
  });
  report({ kind: 'missing-route-control', result: missingRoute });
  assert.notEqual(missingRoute.deliveryRoute, 'approval-client');
  assert.notEqual(missingRoute.decision, 'allow-once');
  const noApprovalScope = await connect('exec-api-no-approval-scope',
    ['operator.read', 'operator.write'], ['approvals']);
  await assert.rejects(noApprovalScope.request('exec.approval.resolve', {
    id: missingRoute.id, decision: 'allow-once',
  }), error => {
    report({ kind: 'missing-scope-control', message: error.message,
      code: error.code, details: error.details });
    return /operator.approvals|missing scope/i.test(error.message);
  });
  await noApprovalScope.stopAndWait();
  const route = await connect('exec-api-reviewer',
    ['operator.read', 'operator.write', 'operator.approvals'], ['approvals']);
  for (const decision of ['allow-once', 'deny']) {
    const runId = crypto.randomUUID();
    const seed = `exec-api-${decision}-${runId}`;
    const key = sessionKeyFor(seed, 'main');
    const created = await requester.request('sessions.create', { key, agentId: 'main' });
    report({ kind: 'session-created', created });
    const task = { objective: 'Metadata-only exec approval lifecycle', repository_context: {
      nativeAgent: { sessionSeed: seed, runId } } };
    const command = `printf 'native-exec-api-${decision}\\n'`;
    const registered = await requester.request('exec.approval.request', {
      id: crypto.randomUUID(), command, host: 'gateway', agentId: 'main', sessionKey: key,
      timeoutMs: 30000, twoPhase: true, requireDeliveryRoute: true,
    });
    report({ kind: 'registered', decision, command, registered });
    assert.equal(registered.status, 'accepted');
    assert.equal(registered.deliveryRoute, 'approval-client');
    const snapshot = await adapter.reconcileNativeTurn(task, {}, { kind: 'snapshot' });
    report({ kind: 'snapshot', decision, snapshot });
    const pending = snapshot.nativeProjection?.approvals?.items.find(item => item.id === registered.id);
    assert(pending, 'The real Gateway snapshot must expose the exact native request');
    assert.equal(pending.kind, 'exec');
    assert.equal(pending.title, command);
    assert.equal(pending.sourceSessionKey, key);
    for (const change of [{ id: 'foreign-id' }, { sourceSessionKey: 'agent:main:foreign' }, { kind: 'plugin' }]) {
      const rejected = await adapter.reconcileNativeTurn(task, {}, { kind: 'resolve', decision,
        binding: { id: pending.id, sourceSessionKey: key, kind: 'exec', ...change } });
      report({ kind: 'binding-control', decision, change, ok: rejected.ok, reason: rejected.reason });
      assert.equal(rejected.ok, false);
    }
    const resolved = await adapter.reconcileNativeTurn(task, {}, { kind: 'resolve', decision,
      binding: { id: pending.id, sourceSessionKey: pending.sourceSessionKey, kind: pending.kind } });
    report({ kind: 'resolved', decision, resolved });
    assert.equal(resolved.ok, true);
    const terminal = await requester.request('exec.approval.waitDecision', { id: registered.id, timeoutMs: 1000 });
    report({ kind: 'terminal', decision, terminal });
    assert.equal(terminal.decision, decision);
    const replay = await adapter.reconcileNativeTurn(task, {}, { kind: 'resolve', decision,
      binding: { id: pending.id, sourceSessionKey: key, kind: 'exec' } });
    report({ kind: 'replay', decision, ok: replay.ok, reason: replay.reason });
    assert.equal(replay.ok, false);
  }
  await route.stopAndWait();
  assert.equal(JSON.parse(fs.readFileSync(process.env.OPENCLAW_CONFIG_PATH)).tools.exec.security, 'deny');
  report({ kind: 'passed', qualifier: 'native exec API lifecycle; no command execution; exec security remains deny' });
} finally {
  for (const client of clients) await client.stopAndWait().catch(() => client.stop());
}
