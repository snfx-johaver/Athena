'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function main() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw',
    'native-continuation-reset.mjs'), 'utf8').replace(/^import .+;\r?\n/gm, '')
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
  console.log('PASS native reset exact-generation pre-revocation, source retirement, unavailable writer and transaction/commit ordering');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
