'use strict';

const assert = require('node:assert/strict');
const {
  applicationStateQuery, deploymentDecision, inspectNativeInventory,
} = require('../scripts/app-deployment-readiness.cjs');

const runId = 'c0d95ef2-bf8f-4630-9f2d-2fb90b61bb9e';
const session = { key: 'agent:fixture:main', hasActiveRun: false, activeRunIds: [] };
const page = { count: 1, totalCount: 1, hasMore: false, nextOffset: null, sessions: [session] };
const status = {
  pid: 7,
  degradedPlugins: [],
  shutdownBudget: {
    activeWork: {
      rootRequests: 0, cronRuns: 0, sessionMutations: 0, terminalPersistence: 0, lifecycleWrites: 0,
    },
    writeCustody: [],
  },
};
const emptyState = {
  activeAppTasks: 0,
  activeNativeTasks: 0,
  correlatedNativeTasks: 0,
  uncorrelatedNativeTasks: 0,
  activeBoardActions: 0,
  resolvingApprovals: 0,
  inconsistentRunningRuns: 0,
  activeRunsWithInactiveTasks: 0,
};
const inventory = (sessions = [session], nativeStatus = status) => inspectNativeInventory(
  [{ ...page, count: sessions.length, totalCount: sessions.length, sessions }],
  nativeStatus,
  7,
);
const expectReason = (state, reason, options) => {
  const result = deploymentDecision(inventory(), state, options);
  assert.equal(result.decision, 'blocked');
  assert.deepEqual(result.reasonCodes, [reason]);
};

assert.equal(deploymentDecision(inventory(), emptyState).decision, 'ready');

const activeSession = { ...session, hasActiveRun: true, activeRunIds: [runId] };
const activeNativeStatus = structuredClone(status);
activeNativeStatus.shutdownBudget.activeWork.rootRequests = 1;
activeNativeStatus.degradedPlugins = ['unrelated-native-plugin'];
const nativeActivity = inventory([activeSession], activeNativeStatus);
const correlatedNativeTask = {
  ...emptyState, activeNativeTasks: 1, correlatedNativeTasks: 1,
};
const nativeOnly = deploymentDecision(nativeActivity, correlatedNativeTask);
assert.equal(nativeOnly.decision, 'blocked');
assert.deepEqual(nativeOnly.reasonCodes, ['NATIVE_RUN_IN_FLIGHT']);
assert.equal(nativeOnly.native.activeRunCount, 1);
assert.equal(nativeOnly.native.maintenanceEvidenceState, 'complete');
assert.equal(nativeOnly.native.activeWork.rootRequests, 1);
assert.equal(nativeOnly.native.degradedPluginsCount, 1);
assert.deepEqual(deploymentDecision(nativeActivity, correlatedNativeTask, { requireNativeIdle: true }).reasonCodes,
  ['NATIVE_RUN_IN_FLIGHT', 'NATIVE_MAINTENANCE_BUSY']);

const missingMaintenanceState = inventory([session], {
  pid: 7,
  shutdownBudget: { activeWork: { ...status.shutdownBudget.activeWork, cronRuns: -1 }, writeCustody: [] },
  degradedPlugins: [],
});
assert.equal(deploymentDecision(missingMaintenanceState, emptyState).decision, 'ready',
  'Native maintenance counters are not an app-only replacement prerequisite');
assert.equal(missingMaintenanceState.maintenanceEvidenceState, 'unavailable');
assert.equal(missingMaintenanceState.activeWork, null);
assert.equal(deploymentDecision(missingMaintenanceState, emptyState, { requireNativeIdle: true }).reasonCodes[0],
  'NATIVE_MAINTENANCE_UNVERIFIABLE');

expectReason({ ...emptyState, activeAppTasks: 1 }, 'APP_TASK_IN_FLIGHT');
expectReason({ ...emptyState, activeBoardActions: 1 }, 'APP_EFFECT_IN_FLIGHT');
expectReason({ ...emptyState, resolvingApprovals: 1 }, 'APPROVAL_TRANSITION_IN_FLIGHT');
expectReason({ ...emptyState, activeNativeTasks: 1, uncorrelatedNativeTasks: 1 }, 'NATIVE_TASK_UNCORRELATED');
assert.equal(deploymentDecision(inventory(), { ...emptyState, inconsistentRunningRuns: 1 }).decision, 'ready',
  'A historical running run row without a currently active native run is diagnostic, not app replacement work');
expectReason({ ...emptyState, activeRunsWithInactiveTasks: 1 }, 'TASK_RUN_STATE_INCONSISTENT');
assert.throws(() => deploymentDecision(inventory(), {
  ...emptyState, activeNativeTasks: 2, correlatedNativeTasks: 1,
}), /correlation is inconsistent/);
assert.throws(() => deploymentDecision({ ...inventory(), unknownRunCount: undefined }, emptyState),
  /unavailable or malformed/);

assert.throws(() => inspectNativeInventory([], status, 7), /identity or inventory/);
assert.throws(() => inspectNativeInventory([page], { ...status, pid: 8 }, 7), /identity or inventory/);
assert.equal(inventory([session], {
  ...status, shutdownBudget: { ...status.shutdownBudget, activeWork: { ...status.shutdownBudget.activeWork, cronRuns: -1 } },
}).maintenanceEvidenceState, 'unavailable');
const unknownLink = inventory([{ key: session.key, hasActiveRun: true }]);
assert.equal(unknownLink.activeRunCount, 0);
assert.equal(unknownLink.unknownRunCount, 1);
assert.deepEqual(unknownLink.unknownRunSessions, [{ key: 'agent:fixture:main', agentId: null }]);
assert.deepEqual(
  deploymentDecision(unknownLink, emptyState).reasonCodes,
  ['NATIVE_RUN_LINK_UNKNOWN'],
);
const now = Date.now();
const inspectAt = value => inspectNativeInventory(
  [{ ...page, sessions: [value] }], status, 7, now);
const unlinked = { key: 'agent:atlas:subagent:fixture', agentId: 'atlas', hasActiveRun: true };
const idle = inspectAt({ ...unlinked, lastActivityAt: now - 900000 });
assert.deepEqual(idle.idleUnknownRunSessions,
  [{ key: unlinked.key, agentId: 'atlas', ageSeconds: 900 }]);
assert.equal(deploymentDecision(idle, emptyState).decision, 'ready');
const recent = inspectAt({ ...unlinked, lastActivityAt: now - 900001, updatedAt: now - 899999 });
assert.deepEqual(deploymentDecision(recent, emptyState).reasonCodes, ['NATIVE_RUN_LINK_UNKNOWN']);
for (const timestamp of [undefined, now + 1, 'invalid']) {
  const unavailable = inspectAt({ ...unlinked, lastActivityAt: timestamp, updatedAt: now - 1000000 });
  assert.deepEqual(deploymentDecision(unavailable, emptyState).reasonCodes, ['NATIVE_RUN_LINK_UNKNOWN']);
}
const afterRestart = inspectAt({ key: session.key, hasActiveRun: false, lastActivityAt: now - 900000 });
assert.equal(deploymentDecision(afterRestart, emptyState).decision, 'ready');
assert.throws(() => inventory([{ ...session, hasActiveRun: true, activeRunIds: ['not-a-run-id'] }]),
  /session inventory is inconsistent/);
assert.throws(() => applicationStateQuery(["x'); DROP TABLE frost_agent_tasks; --"]), /identifiers are invalid/);
const query = applicationStateQuery([runId]);
assert.match(query, /frost_agent_tasks/);
assert.match(query, /frost_agent_runs/);
assert.match(query, /frost_agent_approvals/);
assert.match(query, /frost_board_actions/);
assert.match(query, new RegExp(runId));
assert.doesNotMatch(query, /objective|sessionKey|safe_summary|action_payload/i);

console.log('App deployment readiness: positive and negative controls passed');
