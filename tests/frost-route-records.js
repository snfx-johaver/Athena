'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { createRouteRecordStore } = require('../lib/frost/routeRecordStore');
const { createRouteRecordRouter } = require('../lib/frost/routeRecordRouter');
const { createGoldenSummaryStore } = require('../lib/frost/goldenSummaryStore');
const { createHash } = require('node:crypto');
const { validateRouteRecord } = require('../lib/frost/routeRecord');
const samples = require('./fixtures/frost-route-records.json');

async function main() {
  const db = new PGlite();
  let server;
  let checks = 0;
  async function check(name, run) {
    await run();
    checks++;
    console.log(`  passed: ${name}`);
  }
  const ownerId = 'route-fixture-owner';
  const owner = { ownerId };
  const record = (turnId, overrides = {}) => ({ ...structuredClone(samples[0]),
    turnId, sessionId: 'session-one', ...overrides });
  try {
    await db.waitReady;
    const sql = fs.readFileSync(path.join(__dirname, '..', 'migrate', '013_frost_route_records.sql'), 'utf8');
    await check('real PostgreSQL migration is repeatable and has rejecting controls', async () => {
      await assert.rejects(db.exec('CREATE TABLE route_broken (id nonexistent_route_type)'));
      await db.exec(sql);
      await db.exec(sql);
      assert.equal((await db.query("SELECT to_regclass('frost_route_records')::text AS name")).rows[0].name,
        'frost_route_records');
      await assert.rejects(db.query(`INSERT INTO frost_route_records
        (owner_id,turn_id,session_id,started_at,record) VALUES ('owner','turn','session',NOW(),'[]')`));
    });
    const store = createRouteRecordStore({ pool: db });
    await check('samples match the shipped runtime copy and cannot become telemetry', async () => {
      assert.deepEqual(require('../lib/frost/routeRecordSamples.json'), samples);
      assert.equal(samples.length, 8);
      for (const sample of samples) {
        validateRouteRecord(sample);
        await assert.rejects(store.save(sample, owner), /Sample route records/);
      }
      assert.deepEqual(await store.list(owner), []);
    });
    await check('saved rows survive store recreation and isolate owner, turn and session', async () => {
      const first = record('turn-one');
      assert.deepEqual(await store.save(first, owner), first);
      const other = record('turn-one', { sessionId: 'other-owner-session', transcript: 'Other owner question' });
      await store.save(other, { ownerId: 'other-owner' });
      const reopened = createRouteRecordStore({ pool: db });
      assert.deepEqual(await reopened.get('turn-one', owner), first);
      assert.deepEqual(await reopened.get('turn-one', { ownerId: 'other-owner' }), other);
      assert.equal(await reopened.get('turn-one', { ownerId: "owner' OR '1'='1" }), null);
      assert.equal(await reopened.get('absent', owner), null);
      assert.deepEqual(await reopened.list({ ...owner, sessionId: 'other-owner-session' }), []);
      assert.deepEqual(await reopened.list({ ...owner, sessionId: "session-one' OR '1'='1" }), []);
    });
    await check('only bounded contract fields and no recognizable credentials reach SQL', async () => {
      let queries = 0;
      const untouched = createRouteRecordStore({ pool: { query() { queries++; throw Error('Must not query'); } } });
      for (const bad of [
        { ...record('bad'), payload: { secret: 'private' } },
        record('bad', { tools: [{ name: 'weather_read', ms: 1, ok: true, args: {} }] }),
        record('bad', { transcript: 'x'.repeat(4001) }),
        record('bad', { reason: 'one two three four five six' }),
        record('bad', { promptTokens: -1 }),
        record('bad', { transcript: 'password="private-fixture-value"' }),
        record('bad', { transcript: '{"token":"private-fixture-value"}' }),
        record('bad', { model: 'Bearer private-fixture-value' }),
        record('bad', { transcript: 'https://fixture:password@example.invalid' }),
        record('bad', { transcript: '-----BEGIN PRIVATE KEY-----' }),
        record('bad', { transcript: 'nul\0text' }),
      ]) await assert.rejects(untouched.save(bad, owner), TypeError);
      await assert.rejects(untouched.save(record('bad'), { ownerId: '' }), TypeError);
      await assert.rejects(untouched.save(record('bad'), {}), TypeError);
      assert.equal(queries, 0);
    });
    await check('live updates cannot regress stage or rebind session/start identity', async () => {
      const live = record('turn-live', { finishedAt: null, stage: 'thinking', totalMs: null });
      await store.save(live, owner);
      const before = (await db.query('SELECT received_at FROM frost_route_records WHERE owner_id=$1 AND turn_id=$2',
        [ownerId, live.turnId])).rows[0].received_at;
      const done = { ...live, stage: 'done', finishedAt: samples[0].finishedAt, totalMs: 840 };
      assert.deepEqual(await store.save(done, owner), done);
      await assert.rejects(store.save(live, owner), /lifecycle conflict/);
      await assert.rejects(store.save({ ...done, sessionId: 'different' }, owner), /identity/);
      await assert.rejects(store.save({ ...done, startedAt: '2026-12-14T08:00:00.000Z' }, owner), /identity/);
      assert.deepEqual(await store.get(live.turnId, owner), done);
      const after = (await db.query('SELECT received_at FROM frost_route_records WHERE owner_id=$1 AND turn_id=$2',
        [ownerId, live.turnId])).rows[0].received_at;
      assert.equal(String(after), String(before), 'updates must not extend retention');
    });
    await check('recent lists are deterministic, bounded and exactly session scoped', async () => {
      await store.save(record('turn-new', { sessionId: 'session-two', startedAt: '2026-12-14T09:10:00.000Z',
        finishedAt: '2026-12-14T09:10:00.840Z' }), owner);
      assert.equal((await store.list({ ...owner, limit: 1 }))[0].turnId, 'turn-new');
      assert.equal((await store.list({ ...owner, sessionId: 'session-two' })).length, 1);
      for (const limit of [0, -1, 101, 1.5, '2', null, NaN]) {
        await assert.rejects(store.list({ ...owner, limit }), TypeError);
      }
      await assert.rejects(store.list({ ...owner, sessionId: [] }), TypeError);
    });
    await check('seven-day expiry is based on receipt and physically purges all owners', async () => {
      await store.save(record('turn-expired'), owner);
      await db.query("UPDATE frost_route_records SET received_at=NOW()-INTERVAL '8 days' WHERE turn_id=$1",
        ['turn-expired']);
      assert.equal(await store.get('turn-expired', owner), null);
      assert.equal((await db.query("SELECT count(*)::int AS count FROM frost_route_records WHERE turn_id='turn-expired'"))
        .rows[0].count, 0);
      await store.save(record('expired-other'), { ownerId: 'expired-owner' });
      await db.query("UPDATE frost_route_records SET received_at=NOW()-INTERVAL '7 days' WHERE owner_id='expired-owner'");
      assert.equal(await store.prune(), 1);
      assert.equal((await store.list({ ownerId: 'expired-owner' })).length, 0);
    });
    const goldenBytes = fs.readFileSync(path.join(__dirname, 'golden', 'frost-chat.json'));
    const questions = JSON.parse(goldenBytes).questions;
    const build = { version: '5.121.4', sourceRevision: 'a'.repeat(40) };
    const goldenPool = { query: (sql, params) => params === undefined
      ? db.exec(sql).then(results => results[0]) : db.query(sql, params) };
    const goldenStore = createGoldenSummaryStore({ pool: goldenPool, goldenSetBytes: goldenBytes, readBuild: () => build });
    const lightFixture = { group: { entityId: 'light.office_joris', memberIds: Array.from({ length: 9 }, (_, i) => 'light.member_' + i) },
      hueEntityId: 'light.member_0', outsideLight: { entityId: 'light.hall', friendlyName: 'Hall',
        provenance: { source: 'live-registry', candidateCount: 1, registryDigest: 'f'.repeat(64) } } };
    const lightStates = (on, groupAttributes = {}) => Object.fromEntries([lightFixture.group.entityId,
      ...lightFixture.group.memberIds, lightFixture.outsideLight.entityId].map(id => [id,
      { state: on.includes(id) || on === 'all' ? 'on' : 'off',
        attributes: { friendly_name: id === 'light.hall' ? 'Hall' : id, ...(id === lightFixture.group.entityId ? groupAttributes : {}) } }]));
    const groupOn = [lightFixture.group.entityId, ...lightFixture.group.memberIds];
    const effectFor = scenario => ({
      'group-on': { before: lightStates([]), after: lightStates(groupOn) },
      'group-brightness': { before: lightStates(groupOn), after: lightStates(groupOn, { brightness: 102 }) },
      'group-warm': { before: lightStates(groupOn), after: lightStates(groupOn, { color_temp_kelvin: 2700 }) },
      'single-member': { before: lightStates([]), after: lightStates(['light.member_0', lightFixture.group.entityId]) },
      'outside-on': { before: lightStates([]), after: lightStates(['light.hall']) },
      noncontrol: { before: lightStates(groupOn), after: lightStates(groupOn) },
    })[scenario];
    const runStart = Date.now() - 120000;
    const receipt = { schemaVersion: 1, source: 'golden-runner', phase: 'integrated', deviceRestored: true,
      build, goldenSetSha256: createHash('sha256').update(goldenBytes).digest('hex'),
      runId: 'golden-fixture-run', sessionId: 'golden-session', startedAt: new Date(runStart).toISOString(),
      finishedAt: new Date(runStart + 60000).toISOString(), passed: 20, total: 20,
      recordCount: 20, unintendedDeviceChanges: 0, unintendedLightChanges: 0, fixture: lightFixture, turns: [] };
    await check('golden summaries recompute the shared assertions against all twenty saved real turns', async () => {
      for (const [index, question] of questions.entries()) {
        const category = question.expected.category;
        const finishedAt = new Date(runStart + index * 1000 + 100).toISOString();
        const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', hour: '2-digit',
          hourCycle: 'h23' }).format(new Date(finishedAt));
        const answer = category === 'energy' ? '7.5 kWh ' + question.id
          : category === 'weather' ? '18 C ' + question.id
          : category === 'time' ? hour + ':12 ' + question.id
          : category === 'current' ? 'PRIVATE_ANSWER ' + question.id + ' Fixture source ' + question.id
          : 'PRIVATE_ANSWER ' + question.id;
        const route = record('golden-turn-' + index, { sessionId: receipt.sessionId,
          transcript: question.question.replace('{outsideLight}', 'Hall'), category, startedAt: new Date(runStart + index * 1000).toISOString(),
          finishedAt, totalMs: 100, model: question.expected.noModel ? null : 'local-4b',
          grounded: ['current', 'weather'].includes(category), deviceChanges: category === 'device' ? 1 : 0,
          tools: question.expected.tools.map(name => ({ name, ms: 10, ok: true })) });
        await store.save(route, owner);
        receipt.turns.push({ questionId: question.id, turnId: route.turnId, source: 'telemetry', record: route,
          passed: true, answer, grounding: category === 'current'
            ? [{ title: 'Fixture source ' + question.id, url: 'https://example.invalid/PRIVATE_GROUNDING',
              content: 'PRIVATE_GROUNDING measured source ' + question.id }]
            : category === 'weather' ? [{ kind: 'weather', current: { temperatureC: 18 },
              days: [{ date: '2026-12-14', highC: 18, lowC: 10 }], stale: false }] : [],
          deviceVerified: category === 'device',
          actuationObservation: question.expected.deviceScenario === 'noncontrol'
            ? { source: 'home-assistant-service-events', scope: 'all-domains', complete: true, turnId: route.turnId, events: [] } : null,
          effect: question.expected.deviceScenario ? effectFor(question.expected.deviceScenario) : null });
      }
      const summary = await goldenStore.publish(receipt, owner);
      assert.equal(summary.passed, 20);
      assert.equal(summary.total, 20);
      assert.equal(summary.recordCount, 20);
      assert.deepEqual(summary.build, build);
      assert.deepEqual(await createGoldenSummaryStore({ pool: goldenPool, goldenSetBytes: goldenBytes,
        readBuild: () => build }).latest(owner), summary);
      assert.equal(await goldenStore.latest({ ownerId: 'other-owner' }), null);
      const saved = (await db.query("SELECT value FROM instance_settings WHERE scope='frost-golden'")).rows;
      assert.equal(saved.length, 1);
      assert.doesNotMatch(JSON.stringify(saved), /PRIVATE_ANSWER|PRIVATE_GROUNDING|transcript|assertions|tools/);
    });
    await check('golden summary rejects fabricated verdicts, missing rows, samples and build/set mismatches', async () => {
      for (const change of [
        value => { value.passed = 19; },
        value => { value.turns[1].answer = 'Joe Biden'; },
        value => { value.turns[0].record.transcript = 'Different question'; },
        value => { value.turns[17].record.transcript = 'Turn on Elsewhere'; },
        value => { value.fixture.outsideLight.entityId = value.fixture.group.memberIds[1]; },
        value => { value.fixture.group.entityId = 'light.other'; },
        value => { value.fixture.hueEntityId = null; },
        value => { value.fixture.outsideLight = null; },
        value => { delete value.turns[9].actuationObservation; },
        value => { value.turns[9].actuationObservation.events = [{ domain: 'switch', service: 'turn_on' }]; },
        value => { value.turns[9].actuationObservation.scope = 'light'; },
        value => { delete value.fixture; },
        value => { value.turns[9].effect.after = value.turns[9].effect.before; value.turns[7].effect.after = value.turns[7].effect.before; },
        value => { value.turns[0].record.grounded = !value.turns[0].record.grounded; },
        value => { value.turns[0].source = 'browser-events'; },
        value => { value.turns[0].turnId = 'absent-turn'; value.turns[0].record.turnId = 'absent-turn'; },
        value => { value.turns[0].turnId = 'sample-weather'; value.turns[0].record.turnId = 'sample-weather'; },
        value => { value.turns.reverse(); },
        value => { value.turns.pop(); },
        value => { value.goldenSetSha256 = 'f'.repeat(64); },
        value => { value.build.sourceRevision = 'b'.repeat(40); },
        value => { value.deviceRestored = false; },
        value => { value.phase = 'baseline'; },
      ]) {
        const invalid = structuredClone(receipt);
        change(invalid);
        await assert.rejects(goldenStore.publish(invalid, owner), TypeError);
      }
      await assert.rejects(goldenStore.publish(receipt, { ownerId: 'other-owner' }), /saved owner telemetry/);
      const unsigned = createGoldenSummaryStore({ pool: goldenPool, goldenSetBytes: goldenBytes,
        readBuild: () => ({ version: build.version, sourceRevision: null }) });
      await assert.rejects(unsigned.publish(receipt, owner), { code: 'GOLDEN_UNAVAILABLE' });
    });
    await check('only packaged compatible builds preserve actual measured identity across release metadata changes', async () => {
      const releaseBuild = { version: '5.121.5', sourceRevision: 'b'.repeat(40),
        compatibleSourceBuilds: [build] };
      const releaseStore = createGoldenSummaryStore({ pool: goldenPool, goldenSetBytes: goldenBytes,
        readBuild: () => releaseBuild });
      assert.deepEqual((await releaseStore.latest(owner)).build, build);
      const measured = structuredClone(receipt);
      measured.build.imageId = 'sha256:' + 'd'.repeat(64);
      const summary = await releaseStore.publish(measured, owner);
      assert.deepEqual(summary.build, measured.build);
      assert.notEqual(summary.build.sourceRevision, releaseBuild.sourceRevision);
      assert.deepEqual((await releaseStore.latest(owner)).build, measured.build);
      const noAliases = createGoldenSummaryStore({ pool: goldenPool, goldenSetBytes: goldenBytes,
        readBuild: () => ({ version: releaseBuild.version, sourceRevision: releaseBuild.sourceRevision }) });
      assert.equal(await noAliases.latest(owner), null);
      await assert.rejects(noAliases.publish(receipt, owner), /measured build mismatch/);
      const injected = structuredClone(receipt);
      injected.build.sourceRevision = 'c'.repeat(40);
      injected.compatibleSourceBuilds = [injected.build];
      await assert.rejects(releaseStore.publish(injected, owner), /caller build aliases/);
      delete injected.compatibleSourceBuilds;
      await assert.rejects(releaseStore.publish(injected, owner), /measured build mismatch/);
      injected.build.compatibleSourceBuilds = [build];
      await assert.rejects(releaseStore.publish(injected, owner), /measured build mismatch/);
      const topLevelAlias = { ...receipt, compatibleSourceBuilds: [build] };
      await assert.rejects(goldenStore.publish(topLevelAlias, owner), /caller build aliases/);
      const aliasOnExactBuild = structuredClone(receipt);
      aliasOnExactBuild.build.compatibleSourceBuilds = [build];
      await assert.rejects(goldenStore.publish(aliasOnExactBuild, owner), /measured build mismatch/);
      for (const aliases of [null, {}, [null], [{ version: build.version, sourceRevision: 'wrong' }],
        [{ ...build, unproven: true }], [{ ...build, version: [build.version] }]]) {
        const malformed = createGoldenSummaryStore({ pool: goldenPool, goldenSetBytes: goldenBytes,
          readBuild: () => ({ ...build, compatibleSourceBuilds: aliases }) });
        await assert.rejects(malformed.publish(receipt, owner), { code: 'GOLDEN_UNAVAILABLE' });
        await assert.rejects(malformed.latest(owner), { code: 'GOLDEN_UNAVAILABLE' });
      }
    });
    await check('green delivery cannot inflate golden score and payloads never enter the stored summary', async () => {
      const failed = structuredClone(receipt);
      failed.runId = 'golden-failed-run';
      for (const turn of failed.turns) {
        if (turn.record.category === 'current') {
          turn.answer = 'Joe Biden provided context weather kWh';
          turn.passed = false;
        }
      }
      failed.passed = failed.turns.filter(turn => turn.passed).length;
      assert(failed.passed < 18);
      const before = (await db.query("SELECT updated_at FROM instance_settings WHERE scope='frost-golden'")).rows[0].updated_at;
      const summary = await goldenStore.publish(failed, owner);
      assert.equal(summary.passed, failed.passed);
      assert.equal(summary.unintendedDeviceChanges, 0);
      assert.doesNotMatch(JSON.stringify(summary), /Joe Biden|answer|grounding|turns/);
      assert.equal(String((await db.query("SELECT updated_at FROM instance_settings WHERE scope='frost-golden'"))
        .rows[0].updated_at), String(before), 'replaying the measured run cannot extend retention');
      const stale = structuredClone(receipt);
      stale.finishedAt = new Date(runStart + 59000).toISOString();
      await assert.rejects(goldenStore.publish(stale, owner), /older run/);
      const changedSet = createGoldenSummaryStore({ pool: goldenPool, goldenSetBytes: Buffer.from(goldenBytes + '\n'),
        readBuild: () => build });
      assert.equal(await changedSet.latest(owner), null);
      const changedBuild = createGoldenSummaryStore({ pool: goldenPool, goldenSetBytes: goldenBytes,
        readBuild: () => ({ ...build, sourceRevision: 'b'.repeat(40) }) });
      assert.equal(await changedBuild.latest(owner), null);
    });
    const errors = [];
    const app = express();
    app.use((req, _res, next) => {
      req.session = req.headers['x-fixture-owner'] ? { username: req.headers['x-fixture-owner'] } : {};
      next();
    });
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/frost/routes', (req, res, next) => {
      if (req.method === 'POST' && req.headers['x-fixture-csrf'] !== 'approved') {
        return res.status(403).json({ error: 'CSRF required' });
      }
      next();
    }, createRouteRecordRouter({ store, goldenStore, onError: detail => errors.push(detail) }));
    app.use('/unavailable', createRouteRecordRouter({ store: {
      async list() { throw Error('PRIVATE_DATABASE_DETAIL'); },
      async get() { throw Error('PRIVATE_DATABASE_DETAIL'); },
    }, onError: detail => errors.push(detail) }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    async function read(url, identity = ownerId) {
      const response = await fetch(base + url, { headers: identity ? { 'x-fixture-owner': identity } : {} });
      return { status: response.status, headers: response.headers, body: await response.json() };
    }
    await check('authenticated API exposes no cross-owner rows or owner override', async () => {
      for (const suffix of ['', '/turn-one', '?sample=true', '/sample-general?sample=true']) {
        assert.equal((await read('/api/frost/routes' + suffix, '')).status, 401);
      }
      const listed = await read('/api/frost/routes?sessionId=session-two&limit=1');
      assert.equal(listed.status, 200);
      assert.equal(listed.body.source, 'telemetry');
      assert.deepEqual(listed.body.records.map(row => row.turnId), ['turn-new']);
      assert.match(listed.headers.get('cache-control'), /no-store/);
      assert.match(listed.headers.get('vary'), /Cookie/);
      assert.equal((await read('/api/frost/routes/turn-one', 'unknown-owner')).status, 404);
      assert.equal((await read('/api/frost/routes/turn-one?sessionId=session-two')).status, 404);
      assert.equal((await read('/api/frost/routes/turn-one')).body.record.transcript, samples[0].transcript);
      assert.deepEqual((await read('/api/frost/routes', 'unknown-owner')).body,
        { source: 'telemetry', records: [] });
      for (const query of ['ownerId=other-owner', 'limit=0', 'limit=101', 'limit=1.5', 'limit=1&limit=2',
        'sessionId=a&sessionId=b', 'sample=1', 'sample=true&sample=false', 'sessionId=']) {
        assert.equal((await read('/api/frost/routes?' + query)).status, 400, query);
      }
    });
    await check('sample mode is explicit, marked and independent of real telemetry availability', async () => {
      const result = await read('/api/frost/routes?sample=true');
      assert.equal(result.body.source, 'sample');
      assert.equal(result.body.records.length, 8);
      assert.equal(result.body.records[0].turnId, 'sample-explicit-background');
      assert.equal((await read('/api/frost/routes/sample-live?sample=true')).body.record.finishedAt, null);
      assert.equal((await read('/api/frost/routes/sample-live')).status, 404);
      assert.deepEqual((await read('/api/frost/routes?sample=true&sessionId=unknown')).body,
        { source: 'sample', records: [] });
      assert.equal((await read('/unavailable?sample=true')).body.records.length, 8);
      for (const url of ['/unavailable', '/unavailable/missing', '/unavailable?sample=false']) {
        const failure = await read(url);
        assert.equal(failure.status, 503);
        assert.deepEqual(failure.body, { error: 'Route records unavailable' });
      }
      assert.deepEqual(errors, Array(3).fill({ code: 'route_record_read_failed' }));
      assert((await store.list(owner)).every(row => !row.turnId.startsWith('sample-')));
    });
    await check('golden API survives reload, requires authentication/CSRF and never exposes private receipt payloads', async () => {
      assert.equal((await read('/api/frost/routes/golden', '')).status, 401);
      assert.equal((await read('/api/frost/routes/golden?sample=true')).status, 400);
      assert.equal((await read('/api/frost/routes/golden', 'other-owner')).body.summary, null);
      assert.equal((await read('/api/frost/routes/golden')).body.summary.passed, 16);
      const url = base + '/api/frost/routes/golden';
      assert.equal((await fetch(url, { method: 'POST', headers: { 'x-fixture-owner': ownerId } })).status, 403);
      const posted = await fetch(url, { method: 'POST', headers: { 'x-fixture-owner': ownerId,
        'x-fixture-csrf': 'approved', 'content-type': 'application/json' }, body: JSON.stringify(receipt) });
      assert.equal(posted.status, 200);
      const payload = await posted.json();
      assert.equal(payload.source, 'telemetry');
      assert.equal(payload.summary.passed, 20);
      assert.doesNotMatch(JSON.stringify(payload), /PRIVATE_ANSWER|PRIVATE_GROUNDING|transcript|turns/);
      assert.deepEqual((await read('/api/frost/routes/golden')).body, payload);
      await db.query("UPDATE instance_settings SET updated_at=NOW()-INTERVAL '8 days' WHERE scope='frost-golden'");
      assert.equal((await read('/api/frost/routes/golden')).body.summary, null);
      assert.equal((await db.query("SELECT count(*)::int AS count FROM instance_settings WHERE scope='frost-golden'"))
        .rows[0].count, 0);
    });
    await check('production wiring uses requireAuth, startup migration and periodic retention', () => {
      const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
      assert.match(source, /app\.use\('\/api\/frost\/routes', requireAuth, verifyCsrfUnsafe, createRouteRecordRouter/);
      assert.match(source, /await dal\.getPool\(\)\.query\(fs\.readFileSync\(path\.join\(__dirname, 'migrate', '013_frost_route_records\.sql'\)/);
      assert.match(source, /await frostRouteRecordStore\.prune\(\)/);
      assert.match(source, /setInterval\(\(\) => \{\s*Promise\.all\(\[frostRouteRecordStore\.prune\(\), frostGoldenSummaryStore\.prune\(\)\]\)\.catch/);
    });
    console.log(`Frost route records: ${checks} focused checks passed`);
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
