'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const boardProducts = require('../public/js/frost/boardProducts');

const root = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const styleCss = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const schemaSql = fs.readFileSync(path.join(root, 'migrate/schema.sql'), 'utf8');
const dalJs = fs.readFileSync(path.join(root, 'migrate/dal.js'), 'utf8');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.message}`);
  }
}

function extractFn(source, header) {
  const start = source.indexOf(header);
  assert.ok(start >= 0, `missing ${header}`);
  let depth = 0;
  const body = source.indexOf('{', start);
  for (let index = body; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error(`unbalanced ${header}`);
}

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

function assertRoleKeySchema(source) {
  const create = source.match(/CREATE TABLE IF NOT EXISTS frost_agents \([\s\S]*?\n\);/);
  assert.ok(create, 'frost_agents CREATE TABLE is missing');
  assert.match(create[0], /\brole_key\s+VARCHAR\(40\)/,
    'fresh databases do not create role_key');

  const add = 'ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS role_key VARCHAR(40);';
  const backfill = source.match(
    /UPDATE frost_agents\s+SET role_key = key\s+WHERE role_key IS NULL OR BTRIM\(role_key\) = '';/,
  );
  assert.ok(source.includes(add), 'existing databases do not add role_key idempotently');
  assert.ok(backfill, 'existing rows are not deterministically backfilled from key');

  assert.ok(source.indexOf(add) < backfill.index,
    'the additive migration must run before existing rows are backfilled');
}

const start = appJs.indexOf('  const frostAgentAliases = Object.freeze({');
const end = appJs.indexOf('  function frostRenderCockpit(container, data) {');
assert.ok(start >= 0 && end > start, 'Frost renderer region is not extractable');
const region = appJs.slice(start, end);
const escapeHtml = extractFn(appJs, 'function escapeHtml(str) {');
const state = (appJs.match(/let frostState = \{(?:[^\n]*\};|[\s\S]*?^\s*\};)/m) || [''])[0];
const poll = (appJs.match(/let frostActionPollTimer = null;\n/) || [''])[0];
const exportedFunctions = [
  'frostTabOf', 'frostBoardsFor', 'frostRoleTabs', 'frostBoardsForRole',
  'frostResolveTab', 'frostRenderIndex', 'frostRenderDetail', 'frostRenderOverview',
  'frostBadge', 'frostSynopsis', 'frostWorstStatus', 'frostRenderPanel',
];
// eslint-disable-next-line no-new-func
const F = new Function('document', 'window',
  `${escapeHtml}\n${state}\n${poll}\n${region}\nreturn {${exportedFunctions.join(',')},
    selectSurface(value) { frostState.activeSurface = value; frostState.activeView = 'executive'; }};`
)(fakeDocument(), {
  SNFXExecutiveBoards: require('../public/js/executive-boards'),
  SNFXBoardProducts: boardProducts,
  SNFXCommunication: require('../public/js/communication/config'),
  SNFXTime: require('../public/utils/siteTime'),
});

const agents = [
  ['nexus', ['scout', 'openclaw']],
  ['echo', ['openclaw']],
  ['atlas', ['openclaw']],
  ['sentinel', ['scout', 'openclaw']],
  ['forge', ['scout', 'openclaw']],
  ['keeper', ['scout', 'openclaw']],
  ['curator', ['openclaw']],
  ['grid', ['openclaw']],
  ['hearth', ['openclaw']],
  ['aureus', ['scout', 'openclaw']],
  ['pulse', ['openclaw']],
  ['envoy', ['scout', 'openclaw']],
];

const tabs = [
  { key: 'overview', name: 'Overview', static: true, image_url: '' },
  ...agents.map(([key, runtimes], index) => ({
    key,
    name: key.toUpperCase(),
    tagline: `${key} mandate`,
    runtimes,
    image_url: `/images/frost/${key}-tab.png`,
    accent_color: '#6c63ff',
    sort_order: index + 1,
    static: false,
  })),
];

function board(agentKey, runtime, suffix, status = 'blue') {
  const role = agentKey.replace(/-life$/, '');
  const domain = runtime === 'scout' ? 'work' : 'private';
  const product = runtime === 'scout' ? { id: 'retired-work' }
    : boardProducts.definitions[role].find(entry =>
      entry.domains.includes(domain) && !entry.destination);
  assert.ok(product, `No ${domain} product for ${role}`);
  return {
    slug: runtime === 'scout' ? `scout-${role}-${product.id}` : boardProducts.slug(role, product.id, domain),
    agent_key: agentKey,
    title: `${agentKey} ${runtime} report`,
    summary: `${agentKey} ${runtime} report`,
    source_path: `fixture:${suffix}`,
    category: 'Briefing',
    visibility: 'private',
    published_at: '2026-10-01T12:00:00.000Z',
    synopsis: { status, headline: `${runtime} headline`, items: [] },
    metadata: { producer: runtime, action_runtime: runtime, trust_domain: domain },
  };
}

const data = {
  boardSettings: { role_label: 'Council' },
  tabs,
  boards: [
    board('keeper', 'openclaw', 'private', 'red'),
    board('envoy', 'scout', 'work'),
    board('envoy', 'openclaw', 'private'),
    board('aureus', 'openclaw', 'private'),
  ],
  ingestConfigured: true,
};

const tileKeys = html =>
  [...html.matchAll(/class="fcc-agent-tile[^"]*"[^>]*data-fcc-tab="([a-z-]+)"/g)]
    .map(match => match[1]);

console.log('\nfrost canonical agent grouping\n');

check('general Boards navigation retains Keeper and excludes relocated roles', () => {
  const html = F.frostRenderOverview(data);
  const keys = tileKeys(html);
  assert.deepStrictEqual(keys, ['keeper']);
  assert.ok(!keys.some(key => key.endsWith('-life')));
});

check('relocated board links preserve canonical publication identities', () => {
  for (const [id, destination] of Object.entries(boardProducts.destinations)) {
    assert.equal(boardProducts.destinationFor(destination.role, destination.slug), id);
    assert.equal(boardProducts.find({
      slug: destination.slug, agent_key: destination.role,
      metadata: { trust_domain: 'private' },
    }).id, destination.slug.split('-presentation-')[1]);
  }
  assert.equal(boardProducts.destinationFor('grid', 'openclaw-grid-presentation-boundary-watch'), 'risk-watch');
  assert.equal(boardProducts.destinationFor('hearth', 'openclaw-hearth-presentation-ai-spend'), 'ai-spend');
  assert.equal(boardProducts.destinationFor('keeper', 'openclaw-keeper-presentation-source-coverage'), '');
  assert.equal(boardProducts.destinationFor('pulse', null), 'wellbeing');
  assert.equal(boardProducts.destinationFor('sentinel-life', null), 'risk-watch');
  assert.equal(boardProducts.destinationFor('grid', null), '');
});

check('GRID views prefer current GRID publications and retain private legacy fallback', () => {
  for (const id of ['risk-watch', 'security-posture', 'ai-health']) {
    const destination = boardProducts.destinations[id];
    const current = { slug: destination.slug, agent_key: 'grid', visibility: 'private',
      metadata: { trust_domain: 'private' } };
    const legacy = { slug: destination.legacySlug, agent_key: id === 'ai-health' ? 'echo' : 'sentinel',
      visibility: 'private', metadata: { trust_domain: 'private' } };
    assert.strictEqual(boardProducts.destinationBoard(id, [legacy, current]), current);
    assert.strictEqual(boardProducts.destinationBoard(id, [legacy]), legacy);
    assert.strictEqual(boardProducts.destinationBoard(id, [{ ...current, visibility: 'public' }]), null);
    assert.strictEqual(boardProducts.destinationBoard(id, [{ ...current, metadata: { trust_domain: 'work' } }]), null);
  }
});

check('relocated views fail closed for absent or non-private publications', () => {
  const destination = boardProducts.destinations.wellbeing;
  const candidate = { ...board('pulse', 'openclaw', 'wellbeing'),
    slug: destination.slug, visibility: 'public' };
  F.selectSurface('direct:wellbeing');
  assert.match(F.frostRenderPanel('pulse', { ...data, boards: [] }), /Wellbeing has not been published/);
  assert.match(F.frostRenderPanel('pulse', { ...data, boards: [candidate] }), /Wellbeing has not been published/);
  F.selectSurface('command');
});

check('every relocated view renders its original private board directly', () => {
  const state = { activeSurface: '', activeView: 'markdown' };
  const render = new Function('frostState', 'window', 'frostBoardCard', 'escapeHtml',
    `return (${extractFn(appJs, 'function frostRenderPanel(key, data) {')});`)(
    state, { SNFXBoardProducts: boardProducts, SNFXExecutiveBoards: require('../public/js/executive-boards') },
    (source, view) => source.slug + ':' + view, value => String(value));
  for (const [id, destination] of Object.entries(boardProducts.destinations)) {
    const source = { slug: destination.slug, agent_key: destination.role, visibility: 'private',
      metadata: { trust_domain: 'private' } };
    state.activeSurface = 'direct:' + id;
    assert.equal(render(destination.role, { boards: [source] }), destination.slug + ':markdown');
    assert.match(render(destination.role, { boards: [{ ...source, metadata: { trust_domain: 'work' } }] }),
      /has not been published/);
  }
});

check('sentinel uses Security host while other command roles use Boards host', () => {
  assert.match(appJs, /const targetScope = key === 'sentinel' \? 'security' : 'boards';/);
  assert.match(appJs, /document\.querySelectorAll\('\.custom-body--command \.fcc-cockpit'\)/);
  assert.match(appJs, /node\?\.\s*dataset\?\.\s*fccHostScope === targetScope/);
  assert.match(appJs, /const hostScope = sectionId === 'security' \? 'security' : sectionId === 'boards' \? 'boards' : '';/);
  assert.match(appJs, /cockpit\.dataset\.fccHostScope = hostScope/);
});

check('boards are listed once without producer sections; native fallback personas remain visible', () => {
  const overview = F.frostRenderOverview(data);
  assert.ok(!overview.includes('Recent activity'));
  const index = F.frostRenderIndex('keeper', {
    ...data, boards: data.boards.map(item => ({ ...item, category: 'Runtime presentation' })),
  });
  assert.ok(!index.includes('Runtime presentation'));
  assert.equal((index.match(/class="fcc-card(?:\s|")/g) || []).length, 1);
  const native = { ...data, tabs: [{ key: 'grid', name: 'GRID', persona: true, static: true }],
    boards: [board('grid', 'openclaw', 'source')] };
  assert.deepStrictEqual(tileKeys(F.frostRenderOverview(native)), []);
  const media = F.frostRenderIndex('curator', data);
  assert.match(media, /mediaView=overview/);
  assert.match(media, /mediaView=operations/);
  assert.ok(!media.includes('data-curator-pulse'));
});

check('desktop Council cards form two rows of six', () => {
  assert.match(
    styleCss,
    /\.fcc-agent-grid\s*\{[^}]*grid-template-columns:\s*repeat\(6,\s*minmax\(0,\s*1fr\)\)/,
  );
});

check('the general Boards count reflects the remaining Keeper role', () => {
  const html = F.frostRenderOverview(data);
  assert.match(html, /<span class="fcc-stat-num">1<\/span><span class="fcc-stat-label">Council/);
});

check('one canonical tile reports private board status', () => {
  const html = F.frostRenderOverview(data);
  const tile = html.match(/<button class="fcc-agent-tile[\s\S]*?data-fcc-tab="keeper"[\s\S]*?<\/button>/)[0];
  assert.match(tile, /1 board/);
  assert.match(tile, /fcc-agent-dot is-red/);
});

check('wrong-product and wrong-domain fixtures cannot enter canonical role navigation', () => {
  const valid = board('keeper', 'openclaw', 'valid');
  const wrongSlug = { ...valid, slug: 'keeper-private' };
  const wrongDomain = { ...valid, metadata: { ...valid.metadata, trust_domain: 'work' } };
  assert.deepStrictEqual(F.frostBoardsFor('keeper', { ...data, boards: [wrongSlug, wrongDomain, valid] }), [valid]);
  assert.deepStrictEqual(F.frostBoardsFor('keeper', { ...data, boards: [wrongSlug, wrongDomain] }), []);
});

check('private-only roles omit Work even with retained dual-runtime configuration', () => {
  const html = F.frostRenderIndex('keeper', data);
  assert.doesNotMatch(html, /WORK \(Scout\)/);
  assert.match(html, /PRIVATE \(OpenClaw\)/);
  assert.doesNotMatch(html, /keeper scout report/);
  assert.match(html, /keeper openclaw report/);
  for (const key of boardProducts.privateOnlyRoles) {
    assert.doesNotMatch(F.frostRenderIndex(key, { ...data, boards: [] }), /WORK \(Scout\)/);
  }
  for (const [key] of agents) {
    if (['curator', 'grid', 'envoy'].includes(key)) continue;
    const empty = F.frostRenderIndex(key, { ...data, boards: [], ingestConfigured: true });
    assert.match(empty, /Under construction/, key);
    assert.match(empty, /publisher/, key);
    assert.doesNotMatch(empty, /Waiting on the next push|Nothing published here yet/, key);
  }
  const grid = F.frostRenderIndex('grid', data);
  assert.match(grid, /architectureTab=actions/);
  assert.match(grid, /Open Actions/);
  assert.doesNotMatch(grid, /Under construction|grid openclaw report|grid scout report/);
});

check('the boards API data source includes agent runtimes', () => {
  const agentsQuery = dalJs.match(
    /async agents\(\{ includeHidden = false \} = \{\}\) \{[\s\S]*?\n  \}/,
  );
  assert.ok(agentsQuery, 'could not isolate dal.frost.agents()');
  assert.match(agentsQuery[0], /COALESCE\(runtimes,\s*'\[\]'::jsonb\)\s+AS runtimes/);
});

check('fresh and upgraded schemas provide a deterministic role_key', () => {
  assertRoleKeySchema(schemaSql);
});

check('instance roles keep stable identities without platform seeding', () => {
  const roles = require('./fixtures/board-roles.json');
  for (const key of agents.map(([agentKey]) => agentKey).filter(key => key !== 'echo')) {
    assert.ok(roles.some(role => role.key === key), `${key} missing from legacy instance fixture`);
  }
  assert.doesNotMatch(schemaSql, /INSERT INTO frost_agents/);
  assert.match(dalJs, /ON CONFLICT \(key\) DO UPDATE SET name = EXCLUDED.name/);
});

check('the DAL and boards endpoint consume the migrated role_key without masking errors', () => {
  const agentsQuery = dalJs.match(
    /async agents\(\{ includeHidden = false \} = \{\}\) \{[\s\S]*?\n  \}/,
  );
  assert.ok(agentsQuery, 'could not isolate dal.frost.agents()');
  assert.match(agentsQuery[0], /COALESCE\(role_key,\s*key\)\s+AS role_key/);

  const route = serverJs.match(
    /app\.get\('\/api\/frost\/boards', requireAuth, async \(req, res\) => \{[\s\S]*?\n\}\);/,
  );
  assert.ok(route, 'could not isolate the boards route');
  assert.match(route[0], /dal\.frost\.agents\(\{ includeHidden: true \}\)/);
  assert.match(route[0], /dal\.frost\.listBoards/);
  assert.match(route[0], /res\.status\(500\)\.json\(\{ error: 'Failed to load boards' \}\)/,
    'database failures must remain explicit rather than becoming an empty success');
});

check('MUST-FAIL CONTROL: removing the upgrade ALTER is detected', () => {
  const mutated = schemaSql.replace(
    'ALTER TABLE frost_agents ADD COLUMN IF NOT EXISTS role_key VARCHAR(40);',
    '-- role_key migration removed',
  );
  assert.throws(() => assertRoleKeySchema(mutated), /do not add role_key idempotently/);
});

check('old ENVOY index and detail routes link to the private queue without rendering a second board', () => {
  const slug = board('envoy', 'openclaw', 'private').slug;
  for (const html of [F.frostRenderIndex('envoy', data), F.frostRenderDetail('envoy', data, slug, 'markdown')]) {
    assert.match(html, /href="\/\?socialView=draft-queue#social"/);
    assert.doesNotMatch(html, /envoy (scout|openclaw) report|fcc-board-view-panel/);
  }
});

check('effective publication access stays private even for historical public records', () => {
  const assertAccess = html => {
    assert.match(html, />Access: Restricted<\/span>/);
    assert.match(html, /title="All Frost boards are private/);
    assert.doesNotMatch(html, /fcc-badge[^>]*>(Private|Public)<\/span>/);
  };
  for (const visibility of ['private', 'public', undefined]) {
    const work = { ...board('keeper', 'scout', 'access'), visibility };
    const personal = { ...board('keeper', 'openclaw', 'access'), visibility };
    const html = F.frostRenderIndex('keeper', { ...data, boards: [work, personal] });
    const sections = [...html.matchAll(/<section class="fcc-role-section"[\s\S]*?<\/section>/g)]
      .map(match => match[0]);
    assert.strictEqual(sections.length, 1);
    assert.doesNotMatch(html, /WORK \(Scout\)|keeper scout report|Access: Public/);
    assert.match(sections[0], /PRIVATE \(OpenClaw\)[\s\S]*keeper openclaw report/);
    sections.forEach(assertAccess);
    assertAccess(F.frostBadge(work));
  }
  assert.throws(() => assertAccess(
    '<span class="fcc-badge fcc-badge--private">Private</span>', 'Restricted',
  ), assert.AssertionError);
  const overview = F.frostRenderOverview({
    ...data, boards: [board('keeper', 'scout', 'restricted'), {
      ...board('keeper', 'openclaw', 'public'), visibility: 'public',
    }],
  });
  assert.match(overview, />1<\/span><span class="fcc-stat-label">Restricted access<\/span>/);
});

check('shared board grids fill their available domain or single-runtime column', () => {
  const assertFullWidth = source => {
    for (const selector of ['.fcc-cards', '.fcc-role-section .fcc-cards']) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rule = source.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]+)\\}`));
      assert.ok(rule, `${selector} exists`);
      assert.match(rule[1], /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/);
    }
    assert.match(source, /\.fcc-card\s*\{[^}]*min-width:\s*0\s*;[^}]*overflow-wrap:\s*anywhere\s*;/);
  };
  assertFullWidth(styleCss);
  const mutant = styleCss.replaceAll('grid-template-columns: minmax(0, 1fr);',
    'grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));');
  assert.notStrictEqual(mutant, styleCss);
  assert.throws(() => assertFullWidth(mutant), assert.AssertionError);
});

check('Boards and Media menus stay on one horizontally scrollable row at every width', () => {
  const assertScrollingMenus = source => {
    for (const selector of ['.fcc-tabstrip', '.kmt-tabstrip']) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rule = source.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]+)\\}`));
      assert.ok(rule, `${selector} exists`);
      assert.match(rule[1], /flex-wrap:\s*nowrap\s*;/);
      assert.match(rule[1], /min-width:\s*0\s*;/);
      assert.match(rule[1], /overflow-x:\s*auto\s*;/);
    }
    assert.match(source, /\.fcc-tabstrip > \.fcc-tab,\s*\.kmt-tabstrip > \.kmt-tab\s*\{[^}]*flex-shrink:\s*0\s*;/);
  };
  assertScrollingMenus(styleCss);
  for (const [before, after] of [
    ['flex-wrap: nowrap;', 'flex-wrap: wrap;'],
    ['overflow-x: auto;', 'overflow-x: hidden;'],
    ['flex-shrink: 0;', 'flex-shrink: 1;'],
  ]) {
    const mutant = styleCss.replaceAll(before, after);
    assert.notStrictEqual(mutant, styleCss);
    assert.throws(() => assertScrollingMenus(mutant), assert.AssertionError);
  }
});

check('single-runtime agents do not grow an invented empty section', () => {
  const html = F.frostRenderIndex('curator', data);
  assert.doesNotMatch(html, /fcc-role-columns/);
  assert.match(html, /Overview/);
  const aureus = F.frostRenderIndex('aureus', data);
  assert.doesNotMatch(aureus, /WORK \(Scout\)/);
  assert.match(aureus, /PRIVATE \(OpenClaw\)/);
  assert.match(aureus, /aureus openclaw report/);
});

check('legacy private keys remain navigable during migration', () => {
  const legacy = {
    ...data,
    boards: [board('keeper-life', 'openclaw', 'legacy')],
  };
  assert.strictEqual(F.frostTabOf(legacy.boards[0]), 'keeper');
  assert.strictEqual(F.frostResolveTab('keeper-life', legacy), 'keeper');
  const html = F.frostRenderIndex('keeper', legacy);
  assert.match(html, /keeper-life openclaw report/);
  assert.match(html, /PRIVATE \(OpenClaw\)/);
});

check('MUST-FAIL CONTROL: an unknown key does not resolve', () => {
  assert.strictEqual(F.frostResolveTab('not-an-agent', data), '');
});

check('legacy instance configuration contains canonical names without becoming a platform default', () => {
  const roles = require('./fixtures/board-roles.json');
  assert.ok(roles.every(role => !role.key.endsWith('-life')));
  assert.doesNotMatch(schemaSql, /INSERT INTO frost_agents/);
  for (const key of ['aureus', 'pulse', 'envoy']) {
    assert.ok(roles.some(role => role.key === key));
  }
  const profile = board('pulse', 'openclaw', 'mandate');
  profile.metadata.profile_board = true;
  assert.match(F.frostSynopsis(profile, true), /Under construction/);
  assert.match(F.frostSynopsis(profile, true), /data-tone="unknown"/);
  assert.strictEqual(F.frostWorstStatus([profile]), '');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
