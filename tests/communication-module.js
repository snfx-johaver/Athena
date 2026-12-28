'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const communication = require('../lib/communicationModule');
const { routeRequirement } = require('../lib/productModuleRoutes');
const { normaliseKnowledgeDocument } = require('../lib/sharedKnowledge');
const { createCommunicationBridge } = require('../lib/communicationBridge');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
let passed = 0;
const check = async (name, run) => { await run(); console.log('  passed: ' + name); passed++; };

async function main() {
  await check('calendar preference changes serialize and preserve the newest selection', async () => {
    const { document, globals: { window } } = fixtureDom();
    window.dispatchEvent = () => {};
    window.addEventListener = () => {};
    window.removeEventListener = () => {};
    let layout = null, active = 0, peak = 0, onConfig;
    const store = {
      async load() {
        active++; peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active--;
        return { layout: layout && structuredClone(layout) };
      },
      async save(value) {
        active++; peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        layout = structuredClone(value); active--;
        return true;
      },
      reset() {},
    };
    const source = fs.readFileSync(path.join(__dirname, '..', 'public/js/communication/index.js'), 'utf8')
      .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
    const configuredView = new Function('document', 'window', 'createWidgetLayoutStore', 'CustomEvent',
      source + '\nreturn configuredView;')(document, window, () => store, class { constructor(type, data) { this.type = type; this.detail = data.detail; } });
    const view = await configuredView({}, { cancelled: false }, 'calendar', 'calendar', async options => {
      onConfig = options.onConfig;
      return { element: document.createElement('div'), configure() {}, clear() {} };
    });
    const first = { accountIds: ['first'], view: 'list' };
    const pending = onConfig(first);
    first.accountIds[0] = 'mutated';
    await Promise.all([pending, onConfig({ accountIds: ['second'], view: 'month' })]);
    assert.equal(peak, 1);
    assert.deepEqual(layout.widgets.calendar.calendar, { accountIds: ['second'], view: 'month' });
    view.clear();
  });
  function adminView(file, name) {
    const source = ['frost/widgetIcons.js', 'communication/adminUi.js', 'communication/' + file]
      .map(value => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', value), 'utf8'))
      .join('\n').replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
    return new Function(source + '\nreturn ' + name + ';')();
  }
  await check('compact native setup keeps failed checks visible and never rewrites grants on load', async () => {
    const { document } = fixtureDom();
    const host = document.createElement('main'); document.body.append(host);
    const requests = [];
    const mount = adminView('providersAdmin.js', 'mountCommunicationProvidersAdmin');
    const view = await mount(host, {
      headers: async () => ({ 'X-CSRF-Token': 'fixture-csrf' }), confirm: () => true,
      fetch: async (url, init) => {
        requests.push({ url, input: JSON.parse(init.body) });
        if (url.endsWith('/calls')) return new Response(JSON.stringify({ source: 'frost-calls', ready: false,
          checks: [{ ok: false, message: 'Fixture webhook requires setup' }] }));
        if (url.endsWith('/get')) return new Response(JSON.stringify({ source: 'communications-settings',
          revision: 'fixture-revision', configured: true, signalRead: true, whatsappRead: false,
          signalSend: false, whatsappSend: false, callerCount: 1, signalSourceCount: 1,
          signalRecipientCount: 0, workerRootCount: 0, draftCount: 0 }));
        return new Response(JSON.stringify({ message: 'Fixture stale grant' }), { status: 409 });
      },
    });
    await check('effect review requires an explicit decision and never resends', async () => {
      const { document, globals: { window } } = fixtureDom();
      window.location = { origin: 'https://fixture.invalid' };
      const host = document.createElement('main'); document.body.append(host);
      const row = { action_id: '00000000-0000-4000-8000-000000000101', state: 'unknown',
        tool: 'messaging.send', version: 'fixture-version' };
      const requests = [];
      const source = fs.readFileSync(path.join(__dirname, '../public/js/communication/effectsAdmin.js'), 'utf8')
        .replace(/^export /gm, '');
      const mount = new Function('window', source + '\nreturn mountEffectsAdmin;')(window);
      let resolved = false;
      mount(host, { headers: async () => ({ 'X-CSRF-Token': 'fixture' }), fetch: async (url, init) => {
        requests.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
        if (url.startsWith('/api/admin/communication/effects?')) return new Response(JSON.stringify({ effects: resolved ? [] : [row] }));
        if (url.endsWith('/resolve')) { resolved = true; return new Response(JSON.stringify({ effect: {} })); }
        return new Response(JSON.stringify({ configured: false }));
      } });
      await settle();
      assert.equal(requests.filter(item => item.method === 'POST').length, 0, 'Mounting never performs a mutation');
      const form = host.querySelectorAll('form').find(item => item.textContent.includes('Resolve effect'));
      const note = form.querySelector('textarea'), decision = form.querySelector('select');
      const checkbox = form.querySelector('input');
      note.value = 'Verified provider'; decision.value = 'failed';
      form.fire('submit'); await settle();
      assert.equal(requests.filter(item => item.method === 'POST').length, 0);
      checkbox.checked = true; form.fire('submit'); await settle();
      const writes = requests.filter(item => item.method === 'POST');
      assert.equal(writes.length, 1);
      assert.equal(writes[0].url, `/api/admin/communication/effects/${row.action_id}/resolve`);
      assert.equal(writes[0].body.confirmation, 'I VERIFIED THIS EFFECT IS NOT RUNNING');
      assert.equal(writes[0].body.note, 'Verified provider');
      assert.match(host.textContent, /No locked effects/);
    });
    await check('legacy To Do has its own one-time scoped credential rotation control', async () => {
      const { document, globals: { window } } = fixtureDom();
      window.location = { origin: 'https://fixture.invalid' };
      const host = document.createElement('main'); document.body.append(host);
      const source = fs.readFileSync(path.join(__dirname, '../public/js/communication/effectsAdmin.js'), 'utf8')
        .replace(/^export /gm, '');
      const mount = new Function('window', source + '\nreturn mountEffectsAdmin;')(window);
      const requests = [];
      mount(host, { headers: async () => ({ 'X-CSRF-Token': 'fixture' }), fetch: async (url, init) => {
        requests.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
        if (url.endsWith('/effects')) return new Response(JSON.stringify({ effects: [], hasMore: false }));
        return new Response(JSON.stringify(init.method === 'POST'
          ? { token: 'fixture-only-token', warning: 'Shown once.' } : { configured: false }));
      } });
      await settle();
      const form = host.querySelectorAll('form').find(item => item.textContent.includes('Rotate todo credential'));
      assert.ok(form, 'To Do rotation appears alongside the other scoped controls');
      const confirmation = form.querySelector('input'), result = form.querySelector('textarea');
      confirmation.value = 'ROTATE TODO EFFECTS BRIDGE';
      form.fire('submit'); await settle();
      const writes = requests.filter(item => item.method === 'POST');
      assert.equal(writes.length, 1);
      assert.equal(writes[0].url, '/api/admin/communication/bridge/effects/todo/rotate');
      assert.deepEqual(writes[0].body, { confirmation: 'ROTATE TODO EFFECTS BRIDGE' });
      assert.deepEqual(JSON.parse(result.value), {
        effectsBaseUrl: 'https://fixture.invalid', effectsBearer: 'fixture-only-token',
      });
    });
    assert.equal(requests.length, 2, 'mount performs only the existing read-only status requests');
    assert.equal(host.querySelectorAll('button').every(button => button.classList.contains('btn')), true);
    const checks = host.querySelectorAll('details').find(details => details.querySelector('summary')?.textContent === 'Setup checks');
    assert.equal(checks.open, true, 'configuration failures must not disappear into closed help');
    assert.match(checks.textContent, /Fixture webhook requires setup/);
    const grant = host.querySelectorAll('details').find(details => details.querySelector('summary')?.textContent === 'Edit authorization');
    assert.equal(!!grant.open, false, 'replacement controls start collapsed');
    const fields = grant.querySelectorAll('textarea');
    fields[0].value = '[]';
    const replace = host.querySelector('[aria-label="Replace grant"]');
    replace.fire('click'); await settle();
    assert.equal(requests.length, 3);
    assert.equal(requests[2].input.expectedRevision, 'fixture-revision');
    assert.equal(requests[2].input.confirmation, 'REPLACE PRIVATE MESSAGING GRANT');
    assert.equal(replace.disabled, true, 'an unconfirmed replacement requires a fresh read before retry');
    assert.match(host.textContent, /Fixture stale grant.*no automatic retry/);
    view.stop();
  });
  await check('installation is idempotent, authenticated and preserves existing section objects and content', async () => {
    const existing = { id: 'custom', template: 'html', body: 'Existing content', sortOrder: 3 };
    const once = communication.addCommunicationSections({ sections: [existing], title: 'Unchanged' });
    assert.equal(once.sections[0], existing);
    assert.equal(once.title, 'Unchanged');
    assert.equal(once.sections.length, 2);
    assert.equal(once.sections.slice(1).every(section => section.authOnly && section.visible), true);
    assert.deepEqual(communication.addCommunicationSections(once), once);
    assert.throws(() => communication.addCommunicationSections({ sections: Array.from({ length: 30 }, (_, id) => ({ id })) }), /maximum/);
  });
  await check('legacy workspace pages group under Communication without changing stored content or unrelated navigation', async () => {
    const root = { id: 'personal', template: 'communication', visible: true };
    const calendar = { id: 'agenda', template: 'communication-calendar', label: 'My agenda', visible: true };
    const contacts = { id: 'people', template: 'communication-contacts', visible: false };
    const unrelated = { id: 'custom', template: 'text', visible: true };
    const pages = [unrelated, calendar, root, contacts], before = JSON.stringify(pages);
    const grouped = communication.groupSections(pages);
    assert.deepEqual(grouped.map(page => page.id), ['custom', 'personal']);
    assert.equal(grouped[0], unrelated);
    assert.equal(grouped[1].communicationSections.find(page => page.template === calendar.template).label, 'My agenda');
    assert.equal(grouped[1].communicationSections.some(page => page.template === contacts.template), false);
    assert.equal(JSON.stringify(pages), before);
    assert.deepEqual(communication.groupSections([root])[0].communicationSections.map(page => page.label),
      ['Calendar', 'To Do', 'Messaging', 'Calls', 'Contacts', 'Email', 'Search / History']);
    assert.equal(communication.addCommunicationSections({ sections: pages }).sections.length, pages.length);
  });
  await check('Communication top tabs keep views and task drafts mounted, support keyboard navigation and clean up on sign-out', async () => {
    const dom = fixtureDom(), { document } = dom, { window } = dom.globals;
    const events = new EventTarget();
    window.addEventListener = events.addEventListener.bind(events);
    window.dispatchEvent = events.dispatchEvent.bind(events);
    document.querySelectorAll = document.body.querySelectorAll.bind(document.body);
    document.querySelector = document.body.querySelector.bind(document.body);
    window.SNFXCommunication = communication;
    window._snfxSections = communication.groupSections([{ id: 'personal', template: 'communication', visible: true }]);
    const host = document.createElement('div');
    host.className = 'custom-body--communication'; host.id = 'personal-body'; document.body.append(host);
    const reports = document.createElement('div'); reports.setAttribute('data-communication-reports', '');
    reports.textContent = 'Existing personal reports'; host.append(reports);
    const views = new Map(), factories = {};
    for (const type of ['calendar', 'todo', 'messaging', 'calls', 'contacts', 'email', 'history']) {
      factories[type] = options => {
        const element = document.createElement('div'), draft = document.createElement('input');
        element.append(draft);
        const view = { element, draft, options, starts: 0, stops: 0, active: false,
          start() { if (!view.active) { view.active = true; view.starts++; } },
          stop() { view.active = false; view.stops++; },
          clear() { this.stop(); },
          conversationChanged() { view.conversationChanges = (view.conversationChanges || 0) + 1; },
          prepareTaskDraft(value) { draft.value = value.title; return { ok: true }; } };
        views.set(type, view); return view;
      };
    }
    const file = fs.readFileSync(path.join(__dirname, '..', 'public/js/communication/index.js'), 'utf8');
    const source = file.replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '')
      .replace(/const factories = \{[^]*?\n\};/, 'const factories = testFactories;');
    assert.notEqual(source, file);
    const api = new Function('document', 'window', 'testFactories', 'createCalendarWidget', 'createWidgetLayoutStore',
      source + '\nreturn {mountCommunicationSections,clearCommunicationSections,showCommunicationView};')(
      document, window, factories, factories.calendar, () => ({ load: async () => ({}), reset() {} }));
    api.mountCommunicationSections({ authenticated: true, enabled: true });
    await settle();
    host.querySelector('.custom-body--communication-todo').scrollIntoView = () => {};
    const buttons = host.querySelectorAll('[role="tab"]');
    assert.deepEqual(buttons.map(button => button.textContent),
      ['Daily Brief & Tasks', 'Calendar', 'To Do', 'Messaging', 'Calls', 'Contacts', 'Email', 'Search / History']);
    assert.equal(host.contains(reports), true);
    assert.equal([...views.values()].every(view => view.starts === 0), true);
    window.dispatchEvent(new Event('snfx:native-conversation-changed'));
    assert.equal(views.get('messaging').conversationChanges, 1);
    const calendarButton = buttons[1], todoButton = buttons[2];
    calendarButton.fire('click'); await settle();
    assert.equal(views.get('calendar').starts, 1);
    assert.equal(calendarButton.getAttribute('aria-selected'), 'true');
    assert.equal(host.querySelector('[data-communication-panel="calendar"]').hidden, false);
    views.get('calendar').draft.value = 'Unsaved appointment';
    calendarButton.fire('keydown', { key: 'ArrowRight' }); await settle();
    assert.equal(document.activeElement, todoButton);
    assert.equal(todoButton.getAttribute('aria-selected'), 'true');
    assert.equal(host.querySelector('[data-communication-panel="calendar"]').hidden, true);
    assert.equal(views.get('calendar').stops, 0, 'Tab switches must not clear provider drafts');
    api.showCommunicationView(host, 'calendar');
    assert.equal(views.get('calendar').draft.value, 'Unsaved appointment');
    assert.equal(views.get('calendar').starts, 1);
    buttons[3].fire('click');
    views.get('messaging').options.onCreateTodo({ title: 'Review this message' });
    assert.equal(todoButton.getAttribute('aria-selected'), 'true');
    assert.equal(views.get('todo').draft.value, 'Review this message');
    const app = fs.readFileSync(path.join(__dirname, '..', 'public/js/app.js'), 'utf8');
    assert.match(app, /const sections = window\.SNFXCommunication\.groupSections\(requireContentSections\(content\)\)/);
    const renderer = app.match(/^  function frostRenderCommunication\(container, data\) \{[^]*?^  \}/m)?.[0];
    assert(renderer, 'Execute the shipped board refresh renderer');
    Object.defineProperty(host, 'innerHTML', { set() { this.replaceChildren(); } });
    const calls = [];
    const state = { surfaceSelections: { communication: { activeBoard: 'openclaw-nexus-presentation-communication',
      activeView: 'history' } } };
    const renderReports = new Function('document', 'window', 'frostState', 'frostWireBoardEvents', 'frostSetTab',
      renderer + '\nreturn frostRenderCommunication;')(document, window, state, () => {}, (...args) => calls.push(args));
    const obsolete = { agent_key: 'nexus', slug: 'openclaw-nexus-presentation-communication', metadata: {} };
    const brief = { agent_key: 'nexus', slug: 'openclaw-nexus-presentation-daily-brief', metadata: {} };
    renderReports(host, { boards: [obsolete, brief] });
    assert.deepEqual(calls.at(-1), ['nexus', brief.slug, 'executive', { updateUrl: false, surface: 'communication' }]);
    state.surfaceSelections.communication = { activeBoard: brief.slug, activeView: 'history' };
    renderReports(host, { boards: [obsolete, brief] });
    assert.deepEqual(calls.at(-1), ['nexus', brief.slug, 'history', { updateUrl: false, surface: 'communication' }]);
    assert.doesNotMatch(reports.innerHTML, /communication-board-tabs|data-fcc-board/);
    assert.equal(host.querySelectorAll('[role="tab"]').length, 8, 'Report refresh cannot replace workspace tabs');
    assert.equal(host.contains(views.get('todo').draft), true, 'Report refresh cannot discard task drafts');
    assert.equal(views.get('todo').draft.value, 'Review this message');
    todoButton.fire('keydown', { key: 'End' });
    assert.equal(buttons.at(-1).getAttribute('aria-selected'), 'true');
    buttons.at(-1).fire('keydown', { key: 'Home' });
    assert.equal(buttons[0].getAttribute('aria-selected'), 'true');
    api.mountCommunicationSections({ authenticated: true, enabled: true });
    assert.equal(host.querySelectorAll('[role="tab"]').length, 8);
    api.mountCommunicationSections({ authenticated: false, enabled: true });
    window.dispatchEvent(new Event('snfx:native-conversation-changed'));
    assert.equal(views.get('messaging').conversationChanges, 1, 'Sign-out removes native conversation listeners');
    assert.equal([...views.values()].every(view => view.stops > 0), true);
    assert.equal(api.showCommunicationView(host, 'calendar'), false);
  });
  await check('the module gate covers direct, native and widget adapters without withdrawing unrelated services', async () => {
    for (const pathname of ['/api/communication/calendar', '/api/communication/native/mail',
      '/api/frost/communication/todo', '/api/frost/calls', '/api/communication/accounts']) {
      assert.deepEqual(routeRequirement({ path: pathname, method: 'POST' }), { id: 'communication' });
    }
    assert.deepEqual(routeRequirement({ path: '/api/admin/communication/accounts', method: 'GET' }),
      { id: 'communication', installedOnly: true });
    for (const pathname of ['/api/auth/apple/config', '/api/frost/chat', '/api/frost/keeper']) {
      assert.equal(routeRequirement({ path: pathname, method: 'GET' }), null);
    }
  });
  await check('retired Nexus knowledge cannot be republished while other work roles and personal Nexus remain available', async () => {
    const document = { source_key: 'personal-source', content: 'Synthetic source document', agent_key: 'nexus' };
    assert.match(normaliseKnowledgeDocument(document, 'scout').error, /retired/);
    assert.equal(normaliseKnowledgeDocument(document, 'openclaw').error, undefined);
    assert.equal(normaliseKnowledgeDocument({ ...document, agent_key: 'atlas' }, 'scout').error, undefined);
  });
  await check('obsolete board publication is rejected without retiring the Daily Brief', async () => {
    const products = require('../public/js/frost/boardProducts');
    assert.match(products.publicationError({ slug: 'openclaw-nexus-presentation-communication', visibility: 'private' }), /retired/);
    assert.equal(products.publicationError({ slug: 'openclaw-nexus-presentation-daily-brief', visibility: 'private' }), '');
  });
  await check('permanent retirement uses real transactional SQL, refuses pending actions and preserves both personal boards byte-for-byte', async () => {
    const db = new PGlite({ extensions: { uuid_ossp } });
    try {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
      await db.exec('CREATE TABLE IF NOT EXISTS embeddings (source_type TEXT, source_id TEXT, content TEXT)');
      for (const slug of [...communication.personalBoards, 'openclaw-nexus-presentation-communication',
        'retired-nexus-work', 'unrelated-work']) {
        await db.query(`INSERT INTO frost_boards(slug,agent_key,title,body_md,checksum,metadata)
          VALUES($1,$2,$3,$4,$5,$6)`, [slug, slug === 'unrelated-work' ? 'atlas' : 'nexus',
          'Exact title ' + slug, 'Unmodified Markdown ' + slug, crypto.createHash('sha256').update(slug).digest('hex'),
          JSON.stringify({ trust_domain: slug === 'retired-nexus-work' ? 'work' : 'private' })]);
      }
      await db.query(`INSERT INTO athena_board_publications(board_slug,snapshot)
        VALUES($1,'{"agent_key":"nexus","metadata":{"trust_domain":"work"}}')`, [communication.personalBoards[0]]);
      for (const [agent, domain] of [['nexus', 'work'], ['nexus', 'private'], ['atlas', 'work']]) {
        await db.query(`INSERT INTO knowledge_documents(source_system,source_key,agent_key,trust_domain,content)
          VALUES('openclaw',$1,$2,$3,'Exact source content')`, [agent + '-' + domain, agent, domain]);
      }
      await db.exec(`INSERT INTO frost_board_actions(board_slug,item_id,item_label,runtime,agent_key,action_type,
        capability,authorization_mode,requested_by,idempotency_key,expires_at)
        VALUES('retired-nexus-work','existing','Pending control','openclaw','nexus','done','board.feedback',
          'feedback','synthetic-operator','retirement-control','2100-01-01')`);
      await db.exec(`INSERT INTO embeddings SELECT 'frost_board',id::text,'Board index' FROM frost_boards;
        INSERT INTO embeddings SELECT 'knowledge_document',id::text,'Knowledge index' FROM knowledge_documents`);
      const query = async (sql, params) => {
        const result = await db.query(sql, params);
        return { ...result, rowCount: result.affectedRows };
      };
      const pool = { connect: async () => ({ query, release() {} }) };
      const snapshot = async () => {
        const tables = ['frost_boards', 'athena_board_publications', 'frost_board_actions', 'knowledge_documents', 'embeddings'];
        const result = {};
        for (const table of tables) result[table] = (await db.query('SELECT * FROM ' + table + ' ORDER BY 1,2')).rows;
        return result;
      };
      const pending = await snapshot();
      await assert.rejects(communication.purgeNexusHistory(pool), /pending Nexus actions/);
      assert.deepEqual(await snapshot(), pending);
      await db.exec("UPDATE frost_board_actions SET status='completed'");
      const before = await snapshot();
      const failingPool = { connect: async () => ({ release() {}, query: (sql, params) => {
        if (sql.startsWith('DELETE FROM knowledge_documents')) throw new Error('planted transactional failure');
        return query(sql, params);
      } }) };
      await assert.rejects(communication.purgeNexusHistory(failingPool), /planted transactional failure/);
      assert.deepEqual(await snapshot(), before);
      const result = await communication.purgeNexusHistory(pool);
      assert.equal(result.boards, 1);
      assert.equal(result.knowledgeDocuments, 1);
      assert.equal(result.actions, 1);
      assert.equal(result.publications, 2);
      assert.equal(result.embeddings, 2);
      const after = await snapshot();
      assert.deepEqual(after.frost_boards, before.frost_boards.filter(board => board.slug !== 'retired-nexus-work'));
      assert.deepEqual(after.knowledge_documents, before.knowledge_documents.filter(document => document.trust_domain !== 'work' || document.agent_key !== 'nexus'));
      assert.equal(after.frost_board_actions.length, 0);
      assert.equal(after.embeddings.length, 5);
      assert.equal((await communication.purgeNexusHistory(pool)).boards, 0);
      const obsolete = 'openclaw-nexus-presentation-communication';
      await db.query(`INSERT INTO frost_board_actions(board_slug,item_id,item_label,runtime,agent_key,action_type,
        capability,authorization_mode,requested_by,idempotency_key,expires_at)
        VALUES($1,'existing','Pending control','openclaw','nexus','done','board.feedback',
          'feedback','synthetic-operator','obsolete-control','2100-01-01')`, [obsolete]);
      const beforeObsolete = await snapshot();
      await assert.rejects(communication.purgeObsoleteCommunicationBoard(pool), /pending board actions/);
      assert.deepEqual(await snapshot(), beforeObsolete);
      await db.query("UPDATE frost_board_actions SET status='completed' WHERE board_slug = $1", [obsolete]);
      const beforeRemoval = await snapshot();
      const failedObsolete = { connect: async () => ({ release() {}, query: (sql, params) => {
        if (sql.startsWith('DELETE FROM frost_boards WHERE id')) throw new Error('planted board deletion failure');
        return query(sql, params);
      } }) };
      await assert.rejects(communication.purgeObsoleteCommunicationBoard(failedObsolete), /planted board deletion failure/);
      assert.deepEqual(await snapshot(), beforeRemoval);
      const removed = await communication.purgeObsoleteCommunicationBoard(pool);
      assert.equal(removed.boards, 1);
      assert.equal(removed.publications, 1);
      assert.equal(removed.actions, 1);
      assert.equal(removed.embeddings, 1);
      const afterRemoval = await snapshot();
      assert.deepEqual(afterRemoval.frost_boards, beforeRemoval.frost_boards.filter(board => board.slug !== obsolete));
      assert.deepEqual(afterRemoval.knowledge_documents, beforeRemoval.knowledge_documents);
      assert.deepEqual(afterRemoval.athena_board_publications,
        beforeRemoval.athena_board_publications.filter(publication => publication.board_slug !== obsolete));
      assert.equal((await communication.purgeObsoleteCommunicationBoard(pool)).boards, 0);
    } finally { await db.close(); }
  });
  await check('bridge rotation stores only a hash and invalidates the previously issued credential', async () => {
    const values = new Map();
    const repository = { get: async (scope, key) => values.get(scope + key),
      set: async (scope, key, value) => values.set(scope + key, value) };
    const bridge = createCommunicationBridge({ repository });
    const app = express(); app.use(express.json());
    const authorities = [];
    app.use('/native', bridge.authorize, (req, res) => {
      authorities.push(req.communicationAuthority);
      res.json({ actor: req.communicationActor });
    });
    await check('effects credentials are separate and confined to their own rows', async () => {
      const { createFrostEffectsHttpRouter } = require('../lib/frostEffectsHttp');
      const { argsHash, createFrostEffectsStore } = require('../lib/frostEffects');
      const db = new PGlite();
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_frost_effect_audit.sql'), 'utf8'));
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/016_frost_todo_effect_guard.sql'), 'utf8'));
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/017_frost_effect_approval_receipts.sql'), 'utf8'));
      const pool = { query: (...args) => db.query(...args),
        connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
      const store = createFrostEffectsStore(() => pool);
      const values = new Map();
      const repository = { get: async (scope, key) => values.get(scope + key),
        set: async (scope, key, value) => values.set(scope + key, value) };
      const bridge = createCommunicationBridge({ repository });
      const app = express(); app.use(express.json());
      const admitted = {};
      app.use('/probe', bridge.authorizeEffects, (req, res) => {
        admitted[req.effectsTool] = req.communicationAuthority;
        res.json({ ok: true });
      });
      app.use('/effects', bridge.authorizeEffects, createFrostEffectsHttpRouter({ store }));
      app.use('/native', bridge.authorize, (_req, res) => res.json({ ok: true }));
      app.use('/admin', (req, _res, next) => { req.session = { username: 'owner' }; next(); }, bridge.admin);
      const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
      const origin = `http://127.0.0.1:${server.address().port}`;
      const rotate = async (path, confirmation) => {
        const response = await fetch(origin + '/admin' + path, { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmation }) });
        assert.equal(response.status, 200);
        return (await response.json()).token;
      };
      const effect = (token, input) => fetch(origin + '/effects', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      try {
        const general = await rotate('/rotate', 'ROTATE NATIVE COMMUNICATION BRIDGE');
        const calls = await rotate('/effects/calls/rotate', 'ROTATE CALLS EFFECTS BRIDGE');
        const messaging = await rotate('/effects/messaging/rotate', 'ROTATE MESSAGING EFFECTS BRIDGE');
        const todo = await rotate('/effects/todo/rotate', 'ROTATE TODO EFFECTS BRIDGE');
        assert.equal(new Set([calls, messaging, todo]).size, 3);
        assert.equal(JSON.stringify([...values.values()]).includes(calls), false);
        assert.equal((await effect(general, { operation: 'list' })).status, 401);
        assert.equal((await fetch(origin + '/native', { headers: { Authorization: 'Bearer ' + calls } })).status, 401);
        const begin = (tool, actionId, key, guardArgs) => ({ operation: 'begin', tool, actionId, idempotencyKey: key,
          taskId: key, argsHash: 'synthetic-hash',
          ...(['messaging.send', 'twilio.call'].includes(tool) ? { audit: { workerAgentId: 'frost',
            maskedRecipient: '+*******0123', channel: tool === 'twilio.call' ? 'voice' : 'whatsapp' } } : {}),
          ...(guardArgs ? { guardArgs } : {}) });
        const messageArgs = { fixture: 'message' }, runId = crypto.randomUUID(), toolCallId = 'message-call';
        const messageApproval = { version: 1, receiptId: crypto.randomUUID(),
          source: 'openclaw.plugin-approval', decision: 'allow-once',
          approvedAt: new Date().toISOString(), actionHash: argsHash(messageArgs),
          binding: { agentId: 'main', sessionKey: 'agent:main:fixture', sessionId: crypto.randomUUID(),
            runId, toolCallId } };
        const messageBegin = { operation: 'begin', tool: 'messaging.send', actionId: crypto.randomUUID(),
          idempotencyKey: 'message-row', taskId: runId, toolCallId,
          argsHash: argsHash(messageArgs), args: messageArgs, approvalReceipt: messageApproval,
          audit: { workerAgentId: 'frost', maskedRecipient: '+*******0123', channel: 'whatsapp' } };
        assert.equal((await effect(calls, begin('messaging.send', crypto.randomUUID(), 'wrong'))).status, 403);
        assert.equal((await effect(messaging, begin('twilio.call', crypto.randomUUID(), 'wrong'))).status, 403);
        assert.equal((await effect(calls, begin('microsoft.todo.native', crypto.randomUUID(), 'wrong',
          { listId: 'list-one', resourceId: 'task-one' }))).status, 403);
        assert.equal((await effect(messaging, begin('microsoft.todo.native', crypto.randomUUID(), 'wrong',
          { listId: 'list-one', resourceId: 'task-one' }))).status, 403);
        assert.equal((await effect(todo, begin('twilio.call', crypto.randomUUID(), 'wrong'))).status, 403);
        assert.equal((await effect(todo, begin('messaging.send', crypto.randomUUID(), 'wrong'))).status, 403);
        assert.equal((await effect(calls, begin('twilio.call', crypto.randomUUID(), 'call-row'))).status, 200);
        assert.equal((await effect(messaging, messageBegin)).status, 200);
        const todoIntent = begin('microsoft.todo.native', crypto.randomUUID(), 'todo-row',
          { listId: 'list-one', resourceId: 'task-one' });
        delete todoIntent.argsHash;
        todoIntent.args = { operation: 'update', listId: 'list-one', taskId: 'task-one' };
        assert.equal((await effect(todo, todoIntent)).status, 200);
        assert.equal((await effect(messaging, { operation: 'attempting', idempotencyKey: 'message-row' })).status, 200);
        assert.equal((await effect(messaging, { operation: 'settle', idempotencyKey: 'message-row', state: 'succeeded' })).status, 403);
        assert.equal((await effect(messaging, { operation: 'settle', idempotencyKey: 'message-row',
          state: 'succeeded', deliveryConfirmed: true, externalRef: 'caller-supplied-id' })).status, 400,
        'Caller-supplied delivery flags cannot settle a messaging effect');
        assert.equal((await effect(messaging, { operation: 'settle', idempotencyKey: 'message-row',
          state: 'unknown', externalRef: 'source-accepted-id',
          lastError: 'Delivery not confirmed' })).status, 200,
        'A source-accepted message remains unknown');
        assert.equal((await effect(messaging, { operation: 'reconcile', idempotencyKey: 'message-row' })).status,
          503, 'Messaging remains locked until provider evidence is implemented');
        assert.equal((await effect(todo, { operation: 'attempting', idempotencyKey: 'todo-row' })).status, 200);
        for (const operation of ['get', 'attempting', 'settle', 'reconcile']) {
          assert.equal((await effect(calls, { operation, idempotencyKey: 'message-row', state: 'unknown' })).status, 403);
          assert.equal((await effect(messaging, { operation, idempotencyKey: 'call-row', state: 'unknown' })).status, 403);
          assert.equal((await effect(todo, { operation, idempotencyKey: 'call-row', state: 'unknown' })).status, 403);
          assert.equal((await effect(todo, { operation, idempotencyKey: 'message-row', state: 'unknown' })).status, 403);
        }
        await db.query(`UPDATE frost_effects SET state='unknown',attempt_count=1
          WHERE idempotency_key='call-row'`);
        await store.settle('todo-row', 'unknown');
        assert.deepEqual((await (await effect(calls, { operation: 'list' })).json()).effects.map(row => row.tool), ['twilio.call']);
        assert.deepEqual((await (await effect(messaging, { operation: 'list' })).json()).effects.map(row => row.tool), ['messaging.send']);
        assert.deepEqual((await (await effect(todo, { operation: 'list' })).json()).effects.map(row => row.tool), ['microsoft.todo.native']);
        const next = await rotate('/effects/calls/rotate', 'ROTATE CALLS EFFECTS BRIDGE');
        assert.equal((await effect(calls, { operation: 'list' })).status, 401);
        assert.equal((await effect(next, { operation: 'list' })).status, 200);
        assert.equal((await effect(messaging, { operation: 'list' })).status, 200);
        assert.equal((await effect(todo, { operation: 'list' })).status, 200);
        for (const token of [next, messaging, todo]) {
          assert.equal((await fetch(origin + '/probe', { headers: { Authorization: 'Bearer ' + token } })).status, 200);
        }
        await rotate('/effects/calls/rotate', 'ROTATE CALLS EFFECTS BRIDGE');
        assert.equal(admitted['twilio.call'](), false);
        assert.equal(admitted['messaging.send'](), true, 'Rotating calls cannot revoke an admitted messaging request');
        assert.equal(admitted['microsoft.todo.native'](), true, 'Calls rotation cannot revoke admitted To Do authority');
        await rotate('/effects/todo/rotate', 'ROTATE TODO EFFECTS BRIDGE');
        assert.equal(admitted['microsoft.todo.native'](), false);
        assert.equal(admitted['messaging.send'](), true, 'To Do rotation cannot revoke admitted messaging authority');
      } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
    });
    app.use('/admin', (req, _res, next) => { req.session = { username: 'synthetic-operator' }; next(); }, bridge.admin);
    const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    try {
      const origin = 'http://127.0.0.1:' + server.address().port;
      assert.equal((await fetch(origin + '/native')).status, 401);
      assert.equal((await fetch(origin + '/admin/rotate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
      const rotate = async () => (await fetch(origin + '/admin/rotate', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmation: 'ROTATE NATIVE COMMUNICATION BRIDGE' }) })).json();
      const first = await rotate();
      assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(JSON.stringify([...values.values()]).includes(first.token), false);
      assert.deepEqual(await (await fetch(origin + '/native', { headers: { Authorization: 'Bearer ' + first.token } })).json(), { actor: 'openclaw' });
      const second = await rotate();
      assert.equal(authorities[0](), false, 'Rotation must revoke already admitted native authority too');
      assert.equal((await fetch(origin + '/native', { headers: { Authorization: 'Bearer ' + first.token } })).status, 401);
      assert.equal((await fetch(origin + '/native', { headers: { Authorization: 'Bearer ' + second.token } })).status, 200);
    } finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
  await check('the stock native adapter checks live authority and cannot turn an AI confirmation flag into a provider write', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-communication', 'index.mjs'), 'utf8');
    const substituted = source.replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';",
      'const definePluginEntry = value => value;');
    assert.notEqual(source, substituted);
    const plugin = await import('data:text/javascript;base64,' + Buffer.from(substituted).toString('base64'));
    for (const request of [{ service: 'mail', method: 'GET', path: '/' },
      { service: 'mail', method: 'POST', path: '/../accounts', body: {} },
      { service: 'secrets', method: 'POST', path: '/', body: {} }]) assert.throws(() => plugin.validateRequest(request));
    const originalFetch = global.fetch;
    let current = true, calls = 0, checks = 0, revoke = false;
    global.fetch = async (url, init) => {
      calls++;
      assert.equal(new URL(url).origin, 'https://communication.invalid');
      assert.equal(init.redirect, 'error');
      if (revoke) current = false;
      return new Response(JSON.stringify({ accounts: [] }), { headers: { 'Content-Type': 'application/json' } });
    };
    try {
      let registration, gatewayMethod;
      plugin.default.register({
        pluginConfig: { origin: 'https://communication.invalid', token: crypto.randomBytes(32).toString('base64url') },
        registerTool: (factory, options) => { registration = { factory, options }; },
        registerGatewayMethod: (_name, method) => { gatewayMethod = method; }, logger: { warn() {} },
      });
      assert.equal(registration.options.optional, true);
      const context = { agentId: 'main', sessionId: crypto.randomUUID(), sessionKey: 'agent:main:personal',
        assertInvocationCurrent() { checks++; if (!current) throw new Error('revoked invocation'); } };
      const tool = registration.factory.create(context);
      for (const operation of ['send', 'review', 'delete', 'transfer-commit', 'create']) {
        await assert.rejects(tool.execute('call', { service: 'mail', input: { operation, confirmed: true } }), /Unsupported communication read operation/);
      }
      assert.equal(calls, 0);
      assert.equal((await tool.execute('call', { service: 'accounts', input: { operation: 'list' } })).structuredContent.status, 200);
      assert.equal(checks, 2);
      const { validateRequest } = require('../integrations/openclaw/snfx-todo/client.cjs');
      const snapshot = { operation: 'snapshot', accountId: crypto.randomUUID(), listId: 'selected-list' };
      global.fetch = async (url, init) => {
        calls++;
        assert.equal(new URL(url).pathname, '/api/communication/native/todo/');
        const { accountId, ...operation } = JSON.parse(init.body);
        assert.equal(accountId, snapshot.accountId);
        assert.deepEqual(validateRequest(operation), { operation: 'snapshot', listId: 'selected-list' });
        return new Response(JSON.stringify({ tasks: [] }));
      };
      assert.equal((await tool.execute('snapshot', { service: 'todo', input: snapshot })).structuredContent.status, 200);
      for (const operation of ['create', 'update', 'delete', 'checklist-create', 'checklist-update', 'checklist-delete']) {
        await assert.rejects(tool.execute('write', { service: 'todo', input: { ...snapshot, operation, confirmed: true } }),
          /Unsupported communication read operation/);
      }
      assert.equal(calls, 2, 'To Do snapshot is readable without admitting any task/checklist writes');
      assert.equal(checks, 4);
      global.fetch = async () => {
        calls++;
        if (revoke) current = false;
        return new Response(JSON.stringify({ accounts: [] }));
      };
      revoke = true;
      await assert.rejects(tool.execute('call', { service: 'accounts', input: { operation: 'list' } }), /revoked/);
      let admitted;
      await gatewayMethod({ params: { service: 'mail', method: 'POST', path: '/', body: { operation: 'send' } },
        client: { connect: { role: 'operator', scopes: ['operator.read'] } },
        hasCurrentClientAuthority: () => true, respond: success => { admitted = success; } });
      assert.equal(admitted, false);
      assert.equal(calls, 3);
    } finally { global.fetch = originalFetch; }
  });
  console.log(`\n${passed} Communication module checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
