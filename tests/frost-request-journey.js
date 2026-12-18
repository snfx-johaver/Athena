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
const document = { createElement: tag => new Element(tag),
  createElementNS: (_ns, tag) => new Element(tag) };
const listeners = new Map();
const window = { addEventListener: (name, fn) => listeners.set(name, fn) };
const replies = new Map(), requests = [];
let copied = null, copyError = null;
let hold = null;
const context = { document, window, assistantText: require('../public/js/frost/persona').displayText,
  navigator: { clipboard: { async writeText(text) {
    if (copyError) throw copyError;
    copied = text;
  } } },
  console: { warn() {} }, fetch: async url => {
  requests.push(url);
  if (hold) await hold;
  const value = replies.get(url);
  return { ok: value !== undefined, status: value === undefined ? 503 : 200, json: async () => value };
} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/frost/nativeActivity.js'), 'utf8')
  .replace(/^export /gm, '') + '\n' + source.replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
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
    sessionKey: binding.sessionKey, agentId: 'main' }, status: 'available' }, model: 'vllm/local-fixture' }),
  event('task.completed', { nativeTurn: { status: 'settled', children: [child,
    { ...child, key: 'unrelated', spawnParentRunId: 'previous-run', agentId: 'unrelated' }] } }),
];
const value = nativeRequestJourney(task, events);
assert.deepEqual(Array.from(value.path, step => step.label),
  ['Athena request', 'Native dispatch', 'OpenClaw Gateway', 'Frost (main)', 'unifi_read', 'Turn completed']);
assert.equal(value.path[0].at, 0, 'Measured zero is retained');
assert.equal(value.facts.elapsedMs, 1000, 'Elapsed comes from the observed terminal event');
assert.equal(value.facts.model, 'vllm/local-fixture');
for (const key of ['routeCorrectness', 'deviceEffects', 'qualityScore']) {
  assert.equal(value.facts[key], 'unknown', 'A completed reply cannot certify ' + key);
}
assert.equal(nativeRequestJourney(task, []).facts.elapsedMs, null);
assert.equal(nativeRequestJourney(task, [event('task.completed', {}, 'not-a-date')]).facts.elapsedMs, null);
assert.equal(nativeRequestJourney(task, [event('task.completed', {}, '2026-10-23T09:00:00Z')])
  .facts.elapsedMs, null, 'A pre-admission event is not a measured zero');
assert.equal(nativeRequestJourney(task, [event('task.completed', {}, task.created_at)]).facts.elapsedMs, 0);
assert.equal(value.children.length, 1);
assert.equal(value.children[0].to, 'grid');
assert.match(value.notes.join(' '), /Observed model: vllm\/local-fixture/);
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

const modern = { ...task, repository_context: { nativeAgent: { ...binding, transport: 'openclaw-chat-v1' } },
  native_projection: { protocol: 'openclaw-chat-v1', status: 'available',
    turn: { status: 'reply_observed', runId: binding.runId },
    graph: { status: 'unavailable', reason: 'native_owns_delegation' }, effectVerification: 'unavailable' } };
const modernEvents = [
  event('task.created', {}, task.created_at),
  event('task.started', { runId: 'dispatch-run' }),
  event('task.progress', { runtimeRunId: binding.runId, stage: 'model' }),
  event('task.completed', { protocol: 'openclaw-chat-v1', outcome: 'reply',
    effectVerification: 'unavailable', childProjection: 'native-owned' }),
];
const reply = nativeRequestJourney(modern, modernEvents);
assert.equal(reply.displayStatus, 'Reply received');
assert.equal(reply.path.at(-1).label, 'Reply received');
assert.equal(reply.path.filter(step => step.id.startsWith('tool-')).length, 0,
  'A root reply cannot invent native tool touchpoints');
assert.match(reply.notes.join(' '), /child-run coverage is unavailable/);
assert.match(reply.notes.join(' '), /tool effects and delegated work are not confirmed complete/);
assert.doesNotMatch(reply.notes.join(' '), /0 turn-correlated|\ball (?:tools|delegated work) completed\b/i);
assert.equal(nativeRequestJourney({ ...modern, native_projection: {
  ...modern.native_projection, turn: { status: 'settled', children: [child] },
} }, events).children.length, 0, 'Modern delegation does not inherit historical child certificates');
assert.equal(nativeRequestJourney({ ...modern, status: 'cancelled' }, [
  event('task.cancelled', { protocol: 'openclaw-chat-v1' }),
]).displayStatus, 'Reply stopped');
assert.equal(nativeRequestJourney({ ...modern, status: 'failed' }, [
  event('task.failed', { protocol: 'openclaw-chat-v1' }),
]).displayStatus, 'Reply failed');
assert.equal(nativeRequestJourney(task, events).displayStatus, 'completed',
  'Historical non-chat task statuses retain their original meaning');

const frostSource = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
const renderTasks = frostSource.match(/^    function renderAgentTasks\(allTasks, scope\) \{[^]*?^    \}/m)?.[0];
assert.ok(renderTasks, 'Execute the shipped Activity task rows, not just their formatting helper');
const taskRows = new Element('ol');
const rowContext = {
  document, nativeTaskPresentation: context.nativeTaskPresentation,
  nativeApprovalPending: context.nativeApprovalPending,
  layoutStore: { accountScope: 'fixture' }, hiddenAgentTaskSignatures: () => new Set(),
  nativeRequestView: null, agentTaskFlow: { element: new Element('div'), update() {} },
  nativeActivityEnabled: true, agentTaskFlows: () => [], terminalTaskSignature: () => null,
  activityFilter: 'all',
  clearAgentTasksButton: null, agentTasksList: taskRows, agentTasksSummary: new Element('p'),
  taskAttentionGroup: () => 'recent', limitAgentTaskGroups: groups => groups,
  taskStatusTone: () => 'good', statusDot: () => new Element('span'),
};
vm.runInNewContext(renderTasks + "\nrenderAgentTasks([task], 'fixture');", { ...rowContext, task: modern });
assert.match(taskRows.textContent, /Reply received/);
assert.match(taskRows.textContent, /tool effects and delegated work are not confirmed complete/);
assert.equal(taskRows.children[1].children[0].children[2].dataset.status, 'completed',
  'Display wording must not rewrite durable task status or history controls');
const legacyRows = new Element('ol');
vm.runInNewContext(renderTasks + "\nrenderAgentTasks([task], 'fixture');", {
  ...rowContext, task: modern, agentTasksList: legacyRows,
  nativeTaskPresentation: task => ({ label: task.status, note: '' }),
});
assert.throws(() => assert.match(legacyRows.textContent, /Reply received/),
  assert.AssertionError, 'CONTROL: reverting to completed-task wording must fail the actual row assertion');

const oldGraph = source.replace('presentation.modern ? [] : [...(turn?.children || [])]', '[...(turn?.children || [])]');
assert.notEqual(oldGraph, source, 'CONTROL: the child-certification mutation must apply');
const graphControl = { nativeTaskPresentation: context.nativeTaskPresentation, assistantText: context.assistantText };
vm.runInNewContext(oldGraph.replace(/^import .*;$/gm, '').replace(/^export /gm, '')
  + '\nglobalThis.journey = nativeRequestJourney;', graphControl);
assert.throws(() => assert.equal(graphControl.journey({ ...modern,
  native_projection: { ...modern.native_projection, turn: { status: 'settled', children: [child] } },
}, events).children.length, 0), assert.AssertionError,
'CONTROL: reusing historical child certificates in modern projections must fail');

const host = new Element('host');
const selections = [];
const view = mountFrostRequestFlowWidget(host, undefined, { native: true, onSelect: id => selections.push(id) });
const find = (element, className) => element.className === className ? element
  : element.children.map(child => find(child, className)).find(Boolean);
const track = find(host, 'frost-request-flow-track');
const picker = find(host, 'frost-request-flow-picker');
const requestText = host.children[0].children.find(node => node.className === 'frost-request-flow-request');
const evidenceDisclosure = find(host, 'frost-request-evidence');
const evidenceText = find(evidenceDisclosure, 'frost-request-flow-request');
const evidenceInfo = evidenceDisclosure.children.find(node => node.tagName === 'summary');
const facts = find(host, 'frost-request-flow-facts');
const copy = find(host, 'frost-request-flow-json');
assert.ok(requestText && evidenceText && evidenceInfo, 'Summary and evidence disclosure must both be rendered');
assert.notEqual(requestText, evidenceText, 'Select the direct request summary, not its nested evidence paragraph');
replies.set('/api/frost/tasks/task-a', { task });
replies.set('/api/frost/tasks/task-a/events', { events });
const flush = () => new Promise(resolve => setImmediate(resolve));
async function main() {
  view.updateTasks([task]);
  await flush();
  assert.equal(track.children.filter(node => node.attributes.role === 'listitem').length, 6);
  assert.equal(requestText.textContent, task.title);
  assert.match(evidenceText.textContent, /Observed model: vllm\/local-fixture/);
  assert.match(evidenceText.textContent, /turn completion is not effect verification/);
  assert.equal(evidenceInfo.title, evidenceText.textContent, 'The tooltip retains the complete evidence notes');
  assert.match(facts.textContent, /Elapsed: 1.00 s.*Model: vllm\/local-fixture.*Route: Unknown.*Effects: Unknown.*Quality: Unknown/);
  assert.equal(copy.disabled, false);
  await copy.listeners.get('click')();
  assert.equal(copy.textContent, 'Copied');
  assert.equal(JSON.parse(copied).taskId, task.id);
  assert.equal(JSON.parse(copied).facts.deviceEffects, 'unknown');
  copyError = new Error('Clipboard permission denied');
  await copy.listeners.get('click')();
  assert.equal(copy.textContent, 'Copy failed', 'Copy permission errors cannot look successful');
  copyError = null;
  assert.match(host.textContent, /main \u2192 grid: terminal \(ok\)/);
  assert.equal(track.children.find(node => node.attributes.role === 'listitem').children[1].children[1].textContent, '+0 ms');
  const firstNode = track.children.find(node => node.attributes.role === 'listitem');
  assert.equal(firstNode.tabIndex, 0, 'Icon evidence is keyboard reachable');
  assert.match(firstNode.attributes['aria-label'], /Athena request: Request admitted/);
  const second = { ...task, id: 'task-b', title: 'A second request' };
  replies.set('/api/frost/tasks/task-b', { task: second });
  replies.set('/api/frost/tasks/task-b/events', { events: events.map(e => ({ ...e, task_id: second.id })) });
  view.updateTasks([second, task]);
  await flush();
  assert.equal(requestText.textContent, 'A second request');
  assert.equal(view.selectTask('unlisted-task'), false);
  assert.equal(view.selectTask(task.id), true);
  await flush();
  assert.equal(requestText.textContent, 'Read the network state');
  assert.equal(selections.at(-1), task.id, 'Selecting a history row synchronizes the selected journey');
  picker.value = second.id;
  picker.listeners.get('change')();
  await flush();
  assert.equal(requestText.textContent, second.title, 'The retained history picker still selects evidence');
  view.selectTask(task.id);
  await flush();

  let releaseSecond;
  hold = new Promise(resolve => { releaseSecond = resolve; });
  view.selectTask(second.id);
  assert.equal(track.children.length, 0, 'Switching to pending B clears the rendered A path');
  assert.equal(copy.disabled, true);
  hold = null;
  view.selectTask(task.id);
  await flush();
  assert.equal(requestText.textContent, task.title);
  assert.equal(track.children.filter(node => node.attributes.role === 'listitem').length, 6,
    'Reselecting unchanged A while B is pending restores its path');
  assert.equal(facts.children.length, 5, 'Reselecting A restores its evidence facts');
  assert.equal(copy.disabled, false, 'Reselecting A restores its JSON evidence export');
  await copy.listeners.get('click')();
  assert.equal(JSON.parse(copied).taskId, task.id);
  releaseSecond();
  await flush();
  assert.equal(requestText.textContent, task.title, 'Late B cannot overwrite reselected A');
  assert.equal(copy.disabled, false);

  replies.delete('/api/frost/tasks/task-a/events');
  view.updateTasks([second, task]);
  await flush();
  assert.match(host.textContent, /Evidence unavailable/);
  assert.match(evidenceText.textContent, /HTTP 503/);
  assert.equal(requestText.textContent, task.title, 'An evidence refresh failure preserves the selected summary');
  assert.equal(copy.disabled, true, 'Stale evidence cannot be exported as a fresh receipt');
  assert.equal(facts.children.length, 0, 'A refresh failure clears last-known facts');
  assert.equal(host.children[0].dataset.stale, 'true');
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
  replies.set('/api/frost/tasks/task-a', { task: modern });
  replies.set('/api/frost/tasks/task-a/events', { events: modernEvents });
  view.updateTasks([modern]);
  await flush();
  assert.match(host.textContent, /Reply received/);
  assert.equal(requestText.textContent, modern.title);
  assert.match(evidenceText.textContent, /delegated work are not confirmed complete/);
  assert.equal(evidenceInfo.title, evidenceText.textContent, 'The tooltip updates for modern reply limitations');
  assert.doesNotMatch(host.textContent, /Turn completed|main \u2192 grid|0 turn-correlated/);
  hold = new Promise(resolve => { release = resolve; });
  view.updateTasks([modern]);
  view.unavailable('Task snapshot unavailable');
  release();
  await flush();
  assert.equal(copy.disabled, true, 'A late event fetch cannot certify a failed task refresh');
  assert.match(evidenceText.textContent, /Task snapshot unavailable/);
  hold = null;
  assert.doesNotMatch(source, /innerHTML/);
  assert.ok(requests.length >= 8, 'Controls actually fetched task snapshots and durable events');
  view.destroy();
  console.log('Native request journey: observed touchpoints, run/child isolation, timing, history selection, stale/reset and hidden-history controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
