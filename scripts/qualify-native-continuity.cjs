'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { prepareNativeContinuityJournalPatch } = require('../integrations/openclaw/native-continuity-journal-patch.cjs');

async function main() {
  if (process.env.NATIVE_CONTINUITY_DISPOSABLE !== '1' || process.argv.length !== 3) {
    throw new Error('Only run in an explicitly disposable, isolated native source container: NATIVE_CONTINUITY_DISPOSABLE=1 node scripts/qualify-native-continuity.cjs <public-runtime-root>');
  }
  const root = path.resolve(process.argv[2]);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'native-continuity-qualifier-'));
  process.env.OPENCLAW_STATE_DIR = path.join(temporary, 'state');
  process.env.HOME = path.join(temporary, 'home');
  process.env.OPENCLAW_SUPERVISOR_MODE = 'external';
  fs.mkdirSync(process.env.OPENCLAW_STATE_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(process.env.HOME, { recursive: true, mode: 0o700 });
  const outputs = prepareNativeContinuityJournalPatch(root);
  for (const [filename, source] of outputs) {
    fs.writeFileSync(filename, source);
    const check = spawnSync(process.execPath, ['--check', filename], { encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
  }
  console.log('PASS all pinned public owners and actual worker compile');
  assert.throws(() => prepareNativeContinuityJournalPatch(root), /Expected pinned/);
  console.log('PASS already-patched input refuses qualification');
  const load = name => import(pathToFileURL(path.join(root, 'dist', name)).href);
  const { r: openDatabase, l: writeTransaction } = await load('openclaw-state-db-C4vt0QCr.mjs');
  const { u: writeRows } = await load('subagent-registry.store.sqlite-2_jZFaYc.mjs');
  const { t: readCommand } = await load('openclaw-state-db-readonly-BIkj_Itn.mjs');
  const { readNativeContinuity, archiveNativeContinuity, invalidateNativeContinuity } =
    await load('snfx-native-continuity-sql.mjs');
  const dbPath = path.join(process.env.OPENCLAW_STATE_DIR, 'openclaw.sqlite');
  const options = { path: dbPath, env: process.env };
  const database = openDatabase(options);
  const owner = { sessionKey: 'agent:synthetic:dashboard:qualified', sessionId: 'physical-qualifier',
    sessionLifecycleRevision: 'lifecycle-qualifier', agentId: 'synthetic' };
  const command = { type: 'subagents.continuity', runId: 'qualifier-root', requester: owner };
  const admitted = { version: 1, originalRunId: command.runId, requester: owner, status: 'admitted',
    batch: { runIds: ['qualifier-child'], yieldGeneration: 1, attempt: 1 },
    admission: { ...owner, runId: 'qualifier-successor' } };
  const visible = { ...admitted, status: 'visible',
    terminalReceipt: { runId: admitted.admission.runId, sessionId: owner.sessionId, terminalDisposition: 'visible' },
    terminalReply: { disposition: 'visible', text: 'Synthetic actual-native-writer proof' } };
  const row = record => ({
    run_id: 'qualifier-child', child_session_key: 'agent:synthetic:subagent:qualified',
    requester_session_key: owner.sessionKey, controller_session_key: owner.sessionKey,
    requester_store_path: null, controller_store_path: null, created_at: 1,
    payload_json: JSON.stringify({ nativeContinuity: record }),
  });
  writeTransaction(({ db }) => {
    writeRows({ db }, [row(admitted)], []);
    assert.equal(readNativeContinuity(db, command).continuation.status, 'pending');
  }, { database }, { operationLabel: 'synthetic.native-continuity-admit' });
  writeTransaction(({ db }) => {
    archiveNativeContinuity(db, [row(visible)], []);
    writeRows({ db }, [], ['qualifier-child']);
  }, { database }, { operationLabel: 'synthetic.native-continuity-retire' });
  assert.equal(readNativeContinuity(database.db, command).continuation.status, 'visible');
  console.log('PASS actual native SQLite writer, direct-before-retire archive, native commit');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Native worker qualifier deadline')), 30000);
  try {
    const outcome = await readCommand(options, command, { current: true, signal: controller.signal });
    assert.equal(outcome.continuation.status, 'visible');
    assert.equal(outcome.continuation.terminalReply.text, visible.terminalReply.text);
    assert.equal(outcome.ok, true);
    console.log('PASS actual native readonly transport, worker validation and worker SQL dispatch');
    const foreign = await readCommand(options, { ...command, requester: { ...owner, sessionId: 'foreign' } },
      { current: true, signal: controller.signal });
    assert.equal(foreign.continuation.status, 'unavailable');
    assert.equal(JSON.stringify(foreign).includes(visible.terminalReply.text), false);
    console.log('PASS native worker foreign physical identity control');
    const worker = path.join(root, 'dist', 'state', 'openclaw-state-read.worker.js');
    const plantedWorker = path.join(root, 'dist', 'state', 'w4-native-continuity-negative.worker.js');
    const dispatch = "if (command.type === 'subagents.continuity') return readNativeContinuity(db, command);";
    const workerSource = fs.readFileSync(worker, 'utf8');
    assert.equal(workerSource.split(dispatch).length, 2);
    fs.writeFileSync(plantedWorker, workerSource.replace(dispatch,
      "if (command.type === 'subagents.continuity') throw new Error('PLANTED_NATIVE_CONTINUITY_DISPATCH_FAILURE');"));
    const negative = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { t as sealWorkerEntry } from ${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'runtime-process-url-CYKlArl-.mjs')).href)};
      sealWorkerEntry('stateRead', new URL(${JSON.stringify(pathToFileURL(plantedWorker).href)}));
      const { t: read } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'openclaw-state-db-readonly-BIkj_Itn.mjs')).href)});
      await assert.rejects(read({path:${JSON.stringify(dbPath)},env:process.env},${JSON.stringify(command)},
        {current:true,signal:AbortSignal.timeout(15000)}),/PLANTED_NATIVE_CONTINUITY_DISPATCH_FAILURE/);
      console.log('PASS planted-dispatch-control'); process.exit(0);
    `], { encoding: 'utf8', timeout: 20000 });
    assert.equal(negative.status, 0, negative.stderr);
    assert.match(negative.stdout, /^PASS planted-dispatch-control\s*$/u);
    console.log('PASS planted actual-worker dispatch failure proves worker was exercised');
  } finally { clearTimeout(timer); }
  const restart = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    import { readNativeContinuity } from ${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'snfx-native-continuity-sql.mjs')).href)};
    const db = new DatabaseSync(${JSON.stringify(dbPath)},{readOnly:true});
    const proof = readNativeContinuity(db,${JSON.stringify(command)});
    if(proof.continuation.status!=='visible') throw new Error('Missing committed native proof after process restart');
    db.close(); console.log('PASS actual-source-separate-process-recovery');
  `], { encoding: 'utf8', timeout: 20000 });
  assert.equal(restart.status, 0, restart.stderr);
  assert.match(restart.stdout, /^PASS actual-source-separate-process-recovery\s*$/u);
  console.log(restart.stdout.trim());
  const beforePrivate = database.db.prepare('SELECT count(*) AS n FROM native_continuity_journal').get().n;
  writeTransaction(({ db }) => {
    const privateRecord = { ...visible, requester: { ...owner,
      sessionKey: 'agent:synthetic:dashboard:incognito-qualified' } };
    writeRows({ db }, [{ ...row(privateRecord), run_id: 'private-child',
      requester_session_key: privateRecord.requester.sessionKey }], []);
  }, { database }, { operationLabel: 'synthetic.native-continuity-private' });
  assert.equal(database.db.prepare('SELECT count(*) AS n FROM native_continuity_journal').get().n, beforePrivate);
  console.log('PASS actual native Incognito classifier persists no private continuity');
  const rearmed = { ...visible, batch: { ...visible.batch, yieldGeneration: 2 } };
  assert.throws(() => writeTransaction(({ db }) => {
    writeRows({ db }, [row(rearmed)], []);
    throw new Error('PLANTED_NATIVE_TRANSACTION_FAILURE');
  }, { database }, { operationLabel: 'synthetic.native-continuity-rollback' }), /PLANTED_NATIVE_TRANSACTION_FAILURE/);
  assert.equal(readNativeContinuity(database.db, command).continuation.batch.yieldGeneration, 1);
  writeTransaction(({ db }) => writeRows({ db }, [row(rearmed)], []),
    { database }, { operationLabel: 'synthetic.native-continuity-rearm' });
  assert.equal(readNativeContinuity(database.db, command).continuation.batch.yieldGeneration, 2);
  assert.throws(() => writeTransaction(({ db }) => writeRows({ db }, [row(visible)], []),
    { database }, { operationLabel: 'synthetic.native-continuity-stale' }), /Stale native continuity generation/);
  writeTransaction(({ db }) => {
    const suppressed = row(rearmed);
    suppressed.payload_json = JSON.stringify({ nativeContinuity: rearmed, suppressCompletionDelivery: true });
    writeRows({ db }, [suppressed], []);
  }, { database }, { operationLabel: 'synthetic.native-continuity-suppress' });
  assert.equal(readNativeContinuity(database.db, command).continuation.status, 'unavailable');
  console.log('PASS actual native transaction rollback, rearm, stale-generation refusal and suppression');
  writeTransaction(({ db }) => invalidateNativeContinuity(db, {
    agentId: owner.agentId, generations: [{ sessionKey: owner.sessionKey,
      sessionId: owner.sessionId, lifecycleRevision: owner.sessionLifecycleRevision }],
  }), { database }, { operationLabel: 'synthetic.native-continuity-delete' });
  assert.equal(readNativeContinuity(database.db, command).continuation.status, 'unavailable');
  console.log('PASS native owning-transaction lifecycle invalidation');
  writeTransaction(({ db }) => writeRows({ db }, [], ['qualifier-child']),
    { database }, { operationLabel: 'synthetic.native-continuity-revoked-cleanup' });
  assert.equal(readNativeContinuity(database.db, command).continuation.status, 'unavailable');
  console.log('PASS native registry cleanup after lifecycle tombstone cannot resurrect proof');
  console.log('PASS qualifier complete; no gateway, model, live session or external action');
}

main().then(() => process.exit(0)).catch(error => { console.error(error); process.exitCode = 1; });
