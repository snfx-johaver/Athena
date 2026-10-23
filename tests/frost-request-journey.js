'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/requestFlowWidget.js'), 'utf8');
class Element {
  children = [];
  listeners = new Map();
  style = { setProperty() {} };
  value = '';
  dataset = {};
  attributes = {};
  _text = '';
  constructor(tag) { this.tagName = tag; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); }
  setAttribute(key, value) { this.attributes[key] = value; }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  appendChild(child) { this.append(child); }
  insertBefore(child, before) {
    child.parent = this;
    const index = this.children.indexOf(before);
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
  }
  replaceChildren(...children) { this._text = ''; this.children = []; this.append(...children); }
  addEventListener(name, fn) { this.listeners.set(name, fn); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
}
const document = { createElement: tag => new Element(tag) };
const listeners = new Map();
const window = { addEventListener: (name, fn) => listeners.set(name, fn) };
const replies = new Map(), requests = [];
let hold = null;
const context = { document, window, console: { warn() {} }, fetch: async url => {
  requests.push(url);
  if (hold) await hold;
  const value = replies.get(url);
  return { ok: value !== undefined, status: value === undefined ? 503 : 200, json: async () => value };
} };
vm.runInNewContext(source.replace(/^export /gm, '') +
  '\nglobalThis.api = { nativeRequestJourney, mountFrostRequestFlowWidget };', context);
const { nativeRequestJourney, mountFrostRequestFlowWidget } = context.api;
const binding = { origin: 'openclaw-native-v1', runId: 'native-run', sessionKey: 'agent:main:current' };
const task = { id: 'task-a', title: 'Read the network state', status: 'completed',
  created_at: '2026-10-23T10:00:00Z', updated_at: '2026-10-23T10:00:05Z',
  repository_context: { nativeAgent: binding } };
const event = (event_type, metadata = {}, at = '2026-10-23T10:00:01Z') =>
  ({ task_id: task.id, event_type, metadata, created_at: at, safe_summary: event_type });
const child = { key: 'agent:grid:child', parentSessionKey: binding.sessionKey,
  spawnParentRunId: binding.runId, subagentRunId: 'grid-run', agentId: 'grid',
  subagentExecutionStatus: 'terminal', subagentRunOutcome: { status: 'ok' } };
const events = [
  event('task.created', {}, task.created_at), event('task.started', { runId: 'dispatch-run' }),
  event('task.progress', { runtimeRunId: binding.runId, stage: 'model' }),
  event('task.progress', { tool: 'unifi_read', stage: 'tool' }),
  event('task.progress', { tool: 'unifi_read', stage: 'synthesis' }),
  event('task.native_projection', { toolAudit: { nativeIds: { runId: binding.runId,
    sessionKey: binding.sessionKey, agentId: 'main' }, status: 'available' }, model: 'vllm/nemotron' }),
  event('task.completed', { nativeTurn: { status: 'settled', children: [child,
    { ...child, key: 'unrelated', spawnParentRunId: 'previous-run', agentId: 'unrelated' }] } }),
];
const value = nativeRequestJourney(task, events);
assert.deepEqual(Array.from(value.path, step => step.label),
  ['SNFX request', 'Native dispatch', 'OpenClaw Gateway', 'Frost (main)', 'unifi_read', 'Turn completed']);
assert.equal(value.path[0].at, 0, 'Measured zero is retained');
assert.equal(value.children.length, 1);
assert.equal(value.children[0].to, 'grid');
assert.match(value.notes.join(' '), /Observed model: vllm\/nemotron/);
assert.match(value.notes.join(' '), /not effect verification/);
assert.equal(nativeRequestJourney(task, []).path.length, 0, 'Bindings alone do not invent a traversed route');
assert.match(nativeRequestJourney(task, []).notes.join(' '), /coverage is unavailable/);
assert.throws(() => nativeRequestJourney(task, [{ ...events[0], task_id: 'another-task' }]), /does not match/);
assert.throws(() => nativeRequestJourney({ ...task, repository_context: {} }, []), /binding is unavailable/);
assert.equal(nativeRequestJourney(task, [event('task.progress', { runtimeRunId: 'another-run' })]).path.length, 0);
assert.equal(nativeRequestJourney(task, [events[1],
  event('task.progress', { runId: 'other-dispatch', tool: 'unrelated_tool' })]).path.length, 1);
const descendant = { ...child, key: 'agent:keeper:child', agentId: 'keeper',
  parentSessionKey: child.key, spawnParentRunId: child.subagentRunId, subagentRunId: 'keeper-run' };
assert.deepEqual(Array.from(nativeRequestJourney({ ...task, native_projection: { turn: {
  status: 'settled', children: [descendant, child, child] } } }, events).children, item => item.to),
['grid', 'keeper'], 'Nested handoffs do not depend on snapshot order or duplicate edges');
const otherTurn = { ...task, native_projection: { turn: { status: 'unavailable', children: [
  { ...child, spawnParentRunId: 'previous-run' }] } } };
assert.equal(nativeRequestJourney(otherTurn, events).children.length, 0);

const host = new Element('host');
const view = mountFrostRequestFlowWidget(host, undefined, { native: true });
const find = (element, className) => element.className === className ? element
  : element.children.map(child => find(child, className)).find(Boolean);
const track = find(host, 'frost-request-flow-track');
const picker = find(host, 'frost-request-flow-picker');
const requestText = find(host, 'frost-request-flow-request');
replies.set('/api/frost/tasks/task-a', { task });
replies.set('/api/frost/tasks/task-a/events', { events });
const flush = () => new Promise(resolve => setImmediate(resolve));
async function main() {
  view.updateTasks([task]);
  await flush();
  assert.equal(track.children.filter(node => node.attributes.role === 'listitem').length, 6);
  assert.match(host.textContent, /main \u2192 grid: terminal \(ok\)/);
  assert.equal(track.children.find(node => node.attributes.role === 'listitem').children[1].children[1].textContent, '+0 ms');
  const second = { ...task, id: 'task-b', title: 'A second request' };
  replies.set('/api/frost/tasks/task-b', { task: second });
  replies.set('/api/frost/tasks/task-b/events', { events: events.map(e => ({ ...e, task_id: second.id })) });
  view.updateTasks([second, task]);
  await flush();
  assert.equal(requestText.textContent, 'A second request');
  picker.value = task.id;
  picker.listeners.get('change')();
  await flush();
  assert.equal(requestText.textContent, 'Read the network state');

  replies.delete('/api/frost/tasks/task-a/events');
  view.updateTasks([second, task]);
  await flush();
  assert.match(host.textContent, /Evidence unavailable/);
  assert.match(host.textContent, /HTTP 503/);
  assert.equal(track.children.filter(node => node.attributes.role === 'listitem').length, 6,
    'Failure retains measured evidence with an explicit stale warning');

  let release;
  hold = new Promise(resolve => { release = resolve; });
  view.updateTasks([task]);
  view.reset();
  release();
  await flush();
  assert.equal(track.children.length, 0, 'An old account/request load cannot repopulate a reset widget');
  hold = null;
  view.updateTasks([task], new Set([JSON.stringify([task.id, task.status, task.updated_at])]));
  assert.equal(track.children.length, 0);
  assert.match(host.textContent, /No visible native task history/);
  assert.doesNotMatch(source, /innerHTML/);
  assert.ok(requests.length >= 8, 'Controls actually fetched task snapshots and durable events');
  view.destroy();
  console.log('Native request journey: observed touchpoints, run/child isolation, timing, history selection, stale/reset and hidden-history controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
