'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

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

  const seedStart = source.indexOf('INSERT INTO frost_agents');
  assert.ok(source.indexOf(add) < backfill.index && backfill.index < seedStart,
    'the additive migration must run before seeded rows are read or updated');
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
  'frostResolveTab', 'frostRenderIndex', 'frostRenderOverview',
  'frostBadge', 'frostSynopsis', 'frostWorstStatus',
];
// eslint-disable-next-line no-new-func
const F = new Function('document', 'window',
  `${escapeHtml}\n${state}\n${poll}\n${region}\nreturn {${exportedFunctions.join(',')}};`
)(fakeDocument(), {});

const agents = [
  ['nexus', ['scout', 'openclaw']],
  ['hub', ['scout']],
  ['atlas', ['scout']],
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
  return {
    slug: `${agentKey}-${suffix}`,
    agent_key: agentKey,
    title: `${agentKey} ${runtime} report`,
    summary: `${runtime} summary`,
    category: 'Briefing',
    visibility: 'private',
    published_at: '2026-10-01T12:00:00.000Z',
    synopsis: { status, headline: `${runtime} headline`, items: [] },
    metadata: { producer: runtime, action_runtime: runtime },
  };
}

const data = {
  tabs,
  boards: [
    board('keeper', 'scout', 'work'),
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

check('the canonical roster renders one tile per agent', () => {
  const html = F.frostRenderOverview(data);
  const keys = tileKeys(html);
  assert.strictEqual(keys.length, 12);
  assert.deepStrictEqual(keys, agents.map(([key]) => key));
  assert.ok(!keys.some(key => key.endsWith('-life')));
});

check('desktop Council cards form two rows of six', () => {
  assert.match(
    styleCss,
    /\.fcc-agent-grid\s*\{[^}]*grid-template-columns:\s*repeat\(6,\s*minmax\(0,\s*1fr\)\)/,
  );
});

check('the Council count measures canonical agents', () => {
  const html = F.frostRenderOverview(data);
  assert.match(html, /<span class="fcc-stat-num">12<\/span><span class="fcc-stat-label">Council/);
});

check('one canonical tile aggregates work and private boards and status', () => {
  const html = F.frostRenderOverview(data);
  const tile = html.match(/<button class="fcc-agent-tile[\s\S]*?data-fcc-tab="keeper"[\s\S]*?<\/button>/)[0];
  assert.match(tile, /2 boards/);
  assert.match(tile, /fcc-agent-dot is-red/);
});

check('dual-runtime agents render Work and Private sections from board metadata', () => {
  const html = F.frostRenderIndex('keeper', data);
  assert.match(html, /WORK \(Scout\)/);
  assert.match(html, /PRIVATE \(OpenClaw\)/);
  assert.match(html, /keeper scout report/);
  assert.match(html, /keeper openclaw report/);
  assert.ok(html.indexOf('WORK (Scout)') < html.indexOf('PRIVATE (OpenClaw)'));
  for (const [key] of agents) {
    const empty = F.frostRenderIndex(key, { ...data, boards: [], ingestConfigured: true });
    assert.match(empty, /Under construction/, key);
    assert.match(empty, /publisher/, key);
    assert.doesNotMatch(empty, /Waiting on the next push|Nothing published here yet/, key);
  }
});

check('the boards API data source includes agent runtimes', () => {
  const agentsQuery = dalJs.match(
    /async agents\(\{ includeHidden = false \} = \{\}\) \{[\s\S]*?return rows;\n  \}/,
  );
  assert.ok(agentsQuery, 'could not isolate dal.frost.agents()');
  assert.match(agentsQuery[0], /COALESCE\(runtimes,\s*'\[\]'::jsonb\)\s+AS runtimes/);
});

check('fresh and upgraded schemas provide a deterministic role_key', () => {
  assertRoleKeySchema(schemaSql);
});

check('seeded agents keep explicit role identities without overwriting custom groups', () => {
  const seed = schemaSql.match(/INSERT INTO frost_agents[\s\S]*?tools = EXCLUDED\.tools;/)[0];
  assert.match(seed, /\(key, role_key, name,/);
  for (const key of agents.map(([agentKey]) => agentKey)) {
    assert.match(seed, new RegExp(`\\('${key}',\\s*'${key}',`),
      `${key} is not seeded with its canonical role identity`);
  }
  assert.match(
    seed,
    /role_key = COALESCE\(NULLIF\(frost_agents\.role_key, ''\), EXCLUDED\.role_key\)/,
    'an idempotent reapply would erase or fail to repair role assignments',
  );
});

check('the DAL and boards endpoint consume the migrated role_key without masking errors', () => {
  const agentsQuery = dalJs.match(
    /async agents\(\{ includeHidden = false \} = \{\}\) \{[\s\S]*?return rows;\n  \}/,
  );
  assert.ok(agentsQuery, 'could not isolate dal.frost.agents()');
  assert.match(agentsQuery[0], /COALESCE\(role_key,\s*key\)\s+AS role_key/);

  const route = serverJs.match(
    /app\.get\('\/api\/frost\/boards', requireAuth, async \(req, res\) => \{[\s\S]*?\n\}\);/,
  );
  assert.ok(route, 'could not isolate the boards route');
  assert.match(route[0], /dal\.frost\.agents\(\)/);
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

check('Envoy is one identity with two trust-domain sections', () => {
  const html = F.frostRenderIndex('envoy', data);
  assert.match(html, /One agent, two trust domains/);
  assert.match(html, /envoy scout report/);
  assert.match(html, /envoy openclaw report/);
});

check('publication access is distinct from the runtime domain for every agent', () => {
  const assertAccess = (html, label) => {
    assert.match(html, new RegExp(`>Access: ${label}</span>`));
    assert.match(html, /title="[^"]*independent of the Work or Private domain/);
    assert.doesNotMatch(html, /fcc-badge[^>]*>(Private|Public)<\/span>/);
  };
  for (const visibility of ['private', 'public', undefined]) {
    const work = { ...board('envoy', 'scout', 'access'), visibility };
    const personal = { ...board('envoy', 'openclaw', 'access'), visibility };
    const html = F.frostRenderIndex('envoy', { ...data, boards: [work, personal] });
    const sections = [...html.matchAll(/<section class="fcc-role-section"[\s\S]*?<\/section>/g)]
      .map(match => match[0]);
    assert.strictEqual(sections.length, 2);
    assert.match(sections[0], /WORK \(Scout\)[\s\S]*envoy scout report/);
    assert.match(sections[1], /PRIVATE \(OpenClaw\)[\s\S]*envoy openclaw report/);
    sections.forEach(section => assertAccess(section, visibility === 'public' ? 'Public' : 'Restricted'));
    assertAccess(F.frostBadge(work), visibility === 'public' ? 'Public' : 'Restricted');
  }
  assert.throws(() => assertAccess(
    '<span class="fcc-badge fcc-badge--private">Private</span>', 'Restricted',
  ), assert.AssertionError);
  const overview = F.frostRenderOverview({
    ...data, boards: [board('envoy', 'scout', 'restricted'), {
      ...board('envoy', 'openclaw', 'public'), visibility: 'public',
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

check('single-runtime agents do not grow an invented empty section', () => {
  const html = F.frostRenderIndex('curator', data);
  assert.doesNotMatch(html, /fcc-role-columns/);
  assert.match(html, /CURATOR/);
  const aureus = F.frostRenderIndex('aureus', data);
  assert.match(aureus, /WORK \(Scout\)/);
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

check('schema contains only canonical agent names and all new agents', () => {
  const seed = schemaSql.match(/INSERT INTO frost_agents[\s\S]*?tools = EXCLUDED\.tools;/)[0];
  assert.doesNotMatch(seed, /'(?:nexus|sentinel|forge|keeper)-life'/);
  assert.doesNotMatch(seed, /NEXUS WORK|SENTINEL LIFE|FORGE WORK|KEEPER LIFE/);
  for (const key of ['aureus', 'pulse', 'envoy']) {
    assert.match(seed, new RegExp(`\\('${key}'`));
  }
  const profile = board('pulse', 'openclaw', 'mandate');
  profile.metadata.profile_board = true;
  assert.match(F.frostSynopsis(profile, true), /Under construction/);
  assert.match(F.frostSynopsis(profile, true), /data-tone="unknown"/);
  assert.strictEqual(F.frostWorstStatus([profile]), '');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
