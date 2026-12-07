'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ui = require('../public/js/executive-boards');
const now = Date.parse('2026-11-11T12:00:00Z');
const executive = {
  headline: '2 decisions need attention',
  as_of: '2026-11-11T11:00:00Z', stale_after: '2026-11-12T11:00:00Z',
  items: [
    { id: 'later', type: 'task', title: 'Next priority', priority: 'medium', status: 'open' },
    { id: 'urgent', type: 'risk', title: 'Expired restore proof', priority: 'critical', status: 'blocked', detail: 'Verify recovery before changing the service.', action_id: 'inspect' },
    { id: 'due', type: 'task', title: 'Owner commitment', due_date: '2026-11-10', priority: 'low', status: 'waiting' },
    { id: 'done', type: 'task', title: 'Reported result', priority: 'low', status: 'done' },
  ],
  source_sections: [
    { id: 'a', label: 'Database', source: 'Bounded database read', state: 'available', detail: 'Actual records returned.', observed_at: '2026-11-11T11:00:00Z' },
    { id: 'b', label: 'Recovery', source: 'Restore receipts', state: 'unavailable', detail: 'No verified receipt was supplied.' },
  ],
  kpis: [{ id: 'zero', label: 'Measured failures', value: '0', measured_at: '2026-11-11T11:00:00Z' }],
};
const board = {
  slug: 'openclaw-grid-presentation-actions', agent_key: 'grid', visibility: 'private',
  metadata: { action_runtime: 'openclaw', trust_domain: 'private' },
};
let checks = 0;
async function check(label, fn) {
  await fn();
  checks++;
  console.log(`  ok  ${label}`);
}
function render(overrides = {}) {
  return ui.render({ board, executive, now, urls: { actions: '/?frostView=actions', markdown: '/?frostView=markdown' }, ...overrides });
}
function actionHarness(fetchImpl) {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
  const start = source.indexOf('async function frostQueueBoardAction(');
  const end = source.indexOf('\n  function frostScheduleActionRefresh(', start);
  assert.ok(start > 0 && end > start);
  const item = { id: 'inspect', label: 'Inspect source', capability: 'investigation.run',
    target: { operation: 'infrastructure.inspect' }, immediate: true };
  const state = { data: { boards: [{ ...board, checksum: 'a'.repeat(64), metadata: { ...board.metadata, action_items: [item] } }] }, actions: [] };
  const classes = new Set();
  const status = { classList: { add() {} }, innerHTML: '' };
  const node = {
    dataset: { fccActionBoard: board.slug, fccActionItem: item.id },
    classList: { contains: value => classes.has(value), add: value => classes.add(value), remove: value => classes.delete(value) },
    querySelector: selector => selector === '.fcc-action-result' ? status : null,
    querySelectorAll: () => [button],
  };
  const button = { dataset: { fccAction: 'do_now' }, closest: () => node, disabled: false, setAttribute() {} };
  let renders = 0;
  const queue = new Function(
    'frostState', 'window', 'frostBoardActionItems', 'frostBoardActionRuntime', 'frostBoardActionScope',
    'frostCsrfToken', 'fetch', 'frostSetTab', 'frostScheduleActionRefresh', 'frostBoardActionStatus',
    `${source.slice(start, end)}; return frostQueueBoardAction;`,
  )(state, { confirm: () => true, crypto: require('node:crypto') },
    candidate => candidate?.metadata.action_items || [], () => 'openclaw',
    () => ({ channel: '', recipients: [], attachments: [] }), async () => 'synthetic-token',
    fetchImpl, () => { renders++; classes.clear(); button.disabled = false; }, () => {}, () => null);
  return { queue, button, state, status, renders: () => renders };
}
async function main() {
  await check('Forge preserves Build & Delivery, merges only missing repository evidence and keeps both histories', () => {
    const build = { ...board, agent_key: 'forge', slug: ui.forgeBuildSlug, title: 'Build & Delivery',
      body_html: '<h2>Build &amp; Delivery</h2><p>Baseline report</p>',
      metadata: { ...board.metadata, executive: structuredClone(executive) } };
    const repository = { ...build, slug: ui.forgeRepositorySlug, title: 'Repository status',
      metadata: { ...build.metadata, executive: structuredClone(executive) } };
    repository.metadata.executive.items[0].detail = 'An alternate description of the same finding';
    repository.metadata.executive.items.push({ id: 'issue', type: 'issue', title: 'Missing repository issue', status: 'open' });
    repository.metadata.executive.kpis[0].value = '12';
    repository.metadata.executive.source_sections.push({ id: 'head', label: 'Exact head checks', source: 'SHA-filtered read', state: 'available' });
    const before = structuredClone([build, repository]);
    const merged = ui.mergeForgeBoards([repository, build]);
    assert.equal(merged.slug, build.slug);
    assert.equal(merged.section, 'forge');
    assert.equal(merged.body_html, build.body_html);
    assert.equal(merged.metadata.executive.headline, executive.headline);
    assert.equal(merged.metadata.executive.items.length, executive.items.length + 1);
    assert.equal(merged.metadata.executive.items[0].detail, executive.items[0].detail);
    assert.equal(merged.metadata.executive.kpis.length, executive.kpis.length);
    assert.equal(merged.metadata.executive.kpis[0].value, '0');
    assert.equal(merged.metadata.executive.source_sections.length, executive.source_sections.length + 1);
    assert.deepEqual(merged.historyBoards, [build, repository]);
    assert.deepEqual([build, repository], before);
    const consolidated = { ...build, metadata: { ...build.metadata, board_structure_version: 3 } };
    const refreshed = ui.mergeForgeBoards([consolidated, repository]);
    assert.deepEqual(refreshed.sourceBoards, [consolidated, repository]);
    assert.equal(refreshed.metadata.executive.items.length, executive.items.length + 1,
      'A version marker alone must not erase missing repository evidence');
    assert.equal(refreshed.historyBoards.length, 2);
    for (const invalid of [
      { ...build, visibility: 'public' }, { ...build, agent_key: 'keeper' },
      { ...build, metadata: { ...build.metadata, trust_domain: 'work' } },
    ]) assert.equal(ui.mergeForgeBoards([invalid]), null);
  });
  await check('Architecture Actions merges retained GRID findings and controls without refreshing old evidence', () => {
    const make = (slug, checksum) => ({ ...board, slug, checksum, body_html: '<p>Retained source report</p>',
      metadata: { ...board.metadata, executive: structuredClone(executive), action_items: [{
        id: 'inspect', capability: 'investigation.run', target: { operation: 'infrastructure.inspect' },
      }] } });
    const first = make('openclaw-grid-presentation-infrastructure-pulse', 'a'.repeat(64));
    const second = make('openclaw-grid-presentation-graphs-insights', 'b'.repeat(64));
    second.metadata.executive.as_of = '2026-11-10T11:00:00Z';
    second.metadata.executive.items.push({ id: 'topology-only', type: 'issue', title: 'Uninspected network segment' });
    const input = [first, second];
    const before = structuredClone(input);
    const merged = ui.mergeGridBoards(input);
    assert.equal(merged.slug, ui.gridActionsSlug);
    assert.equal(merged.sourceBoards.length, 2);
    assert.equal(merged.actionControls.length, 1, 'Do not duplicate the shared inspection command');
    assert.equal(merged.metadata.executive.items.length, executive.items.length + 1);
    assert.equal(merged.metadata.executive.kpis.length, executive.kpis.length);
    assert.equal(merged.metadata.executive.source_sections.length, executive.source_sections.length);
    assert.equal(merged.metadata.executive.as_of, '2026-11-10T11:00:00.000Z');
    const control = merged.actionControls[0];
    assert.equal(control.board.checksum, first.checksum);
    const html = ui.render({ board: merged, executive: merged.metadata.executive, now,
      actionControls: { [control.key]: '<button>Inspect now</button>' } });
    assert.equal(html.split('Inspect now').length - 1, 1);
    assert.match(html, /Uninspected network segment/);
    assert.match(html, /boardFollowup=openclaw-grid-presentation-infrastructure-pulse/);
    assert.deepEqual(input, before);
    const withHistory = ui.mergeGridBoards(input, {
      actions: [{ board_slug: second.slug, item_id: 'inspect', status: 'queued' }],
    });
    assert.equal(withHistory.actionControls.length, 2, 'An existing source-bound request must remain reviewable');
  });
  await check('the single new Actions publication supersedes legacy findings but retains their histories and existing actions', () => {
    const legacy = { ...board, slug: 'openclaw-grid-presentation-infrastructure-pulse',
      metadata: { ...board.metadata, executive: structuredClone(executive), action_items: [{
        id: 'inspect', capability: 'investigation.run', target: { operation: 'infrastructure.inspect' },
      }] } };
    const current = { ...board, metadata: { ...board.metadata, executive: {
      ...executive, items: [{ id: 'new', title: 'New inspection finding', type: 'issue' }],
    } } };
    const merged = ui.mergeGridBoards([legacy, current], {
      actions: [{ board_slug: legacy.slug, item_id: 'inspect', status: 'queued' }],
    });
    assert.deepEqual(merged.sourceBoards, [current]);
    assert.equal(merged.historyBoards.length, 2);
    assert.equal(merged.actionControls[0].board, legacy);
    assert.deepEqual(merged.metadata.executive.items.map(item => item.title), ['New inspection finding', 'Expired restore proof']);
    for (const altered of [
      { ...legacy, agent_key: 'forge' }, { ...legacy, visibility: 'public' },
      { ...legacy, metadata: { ...legacy.metadata, trust_domain: 'work' } },
      { ...legacy, metadata: { ...legacy.metadata, action_runtime: 'scout' } },
    ]) assert.equal(ui.mergeGridBoards([altered]), null);
    assert.equal(ui.mergeGridBoards([]), null);
  });
  await check('only architecture products appear, with one backing board per product and trust domain', () => {
    const old = { ...board, slug: 'openclaw-grid-runtime' };
    const current = { ...board, metadata: { ...board.metadata, trust_domain: 'private', board_structure_version: 2 } };
    assert.deepEqual(ui.visibleBoards([old]), []);
    assert.deepEqual(ui.visibleBoards([old, current]), [current]);
    assert.equal(old.slug, 'openclaw-grid-runtime');
    const work = { ...current, slug: 'atlas-cto-radar', agent_key: 'atlas',
      metadata: { producer: 'scout', action_runtime: 'scout',
      trust_domain: 'work', board_structure_version: 2 } };
    assert.deepEqual(ui.visibleBoards([old, work]), []);
    const activity = { ...old, slug: 'openclaw-grid-activity',
      metadata: { producer: 'openclaw', action_runtime: 'openclaw' } };
    assert.deepEqual(ui.visibleBoards([activity, current]), [current]);
    assert.deepEqual(ui.visibleBoards([activity, work]), []);
    const malformed = { ...current, slug: 'openclaw-grid-presentation-grid',
      metadata: { ...current.metadata, producer: 'openclaw' } };
    assert.deepEqual(ui.visibleBoards([activity, malformed]), [],
      'A wrong-product publication must never create another catalogue product');
    assert.deepEqual(ui.visibleBoards([malformed, current, work]), [current],
      'Retain work records without advertising retired products');
    assert.equal(malformed.slug, 'openclaw-grid-presentation-grid');
    const retiredAtlas = { ...activity, agent_key: 'atlas', slug: 'openclaw-atlas-presentation-cto-pulse' };
    const workAtlas = { ...retiredAtlas, slug: 'atlas-cto-radar',
      metadata: { producer: 'scout', action_runtime: 'scout', trust_domain: 'work' } };
    assert.deepEqual(ui.visibleBoards([retiredAtlas, workAtlas]), [],
      'Old strategy records are not the new private research product');
    assert.equal(retiredAtlas.slug, 'openclaw-atlas-presentation-cto-pulse');
    const team = { ...work, agent_key: 'hub', slug: 'hub-one-on-one-prep' };
    const duplicate = { ...team, slug: 'hub-team-pulse' };
    assert.deepEqual(ui.visibleBoards([duplicate, team]), [], 'Do not relabel HUB people data as ECHO telemetry');
    assert.equal(team.agent_key, 'hub');
    const products = require('../public/js/frost/boardProducts');
    for (const role of products.privateOnlyRoles) {
      for (const product of products.definitions[role]) {
        assert.equal(products.slug(role, product.id, 'work'), '');
        assert.deepEqual(ui.visibleBoards([{ ...work, agent_key: role, slug: `scout-${role}-${product.id}` }]), []);
        assert.equal(!!products.slug(role, product.id, 'private'), !product.destination);
      }
    }
    assert.equal(products.title({ ...team, title: 'One-on-One Prep Board' }), 'One-on-One Prep Board');
    assert.equal(products.title({ ...current, title: 'Infrastructure status - date' }), 'Infrastructure Actions');
    assert.equal(products.find({ ...current, agent_key: 'constructor' }), null);
    const household = { ...current, agent_key: 'hearth', slug: 'openclaw-hearth-presentation-household-pulse' };
    const communication = { ...household, slug: 'openclaw-hearth-presentation-communication' };
    const nexusCommunication = { ...communication, agent_key: 'nexus', slug: products.slug('nexus', 'communication', 'private') };
    assert.deepEqual(ui.visibleBoards([household, communication, nexusCommunication]), [nexusCommunication],
      'Home is a section and Communication belongs only to NEXUS without deleting retained history');
    assert.equal(communication.slug, 'openclaw-hearth-presentation-communication');
    assert.equal(products.slug('hearth', 'communication', 'private'), '');
    assert.equal(products.slug('nexus', 'communication', 'work'), '');
    for (const legacy of ['openclaw-hearth-presentation-communication', 'openclaw-hearth-channels']) {
      assert.deepEqual(products.resolveLink('hearth', legacy), { role: 'nexus', slug: nexusCommunication.slug });
      assert.deepEqual(products.resolveLink(null, legacy), { role: 'nexus', slug: nexusCommunication.slug });
    }
    assert.equal(products.slug('hearth', 'household-pulse', 'private'), '');
    assert.equal(products.definitions.hearth.find(product => product.id === 'household-pulse').destination, 'heart');
  });
  await check('compact rows remove duplicate descriptions while full context and follow-up stay accessible', () => {
    const duplicate = render({ executive: { ...executive, items: [{
      id: 'one', type: 'issue', title: 'A real finding', detail: ' A  real finding ',
    }] } });
    const copy = duplicate.match(/<div class="eb-item-copy">([\s\S]*?)<\/div>/)[1];
    assert.doesNotMatch(copy, /<p>/);
    const full = 'Distinct evidence and next step. '.repeat(30);
    const html = render({ executive: { ...executive, items: [{
      id: 'two', type: 'issue', title: 'A real finding', detail: full, owner: 'Verified owner',
    }] } });
    assert.match(html, /eb-item-copy has-context/);
    assert(html.includes(full.trim()), 'Keep complete evidence in the expandable review');
    assert.match(html, /<div class="eb-followup-body">/);
    assert.match(html, /<textarea readonly/);
    assert.match(html, /class="eb-evidence-layout"><section/);
    assert.match(html, /<\/section><div data-eb-live/);
    const work = { ...board, slug: 'atlas-cto-radar', agent_key: 'atlas',
      metadata: { action_runtime: 'scout', trust_domain: 'work' } };
    assert.doesNotMatch(render({ board: work }), /data-eb-live/);
  });
  await check('each finding keeps its source and action, with a review-only runtime-specific follow-up', () => {
    const item = { id: 'linked', type: 'issue', title: 'Source finding', detail: 'Check the source first',
      url: 'https://example.org/article', action_id: 'inspect', status: 'open' };
    const html = render({ executive: { ...executive, items: [item] } });
    assert.match(html, /href="https:\/\/example.org\/article"/);
    assert.match(html, /data-eb-action="inspect"/);
    assert.match(html, /boardFollowup=openclaw-grid-presentation-actions/);
    assert.match(html, /<textarea readonly/);
    const work = render({ board: { ...board, metadata: { action_runtime: 'scout', trust_domain: 'work' } },
      executive: { ...executive, items: [item] } });
    assert.match(work, /Review follow-up/);
    assert.doesNotMatch(work, /Follow up with Scout/);
    assert.doesNotMatch(work, /href="\/frost\?boardFollowup/);
    assert.match(ui.followupPrompt({ ...board, checksum: 'a'.repeat(64) }, item), /reviewed checksum: a{64}/);
  });
  await check('the actual follow-up route rereads private context, preserves busy drafts and only prefills, never sends', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
    const start = source.indexOf('      const boardFollowupParams = ');
    const end = source.indexOf('\n      // The homepage owns', start);
    assert(start > 0 && end > start);
    const fresh = { ...board, checksum: 'b'.repeat(64), title: 'Freshly read board' };
    async function run({ candidate = fresh, text = '', busy = false, clearing = false,
      native = true, items = [{ id: 'urgent', title: 'Current finding' }] } = {}) {
      let completed, started = 0, opened = 0;
      const errors = [];
      const input = { value: text, dispatchEvent: event => assert.equal(event.type, 'input') };
      vm.runInNewContext(source.slice(start, end), {
        URLSearchParams, Event, frostStandalonePage: true,
        window: { location: { search: `?boardFollowup=${board.slug}&boardItem=urgent` },
          SNFXNativeAgentModeEnabled: native, SNFXExecutiveBoards: ui },
        historyReady: { then(fn) {
          completed = Promise.resolve().then(fn);
          return { catch(fn) { completed = completed.catch(fn); } };
        } },
        fetch: async (url, options) => {
          assert.equal(url, `/api/boards/${board.slug}`);
          assert.equal(options.cache, 'no-store');
          return { ok: true, json: async () => ({ board: candidate }) };
        },
        frostExecutiveData: value => { assert.equal(value, candidate); return { items }; },
        inputEl: input, chatInFlight: busy, historyClearing: clearing, nativeFrostAgentId: 'main',
        startNativeConversation: async id => { assert.equal(id, 'main'); started++; },
        openFrostPanel: () => { opened++; }, reportNativeHistoryError: error => errors.push(error.message),
      });
      await completed;
      return { input, started, opened, errors };
    }
    const result = await run();
    assert.match(result.input.value, /Infrastructure Actions: Current finding/);
    assert.match(result.input.value, /reviewed checksum: b{64}/);
    assert.equal(result.started, 1);
    assert.equal(result.opened, 1);
    assert.deepEqual(result.errors, []);
    for (const options of [
      { candidate: { ...fresh, metadata: { action_runtime: 'scout', trust_domain: 'work' } } },
      { candidate: { ...fresh, metadata: { action_runtime: 'openclaw', trust_domain: 'work' } } },
      { text: 'My existing draft' }, { busy: true }, { clearing: true }, { native: false }, { items: [] },
    ]) {
      const blocked = await run(options);
      assert.equal(blocked.started, 0);
      assert.equal(blocked.opened, 0);
      assert.equal(blocked.input.value, options.text || '');
      assert.equal(blocked.errors.length, 1);
    }
  });
  await check('prioritizes actual overdue/critical items without hiding urgent items behind the bounded summary', () => {
    const data = ui.model(executive, now);
    assert.deepEqual(data.active.map(item => item.id), ['due', 'urgent', 'later']);
    const items = Array.from({ length: 10 }, (_, index) => ({ id: index, status: 'open', priority: index < 7 ? 'high' : 'low' }));
    const view = ui.model({ ...executive, items }, now);
    assert.equal(view.shown.length, 7);
    assert.equal(view.remaining.length, 3);
    assert.equal(data.counts.overdue, 1);
    assert.equal(data.counts.blocked, 1);
    assert.equal(executive.items[0].id, 'later', 'does not mutate publisher order');
  });
  await check('plots disjoint published populations, not invented estate health or delivery trends', () => {
    const html = render();
    assert.match(html, /Published item statuses: Open \/ in progress 1, Blocked \/ waiting 2, Reported done 1/);
    assert.match(html, /Published source coverage, not service health: Available 1, Unavailable \/ disabled \/ unknown 1/);
    assert.match(html, /not a delivery rate or historical trend/);
    assert.match(html, /Measured failures/);
    assert.match(html, /<strong>0<\/strong>/);
    assert.doesNotMatch(html, /NaN|Infinity|undefined/);
  });
  await check('only explicit bounded percentages receive gauges; no parsing percentages out of prose or coercing unknowns', () => {
    const html = render({ executive: { ...executive, kpis: [
      { label: 'Actual', value: '42', unit: '%' }, { label: 'Ratio', value: '2/4' },
      { label: 'Prose', value: 'about 90%' }, { label: 'Invalid', value: '120', unit: '%' },
      { label: 'Unknown', value: 'Unknown' }, { label: 'Explicit', value: '0%' },
    ] } });
    assert.equal((html.match(/<meter /g) || []).length, 2);
    assert.match(html, /value="42"/);
    assert.match(html, /value="0"/);
  });
  await check('stale, absent and future-dated sources cannot paint as current evidence', () => {
    const data = ui.model({ ...executive, stale_after: '2026-11-10T00:00:00Z' }, now);
    assert.equal(data.sources[0].state, 'stale');
    const missing = ui.model({ source_sections: executive.source_sections }, now);
    assert.equal(missing.stale, true);
    const future = ui.model({ ...executive, source_sections: [{ ...executive.source_sections[0], observed_at: '2999-01-01' }] }, now);
    assert.equal(future.sources[0].state, 'unknown');
    assert.equal(ui.model({ ...executive, as_of: '2999-01-01' }, now).stale, true);
    assert.match(render({ executive: {} }), /not an all-clear/);
    assert.doesNotMatch(render({ executive: {} }), /stroke-dasharray/);
  });
  await check('keeps the complete KEEPER boundary register open and all other report contexts accessible', () => {
    const html = render({ board: { ...board, slug: 'openclaw-keeper-presentation-boundaries-policies', agent_key: 'keeper' } });
    assert.match(html, /Current rules &amp; coverage/);
    assert.equal((html.match(/class="eb-source"[^>]+ open>/g) || []).length, 2);
    assert.match(render({ executive: { ...executive, items: [{ ...executive.items[0], detail: 'A'.repeat(1000) }] } }), /Full context &amp; next step/);
  });
  await check('escapes publisher text and rejects script, credential-bearing and protocol-relative navigation', () => {
    const html = render({ executive: { ...executive, headline: '<img src=x onerror=alert(1)>', items: [{ ...executive.items[0], title: '<script>bad()</script>', url: 'javascript:alert(1)' }] } });
    assert.doesNotMatch(html, /<img|<script|href="javascript/);
    assert.match(html, /&lt;script&gt;/);
    for (const value of ['javascript:alert(1)', '//evil.test', 'https://user:secret@example.test', '/\n/evil']) assert.equal(ui.safeUrl(value), '');
    assert.equal(ui.safeUrl('/?frostView=actions'), '/?frostView=actions');
  });
  await check('operational evidence has its own identity/time/scope and never overwrites the published assessment', () => {
    const data = { schema_version: 1, boardSlug: board.slug, checkedAt: new Date().toISOString(),
      scope: 'Existing bounded private service probes',
      sections: executive.source_sections.map(section => ({ observed_at: '', ...section })),
      kpis: executive.kpis.map(kpi => ({ unit: '', status: 'neutral', ...kpi })) };
    const html = ui.evidenceView(data, board);
    assert.match(html, /Current operational evidence/);
    assert.match(html, /Separate from the publisher/);
    assert.throws(() => ui.evidenceView({ ...data, boardSlug: 'other' }, board), /did not match/);
    assert.throws(() => ui.evidenceView({ ...data, sections: [null] }, board), /did not match/);
    assert.throws(() => ui.evidenceView({ ...data, kpis: [{ ...data.kpis[0], value: {} }] }, board), /did not match/);
    assert.equal(ui.supportsEvidence(board), true);
    assert.equal(ui.supportsEvidence({ ...board, visibility: 'public' }), false);
    assert.equal(ui.supportsEvidence({ ...board, metadata: { action_runtime: 'scout' } }), false);
    assert.equal(ui.supportsEvidence({ ...board, slug: 'invented-board' }), false);
  });
  await check('read-only evidence mounts once per cached scope, handles explicit failures and never POSTs', async () => {
    const scope = {};
    const element = () => ({ innerHTML: '', isConnected: true, addEventListener() {} });
    const one = element();
    let reads = 0;
    const fetchImpl = async (_url, options) => {
      reads++;
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.method, undefined);
      return { ok: true, json: async () => ({ schema_version: 1, boardSlug: board.slug, checkedAt: new Date().toISOString(), scope: 'Service probe', sections: [], kpis: [] }) };
    };
    await ui.mount(one, { board, scope, fetchImpl });
    const two = element();
    await ui.mount(two, { board, scope, fetchImpl });
    assert.equal(reads, 1);
    assert.match(two.innerHTML, /Current operational evidence/);
    const failed = element();
    await ui.mount(failed, { board, scope: {}, fetchImpl: async () => ({ ok: false, status: 503 }) });
    assert.match(failed.innerHTML, /HTTP 503/);
    assert.match(failed.innerHTML, /No health or completion inferred/);
  });
  await check('a remounted board joins its pending read and receives the result even after the first element leaves', async () => {
    let respond;
    let reads = 0;
    const scope = {};
    const element = () => ({ innerHTML: '', isConnected: true, addEventListener() {} });
    const first = element(), replacement = element();
    const fetchImpl = async () => { reads++; return new Promise(resolve => { respond = resolve; }); };
    const original = ui.mount(first, { board, scope, fetchImpl });
    first.isConnected = false;
    const remount = ui.mount(replacement, { board, scope, fetchImpl });
    respond({ ok: true, json: async () => ({ schema_version: 1, boardSlug: board.slug,
      checkedAt: new Date().toISOString(), scope: 'Bounded source read', sections: [], kpis: [] }) });
    await Promise.all([original, remount]);
    assert.equal(reads, 1);
    assert.match(replacement.innerHTML, /Current operational evidence/);
    assert.doesNotMatch(replacement.innerHTML, /Reading configured sources/);
    assert.equal(ui.supportsEvidence({ ...board, agent_key: 'constructor' }), false);
  });
  await check('actual shared action handler paints pending before the response, blocks double clicks and stores only matching receipts', async () => {
    let respond;
    let posts = 0;
    const harness = actionHarness(async () => { posts++; return new Promise(resolve => { respond = resolve; }); });
    const pending = harness.queue(harness.button);
    assert.match(harness.status.innerHTML, /Submitting request/);
    assert.equal(harness.button.disabled, true);
    assert.equal(Object.keys(harness.state.actionSubmissions).length, 1);
    await harness.queue(harness.button);
    await Promise.resolve();
    assert.equal(posts, 1);
    respond({ ok: true, json: async () => ({ action: { id: 'receipt', board_slug: board.slug, item_id: 'inspect', action_type: 'do_now', status: 'queued' } }) });
    await pending;
    assert.equal(harness.state.actions[0].status, 'queued');
    assert.equal(Object.keys(harness.state.actionSubmissions).length, 0);
    assert.equal(harness.renders(), 1);
  });
  await check('uncertain/incorrect receipts never become success and explicit retry reuses the saved idempotency key', async () => {
    const requests = [];
    const harness = actionHarness(async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ action: { id: 'wrong', board_slug: 'other', item_id: 'inspect', action_type: 'do_now' } }) };
    });
    await harness.queue(harness.button);
    assert.equal(harness.state.actions.length, 0);
    assert.match(harness.state.actionErrors[`${board.slug}:inspect`], /unconfirmed/);
    assert.equal(requests.length, 1);
    await harness.queue(harness.button);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].idempotency_key, requests[1].idempotency_key);
    assert.equal(Object.keys(harness.state.actionSubmissions).length, 0);
  });
  await check('entrypoints load the renderer before app and preserve keyboard, theme and local feedback wiring', () => {
    const root = path.join(__dirname, '..');
    for (const filename of ['public/index.html', 'public/frost/index.html']) {
      const source = fs.readFileSync(path.join(root, filename), 'utf8');
      const renderer = source.match(/<script src="\/js\/executive-boards\.js\?v=\d+"><\/script>/);
      const application = source.match(/<script src="\/js\/app\.js\?v=\d+"><\/script>/);
      assert.ok(renderer && application, 'Both versioned scripts must actually be loaded');
      assert.ok(renderer.index < application.index, 'The renderer must load before the application');
      const stylesheet = source.match(/<link rel="stylesheet" href="\/css\/executive-boards\.css\?v=(\d+)"\s*\/?>/);
      assert.ok(stylesheet && Number(stylesheet[1]) >= 4, 'Load the shared board stylesheet at version 4 or later');
      const products = source.match(/<script src="\/js\/frost\/boardProducts\.js\?v=\d+"><\/script>/);
      assert.ok(products && products.index < renderer.index, 'Load the shared catalogue before its consumers');
    }
    const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
    assert.match(app, /Submitting request\\u2026/);
    const statusStart = app.indexOf('function frostActionStatusHtml(');
    const statusEnd = app.indexOf('function frostHubActionUnavailable(', statusStart);
    const status = new Function(app.slice(statusStart, statusEnd) + ';return frostActionStatusHtml(null);')();
    assert.match(status, /class="fcc-action-result" role="status" aria-live="polite"/,
      'a first request also has an adjacent live status target before any receipt exists');
    assert.match(app, /body\.action\.board_slug !== board\.slug/);
    assert.match(app, /body\.action\.item_id !== item\.id/);
    assert.match(app, /aria-label="Mark complete \(owner feedback\)"/);
    const css = fs.readFileSync(path.join(root, 'public/css/executive-boards.css'), 'utf8');
    assert.match(css, /prefers-reduced-motion/);
    assert.match(css, /:focus-visible/);
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|transition:\s*all/);
  });
  console.log(`\n${checks} executive board checks passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
