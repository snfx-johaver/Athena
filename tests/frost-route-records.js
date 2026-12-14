'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { createRouteRecordStore } = require('../lib/frost/routeRecordStore');
const { createRouteRecordRouter } = require('../lib/frost/routeRecordRouter');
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
    const errors = [];
    const app = express();
    app.use((req, _res, next) => {
      req.session = req.headers['x-fixture-owner'] ? { username: req.headers['x-fixture-owner'] } : {};
      next();
    });
    app.use('/api/frost/routes', createRouteRecordRouter({ store, onError: detail => errors.push(detail) }));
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
    await check('production wiring uses requireAuth, startup migration and periodic retention', () => {
      const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
      assert.match(source, /app\.use\('\/api\/frost\/routes', requireAuth, createRouteRecordRouter/);
      assert.match(source, /await dal\.getPool\(\)\.query\(fs\.readFileSync\(path\.join\(__dirname, 'migrate', '013_frost_route_records\.sql'\)/);
      assert.match(source, /await frostRouteRecordStore\.prune\(\)/);
      assert.match(source, /setInterval\(\(\) => \{\s*frostRouteRecordStore\.prune\(\)\.catch/);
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
