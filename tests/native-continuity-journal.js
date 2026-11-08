'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const vm = require('node:vm');
const { nativeContinuation } = require('../lib/nativeAgentProjection');
const patch = require('../integrations/openclaw/native-continuity-journal-patch.cjs');

async function main(candidateRoot) {
  let privacy = key => /^agent:[^:]+:(?:dashboard|subagent|internal-session-effects):incognito-[^:]+$/u.test(key);
  const moduleUrl = pathToFileURL(path.resolve(__dirname, '../integrations/openclaw/native-continuity-journal.mjs')).href;
  let createNativeContinuityJournal;
  if (candidateRoot) {
    const outputs = patch.prepareNativeContinuityJournalPatch2026111(candidateRoot);
    const helperSource = outputs.find(([file]) => path.basename(file) === 'snfx-native-continuity-sql.mjs')?.[1];
    assert.ok(helperSource, 'Candidate journal preparation includes its source-pinned helper');
    const candidateIncognito = await import(pathToFileURL(path.join(candidateRoot, 'dist',
      'incognito-session-key-BWpn88lo.mjs')).href);
    privacy = candidateIncognito.i;
    createNativeContinuityJournal = vm.compileFunction(
      `${helperSource.replace(/^import [^\n]+\n/gm, '').replace(/^export /gm, '')
      }
return createNativeContinuityJournal;`,
      ['isIncognitoSessionKey'])(candidateIncognito.i);
  } else {
    ({ createNativeContinuityJournal } = await import(moduleUrl));
  }
  const { archiveNativeContinuity: archive, invalidateNativeContinuity: invalidate,
    readNativeContinuity: read } = createNativeContinuityJournal(privacy);
  const owner = { sessionKey: 'agent:synthetic:dashboard:normal', sessionId: 'physical',
    sessionLifecycleRevision: 'lifecycle-1', agentId: 'synthetic' };
  const command = (runId = 'root', requester = owner) => ({ type: 'subagents.continuity', runId, requester });
  const selected = (originalRunId = 'root', runIds = ['child-a', 'child-b'], generation = 1, attempt = 0) =>
    ({ version: 1, originalRunId, requester: { ...owner },
      batch: { runIds, yieldGeneration: generation, attempt }, status: 'selected' });
  const admitted = (record = selected(), runId = 'successor') => ({ ...record,
    batch: { ...record.batch, attempt: Math.max(1, record.batch.attempt) },
    status: 'admitted', admission: { ...record.requester, runId } });
  const visible = (record = admitted()) => ({ ...record, status: 'visible',
    terminalReceipt: { runId: record.admission.runId, sessionId: record.requester.sessionId,
      terminalDisposition: 'visible' }, terminalReply: { disposition: 'visible', text: 'Synthetic finalized reply' } });
  const cancelled = record => {
    const result = { ...record, status: 'cancelled' };
    delete result.terminalReceipt;
    delete result.terminalReply;
    return result;
  };
  const row = (record, runId, extra = {}) => ({ run_id: runId,
    child_session_key: 'agent:synthetic:subagent:child',
    requester_session_key: record.requester.sessionKey,
    payload_json: JSON.stringify({ ...extra, nativeContinuity: record }) });
  const transaction = (db, operation) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const fresh = (filename = ':memory:') => {
    const db = new DatabaseSync(filename);
    db.exec(`CREATE TABLE subagent_runs (
      run_id TEXT PRIMARY KEY, child_session_key TEXT, requester_session_key TEXT, payload_json TEXT)`);
    return db;
  };
  const save = (db, record, ids = record.batch?.runIds ?? ['child-a'], extra) =>
    transaction(db, () => archive(db, ids.map(id => row(record, id, extra)), []));
  let count = 0;
  function test(name, operation) {
    const db = fresh();
    try { operation(db); count++; console.log(`PASS ${name}`); } finally { db.close(); }
  }

  test('transaction ownership, empty state and invalid bindings', db => {
    assert.equal(read(db, command()).continuation.status, 'unavailable');
    assert.throws(() => archive(db, [], []), /owning SQLite transaction/);
    assert.throws(() => read(db, command('root', { ...owner, sessionId: '' })), /binding/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'native_continuity_%'").get().n, 0);
  });
  test('origin, batch, admitted identity and exact final proof', db => {
    save(db, { version: 1, originalRunId: 'root', requester: owner, status: 'selected' });
    assert.equal(read(db, command()).continuation.status, 'pending');
    save(db, selected());
    assert.equal(read(db, command()).continuation.status, 'pending');
    save(db, admitted());
    assert.equal(read(db, command()).continuation.status, 'pending');
    save(db, visible());
    const proof = read(db, command());
    assert.equal(proof.continuation.status, 'visible');
    assert.equal(nativeContinuation({ runId: 'root', continuation: proof.continuation },
      { runId: 'root', ...owner }).status, 'visible');
    assert.deepEqual(Object.keys(proof).sort(), ['continuation', 'ok', 'type']);
    assert.equal(JSON.stringify(proof).includes('payload_json'), false);
    const before = db.prepare('SELECT revision FROM native_continuity_journal ORDER BY child_run_id').all();
    save(db, { ...visible(), revision: 999999 });
    assert.deepEqual(db.prepare('SELECT revision FROM native_continuity_journal ORDER BY child_run_id').all(), before);
  });
  test('same-attempt identity, membership, receipt and late downgrade negative controls', db => {
    save(db, admitted());
    assert.throws(() => save(db, admitted(selected(), 'foreign-successor')), /admission conflict/);
    assert.throws(() => save(db, { ...admitted(), batch: { ...admitted().batch, runIds: ['child-a'] } }), /batch conflict/);
    assert.throws(() => save(db, { ...visible(), terminalReceipt: { ...visible().terminalReceipt, runId: 'other' } }), /receipt/);
    assert.throws(() => save(db, { ...admitted(), admission: { ...admitted().admission, sessionId: 'foreign' } }), /identity/);
    assert.throws(() => save(db, selected()), /Stale native continuity attempt/);
    assert.equal(read(db, command()).continuation.status, 'pending');
  });
  test('native retries invalidate old admission, not native membership authority', db => {
    save(db, admitted());
    save(db, selected('root', ['child-a', 'child-b'], 1, 2));
    assert.equal(read(db, command()).continuation.status, 'pending');
    save(db, visible(admitted(selected('root', ['child-a', 'child-b'], 1, 2), 'second-attempt')));
    assert.equal(read(db, command()).continuation.continuationRunId, 'second-attempt');
    assert.throws(() => save(db, selected('root', ['child-a', 'child-b'], 1, 3)), /finalized/);
  });
  test('rearm rejects older generation and incomplete or differing cohorts', db => {
    save(db, visible());
    save(db, selected('root', ['child-a', 'child-b'], 2));
    assert.equal(read(db, command()).continuation.status, 'pending');
    assert.throws(() => save(db, visible()), /Stale native continuity generation/);
    save(db, visible(admitted(selected('root', ['child-a', 'child-b'], 2))), ['child-a']);
    assert.equal(read(db, command()).continuation.status, 'pending');
    save(db, visible(admitted(selected('root', ['child-a', 'child-b'], 2))));
    assert.equal(read(db, command()).continuation.status, 'visible');
  });
  test('cancellation dominates same generation and does not fabricate legacy terminal cancellation', db => {
    save(db, visible());
    save(db, cancelled(visible()));
    save(db, visible());
    assert.equal(read(db, command()).continuation.status, 'unavailable');
    assert.equal(JSON.stringify(db.prepare('SELECT payload_json FROM native_continuity_journal').all())
      .includes('Synthetic finalized reply'), false);
  });
  test('native suppression and stripped-payload kill invalidate archived proof', db => {
    save(db, visible());
    transaction(db, () => archive(db, [{ ...row(visible(), 'child-a'),
      payload_json: JSON.stringify({ killIntent: { requestedAt: 1 } }) }], []));
    assert.equal(read(db, command()).continuation.status, 'unavailable');
  });
  test('retirement preserves final receipt, pending retirement tombstones', db => {
    save(db, visible());
    db.prepare('INSERT INTO subagent_runs VALUES (?,?,?,?)').run(...Object.values(row(selected(), 'child-a')));
    transaction(db, () => { archive(db, [], ['child-a', 'child-b']); db.exec('DELETE FROM subagent_runs'); });
    assert.equal(read(db, command()).continuation.status, 'visible');
    save(db, selected('pending-root', ['pending-child']));
    transaction(db, () => archive(db, [], ['pending-child']));
    assert.equal(read(db, command('pending-root')).continuation.status, 'unavailable');
  });
  test('foreign logical, physical, lifecycle and agent owners cannot read retained content', db => {
    save(db, visible());
    for (const key of Object.keys(owner)) {
      const result = read(db, command('root', { ...owner, [key]: `${owner[key]}-foreign` }));
      assert.equal(result.continuation.status, 'unavailable');
      assert.equal(JSON.stringify(result).includes('Synthetic finalized reply'), false);
    }
    assert.throws(() => save(db, { ...admitted(), requester: { ...owner, agentId: 'foreign' },
      admission: { ...owner, agentId: 'foreign', runId: 'successor' } }), /ownership/);
  });
  test('native lifecycle tombstones purge final content and reject late writes', db => {
    save(db, visible());
    transaction(db, () => invalidate(db, { agentId: owner.agentId, generations: [{
      sessionKey: owner.sessionKey, sessionId: owner.sessionId, lifecycleRevision: owner.sessionLifecycleRevision,
    }] }));
    assert.equal(read(db, command()).continuation.status, 'unavailable');
    assert.equal(db.prepare('SELECT count(*) AS n FROM native_continuity_journal').get().n, 0);
    assert.equal(save(db, visible()).revoked, 2);
    assert.equal(read(db, command()).continuation.status, 'unavailable');
  });
  test('guarded legacy physical deletion invalidates stored revisions without blocking empty reset', db => {
    transaction(db, () => invalidate(db, { agentId: owner.agentId, generations: [{
      sessionKey: owner.sessionKey, sessionId: owner.sessionId, lifecycleRevision: null,
    }] }));
    save(db, visible());
    transaction(db, () => invalidate(db, { agentId: owner.agentId, generations: [{
      sessionKey: owner.sessionKey, sessionId: owner.sessionId,
    }] }));
    assert.equal(read(db, command()).continuation.status, 'unavailable');
    assert.equal(save(db, visible()).revoked, 2);
  });
  test('Incognito origins, admitted identities and children persist no journal rows', db => {
    const privateKey = 'agent:synthetic:dashboard:incognito-secret';
    const privateRecord = { ...visible(), requester: { ...owner, sessionKey: privateKey } };
    save(db, privateRecord);
    transaction(db, () => archive(db, [{ ...row(visible(), 'child-a'),
      child_session_key: 'agent:synthetic:subagent:incognito-secret' }], []));
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'native_continuity_%'").get().n, 0);
    assert.throws(() => read(db, command('root', { ...owner, sessionKey: privateKey })), /binding/);
  });
  test('multiwave ordered native lineage and successor cancellation', db => {
    save(db, admitted(selected('root', ['a']), 'wave-two'));
    save(db, visible(admitted(selected('wave-two', ['b']), 'final')));
    const proof = read(db, command()).continuation;
    assert.equal(proof.status, 'visible');
    assert.deepEqual(proof.lineage.map(edge => edge.continuationRunId), ['wave-two', 'final']);
    assert.equal(nativeContinuation({ runId: 'root', continuation: proof }, { runId: 'root', ...owner }).status, 'visible');
    save(db, cancelled(visible(admitted(selected('wave-two', ['b']), 'final'))));
    assert.equal(read(db, command()).continuation.status, 'unavailable');
  });
  test('cycles, child reuse, shape ceilings and unbound receipt refuse', db => {
    save(db, admitted(selected('root', ['a']), 'wave-two'));
    save(db, admitted(selected('wave-two', ['b']), 'root'));
    assert.equal(read(db, command()).continuation.status, 'unavailable');
    assert.throws(() => save(db, selected('too-many', Array.from({ length: 129 }, (_, i) => `child-${i}`).sort())), /batch/);
    assert.throws(() => save(db, selected('unsorted', ['b', 'a'])), /batch/);
    assert.throws(() => save(db, { ...visible(), terminalReply: { disposition: 'visible', text: 'x'.repeat(20001) } }), /receipt/);
  });
  test('rollback leaves no success-shaped committed proof', db => {
    assert.throws(() => transaction(db, () => {
      archive(db, visible().batch.runIds.map(id => row(visible(), id)), []);
      throw new Error('planted failure before native commit');
    }), /planted failure/);
    assert.equal(read(db, command()).continuation.status, 'unavailable');
  });
  test('origin membership ceiling refuses before persisting an unreadable extra row', db => {
    const intent = { version: 1, originalRunId: 'root', requester: owner, status: 'selected' };
    save(db, intent, Array.from({ length: 128 }, (_, index) => `intent-${index}`));
    assert.equal(db.prepare('SELECT count(*) AS n FROM native_continuity_journal').get().n, 128);
    assert.throws(() => save(db, intent, ['overflow']), /membership limit/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM native_continuity_journal').get().n, 128);
    assert.equal(read(db, command()).continuation.status, 'pending');
  });

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-continuity-'));
  try {
    const filename = path.join(directory, 'synthetic.sqlite');
    const db = fresh(filename);
    save(db, visible());
    db.close();
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite';
      import { createNativeContinuityJournal } from ${JSON.stringify(moduleUrl)};
      const db = new DatabaseSync(${JSON.stringify(filename)}, {readOnly:true});
      const result = createNativeContinuityJournal(() => false).readNativeContinuity(db,${JSON.stringify(command())});
      if(result.continuation.status!=='visible') throw new Error('Missing restart proof');
      db.close(); console.log('PASS separate-process-recovery');
    `], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /^PASS separate-process-recovery\s*$/u);
    count++;
    console.log(child.stdout.trim());
    const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite';
      import { createNativeContinuityJournal } from ${JSON.stringify(moduleUrl)};
      const db = new DatabaseSync(${JSON.stringify(filename)});
      db.exec('BEGIN IMMEDIATE');
      createNativeContinuityJournal(() => false).archiveNativeContinuity(db,${JSON.stringify(
    visible().batch.runIds.map(id => row(visible(), id, { suppressCompletionDelivery: true })))},[]);
      console.log('PASS uncommitted-write-entered'); process.exit(73);
    `], { encoding: 'utf8', timeout: 10000 });
    assert.equal(interrupted.status, 73, interrupted.stderr);
    assert.match(interrupted.stdout, /^PASS uncommitted-write-entered\s*$/u);
    const recovered = new DatabaseSync(filename);
    assert.equal(read(recovered, command()).continuation.status, 'visible');
    recovered.close();
    count++;
    console.log('PASS abrupt-process-exit-before-commit preserves prior visible evidence');
    const incomplete = path.join(directory, 'incomplete.sqlite');
    const pendingDb = fresh(incomplete);
    save(pendingDb, visible(), ['child-a']);
    pendingDb.close();
    const reopened = new DatabaseSync(incomplete);
    assert.equal(read(reopened, command()).continuation.status, 'pending');
    save(reopened, visible(), ['child-b']);
    assert.equal(read(reopened, command()).continuation.status, 'visible');
    reopened.close();
    count++;
    console.log('PASS restart retains incomplete-cohort refusal until exact remaining member commits');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  assert.throws(() => patch.patchRegistrySql('wrong upstream'), /anchor/);
  assert.throws(() => patch.patchReadCapture('function captureCommand(command) {\nfunction captureCommand(command) {'), /anchor/);
  console.log(`PASS native continuity journal: ${count} controls plus missing/duplicate-anchor controls`);
}

const candidateRoot = process.argv[2] === '--candidate-root' ? process.argv[3] : undefined;
if (process.argv[2] === '--candidate-root') assert.ok(candidateRoot, 'Pass the extracted OpenClaw 2026.11.1 /app root');
main(candidateRoot && path.resolve(candidateRoot)).catch(error => { console.error(error); process.exitCode = 1; });
