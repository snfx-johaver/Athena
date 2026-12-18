'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperNativeRouter, resolveNativeKeeperScope } = require('../lib/keeperNativeRouter');
const { createKeeperRouter } = require('../lib/keeperRouter');
const { PRIVATE_KEEPER_OWNER } = require('../lib/keeperScope');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { KeeperError } = require('../lib/keeperKnowledge');
const { createKeeperMemoryReview, normalizeProposals } = require('../lib/keeperMemoryReview');

async function main() {
  const db = new PGlite();
  const pool = { query: (...args) => db.query(...args), async connect() {
    return { query: (...args) => db.query(...args), release() {} };
  } };
  let server;
  try {
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql', '013_keeper_memory_review.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    const repository = createKeeperRepository(pool);
    const input = {
      idempotency_key: 'native-shared-fixture', kind: 'service', name: 'Shared home service',
      observed_at: new Date().toISOString(), identities: [{ namespace: 'fixture', key: 'shared' }],
    };
    const entity = await repository.resolveEntity(PRIVATE_KEEPER_OWNER, input);
    await repository.resolveEntity('other-scope', { ...input, idempotency_key: 'other-scope' });
    const identity = {
      agentId: 'main', sessionKey: 'agent:main:cron:daily',
      runId: '123e4567-e89b-42d3-a456-426614174000',
    };
    assert.equal(resolveNativeKeeperScope(identity), PRIVATE_KEEPER_OWNER);
    for (const invalid of [
      { ...identity, agentId: '' }, { ...identity, runId: 'bad' },
      { ...identity, sessionKey: ' ' },
    ]) assert.equal(resolveNativeKeeperScope(invalid), null);
    assert.equal(resolveNativeKeeperScope({ ...identity, agentId: 'keeper' }), PRIVATE_KEEPER_OWNER,
      'Native delegated workers use the same knowledge capability');
    let runtime = 'openclaw';
    let domains = ['private', 'shared'];
    const indexed = [];
    let indexingUnavailable = false;
    let graphUnavailable = false;
    const discoveryCalls = [];
    const memoryReview = createKeeperMemoryReview({ pool });
    let waitForDisconnect = false;
    let completionStarted;
    let completionAborted;
    const app = express();
    app.use(express.json({ limit: '16kb' }));
    app.use('/native', createKeeperNativeRouter({
      pool, repository,
      memoryReview,
      contentDiscovery: {
        next: async (owner, binding) => { discoveryCalls.push({ owner, binding }); return { status: 'idle' }; },
        complete: async (owner, binding, payload, { signal }) => {
          discoveryCalls.push({ owner, binding, payload });
          if (waitForDisconnect) {
            completionStarted();
            await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
            completionAborted();
          }
          return { status: 'complete' };
        },
      },
      extensions: {
        capabilities: async () => ({ ready: true }),
        traverse: async (owner, params) => ({ owner, ...params, engine: graphUnavailable ? 'unavailable' : 'apache_age' }),
        search: async (owner, params) => ({ owner, results: [], query: params.query }),
        index: async (owner, params) => {
          if (indexingUnavailable) throw new KeeperError('Keeper semantic retrieval has no server-owned embedding configuration', 503);
          indexed.push({ owner, params });
          return { engine: 'pgvector', indexed: params.observation_ids };
        },
      },
      requireReadAuth(req, res, next) {
        if (req.get('authorization') !== 'Bearer fixture-read') return res.sendStatus(401);
        req.frostKnowledgeRuntime = runtime;
        req.frostKnowledgeDomains = domains;
        next();
      },
      requireWriteAuth(req, res, next) {
        if (req.get('authorization') !== 'Bearer write-fixture') return res.sendStatus(401);
        req.frostKnowledgeRuntime = runtime;
        req.frostKnowledgeDomains = domains;
        next();
      },
    }));
    app.use('/read-only', createKeeperNativeRouter({
      pool, repository,
      extensions: { capabilities: async () => ({}), traverse: async () => ({}), search: async () => ({}) },
      requireReadAuth(req, _res, next) {
        req.frostKnowledgeRuntime = 'openclaw';
        req.frostKnowledgeDomains = ['private'];
        next();
      },
    }));
    app.use('/browser', createKeeperRouter({
      pool,
      requireAuth(req, res, next) {
        if (!req.get('x-fixture-login')) return res.sendStatus(401);
        req.session = { authenticated: true, username: req.get('x-fixture-login') };
        next();
      },
      verifyCsrfUnsafe: (req, res, next) => req.method === 'GET' || req.get('x-fixture-csrf') === 'valid'
        ? next() : res.sendStatus(403),
    }));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = {
      authorization: 'Bearer fixture-read',
      'x-openclaw-agent-id': identity.agentId,
      'x-openclaw-session-key': identity.sessionKey,
      'x-openclaw-run-id': identity.runId,
    };
    const get = (route, overrides = {}) => fetch(base + route, { headers: { ...headers, ...overrides } });
    const operatorHeaders = { ...headers };
    delete operatorHeaders['x-openclaw-run-id'];
    Object.assign(operatorHeaders, {
      'x-openclaw-invocation-kind': 'operator', 'x-openclaw-tool-call-id': 'rpc-operator-fixture',
    });
    {
      const request = (operation, body, context) => fetch(base + '/native/discovery/' + operation, {
        method: 'POST', headers: { ...context, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const writer = { ...headers, authorization: 'Bearer write-fixture' };
      assert.equal((await request('next', {}, headers)).status, 401, 'read token cannot lease private content');
      assert.equal((await request('next', {}, { ...operatorHeaders, authorization: 'Bearer write-fixture' })).status, 403);
      assert.equal((await request('next', {}, { ...writer, 'x-openclaw-agent-id': 'keeper' })).status, 403);
      assert.equal((await request('next', { owner: 'other' }, writer)).status, 400);
      assert.equal(discoveryCalls.length, 0);
      assert.equal((await request('next', {}, writer)).status, 200);
      const payload = { lease_id: identity.runId, candidates: [] };
      assert.equal((await request('complete', payload, writer)).status, 200);
      assert.deepEqual(discoveryCalls, [{ owner: PRIVATE_KEEPER_OWNER, binding: identity },
        { owner: PRIVATE_KEEPER_OWNER, binding: identity, payload }]);
      waitForDisconnect = true;
      const started = new Promise(resolve => { completionStarted = resolve; });
      const aborted = new Promise(resolve => { completionAborted = resolve; });
      const controller = new AbortController();
      const pending = fetch(base + '/native/discovery/complete', {
        method: 'POST', headers: { ...writer, 'content-type': 'application/json' },
        body: JSON.stringify(payload), signal: controller.signal,
      }).catch(error => error);
      await started;
      controller.abort();
      let timeout;
      try {
        await Promise.race([aborted, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Completion did not receive disconnect')), 2000);
        })]);
      } finally { clearTimeout(timeout); }
      assert.equal((await pending).name, 'AbortError', 'client disconnect reaches the completion handler');
      waitForDisconnect = false;
    }
    {
      const request = (body, context = headers, authorization = 'Bearer write-fixture') => fetch(base + '/native/memory-review/propose', {
        method: 'POST', headers: { ...context, authorization,
          'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const proposal = { proposals: [{
        kind: 'decision',
        claim: 'Use the local review queue before treating a memory note as a Keeper fact.',
        rationale: 'The note records an explicit process decision.',
        evidence: [{ path: 'memory/2026-12-18.md', start_line: 12, end_line: 13,
          quote: 'Review explicit memory proposals before adding them to Keeper facts.' }],
      }] };
      const operator = { ...operatorHeaders, authorization: 'Bearer write-fixture' };
      const before = await db.query('SELECT COUNT(*)::int AS count FROM keeper.observations');
      assert.equal((await request(proposal, headers, 'Bearer fixture-read')).status, 401);
      assert.equal((await request(proposal, operator)).status, 403);
      assert.equal((await request(proposal, { ...headers, 'x-openclaw-agent-id': 'keeper' })).status, 403);
      assert.equal((await request({ ...proposal, owner: 'forged' })).status, 400);
      assert.equal((await request({ proposals: Array(7).fill(proposal.proposals[0]) })).status, 400);
      assert.equal((await request({ proposals: [{ ...proposal.proposals[0], status: 'approved' }] })).status, 400);
      assert.equal((await request({ proposals: [{ ...proposal.proposals[0],
        evidence: [{ ...proposal.proposals[0].evidence[0], path: 'memory/MEMORY.md' }] }] })).status, 400);
      assert.equal((await request({ proposals: [{ ...proposal.proposals[0],
        claim: 'password=fixture-secret-value' }] })).status, 400);
      const opaqueFixture = structuredClone(proposal);
      opaqueFixture.proposals[0].claim = 'Opaque sample: fixture-opaque-value-123456789';
      assert.equal(normalizeProposals(opaqueFixture).length, 1,
        'the pattern filter is heuristic and cannot establish absence of unlabelled credentials');

      let response = await request(proposal);
      assert.equal(response.status, 200);
      const receipt = await response.json();
      assert.equal(receipt.status, 'pending_review');
      assert.equal(receipt.candidates_created, 1);
      const row = await db.query(
        'SELECT id,status,proposal,evidence FROM keeper.memory_review_candidates WHERE owner=$1',
        [PRIVATE_KEEPER_OWNER]);
      assert.equal(row.rows.length, 1);
      assert.equal(row.rows[0].status, 'pending_review');
      assert.equal(row.rows[0].proposal.claim, proposal.proposals[0].claim);
      assert.deepEqual(row.rows[0].evidence[0], proposal.proposals[0].evidence[0]);
      const after = await db.query('SELECT COUNT(*)::int AS count FROM keeper.observations');
      assert.equal(after.rows[0].count, before.rows[0].count, 'proposal capture never creates Keeper observations');

      response = await request(proposal);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).replayed, true);
      assert.deepEqual((await (await request(proposal)).json()).candidate_ids, receipt.candidate_ids);
      const differentPayload = structuredClone(proposal);
      differentPayload.proposals[0].claim += ' Changed.';
      assert.equal((await request(differentPayload)).status, 409,
        'a run cannot reuse its idempotency key with changed proposal content');

      const secondRun = { ...headers, authorization: 'Bearer write-fixture',
        'x-openclaw-run-id': '123e4567-e89b-42d3-a456-426614174001' };
      response = await request(proposal, secondRun);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).candidates_existing, 1);
      assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM keeper.memory_review_candidates')).rows[0].count, 1,
        'same sourced proposal is deduplicated across runs without changing its pending status');
      const ownerHeaders = { 'x-fixture-login': 'admin-one', 'content-type': 'application/json' };
      const decisionUrl = `${base}/browser/memory-review/${receipt.candidate_ids[0]}/decision`;
      const decide = (body, extra = {}) => fetch(decisionUrl, {
        method: 'POST', headers: { ...ownerHeaders, ...extra }, body: JSON.stringify(body),
      });
      assert.equal((await fetch(base + '/browser/memory-review')).status, 401);
      response = await fetch(base + '/browser/memory-review', { headers: ownerHeaders });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).candidates[0].proposal.claim, proposal.proposals[0].claim);
      assert.equal((await decide({ decision: 'approved' })).status, 403, 'owner decision requires CSRF protection');
      assert.equal((await decide({ decision: 'approved', owner: 'forged' }, { 'x-fixture-csrf': 'valid' })).status, 400);
      assert.equal((await decide({ decision: 'unknown' }, { 'x-fixture-csrf': 'valid' })).status, 400);
      response = await decide({ decision: 'approved' }, { 'x-fixture-csrf': 'valid' });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).candidate.reviewed_by, 'admin-one');
      assert.equal((await decide({ decision: 'rejected' }, { 'x-fixture-csrf': 'valid' })).status, 409);
      assert.equal((await (await fetch(base + '/browser/memory-review', { headers: ownerHeaders })).json()).candidates.length, 0);
      assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM keeper.observations')).rows[0].count,
        before.rows[0].count, 'approval does not automatically create a canonical observation');
      const newRun = { ...headers, 'x-openclaw-run-id': '123e4567-e89b-42d3-a456-426614174002' };
      response = await request(differentPayload, newRun);
      assert.equal(response.status, 200);
      const second = await response.json();
      response = await fetch(`${base}/browser/memory-review/${second.candidate_ids[0]}/decision`, {
        method: 'POST', headers: { ...ownerHeaders, 'x-fixture-csrf': 'valid' },
        body: JSON.stringify({ decision: 'rejected' }),
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).candidate.status, 'rejected');
      assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM keeper.observations')).rows[0].count,
        before.rows[0].count, 'rejection does not create a canonical observation');
      const reviewed = (await db.query(
        'SELECT id,status,reviewed_by,reviewed_at,proposal,evidence FROM keeper.memory_review_candidates ORDER BY id')).rows;
      for (const [index, payload] of [proposal, differentPayload].entries()) {
        response = await request(payload, {
          ...headers, 'x-openclaw-run-id': `123e4567-e89b-42d3-a456-42661417401${index}`,
        });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).candidates_existing, 1);
      }
      assert.deepEqual((await db.query(
        'SELECT id,status,reviewed_by,reviewed_at,proposal,evidence FROM keeper.memory_review_candidates ORDER BY id')).rows,
      reviewed, 'resubmitting approved or rejected evidence cannot reopen or rewrite a review decision');
      assert.deepEqual(await memoryReview.listPending(PRIVATE_KEEPER_OWNER), []);
      assert.deepEqual(await memoryReview.listPending('other-scope'), []);
      await assert.rejects(memoryReview.review('other-scope', receipt.candidate_ids[0], 'approved', 'other'),
        { status: 404 }, 'a foreign owner cannot review a known candidate UUID');
      await assert.rejects(memoryReview.review(PRIVATE_KEEPER_OWNER, second.candidate_ids[0], 'approved', 'other'),
        { status: 409 }, 'rejection is terminal');

      const raceProposal = structuredClone(proposal);
      raceProposal.proposals[0].claim += ' Concurrent decision fixture.';
      const race = await memoryReview.propose(PRIVATE_KEEPER_OWNER, {
        ...identity, runId: '123e4567-e89b-42d3-a456-426614174020',
      }, raceProposal);
      const decisions = await Promise.allSettled(['approved', 'rejected'].map(decision =>
        memoryReview.review(PRIVATE_KEEPER_OWNER, race.candidate_ids[0], decision, `reviewer-${decision}`)));
      assert.equal(decisions.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(decisions.find(result => result.status === 'rejected').reason.status, 409);
      const winner = decisions.find(result => result.status === 'fulfilled').value;
      assert.equal(winner.reviewed_by, `reviewer-${winner.status}`);
      assert(winner.reviewed_at);

      const counts = async () => (await db.query(`SELECT
        (SELECT count(*)::int FROM keeper.memory_review_candidates) AS candidates,
        (SELECT count(*)::int FROM keeper.operations) AS operations,
        (SELECT count(*)::int FROM keeper.observations) AS observations,
        (SELECT count(*)::int FROM keeper.live_state) AS state`)).rows[0];
      const beforeFailure = await counts();
      await db.exec(`CREATE FUNCTION keeper.reject_review_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.proposal->>'claim' = 'Reject this synthetic storage fixture.' THEN
            RAISE EXCEPTION 'synthetic review storage failure';
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER reject_review_fixture BEFORE INSERT ON keeper.memory_review_candidates
          FOR EACH ROW EXECUTE FUNCTION keeper.reject_review_fixture()`);
      const batch = { proposals: [
        { ...proposal.proposals[0], claim: 'First synthetic batch candidate.' },
        { ...proposal.proposals[0], claim: 'Reject this synthetic storage fixture.' },
      ] };
      const batchIdentity = { ...identity, runId: '123e4567-e89b-42d3-a456-426614174021' };
      await assert.rejects(memoryReview.propose(PRIVATE_KEEPER_OWNER, batchIdentity, batch),
        /synthetic review storage failure/);
      assert.deepEqual(await counts(), beforeFailure, 'storage failure rolls back candidates and receipt together');
      await db.exec('DROP TRIGGER reject_review_fixture ON keeper.memory_review_candidates; DROP FUNCTION keeper.reject_review_fixture()');
      const retried = await memoryReview.propose(PRIVATE_KEEPER_OWNER, batchIdentity, batch);
      assert.equal(retried.candidates_created, 2, 'the identical batch can retry after a confirmed rollback');
      assert.equal((await counts()).observations, before.rows[0].count);
      assert.equal((await counts()).state, beforeFailure.state, 'review transitions never write operational state');
    }
    {
      let result = await fetch(base + '/native/entities', { headers: operatorHeaders });
      assert.equal(result.status, 200);
      assert.deepEqual((await result.json()).entities.map(row => row.id), [entity.id]);
      for (const invalid of [
        { authorization: '' }, { 'x-openclaw-invocation-kind': 'other' },
        { 'x-openclaw-tool-call-id': '' }, { 'x-openclaw-run-id': identity.runId },
      ]) {
        result = await fetch(base + '/native/entities', { headers: { ...operatorHeaders, ...invalid } });
        assert.equal(result.status, invalid.authorization === '' ? 401 : 403,
          'Attribution headers are never a substitute for authenticated service authority');
      }
      result = await fetch(base + '/native/inventory', {
        method: 'POST', headers: { ...operatorHeaders, authorization: 'Bearer write-fixture',
          'content-type': 'application/json' },
        body: JSON.stringify({ idempotency_key: 'operator-native-inventory', source: 'homeassistant',
          observed_at: new Date().toISOString(),
          records: [{ key: 'area:operator', kind: 'place', name: 'Operator fixture', facts: {} }] }),
      });
      assert.equal(result.status, 200);
      assert.equal((await result.json()).entities.length, 1);
      const projection = {
        idempotency_key: 'http-knowledge', vault_id: '00000000-0000-4000-8000-000000000001',
        scope: 'private', captured_at: new Date().toISOString(), snapshot: 'a'.repeat(64),
        ontology: { name: 'http-fixture', version: '1', fingerprint: 'b'.repeat(64), definitions: [{
          name: 'http_node', kind: 'page', primitive: 'entity', aliases: [], fromTypes: [], toTypes: [],
        }] },
        records: [{ id: 'http-page', title: 'HTTP knowledge metadata', kind: 'page', type: 'http_node',
          path: 'http-page.md', revision: 1, hash: 'c'.repeat(64), lifecycle: 'active',
          valid: true, eligible: true, metadata: {} }],
      };
      const project = (body, authHeaders) => fetch(base + '/native/knowledge/projection', {
        method: 'POST', headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal((await project(projection, { ...headers, authorization: 'Bearer write-fixture' })).status, 403,
        'Even a write-authorized model run cannot publish a Knowledge projection');
      assert.equal((await project(projection, operatorHeaders)).status, 401);
      const authenticatedOperator = { ...operatorHeaders, authorization: 'Bearer write-fixture' };
      graphUnavailable = true;
      const originalConsoleError = console.error;
      try {
        console.error = () => {};
        assert.equal((await project(projection, authenticatedOperator)).status, 503,
          'A canonical receipt alone cannot claim a successful AGE projection');
      } finally {
        console.error = originalConsoleError;
        graphUnavailable = false;
      }
      const completed = await project(projection, authenticatedOperator);
      assert.equal(completed.status, 200);
      const projected = await completed.json();
      assert.equal(projected.projected_records, 1);
      assert.equal(projected.graph_engine, 'apache_age');
      assert.equal((await repository.history(PRIVATE_KEEPER_OWNER, projected.observation_ids[0])).length, 1,
        'Retry after graph failure reuses the original canonical receipt without duplicating revisions');
      const withdrawal = await project({ ...projection, idempotency_key: 'http-knowledge-withdrawal',
        captured_at: new Date().toISOString(), records: [] }, authenticatedOperator);
      assert.equal(withdrawal.status, 200);
      assert.equal((await withdrawal.json()).retracted_observations, 1);
    }
    for (const format of ['json', 'turtle', 'shacl']) {
      const nativeOntology = await get('/native/ontology?format=' + format);
      assert.equal(nativeOntology.status, 200);
      const nativeBody = (await nativeOntology.json()).ontology;
      const browserOntology = await fetch(base + '/browser/ontology?format=' + format, {
        headers: { 'x-fixture-login': 'fixture' },
      });
      assert.equal(browserOntology.status, 200);
      assert.deepEqual(await browserOntology.json(), nativeBody, 'Native and browser vocabularies agree');
      if (format !== 'json') {
        assert.equal(nativeBody.media_type, 'text/turtle');
        assert.equal(nativeBody.inference, false);
        assert.ok(nativeBody.content.includes(format === 'turtle' ? 'owl:Ontology' : 'sh:NodeShape'));
      }
    }
    assert.equal((await get('/native/ontology?format=xml')).status, 400);
    assert.equal((await get('/native/ontology?format=turtle', { authorization: '' })).status, 401);
    assert.equal((await fetch(base + '/browser/ontology?format=turtle')).status, 401);
    let response = await get('/native/entities?query=Shared');
    assert.equal(response.status, 200, 'Native cron reads need no SNFX task, run or conversation tables');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual((await response.json()).entities.map(row => row.id), [entity.id]);
    for (const username of ['admin-one', 'admin-two']) {
      response = await fetch(base + '/browser/entities?query=Shared', { headers: { 'x-fixture-login': username } });
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).entities.map(row => row.id), [entity.id],
        'Authenticated cockpit accounts and native runs share the private/home store');
    }
    response = await fetch(base + '/browser/entities');
    assert.equal(response.status, 401);
    response = await get('/native/entities', { authorization: '' });
    assert.equal(response.status, 401);
    runtime = 'scout';
    response = await get('/native/entities');
    assert.equal(response.status, 403);
    runtime = 'openclaw';
    domains = ['shared'];
    response = await get('/native/entities');
    assert.equal(response.status, 403);
    domains = ['private', 'shared'];
    response = await get('/native/entities', { 'x-openclaw-run-id': 'bad' });
    assert.equal(response.status, 403);
    response = await get('/native/entities', {
      'x-openclaw-run-id': '223e4567-e89b-42d3-a456-426614174000',
    });
    assert.equal(response.status, 200, 'A new native run is not dependent on SNFX admission');
    response = await fetch(base + '/native/semantic/search', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'home', owner: 'other-scope' }),
    });
    assert.equal(response.status, 400, 'Tool arguments cannot switch the private store');
    response = await fetch(base + '/native/semantic/search', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'home' }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).owner, PRIVATE_KEEPER_OWNER);
    const mutate = (route, body, { method = 'POST', authorization = 'Bearer write-fixture', ...identityHeaders } = {}) =>
      fetch(base + '/native' + route, {
        method, headers: { ...headers, ...identityHeaders, authorization, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const now = new Date().toISOString();
    const observationInput = {
      idempotency_key: 'native-observation', entity_id: entity.id, kind: 'fact', predicate: 'native-note',
      value: { text: 'remember this' }, source: { system: 'native-fixture', key: 'call-1' },
      observed_at: now, valid_from: now, expected_revision: 0,
    };
    const stateInput = { idempotency_key: 'native-state', entity_id: entity.id, key: 'health',
      value: 'ready', source: observationInput.source, observed_at: now,
      expires_at: new Date(Date.now() + 60000).toISOString(), expected_revision: 0 };
    const writes = [
      ['/entities/resolve', { ...input, idempotency_key: 'native-write' }, 'POST'],
      ['/observations', observationInput, 'POST'],
      ['/state', stateInput, 'PUT'],
      ['/semantic/index', { observation_ids: [entity.id] }, 'POST'],
      ['/inventory', { idempotency_key: 'native-inventory', source: 'homeassistant', observed_at: now,
        records: [{ key: 'floor:test', kind: 'place', name: 'Test floor', facts: {} }] }, 'POST'],
    ];
    for (const [route, body, method] of writes) {
      response = await mutate(route, body, { method, authorization: headers.authorization });
      assert.equal(response.status, 401, `Read token cannot mutate ${route}`);
      response = await mutate(route, body, { method, authorization: '' });
      assert.equal(response.status, 401, `Missing credentials cannot mutate ${route}`);
      runtime = 'scout';
      response = await mutate(route, body, { method });
      assert.equal(response.status, 403);
      runtime = 'openclaw';
      domains = ['shared'];
      response = await mutate(route, body, { method });
      assert.equal(response.status, 403);
      domains = ['private', 'shared'];
      response = await mutate(route, body, { method, 'x-openclaw-run-id': 'invalid' });
      assert.equal(response.status, 403);
      for (const untrusted of [{ owner: 'other-scope' }, { runId: identity.runId },
        { conversationReadOrigin: 'direct-operator' }, { senderIsOwner: true }, { unexpected: true }]) {
        response = await mutate(route, { ...body, ...untrusted }, { method });
        assert.equal(response.status, 400);
      }
    }
    assert.equal(indexed.length, 0, 'Denied indexing must not call the configured extension');
    response = await mutate('/inventory', { idempotency_key: 'native-inventory',
      source: 'homeassistant', observed_at: now,
      records: [{ key: 'floor:test', kind: 'place', name: 'Test floor', facts: {} }] });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).entities.length, 1);
    const deniedReceipts = await pool.query(
      "SELECT count(*)::integer AS count FROM keeper.operations WHERE idempotency_key IN ('native-write','native-observation','native-state')");
    assert.equal(deniedReceipts.rows[0].count, 0, 'Rejected writes create no repository receipts');
    response = await fetch(base + '/read-only/entities/resolve', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 403, 'Missing write middleware never falls back to read credentials');
    const other = await repository.listEntities('other-scope');
    response = await mutate('/observations', { ...observationInput, entity_id: other[0].id });
    assert.equal(response.status, 404, 'Even write credentials cannot reference another storage namespace');
    response = await mutate('/entities/resolve', { ...input, idempotency_key: 'native-write' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).entity.id, entity.id);
    response = await mutate('/observations', observationInput);
    assert.equal(response.status, 200);
    const observation = (await response.json()).observation;
    assert.equal(observation.revision, 1);
    assert.equal(observation.source_system, 'native-fixture');
    response = await mutate('/observations', observationInput);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).observation.id, observation.id, 'Idempotent replay returns same stored observation');
    response = await mutate('/observations', { ...observationInput, value: 'different' });
    assert.equal(response.status, 409);
    const correction = { ...observationInput, idempotency_key: 'native-correction', id: observation.id,
      expected_revision: 1, value: 'corrected', reason: 'fixture correction' };
    response = await mutate('/observations', correction);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).observation.revision, 2);
    response = await mutate('/observations', { ...correction, idempotency_key: 'native-conflict' });
    assert.equal(response.status, 409);
    response = await get(`/native/observations/${observation.id}/history`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).revisions.length, 2);
    response = await mutate('/state', stateInput, { method: 'PUT' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state.revision, 1);
    response = await mutate('/state', stateInput, { method: 'PUT' });
    assert.equal(response.status, 200);
    response = await mutate('/state', { ...stateInput, idempotency_key: 'state-conflict' }, { method: 'PUT' });
    assert.equal(response.status, 409);
    response = await mutate('/semantic/index', { observation_ids: [observation.id] });
    assert.equal(response.status, 200);
    assert.deepEqual(indexed, [{ owner: PRIVATE_KEEPER_OWNER, params: { observation_ids: [observation.id] } }],
      'Native indexing calls the existing server-configured extension, without alternate provider configuration');
    indexingUnavailable = true;
    response = await mutate('/semantic/index', { observation_ids: [observation.id] });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /no server-owned embedding configuration/);
    assert.equal(indexed.length, 1, 'Unavailable provider is not reported as successful indexing');
    response = await fetch(base + '/browser/observations', { headers: { 'x-fixture-login': 'admin-two' } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).observations.find(row => row.id === observation.id).value, 'corrected');
    response = await mutate('/observations', { ...correction, idempotency_key: 'native-retract',
      expected_revision: 2, status: 'retracted', reason: 'fixture retraction' });
    assert.equal(response.status, 200);
    const retracted = (await response.json()).observation;
    assert.equal(retracted.revision, 3);
    assert.equal(retracted.status, 'retracted');
    assert.equal(retracted.live, false);
    response = await mutate('/state', { ...stateInput, idempotency_key: 'native-state-update',
      observed_at: new Date(Date.parse(now) + 1000).toISOString(), expected_revision: 1, value: 'updated' }, { method: 'PUT' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state.revision, 2);
    console.log('Keeper native: shared-store reads/writes, idempotency, revision conflicts, provenance, browser parity, indexing dispatch and separate write auth passed');
  } finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
