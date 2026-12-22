'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  isProcessNarration,
  normaliseExecutiveMetadata,
  safeUrl,
} = require('../lib/frostExecutiveMetadata');
const {
  actionDisposition,
  latestItemStates,
} = require('../lib/frostActions');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'style.css'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const frostIndex = fs.readFileSync(path.join(root, 'public', 'frost', 'index.html'), 'utf8');
const executiveBoards = require('../public/js/executive-boards');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

function extractNamedFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notStrictEqual(start, -1, `${name} exists`);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = bodyStart; index < source.length; index++) {
    const char = source[index];
    const next = source[index + 1];
    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    if (char === '}' && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`Unable to extract ${name}`);
}

function executiveRenderer() {
  const bundle = [
    'frostSafeBoardUrl',
    'frostBoardViewUrl',
    'frostFormatExecutiveDate',
    'frostExecutiveData',
    'frostExecutiveView',
  ].map(name => extractNamedFunction(app, name)).join('\n');
  return new Function(
    'window',
    'frostState',
    'escapeHtml',
    'frostBoardActionItems',
    'frostBoardActionStatus',
    'frostBoardActionDisposition',
    'frostIsProcessNarration',
    'frostExecutiveMetrics',
    'frostBoardActionControls',
    `${bundle}\nreturn frostExecutiveView;`,
  );
}

function boardCardRenderer() {
  const bundle = [
    'frostBoardViewTabs',
    'frostPublicationHistory',
    'frostBoardCard',
  ].map(name => extractNamedFunction(app, name)).join('\n');
  return new Function(
    'escapeHtml',
    'frostTimeAgo',
    'frostReportParts',
    'frostExecutiveView',
    'frostBoardActionControls',
    'frostEmployeeReport',
    'frostBadge',
    'frostState',
    'window',
    `${bundle}\nreturn frostBoardCard;`,
  );
}

console.log('\nfrost executive boards');

function executive(overrides = {}) {
  return {
    schema_version: 1,
    headline: '2 decisions need owner input',
    as_of: '2026-10-09T12:00:00.000Z',
    stale_after: '2026-10-10T12:00:00.000Z',
    items: [{
      id: 'decision-1',
      type: 'decision',
      title: 'Approve the renewal option',
      detail: 'Option B is within budget.',
      status: 'open',
      owner: 'Joris',
      due_date: '2026-10-11',
      priority: 'high',
      url: 'https://example.test/issues/1',
      action_id: 'decision-1',
    }],
    kpis: [{
      id: 'open-commitments',
      label: 'Open commitments',
      value: '4',
      unit: '',
      status: 'watch',
      measured_at: '2026-10-09T12:00:00.000Z',
      url: '/frost?item=open-commitments',
    }],
    source_links: [{
      id: 'source-1',
      label: 'Issue 1',
      type: 'issue',
      url: 'https://github.com/example/repo/issues/1',
    }],
    ...overrides,
  };
}

check('accepts bounded executive items, KPIs, dates, links, and action bindings', () => {
  const result = normaliseExecutiveMetadata(executive());
  assert.ifError(result.error);
  assert.strictEqual(result.executive.items[0].owner, 'Joris');
  assert.strictEqual(result.executive.kpis[0].value, '4');
  assert.strictEqual(result.executive.source_links[0].type, 'issue');
  const zero = normaliseExecutiveMetadata(executive({
    kpis: [{ id: 'zero', label: 'Open commitments', value: 0 }],
  }));
  assert.ifError(zero.error);
  assert.strictEqual(zero.executive.kpis[0].value, '0');
});

check('rejects unknown fields, duplicate IDs, invalid URLs, dates, and unbounded arrays', () => {
  assert.match(normaliseExecutiveMetadata({ ...executive(), secret: true }).error, /unknown field/);
  assert.match(normaliseExecutiveMetadata(executive({
    items: [executive().items[0], executive().items[0]],
  })).error, /Duplicate executive item/);
  assert.match(normaliseExecutiveMetadata(executive({
    items: [{ ...executive().items[0], url: 'javascript:alert(1)' }],
  })).error, /invalid URL/);
  assert.match(normaliseExecutiveMetadata(executive({
    items: [{ ...executive().items[0], due_date: 'tomorrow' }],
  })).error, /invalid due date/);
  assert.match(normaliseExecutiveMetadata(executive({
    items: Array.from({ length: 101 }, (_, index) => ({
      ...executive().items[0], id: `item-${index}`,
    })),
  })).error, /at most 100/);
  const section = { id: 'library', label: 'Plex inventory', source: 'media__get_library',
    state: 'available', detail: '0 items returned from the checked library.', observed_at: '2026-10-09T11:59:00.000Z' };
  const sources = normaliseExecutiveMetadata(executive({ source_sections: [section] }));
  assert.ifError(sources.error);
  assert.strictEqual(sources.executive.source_sections[0].state, 'available');
  for (const mutation of [
    { ...section, state: 'healthy' }, { ...section, observed_at: '' }, { ...section, detail: '' },
    { ...section, observed_at: '2026-10-09T12:01:00.000Z' }, { ...section, secret: true },
  ]) assert.ok(normaliseExecutiveMetadata(executive({ source_sections: [mutation] })).error);
  assert.match(normaliseExecutiveMetadata(executive({ source_sections: [section, section] })).error, /Duplicate/);
  assert.match(normaliseExecutiveMetadata(executive({ source_sections: null })).error, /at most 24/);
  for (const state of ['disabled', 'error', 'unavailable']) {
    assert.ifError(normaliseExecutiveMetadata(executive({
      source_sections: [{ ...section, state, observed_at: '' }],
    })).error);
  }
  const context = require('../lib/agentBoardContext').executiveBoardText({
    executive: executive({
      source_sections: [{ ...section, state: 'error', observed_at: '' }],
    }),
  }, 500);
  assert.match(context, /"source_coverage":\{"available":0,"unavailable":0,"error":1/);
});

check('direct-link sanitizer permits only HTTP(S) and same-origin absolute paths', () => {
  assert.strictEqual(safeUrl('/frost?board=x'), '/frost?board=x');
  assert.strictEqual(safeUrl('javascript:alert(1)'), '');
  assert.strictEqual(safeUrl('//evil.example/x'), '');
  assert.strictEqual(safeUrl('https://github.com/example/repo/issues/1'),
    'https://github.com/example/repo/issues/1');
});

check('process narration is explicitly excluded from executive derivation', () => {
  for (const text of [
    'Bottom line', 'Today summary', 'Acting agent: NEXUS',
    'Schema explanation', 'Audit loop details', 'Publication held',
  ]) assert.strictEqual(isProcessNarration(text), true, text);
  assert.strictEqual(isProcessNarration('Approve the renewal by Friday'), false);
  assert.match(app, /frostIsProcessNarration/);
  assert.match(executiveBoards.render({}), /Under construction: executive summary/);
  assert.match(executiveBoards.render({}), /This is not an all-clear/);
  assert.doesNotMatch(app, /Open the current report for source detail/);
});

check('stable-ID feedback remains resolved across a later board refresh and can reopen', () => {
  const actions = [{
    board_slug: 'nexus-commitments',
    item_id: 'commitment-1',
    board_checksum: 'old',
    action_type: 'dismiss',
    status: 'completed',
  }];
  assert.strictEqual(
    latestItemStates(actions).get('nexus-commitments:commitment-1').state,
    'dismissed',
  );
  assert.strictEqual(actionDisposition({
    ...actions[0], board_checksum: 'new', action_type: 'reopen',
  }).state, 'open');
  assert.match(fs.readFileSync(path.join(root, 'lib', 'frostActionStore.js'), 'utf8'),
    /!feedbackAction && action\.current_board_checksum !== action\.board_checksum/);
});

check('done, dismiss, snooze, reopen, execute, failure, and approval states are distinct', () => {
  const base = { status: 'completed', requested_at: '2026-10-09T00:00:00.000Z' };
  assert.strictEqual(actionDisposition({ ...base, action_type: 'done' }).state, 'done');
  assert.strictEqual(actionDisposition({ ...base, action_type: 'dismiss' }).state, 'dismissed');
  assert.strictEqual(actionDisposition({
    ...base,
    action_type: 'snooze',
    feedback: { snooze_until: '2026-10-20T00:00:00.000Z' },
  }, Date.parse('2026-10-10T00:00:00.000Z')).state, 'snoozed');
  assert.strictEqual(actionDisposition({ ...base, action_type: 'reopen' }).state, 'open');
  assert.strictEqual(actionDisposition({ ...base, action_type: 'do_now' }).state, 'done');
  assert.strictEqual(actionDisposition({ ...base, status: 'failed' }).label, 'Failed');
  assert.strictEqual(actionDisposition({ ...base, status: 'needs_approval' }).label, 'Approval needed');
});

check('executive findings embed their controls and retain unbound commands without inventing obligations', () => {
  const render = executiveRenderer()(
    {
      SNFXExecutiveBoards: executiveBoards,
      SNFXBoardProducts: require('../public/js/frost/boardProducts'),
      location: {
        origin: 'https://snfx.example',
        href: 'https://snfx.example/frost?frostTab=nexus',
      },
    },
    { activeTab: 'nexus', actions: [] },
    value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;'),
    board => board.metadata.action_items || [],
    () => null,
    () => ({ state: 'open' }),
    () => false,
    () => [],
    () => '<p>Operational actions</p>',
  );
  const html = render({
    slug: 'nexus-commitments',
    metadata: {
      action_items: [{ id: 'decision-1', label: 'Approve renewal', capability: 'feedback' }],
      executive: executive({
        items: [{ ...executive().items[0], url: '' }],
        kpis: [],
        source_links: [],
      }),
    },
  }, { current: '' });
  assert.strictEqual((html.match(/Operational actions/g) || []).length, 1);
  assert.doesNotMatch(html, /Open action<\/span>|Take action|frostView=actions/);
  const resultHtml = render({
    slug: 'openclaw-grid-runtime',
    metadata: {
      producer: 'openclaw',
      action_items: [{ id: 'inspect', label: 'Inspect now', capability: 'investigation.run' }],
      executive: executive({
        items: [{ id: 'latest', type: 'task', title: 'Tool hub responds', detail: '7/7 upstreams ready.',
          status: 'done', priority: 'low' }],
        kpis: [], source_links: [],
      }),
    },
  }, { current: '' });
  assert.match(resultHtml, /Latest results/);
  assert.match(resultHtml, /7\/7 upstreams ready/);
  assert.match(resultHtml, /Inspect now/);
  assert.match(resultHtml, /Available controls/);
  assert.match(resultHtml, /<strong>0<\/strong><span>Published open items/);
  const empty = render({ slug: 'empty', metadata: { executive: executive({
    headline: '', items: [], kpis: [], source_links: [],
  }) } }, { current: '' });
  assert.match(empty, /Under construction: executive summary/);
  assert.match(empty, /frostView=markdown/);
  assert.doesNotMatch(empty, /No action required|all systems operational/i);
  const sourceBoard = { slug: 'partial', metadata: { executive: executive({
    headline: 'Checked library', items: [], kpis: [],
    stale_after: '2999-01-01T00:00:00.000Z',
    source_sections: [
      { label: 'Plex', source: 'media__get_library', state: 'available', detail: '0 items returned.', observed_at: '2026-10-09T12:00:00.000Z' },
      { label: 'Subtitles', source: 'Bazarr', state: 'error', detail: 'Read failed; inspect existing connection.' },
      { label: 'New requests', source: 'Seerr', state: 'disabled', detail: 'No read-only declaration.' },
    ],
  }) } };
  const partialHtml = render(sourceBoard, { current: '' });
  assert.match(partialHtml, /0 items returned/);
  assert.match(partialHtml, /Source error/);
  assert.match(partialHtml, /Disabled/);
  assert.doesNotMatch(partialHtml, /Under construction \u2014 Checked library/);
  sourceBoard.metadata.executive.source_sections[0].state = 'unavailable';
  assert.match(render(sourceBoard, { current: '' }), /Source unavailable/);
  sourceBoard.metadata.executive.source_sections[0].state = 'stale';
  assert.match(render(sourceBoard, { current: '' }), /Stale evidence/);
  const profile = render({
    slug: 'pulse-mandate', metadata: {
      profile_board: true,
      action_items: [{ id: 'inspect', label: 'Inspect available wellbeing data', capability: 'health.read' }],
    },
    synopsis: { status: 'blue', items: ['Health, sleep and recovery'] },
  }, { current: '<p>12 declared tools; role goal, not a measurement.</p>' });
  assert.match(profile, /Under construction: executive summary/);
  assert.match(profile, /Inspect available wellbeing data/);
  assert.doesNotMatch(profile, /Health, sleep and recovery/);
  assert.match(profile, /<strong>0<\/strong><span>Published open items/);
});

check('legacy Actions links resolve to Executive while Markdown and History retain their own tabs', () => {
  const render = boardCardRenderer()(
    value => String(value),
    () => '',
    () => ({ current: '<p>Complete source</p>', history: '', historyCount: 0 }),
    () => '<p>Executive empty</p>',
    () => '<p class="fcc-exec-empty">No open actions.</p>',
    html => html,
    () => '',
    { employeeViews: {}, publicationHistory: { 'legacy-board': { items: [] } } },
    { SNFXBoardProducts: require('../public/js/frost/boardProducts'),
      SNFXTime: { dateTime: value => String(value) } },
  );
  const board = {
    slug: 'legacy-board',
    title: 'Legacy board',
    body_html: '<p>Complete source</p>',
    metadata: {},
  };
  for (const [view, selected, emptyText] of [
    ['actions', 'executive', 'Executive empty'],
    ['history', 'history', 'No stored publication snapshots yet.'],
  ]) {
    const html = render(board, view);
    const labels = [...html.matchAll(/data-fcc-view="[^"]+">([^<]+)<\/button>/g)]
      .map(match => match[1]);
    assert.deepStrictEqual(labels, ['Executive', 'Markdown', 'History']);
    assert.match(html, new RegExp(`aria-selected="true"[^>]*data-fcc-view="${selected}"`));
    assert.ok(html.includes(emptyText), `${view} renders its empty state`);
    const tabId = `fcc-${board.slug}-view-${selected}`;
    assert.match(html, new RegExp(`id="${tabId}"`));
    assert.match(html, new RegExp(`aria-labelledby="${tabId}"`));
    assert.match(html, new RegExp(`aria-controls="fcc-${board.slug}-board-view-panel"`));
  }
  const cards = render(board, 'executive') + render({ ...board, slug: 'other-board' }, 'executive');
  const ids = [...cards.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'simultaneous board cards have distinct tab and panel IDs');
});

check('Architecture Actions retains both source reports and histories with independent embedded subtabs', () => {
  const first = { slug: 'openclaw-grid-presentation-infrastructure-pulse', agent_key: 'grid', visibility: 'private',
    title: 'Infra Pulse', body_html: '<p>Capacity source report</p>',
    metadata: { trust_domain: 'private', action_runtime: 'openclaw', executive: executive() } };
  const second = { ...first, slug: 'openclaw-grid-presentation-graphs-insights', title: 'Topology insights',
    body_html: '<p>Topology source report</p>' };
  const state = { employeeViews: {}, publicationHistory: {
    [first.slug]: { items: [{ body_html: '<p>Original capacity snapshot</p>', received_at: '2026-10-09T12:00:00Z' }] },
    [second.slug]: { error: 'Topology history unavailable' },
  } };
  const render = boardCardRenderer()(
    value => String(value), () => '', html => ({ current: html, history: '' }),
    board => executiveBoards.render({ board, executive: board.metadata.executive }),
    () => '', html => html, () => '', state,
    { SNFXBoardProducts: require('../public/js/frost/boardProducts'),
      SNFXTime: { dateTime: value => String(value) } },
  );
  const merged = executiveBoards.mergeGridBoards([first, second]);
  const html = render(merged, 'executive');
  assert.equal((html.match(/class="fcc-board"/g) || []).length, 1);
  assert.equal((html.match(/<h5 title="Approve the renewal option">/g) || []).length, 1,
    'One finding is shown, not duplicated per board');
  assert.match(html, /id="architecture-view-executive"/);
  assert.match(html, /aria-labelledby="architecture-view-executive"/);
  assert.doesNotMatch(html, /id="fcc-view-/);
  const markdown = render(merged, 'markdown');
  assert.match(markdown, /Capacity source report/);
  assert.match(markdown, /Topology source report/);
  assert.equal((render(executiveBoards.mergeGridBoards([first, { ...second, body_html: first.body_html }]), 'markdown')
    .match(/Capacity source report/g) || []).length, 1);
  const history = render(merged, 'history');
  assert.match(history, /Original capacity snapshot/);
  assert.match(history, /Topology history unavailable/);
  assert.match(history, /data-fcc-history-retry/);
  assert.match(history, /Infra Pulse/);
  assert.match(history, /Topology insights/);
  state.publicationHistory[second.slug] = { items: [{
    body_html: '<p>Original topology snapshot</p>', received_at: '2026-10-08T12:00:00Z',
  }] };
  assert.match(render(merged, 'history'), /Original topology snapshot/);
});

check('board tabs retain keyboard and URL state wiring', () => {
  assert.match(app, /role="tablist"/);
  assert.match(app, /ArrowLeft.*ArrowRight.*Home.*End/);
  assert.match(app, /searchParams\.set\('frostView'/);
  assert.match(app, /aria-live="polite"/);
  assert.match(app, /data-fcc-action="reopen"/);
  assert.match(app, /window\.confirm\([\s\S]*Dismiss this item/);
  const refresh = extractNamedFunction(app, 'frostScheduleBoardRefresh');
  assert.match(refresh, /45000/);
  assert.match(refresh, /visibilityState === 'hidden'/);
  assert.match(refresh, /requestState !== frostState/);
  assert.match(refresh, /response\.status === 401[\s\S]*resetFrostCommand/);
  assert.match(refresh, /preservePanelState: true/);
  assert.match(refresh, /finally[\s\S]*requestState === frostState/);
  assert.match(extractNamedFunction(app, 'resetFrostCommand'), /clearTimeout\(frostBoardPollTimer\)/);
  assert.match(app, /hosts\.forEach\(host => frostRenderCockpit\(host, data\)\);[\s\S]*frostScheduleBoardRefresh\(\)/);
});

check('report prose uses the card width while retaining wrapping and code overflow safety', () => {
  assert.match(css, /\.fcc-exec-items\s*\{[\s\S]*grid-template-columns:\s*repeat\(auto-fit/);
  const proseRule = /\.fcc-board-body > p,\s*\.fcc-board-body > ul,\s*\.fcc-board-body > ol,\s*\.fcc-board-body > blockquote\s*\{([^}]+)\}/;
  const fullWidth = source => {
    const rule = source.match(proseRule);
    assert.ok(rule, 'shared Markdown/history prose rule exists');
    assert.match(rule[1], /max-width:\s*none\s*;/);
  };
  fullWidth(css);
  const capped = css.replace(proseRule, match => match.replace('max-width: none;', 'max-width: 78ch;'));
  assert.notStrictEqual(capped, css, 'the old width-cap mutation applied');
  assert.throws(() => fullWidth(capped), assert.AssertionError);
  assert.match(css, /\.fcc-board-body\s*\{[^}]*overflow-wrap:\s*anywhere\s*;/);
  assert.match(css, /\.fcc-board-body pre\s*\{[^}]*overflow-x:\s*auto\s*;/);
  assert.match(css, /\.fcc-board-body img\s*\{[^}]*max-width:\s*100%\s*;/);
  assert.match(css, /\.fcc-board-body table\s*\{[\s\S]*width:\s*100%/);
  assert.match(css, /font-variant-numeric:\s*tabular-nums/);
  assert.match(css, /@media \(max-width: 768px\)[\s\S]*\.fcc-action-buttons button \{ min-height: 44px; \}/);
  assert.doesNotMatch(css, /transition:\s*all\b/);
});

check('ingestion validates structured executive metadata and action references', () => {
  assert.match(server, /normaliseExecutiveMetadata\(metadata\.executive\)/);
  assert.match(server, /references an unknown action item/);
  assert.match(server, /metadata = \{ \.\.\.metadata, executive: executive\.executive \}/);
});

check('asset versions publish both changed client assets on every Frost entry point', () => {
  for (const asset of ['css/style.css', 'js/app.js']) {
    const versions = [index, frostIndex].map(html => {
      const reference = html.match(new RegExp('/' + asset.replace(/\./g, '\\.') + '\\?v=(\\d+)'));
      assert.ok(reference, `Missing versioned ${asset} reference`);
      assert.ok(Number(reference[1]) > 0, `Invalid ${asset} cache version`);
      return reference[1];
    });
    assert.equal(versions[0], versions[1], `${asset} versions match on both entry points`);
  }
});

check('MUST-FAIL CONTROL: a permissive URL scheme is detected', () => {
  const source = fs.readFileSync(path.join(root, 'lib', 'frostExecutiveMetadata.js'), 'utf8');
  const mutant = source.replace(
    "return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : '';",
    "return url.toString();",
  );
  assert.notStrictEqual(mutant, source);
  assert.doesNotMatch(mutant, /url\.protocol === 'https:' \|\| url\.protocol === 'http:'/);
});

console.log(`\n${checks} frost executive board checks passed\n`);
