import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=8';

const CATEGORIES = {
  device: ['home', 'Home Assistant'], energy: ['power', 'Energy'],
  weather: ['cloud', 'Weather'], time: ['clock', 'Time'],
  current: ['globe', 'Current facts'], nexus: ['briefcase', 'NEXUS'],
  general: ['snowflake', 'HEARTH'], agent: ['hourglass', 'Agent work'],
};
const PATH_ICONS = {
  ha: 'home', energy: 'power', weather: 'cloud', time: 'clock', web: 'globe',
  hearth: 'snowflake', nexus: 'briefcase', background: 'hourglass', main: 'fox',
};
const EXPECTED_PATH = {
  device: 'ha', energy: 'energy', weather: 'weather', time: 'time',
  current: 'web', nexus: 'nexus', general: 'hearth',
};
const measured = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const ms = value => measured(value) ? `${Math.round(value)} ms` : '\u2014';
const shortReason = value => String(value || '').trim().split(/\s+/).slice(0, 5).join(' ');

function validGoldenResult(result) {
  return !!result && result.source === 'golden-runner'
    && typeof result.runId === 'string' && result.runId.length > 0
    && typeof result.sessionId === 'string' && result.sessionId.length > 0
    && Number.isSafeInteger(result.passed) && result.total === 20 && result.recordCount === 20
    && result.passed >= 0 && result.passed <= result.total
    && Number.isSafeInteger(result.unintendedDeviceChanges) && result.unintendedDeviceChanges >= 0
    && typeof result.checkedAt === 'string' && Number.isFinite(Date.parse(result.checkedAt));
}

export function routePresentation(record) {
  const live = record.finishedAt === null;
  const wrongSteps = new Set();
  const expected = EXPECTED_PATH[record.category];
  const unexpectedBackground = !record.foreground && record.category !== 'agent';
  for (const step of record.path) {
    if (step === 'main'
        || (['ha', 'energy', 'weather', 'time', 'web'].includes(step) && expected && step !== expected)
        || (step === 'background' && unexpectedBackground)) wrongSteps.add(step);
  }
  const missingPath = !live && expected && !record.path.includes(expected);
  const missingSearch = !live && record.category === 'current'
    && !record.tools.some(tool => tool.name === 'web_search' && tool.ok);
  const unintendedChange = record.deviceChanges > 0 && record.category !== 'device';
  const toolFailed = record.tools.some(tool => !tool.ok);
  const mismatch = record.status === 'mismatch' || wrongSteps.size > 0
    || missingPath || missingSearch || unexpectedBackground || unintendedChange;
  const tone = record.status === 'failed' || toolFailed ? 'failed'
    : mismatch ? 'mismatch' : live ? 'live' : 'ok';
  const reason = shortReason(record.reason || (unintendedChange ? 'Unexpected device change'
    : unexpectedBackground ? 'Unexpected background routing'
      : missingSearch ? 'Web search not observed'
        : wrongSteps.size || missingPath ? 'Unexpected route'
          : toolFailed ? 'Tool call failed' : ''));
  return { live, tone, reason, wrongSteps, missingPath, missingSearch, unintendedChange };
}

function assertRecord(record) {
  if (!record || typeof record.turnId !== 'string' || typeof record.sessionId !== 'string'
      || !Object.hasOwn(CATEGORIES, record.category) || typeof record.transcript !== 'string'
      || !Array.isArray(record.path) || !record.path.every(step => typeof step === 'string')
      || !Array.isArray(record.tools) || record.tools.some(tool =>
        !tool || typeof tool.name !== 'string' || typeof tool.ok !== 'boolean')
      || !['ok', 'mismatch', 'failed'].includes(record.status)
      || !['input', 'thinking', 'speaking', 'done'].includes(record.stage)
      || typeof record.foreground !== 'boolean' || typeof record.grounded !== 'boolean'
      || !Number.isSafeInteger(record.deviceChanges) || record.deviceChanges < 0
      || !(record.finishedAt === null || typeof record.finishedAt === 'string')
      || ((record.finishedAt === null) !== (record.stage !== 'done'))) {
    throw new Error('Invalid route evidence');
  }
  return record;
}

export function mountRouteActivityWidget(host, signal, {
  header = null, sample = false, sessionId = null, autoRefresh = true, fetcher = fetch,
} = {}) {
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const root = el('section', 'frost-route-activity');
  root.setAttribute('aria-label', 'Turn routes');
  root.dataset.source = sample ? 'sample' : 'telemetry';
  const tip = el('div', 'frost-route-tooltip');
  tip.id = `frost-route-tip-${++mountRouteActivityWidget.sequence}`;
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let tipped = null;
  function describe(node, text) {
    node.dataset.routeTip = text;
    node.setAttribute('aria-label', text);
    return node;
  }
  function hideTip() {
    tip.hidden = true;
    tipped?.removeAttribute('aria-describedby');
    tipped = null;
  }
  function showTip(event) {
    const node = event.target.closest('[data-route-tip]');
    if (!node || !root.contains(node) && !toolbar.contains(node)) return;
    hideTip();
    tipped = node;
    tip.textContent = node.dataset.routeTip;
    node.setAttribute('aria-describedby', tip.id);
    tip.hidden = false;
    const rect = node.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - tip.offsetHeight - 8))}px`;
  }
  const icon = (name, label, className = '') => {
    const node = describe(el('span', `frost-route-icon ${className}`), label);
    node.tabIndex = 0;
    node.append(widgetIcon(name));
    return node;
  };
  const button = (label, name, handler) => {
    const node = widgetIconButton(label, name, handler);
    describe(node, label);
    return node;
  };
  const toolbar = el('span', 'frost-route-toolbar');
  const gauge = describe(el('span', 'frost-route-gauge', '\u2014'),
    'Golden set: no measured result');
  gauge.tabIndex = 0;
  const copy = button('Copy selected route record as JSON', 'copy', async () => {
    const record = records.find(item => item.turnId === selected);
    if (!record) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(record, null, 2));
      announce('Trace copied');
    } catch (error) {
      console.warn('[Frost] Trace copy failed:', error);
      announce('Trace copy failed', true);
    }
  });
  copy.disabled = true;
  const refresh = button('Refresh route evidence', 'refresh', () => { void load(); });
  toolbar.append(gauge, copy, refresh);
  if (sample) toolbar.append(icon('info', 'Sample records only; not live telemetry'));
  (header || root).append(toolbar);
  const notice = el('div', 'frost-route-notice');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const question = el('p', 'frost-route-question', '\u2014');
  const track = el('div', 'frost-route-track');
  track.setAttribute('role', 'list');
  track.setAttribute('aria-label', 'Input, router, observed path, tools, model, output');
  const footer = el('div', 'frost-route-footer');
  const duration = el('span', 'frost-route-duration', '\u2014');
  const glyphs = el('div', 'frost-route-glyphs');
  footer.append(duration, glyphs);
  const filters = el('div', 'frost-route-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', 'Filter turns by category');
  let filter = null, records = [], selected = null, followLatest = true;
  let destroyed = false, suspended = false, generation = 0, pending = null, silence = 0;
  let goldenResult = null, goldenVersion = 0, goldenPending = null;
  const recent = el('div', 'frost-route-rows');
  recent.setAttribute('aria-label', 'Recent outcomes');
  const attention = el('div', 'frost-route-attention');
  attention.setAttribute('aria-label', 'Needs attention');
  const live = el('div', 'frost-route-live');
  live.setAttribute('aria-label', 'Live turns');
  const quiet = describe(el('span', 'frost-route-quiet'), 'No speech detected');
  quiet.tabIndex = 0;
  quiet.hidden = true;
  for (const [category, [name, label]] of [[null, ['grid', 'All categories']], ...Object.entries(CATEGORIES)]) {
    const control = button(label, name, () => {
      filter = category;
      renderRows();
    });
    control.dataset.category = category || 'all';
    filters.append(control);
  }
  function group(name, label, content) {
    const section = el('div', 'frost-route-group');
    section.append(icon(name, label, 'frost-route-group-icon'), content);
    return section;
  }
  root.append(notice, question, track, footer, filters,
    group('clock', 'Recent outcomes', recent),
    group('attention', 'Needs attention', attention),
    group('pulse', 'Live: input, thinking, speaking', live), quiet);
  host.replaceChildren(root);
  function announce(text, failed = false) {
    notice.textContent = shortReason(text);
    notice.dataset.failed = String(failed);
    notice.hidden = false;
  }
  function tile(name, label, { wrong = false, absent = false } = {}) {
    const node = icon(name, label, 'frost-route-tile');
    node.dataset.wrong = String(wrong);
    node.dataset.absent = String(absent);
    return node;
  }
  function draw(record) {
    hideTip();
    track.replaceChildren();
    glyphs.replaceChildren();
    copy.disabled = !record;
    question.textContent = record?.transcript || '\u2014';
    if (!record) {
      root.dataset.tone = 'unknown';
      root.dataset.live = 'false';
      delete root.dataset.turnId;
      duration.textContent = '\u2014';
      describe(duration, 'Total duration not observed');
      describe(question, 'No route records observed');
      return;
    }
    const view = routePresentation(record);
    root.dataset.tone = view.tone;
    root.dataset.live = String(view.live);
    root.dataset.turnId = record.turnId;
    describe(question, `${record.transcript}\nTurn: ${record.turnId}\nSession: ${record.sessionId}`);
    question.tabIndex = 0;
    duration.textContent = ms(record.totalMs);
    describe(duration, `${measured(record.totalMs) ? `Measured total: ${ms(record.totalMs)}`
      : 'Total duration not observed'}; started: ${record.startedAt}; finished: ${record.finishedAt ?? 'not observed'}`);
    duration.tabIndex = 0;
    const groups = Array.from({ length: 6 }, (_, index) => {
      const node = el('div', 'frost-route-step');
      node.setAttribute('role', 'listitem');
      node.setAttribute('aria-label', ['Input', 'Router', 'Observed path', 'Tools', 'Model', 'Output'][index]);
      track.append(node);
      return node;
    });
    groups[0].append(tile(record.inputMode === 'voice' ? 'mic' : 'keyboard',
      `Input: ${record.inputMode}; trigger: ${record.trigger}; speech recognition: ${ms(record.sttMs)}`));
    groups[1].append(tile('compass',
      `Router: ${record.category}; ${record.decidedBy}; confidence: ${record.confidence === null ? 'unobserved' : record.confidence}`,
      { wrong: !!view.missingPath || !!view.missingSearch }));
    const path = record.path.filter(step => !['input', 'router', 'output'].includes(step));
    for (const step of path) {
      groups[2].append(tile(PATH_ICONS[step] || 'route', `Observed path: ${step}`,
        { wrong: view.wrongSteps.has(step) }));
    }
    if (!path.length) groups[2].append(tile('route', 'Path not observed', { absent: true }));
    for (const tool of record.tools) {
      const name = /weather/.test(tool.name) ? 'cloud' : /energy/.test(tool.name) ? 'power'
        : /web_search/.test(tool.name) ? 'globe' : /conversation|home_assistant/.test(tool.name) ? 'home' : 'tool';
      const node = tile(name, `${tool.name}; ${ms(tool.ms)}; ${tool.ok ? 'call succeeded, not effect verification' : 'call failed'}`,
        { wrong: view.missingSearch || view.wrongSteps.has(name === 'cloud' ? 'weather' : name) });
      node.dataset.failed = String(!tool.ok);
      groups[3].append(node);
    }
    if (!record.tools.length) groups[3].append(tile('tool', 'No tool calls recorded', { absent: true }));
    groups[4].append(tile(record.persona === 'NEXUS' ? 'briefcase' : record.persona === 'HEARTH' ? 'snowflake' : 'cpu',
      `Persona: ${record.persona ?? 'none recorded'}; model: ${record.model ?? 'none recorded'}; prompt tokens: ${record.promptTokens ?? 'unobserved'}; first token: ${ms(record.firstTokenMs)}`,
      { wrong: record.persona === 'main', absent: !record.model }));
    const delivered = !view.live && record.status !== 'failed' && record.path.includes('output');
    groups[5].append(tile(view.live ? 'pulse' : delivered ? 'check' : 'close',
      `Output: ${view.live ? record.stage : delivered ? 'delivered; answer correctness is separate' : 'delivery not confirmed'}; first audio: ${ms(record.firstAudioMs)}; ${view.reason}`,
      { wrong: view.tone === 'mismatch', absent: !delivered && !view.live }));
    glyphs.append(icon('check', delivered ? 'Delivered; not a correctness verdict' : 'Delivery not confirmed',
      delivered ? '' : 'is-unobserved'),
    icon('grounded', record.grounded ? 'Grounded in this turn data' : 'Grounding not confirmed',
      record.grounded ? '' : 'is-unobserved'),
    icon(record.foreground ? 'foreground' : 'hourglass', record.foreground ? 'Foreground' : 'Background'));
    if (record.deviceChanges > 0) {
      const changes = icon('power', `${record.deviceChanges} observed device changes`, 'frost-route-changes');
      changes.append(el('span', '', String(record.deviceChanges)));
      changes.dataset.wrong = String(view.unintendedChange);
      glyphs.append(changes);
    }
  }
  function choose(record) {
    selected = record.turnId;
    followLatest = false;
    draw(record);
    renderRows();
  }
  function row(record, needsAttention = false) {
    const view = routePresentation(record);
    const node = el('button', 'frost-route-row');
    node.type = 'button';
    node.dataset.turnId = record.turnId;
    node.dataset.tone = view.tone;
    node.setAttribute('aria-pressed', String(record.turnId === selected));
    describe(node, `${CATEGORIES[record.category][1]}: ${record.transcript}; ${view.live ? 'live' : view.tone}; ${ms(record.totalMs)}${view.reason ? '; ' + view.reason : ''}`);
    node.append(widgetIcon(CATEGORIES[record.category][0]));
    const text = el('span', 'frost-route-row-copy');
    text.append(el('span', 'frost-route-row-question', record.transcript));
    if (needsAttention) text.append(el('span', 'frost-route-reason', view.reason));
    const dot = el('span', 'frost-route-dot');
    dot.setAttribute('aria-hidden', 'true');
    node.append(text, dot, el('span', 'frost-route-row-time', ms(record.totalMs)));
    node.addEventListener('click', () => choose(record));
    return node;
  }
  function renderRows() {
    for (const control of filters.children) {
      control.setAttribute('aria-pressed', String(control.dataset.category === (filter || 'all')));
    }
    recent.replaceChildren();
    attention.replaceChildren();
    live.replaceChildren();
    const visible = records.filter(record => !filter || record.category === filter);
    for (const record of visible) {
      const view = routePresentation(record);
      if (!view.live) recent.append(row(record));
      if (['mismatch', 'failed'].includes(view.tone)) attention.append(row(record, true));
      if (view.live) {
        const bar = el('button', 'frost-route-live-bar');
        bar.type = 'button';
        bar.dataset.stage = record.stage;
        bar.dataset.tone = view.tone;
        describe(bar, `${record.transcript}; live ${record.stage}; input, thinking, speaking`);
        bar.append(widgetIcon(CATEGORIES[record.category][0]));
        for (const stage of ['input', 'thinking', 'speaking']) {
          const segment = el('span', 'frost-route-live-segment');
          segment.dataset.active = String(record.stage === stage);
          bar.append(segment);
        }
        bar.addEventListener('click', () => choose(record));
        live.append(bar);
      }
    }
    for (const [container, label] of [[recent, 'No completed turns observed'],
      [attention, 'No route issues observed'], [live, 'No live turns observed']]) {
      if (!container.childElementCount) container.append(icon('minus', label, 'is-unobserved'));
    }
  }
  function setRecords(next, source) {
    if (!Array.isArray(next) || source !== (sample ? 'sample' : 'telemetry')) {
      throw new Error('Route source does not match');
    }
    const validated = next.map(assertRecord);
    if (new Set(validated.map(record => record.turnId)).size !== validated.length) {
      throw new Error('Duplicate route evidence');
    }
    records = validated.slice(0, 30);
    root.dataset.stale = 'false';
    if (followLatest || !records.some(record => record.turnId === selected)) selected = records[0]?.turnId || null;
    notice.hidden = true;
    draw(records.find(record => record.turnId === selected));
    renderRows();
  }
  async function loadRoutes() {
    if (destroyed || suspended || pending) return;
    const revision = generation;
    const controller = new AbortController();
    pending = controller;
    const deadline = setTimeout(() => controller.abort(), 10000);
    refresh.disabled = true;
    try {
      const params = new URLSearchParams({ limit: '30' });
      if (sample) params.set('sample', 'true');
      if (sessionId) params.set('sessionId', sessionId);
      const response = await fetcher('/api/frost/routes?' + params, {
        cache: 'no-store', signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Route evidence HTTP ${response.status}`);
      const payload = await response.json();
      if (destroyed || revision !== generation) return;
      setRecords(payload.records, payload.source);
    } catch (error) {
      if (destroyed || revision !== generation) return;
      console.warn('[Frost] Route evidence unavailable:', error);
      root.dataset.stale = 'true';
      announce('Route evidence unavailable', true);
      describe(notice, `${error.message}. Displayed records are last known, not live.`);
    } finally {
      clearTimeout(deadline);
      if (pending === controller) {
        pending = null;
        refresh.disabled = false;
      }
    }
  }
  async function loadGolden() {
    if (sample || destroyed || suspended || goldenPending) return;
    const revision = generation, version = goldenVersion;
    const controller = new AbortController();
    goldenPending = controller;
    const deadline = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetcher('/api/frost/routes/golden', {
        cache: 'no-store', signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Golden summary HTTP ${response.status}`);
      const payload = await response.json();
      if (destroyed || revision !== generation) return;
      if (payload.source !== 'telemetry'
          || payload.summary !== null && !validGoldenResult(payload.summary)) {
        throw new Error('Invalid golden summary');
      }
      if (payload.summary === null && version !== goldenVersion) return;
      if (payload.summary && goldenResult
          && Date.parse(payload.summary.checkedAt) < Date.parse(goldenResult.checkedAt)) return;
      setGoldenResult(payload.summary);
    } catch (error) {
      if (destroyed || revision !== generation) return;
      console.warn('[Frost] Golden summary unavailable:', error);
      gauge.dataset.stale = 'true';
      describe(gauge, `Golden summary unavailable; ${goldenResult
        ? `last measured ${goldenResult.passed}/${goldenResult.total}` : 'no measured result'}; ${error.message}`);
    } finally {
      clearTimeout(deadline);
      if (goldenPending === controller) goldenPending = null;
    }
  }
  async function load() {
    await Promise.all([loadRoutes(), loadGolden()]);
  }
  function onRecord(event) {
    if (sample || suspended) return;
    try {
      const record = assertRecord(event.detail);
      if (sessionId && record.sessionId !== sessionId) return;
      generation++;
      pending?.abort();
      pending = null;
      goldenPending?.abort();
      goldenPending = null;
      refresh.disabled = false;
      setRecords([record, ...records.filter(item => item.turnId !== record.turnId)], 'telemetry');
    } catch (error) {
      console.warn('[Frost] Invalid route event:', error);
      announce('Invalid route evidence', true);
    }
  }
  function onActivity(event) {
    if (suspended || !/no speech detected/i.test(String(event.detail?.detail || ''))) return;
    silence++;
    quiet.hidden = false;
    quiet.replaceChildren(widgetIcon('mic'), document.createTextNode(String(silence)));
    describe(quiet, `No speech detected: ${silence} times; not a routed turn`);
  }
  function reset() {
    generation++;
    suspended = true;
    pending?.abort();
    pending = null;
    goldenPending?.abort();
    goldenPending = null;
    refresh.disabled = false;
    records = [];
    selected = null;
    followLatest = true;
    silence = 0;
    quiet.hidden = true;
    setGoldenResult(null);
    draw(null);
    renderRows();
    announce('Sign in for route evidence');
  }
  function setGoldenResult(result) {
    if (sample) result = null;
    const valid = validGoldenResult(result);
    goldenResult = valid ? result : null;
    goldenVersion++;
    gauge.textContent = valid ? `${result.passed}/${result.total}` : '\u2014';
    gauge.style.setProperty('--route-score', valid ? String(result.passed / result.total * 100) + '%' : '0%');
    gauge.dataset.measured = String(!!valid);
    gauge.dataset.stale = 'false';
    gauge.dataset.safe = String(!!valid && result.unintendedDeviceChanges === 0);
    describe(gauge, valid ? `Golden set: ${result.passed}/${result.total}; ${result.recordCount} records; ${result.unintendedDeviceChanges} unintended device changes; run ${result.runId}; ${result.checkedAt}`
      : 'Golden set: no measured result');
  }
  const onGolden = event => { if (!sample && !suspended) setGoldenResult(event.detail); };
  for (const parent of [root, toolbar]) {
    parent.addEventListener('pointerover', showTip);
    parent.addEventListener('focusin', showTip);
    parent.addEventListener('pointerout', hideTip);
    parent.addEventListener('focusout', hideTip);
    parent.addEventListener('keydown', event => { if (event.key === 'Escape') hideTip(); });
  }
  window.addEventListener('frost:route-record', onRecord);
  window.addEventListener('frost:activity', onActivity);
  window.addEventListener('frost:golden-result', onGolden);
  window.addEventListener('scroll', hideTip, true);
  window.addEventListener('resize', hideTip);
  let timer = null;
  if (autoRefresh) {
    void load();
    timer = setInterval(() => {
      if (root.isConnected && !document.hidden) void load();
    }, 5000);
  }
  function destroy() {
    destroyed = true;
    generation++;
    pending?.abort();
    goldenPending?.abort();
    clearInterval(timer);
    window.removeEventListener('frost:route-record', onRecord);
    window.removeEventListener('frost:activity', onActivity);
    window.removeEventListener('frost:golden-result', onGolden);
    window.removeEventListener('scroll', hideTip, true);
    window.removeEventListener('resize', hideTip);
    hideTip();
    tip.remove();
    toolbar.remove();
    root.remove();
  }
  signal?.addEventListener('abort', destroy, { once: true });
  draw(null);
  renderRows();
  return {
    element: root, setRecords, setGoldenResult, refresh: load, reset, destroy,
    updateTasks() {
      if (suspended) { suspended = false; void load(); }
    },
  };
}
mountRouteActivityWidget.sequence = 0;
