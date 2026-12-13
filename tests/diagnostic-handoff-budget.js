'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { createAgentFabric } = require('../lib/agentFabric');
const { DIAGNOSTIC_HANDOFF_BUDGET, createDiagnosticHandoffBudget,
  validDiagnosticHandoffBudget } = require('../lib/diagnosticHandoffBudget');
const { createDiagnosticHandoffBudgetRepository } = require('../migrate/diagnosticHandoffBudgetRepository');

const request = () => ({ attemptId: randomUUID(), maxChildren: 5 });

test('diagnostic budgets are fixed at five, fresh, and not serializable as trusted input', () => {
  const input = request();
  const budget = createDiagnosticHandoffBudget(input);
  assert.equal(validDiagnosticHandoffBudget(budget), true);
  assert.deepEqual(budget.reservations, []);
  for (const invalid of [null, {}, { ...input, maxChildren: 6 },
    { ...input, maxChildren: '5' }, { ...input, attemptId: [input.attemptId] },
    { ...input, reservations: [] }, { ...input, sourceRunId: randomUUID() }]) {
    assert.throws(() => createDiagnosticHandoffBudget(invalid), TypeError);
  }
  assert.deepEqual(JSON.parse(JSON.stringify({ [DIAGNOSTIC_HANDOFF_BUDGET]: input })), {});
});

test('only the trusted symbol persists a fresh root budget before dispatch; replay cannot change it', async () => {
  const tasks = [];
  const queued = [];
  const repository = {
    async getTaskByCorrelation(owner, id) {
      return tasks.find(row => row.owner === owner && row.correlation_id === id) || null;
    },
    async getTask(id, owner) {
      return tasks.find(row => row.id === id && row.owner === owner) || null;
    },
    async createTask(input) {
      const task = { id: randomUUID(), owner: input.owner, status: 'queued',
        agent_id: input.agentId, runtime_id: input.runtimeId, capability_profiles: [],
        correlation_id: input.correlationId, repository_context: input.repositoryContext };
      tasks.push(task);
      return task;
    },
    async addEvent(event) { return event; },
  };
  const diagnostic = request();
  const input = { mode: 'agent', runtimeId: 'openclaw', agentId: 'hearth', experience: 'chat',
    conversationId: randomUUID(), turnId: randomUUID(), objective: 'Exact unchanged question',
    [DIAGNOSTIC_HANDOFF_BUDGET]: diagnostic };
  // Keep the physical conversation binding stable across idempotent retries.
  const sessionId = randomUUID();
  const stable = createAgentFabric({ repository, env: { SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' },
    readConversation: async () => ({ mode: 'agent', provider: 'openclaw', native_agent_id: 'hearth',
      native_session_key: 'agent:hearth:diagnostic-fixture', native_session_id: sessionId }),
    adapters: new Map([['openclaw', { capabilities: {},
      async admitNativeTurn() { return { ok: true }; } }]]) });
  stable.setDispatcher({ async enqueue(id) {
    queued.push({ id, budget: structuredClone(tasks.find(row => row.id === id)
      .repository_context.diagnosticHandoffBudget) });
  } });
  const admitted = await stable.createTask(input, 'fixture');
  assert.equal(admitted.ok, true);
  assert.equal((await stable.createTask(input, 'fixture')).task.id, admitted.task.id);
  assert.equal(queued.length, 1);
  assert.equal(validDiagnosticHandoffBudget(queued[0].budget), true);
  assert.equal(queued[0].budget.attemptId, diagnostic.attemptId);
  assert.deepEqual(queued[0].budget.reservations, []);
  assert.equal((await stable.createTask({ ...input,
    [DIAGNOSTIC_HANDOFF_BUDGET]: request() }, 'fixture')).status, 409);
  assert.equal((await stable.createTask({ ...input, turnId: randomUUID(),
    repositoryContext: { diagnosticHandoffBudget: { ...diagnostic, reservations: [] } } }, 'fixture')).ok, false);
  assert.equal((await stable.createTask({ ...input, turnId: randomUUID(),
    [DIAGNOSTIC_HANDOFF_BUDGET]: { ...diagnostic, maxChildren: 50 } }, 'fixture')).status, 400);
  const ordinaryInput = { ...input, turnId: randomUUID() };
  delete ordinaryInput[DIAGNOSTIC_HANDOFF_BUDGET];
  const ordinary = await stable.createTask(ordinaryInput, 'fixture');
  assert.equal(ordinary.ok, true);
  assert.equal(Object.hasOwn(ordinary.task.repository_context, 'diagnosticHandoffBudget'), false);
  assert.equal(queued[1].budget, undefined);
  assert.equal((await stable.createTask({ ...ordinaryInput,
    [DIAGNOSTIC_HANDOFF_BUDGET]: diagnostic }, 'fixture')).status, 409);
});

test('real PostgreSQL atomically reserves five per root, retains spent slots, and fences every binding', async () => {
  const db = new PGlite();
  await db.waitReady;
  try {
    await db.exec(`CREATE TABLE frost_agent_tasks(
      id uuid PRIMARY KEY, owner text, status text, parent_task_id uuid, runtime_id text,
      repository_context jsonb, updated_at timestamptz DEFAULT NOW())`);
    const repository = createDiagnosticHandoffBudgetRepository(db);
    async function source(budget = createDiagnosticHandoffBudget(request())) {
      const ids = { owner: 'fixture', sourceTaskId: randomUUID(), sourceRunId: randomUUID(),
        conversationId: randomUUID() };
      const context = { nativeAgent: { origin: 'openclaw-native-v1', agentId: 'hearth',
        runId: ids.sourceRunId, conversationId: ids.conversationId, envelope: { experience: 'chat' } },
      unrelated: { retained: true }, diagnosticHandoffBudget: budget };
      await db.query(`INSERT INTO frost_agent_tasks(id,owner,status,runtime_id,repository_context)
        VALUES ($1,$2,'running','openclaw',$3)`, [ids.sourceTaskId, ids.owner, context]);
      return ids;
    }
    const binding = ids => ({ ...ids, requestId: randomUUID(), targetAgentId: 'nexus', objectiveHash: 'a'.repeat(64) });
    const ids = await source();
    const attempts = Array.from({ length: 50 }, () => binding(ids));
    const results = await Promise.all(attempts.map(row => repository.reserve(row)));
    assert.equal(results.filter(row => row.ok).length, 5);
    assert.equal(results.filter(row => !row.ok && row.status === 409).length, 45);
    const accepted = attempts.find((_row, index) => results[index].ok);
    const restarted = createDiagnosticHandoffBudgetRepository(db);
    assert.equal((await restarted.reserve(accepted)).ok, true);
    assert.equal((await restarted.reserve({ ...accepted, objectiveHash: 'b'.repeat(64) })).ok, false);
    assert.equal((await restarted.reserve({ ...accepted, targetAgentId: 'atlas' })).ok, false);
    assert.equal((await restarted.reserve(binding(ids))).ok, false, 'failed or unknown creation cannot free a slot');
    const stored = (await db.query('SELECT repository_context FROM frost_agent_tasks WHERE id=$1',
      [ids.sourceTaskId])).rows[0].repository_context;
    assert.equal(stored.diagnosticHandoffBudget.reservations.length, 5);
    assert.equal(stored.diagnosticHandoffBudget.sourceRunId, ids.sourceRunId);
    assert.deepEqual(stored.unrelated, { retained: true });
    for (const changed of [{ owner: 'other' }, { sourceTaskId: randomUUID() },
      { sourceRunId: randomUUID() }, { conversationId: randomUUID() }]) {
      assert.equal((await repository.reserve({ ...accepted, ...changed })).ok, false);
    }
    for (const [column, value] of [['status', 'completed'], ['parent_task_id', randomUUID()],
      ['runtime_id', 'other']]) {
      await db.query(`UPDATE frost_agent_tasks SET ${column}=$2 WHERE id=$1`, [ids.sourceTaskId, value]);
      assert.equal((await repository.reserve(accepted)).ok, false);
      await db.query(`UPDATE frost_agent_tasks SET ${column}=$2 WHERE id=$1`,
        [ids.sourceTaskId, column === 'status' ? 'running' : column === 'runtime_id' ? 'openclaw' : null]);
    }
    const duplicateIds = await source();
    const duplicate = binding(duplicateIds);
    assert((await Promise.all(Array.from({ length: 15 }, () => repository.reserve(duplicate))))
      .every(row => row.ok && row.reservedChildren === 1));
    const ordinary = await source();
    await db.query(`UPDATE frost_agent_tasks SET repository_context =
      repository_context - 'diagnosticHandoffBudget' WHERE id=$1`, [ordinary.sourceTaskId]);
    assert((await Promise.all(Array.from({ length: 20 }, () => repository.reserve(binding(ordinary)))))
      .every(row => row.ok && row.diagnostic === false));
    for (const invalid of [null, { ...createDiagnosticHandoffBudget(request()), maxChildren: 6 },
      { ...createDiagnosticHandoffBudget(request()), sourceRunId: randomUUID() }]) {
      const invalidIds = await source(invalid);
      assert.equal((await repository.reserve(binding(invalidIds))).ok, false);
    }
    assert.equal((await repository.reserve({ ...accepted, sourceRunId: [ids.sourceRunId] })).status, 400);
    const broken = createDiagnosticHandoffBudgetRepository({ async query() { throw new Error('fixture-db-failure'); } });
    await assert.rejects(broken.reserve(accepted), /fixture-db-failure/);
  } finally { await db.close(); }
});
