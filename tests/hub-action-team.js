'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const {
  PREP_FIELDS, normaliseHubTeam, hubPreparationInput, validateHubPreparationSources, projectHubProgressOverview,
} = require('../lib/frostHubTeam');
const actions = require('../lib/frostActions');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
let checks = 0;
function check(label, fn) {
  fn();
  checks++;
  console.log(`  ok  ${label}`);
}

function extract(name, code = app) {
  const plainStart = code.indexOf(`function ${name}(`);
  assert.notEqual(plainStart, -1, name);
  const start = code.slice(plainStart - 6, plainStart) === 'async ' ? plainStart - 6 : plainStart;
  for (let end = code.indexOf('{', start) + 1; end < code.length; end++) {
    if (code[end] !== '}') continue;
    const candidate = code.slice(start, end + 1);
    try { new vm.Script(`(${candidate})`); return candidate; } catch { /* Continue to the complete function boundary. */ }
  }
  throw new Error(`Unterminated ${name}`);
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const source = {
  id: 'one-on-one', employee_id: 'employee-001', type: 'one_on_one',
  source_key: 'fixture/safe-one-on-one', label: 'Safe one-on-one fixture',
  url: 'https://example.test/one-on-one/employee-001', manager_safe: true,
  observed_at: '2026-10-09T12:00:00.000Z',
};
const callSource = {
  ...source, id: 'call', type: 'call', source_key: 'fixture/safe-call',
  label: 'Safe call fixture', url: 'https://example.test/call/employee-001',
};
const evidenced = text => ({ text, source_ids: ['one-on-one', 'call'] });
function teamFixture() {
  return {
    schema_version: 1, as_of: '2026-10-09T12:00:00.000Z', stale_after: '2026-10-10T12:00:00.000Z',
    members: [{
      id: 'employee-001', name: 'Fixture Employee', role: 'employee', availability: 'available',
      sources: structuredClone([source, callSource]),
      status_sentences: [
        'The safe meeting records a planned deliverable.',
        'It does not establish completed work.',
        'The next owner remains to be confirmed.',
        'Current training results are not verified.',
        'The next discussion should confirm evidence and ownership.',
      ].map(evidenced),
      recent_summary: evidenced('The safe call and one-on-one both discuss confirming an owner, not a shipped result.'),
      prep: Object.fromEntries(PREP_FIELDS.map(field => [field, evidenced(`Fixture ${field}: verify the dated owner evidence.`)])),
    }],
  };
}
function boardFixture() {
  return {
    slug: 'hub-one-on-one-prep', agent_key: 'hub', title: 'HUB prep', visibility: 'private',
    checksum: 'a'.repeat(64), metadata: { hub_team: teamFixture(), action_items: [itemFixture()] },
  };
}
function itemFixture() {
  return {
    id: 'followup-001', label: 'Prepare an owned follow-up', owner: 'Fixture Employee', employee_id: 'employee-001',
    capability: 'draft.create', suggested_action: 'Prepare a safe follow-up draft; do not send it.',
    target: { type: 'hub-preparation', operation: 'team.followup.prepare' },
    payload: { employee_id: source.employee_id, source_refs: [source, callSource].map(s => ({
      employee_id: s.employee_id, manager_safe: true, source_key: s.source_key,
      url: s.url, observed_at: s.observed_at,
    })) },
  };
}
function prepare(type = 'send', extras = {}) {
  return actions.prepareActionRequest({
    board: boardFixture(), item: itemFixture(), actionType: type, owner: 'fixture-owner',
    idempotencyKey: '12345678-1234-4234-9234-123456789abc',
    userComment: 'Edited safe prompt; preparation only.',
    env: { FROST_SCOUT_HUB_ACTIONS_ENABLED: 'true' }, ...extras,
  });
}
function renderers(state) {
  const names = [
    'frostSafeBoardUrl', 'frostFormatExecutiveDate', 'frostBoardViewTabs', 'frostBoardActionItems',
    'frostBoardActionRuntime', 'frostBoardActionStatus', 'frostBoardActionDisposition',
    'frostBoardActionScope', 'frostActionStatusHtml', 'frostHubActionUnavailable',
    'frostBoardActionControls', 'frostHubProgressOverview', 'frostHubTeamView',
    'frostBoardViewUrl', 'frostExecutiveData', 'frostExecutiveView', 'frostIsProcessNarration', 'frostExecutiveMetrics',
  ];
  return new Function('frostState', 'escapeHtml', 'window', 'frostStatusDot', 'frostStandalonePage',
    names.map(name => extract(name)).join('\n') +
    '\nreturn { team: frostHubTeamView, controls: frostBoardActionControls, tabs: frostBoardViewTabs, executive: frostExecutiveView, boardUrl: frostBoardViewUrl };')(
    state, escapeHtml, { location: { origin: 'https://example.test', href: 'https://example.test/' },
      SNFXBoardProducts: require('../public/js/frost/boardProducts'),
      SNFXExecutiveBoards: require('../public/js/executive-boards'),
      SNFXTime: require('../public/utils/siteTime') }, () => '', false);
}

async function main() {
  check('board renderer uses canonical navigation for relocated and retained boards', () => {
    const renderer = renderers({ activeTab: 'hub' });
    const retained = new URL(renderer.boardUrl(boardFixture(), 'executive'));
    assert.equal(retained.searchParams.get('frostTab'), 'hub');
    assert.equal(retained.searchParams.get('frostBoard'), 'hub-one-on-one-prep');
    assert.equal(retained.searchParams.get('frostView'), 'executive');
    const relocated = new URL(renderer.boardUrl({
      agent_key: 'grid', slug: 'openclaw-grid-presentation-boundary-watch',
    }, 'history'));
    assert.equal(relocated.searchParams.get('architectureTab'), 'risk-watch');
    assert.equal(relocated.searchParams.get('architectureView'), 'history');
    assert.equal(relocated.searchParams.has('frostBoard'), false);
  });
  check('progress overview binds unique canonical identities and preserves evidence without invented values', () => {
    const markdown = '## SE progress overview - 2026-10-10\n\n' +
      '[Separate training source](https://example.test/training)\n\n' +
      '| SE | Engagements FY27 / >=50 | Training | Evidence as-of |\n' +
      '| --- | --- | --- | --- |\n' +
      '| Other Employee | 9 | 2/3 | Yesterday |\n' +
      '| Fixture Employee | Unknown | 14/15 (93.3%) | Training checked today; KPI unknown |\n\n' +
      "Commercial influence contributes to the team's 20% goal, not an individual target.\n" +
      'Submission, review credit and publication remain distinct.\n\n' +
      '### Individual training summaries\n\nDo not copy other employee rows.\n';
    const team = teamFixture();
    const overview = projectHubProgressOverview(markdown, team.members);
    assert.equal(overview.rows[0].employee_id, 'employee-001');
    assert.match(overview.rows[0].cells_html[0], /Unknown/);
    assert.match(overview.rows[0].cells_html[1], /14\/15 \(93.3%\)/);
    assert.match(overview.headers_html[0], /&gt;=50/);
    assert.match(overview.context_html, /https:\/\/example.test\/training/);
    assert.match(overview.context_html, /20% goal/);
    assert.doesNotMatch(overview.context_html, /Do not copy other/);
    const duplicate = projectHubProgressOverview(markdown.replace('| Other Employee |', '| Fixture Employee |'), team.members);
    assert.ok(duplicate.rows[0].cells_html.every(cell => cell.includes('Unknown')));
    const missing = projectHubProgressOverview(markdown.replaceAll('Fixture Employee', 'Unmatched'), team.members);
    assert.ok(missing.rows[0].unavailable_reason);
    assert.equal(projectHubProgressOverview('# No progress evidence', team.members), null);
    const board = boardFixture();
    board.hub_progress_overview = overview;
    const state = { employeeViews: { actions: 'employee:employee-001' }, actions: [], data: { boards: [board] } };
    const html = renderers(state).team(board, {});
    assert.match(html, /FY27 KPI &amp; training overview/);
    assert.match(html, /role="region" tabindex="0"/);
    assert.match(html, /<th scope="col">/);
    assert.match(html, /14\/15 \(93.3%\)/);
    assert.ok(html.indexOf('FY27 KPI &amp;') < html.indexOf('Status summary'));
    assert.match(html, /Recent calls and one-on-ones/);
    assert.match(html, /Employee safe one-on-one and call sources/);
    const unsafe = projectHubProgressOverview(markdown.replace('14/15 (93.3%)',
      '<script>alert(1)</script> [bad](javascript:alert(1))'), team.members);
    assert.doesNotMatch(unsafe.rows[0].cells_html.join(''), /<script|href="javascript:/);
    assert.match(unsafe.rows[0].cells_html.join(''), /&lt;script&gt;/);
    const ambiguous = projectHubProgressOverview(markdown, [
      ...team.members, { ...team.members[0], id: 'employee-002' },
    ]);
    assert.ok(ambiguous.rows.every(row => row.unavailable_reason));
    const partial = projectHubProgressOverview(markdown.replace('14/15 (93.3%)', ''), team.members);
    assert.match(partial.rows[0].cells_html[1], /Unknown/);
  });
  check('existing board response adds progress only to private HUB without altering stored fields or actions', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const augment = new Function('frostHubTeam', 'catalogActionItems', 'require',
      extract('withCatalogActionItems', server) + '\nreturn withCatalogActionItems;')(
      require('../lib/frostHubTeam'), () => [],
      require('node:module').createRequire(path.join(__dirname, '..', 'server.js')));
    const board = boardFixture();
    board.body_md = '## SE progress overview - 2026-10-10\n\n' +
      '| SE | Training |\n| --- | --- |\n| Fixture Employee | 14/15 |\n';
    const snapshot = structuredClone(board);
    const result = augment(board);
    assert.deepEqual(board, snapshot);
    assert.equal(result.metadata, board.metadata);
    assert.equal(result.body_md, board.body_md);
    assert.equal(result.checksum, board.checksum);
    assert.match(result.hub_progress_overview.rows[0].cells_html[0], /14\/15/);
    for (const other of [
      { ...board, visibility: 'public' },
      { ...board, agent_key: 'atlas' },
      { ...board, slug: 'hub-team-pulse' },
    ]) {
      const projected = augment(other);
      assert.equal(projected.hub_progress_overview, undefined);
      assert.equal(projected.metadata, other.metadata);
      assert.equal(projected.body_md, other.body_md);
      assert.equal(projected.checksum, other.checksum);
      if (other.agent_key !== 'atlas') assert.equal(projected, other);
    }
  });
  check('accepts the five-sentence, eight-row, employee-bound safe evidence contract', () => {
    const result = normaliseHubTeam(teamFixture());
    assert.equal(result.error, undefined);
    assert.equal(result.team.members[0].status_sentences.length, 5);
    assert.deepEqual(Object.keys(result.team.members[0].prep), PREP_FIELDS);
    assert.equal(result.team.members[0].sources[0].employee_id, 'employee-001');
  });
  check('actual ingestion rejects retired HUB publication without changing retained evidence', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const normalize = new Function('frostActions', 'frostExecutiveMetadata', 'frostHubTeam',
      'frostMarkdown', 'frostSynopsis', 'catalogActionItems', 'frostBoardProducts',
      extract('frostSlug', server) + '\n' + extract('normaliseFrostBoard', server) +
      '\nreturn normaliseFrostBoard;')(
      actions, require('../lib/frostExecutiveMetadata'), require('../lib/frostHubTeam'),
      require('../lib/frostMarkdown'), require('../lib/frostSynopsis'), () => [],
      require('../public/js/frost/boardProducts'));
    const raw = { ...boardFixture(), body_md: '# Safe fixture', public: false };
    const retained = structuredClone(raw);
    const normalized = normalize(raw, new Set(['hub', 'nexus']));
    assert.match(normalized.error, /Work boards and HUB products are retired/);
    assert.equal(normalized.board, undefined);
    assert.deepEqual(raw, retained);
    assert.match(normalize({ ...raw, public: true }, new Set(['hub'])).error, /boards must remain private/);
    assert.match(normalize({ ...raw, slug: 'nexus-brief', agent_key: 'nexus' }, new Set(['nexus'])).error, /private HUB/);
    raw.metadata.hub_team.members[0].status_sentences.pop();
    assert.match(normaliseHubTeam(raw.metadata.hub_team).error, /exactly five/);
    assert.match(normalize(raw, new Set(['hub'])).error, /Work boards and HUB products are retired/);
  });
  check('rejects four or six sentences, a hidden second sentence and missing prep rows', () => {
    for (const count of [4, 6]) {
      const team = teamFixture();
      team.members[0].status_sentences = Array.from({ length: count }, () => evidenced('A fixture sentence.'));
      assert.match(normaliseHubTeam(team).error, /exactly five/);
    }
    const team = teamFixture();
    team.members[0].status_sentences[0].text = 'First sentence. Second sentence.';
    assert.match(normaliseHubTeam(team).error, /exactly five/);
    team.members[0].status_sentences = teamFixture().members[0].status_sentences;
    delete team.members[0].prep.Wins;
    assert.match(normaliseHubTeam(team).error, /eight prep fields/);
  });
  check('rejects missing evidence, identity mismatch, unsafe sources, future sources and invented links', () => {
    for (const mutate of [
      t => { t.members[0].sources[0].employee_id = 'other-person'; },
      t => { t.members[0].sources[0].type = 'personal_connect'; },
      t => { t.members[0].sources[0].manager_safe = false; },
      t => { t.members[0].sources[0].url = 'javascript:alert(1)'; },
      t => { t.members[0].sources[0].observed_at = '2026-10-11T12:00:00Z'; },
      t => { t.members[0].recent_summary.source_ids = ['invented']; },
      t => { t.members.push({ ...t.members[0] }); },
    ]) {
      const team = teamFixture(); mutate(team);
      assert.ok(normaliseHubTeam(team).error);
    }
  });
  check('unavailable employees require an explicit reason and cannot smuggle claimed outcomes', () => {
    const team = teamFixture(), member = team.members[0];
    Object.assign(member, { availability: 'unavailable', unavailable_reason: 'Source access unverified.',
      status_sentences: [], recent_summary: null, prep: null });
    assert.equal(normaliseHubTeam(team).error, undefined);
    member.status_sentences = [evidenced('Work shipped.')];
    assert.match(normaliseHubTeam(team).error, /without unsupported/);
  });
  check('HUB navigation uses actual IDs outside Markdown, five written sentences and real links', () => {
    const board = boardFixture();
    const state = { employeeViews: { actions: 'employee:employee-001' }, actions: [], data: { boards: [board] } };
    const renderer = renderers(state);
    const html = renderer.team(board, {});
    assert.match(renderer.tabs('actions', board), /aria-selected="true"[^>]*data-fcc-view="executive"/);
    assert.doesNotMatch(renderer.tabs('actions', board), /data-fcc-view="actions"/);
    assert.match(html, /data-fcc-person="employee:employee-001"/);
    assert.match(html, /https:\/\/example.test\/one-on-one\/employee-001/);
    assert.match(html, /Stale: refresh required/);
    assert.equal((html.match(/<th scope="row">/g) || []).length, 8);
    const summary = html.match(/aria-label="Five sentence employee status"[^]*?<p>([^]*?)<\/p>/)[1];
    assert.equal([...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(summary)].length, 5);
    assert.match(html, /Recent calls and one-on-ones/);
  });
  check('legacy roster shows explicit unavailable panels; arbitrary Markdown never becomes an employee ID', () => {
    const board = boardFixture();
    board.metadata = { report_people: [{ name: 'Legacy <person>', role: 'employee' }] };
    const state = { employeeViews: { actions: 'unverified:0' }, actions: [], data: { boards: [board] } };
    const html = renderers(state).team(board, {});
    assert.match(html, /Legacy &lt;person&gt;/);
    assert.match(html, /No verified navigable employee one-on-one source/);
    assert.doesNotMatch(html, /data-fcc-person="employee:/);
    assert.equal((html.match(/<th scope="row">/g) || []).length, 8);
  });
  check('all HUB actions retain board/item identities, editable prompts and pending/error visibility', () => {
    const board = boardFixture();
    const other = { ...board, slug: 'hub-team-pulse', title: 'Team pulse' };
    const state = { employeeViews: {}, data: { boards: [board, other], hubActionsConfigured: true },
      actions: [{ board_slug: board.slug, item_id: 'followup-001', action_type: 'dismiss', status: 'queued' }],
      actionDrafts: { 'hub-team-pulse:followup-001': 'Edited prompt' },
      actionErrors: { 'hub-team-pulse:followup-001': 'HTTP 503' } };
    const html = renderers(state).team(board, {});
    assert.match(html, /All team actions/);
    assert.match(html, /data-fcc-action-board="hub-team-pulse"/);
    assert.match(html, /data-fcc-action-board="hub-one-on-one-prep"/);
    assert.match(html, />Edited prompt<\/textarea>/);
    assert.match(html, /dismiss pending/);
    assert.match(html, /HTTP 503 Check the request status before retrying/);
    assert.doesNotMatch(html, /Resolved & pending/);
  });
  check('unsupported and unconfigured work is explicit, not a pretend enabled Scout button', () => {
    const board = boardFixture();
    board.metadata.action_items[0].capability = 'message.send';
    const state = { employeeViews: {}, actions: [], data: { boards: [board], hubActionsConfigured: true } };
    let html = renderers(state).team(board, {});
    assert.match(html, /cannot complete this action on your behalf/);
    assert.match(html, /data-fcc-action="send" disabled/);
    state.data.hubActionsConfigured = false;
    html = renderers(state).team(board, {});
    assert.match(html, /consumer is unavailable/);
    assert.match(html, /data-fcc-action="dismiss" disabled/);
  });
  check('retired preparation rejects new delegation while retained source validation stays exact', () => {
    const result = prepare();
    assert.match(result.error, /runtime is not allowed/);
    assert.equal(result.action, undefined);
    assert.equal(hubPreparationInput(itemFixture()).employeeId, 'employee-001');
    assert.ok(prepare('send', { env: {} }).error);
    assert.ok(prepare('send', { userComment: '' }).error);
    assert.ok(prepare('do_now').error);
    const item = itemFixture(); item.target.operation = 'vacation.respond';
    assert.ok(prepare('send', { item }).error);
    item.target.operation = 'team.followup.prepare'; item.payload.source_refs[0].employee_id = 'wrong';
    assert.equal(hubPreparationInput(item), null);
  });
  check('delegation requires the current employee-bound source record and refuses stale or unknown content', () => {
    const board = boardFixture(), now = Date.parse('2026-10-09T14:00:00Z');
    assert.equal(validateHubPreparationSources(itemFixture(), board, now), '');
    assert.match(validateHubPreparationSources(itemFixture(), board, Date.parse('2026-10-11T00:00:00Z')), /stale/);
    const item = itemFixture();
    item.payload.source_refs[0].source_key = 'another-employee/content';
    assert.match(validateHubPreparationSources(item, board, now), /do not match/);
    assert.match(validateHubPreparationSources(itemFixture(), { ...board, metadata: {} }, now), /unavailable/);
  });
  check('dismissal and completion retain distinct closed reasons; preparation never claims obligation completion', () => {
    const dismiss = prepare('dismiss').action;
    const done = prepare('done').action;
    assert.equal(dismiss.actionPayload.feedback.work_performed, false);
    assert.equal(done.actionPayload.feedback.work_performed, true);
    assert.equal(dismiss.actionPayload.feedback.employee_id, 'employee-001');
    assert.equal(actions.actionDisposition({ agent_key: 'hub', action_type: 'send', status: 'completed' }).state, 'open');
    assert.equal(actions.actionDisposition({ action_type: 'dismiss', status: 'completed' }).state, 'dismissed');
    assert.equal(actions.actionDisposition({ action_type: 'done', status: 'completed' }).state, 'done');
    assert.equal(actions.actionDisposition({ action_type: 'dismiss', status: 'failed' }).state, 'open');
  });

  check('compact native controls retain queued feedback and disclose the bounded action count', () => {
    const native = {
      slug: 'openclaw-grid-presentation-infrastructure-pulse', agent_key: 'grid', visibility: 'private',
      metadata: { action_runtime: 'openclaw', action_items: Array.from({ length: 4 }, (_, i) => ({
        id: 'inspect-' + i, label: 'Inspect source ' + i, immediate: true,
        capability: 'investigation.run', target: { type: 'agent-operation', operation: 'infrastructure.inspect' },
      })) },
    };
    const state = { actions: [{ id: 'pending', board_slug: native.slug, item_id: 'inspect-0',
      action_type: 'do_now', status: 'queued' }] };
    const html = renderers(state).controls(native, null, { compact: true });
    assert.match(html, /Showing 3 of 4 open or pending actions/);
    assert.match(html, /data-fcc-action-item="inspect-0"/);
    assert.match(html, /Waiting for the runtime to claim this request/);
    assert.match(html, /data-fcc-action="do_now" disabled/);
    assert.doesNotMatch(html, /data-fcc-action-item="inspect-3"/);
  });
  check('executive consolidates every real control once, preserves feedback states and does not reopen source findings', () => {
    const native = {
      slug: 'openclaw-grid-presentation-infrastructure-pulse', agent_key: 'grid',
      metadata: { action_runtime: 'openclaw', action_items: Array.from({ length: 6 }, (_, i) => ({
        id: 'inspect-' + i, label: 'Inspect source ' + i, immediate: true,
        capability: 'investigation.run', target: { type: 'agent-operation', operation: 'infrastructure.inspect' },
      })), executive: { schema_version: 1, items: [
        { id: 'closed-source', type: 'task', title: 'Already observed', status: 'done', action_id: 'inspect-4' },
        { id: 'same-binding', type: 'issue', title: 'Second context', status: 'open', action_id: 'inspect-0' },
        { id: 'binding', type: 'issue', title: 'First context', status: 'blocked', action_id: 'inspect-0' },
      ], kpis: [] } },
    };
    const before = structuredClone(native.metadata);
    const state = { actions: [
      { board_slug: native.slug, item_id: 'inspect-1', action_type: 'do_now', status: 'queued' },
      { board_slug: native.slug, item_id: 'inspect-2', action_type: 'done', status: 'completed' },
      { board_slug: native.slug, item_id: 'inspect-3', action_type: 'dismiss', status: 'completed' },
    ], actionErrors: { [native.slug + ':inspect-5']: 'HTTP 503' } };
    const html = renderers(state).executive(native, null);
    for (let i = 0; i < 6; i++) {
      assert.equal((html.match(new RegExp(`data-fcc-action-item="inspect-${i}"`, 'g')) || []).length, 1);
    }
    assert.match(html, /Waiting for the runtime to claim this request/);
    assert.match(html, /HTTP 503 Check the request status before retrying/);
    assert.match(html, /data-fcc-action="reopen"/);
    assert.match(html, /<span>blocked<\/span>/, 'no feedback must not erase source-observed state');
    assert.match(html, /Latest results/);
    assert.doesNotMatch(html, /Take action|All actions|class="fcc-actions"|Showing 3 of/);
    assert.deepEqual(native.metadata, before, 'render-time feedback must not rewrite publisher facts');
  });
  check('Team Pulse executive preserves other HUB source controls and member context without duplicate action sections', () => {
    const board = boardFixture();
    const other = { ...board, slug: 'hub-other-context', title: 'Other team context' };
    const publicBoard = { ...other, slug: 'hub-public-context', visibility: 'public' };
    const state = { employeeViews: {}, actions: [], data: { boards: [board, other, publicBoard], hubActionsConfigured: true } };
    let html = renderers(state).executive(board, null);
    assert.equal((html.match(/data-fcc-action-board="hub-one-on-one-prep"/g) || []).length, 1);
    assert.equal((html.match(/data-fcc-action-board="hub-other-context"/g) || []).length, 1);
    assert.doesNotMatch(html, /hub-public-context/, 'public boards cannot enter private team controls');
    assert.match(html, /Team overview/);
    assert.doesNotMatch(html, /All team actions|class="fcc-actions"/);
    state.employeeViews.actions = 'employee:employee-001';
    html = renderers(state).executive(board, null);
    assert.match(html, /Fixture Employee/);
    assert.match(html, /Safe one-on-one fixture/);
    assert.equal((html.match(/data-fcc-action-board="hub-other-context"/g) || []).length, 1);
  });

  const originalFetch = global.fetch;
  const browserBoard = boardFixture();
  const browserState = { activeBoard: browserBoard.slug, activeTab: 'hub', activeView: 'actions',
    data: { boards: [browserBoard] }, actions: [] };
  const submitted = [], classes = new Set();
  const itemNode = {
    dataset: { fccActionItem: 'followup-001', fccActionBoard: browserBoard.slug },
    classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) },
    querySelector: selector => selector === '[data-fcc-action-comment]'
      ? { value: 'User edited prompt' } : null,
    querySelectorAll: () => [button],
  };
  const button = { dataset: { fccAction: 'send' }, disabled: false, closest: () => itemNode, setAttribute() {} };
  const queue = new Function('frostState', 'window', 'frostCsrfToken', 'frostSetTab',
    'frostScheduleActionRefresh', extract('frostBoardActionItems') + '\n' +
      extract('frostQueueBoardAction') + '\nreturn frostQueueBoardAction;')(
    browserState, { crypto: { randomUUID: () => '12345678-1234-4234-9234-123456789abc' } },
    async () => 'fixture-csrf', () => {}, () => {});
  global.fetch = async (_url, init) => {
    const body = JSON.parse(init.body); submitted.push(body);
    if (submitted.length === 1) throw new Error('HTTP request outcome unknown');
    return { ok: true, json: async () => ({ action: {
      id: 'queue-1', board_slug: browserBoard.slug, item_id: 'followup-001', action_type: 'send', status: 'queued',
    } }) };
  };
  try {
    await queue(button);
    assert.equal(browserState.actions.length, 0);
    assert.match(browserState.actionErrors['hub-one-on-one-prep:followup-001'], /outcome unknown/);
    await queue(button);
    assert.equal(submitted.length, 2);
    assert.equal(submitted[0].idempotency_key, submitted[1].idempotency_key);
    assert.equal(submitted[1].user_comment, 'User edited prompt');
    assert.equal(browserState.actions[0].status, 'queued');
    const message = { value: 'Frozen first message', dataset: { messageRevision: '1' } };
    const messageItem = browserBoard.metadata.action_items[0];
    messageItem.capability = 'message.send';
    messageItem.target = { type: 'signal', recipient: 'fixture-recipient' };
    messageItem.payload = { text: message.value };
    itemNode.querySelector = selector => selector === '[data-fcc-message-body]' ? message : null;
    button.dataset.fccAction = 'do_now';
    button.disabled = false;
    classes.clear();
    let requestId = 0;
    const messageQueue = new Function('frostState', 'window', 'frostCsrfToken', 'frostSetTab',
      'frostScheduleActionRefresh', [
        extract('frostBoardActionItems'), extract('frostBoardActionRuntime'),
        extract('frostBoardActionScope'), extract('frostQueueBoardAction'),
        'return frostQueueBoardAction;',
      ].join('\n'))(browserState, {
      confirm: () => true,
      crypto: { randomUUID: () => `fixture-message-request-${++requestId}` },
    }, async () => 'fixture-csrf', () => {}, () => {});
    global.fetch = async (_url, init) => {
      submitted.push(JSON.parse(init.body));
      throw new Error('Message request outcome unknown');
    };
    await messageQueue(button);
    await messageQueue(button);
    assert.equal(submitted[2].idempotency_key, submitted[3].idempotency_key);
    message.value = 'Frozen edited message';
    message.dataset.messageRevision = '2';
    await messageQueue(button);
    assert.notEqual(submitted[3].idempotency_key, submitted[4].idempotency_key);
    assert.deepEqual(submitted[4].message_revision, { revision: 2, content: message.value });
    checks++; console.log('  ok  actual browser queue retries identical requests but separates edited frozen message revisions');
  } finally { global.fetch = originalFetch; }

  const { createScoutBoardActionConsumer } = await import(pathToFileURL(path.join(
    __dirname, '..', 'integrations', 'scout', 'snfx-board-action-consumer.mjs')).href);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-hub-receipts-'));
  let actionId = 0, current, ackFailure = false, ack, preparationCalls = 0, feedbackCalls = 0;
  function queued(type) {
    if (type === 'send') {
      // Exercise pre-retirement persisted work without admitting a new Scout request.
      const board = boardFixture(), item = itemFixture();
      return {
        id: `fixture-action-${++actionId}`, board_slug: board.slug,
        agent_key: board.agent_key, item_id: item.id, item_label: item.label,
        action_type: type, capability: item.capability, authorization_mode: 'prepare',
        action_payload: {
          fingerprint: actions.actionFingerprint(board, item), preview: item.suggested_action,
          target: item.target, payload: item.payload, feedback: {},
          user_comment: 'Edited safe prompt; preparation only.',
        },
      };
    }
    const prepared = prepare(type).action;
    return {
      id: `fixture-action-${++actionId}`, board_slug: prepared.boardSlug,
      agent_key: prepared.agentKey, item_id: prepared.itemId, item_label: prepared.itemLabel,
      action_type: type, capability: prepared.capability,
      authorization_mode: prepared.authorizationMode, action_payload: prepared.actionPayload,
    };
  }
  global.fetch = async (url, init) => {
    if (String(url).endsWith('/claim')) {
      return { status: 200, ok: true, text: async () => JSON.stringify({ action: current }) };
    }
    ack = JSON.parse(init.body);
    if (ackFailure) throw new Error('Connection lost before acknowledgment');
    return { status: 200, ok: true, text: async () => JSON.stringify({
      action: { ...current, status: ack.status, receipt: ack.receipt },
    }) };
  };
  try {
    const consumer = createScoutBoardActionConsumer({
      endpoint: 'https://example.test/api/frost/actions', token: 'x'.repeat(32), receiptDirectory: directory,
      prepareHubAction: async input => {
        preparationCalls++;
        assert.equal(input.employeeId, 'employee-001');
        assert.equal(input.prompt, 'Edited safe prompt; preparation only.');
        assert.equal(input.idempotencyKey, current.id);
        assert.equal(input.externalExecution, false);
        return { status: 'completed', summary: 'Prepared a safe draft.', finalPreview: 'Draft for owner review.',
          evidence: [{ source_key: source.source_key }], validation: ['Safe source reread'] };
      },
      synchronizeHubFeedback: async input => {
        feedbackCalls++;
        assert.equal(input.idempotencyKey, current.id);
        return { status: 'completed', summary: 'Persisted owner feedback in Scout.',
          evidence: [{ feedback_id: input.actionId }] };
      },
    });
    current = queued('send'); ackFailure = true;
    await assert.rejects(consumer.tick(), /Connection lost/);
    ackFailure = false;
    const replayed = await consumer.tick();
    assert.equal(preparationCalls, 1);
    assert.equal(replayed.action.receipt.operation, 'team.followup.prepare');
    assert.equal(replayed.action.receipt.final_preview, 'Draft for owner review.');
    checks++; console.log('  ok  acknowledgment failure replays persisted receipt without executing twice');
    for (const type of ['dismiss', 'done']) {
      current = queued(type);
      await consumer.tick();
      assert.equal(ack.status, 'completed');
      assert.equal(ack.receipt.operation, `board.${type}`);
      const feedback = ack.receipt.evidence.at(-1).feedback;
      assert.equal(feedback.work_performed, type === 'done');
    }
    assert.equal(feedbackCalls, 2);
    checks++; console.log('  ok  real feedback adapter confirms durable dismissal/completion before acknowledgment');
    current = queued('dismiss');
    const unavailable = createScoutBoardActionConsumer({
      endpoint: 'https://example.test/api/frost/actions', token: 'x'.repeat(32), receiptDirectory: directory,
    });
    await unavailable.tick();
    assert.equal(ack.status, 'blocked');
    assert.deepEqual(ack.receipt.errors, ['hub_feedback_adapter_unavailable']);
    checks++; console.log('  ok  missing feedback consumer returns blocked and retains the active action');
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  }
  console.log(`\n${checks} HUB Action & Team checks passed`);
}

module.exports = { boardFixture, renderers, escapeHtml };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
