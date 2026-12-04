'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createCouncilBoardEvidenceRouter } = require('../lib/councilBoardEvidence');
const { normaliseExecutiveMetadata } = require('../lib/frostExecutiveMetadata');
const { PRIVATE_KEEPER_OWNER } = require('../lib/keeperScope');
const { createEnvoyQueueEvidence } = require('../lib/envoyQueueEvidence');

async function main() {
  const now = Date.parse('2026-11-11T20:00:00Z');
  let boardOverrides = {}, fail = false, stale = false, observed = now, queries = 0, architectureReads = 0;
  let homeConnected = true, draftRows = [], inventoryCount = 4, homeOptions;
  const logs = [];
  const app = express();
  app.use(express.json());
  let binding = null, queueRows = [], queueEnabled = true, queueReads = 0, duringRead = () => {};
  const queue = createEnvoyQueueEvidence({
    now: () => now, enabled: () => queueEnabled,
    repository: { async get() { return binding; }, async set(_scope, _key, value, actor) {
      assert.equal(actor, 'fixture-owner');
      binding = value;
      return value;
    } },
    store: { async listPrivateDraftEvidence(owner, options) {
      queueReads++;
      assert.equal(owner, 'fixture-owner');
      assert.deepEqual(options, { details: true });
      duringRead();
      return queueRows;
    } },
  });
  const dependencies = {
    now: () => now, keeperEnabled: true,
    requireAuth(req, res, next) {
      if (req.headers.authorization !== 'fixture-owner') return res.status(401).json({ error: 'Auth required' });
      req.session = { username: 'fixture-owner' };
      next();
    },
    store: { async getBoard(slug) {
      if (slug.endsWith('events-appearances')) return null;
      return { slug, agent_key: slug.split('-')[1], visibility: 'private',
        metadata: { action_runtime: 'openclaw' }, ...boardOverrides };
    } },
    architecture: { async getSnapshot(force) {
      architectureReads++;
      assert.equal(force, false);
      if (fail) throw new Error('fixture-storage-error');
      return { discovery: { sources: [
        { id: 'unifi-network', state: 'complete', complete: true, count: inventoryCount, stale,
          observedAt: observed, checkedAt: now, reason: 'validated-native-device-receipt' },
        { id: 'portainer', state: 'error', complete: false, count: null,
          observedAt: null, checkedAt: now, reason: 'source-read-or-receipt-invalid' },
        { id: 'home-assistant-health', state: 'complete', complete: true, count: 1,
          observedAt: now, checkedAt: now, reason: 'validated-read-only-health-response' },
        { id: 'unlisted-private-source', state: 'complete', count: 999, observedAt: now, reason: 'private' },
      ] } };
    } },
    keeper: {
      async status() { queries++; if (fail) throw new Error('fixture-storage-error'); return { ready: true, schema_version: 2 }; },
      async listObservations(owner, options) {
        queries++;
        assert.equal(owner, PRIVATE_KEEPER_OWNER);
        assert.deepEqual(options, { limit: 100 });
        return [{ source_system: 'fixture-native-inventory', value: 'PRIVATE BODY MUST NOT LEAK' }];
      },
    },
    readHome: async options => {
      homeOptions = options;
      if (fail) throw new Error('fixture-home-error');
      return { connected: homeConnected, checkedAt: new Date(observed).toISOString(),
        summary: 'Actual configured room reading.', measurements: [{
          id: 'configured-room-temperature', label: 'Configured room temperature',
          value: 0, unit: '°C', observed_at: new Date(observed).toISOString(),
          source_updated_at: new Date(observed - 1000).toISOString(),
        }] };
    },
    actionStore: { async listPrivateDraftEvidence(owner) {
      assert.equal(owner, 'fixture-owner');
      if (fail) throw new Error('fixture-draft-error');
      return draftRows;
    } },
    logger: { error(...args) { logs.push(args); } },
  };
  app.use('/api/boards', createCouncilBoardEvidenceRouter(dependencies));
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const mount = serverSource.match(/app\.use\('\/api\/admin\/frost\/draft-queue-reader'[^]*?envoyQueueEvidence\.admin\);/);
  assert(mount, 'Exercise the actual shipped Admin reader mount and its guards');
  new Function('app', 'requireAuth', 'moduleAdministrator', 'verifyCsrfUnsafe', 'envoyQueueEvidence', mount[0])(
    app, dependencies.requireAuth,
    (req, res, next) => req.headers['x-test-admin'] === 'true' ? next() : res.sendStatus(403),
    (req, res, next) => req.method !== 'PUT' || req.headers['x-csrf-token'] === 'fixture-csrf' ? next() : res.sendStatus(403),
    queue);
  app.use('/disabled', createCouncilBoardEvidenceRouter({ ...dependencies, keeperEnabled: false }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/boards/`;
  async function get(persona, id, authenticated = true) {
    const response = await fetch(`${base}openclaw-${persona}-presentation-${id}/evidence`, {
      headers: authenticated ? { authorization: 'fixture-owner' } : {},
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }
  function executive(result) {
    const normalized = normaliseExecutiveMetadata({ schema_version: 1,
      source_sections: result.body.sections, kpis: result.body.kpis });
    assert.equal(normalized.error, undefined);
  }
  try {
    const queueUrl = `http://127.0.0.1:${server.address().port}/api/admin/frost/draft-queue-reader`;
    const configure = (body, csrf = 'fixture-csrf', auth = 'fixture-owner', admin = 'true') => fetch(queueUrl, {
      method: 'PUT', headers: { authorization: auth, 'x-csrf-token': csrf, 'x-test-admin': admin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    await assert.rejects(queue.read(), /Enable the private draft reader/);
    assert.equal(queueReads, 0);
    assert.equal((await configure({ enabled: true }, 'fixture-csrf', '')).status, 401);
    assert.equal((await configure({ enabled: true }, 'fixture-csrf', 'fixture-owner', '')).status, 403);
    assert.equal((await configure({ enabled: true }, '')).status, 403);
    assert.equal((await configure({ enabled: true, owner: 'different-owner' })).status, 400);
    assert.equal((await configure({ enabled: true })).status, 200);
    const savedBinding = { ...binding };
    const emptyQueue = await queue.read();
    assert.deepEqual(emptyQueue.drafts, []);
    assert.equal(emptyQueue.kpis[0].value, '0', 'A successful scoped read can prove an empty subset');
    assert.equal(emptyQueue.coverage.completeQueue, false);
    const readerStatus = await fetch(queueUrl, { headers: { authorization: 'fixture-owner', 'x-test-admin': 'true' } });
    assert.match(readerStatus.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await readerStatus.json(), { configured: true, enabled: true, boundToMe: true });
    queueRows = Array.from({ length: 101 }, (_, index) => ({ id: `draft-${index}`, status: 'draft' }));
    const boundedQueue = await queue.read();
    assert.equal(boundedQueue.drafts.length, 100);
    assert.equal(boundedQueue.coverage.truncated, true);
    assert.equal(boundedQueue.kpis[0].value, '100+');
    duringRead = () => { binding = { ...binding, enabled: false }; };
    await assert.rejects(queue.read(), /authorization changed/);
    binding = savedBinding;
    duringRead = () => { binding = { ...binding, owner: 'different-owner' }; };
    await assert.rejects(queue.read(), /authorization changed/);
    assert.equal((await configure({ enabled: false })).status, 409);
    binding = savedBinding;
    duringRead = () => { throw new Error('Actual scheduler read failure'); };
    await assert.rejects(queue.read(), /Actual scheduler read failure/);
    duringRead = () => {};
    assert.equal((await configure({ enabled: false })).status, 200);
    await assert.rejects(queue.read(), /Enable the private draft reader/);
    binding = savedBinding;
    queueEnabled = false;
    await assert.rejects(queue.read(), /Enable the private draft reader/);
    assert.equal((await get('grid', 'infrastructure-pulse', false)).status, 401);
    assert.equal(architectureReads, 0);
    const grid = await get('grid', 'infrastructure-pulse');
    assert.equal(grid.status, 200);
    assert.match(grid.headers.get('cache-control'), /private.*no-store/);
    assert.match(grid.headers.get('vary'), /Cookie/);
    assert.equal(grid.body.checkedAt, new Date(now).toISOString());
    assert.equal(grid.body.kpis.length, 1);
    assert.equal(grid.body.kpis[0].value, '4');
    assert.equal(grid.body.sections.find(source => source.id === 'portainer').state, 'error');
    assert(!JSON.stringify(grid.body).includes('unlisted-private-source'));
    executive(grid);
    stale = true;
    const retained = await get('grid', 'graphs-insights');
    assert.equal(retained.body.sections[0].state, 'stale');
    assert.equal(retained.body.kpis[0].status, 'watch');
    stale = false;
    observed = now - 120000;
    assert.equal((await get('grid', 'graphs-insights')).body.sections[0].state, 'stale');
    observed = now;
    inventoryCount = 0;
    assert.equal((await get('grid', 'graphs-insights')).body.kpis[0].value, '0');
    const hearth = await get('hearth', 'household-pulse');
    assert.equal(hearth.status, 404, 'Home is a site section, not a canonical board evidence product');
    assert.equal((await get('hearth', 'communication')).status, 404);
    const communication = await get('nexus', 'communication');
    assert.equal(communication.status, 200);
    assert.match(communication.body.sections[0].detail, /NEXUS channels.inspect/);
    assert.deepEqual(communication.body.kpis, []);
    executive(communication);
    const pulse = await get('pulse', 'wellbeing-trends');
    assert.deepEqual(homeOptions, { environmentOnly: true });
    assert.equal(pulse.body.kpis[0].value, '0');
    executive(pulse);
    observed = now - 120000;
    assert.equal((await get('pulse', 'wellbeing-trends')).body.sections[0].state, 'stale');
    assert.equal((await get('pulse', 'wellbeing-trends')).body.kpis[0].measured_at, new Date(observed).toISOString());
    observed = now;
    homeConnected = false;
    assert.deepEqual((await get('pulse', 'wellbeing-trends')).body.kpis, []);
    homeConnected = true;
    const envoy = await get('envoy', 'draft-queue');
    assert.equal(envoy.body.kpis[0].value, '0');
    assert.equal(envoy.body.sections[0].state, 'available');
    executive(envoy);
    draftRows = [{ id: 'fixture-id', content: 'PRIVATE POST MUST NOT LEAK' }];
    const oneDraft = await get('envoy', 'draft-queue');
    assert.equal(oneDraft.body.kpis[0].value, '1');
    assert(!JSON.stringify(oneDraft.body).includes('PRIVATE POST'));
    const before = architectureReads;
    const nexus = await get('nexus', 'daily-brief');
    assert.equal(nexus.body.sections[0].state, 'unavailable');
    assert.deepEqual(nexus.body.kpis, []);
    assert.equal(architectureReads, before);
    assert.equal(queries, 0);
    const disabled = await fetch(`http://127.0.0.1:${server.address().port}/disabled/openclaw-keeper-presentation-database-health/evidence`,
      { headers: { authorization: 'fixture-owner' } });
    assert.equal(disabled.status, 200);
    assert.equal((await disabled.json()).sections[0].state, 'disabled');
    assert.equal(queries, 0);
    const keeper = await get('keeper', 'source-coverage');
    assert.equal(queries, 2);
    assert.equal(keeper.body.kpis[1].value, '1');
    assert.match(keeper.body.sections[1].detail, /fixture-native-inventory/);
    assert(!JSON.stringify(keeper.body).includes('PRIVATE BODY'));
    assert.match(keeper.body.sections[1].detail, /not current connector availability/);
    executive(keeper);
    const database = await get('keeper', 'database-health');
    assert.equal(queries, 3);
    assert.equal(database.body.kpis.length, 1);
    executive(database);
    for (const overrides of [{ agent_key: 'hub' }, { visibility: 'public' }, { metadata: { action_runtime: 'scout' } }]) {
      boardOverrides = overrides;
      assert.equal((await get('grid', 'infrastructure-pulse')).status, 409);
    }
    boardOverrides = {};
    for (const [persona, id] of [['hub', 'team-pulse'], ['curator', 'media-pulse'], ['grid', 'made-up'], ['envoy', 'events-appearances']]) {
      assert.equal((await get(persona, id)).status, 404);
    }
    fail = true;
    assert.equal((await get('grid', 'infrastructure-pulse')).status, 503);
    assert.equal((await get('keeper', 'database-health')).status, 503);
    assert.equal((await get('pulse', 'wellbeing-trends')).status, 503);
    assert.equal((await get('envoy', 'draft-queue')).status, 503);
    assert.equal(logs.length, 4);
    console.log('Council evidence: authenticated bounded reads, role/runtime guards, exact executive shape, stale/error controls and no cross-domain substitution passed');
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
