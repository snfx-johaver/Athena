'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { effectKey, createFrostEffectsStore } = require('../lib/frostEffects');

async function main() {
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '015_frost_effects.sql'), 'utf8'));
  const pool = { query: (...args) => db.query(...args) };
  const store = createFrostEffectsStore(() => pool);

  const args = { to: '+15550001111', body: 'short test brief' };
  const key = effectKey({ taskId: 'task-1', step: 'twilio.call', args });
  await store.begin({
    actionId: '00000000-0000-4000-8000-000000000001',
    idempotencyKey: key,
    taskId: 'task-1',
    tool: 'twilio.call',
    args,
  });
  const attempting = await store.attempting(key);
  assert.equal(attempting.state, 'attempting');

  const recovered = await store.recoverAttemptingAsUnknown();
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].state, 'unknown');
  await assert.rejects(store.attempting(key), { code: 'frost-effect-unknown' });

  await store.settle(key, 'succeeded', {
    externalRef: 'CA0123456789abcdef0123456789abcdef',
  });
  const reconciled = await store.get(key);
  assert.equal(reconciled.state, 'succeeded');
  assert.equal(reconciled.external_ref, 'CA0123456789abcdef0123456789abcdef');
  assert.equal((await store.attempting(key)).state, 'succeeded');

  const secondArgs = { to: '+15550002222', body: 'second action' };
  const secondKey = effectKey({ taskId: 'task-1', step: 'twilio.call', args: secondArgs });
  await store.begin({
    actionId: '00000000-0000-4000-8000-000000000002',
    idempotencyKey: secondKey,
    taskId: 'task-1',
    tool: 'twilio.call',
    args: secondArgs,
  });
  await store.attempting(secondKey);
  await store.settle(secondKey, 'succeeded', { externalRef: 'CA22222222222222222222222222222222' });

  const duplicate = await store.begin({
    actionId: '00000000-0000-4000-8000-000000000003',
    idempotencyKey: secondKey,
    taskId: 'task-1',
    tool: 'twilio.call',
    args: secondArgs,
  });
  assert.equal(duplicate.action_id, '00000000-0000-4000-8000-000000000002');
  assert.equal((await store.attempting(secondKey)).state, 'succeeded');
  console.log('Frost effects ledger: ok');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
