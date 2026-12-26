'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const framework = require('../lib/boardFramework');
const { createBoardFrameworkRouter } = require('../lib/boardFrameworkRouter');
const { createFrostPresentationRouter, COUNCIL_PERSONA_KEYS, presentationBoardTabs,
  presentationCatalog } = require('../lib/frostPresentation');
const { boardContentHash, createEchoReceiptService } = require('../lib/echoReceipt');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const serverSource = read('server.js');

function extract(pattern) {
  const match = serverSource.match(pattern);
  assert(match, 'Actual server source extraction must not become inert');
  return match[0];
}

function actualStore(db) {
  const source = read('migrate/dal.js').split('const frost = {')[1].split('\nconst frostActions =')[0];
  assert(source.includes('async upsertBoard') && source.includes('async boardAgentKeys'));
  const pool = { query: (...args) => db.query(...args) };
  // Execute the real DAL and its SQL, not a success-shaped upsert double.
  return new Function('getPool', 'boardFramework', 'createHash', 'return {' + source)(
    () => pool, framework, crypto.createHash);
}

function actualNormalizer() {
  return new Function('frostMarkdown', 'frostSynopsis', 'frostActions', 'catalogActionItems',
    'frostExecutiveMetadata', 'frostHubTeam', 'frostBoardProducts', 'communicationModule',
    extract(/function frostSlug\(value\) \{[\s\S]*?\n\}/) + '\n'
      + extract(/function normaliseFrostBoard\(raw, knownTabKeys\) \{[\s\S]*?\n\}/)
      + '\nreturn normaliseFrostBoard;')(
    require('../lib/frostMarkdown'), require('../lib/frostSynopsis'), require('../lib/frostActions'),
    require('../lib/frostBoardActionCatalog').catalogActionItems,
    require('../lib/frostExecutiveMetadata'), require('../lib/frostHubTeam'), require('../public/js/frost/boardProducts'),
    require('../lib/communicationModule'));
}

function mountActualRoutes(app, store, keys, token, requireAuth) {
  const logger = { security() {}, error() {} };
  const requirePublisher = new Function('frostIngestToken', 'crypto', 'logger',
    extract(/function requireFrostToken\(req, res, next\) \{[\s\S]*?\n\}/) + '\nreturn requireFrostToken;')(
    () => token, crypto, logger);
  const staticTabs = new Function(extract(/const FROST_STATIC_TABS = \[[\s\S]*?\n\];/)
    + '\nreturn FROST_STATIC_TABS;')();
  const dal = { frost: store, audit: { log() {
    if (store.validationOnly) assert.fail('Validation must not persist an audit receipt');
  } } };
  const normaliseFrostBoard = actualNormalizer();
  const echoReceipts = createEchoReceiptService({
    getBoard: slug => store.getBoard(slug, { presentation: false }),
    repository: {
      get: () => assert.fail('Ordinary publication must not read an ECHO receipt'),
      set: () => assert.fail('Ordinary publication must not persist an ECHO receipt'),
    },
  });
  const writeLimiter = (_req, _res, next) => next();
  app.use('/api/frost/presentation', createFrostPresentationRouter({
    requireToken: requirePublisher, readEnabledWidgets: async () => [], writeLimiter,
  }));
  const interactiveAuth = new Function('requireAuth', 'verifyCsrfUnsafe', 'sessionGuard', 'requireChatMessageSaveAuth',
    extract(/function frostInteractiveAuth\(req, res, next\) \{[\s\S]*?\n\}/) + '\nreturn frostInteractiveAuth;')(
    requireAuth, writeLimiter, { isChatMessageSavePost: () => false }, requireAuth);
  app.use('/api/frost', interactiveAuth);
  const begin = serverSource.indexOf("app.post(['/api/frost/boards',");
  const end = serverSource.indexOf("\napp.post(\n  '/api/frost/knowledge/documents'", begin);
  assert(begin > 0 && end > begin);
  new Function('app', 'frostIngestLimiter', 'requireFrostToken', 'dal', 'FROST_STATIC_TABS',
    'COUNCIL_PERSONA_KEYS', 'normaliseFrostBoard', 'syncFrostBoardEmbedding', 'logger', 'communicationModule', 'productModules',
    'echoReceipts', 'boardContentHash',
    serverSource.slice(begin, end))(
    app, writeLimiter, requirePublisher, dal, staticTabs, keys, normaliseFrostBoard, async () => {
      assert(!store.validationOnly, 'Validation must not index content');
    }, logger,
    require('../lib/communicationModule'), { isEnabled: () => true }, echoReceipts, boardContentHash);
  const getBegin = serverSource.indexOf("app.get('/api/frost/boards',");
  const getEnd = serverSource.indexOf('\nfunction frostActionOwner', getBegin);
  assert(getBegin > 0 && getEnd > getBegin);
  new Function('app', 'requireAuth', 'dal', 'withCatalogActionItems', 'FROST_STATIC_TABS',
    'presentationBoardTabs', 'frostIngestToken', 'logger', 'require', 'communicationModule', 'productModules', 'frostBoardProducts', serverSource.slice(getBegin, getEnd))(
    app, requireAuth, dal, board => board, staticTabs, presentationBoardTabs, () => token, logger,
    name => {
      assert.equal(name, './lib/curatorPulse');
      return require('../lib/curatorPulse');
    }, require('../lib/communicationModule'), { isEnabled: () => true }, require('../public/js/frost/boardProducts'));
  app.use('/api/boards', createBoardFrameworkRouter({ store, requirePublisher, requireAuth,
    verifyCsrf: writeLimiter, writeLimiter, normaliseBoard: normaliseFrostBoard,
    indexBoard: async () => {}, audit() {}, logger }));
}

async function main() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  let server;
  try {
    await db.exec(read('migrate/schema.sql'));
    const store = actualStore(db), token = 'offline-presentation-contract-credential-0123456789';
    const keys = [...COUNCIL_PERSONA_KEYS];
    assert.equal((await store.agents({ includeHidden: true })).length, 0);
    assert.deepEqual(presentationCatalog([]).boards.personas, COUNCIL_PERSONA_KEYS);
    assert(!COUNCIL_PERSONA_KEYS.includes('scout'));
    const app = express();
    app.use(express.json());
    const requireAuth = (req, res, next) => req.headers['x-test-owner'] === 'fixture-owner'
      ? next() : res.status(401).json({ error: 'Unauthorized' });
    mountActualRoutes(app, store, keys, token, requireAuth);
    server = await new Promise(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const readBoard = async slug => {
      const response = await fetch(origin + '/api/boards/' + slug, { headers: { 'x-test-owner': 'fixture-owner' } });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control'), /private/);
      return (await response.json()).board;
    };
    const list = async query => (await (await fetch(origin + '/api/frost/boards' + query,
      { headers: { 'x-test-owner': 'fixture-owner' } })).json());
    const { registerPresentationTools } = await import(pathToFileURL(path.join(__dirname, '..',
      'integrations', 'openclaw', 'snfx-board-publisher', 'presentation.mjs')).href);
    const tools = {}, receipts = [];
    let posts = 0, corruptCount = false;
    let validationOnly = false;
    for (const name of ['upsertBoard', 'publications']) {
      const original = store[name];
      store[name] = function (...args) {
        assert(!validationOnly, `Validation must not call ${name}`);
        return original.apply(this, args);
      };
    }
    // Factory-context unit fixture only; real Gateway authority is qualified separately.
    const actor = { agentId: 'main', sessionKey: 'agent:main:offline-board-contract', assertInvocationCurrent() {} };
    registerPresentationTools({ registerTool(registration) {
      const tool = registration.create ? registration.create(actor) : registration;
      tools[tool.name] = tool;
    } }, { endpoint: origin + '/api/frost/boards', token, fetchImpl: async (url, init) => {
      assert.equal(url.origin, origin, 'The offline suite must never contact an external service');
      const response = await fetch(url, init);
      if (url.pathname === '/api/frost/boards') {
        posts++;
        const receipt = await response.clone().json();
        receipts.push(receipt);
        if (corruptCount) return Response.json({ ...receipt, accepted: String(receipt.accepted) });
      }
      return response;
    } });
    const canonical = ['nexus', 'daily-brief'];
    const invalidReceipt = ['keeper', 'source-coverage'];
    const corruptReceipt = ['forge', 'build-delivery'];
    const args = ([persona, boardId]) => ({ persona, boardId, title: 'Static contract note',
      summary: 'No external actions.', body_md: 'Disposable database only.',
      executive: { schema_version: 1, headline: 'Offline contract fixture', as_of: new Date(Date.now() - 1000).toISOString(),
        stale_after: new Date(Date.now() + 3600000).toISOString(), source_sections: [] } });
    const publish = id => tools.presentation_publish_board.execute('offline-tool-call', args(id));
    const slug = ([persona, id]) => `openclaw-${persona}-presentation-${id}`;

    const snapshot = async () => (await db.query('SELECT * FROM frost_boards ORDER BY slug')).rows;
    const beforeValidation = await snapshot();
    validationOnly = store.validationOnly = true;
    const validated = await tools.presentation_publish_board.execute('offline-validation', {
      ...args(canonical), validate_only: true,
    });
    assert.equal(validated.details.status, 'validated');
    assert.equal(validated.details.published, 0);
    assert.equal(receipts.at(-1).accepted, 0);
    assert.equal(receipts.at(-1).validated, 1);
    assert.equal(receipts.at(-1).results[0].action, 'validated');
    assert.deepEqual(await snapshot(), beforeValidation);
    await assert.rejects(tools.presentation_publish_board.execute('offline-invalid-validation', {
      ...args(canonical), validate_only: true,
      body_md: 'Invalid receipt\n<!-- athena:echo-receipt:v1\n{}\n-->',
    }), /did not confirm validation-only/);
    assert.equal(receipts.at(-1).rejected, 1);
    assert.deepEqual(await snapshot(), beforeValidation);
    const validationRequest = body => fetch(origin + '/api/frost/boards', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal((await validationRequest({ validate_only: 'true', boards: [] })).status, 400);
    assert.equal((await fetch(origin + '/api/frost/boards', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ validate_only: true, boards: [] }),
    })).status, 401);
    corruptCount = true;
    await assert.rejects(tools.presentation_publish_board.execute('offline-corrupt-validation', {
      ...args(canonical), validate_only: true,
    }), /did not confirm validation-only/);
    corruptCount = false;
    validationOnly = store.validationOnly = false;

    for (const retired of [['keeper', 'knowledge-browser'], ['pulse', 'quiet-weekly-review']]) {
      await db.query(`INSERT INTO frost_boards (slug, agent_key, title, body_md, checksum, metadata)
        VALUES ($1, $2, 'Historical fixture', 'Retained source evidence', $3, $4)`,
      [slug(retired), retired[0], 'a'.repeat(64), { trust_domain: 'private', fixture: 'retained' }]);
      const beforeRow = (await db.query('SELECT * FROM frost_boards WHERE slug=$1', [slug(retired)])).rows[0];
      const before = posts;
      await assert.rejects(publish(retired), /boardId|pulse_boards_refresh/);
      assert.equal(posts, before, 'Retired targets must not reach board ingest');
      assert.deepEqual((await db.query('SELECT * FROM frost_boards WHERE slug=$1', [slug(retired)])).rows[0], beforeRow);
      assert.equal((await readBoard(slug(retired))).body_md, 'Retained source evidence');
    }
    assert.equal((await publish(canonical)).details.status, 'persisted');
    const { revision, content_hash: contentHash, ...identity } = receipts.at(-1).results[0];
    assert.deepEqual(identity, { slug: slug(canonical),
      agent_key: 'nexus', visibility: 'private', action: 'created' });
    const savedCanonical = await store.getBoard(slug(canonical), { presentation: false });
    assert.equal(revision, new Date(savedCanonical.updated_at).toISOString());
    assert.match(contentHash, /^[a-f0-9]{64}$/);
    assert.equal(contentHash, boardContentHash(savedCanonical));
    assert.equal(receipts.at(-1).accepted, 1); assert.equal(receipts.at(-1).rejected, 0);
    validationOnly = store.validationOnly = true;
    await tools.presentation_publish_board.execute('offline-existing-validation', {
      ...args(canonical), summary: 'Validation must not replace the saved board.', validate_only: true,
    });
    assert.deepEqual(await store.getBoard(slug(canonical), { presentation: false }), savedCanonical);
    validationOnly = store.validationOnly = false;
    await assert.rejects(tools.presentation_publish_board.execute('offline-invalid-receipt', {
      ...args(canonical),
      body_md: args(canonical).body_md + '\n<!-- athena:echo-receipt:v1\n{}\n-->',
    }), /did not confirm/);
    assert.equal(receipts.at(-1).accepted, 0);
    assert.equal(receipts.at(-1).rejected, 1);
    assert.match(receipts.at(-1).errors[0].error, /one trailing ECHO receipt block/);
    assert.deepEqual(await store.getBoard(slug(canonical), { presentation: false }), savedCanonical,
      'The real receipt guard must reject a foreign transport without changing saved content');
    assert.equal((await readBoard(slug(canonical))).agent_key, 'nexus');
    assert.equal((await store.agents({ includeHidden: true })).length, 0, 'Persona lenses must not create worker/role rows');
    assert.equal((await fetch(origin + '/api/boards/' + slug(canonical))).status, 401);
    const absent = await fetch(origin + '/api/boards/definitely-absent', { headers: { 'x-test-owner': 'fixture-owner' } });
    assert.equal(absent.status, 404); assert.equal((await absent.json()).error, 'Board not found');

    // Reproduce the original committed-effect failure by removing only the Council key contribution.
    keys.splice(0);
    const beforeLegacy = posts;
    await assert.rejects(publish(invalidReceipt), /did not confirm/);
    assert.equal(posts, beforeLegacy + 1, 'An invalid receipt must not trigger an automatic replay');
    const legacyReceipt = receipts.at(-1);
    assert.equal(legacyReceipt.accepted, 1); assert.equal(legacyReceipt.rejected, 0);
    assert.equal(legacyReceipt.results[0].agent_key, null);
    assert.equal((await readBoard(slug(invalidReceipt))).agent_key, null);
    assert(!(await store.listBoards({ agentKey: 'keeper' })).some(board => board.slug === slug(invalidReceipt)),
      'Persona-filtered absence is the false-zero instrument, not proof of no committed effect');
    assert.equal((await store.publications(slug(invalidReceipt))).length, 1);
    keys.push(...COUNCIL_PERSONA_KEYS);
    assert.equal((await readBoard(slug(invalidReceipt))).agent_key, null,
      'Restoring source correctness must not silently repair or replay an existing publication');

    corruptCount = true;
    const beforeCorruption = posts;
    await assert.rejects(publish(corruptReceipt), /did not confirm/);
    assert.equal(posts, beforeCorruption + 1);
    assert.equal((await readBoard(slug(corruptReceipt))).agent_key, 'forge');
    corruptCount = false;

    await db.exec(`INSERT INTO frost_boards(slug, agent_key, title, pinned)
      SELECT 'bounded-list-' || n::text, 'grid', 'Capped-list control', TRUE FROM generate_series(1,201) AS n`);
    assert(!(await store.listBoards()).some(board => board.slug === slug(canonical)));
    assert.equal((await readBoard(slug(canonical))).agent_key, 'nexus',
      'An exact read must not inherit the catalogue pagination ceiling');
    const exactLookup = store.getBoard;
    try {
      store.getBoard = async id => (await store.listBoards()).find(board => board.slug === id) || null;
      await assert.rejects(readBoard(slug(canonical)),
        error => error instanceof assert.AssertionError && error.actual === 404 && error.expected === 200,
        'The exact-read measurement must reject a planted capped-list substitution');
    } finally {
      store.getBoard = exactLookup;
    }
    const all = await list(''), filtered = await list('?agent=grid');
    for (const response of [all, filtered]) {
      assert.equal(response.tabs.filter(tab => tab.key === 'nexus').length, 1);
      assert(response.tabs.some(tab => tab.key === 'grid'));
      assert(!response.tabs.some(tab => tab.key === 'scout'));
    }
    assert(!all.tabs.some(tab => tab.key === 'council-map'));
    await db.exec(`INSERT INTO frost_agents(key, name, visible, presentation)
      VALUES ('nexus', 'Configured name', TRUE, '{"visible":false}')`);
    assert(!(await list('')).tabs.some(tab => tab.key === 'nexus'), 'Fallback must not bypass a configured hidden role');
    await db.exec(`UPDATE frost_agents
      SET presentation='{"visible":true,"image_url":"/uploads/offline-avatar.png","accent_color":"#123456"}'
      WHERE key='nexus'`);
    const configured = (await list('')).tabs.filter(tab => tab.key === 'nexus');
    assert.equal(configured.length, 1); assert.equal(configured[0].name, 'Configured name');
    assert.equal(configured[0].image_url, '/uploads/offline-avatar.png');
    assert.equal(configured[0].accent_color, '#123456');
    assert.equal(configured[0].static, false);
    assert.equal((await readBoard(slug(invalidReceipt))).agent_key, null);
    const frost = { agentId: 'frost', sessionId: 'fixture-session',
      sessionKey: 'agent:frost:offline', assertInvocationCurrent() {} };
    const hook = { ...frost, runId: 'fixture-run', getPermissionMode: () => 'guarded' };
    let createTool;
    registerPresentationTools({ registerTool(registration) {
      const tool = registration.create ? registration.create(frost) : registration;
      if (tool.name === 'presentation_publish_board') createTool = tool;
    } }, { endpoint: origin + '/api/frost/boards', token });
    const input = { ...args(['grid', 'boundary-watch']), create_only: true };
    const invokeCreate = async value => {
      const prepared = await createTool.prepareBeforeToolCallParams(value, { toolCallId: 'create', hookContext: hook });
      return createTool.execute('create', createTool.finalizeBeforeToolCallParams(prepared, prepared));
    };
    const beforeCreate = await snapshot();
    const beforePublications = (await db.query('SELECT * FROM athena_board_publications ORDER BY id')).rows;
    await assert.rejects(invokeCreate(input), /HTTP 503/);
    const createRequest = (body, route = '/api/frost/boards/create-only') => fetch(origin + route, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
        'x-test-owner': 'fixture-owner' },
      body: JSON.stringify(body),
    });
    const attempts = [
      [{ create_only: true, boards: [{ slug: slug(canonical), body_md: 'Must not replace' }] }],
      [{ create_only: true, boards: [{ slug: slug(['grid', 'boundary-watch']) }],
        ownerApproved: true, runId: hook.runId }],
      [{ boards: [{ slug: slug(canonical), body_md: 'Must not replace' }] }, '/api/frost/boards/create-only/'],
      [{ create_only: false, boards: [{ slug: slug(canonical), body_md: 'Must not replace' }] },
        '/api/frost/boards/CREATE-ONLY'],
    ];
    for (const response of await Promise.all(attempts.map(([body, route]) => createRequest(body, route)))) {
      assert.equal(response.status, 503);
      assert.match((await response.json()).error, /authenticated owner approval/);
    }
    assert.deepEqual(await snapshot(), beforeCreate);
    assert.deepEqual((await db.query('SELECT * FROM athena_board_publications ORDER BY id')).rows,
      beforePublications);
    assert.equal((await fetch(origin + '/api/frost/boards/create-only', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ create_only: true, boards: [] }),
    })).status, 401, 'The machine route still requires the publisher credential');
    console.log('Frost presentation boards: real HTTP ingest/PostgreSQL/publisher receipts, exact authenticated reads, committed-error controls and persona tabs passed.');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
