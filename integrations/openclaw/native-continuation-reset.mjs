import { l as runOpenClawStateWriteTransaction } from './openclaw-state-db-C4vt0QCr.mjs';
import { i as requestSessionEntryCurrentAdmission } from './session-entry-current-admission.worker-DfG-pekq.mjs';
import { invalidateNativeContinuity } from './snfx-native-continuity-sql.mjs';

export function revokeNativeContinuityInDatabase(database, input) {
  return runOpenClawStateWriteTransaction(({ db }) => {
    requestSessionEntryCurrentAdmission(input.sessionEntryCurrentSource,
      { stage: 'transaction', facts: undefined }, { lookup: 'logical' });
    invalidateNativeContinuity(db, { agentId: input.agentId, generations: input.generations });
    requestSessionEntryCurrentAdmission(input.sessionEntryCurrentSource,
      { stage: 'commit', facts: undefined }, { lookup: 'logical' });
    return { revoked: true };
  }, { database }, { operationLabel: 'subagents.continuity-reset-revoke' });
}

export async function revokeNativeContinuityBeforeReset(scope, targets, assertCurrent) {
  if (!targets.length) return;
  const [{ r: captureOpenClawStateWorkerContext }, { runOpenClawStateWorkerOperation },
    { n: createSqliteWorkerWriteAdmission }, { n: assertSessionEntryCurrentAdmission },
    { captureSessionEntryCurrentRead }, { withSessionEntryReadOnlyInWorker }] = await Promise.all([
    import('./openclaw-state-worker-context-QG0Q-biU.mjs'),
    import('./openclaw-state-worker-store-CZqyEJAl.mjs'),
    import('./sqlite-worker-store-DjUYjRAp.mjs'),
    import('./session-entry-current-admission-D6fbI5HG.mjs'),
    import('./session-entry-current-runtime-BLyUu4rN.mjs'),
    import('./session-entry-read-runtime-Bm3zFuW_.mjs'),
  ]);
  assertCurrent();
  const context = captureOpenClawStateWorkerContext({ env: scope.env });
  for (const target of targets) {
    const readScope = { agentId: target.agentId, defaultAgentId: scope.agentId,
      storePath: scope.ownerStorePath ?? scope.path, sessionKey: target.sessionKey,
      projection: 'full', env: scope.env };
    await withSessionEntryReadOnlyInWorker(readScope, assertCurrent, async (read, owner) => {
      if (!read.ok) throw read.error;
      const captured = captureSessionEntryCurrentRead(readScope, owner);
      if (captured.kind !== 'file') throw new Error('Native continuity reset requires a captured physical session source');
      const check = entry => {
        assertCurrent();
        captured.assertSourceCurrent();
        if (entry?.sessionId !== target.sessionId
            || (entry.lifecycleRevision ?? null) !== (target.lifecycleRevision ?? null)) {
          throw new Error('Native continuity reset replaced its original session generation');
        }
      };
      check(read.value);
      const current = { source: captured.source, assertCurrent: check };
      const result = await runOpenClawStateWorkerOperation(context, worker => worker.execute({
        type: 'subagents.revokeContinuity',
        input: { agentId: target.agentId, generations: [{ sessionKey: target.sessionKey,
          sessionId: target.sessionId, lifecycleRevision: target.lifecycleRevision ?? null }],
        sessionEntryCurrentSource: captured.source },
      }), { existingOnly: true, assertCurrent,
        createAdmission: createSqliteWorkerWriteAdmission(request => {
          assertCurrent();
          assertSessionEntryCurrentAdmission(request, current);
        }, [context.admission.databasePath]) });
      if (result?.revoked !== true) {
        const { r: isOpenClawStateDatabaseDefinitelyAbsent } = await import('./openclaw-state-db-readonly-BIkj_Itn.mjs');
        if (result !== undefined || !isOpenClawStateDatabaseDefinitelyAbsent(scope.env)) {
          throw new Error('Native continuity reset has no committed revocation receipt');
        }
      }
      check(read.value);
    });
  }
}
