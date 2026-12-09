'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { packageKeeperNative } = require('../integrations/openclaw/package-keeper-native');

async function main() {
  const directory = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-keeper-native');
  const { buildKeeperBoardFacts, projectRuntimeControls } = await import(
    pathToFileURL(path.join(directory, 'board-facts.mjs')).href);
  const observed = '2026-01-02T03:04:05.000Z';
  const now = Date.parse(observed);
  const source = (value, scope = 'bounded fixture') => ({
    source: 'fixture', scope, value, observed_at: observed,
  });
  const config = {
    agents: { defaults: { model: { primary: 'ollama/fixture', fallbacks: ['fixture/fallback'] } } },
    plugins: { entries: { 'snfx-board-publisher': { enabled: true,
      config: { endpoint: 'https://snfx.invalid/api/frost/boards', privateSecret: 'never-project-this' } } } },
    channels: { fixture: { enabled: false, token: 'never-project-this' } },
    models: { providers: { ollama: { apiKey: 'never-project-this',
      models: [{ id: 'fixture', contextTokens: 32768, contextWindow: 262144, maxTokens: 8192 }] } } },
  };
  const observations = { retrieval: 'keyword', observations: [{
    id: 'record-1', entity_id: 'entity-1', predicate: 'model', value: 'QE65Q950TSLXXN',
    status: 'asserted', source_system: 'homeassistant', source_key: 'device-1',
    observed_at: '2025-12-01T00:00:00Z', valid_until: null,
  }, {
    id: 'record-2', entity_id: 'entity-2', predicate: 'count', value: 0,
    status: 'asserted', source_system: 'fixture', source_key: 'zero',
    observed_at: '2025-12-02T00:00:00Z',
  }] };
  const sources = {
    configuration: source(projectRuntimeControls(config)),
    guidance: source({ text: '# Current policy\n\nKeep work data in Scout.\n\n## Everyday use\n\nUse the native identity.' }),
    capabilities: source({ capabilities: { core_schema: { ready: true, schema_version: 2 },
      semantic: { available: true, provider: { configured: true, health: 'not_probed' } } } }),
    observations: source(observations),
    infrastructure: source({ sections: [{ id: 'registry', label: 'MCP registry', state: 'available',
      observed_at: observed, detail: 'Membership is not target health.' }], kpis: [] }),
  };
  const facts = buildKeeperBoardFacts(sources, { now });
  assert.equal(facts.boards.length, 1);
  assert.equal(facts.boards[0].boardId, 'source-coverage');
  assert.equal(facts.boards[0].title, 'Data, Models & Governance');
  assert.equal(facts.review.records, 2);
  assert.equal(facts.boards[0].executive.source_sections.find(s => s.id === 'observations').state, 'available');
  assert.doesNotMatch(JSON.stringify(facts.boards), /knowledge-browser|Knowledge Source Browser/);
  assert.doesNotMatch(JSON.stringify(facts), /never-project-this|Sony|similarity score:|Total active automations/);
  assert.match(facts.boards[0].body_md, /Keep work data in Scout/);
  assert.match(facts.boards[0].body_md, /not_probed/);
  assert.match(facts.boards[0].body_md, /Schedules were not inventoried/);
  assert.match(facts.boards[0].body_md, /Scout \/ work separation.*Unknown \/ uninspected/);
  assert.equal(facts.boards[0].executive.as_of, observed);
  assert.equal(facts.boards[0].executive.stale_after, '2026-01-03T03:04:05.000Z');
  assert.equal(facts.boards[0].executive.source_sections.filter(s => s.id.startsWith('area-')).length, 10);
  const gaps = structuredClone(sources);
  gaps.observations = { source: 'fixture', scope: 'bounded fixture', error: 'HTTP 503' };
  assert.equal(buildKeeperBoardFacts(gaps, { now }).boards[0].executive.source_sections
    .find(s => s.id === 'observations').state, 'error');
  assert.equal(buildKeeperBoardFacts(gaps, { now }).review.records, null);
  const unavailable = Object.fromEntries(Object.entries(sources)
    .map(([name, value]) => [name, { source: value.source, scope: value.scope, error: 'HTTP 503' }]));
  const blocked = buildKeeperBoardFacts(unavailable, { now });
  assert.equal(blocked.review.refresh_status, 'blocked');
  assert.equal(blocked.review.controls, null);
  assert.equal(blocked.review.records, null);
  assert.throws(() => buildKeeperBoardFacts({ ...sources, observations: source({ observations: [] }) },
    { now }), /Invalid observations/);
  assert.throws(() => buildKeeperBoardFacts({ ...sources,
    observations: source({ retrieval: 'keyword', observations: [{ id: 'broken' }] }) }, { now }),
  /Invalid observations/);
  assert.throws(() => buildKeeperBoardFacts({ ...sources,
    guidance: source({ text: 'x'.repeat(20000) }) }, { now }), /exceeds the publication budget/);
  assert.throws(() => buildKeeperBoardFacts(sources, { now: now - 1 }), /future/);

  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-source-boards-'));
  const fetchBefore = global.fetch;
  const env = { read: process.env.SNFX_KNOWLEDGE_READ_TOKEN, publish: process.env.SNFX_FROST_INGEST_TOKEN };
  const calls = [], writes = [], errors = [];
  let rejectCoverage = false, missingObservations = false, revoked = false, revokeAfterWrite = false;
  let revokeInCatalog = false;
  const originalNow = Date.now;
  try {
    const packaged = packageKeeperNative(path.join(workspace, 'plugin')).output;
    fs.writeFileSync(path.join(workspace, 'FROST.md'), sources.guidance.value.text);
    process.env.SNFX_KNOWLEDGE_READ_TOKEN = 'r'.repeat(40);
    process.env.SNFX_FROST_INGEST_TOKEN = 'p'.repeat(40);
    global.fetch = async (target, options) => {
      const url = new URL(target);
      calls.push({ url, options });
      let payload;
      if (url.pathname.endsWith('/capabilities')) payload = sources.capabilities.value;
      else if (url.pathname.endsWith('/observations')) {
        assert.equal(url.searchParams.get('limit'), '12');
        if (missingObservations) return { ok: false, status: 503,
          text: async () => '{"error":"Fixture observation source unavailable"}' };
        payload = observations;
      } else if (url.pathname.endsWith('/infrastructure')) payload = {
        schema_version: 1, checkedAt: observed, ...sources.infrastructure.value,
      };
      else if (url.pathname.endsWith('/catalog')) payload = {
        version: 1, catalog: [], widgetPresentation: { type: 'widget.present', version: 1 },
        boards: { personas: ['keeper'] },
      };
      else if (url.pathname.endsWith('/boards')) {
        assert.equal(revoked, false, 'Board HTTP writes require current native tool authority');
        const board = JSON.parse(options.body).boards[0];
        writes.push(board);
        if (rejectCoverage && board.slug.endsWith('source-coverage')) {
          return { ok: false, status: 503, json: async () => ({}) };
        }
        payload = { accepted: 1, rejected: 0, results: [{ slug: board.slug, agent_key: 'keeper',
          visibility: 'private', action: 'updated' }] };
      } else throw new Error(`Unexpected fixture request ${url.pathname}`);
      return { ok: true, status: 200, text: async () => JSON.stringify(payload), json: async () => {
        if (revokeInCatalog && url.pathname.endsWith('/catalog')) revoked = true;
        if (revokeAfterWrite && url.pathname.endsWith('/boards')) revoked = true;
        return payload;
      } };
    };
    let pluginSource = fs.readFileSync(path.join(directory, 'index.mjs'), 'utf8');
    const sdkImport = "import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';";
    assert.equal(pluginSource.split(sdkImport).length, 2);
    assert.equal(pluginSource.split("'./board-tools.mjs'").length, 2);
    pluginSource = pluginSource.replace(sdkImport, 'const definePluginEntry = value => value;')
      .replace("'./board-tools.mjs'", JSON.stringify(pathToFileURL(path.join(packaged, 'board-tools.mjs')).href));
    const plugin = (await import(`data:text/javascript;base64,${Buffer.from(pluginSource).toString('base64')}`)).default;
    const registered = {};
    plugin.register({ pluginConfig: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
      logger: { error: message => errors.push(message) }, on() {},
      registerTool(definition, options) { registered[options.names[0]] = definition; } });
    const context = {
      agentId: 'main', sessionId: '123e4567-e89b-42d3-a456-426614174000',
      sessionKey: 'agent:main:source-fixture', workspaceDir: workspace,
      getRuntimeConfig: () => config,
      assertInvocationCurrent() { if (revoked) throw new Error('Revoked native invocation'); },
    };
    let sequence = 0;
    async function invoke(name, params, actor = context, hookOverrides = {}, signal, revokeBeforeExecute = false) {
      const toolCallId = `fixture-${++sequence}`;
      const hookContext = { agentId: actor.agentId, sessionKey: actor.sessionKey, sessionId: actor.sessionId,
        runId: '123e4567-e89b-42d3-a456-426614174001', ...hookOverrides };
      const tool = registered[name].create(actor);
      const prepared = await tool.prepareBeforeToolCallParams(params, { toolCallId, hookContext, signal });
      const finalized = tool.finalizeBeforeToolCallParams(prepared, prepared);
      if (revokeBeforeExecute) revoked = true;
      return JSON.parse((await tool.execute(toolCallId, finalized, signal)).content[0].text);
    }
    const [snapshot, concurrent] = await Promise.all([
      invoke('keeper_board_snapshot', {}), invoke('keeper_board_snapshot', {}),
    ]);
    assert.equal(snapshot.snapshot_id, concurrent.snapshot_id);
    assert.equal(calls.filter(call => call.url.pathname.endsWith('/observations')).length, 1);
    assert.equal(snapshot.records, 2);
    assert(Buffer.byteLength(JSON.stringify(snapshot)) < 6000);
    const reads = calls.length;
    assert.equal((await invoke('keeper_board_snapshot', {})).snapshot_id, snapshot.snapshot_id);
    assert.equal(calls.length, reads, 'Compaction reuses the same immutable facts, not fresh or paraphrased data');
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id,
      body_md: 'Invented replacement' }), /Invalid source-backed/);
    await assert.rejects(registered.keeper_board_publish.create(context).execute('unbound',
      { snapshot_id: snapshot.snapshot_id }), /unchanged native invocation binding/);
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id },
      { ...context, assertInvocationCurrent: undefined }), /current native OpenClaw invocation/);
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id },
      { ...context, sessionKey: 'agent:main:different' }), /another native session/);
    for (const change of [{ agentId: 'keeper' }, { sessionKey: 'agent:main:other' },
      { sessionId: '123e4567-e89b-42d3-a456-426614174002' }, { runId: undefined }, { runId: 'not-a-run' }]) {
      await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id }, context,
        change), /native.*invocation/);
    }
    revoked = true;
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id }), /Revoked/);
    revoked = false;
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id }, context,
      {}, undefined, true), /Revoked/);
    revoked = false;
    const controller = new AbortController();
    controller.abort(new Error('Fixture cancelled'));
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id }, context,
      {}, controller.signal), /Fixture cancelled/);
    assert.equal(writes.length, 0);
    const publishing = invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id,
      interpretation: 'Proposed next step: inspect unverified coverage.\n```\n# Not a factual heading' });
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id,
      interpretation: 'Proposed next step: inspect unverified coverage.\n```\n# Not a factual heading' }), /already in progress/);
    const published = await publishing;
    assert.equal(published.status, 'persisted');
    assert.equal(published.receipts.length, 1);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].slug, 'openclaw-keeper-presentation-source-coverage');
    assert.equal(writes[0].title, 'Data, Models & Governance');
    assert.match(writes[0].body_md, /AI interpretation \/ proposed next steps \(not verified source facts\)/);
    assert.match(writes[0].body_md, /````text/);
    const repeated = await invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id,
      interpretation: 'Proposed next step: inspect unverified coverage.\n```\n# Not a factual heading' });
    assert.equal(repeated.receipts.length, 1);
    assert.equal(writes.length, 1, 'Confirmed writes are not replayed after compaction');
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id,
      interpretation: 'Changed after publication' }), /interpretation changed/);
    const secondActor = { ...context, sessionKey: 'agent:main:second-fixture' };
    missingObservations = true;
    const partial = await invoke('keeper_board_snapshot', {}, secondActor);
    assert.equal(partial.source_sections.find(s => s.id === 'observations').state, 'error');
    assert.equal(partial.records, null);
    assert.match(errors.join('\n'), /observation source unavailable/);
    missingObservations = false;
    rejectCoverage = true;
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: partial.snapshot_id }, secondActor), /HTTP 503/);
    const interrupted = await invoke('keeper_board_snapshot', {}, secondActor);
    assert.equal(interrupted.confirmed_receipts.length, 0);
    const attempted = writes.length;
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: partial.snapshot_id }, secondActor), /uncertain/);
    assert.equal(writes.length, attempted, 'Uncertain writes cannot cause an automatic replay');
    rejectCoverage = false;
    const thirdActor = { ...context, sessionKey: 'agent:main:revoked-after-write' };
    const third = await invoke('keeper_board_snapshot', {}, thirdActor);
    revokeAfterWrite = true;
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: third.snapshot_id }, thirdActor), /Revoked/);
    assert.equal(writes.length, attempted + 1);
    revoked = false;
    revokeAfterWrite = false;
    const retained = await invoke('keeper_board_snapshot', {}, thirdActor);
    assert.equal(retained.confirmed_receipts.length, 1, 'Known receipts survive a post-write authority revocation');
    const fourthActor = { ...context, sessionKey: 'agent:main:revoked-in-catalog' };
    const fourth = await invoke('keeper_board_snapshot', {}, fourthActor);
    revokeInCatalog = true;
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: fourth.snapshot_id }, fourthActor), /Revoked/);
    assert.equal(writes.length, attempted + 1, 'Authority revoked during catalog read prevents the board POST');
    revokeInCatalog = false;
    revoked = false;
    fs.writeFileSync(path.join(workspace, 'FROST.md'), 'x'.repeat(64001));
    const tooLarge = await invoke('keeper_board_snapshot', {},
      { ...context, sessionKey: 'agent:main:bounded-guidance' });
    assert.equal(tooLarge.source_sections.find(s => s.id === 'guidance').state, 'error');
    fs.writeFileSync(path.join(workspace, 'FROST.md'), sources.guidance.value.text);
    revoked = true;
    await assert.rejects(invoke('keeper_board_snapshot', {}), /Revoked/);
    assert.equal(writes.length, attempted + 1);
    revoked = false;
    Date.now = () => originalNow() + 25 * 60 * 60 * 1000;
    await assert.rejects(invoke('keeper_board_publish', { snapshot_id: snapshot.snapshot_id },
      context), /expired/);
    const fresh = await invoke('keeper_board_snapshot', {});
    assert.notEqual(fresh.snapshot_id, snapshot.snapshot_id, 'Expired same-session snapshots cannot be returned as usable');
    console.log('Keeper source boards: exact facts, bounded review, honest gaps, native authority and no replay verified');
  } finally {
    global.fetch = fetchBefore;
    Date.now = originalNow;
    for (const [key, value] of [['SNFX_KNOWLEDGE_READ_TOKEN', env.read], ['SNFX_FROST_INGEST_TOKEN', env.publish]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
