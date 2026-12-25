'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { CATALOG, publicCatalog } = require('../lib/widgetCatalog');
const { validateWidgetLayout } = require('../lib/widgetLayout');
const { displayText: assistantText } = require('../public/js/frost/persona');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log('  ok ' + name);
}

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.events = {}; this.dataset = {}; }
  append(...nodes) { nodes.forEach(node => { node.parentElement = this; }); this.children.push(...nodes); }
  insertBefore(node, before) {
    if (node === before) return node;
    assert.ok(before == null || this.children.includes(before), 'reference node must be a child');
    node.remove();
    const index = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(index, 0, node);
    node.parentElement = this;
    return node;
  }
  prepend(node) { this.children.unshift(node); }
  focus() { this.focused = true; }
  contains(node) { return this.children.includes(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return key === 'src' ? this.src || null : this.attributes[key] || null; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  replaceWith(node) {
    const index = this.parentElement.children.indexOf(this);
    this.parentElement.children[index] = node;
    node.parentElement = this.parentElement;
  }
  addEventListener(key, value) { this.events[key] = value; }
  get text() { return [this.textContent || '', ...this.children.map(child => child.text)].join(' '); }
}
const document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
  createTextNode: text => Object.assign(new Element('#text'), { textContent: text }),
  hidden: false, querySelector: () => null };
const intervals = new Map();
let intervalId = 0;
const context = vm.createContext({
  assistantText,
  document, navigator: { onLine: true }, SNFXTime: require('../public/utils/siteTime'),
  window: { matchMedia: () => ({ matches: false }), SNFXTime: require('../public/utils/siteTime') },
  Date, Number, Set, Map, Promise, AbortController, URL, URLSearchParams, setTimeout, clearTimeout,
  setInterval(fn) { intervals.set(++intervalId, fn); return intervalId; },
  clearInterval(id) { intervals.delete(id); },
});
vm.runInContext(read('public/js/frost/boardProducts.js'), context);
vm.runInContext(read('public/js/executive-boards.js'), context);
vm.runInContext(read('public/js/frost/agentWidgets.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, ''), context);
const { agentRows, agentBoardSummary, systemMapSummary, createAgentWidgets, openAgentDestination, metricPresentation, agentImage, statusTone, echoReceiptView, echoTaskSample } = context;
const rows = (key, data) => Object.fromEntries(agentRows(key, data));
const now = Date.now();
const products = require('../public/js/frost/boardProducts');
function canonicalReport(role, id, domain = 'private') {
  return {
    slug: products.slug(role, id, domain), agent_key: role, title: 'Publisher title',
    visibility: 'private', checksum: 'fixture-checksum',
    published_at: new Date(now).toISOString(),
    metadata: { trust_domain: domain, producer: domain === 'work' ? 'scout' : 'openclaw',
      action_runtime: domain === 'work' ? 'scout' : 'openclaw',
      executive: { schema_version: 1, headline: 'Measured fixture briefing',
        as_of: new Date(now - 1000).toISOString(), stale_after: new Date(now + 60000).toISOString(),
        items: [], kpis: [], source_sections: [{ id: 'fixture', state: 'available', observed_at: new Date(now - 1000).toISOString() }] } },
  };
}
function taskWidgetHarness(source, storage = new Map()) {
  class TaskElement extends Element {
    appendChild(node) { this.append(node); return node; }
    get childElementCount() { return this.children.length; }
  }
  const requests = [];
  const widgetClears = [];
  const dataWidget = name => ({ clear() { widgetClears.push(name); } });
  const sandbox = {
    assistantText,
    document: { createElement: tag => new TaskElement(tag),
      createElementNS: (_ns, tag) => new TaskElement(tag) },
    agentTasksList: new TaskElement('ol'), agentTasksSummary: new TaskElement('p'),
    actList: new TaskElement('ol'), nativeRequestView: null,
    nativeActivityEnabled: false,
    approvalReceiptView: { refresh() {}, clear() {} },
    layoutStore: { accountScope: 'a'.repeat(64) },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    console: { warn() {} },
    statusDot: () => new TaskElement('span'),
    approvalEnvelopeFromTask: () => ({ summary: 'Approval', actions: [], preview: {} }),
    appendApprovalPreview() {},
    window: { _frostCreateAgentTaskCancelControl: () => new TaskElement('button') },
    tasks: [], requests, storage, widgetClears,
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => ({ tasks: sandbox.tasks }) };
    },
    agentWidgets: { stop() {} }, visualWidgets: { stop() {} },
    mediaWidgets: [dataWidget('media-1'), dataWidget('media-2')],
    microsoftTodoWidget: dataWidget('todo'), unifiCameraWidget: dataWidget('cameras'),
    calendarWidget: dataWidget('calendar'),
    navigatorWidget: dataWidget('navigator'),
    callsWidget: dataWidget('calls'),
    homeAssistantWidget: dataWidget('home'), homeSecurityWidget: dataWidget('security'),
    homeAutomationDomains: [dataWidget('lights'), dataWidget('energy'), dataWidget('car')],
    setWidgetEditing() {}, applyWidgetPreferences() {},
    setTimeout: () => 1, clearTimeout() {},
  };
  const start = source.indexOf('    const AGENT_TASK_ENTRY_LIMIT = 12;');
  const end = source.indexOf('    function approvalEnvelopeFromTask(', start);
  const refresh = source.match(/    async function refreshAgentTasks\(\) \{[\s\S]*?\n    \}/);
  const render = source.match(/    function renderAgentTasks\(allTasks, scope\) \{[\s\S]*?\n    \}/);
  const reset = source.match(/    function clearAccountWidgets\(\) \{[\s\S]*?\n    \}/);
  const dataWidgets = source.match(/^    const nativeDataWidgets = \[[\s\S]*?\];$/m);
  assert(start >= 0 && end > start && refresh && reset && dataWidgets, 'actual task widget functions and data widgets must be extracted');
  vm.createContext(sandbox);
  vm.runInContext(read('public/js/frost/nativeActivity.js').replace(/^export /gm, ''), sandbox);
  vm.runInContext(read('public/js/frost/agentTaskFlow.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, ''), sandbox);
  sandbox.agentTaskFlow = sandbox.createAgentTaskFlow({ document: sandbox.document });
  vm.runInContext(dataWidgets[0] + source.slice(start, end) + (render ? render[0] : '') + refresh[0] + reset[0], sandbox);
  return sandbox;
}

async function taskHistoryControls(source) {
  const widget = taskWidgetHarness(source);
  const task = (id, status) => ({ id, status, updated_at: '2026-10-11T21:00:00Z' });
  widget.tasks = [task('failed', 'failed'), task('done', 'completed'), task('cancelled', 'cancelled'),
    task('running', 'running'), { ...task('approval', 'waiting_for_approval'), pending_approval_count: 1 }];
  await widget.refreshAgentTasks();
  assert.match(widget.agentTasksSummary.textContent, /^2 need attention/,
    'failed displayed outcomes must count as attention');
  await widget.clearAgentTaskHistory();
  assert.match(widget.agentTasksSummary.textContent, /^1 need attention · 1 active · 0 recent/,
    'clear must preserve active tasks and pending approvals');
  const reloaded = taskWidgetHarness(source, widget.storage);
  reloaded.tasks = widget.tasks;
  await reloaded.refreshAgentTasks();
  assert.match(reloaded.agentTasksSummary.textContent, /^1 need attention · 1 active · 0 recent/,
    'explicit terminal dismissals must survive refresh');
  reloaded.tasks = [...widget.tasks, task('future-failure', 'failed')].map(entry =>
    entry.id === 'failed' ? { ...entry, updated_at: '2026-10-11T21:10:00Z' } : entry);
  await reloaded.refreshAgentTasks();
  assert.match(reloaded.agentTasksSummary.textContent, /^3 need attention/,
    'new tasks and changed terminal revisions must not inherit old dismissals');
  reloaded.layoutStore.accountScope = 'b'.repeat(64);
  await reloaded.refreshAgentTasks();
  assert.match(reloaded.agentTasksSummary.textContent, /^3 need attention · 1 active · 2 recent/,
    'another account must not inherit widget history dismissal');
  assert(widget.requests.every(request => request.url === '/api/frost/tasks?limit=20&activity=true'
    && !request.options.method), 'clearing widget history must never mutate backend tasks or audit records');
}

function requestViewHarness(native) {
      class RequestElement extends Element {
        constructor(tag) { super(tag); this.style = { setProperty() {} }; this.value = ''; }
        appendChild(node) { this.append(node); return node; }
      }
      const listeners = new Map();
      const window = {
        addEventListener(name, callback) { listeners.set(name, callback); },
      };
      const sandbox = vm.createContext({
        assistantText,
        document: { createElement: tag => new RequestElement(tag) }, window,
      });
      vm.runInContext(read('public/js/frost/nativeActivity.js').replace(/^export /gm, ''), sandbox);
      vm.runInContext(read('public/js/frost/requestFlowWidget.js')
        .replace(/^import .*;$/gm, '').replace(/^export /gm, ''), sandbox);
      const host = new RequestElement('div');
      const view = sandbox.mountFrostRequestFlowWidget(host, undefined, { native });
      return { host, view, window, emit: (name, detail) => listeners.get(name)({ detail }) };
    }

    function nativeActivityControls(source) {
      const sandbox = vm.createContext({});
      vm.runInContext(read('public/js/frost/nativeActivity.js').replace(/^export /gm, ''), sandbox);
      for (const id of ['activity', 'request-flow', 'agent-tasks']) {
        assert.equal(sandbox.activityWidgetId(id, true), 'agent-tasks');
        assert.equal(sandbox.activityWidgetId(id, false), id);
      }
      assert.equal(sandbox.activityWidgetId('browser-tasks', true), 'browser-tasks');
      const configure = source.match(/    function configureActivityView\(\) \{[\s\S]*?\n    \}/);
      assert.ok(configure, 'extract the actual native Activity composition');
      class ActivityElement extends Element {
        append(...nodes) { nodes.forEach(node => node.remove()); super.append(...nodes); }
        insertBefore(node, before) {
          node.remove();
          this.children.splice(this.children.indexOf(before), 0, node);
          node.parentElement = this;
        }
      }
      const composition = {
        nativeActivityEnabled: false, nativeRequestView: null,
        activityFilter: 'all', agentTasksSnapshot: [], layoutStore: { accountScope: 'fixture' },
        renderAgentTasks() { composition.filterRenders = (composition.filterRenders || 0) + 1; },
        document: { createElement: tag => new ActivityElement(tag) },
        agentTasksPanel: new ActivityElement('section'), agentTasksTitle: new ActivityElement('h2'),
        agentTasksSummary: new ActivityElement('p'), agentTaskFlow: { element: new ActivityElement('div') },
        actPanel: new ActivityElement('section'), actList: new ActivityElement('ol'),
        savedWidgetLayout: { 'agent-tasks': { minimized: true } }, mounts: 0,
        setWidgetMinimized(panel, value) { panel.minimized = value; },
        mountFrostRequestFlowWidget(_host, _signal, options) {
          assert.equal(options.native, true);
          composition.mounts++;
          return {};
        },
      };
      composition.actPanel.append(composition.actList);
      composition.agentTasksPanel.append(composition.agentTasksTitle, composition.agentTasksSummary);
      vm.createContext(composition);
      vm.runInContext(configure[0], composition);
      composition.configureActivityView();
      assert.equal(composition.mounts, 0, 'legacy mode does not mount the merged native request view');
      assert.equal(composition.actList.parentElement, composition.actPanel);
      composition.nativeActivityEnabled = true;
      composition.configureActivityView();
      composition.configureActivityView();
      assert.equal(composition.mounts, 1, 'native composition and event listeners are mounted once');
      assert.equal(composition.agentTasksTitle.textContent, 'Activity');
      assert.equal(composition.agentTasksPanel.minimized, true, 'late config preserves restored minimization');
      assert.equal(composition.actList.parentElement, composition.agentTasksPanel,
        'reuse the live event list instead of creating another feed');
      const filters = composition.agentTasksPanel.children.find(node => node.className === 'frost-cc-activity-filters');
      assert.equal(filters.attributes['aria-label'], 'Filter observed activity');
      filters.children[2].events.click();
      assert.equal(composition.activityFilter, 'attention');
      assert.equal(filters.children[2].attributes['aria-pressed'], 'true');
      assert.equal(filters.children[0].attributes['aria-pressed'], 'false');
      assert.equal(composition.filterRenders, 1, 'The actual filter control re-renders task rows');
      const placement = { rail: 'left', column: 2, order: 7, minimized: true, removed: false };
      const layout = { 'request-flow': { ...placement, span: 2 } };
      const migrated = sandbox.activityWidgetLayout(layout, true);
      assert.deepEqual({ ...migrated['agent-tasks'] }, placement);
      assert.equal(migrated['request-flow'], layout['request-flow'], 'retain the old alias for flag rollback');
      assert.equal(layout['agent-tasks'], undefined, 'do not mutate the saved layout');
      assert.equal(sandbox.activityWidgetLayout(layout, false), layout, 'legacy layouts remain untouched');
      const canonical = { ...layout, 'agent-tasks': { ...placement, removed: true } };
      assert.equal(sandbox.activityWidgetLayout(canonical, true), canonical,
        'explicit canonical removal and placement must not be reset');
      const activity = { activity: placement, 'request-flow': { ...placement, removed: true } };
      assert.deepEqual({ ...sandbox.activityWidgetLayout(activity, true)['agent-tasks'] }, placement);
      assert.ok(sandbox.nativeApprovalPending({ pending_approval_metadata: { nativeApproval: {} } }));
      assert.ok(sandbox.nativeApprovalPending({ native_pending_approvals: [{}] }));
      assert.ok(!sandbox.nativeApprovalPending({ pending_approval_id: 'legacy' }));
      assert.match(source, /activityWidgetId\(id, nativeActivityEnabled\) !== id\) return/,
        'alias cards cannot be attached as duplicate native widgets');
      assert.match(source, /if \(nativeActivityEnabled\) return;\s*if \(!widgetPreferencesReady/,
        'native request events do not run legacy auto-open or route presentation');
      const helper = read('public/js/frost/nativeActivity.js');
      assert.doesNotMatch(helper, /fetch|EventSource|setTimeout|setInterval|\/api\//,
        'aliasing is presentation only, not a second task recovery or execution path');
      const native = requestViewHarness(true);
      const path = { id: 'request-1', route: 'openclaw-native', status: 'responding',
        request: 'Find a source', path: [{ id: 'user' }, { id: 'openclaw' }] };
      native.emit('frost:request-path', path);
      assert.match(native.host.text, /Waiting for a request/, 'unbound request cannot replace the empty native view');
      native.window.SNFXLastRequestPath = path;
      native.emit('frost:request-path', path);
      const track = native.host.children[0].children.find(child => child.className === 'frost-request-flow-track');
      assert.ok(track, 'the actual journey track must exist');
      assert.match(native.host.text, /Conversation request.*Responding/);
      assert.equal(track.children.length, 0, 'native mode must not show a manufactured hop route');
      assert.match(native.host.text, /Waiting for native task admission; no execution path is claimed/);
      native.emit('frost:request-path', { ...path, id: 'old-request', status: 'completed' });
      assert.match(native.host.text, /Responding/, 'late unrelated events cannot finish this request');
      native.emit('frost:lifecycle', { type: 'frost.lifecycle', version: 1, state: 'completed',
        projection: { requestFlow: true }, correlation: { requestId: path.id } });
      assert.match(native.host.text, /Responding/, 'a worker/task lifecycle event is not whole-request settlement');
      native.window.SNFXLastRequestPath = { ...path, status: 'failed' };
      native.emit('frost:request-path', native.window.SNFXLastRequestPath);
      assert.match(native.host.text, /Failed/, 'actual request failures remain visible');
      native.view.reset();
      assert.doesNotMatch(native.host.text, /Find a source/, 'account reset removes request text');
      native.emit('frost:request-path', native.window.SNFXLastRequestPath);
      assert.doesNotMatch(native.host.text, /Find a source/, 'late updates cannot restore the previous account request');
      const legacy = requestViewHarness(false);
      legacy.window.SNFXLastRequestPath = path;
      legacy.emit('frost:request-path', path);
      assert.equal(legacy.host.children[0].children[1].children.length, 3,
        'legacy mode retains its actual route visualization');
      legacy.emit('frost:lifecycle', { type: 'frost.lifecycle', version: 1, state: 'completed',
        projection: { requestFlow: true }, correlation: { requestId: 'other' } });
      assert.match(legacy.host.text, /Responding/);
      legacy.emit('frost:lifecycle', { type: 'frost.lifecycle', version: 1, state: 'completed',
        projection: { requestFlow: true }, correlation: { requestId: path.id } });
      assert.match(legacy.host.text, /Completed/, 'legacy correlated lifecycle projection remains supported');
    }

function flowControls(source) {
  class FlowElement extends Element {
    insertBefore(node, before) {
      node.remove();
      const index = before ? this.children.indexOf(before) : this.children.length;
      this.children.splice(index, 0, node);
      node.parentElement = this;
    }
  }
  let stale;
  const flowContext = vm.createContext({
    assistantText,
    document: { createElement: tag => new FlowElement(tag) },
    setTimeout(fn) { stale = fn; return 1; }, clearTimeout() { stale = null; },
  });
  vm.runInContext(source.replace(/^import .*;\r?$/gm, '').replace(/^export /gm, ''), flowContext);
  const parent = { id: 'parent', agent_id: 'main', owner: 'owner', children: [] };
  const child = { id: 'child', parent_task_id: 'parent', agent_id: 'keeper', owner: 'owner',
    status: 'running', updated_at: '2026-10-11T21:00:00Z' };
  assert.equal(flowContext.agentTaskFlows([{ ...parent, handoffCount: 12, result_summary: 'Delegated to Keeper' }]).length, 0,
    'receipt declarations cannot manufacture an active handoff');
  assert.equal(flowContext.agentTaskFlows([{ ...parent, children: [{ ...child, parent_task_id: 'elsewhere' }] }]).length, 0,
    'flow requires a matching durable parent identity');
  assert.equal(flowContext.agentTaskFlows([{ ...parent, children: [{ ...child, owner: 'other' }] }]).length, 0);
  const flow = flowContext.createAgentTaskFlow();
  flow.update([{ ...parent, children: [child] }]);
  const list = flow.element.children[1];
  const row = list.children[0];
  assert.match(row.text, /Frost.*Keeper.*In progress/);
  assert.equal(row.dataset.state, 'active');
  flow.update([{ ...parent, children: [child] }]);
  assert.equal(list.children[0], row, 'unchanged refreshes must preserve the animated node');
  for (const [status, state, label] of [
    ['queued', 'requested', 'Requested'], ['dispatching', 'requested', 'Dispatching'],
    ['waiting_for_approval', 'approval', 'Approval required'], ['failed', 'failed', 'Failed'],
    ['completed', 'completed', 'Completed'], ['cancelled', 'cancelled', 'Cancelled'],
    ['not-real', 'unknown', 'Status unavailable'], ['toString', 'unknown', 'Status unavailable'],
  ]) {
    flow.update([{ ...parent, children: [{ ...child, status }] }]);
    assert.equal(row.dataset.state, state, 'only actual running children can animate');
    assert.match(row.text, new RegExp(label));
  }
  flow.update([{ ...parent, children: [child] }]);
  assert.equal(flow.element.dataset.stale, 'false');
  assert.equal(typeof stale, 'function', 'freshness expiry must be armed for the flow');
  stale();
  assert.equal(flow.element.dataset.stale, 'true', 'expired snapshots must stop claiming current flow');
  assert.match(flow.element.children[2].text, /paused/);
  const hidden = new Set([JSON.stringify(['child', 'completed', child.updated_at])]);
  assert.equal(flowContext.agentTaskFlows([{ ...parent, children: [{ ...child, status: 'completed' }] }], hidden).length, 0);
  assert.equal(flowContext.agentTaskFlows([{ ...parent, children: [child] }], hidden).length, 1);
  flow.reset('Sign in to load agent handoff state.');
  assert.equal(list.children.length, 0);
  assert.equal(flow.element.dataset.stale, 'true');
}

const snapshot = {
  checkedAt: now, ttlMs: 60000, stale: false,
  system: { nodes: [
    { id: 'healthy', label: 'Healthy', probe: 'ready' },
    { id: 'offline', label: 'Offline', probe: 'failed' },
    { id: 'weak', probe: 'http' },
    { id: 'logs', binding: 'logs' },
    { id: 'partial', binding: 'partial' },
    { id: 'quiet', binding: 'quiet' },
    { id: 'missing' },
    { id: 'config', binding: 'config' },
  ] },
  probes: { ready: { state: 'live' }, failed: { state: 'down' }, http: { state: 'live', weak: true } },
  nodes: { logs: { state: 'live', source: 'loki' }, partial: { state: 'degraded' },
    quiet: { state: 'unknown' }, config: { state: 'implemented' } },
};

(async () => {
  await check('native activity filters and row selection preserve the underlying task history', async () => {
    const widget = taskWidgetHarness(read('public/js/frost/Frost.js'));
    widget.nativeActivityEnabled = true;
    let selected = null;
    widget.nativeRequestView = { updateTasks() {}, selectTask(id) { selected = id; } };
    widget.tasks = ['completed', 'failed', 'running'].map(status => ({
      id: status, title: status, status,
      repository_context: { nativeAgent: { origin: 'openclaw-native-v1' } },
    }));
    await widget.refreshAgentTasks();
    const failed = widget.agentTasksList.children.find(item => item.dataset.taskId === 'failed');
    const button = failed.children[0].children[1];
    assert.equal(button.tagName, 'button');
    button.events.click();
    assert.equal(selected, 'failed');
    vm.runInContext("activityFilter = 'attention';", widget);
    await widget.refreshAgentTasks();
    assert.deepEqual(widget.agentTasksList.children.filter(item => item.dataset.taskId)
      .map(item => item.dataset.taskId), ['failed']);
    assert.match(widget.agentTasksSummary.textContent, /1 need attention · 1 active · 1 recent/);
    vm.runInContext("activityFilter = 'active';", widget);
    await widget.refreshAgentTasks();
    assert.deepEqual(widget.agentTasksList.children.filter(item => item.dataset.taskId)
      .map(item => item.dataset.taskId), ['running']);
    assert.equal(widget.storage.size, 0, 'Filtering is not a history deletion');
    widget.nativeActivityEnabled = false;
    await widget.refreshAgentTasks();
    assert.equal(widget.agentTasksList.children.filter(item => item.dataset.taskId).length, 3,
      'Native filters do not change legacy behavior');
  });
  await check('inline section trash icons clear only their history and persist on another device', async () => {
    const source = read('public/js/frost/Frost.js');
    const widget = taskWidgetHarness(source);
    const task = (id, status, extra = {}) => ({ id, title: id, status,
      updated_at: '2026-10-28T08:00:00Z', ...extra });
    widget.tasks = [
      task('Failed outcome', 'failed'), task('Finished outcome', 'completed'),
      task('Stopped outcome', 'cancelled'), task('Active work', 'running'),
      task('Pending approval', 'waiting_for_approval', { pending_approval_count: 1 }),
      task('Native approval', 'completed', { native_pending_approvals: [{ id: 'approval' }],
        activity_hidden_at: '2026-10-28T07:00:00Z' }),
    ];
    await widget.refreshAgentTasks();
    const group = title => widget.agentTasksList.children.find(item =>
      item.className === 'frost-cc-task-group' && item.children[0].textContent === title);
    for (const title of ['Needs attention', 'Recent outcomes']) {
      const heading = group(title);
      assert.equal(heading.children[0].tagName, 'span');
      const button = heading.children[1];
      assert.equal(button.type, 'button');
      assert.equal(button.className, 'frost-cc-task-group-clear');
      assert.equal(button.attributes['aria-label'], `Clear ${title} history`);
      assert.equal(button.children[0].tagName, 'svg');
      assert.equal(button.children[0].attributes['aria-hidden'], 'true');
    }
    assert.equal(group('In progress').children.length, 1, 'active work has no history clear icon');
    const posts = [];
    widget.window.snfxCsrfToken = () => 'fixture-csrf';
    widget.window.snfxCsrfFetch = async (url, options) => {
      posts.push({ url, options });
      const body = JSON.parse(options.body);
      assert.equal(body.expectedAccountScope, widget.layoutStore.accountScope);
      assert.equal(options.headers['X-CSRF-Token'], 'fixture-csrf');
      assert.equal(options.method, 'POST');
      widget.tasks = widget.tasks.map(entry => widget.taskAttentionGroup(entry) === body.group
        && widget.terminalTaskSignature(entry)
        ? { ...entry, activity_hidden_at: '2026-10-28T08:01:00Z' } : entry);
      return { ok: true, json: async () => ({
        accountScope: body.expectedAccountScope, tasks: widget.tasks,
      }) };
    };
    await group('Needs attention').children[1].events.click();
    assert.doesNotMatch(widget.agentTasksList.text, /Failed outcome/);
    assert.match(widget.agentTasksList.text, /Finished outcome/);
    await group('Recent outcomes').children[1].events.click();
    assert.doesNotMatch(widget.agentTasksList.text, /Finished outcome|Stopped outcome/);
    assert.match(widget.agentTasksList.text, /Active work|Pending approval|Native approval/);
    assert.equal(group('Recent outcomes').children[1].disabled, true,
      'a section containing only a protected approval cannot be cleared');
    assert.equal(widget.storage.size, 0, 'permanent clears must not depend on browser storage');
    assert(posts.every(request => request.url === '/api/frost/tasks/history/clear'));
    assert.deepEqual(posts.map(request => JSON.parse(request.options.body).group), ['attention', 'recent']);
    const otherDevice = taskWidgetHarness(source);
    otherDevice.tasks = widget.tasks.map(entry => ({ ...entry, updated_at: '2026-10-28T08:02:00Z' }));
    otherDevice.tasks.push(task('Future outcome', 'completed'));
    await otherDevice.refreshAgentTasks();
    assert.doesNotMatch(otherDevice.agentTasksList.text, /Failed outcome|Finished outcome|Stopped outcome/);
    assert.match(otherDevice.agentTasksList.text, /Future outcome/);
    assert.match(otherDevice.agentTasksList.text, /Active work/);
    assert.match(otherDevice.agentTasksList.text, /Pending approval/);
    assert.match(otherDevice.agentTasksList.text, /Native approval/);
    const css = read('public/ui/styles/frost-command-center.css');
    assert.match(css, /\.frost-cc-task-group \{[^}]*display: flex;[^}]*flex-wrap: nowrap;[^}]*align-items: center;/);
    assert.match(css, /\.frost-cc-task-group > span \{[^}]*white-space: nowrap;/);
    assert.match(css, /\.frost-cc-task-group-clear:focus-visible \{[^}]*outline:/);
    assert.match(css, /@media \(pointer: coarse\) \{\s*\.frost-cc-task-group-clear \{[^}]*width: 44px;[^}]*height: 44px;/);
  });
  await check('permanent clears reject failed saves, malformed responses, stale reads and account races', async () => {
    const widget = taskWidgetHarness(read('public/js/frost/Frost.js'));
    const task = { id: 'done', title: 'Retained history', status: 'completed',
      updated_at: '2026-10-28T08:00:00Z' };
    widget.tasks = [task];
    await widget.refreshAgentTasks();
    widget.window.snfxCsrfFetch = async () => ({ ok: false, status: 503,
      json: async () => ({ error: 'synthetic database unavailable' }) });
    await widget.clearAgentTaskGroupHistory('recent');
    assert.match(widget.agentTasksSummary.textContent, /could not be confirmed.*database unavailable/);
    assert.match(widget.agentTasksList.text, /Retained history/);
    widget.window.snfxCsrfFetch = async () => ({ ok: true, json: async () => ({ tasks: [] }) });
    await widget.clearAgentTaskGroupHistory('recent');
    assert.match(widget.agentTasksSummary.textContent, /Invalid cleared task history response/);
    assert.match(widget.agentTasksList.text, /Retained history/);
    let resolveRead;
    widget.fetch = () => new Promise(resolve => { resolveRead = resolve; });
    const staleRead = widget.refreshAgentTasks();
    widget.window.snfxCsrfFetch = async () => ({ ok: true, json: async () => ({
      accountScope: widget.layoutStore.accountScope, tasks: [],
    }) });
    await widget.clearAgentTaskGroupHistory('recent');
    resolveRead({ ok: true, json: async () => ({ tasks: [task] }) });
    await staleRead;
    assert.doesNotMatch(widget.agentTasksList.text, /Retained history/,
      'a pre-clear response must not restore cleared history');
    widget.tasks = [task];
    widget.fetch = async () => ({ ok: true, json: async () => ({ tasks: widget.tasks }) });
    await widget.refreshAgentTasks();
    const oldScope = widget.layoutStore.accountScope;
    let resolveClear;
    widget.window.snfxCsrfFetch = () => new Promise(resolve => { resolveClear = resolve; });
    const clearing = widget.clearAgentTaskGroupHistory('recent');
    const second = widget.clearAgentTaskGroupHistory('attention');
    await second;
    widget.layoutStore.accountScope = 'b'.repeat(64);
    widget.tasks = [{ ...task, title: 'Other account history' }];
    await widget.refreshAgentTasks();
    resolveClear({ ok: true, json: async () => ({ accountScope: oldScope, tasks: [] }) });
    await clearing;
    assert.match(widget.agentTasksList.text, /Other account history/);
    assert.equal(widget.agentTasksList.attributes['aria-busy'], 'false');
    const before = widget.agentTasksList.text;
    widget.window.snfxCsrfFetch = () => { throw new Error('must not dispatch without a loaded account'); };
    widget.layoutStore.accountScope = null;
    await widget.clearAgentTaskGroupHistory('recent');
    assert.match(widget.agentTasksSummary.textContent, /Load the current account task state/);
    assert.equal(widget.agentTasksList.text, before);
  });
  await check('account-cleared child handoffs stay hidden without suppressing active children', async () => {
    const widget = taskWidgetHarness(read('public/js/frost/Frost.js'));
    widget.tasks = [{ id: 'parent', title: 'Cleared parent', agent_id: 'main', status: 'completed',
      updated_at: '2026-10-28T08:00:00Z', activity_hidden_at: '2026-10-28T08:01:00Z',
      children: [
        { id: 'done', parent_task_id: 'parent', agent_id: 'keeper', status: 'completed',
          updated_at: '2026-10-28T08:00:00Z', activity_hidden_at: '2026-10-28T08:01:00Z' },
        { id: 'active', parent_task_id: 'parent', agent_id: 'grid', status: 'running',
          updated_at: '2026-10-28T08:00:00Z' },
      ] }];
    await widget.refreshAgentTasks();
    assert.doesNotMatch(widget.agentTasksList.text, /Cleared parent/);
    assert.doesNotMatch(widget.agentTaskFlow.element.text, /Completed/);
    assert.match(widget.agentTaskFlow.element.text, /Grid.*In progress/);
    widget.tasks[0].children[0].pending_approval_count = 1;
    await widget.refreshAgentTasks();
    assert.match(widget.agentTaskFlow.element.text, /Completed/,
      'a newly pending child approval must remain visible even after an earlier clear');
  });
  await check('native Activity merges only presentation, preserves layouts and rejects unbound or late request updates', () => {
    nativeActivityControls(read('public/js/frost/Frost.js'));
  });
  await check('native approvals remain visible without a second decision engine and malformed refreshes retain state', async () => {
    const widget = taskWidgetHarness(read('public/js/frost/Frost.js'));
    widget.nativeActivityEnabled = true;
    widget.tasks = [{
      id: 'native-pending', status: 'running', title: 'Native task', updated_at: '2026-10-23T08:00:00Z',
      pending_approval_id: 'approval-1', pending_approval_count: 1,
      pending_approval_metadata: { nativeApproval: { sourceSessionKey: 'native' } },
      pending_approval_summary: 'Allow this native tool?',
    }, {
      id: 'older-legacy', status: 'completed', title: 'Older task',
      updated_at: '2026-10-20T08:00:00Z', result_summary: 'Recorded outcome',
      agent_id: 'main', children: [{ id: 'legacy-child', parent_task_id: 'older-legacy',
        agent_id: 'keeper', status: 'waiting_for_approval', updated_at: '2026-10-20T08:00:00Z' }],
    }];
    await widget.refreshAgentTasks();
    assert.match(widget.agentTasksList.text, /Allow this native tool.*Review and respond in the conversation/);
    assert.match(widget.agentTasksList.text, /Older task.*Recorded outcome/);
    assert.equal(widget.agentTaskFlow.element.hidden, false, 'older recorded handoffs remain visible in native mode');
    assert.match(widget.agentTaskFlow.element.text, /Keeper.*Approval required/);
    const native = widget.agentTasksList.children.find(item => item.text.includes('Native task'));
    assert.equal(native.children.some(item => item.className === 'frost-cc-task-actions'), false,
      'native approvals must not be sent through legacy widget decision/retry controls');
    widget.fetch = async () => ({ ok: true, json: async () => ({}) });
    await widget.refreshAgentTasks();
    assert.match(widget.agentTasksSummary.textContent, /Refresh failed.*Invalid agent task state response/);
    assert.match(widget.agentTasksList.text, /Older task.*Recorded outcome/,
      'invalid data cannot look like an empty successful refresh');
    await widget.clearAgentTaskHistory();
    assert.match(widget.agentTasksList.text, /Native task/);
    assert.doesNotMatch(widget.agentTasksList.text, /Older task/);
    assert.match(widget.agentTaskFlow.element.text, /Keeper.*Approval required/,
      'hiding old terminal parent history must not hide a pending child approval');
  });
  await check('GitHub operational status renders as healthy rather than unknown', () => {
    assert.equal(statusTone('All Systems Operational'), 'ok');
    assert.equal(statusTone('Operational'), 'ok');
    assert.equal(statusTone('Partially Operational'), 'unknown');
    assert.equal(statusTone('Degraded'), 'issue');
  });

  await check('all 6 canonical agents have catalogue and persistent-layout identities', () => {
    const keys = require('../integrations/openclaw/frost-core/personas.cjs').PERSONAS.map(role => role.id);
    assert.deepEqual(keys, ['grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper']);
    assert.ok(!keys.some(key => key.endsWith('-life')));
    for (const key of keys) {
      const item = CATALOG.find(entry => entry.agentKey === key);
      assert.ok(item, key);
      assert.equal(item.id, 'agent-' + key);
      const value = { rail: 'left', column: 2, order: 4, minimized: true, removed: true };
      assert.deepEqual(validateWidgetLayout({ columns: { left: 3, right: 1 }, widgets: { [item.id]: value } }).widgets[item.id], value);
    }
    assert.equal(publicCatalog([]).filter(item => item.agentKey && item.enabled).length, 0);
  });
  await check('legacy duplicate widget settings migrate to one canonical card', () => {
    const catalog = publicCatalog(['agent-keeper-life', 'agent-keeper']);
    assert.equal(catalog.find(item => item.id === 'agent-keeper').enabled, true);
    assert.equal(catalog.some(item => item.id === 'agent-keeper-life'), false);
    const legacy = { rail: 'right', column: 1, order: 7, minimized: false, removed: false };
    assert.deepEqual(
      validateWidgetLayout({
        columns: { left: 2, right: 2 },
        widgets: { 'agent-keeper-life': legacy },
      }).widgets,
      { 'agent-keeper': legacy },
    );
    const canonical = { ...legacy, rail: 'left', order: 2 };
    assert.deepEqual(
      validateWidgetLayout({
        columns: { left: 2, right: 2 },
        widgets: { 'agent-keeper-life': legacy, 'agent-keeper': canonical },
      }).widgets['agent-keeper'],
      canonical,
    );
  });
  await check('ECHO reads actual native task observations without relabeling people records or inventing evals', async () => {
    const tasks = [
      { id: '12345678-1234-4234-8234-123456789abc', agent_id: 'grid', runtime_id: 'openclaw', status: 'completed',
        title: 'Private task objective',
        started_at: '2026-01-01T10:00:00Z', completed_at: '2026-01-01T10:00:02Z' },
      { agent_id: 'forge', runtime_id: 'openclaw', status: 'running' },
      { agent_id: 'hub', runtime_id: 'scout', status: 'failed' },
      { agent_id: 'hub', runtime_id: 'openclaw', status: 'failed' },
      { agent_id: 'scout', runtime_id: 'openclaw', status: 'failed' },
    ];
    const value = rows('echo', { tasks: { tasks } });
    assert.equal(value['Running tasks'], 1);
    assert.equal(value['Failed tasks'], 0);
    assert.equal(value['Recorded task duration'], '2000 ms maximum / 1 timed tasks');
    assert.match(value['Nightly evaluations'], /^Unavailable/);
    assert.match(value['First audio / ack / barge-in'], /^Unavailable/);
    assert.match(value['Task currency cost'], /^Unavailable/);
    assert.equal(rows('echo', {})['Failed tasks'], 'Unavailable');
    assert.equal(echoTaskSample(undefined), null);
    assert.deepEqual(JSON.parse(JSON.stringify(echoTaskSample({ tasks }))), [
      { id: '12345678-1234-4234-8234-123456789abc', agent: 'grid', status: 'completed' },
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(echoTaskSample({ tasks: [{
      id: 'invalid', agent_id: 'grid', runtime_id: 'openclaw', status: 'completed',
    }] }))), []);
    for (const [started_at, completed_at] of [
      ['invalid', '2026-01-01T10:00:02Z'],
      ['2026-01-01T10:00:02Z', '2026-01-01T10:00:00Z'],
      ['2099-01-01T10:00:00Z', '2099-01-01T10:00:02Z'],
    ]) {
      assert.equal(rows('echo', { tasks: { tasks: [{ agent_id: 'grid', runtime_id: 'openclaw',
        status: 'completed', started_at, completed_at }] } })['Recorded task duration'], 'Unavailable');
    }
    const requests = [], panels = new Map();
    const widgets = createAgentWidgets({
      register(panel, id) { panels.set(id, panel); }, visible: () => true, leave() {},
      async fetchImpl(url) {
        requests.push(url);
        return { ok: true, json: async () => url.includes('/tasks') ? { tasks }
          : url.includes('/gateway/') ? { openclaw: { reachable: true } } : { boards: [] } };
      },
    });
    try {
      widgets.add(CATALOG.find(item => item.agentKey === 'echo'));
      widgets.start();
      await new Promise(resolve => setImmediate(resolve));
      assert(requests.includes('/api/frost/tasks?limit=100'));
      assert(requests.includes('/api/frost/gateway/status'));
      assert.match(panels.get('agent-echo').text, /Protocol reachable/);
      assert.match(panels.get('agent-echo').text, /12345678-1234-4234-8234-123456789abc \/ grid \/ completed/);
      assert.match(panels.get('agent-echo').text, /not ECHO executions or voice-quality results/);
      assert.match(panels.get('agent-echo').text, /Qualifying browser voice observations are sent to GRID for review/);
      assert.match(panels.get('agent-echo').text, /Native ECHO execution is unverified/);
      assert.doesNotMatch(panels.get('agent-echo').text, /Private task objective/);
      assert.equal(CATALOG.some(item => item.agentKey === 'hub'), false);
    } finally { widgets.stop(); }
  });
  await check('Grid measures actual component count and separates evidence from healthy', () => {
    const result = systemMapSummary(snapshot, now);
    assert.equal(result.total, 8);
    assert.deepEqual(JSON.parse(JSON.stringify(result.counts)), { healthy: 1, live: 2, degraded: 1, offline: 1, unknown: 2,
      configured: 1, disabled: 0, pending: 0 });
    assert.equal(result.problems.length, 2);
  });
  await check('ECHO receipt distinguishes verified saved content from missing, stale, partial and malformed claims', async () => {
    const receipt = {
      schema_version: 1, state: 'current',
      receipt: { verification: 'saved-content-readback', recorded_at: new Date(now - 1000).toISOString(),
        boards: ['openclaw-echo-presentation-frost-health', 'openclaw-atlas-presentation-research-learning'].map(slug => ({
          slug, revision: new Date(now - 1000).toISOString(), content_hash: 'a'.repeat(64),
          as_of: new Date(now - 2000).toISOString(), stale_after: new Date(now + 60000).toISOString(),
          sources: { available: 2, total: 2 }, open_items: 0, gaps: [],
        })) },
    };
    assert.equal(echoReceiptView(receipt, now).state, 'current');
    assert.equal(echoReceiptView({ schema_version: 1, state: 'missing', receipt: null }, now).state, 'missing');
    assert.equal(echoReceiptView(undefined, now).state, 'error');
    assert.equal(echoReceiptView({ status: 'ok', reports: 2 }, now).state, 'error');
    assert.equal(echoReceiptView(receipt, now + 37 * 3600000).state, 'stale');
    assert.equal(echoReceiptView({ ...receipt, state: 'stale' }, now).state, 'stale');
    const partial = structuredClone(receipt);
    partial.receipt.boards[1].sources.available = 1;
    partial.receipt.boards[1].gaps = [{ id: '<img src=x onerror=alert(1)>', state: 'unavailable' }];
    assert.equal(echoReceiptView(partial, now).state, 'partial');
    for (const mutate of [
      value => { value.receipt.verification = 'cron-ok'; },
      value => { value.receipt.boards.pop(); },
      value => { value.receipt.boards[1] = { ...value.receipt.boards[0] }; },
      value => { value.receipt.recorded_at = new Date(now + 60000).toISOString(); },
      value => { value.receipt.boards[0].content_hash = 'metadata-only'; },
      value => { value.receipt.boards[0].sources.available = 3; },
      value => { value.receipt.boards[0].gaps = [{ id: {}, state: 'available' }]; },
    ]) {
      const malformed = structuredClone(receipt); mutate(malformed);
      assert.equal(echoReceiptView(malformed, now).state, 'error');
    }
    let response = partial, fail = false;
    const panels = new Map(), requests = [];
    const widgets = createAgentWidgets({
      register(panel, id) { panels.set(id, panel); }, visible: () => true, leave() {},
      async fetchImpl(url) {
        requests.push(url);
        if (url === '/api/frost/echo-receipt' && fail) throw new Error('receipt fixture failure');
        return { ok: true, json: async () => url === '/api/frost/echo-receipt' ? response
          : url.includes('/tasks') ? { tasks: [] }
            : url.includes('/gateway/') ? { openclaw: { reachable: true } } : { boards: [] } };
      },
    });
    try {
      widgets.add(CATALOG.find(item => item.agentKey === 'echo'));
      widgets.start();
      await new Promise(resolve => setImmediate(resolve));
      const panel = panels.get('agent-echo');
      assert(requests.includes('/api/frost/echo-receipt'));
      assert.match(panel.text, /Saved with source gaps/);
      assert.match(panel.text, /2\/2 sources; 0 open items; 0 gaps/);
      assert.match(panel.text, /<img src=x onerror=alert\(1\)>: unavailable/);
      assert.match(panel.text, /Saved revision \/ SHA-256/);
      function descendants(node) { return [node, ...node.children.flatMap(descendants)]; }
      assert.equal(descendants(panel).some(node => node.tagName === 'img' && node.src === 'x'), false);
      response = { schema_version: 1, state: 'missing', receipt: null };
      await widgets.refresh();
      assert.match(panel.text, /Awaiting daily receipt/);
      assert.doesNotMatch(panel.text, /Saved with source gaps/);
      fail = true;
      await widgets.refresh();
      assert.match(panel.text, /Awaiting daily receipt/);
      assert.match(panel.text, /receipt fixture failure/);
      assert.match(panel.text, /snapshot overdue; showing last read, refresh not confirmed/);
      assert.doesNotMatch(panel.text, /2\/2 sources/);
    } finally { widgets.stop(); }
  });
  await check('ECHO retains dated board evidence across overdue and failed reads, never auth or invalid snapshots', async () => {
    const OriginalDate = context.Date;
    let clock = now, shown = true, status = 200, malformed = false;
    context.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : [clock])); }
      static now() { return clock; }
    };
    const board = canonicalReport('echo', 'frost-health');
    board.metadata.executive.stale_after = new Date(now + 3600000).toISOString();
    board.metadata.executive.source_sections = Array.from({ length: 14 }, (_, index) => ({
      id: `source-${index}`, state: index < 9 ? 'available' : 'unavailable',
      observed_at: new Date(now - 1000).toISOString(),
    }));
    const panels = new Map();
    const widgets = createAgentWidgets({
      register(panel, id) { panels.set(id, panel); }, visible: () => shown, leave() {},
      async fetchImpl(url) {
        return { ok: status === 200, status, json: async () => url.endsWith('/boards')
          ? { boards: malformed ? null : [board] } : url.endsWith('/echo-receipt')
            ? { schema_version: 1, state: 'missing', receipt: null } : url.includes('/tasks')
              ? { tasks: [] } : { openclaw: { reachable: true } } };
      },
    });
    try {
      widgets.add(CATALOG.find(item => item.agentKey === 'echo'));
      widgets.start();
      await new Promise(resolve => setImmediate(resolve));
      const panel = panels.get('agent-echo');
      assert.match(panel.text, /9\/14 sources/);
      shown = false;
      clock += 90001;
      await widgets.refresh();
      assert.match(panel.text, /9\/14 sources/);
      assert.match(panel.text, /boards, echoReceipt snapshot overdue/);
      assert.doesNotMatch(panel.text, /Board source unavailable|Receipt unavailable/);
      shown = true;
      status = 503;
      await widgets.refresh();
      assert.match(panel.text, /9\/14 sources/);
      assert.match(panel.text, /boards: HTTP 503/);
      assert.match(panel.text, /refresh not confirmed/);
      status = 200;
      await widgets.refresh();
      assert.doesNotMatch(panel.text, /snapshot overdue|HTTP 503/);
      malformed = true;
      await widgets.refresh();
      assert.doesNotMatch(panel.text, /9\/14 sources/);
      assert.match(panel.text, /Board source unavailable/);
      malformed = false;
      await widgets.refresh();
      assert.match(panel.text, /9\/14 sources/);
      status = 403;
      await widgets.refresh();
      assert.doesNotMatch(panel.text, /9\/14 sources/);
      assert.match(panel.text, /boards: HTTP 403/);
    } finally { widgets.stop(); context.Date = OriginalDate; }
  });
  await check('must-fail control catches treating missing telemetry as healthy', () => {
    const result = systemMapSummary(snapshot, now);
    result.counts.healthy += result.counts.unknown;
    assert.throws(() => assert.equal(result.counts.healthy, 1));
  });
  await check('Grid distinguishes disabled and pending routes from optimistic health and missing configuration', () => {
    const value = { ...snapshot, system: { nodes: [
      { id: 'talk', binding: 'relay', routeState: 'disabled' },
      { id: 'ha-control', binding: 'bridge', routeState: 'standby' },
      { id: 'planner', binding: 'planner', routeState: 'unknown' },
      { id: 'configured', binding: 'configured' },
    ] }, nodes: {
      relay: { state: 'live', source: 'self' }, bridge: { state: 'live', source: 'loki' },
      planner: { state: 'live', source: 'self' }, configured: { state: 'implemented', source: 'configuration' },
    } };
    const result = systemMapSummary(value, now);
    assert.equal(result.counts.healthy, 0);
    assert.equal(result.counts.live, 0);
    assert.equal(result.counts.disabled, 1);
    assert.equal(result.counts.pending, 1);
    assert.equal(result.counts.configured, 1);
    assert.equal(result.counts.unknown, 1);
    assert.equal(systemMapSummary({ ...value, stale: true }, now).counts.unknown, 4);
    assert.throws(() => assert.equal(result.counts.live, 3), 'planted process-health proxy must fail');
    assert.match(rows('grid', { architecture: { ...value, live: {
      upstreams: [{ name: 'network', state: 'ready', retired: true }],
    } } })['Registered adapters'], /retired reference/);
  });
  await check('Grid reflects every stack domain, live registry and separate HA/resource adapters', () => {
    const system = require('../lib/architecture/system').buildSystem();
    const result = rows('grid', {
      architecture: { ...snapshot, system, live: { upstreamsReady: 7, upstreamsTotal: 7, toolsExposed: 99,
        upstreams: [{ name: 'network', state: 'ready' }], models: [{ name: 'qwen3.8:27b-q4_K_M' }] } },
      topology: { system, configuration: { links: [{ name: 'Plex' }] } },
      stack: { infrastructure: { unraid: { cpuPercent: 0, gpuPercent: 0, diskPercent: null },
        synology: { cpuPercent: 3, memoryPercent: 25, diskPercent: 51.5 } }, homeAssistant: { status: 'Connected' } },
      gateway: { openclaw: { reachable: true, version: '2026.9.8' } },
    });
    for (const layer of system.layers) assert.ok(result[layer.label.replace(/^\d+ \/ /, '')]);
    assert.match(result['NETWORK & INGRESS'], /WireGuard/);
    assert.match(result['MEDIA SERVICES'], /Plex.*Sonarr.*Radarr/);
    assert.match(result['Placement inventory'], /dated; not health/);
    assert.equal(result['MCP registry'], '7/7 ready / 99 tools');
    assert.equal(result['HA read-only adapter'], 'Connected');
    assert.equal(result['Unraid resources'], 'CPU 0% / GPU 0% / storage Unavailable');
    assert.equal(result['Synology resources'], 'CPU 3% / memory 25% / storage 51.5%');
    assert.equal(rows('grid', {})['MCP registry'], 'Unavailable');
    const stale = rows('grid', { architecture: { ...snapshot, stale: true, live: { upstreamsReady: 7, upstreamsTotal: 7, toolsExposed: 99 } } });
    assert.equal(stale['MCP registry'], 'Unavailable');
    assert.throws(() => assert.equal(result['Unraid resources'], 'CPU 0% / GPU 0% / storage 0%'));
  });
  await check('expired, failed, future and absent snapshots never retain a health verdict', () => {
    for (const value of [
      { ...snapshot, stale: true }, { ...snapshot, checkedAt: now - 60000 },
      { ...snapshot, checkedAt: now + 1000 }, { ...snapshot, checkedAt: null },
    ]) {
      const result = systemMapSummary(value, now);
      assert.equal(result.counts.unknown, 8);
      assert.equal(result.problems.length, 0);
    }
    assert.equal(systemMapSummary(null), null);
  });
  await check('Curator preserves valid zero, partial results and provider-specific errors', () => {
    const result = rows('curator', { media: {
      plex: { state: 'available', movies: 0, series: 6 },
      radarr: { state: 'degraded', inventory: { total: 4 }, queue: null },
      sonarr: { state: 'unconfigured' }, seerr: { state: 'unavailable' },
    }, home: { connected: true, badges: [{ id: 'sensor.sabnzbd_speed', values: [{ text: '0 MB/s' }] }] } });
    assert.equal(result.Plex, '0 movies / 6 series');
    assert.equal(result.Radarr, '4 movies / Unavailable (partial)');
    assert.equal(result.Sonarr, 'Not configured');
    assert.equal(result.Seerr, 'Unavailable');
    assert.equal(result.SABnzbd, '0 MB/s');
    assert.equal(rows('curator', {}).Plex, 'Unavailable');
    assert.equal(rows('curator', { home: { connected: false, badges: [{ id: 'sensor.sabnzbd_speed', values: [{ text: '999 MB/s' }] }] } }).SABnzbd, 'Unavailable');
  });
  await check('malformed nested source data stays unavailable instead of crashing every card', () => {
    assert.equal(rows('keeper', { boards: { boards: [null] }, tasks: { tasks: [null] } }).Briefings, 'Unavailable');
    assert.equal(rows('keeper', { tasks: { tasks: [null] } })['Recent task'], 'Unavailable');
    assert.equal(systemMapSummary({ system: { nodes: [null] } }), null);
    assert.equal(systemMapSummary({ system: { nodes: [] } }), null);
    assert.equal(rows('curator', { home: { connected: true, badges: {} } }).SABnzbd, 'Unavailable');
    assert.equal(rows('curator', { home: { connected: true,
      badges: [{ id: 'sensor.sabnzbd_speed', values: [null] }] } }).SABnzbd, 'Unavailable');
  });
  await check('board previews use canonical products, exclude retained legacy reports and keep trust domains separate', () => {
    const privateReport = canonicalReport('keeper', 'source-coverage');
    const workReport = canonicalReport('keeper', 'source-coverage', 'work');
    privateReport.metadata.executive.items = [{ id: 'todo', status: 'blocked' }, { id: 'done', status: 'done' }];
    const legacy = { ...privateReport, slug: 'openclaw-keeper-activity', title: 'Legacy activity' };
    const guide = canonicalReport('keeper', 'knowledge-browser');
    guide.metadata.profile_board = true;
    const result = agentBoardSummary('keeper', { boards: { boards: [legacy, guide, privateReport, workReport] } }, now);
    assert.equal(result.reports.length, 1);
    assert.equal(result.open, 1);
    assert.equal(result.missing, 0);
    assert.equal(result.products[0].title, 'Data, Models & Governance');
    assert.deepEqual(Array.from(result.products[0].reports, report => report.domain), ['Private']);
    assert(result.reports.every(report => report.board.slug !== legacy.slug));
  });
  await check('GRID previews project both retained reports into one Actions product without duplicating findings', () => {
    const first = canonicalReport('grid', 'actions');
    first.slug = 'openclaw-grid-presentation-infrastructure-pulse';
    first.metadata.executive.items = [{ id: 'risk', type: 'issue', title: 'Review capacity', status: 'open' }];
    const second = structuredClone(first);
    second.slug = 'openclaw-grid-presentation-graphs-insights';
    second.metadata.executive.items.push({ id: 'topology', type: 'issue', title: 'Review topology', status: 'blocked' });
    const result = agentBoardSummary('grid', { boards: { boards: [first, second] } }, now);
    assert.deepEqual(Array.from(result.products, product => product.title), ['Actions', 'AI Health', 'Security Posture', 'Risk Watch']);
    assert.equal(result.reports.length, 1);
    assert.equal(result.reports[0].board.slug, 'openclaw-grid-presentation-actions');
    assert.equal(result.open, 2);
    assert.equal(result.missing, 3, 'only the Actions product is published');
    assert.equal(result.reports[0].sources, 1);
  });
  await check('merged GRID widget follow-ups retain real source identities, checksums and bound action navigation', async () => {
    const first = canonicalReport('grid', 'actions');
    first.slug = 'openclaw-grid-presentation-infrastructure-pulse';
    first.metadata.executive.items = [{
      id: 'capacity', type: 'issue', title: 'Review capacity', status: 'open', action_id: 'inspect-capacity',
    }];
    first.metadata.action_items = [{ id: 'inspect-capacity', label: 'Inspect capacity' }];
    const second = structuredClone(first);
    second.slug = 'openclaw-grid-presentation-graphs-insights';
    second.checksum = 'fixture-topology-checksum';
    second.metadata.executive.items = [{ id: 'topology', type: 'issue', title: 'Review topology', status: 'open' }];
    const registered = new Map();
    const widgets = createAgentWidgets({
      register(element, id) { registered.set(id, element); }, visible: () => true, leave() {},
      fetchImpl: async () => ({ ok: true, json: async () => ({ boards: [first, second] }) }),
    });
    const descendants = element => [element, ...element.children.flatMap(descendants)];
    try {
      widgets.add(CATALOG.find(item => item.agentKey === 'grid'));
      widgets.start();
      await new Promise(resolve => setImmediate(resolve));
      const all = descendants(registered.get('agent-grid'));
      const links = all.filter(element => element.href?.startsWith('/frost?boardFollowup='));
      assert.equal(links.length, 2);
      assert(links.some(link => link.href === `/frost?boardFollowup=${first.slug}&boardItem=capacity`));
      assert(links.some(link => link.href === `/frost?boardFollowup=${second.slug}&boardItem=topology`));
      const prompts = all.filter(element => element.tagName === 'textarea');
      assert(prompts.some(prompt => prompt.value.includes(first.slug) && prompt.value.includes(first.checksum)));
      assert(prompts.some(prompt => prompt.value.includes(second.slug) && prompt.value.includes(second.checksum)));
      assert.equal(all.filter(element => element.textContent === 'Inspect capacity').length, 1);
    } finally {
      widgets.stop();
    }
  });
  await check('source fetch freshness cannot freshen stale assessments or turn absent coverage into zero gaps', () => {
    const board = canonicalReport('pulse', 'wellbeing-trends');
    board.metadata.executive.stale_after = new Date(now - 1).toISOString();
    let result = agentBoardSummary('pulse', { boards: { checkedAt: new Date(now).toISOString(), boards: [board] } }, now);
    assert.equal(result.reports[0].state, 'stale');
    assert.equal(result.reports[0].available, 0);
    assert.equal(result.gaps, 1);
    board.metadata.executive.source_sections = [null];
    result = agentBoardSummary('pulse', { boards: { boards: [board] } }, now);
    assert.equal(result.reports[0].state, 'unverified');
    assert.equal(result.gaps, null);
    assert.equal(agentBoardSummary('pulse', {}).available, false);
    assert.equal(agentBoardSummary('pulse', { boards: { boards: [] } }).open, null);
  });
  await check('reported widget KPIs retain measured zero and reject future or unmeasured values', () => {
    const board = canonicalReport('pulse', 'wellbeing-trends');
    board.metadata.executive.kpis = [
      { label: 'Measured zero', value: 0, unit: 'C', measured_at: new Date(now - 1000).toISOString() },
      { label: 'Future claim', value: 100, measured_at: new Date(now + 1000).toISOString() },
      { label: 'Missing time', value: 3 },
      { label: 'Invalid reading', value: NaN, measured_at: new Date(now - 1000).toISOString() },
    ];
    const result = agentBoardSummary('pulse', { boards: { boards: [board] } }, now);
    assert.equal(result.reports[0].kpis.length, 1);
    assert.equal(result.reports[0].kpis[0].value, 0);
  });
  await check('attention items expose reviewed follow-ups, safe sources and bound actions without sending or crossing Work/Private', async () => {
    const privateBoard = canonicalReport('envoy', 'draft-queue');
    const workBoard = canonicalReport('envoy', 'draft-queue', 'work');
    privateBoard.metadata.executive.items = [
      { id: 'done', title: 'Already resolved', status: 'done' },
      { id: 'inspect', title: 'Inspect missing provider', status: 'blocked', priority: 'high',
        url: 'https://example.test/evidence', action_id: 'inspect-provider' },
      { id: 'unsafe', title: 'Review missing observation', status: 'open', url: 'javascript:alert(1)' },
      { id: 'later', title: 'Less urgent item', priority: 'low', status: 'open' },
    ];
    privateBoard.metadata.action_items = [{ id: 'inspect-provider', label: 'Inspect provider' }];
    workBoard.metadata.executive.items = [{ id: 'work', title: 'Check Work source in Scout', status: 'open' }];
    const registered = new Map(), requests = [], copied = [], selected = [];
    const oldQuery = document.querySelector, oldClipboard = context.navigator.clipboard;
    const oldBridge = context.window.openFrostAgentBoard;
    const oldFocus = Element.prototype.focus;
    Element.prototype.focus = function () { oldFocus.call(this); document.activeElement = this; };
    const descendants = element => [element, ...element.children.flatMap(descendants)];
    document.querySelector = () => ({ closest: () => ({ id: 'council', scrollIntoView() {} }) });
    context.window.openFrostAgentBoard = async (...args) => { selected.push(args); return { ok: true }; };
    context.navigator.clipboard = { writeText: async value => { copied.push(value); } };
    const widgets = createAgentWidgets({
      register(element, id) { registered.set(id, element); }, visible: () => true, leave() {},
      fetchImpl: async (url, options) => {
        requests.push({ url, method: options.method || 'GET' });
        return { ok: true, json: async () => ({ boards: [privateBoard, workBoard] }) };
      },
    });
    try {
      widgets.add(CATALOG.find(item => item.agentKey === 'envoy'));
      widgets.start();
      await new Promise(resolve => setImmediate(resolve));
      const panel = registered.get('agent-envoy');
      let all = descendants(panel);
      let followups = all.filter(element => element.className === 'frost-cc-agent-followup');
      assert.equal(followups.length, 2, 'only private findings remain active');
      assert.doesNotMatch(panel.text, /Check Work source in Scout/);
      assert.doesNotMatch(followups.map(element => element.text).join(' '), /Already resolved|Less urgent item/);
      assert.equal(all.filter(element => element.href === 'https://example.test/evidence').length, 1);
      assert.equal(all.filter(element => element.href?.startsWith('javascript:')).length, 0);
      const privateLinks = all.filter(element => element.href?.startsWith('/frost?boardFollowup='));
      assert.equal(privateLinks.length, 2);
      assert(privateLinks.every(element => element.href.includes(encodeURIComponent(privateBoard.slug))));
      const work = followups.find(element => element.text.includes('Inspect missing provider'));
      const workNodes = descendants(work);
      assert.equal(workNodes.filter(element => element.href?.startsWith('/frost')).length, 1);
      const copy = workNodes.find(element => element.textContent === 'Copy follow-up prompt');
      const prompt = workNodes.find(element => element.tagName === 'textarea');
      assert.equal(prompt.readOnly, true);
      assert.match(prompt.value, /fixture-checksum/);
      assert.match(prompt.value, /Do not mark resolved or perform consequential actions/);
      assert.equal(copied.length, 0);
      await copy.events.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(copied[0], prompt.value);
      assert.match(work.text, /Prompt copied; not sent/);
      context.navigator.clipboard.writeText = async () => { throw new Error('Rejected fixture clipboard'); };
      await copy.events.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.match(work.text, /Copy failed/);
      assert.doesNotMatch(work.text, /Prompt copied; not sent/);
      await all.find(element => element.textContent === 'Inspect provider').events.click();
      assert.deepEqual(selected[0], ['envoy', privateBoard.slug, 'executive']);
      assert(requests.every(request => request.url === '/api/frost/boards' && request.method === 'GET'));
      work.open = true;
      document.activeElement = prompt;
      await widgets.refreshWidget('agent-envoy');
      all = descendants(panel);
      followups = all.filter(element => element.className === 'frost-cc-agent-followup');
      const refreshed = followups.find(element => element.text.includes('Inspect missing provider'));
      assert.equal(refreshed.open, true);
      assert.equal(descendants(refreshed).find(element => element.tagName === 'textarea').focused, true);
      widgets.stop();
      assert.equal(descendants(panel).filter(element => element.tagName === 'textarea').length, 0,
        'retiring account state clears reviewed prompts too');
    } finally {
      widgets.stop();
      document.querySelector = oldQuery;
      delete document.activeElement;
      context.navigator.clipboard = oldClipboard;
      context.window.openFrostAgentBoard = oldBridge;
      Element.prototype.focus = oldFocus;
    }
  });
  await check('retired Communication boards are not NEXUS catalogue products while HEARTH keeps Home', async () => {
    const communication = { ...canonicalReport('nexus', 'daily-brief'), slug: 'openclaw-nexus-presentation-communication' };
    const retired = { ...communication, agent_key: 'hearth', slug: 'openclaw-hearth-presentation-communication' };
    const data = { boards: { boards: [communication, retired] } };
    assert.equal(rows('nexus', data).Briefings, 1);
    assert.equal(rows('hearth', data).Briefings, 1);
    assert.equal(agentBoardSummary('nexus', data).products.some(product => product.id === 'communication'), false);
    assert.deepEqual(Array.from(agentBoardSummary('hearth', data).products, product => product.id),
      ['wealth-risk', 'ai-spend', 'wellbeing-trends']);
    assert.match(CATALOG.find(item => item.agentKey === 'nexus').description, /family Mail, Calendar, OneDrive and To Do/);
    assert.doesNotMatch(CATALOG.find(item => item.agentKey === 'hearth').description, /channel readiness/);
    let opened;
    const result = await openAgentDestination('command', 'hearth', {
      boardSlug: retired.slug,
      doc: { querySelector: () => ({ closest: () => ({ id: 'boards' }) }) },
      win: { async openFrostAgentBoard(role, slug) { opened = [role, slug]; return { ok: true }; } },
      leave() {},
    });
    assert.equal(result.ok, true);
    assert.deepEqual(opened, ['hearth', retired.slug]);
  });
  await check('persisted ungrouped boards do not poison grouped briefings, actions or source refresh', async () => {
    const grouped = canonicalReport('nexus', 'daily-brief');
    grouped.title = 'Measured fixture briefing';
    grouped.metadata.action_items = [{ id: 'fixture-detail', label: 'Inspect fixture detail' }];
    const ungrouped = { slug: 'fixture-ungrouped', agent_key: null, title: 'Preserved ungrouped history',
      metadata: { action_items: [{ id: 'unattributed', label: 'Unattributed fixture action' }] } };
    let boards = [grouped, ungrouped];
    assert.equal(rows('nexus', { boards: { boards } }).Briefings, 1);
    assert.equal(rows('nexus', { boards: { boards } })['Latest report'], grouped.title);
    assert.equal(rows('nexus', { boards: { boards } })['Available actions'], 1);
    assert.equal(rows('nexus', { boards: { boards: [ungrouped] } }).Briefings, 0);
    const registered = new Map();
    const widgets = createAgentWidgets({
      register(element, id) { registered.set(id, element); },
      visible: () => true, leave() {},
      async fetchImpl(url) {
        return { ok: true, json: async () => url.includes('boards') ? { boards }
          : url.includes('/tasks') ? { tasks: [] }
            : url.includes('/agents') ? { agents: [] } : { openclaw: { reachable: false } } };
      },
    });
    try {
      widgets.add(CATALOG.find(item => item.agentKey === 'nexus'));
      widgets.start();
      await new Promise(resolve => setImmediate(resolve));
      const panel = registered.get('agent-nexus');
      assert.match(panel.text, /Measured fixture briefing/);
      assert.match(panel.text, /Inspect fixture detail/);
      assert.doesNotMatch(panel.text, /Preserved ungrouped history/);
      assert.doesNotMatch(panel.text, /Unattributed fixture action/);
      const descendants = element => [element, ...element.children.flatMap(descendants)];
      assert.equal(descendants(panel).filter(element => element.className === 'frost-cc-agent-report-heading')
        .some(heading => /\b(?:Private|Work)\b/.test(heading.text)), false);
      assert.equal((await widgets.refreshWidget('agent-nexus')).status, 'rendered');
      for (const invalid of [null, {}, { agent_key: '' }, { agent_key: 0 }, { agent_key: [] }]) {
        boards = [grouped, invalid];
        assert.equal(rows('nexus', { boards: { boards } }).Briefings, 'Unavailable');
        await assert.rejects(widgets.refreshWidget('agent-nexus'), /boards unavailable/);
        assert.doesNotMatch(panel.text, /Measured fixture briefing/);
      }
      assert.equal(ungrouped.agent_key, null, 'Rendering must not repair or reassign stored grouping');
    } finally { widgets.stop(); }
  });
  await check('canonical widgets aggregate work and private history under one identity', () => {
    const data = { boards: { boards: [
      { agent_key: 'keeper', title: 'Work', updated_at: '2026-09-29T10:00:00Z' },
      { agent_key: 'keeper-life', title: 'Private', updated_at: '2026-09-29T11:00:00Z' },
    ] }, tasks: { tasks: [{ agent_id: 'keeper-life', status: 'running' }] } };
    assert.equal(rows('keeper', data)['Briefings'], 2);
    assert.equal(rows('keeper', data)['Latest report'], 'Private');
    assert.equal(rows('keeper', data)['Recent task'], 'running');
    assert.equal(rows('keeper', {})['Briefings'], 'Unavailable');
    assert.equal(rows('keeper', { boards: { boards: [] } })['Briefings'], 0);
    assert.match(rows('keeper', { boards: { boards: [] } })['Board publication'], /Under construction/);
    assert.match(rows('keeper', {})['Board publication'], /Unavailable/);
  });
  await check('all council widgets distinguish per-domain publication from source coverage and permissions', () => {
    for (const key of CATALOG.filter(item => item.agentKey).map(item => item.agentKey)) {
      const empty = rows(key, { boards: { boards: [], tabs: [{ key, runtimes: ['scout', 'openclaw'] }] } });
      assert.equal(empty['Work boards'], undefined);
      assert.match(empty['Private boards'], /Under construction/);
      const result = rows(key, { boards: { tabs: [{ key, runtimes: ['scout', 'openclaw'] }],
        boards: [
          { agent_key: key, metadata: { producer: 'scout', executive: {
            as_of: new Date(now - 1000).toISOString(), stale_after: new Date(now + 60000).toISOString(),
          } } },
          { agent_key: key, metadata: { producer: 'openclaw', executive: {
            as_of: new Date(now - 2000).toISOString(), stale_after: new Date(now - 1000).toISOString(),
          } } },
        ] } });
      assert.equal(result['Work boards'], undefined);
      assert.equal(result['Private boards'], '1 published / 0 current');
      const profileBoard = { agent_key: key, title: 'Role description, not a report',
        updated_at: new Date(now).toISOString(),
        metadata: { profile_board: true, producer: 'openclaw' } };
      const profileOnly = rows(key, { boards: {
        tabs: [{ key, runtimes: ['openclaw'] }], boards: [profileBoard],
      } });
      assert.match(profileOnly['Private boards'], /Under construction/);
      assert.match(profileOnly['Private sources'], /Under construction/);
      assert.match(profileOnly['Latest report'], /Under construction/);
      assert.equal(profileOnly.Briefings, 0);
      assert.equal(profileOnly['Role guides'], '1 reference only');
      const mixed = rows(key, { boards: { boards: [profileBoard,
        { agent_key: key, title: 'Measured older report',
          updated_at: new Date(now - 1000).toISOString(), metadata: { producer: 'openclaw' } },
      ] } });
      assert.equal(mixed.Briefings, 1);
      assert.equal(mixed['Latest report'], 'Measured older report');
      assert.equal(mixed['Board publication'], '1 published; runtime coverage unverified');
    }
    assert.equal(metricPresentation('Private boards', 'Under construction: no accepted report').state, 'unavailable');
    assert.equal(metricPresentation('Work boards', 'Unavailable: board read failed or has not completed').state, 'unavailable');
    assert.match(metricPresentation('Available actions', 0).detail, /not runtime readiness or permission/);
    const coverage = rows('curator', { boards: {
      tabs: [{ key: 'curator', runtimes: ['openclaw'] }],
      boards: [{ agent_key: 'curator', metadata: { producer: 'openclaw', executive: {
        stale_after: new Date(now + 60000).toISOString(),
        source_sections: [{ state: 'available' }, { state: 'error' }, { state: 'disabled' }, { state: 'stale' }],
      } } }, { agent_key: 'curator', metadata: { producer: 'openclaw' } }],
    } });
    assert.equal(coverage['Private sources'], '1/4 sources current; 1 error / 1 disabled / 1 stale / 1 unverified reports');
    assert.equal(metricPresentation('Private sources', coverage['Private sources']).state, 'partial');
    assert.equal(metricPresentation('Work sources', 'Unverified: publisher source coverage not supplied').state, 'partial');
    const statusOnlyWork = rows('aureus', {
      agents: { agents: [{ id: 'aureus', execution: { runtimes: ['openclaw'], operations: [], handoffs: [] } }] },
      boards: { tabs: [{ key: 'aureus', runtimes: ['scout', 'openclaw'] }], boards: [] },
    });
    assert.equal(statusOnlyWork['Work boards'], undefined);
    assert.equal(statusOnlyWork.Runtime, 'Frost / OpenClaw');
  });
  await check('widgets expose bounded operations, approval gates, handoffs and board actions', () => {
    const result = rows('keeper', {
      agents: { agents: [{
        id: 'keeper',
        execution: {
          runtimes: ['scout', 'openclaw'],
          operations: [
            { id: 'memory.search', approval: 'observe' },
            { id: 'memory.propose', approval: 'prepare' },
            { id: 'memory.commit', approval: 'execute' },
          ],
          handoffs: [{ agent: 'sentinel' }],
        },
      }] },
      boards: { boards: [{
        agent_key: 'keeper',
        metadata: { action_items: [{ id: 'audit' }] },
      }] },
    });
    assert.equal(result.Runtime, 'Frost / OpenClaw');
    assert.equal(result.Operations, '3 bounded');
    assert.equal(result['Approval gate'], '1 read / 1 prepare / 1 execute');
    assert.equal(result.Handoffs, '1 defined');
    assert.equal(result['Available actions'], 1);
  });
  await check('Aureus renders measured MSFT price and market ranges', () => {
    const result = rows('aureus', { market: { quotes: [{
      symbol: 'MSFT', currency: 'USD', price: 420, changePercent: 5,
      dayLow: 395, dayHigh: 425, fiftyTwoWeekLow: 300, fiftyTwoWeekHigh: 450,
      asOf: '2026-10-05T12:00:00.000Z', stale: false,
    }] } });
    assert.equal(result['MSFT price'], '$420.00');
    assert.equal(result['Day change'], '+5.00%');
    assert.equal(result['Day range'], '$395.00 - $425.00');
    assert.equal(result['52-week range'], '$300.00 - $450.00');
    assert.match(result['Quote time'], /12:00:00/);
    assert.equal(rows('aureus', {})['MSFT price'], 'Unavailable');
    assert.equal(rows('aureus', { market: { quotes: [{
      symbol: 'MSFT', currency: 'USD', price: 390, changePercent: -2.5,
    }] } })['Day change'], '-2.50%');
    assert.equal(metricPresentation('Day change', '-1.25%').tone, 'critical');
  });
  await check('navigation uses the actual section anchor, validates bridge results and reports fallback', async () => {
    let scrolled = 0, left = 0, focused = null;
    let notice;
    const section = { id: 'real-architecture', scrollIntoView() { scrolled++; },
      querySelector: () => notice, prepend(value) { notice = value; } };
    const doc = { createElement: document.createElement, querySelector: () => ({ closest: () => section }) };
    const win = { location: {}, async openArchitectureComponent(id) { focused = id; return { ok: id === 'offline', error: 'Unknown' }; } };
    const options = { doc, win, leave() { left++; } };
    assert.equal((await openAgentDestination('architecture', 'offline', options)).ok, true);
    assert.equal(focused, 'offline');
    assert.equal(scrolled, 1);
    assert.equal((await openAgentDestination('architecture', 'invalid', options)).ok, false);
    assert.equal(left, 1);
    delete win.openArchitectureComponent;
    const fallback = await openAgentDestination('architecture', 'offline', options);
    assert.equal(fallback.ok, false);
    assert.match(fallback.error, /focus is unavailable/);
    assert.equal(win.location.hash, 'real-architecture');
    assert.equal(notice.textContent, fallback.error);
    assert.equal(notice.focused, true);
    assert.equal((await openAgentDestination('architecture', null, { ...options, doc: { querySelector: () => null } })).ok, false);
  });
  await check('GRID opens the requested Architecture Actions subview and fails explicitly without its bridge', async () => {
    let left = 0, selected;
    const options = { doc: { querySelector: () => ({ closest: () => ({ id: 'actual-architecture' }) }) },
      win: { async openArchitectureActions(view) { selected = view; return { ok: true }; } },
      leave() { left++; }, boardView: 'history' };
    assert.equal((await openAgentDestination('command', 'grid', options)).ok, true);
    assert.equal(selected, 'history');
    assert.equal(left, 1);
    options.win.openArchitectureActions = async () => ({ ok: false, error: 'Actions unavailable' });
    assert.equal((await openAgentDestination('command', 'grid', options)).error, 'Actions unavailable');
    assert.equal(left, 1);
    delete options.win.openArchitectureActions;
    assert.match((await openAgentDestination('command', 'grid', options)).error, /navigation is unavailable/);
    assert.equal(left, 1);
  });
  await check('Forge opens its real section and requested subview without falling back to Boards', async () => {
    let left = 0, selected, assigned;
    const options = { doc: { querySelector: () => ({ closest: () => ({ id: 'real-forge' }) }) },
      win: { async openForgeSection(view) { selected = view; return { ok: true }; } },
      leave() { left++; }, boardView: 'history' };
    assert.equal((await openAgentDestination('command', 'forge', options)).ok, true);
    assert.equal(selected, 'history');
    assert.equal(left, 1);
    options.win.openForgeSection = async () => ({ ok: false, error: 'Forge is hidden' });
    assert.equal((await openAgentDestination('command', 'forge', options)).error, 'Forge is hidden');
    assert.equal(left, 1);
    delete options.win.openForgeSection;
    assert.match((await openAgentDestination('command', 'forge', options)).error, /navigation is unavailable/);
    const standalone = { doc: { body: { dataset: { frostStandalone: 'true' } }, querySelector: () => null },
      win: { location: { assign(value) { assigned = value; } } },
      async fetchImpl() { return { ok: true, json: async () => ({
        sections: [{ id: 'stored-forge-page', template: 'forge', visible: true, authOnly: true }],
      }) }; }, boardView: 'markdown' };
    assert.equal((await openAgentDestination('command', 'forge', standalone)).ok, true);
    assert.equal(assigned, '/?forgeView=markdown#stored-forge-page');
    standalone.fetchImpl = async () => ({ ok: true, json: async () => ({ sections: [] }) });
    assert.equal((await openAgentDestination('command', 'forge', standalone)).ok, false);
  });
  await check('Grid visualization and Architecture section labels retain stable IDs and APIs', async () => {
    const agentSource = read('public/js/frost/agentWidgets.js');
    const renderer = read('public/apps/architecture/architecture.js');
    const universe = read('public/apps/architecture/universe.js');
    const admin = read('public/js/admin.js');
    assert.match(agentSource, /Grid opened; component focus is unavailable\./);
    assert.doesNotMatch(agentSource, /link\.textContent = `Open /);
    assert.match(renderer, /aria-label="Grid views"/);
    assert.match(renderer, /Grid content could not be loaded/);
    assert.match(universe, /<h3>Grid universe<\/h3>/);
    assert.match(universe, /aria-label="Grid star map\./);
    assert.match(admin, /title: '<p>Architecture<\/p>'/);
    assert.match(admin, /const pageTemplateNames = \{ architecture: 'Architecture', kometa: 'Media', heart: 'Home'(?:,|\s*\})/);
    assert.match(admin, /page\.label = pageDisplayLabel\(page\.label, page\.template\)/);
    assert.match(admin, /custom-block-header h3'\)\.textContent/);
    assert.match(admin, /pageTemplateName\(template\)/);
    assert.match(renderer, /const STATUS_URL = '\/api\/architecture\/status'/);
  });
  await check('standalone widget links resolve stored section IDs and retain exact action/component destinations', async () => {
    let assigned, left = 0;
    const doc = { body: { dataset: { frostStandalone: 'true' } }, querySelector: () => null };
    const sections = [
      { id: 'page-board-123', template: 'command', visible: true },
      { id: 'page-stack-456', template: 'architecture', visible: true },
      { id: 'page-media-789', template: 'kometa', visible: true },
    ];
    const options = { doc, win: { location: { assign(value) { assigned = value; } } },
      leave() { left++; },
      async fetchImpl(url, init) {
        assert.equal(url, '/api/content');
        assert.equal(init.credentials, 'same-origin');
        assert.equal(init.cache, 'no-store');
        return { ok: true, json: async () => ({ sections }) };
      } };
    assert.equal((await openAgentDestination('command', 'keeper', options)).ok, true);
    assert.equal(assigned, '/?frostTab=keeper#page-board-123');
    await openAgentDestination('command', 'keeper', { ...options, boardSlug: 'openclaw-keeper-memory' });
    assert.equal(assigned, '/?frostTab=keeper&frostBoard=openclaw-keeper-memory&frostView=actions#page-board-123');
    await openAgentDestination('architecture', 'unraid', options);
    assert.equal(assigned, '/?architectureComponent=unraid#page-stack-456');
    await openAgentDestination('command', 'grid', { ...options, boardView: 'history' });
    assert.equal(assigned, '/?architectureTab=actions&architectureView=history#page-stack-456');
    assert.equal(left, 0, 'cross-document navigation must not also trigger standalone close navigation');
    for (const response of [
      { ok: false, status: 401 },
      { ok: true, json: async () => ({ sections: [] }) },
      { ok: true, json: async () => ({ sections: [{ ...sections[0], visible: false }] }) },
      { ok: true, json: async () => ({ sections: [sections[0], sections[0]] }) },
      { ok: true, json: async () => ({ sections: null }) },
    ]) {
      assigned = null;
      const result = await openAgentDestination('command', 'keeper', { ...options, fetchImpl: async () => response });
      assert.equal(result.ok, false);
      assert.ok(result.error);
      assert.equal(assigned, null);
    }
  });
  await check('Home is a private self-rendering Site Content template with normal section ordering', () => {
    const admin = read('public/js/admin.js');
    const app = read('public/js/app.js');
    assert.match(read('public/admin/index.html'), /data-template="heart"/);
    for (const source of [admin, app]) {
      assert.match(source, /SELF_RENDERING_TEMPLATES = new Set\(\[[^\]]*'heart'/);
      assert.doesNotMatch(source, /if \([^)]*template === 'heart'\) return 'Home'/,
        'The Home template must not override its saved section label');
    }
    assert.match(admin, /AUTH_LOCKED_TEMPLATES = new Set\(\[[^\]]*'heart'/);
    assert.match(read('public/index.html'), /type="module" src="\/js\/heart\.js\?v=\d+"/);
  });
  await check('report previews preserve executive navigation while Media opens its existing section', async () => {
    let selected, assigned;
    const section = { id: 'boards', scrollIntoView() {} };
    const doc = { querySelector: () => ({ closest: () => section }) };
    const board = canonicalReport('pulse', 'wellbeing-trends');
    const win = { location: {}, openFrostAgentBoard: async (...args) => { selected = args; return { ok: true }; } };
    assert.equal((await openAgentDestination('command', 'pulse',
      { doc, win, boardSlug: board.slug, boardView: 'executive' })).ok, true);
    assert.deepEqual(selected, ['pulse', board.slug, 'executive']);
    assert.equal((await openAgentDestination('kometa', null, {
      doc: { body: { dataset: { frostStandalone: 'true' } }, querySelector: () => null },
      win: { location: { assign(url) { assigned = url; } } },
      fetchImpl: async () => ({ ok: true, json: async () => ({ sections: [{ id: 'media-only', template: 'kometa', visible: true }] }) }),
    })).ok, true);
    assert.equal(assigned, '/#media-only');
  });
  await check('Household Pulse destinations open the visible Home section, not Boards', async () => {
    const slug = 'openclaw-hearth-presentation-household-pulse';
    const section = { id: 'my-household', style: {}, scrollIntoView() { this.scrolled = true; } };
    const host = { closest: () => section };
    const doc = { querySelectorAll: () => [host] };
    let left = 0;
    const win = { location: {}, openFrostAgentBoard() { assert.fail('Household Pulse must not open Boards'); } };
    const options = { doc, win, boardSlug: slug, leave() { left++; } };
    assert.equal((await openAgentDestination('command', 'hearth', options)).ok, true);
    assert.equal(win.location.hash, 'my-household');
    assert.equal(section.scrolled, true);
    assert.equal(left, 1);
    for (const hidden of [true, false]) {
      section.hidden = hidden;
      section.style.display = hidden ? '' : 'none';
      assert.equal((await openAgentDestination('command', 'hearth', options)).ok, false);
    }
    let assigned;
    const standalone = { body: { dataset: { frostStandalone: 'true' } }, querySelectorAll: () => [] };
    const remoteOptions = { ...options, doc: standalone,
      win: { location: { assign(url) { assigned = url; } } },
      fetchImpl: async () => ({ ok: true, json: async () => ({ sections: [
        { id: 'my-household', template: 'heart', visible: true },
      ] }) }) };
    assert.equal((await openAgentDestination('command', 'hearth', remoteOptions)).ok, true);
    assert.equal(assigned, '/#my-household');
    assigned = null;
    remoteOptions.fetchImpl = async () => ({ ok: true, json: async () => ({ sections: [
      { id: 'my-household', template: 'heart', visible: false },
    ] }) });
    assert.equal((await openAgentDestination('command', 'hearth', remoteOptions)).ok, false);
    assert.equal(assigned, null);
  });
  await check('cross-page Grid focus applies once and exposes a failed component instead of claiming success', async () => {
    const source = read('public/apps/architecture/architecture.js');
    const start = source.indexOf('    if (!state.deepLinkApplied) {');
    const end = source.indexOf('    if (pollTimer) pollTimer();', start);
    assert(start >= 0 && end > start, 'The shipped deep-link block must end before snapshot polling');
    const block = source.slice(start, end);
    const state = { deepLinkApplied: false };
    let calls = 0, message = {};
    const sandbox = { state, current: state, URLSearchParams,
      list: [{ querySelector: () => message }],
      window: { location: { search: '?architectureComponent=unraid' },
        async openArchitectureComponent(id) { calls++; assert.equal(id, 'unraid'); return { ok: true }; } } };
    const run = vm.runInNewContext('(async function() {' + block + '})', sandbox);
    await run();
    await run();
    assert.equal(calls, 1);
    state.deepLinkApplied = false;
    sandbox.window.openArchitectureComponent = async () => ({ ok: false, error: 'Component unavailable' });
    await run();
    assert.equal(message.textContent, 'Component unavailable');
  });
  await check('cross-page agent navigation scrolls its real section after rendering, not an absent static anchor', async () => {
    const source = read('public/js/app.js');
    const loader = source.slice(source.indexOf('  async function loadFrostCommand('),
      source.indexOf('  window.openFrostAgentBoard ='));
    const events = [];
    const section = { id: 'page-board-123', scrollIntoView() { events.push('scroll'); } };
    const host = { closest: () => section };
    const state = { loaded: false, employeeViews: {} };
    const sandbox = { window: { SNFXBoardProducts: products,
      SNFXCommunication: require('../public/js/communication/config'),
      location: { search: '?frostTab=keeper', hash: '#page-board-123' } },
      document: { querySelectorAll: selector => selector === '.custom-body--command' ? [host] : [] }, URLSearchParams, encodeURIComponent, console,
      frostState: state, frostRenderCockpit() { events.push('render'); },
      frostScheduleActionRefresh() {}, frostScheduleBoardRefresh() {}, frostPaintArchitectureActions() {},
      fetch: async url => ({ ok: true, json: async () => url.endsWith('/boards')
        ? { boards: [canonicalReport('nexus', 'communication')], tabs: [{ key: 'keeper' }, { key: 'nexus' }] } : { actions: [] } }) };
    vm.runInNewContext(loader, sandbox);
    await sandbox.window.loadFrostCommand(false);
    assert.deepEqual(events, ['render', 'scroll']);
    assert.equal(state.activeTab, 'keeper');
    events.length = 0;
    state.loaded = false;
    sandbox.window.location.hash = '#unrelated-section';
    await sandbox.window.loadFrostCommand(false);
    assert.deepEqual(events, ['render']);
    state.loaded = false;
    sandbox.window.location.search = '?frostBoard=openclaw-hearth-presentation-communication';
    await sandbox.window.loadFrostCommand(false);
    assert.notEqual(state.activeBoard, 'openclaw-nexus-presentation-communication');
  });
  await check('ENVOY navigation reaches the same Social queue from embedded and standalone Frost', async () => {
    let url = '', selected;
    const slug = 'openclaw-envoy-presentation-draft-queue';
    const standalone = await openAgentDestination('command', 'envoy', {
      doc: { body: { dataset: { frostStandalone: 'true' } } },
      win: { location: { assign(value) { url = value; } } }, boardSlug: slug, boardView: 'history',
    });
    await check('relocated board widgets open their actual destination without a Boards section', async () => {
      for (const [id, destination] of Object.entries(products.destinations)) {
        let selected, url;
        const embedded = await openAgentDestination('command', destination.role, {
          doc: { body: { dataset: {} } }, boardSlug: destination.slug, boardView: 'history',
          win: { async openFrostAgentBoard(...args) { selected = args; return { ok: true }; } },
        });
        assert.equal(embedded.ok, true);
        assert.deepEqual(selected, [destination.role, destination.slug, 'history']);
        const section = destination.surface === 'social' ? { id: 'social' }
          : { id: 'custom-' + destination.surface, template: destination.surface };
        const options = {
          doc: { body: { dataset: { frostStandalone: 'true' } } },
          boardSlug: destination.slug, boardView: 'history',
          win: { location: { assign(value) { url = value; } } },
          fetchImpl: async () => ({ ok: true, json: async () => ({ authenticated: true, sections: [section] }) }),
        };
        assert.equal((await openAgentDestination('command', destination.role, options)).ok, true);
        const result = new URL(url, 'https://fixture.invalid');
        const parameter = destination.surface === 'heart' ? 'heartView'
          : destination.surface === 'architecture' ? 'architectureTab' : 'socialView';
        assert.equal(result.searchParams.get(parameter), id);
        assert.equal(result.hash, '#' + section.id);
        const denied = await openAgentDestination('command', destination.role, { ...options,
          fetchImpl: async () => ({ ok: true, json: async () => ({ authenticated: false, sections: [section] }) }) });
        assert.equal(denied.ok, false);
      }
    });
    assert.equal(standalone.ok, true);
    assert.equal(url, '/?socialView=draft-queue&socialDraftView=history#social');
    const embedded = await openAgentDestination('command', 'envoy', {
      doc: { body: { dataset: {} } }, boardSlug: slug, boardView: 'markdown',
      win: { async openFrostAgentBoard(...args) { selected = args; return { ok: true }; } },
    });
    assert.equal(embedded.ok, true);
    assert.deepEqual(selected, ['envoy', slug, 'markdown']);
  });
  await check('Social renders only the canonical private queue and loads its history through the shared board view', () => {
    const source = read('public/js/app.js');
    const panelFn = source.slice(source.indexOf('  function frostRenderPanel('), source.indexOf('  // Client-side filtering'));
    const selectFn = source.slice(source.indexOf('  function frostSetTab('), source.indexOf('  function frostActivateReportTab('));
    const board = canonicalReport('envoy', 'draft-queue');
    const work = canonicalReport('envoy', 'draft-queue', 'work');
    const panel = { innerHTML: '', style: { setProperty() {} }, querySelector() { return null; } };
    const root = { querySelectorAll: () => [], querySelector: () => panel };
    const state = { data: { boards: [board], tabs: [] }, employeeViews: {} };
    const historyReads = [];
    const sandbox = { frostState: state, document: { querySelector: () => root }, URL,
      window: { SNFXExecutiveBoards: require('../public/js/executive-boards'),
        SNFXCommunication: require('../public/js/communication/config') },
      frostPaintArchitectureActions() {}, frostResolveTab: key => key, frostBoardCard: (value, view) => value.slug + ':' + view,
      frostWireFilter() {}, frostRestorePanelState() {}, frostLoadPublicationHistory(value) { historyReads.push(value); } };
    vm.runInNewContext(panelFn + selectFn, sandbox);
    for (const view of ['executive', 'markdown', 'history']) {
      sandbox.frostSetTab('envoy', board.slug, view, { surface: 'social', updateUrl: false });
      assert.equal(panel.innerHTML, board.slug + ':' + view);
    }
    assert.equal(historyReads[0], board);
    state.data.boards = [work];
    sandbox.frostSetTab('envoy', board.slug, 'history', { surface: 'social', updateUrl: false });
    assert.match(panel.innerHTML, /No private draft queue/);
    assert.equal(historyReads[1], undefined, 'work content cannot be used as private queue history');
  });
  await check('command host selection scopes sentinel to Security and other roles to Boards in either DOM order', () => {
    const source = read('public/js/app.js');
    const selectFn = source.slice(source.indexOf('  function frostSetTab('), source.indexOf('  function frostActivateReportTab('));
    const panelFor = () => ({ innerHTML: '', style: { setProperty() {} }, querySelector() { return null; } });
    const buildRoot = panel => ({ dataset: {}, querySelectorAll: () => [], querySelector: () => panel });
    const run = order => {
      const securityPanel = panelFor();
      const boardsPanel = panelFor();
      const securityRoot = buildRoot(securityPanel); securityRoot.dataset.fccHostScope = 'security';
      const boardsRoot = buildRoot(boardsPanel); boardsRoot.dataset.fccHostScope = 'boards';
      const roots = order === 'security-first' ? [securityRoot, boardsRoot] : [boardsRoot, securityRoot];
      const sandbox = {
        frostState: {
          data: { boards: [], tabs: [{ key: 'overview' }, { key: 'sentinel' }, { key: 'keeper' }] },
          employeeViews: {}, activeSurface: 'command',
        },
        document: { querySelectorAll: selector => selector === '.custom-body--command .fcc-cockpit' ? roots : [] },
        URL,
        window: { SNFXExecutiveBoards: { visibleBoards: value => value }, history: { replaceState() {} } },
        frostPaintArchitectureActions() {},
        frostResolveTab: key => key,
        frostRenderPanel: key => `panel:${key}`,
        frostWireFilter() {},
        frostRestorePanelState() {},
      };
      vm.runInNewContext(selectFn, sandbox);
      sandbox.frostSetTab('sentinel', null, 'executive', { surface: 'command', updateUrl: false });
      assert.equal(securityPanel.innerHTML, 'panel:sentinel');
      assert.equal(boardsPanel.innerHTML, '');
      sandbox.frostSetTab('keeper', null, 'executive', { surface: 'command', updateUrl: false });
      assert.equal(boardsPanel.innerHTML, 'panel:keeper');
    };
    run('security-first');
    run('boards-first');
  });
  await check('embedded action refresh preserves pending receipts on errors and resumes until real completion', async () => {
    const source = read('public/js/app.js');
    const polling = source.slice(source.indexOf('  function frostScheduleActionRefresh() {'),
      source.indexOf('  function frostScheduleBoardRefresh() {'));
    const timers = [];
    let response = { ok: false, status: 503 };
    let paints = 0;
    const receipt = { id: 'existing', status: 'queued' };
    const sandbox = { frostState: { actions: [receipt] }, console: { warn() {} },
      window: { setTimeout(callback) { timers.push(callback); return timers.length; } },
      fetch: async () => response, frostPaintArchitectureActions() { paints++; }, frostSetTab() {} };
    vm.runInNewContext('let frostActionPollTimer = null;\n' + polling, sandbox);
    sandbox.frostScheduleActionRefresh();
    assert.equal(timers.length, 1);
    await timers.shift()();
    assert.equal(sandbox.frostState.actions[0], receipt);
    assert.match(sandbox.frostState.actionRefreshError, /503/);
    assert.equal(timers.length, 1, 'HTTP errors must not silently stop polling');
    response = { ok: true, json: async () => ({ actions: null }) };
    await timers.shift()();
    assert.match(sandbox.frostState.actionRefreshError, /invalid response/);
    assert.equal(sandbox.frostState.actions[0], receipt);
    assert.equal(timers.length, 1);
    response = { ok: true, json: async () => ({ actions: [{ ...receipt, status: 'completed' }] }) };
    await timers.shift()();
    assert.equal(sandbox.frostState.actionRefreshError, undefined);
    assert.equal(sandbox.frostState.actions[0].status, 'completed');
    assert.equal(timers.length, 0, 'Only the terminal receipt stops polling');
    assert.equal(paints, 3);
  });
  await check('Grid reuses infrastructure adapters without taking ownership of home controls', () => {
    const agentSource = read('public/js/frost/agentWidgets.js');
    assert.match(agentSource, /if \(key === 'grid'\) return \['architecture', 'topology', 'stack', 'gateway', 'boards'\]/);
    assert.match(agentSource, /\['sentinel', 'hearth'\]\.includes\(key\)/);
  });
  await check('each icon opens the canonical agent board', async () => {
    const source = read('public/js/app.js');
    const boardIdentity = source.slice(source.indexOf('  const frostAgentAliases ='), source.indexOf('  function frostResolveTab('));
    const bridge = source.slice(source.indexOf('  window.openFrostAgentBoard ='), source.indexOf('  // On logout the section may survive'));
    assert.match(bridge, /window.openFrostAgentBoard/);
    let loaded = 0, selected = null, focused = false, communicationTab = null;
    const member = { dataset: { fccRoleMember: 'openclaw' }, focus() { focused = true; }, scrollIntoView() {} };
    const host = {
      querySelector: selector => selector === '.fcc-cockpit' ? {} : selector === '.fcc-panel' ? member : null,
      querySelectorAll: () => [member],
    };
    const state = { data: null };
    const win = { SNFXBoardProducts: products,
      SNFXExecutiveBoards: require('../public/js/executive-boards'),
      SNFXCommunication: require('../public/js/communication/config') };
    vm.runInNewContext(boardIdentity + bridge, {
      window: win, frostState: state, Array,
      communicationView: { showCommunicationView(actualHost, key) {
        assert.equal(actualHost, host);
        communicationTab = key;
      } },
      document: { querySelector: () => host },
      async loadFrostCommand() { loaded++; state.data = {
        tabs: [{ key: 'keeper', static: false }, { key: 'nexus', static: false }],
        boards: [canonicalReport('keeper', 'source-coverage'), canonicalReport('nexus', 'communication')],
      }; },
      frostSetTab(key, slug) { selected = [key, slug]; },
    });
    assert.equal((await win.openFrostAgentBoard('keeper')).ok, true);
    assert.deepEqual(selected, ['keeper', null]);
    assert.equal(focused, true);
    const keeperSlug = products.slug('keeper', 'source-coverage', 'private');
    assert.equal((await win.openFrostAgentBoard('keeper', keeperSlug)).ok, true);
    assert.deepEqual(selected, ['keeper', keeperSlug]);
    state.data.boards[0].agent_key = 'keeper-life';
    assert.equal((await win.openFrostAgentBoard('keeper', keeperSlug)).ok, true);
    assert.equal((await win.openFrostAgentBoard('keeper', 'foreign-board')).ok, false);
    selected = null;
    assert.equal((await win.openFrostAgentBoard('invented')).ok, false);
    assert.equal(selected, null);
    assert.ok(loaded > 0);
    for (const oldSlug of ['openclaw-hearth-presentation-communication', 'openclaw-hearth-channels']) {
      assert.equal((await win.openFrostAgentBoard('hearth', oldSlug)).ok, false);
    }
    const beforeHeart = loaded;
    assert.equal((await win.openFrostAgentBoard('hearth', 'openclaw-hearth-presentation-household-pulse')).ok, false);
    win.openHeartSection = () => ({ ok: false, error: 'Home is hidden' });
    assert.equal((await win.openFrostAgentBoard('hearth', 'openclaw-hearth-presentation-household-pulse')).error, 'Home is hidden');
    win.openHeartSection = () => ({ ok: true });
    assert.equal((await win.openFrostAgentBoard('hearth', 'openclaw-hearth-presentation-household-pulse')).ok, true);
    assert.equal(loaded, beforeHeart, 'A retired Household Pulse link must not load a board');

    let passed, passedSlug;
    const result = await openAgentDestination('command', 'keeper', {
      doc: { querySelector: () => ({ closest: () => ({ id: 'boards' }) }) },
      boardSlug: 'openclaw-keeper-memory',
      win: { async openFrostAgentBoard(key, slug) { passed = key; passedSlug = slug; return { ok: true }; } }, leave() {},
    });
    assert.equal(result.ok, true);
    assert.equal(passed, 'keeper');
    assert.equal(passedSlug, 'openclaw-keeper-memory');
  });
  await check('actual architecture bridge loads before focus; unknown IDs preserve existing selection', async () => {
    const source = read('public/apps/architecture/architecture.js');
    const bridge = source.slice(source.indexOf('  window.openArchitectureComponent ='), source.indexOf('  // On logout'));
    assert.match(bridge, /window.openArchitectureComponent/);
    const rootEl = {};
    let loaded = 0, focused = null, painted = 0, inspected = null;
    const state = { topology: null, tab: 'now', routing: { selected: 'original', scope: 'routing' } };
    const host = { querySelector: () => rootEl, closest: () => null };
    const universe = { focusComponent(id) { focused = id; state.routing.selected = id; return true; } };
    const win = {};
    vm.runInNewContext(bridge, {
      window: win, state, Array,
      async loadArchitecture() { loaded++; state.topology = { system: snapshot.system, tabs: [{ id: 'flow' }] }; },
      hosts: () => [host], paintTab() { painted++; },
      universes: new Map([[rootEl, universe]]),
      inspectComponent(_host, id) { inspected = id; },
    });
    await check('board bridge rejects an account transition during load without selecting a board', async () => {
      const source = read('public/js/app.js');
      const bridge = source.slice(source.indexOf('  window.openFrostAgentBoard ='), source.indexOf('  // On logout the section may survive'));
      let finish, selected = false;
      const sandbox = { window: { SNFXBoardProducts: products }, frostState: { data: null }, Array,
        loadFrostCommand: () => new Promise(resolve => { finish = resolve; }),
        frostSetTab() { selected = true; } };
      vm.runInNewContext(bridge, sandbox);
      const pending = sandbox.window.openFrostAgentBoard('curator');
      sandbox.frostState = { data: { tabs: [{ key: 'curator', static: false }] } };
      finish();
      assert.equal((await pending).ok, false);
      assert.equal(selected, false);
    });
    assert.equal((await win.openArchitectureComponent('bogus')).ok, false);
    assert.equal(loaded, 1);
    assert.equal(state.routing.selected, 'original');
    assert.equal(state.tab, 'now');
    assert.equal(painted, 0);
    assert.equal((await win.openArchitectureComponent('offline')).ok, true);
    assert.equal(state.tab, 'flow');
    assert.equal(state.routing.scope, 'system');
    assert.equal(focused, 'offline');
    assert.equal(inspected, null);
    assert.equal((await win.openArchitectureComponent('')).ok, false);
  });
  await check('actual universe bridge delegates valid IDs to existing flight and rejects missing nodes', () => {
    const source = read('public/apps/architecture/universe.js');
    const body = source.slice(source.indexOf('      focusComponent(id) {') + '      focusComponent(id) {'.length,
      source.indexOf('      destroy()'));
    let focused = null;
    const focus = vm.runInNewContext('(function(id) {' + body.replace(/},\s*$/, '}') + ')',
      { destroyed: false, model: { nodes: snapshot.system.nodes }, inspect(id) { focused = id; } });
    assert.equal(focus('bogus'), false);
    assert.equal(focused, null);
    assert.equal(focus('offline'), true);
    assert.equal(focused, 'offline');
  });
  await check('renderer refreshes independent sources and exposes one failed provider without blanking Grid', async () => {
    const registered = new Map(), requests = [];
    const widgets = createAgentWidgets({
      register(element, id) { registered.set(id, element); }, visible: () => true, leave() {},
      async fetchImpl(url) {
        requests.push(url);
        if (url.includes('curator')) throw new Error('media down');
        return { ok: true, json: async () => url.includes('/agents') ? { agents: [] }
          : url.includes('architecture/topology') ? { system: snapshot.system }
          : url.includes('architecture') ? snapshot
          : url.includes('widgets/data') ? { infrastructure: {}, homeAssistant: { status: 'Connected' } }
          : url.includes('gateway') ? { openclaw: { reachable: true } }
          : url.includes('boards') ? { boards: [], tabs: [] }
            : { connected: true, badges: [{ id: 'sensor.sabnzbd_speed', values: [{ text: '2 MB/s' }] }] } };
      },
    });
    CATALOG.filter(item => ['curator', 'grid'].includes(item.agentKey)).forEach(widgets.add);
    widgets.start();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(registered.get('agent-curator').text, /Plex \u2014/);
    assert.match(registered.get('agent-curator').text, /Open Media overview/);
    assert.doesNotMatch(registered.get('agent-curator').text, /SABnzbd/);
    assert.match(registered.get('agent-grid').text, /System map 8 components/);
    assert.equal(requests.length, 6);
    assert.equal(registered.get('agent-grid').children[3].children.length, 3);
    assert.doesNotMatch(registered.get('agent-grid').text, /Open Grid/);
    assert.doesNotMatch(registered.get('agent-curator').text, /Open Curator/);
    const boardIcon = registered.get('agent-grid').children[3].children[2];
    assert.equal(boardIcon.attributes['aria-label'], 'Open Grid boards');
    assert.equal(boardIcon.type, 'button');
    let stopped = false;
    await boardIcon.events.click({ stopPropagation() { stopped = true; } });
    assert.equal(stopped, true);
    widgets.stop();
    assert.doesNotMatch(registered.get('agent-grid').text, /System map 8 components/);
    assert.equal(intervals.size, 0);
  });
  await check('account reset aborts requests and late results cannot restore old account content', async () => {
    const requests = [];
    const registered = new Map();
    const widgets = createAgentWidgets({
      register(element, id) { registered.set(id, element); }, visible: () => true, leave() {},
      fetchImpl(url, options) { return new Promise(resolve => { requests.push({ url, signal: options.signal, resolve }); }); },
    });
    await check('actual Agent Tasks attention and clear preserve audit, active work, future outcomes and account scope', async () => {
      await taskHistoryControls(read('public/js/frost/Frost.js'));
    });
    await check('clearing task history hides cached outcomes even when refresh fails, retaining active work and approvals', async () => {
      const source = read('public/js/frost/Frost.js');
      const widget = taskWidgetHarness(source);
      widget.tasks = [
        { id: 'done', title: 'Old finished task', status: 'completed', updated_at: '2026-10-11T21:00:00Z' },
        { id: 'active', agent_id: 'main', title: 'Active task', status: 'running', children: [
          { id: 'child', parent_task_id: 'active', agent_id: 'keeper', status: 'completed',
            updated_at: '2026-10-11T21:00:00Z' },
        ] },
        { id: 'approval', title: 'Pending approval', status: 'completed', pending_approval_id: 'approval-id',
          updated_at: '2026-10-11T21:00:00Z' },
      ];
      await widget.refreshAgentTasks();
      assert.match(widget.agentTasksList.text, /Old finished task/);
      assert.match(widget.agentTaskFlow.element.text, /Completed/);
      const pending = [];
      widget.fetch = () => new Promise((resolve, reject) => { pending.push({ resolve, reject }); });
      const staleRefresh = widget.refreshAgentTasks();
      const clearing = widget.clearAgentTaskHistory();
      assert.doesNotMatch(widget.agentTasksList.text, /Old finished task/);
      assert.doesNotMatch(widget.agentTaskFlow.element.text, /Completed/);
      assert.match(widget.agentTasksList.text, /Active task/);
      assert.match(widget.agentTasksList.text, /Pending approval/);
      assert.equal(pending.length, 2);
      pending[1].reject(new Error('synthetic offline refresh'));
      await clearing;
      pending[0].resolve({ ok: true, json: async () => ({ tasks: widget.tasks }) });
      await staleRefresh;
      assert.doesNotMatch(widget.agentTasksList.text, /Old finished task/);
      assert.match(widget.agentTasksList.text, /Pending approval/);
      assert.match(widget.agentTasksSummary.textContent, /Refresh failed.*synthetic offline refresh/);
      const reloaded = taskWidgetHarness(source, widget.storage);
      reloaded.tasks = widget.tasks;
      await reloaded.refreshAgentTasks();
      assert.doesNotMatch(reloaded.agentTasksList.text, /Old finished task/);
      assert.match(reloaded.agentTasksList.text, /Pending approval/);
    });
    await check('task history storage failures and auth races cannot masquerade as successful clears', async () => {
      const source = read('public/js/frost/Frost.js');
      const widget = taskWidgetHarness(source);
      widget.tasks = [{ id: 'failed', status: 'failed', updated_at: '2026-10-11T21:00:00Z' }];
      await widget.refreshAgentTasks();
      widget.localStorage.setItem = () => { throw new Error('synthetic storage denial'); };
      await widget.clearAgentTaskHistory();
      assert.match(widget.agentTasksSummary.textContent, /could not be hidden.*storage denial/);
      assert.equal(widget.storage.size, 0);
      let resolveFetch;
      widget.fetch = () => new Promise(resolve => { resolveFetch = resolve; });
      const oldRefresh = widget.refreshAgentTasks();
      widget.layoutStore.accountScope = null;
      widget.clearAccountWidgets();
      assert.deepEqual(widget.widgetClears, ['media-1', 'media-2', 'todo', 'calendar', 'cameras', 'navigator', 'calls',
        'security', 'lights', 'energy', 'car', 'home']);
      resolveFetch({ ok: true, json: async () => ({ tasks: widget.tasks }) });
      await oldRefresh;
      assert.equal(widget.agentTasksList.children.length, 0);
      assert.equal(widget.agentTasksSummary.textContent, 'Sign in to load agent task state.');
      assert.match(source, /setAttribute\('aria-label', 'Clear finished task history from this widget'\)/);
      assert.match(source, /if \(button\.dataset\.widgetAction === 'clear-history'\) return;/);
    });
    await check('task widget failure controls reject zero-attention failures and cross-account dismissals', async () => {
      const source = read('public/js/frost/Frost.js');
      for (const [needle, replacement, failure] of [
        [" || task.status === 'failed') return 'attention'", ") return 'attention'", 'failed displayed outcomes'],
        ["'frost-task-history-v1:' + scope", "'frost-task-history-v1:shared'", 'another account must not inherit'],
      ]) {
        assert(source.includes(needle), 'task widget mutation must match actual source');
        await assert.rejects(taskHistoryControls(source.replaceAll(needle, replacement)),
          error => error.message.includes(failure));
      }
    });
    await check('actual handoff renderer uses durable direction, state and freshness without fabricated motion', () => {
      flowControls(read('public/js/frost/agentTaskFlow.js'));
    });
    await check('clearing terminal widget history hides finished child flow without suppressing active handoffs', async () => {
      const widget = taskWidgetHarness(read('public/js/frost/Frost.js'));
      widget.tasks = [{ id: 'parent', agent_id: 'main', status: 'delegated',
        updated_at: '2026-10-11T21:00:00Z', children: [
          { id: 'active-child', parent_task_id: 'parent', agent_id: 'keeper', status: 'running',
            updated_at: '2026-10-11T21:00:00Z' },
          { id: 'done-child', parent_task_id: 'parent', agent_id: 'sentinel', status: 'completed',
            updated_at: '2026-10-11T21:00:00Z' },
        ] }];
      await widget.refreshAgentTasks();
      assert.match(widget.agentTaskFlow.element.text, /Completed/);
      await widget.clearAgentTaskHistory();
      assert.doesNotMatch(widget.agentTaskFlow.element.text, /Completed/);
      assert.match(widget.agentTaskFlow.element.text, /Keeper.*In progress/);
      assert.match(widget.agentTasksSummary.textContent, /1 active/);
    });
    await check('handoff flow rejects unrelated child identities and queued-as-running mutations', () => {
      const source = read('public/js/frost/agentTaskFlow.js');
      for (const [needle, replacement, failure] of [
        [' || child.parent_task_id !== parent.id', '', 'flow requires a matching durable parent identity'],
        ["queued: ['requested', 'Requested']", "queued: ['active', 'Requested']", 'only actual running children'],
      ]) {
        assert(source.includes(needle), 'flow mutation must match actual source');
        assert.throws(() => flowControls(source.replace(needle, replacement)), error => error.message.includes(failure));
      }
    });
    await check('task flow CSS gates motion on current running state and supports reduced motion', () => {
      const css = read('public/ui/styles/frost-command-center.css');
      assert.match(css, /\.frost-cc-task-flow\[data-stale="false"\] \.frost-cc-task-flow-row\[data-state="active"\] \.frost-cc-task-flow-packet \{[^}]*animation: frost-task-handoff/);
      assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.frost-cc-task-flow \.frost-cc-task-flow-packet \{[^}]*animation: none !important;/);
      assert.match(css, /@container \(max-width: 240px\)/);
      assert.match(read('public/js/frost/Frost.js'), /agentTaskFlow\.update\(allTasks, hidden\)/);
      assert.match(read('public/js/frost/Frost.js'), /agentTaskFlow\.unavailable\(\)/);
    });
    widgets.add(CATALOG.find(item => item.agentKey === 'grid'));
    widgets.start();
    widgets.stop();
    assert.ok(requests.every(request => request.signal.aborted));
    requests.forEach(request => request.resolve({ ok: true, json: async () => request.url.includes('/agents')
      ? { agents: [] } : request.url.includes('architecture') ? snapshot : { boards: [] } }));
    await new Promise(done => setImmediate(done));
    assert.doesNotMatch(registered.get('agent-grid').text, /System map 8 components/);
  });
  await check('removed/minimized cards do not request data', async () => {
    let requests = 0;
    const widgets = createAgentWidgets({ register() {}, visible: () => false, leave() {},
      fetchImpl() { requests++; throw new Error('must not request'); } });
    CATALOG.filter(item => item.agentKey).forEach(widgets.add);
    widgets.start();
    await widgets.refresh();
    assert.equal(requests, 0);
    widgets.stop();
  });
  await check('all portraits use the same role assets as the Command menu and reject unsafe URLs', () => {
    const menu = read('public/js/app.js');
    assert.match(menu, /return portraits\.indexOf\(id\) !== -1 \? '\/images\/agents\/' \+ id \+ '\.png' : ''/);
    for (const item of CATALOG.filter(item => item.agentKey)) {
      assert.equal(agentImage(item.imageUrl), item.imageUrl);
      assert.ok(fs.existsSync(path.join(root, 'public', item.imageUrl)));
      assert.equal(item.imageUrl, item.agentKey === 'echo' ? '/images/frost/frost-logo.png' : `/images/agents/${item.agentKey}.png`,
        'board card must use the same role portrait path as the Frost menu');
    }
    for (const url of ['javascript:alert(1)', '//example.test/x.png', '/images/frost/../x.png', 'https://external.test/x.png']) {
      assert.equal(agentImage(url), null);
    }
    assert.equal(agentImage('/uploads/custom-agent.png'), '/uploads/custom-agent.png');
  });
  await check('compact agent chrome shares one grid row without shrinking touch targets', () => {
    const css = read('public/ui/styles/frost-command-center.css');
    assert.match(css, /\.frost-cc-active \.frost-cc-agent-card \{[^}]*display: grid;[^}]*padding: 8px;/);
    assert.match(css, /\.frost-cc-active \.frost-cc-agent-card > \.frost-cc-widget-controls \{[^}]*position: static;[^}]*grid-column: 2;[^}]*grid-row: 1;/);
    assert.match(css, /\.frost-cc-active \.frost-cc-agent-card \.frost-cc-title \{[^}]*grid-column: 1;[^}]*grid-row: 1;[^}]*margin: 0;/);
    assert.match(css, /\.frost-cc-active \.frost-cc-agent-card \.frost-cc-widget-link \{[^}]*min-height: 44px;[^}]*font-size: max\(var\(--site-min-font-size\), 0.7rem\);/);
  });
  await check('compact icons retain complete accessible meanings, valid zeros and partial states', () => {
    assert.equal(metricPresentation('System map', '70 components').value, '70');
    assert.equal(metricPresentation('Briefings', 0).value, '0');
    assert.equal(metricPresentation('Plex', 'Unavailable').state, 'unavailable');
    assert.match(metricPresentation('Plex', 'Unavailable').detail, /Unavailable/);
    assert.equal(metricPresentation('Sonarr', '42 series (partial)').state, 'partial');
    assert.match(metricPresentation('Recent task', 'running').detail, /latest 100 tasks/);
    assert.equal(metricPresentation('Recent task', 'running').state, 'running');
    assert.equal(metricPresentation('Plex', '100 movies / Unavailable').state, 'partial');
    assert.equal(metricPresentation('Latest report', 'Investigate unknown and partially failed services').state, 'measured');
    assert.equal(metricPresentation('Latest report', 'Investigate unknown and partially failed services').tone, null);
    assert.equal(metricPresentation('System map', '70 components').inline, true);
    assert.equal(metricPresentation('Plex', '945 movies / 345 series').inline, false);
    assert.equal(metricPresentation('Workflow', 'success').tone, 'ok');
    assert.equal(metricPresentation('Workflow', 'failure').tone, 'critical');
    assert.equal(metricPresentation('Recent task', 'queued').tone, 'neutral');
    assert.equal(metricPresentation('Degraded', 3).tone, 'issue');
    assert.equal(metricPresentation('Degraded', 0).tone, 'ok');
    assert.equal(metricPresentation('Offline', 1).tone, 'critical');
    assert.equal(metricPresentation('Unknown / unmeasured', 4).tone, 'unknown');
  });
  await check('Gateway session counts accept legacy aliases but render on canonical widgets', () => {
    const data = { gateway: { openclaw: { reachable: true, agents: [
      { id: 'keeper-life', sessionCount: 0 }, { id: 'main', sessionCount: 99 },
    ] } } };
    assert.equal(rows('keeper', data).Sessions, 0);
    assert.equal(rows('forge', data).Sessions, 'Unavailable');
    data.gateway.openclaw.reachable = false;
    assert.equal(rows('keeper', data).Sessions, 'Unavailable');
  });
  await check('metric nodes stay stable; only real changed readings animate and reduced motion disables it', async () => {
    let current = 1, animations = 0;
    const registered = new Map();
    const widgets = createAgentWidgets({ register(element, id) { registered.set(id, element); },
      visible: () => true, leave() {}, async fetchImpl(url) {
        return { ok: true, json: async () => url.includes('/agents') ? { agents: [] }
          : url.includes('boards')
          ? { boards: [canonicalReport('sentinel', 'risk-assurance'),
            canonicalReport('sentinel', 'boundary-watch')].slice(0, current), tabs: [] }
          : { tasks: [] } };
      } });
    widgets.add(CATALOG.find(item => item.agentKey === 'sentinel'));
    widgets.start();
    await new Promise(resolve => setImmediate(resolve));
    const panel = registered.get('agent-sentinel'), body = panel.children[1];
    const metric = body.children[0], reading = metric.children[2];
    reading.animate = () => { animations++; };
    await widgets.refresh();
    assert.equal(animations, 0);
    current = 2;
    await widgets.refresh();
    assert.equal(body.children[0], metric);
    assert.equal(reading.textContent, '2');
    assert.equal(animations, 1);
    context.window.matchMedia = () => ({ matches: true });
    current = 1;
    await widgets.refresh();
    assert.equal(reading.textContent, '1');
    assert.equal(animations, 1);
    context.window.matchMedia = () => ({ matches: false });
    const portrait = panel.children[0].children[0];
    assert.equal(portrait.src, '/images/agents/sentinel.png');
    portrait.events.error();
    assert.equal(portrait.hidden, true);
    widgets.stop();
  });
  await check('board-card overrides, malformed tabs and invalid dates cannot replace head portraits', async () => {
    let tabs = [{ key: 'curator', image_url: '/uploads/curator-custom.png' }];
    const registered = new Map();
    const widgets = createAgentWidgets({ register(element, id) { registered.set(id, element); },
      visible: () => true, leave() {}, async fetchImpl(url) {
        return { ok: true, json: async () => url.includes('/agents') ? { agents: [] }
          : url.includes('boards') ? { boards: [], tabs }
          : url.includes('overview') ? { plex: { state: 'unavailable' }, checkedAt: 'invalid-date' }
            : { connected: false } };
      } });
    widgets.add(CATALOG.find(item => item.agentKey === 'curator'));
    widgets.start();
    await new Promise(resolve => setImmediate(resolve));
    const panel = registered.get('agent-curator');
    assert.equal(panel.children[0].children[0].src, '/images/agents/curator.png');
    assert.equal(panel.children[3].children[1].title, 'No current snapshot');
    assert.equal(panel.children[3].children[0].text.trim(), 'No data');
    tabs = { malformed: true };
    await widgets.refresh();
    assert.equal(panel.children[0].children[0].src, '/images/agents/curator.png');
    widgets.stop();
  });
  await check('ENVOY draft widget is unavailable unless server readiness is explicitly true', async () => {
    const registered = new Map();
    const board = canonicalReport('envoy', 'draft-queue');
    board.metadata.action_items = [{ id: 'draft', label: 'Create private scheduler draft',
      capability: 'linkedin.scheduler.draft' }];
    const widgets = createAgentWidgets({
      register(element, id) { registered.set(id, element); },
      visible: () => true, leave() {},
      async fetchImpl(url) { return { ok: true, json: async () => url.includes('boards')
        ? { boards: [board] } : { agents: [] } }; },
    });
    const descendants = element => [element, ...element.children.flatMap(descendants)];
    try {
      widgets.add(CATALOG.find(item => item.agentKey === 'envoy'));
      widgets.start();
      await new Promise(resolve => setImmediate(resolve));
      for (const flag of [undefined, false, 'true', true]) {
        board.draft_transport_ready = flag;
        await widgets.refresh();
        const button = descendants(registered.get('agent-envoy')).find(element =>
          element.tagName === 'button' && element.textContent?.includes('Create private scheduler draft'));
        assert.ok(button);
        assert.equal(button.disabled === true, flag !== true);
        assert.equal(button.textContent.includes('(unavailable)'), flag !== true);
        if (flag !== true) assert.match(button.title, /transport is unavailable/);
      }
    } finally { widgets.stop(); }
  });
  await check('old hidden-card samples expire on refresh without falsely retaining live counts', async () => {
    let shown = true;
    const originalDate = context.Date;
    const registered = new Map();
    const widgets = createAgentWidgets({ register(element, id) { registered.set(id, element); },
      visible: () => shown, leave() {}, async fetchImpl(url) {
        return { ok: true, json: async () => url.includes('/agents') ? { agents: [] }
          : url.includes('boards') ? { boards: [] } : snapshot };
      } });
    try {
      widgets.add(CATALOG.find(item => item.agentKey === 'grid'));
      widgets.start();
      await new Promise(resolve => setImmediate(resolve));
      assert.match(registered.get('agent-grid').text, /System map 8 components/);
      shown = false;
      context.Date = class extends Date { static now() { return Date.now() + 90001; } };
      await widgets.refresh();
      assert.doesNotMatch(registered.get('agent-grid').text, /System map 8 components/);
      assert.equal(registered.get('agent-grid').children[3].children[0].text.trim(), 'No data');
    } finally {
      context.Date = originalDate;
      widgets.stop();
    }
  });
  console.log(`\n${checks} agent widget checks passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
