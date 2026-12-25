'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const express = require('express');
const { requireAuth } = require('../lib/sessionGuard');
const {
  createWidgetLayoutRepository, createWidgetLayoutRouter, validateWidgetLayout,
  widgetAccountScope, microsoftWidgetOwner,
} = require('../lib/widgetLayout');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const copy = value => structuredClone(value);
const layout = (left = 3) => ({
  columns: { left, right: 2 },
  widgets: { clock: { rail: 'left', column: 2, order: 1, minimized: true, removed: false } },
});
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
let checks = 0;
async function check(name, fn) {
  await fn();
  checks++;
  console.log(`  ok  ${name}`);
}

class MemoryPool {
  rows = new Map();
  fail = false;
  async query(sql, params) {
    if (this.fail) throw new Error('Planted database failure');
    const [owner, value, expected] = params;
    const row = this.rows.get(owner);
    if (sql.startsWith('SELECT')) {
      assert.match(sql, /WHERE owner_id = \$1/);
      return { rows: row ? [copy(row)] : [] };
    }
    if (sql.startsWith('INSERT')) {
      assert.match(sql, /ON CONFLICT \(owner_id\) DO NOTHING RETURNING revision/);
      if (row) return { rows: [] };
      this.rows.set(owner, { revision: 1, layout: JSON.parse(value) });
      return { rows: [{ revision: 1 }] };
    }
    assert.match(sql, /WHERE owner_id = \$1 AND revision = \$3 RETURNING revision/);
    if (!row || row.revision !== expected) return { rows: [] };
    row.revision++;
    row.layout = JSON.parse(value);
    return { rows: [{ revision: row.revision }] };
  }
}

async function main() {
  const warn = console.warn;
  console.warn = (...args) => warn(...args.map(arg => arg instanceof Error ? arg.message : arg));
  const iconUrl = 'data:text/javascript;base64,' + Buffer.from(read('public/js/frost/resizeIcon.js')).toString('base64');
  const widgetIconUrl = 'data:text/javascript;base64,' + Buffer.from(read('public/js/frost/widgetIcons.js')).toString('base64');
  const floatingSource = read('public/js/frost/floatingWidgets.js').replace(
    /'\.\/resizeIcon\.js\?v=\d+'/,
    JSON.stringify(iconUrl),
  ).replace(/'\.\/widgetIcons\.js\?v=\d+'/, JSON.stringify(widgetIconUrl));
  const floatingUrl = 'data:text/javascript;base64,' + Buffer.from(floatingSource).toString('base64');
  const original = read('public/js/frost/widgetLayoutStore.js');
  const imports = original.match(/'\.\/floatingWidgets\.js\?v=\d+'/g);
  assert.equal(imports?.length, 1, 'floating module substitution must match exactly once');
  const calendarUrl = 'data:text/javascript;base64,' + Buffer.from(read('public/js/frost/calendarConfig.js')).toString('base64');
  const todoUrl = 'data:text/javascript;base64,' + Buffer.from(read('public/js/frost/todoConfig.js')).toString('base64');
  const contactsUrl = 'data:text/javascript;base64,' + Buffer.from(read('public/js/communication/contactsConfig.js')).toString('base64');
  const homeAutomationUrl = 'data:text/javascript;base64,' + Buffer.from(read('public/js/frost/homeAutomationConfig.js')).toString('base64');
  assert.equal(original.match(/'\.\/calendarConfig\.js\?v=\d+'/g)?.length, 1);
  assert.equal(original.match(/'\.\/todoConfig\.js\?v=\d+'/g)?.length, 1);
  const source = original.replace(imports[0], JSON.stringify(floatingUrl))
    .replace(/'\.\/calendarConfig\.js\?v=\d+'/, JSON.stringify(calendarUrl))
    .replace(/'\.\/todoConfig\.js\?v=\d+'/, JSON.stringify(todoUrl))
    .replace(/'\.\/homeAutomationConfig\.js\?v=\d+'/, JSON.stringify(homeAutomationUrl))
    .replace(/'\.\.\/communication\/contactsConfig\.js\?v=\d+'/, JSON.stringify(contactsUrl));
  const { createWidgetLayoutStore, validWidgetLayout, pulseWidgetLayout } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const serverSource = read('server.js');
  const csrfStart = serverSource.indexOf('function verifyCsrfUnsafe(');
  const csrfEnd = serverSource.indexOf('\n}', serverSource.indexOf('function verifyCsrf(', csrfStart)) + 2;
  assert.ok(csrfStart > 0 && csrfEnd > csrfStart);
  const csrf = new Function('crypto', 'CSRF_SAFE_METHODS', serverSource.slice(csrfStart, csrfEnd) + ';return verifyCsrfUnsafe;')(
    crypto, new Set(['GET', 'HEAD', 'OPTIONS']));
  const pool = new MemoryPool();
  const sessions = {
    a: { authenticated: true, username: 'original', userId: 'admin:11', csrfToken: 'fixture-token' },
    b: { authenticated: true, username: 'second', userId: 'admin:22', csrfToken: 'fixture-token' },
    legacy: { authenticated: true, username: 'original', csrfToken: 'fixture-token', save: done => done() },
    microsoft: { authenticated: true, username: 'legacy@example.test' },
    expired: { authenticated: true, userId: 'admin:11', createdAt: Date.now() - 25 * 3600000 },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = sessions[req.headers['x-fixture-session']] || {}; next(); });
  app.get('/api/auth/check', (req, res) => res.json({
    authenticated: Boolean(req.session.authenticated),
    accountScope: req.session.userId ? widgetAccountScope(req.session.userId) : null,
  }));
  app.use('/api/frost/widgets/layout', requireAuth, csrf, createWidgetLayoutRouter({
    pool,
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function api(account = 'a', method = 'GET', body, token = 'fixture-token') {
    const response = await fetch(base + '/api/frost/widgets/layout?owner_id=admin:22', {
      method, headers: { 'Content-Type': 'application/json', 'X-Fixture-Session': account, 'X-CSRF-Token': token },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, headers: response.headers, data: await response.json() };
  }
  const storage = () => {
    const values = new Map();
    return { values, getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
  };
  function client({ account = 'a', local = storage(), transport, timeoutMs = 5000, csrfToken = () => 'fixture-token' } = {}) {
    const states = [];
    const live = (url, options) => fetch(base + url, {
      ...options, headers: { ...options?.headers, 'X-Fixture-Session': account },
    });
    const store = createWidgetLayoutStore({
      storage: local, fetchImpl: transport ? (url, options) => transport(url, options, live) : live,
      csrfToken, timeoutMs, onStatus: state => states.push(state),
    });
    return { store, states, local, latest: () => states.at(-1) };
  }
  try {
    await check('Contacts named/default columns round-trip through account storage with strict widths and conflict detection', async () => {
      const { defaultColumns } = require('../public/js/communication/contactsConfig');
      const id = 'contacts-' + crypto.randomUUID();
      const value = { ...layout(), contacts: { columns: defaultColumns(), savedLayouts: [{ id, name: 'Compact', columns: [{ key: 'name', width: 200 }] }], defaultLayoutId: id } };
      assert.equal(validWidgetLayout(value), true);
      assert.deepEqual(validateWidgetLayout(value), value);
      const owner = client();
      await owner.store.load(); assert.equal(await owner.store.save(value), true);
      assert.deepEqual((await client().store.load()).layout, value);
      for (const columns of [[{ key: 'name', width: 47 }], [{ key: 'name', width: 801 }],
        [{ key: 'name', width: 100 }, { key: 'name', width: 150 }], [{ key: 'notes', width: 200 }],
        [{ key: 'unknown', width: 200 }]]) {
        const invalid = { ...value, contacts: { ...value.contacts, columns } };
        assert.equal(validWidgetLayout(invalid), false); assert.throws(() => validateWidgetLayout(invalid));
      }
      const first = client(), second = client();
      await first.store.load(); await second.store.load();
      const changed = copy(value); changed.contacts.columns[0].width = 300;
      assert.equal(await first.store.save(changed), true);
      assert.equal(await second.store.save(value), false);
      assert.deepEqual((await client().store.load()).layout.contacts, changed.contacts);
      pool.rows.clear();
    });
    await check('canonical widgets persist full spans and named layouts through API and reload', async () => {
      const { CATALOG } = require('../lib/widgetCatalog');
      const floating = { x: 25, y: 30, width: 640, height: 480 };
      const widgets = Object.fromEntries(
        CATALOG.map((item, index) => [item.id, {
          rail: item.defaultRail, column: index % 6, order: index,
          minimized: false, removed: false, span: 2, floating,
        }]),
      );
      widgets.clock.span = 'full';
      const savedId = `saved-${crypto.randomUUID()}`;
      const value = { columns: { left: 6, right: 6 }, widgets,
        savedLayouts: [{ id: savedId, name: 'Evening', subtitle: 'A focused view',
          columns: { left: 6, right: 6 }, widgets: copy(widgets) }],
        activeLayoutId: savedId };
      assert.equal(validWidgetLayout(value), true);
      assert.deepEqual(validateWidgetLayout(value), value);
      const account = client({ account: 'b' });
      await account.store.load();
      assert.equal(await account.store.save(value), true);
      const reloaded = client({ account: 'b' });
      assert.deepEqual((await reloaded.store.load()).layout, value);
      for (const id of CATALOG.map(item => item.id)) {
        for (const invalid of [{ ...floating, x: -1 }, { ...floating, width: 239 },
          { ...floating, height: 1201 }, { ...floating, width: 1401 },
          { ...floating, height: 300.5 }, { ...floating, extra: true }]) {
          const candidate = { ...value, widgets: { [id]: { ...value.widgets[id], floating: invalid } } };
          assert.equal(validWidgetLayout(candidate), false);
          assert.throws(() => validateWidgetLayout(candidate));
        }
        for (const span of [0, 7, '2', 'FULL', null]) {
          const candidate = { ...value, widgets: { [id]: { ...value.widgets[id], span } } };
          assert.equal(validWidgetLayout(candidate), false);
          assert.throws(() => validateWidgetLayout(candidate));
        }
      }
      const entry = value.widgets.clock;
      assert.throws(() => validateWidgetLayout({ ...value, widgets: { invented: entry } }));
      // Restore fixture isolation: subsequent API checks begin with no layouts.
      pool.rows.clear();
    });
    await check('strict canonical validation rejects corrupt columns, widgets and placement', () => {
      assert.deepEqual(validateWidgetLayout(layout()), layout());
      for (const value of [null, [], {}, { ...layout(), columns: { left: 7, right: 1 } },
        { ...layout(), widgets: { unknown: layout().widgets.clock } },
        { ...layout(), savedLayouts: [{ id: 'saved-invalid', name: 'Layout', subtitle: '',
          columns: { left: 6, right: 6 }, widgets: {} }] },
        { ...layout(), savedLayouts: Array.from({ length: 21 }, (_, index) => ({
          id: `saved-${crypto.randomUUID()}`, name: `Layout ${index}`, subtitle: '',
          columns: { left: 6, right: 6 }, widgets: {},
        })) },
        ...['column', 'order', 'minimized', 'removed', 'rail'].map(key => ({
          ...layout(), widgets: { clock: { ...layout().widgets.clock, [key]: 'invalid' } },
        }))]) assert.throws(() => validateWidgetLayout(value));
    });
    await check('unified pulse preserves and persists canonical placement or the first former card without duplicates', async () => {
      const site = { rail: 'left', column: 2, order: 3, minimized: false, removed: false };
      const service = { rail: 'right', column: 1, order: 4, minimized: true, removed: false };
      const pulse = { ...service, removed: true, span: 2,
        floating: { x: 20, y: 40, width: 520, height: 600 } };
      for (const [widgets, expected] of [
        [{ site, service, pulse }, { pulse }],
        [{ pulse, service, site }, { pulse }],
        [{ site, service }, { pulse: site }],
        [{ service }, { pulse: service }],
        [{ clock: site }, { clock: site }],
      ]) {
        assert.deepEqual(pulseWidgetLayout(widgets), expected);
        assert.deepEqual(validateWidgetLayout({ columns: { left: 3, right: 2 }, widgets }).widgets, expected);
        assert.deepEqual(pulseWidgetLayout(expected), expected, 'migration must be idempotent');
        const repository = createWidgetLayoutRepository(new MemoryPool());
        await repository.save('pulse-migration-fixture', 0, { columns: { left: 3, right: 2 }, widgets });
        assert.deepEqual((await repository.get('pulse-migration-fixture')).layout.widgets, expected);
      }
    });
    await check('six-column layouts validate and round-trip while seventh columns are rejected', async () => {
        const value = { columns: { left: 6, right: 6 },
          widgets: { clock: { rail: 'right', column: 5, order: 0, minimized: false, removed: false } } };
        assert.deepEqual(validateWidgetLayout(value), value);
        assert.equal(validWidgetLayout(value), true);
        assert.equal(validWidgetLayout({ ...value, columns: { left: 7, right: 6 } }), false);
        assert.equal(validWidgetLayout({ ...value,
          widgets: { clock: { ...value.widgets.clock, column: 6 } } }), false);
        const repository = createWidgetLayoutRepository(new MemoryPool());
        assert.deepEqual(await repository.save('six-column-owner', 0, value), { revision: 1 });
        assert.deepEqual((await repository.get('six-column-owner')).layout, value);
        const local = storage();
        let persisted = null;
        let revision = 0;
        const makeClient = () => createWidgetLayoutStore({
          storage: local, csrfToken: () => 'fixture-token',
          fetchImpl: async (url, options) => {
            if (url === '/api/auth/check') {
              return { ok: true, json: async () => ({ authenticated: true }) };
            }
            if (options?.method === 'PUT') {
              persisted = validateWidgetLayout(JSON.parse(options.body).layout);
              revision++;
            }
            return { ok: true, json: async () => ({
              accountScope: widgetAccountScope('six-column-owner'), revision, layout: persisted,
            }) };
          },
        });
        const first = makeClient();
        await first.load();
        assert.equal(await first.save(value), true);
        local.values.clear();
        assert.deepEqual((await makeClient().load()).layout, value);
        assert.throws(() => validateWidgetLayout({ ...value,
          widgets: { clock: { ...value.widgets.clock, column: 6 } } }));
    });
    await check('immutable identities are namespaced and opaque; Microsoft requires verified issuer and subject', () => {
      assert.match(widgetAccountScope('admin:11'), /^[a-f0-9]{64}$/);
      assert.notEqual(widgetAccountScope('admin:11'), widgetAccountScope('admin:22'));
      assert.throws(() => microsoftWidgetOwner({ email: 'admin@example.test' }));
      assert.notEqual(microsoftWidgetOwner({ iss: 'issuer', sub: 'one' }), microsoftWidgetOwner({ iss: 'issuer', sub: 'two' }));
      assert.match(serverSource, /req\.session\.userId = `admin:\$\{user\.id\}`/);
      assert.match(serverSource, /const userId = microsoftWidgetOwner\(payload\)/);
      assert.match(serverSource, /req\.session\.microsoftIdentity = \{ issuer: payload\.iss, subject: payload\.sub \}/);
    });
    await check('real auth/CSRF guards protect the production mount and route harness', async () => {
      assert.match(serverSource, /app\.use\('\/api\/frost\/widgets\/layout', requireAuth, verifyCsrfUnsafe, createWidgetLayoutRouter/);
      assert.equal((await api('none')).status, 401);
      assert.equal((await api('expired')).status, 401);
      assert.equal((await api('a', 'PUT', { layout: layout() }, '')).status, 403);
      assert.equal((await api('a', 'PUT', { layout: layout() }, 'wrong-token')).status, 403);
      assert.equal(pool.rows.size, 0);
    });
    await check('new instance layout is explicitly empty and response is private and uncached', async () => {
      const response = await api();
      assert.equal(response.status, 200);
      assert.deepEqual(response.data, { accountScope: widgetAccountScope('admin:11'), revision: 0, layout: null });
      assert.match(response.headers.get('cache-control'), /no-store/);
      assert.equal(response.headers.get('vary'), 'Cookie');
    });
    await check('legacy Sonos layout restores, saves and reloads as the unified Spotify widget', async () => {
      sessions.sonos = { authenticated: true, userId: 'admin:33', csrfToken: 'fixture-token' };
      const placement = { rail: 'left', column: 5, order: 4, minimized: true, removed: false,
        floating: { x: 10, y: 20, width: 400, height: 300 } };
      const stored = { columns: { left: 6, right: 6 }, widgets: { sonos: placement, ...layout().widgets } };
      pool.rows.set('instance', { revision: 9, layout: copy(stored) });
      try {
        const c = client({ account: 'sonos' });
        const restored = await c.store.load();
        const expected = { columns: stored.columns, widgets: { spotify: placement, ...layout().widgets } };
        assert.deepEqual(restored.layout, expected);
        assert.deepEqual(pool.rows.get('instance'), { revision: 9, layout: stored });
        const changed = copy(expected);
        changed.columns.left = 5;
        assert.equal(await c.store.save(changed), true);
        assert.deepEqual(pool.rows.get('instance'), { revision: 10, layout: changed });
        assert.deepEqual((await client({ account: 'sonos' }).store.load()).layout, changed);

        const spotify = { ...placement, rail: 'right', column: 1 };
        for (const widgets of [{ sonos: placement, spotify }, { spotify, sonos: placement }]) {
          assert.deepEqual(validateWidgetLayout({ columns: stored.columns, widgets }).widgets, { spotify });
        }
        assert.throws(() => validateWidgetLayout({ ...stored, widgets: { sonos: { ...placement, column: 6 } } }));
        assert.throws(() => validateWidgetLayout({ ...stored, widgets: { unknown: placement } }));
        const put = await api('sonos', 'PUT', {
          expectedAccountScope: widgetAccountScope('admin:33'), revision: 10, layout: stored,
        });
        assert.equal(put.status, 200);
        assert.deepEqual(pool.rows.get('instance'), { revision: 11, layout: expected });
        assert.deepEqual((await api('sonos')).data.layout, expected);
      } finally {
        pool.rows.delete('instance');
        delete sessions.sonos;
      }
    });
    await check('persisted retired HUB placements load without writes and normalize on a revision-checked save', async () => {
      const { CATALOG, normalizeEnabled } = require('../lib/widgetCatalog');
      const { defaultColumns } = require('../public/js/communication/contactsConfig');
      assert.equal(CATALOG.some(item => item.id === 'agent-hub'), false);
      assert.deepEqual(normalizeEnabled(['agent-hub', 'clock']), ['clock']);
      const savedId = `saved-${crypto.randomUUID()}`;
      const retained = { ...layout().widgets.clock, span: 'full', height: 360,
        floating: { x: 25, y: 30, width: 640, height: 480 } };
      const stored = {
        columns: { left: 6, right: 4 },
        widgets: { 'agent-hub': copy(retained), clock: retained },
        contacts: { columns: defaultColumns(), savedLayouts: [], defaultLayoutId: '' },
        savedLayouts: [{ id: savedId, name: 'Evening', subtitle: 'Retained preferences',
          columns: { left: 2, right: 3 },
          widgets: { clock: { ...retained, minimized: false }, 'agent-hub': copy(retained) } }],
        activeLayoutId: savedId,
      };
      const expected = copy(stored);
      delete expected.widgets['agent-hub'];
      delete expected.savedLayouts[0].widgets['agent-hub'];
      pool.rows.set('instance', { revision: 12, layout: copy(stored) });
      try {
        const response = await api();
        assert.equal(response.status, 200);
        assert.deepEqual(response.data, {
          accountScope: widgetAccountScope('admin:11'), revision: 12, layout: expected,
        });
        assert.deepEqual((await client().store.load()).layout, expected);
        assert.deepEqual((await api('b')).data.layout, expected);
        assert.deepEqual(validateWidgetLayout(expected), expected, 'normalization is idempotent');
        assert.deepEqual(pool.rows.get('instance'), { revision: 12, layout: stored }, 'reads do not rewrite storage');
        const body = { expectedAccountScope: widgetAccountScope('admin:11'), revision: 12, layout: stored };
        assert.equal((await api('b', 'PUT', body)).data.code, 'WIDGET_ACCOUNT_CHANGED');
        const stale = await api('a', 'PUT', { ...body, revision: 11 });
        assert.equal(stale.status, 409);
        assert.equal(stale.data.code, 'WIDGET_LAYOUT_CONFLICT');
        assert.equal(stale.data.revision, 12);
        assert.deepEqual(pool.rows.get('instance'), { revision: 12, layout: stored });
        const saved = await api('a', 'PUT', body);
        assert.equal(saved.status, 200);
        assert.equal(saved.data.revision, 13);
        assert.deepEqual(pool.rows.get('instance'), { revision: 13, layout: expected });
        assert.deepEqual((await client().store.load()).layout, expected);
        for (const entry of [null, { ...retained, column: 6 },
          { ...retained, floating: { x: 0, y: 0, width: 1, height: 1 } }]) {
          const legacy = copy(stored);
          legacy.widgets['agent-hub'] = entry;
          legacy.savedLayouts[0].widgets['agent-hub'] = entry;
          pool.rows.set('instance', { revision: 12, layout: copy(legacy) });
          const response = await api();
          assert.equal(response.status, 200, 'retired placement contents cannot prevent layout restoration');
          assert.deepEqual(response.data.layout, expected);
          assert.deepEqual(pool.rows.get('instance'), { revision: 12, layout: legacy });
        }
      } finally { pool.rows.clear(); }
    });
    await check('retirement compatibility still rejects malformed and unknown root or named placements', async () => {
      const savedId = `saved-${crypto.randomUUID()}`;
      const placement = layout().widgets.clock;
      for (const widgets of [
        { 'agent-hub': placement, clock: { ...placement, removed: 'false' } },
        { 'agent-hub': placement, invented: placement },
        { 'agent-hub-life': placement },
        { 'agent-scout': placement },
      ]) {
        for (const value of [
          { ...layout(), widgets },
          { ...layout(), savedLayouts: [{ id: savedId, name: 'Invalid', subtitle: '',
            columns: layout().columns, widgets }] },
        ]) {
          assert.throws(() => validateWidgetLayout(value), /Invalid widget placement:/);
          pool.rows.set('instance', { revision: 12, layout: copy(value) });
          try {
            assert.equal((await api()).status, 503);
            assert.equal((await api('a', 'PUT', {
              expectedAccountScope: widgetAccountScope('admin:11'), revision: 12, layout: value,
            })).status, 400);
            assert.deepEqual(pool.rows.get('instance'), { revision: 12, layout: value });
          } finally { pool.rows.clear(); }
        }
      }
    });
    await check('alternate credentials share one atomic layout and body/query cannot select a storage owner', async () => {
      const result = await api('a', 'PUT', {
        expectedAccountScope: widgetAccountScope('admin:11'), revision: 0, layout: layout(), owner_id: 'admin:22',
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.revision, 1);
      assert.deepEqual((await api('b')).data.layout, layout());
      assert.equal(pool.rows.has('admin:22'), false);
      assert.equal(pool.rows.has('admin:11'), false);
      assert.equal(pool.rows.has('instance'), true);
      assert.deepEqual((await api()).data.layout, layout());
      const alternate = client({ account: 'b' });
      await alternate.store.load();
      assert.equal(await alternate.store.save(layout(2)), true);
      assert.deepEqual((await client().store.load()).layout, layout(2));
      const original = client();
      await original.store.load();
      assert.equal(await original.store.save(layout()), true);
    });
    await check('renames and authenticated credential alternatives retain the shared workspace without user lookup', async () => {
      sessions.a.username = 'renamed';
      assert.deepEqual((await api()).data.layout, layout());
      assert.deepEqual((await api('legacy')).data.layout, layout());
      assert.equal(sessions.legacy.userId, undefined);
      assert.deepEqual((await api('microsoft')).data.layout, layout());
      const legacy = client({ account: 'legacy' });
      await legacy.store.load();
      assert.equal(await legacy.store.save(layout()), true);
    });
    await check('stale revision conflicts expose current revision without changing content', async () => {
      const result = await api('a', 'PUT', { expectedAccountScope: widgetAccountScope('admin:11'), revision: 0, layout: layout(1) });
      assert.equal(result.status, 409);
      assert.equal(result.data.code, 'WIDGET_LAYOUT_CONFLICT');
      assert.equal(result.data.revision, pool.rows.get('instance').revision);
      assert.deepEqual((await api()).data.layout, layout());
    });
    await check('account-switch precondition and malformed payloads reject before writes', async () => {
      const switched = await api('b', 'PUT', { expectedAccountScope: widgetAccountScope('admin:11'), revision: 1, layout: layout() });
      assert.equal(switched.status, 409);
      assert.equal(switched.data.code, 'WIDGET_ACCOUNT_CHANGED');
      for (const body of [{ revision: -1, layout: layout() }, { revision: 1, layout: {} }]) {
        assert.equal((await api('a', 'PUT', { ...body, expectedAccountScope: widgetAccountScope('admin:11') })).status, 400);
      }
    });
    await check('foreign expectedAccountScope cannot select an owner; planted owner-selection defect must fail', async () => {
      const body = { expectedAccountScope: widgetAccountScope('admin:22'), revision: 0, layout: layout() };
      const before = copy([...pool.rows]);
      assert.equal((await api('a', 'PUT', body)).status, 409);
      assert.deepEqual([...pool.rows], before);
      const original = read('lib/widgetLayout.js');
      const mutant = original
        .replace('body.expectedAccountScope !== sessionScope(req)', 'false')
        .replace('repository.save(layoutOwner, body.revision, layout)',
          "repository.save(body.expectedAccountScope === widgetAccountScope('admin:22') ? 'admin:22' : layoutOwner, body.revision, layout)");
      assert.notEqual(mutant, original);
      const module = { exports: {} };
      new Function('require', 'module', 'exports', mutant)(
        createRequire(path.join(__dirname, '..', 'lib', 'widgetLayout.js')), module, module.exports);
      const mutantPool = new MemoryPool();
      app.use('/planted-owner-defect', requireAuth, csrf, module.exports.createWidgetLayoutRouter({ pool: mutantPool }));
      await assert.rejects(async () => {
        const response = await fetch(base + '/planted-owner-defect', {
          method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Fixture-Session': 'a', 'X-CSRF-Token': 'fixture-token' },
          body: JSON.stringify(body),
        });
        assert.equal(response.status, 409, 'foreign scope must be rejected, not used to select an owner');
      }, assert.AssertionError);
      assert.deepEqual(mutantPool.rows.get('admin:22').layout, layout(), 'control exercised the planted cross-account write');
    });
    await check('repository recreated with the same database restores layout; schema uses normal boot block', async () => {
      assert.deepEqual((await createWidgetLayoutRepository(pool).get('instance')).layout, layout());
      const schema = read('migrate/schema.sql');
      const table = schema.indexOf('CREATE TABLE IF NOT EXISTS frost_widget_layouts');
      assert.ok(table > schema.indexOf('-- >>> FROST COMMAND CENTER'));
      assert.ok(table < schema.indexOf('-- <<< FROST COMMAND CENTER END'));
      assert.match(schema.slice(table, table + 400), /owner_id\s+VARCHAR\(255\) PRIMARY KEY/);
      assert.match(serverSource, /FROST COMMAND CENTER/);
    });
    await check('database read/write failures are 503, never empty or saved success', async () => {
      pool.fail = true;
      try {
        assert.equal((await api()).status, 503);
        assert.equal((await api('a', 'PUT', { expectedAccountScope: widgetAccountScope('admin:11'), revision: 1, layout: layout() })).status, 503);
      } finally { pool.fail = false; }
    });
    await check('fresh browser with cleared storage restores both columns and placement from account', async () => {
      const c = client();
      assert.deepEqual((await c.store.load()).layout, layout());
      assert.equal(c.local.values.size, 1);
      const another = client();
      assert.deepEqual((await another.store.load()).layout, layout());
    });
    await check('alternate logins reuse the shared layout instead of creating new defaults', async () => {
      assert.deepEqual((await client({ account: 'b' }).store.load()).layout, layout());
      assert.deepEqual((await client().store.load()).layout, layout());
      const frost = read('public/js/frost/Frost.js');
      assert.match(frost, /if \(!result\.layout \|\| result\.needsSave\) persistWidgetLayout\(\)/);
      assert.match(frost, /if \(!saved\) return;[^]*?localStorage\.removeItem\(WIDGET_LAYOUT_KEY\)/);
    });
    await check('same-turn changes coalesce; edits during an in-flight write serialize without losing latest', async () => {
      const gate = deferred();
      const started = deferred();
      const writes = [];
      const c = client({ transport: async (url, options, live) => {
        if (options.method === 'PUT') {
          writes.push(JSON.parse(options.body));
          if (writes.length === 1) { started.resolve(); await gate.promise; }
        }
        return live(url, options);
      } });
      await c.store.load();
      const saved = c.store.save(layout(1));
      c.store.save(layout(2));
      await started.promise;
      c.store.save(layout(3));
      assert.equal(writes.length, 1);
      assert.equal(writes[0].layout.columns.left, 2);
      assert.equal(c.latest().state, 'saving');
      gate.resolve();
      assert.equal(await saved, true);
      assert.equal(writes.length, 2);
      assert.equal(writes[1].revision, writes[0].revision + 1);
      assert.deepEqual((await api()).data.layout, layout(3));
      assert.equal(c.latest().state, 'saved');
    });
    await check('denied localStorage still saves durably to the account', async () => {
      const c = client({ local: { getItem() { throw new Error('Blocked'); }, setItem() { throw new Error('Blocked'); } } });
      await c.store.load();
      assert.equal(await c.store.save(layout(2)), true);
      assert.equal(c.latest().state, 'saved');
      assert.deepEqual((await client().store.load()).layout, layout(2));
    });
    await check('failed write preserves draft, never announces saved, and retry recovers latest', async () => {
      let fail = true;
      const c = client({ transport: (url, options, live) => {
        if (fail && options.method === 'PUT') throw new Error('Planted offline write');
        return live(url, options);
      } });
      await c.store.load();
      assert.equal(await c.store.save(layout(1)), false);
      assert.equal(c.latest().state, 'error');
      assert.equal(c.store.dirty, true);
      fail = false;
      const recovery = await c.store.load();
      assert.equal(recovery.needsSave, true);
      assert.deepEqual(recovery.layout, layout(1));
      assert.equal(await c.store.save(recovery.layout), true);
    });
    await check('failed write recovery works in memory even when localStorage is denied', async () => {
      let fail = true;
      const c = client({
        local: { getItem() { throw new Error('Blocked'); }, setItem() { throw new Error('Blocked'); } },
        transport: (url, options, live) => {
          if (fail && options.method === 'PUT') throw new Error('Offline');
          return live(url, options);
        },
      });
      await c.store.load();
      await c.store.save(layout(3));
      fail = false;
      const recovery = await c.store.load();
      assert.equal(recovery.needsSave, true);
      assert.deepEqual(recovery.layout, layout(3));
      assert.equal(await c.store.save(recovery.layout), true);
    });
    await check('offline restore uses account-scoped recovery without resetting columns', async () => {
      const local = storage();
      await client({ local }).store.load();
      const c = client({ local, transport: (url, options, live) => {
        if (url.endsWith('/layout')) throw new Error('Planted backend outage');
        return live(url, options);
      } });
      const result = await c.store.load();
      assert.equal(result.offline, true);
      assert.deepEqual(result.layout, layout(3));
      assert.equal(c.latest().state, 'error');
      const different = client({ account: 'b', local, transport: (url, options, live) => {
        if (url.endsWith('/layout')) throw new Error('Planted backend outage');
        return live(url, options);
      } });
      assert.equal((await different.store.load()).unavailable, true);
      assert.equal(different.store.accountScope, null);
    });
    await check('two tabs cannot overwrite each other; explicit reload retains rejected recovery copy', async () => {
      const a = client();
      const b = client();
      await a.store.load();
      await b.store.load();
      await a.store.save(layout(1));
      assert.equal(await b.store.save(layout(2)), false);
      assert.equal(b.latest().state, 'conflict');
      assert.equal((await b.store.load()).conflict, true);
      assert.equal(await b.store.save(layout(4)), false, 'Further edits remain local until the account conflict is resolved');
      assert.deepEqual((await client().store.load()).layout, layout(1), 'Local edits must not overwrite the newer account layout');
      assert.deepEqual((await client({ local: b.local }).store.load()).layout, layout(4), 'Further local edits survive reopening');
      const restored = await b.store.load({ discardRecovery: true });
      assert.deepEqual(restored.layout, layout(1));
      const cache = JSON.parse(b.local.getItem('frost-widget-account-v1:' + widgetAccountScope('admin:11') + ':conflict'));
      assert.equal(cache.pending, true);
      assert.deepEqual(cache.layout, layout(4));
      const fresh = await client({ local: b.local }).store.load();
      assert.deepEqual(fresh.layout, layout(1));
      assert.equal(fresh.conflict, undefined, 'explicit reload must remain resolved after reopening');
      assert.equal(await b.store.save(layout(3)), true);
      assert.equal(b.latest().state, 'saved');
    });
    await check('lost acknowledgement is reconciled despite JSONB object-key reordering', async () => {
      const c = client({ transport: async (url, options, live) => {
        const response = await live(url, options);
        if (options.method === 'PUT') throw new Error('Planted lost acknowledgement after commit');
        if (url.endsWith('/layout')) {
          const data = await response.json();
          if (data.layout) data.layout.widgets = Object.fromEntries(Object.entries(data.layout.widgets).reverse());
          return { ok: response.ok, json: async () => data };
        }
        return response;
      } });
      await c.store.load();
      const next = layout(2);
      next.widgets.weather = { ...next.widgets.clock, order: 2 };
      assert.equal(await c.store.save(next), false);
      const restored = await c.store.load();
      assert.deepEqual(restored.layout, next);
      assert.equal(restored.conflict, undefined);
      assert.equal(restored.needsSave, undefined);
      assert.equal(c.store.dirty, false);
    });
    await check('late reads after logout and writes from a changed credential session remain fenced', async () => {
      const gate = deferred();
      const started = deferred();
      const c = client({ transport: async (url, options, live) => {
        const response = await live(url, options);
        if (url.endsWith('/layout')) { started.resolve(); await gate.promise; }
        return response;
      } });
      const loading = c.store.load();
      await started.promise;
      c.store.reset();
      gate.resolve();
      assert.equal((await loading).cancelled, true);
      assert.equal(c.store.accountScope, null);
      const switching = client({ transport: (url, options, live) => options.method === 'PUT'
        ? fetch(base + url, { ...options, headers: { ...options.headers, 'X-Fixture-Session': 'b' } })
        : live(url, options) });
      const before = (await api()).data.layout;
      await switching.store.load();
      assert.equal(await switching.store.save(layout(2)), false);
      assert.equal(switching.latest().state, 'signed-out');
      assert.equal(switching.store.accountScope, null);
      assert.deepEqual((await api('b')).data.layout, before, 'A stale credential session cannot modify the shared layout');
    });
    await check('late save acknowledgement after reset cannot mark another account saved', async () => {
      const gate = deferred();
      const started = deferred();
      const c = client({ transport: async (url, options, live) => {
        const response = await live(url, options);
        if (options.method === 'PUT') { started.resolve(); await gate.promise; }
        return response;
      } });
      await c.store.load();
      const saving = c.store.save(layout(2));
      await started.promise;
      c.store.reset();
      gate.resolve();
      assert.equal(await saving, false);
      assert.notEqual(c.latest().state, 'saved');
      assert.equal(c.store.dirty, false);
    });
    await check('request deadline covers a hung JSON body, not just response headers', async () => {
      const c = client({ timeoutMs: 20, transport: async () => ({ ok: true, json: () => new Promise(() => {}) }) });
      assert.equal((await c.store.load()).unavailable, true);
      assert.match(c.latest().message, /timed out/);
    });
    await check('missing CSRF and malformed server data are visible errors rather than saved success', async () => {
      const c = client({ csrfToken: () => '' });
      await c.store.load();
      assert.equal(await c.store.save(layout(1)), false);
      assert.match(c.latest().message, /security token/);
      const bad = client({ transport: (url, options, live) => url.endsWith('/layout')
        ? Promise.resolve({ ok: true, json: async () => ({ accountScope: 'bad', revision: 0, layout: null }) })
        : live(url, options)         });
        await check('an asynchronously refreshed CSRF token can save a widget change', async () => {
          const c = client({ csrfToken: async () => 'fixture-token' });
          await c.store.load();
          assert.equal(await c.store.save(layout(2)), true);
          assert.equal(c.latest().state, 'saved');
        });
      assert.equal((await bad.store.load()).unavailable, true);
      assert.equal(bad.latest().state, 'error');
    });
    await check('UI gates restore and every edit route, exposes retry/conflict state, and fences account changes', () => {
      const frost = read('public/js/frost/Frost.js');
      assert.match(frost, /let widgetPreferencesReady = false/);
      assert.ok((frost.match(/if \(!widgetPreferencesReady\) return/g) || []).length >= 4);
      assert.match(frost, /event\.button !== 0 \|\| !widgetPreferencesReady/);
      assert.match(frost, /heading\.draggable = false/);
      assert.doesNotMatch(frost, /surface\.addEventListener\('dragstart'/);
      assert.match(frost, /if \(!pointerDrag \|\| pointerDrag\.id !== event\.pointerId\) return/);
      assert.match(frost, /token !== restoreGeneration/);
      assert.match(frost, /detail\.accountScope !== layoutStore\.accountScope/);
      assert.doesNotMatch(frost, /detail\.accountScope && layoutStore\.accountScope/);
      assert.match(frost, /layoutReload\.addEventListener\('click', \(\) => restoreWidgetPreferences\(true\)\)/);
      assert.doesNotMatch(frost, /Widgets - Not saved/);
      assert.match(read('public/js/app.js'), /authenticated: authed, accountScope/);
    });
    await check('actual layout status reports unsaved conflicts without locking widget controls or resolving recovery', () => {
      const frost = read('public/js/frost/Frost.js');
      const start = frost.indexOf('      onStatus({ state, message }) {');
      const end = frost.indexOf('\n      },', start);
      assert.ok(start > 0 && end > start, 'layout status callback must be extracted');
      const catalogButton = {
        disabled: false,
        attributes: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
        setAttribute(name, value) { this.attributes[name] = value; },
      };
      const columnStatus = {};
      const layoutRetry = {};
      const layoutReload = {};
      const editing = [];
      let label;
      const unexpectedWrite = () => assert.fail('status must not resolve or save a layout');
      const onStatus = new Function(
        'catalogButton', 'columnStatus', 'layoutRetry', 'layoutReload', 'setCatalogButtonLabel',
        'setWidgetEditing', 'clearAccountWidgets', 'restoreWidgetPreferences', 'persistWidgetLayout', 'localStorage',
        'renderLayoutMenu',
        `let layoutState; return ({ ${frost.slice(start, end + '\n      }'.length)} }).onStatus;`
      )(catalogButton, columnStatus, layoutRetry, layoutReload, value => { label = value; },
        enabled => editing.push(enabled), unexpectedWrite, unexpectedWrite, unexpectedWrite,
        { setItem: unexpectedWrite, removeItem: unexpectedWrite, clear: unexpectedWrite }, () => {});

      const message = 'A newer account layout exists. Your unsaved recovery copy is retained; reload the saved layout to continue.';
      onStatus({ state: 'conflict', message });
      assert.equal(label, 'Widgets: layout conflict');
      assert.match(catalogButton.title, /changes are kept locally because a newer account layout exists/);
      assert.equal(catalogButton.attributes['aria-label'], catalogButton.title);
      assert.equal(catalogButton.disabled, false, 'the existing catalogue launcher must remain available');
      assert.equal(catalogButton.attributes['aria-haspopup'], 'dialog');
      assert.equal(catalogButton.attributes['aria-expanded'], 'false', 'status must not open the catalogue');
      assert.equal(columnStatus.textContent, message);
      assert.equal(layoutReload.hidden, false, 'resolution stays in the existing catalogue');
      assert.equal(layoutRetry.hidden, true);
      assert.deepEqual(editing, [], 'A save conflict must not disable widget controls');

      for (const state of ['loaded', 'saving', 'saved', 'loading', 'error']) {
        onStatus({ state, message: state });
        assert.equal(label, 'Widgets');
        assert.equal(catalogButton.title, 'Open widget catalogue');
        assert.equal(catalogButton.attributes['aria-label'], 'Widget catalogue');
        assert.equal(layoutReload.hidden, true);
      }
      assert.deepEqual(editing, [], 'Save status must not change the editing gate');
    });
    await check('actual UI attaches before restoring layout and clears queued saves before credential changes', async () => {
      pool.rows.clear();
      pool.rows.set('instance', { revision: 100, layout: layout(3) });
      const second = layout(1);
      second.widgets.clock = { rail: 'right', column: 0, order: 0, minimized: false, removed: false };
      const frost = read('public/js/frost/Frost.js');
      const start = frost.indexOf("    const layoutRetry = document.createElement('button');");
      const end = frost.indexOf('\n    return {', frost.indexOf('    document.body.appendChild(scrim);', start));
      assert.ok(start > 0 && end > start);
      const events = {};
      const node = () => ({
        dataset: {}, style: {}, children: [], hidden: false, disabled: false, value: '',
        setAttribute() {}, addEventListener() {}, querySelectorAll: () => [],
        appendChild(child) { this.children.push(child); return child; },
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
        focus() {},
        classList: { toggle() {}, add() {}, remove() {} },
      });
      const heading = {};
      const widgetControl = { disabled: true };
      const panel = { isConnected: false, dataset: {}, querySelector: () => heading, querySelectorAll: () => [widgetControl], remove() { this.placement = null; } };
      const controls = { left: {}, right: {} };
      const local = storage();
      const gate = deferred();
      const started = deferred();
      let account = 'a';
      const writes = [];
      let agentResets = 0;
      let receiptClears = 0;
      const factory = options => createWidgetLayoutStore({
        ...options,
        fetchImpl: async (url, settings) => {
          if (settings.method === 'PUT') writes.push(account);
          const response = await fetch(base + url, { ...settings, headers: { ...settings.headers, 'X-Fixture-Session': account } });
          if (account === 'b' && url.endsWith('/layout') && settings.method !== 'PUT') { started.resolve(); await gate.promise; }
          return response;
        },
      });
      const ui = new Function('createWidgetLayoutStore', 'deps', `
        const { document, window, localStorage, panel, heading, controls, node, agentWidgets, visualWidgets, mediaWidgets } = deps;
        const nativeDataWidgets = mediaWidgets;
        const calendarWidget = { configure() {} };
        const homeAutomationWidgets = [];
        const homeAssistantWidget = { clear() {} };
        const pendingHomeAutomationPreferences = new Set();
        const microsoftTodoWidget = { configure() { return true; } };
        const pendingCommunicationPreferences = new Set();
        const activityWidgetLayout = deps.activityWidgetLayout;
        const pulseWidgetLayout = deps.pulseWidgetLayout;
        const nativeActivityEnabled = false, nativeRequestView = null;
        const actList = { replaceChildren() {} }, agentTasksList = { replaceChildren() {} }, agentTasksSummary = {};
        const agentTaskFlow = { reset() {} };
        const approvalReceiptView = { clear: deps.receiptCleared };
        let agentTasksGeneration = 0, agentTasksSnapshot = [], agentTasksAccountScope = null, clearAgentTasksButton = null;
        function refreshAgentTasks() {}
        const modes = { mode: 'command-center' };
        const columnStatus = node(), catalogButton = node(), catalogLabel = node(), catalogStatus = node();
        const catalogDialog = { insertBefore() {} }, catalogBody = { insertBefore() {} }, catalogBackdrop = { hidden: true };
        const columnSettings = { querySelector: selector => controls[selector.includes('"left"') ? 'left' : 'right'] };
        const widgetRegistry = new Map([['clock', panel]]);
        const layoutPicker = node(), layoutButton = node(), layoutMenu = node();
        const columnPreferences = { left: 6, right: 6 };
        const scrim = node(), surface = { style: { setProperty() {} } };
        panel.parentNode = surface;
        const floatingWidgets = { contains: () => false, release() {} };
        const widgetManager = { reconcile() { panel.placement = savedWidgetLayout.clock || { rail: 'left', column: 0 }; } };
        const WIDGET_LAYOUT_KEY = 'legacy-layout', WIDGET_COLUMNS_KEY = 'legacy-columns';
        let widgetPreferencesReady = false, savedWidgetLayout = {}, savedLayouts = [];
        let activeLayoutId = 'preset:balanced';
        function setWidgetMinimized(panel, value) { panel.minimized = value; }
        function reflowWidgetColumns() {}
        function syncMusic() {}
        function renderCatalog() {}
        ${read('public/js/frost/unifiCameraWidget.js').match(/export function defaultCameraFloatingGeometry[\s\S]*?\n\}/)[0].replace('export ', '')}
        function persistWidgetLayout() { queueWidgetPreferences(); }
        ${frost.slice(start, end)}
        return {
          get restoring() { return restoreTask; },
          get columns() { return {...columnPreferences}; },
          get widgets() { return savedWidgetLayout; },
          restore() { return restoreWidgetPreferences(); },
          edit() { columnPreferences.left = 2; return queueWidgetPreferences(); },
          get ready() { return widgetPreferencesReady; }
        };
      `)(factory, {
        pulseWidgetLayout,
        activityWidgetLayout: new Function(read('public/js/frost/nativeActivity.js').replace(/^export /gm, '')
          + '; return activityWidgetLayout;')(),
        agentWidgets: { start() {}, stop() { agentResets++; } },
        receiptCleared() { receiptClears++; },
        mediaWidgets: [{ clear() { agentResets++; } }, { clear() { agentResets++; } }],
        visualWidgets: { start() {}, stop() {} },
        node, panel, heading, controls, localStorage: { ...local, removeItem: key => local.values.delete(key) },
        document: {
          createElement: node,
          addEventListener: (name, listener) => { events[name] = listener; },
          body: { appendChild(child) { if (child === panel.parentNode) panel.isConnected = true; } },
        },
        window: { innerWidth: 1400, innerHeight: 900, snfxCsrfToken: () => 'fixture-token', addEventListener() {} },
      });
      assert.ok(ui.restoring, 'Initial restoration must start after attaching the detached chat panel');
      await ui.restoring;
      assert.equal(widgetControl.disabled, false);
      assert.equal(ui.columns.left, 3);
      assert.equal(panel.placement.column, 2);
      assert.equal(panel.minimized, true);
      ui.edit();
      account = 'b';
      pool.rows.set('instance', { revision: 101, layout: second });
      events['snfx-auth']({ detail: { authenticated: true, accountScope: widgetAccountScope('admin:22') } });
      assert.equal(receiptClears, 1, 'Account changes must clear receipt details');
      const defaultCamera = { rail: 'right', column: 0, order: 0, minimized: false, removed: false,
        floating: { x: 250, y: 40, width: 900, height: 720 } };
      assert.deepEqual(ui.widgets, { 'unifi-cameras': defaultCamera });
      assert.equal(ui.columns.left, 6);
      assert.equal(panel.placement.column, 0);
      assert.equal(panel.minimized, false);
      assert.equal(ui.ready, false);
      assert.equal(widgetControl.disabled, true);
      assert.ok(agentResets > 0, 'account switch must clear private agent snapshots');
      assert.equal(heading.draggable, false);
      await started.promise;
      assert.deepEqual(writes, []);
      assert.equal(ui.ready, false);
      gate.resolve();
      await ui.restoring;
      assert.equal(ui.ready, true);
      assert.deepEqual(ui.widgets, { ...second.widgets, 'unifi-cameras': defaultCamera });
      assert.equal(panel.placement.rail, 'right');
      assert.equal(pool.rows.get('instance').revision, 101);
      const newer = client({ account: 'b' });
      await newer.store.load();
      assert.equal(await newer.store.save(layout(4)), true);
      await ui.edit();
      assert.equal(ui.ready, true, 'An account save conflict must not freeze widget interactions');
      await ui.restore();
      assert.equal(ui.ready, true, 'Restoring a conflicting recovery copy must leave widget interactions enabled');
      assert.equal(ui.columns.left, 2, 'The local arrangement is retained rather than replaced by the newer account layout');
      panel.isConnected = false;
      const before = ui.widgets;
      events['snfx-auth']({ detail: { authenticated: true, accountScope: widgetAccountScope('admin:11') } });
      assert.strictEqual(ui.widgets, before, 'A disposed surface cannot restore an old account on later sign-in');
    });
  } finally {
    console.warn = warn;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  console.log(`\n${checks} widget persistence checks passed\n`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
