'use strict';

// A split Council role is TWO agent rows that must present as ONE role.
//
// THE DEFECT. Four roles (nexus, sentinel, forge, keeper) run as a work-side
// agent on Scout and a home-side '-life' agent on OpenClaw. The overview grid
// rendered one tile per ROW, and a tile renders its banner art only -- the art
// has the agent's name and tagline painted into it, and each pair SHARES one
// image. So the two tiles of a pair were pixel-identical. Thirteen rows, four
// of which were indistinguishable duplicates, at exactly the surface whose job
// is to tell them apart. The name text in the markup is a fallback used only
// when there is no image, so it never rendered for any of them.
//
// WHAT IS NOT ALLOWED AS A FIX. frost_boards.agent_key is plain text with no
// foreign key, the '-life' keys match OpenClaw agent ids exactly, and the
// ingest upsert rewrites agent_key on every push. Merging the rows or
// repointing the boards would orphan published content and break the next push.
// So the grouping is presentation-only and this suite pins that.
//
// WHY THIS SUITE EXECUTES RATHER THAN GREPS. Every claim here is about what the
// renderer RETURNS -- how many tiles, what number is printed on one, whether a
// section exists. "The source mentions role_key" is satisfied by code that
// mentions it and ignores it. So the real functions are sliced out of the
// shipped app.js and run. If the extraction ever stops finding them that is a
// hard failure, not a silent skip.
//
// THE BUG SHAPE THIS IS AIMED AT. The count, the worst-status dot and the
// staleness caption used to come from two different lookups -- a per-key
// `counts` map for the number, the board list for the rest. Making one
// group-aware and not the other produces a tile whose count and status
// disagree: "0 boards" beside a red dot. Several checks below assert the two
// AGREE on the same fixture, which is a claim no single-value check can make.
//
// Run: node tests/frost-role-grouping.js

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const dalJs = fs.readFileSync(path.join(root, 'migrate/dal.js'), 'utf8');
const schemaSql = fs.readFileSync(path.join(root, 'migrate/schema.sql'), 'utf8');
const styleCss = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

// escapeHtml is the real one, not a stand-in. Several checks below feed hostile
// agent and board text through the renderers, and a test-local escaper would be
// testing the test rather than the shipped gate.
function extractFn(src, header) {
  const start = src.indexOf(header);
  assert.ok(start > -1, `could not find ${header} in the source -- this suite ` +
    'cannot run, which is a failure and not a pass');
  let depth = 0;
  let i = src.indexOf('{', start);
  assert.ok(i > -1, `no body for ${header}`);
  for (let j = i; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error(`unbalanced body for ${header}`);
}

const FROST_START = 'function frostTabOf(board) {';
const FROST_END = 'function frostRenderCockpit(container, data) {';

function frostRegion(src) {
  const a = src.indexOf(FROST_START);
  const b = src.indexOf(FROST_END);
  assert.ok(a > -1 && b > a,
    'the Frost command-center region could not be located in app.js -- the ' +
    'extraction is dead and every check below would be meaningless');
  return src.slice(a, b);
}

const REGION = frostRegion(appJs);

// `//` must be preceded by whitespace or start the line, so a `https://` inside
// a string literal is not mistaken for a comment and does not swallow the rest
// of the line along with any code the scan is supposed to see.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => line.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}
const ESCAPE_HTML = extractFn(appJs, 'function escapeHtml(str) {');
const STATE_LINE = (appJs.match(/let frostState = \{(?:[^\n]*\};|[\s\S]*?^\s*\};)/m) || [''])[0];
assert.ok(STATE_LINE, 'complete frostState declaration not found');
const ACTION_POLL_LINE = (appJs.match(/let frostActionPollTimer = null;\n/) || [''])[0];
assert.ok(ACTION_POLL_LINE, 'frostActionPollTimer declaration not found');

// A DOM stub just real enough for escapeHtml. textContent in, escaped markup
// out -- the same substitution a browser performs, so the assertions about
// hostile input mean what they say.
function fakeDocument() {
  return {
    createElement() {
      const node = { _text: '' };
      Object.defineProperty(node, 'textContent', {
        get() { return this._text; },
        set(value) { this._text = String(value); },
      });
      Object.defineProperty(node, 'innerHTML', {
        get() {
          return this._text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        },
      });
      return node;
    },
  };
}

const EXPORTS = [
  'frostTabOf', 'frostBoardsFor', 'frostRoleOf', 'frostAgentTabs',
  'frostRoleMembers', 'frostRoleTabs', 'frostBoardsForRole', 'frostResolveTab',
  'frostRoleLabel', 'frostCountLabel', 'frostRoleSection', 'frostCardGroups',
  'frostRenderIndex', 'frostRenderRoleIndex', 'frostRenderDetail',
  'frostRenderOverview', 'frostWorstStatus', 'frostReportParts',
  'frostExecutiveMetrics', 'frostExecutiveAction', 'frostExecutiveView',
  'frostBoardViewTabs', 'frostBoardCard', 'frostEmployeeParts', 'frostEmployeeReport',
  'frostReportStatuses', 'frostSetTab', 'frostActivateReportTab', 'frostReportTabKeydown',
];

// `mutate` lets the must-fail controls rebuild the SAME sandbox from deliberately
// broken source, which is the only way to show a check can go red.
function buildSandbox(mutate, document = fakeDocument()) {
  const region = mutate ? mutate(REGION) : REGION;
  const src = `${ESCAPE_HTML}\n${STATE_LINE}\n${ACTION_POLL_LINE}\n${region}\n${extractFn(appJs, 'function resetFrostCommand() {')}\n` +
    `return { ${EXPORTS.join(', ')}, resetFrostCommand, getState: () => frostState };`;
  // eslint-disable-next-line no-new-func
  return new Function('document', 'window', src)(document, {});
}

const F = buildSandbox();
const sectionDisplayLabel = new Function(
  `${extractFn(appJs, 'function sectionDisplayLabel(section) {')}; return sectionDisplayLabel;`
)();

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// Mirrors the live frost_agents table: four split roles, five unsplit. Written
// out in full rather than generated, so the '-life' spelling is data here and
// not a rule the fixture shares with the code under test.
const AGENT_ROWS = [
  ['nexus', 'NEXUS WORK', 'nexus', 'nexus-tab.png'],
  ['nexus-life', 'NEXUS LIFE', 'nexus', 'nexus-tab.png'],
  ['hub', 'HUB', 'hub', 'hub-tab.png'],
  ['atlas', 'ATLAS', 'atlas', 'atlas-tab.png'],
  ['sentinel', 'SENTINEL WORK', 'sentinel', 'sentinel-tab.png'],
  ['sentinel-life', 'SENTINEL LIFE', 'sentinel', 'sentinel-tab.png'],
  ['forge', 'FORGE WORK', 'forge', 'forge-tab.png'],
  ['forge-life', 'FORGE LIFE', 'forge', 'forge-tab.png'],
  ['keeper', 'KEEPER WORK', 'keeper', 'keeper-tab.png'],
  ['keeper-life', 'KEEPER LIFE', 'keeper', 'keeper-tab.png'],
  ['curator', 'CURATOR', 'curator', 'curator-tab.png'],
  ['grid', 'GRID', 'grid', 'grid-tab.png'],
  ['hearth', 'HEARTH', 'hearth', 'hearth-tab.png'],
];

// Board counts as measured on production.
const BOARD_COUNTS = {
  nexus: 4, 'nexus-life': 0, hub: 4, atlas: 3,
  sentinel: 1, 'sentinel-life': 0, forge: 1, 'forge-life': 0,
  keeper: 1, 'keeper-life': 1, curator: 1, grid: 1, hearth: 1,
};

function agentTab(row, i) {
  return {
    key: row[0], name: row[1], role_key: row[2],
    image_url: `/images/frost/${row[3]}`, tagline: `${row[1]} tagline`,
    accent_color: '#6c63ff', sort_order: i + 1, static: false,
  };
}

function makeData(overrides) {
  const o = overrides || {};
  const tabs = [
    { key: 'overview', name: 'Overview', image_url: '', static: true },
    ...AGENT_ROWS.map(agentTab),
    { key: 'mcp', name: 'MCP', image_url: '', static: true },
    { key: 'governance', name: 'Governance', image_url: '', static: true },
  ];
  const counts = Object.assign({}, BOARD_COUNTS, o.counts || {});
  const boards = [];
  Object.keys(counts).forEach(key => {
    for (let i = 0; i < counts[key]; i += 1) {
      boards.push({
        slug: `${key}-${i}`, agent_key: key, title: `${key} board ${i}`,
        summary: '', category: '', visibility: 'private',
        published_at: new Date(Date.now() - 3600000).toISOString(),
        synopsis: (o.status && o.status[key]) ? { status: o.status[key] } : {},
      });
    }
  });
  return { tabs, boards, ingestConfigured: true };
}

const DATA = makeData();

const tileKeys = html =>
  (html.match(/class="fcc-agent-tile[^"]*"[^>]*?data-fcc-tab="([a-z-]+)"/g) || [])
    .map(m => m.match(/data-fcc-tab="([a-z-]+)"/)[1]);

const OVERVIEW = F.frostRenderOverview(DATA);

console.log('\nfrost role grouping (WORK / PRIVATE)\n');

check('Command remains the stored template key while readers see Frost', () => {
  assert.strictEqual(sectionDisplayLabel({ template: 'command', label: 'Command' }), 'Frost');
  assert.strictEqual(sectionDisplayLabel({ template: 'architecture', label: 'Grid' }), 'Grid');
  assert.match(appJs, /SELF_RENDERING_TEMPLATES = new Set\(\['command', 'kometa', 'architecture'\]\)/);
});

// ---------------------------------------------------------------------------
// The defect: one tile per role
// ---------------------------------------------------------------------------

check('THE DEFECT: 13 agent rows render 9 tiles, not 13', () => {
  const keys = tileKeys(OVERVIEW);
  assert.strictEqual(keys.length, 9,
    `expected 9 role tiles, got ${keys.length}: ${keys.join(', ')}`);
});

check('each of the four pairs collapses to exactly one tile', () => {
  const keys = tileKeys(OVERVIEW);
  ['nexus', 'sentinel', 'forge', 'keeper'].forEach(role => {
    assert.strictEqual(keys.filter(k => k === role).length, 1,
      `${role} should have exactly one tile`);
    assert.ok(!keys.includes(`${role}-life`),
      `${role}-life still has a tile of its own -- the pair did not collapse`);
  });
});

check('the five unsplit agents are untouched', () => {
  // The other half of the claim. A rule that collapsed everything would satisfy
  // the count check above and would be a far worse defect than the original.
  const keys = tileKeys(OVERVIEW);
  ['hub', 'atlas', 'curator', 'grid', 'hearth'].forEach(k => {
    assert.ok(keys.includes(k), `${k} lost its tile`);
  });
});

check('a merged tile selects the BARE work key', () => {
  // The ingest key space and every existing link depend on this. Selecting a
  // synthesised "role id" would be a new key space nothing else knows about.
  const keys = tileKeys(OVERVIEW);
  assert.ok(keys.includes('keeper') && !keys.includes('keeper-life'),
    'the merged tile does not select the bare work key');
});

// ---------------------------------------------------------------------------
// The rollups agree with each other
// ---------------------------------------------------------------------------

function tileFor(html, key) {
  const re = new RegExp(`<button class="fcc-agent-tile[\\s\\S]*?data-fcc-tab="${key}"[\\s\\S]*?</button>`);
  const m = html.match(re);
  assert.ok(m, `no tile rendered for ${key}`);
  return m[0];
}

check('a merged tile prints the COMBINED board count', () => {
  // keeper = 1 work + 1 private. Either member's count alone is 1, so this
  // number can only read 2 if both halves were counted.
  assert.ok(/2 boards/.test(tileFor(OVERVIEW, 'keeper')),
    `keeper tile did not print the combined count: ${tileFor(OVERVIEW, 'keeper')}`);
  assert.ok(/4 boards/.test(tileFor(OVERVIEW, 'nexus')),
    'nexus tile should read 4 boards (4 work + 0 private)');
  assert.ok(/1 board</.test(tileFor(OVERVIEW, 'sentinel')),
    'sentinel tile should read 1 board (1 work + 0 private)');
});

check('a merged tile rolls status up across BOTH members', () => {
  // A quiet work side must not make the role "OK" when its private side is
  // critical -- the reason to look at the overview at all.
  const data = makeData({ status: { 'keeper-life': 'red' } });
  const tile = tileFor(F.frostRenderOverview(data), 'keeper');
  assert.ok(/fcc-agent-dot is-red/.test(tile),
    'a red board on the PRIVATE side did not reach the role tile');
});

check('THE DISAGREEMENT: count and status are read from one list', () => {
  // The exact bug shape being guarded. A work side with nothing and a private
  // side with one critical board must produce a tile that says "1 board" AND
  // carries the red dot. A per-key count map beside a group-aware status yields
  // "0 boards" next to a red dot -- each half individually plausible.
  const data = makeData({
    counts: { sentinel: 0, 'sentinel-life': 1 },
    status: { 'sentinel-life': 'red' },
  });
  const tile = tileFor(F.frostRenderOverview(data), 'sentinel');
  assert.ok(/fcc-agent-dot is-red/.test(tile),
    'the private side is critical and the tile shows no status');
  assert.ok(/1 board</.test(tile),
    `the tile claims a different number of boards than it has a status for: ${tile}`);
  assert.ok(!/0 board/.test(tile),
    'the tile says 0 boards while showing a status rolled up from one');
});

check('the Council stat still counts AGENTS, not tiles', () => {
  // Printing 9 here would make the merge look like four agents were deleted.
  // The council really does have thirteen members; nine is how many roles they
  // occupy, and that number is already carried by the grid itself.
  const m = OVERVIEW.match(/<span class="fcc-stat-num">(\d+)<\/span><span class="fcc-stat-label">Council/);
  assert.ok(m, 'the Council stat is gone');
  assert.strictEqual(m[1], '13',
    `Council reads ${m[1]}; merging tiles must not delete agents from the census`);
});

// ---------------------------------------------------------------------------
// The split, and the two kinds of nothing
// ---------------------------------------------------------------------------

check('a split role renders both labelled halves', () => {
  const html = F.frostRenderIndex('keeper', DATA);
  assert.ok(html.includes('WORK (Copilot)'), 'the WORK half is missing');
  assert.ok(html.includes('PRIVATE (OpenClaw)'), 'the PRIVATE half is missing');
  assert.ok(html.indexOf('WORK (Copilot)') < html.indexOf('PRIVATE (OpenClaw)'),
    'the private half leads; API order puts the work side first');
});

check('each half names its own agent, so the split is legible', () => {
  const html = F.frostRenderIndex('keeper', DATA);
  assert.ok(html.includes('KEEPER WORK') && html.includes('KEEPER LIFE'),
    'neither member name appears -- the halves are unlabelled');
});

check('split roles share a responsive two-domain grid, with each member rendered once', () => {
  for (const role of ['nexus', 'sentinel', 'forge', 'keeper']) {
    const html = F.frostRenderIndex(role, DATA);
    const columns = html.match(/<div class="fcc-role-columns">([\s\S]+)<\/div><p class="fcc-no-match"/);
    assert.ok(columns, `${role}: domain grid wrapper missing`);
    assert.deepStrictEqual([...columns[1].matchAll(/data-fcc-role-member="([^"]+)"/g)].map(m => m[1]),
      [role, role + '-life']);
  }
  assert.match(styleCss, /\.fcc-role-columns\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*300px\),\s*1fr\)\)/);
  assert.match(styleCss, /\.fcc-role-section\s*\{[^}]*min-width:\s*0/);
  assert.match(styleCss, /\.fcc-role-section \.fcc-cards\s*\{[^}]*minmax\(min\(100%,\s*260px\),\s*1fr\)/);
  assert.ok(!F.frostRenderIndex('hub', DATA).includes('fcc-role-columns'));
});

check('"NOTHING HERE YET": a zero-board twin renders an explicit empty state', () => {
  // sentinel-life exists and has published nothing. Three of the four private
  // agents are in this state, so it is the common case.
  const html = F.frostRenderIndex('sentinel', DATA);
  assert.ok(html.includes('PRIVATE (OpenClaw)'),
    'the empty private half vanished instead of reporting that it is empty');
  assert.ok(/fcc-role-empty/.test(html),
    'the empty half has no empty state -- it renders as a blank gap');
  assert.ok(html.includes('SENTINEL LIFE'),
    'the empty half does not even name the agent it stands for');
});

check('"NO SUCH THING": a role with no twin renders NO second section', () => {
  // The distinction this whole view exists for. An empty second half here would
  // claim HUB has a private side that is quiet, which is a different and false
  // statement. Same rule the server applies to empty static tabs.
  ['hub', 'atlas', 'curator', 'grid', 'hearth'].forEach(key => {
    const html = F.frostRenderIndex(key, DATA);
    assert.ok(!html.includes('PRIVATE (OpenClaw)'),
      `${key} has no twin but rendered a PRIVATE section`);
    assert.ok(!html.includes('WORK (Copilot)'),
      `${key} has no twin but was split anyway`);
    assert.ok(!/fcc-role-section/.test(html),
      `${key} rendered a role section despite being a role of one`);
  });
});

check('the two nothings do not render identically', () => {
  // Stated directly, because it is the property rather than either instance.
  const twinEmpty = F.frostRenderIndex('sentinel', DATA);
  const noTwin = F.frostRenderIndex('hub', DATA);
  assert.notStrictEqual(
    /fcc-role-empty/.test(twinEmpty), /fcc-role-empty/.test(noTwin),
    '"its private side published nothing" and "it has no private side" produce ' +
    'the same markup, which is the confusion this view was built to remove');
});

check('an unsplit role keeps its original single-list rendering', () => {
  const html = F.frostRenderIndex('hub', DATA);
  assert.ok(/fcc-index-head/.test(html) && /fcc-cards/.test(html),
    'the plain index lost its normal shape');
});

check('the role header count is the combined total', () => {
  const html = F.frostRenderIndex('keeper', DATA);
  const m = html.match(/<span class="fcc-index-count">([^<]+)<\/span>/);
  assert.ok(m, 'the header count is gone');
  assert.strictEqual(m[1], '2 boards',
    `role header reads "${m[1]}"; it must agree with the merged tile`);
});

check('an empty unsplit tab still uses the original empty state', () => {
  const data = makeData({ counts: { hub: 0 } });
  const html = F.frostRenderIndex('hub', data);
  assert.ok(html.includes('No boards published here yet.'),
    'the pre-existing empty state for an unsplit agent was lost');
});

// ---------------------------------------------------------------------------
// Key resolution -- no blank panes
// ---------------------------------------------------------------------------

check('a -life key resolves to its role, not to Overview', () => {
  ['nexus', 'sentinel', 'forge', 'keeper'].forEach(role => {
    assert.strictEqual(F.frostResolveTab(`${role}-life`, DATA), role,
      `${role}-life did not resolve to ${role}; a deep link to it would land ` +
      'on Overview or on a blank pane');
  });
});

check('a work key resolves to itself', () => {
  assert.strictEqual(F.frostResolveTab('keeper', DATA), 'keeper');
  assert.strictEqual(F.frostResolveTab('hub', DATA), 'hub');
});

check('static tabs resolve to themselves and are never grouped', () => {
  // mcp and governance are owned by the site, are not agents, and carry no
  // role_key. Pulling them into a group would be a category error.
  ['overview', 'mcp', 'governance'].forEach(k => {
    assert.strictEqual(F.frostResolveTab(k, DATA), k, `${k} was rewritten`);
  });
  const agentKeys = F.frostAgentTabs(DATA).map(t => t.key);
  ['overview', 'mcp', 'governance'].forEach(k => {
    assert.ok(!agentKeys.includes(k), `${k} is being treated as an agent`);
  });
});

check('an unknown key resolves to nothing, so the caller can fall back', () => {
  // Returning the key unchanged would let a bad key select a tab that does not
  // exist; returning '' hands the decision back to frostSetTab, which already
  // falls back to Overview.
  assert.strictEqual(F.frostResolveTab('not-an-agent', DATA), '');
  assert.strictEqual(F.frostResolveTab('', DATA), '');
});

check('frostSetTab resolves the key before it looks the tab up', () => {
  // Behavioural checks above prove the resolver. This pins that the resolver is
  // actually WIRED, and wired BEFORE the membership test -- calling it after
  // would be dead code, and the deep link would still blank.
  const src = extractFn(appJs, 'function frostSetTab(key, boardSlug, boardView) {');
  const resolve = src.indexOf('frostResolveTab(');
  const guard = src.indexOf('tabs.some(t => t.key === key)');
  assert.ok(resolve > -1, 'frostSetTab does not resolve the key at all');
  assert.ok(guard > -1, 'the tab-membership fallback is gone');
  assert.ok(resolve < guard,
    'the key is resolved AFTER the membership test, so a -life key still falls ' +
    'through to Overview');
});

check('a board on the private side is reachable through the role', () => {
  // The end-to-end path a recent-activity row takes: key resolves to the role,
  // and the role detail must then FIND the private board rather than falling
  // back to an index because it was looking in the wrong list.
  const slug = 'keeper-life-0';
  const key = F.frostResolveTab('keeper-life', DATA);
  const html = F.frostRenderDetail(key, DATA, slug);
  assert.ok(/fcc-detail/.test(html),
    'the private board was not found from its role and fell back to the index');
  assert.ok(html.includes('keeper-life board 0'), 'the wrong board was opened');
});

check('the detail pager spans the whole role, not one half', () => {
  // Paging that stops dead at the seam is how a reader concludes the private
  // side has nothing in it.
  const html = F.frostRenderDetail('keeper', DATA, 'keeper-0');
  assert.ok(/data-fcc-board="keeper-life-0"/.test(html),
    'the pager cannot reach the private half from the work half');
});

// ---------------------------------------------------------------------------
// Executive board views -- current signal first, history still reachable
// ---------------------------------------------------------------------------

const EXECUTIVE_BOARD = {
  slug: 'hub-pulse',
  agent_key: 'hub',
  title: 'Team Pulse',
  summary: 'A deliberately long generated source summary that must not lead.',
  visibility: 'private',
  published_at: new Date().toISOString(),
  synopsis: {
    status: 'amber',
    headline: '5 leadership loops need attention',
    items: ['Sovereignty capacity', 'MST scope', 'UNICEF handover'],
  },
  body_html: [
    '<h1>Team Pulse Board</h1>',
    '<h2>Current status</h2>',
    '<table><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody>',
    '<tr><td>People with signals</td><td>7 active</td></tr>',
    '<tr><td>Open leadership loops</td><td>5</td></tr></tbody></table>',
    '<h2>Weekly Pulse - 2026-09-28</h2><p>Current weekly evidence.</p>',
    '<h3>Suggested next move</h3><p>Close the two architect handoffs first.</p>',
    '<h2>Weekly Pulse - 2026-09-21</h2><p>Older weekly evidence.</p>',
    '<h2>Weekly Pulse - 2026-09-14</h2><p>Oldest weekly evidence.</p>',
  ].join(''),
};

check('dated board history is separated from the current report', () => {
  const parts = F.frostReportParts(EXECUTIVE_BOARD.body_html);
  assert.ok(parts.current.includes('2026-09-28'), 'the newest run is not current');
  assert.ok(!parts.current.includes('2026-09-21'), 'previous evidence leaked into current');
  assert.ok(parts.history.includes('2026-09-21') && parts.history.includes('2026-09-14'),
    'previous runs are not preserved in history');
  assert.strictEqual(parts.historyCount, 2, 'history count does not match previous runs');
  assert.ok(!parts.current.includes('<h1>Team Pulse Board</h1>'),
    'the source title is repeated inside its own board');
});

check('the executive view projects measured status fields as compact metrics', () => {
  const metrics = F.frostExecutiveMetrics(F.frostReportParts(EXECUTIVE_BOARD.body_html).current);
  assert.deepStrictEqual(metrics, [
    { label: 'People with signals', value: '7 active' },
    { label: 'Open leadership loops', value: '5' },
  ]);
});

check('the executive view extracts a concrete recommended next move', () => {
  const parts = F.frostReportParts(EXECUTIVE_BOARD.body_html);
  assert.strictEqual(F.frostExecutiveAction(parts.sections),
    'Close the two architect handoffs first.');
});

check('board detail defaults to executive signal, not the accumulated document', () => {
  const html = F.frostBoardCard(EXECUTIVE_BOARD, 'overview');
  assert.ok(html.includes('Executive View') && html.includes('Priority Signals'),
    'the default executive surface is missing');
  assert.ok(html.includes('5 leadership loops need attention'),
    'the producer synopsis is not the lead');
  assert.ok(html.includes('Recommended Next Move'),
    'the actionable recommendation is missing');
  assert.ok(html.includes('See Previous (2)'),
    'history has no explicit navigation');
  assert.ok(!html.includes('Older weekly evidence.'),
    'historical prose is still rendered in the default view');
  assert.ok(!html.includes(EXECUTIVE_BOARD.summary),
    'the generated wall-of-text summary still leads despite a synopsis');
});

check('current and previous are distinct navigable board subviews', () => {
  const current = F.frostBoardCard(EXECUTIVE_BOARD, 'current');
  const history = F.frostBoardCard(EXECUTIVE_BOARD, 'history');
  assert.ok(current.includes('Current weekly evidence.') && !current.includes('Older weekly evidence.'),
    'Current Report contains previous runs');
  assert.ok(history.includes('Older weekly evidence.') && !history.includes('Current weekly evidence.'),
    'See Previous does not isolate historic runs');
  assert.ok(/data-fcc-view="history"/.test(history) && /aria-selected="true"/.test(history),
    'the history subview is not represented as an accessible selected tab');
});

check('executive board controls remain keyboard-visible and mobile-sized', () => {
  assert.match(styleCss, /\.fcc-board-view:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  assert.match(styleCss, /@media \(max-width: 768px\)[^]*?\.fcc-board-view\s*\{[^}]*min-height:\s*44px/);
  assert.match(styleCss, /\.fcc-board-history\s*\{[^}]*border-left:/);
  assert.doesNotMatch(styleCss, /\.fcc-board-view\s*\{[^}]*transition:\s*all/);
});

const { render: renderMarkdown } = require('../lib/frostMarkdown');
const PEOPLE_SOURCE = renderMarkdown([
  '# Synthetic prep board', '## Current status', '| Field | Value |', '| --- | --- |',
  '| Dashboard | People overview |', '| Source path | leadership/prep.md |',
  '| Date | 2026-09-30 |', '## Active prep boards',
  '### 2026-09-30 - Scheduled prep refresh', 'Current shared introduction.',
  '#### Avery Example - 2026-10-02 Connect Plan', 'Avery current appointment.', 'Status: Yellow',
  '##### Notes', 'Avery nested notes.',
  '#### Blair Sample - 2026-10-05 10:00', 'Blair current appointment.',
  '#### Shared team and vendor context - through 2026-10-10', 'Current vendor context.',
  '#### Unknown context', 'Current unknown context.',
  '### 2026-09-29 - Scheduled prep refresh', 'Previous shared introduction.',
  '#### Avery Example - 2026-10-02 Connect Plan', 'Avery previous appointment.',
  '#### Avery Example - 2026-10-06 10:00', 'Avery second previous appointment.',
  '#### Casey Fixture - 2026-10-05 11:00', 'Casey previous appointment.',
  '#### Shared team context - 2026-10-01', 'Previous vendor context.',
  '### 2026-09-28 - Weekly prep refresh', 'Oldest shared introduction.',
  '#### Avery Example - Project carry-forward', 'Avery carry-forward.',
  '#### Team Strategic meeting - 2026-10-01 09:00', 'Team meeting context.',
  '### 2026-09-27 - Training readiness', 'Training shared evidence.',
  '## Prep format', 'Permanent reference format.',
  '## Enrichment', 'Permanent reference evidence.',
].join('\n'));
const PEOPLE_REPORT = F.frostReportParts(PEOPLE_SOURCE);

check('dated employee H4s stay inside their H3 report, with references kept current', () => {
  assert.strictEqual(PEOPLE_REPORT.historyCount, 3);
  assert.match(PEOPLE_REPORT.current, /Avery current appointment/);
  assert.match(PEOPLE_REPORT.current, /Blair current appointment/);
  assert.match(PEOPLE_REPORT.current, /Current vendor context/);
  assert.match(PEOPLE_REPORT.current, /Permanent reference evidence/);
  assert.doesNotMatch(PEOPLE_REPORT.current, /previous appointment|carry-forward|Training shared evidence/);
  assert.match(PEOPLE_REPORT.history, /Avery previous appointment/);
  assert.match(PEOPLE_REPORT.history, /Casey previous appointment/);
  assert.match(PEOPLE_REPORT.history, /Avery carry-forward/);
  assert.doesNotMatch(PEOPLE_REPORT.history, /current appointment|Permanent reference/);
  for (const marker of [
    'Current shared introduction.', 'Avery current appointment.', 'Avery nested notes.',
    'Blair current appointment.', 'Current vendor context.', 'Current unknown context.',
    'Previous shared introduction.', 'Avery previous appointment.', 'Avery second previous appointment.',
    'Casey previous appointment.', 'Previous vendor context.', 'Oldest shared introduction.',
    'Avery carry-forward.', 'Team meeting context.', 'Training shared evidence.',
    'Permanent reference format.', 'Permanent reference evidence.',
  ]) assert.strictEqual((PEOPLE_REPORT.current + PEOPLE_REPORT.history).split(marker).length - 1, 1, marker);
});

check('one dated H3 run does not manufacture previous reports from appointment dates', () => {
  const html = '<h2>Prep</h2><h3>2026-09-30 - Refresh</h3>' +
    '<h4>Avery Example - 2026-10-02</h4><p>First.</p>' +
    '<h4>Blair Sample - 2026-10-05</h4><p>Second.</p>';
  const report = F.frostReportParts(html);
  assert.strictEqual(report.current, html);
  assert.strictEqual(report.history, '');
  assert.strictEqual(report.historyCount, 0);
  const undated = html.replace('2026-09-30 - Refresh', 'Refresh');
  assert.strictEqual(F.frostReportParts(undated).history, '');
});

check('explicit history and ordinary documents keep all body content', () => {
  const report = F.frostReportParts('<p>Intro</p><h2>Current</h2><p>Now</p>' +
    '<h2>History</h2><h3>2026-08-01</h3><p>Then</p><h3>2026-07-01</h3><p>Earlier</p>' +
    '<h2>Reference</h2><p>Always</p>');
  assert.match(report.current, /Intro/);
  assert.match(report.current, /Always/);
  assert.match(report.history, /Then/);
  assert.match(report.history, /Earlier/);
  assert.strictEqual(report.historyCount, 2);
  assert.doesNotMatch(report.current, /Then|Earlier/);
  assert.strictEqual(F.frostReportParts('<p>No headings</p>').current, '<p>No headings</p>');
});

check('quoted dated headings cannot split reports or invent people', () => {
  const html = renderMarkdown('## Current\n> ### 2026-09-30\n> #### Quoted Person - 2026-10-01\n> Quoted evidence.\n\n' +
    '> ### 2026-09-29\n> Older quote.\n\n## Reference\nReference evidence.');
  const report = F.frostReportParts(html);
  assert.strictEqual(report.current, html);
  assert.strictEqual(report.history, '');
  assert.deepStrictEqual(F.frostEmployeeParts(html).names, []);
  const context = '<h3>2026-09-30</h3><h4>Unknown context - 2026-10-01</h4><p>Shared.</p>';
  assert.deepStrictEqual(F.frostEmployeeParts(context).names, []);
});

check('Current and Previous retain every source person in the same order, without shared identities', () => {
  const names = ['Avery Example', 'Blair Sample', 'Casey Fixture'];
  assert.deepStrictEqual(F.frostEmployeeParts(PEOPLE_REPORT.current, PEOPLE_SOURCE).names, names);
  assert.deepStrictEqual(F.frostEmployeeParts(PEOPLE_REPORT.history, PEOPLE_SOURCE).names, names);
  const renamed = PEOPLE_SOURCE.replaceAll('Avery Example', 'Dana Newlabel');
  assert.ok(F.frostEmployeeParts(renamed).names.includes('Dana Newlabel'));
  assert.ok(!F.frostEmployeeParts(renamed).names.includes('Avery Example'));
});

check('people absent from the current refresh stay selectable without making old notes current', () => {
  const html = F.frostEmployeeReport(PEOPLE_REPORT.current, PEOPLE_SOURCE, 'person:Casey Fixture', false);
  assert.match(html, /aria-selected="true" tabindex="0" data-fcc-person="person:Casey Fixture"/);
  assert.match(html, /Casey Fixture has no notes in the current report/);
  assert.match(html, /Select See Previous for earlier notes/);
  assert.match(html, /Current shared introduction/);
  assert.doesNotMatch(html, /Casey previous appointment|Avery current appointment|Blair current appointment/);
  const previous = F.frostEmployeeReport(PEOPLE_REPORT.history, PEOPLE_SOURCE, 'person:Casey Fixture', true);
  assert.match(previous, /Casey previous appointment/);
  assert.doesNotMatch(previous, /has no notes/);
});

check('people without historical notes stay visible in Previous with a truthful empty state', () => {
  const html = F.frostEmployeeReport(PEOPLE_REPORT.history, PEOPLE_SOURCE, 'person:Blair Sample', true);
  assert.match(html, /aria-selected="true" tabindex="0" data-fcc-person="person:Blair Sample"/);
  assert.match(html, /Blair Sample has no notes in previous reports/);
  assert.doesNotMatch(html, /Blair current appointment|Casey previous appointment/);
  const sharedOnly = '<h3>2026-10-01 - Refresh</h3><p>No individual updates.</p>';
  const current = F.frostEmployeeReport(sharedOnly, PEOPLE_SOURCE, 'person:Casey Fixture', false);
  assert.match(current, /data-fcc-person="person:Casey Fixture"/);
  assert.match(current, /has no notes in the current report/);
  assert.match(current, /No individual updates/);
});

check('producer roster keeps all active members including vendors with no report and separates former members', () => {
  const roster = [
    { name: 'Avery Example', role: 'employee' },
    { name: 'New Member', role: 'employee' },
    { name: 'Vendor Example', role: 'vendor' },
  ];
  const current = F.frostEmployeeReport(PEOPLE_REPORT.current, PEOPLE_SOURCE, 'person:Vendor Example', false, roster);
  assert.match(current, /Vendor Example \(vendor\)/);
  assert.match(current, /data-fcc-person="person:New Member"/);
  assert.match(current, /Vendor Example has no notes in the current report/);
  assert.doesNotMatch(current, /data-fcc-person="person:Casey Fixture"|data-fcc-person="person:Blair Sample"/);
  const history = F.frostEmployeeReport(PEOPLE_REPORT.history, PEOPLE_SOURCE, 'person:Casey Fixture', true, roster);
  assert.match(history, /Casey Fixture \(historical\)/);
  assert.match(history, /Casey previous appointment/);
  const empty = F.frostEmployeeReport('<p>Waiting for refresh.</p>', '', 'person:New Member', false, roster);
  assert.match(empty, /New Member has no notes in the current report/);
  assert.match(empty, /Waiting for refresh/);
});

check('roster names are normalized for joins and escaped in tabs and missing-note messages', () => {
  const roster = [{ name: 'Avéry Example', role: 'employee' }, { name: '<img src=x onerror=evil()>', role: 'vendor' }];
  const current = F.frostEmployeeReport(PEOPLE_REPORT.current, PEOPLE_SOURCE, 'person:Avéry Example', false, roster);
  assert.match(current, /Avery current appointment/);
  assert.doesNotMatch(current, /has no notes|<img/);
  const missing = F.frostEmployeeReport(PEOPLE_REPORT.current, PEOPLE_SOURCE,
    'person:<img src=x onerror=evil()>', false, roster);
  assert.doesNotMatch(missing, /<img/);
  assert.match(missing, /&lt;img/);
});

check('one person spans every dated history block including repeat appointments and carry-forward', () => {
  const html = F.frostEmployeeReport(PEOPLE_REPORT.history, PEOPLE_SOURCE, 'person:Avery Example', true);
  assert.match(html, /Avery previous appointment/);
  assert.match(html, /Avery second previous appointment/);
  assert.match(html, /Avery carry-forward/);
  assert.match(html, /Previous shared introduction/);
  assert.match(html, /Oldest shared introduction/);
  assert.doesNotMatch(html, /Casey previous appointment|Previous vendor context|Team meeting context/);
  assert.match(html, /aria-selected="true" tabindex="0" data-fcc-person="person:Avery Example"/);
  assert.match(html, /role="tabpanel" tabindex="0" aria-labelledby="fcc-person-2"/);
});

check('All and Shared preserve unknown and shared content without pretending it belongs to a person', () => {
  const all = F.frostEmployeeReport(PEOPLE_REPORT.current, PEOPLE_SOURCE, '', false);
  const shared = F.frostEmployeeReport(PEOPLE_REPORT.current, PEOPLE_SOURCE, 'shared', false);
  const person = F.frostEmployeeReport(PEOPLE_REPORT.current, PEOPLE_SOURCE, 'person:Avery Example', false);
  for (const html of [all, shared]) {
    assert.match(html, /Current unknown context/);
    assert.match(html, /Current vendor context/);
    assert.match(html, /Permanent reference evidence/);
  }
  assert.doesNotMatch(shared, /Avery current appointment|Blair current appointment|Avery nested notes/);
  assert.match(person, /Avery nested notes/);
  assert.match(person, /Current shared introduction/);
  assert.doesNotMatch(person, /Current unknown context|Blair current appointment/);
});

check('missing selections and boards without person structure fall back without hiding source', () => {
  const fallback = F.frostEmployeeReport(PEOPLE_REPORT.current, PEOPLE_SOURCE, 'person:Missing', false);
  assert.match(fallback, /aria-selected="true" tabindex="0" data-fcc-person=""/);
  assert.match(fallback, /Avery current appointment/);
  assert.match(fallback, /Blair current appointment/);
  const source = '<h2>Service</h2><p>Neutral service evidence.</p><h4>Unknown notes</h4><p>More detail.</p>';
  const plain = F.frostEmployeeReport(source, source, 'shared', false);
  assert.ok(plain.includes(source));
  assert.doesNotMatch(plain, /role="tablist"/);
});

check('derived outline labels and bullet counts never become executive priorities or health', () => {
  const board = { ...EXECUTIVE_BOARD, body_html: PEOPLE_SOURCE,
    synopsis: { derived: true, status: 'green', headline: '120 items', items: ['Headline', 'Wins', 'Risks', 'Ask'] } };
  const executive = F.frostBoardCard(board, 'overview');
  assert.doesNotMatch(executive, /Priority Signals|120 items|Wins|is-green|fcc-exec-metric/);
  assert.match(executive, /No executive snapshot was published/);
  const current = F.frostBoardCard(board, 'current');
  assert.match(current, /Dashboard/);
  assert.match(current, /leadership\/prep\.md/);
});

check('metadata cannot mask later measured tables, including zeroes and quantities with units', () => {
  const html = PEOPLE_REPORT.current + renderMarkdown([
    '| Observation | Value |', '| --- | --- |',
    '| Open loops | 0 |', '| Completion | 92% |', '| Latency | 42ms |', '| Active people | 7 active |',
  ].join('\n'));
  assert.deepStrictEqual(F.frostExecutiveMetrics(html), [
    { label: 'Open loops', value: '0' }, { label: 'Completion', value: '92%' },
    { label: 'Latency', value: '42ms' }, { label: 'Active people', value: '7 active' },
  ]);
  assert.deepStrictEqual(F.frostExecutiveMetrics('<table><tr><td>Source</td><td>123</td></tr>' +
    '<tr><td>As of</td><td>2026-09-30</td></tr><tr><td>Dashboard</td><td>5</td></tr></table>'), []);
  assert.deepStrictEqual(F.frostExecutiveMetrics('<table><tr><td>Report throughput</td><td>4/7</td></tr>' +
    '<tr><td>Source events</td><td>12</td></tr></table>'),
  [{ label: 'Report throughput', value: '4/7' }, { label: 'Source events', value: '12' }]);
  assert.deepStrictEqual(F.frostExecutiveMetrics(renderMarkdown('| Metric | Value | Trend |\n| --- | --- | --- |\n| Errors | 0 | Stable |')),
    [{ label: 'Errors', value: '0' }]);
  assert.deepStrictEqual(F.frostExecutiveMetrics(renderMarkdown('| Person | Meeting | Notes |\n| --- | --- | --- |\n| Avery Example | 10:00 | Prep |')), []);
});

check('explicit color status tokens use the same semantic dots and labels everywhere', () => {
  for (const [label, [tone, word]] of Object.entries({ Green: ['ok', 'OK'], Yellow: ['issue', 'Issue'],
    Amber: ['issue', 'Issue'], Red: ['critical', 'Critical'], Blue: ['ok', 'OK'],
    Grey: ['unknown', 'Unknown'], Gray: ['unknown', 'Unknown'] })) {
    const html = F.frostReportStatuses('<table><tr><td>' + label + '</td></tr></table>');
    assert.match(html, new RegExp('class="fcc-report-status is-' + label.toLowerCase().replace('gray', 'grey') + '"'));
    assert.ok(html.includes('data-tone="' + tone + '" aria-hidden="true"></span>' + word));
    assert.strictEqual(F.frostReportStatuses(html), html, 'decoration must be idempotent');
  }
  for (const text of ['<p>Status: Amber — review needed.</p>', '<li>RAG: Red</li>',
    '<p><strong>Health:</strong> <em>Green</em></p>']) {
    assert.match(F.frostReportStatuses(text), /fcc-report-status-icon/);
  }
  for (const [symbol, tone] of Object.entries({ '🟢': 'ok', '🔵': 'ok', '🟡': 'issue', '🔴': 'critical',
    '✅': 'ok', '⚠️': 'issue', '❌': 'critical' })) {
    const html = F.frostReportStatuses('<p>' + symbol + ' Signal</p>');
    assert.ok(html.includes('data-tone="' + tone + '"'));
    assert.ok(html.includes('role="img" aria-label='));
    assert.strictEqual(F.frostReportStatuses(html), html);
  }
  assert.match(styleCss, /\.frost-status-dot\[data-tone="ok"\]::before \{ content: '\\2713';/);
  assert.match(styleCss, /\.frost-status-dot\[data-tone="issue"\]::before \{ content: '!';/);
  assert.match(styleCss, /\.frost-status-dot\[data-tone="critical"\]::before \{ content: '\\00d7';/);
  assert.match(styleCss, /prefers-reduced-motion: reduce[^}]*\.frost-status-dot::after \{ animation: none;/);
});

check('status decoration does not infer health from prose, neutral headings, links, code or unknown tokens', () => {
  for (const html of ['<h4>Green</h4>', '<p>Green energy project</p>', '<p>Everything is fine</p>',
    '<p>Status: blocked</p>', '<p>Status: amberish</p>', '<p><a href="/red">Red</a></p>',
    '<pre><code>Status: Red</code></pre>', '<p><code>Amber</code></p>',
    '<p><img src="/red.png" alt="Status: Red" /></p>']) assert.strictEqual(F.frostReportStatuses(html), html);
});

check('hostile person labels, source text, synopsis and metric values remain safely escaped', () => {
  const hostileName = 'Avery "][onclick=alert(1)] <img src=x onerror=alert(1)>';
  const source = renderMarkdown('### 2026-09-30 - Refresh\n#### ' + hostileName +
    ' - 2026-10-01\nStatus: Red <script>alert(2)</script>\n[Amber](javascript:alert(3))');
  const html = F.frostEmployeeReport(source, source, 'person:' + hostileName, false);
  assert.doesNotMatch(html, /<script|<img|data-fcc-person="[^"]*"[^>]* onclick=|href="javascript:/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&quot;/);
  assert.match(html, /&lt;script&gt;/);
  const executive = F.frostExecutiveView({
    synopsis: { headline: '<svg onload=alert(1)>', items: ['<script>alert(2)</script>'], status: 'red" onmouseover="bad' },
  }, { current: '<table><tr><td>Quantity</td><td>7 &lt;script&gt;</td></tr></table>', sections: [] });
  assert.doesNotMatch(executive, /<svg|<script|onmouseover="/);
  assert.match(executive, /7 &lt;script&gt;/);
});

function navigationHarness() {
  let focus = null;
  let parsedTabs = [];
  const panel = {
    style: { setProperty() {} }, scrollTop: 0, querySelector() { return null; },
    set innerHTML(html) {
      parsedTabs = [...html.matchAll(/<button[^>]*data-fcc-(view|person)="([^"]*)"[^>]*>/g)].map(match => {
        const node = {
          dataset: { [match[1] === 'view' ? 'fccView' : 'fccPerson']: match[2] },
          focus() { focus = node; },
          closest(selector) {
            return selector === '[role="tablist"]'
              ? { querySelectorAll: () => parsedTabs.filter(tab => (tab.dataset.fccView !== undefined) === (node.dataset.fccView !== undefined)) }
              : node;
          },
        };
        return node;
      });
    },
  };
  const host = { innerHTML: 'account content' };
  const document = {
    ...fakeDocument(),
    querySelector() {
      return { querySelectorAll: () => [], querySelector: () => panel };
    },
    querySelectorAll(selector) {
      return selector === '.custom-body--command' ? [host] :
        parsedTabs.filter(tab => selector.includes('data-fcc-person') ? tab.dataset.fccPerson !== undefined : tab.dataset.fccView !== undefined);
    },
  };
  const api = buildSandbox(null, document);
  const data = makeData();
  data.boards.push({ ...EXECUTIVE_BOARD, slug: 'people', body_html: PEOPLE_SOURCE });
  api.getState().data = data;
  api.frostSetTab('hub', 'people', 'current');
  return { api, host, get focus() { return focus; }, tabs: () => parsedTabs };
}

check('employee selection is per view; arrows/Home/End restore focus to the replaced active tab', () => {
  const harness = navigationHarness();
  const api = harness.api;
  const avery = () => harness.tabs().find(tab => tab.dataset.fccPerson === 'person:Avery Example');
  api.frostActivateReportTab(avery());
  assert.strictEqual(api.getState().employeeViews.current, 'person:Avery Example');
  assert.strictEqual(harness.focus.dataset.fccPerson, 'person:Avery Example');
  let prevented = 0;
  api.frostReportTabKeydown({ target: avery(), key: 'End', preventDefault() { prevented++; } });
  assert.strictEqual(harness.focus.dataset.fccPerson, 'person:Casey Fixture');
  api.frostReportTabKeydown({ target: harness.focus, key: 'ArrowRight', preventDefault() { prevented++; } });
  assert.strictEqual(harness.focus.dataset.fccPerson, '');
  api.frostReportTabKeydown({ target: harness.focus, key: 'ArrowLeft', preventDefault() { prevented++; } });
  assert.strictEqual(harness.focus.dataset.fccPerson, 'person:Casey Fixture');
  api.frostReportTabKeydown({ target: harness.focus, key: 'Home', preventDefault() { prevented++; } });
  assert.strictEqual(harness.focus.dataset.fccPerson, '');
  assert.strictEqual(prevented, 4);
  api.frostActivateReportTab(avery());
  api.frostActivateReportTab(harness.tabs().find(tab => tab.dataset.fccView === 'history'));
  assert.strictEqual(harness.focus.dataset.fccView, 'history');
  api.frostActivateReportTab(harness.tabs().find(tab => tab.dataset.fccPerson === 'person:Casey Fixture'));
  assert.strictEqual(api.getState().employeeViews.history, 'person:Casey Fixture');
  api.frostActivateReportTab(harness.tabs().find(tab => tab.dataset.fccView === 'current'));
  assert.strictEqual(api.getState().employeeViews.current, 'person:Avery Example');
  assert.strictEqual(api.getState().employeeViews.history, 'person:Casey Fixture');
});

check('board changes, back navigation and account reset clear person selections', () => {
  const { api, host } = navigationHarness();
  api.getState().employeeViews.current = 'person:Avery Example';
  api.frostSetTab('hub', 'hub-0');
  assert.deepStrictEqual(api.getState().employeeViews, {});
  api.getState().employeeViews.current = 'person:Avery Example';
  api.frostSetTab('hub', null);
  assert.deepStrictEqual(api.getState().employeeViews, {});
  api.getState().employeeViews.history = 'person:Casey Fixture';
  const before = api.getState();
  api.resetFrostCommand();
  assert.notStrictEqual(api.getState(), before);
  assert.deepStrictEqual(api.getState().employeeViews, {});
  assert.strictEqual(api.getState().data, null);
  assert.strictEqual(api.getState().activeView, 'overview');
  assert.strictEqual(host.innerHTML, '');
});

// ---------------------------------------------------------------------------
// The grouping key is CARRIED, not derived
// ---------------------------------------------------------------------------

check('THE RULE: grouping never performs surgery on the "-life" suffix', () => {
  // The suffix is part of an OpenClaw agent id. Deriving the group by stripping
  // it is string surgery on an identifier that means something elsewhere, and
  // it fails silently -- in the direction of showing two identical tiles again.
  //
  // Comments are stripped first. The prose in this region legitimately DISCUSSES
  // the '-life' spelling at length -- explaining why it is not stripped is the
  // point -- and scanning raw text turns that explanation into five phantom
  // hits. A guard that fires on its own rationale is a guard that gets deleted.
  const actionBoundary = REGION.indexOf('function frostBoardActionRuntime');
  assert.ok(actionBoundary > -1, 'board action boundary not found after the grouping code');
  const surgery = stripComments(REGION.slice(0, actionBoundary))
    .match(/['"`/][^'"`\n]*-life[^'"`\n]*['"`/]/g) || [];
  assert.deepStrictEqual(surgery, [],
    `the grouping region derives from the '-life' spelling: ${surgery.join(' | ')}`);
});

check('a differently-spelled role still groups, because role_key is read', () => {
  // The check above is negative; this is the positive one. A pair whose member
  // key does NOT end in '-life' must still collapse. Suffix-stripping passes
  // the negative check by accident and fails this.
  const data = makeData();
  data.tabs.push(
    { key: 'echo', name: 'ECHO WORK', role_key: 'echo', image_url: '/i/e.png', static: false },
    { key: 'echo-home', name: 'ECHO HOME', role_key: 'echo', image_url: '/i/e.png', static: false }
  );
  const members = F.frostRoleMembers('echo', data).map(m => m.key);
  assert.deepStrictEqual(members, ['echo', 'echo-home'],
    'a role declared by role_key did not group');
  assert.strictEqual(tileKeys(F.frostRenderOverview(data)).length, 10,
    'the extra role did not collapse into a single tile');
});

check('a tab with no role_key is its own role, not a null group', () => {
  // The degradation path if the backfill ever misses a row. Falling into a
  // shared null group would merge unrelated agents into one tile -- a wrong
  // answer that looks confident.
  const data = makeData();
  data.tabs.push({ key: 'lone', name: 'LONE', image_url: '', static: false });
  assert.strictEqual(F.frostRoleOf({ key: 'lone' }), 'lone');
  assert.deepStrictEqual(F.frostRoleMembers('lone', data).map(m => m.key), ['lone']);
});

// ---------------------------------------------------------------------------
// Nothing was merged or repointed
// ---------------------------------------------------------------------------

check('no board agent_key is rewritten anywhere in the grouping', () => {
  assert.ok(!/agent_key\s*=/.test(REGION),
    'the client assigns to agent_key -- boards must never be repointed');
  const keys = new Set();
  DATA.boards.forEach(b => keys.add(b.agent_key));
  F.frostRoleTabs(DATA).forEach(t => F.frostBoardsForRole(F.frostRoleOf(t), DATA)
    .forEach(b => assert.ok(keys.has(b.agent_key), 'a board key changed in flight')));
  assert.strictEqual(keys.size, 10,
    `expected the 10 agent keys that own boards, got ${[...keys].join(', ')}`);
});

check('all 13 agent rows are still seeded, so ingest keys stay valid', () => {
  // server.js builds knownTabKeys from every agent row; a key that stopped
  // existing would make ingest drop pushes to it, silently, to NULL.
  ['nexus-life', 'sentinel-life', 'forge-life', 'keeper-life'].forEach(k => {
    assert.ok(schemaSql.includes(`'${k}'`), `${k} is no longer seeded`);
  });
  assert.ok(/knownTabKeys = new Set\(\[\s*\.\.\.agents\.map\(a => a\.key\)/.test(serverJs),
    'ingest no longer derives its key space from every agent row');
});

// ---------------------------------------------------------------------------
// Schema and DAL
// ---------------------------------------------------------------------------

const frostBlock = schemaSql
  .split('-- >>> FROST COMMAND CENTER BEGIN')[1]
  .split('-- <<< FROST COMMAND CENTER END')[0];

check('CONTROL: the Frost schema block was actually located', () => {
  assert.ok(frostBlock && frostBlock.length > 500 &&
    frostBlock.includes('CREATE TABLE IF NOT EXISTS frost_agents'),
  'the block extraction is inert, so the schema checks below prove nothing');
});

check('role_key is added idempotently', () => {
  assert.ok(/ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS role_key/.test(frostBlock),
    'role_key is not added, or not idempotently -- server.js re-applies this ' +
    'block on every boot');
});

check('both backfills are guarded, so a restart cannot stomp a hand edit', () => {
  const updates = frostBlock.match(/UPDATE frost_agents SET role_key[\s\S]*?;/g) || [];
  assert.strictEqual(updates.length, 2,
    `expected exactly two role_key backfills, found ${updates.length}`);
  updates.forEach(u => assert.ok(/role_key IS NULL/.test(u),
    `an unguarded backfill would overwrite a hand-tuned role_key on every ` +
    `restart:\n${u}`));
});

check('the pair mapping runs BEFORE the default-to-own-key', () => {
  // Order is load-bearing. The generic default would claim the four '-life'
  // rows as their own roles, and the IS NULL guard would then stop the pair
  // mapping from ever correcting them -- permanently, and silently.
  const pair = frostBlock.indexOf("('nexus-life',    'nexus')");
  const fallback = frostBlock.indexOf('SET role_key = key WHERE role_key IS NULL');
  assert.ok(pair > -1, 'the explicit pair mapping is gone');
  assert.ok(fallback > -1, 'the default-to-own-key backfill is gone');
  assert.ok(pair < fallback,
    'the default runs first and permanently ungroups every split role');
});

check('all four pairs are mapped', () => {
  [['nexus-life', 'nexus'], ['sentinel-life', 'sentinel'],
    ['forge-life', 'forge'], ['keeper-life', 'keeper']].forEach(([m, r]) => {
    assert.ok(new RegExp(`\\('${m}',\\s*'${r}'\\)`).test(frostBlock),
      `${m} is not mapped to ${r}`);
  });
});

check('no statement touches frost_boards or renames an agent key', () => {
  assert.ok(!/UPDATE frost_boards/.test(frostBlock),
    'the schema block rewrites boards');
  assert.ok(!/SET key\s*=/.test(frostBlock), 'an agent key is being renamed');
  assert.ok(/ON CONFLICT \(key\) DO NOTHING/.test(frostBlock),
    'the seed is no longer DO NOTHING; a redeploy could stomp live rows');
});

check('the seed carries role_key, so a fresh deploy is born grouped', () => {
  assert.ok(/INSERT INTO frost_agents \(key, name, tagline, accent_color, image_url, sort_order, role_key\)/
    .test(frostBlock), 'the seed does not set role_key');
  assert.ok(/'keeper-life',[^\n]*'keeper'\)/.test(frostBlock),
    'the seeded -life rows do not carry their work role');
});

check('the DAL degrades a missing role_key to the row own key', () => {
  assert.ok(/COALESCE\(role_key, key\) AS role_key/.test(dalJs),
    'a NULL role_key would reach the client and collapse unrelated agents into ' +
    'one bogus shared group');
});

// ---------------------------------------------------------------------------
// Escaping and legibility
// ---------------------------------------------------------------------------

check('hostile agent and board text cannot reach the DOM live', () => {
  // name, tagline, title, summary and category all come from the database and
  // from an ingest endpoint that accepts pushed content. New markup built here
  // is a real injection path, not a theoretical one.
  //
  // Note what is NOT asserted: "the output contains no <img>". A tile's whole
  // body is a legitimate <img> of the agent's banner, so that blunt form fires
  // on correct code. The claim is that every <img> present is the tile art and
  // none of them carries an injected handler.
  const payload = '<img src=x onerror=alert(1)>';
  const escaped = '&lt;img src=x onerror=alert(1)&gt;';
  const data = makeData();
  data.tabs.forEach(t => { if (t.key === 'keeper-life') { t.name = payload; t.tagline = payload; } });
  data.boards.forEach(b => { b.title = payload; b.summary = payload; b.category = payload; });
  [F.frostRenderOverview(data), F.frostRenderIndex('keeper', data)].forEach(html => {
    assert.ok(!html.includes(payload),
      `the payload appears verbatim in the output: ${html.slice(0, 400)}`);
    assert.ok(!/<img(?! class="fcc-agent-img")/i.test(html),
      'an <img> other than the agent banner was emitted, so markup is being ' +
      'built from remote text');
    assert.ok(html.includes(escaped),
      'the payload was dropped rather than escaped -- silently discarding ' +
      'content is its own failure');
  });
});

check('MUST-FAIL CONTROL: an unescaped field really does get through', () => {
  // Without this the escaping check could be passing because the payload never
  // reached the renderer at all, which reads exactly like a clean result.
  const broken = buildSandbox(src => {
    const out = src.replace('escapeHtml(member.name)', 'String(member.name)');
    assert.notStrictEqual(out, src, 'the mutation did not apply');
    return out;
  });
  const payload = '<img src=x onerror=alert(1)>';
  const data = makeData();
  data.tabs.forEach(t => { if (t.key === 'keeper-life') t.name = payload; });
  const html = broken.frostRenderIndex('keeper', data);
  assert.ok(html.includes(payload),
    'removing escapeHtml did NOT put live markup in the output, so the field ' +
    'never reaches the renderer and the escaping check proves nothing');
});

check('the section label is legible without colour', () => {
  // ~8% of male readers have a colour deficiency and this dashboard gets
  // projected. A distinction carried only by hue is not a distinction.
  const rule = styleCss.match(/\.fcc-role-label\s*\{[^}]*\}/);
  assert.ok(rule, '.fcc-role-label has no rule -- the class is inert');
  assert.ok(/text-transform|letter-spacing|font-family/.test(rule[0]),
    'the label carries no non-colour signal');
});

check('the empty state and the section are both styled', () => {
  // Boundary-matched, not substring-matched: '.fcc-role-empty' is a substring of
  // '.fcc-role-empty-anything', so a plain includes() would stay green against a
  // renamed selector -- a rule the markup no longer reaches. The selector must
  // be followed by a declaration block, a comma, or an attribute qualifier.
  ['.fcc-role-section', '.fcc-role-empty', '.fcc-role-count', '.fcc-role-agent']
    .forEach(cls => {
      const re = new RegExp('\\' + cls + '\\s*[,{:\\[]');
      assert.ok(re.test(styleCss), `${cls} has no rule of its own`);
    });
});

check('an empty half is hidden only while a filter is active', () => {
  // Collapsing it at rest would put the vanishing behaviour back, which is the
  // defect. The filter is DOM-wiring, so this one claim is pinned by source.
  const src = extractFn(appJs, 'function frostWireFilter(panel) {');
  const m = src.match(/fcc-role-section[\s\S]*?\}\);/);
  assert.ok(m, 'the filter does not collapse role sections at all');
  assert.ok(/!!q &&/.test(m[0]),
    'an empty half is hidden unconditionally, so it disappears at rest');
});

// ---------------------------------------------------------------------------
// Must-fail controls
//
// Every check above is worth exactly as much as the evidence that it CAN go
// red. Each control rebuilds the sandbox from deliberately broken source and
// asserts the corresponding check flips.
// ---------------------------------------------------------------------------

check('MUST-FAIL CONTROL: keying tiles by agent key brings 13 back', () => {
  const broken = buildSandbox(src => {
    const out = src.replace('const tiles = roles.map(a => {', 'const tiles = agents.map(a => {');
    assert.notStrictEqual(out, src, 'the mutation did not apply');
    return out;
  });
  assert.strictEqual(tileKeys(broken.frostRenderOverview(DATA)).length, 13,
    'rendering per agent row did NOT produce 13 tiles, so the 9-tile check is ' +
    'passing for some other reason');
});

check('MUST-FAIL CONTROL: a per-member count makes count and status disagree', () => {
  const broken = buildSandbox(src => {
    const out = src.replace('const count = mine.length;', 'const count = frostBoardsFor(a.key, data).length;');
    assert.notStrictEqual(out, src, 'the mutation did not apply');
    return out;
  });
  const data = makeData({
    counts: { sentinel: 0, 'sentinel-life': 1 },
    status: { 'sentinel-life': 'red' },
  });
  const tile = tileFor(broken.frostRenderOverview(data), 'sentinel');
  assert.ok(/fcc-agent-dot is-red/.test(tile) && /0 boards/.test(tile),
    'the split lookup did not reproduce the "0 boards beside a red dot" tile, ' +
    'so the disagreement check cannot be detecting it');
});

check('MUST-FAIL CONTROL: dropping an empty half makes it vanish', () => {
  const broken = buildSandbox(src => {
    const out = src.replace(
      ': \'<p class="fcc-role-empty">Nothing published here yet.</p>\')',
      ': \'\')');
    assert.notStrictEqual(out, src, 'the mutation did not apply');
    return out;
  });
  const html = broken.frostRenderIndex('sentinel', DATA);
  assert.ok(!/fcc-role-empty/.test(html),
    'removing the empty state left one behind, so the empty-state check is ' +
    'not measuring what it claims');
});

check('MUST-FAIL CONTROL: suffix-stripping fails the spelling check', () => {
  // Proves the negative "no -life surgery" check is not vacuous: the thing it
  // forbids really does trip it.
  const mutated = REGION.replace(
    'return (tab && (tab.role_key || tab.key)) || \'\';',
    'return (tab && String(tab.key || \'\').replace(/-life$/, \'\')) || \'\';');
  assert.notStrictEqual(mutated, REGION, 'the mutation did not apply');
  const surgery = stripComments(mutated)
    .match(/['"`/][^'"`\n]*-life[^'"`\n]*['"`/]/g) || [];
  assert.ok(surgery.length > 0,
    'the spelling check does not notice a -life regex, so it is inert');
  // And it must also fail the positive check, on a role spelled differently.
  const broken = buildSandbox(() => mutated);
  const data = makeData();
  data.tabs.push(
    { key: 'echo', name: 'ECHO WORK', role_key: 'echo', image_url: '/i/e.png', static: false },
    { key: 'echo-home', name: 'ECHO HOME', role_key: 'echo', image_url: '/i/e.png', static: false }
  );
  assert.strictEqual(broken.frostRoleMembers('echo', data).length, 1,
    'suffix-stripping grouped a differently-spelled role, so the positive ' +
    'check could not tell the two implementations apart');
});

check('MUST-FAIL CONTROL: the extraction really is executing app.js', () => {
  // Guards the failure that would make every behavioural check meaningless: if
  // the slice stopped containing the renderers, the sandbox must throw rather
  // than quietly agreeing with us.
  assert.ok(REGION.includes('function frostRenderOverview'),
    'the extracted region no longer contains the overview renderer');
  assert.ok(REGION.length > 4000,
    `the extracted region is only ${REGION.length} chars -- it is not the ` +
    'command-center code');
  assert.throws(() => {
    // eslint-disable-next-line no-new-func
    new Function('return frostRenderOverview;')();
  }, 'the renderer resolves without the extracted source, so the extraction is ' +
     'not what is under test');
});

async function checkAccountRequests() {
  for (const stage of ['response', 'json']) {
    let finish;
    const host = { innerHTML: 'old account content' };
    const pendingValue = new Promise(resolve => { finish = resolve; });
    const response = { ok: true, json: () => stage === 'json' ? pendingValue : Promise.resolve({ boards: [] }) };
    const fetch = () => stage === 'response' ? pendingValue : Promise.resolve(response);
    const code = STATE_LINE + '\n' + ACTION_POLL_LINE + '\n' +
      extractFn(appJs, 'async function loadFrostCommand(force) {') + '\n' +
      extractFn(appJs, 'function resetFrostCommand() {') +
      '\nreturn { loadFrostCommand, resetFrostCommand, state: () => frostState };';
    let rendered = 0;
    const api = new Function('document', 'fetch', 'frostRenderCockpit', code)(
      { querySelectorAll: () => [host] }, fetch, () => { rendered++; });
    const pending = api.loadFrostCommand(true);
    if (stage === 'json') await Promise.resolve();
    api.resetFrostCommand();
    finish(stage === 'response' ? response : { boards: [{ title: 'old account' }] });
    await pending;
    check('account reset discards late board ' + stage + ' before repopulating content', () => {
      assert.strictEqual(host.innerHTML, '');
      assert.strictEqual(api.state().data, null);
      assert.strictEqual(api.state().loaded, false);
      assert.strictEqual(rendered, 0);
    });
  }
}

checkAccountRequests().then(() => {
  console.log(`\n  passed ${passed}  failed ${failed}\n`);
  process.exit(failed ? 1 : 0);
}).catch(error => {
  console.error(error);
  process.exit(1);
});
