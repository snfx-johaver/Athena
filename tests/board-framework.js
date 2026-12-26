'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const framework = require('../lib/boardFramework');
const { createBoardFrameworkRouter } = require('../lib/boardFrameworkRouter');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const schema = read('migrate/schema.sql');
const serverCode = read('server.js');
const roles = require('./fixtures/board-roles.json');
let checks = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => { checks++; console.log('  ok ' + name); });
}

function storeFor(db) {
  const source = read('migrate/dal.js').split('const frost = {')[1].split('\nconst frostActions =')[0];
  assert(source && source.includes('async upsertBoard'));
  const client = { query: (...args) => db.query(...args), release() {} };
  return new Function('getPool', 'boardFramework', 'createHash', 'return {' + source)(
    () => ({ query: client.query, connect: async () => client }), framework, crypto.createHash,
  );
}

function normalizer() {
  const slug = serverCode.match(/function frostSlug\(value\) \{[\s\S]*?\n\}/)[0];
  const normalize = serverCode.match(/function normaliseFrostBoard\(raw, knownTabKeys\) \{[\s\S]*?\n\}/)[0];
  return new Function('frostMarkdown', 'frostSynopsis', 'frostActions', 'catalogActionItems', 'frostExecutiveMetadata', 'frostHubTeam', 'frostBoardProducts',
    slug + '\n' + normalize + '\nreturn normaliseFrostBoard;')(
    require('../lib/frostMarkdown'), require('../lib/frostSynopsis'), require('../lib/frostActions'),
    require('../lib/frostBoardActionCatalog').catalogActionItems,
    require('../lib/frostExecutiveMetadata'), require('../lib/frostHubTeam'),
    require('../public/js/frost/boardProducts'),
  );
}

async function main() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  let http;
  try {
    await check('create-only publication atomically refuses existing and competing boards', async () => {
      const fresh = new PGlite({ extensions: { uuid_ossp } });
      try {
        await fresh.exec(schema);
        const store = storeFor(fresh);
        const board = { slug: 'fixture-create-only', agentKey: 'grid', title: 'Original',
          bodyMd: 'First publication', visibility: 'private' };
        const [first, second] = await Promise.all([
          store.upsertBoard(board, { createOnly: true }),
          store.upsertBoard({ ...board, title: 'Competitor', bodyMd: 'Must not replace' }, { createOnly: true }),
        ]);
        assert.equal([first, second].filter(Boolean).length, 1);
        const before = (await fresh.query('SELECT * FROM frost_boards WHERE slug = $1', [board.slug])).rows[0];
        const snapshots = (await fresh.query('SELECT count(*)::int AS count FROM athena_board_publications WHERE board_slug = $1',
          [board.slug])).rows[0].count;
        assert.equal(await store.upsertBoard({ ...board, bodyMd: 'Collision' }, { createOnly: true }), null);
        assert.deepEqual((await fresh.query('SELECT * FROM frost_boards WHERE slug = $1', [board.slug])).rows[0], before);
        assert.equal((await fresh.query('SELECT count(*)::int AS count FROM athena_board_publications WHERE board_slug = $1',
          [board.slug])).rows[0].count, snapshots);
        const updated = await store.upsertBoard({ ...board, bodyMd: 'Ordinary update' });
        assert.equal(updated.inserted, false);
        assert.equal((await fresh.query('SELECT body_md FROM frost_boards WHERE slug = $1', [board.slug])).rows[0].body_md,
          'Ordinary update');
      } finally {
        await fresh.close();
      }
    });
    await check('fresh ATHENA is empty on first boot and restart', async () => {
      const fresh = new PGlite({ extensions: { uuid_ossp } });
      try {
        await fresh.exec(schema);
        await fresh.exec(schema);
        for (const table of ['frost_agents', 'frost_boards', 'athena_board_publications']) {
          assert.equal((await fresh.query('SELECT COUNT(*)::int AS count FROM ' + table)).rows[0].count, 0);
        }
        assert.equal((await storeFor(fresh).boardSettings()).role_label, 'Roles');
      } finally {
        await fresh.close();
      }
    });
    await check('Work retirement purges current reports, snapshots and actions but preserves private and other roles', async () => {
      const fresh = new PGlite({ extensions: { uuid_ossp } });
      try {
        await fresh.exec(schema);
        await fresh.query("DELETE FROM athena_board_migrations WHERE key='private-only-council-v1'");
        const products = require('../public/js/frost/boardProducts');
        const retired = [];
        const retained = [];
        for (const role of ['sentinel', 'forge', 'keeper', 'aureus']) {
          for (const [index, metadata] of [
            { trust_domain: 'work' }, { producer: 'scout' }, { action_runtime: 'scout' },
            { runtime: 'scout' }, { publisher: 'frost-snfx-board-publisher' },
            { generator: 'publish-frost-boards' },
          ].entries()) {
            const slug = `${role}-historical-${index}`;
            retired.push(slug);
            await fresh.query('INSERT INTO frost_boards(slug,agent_key,body_md,metadata) VALUES ($1,$2,$3,$4)',
              [slug, role, 'Work report with embedded history', metadata]);
          }
          const slug = products.slug(role, products.definitions[role][0].id, 'private');
          retained.push(slug);
          await fresh.query('INSERT INTO frost_boards(slug,agent_key,body_md,metadata) VALUES ($1,$2,$3,$4)',
            [slug, role, 'Private report', { trust_domain: 'private', producer: 'openclaw' }]);
        }
        for (const slug of ['sentinel-status', 'sentinel-boundary-watch', 'scout-forge-repository-status',
          'scout-keeper-source-coverage', 'keeper-reflection-digest', 'aureus-ai-spend-work']) {
          retired.push(slug);
          await fresh.query('INSERT INTO frost_boards(slug,agent_key) VALUES ($1,$2)',
            [slug, slug.replace(/^scout-/, '').split('-')[0]]);
        }
        for (const role of ['atlas', 'hub', 'envoy', 'curator', 'grid', 'hearth']) {
          const slug = `retained-${role}`;
          retained.push(slug);
          await fresh.query('INSERT INTO frost_boards(slug,agent_key,metadata) VALUES ($1,$2,$3)',
            [slug, role, { producer: role === 'grid' ? 'openclaw' : 'scout' }]);
        }
        await fresh.query(`INSERT INTO frost_board_actions(board_slug,item_id,item_label,runtime,
          action_type,capability,authorization_mode,requested_by,idempotency_key,expires_at)
          VALUES ($1,'item','Historical feedback','scout','done','board.feedback','feedback','fixture','retired-action','2027-01-01')`,
        [retired[0]]);
        await fresh.query('INSERT INTO athena_board_publications(board_slug,snapshot) VALUES ($1,$2)',
          [retained[0], { agent_key: 'sentinel', slug: 'sentinel-old', metadata: { trust_domain: 'work' } }]);
        await fresh.exec(`CREATE TABLE embeddings (source_type TEXT, source_id UUID, content TEXT);
          INSERT INTO embeddings SELECT 'frost_board',id,body_md FROM frost_boards;
          INSERT INTO embeddings SELECT 'knowledge_document',id,'Keep source knowledge' FROM frost_boards;`);
        const before = (await fresh.query('SELECT * FROM frost_boards WHERE slug=ANY($1) ORDER BY slug', [retained])).rows;
        assert.equal((await fresh.query('SELECT COUNT(*)::int AS count FROM athena_board_publications WHERE board_slug=ANY($1)', [retired])).rows[0].count, retired.length);
        await fresh.exec(schema);
        assert.deepEqual((await fresh.query('SELECT * FROM frost_boards ORDER BY slug')).rows, before);
        assert.equal((await fresh.query('SELECT COUNT(*)::int AS count FROM frost_board_actions')).rows[0].count, 0);
        assert.equal((await fresh.query('SELECT COUNT(*)::int AS count FROM athena_board_publications')).rows[0].count, retained.length);
        assert.equal((await fresh.query("SELECT COUNT(*)::int AS count FROM embeddings WHERE source_type='frost_board'")).rows[0].count, retained.length);
        assert.equal((await fresh.query("SELECT COUNT(*)::int AS count FROM embeddings WHERE source_type='knowledge_document'")).rows[0].count, retained.length + retired.length);
        await fresh.exec(schema);
        assert.deepEqual((await fresh.query('SELECT * FROM frost_boards ORDER BY slug')).rows, before);
      } finally {
        await fresh.close();
      }
    });
    const legacySchema = schema.split('ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS presentation')[0];
    assert.notEqual(legacySchema, schema, 'Legacy schema extraction must remove framework columns');
    await db.exec(legacySchema);
    const store = storeFor(db);
    await check('legacy configuration and all 15 retained fingerprints survive schema replay; seven deleted boards stay absent', async () => {
      for (const role of roles) await db.query(
        `INSERT INTO frost_agents(key, role_key, name, tagline, image_url, accent_color, runtimes, visible, sort_order)
         VALUES ($1,$1,$2,'Custom description','/images/frost/custom.png','#123456',$3,false,77)`,
        [role.key, role.name, JSON.stringify(role.runtimes)],
      );
      const deleted = ['nexus-private-mandate', 'envoy-linkedin-prompt-drafts', 'atlas-linkedin-prompt-drafts',
        'aureus-mandate', 'pulse-mandate', 'envoy-work-mandate', 'envoy-private-mandate'];
      for (let index = 0; index < 22; index++) await db.query(
        `INSERT INTO frost_boards(slug, agent_key, body_md, checksum, published_at, updated_at, metadata)
         VALUES ($1,'grid',$2,$3,'2026-01-01','2026-01-02',$4)`,
        [index < 15 ? 'retained-' + index : deleted[index - 15], 'Distinct content ' + index,
          String(index).padStart(64, '0'), JSON.stringify({ producer: index < 10 ? 'openclaw' : 'scout' })],
      );
      for (const slug of deleted) await store.deleteBoard(slug);
      await db.exec(`INSERT INTO frost_board_actions(board_slug, board_checksum, item_id, item_label,
        runtime, agent_key, action_type, capability, authorization_mode, requested_by, idempotency_key, expires_at)
        VALUES ('retained-0','legacy-checksum','existing-item','Existing authorized feedback',
        'openclaw','grid','done','board.feedback','feedback','fixture-admin','legacy-action','2027-01-01')`);
      const before = (await db.query('SELECT * FROM frost_boards ORDER BY slug')).rows;
      const configBefore = (await db.query('SELECT * FROM frost_agents ORDER BY key')).rows;
      const actionsBefore = (await db.query('SELECT * FROM frost_board_actions ORDER BY id')).rows;
      const acceptance = require('../scripts/accept-board-migration');
      const baseline = await acceptance.snapshot(db, 15);
      await assert.rejects(acceptance.snapshot(db, 14), /Unexpected Board count/);
      for (const [table, field, value, original, where] of [
        ['frost_boards', 'body_md', 'Changed content', before.find(row => row.slug === 'retained-0').body_md, "slug='retained-0'"],
        ['frost_agents', 'name', 'Changed role', configBefore[0].name, `key='${configBefore[0].key}'`],
        ['frost_board_actions', 'error', 'Changed action', actionsBefore[0].error, "idempotency_key='legacy-action'"],
      ]) {
        try {
          await db.query(`UPDATE ${table} SET ${field}=$1 WHERE ${where}`, [value]);
          const mutated = await acceptance.snapshot(db, 15);
          assert.throws(() => acceptance.compare(baseline, mutated), /fingerprint changed/);
        } finally {
          await db.query(`UPDATE ${table} SET ${field}=$1 WHERE ${where}`, [original]);
        }
      }
      await db.exec(schema);
      await db.exec(schema);
      const upgraded = await acceptance.snapshot(db, 15);
      acceptance.compare(baseline, upgraded);
      const changed = structuredClone(upgraded);
      changed.tables.frost_boards[0].sha256 = 'f'.repeat(64);
      assert.throws(() => acceptance.compare(baseline, changed), /fingerprint changed/);
      for (const table of ['frost_agents', 'frost_board_actions']) {
        const missing = structuredClone(upgraded);
        missing.tables[table].pop();
        assert.throws(() => acceptance.compare(baseline, missing), /Row count changed|must not be empty/);
      }
      const originalFields = (after, old) => after.map((row, index) =>
        Object.fromEntries(Object.keys(old[index]).map(key => [key, row[key]])));
      assert.deepEqual(originalFields((await db.query('SELECT * FROM frost_boards ORDER BY slug')).rows, before), before);
      assert.deepEqual(originalFields((await db.query('SELECT * FROM frost_agents ORDER BY key')).rows, configBefore), configBefore);
      assert.deepEqual((await db.query('SELECT * FROM frost_board_actions ORDER BY id')).rows, actionsBefore);
      assert.equal(before.length, 15);
      assert.equal(before.filter(board => board.metadata.producer === 'openclaw').length, 10);
      assert.equal(before.filter(board => board.metadata.producer === 'scout').length, 5);
      assert.equal((await store.boardSettings()).role_label, 'Council');
      assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM frost_boards WHERE slug = ANY($1)', [deleted])).rows[0].count, 0);
      // Control: a genuinely reintroduced seed must be observable.
      await db.exec("INSERT INTO frost_boards(slug) VALUES ('pulse-mandate')");
      assert.equal((await db.query("SELECT slug FROM frost_boards WHERE slug='pulse-mandate'")).rows.length, 1);
      await assert.rejects(acceptance.snapshot(db, 16), /Deleted seed is present/);
      await store.deleteBoard('pulse-mandate');
    });
    await check('explicit legacy instance import fills missing roles once without changing existing configuration or boards', async () => {
      const { prepareRoles, importRoles } = require('../scripts/import-board-roles');
      const input = prepareRoles([{ key: 'legacy-import-control', name: 'Legacy role', visible: false,
        runtimes: ['openclaw'], tools: ['Existing declared tool'], presentation: { name: 'Admin name' } }]);
      assert.throws(() => prepareRoles([input[0], input[0]]));
      assert.equal(await importRoles(db, input), 1);
      assert.equal(await importRoles(db, prepareRoles([{ key: input[0].key, name: 'Changed by import' }])), 0);
      const saved = (await store.agents({ includeHidden: true })).find(role => role.key === input[0].key);
      assert.equal(saved.name, 'Admin name');
      assert.equal(saved.visible, false);
      assert.deepEqual(saved.runtimes, ['openclaw']);
      assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM frost_boards')).rows[0].count, 15);
    });

    await check('validation rejects malformed IDs, visibility, unsafe presentation and inferred execution grants', () => {
      assert.throws(() => framework.role({ id: 'unsafe id', name: 'Role' }));
      assert.throws(() => framework.role({ id: 'overview', name: 'Reserved' }));
      assert.throws(() => framework.role({ id: 'safe', name: 'Role', color: 'red;display:none' }));
      assert.throws(() => framework.role({ id: 'safe', name: 'Role', avatar: '//external.test/image' }));
      assert.throws(() => framework.presentation({ action_runtime: 'openclaw' }, 'role'));
      assert.throws(() => framework.presentation({ body_md: 'not report authoring' }, 'board'));
      assert.throws(() => framework.presentation({ sort_order: 10000 }, 'board'));
      assert.throws(() => framework.publication({ boardId: 'bad id' }));
      assert.equal(framework.role({ id: 'research', name: 'Research' }).visible, true);
      assert.equal(framework.effective({ presentation: { body_md: 'injected', title: 'Override' }, body_md: 'Original' }, 'board').body_md, 'Original');
    });

    const logs = [];
    const token = 'board-framework-test-credential-not-a-real-secret';
    let tokenConfigured = true;
    const requirePublisher = new Function('crypto', 'frostIngestToken', 'logger',
      serverCode.match(/function requireFrostToken\(req, res, next\) \{[\s\S]*?\n\}/)[0] + '; return requireFrostToken;')(
      crypto, () => tokenConfigured ? token : '', { security: (...args) => logs.push(args) },
    );
    const verifyCsrf = new Function('crypto', serverCode.match(/function verifyCsrf\(req, res, next\) \{[\s\S]*?\n\}/)[0] + '; return verifyCsrf;')(crypto);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (['valid', 'expired'].includes(req.headers['x-fixture-session'])) req.session = {
        authenticated: true, createdAt: Date.now() - (req.headers['x-fixture-session'] === 'expired' ? 25 * 60 * 60 * 1000 : 0),
        username: 'fixture-admin', csrfToken: 'fixture-csrf',
      };
      next();
    });
    app.use('/api/boards', createBoardFrameworkRouter({
      store, requirePublisher, requireAuth: require('../lib/sessionGuard').requireAuth, verifyCsrf,
      writeLimiter: (_req, _res, next) => next(), normaliseBoard: normalizer(),
      indexBoard: async () => {}, audit: (...args) => logs.push(args),
      logger: { error: (...args) => logs.push(args) },
    }));
    http = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const base = 'http://127.0.0.1:' + http.address().port + '/api/boards';
    const call = (url, body, headers = {}, method = body === undefined ? 'GET' : 'POST') =>
      fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const auth = { authorization: 'Bearer ' + token };
    const session = { 'x-fixture-session': 'valid', 'x-csrf-token': 'fixture-csrf' };
    const payload = require('./fixtures/athena-board-publication.json');

    await check('publisher and browser session/CSRF guards remain distinct and fail closed', async () => {
      assert.equal((await call('/publish', payload)).status, 401);
      assert.equal((await call('/publish', payload, session)).status, 401);
      assert.equal((await call('/publish', payload, { authorization: 'Bearer incorrect' })).status, 401);
      tokenConfigured = false;
      assert.equal((await call('/publish', payload, auth)).status, 503);
      tokenConfigured = true;
      assert.equal((await call('/admin/config')).status, 401);
      assert.equal((await call('/admin/config', undefined, auth)).status, 401);
      assert.equal((await call('/admin/config', undefined, { 'x-fixture-session': 'expired' })).status, 401);
      assert.equal((await call('/admin/roles', { id: 'test', name: 'Test' }, { 'x-fixture-session': 'valid' })).status, 403);
      assert.equal((await call('/missing/history')).status, 401);
      assert.equal((await call('/missing/history', undefined, session)).status, 404);
      assert.equal((await call('/publish', payload, auth)).status, 400, 'Unknown role is explicit, not orphaned');
      assert.ok(!JSON.stringify(logs).includes(token));
    });
    let savedId;
    await check('authorized publisher registers a role, publishes private default and upserts stable board ID with history', async () => {
      assert.equal((await call('/roles', { id: payload.roleId, name: 'Infrastructure' }, auth)).status, 200);
      const first = await call('/publish', payload, auth);
      assert.equal(first.status, 200);
      const saved = (await first.json()).board;
      savedId = saved.id;
      assert.equal(saved.visibility, 'private');
      const second = await call('/publish', { ...payload, content: '# Updated report\n\nNew measurement.' }, auth);
      assert.equal(second.status, 200);
      assert.equal((await second.json()).board.id, savedId);
      const history = await call('/' + payload.boardId + '/history', undefined, session);
      assert.equal(history.headers.get('cache-control'), 'no-store, private');
      const snapshots = (await history.json()).publications;
      assert.equal(snapshots.length, 2);
      assert.match(snapshots[0].body_html, /New measurement/);
      assert.match(snapshots[1].body_html, /Illustrative/);
      assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM frost_board_actions WHERE board_slug=$1', [payload.boardId])).rows[0].count, 0,
        'Publishing proposals never queues execution');
    });
    await check('admin role and board overrides survive publisher updates and restarts; history retention is bounded', async () => {
      assert.equal((await call('/admin/roles/' + payload.roleId, { name: 'Admin role', visible: false }, session, 'PUT')).status, 200);
      await call('/roles', { id: payload.roleId, name: 'Publisher role' }, auth);
      assert.equal((await store.agents({ includeHidden: true })).find(role => role.key === payload.roleId).name, 'Admin role');
      assert.ok(!(await store.agents()).some(role => role.key === payload.roleId));
      const result = await call('/admin/boards/' + payload.boardId, {
        presentation: { title: 'Admin title', visibility: 'private', sort_order: -5, status: 'attention' }, history_limit: 2,
      }, session, 'PUT');
      assert.equal(result.status, 200);
      for (let index = 0; index < 4; index++) assert.equal((await call('/publish', {
        ...payload, title: 'Publisher title', visibility: 'private', content: 'Run ' + index,
      }, auth)).status, 200);
      const board = await store.getBoard(payload.boardId);
      assert.equal(board.id, savedId);
      assert.equal(board.title, 'Admin title');
      assert.equal(board.visibility, 'private');
      assert.equal(board.sort_order, -5);
      assert.equal((await store.publications(payload.boardId)).length, 2);
      const before = await store.getBoard(payload.boardId);
      await db.exec(schema);
      assert.deepEqual(await store.getBoard(payload.boardId), before);
      assert.equal((await call('/admin/boards/' + payload.boardId, { presentation: {}, history_limit: 101 }, session, 'PUT')).status, 400);
      assert.equal((await call('/admin/settings', { role_label: 'My Council' }, session, 'PUT')).status, 200);
      await db.exec(schema);
      assert.equal((await store.boardSettings()).role_label, 'My Council');
    });
    await check('upgrading an existing board captures prior content on first publication without changing UUID/action identity', async () => {
      await db.exec("DELETE FROM athena_board_publications WHERE board_slug='retained-0'");
      const before = await store.getBoard('retained-0');
      const actionBefore = (await db.query("SELECT * FROM frost_board_actions WHERE board_slug='retained-0'")).rows;
      const normalized = normalizer()({ slug: 'retained-0', agent_key: 'grid', body_md: 'New report' }, new Set(['grid'])).board;
      await store.upsertBoard(normalized);
      const after = await store.getBoard('retained-0');
      assert.equal(before.id, after.id);
      assert.deepEqual((await db.query("SELECT * FROM frost_board_actions WHERE board_slug='retained-0'")).rows, actionBefore);
      const history = await store.publications('retained-0');
      assert.equal(history.length, 2);
      assert.equal(history[1].snapshot.body_md, before.body_md);
      assert.equal(history[0].snapshot.body_md, 'New report');
    });
    await check('all publication and presentation paths reject nonprivate reports; private history re-sanitizes Markdown', async () => {
      for (const visibility of ['public', 'authenticated']) {
        const id = 'visibility-' + visibility;
        const result = await call('/publish', { ...payload, boardId: id, visibility,
          content: '# Measured report\n\n<script>window.untrusted = true</script>' }, auth);
        assert.equal(result.status, 400);
        assert.match((await result.json()).error, /private/);
        assert.equal(await store.getBoard(id), null);
        assert.equal((await call('/admin/boards/' + payload.boardId, {
          presentation: { visibility }, history_limit: 2,
        }, session, 'PUT')).status, 400);
        assert.equal((await call('/publish', { ...payload, boardId: id,
          content: '# Measured report\n\n<script>window.untrusted = true</script>' }, auth)).status, 200);
        assert.equal((await call('/' + id + '/history')).status, 401);
        const history = (await (await call('/' + id + '/history', undefined, session)).json()).publications;
        assert.ok(history.length);
        assert.doesNotMatch(history[0].body_html, /<script>/i);
      }
      assert.equal((await call('/publish', { ...payload, content: {} }, auth)).status, 400);
      assert.equal((await call('/publish', { ...payload, metadata: [] }, auth)).status, 400);
      assert.equal((await call('/publish', { ...payload, visibility: 'everyone' }, auth)).status, 400);
    });
    await check('actual history renderer and loader preserve loading/error states, current/previous snapshots and request deduplication', async () => {
      const app = read('public/js/app.js');
      const extract = (name, async = false) => {
        const source = app.match(new RegExp('  ' + (async ? 'async ' : '') + 'function ' + name + '\\([^]*?\\n  \\}'));
        assert(source, name + ' missing');
        return source[0];
      };
      const state = { activeBoard: 'fixture', activeView: 'history', activeTab: 'infrastructure' };
      const escape = text => String(text).replaceAll('<', '&lt;');
      const renderer = new Function('frostState', 'escapeHtml', 'window',
        extract('frostPublicationHistory') + '; return frostPublicationHistory;')(state, escape, {
        SNFXTime: { dateTime: value => String(value) },
      });
      const board = { slug: 'fixture', checksum: 'abc' };
      assert.match(renderer(board), /Loading publication history/);
      state.publicationHistory = { fixture: { error: 'HTTP <failure>' } };
      assert.match(renderer(board), /HTTP &lt;failure>/);
      assert.match(renderer(board), /Retry history/);
      delete state.publicationHistory.fixture;
      let calls = 0;
      let renders = 0;
      const items = [{ received_at: '2026-01-01', body_html: '<p>Current report</p>' },
        { received_at: '2025-01-01', body_html: '<p>Previous report</p>' }];
      const loader = new Function('frostState', 'fetch', 'frostSetTab',
        extract('frostLoadPublicationHistory', true) + '; return frostLoadPublicationHistory;')(
        state, async () => { calls++; return { ok: true, json: async () => ({ publications: items }) }; },
        () => { renders++; },
      );
      await loader(board);
      await loader(board);
      assert.equal(calls, 1);
      assert.equal(renders, 1);
      assert.match(renderer(board), /Current publication/);
      assert.match(renderer(board), /Previous publication/);
      assert.match(renderer(board), /Previous report/);
      const runtime = new Function(extract('frostBoardRuntime') + '; return frostBoardRuntime;')();
      assert.equal(runtime({ metadata: { publisher: { id: 'monitor' } } }), '', 'Generic publisher must not be labelled Scout');
    });
    console.log(`Board framework: ${checks} checks passed (disposable PostgreSQL and HTTP; no production access)`);
  } finally {
    if (http) await new Promise((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
