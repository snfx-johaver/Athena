'use strict';

const assert = require('assert');
const { createAgentFabric } = require('../lib/agentFabric');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.stack || error.message}`);
  }
}

function memoryRepository() {
  const tasks = new Map();
  const events = [];
  const runs = new Map();
  return {
    tasks,
    events,
    async createTask(input) {
      const task = {
        id: 'task-1',
        owner: input.owner,
        title: input.title,
        objective: input.objective,
        status: 'queued',
        runtime_id: input.runtimeId,
        agent_id: input.agentId,
        parent_task_id: input.parentTaskId,
        correlation_id: input.correlationId,
        capability_profiles: input.capabilityProfiles,
        repository_context: input.repositoryContext,
        sensitivity: input.sensitivity,
        current_activity: 'Created',
        progress: 0,
      };
      tasks.set(task.id, task);
      return { ...task };
    },
    async getTask(id, owner) {
      const task = tasks.get(id);
      return task && (!owner || task.owner === owner) ? { ...task } : null;
    },
    async updateTask(id, patch) {
      Object.assign(tasks.get(id), {
        status: patch.status ?? tasks.get(id).status,
        current_activity: patch.currentActivity ?? tasks.get(id).current_activity,
        progress: patch.progress ?? tasks.get(id).progress,
        result_summary: patch.resultSummary ?? tasks.get(id).result_summary,
        error_code: patch.errorCode ?? tasks.get(id).error_code,
        cancellation_state: patch.cancellationState ?? tasks.get(id).cancellation_state,
      });
      return { ...tasks.get(id) };
    },
    async addEvent(event) {
      const row = {
        id: events.length + 1,
        task_id: event.taskId,
        event_type: event.eventType,
        safe_summary: event.safeSummary,
        metadata: event.metadata,
      };
      events.push(row);
      return row;
    },
    async createRun(taskId, runtimeId) {
      const run = { id: 'run-1', task_id: taskId, runtime_id: runtimeId, status: 'running' };
      runs.set(run.id, run);
      return run;
    },
    async finishRun(id, status, resultSummary, errorCode) {
      Object.assign(runs.get(id), { status, result_summary: resultSummary, error_code: errorCode });
    },
    async decideApproval() { return null; },
  };
}

(async () => {
  console.log('Agent fabric\n');

  await check('a successful dispatch produces durable lifecycle state', async () => {
    const repository = memoryRepository();
    const service = createAgentFabric({
      repository,
      adapters: new Map([['openclaw', {
        capabilities: { supportsConversation: false },
        async startTask(task) {
          assert.strictEqual(task.objective, 'Inspect the deployment');
          return { ok: true, text: 'Deployment is healthy.' };
        },
      }]]),
    });
    service.setDispatcher({ enqueue: async () => {}, cancel: async () => false });
    const created = await service.createTask({
      title: 'Inspect deployment',
      objective: 'Inspect the deployment',
      runtimeId: 'openclaw',
    }, 'owner@example.com');
    assert.strictEqual(created.ok, true);
    await service.executeTask(created.task.id);
    const task = await repository.getTask(created.task.id);
    assert.strictEqual(task.status, 'completed');
    assert.strictEqual(task.progress, 100);
    assert.strictEqual(task.result_summary, 'Deployment is healthy.');
    assert.deepStrictEqual(repository.events.map((event) => event.event_type), [
      'task.created', 'task.queued', 'task.started', 'task.completed',
    ]);
  });

  await check('queue failure is persisted and returned as unavailable', async () => {
    const repository = memoryRepository();
    const service = createAgentFabric({
      repository,
      logger: { error() {} },
      adapters: new Map([['openclaw', {
        capabilities: { supportsConversation: false },
        async startTask() { return { ok: true, text: 'unused' }; },
      }]]),
    });
    service.setDispatcher({
      async enqueue() { throw new Error('redis refused'); },
      async cancel() { return false; },
    });
    const result = await service.createTask({
      objective: 'Run later',
      runtimeId: 'openclaw',
    }, 'owner@example.com');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.status, 503);
    assert.strictEqual(result.task.status, 'failed');
    assert.strictEqual(result.task.error_code, 'queue_unavailable');
    assert.strictEqual(repository.events.at(-1).event_type, 'task.failed');
  });

  await check('unsupported runtime failure remains explicit', async () => {
    const repository = memoryRepository();
    const service = createAgentFabric({
      repository,
      adapters: new Map([['copilot', {
        capabilities: { supportsConversation: false },
        async startTask() { return { ok: false, reason: 'transport_not_verified' }; },
      }]]),
    });
    service.setDispatcher({ enqueue: async () => {}, cancel: async () => false });
    const created = await service.createTask({
      objective: 'Run a work task',
      runtimeId: 'copilot',
    }, 'owner@example.com');
    await service.executeTask(created.task.id);
    const task = await repository.getTask(created.task.id);
    assert.strictEqual(task.status, 'failed');
    assert.strictEqual(task.error_code, 'transport_not_verified');
  });

  await check('success-shaped empty runtime output is persisted as failure', async () => {
    const repository = memoryRepository();
    const service = createAgentFabric({
      repository,
      adapters: new Map([['openclaw', {
        capabilities: { supportsConversation: false },
        async startTask() { return { ok: true, text: '   ' }; },
      }]]),
    });
    service.setDispatcher({ enqueue: async () => {}, cancel: async () => false });
    const created = await service.createTask({
      objective: 'Return a result',
      runtimeId: 'openclaw',
    }, 'owner@example.com');
    await service.executeTask(created.task.id);
    const task = await repository.getTask(created.task.id);
    assert.strictEqual(task.status, 'failed');
    assert.strictEqual(task.error_code, 'empty_response');
    assert.strictEqual(repository.events.at(-1).event_type, 'task.failed');
  });

  await check('a cancellation request that races dispatch prevents runtime start', async () => {
    const repository = memoryRepository();
    let starts = 0;
    const service = createAgentFabric({
      repository,
      adapters: new Map([['openclaw', {
        capabilities: { supportsConversation: false },
        async startTask() {
          starts += 1;
          return { ok: true, text: 'should not run' };
        },
      }]]),
    });
    service.setDispatcher({ enqueue: async () => {}, cancel: async () => false });
    const created = await service.createTask({
      objective: 'Do not start',
      runtimeId: 'openclaw',
    }, 'owner@example.com');
    const cancelled = await service.cancelTask(created.task.id, 'owner@example.com');
    assert.strictEqual(cancelled.task.status, 'cancellation_requested');
    await service.executeTask(created.task.id);
    const task = await repository.getTask(created.task.id);
    assert.strictEqual(starts, 0);
    assert.strictEqual(task.status, 'cancelled');
    assert.strictEqual(task.cancellation_state, 'confirmed');
  });

  await check('invalid parent task and agent identifiers are rejected before persistence', async () => {
    const repository = memoryRepository();
    const service = createAgentFabric({
      repository,
      adapters: new Map([['openclaw', {
        capabilities: { supportsConversation: false },
        async startTask() { return { ok: true, text: 'unused' }; },
      }]]),
    });
    const badParent = await service.createTask({
      objective: 'Invalid parent',
      runtimeId: 'openclaw',
      parentTaskId: 'not-a-uuid',
    }, 'owner@example.com');
    assert.strictEqual(badParent.status, 400);
    assert.strictEqual(badParent.error, 'Invalid parent task ID');
    const badAgent = await service.createTask({
      objective: 'Invalid agent',
      runtimeId: 'openclaw',
      agentId: '../main',
    }, 'owner@example.com');
    assert.strictEqual(badAgent.status, 400);
    assert.strictEqual(badAgent.error, 'Invalid agent ID');
    assert.strictEqual(repository.tasks.size, 0);
  });

  await check('normal task reads omit the private objective while execution can request it', async () => {
    const queries = [];
    const repository = createAgentFabricRepository({
      async query(sql) {
        queries.push(sql);
        return { rows: [] };
      },
    });
    await repository.getTask(
      '00000000-0000-4000-8000-000000000001',
      'owner@example.com',
    );
    await repository.listTasks('owner@example.com');
    await repository.getTask(
      '00000000-0000-4000-8000-000000000001',
      null,
      { includeObjective: true },
    );
    assert.ok(!/\bt\.objective\b/.test(queries[0]));
    assert.ok(!/\bt\.objective\b/.test(queries[1]));
    assert.ok(/\bt\.objective\b/.test(queries[2]));
  });

  if (failed) {
    console.error(`\n${failed} failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`\n${passed} passed`);
})();
