'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { requireAuth } = require('../lib/sessionGuard');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { applyKeeperMigration } = require('../migrate/keeperMigration');
const { createKeeperRouter } = require('../lib/keeperRouter');
const { observationProjection, stateProjection } = require('../lib/keeperKnowledge');

// PGlite has one connection. Queue leases; repository still executes real SQL and transactions.
function pgPool(db) {
  let tail = Promise.resolve();
  const query = (sql, params) => params === undefined
    ? db.exec(sql).then(results => results.at(-1))
    : db.query(sql, params);
  return {
    query,
    async connect() {
      const previous = tail;
      let release;
      tail = new Promise(resolve => { release = resolve; });
      await previous;
      return { query, release };
    },
  };
}

let checks = 0;
async function check(name, fn) {
  await fn();
  checks++;
  console.log(`  ok ${name}`);
}

async function main() {
  const db = new PGlite();
  await db.waitReady;
  const pool = pgPool(db);
  const repository = createKeeperRepository(pool);
  let key = 0;
  const operation = () => `fixture-${++key}`;
  const owner = 'keeper-test-owner';
  const other = 'keeper-test-other';
  const entityInput = (name, sourceKey) => ({
    idempotency_key: operation(), kind: 'service', name,
    identities: [{ namespace: 'fixture', key: sourceKey }],
    observed_at: new Date().toISOString(),
  });
  const now = Date.now();
  const iso = offset => new Date(now + offset).toISOString();
  const source = { system: 'fixture', key: 'explicit-observation' };
  let entity, target, fact, state, server;
  try {
    await check('missing schema is explicitly unavailable, not an empty successful store', async () => {
      assert.deepEqual(await repository.status(), { ready: false, schema_version: null });
      await assert.rejects(repository.listEntities(owner), /does not exist/);
      await assert.rejects(db.exec('CREATE TABLE broken (id nonexistent_keeper_type)'));
    });
    await check('dedicated migration runs twice in disposable PostgreSQL', async () => {
      await applyKeeperMigration(pool);
      await applyKeeperMigration(pool);
      assert.deepEqual(await repository.status(), { ready: true, schema_version: 2 });
      const tables = await db.query("SELECT tablename FROM pg_tables WHERE schemaname='keeper'");
      assert.equal(tables.rows.length, 15);
      assert(tables.rows.some(row => row.tablename === 'graph_sync_state'));
      assert(tables.rows.some(row => row.tablename === 'content_work'));
      assert(tables.rows.some(row => row.tablename === 'content_candidates'));
      assert(tables.rows.some(row => row.tablename === 'memory_review_candidates'));
      assert(tables.rows.some(row => row.tablename === 'turn_proposals'));
    });
    await check('explicit identities resolve one entity without fuzzy name merges', async () => {
      const input = entityInput('Test service', 'service-1');
      entity = await repository.resolveEntity(owner, input);
      assert.equal((await repository.resolveEntity(owner, input)).id, entity.id);
      const alias = await repository.resolveEntity(owner, {
        ...entityInput('Renamed label is not an identity', 'service-alias'),
        entity_id: entity.id,
      });
      assert.equal(alias.id, entity.id);
      assert.equal(alias.name, 'Test service');
      assert.equal((await repository.resolveEntity(owner, entityInput('Another label', 'service-alias'))).id, entity.id);
      target = await repository.resolveEntity(owner, entityInput('Same display name', 'target'));
      assert.notEqual(target.id, entity.id);
      const collision = entityInput('Collision', 'service-1');
      collision.identities.push({ namespace: 'fixture', key: 'target' });
      await assert.rejects(repository.resolveEntity(owner, collision), /different entities/);
      const incompatible = { ...entityInput('Bad kind', 'service-1'), kind: 'person' };
      await assert.rejects(repository.resolveEntity(owner, incompatible), /kind conflicts/);
      const listed = await repository.listEntities(owner);
      assert.equal(listed.length, 2);
      assert.equal(listed.find(row => row.id === entity.id).identities.length, 2);
    });
    await check('shared ontology explicitly types concepts and directed relationship endpoints', async () => {
      const ontology = await repository.ontology();
      assert.equal(ontology.inference, false);
      assert(ontology.concepts.some(item => item.key === 'service' && item.description));
      assert(ontology.relationship_types.some(item => item.key === 'member_of'
        && item.domain_concepts.includes('person') && item.range_concepts.includes('organization')));
      await assert.rejects(repository.resolveEntity(owner, { ...entityInput('Unknown', 'unknown'), kind: 'imagined_type' }), /Unknown ontology concept/);
      for (const predicate of ['unknown_relation', 'member_of']) {
        await assert.rejects(repository.writeObservation(owner, {
          idempotency_key: operation(), expected_revision: 0, entity_id: entity.id,
          kind: 'relationship', target_id: target.id, predicate, value: null, source,
          observed_at: iso(-1000), valid_from: iso(-1000),
        }), /relationship type or incompatible/);
      }
    });

    const observation = overrides => ({
      idempotency_key: operation(), expected_revision: 0, entity_id: entity.id,
      predicate: 'configured_region', kind: 'fact', value: { region: 'north' },
      source, observed_at: iso(-10000), valid_from: iso(-10000), ...overrides,
    });
    await check('exact entity fact read enforces identity, uniqueness, validity and visibility', async () => {
      const owner = 'keeper-exact-owner';
      const entity = await repository.resolveEntity(owner, entityInput('Maple Office', 'exact-service'));
      const exact = createKeeperExtensions(pool);
      const input = observation({ entity_id: entity.id, predicate: 'exact_office_colour', value: 'blue' });
      const first = await repository.writeObservation(owner, input);
      assert.equal((await exact.exactEntityFact(owner, 'maple office'))[0].value, 'blue');
      assert.deepEqual(await exact.exactEntityFact(other, 'maple office'), []);
      assert.deepEqual(await exact.exactEntityFact(owner, 'exact_office_colour'), [], 'a predicate is not an entity name');
      assert.deepEqual(await exact.exactEntityFact(owner, 'other office'), []);
      const duplicateEntity = await repository.resolveEntity(owner, entityInput('Maple Office', 'second-office'));
      assert.deepEqual(await exact.exactEntityFact(owner, 'maple office'), [], 'ambiguous entity names cannot be selected');
      await db.query('DELETE FROM keeper.identities WHERE owner=$1 AND entity_id=$2', [owner, duplicateEntity.id]);
      await db.query('DELETE FROM keeper.entities WHERE owner=$1 AND id=$2', [owner, duplicateEntity.id]);
      const duplicate = await repository.writeObservation(owner, { ...input, predicate: 'another_fact', idempotency_key: operation() });
      assert.deepEqual(await exact.exactEntityFact(owner, 'maple office'), [], 'multiple facts cannot be selected');
      await repository.writeObservation(owner, { ...input, id: duplicate.id, expected_revision: 1,
        predicate: 'another_fact', idempotency_key: operation(), status: 'retracted', reason: 'Withdrawn' });
      assert.equal((await exact.exactEntityFact(owner, 'maple office')).length, 1);
      await repository.writeObservation(owner, { ...input, id: first.id, expected_revision: 1,
        idempotency_key: operation(), status: 'retracted', reason: 'Withdrawn' });
      assert.deepEqual(await exact.exactEntityFact(owner, 'maple office'), []);
      await repository.writeObservation(owner, observation({ entity_id: entity.id, predicate: 'expired_exact', value: 'old', valid_until: iso(-1000) }));
      assert.deepEqual(await exact.exactEntityFact(owner, 'maple office'), []);
      const hidden = await repository.resolveEntity(owner, { ...entityInput('Hidden', 'hidden'),
        identities: [{ namespace: 'athena:communications', key: 'unavailable-source' }] });
      await repository.writeObservation(owner, observation({ entity_id: hidden.id, predicate: 'hidden_exact', value: 'secret' }))
        .then(() => assert.fail('hidden entity should not accept a new observation'), error => assert.match(error.message, /Entity not found/));
      const guarded = await repository.writeObservation(owner, observation({ entity_id: entity.id, predicate: 'guarded_exact', value: 'secret' }));
      const content = await repository.resolveEntity(owner, entityInput('Content item', 'content-item'));
      await repository.writeObservation(owner, observation({ entity_id: content.id, predicate: 'content_exact',
        value: 'secret', source: { system: 'athena:content', key: 'unavailable-content' } }));
      assert.deepEqual(await exact.exactEntityFact(owner, 'content item'), []);
      await db.query(`INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at)
        VALUES($1,'athena:communications','revoked-test',$2,now())`, [owner, entity.id]);
      assert.deepEqual(await exact.exactEntityFact(owner, 'maple office'), []);
      await db.query(`DELETE FROM keeper.identities WHERE owner=$1 AND namespace='athena:communications' AND source_key='revoked-test'`, [owner]);
      assert.equal((await exact.exactEntityFact(owner, 'maple office'))[0].id, guarded.id);
      const bob = await repository.resolveEntity(owner, entityInput('Bob', 'exact-bob'));
      await repository.writeObservation(owner, observation({ entity_id: bob.id,
        predicate: 'alice_office_colour', value: 'Bob-only fact' }));
      assert.deepEqual(await exact.exactEntityFact(owner, 'alice'), []);
      assert.deepEqual(await exact.exactEntityFact(owner, 'alice_office_colour'), []);
    });
    await check('missing provenance and malformed dates never create facts or receipts', async () => {
      for (const overrides of [
        { source: null }, { source: { system: 'fixture' } }, { observed_at: 'not a date' },
        { observed_at: '2026-01-01' }, { valid_until: iso(-20000) },
        { observed_at: '2026-02-31T12:00:00Z' }, { value: { invalid: Infinity } },
        { value: undefined }, { kind: 'relationship' }, { target_id: target.id },
        { expected_revision: -1 }, { status: '' },
      ]) await assert.rejects(repository.writeObservation(owner, observation(overrides)));
      assert.equal((await repository.listObservations(owner)).length, 0);
    });
    await check('facts are remembered observations, never advertised as current live state', async () => {
      const input = observation();
      fact = await repository.writeObservation(owner, input);
      const duplicate = await repository.writeObservation(owner, input);
      assert.equal(duplicate.id, fact.id);
      assert.equal(fact.revision, 1);
      assert.equal(fact.knowledge_type, 'remembered_observation');
      assert.equal(fact.validity, 'within_validity');
      assert.equal(fact.live, false);
      assert.equal(fact.source_key, source.key);
      await assert.rejects(repository.writeObservation(owner, { ...input, value: 'different' }), /Idempotency key/);
      assert.equal((await repository.history(owner, fact.id)).length, 1);
      const literal = observation({ predicate: "quote'; DROP TABLE keeper.entities; --", value: "safe '%_" });
      await repository.writeObservation(owner, literal);
      assert.equal((await repository.listEntities(owner)).length, 2);
      assert.equal((await repository.listObservations(owner, { query: "'%_" })).length, 1);
    });
    await check('relationships require owned endpoints and preserve target identity', async () => {
      const relation = await repository.writeObservation(owner, observation({
        kind: 'relationship', target_id: target.id, predicate: 'depends_on', value: { confirmed: true },
      }));
      assert.equal(relation.target_id, target.id);
      assert.equal((await repository.listObservations(owner, { entity_id: target.id })).length, 1);
      const foreign = await repository.resolveEntity(other, entityInput('Private endpoint', 'foreign'));
      await assert.rejects(repository.writeObservation(owner, observation({
        kind: 'relationship', target_id: foreign.id,
      })), /Entity not found/);
      await assert.rejects(repository.resolveEntity(other, { ...entityInput('Spoof', 'new'), entity_id: entity.id }), /Entity not found/);
    });
    await check('corrections append history with optimistic revisions and safe replay', async () => {
      const correction = observation({
        id: fact.id, expected_revision: 1, value: { region: 'south' },
        reason: 'Source corrected its region', observed_at: iso(-5000),
      });
      const revised = await repository.writeObservation(owner, correction);
      assert.equal(revised.revision, 2);
      assert.equal((await repository.writeObservation(owner, correction)).revision, 2);
      await assert.rejects(repository.writeObservation(owner, { ...correction, idempotency_key: operation() }), /revision conflict/);
      await assert.rejects(repository.writeObservation(owner, { ...correction, idempotency_key: operation(), expected_revision: 2, reason: '' }), /reason/);
      await assert.rejects(repository.writeObservation(owner, {
        ...correction, idempotency_key: operation(), expected_revision: 2, predicate: 'different',
      }), /identity/);
      const history = await repository.history(owner, fact.id);
      assert.deepEqual(history.map(row => row.value.region), ['north', 'south']);
      assert.deepEqual(history.map(row => row.superseded), [true, false]);
      const retraction = await repository.writeObservation(owner, observation({
        id: fact.id, expected_revision: 2, status: 'retracted', reason: 'Source withdrew claim',
      }));
      assert.equal(retraction.validity, 'retracted');
      assert.equal((await repository.history(owner, fact.id)).length, 3);
    });
    await check('concurrent correction attempts produce exactly one winning revision', async () => {
      const competing = [1, 2].map(value => repository.writeObservation(owner, observation({
        id: fact.id, expected_revision: 3, reason: 'Concurrent correction', value,
      })));
      const results = await Promise.allSettled(competing);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(results.filter(result => result.status === 'rejected').length, 1);
      assert.equal((await repository.history(owner, fact.id)).length, 4);
    });
    await check('state expires, delayed updates cannot replace newer state, facts stay separate', async () => {
      const input = {
        idempotency_key: operation(), expected_revision: 0, entity_id: entity.id,
        key: 'health', value: 'up', source, observed_at: iso(-1000), expires_at: iso(60000),
      };
      state = await repository.writeState(owner, input);
      assert.equal(state.knowledge_type, 'operational_state');
      assert.equal(state.freshness, 'current');
      assert.equal(state.live, true);
      assert.equal((await repository.writeState(owner, input)).revision, 1);
      assert.equal(stateProjection(state, now + 60001).live, false);
      assert.equal(stateProjection(state, now + 60000).freshness, 'stale');
      assert.equal(stateProjection({ ...state, observed_at: iso(1000) }, now).live, false);
      assert.equal(observationProjection({ ...fact, valid_until: iso(-1) }, now).validity, 'outside_validity');
      assert.equal(observationProjection({ ...fact, valid_from: iso(1000) }, now).validity, 'outside_validity');
      await assert.rejects(repository.writeState(owner, { ...input, idempotency_key: operation(), expected_revision: 1 }), /newer/);
      await assert.rejects(repository.writeState(owner, {
        ...input, idempotency_key: operation(), expected_revision: 1, expires_at: iso(-2000),
      }), /expires_at/);
      const updated = await repository.writeState(owner, {
        ...input, idempotency_key: operation(), expected_revision: 1, observed_at: iso(0), value: 'down',
      });
      assert.equal(updated.revision, 2);
      assert.equal((await repository.listState(owner)).length, 1);
      assert.equal((await repository.listObservations(owner, { query: 'health' })).length, 0);
      await repository.writeState(owner, {
        ...input, idempotency_key: operation(), key: 'old_health',
        observed_at: iso(-120000), expires_at: iso(-60000),
      });
      const stale = (await repository.listState(owner)).find(row => row.key === 'old_health');
      assert.equal(stale.freshness, 'stale');
      assert.equal(stale.live, false);
    });
    await check('all repository reads isolate owners even with foreign UUIDs and query text', async () => {
      assert.equal((await repository.history(other, fact.id)).length, 0);
      assert.equal((await repository.listObservations(other, { entity_id: entity.id })).length, 0);
      assert.equal((await repository.listState(other, { entity_id: entity.id })).length, 0);
      assert.equal((await repository.listEntities(other, { query: 'Test service' })).length, 0);
      await assert.rejects(repository.writeObservation(other, observation()), /Entity not found/);
    });
    await check('SQL constraints independently reject missing provenance, invalid validity and cross-owner endpoints', async () => {
      await assert.rejects(db.query(
        `INSERT INTO keeper.entities(owner,id,kind,name) VALUES ($1,$2,'unknown_concept','Invalid')`,
        [owner, crypto.randomUUID()]), /foreign key/);
      await assert.rejects(db.query(
        `INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision)
         VALUES ($1,$2,$3,'member_of','relationship',$4,1)`,
        [owner, crypto.randomUUID(), entity.id, target.id]), /incompatible concept endpoints/);
      await assert.rejects(db.query(
        'INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at) VALUES ($1,$2,$3,$4,now())',
        [other, 'fixture', 'cross-owner', entity.id]), /foreign key/);
      await assert.rejects(db.query(
        `INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
         VALUES ($1,$2,99,'{}','asserted','','key',now(),now())`, [owner, fact.id]), /check constraint/);
      await assert.rejects(db.query(
        `INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from,valid_until)
         VALUES ($1,$2,99,'{}','asserted','correction','fixture','key',now(),now(),now()-interval '1 day')`,
        [owner, fact.id]), /check constraint/);
    });
    await check('write failure rolls back both head revision and idempotency receipt', async () => {
      await db.exec(`CREATE FUNCTION keeper.reject_revision() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'planted Keeper write failure'; END $$;
        CREATE TRIGGER reject_revision BEFORE INSERT ON keeper.revisions
        FOR EACH ROW EXECUTE FUNCTION keeper.reject_revision();`);
      const input = observation({ id: fact.id, expected_revision: 4, reason: 'Failure control' });
      await assert.rejects(repository.writeObservation(owner, input), /planted Keeper write failure/);
      assert.equal((await repository.history(owner, fact.id)).length, 4);
      const receipt = await db.query('SELECT * FROM keeper.operations WHERE owner=$1 AND idempotency_key=$2',
        [owner, input.idempotency_key]);
      assert.equal(receipt.rows.length, 0);
      await db.exec('DROP TRIGGER reject_revision ON keeper.revisions; DROP FUNCTION keeper.reject_revision()');
      assert.equal((await repository.writeObservation(owner, input)).revision, 5);
    });

    const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const csrfStart = serverSource.indexOf('function verifyCsrfUnsafe(');
    const csrfEnd = serverSource.indexOf('\n}', serverSource.indexOf('function verifyCsrf(', csrfStart)) + 2;
    assert.ok(csrfStart > 0 && csrfEnd > csrfStart);
    const csrf = new Function('crypto', 'CSRF_SAFE_METHODS', serverSource.slice(csrfStart, csrfEnd) + ';return verifyCsrfUnsafe;')(
      crypto, new Set(['GET', 'HEAD', 'OPTIONS']));
    const sessions = {
      owner: { authenticated: true, username: owner, csrfToken: 'keeper-fixture-token' },
      other: { authenticated: true, username: other, csrfToken: 'keeper-fixture-token' },
      expired: { authenticated: true, username: owner, createdAt: now - 25 * 3600000 },
      noidentity: { authenticated: true },
    };
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.session = sessions[req.headers['x-fixture-session']] || {}; next(); });
    app.use('/keeper', createKeeperRouter({ pool, requireAuth, verifyCsrfUnsafe: csrf }));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    async function api(url, { session = 'owner', method = 'GET', body, csrfToken = 'keeper-fixture-token' } = {}) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/keeper${url}`, {
        method, headers: {
          'Content-Type': 'application/json', 'X-Fixture-Session': session, 'X-CSRF-Token': csrfToken,
          Authorization: 'Bearer model-supplied-authority',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, headers: response.headers, data: await response.json() };
    }
    await check('HTTP uses actual app authentication and CSRF; bearer/model authority cannot bypass them', async () => {
      for (const session of ['anonymous', 'expired', 'noidentity']) {
        assert.equal((await api('/entities', { session })).status, 401);
      }
      assert.equal((await api('/entities/resolve', {
        method: 'POST', body: entityInput('CSRF control', 'csrf'), csrfToken: '',
      })).status, 403);
      for (const authority of ['owner', 'owner_id', 'plane', 'trust_domain']) {
        assert.equal((await api('/entities/resolve', {
          method: 'POST', body: { ...entityInput('Spoof', 'spoof'), [authority]: other },
        })).status, 400);
      }
      const response = await api('/entities?owner=' + other);
      assert.equal(response.status, 200);
      assert.equal(response.data.entities.length, 0,
        'The home store is separate from historical per-account repository fixtures');
      assert.match(response.headers.get('cache-control'), /no-store/);
      assert.match(response.headers.get('vary'), /Cookie/);
      assert.equal((await api('/observations/' + fact.id + '/history', { session: 'other' })).status, 404);
      assert.deepEqual((await api('/state?entity_id=' + entity.id, { session: 'other' })).data.state, []);
      assert.equal((await api('/entities/resolve', { method: 'POST', body: [] })).status, 400);
    });
    await check('extension HTTP boundaries never pretend unavailable engines succeeded', async () => {
      const unavailable = await api('/capabilities');
      assert.equal(unavailable.data.ontology.available, true);
      assert.equal(unavailable.data.graph.engine, 'apache_age');
      assert.equal(unavailable.data.graph.available, false);
      assert.equal(unavailable.data.semantic.available, false);
      for (const [url, payload] of [
        ['/graph/traverse', { entity_id: entity.id }],
        ['/graph-explorer/neighborhood', { entity_id: entity.id }],
        ['/semantic/index', { observation_ids: [fact.id] }],
        ['/semantic/search', { query: 'north' }],
      ]) {
        assert.equal((await api(url, { method: 'POST', body: payload, session: 'anonymous' })).status, 401);
        assert.equal((await api(url, { method: 'POST', body: payload, csrfToken: '' })).status, 403);
        const result = await api(url, { method: 'POST', body: payload });
        assert.equal(result.status, 503);
        assert.match(result.data.error, /unavailable/);
      }
      assert.equal((await api('/graph-explorer/overview')).status, 503);
      assert.equal((await api('/graph-explorer/health')).status, 503);
      assert.equal((await api('/graph-explorer/universe', { method: 'POST', body: { owner: other } })).status, 400);
      const vocabulary = await api('/ontology');
      assert.equal(vocabulary.status, 200);
      assert(vocabulary.data.concepts.length >= 8);
    });
    await check('HTTP writes and reads share the private home store across cockpit accounts', async () => {
      const resolved = await api('/entities/resolve', { method: 'POST', body: entityInput('HTTP service', 'http') });
      assert.equal(resolved.status, 200);
      const input = observation({ entity_id: resolved.data.entity.id, predicate: 'http_fact', value: 'persisted' });
      const written = await api('/observations', { method: 'POST', body: input });
      assert.equal(written.status, 200);
      const read = await api('/observations?query=http_fact');
      assert.equal(read.data.observations.length, 1);
      assert.equal(read.data.observations[0].value, 'persisted');
      assert.equal(read.data.retrieval, 'keyword');
      assert.deepEqual((await api('/observations?query=http_fact', { session: 'other' })).data.observations,
        read.data.observations);
      assert.equal((await api('/capabilities')).data.semantic.available, false);
      const stateWritten = await api('/state', {
        method: 'PUT', body: { ...state, source, expected_revision: 0, idempotency_key: operation(),
          entity_id: resolved.data.entity.id, observed_at: iso(-1000), expires_at: iso(60000), owner: undefined },
      });
      assert.equal(stateWritten.status, 200);
    });
    await check('HTTP failed reads and writes return 503, not successful empty results', async () => {
      const original = pool.query;
      const errorLog = console.error;
      let reported = 0;
      console.error = () => { reported++; };
      pool.query = async () => { throw new Error('planted Keeper read failure'); };
      try {
        assert.equal((await api('/entities')).status, 503);
        assert.equal((await api('/status')).status, 503);
      } finally {
        pool.query = original;
      }
      const connect = pool.connect;
      pool.connect = async () => { throw new Error('planted Keeper connection failure'); };
      try {
        const failure = await api('/observations', { method: 'POST', body: observation() });
        assert.equal(failure.status, 503);
        assert.match(failure.data.error, /not confirmed/);
        assert.equal(reported, 3);
      } finally {
        pool.connect = connect;
        console.error = errorLog;
      }
    });
    await check('partial schema readiness fails and invalid list limits return 400', async () => {
      for (const limit of ['0', '101', '1.5', 'invalid']) {
        assert.equal((await api('/entities?limit=' + limit)).status, 400);
      }
      await db.exec('ALTER TABLE keeper.operations RENAME TO unavailable_operations');
      try {
        const response = await api('/status');
        assert.equal(response.status, 503);
        assert.equal(response.data.ready, false);
        const capabilities = (await api('/capabilities')).data;
        assert.equal(capabilities.core_schema.ready, false);
        assert.equal(capabilities.ontology.available, false);
      } finally {
        await db.exec('ALTER TABLE keeper.unavailable_operations RENAME TO operations');
      }
      assert.equal((await api('/status')).status, 200);
    });
    console.log(`Keeper: ${checks} checks passed against disposable PostgreSQL and authenticated HTTP. No pgvector acceptance claimed.`);
  } finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
