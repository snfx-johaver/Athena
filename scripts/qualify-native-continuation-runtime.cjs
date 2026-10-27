'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');

async function main() {
  if (process.env.NATIVE_CONTINUATION_DISPOSABLE !== '1' || process.argv.length !== 3) {
    throw new Error('Requires an explicitly disposable, offline, composed native image and runtime root');
  }
  const root = path.resolve(process.argv[2]);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'native-continuation-composed-'));
  process.env.OPENCLAW_STATE_DIR = state;
  process.env.OPENCLAW_SUPERVISOR_MODE = 'external';
  process.env.HOME = path.join(state, 'home');
  fs.mkdirSync(process.env.HOME, { mode: 0o700 });
  const load = name => import(pathToFileURL(path.join(root, 'dist', name)).href);
  for (const name of [
    'snfx-native-continuation-producer.mjs', 'snfx-native-continuity-sql.mjs',
    'snfx-native-continuation-reset.mjs', 'snfx-native-continuation-read.mjs',
    'subagent-completion-mutation.kernel-B8NByZr3.mjs',
    'subagent-registry.store.codec-BIhmHXR-.mjs',
    'subagent-registry.store.sqlite-2_jZFaYc.mjs',
    'openclaw-state-read-worker-cK1CpIpd.mjs',
    'openclaw-state-worker-runtime-C2bD2ltd.mjs',
    'session-accessor.sqlite-deletion-Db73CZM2.mjs',
    'chat-send-handler-D6ZFHaia.mjs',
    'agent-runner-run-DG5k7lnU.mjs',
  ]) {
    const filename = path.join(root, 'dist', name);
    const check = spawnSync(process.execPath, ['--check', filename], { encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
    await load(name);
  }
  const workerFile = path.join(root, 'dist', 'state', 'openclaw-state-read.worker.js');
  assert.equal(spawnSync(process.execPath, ['--check', workerFile], { encoding: 'utf8' }).status, 0);
  console.log('PASS composed installed helper, codec, kernel and reader imports; actual worker syntax');
  const { r: open, l: write } = await load('openclaw-state-db-C4vt0QCr.mjs');
  const { t: bind, a: decode } = await load('subagent-registry.store.codec-BIhmHXR-.mjs');
  const { u: persist } = await load('subagent-registry.store.sqlite-2_jZFaYc.mjs');
  const { n: mutate } = await load('subagent-completion-mutation.kernel-B8NByZr3.mjs');
  const { t: readWorker } = await load('openclaw-state-db-readonly-BIkj_Itn.mjs');
  const { readNativeContinuity, invalidateNativeContinuity } = await load('snfx-native-continuity-sql.mjs');
  const { revokeNativeContinuityInDatabase, revokeNativeContinuityBeforeReset } =
    await load('snfx-native-continuation-reset.mjs');
  const { c: resolveStorePath } = await load('paths-CUpF8edW.mjs');
  const { ensureSessionEntrySync, loadSessionEntry } = await load('session-accessor-CImfnZzI.mjs');
  const database = open({ path: path.join(state, 'state', 'openclaw.sqlite'), env: process.env });
  const options = { path: database.path, env: process.env };
  const owner = { sessionKey: 'agent:synthetic:dashboard:composed', sessionId: 'synthetic-physical',
    sessionLifecycleRevision: 'synthetic-life', agentId: 'synthetic' };
  const storePath = resolveStorePath(undefined, { agentId: owner.agentId, env: process.env });
  const sessionScope = { agentId: owner.agentId, storePath, sessionKey: owner.sessionKey, env: process.env };
  assert.equal(ensureSessionEntrySync(sessionScope, { sessionId: owner.sessionId,
    lifecycleRevision: owner.sessionLifecycleRevision, updatedAt: 1 }), true);
  const seeded = loadSessionEntry(sessionScope);
  assert.equal(seeded.sessionId, owner.sessionId);
  assert.equal(typeof seeded.lifecycleRevision, 'string');
  owner.sessionLifecycleRevision = seeded.lifecycleRevision;
  console.log('PASS official native session accessor seeds disposable physical/lifecycle owner');
  const query = runId => ({ type: 'subagents.continuity', runId, requester: owner });
  const tx = (label, operation) => write(operation, { database }, { operationLabel: `synthetic.${label}` });
  const make = (rootRunId, childId) => ({
    runId: childId, childSessionKey: `agent:synthetic:subagent:${childId}`,
    requesterSessionKey: owner.sessionKey, requesterAgentId: owner.agentId, createdAt: 1,
    execution: { status: 'terminal', endedAt: 2, outcome: { status: 'ok' } },
    completion: { required: false }, delivery: { status: 'not_required' },
    requesterSettleWake: { batchRunIds: [childId], rearmGeneration: 1, attemptCount: 0,
      retireAfterSettle: true, yieldedFinalDeliverable: false },
    nativeContinuity: { version: 1, originalRunId: rootRunId, requester: owner,
      batch: { runIds: [childId], yieldGeneration: 1, attempt: 0 }, status: 'selected' },
  });
  function actual(entry) {
    const row = database.db.prepare('SELECT * FROM subagent_runs WHERE run_id = ?').get(entry.runId);
    assert.ok(row, 'Actual native row must exist');
    const record = decode(row);
    assert.ok(record, 'Actual native codec must decode the committed record');
    return record;
  }
  function insert(entry) {
    const bound = bind(entry);
    assert.deepEqual(decode(bound).nativeContinuity, entry.nativeContinuity);
    tx('insert', ({ db }) => persist({ db }, [bound], []));
  }
  function admission(entry, attempt = 1, generation = 1) {
    const current = actual(entry);
    return tx('admission', db => mutate(db, { kind: 'requesterWake',
      entries: [{ subagent: current }], operation: { kind: 'transition', state: {
        ...current.requesterSettleWake, attemptCount: attempt, rearmGeneration: generation,
        nativeContinuityAdmission: { ...owner, runId: `${entry.nativeContinuity.originalRunId}-successor-${attempt}` },
      } } }));
  }
  function settle(entry, terminal = true) {
    const current = actual(entry);
    const successor = current.nativeContinuity.admission.runId;
    return tx('settlement', db => mutate(db, { kind: 'requesterBatch',
      entries: [{ subagent: current }], now: 10, outcome: { delivered: true,
        requesterVisibleFinalDelivered: true,
        ...(terminal ? { nativeContinuityTerminal: {
          terminalReceipt: { runId: successor, sessionId: owner.sessionId, terminalDisposition: 'visible' },
          terminalReply: { disposition: 'visible', text: 'Synthetic composed native final' },
        } } : {}),
      } }));
  }
  const entry = make('composed-root', 'composed-child');
  insert(entry);
  admission(entry);
  assert.equal(actual(entry).nativeContinuity.status, 'admitted');
  const committed = settle(entry);
  assert.deepEqual(committed.retiredRunIds, [entry.runId]);
  assert.equal(database.db.prepare('SELECT count(*) AS n FROM subagent_runs WHERE run_id = ?').get(entry.runId).n, 0);
  const final = await readWorker(options, query('composed-root'), { current: true, signal: AbortSignal.timeout(20000) });
  assert.equal(final.continuation.status, 'visible');
  assert.equal(final.continuation.terminalReply.text, 'Synthetic composed native final');
  console.log('PASS actual native codec -> SQLite writer -> kernel admission -> final retirement -> readonly worker');
  const dispatch = "if (command.type === 'subagents.continuity') return readNativeContinuity(db, command);";
  const workerSource = fs.readFileSync(workerFile, 'utf8');
  assert.equal(workerSource.split(dispatch).length, 2);
  const plantedRoot = path.join(state, 'negative-dist');
  fs.mkdirSync(path.join(plantedRoot, 'state'), { recursive: true });
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(plantedRoot, 'node_modules'), 'dir');
  fs.symlinkSync(path.join(root, 'dist', 'snfx-native-continuity-sql.mjs'),
    path.join(plantedRoot, 'snfx-native-continuity-sql.mjs'));
  const plantedWorker = path.join(plantedRoot, 'state', 'negative.worker.mjs');
  fs.writeFileSync(plantedWorker, workerSource.replace(dispatch,
    "if (command.type === 'subagents.continuity') throw new Error('PLANTED_COMPOSED_NATIVE_READ_FAILURE');"));
  const negative = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {t as seal} from ${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'runtime-process-url-CYKlArl-.mjs')).href)};
    seal('stateRead',new URL(${JSON.stringify(pathToFileURL(plantedWorker).href)}));
    const {t:read}=await import(${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'openclaw-state-db-readonly-BIkj_Itn.mjs')).href)});
    await assert.rejects(read(${JSON.stringify({ path: database.path })},${JSON.stringify(query('composed-root'))},
      {current:true,signal:AbortSignal.timeout(15000)}),/PLANTED_COMPOSED_NATIVE_READ_FAILURE/);
    console.log('PASS planted-composed-native-read-control'); process.exit(0);
  `], { encoding: 'utf8', timeout: 20000 });
  assert.equal(negative.status, 0, negative.stderr);
  assert.match(negative.stdout, /^PASS planted-composed-native-read-control\s*$/u);
  console.log('PASS cold-process planted actual dispatch failure proves composed native readonly worker is exercised');
  const missing = make('missing-root', 'missing-child');
  insert(missing);
  admission(missing);
  settle(missing, false);
  assert.equal(readNativeContinuity(database.db, query('missing-root')).continuation.status, 'unavailable');
  console.log('PASS actual kernel missing finalized receipt cannot produce visible proof');
  const killed = make('killed-root', 'killed-child');
  insert(killed);
  admission(killed);
  tx('suppression', ({ db }) => persist({ db }, [bind({ ...actual(killed), suppressCompletionDelivery: true })], []));
  assert.equal(readNativeContinuity(database.db, query('killed-root')).continuation.status, 'unavailable');
  console.log('PASS actual canonical registry suppression invalidates admitted proof');
  const retried = make('retry-root', 'retry-child');
  insert(retried);
  admission(retried);
  admission(retried, 2);
  assert.equal(actual(retried).nativeContinuity.admission.runId, 'retry-root-successor-2');
  assert.throws(() => tx('stale-attempt', ({ db }) => persist({ db }, [bind(retried)], [])));
  assert.equal(actual(retried).nativeContinuity.batch.attempt, 2);
  settle(retried);
  assert.equal(readNativeContinuity(database.db, query('retry-root')).continuation.status, 'visible');
  console.log('PASS actual kernel native retry replaces admission; stale writer refused without losing current final');
  const rearmed = make('rearm-root', 'rearm-child');
  insert(rearmed);
  admission(rearmed);
  admission(rearmed, 1, 2);
  assert.equal(actual(rearmed).nativeContinuity.status, 'cancelled');
  assert.equal(readNativeContinuity(database.db, query('rearm-root')).continuation.status, 'unavailable');
  assert.throws(() => settle(rearmed));
  console.log('PASS actual kernel rearm cancels previous generation; old final cannot settle');
  const foreign = await readWorker(options, { ...query('composed-root'),
    requester: { ...owner, sessionId: 'foreign' } }, { current: true, signal: AbortSignal.timeout(20000) });
  assert.equal(foreign.continuation.status, 'unavailable');
  console.log('PASS actual readonly worker foreign physical binding refuses retained final');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import {DatabaseSync} from 'node:sqlite';
    import {readNativeContinuity} from ${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'snfx-native-continuity-sql.mjs')).href)};
    const db=new DatabaseSync(${JSON.stringify(database.path)},{readOnly:true});
    if(readNativeContinuity(db,${JSON.stringify(query('composed-root'))}).continuation.status!=='visible') throw Error('Restart proof missing');
    db.close(); console.log('PASS committed-kernel-proof-after-process-restart');
  `], { encoding: 'utf8', timeout: 15000 });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /^PASS committed-kernel-proof-after-process-restart\s*$/u);
  console.log(child.stdout.trim());
  assert.throws(() => revokeNativeContinuityInDatabase(database, { agentId: owner.agentId,
    generations: [{ sessionKey: owner.sessionKey, sessionId: owner.sessionId,
      lifecycleRevision: owner.sessionLifecycleRevision }], sessionEntryCurrentSource: undefined }));
  assert.equal(readNativeContinuity(database.db, query('composed-root')).continuation.status, 'visible');
  console.log('PASS actual reset transaction refuses missing native session admission source; proof unchanged');
  let resetAssertions = 0;
  await revokeNativeContinuityBeforeReset({ agentId: owner.agentId, ownerStorePath: storePath,
    env: process.env }, [{ agentId: owner.agentId, sessionKey: owner.sessionKey,
    sessionId: owner.sessionId, lifecycleRevision: owner.sessionLifecycleRevision }], () => {
    resetAssertions++;
    const current = loadSessionEntry(sessionScope);
    assert.equal(current.sessionId, owner.sessionId);
    assert.equal(current.lifecycleRevision, owner.sessionLifecycleRevision);
  });
  assert.ok(resetAssertions > 0);
  const revoked = await readWorker(options, query('composed-root'),
    { current: true, signal: AbortSignal.timeout(20000) });
  assert.equal(revoked.continuation.status, 'unavailable');
  console.log('PASS installed beforeReset captures actual AGENT session source, worker transaction/commit admissions and revocation receipt');
  const writeRoot = path.join(state, 'negative-write-dist');
  fs.mkdirSync(path.join(writeRoot, 'state'), { recursive: true });
  const runtimeName = 'openclaw-state-worker-runtime-C2bD2ltd.mjs';
  for (const name of fs.readdirSync(path.join(root, 'dist'))) {
    if (name !== 'state' && name !== runtimeName) {
      fs.symlinkSync(path.join(root, 'dist', name), path.join(writeRoot, name));
    }
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(writeRoot, 'node_modules'), 'dir');
  const revokeDispatch = 'if (command.type === "subagents.revokeContinuity") return revokeNativeContinuityInDatabase(database, command.input);';
  const runtimeSource = fs.readFileSync(path.join(root, 'dist', runtimeName), 'utf8');
  assert.equal(runtimeSource.split(revokeDispatch).length, 2);
  fs.writeFileSync(path.join(writeRoot, runtimeName), runtimeSource.replace(revokeDispatch,
    'if (command.type === "subagents.revokeContinuity") { revokeNativeContinuityInDatabase(database, command.input); return undefined; }'));
  const writeWorker = path.join(writeRoot, 'state', 'openclaw-state.worker.mjs');
  fs.copyFileSync(path.join(root, 'dist', 'state', 'openclaw-state.worker.js'), writeWorker);
  const noReceipt = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {t as seal} from ${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'runtime-process-url-CYKlArl-.mjs')).href)};
    seal('sharedStateStore',new URL(${JSON.stringify(pathToFileURL(writeWorker).href)}));
    const {revokeNativeContinuityBeforeReset}=await import(${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'snfx-native-continuation-reset.mjs')).href)});
    await assert.rejects(revokeNativeContinuityBeforeReset(
      {agentId:${JSON.stringify(owner.agentId)},ownerStorePath:${JSON.stringify(storePath)},env:process.env},
      [${JSON.stringify({ agentId: owner.agentId, sessionKey: owner.sessionKey,
    sessionId: owner.sessionId, lifecycleRevision: owner.sessionLifecycleRevision })}],()=>{}),
      /Native continuity reset has no committed revocation receipt/);
    console.log('PASS installed-reset-missing-receipt-control'); process.exit(0);
  `], { encoding: 'utf8', timeout: 30000 });
  assert.equal(noReceipt.status, 0, noReceipt.stderr);
  assert.match(noReceipt.stdout, /^PASS installed-reset-missing-receipt-control\s*$/u);
  console.log('PASS cold native write worker committed revocation without response receipt is refused, not successful reset');
  tx('exact-owner-invalidate', ({ db }) => invalidateNativeContinuity(db, {
    agentId: owner.agentId, generations: [{ sessionKey: owner.sessionKey,
      sessionId: owner.sessionId, lifecycleRevision: owner.sessionLifecycleRevision }],
  }));
  assert.equal(readNativeContinuity(database.db, query('composed-root')).continuation.status, 'unavailable');
  console.log('PASS exact lifecycle tombstone dominates committed finalized kernel proof');
  console.log('LIMIT no model/service execution or complete original chat user flow claimed');
}

main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
