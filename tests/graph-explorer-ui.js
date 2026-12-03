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
console.log(`\n${checks} Graph Explorer geometry checks passed.`);
