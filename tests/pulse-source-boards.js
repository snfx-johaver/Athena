'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const express = require('express');
const { buildPulseBoardFacts } = require('../lib/pulseBoardFacts');
const { DEFAULT_TTL_MS } = require('../lib/architectureStatus');
const { buildHomeSnapshot } = require('../lib/homeAssistantWidget');
const { createFrostPresentationRouter, presentationCatalog } = require('../lib/frostPresentation');

async function main() {
  const now = Date.now() - 1000;
  const measured = new Date(now).toISOString();
  const snapshot = { connected: true, checkedAt: measured, measurements: [{
    id: 'configured-room-temperature', value: 0, unit: '°C', observed_at: measured, source_updated_at: measured,
  }] };
  const facts = buildPulseBoardFacts(snapshot, now);
  assert.deepEqual(facts.boards.map(board => board.boardId), ['wellbeing-trends']);
  assert.deepEqual(facts.boards[0].executive.kpis.map(kpi => [kpi.value, kpi.unit, kpi.measured_at]), [['0', '°C', measured]]);
  for (const board of facts.boards) {
    assert.equal(board.executive.source_sections[1].state, 'unavailable');
    assert.match(board.body_md, /No wellbeing trend, diagnosis, score or progress is inferred/);
  }
  const stale = buildPulseBoardFacts(snapshot, now + DEFAULT_TTL_MS);
  assert.equal(stale.boards[0].executive.source_sections[0].state, 'stale');
  assert.equal(stale.boards[0].executive.kpis[0].measured_at, measured);
  const oldUpdate = new Date(now - DEFAULT_TTL_MS).toISOString();
  const oldState = buildPulseBoardFacts({ ...snapshot, measurements: [{
    ...snapshot.measurements[0], source_updated_at: oldUpdate,
  }] }, now);
  assert.equal(oldState.boards[0].executive.source_sections[0].state, 'available',
    'An unchanged Home Assistant state is not a failed or stale current read');
  assert.equal(oldState.boards[0].executive.kpis[0].measured_at, measured);
  assert.match(oldState.boards[0].executive.kpis[0].label, /state read/);
  assert(oldState.boards[0].body_md.includes(oldUpdate), 'Retain state-change time separately');
  assert(Date.parse(oldState.boards[0].executive.stale_after) >= now + 24 * 60 * 60 * 1000,
    'The daily report must not expire with the one-minute live-source cache');
  const actualUnavailable = buildHomeSnapshot(new Map(), { connected: false, mapping: {} });
  assert.equal(buildPulseBoardFacts(actualUnavailable, now).source_status, 'blocked');
  const actualMapped = buildHomeSnapshot(new Map([['sensor.fixture_temperature', {
    entity_id: 'sensor.fixture_temperature', state: '18.5', last_updated: measured,
    attributes: { unit_of_measurement: '°C' },
  }]]), { connected: true, checkedAt: measured, mapping: { temperatureEntity: 'sensor.fixture_temperature' } });
  assert.equal(buildPulseBoardFacts(actualMapped, now).boards[0].executive.kpis[0].value, '18.5');
  const missing = buildPulseBoardFacts({ connected: false, checkedAt: measured }, now);
  assert.equal(missing.source_status, 'blocked');
  assert(missing.boards.every(board => !board.executive.kpis.length));
  assert.equal(buildPulseBoardFacts({ ...snapshot, measurements: [] }, now).source_status, 'blocked');
  for (const invalid of [
    { ...snapshot, connected: undefined },
    { ...snapshot, checkedAt: '' },
    { ...snapshot, checkedAt: new Date(now + 1).toISOString() },
    { ...snapshot, measurements: {} },
    { ...snapshot, measurements: [...snapshot.measurements, ...snapshot.measurements] },
    ...[{ value: '0' }, { value: NaN }, { unit: '%' }, { observed_at: '' },
      { observed_at: new Date(now + 1).toISOString() }, { source_updated_at: new Date(now + 1).toISOString() }]
      .map(change => ({ ...snapshot, measurements: [{ ...snapshot.measurements[0], ...change }] })),
  ]) assert.throws(() => buildPulseBoardFacts(invalid, now), /PULSE/);

  const { registerPresentationTools } = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'snfx-board-publisher', 'presentation.mjs')));
  const { createPulseRefreshTool } = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'snfx-board-publisher', 'pulse-refresh.mjs')));
  const actor = {
    agentId: 'main', sessionKey: 'agent:main:cron:pulse-fixture',
    sessionId: '11111111-2222-4333-8444-555555555555', assertInvocationCurrent() {},
  };
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  let revoked = false;
  const context = { ...actor, assertInvocationCurrent() { if (revoked) throw new Error('Invocation revoked'); } };
  const hook = { agentId: actor.agentId, sessionKey: actor.sessionKey, sessionId: actor.sessionId, runId };
  let sequence = 0;
  function invoke(tool, params = {}, hookContext = hook, signal) {
    const id = `pulse-${++sequence}`;
    const prepared = tool.prepareBeforeToolCallParams(params, { toolCallId: id, hookContext, signal });
    const finalized = tool.finalizeBeforeToolCallParams({ ...prepared }, prepared);
    return tool.execute(id, finalized, signal);
  }
  let reads = 0, writes = 0, writeFails = false;
  const store = new Map();
  const receipt = payload => ({ details: { status: 'persisted',
    slug: `openclaw-hearth-presentation-${payload.boardId}`, agent_key: 'hearth', visibility: 'private' } });
  const tool = createPulseRefreshTool({
    context, store, readFacts: async () => { reads++; return facts; },
    publisher: acting => ({ async execute(_id, payload) {
      acting.assertInvocationCurrent();
      writes++;
      if (writeFails) throw new Error('Connection lost after request');
      return receipt(payload);
    } }),
  });
  await assert.rejects(tool.execute('direct', {}), /native invocation binding/);
  assert.throws(() => invoke(tool, { body_md: 'invented health' }), /no model-authored/);
  for (const change of [{ agentId: 'pulse' }, { sessionKey: 'agent:main:other' },
    { sessionId: runId }, { runId: undefined }, { runId: 'not-a-run' }]) {
    assert.throws(() => invoke(tool, {}, { ...hook, ...change }), /physical session/);
  }
  const unadmitted = createPulseRefreshTool({ context: { ...context, assertInvocationCurrent: undefined },
    store: new Map(), readFacts: async () => { reads++; return facts; },
    publisher: () => { writes++; throw new Error('Unadmitted invocation reached publisher'); } });
  assert.throws(() => invoke(unadmitted), /physical session/);
  revoked = true;
  assert.throws(() => invoke(tool), /Invocation revoked/);
  revoked = false;
  const bound = tool.prepareBeforeToolCallParams({}, { toolCallId: 'revoked-call', hookContext: hook });
  const finalized = tool.finalizeBeforeToolCallParams(bound, bound);
  revoked = true;
  await assert.rejects(tool.execute('revoked-call', finalized), /Invocation revoked/);
  revoked = false;
  assert.equal(reads, 0); assert.equal(writes, 0);
  const completed = await invoke(tool);
  assert.equal(completed.details.status, 'partial');
  assert.equal(completed.details.publication, 'persisted');
  assert.deepEqual(completed.details.receipts.map(item => item.slug), ['openclaw-hearth-presentation-wellbeing-trends']);
  await invoke(tool);
  assert.equal(reads, 1);
  assert.equal(writes, 1, 'Same-run confirmed receipts must not replay publication');
  store.clear(); reads = 0; writes = 0; writeFails = true;
  await assert.rejects(invoke(tool), /confirmed 0\/1.*do not retry/);
  await assert.rejects(invoke(tool, {}, { ...hook, runId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' }), /outcome is uncertain/);
  assert.equal(reads, 1); assert.equal(writes, 1);
  assert.deepEqual([...store.values()][0].receipts, []);
  writeFails = false;
  let releaseRead;
  const waiting = new Promise(resolve => { releaseRead = resolve; });
  const concurrent = createPulseRefreshTool({ context, store: new Map(),
    readFacts: () => waiting, publisher: () => ({ execute: async (_id, payload) => receipt(payload) }) });
  const first = invoke(concurrent);
  await assert.rejects(invoke(concurrent), /already in progress/);
  releaseRead(facts);
  await first;
  const rejected = createPulseRefreshTool({ context, store: new Map(), readFacts: async () => ({ ...facts, facts_sha256: 'wrong' }),
    publisher: () => ({ execute() { throw new Error('Invalid source reached publisher'); } }) });
  await assert.rejects(invoke(rejected), /source facts/);
  const extraTarget = createPulseRefreshTool({ context, store: new Map(),
    readFacts: async () => ({ ...facts, boards: [...facts.boards, { persona: 'pulse', boardId: 'quiet-weekly-review' }] }),
    publisher: () => ({ execute() { throw new Error('Retired target reached publisher'); } }) });
  await assert.rejects(invoke(extraTarget), /source facts/);
  const expired = createPulseRefreshTool({ context, store: new Map(), now: () => now + 300001,
    readFacts: async () => facts, publisher: () => ({ execute() { throw new Error('Expired source reached publisher'); } }) });
  await assert.rejects(invoke(expired), /source facts/);
  for (const change of [{ slug: 'other-board' }, { agent_key: 'grid' }, { visibility: 'public' }, { status: 'requested' }]) {
    const invalidReceipt = createPulseRefreshTool({ context, store: new Map(), readFacts: async () => facts,
      publisher: () => ({ execute: async (_id, payload) => ({ details: { ...receipt(payload).details, ...change } }) }) });
    await assert.rejects(invoke(invalidReceipt), /exact canonical persistence receipt/);
  }
  const cancelled = new AbortController();
  const cancelledRead = createPulseRefreshTool({ context, store: new Map(),
    readFacts: async () => { cancelled.abort(); return facts; },
    publisher() { throw new Error('Cancelled read reached publication'); } });
  await assert.rejects(invoke(cancelledRead, {}, hook, cancelled.signal), { name: 'AbortError' });

  const app = express(); app.use(express.json());
  let sourceReads = 0, sourceError = false, revokeInCatalog = false;
  app.use('/api/frost/presentation', createFrostPresentationRouter({
    requireToken: (req, res, next) => req.headers.authorization === `Bearer ${'fixture'.repeat(6)}`
      ? next() : res.sendStatus(401),
    readEnabledWidgets: async () => [], logger: { error() {} },
    readPulse: async () => {
      sourceReads++;
      if (sourceError) throw new Error('Configured source failed');
      return buildPulseBoardFacts(snapshot);
    },
  }));
  const persisted = [];
  app.post('/api/frost/boards', (req, res) => {
    persisted.push(req.body.boards[0]);
    res.json({ accepted: 1, rejected: 0, results: [{ slug: req.body.boards[0].slug,
      agent_key: 'hearth', visibility: 'private' }] });
  });
  const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const endpoint = origin + '/api/frost/boards';
    const token = 'fixture'.repeat(6);
    assert.equal((await fetch(origin + '/api/frost/presentation/pulse', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
    assert.equal((await fetch(origin + '/api/frost/presentation/pulse', { method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"entity":"override"}' })).status, 400);
    assert.equal(sourceReads, 0);
    const tools = {};
    registerPresentationTools({ registerTool(registration) {
      const actual = registration.create ? registration.create(context) : registration;
      tools[actual.name] = actual;
    } }, { endpoint, token, fetchImpl: async (url, init) => {
      if (url.pathname.endsWith('/catalog')) {
        if (revokeInCatalog) revoked = true;
        return { ok: true, json: async () => presentationCatalog([]) };
      }
      return fetch(url, init);
    } });
    await assert.rejects(tools.presentation_publish_board.execute('unsafe', facts.boards[0]), /requires pulse_boards_refresh/);
    assert.equal(sourceReads, 0); assert.equal(persisted.length, 0);
    const refreshed = await invoke(tools.pulse_boards_refresh);
    assert.deepEqual(refreshed.details.receipts.map(item => item.slug), ['openclaw-hearth-presentation-wellbeing-trends']);
    assert.equal(sourceReads, 1); assert.equal(persisted.length, 1);
    for (const board of persisted) {
      assert.equal(board.metadata.runId, runId);
      assert.equal(board.metadata.acting_agent_id, 'main');
      assert.equal(board.visibility, 'private');
      assert.equal(board.metadata.physical_session_id, actor.sessionId);
      assert.equal(board.metadata.pulse_source_facts.sha256, refreshed.details.facts_sha256);
    }
    assert.equal(persisted[0].metadata.executive.kpis[0].measured_at, measured);
    revokeInCatalog = true;
    await assert.rejects(invoke(tools.pulse_boards_refresh, {}, { ...hook,
      runId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' }), /Invocation revoked/);
    assert.equal(persisted.length, 1, 'Native tool authority revoked during catalogue read must prevent the next POST');
    revoked = false; revokeInCatalog = false;
    sourceError = true;
    assert.equal((await fetch(origin + '/api/frost/presentation/pulse', { method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })).status, 503);
    revoked = true;
    assert.throws(() => invoke(tools.pulse_boards_refresh), /Invocation revoked/);
  } finally { await new Promise(resolve => server.close(resolve)); }
  console.log('PULSE source facts, exact receipt, native authority/revocation, no-replay and authenticated adapter controls passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
