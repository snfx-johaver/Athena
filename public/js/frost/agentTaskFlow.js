import { assistantText } from './identity.js?v=3';

const flowStates = {
  queued: ['requested', 'Requested'],
  dispatching: ['requested', 'Dispatching'],
  running: ['active', 'In progress'],
  delegated: ['requested', 'Awaiting specialists'],
  waiting_for_approval: ['approval', 'Approval required'],
  completed: ['completed', 'Completed'],
  failed: ['failed', 'Failed'],
  blocked: ['failed', 'Blocked'],
  cancelled: ['cancelled', 'Cancelled'],
};

function agentName(id) {
  const key = String(id || '').toLowerCase().replace(/^agent-/, '').replace(/-life$/, '');
  if (key === 'main' || key === 'frost') return assistantText('Frost');
  if (key === 'heart') return 'Hearth';
  if (key === 'copilot' || key === 'scout') return 'Copilot';
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : '';
}

export function agentTaskFlows(tasks, hidden = new Set()) {
  const flows = new Map();
  for (const parent of tasks) {
    if (!parent || !parent.id || !parent.agent_id || !Array.isArray(parent.children)) continue;
    for (const child of parent.children) {
      if (!child || !child.id || !child.agent_id || child.parent_task_id !== parent.id
          || (parent.owner && child.owner && parent.owner !== child.owner)) continue;
      const signature = JSON.stringify([child.id, child.status, child.updated_at || child.completed_at]);
      if (hidden.has(signature)) continue;
      const state = Object.hasOwn(flowStates, child.status)
        ? flowStates[child.status] : ['unknown', 'Status unavailable'];
      flows.set(child.id, {
        id: child.id,
        from: agentName(parent.agent_id),
        to: agentName(child.agent_id),
        state: state[0],
        label: state[1],
        title: String(child.title || 'Delegated task').slice(0, 160),
        updatedAt: Date.parse(child.updated_at || child.created_at) || 0,
      });
    }
  }
  const priority = { active: 0, approval: 1, requested: 2, failed: 3, unknown: 4, completed: 5, cancelled: 6 };
  return [...flows.values()].sort((a, b) => priority[a.state] - priority[b.state]
    || b.updatedAt - a.updatedAt || String(a.id).localeCompare(String(b.id)));
}

export function createAgentTaskFlow({ document: dom = document } = {}) {
  const element = dom.createElement('div');
  element.className = 'frost-cc-task-flow';
  element.dataset.stale = 'true';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'Agent handoff flow');
  const heading = dom.createElement('div');
  heading.className = 'frost-cc-task-flow-heading';
  const title = dom.createElement('span');
  title.textContent = 'Agent handoffs';
  const count = dom.createElement('span');
  heading.append(title, count);
  const status = dom.createElement('p');
  status.className = 'frost-cc-task-flow-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.textContent = 'Handoff state has not been loaded.';
  const list = dom.createElement('div');
  list.className = 'frost-cc-task-flow-list';
  element.append(heading, list, status);
  const rows = new Map();
  let freshnessTimer = null;

  function actor(name) {
    const node = dom.createElement('div');
    node.className = 'frost-cc-task-flow-actor';
    const symbol = dom.createElement('span');
    symbol.className = 'frost-cc-task-flow-symbol';
    symbol.setAttribute('aria-hidden', 'true');
    symbol.textContent = name.slice(0, 2).toUpperCase();
    const label = dom.createElement('span');
    label.className = 'frost-cc-task-flow-name';
    label.textContent = name;
    node.append(symbol, label);
    return node;
  }

  function row(flow) {
    const node = dom.createElement('div');
    node.className = 'frost-cc-task-flow-row';
    node.setAttribute('role', 'group');
    const track = dom.createElement('span');
    track.className = 'frost-cc-task-flow-track';
    track.setAttribute('aria-hidden', 'true');
    const packet = dom.createElement('span');
    packet.className = 'frost-cc-task-flow-packet';
    const arrow = dom.createElement('span');
    arrow.className = 'frost-cc-task-flow-arrow';
    arrow.textContent = '\u2192';
    track.append(packet, arrow);
    const label = dom.createElement('span');
    label.className = 'frost-cc-task-flow-state';
    node.append(actor(flow.from), track, actor(flow.to), label);
    return { node, label, from: flow.from, to: flow.to };
  }

  function update(tasks, hidden) {
    const flows = agentTaskFlows(tasks, hidden);
    const visible = flows.slice(0, 3);
    const ids = new Set(visible.map(flow => flow.id));
    for (const [id, entry] of rows) {
      if (!ids.has(id)) { entry.node.remove(); rows.delete(id); }
    }
    visible.forEach((flow, index) => {
      let entry = rows.get(flow.id);
      if (entry && (entry.from !== flow.from || entry.to !== flow.to)) {
        entry.node.remove();
        rows.delete(flow.id);
        entry = null;
      }
      if (!entry) {
        entry = row(flow);
        rows.set(flow.id, entry);
      }
      entry.node.dataset.state = flow.state;
      entry.node.title = flow.title;
      entry.node.setAttribute('aria-label', `${flow.from} to ${flow.to}: ${flow.label}. ${flow.title}`);
      entry.label.textContent = flow.label;
      if (list.children[index] !== entry.node) list.insertBefore(entry.node, list.children[index] || null);
    });
    element.dataset.stale = 'false';
    count.textContent = flows.length ? `${flows.filter(flow => flow.state === 'active').length} in progress` : '';
    const message = flows.length
      ? `${flows.length} recorded handoff${flows.length === 1 ? '' : 's'}.`
        + (flows.length > visible.length ? ` ${flows.length - visible.length} other handoffs not shown.` : '')
      : 'No agent-to-agent handoff is recorded in the loaded tasks.';
    if (status.textContent !== message) status.textContent = message;
    if (freshnessTimer !== null) clearTimeout(freshnessTimer);
    freshnessTimer = setTimeout(() => unavailable(), 45000);
  }

  function unavailable(message = 'Handoff state unavailable. Flow is paused until refreshed.') {
    if (freshnessTimer !== null) clearTimeout(freshnessTimer);
    freshnessTimer = null;
    element.dataset.stale = 'true';
    count.textContent = '';
    status.textContent = message;
  }

  function reset(message) {
    rows.clear();
    list.replaceChildren();
    unavailable(message);
  }

  return { element, update, unavailable, reset };
}
