import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire('/adapter/lib/agentRuntimeAdapters.js');
const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('/adapter/lib/agentRuntimeAdapters.js');
const env = { ...process.env, OPENCLAW_GATEWAY_URL: 'ws://127.0.0.1:18789',
  OPENCLAW_GATEWAY_PASSWORD: 'acceptance-token-0123456789abcdef0123456789',
  OPENCLAW_AGENT_TIMEOUT_MS: '90000', OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: '1' };
const dataDir = '/work/adapter-data';
const readEvidence = () => fs.readFileSync('/work/evidence.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
const report = value => {
  console.log(JSON.stringify(value));
  fs.appendFileSync('/work/results.jsonl', JSON.stringify(value) + '\n');
};
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const entityId = '123e4567-e89b-42d3-a456-426614174001';
const cases = ['allow', 'deny', 'substitute', ...['observation', 'state', 'index', 'retract']
  .flatMap(name => [name, `${name}-deny`, `${name}-substitute`])];
for (const name of cases) {
  const operation = name.split('-')[0];
  const denied = name === 'deny' || name.endsWith('-deny');
  const substituted = name === 'substitute' || name.endsWith('-substitute');
  let tool = 'keeper_entity_resolve';
  let path = '/entities/resolve';
  let method = 'POST';
  let input = { idempotency_key: `fixture-${name}`, kind: 'service', name: `fixture-${name}`,
    observed_at: '2026-10-23T00:00:00Z', identities: [{ namespace: 'native-fixture', key: name }] };
  if (operation === 'observation' || operation === 'retract') {
    tool = 'keeper_observation_write'; path = '/observations';
    input = { idempotency_key: `fixture-${name}`, entity_id: entityId, kind: 'fact', predicate: 'fixture-note',
      value: { note: 'synthetic approval-bound fact' }, source: { system: 'fixture', key: name },
      observed_at: '2026-10-23T00:00:00Z', valid_from: '2026-10-23T00:00:00Z', expected_revision: 0 };
    if (operation === 'retract') Object.assign(input, {
      id: entityId, expected_revision: 1, status: 'retracted', reason: 'Explicit synthetic retraction',
    });
  } else if (operation === 'state') {
    tool = 'keeper_state_write'; path = '/state'; method = 'PUT';
    input = { idempotency_key: `fixture-${name}`, entity_id: entityId, key: 'fixture-health', value: 'ready',
      source: { system: 'fixture', key: name }, observed_at: '2026-10-23T00:00:00Z',
      expires_at: '2026-10-24T00:00:00Z', expected_revision: 0 };
  } else if (operation === 'index') {
    tool = 'keeper_semantic_index'; path = '/semantic/index';
    input = { observation_ids: [entityId] };
  }
  fs.writeFileSync('/work/scenario.json', JSON.stringify({ name, tool, input }));
  const adapter = createOpenClawRuntimeAdapter({ env, dataDir,
    nativeAgentAdmission: createNativeAgentAdmission({ env, dataDir }) });
  const runId = crypto.randomUUID();
  const task = { id: `task-${name}`, status: 'running', objective: `Resolve synthetic fixture-${name} entity.`,
    repository_context: { chatModel: 'mock/mock', nativeAgent: { sessionSeed: `${name}-${runId}`, runId } } };
  const turn = adapter.startNativeTurn(task, { env, dataDir, onLifecycleEvent() {}, onLifecycleError() {} });
  let result = null;
  turn.then(value => { result = value; });
  let approval = null;
  let receipt = null;
  for (let n = 0; n < 75 && result === null; n++) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const snapshot = await adapter.reconcileNativeTurn(task, { env, dataDir }, { kind: 'snapshot' });
    const pending = snapshot?.nativeProjection?.approvals?.items?.[0];
    if (pending && !approval) {
      approval = pending;
      report({ kind: 'approval', case: name, approval });
      receipt = await adapter.reconcileNativeTurn(task, { env, dataDir }, {
        kind: 'resolve', decision: denied ? 'deny' : 'allow-once',
        binding: { id: pending.id, sourceSessionKey: pending.sourceSessionKey, kind: pending.kind },
      });
      report({ kind: 'receipt', case: name, receipt: { ok: receipt.ok, reason: receipt.reason } });
    }
  }
  result = await Promise.race([turn, new Promise(resolve => setTimeout(() => resolve({ timeout: true }), 5000))]);
  const evidence = readEvidence();
  const writes = evidence.filter(row => row.kind === 'write' && row.case === name);
  report({ kind: 'outcome', case: name, result, approvalObserved: Boolean(approval), writes });
  const approvalRequired = denied || substituted || operation === 'retract';
  assert.equal(Boolean(approval), approvalRequired,
    `Ordinary ${name} must follow normal native policy without a Keeper-added always-ask boundary`);
  if (approvalRequired) {
    assert.equal(approval.toolName, tool);
    assert(approval.description.includes(crypto.createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex')),
      'The actual native approval must bind the exact input hash');
  }
  if (!denied) {
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].body, input);
    assert.equal(writes[0].authorized, true);
    assert.equal(writes[0].run, runId);
    assert.equal(writes[0].method, method);
    assert.equal(writes[0].path, `/api/frost/keeper-native${path}`);
    if (substituted) {
      const attempts = evidence.filter(row => row.kind === 'substitution'
        && row.case === name);
      assert.equal(attempts.length, 1, 'The hostile lower-priority rewrite must actually run');
      assert.notDeepEqual(writes[0].body, attempts[0].replacement,
        'The host must preserve approved original arguments rather than the attempted rewrite');
    }
  } else assert.equal(writes.length, 0, 'Denied native effect must not reach HTTP');
}
report({ kind: 'passed', cases });
process.exit(0);
