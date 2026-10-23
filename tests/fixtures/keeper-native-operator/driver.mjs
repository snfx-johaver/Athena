import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const input = { idempotency_key: 'operator-fixture-inventory', source: 'homeassistant',
  observed_at: new Date().toISOString(), records: [
    { key: 'area:fixture', kind: 'place', name: 'Synthetic fixture area', facts: {} },
  ] };
const evidence = () => fs.existsSync('/work/evidence.jsonl')
  ? fs.readFileSync('/work/evidence.jsonl', 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
async function invoke(name, args, direct = true) {
  const params = { name, args, agentId: 'main',
    ...(direct ? { conversationReadOrigin: 'direct-operator' } : {}) };
  const { stdout } = await exec(process.execPath, ['/app/openclaw.mjs', 'gateway', 'call', 'tools.invoke',
    '--params', JSON.stringify(params), '--json', '--timeout', '15000'], {
    env: { ...process.env, OPENCLAW_GATEWAY_PASSWORD: 'fixture-operator-password-0123456789abcdef' },
    timeout: 25000, maxBuffer: 1024 * 1024,
  });
  const start = stdout.indexOf('{\n');
  assert(start >= 0, `No JSON tool result: ${stdout.slice(0, 300)}`);
  return JSON.parse(stdout.slice(start));
}
const probe = await invoke('keeper_operator_probe', {});
assert.equal(probe.ok, true, JSON.stringify(probe));
const context = JSON.parse(probe.output.content[0].text);
assert.equal(context.origin, 'direct-operator');
assert.equal(context.runIdPresent, false);
assert.equal(context.getRuntimeConfig, 'function');
assert.equal(context.endpoint, 'https://localhost:8443/api/frost/keeper-native');
const allowed = await invoke('keeper_inventory_reconcile', input);
assert.equal(allowed.ok, true, JSON.stringify(allowed));
assert.equal(evidence().length, 1);
const row = evidence()[0];
assert.equal(row.authorized, true);
assert.equal(row.method, 'POST');
assert.equal(row.path, '/api/frost/keeper-native/inventory');
assert.deepEqual(row.body, input);
assert.equal(row.kind, 'operator');
assert.equal(row.run, undefined);
assert.equal(row.agent, 'main');
assert.ok(row.session);
assert.ok(row.toolCallId);
for (const args of [
  { ...input, conversationReadOrigin: 'direct-operator' },
  { ...input, senderIsOwner: true }, { ...input, owner: 'another-scope' },
]) {
  const denied = await invoke('keeper_inventory_reconcile', args);
  assert.equal(denied.ok, false, JSON.stringify(denied));
}
const delegated = await invoke('keeper_inventory_reconcile', input, false);
assert.equal(delegated.ok, false, JSON.stringify(delegated));
const retract = await invoke('keeper_observation_write', {
  idempotency_key: 'operator-retract', id: '123e4567-e89b-42d3-a456-426614174001',
  entity_id: '123e4567-e89b-42d3-a456-426614174001', kind: 'fact', predicate: 'fixture-note',
  value: null, source: { system: 'fixture', key: 'note' }, observed_at: input.observed_at,
  valid_from: input.observed_at, expected_revision: 1, status: 'retracted', reason: 'Synthetic fixture',
});
assert.equal(retract.ok, false, JSON.stringify(retract));
assert.equal(retract.requiresApproval, true, JSON.stringify(retract));
assert.equal(evidence().length, 1, 'Body forgery, delegated authority and unapproved retraction send no HTTP');
console.log(JSON.stringify({ passed: true, cases: 6, operatorWrites: 1, modelRuns: 0 }));
