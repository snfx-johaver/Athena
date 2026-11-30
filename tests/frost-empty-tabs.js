'use strict';

// A registered tab with zero boards is a dead end you can click.
//
// council-map was exactly that: present in FROST_STATIC_TABS, selectable in the
// tab strip, and backed by nothing in frost_boards -- measured from Postgres,
// not from source, because source is the wrong instrument for a data-driven
// system and returns a confident zero when it is wrong.
//
// The fix suppresses ANY empty static tab rather than deleting council-map, so
// the tab returns by itself when a producer starts pushing. That makes the
// behaviour depend on data, so this suite EXECUTES the real assembly extracted
// from server.js rather than re-implementing it -- a re-implementation would
// keep passing after the original drifted.

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
}

console.log('\nfrost empty static tabs\n');

// ---- extract the real logic ------------------------------------------------

const STATIC_TABS = (() => {
  const m = serverJs.match(/const FROST_STATIC_TABS = \[[\s\S]*?\n\];/);
  assert.ok(m, 'FROST_STATIC_TABS not found');
  // eslint-disable-next-line no-new-func
  return new Function(`${m[0]}\nreturn FROST_STATIC_TABS;`)();
})();

const assembleSrc = (() => {
  const start = serverJs.indexOf('const filtered = !!req.query.agent;');
  assert.ok(start > -1, 'the tab-occupancy logic is gone -- this suite is inert');
  const end = serverJs.indexOf('res.json({', start);
  return serverJs.slice(start, end);
})();

// Runs the EXTRACTED source, so a change in server.js changes what is tested.
function assemble(boards, query, tabs) {
  // eslint-disable-next-line no-new-func
  const fn = new Function('req', 'cataloguedBoards', 'FROST_STATIC_TABS',
    `${assembleSrc}\nreturn staticTabs;`);
  return fn({ query: query || {} }, boards, tabs || STATIC_TABS).map(t => t.key);
}

// ---- the defect ------------------------------------------------------------

check('THE DEFECT: a static tab with no boards is not offered', () => {
  const keys = assemble([{ agent_key: 'mcp' }, { agent_key: 'nexus' }]);
  assert.ok(!keys.includes('council-map'),
    'council-map is still offered with nothing behind it');
});

check('a static tab WITH boards is still offered', () => {
  // The other half. A rule that hides everything would also pass the check
  // above, and would be a far worse defect than the one being fixed.
  const keys = assemble([{ agent_key: 'mcp' }, { agent_key: 'governance' }]);
  assert.ok(keys.includes('mcp'), 'mcp has a board and vanished');
  assert.ok(keys.includes('governance'), 'governance has boards and vanished');
});

check('it is self-correcting: the tab returns when a board arrives', () => {
  // This is why the fix is a rule and not a deletion of council-map. Nothing
  // has to decide that a concept is permanently dead.
  const before = assemble([{ agent_key: 'nexus' }]);
  const after = assemble([{ agent_key: 'nexus' }, { agent_key: 'council-map' }]);
  assert.ok(!before.includes('council-map'), 'precondition failed');
  assert.ok(after.includes('council-map'),
    'a board was pushed to council-map and the tab stayed hidden, so the ' +
    'suppression is permanent rather than data-driven');
});

check('council-map is still REGISTERED, not deleted', () => {
  // If someone "fixes" this by removing the entry, the self-correcting
  // behaviour above silently stops existing while these tests still pass on
  // the remaining tabs. So the registration itself is the assertion.
  assert.ok(STATIC_TABS.some(t => t.key === 'council-map'),
    'council-map was deleted from FROST_STATIC_TABS instead of suppressed; ' +
    'a producer can no longer bring it back by pushing a board');
});

check('overview is exempt -- it is an index, not a board container', () => {
  // overview owns few or no boards of its own; judged by its own count it
  // would disappear and take the front page with it.
  const keys = assemble([{ agent_key: 'nexus' }]);
  assert.ok(!keys.includes('overview'),
    'overview is emitted twice -- it is added separately by the handler');
  const src = serverJs.slice(serverJs.indexOf('const filtered = !!req.query.agent;'));
  assert.ok(/filter\(t => t\.key !== 'overview'\)/.test(src.slice(0, 600)),
    'overview is no longer excluded from the occupancy rule, so the front ' +
    'page can be hidden by having no boards of its own');
});

check('a filtered read does not reshape the tab strip', () => {
  // With ?agent=nexus, `boards` is a subset by construction, so occupancy
  // measured from it would say more about the query than about the data and
  // every other tab would vanish while you were looking at one.
  const keys = assemble([{ agent_key: 'nexus' }], { agent: 'nexus' });
  assert.ok(keys.includes('mcp') && keys.includes('governance') && keys.includes('council-map'),
    'a per-agent query changed which tabs exist');
});

// ---- controls --------------------------------------------------------------

check('MUST-FAIL CONTROL: the suite detects the rule being removed', () => {
  const mutated = assembleSrc.replace('.filter(t => filtered || occupied.has(t.key))', '');
  assert.notStrictEqual(mutated, assembleSrc, 'the mutation did not apply');
  // eslint-disable-next-line no-new-func
  const fn = new Function('req', 'cataloguedBoards', 'FROST_STATIC_TABS',
    `${mutated}\nreturn staticTabs;`);
  const keys = fn({ query: {} }, [{ agent_key: 'nexus' }], STATIC_TABS).map(t => t.key);
  assert.ok(keys.includes('council-map'),
    'removing the occupancy filter did not bring the empty tab back, so the ' +
    'first check is passing for some other reason');
});

check('MUST-FAIL CONTROL: the extraction is really executing server.js', () => {
  // Guards the failure that makes every check above meaningless: if the
  // extracted slice stopped containing the logic, `assemble` would throw or
  // return something inert rather than silently agreeing with us.
  assert.ok(/occupied\.has\(t\.key\)/.test(assembleSrc),
    'the extracted slice no longer contains the occupancy test');
  assert.throws(() => {
    // eslint-disable-next-line no-new-func
    new Function('req', 'boards', 'FROST_STATIC_TABS', 'return staticTabs;')(
      { query: {} }, [], STATIC_TABS);
  }, 'staticTabs resolves without the extracted source, so the extraction is ' +
     'not what is under test');
});

console.log(`\n  passed ${passed}  failed ${failed}\n`);
process.exit(failed ? 1 : 0);