'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { CANDIDATE_2026_11_1, prepareNativeContinuityResetPatch2026111 } =
  require('../integrations/openclaw/native-continuation-reset.cjs');

async function main(candidateRoot) {
  const candidateOutputs = candidateRoot ? prepareNativeContinuityResetPatch2026111(candidateRoot) : [];
  const helperSource = candidateRoot
    ? candidateOutputs.find(([file]) => path.basename(file) === CANDIDATE_2026_11_1.helper[0])[1]
    : fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw',
      'native-continuation-reset.mjs'), 'utf8');
  const source = helperSource.replace(/^import .+;\r?\n/gm, '')
    .replace(/\bexport /g, '').replace(/\bimport\(/g, 'load(');
  const events = [];
  const target = { agentId: 'main', sessionKey: 'agent:main:fixture', sessionId: 'original', lifecycleRevision: 'birth' };
  let entry = { sessionId: target.sessionId, lifecycleRevision: target.lifecycleRevision };
  let current = true;
  let failWrite = false;
  let writeResult = { revoked: true };
  let databaseAbsent = false;
  const assertCurrent = () => { assert(current, 'native reset owner retired'); };
  const loaded = {
    './openclaw-state-db-readonly-BIkj_Itn.mjs': { r: () => databaseAbsent },
    './openclaw-state-worker-context-QG0Q-biU.mjs': {
      r: () => ({ admission: { databasePath: 'synthetic-shared' } }),
    },
    './sqlite-worker-store-DjUYjRAp.mjs': { n: callback => callback },
    './session-entry-current-admission-D6fbI5HG.mjs': {
      n: (request, check) => check.assertCurrent(request.entry),
    },
    './session-entry-current-runtime-BLyUu4rN.mjs': {
      captureSessionEntryCurrentRead: () => ({ kind: 'file', source: { exactSource: true },
        assertSourceCurrent: assertCurrent }),
    },
    './session-entry-read-runtime-Bm3zFuW_.mjs': {
      withSessionEntryReadOnlyInWorker: async (scope, check, operation) => {
        check();
        return operation({ ok: true, value: entry }, {});
      },
    },
    './openclaw-state-worker-store-CZqyEJAl.mjs': {
      runOpenClawStateWorkerOperation: async (context, operation, options) => {
        assert.equal(options.existingOnly, true);
        return operation({ execute(command) {
          assert.equal(command.type, 'subagents.revokeContinuity');
          assert.deepEqual(command.input.generations, [{ sessionKey: target.sessionKey,
            sessionId: target.sessionId, lifecycleRevision: target.lifecycleRevision }]);
          options.createAdmission({ entry, stage: 'transaction' });
          if (failWrite) throw new Error('native shared write unavailable');
          options.createAdmission({ entry, stage: 'commit' });
          events.push('revoked');
          return writeResult;
        } });
      },
    },
  };
  Object.assign(loaded, {
    './openclaw-state-worker-context-C00wP8pQ.mjs': loaded['./openclaw-state-worker-context-QG0Q-biU.mjs'],
    './openclaw-state-worker-store-CBTpkpcc.mjs': loaded['./openclaw-state-worker-store-CZqyEJAl.mjs'],
    './sqlite-worker-store-kAeuPdZD.mjs': loaded['./sqlite-worker-store-DjUYjRAp.mjs'],
    './session-entry-current-admission-DvCCyjlG.mjs': loaded['./session-entry-current-admission-D6fbI5HG.mjs'],
    './session-entry-current-runtime-BPI8C8Zk.mjs': loaded['./session-entry-current-runtime-BLyUu4rN.mjs'],
    './session-entry-read-runtime-WhcqcGMD.mjs': loaded['./session-entry-read-runtime-Bm3zFuW_.mjs'],
    './openclaw-state-db-readonly-DsH78RDc.mjs': loaded['./openclaw-state-db-readonly-BIkj_Itn.mjs'],
  });
  const dependencies = {
    load: async name => {
      assert(Object.hasOwn(loaded, name), `Actual native import must be explicitly supported: ${name}`);
      return loaded[name];
    },
    runOpenClawStateWriteTransaction: (operation, { database }) => {
      events.push('begin');
      const result = operation(database);
      events.push('commit');
      return result;
    },
    requestSessionEntryCurrentAdmission: (owner, request) => {
      assert(owner.exactSource);
      events.push(request.stage);
    },
    invalidateNativeContinuity: (db, binding) => {
      assert.deepEqual(binding, { agentId: target.agentId, generations: [target] });
      events.push('tombstone');
    },
  };
  const helper = vm.compileFunction(`${source}\nreturn { revokeNativeContinuityBeforeReset, revokeNativeContinuityInDatabase };`,
    Object.keys(dependencies))(...Object.values(dependencies));
  await helper.revokeNativeContinuityBeforeReset({ agentId: 'main', path: 'synthetic-agent' }, [target], assertCurrent);
  assert.deepEqual(events, ['revoked']);
  events.length = 0;
  entry = { ...entry, lifecycleRevision: 'replacement' };
  await assert.rejects(helper.revokeNativeContinuityBeforeReset({}, [target], assertCurrent), /original session generation/);
  assert.deepEqual(events, []);
  entry = { sessionId: target.sessionId, lifecycleRevision: target.lifecycleRevision };
  failWrite = true;
  await assert.rejects(helper.revokeNativeContinuityBeforeReset({}, [target], assertCurrent), /shared write unavailable/);
  assert.deepEqual(events, []);
  failWrite = false;
  for (writeResult of [undefined, null, {}]) {
    await assert.rejects(helper.revokeNativeContinuityBeforeReset({}, [target], assertCurrent), /revocation receipt/);
  }
  writeResult = undefined;
  databaseAbsent = true;
  await helper.revokeNativeContinuityBeforeReset({}, [target], assertCurrent);
  databaseAbsent = false;
  writeResult = { revoked: true };
  events.length = 0;
  current = false;
  await assert.rejects(helper.revokeNativeContinuityBeforeReset({}, [target], assertCurrent), /owner retired/);
  current = true;
  helper.revokeNativeContinuityInDatabase({ db: {} }, {
    agentId: target.agentId, generations: [target], sessionEntryCurrentSource: { exactSource: true },
  });
  assert.deepEqual(events, ['begin', 'transaction', 'tombstone', 'commit', 'commit']);
  if (candidateRoot) {
    const resetOwner = candidateOutputs.find(([file]) =>
      path.basename(file) === 'session-accessor.sqlite-entry-store-FOLWd5Yh.mjs')[1];
    const stateOwner = candidateOutputs.find(([file]) =>
      path.basename(file) === 'openclaw-state-worker-runtime-CUe5JRSS.mjs')[1];
    assert.match(resetOwner, /if \(options\.contextReset\) await revokeNativeContinuityBeforeReset/);
    assert.match(stateOwner, /command\.type === "subagents\.revokeContinuity"/);
    assert.match(helperSource, /openclaw-state-db-BcH0Z5jk\.mjs/);
    assert.match(helperSource, /openclaw-state-worker-store-CBTpkpcc\.mjs/);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'continuity-reset-candidate-drift-'));
    try {
      fs.mkdirSync(path.join(temp, 'dist'));
      fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ version: '2026.11.1' }));
      for (const [name] of CANDIDATE_2026_11_1.support) {
        fs.copyFileSync(path.join(candidateRoot, 'dist', name), path.join(temp, 'dist', name));
      }
      const firstOwner = CANDIDATE_2026_11_1.files[0][0];
      const drifted = Buffer.concat([fs.readFileSync(path.join(candidateRoot, 'dist', firstOwner)), Buffer.from('\n')]);
      fs.writeFileSync(path.join(temp, 'dist', firstOwner), drifted);
      assert.throws(() => prepareNativeContinuityResetPatch2026111(temp),
        error => error.message === `Unqualified OpenClaw 2026.11.1 native continuity reset owner: ${firstOwner}`);
      assert.deepEqual(fs.readFileSync(path.join(temp, 'dist', firstOwner)), drifted);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
  console.log(`PASS native reset exact-generation pre-revocation, source retirement, unavailable writer and transaction/commit ordering${candidateRoot ? ' (2026.11.1 helper and owner controls)' : ''}`);
}

const candidateRoot = process.argv[2] === '--candidate-root' ? path.resolve(process.argv[3] || '') : undefined;
main(candidateRoot).catch(error => { console.error(error); process.exitCode = 1; });
