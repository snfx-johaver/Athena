'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  createProjector,
  TYPE,
  VERSION,
} = require('../public/js/frost/lifecycleEvents');
const coordinator = require('../public/js/frost/widgetCoordinator');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const frost = fs.readFileSync(path.join(root, 'public/js/frost/Frost.js'), 'utf8');
const requestFlow = fs.readFileSync(path.join(root, 'public/js/frost/requestFlowWidget.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log('  ok  ' + label);
}

console.log('\nfrost lifecycle projections');

check('all three source flags are independent and default off', () => {
  assert.strictEqual(coordinator.resolveOpenclawLifecycleEnabled(), false);
  assert.strictEqual(coordinator.resolveBrowserLifecycleEnabled(), false);
  assert.strictEqual(coordinator.resolveHomeAssistantLifecycleEnabled(), false);
  assert.strictEqual(coordinator.resolveOpenclawLifecycleEnabled('true'), true);
  assert.strictEqual(coordinator.resolveBrowserLifecycleEnabled('1'), true);
  assert.strictEqual(coordinator.resolveHomeAssistantLifecycleEnabled('enabled'), true);
  assert.strictEqual(coordinator.OPENCLAW_LIFECYCLE_FLAG_ENV,
    'FROST_OPENCLAW_LIFECYCLE_PROJECTION_ENABLED');
  assert.strictEqual(coordinator.BROWSER_LIFECYCLE_FLAG_ENV,
    'FROST_BROWSER_LIFECYCLE_PROJECTION_ENABLED');
  assert.strictEqual(coordinator.HOME_ASSISTANT_LIFECYCLE_FLAG_ENV,
    'FROST_HOME_ASSISTANT_LIFECYCLE_PROJECTION_ENABLED');
});

check('flags off preserve legacy behavior and emit no normalized output', () => {
  const emitted = [];
  const projector = createProjector({ dispatch: event => emitted.push(event) });
  assert.strictEqual(projector.projectAgentFabric({
    id: 'event-1',
    task_id: 'task-1',
    event_type: 'task.started',
    safe_summary: 'Started',
  }), null);
  assert.deepStrictEqual(projector.projectBrowserSnapshot({
    id: 'browser-1',
    events: [{ id: 'browser-event-1', type: 'started' }],
  }), []);
  assert.strictEqual(projector.projectHomeAssistant({
    homeAssistant: { type: 'progress', stage: 'resolve', status: 'completed' },
  }, { requestId: 'request-1', progressIndex: 0 }), null);
  assert.deepStrictEqual(emitted, []);
});

check('Agent Fabric uses durable event ids, dedupes replay, and exposes only safe fields', () => {
  const emitted = [];
  const projector = createProjector({ dispatch: event => emitted.push(event) });
  projector.configure({ agentFabric: true });
  const raw = {
    id: 'db-event-1',
    task_id: 'task-1',
    event_type: 'task.approval_requested',
    safe_summary: 'Approval required',
    created_at: '2026-10-08T20:00:00.000Z',
    metadata: { prompt: 'PRIVATE PROMPT', result: 'PRIVATE RESULT' },
  };
  const first = projector.projectAgentFabric(raw, {
    requestId: 'request-1',
    runId: 'run-1',
  });
  const replay = projector.projectAgentFabric(raw, {
    requestId: 'request-1',
    runId: 'run-1',
  });
  assert.strictEqual(first.type, TYPE);
  assert.strictEqual(first.version, VERSION);
  assert.strictEqual(first.eventId, 'agent:db-event-1');
  assert.deepStrictEqual(first.entity, { kind: 'agent-task', id: 'task-1' });
  assert.strictEqual(first.phase, 'approval-requested');
  assert.strictEqual(first.state, 'waiting');
  assert.strictEqual(first.summary, 'Approval required');
  assert.deepStrictEqual(first.correlation, {
    requestId: 'request-1',
    taskId: 'task-1',
    runId: 'run-1',
  });
  assert.strictEqual(first.privacy.sensitivity, 'private');
  assert.strictEqual(first.projection.refreshAgentTasks, true);
  assert.strictEqual(replay, null);
  assert.strictEqual(emitted.length, 1);
  const serialized = JSON.stringify(first);
  assert.ok(!serialized.includes('PRIVATE PROMPT'));
  assert.ok(!serialized.includes('PRIVATE RESULT'));
  assert.ok(!serialized.includes('metadata'));
});

check('browser snapshots use event UUIDs and never project private snapshot values', () => {
  const emitted = [];
  const projector = createProjector({ dispatch: event => emitted.push(event) });
  projector.configure({ browserWorker: true });
  const snapshot = {
    id: 'browser-task-1',
    status: 'awaiting_approval',
    screenshot: 'data:image/png;base64,PRIVATE',
    url: 'https://private.example/',
    result: 'PRIVATE RESULT',
    pendingApproval: { description: 'PRIVATE APPROVAL' },
    events: [{
      id: 'browser-event-1',
      type: 'approval',
      message: 'PRIVATE MESSAGE',
      detail: { prompt: 'PRIVATE PROMPT' },
      at: '2026-10-08T20:01:00.000Z',
    }],
  };
  const first = projector.projectBrowserSnapshot(snapshot, { requestId: 'request-2' });
  const replay = projector.projectBrowserSnapshot(snapshot, { requestId: 'request-2' });
  assert.strictEqual(first.length, 1);
  assert.strictEqual(first[0].eventId, 'browser:browser-event-1');
  assert.strictEqual(first[0].state, 'waiting');
  assert.strictEqual(first[0].summary, 'Browser task is waiting for approval');
  assert.deepStrictEqual(replay, []);
  const serialized = JSON.stringify(emitted);
  for (const secret of [
    'PRIVATE', 'private.example', 'screenshot', 'pendingApproval', 'message', 'detail',
  ]) assert.ok(!serialized.includes(secret), secret);
});

check('Home Assistant ids use request path plus progress index/stage and omit receipts', () => {
  const emitted = [];
  const projector = createProjector({ dispatch: event => emitted.push(event) });
  projector.configure({ homeAssistant: true });
  const progress = {
    homeAssistant: {
      type: 'progress',
      stage: 'capability_check',
      status: 'completed',
      durationMs: 11.4,
      detail: 'PRIVATE DETAIL',
    },
  };
  const result = {
    homeAssistant: {
      type: 'result',
      contextStored: true,
      receipt: {
        status: 'verified',
        resolution: { query: 'PRIVATE QUERY', entities: [{ entityId: 'light.private' }] },
        results: [{ before: 'PRIVATE BEFORE', after: 'PRIVATE AFTER' }],
      },
    },
  };
  const first = projector.projectHomeAssistant(progress, {
    requestId: 'request-3',
    progressIndex: 1,
  });
  const replay = projector.projectHomeAssistant(progress, {
    requestId: 'request-3',
    progressIndex: 1,
  });
  const completed = projector.projectHomeAssistant(result, {
    requestId: 'request-3',
    progressIndex: 2,
  });
  assert.strictEqual(first.eventId, 'ha:request-3:1:capability-check');
  assert.strictEqual(first.durationMs, 11);
  assert.strictEqual(replay, null);
  assert.strictEqual(completed.eventId, 'ha:request-3:result');
  assert.strictEqual(completed.state, 'completed');
  const serialized = JSON.stringify(emitted);
  for (const secret of [
    'PRIVATE', 'light.private', 'receipt', 'resolution', 'results', 'contextStored',
  ]) assert.ok(!serialized.includes(secret), secret);
});

check('authenticated widget config exposes source flags without presentation coupling', () => {
  assert.match(server, /lifecycleProjection:\s*\{/);
  assert.match(server, /process\.env\.FROST_OPENCLAW_LIFECYCLE_PROJECTION_ENABLED/);
  assert.match(server, /process\.env\.FROST_BROWSER_LIFECYCLE_PROJECTION_ENABLED/);
  assert.match(server, /process\.env\.FROST_HOME_ASSISTANT_LIFECYCLE_PROJECTION_ENABLED/);
  const route = server.slice(
    server.indexOf("app.get(['/api/frost/widgets'"),
    server.indexOf("app.put('/api/admin/frost/widgets'"),
  );
  assert.match(route, /requireAuth/);
  assert.doesNotMatch(route, /\/api\/frost\/tasks['"`]\s*,\s*\{\s*method:\s*['"]POST/);
});

check('existing source shapes feed the normalizer without replacing legacy events', () => {
  assert.match(app, /window\.dispatchEvent\(new CustomEvent\('frost:browser-task'/);
  assert.match(app, /lifecycleProjector\.projectBrowserSnapshot\(task/);
  assert.match(app, /onEvent:\s*function\(eventType, eventData, replaying\)/);
  assert.match(app, /lifecycleProjector\.projectAgentFabric\(eventData/);
  assert.match(app, /applyRequestPathSignal\(metadata\)/);
  assert.match(app, /lifecycleProjector\.projectHomeAssistant\(metadata/);
  assert.match(app, /window\.dispatchEvent\(new CustomEvent\('frost:request-path'/);
});

check('consumers project activity, refresh tasks, and gate request flow by correlation id', () => {
  assert.match(frost, /window\.addEventListener\('frost:lifecycle'/);
  assert.match(frost, /lifecycle\.projection\?\.activity === true/);
  assert.match(frost, /lifecycle\.projection\?\.refreshAgentTasks === true\) void refreshAgentTasks\(\)/);
  assert.match(requestFlow, /window\.addEventListener\('frost:lifecycle'/);
  assert.match(requestFlow, /lifecycle\.correlation\?\.requestId !== current\.id/);
  assert.match(requestFlow, /render\(\{\s*detail:\s*\{\s*\.\.\.current,/s);
});

console.log('\n  ' + checks + ' checks passed\n');
