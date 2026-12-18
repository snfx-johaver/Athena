import { assistantText } from './identity.js?v=4';
import { nativeTaskPresentation } from './nativeActivity.js?v=2';

const ICONS = Object.freeze({
  user: '\u25ce',
  frost: '\u2726',
  search: '\u2315',
  searxng: '\u2315',
  mcp: '\u2699',
  browser: '\u25c9',
  openclaw: '\u2727',
  agent: '\u25c7',
  homeassistant: '\u2302',
  local: '\u25c8',
  llama: '\u25c8',
  response: '\u2713',
});

function iconFor(id) {
  const value = String(id || '').toLowerCase();
  for (const [key, icon] of Object.entries(ICONS)) {
    if (value.includes(key)) return icon;
  }
  return '\u2022';
}

function statusLabel(detail) {
  const status = String(detail?.displayStatus || detail?.status || 'ready').replace(/[_-]+/g, ' ');
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function durationLabel(value) {
  const milliseconds = typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '';
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  return `${(milliseconds / 1000).toFixed(milliseconds >= 10000 ? 1 : 2)} s`;
}

export function nativeRequestJourney(task, events) {
  const binding = task?.repository_context?.nativeAgent;
  if (!task?.id || binding?.origin !== 'openclaw-native-v1' || !binding.runId || !binding.sessionKey) {
    throw new Error('Native request binding is unavailable');
  }
  if (!Array.isArray(events) || events.some(event => event.task_id !== task.id)) {
    throw new Error('Request evidence does not match the selected task');
  }
  const presentation = nativeTaskPresentation(task);
  const path = [];
  const nodes = new Map();
  const add = (id, label, detail, at) => {
    const step = nodes.get(id);
    if (step) { step.detail = detail; return; }
    const node = { id, label, detail, at };
    nodes.set(id, node);
    path.push(node);
  };
  const started = Date.parse(task.created_at);
  const time = event => {
    const at = Date.parse(event.created_at);
    return Number.isFinite(at) && Number.isFinite(started) && at >= started ? at-started : null;
  };
  const dispatchRuns = new Set(events.filter(event => event.event_type === 'task.started')
    .map(event => event.metadata?.runId).filter(Boolean));
  let turn = null, audit = null, model = null;
  for (const event of events) {
    const metadata = event.metadata || {};
    if (metadata.runtimeRunId && metadata.runtimeRunId !== binding.runId) continue;
    if (metadata.runId && !dispatchRuns.has(metadata.runId)) continue;
    const at = time(event);
    if (event.event_type === 'task.created') add('user', 'Athena request', 'Request admitted', at);
    if (event.event_type === 'task.started') add('dispatch', 'Native dispatch', event.safe_summary, at);
    if (metadata.runtimeRunId === binding.runId) {
      add('openclaw', 'OpenClaw Gateway', 'Native run accepted', at);
      add('agent-main', assistantText('Frost (main)'), 'Native main agent', at);
    }
    if (event.event_type === 'task.progress') {
      if (metadata.model) model = String(metadata.model);
      if (metadata.tool) add('tool-' + metadata.tool, String(metadata.tool), event.safe_summary, at);
      else if (metadata.stage === 'synthesis') add('response', 'Answer composition', event.safe_summary, at);
    }
    if (event.event_type === 'task.native_projection') {
      const ids = metadata.toolAudit?.nativeIds;
      if (ids?.runId === binding.runId && ids.sessionKey === binding.sessionKey && ids.agentId === 'main') {
        audit = metadata.toolAudit;
        add('openclaw', 'OpenClaw Gateway', 'Native run observed', at);
        add('agent-main', assistantText('Frost (main)'), 'Native main agent', at);
        if (metadata.model) model = String(metadata.model);
      }
    }
    if (metadata.nativeTurn) turn = metadata.nativeTurn;
    if (['task.completed', 'task.failed', 'task.cancelled'].includes(event.event_type)) {
      const status = event.event_type.slice(5);
      const label = presentation.modern
        ? nativeTaskPresentation({ ...task, status }).label : 'Turn ' + status;
      add('outcome', label, event.safe_summary, at);
    }
  }
  if (task.native_projection?.turn) turn = task.native_projection.turn;
  const parents = new Map([[binding.sessionKey, { runId: binding.runId, agentId: 'main' }]]);
  const children = [];
  let remaining = presentation.modern ? [] : [...(turn?.children || [])];
  while (remaining.length) {
    const unresolved = [];
    for (const child of remaining) {
      const parent = parents.get(child.parentSessionKey);
      if (!parent) { unresolved.push(child); continue; }
      if (child.spawnParentRunId !== parent.runId || !child.subagentRunId || !child.agentId
          || !child.key || parents.has(child.key)) continue;
      parents.set(child.key, { runId: child.subagentRunId, agentId: child.agentId });
      children.push({ from: parent.agentId, to: child.agentId, runId: child.subagentRunId,
        status: child.subagentExecutionStatus || 'unknown',
        outcome: child.subagentRunOutcome?.status || null });
    }
    if (unresolved.length === remaining.length) break;
    remaining = unresolved;
  }
  const tools = path.filter(step => step.id.startsWith('tool-'));
  const notes = [
    model ? 'Observed model: ' + model : 'Actual model was not reported in this request evidence.',
    tools.length ? `${tools.length} distinct native tool touchpoint${tools.length === 1 ? '' : 's'} observed.`
      : 'No native tool calls were observed. This does not confirm that a requested action ran.',
    presentation.modern ? 'Delegation is owned by OpenClaw; child-run coverage is unavailable in this projection.'
      : turn && turn.status !== 'unavailable' ? `${children.length} turn-correlated agent handoff${children.length === 1 ? '' : 's'} recorded.`
      : 'Agent handoff coverage is unavailable; an empty display is not proof of no delegation.',
  ];
  if (presentation.modern) notes.push(presentation.note
    || 'Native reply state does not verify tool effects or completion of delegated work.');
  else if (audit?.coverageProven !== true) notes.push('Tool coverage is not exhaustive; turn completion is not effect verification.');
  const outcome = path.find(step => step.id === 'outcome');
  return { taskId: task.id, status: task.status, displayStatus: presentation.label,
    request: task.title, path, children, notes,
    facts: { elapsedMs: outcome?.at ?? null, model: model || null,
      routeCorrectness: 'unknown', deviceEffects: 'unknown', qualityScore: 'unknown' } };
}

export function mountFrostRequestFlowWidget(host, signal, { native = false, onSelect } = {}) {
  const root = document.createElement('section');
  root.className = 'frost-request-flow frost-cc-request-flow';
  root.setAttribute('aria-label', native ? 'Conversation request' : 'AI request flow');

  const head = document.createElement('div');
  head.className = 'frost-request-flow-head';
  const route = document.createElement('strong');
  route.textContent = 'Waiting for a request';
  const status = document.createElement('span');
  status.className = 'frost-request-flow-status';
  status.textContent = 'Ready';
  head.append(route, status);

  const track = document.createElement('div');
  track.className = 'frost-request-flow-track';
  track.setAttribute('role', 'list');
  track.setAttribute('aria-live', 'polite');

  const request = document.createElement('p');
  request.className = 'frost-request-flow-request';
  request.textContent = native ? 'Native work appears when reported by OpenClaw.' : 'Send a request to see its live route.';
  root.append(head, track, request);
  host.replaceChildren(root);
  let dismissedRequestId = null;
  let generation = 0, destroyed = false, loading = null, lastNativeRender = '', pendingAdmission = false;
  let currentJourney = null;
  let nativeTasks = [];
  const picker = document.createElement('select');
  picker.className = 'frost-request-flow-picker';
  picker.setAttribute('aria-label', 'Request journey');
  const evidence = document.createElement('p');
  evidence.className = 'frost-request-flow-request';
  const evidenceDisclosure = document.createElement('details');
  evidenceDisclosure.className = 'frost-request-evidence';
  const evidenceInfo = document.createElement('summary');
  evidenceInfo.textContent = '\u24d8';
  evidenceInfo.setAttribute('aria-label', 'Request evidence and limitations');
  evidenceDisclosure.append(evidenceInfo, evidence);
  const handoffs = document.createElement('div');
  handoffs.className = 'frost-request-flow-handoffs';
  const facts = document.createElement('div');
  facts.className = 'frost-request-flow-facts';
  facts.setAttribute('aria-label', 'Observed request facts');
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'frost-request-flow-json';
  copy.textContent = 'Copy JSON';
  copy.disabled = true;
  copy.title = 'Copy the selected native request evidence, including unknowns and limitations.';
  copy.addEventListener('click', async () => {
    if (!currentJourney) return;
    const revision = generation;
    try {
      await navigator.clipboard.writeText(JSON.stringify(currentJourney, null, 2));
      if (!destroyed && revision === generation) copy.textContent = 'Copied';
    } catch (error) {
      if (destroyed || revision !== generation) return;
      copy.textContent = 'Copy failed';
      console.warn('[Frost] Request evidence copy failed:', error);
    }
  });
  const invalidateEvidence = () => {
    currentJourney = null;
    lastNativeRender = '';
    copy.disabled = true;
    copy.textContent = 'Copy JSON';
    facts.replaceChildren();
    root.dataset.stale = 'true';
  };
  const drawFacts = journey => {
    facts.replaceChildren();
    const elapsed = durationLabel(journey.facts.elapsedMs);
    for (const [label, value, explanation] of [
      ['Elapsed', elapsed || 'Unknown', 'Observed terminal event since task creation, not model or hop latency.'],
      ['Model', journey.facts.model || 'Unknown', 'Model reported by native request evidence.'],
      ['Route', 'Unknown', 'No native expected-route comparison was reported.'],
      ['Effects', 'Unknown', 'A reply or tool touchpoint does not verify a device state change.'],
      ['Quality', 'Unknown', 'No measured quality evaluation was reported.'],
    ]) {
      const fact = document.createElement('span');
      fact.tabIndex = 0;
      fact.title = explanation;
      fact.textContent = label + ': ' + value;
      facts.appendChild(fact);
    }
  };
  if (native) {
    root.dataset.native = 'true';
    root.insertBefore(picker, track);
    head.append(evidenceDisclosure);
    head.append(copy);
    root.append(facts, handoffs);
  }

  const drawTrack = detail => {
    track.replaceChildren();
    detail.path.forEach((step, index) => {
      if (index) {
        const connector = document.createElement('span');
        connector.className = 'frost-request-flow-connector';
        connector.style.setProperty('--flow-step', String(index));
        connector.setAttribute('aria-hidden', 'true');
        track.appendChild(connector);
      }
      const node = document.createElement('span');
      node.className = 'frost-request-flow-node';
      node.style.setProperty('--flow-step', String(index));
      node.setAttribute('role', 'listitem');
      node.title = step.detail || step.label || '';
      if (native) {
        node.tabIndex = 0;
        node.setAttribute('aria-label', `${step.label || step.id}: ${node.title}`);
      }
      const icon = document.createElement('span');
      icon.className = 'frost-request-flow-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = iconFor(step.id);
      const label = document.createElement('span');
      label.className = 'frost-request-flow-label';
      label.textContent = String(step.label || step.id || 'Route step');
      const copy = document.createElement('span');
      copy.className = 'frost-request-flow-copy';
      const timing = document.createElement('span');
      timing.className = 'frost-request-flow-time';
      const measured = durationLabel(native ? step.at : detail.timings?.[step.id]);
      timing.textContent = native ? measured ? '+' + measured : 'Time unavailable' : measured || '\u2014';
      timing.title = native ? 'Observed time since task creation, not hop latency.'
        : measured ? `Measured hop time: ${measured}` : 'Hop timing is not available.';
      copy.append(label, timing);
      node.append(icon, copy);
      track.appendChild(node);
    });
  };

  async function loadJourney() {
    if (!native || destroyed || signal?.aborted) return;
    if (!picker.value && pendingAdmission) return;
    const current = nativeTasks.find(task => task.id === window.SNFXLastRequestPath?.taskId);
    const id = picker.value || current?.id || nativeTasks[0]?.id;
    if (!id || loading === id) return;
    const revision = ++generation;
    loading = id;
    if (currentJourney?.taskId !== id) {
      invalidateEvidence();
      track.replaceChildren();
      handoffs.replaceChildren();
      request.textContent = nativeTasks.find(task => task.id === id)?.title || 'Request text unavailable.';
      status.textContent = 'Loading evidence';
    }
    onSelect?.(id);
    try {
      const payloads = await Promise.all(['', '/events'].map(async suffix => {
        const response = await fetch('/api/frost/tasks/' + encodeURIComponent(id) + suffix, { cache: 'no-store', signal });
        if (!response.ok) throw new Error('Request evidence HTTP ' + response.status);
        return response.json();
      }));
      if (revision !== generation || destroyed) return;
      const task = payloads[0].task;
      if (task?.id !== id) throw new Error('Request snapshot identity changed');
      const journey = nativeRequestJourney(task, payloads[1].events);
      const signature = JSON.stringify(journey);
      if (lastNativeRender === signature) return;
      lastNativeRender = signature;
      currentJourney = journey;
      copy.disabled = false;
      copy.textContent = 'Copy JSON';
      root.dataset.stale = 'false';
      root.dataset.status = journey.status;
      route.textContent = 'Observed request journey';
      status.textContent = statusLabel(journey);
      request.textContent = journey.request || 'Request text unavailable.';
      drawTrack(journey);
      drawFacts(journey);
      handoffs.replaceChildren();
      for (const child of journey.children) {
        const row = document.createElement('p');
        row.textContent = `${child.from} \u2192 ${child.to}: ${child.status}`
          + (child.outcome ? ` (${child.outcome})` : '');
        row.title = 'Native child run: ' + child.runId;
        handoffs.appendChild(row);
      }
      evidence.textContent = journey.notes.join(' ');
      evidenceInfo.title = evidence.textContent;
    } catch (error) {
      if (revision !== generation || destroyed || signal?.aborted) return;
      lastNativeRender = '';
      invalidateEvidence();
      status.textContent = 'Evidence unavailable';
      evidence.textContent = 'Request journey could not refresh: ' + error.message
        + '. Any displayed path is last known evidence, not live state.';
      console.warn('[Frost] Request journey unavailable:', error);
    } finally {
      if (revision === generation) loading = null;
    }
  }
  picker.addEventListener('change', () => { generation++; loading = null; void loadJourney(); });

  const render = event => {
    const detail = event?.detail;
    if (!detail || !Array.isArray(detail.path) || !detail.path.length) return;
    if (detail.id && detail.id === dismissedRequestId) return;
    if (native && (!detail.id || !window.SNFXLastRequestPath)) return;
    if (window.SNFXLastRequestPath && detail.id !== window.SNFXLastRequestPath.id) return;
    const state = String(detail.status || 'routing').toLowerCase();
    if (native) {
      pendingAdmission = !detail.taskId;
      if (!picker.value && !detail.taskId) {
        generation++;
        loading = null;
        lastNativeRender = '';
        invalidateEvidence();
        track.replaceChildren();
        handoffs.replaceChildren();
        request.textContent = detail.request || 'Request text unavailable.';
        route.textContent = 'Conversation request';
        status.textContent = statusLabel(detail);
        evidence.textContent = 'Waiting for native task admission; no execution path is claimed.';
      }
      return;
    }
    root.dataset.status = state;
    route.textContent = native ? 'Conversation request' : String(detail.route || 'AI request').replace(/[-_]+/g, ' ');
    const total = durationLabel(detail.totalMs);
    status.textContent = statusLabel(detail) + (total ? ` · ${total}` : '');
    request.textContent = detail.request ? '\u201c' + detail.request + '\u201d' : 'Request text unavailable.';
    track.replaceChildren();
    drawTrack(detail);
  };

  window.addEventListener('frost:request-path', render, { signal });
  window.addEventListener('frost:lifecycle', event => {
    if (native) return;
    const lifecycle = event?.detail;
    const current = window.SNFXLastRequestPath;
    if (!lifecycle || lifecycle.type !== 'frost.lifecycle' || lifecycle.version !== 1
        || lifecycle.projection?.requestFlow !== true || !current) return;
    if (lifecycle.correlation?.requestId !== current.id) return;
    render({
      detail: {
        ...current,
        status: lifecycle.state,
      },
    });
  }, { signal });
  if (window.SNFXLastRequestPath) render({ detail: window.SNFXLastRequestPath });
  return {
    selectTask(id) {
      if (!native || !nativeTasks.some(task => task.id === id)) return false;
      picker.value = id;
      generation++;
      loading = null;
      void loadJourney();
      return true;
    },
    updateTasks(tasks, hidden = new Set()) {
      if (!native) return;
      nativeTasks = tasks.filter(task => task.repository_context?.nativeAgent?.origin === 'openclaw-native-v1'
        && !hidden.has(JSON.stringify([task.id, task.status, task.updated_at || task.completed_at])));
      const selected = picker.value;
      picker.replaceChildren();
      const latest = document.createElement('option');
      latest.value = '';
      latest.textContent = 'Latest request';
      picker.appendChild(latest);
      for (const task of nativeTasks) {
        const option = document.createElement('option');
        option.value = task.id;
        option.textContent = String(task.title || task.id).slice(0, 100);
        picker.appendChild(option);
      }
      picker.value = nativeTasks.some(task => task.id === selected) ? selected : '';
      if (nativeTasks.length) void loadJourney();
      else {
        generation++;
        loading = null;
        lastNativeRender = '';
        invalidateEvidence();
        onSelect?.(null);
        track.replaceChildren();
        handoffs.replaceChildren();
        route.textContent = 'Waiting for a request';
        status.textContent = 'Ready';
        request.textContent = 'Native task history is hidden or has not been created.';
        evidence.textContent = 'No visible native task history. Audit records are retained.';
      }
    },
    unavailable(message) {
      if (native) {
        generation++;
        loading = null;
        lastNativeRender = '';
        invalidateEvidence();
        status.textContent = 'Evidence unavailable';
        evidence.textContent = message;
      }
    },
    reset() {
      generation++;
      loading = null;
      nativeTasks = [];
      pendingAdmission = false;
      lastNativeRender = '';
      invalidateEvidence();
      onSelect?.(null);
      picker.replaceChildren();
      handoffs.replaceChildren();
      evidence.textContent = '';
      dismissedRequestId = window.SNFXLastRequestPath?.id || null;
      root.dataset.status = 'ready';
      route.textContent = 'Waiting for a request';
      status.textContent = 'Ready';
      request.textContent = native ? 'Native work appears when reported by OpenClaw.' : 'Send a request to see its live route.';
      track.replaceChildren();
    },
    destroy() { destroyed = true; generation++; root.remove(); },
  };
}
