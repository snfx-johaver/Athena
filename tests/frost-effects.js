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

  const secondProcess = createFrostEffectsStore(() => pool);
  assert.equal((await secondProcess.get(key)).state, 'attempting');
  await assert.rejects(secondProcess.attempting(key), { code: 'frost-effect-in-progress' });
  assert.equal((await secondProcess.reconcile(key, async () => null)).state, 'attempting');
  assert.equal((await secondProcess.reconcile(key, async () => ({ confirmed: false }))).state, 'attempting');
  assert.equal((await store.get(key)).state, 'attempting', 'Another process must not recover a live attempt without evidence');
  await store.settle(key, 'unknown');
  await assert.rejects(store.attempting(key), { code: 'frost-effect-unknown' });

  assert.equal((await store.reconcile(key, async () => null)).state, 'unknown');
  await assert.rejects(store.reconcile(key, async () => ({ confirmed: true, state: 'pending' })),
    /invalid terminal evidence/);
  await store.reconcile(key, async () => ({
    confirmed: true, state: 'succeeded', externalRef: 'CA0123456789abcdef0123456789abcdef',
  }));
  const reconciled = await store.get(key);
  assert.equal(reconciled.state, 'succeeded');
  assert.equal(reconciled.external_ref, 'CA0123456789abcdef0123456789abcdef');
  await assert.rejects(store.attempting(key), { code: 'frost-effect-already-attempted' });
  await assert.rejects(store.settle(key, 'failed'), { code: 'frost-effect-conflict' });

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
    actionId: '00000000-0000-4000-8000-000000000002',
    idempotencyKey: secondKey,
    taskId: 'task-1',
    tool: 'twilio.call',
    args: secondArgs,
  });
  assert.equal(duplicate.action_id, '00000000-0000-4000-8000-000000000002');
  await assert.rejects(store.begin({ actionId: '00000000-0000-4000-8000-000000000003',
    idempotencyKey: secondKey, taskId: 'task-1', tool: 'twilio.call', args: secondArgs }),
  { code: 'frost-effect-conflict' });
  await assert.rejects(store.attempting(secondKey), { code: 'frost-effect-already-attempted' });
  await assert.rejects(store.begin({ idempotencyKey: secondKey, tool: 'different', args: secondArgs }),
    { code: 'frost-effect-conflict' });
  const thirdKey = effectKey({ taskId: 'task-2', step: 'send', args: {} });
  await store.begin({ idempotencyKey: thirdKey, taskId: 'task-2', tool: 'send', args: {} });
  const concurrent = await Promise.allSettled([store.attempting(thirdKey), store.attempting(thirdKey)]);
  assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter(result => result.status === 'rejected').length, 1);
  await store.settle(thirdKey, 'unknown');
  await assert.rejects(store.settle(thirdKey, 'succeeded'), { code: 'frost-effect-conflict' });
  await assert.rejects(store.attempting(thirdKey), { code: 'frost-effect-unknown' });
  assert.equal((await store.get(thirdKey)).state, 'unknown');
  console.log('Frost effects ledger: ok');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
