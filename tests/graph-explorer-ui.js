'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/apps/architecture/graph-explorer.js'), 'utf8'), { window });
const { layout, project, structure } = window.GraphExplorerVisuals;
const graph = {
  nodes: [
    { id: 'a', name: 'Application', type: 'Service', observed_at: '2026-01-01' },
    { id: 'b', name: 'Database', type: 'Storage' },
    { id: 'c', name: 'Archive', type: 'Storage' },
    { id: 'd', name: 'Undated isolated record', type: 'Knowledge' },
  ],
  relationships: [
    { observation_id: 'ab', source: 'a', target: 'b', predicate: 'uses', source_system: 'Configuration', observed_at: '2026-02-01' },
    { observation_id: 'bc', source: 'b', target: 'c', predicate: 'retains', observed_at: '2026-03-01' },
  ],
};
const state = { view: 'universe', selected: 'a', hops: 2, direction: 'any', predicate: '', source: '', timeKind: 'observed_at', timeEnd: 1 };
let checks = 0;
function check(title, run) { run(); checks++; console.log(`  ok  ${title}`); }

check('layout identity survives reordering and new members in existing domains', () => {
  const first = layout(graph, state).positions;
  const second = layout({ nodes: [...graph.nodes].reverse().concat({ id: 'extra', type: 'Storage' }), relationships: graph.relationships }, state).positions;
  for (const node of graph.nodes) assert.deepEqual(first.get(node.id), second.get(node.id));
});
check('all six perspectives retain the same entity IDs with finite 3D geometry', () => {
  const coordinateSets = new Set();
  for (const view of ['universe', 'neighborhood', 'paths', 'timeline', 'provenance', 'health']) {
    const model = layout(graph, { ...state, view, path: { entities: ['a', 'b', 'c'], relationships: ['ab', 'bc'] } });
    assert.deepEqual([...model.positions.keys()], graph.nodes.map(node => node.id));
    for (const point of model.positions.values()) {
      for (const key of ['x', 'y', 'z', 'radius', 'opacity']) assert.ok(Number.isFinite(point[key]), `${view}.${key}`);
    }
    coordinateSets.add(JSON.stringify([...model.positions]));
  }
  assert.equal(coordinateSets.size, 6, 'perspectives must actually transform geometry');
});
check('neighbourhood rings use real hops and respect direction and predicate', () => {
  const one = layout(graph, { ...state, view: 'neighborhood', hops: 1 }).positions;
  const two = layout(graph, { ...state, view: 'neighborhood' }).positions;
  assert.ok(one.get('b').opacity > .8);
  assert.ok(one.get('c').opacity < .2);
  assert.ok(two.get('c').opacity > .8);
  const inbound = layout(graph, { ...state, view: 'neighborhood', direction: 'in' }).positions;
  assert.ok(inbound.get('b').opacity < .2);
  const filtered = layout(graph, { ...state, view: 'neighborhood', predicate: 'uses' }).positions;
  assert.ok(filtered.get('c').opacity < .2);
});
check('timeline separates unknown dates and responds to the selected date kind and range', () => {
  const observed = layout(graph, { ...state, view: 'timeline' });
  assert.ok(observed.maxTime > observed.minTime);
  assert.equal(observed.positions.get('d').caption, 'Undated');
  assert.notEqual(observed.positions.get('b').y, observed.positions.get('d').y);
  const recorded = layout(graph, { ...state, view: 'timeline', timeKind: 'recorded_at' });
  assert.equal(recorded.minTime, 0);
  assert.equal(recorded.positions.get('b').caption, 'Undated');
  const cutoff = layout(graph, { ...state, view: 'timeline', timeEnd: 0 });
  assert.ok(cutoff.positions.get('c').opacity < .2);
});
check('provenance creates only actual source references and leaves unknown material neutral', () => {
  const model = layout(graph, { ...state, view: 'provenance' });
  assert.equal(model.references.length, 1);
  assert.equal(model.references[0].name, 'Configuration');
  assert.equal(model.positions.get('d').caption, 'Source unknown');
  assert.notEqual(model.positions.get('a').color, model.positions.get('d').color);
});
check('health components and degree are measured, and aggregates do not become orphan entities', () => {
  const topology = structure(graph.nodes, graph.relationships);
  assert.equal(topology.components.length, 2);
  assert.equal(topology.degree.get('b'), 2);
  assert.equal(topology.degree.get('d'), 0);
  const model = layout({ ...graph, nodes: graph.nodes.concat({ id: 'aggregate', name: 'Storage', count: 2, aggregate: true }) }, { ...state, view: 'health' });
  assert.equal(model.topology.components.length, 2);
  assert.equal(model.positions.get('d').caption, 'Isolated in loaded scope');
});
check('content provenance shows actual cross-source evidence without manufacturing graph entities', () => {
  const model = layout({ nodes: graph.nodes, relationships: [{ ...graph.relationships[0],
    source_system: 'athena:content', evidence_sources: ['whatsapp', 'email', 'frost'] }] }, { ...state, view: 'provenance' });
  assert.deepEqual(Array.from(model.references, row => row.name).sort(), ['email', 'frost', 'whatsapp']);
  assert.equal(model.positions.size, graph.nodes.length);
});
check('bounded duplicate counts cannot masquerade as hydrated candidate identities', () => {
  const model = layout(graph, { ...state, view: 'health', health: { findings: [
    { key: 'duplicate_candidates', groups: [{ name: 'Application', type: 'Service', members: 2 }] },
  ] } });
  assert.equal(model.positions.size, graph.nodes.length);
  assert.notEqual(model.positions.get('a').caption, 'Duplicate candidate, not confirmed');
  const hydrated = layout(graph, { ...state, view: 'health', health: { findings: [
    { key: 'duplicate_candidates', groups: [{ members: [{ id: 'a' }, { id: 'b' }] }] },
  ] } });
  assert.equal(hydrated.positions.get('a').caption, 'Duplicate candidate, not confirmed');
  assert.equal(hydrated.positions.get('a').y, hydrated.positions.get('b').y);
});
check('paths form an ordered spatial route while preserving faint unrelated context', () => {
  const model = layout(graph, { ...state, view: 'paths', path: { entities: ['a', 'b', 'c'], relationships: ['ab', 'bc'] } });
  assert.ok(model.positions.get('a').x < model.positions.get('b').x);
  assert.ok(model.positions.get('b').x < model.positions.get('c').x);
  assert.ok(model.positions.get('d').opacity > 0 && model.positions.get('d').opacity < .2);
  assert.equal(model.positions.get('a').caption, 'Source');
  assert.equal(model.positions.get('c').caption, 'Destination');
});
check('projection responds to yaw, pitch, pan and depth; behind-camera points are culled', () => {
  const camera = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, distance: 1500 }, point = { x: 300, y: 200, z: 250 };
  const p = project(point, camera, 1200, 800);
  assert.notDeepEqual(project(point, { ...camera, yaw: .6 }, 1200, 800), p);
  assert.notDeepEqual(project(point, { ...camera, pitch: .6 }, 1200, 800), p);
  assert.notDeepEqual(project(point, { ...camera, x: 200 }, 1200, 800), p);
  assert.equal(project({ x: 0, y: 0, z: -2000 }, camera, 1200, 800).visible, false);
});

async function checkMountedRefresh() {
  const elements = new Map(), requests = [], timers = [];
  function element(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      dataset: {}, value: '', hidden: false, handlers: {},
      classList: { add() {}, toggle() {} },
      setAttribute() {}, removeAttribute() {}, focus() {},
      addEventListener(event, handler, options) {
        this.handlers[event] = value => { if (!options.signal.aborted) return handler(value); };
      },
    });
    return elements.get(selector);
  }
  const host = element('host');
  host.querySelector = element;
  host.querySelectorAll = () => [];
  let latest, destroyed = 0, overviewReads = 0, fail = false;
  const camera = { yaw: .7, distance: 940 };
  const scene = {
    camera: () => ({ ...camera }),
    update(data, state) { latest = { data, state }; return layout(data, state); },
    restore(value) { Object.assign(camera, value); },
    destroy() { destroyed++; },
  };
  const fetch = async (url, options) => {
    requests.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    if (fail) throw new Error('offline control');
    let data;
    if (url.endsWith('/overview')) data = { counts: { entities: ++overviewReads, relationships: 2 } };
    else if (url.endsWith('/landscape')) data = { aggregates: [], relationships: [] };
    else if (url.endsWith('/search')) data = { results: [graph.nodes[0]] };
    else if (url.endsWith('/universe') || url.endsWith('/neighborhood')) data = graph;
    else throw new Error(`Unexpected graph request: ${url}`);
    return { ok: true, json: async () => data };
  };
  const root = { testScene: () => scene, snfxCsrfFetch: fetch };
  const source = fs.readFileSync(path.join(__dirname, '../public/apps/architecture/graph-explorer.js'), 'utf8');
  assert.ok(source.includes('scene = createScene(canvas,'), 'scene injection must match the real mount');
  vm.runInNewContext(source.replace('scene = createScene(canvas,', 'scene = root.testScene(canvas,'), {
    window: root, AbortController, fetch, clearTimeout() {},
    setTimeout(fn) { timers.push(fn); return timers.length; },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const click = dataset => host.handlers.click({ target: {
    closest(selector) {
      if (selector === '[data-ge-result]' && 'geResult' in dataset) return { dataset };
      if (selector === '[data-ge-action]' && 'geAction' in dataset) return { dataset };
      return null;
    },
  } });
  const cleanup = root.mountArchitectureGraphExplorer(host);
  await settle();
  const canvas = element('canvas');
  const input = element('[data-ge-search]');
  input.value = 'Application';
  input.handlers.input();
  await timers.pop()();
  click({ geResult: '0' });
  await settle();
  assert.equal(latest.state.view, 'neighborhood');
  assert.equal(latest.state.selected, 'a');
  host.handlers.change({ target: {
    matches: () => false, dataset: { geFilter: 'direction' }, value: 'in',
  } });
  await settle();
  const reads = overviewReads;
  await cleanup.refresh();
  assert.equal(overviewReads, reads + 1, 'retained mounts must still read a new overview');
  assert.equal(element('canvas'), canvas);
  assert.equal(destroyed, 0);
  assert.equal(latest.state.selected, 'a');
  assert.equal(latest.state.view, 'neighborhood');
  assert.equal(latest.state.direction, 'in');
  assert.deepEqual(scene.camera(), camera);
  const neighborhood = requests.filter(request => request.url.endsWith('/neighborhood')).at(-1);
  assert.equal(neighborhood.body.entity_id, 'a');
  assert.equal(neighborhood.body.direction, 'incoming', 'background refresh must retain query filters');
  assert.match(element('[data-ge-summary]').textContent, new RegExp(`^${overviewReads} entities`));
  assert.equal(element('[data-ge-action="back"]').disabled, false, 'refresh must keep navigation history');
  click({ geAction: 'refresh' });
  await settle();
  assert.equal(overviewReads, reads + 2, 'the existing toolbar refresh must still fetch graph data');
  console.log('  ok  mounted graph refresh rereads data without resetting perspective, selection, filters, camera or history');
  checks++;

  const previous = latest;
  fail = true;
  await cleanup.refresh();
  assert.equal(latest, previous, 'failed reads must retain the previous graph');
  assert.match(element('[data-ge-status]').textContent, /Refresh failed; previous scene retained.*offline control/);
  const requestCount = requests.length;
  cleanup();
  cleanup();
  await cleanup.refresh();
  assert.equal(destroyed, 1, 'real scene cleanup must be idempotent');
  assert.equal(requests.length, requestCount, 'disposed mounts must not restart requests');
  assert.ok(requests.every(request => request.options.signal.aborted), 'cleanup aborts every retained request controller');
  console.log('  ok  graph refresh failures retain evidence and real disposal aborts requests without restarting the scene');
  checks++;
}

async function checkDiscoveryAdminStatus() {
  const fields = new Map(), handlers = {};
  const field = selector => {
    if (!fields.has(selector)) fields.set(selector, { classList: { toggle() {} } });
    return fields.get(selector);
  };
  const panel = { querySelector: field, querySelectorAll: () => [], setAttribute() {},
    addEventListener: (name, handler) => { handlers[name] = handler; } };
  let overview = { sync: { status: 'stale' }, counts: { legacy_participation: { keeper: 0, age: 3 } },
    sources: [{ source_system: 'athena:identity-reconciliation', status: 'current', coverage: 'partial',
      evaluated: 250, unique_matches: 200, ambiguous_matches: 2, unresolved: 48 },
    { source_system: 'athena:content', status: 'current', content_intelligence: {
      reinforcing_candidate_records: 7, records_rejected_low_value: 3, promoted: 8, concept_support_records: 99,
    } }] };
  const manualRun = { status: 'completed', model: 'ollama/fixture', elapsed_ms: 17, failures: 0,
    receipt: { evaluated: 1, candidates: 1, promoted: 1 },
    candidate_records: [{ type: 'concept', label: '<img src=x>', promoted: true,
      evidence: [{ source: 'document', record_id: 'fixture-record', quote_hash: 'abc123',
        excerpt: '<script>evidence</script>' }] }] };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/keeper-discovery-admin.js'), 'utf8'), {
    document: { querySelector: () => panel }, window: {}, AbortSignal,
    IntersectionObserver: class { observe() {} },
    fetch: async url => {
      if (url === '/api/frost/keeper/graph-explorer/overview') return { ok: true, json: async () => overview };
      if (url === '/api/admin/architecture/discovery/run') return { ok: true, json: async () => manualRun };
      assert.fail(`Unexpected discovery request: ${url}`);
    },
  });
  const refresh = () => handlers.click({ target: { closest: () => ({ dataset: { kdAction: 'refresh' } }) } });
  await refresh();
  let rendered = field('[data-kd="sources"]').innerHTML;
  assert.match(rendered, /data-state="concern"[^>]*>[\s\S]*Communication identities/);
  assert.match(rendered, /Identity sweep coverage: partial.*This page: 250 identities evaluated/);
  assert.match(rendered, /200 unique matches.*2 ambiguous.*48 unresolved/);
  assert.match(rendered, /Legacy participation.*0 active Keeper entities.*3 active AGE vertices/);
  assert.match(rendered, /7 reinforcing candidate records.*3 rejected low-value source work/);
  assert(rendered.includes('8 promoted candidate records') && !rendered.includes('99 concept'));
  assert.match(field('[data-kd="sync"]').textContent, /^AGE sync stale/);
  assert.equal(field('[data-kd="status"]').textContent, 'Source status refreshed. Unsaved controls were left unchanged.');
  const renderedManual = field('[data-kd="manual-run"]').innerHTML;
  assert.match(renderedManual, /Manual run: completed.*ollama\/fixture.*Records: 1.*Candidates: 1.*Promoted: 1/);
  assert(renderedManual.includes('&lt;img src=x&gt;') && renderedManual.includes('&lt;script&gt;')
    && !renderedManual.includes('<script>'), 'manual candidate evidence is escaped before Admin rendering');
  overview = { sync: {}, sources: [] };
  await refresh();
  rendered = field('[data-kd="sources"]').innerHTML;
  assert.match(rendered, /Unknown active Keeper entities.*Unknown active AGE vertices/);
  assert(!rendered.includes('0 active'), 'missing legacy measures cannot masquerade as zero');
  overview = { sources: [{ source_system: 'athena:identity-reconciliation',
    coverage: '<img src=x>', status: 'current' }] };
  await refresh();
  rendered = field('[data-kd="sources"]').innerHTML;
  assert(rendered.includes('&lt;img src=x&gt;') && !rendered.includes('<img'));
  console.log('  ok  Admin renders legacy counts and partial identity-page measures without inventing zeros or trusting receipt markup');
  checks++;
}

checkMountedRefresh().then(checkDiscoveryAdminStatus).then(() => {
  console.log(`\n${checks} Graph Explorer checks passed.`);
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
