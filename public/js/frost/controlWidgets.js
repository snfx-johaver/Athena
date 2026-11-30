import { mountControlScene, sceneNodes } from './controlWidgetScene.js?v=4';
import { getVisualMode } from './visualMode.js?v=1';
import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=4';
import { assistantText } from './identity.js?v=4';

export const CONTROL_WIDGET_IDS = Object.freeze(['frost-awareness', 'autonomous-actions', 'ai-cost-usage', 'network', 'audi']);
const titles = { 'frost-awareness': 'Frost Awareness', 'autonomous-actions': 'Autonomous Actions',
  'ai-cost-usage': 'AI Cost & Usage', network: 'Network', audi: 'Car' };
const node = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};
const value = (number, suffix = '', digits = 0) => typeof number === 'number' && Number.isFinite(number)
  ? number.toLocaleString(undefined, { maximumFractionDigits: digits }) + suffix : 'Unavailable';
const date = timestamp => Number.isFinite(Date.parse(timestamp)) ? window.SNFXTime.dateTime(timestamp) : 'Time unavailable';
export function freshnessLabel(data, now = Date.now()) {
  const at = data?.observedAt || data?.generatedAt || data?.checkedAt;
  if (data?.state === 'unavailable' || !at || !Number.isFinite(Date.parse(at))) return 'No confirmed reading';
  const age = Math.max(0, Math.floor((now - Date.parse(at)) / 60000));
  return (data.state === 'stale' ? 'Stale \u00b7 ' : 'Confirmed \u00b7 ') + (age ? `${age} min ago` : 'under 1 min ago');
}

function stored(key, fallback) {
  try { return localStorage.getItem(key) || fallback; }
  catch (error) { console.warn('[Frost] Visual preference unavailable:', error); return fallback; }
}
function save(key, value, message) {
  try { localStorage.setItem(key, value); }
  catch (error) { message.textContent = 'Display preference could not be saved.'; console.warn('[Frost] Visual preference save failed:', error); }
}
function button(label, action) {
  const element = node('button', 'frost-control-button', label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}
function metric(list, label, reading, icon) {
  const entry = node('div', 'frost-control-metric');
  const term = node('dt', '', label);
  if (icon) {
    term.replaceChildren(widgetIcon(icon));
    term.title = label;
    term.setAttribute('aria-label', label);
  }
  entry.append(term, node('dd', '', reading));
  list.append(entry);
}
function rows(container, entries) {
  const list = node('dl', 'frost-control-facts');
  for (const [label, reading] of entries) metric(list, label, reading ?? 'Unavailable');
  container.append(list);
}

export async function mountControlWidget(host, signal, id) {
  const root = node('section', 'frost-control-widget frost-native-widget');
  root.dataset.kind = id;
  root.setAttribute('aria-label', assistantText(titles[id]));
  const toolbar = node('div', 'frost-control-toolbar');
  const freshness = node('span', 'frost-control-freshness', 'Loading confirmed state...');
  const motionStatus = node('span', 'frost-control-motion', 'Loading visual...');
  motionStatus.setAttribute('role', 'status');
  const status = node('p', 'frost-control-message', 'Reading configured sources...');
  status.setAttribute('role', 'status');
  const pause = widgetIconButton('Pause motion', 'pause', () => {
    paused = !paused; scene.pause(paused);
    pause.setAttribute('aria-pressed', String(paused));
    const label = paused ? 'Resume motion' : 'Pause motion';
    pause.title = label;
    pause.setAttribute('aria-label', label);
    pause.replaceChildren(widgetIcon(paused ? 'play' : 'pause'));
  });
  pause.setAttribute('aria-pressed', 'false');
  const period = node('select', 'frost-control-period');
  period.setAttribute('aria-label', 'Usage period, UTC');
  for (const name of ['today', 'week', 'month']) {
    const option = node('option', '', name.charAt(0).toUpperCase() + name.slice(1));
    option.value = name; period.append(option);
  }
  const refresh = widgetIconButton('Refresh ' + titles[id], 'refresh', () => read(id === 'frost-awareness'));
  refresh.setAttribute('aria-label', 'Refresh ' + titles[id]);
  toolbar.append(freshness, ...(id === 'ai-cost-usage' ? [period] : []), pause, refresh, motionStatus);
  const composition = node('div', 'frost-control-composition');
  const graphic = node('div', 'frost-control-graphic');
  const anchors = node('div', 'frost-control-anchors');
  const sceneHost = node('div', 'frost-control-scene');
  graphic.append(sceneHost, anchors);
  const visualNote = node('span', 'frost-control-visual-note', id === 'network'
    ? 'Ambient particles, not live traffic' : id === 'audi'
      ? 'Illustrative vehicle, not live movement' : 'Ambient particles, not live activity');
  const content = node('div', 'frost-control-content');
  const primary = node('strong', 'frost-control-primary', 'Awaiting evidence');
  const briefing = node('div', 'frost-control-briefing');
  const metrics = node('dl', 'frost-control-metrics');
  content.append(primary, briefing, metrics);
  composition.append(graphic, content, visualNote);
  const summary = node('p', 'frost-control-sr-summary');
  const detailsButton = button(id === 'frost-awareness' ? 'Why this?' : id === 'autonomous-actions' ? 'View history' : 'View details',
    () => { selectedLine = null; usagePath = []; openDetails(); });
  detailsButton.setAttribute('aria-haspopup', 'dialog');
  const footer = node('div', 'frost-control-footer');
  footer.append(status, detailsButton);
  root.append(toolbar, composition, summary, footer);
  host.replaceChildren(root);
  let data = {}, settings = {}, scene = mountControlScene(sceneHost, id, data, {
    onMotionState: ({ state, degraded }) => {
      motionStatus.textContent = ({
        animated: degraded ? 'Motion active \u00b7 adaptive quality' : 'Motion active',
        eco: 'Eco \u00b7 static', paused: 'Motion paused', 'reduced-motion': 'Motion off \u00b7 reduced motion',
        hidden: 'Motion suspended \u00b7 offscreen', loading: 'Loading visual...',
        fallback: 'Visual fallback \u00b7 static',
      })[state];
    },
  }),
    destroyed = false, paused = false, loading = null, generation = 0, timer = null, visible = true, lastRead = 0, lastAttempt = 0;
  let dialog = null, detailBody = null, selectedLine = null, usagePath = [];
  let hasPeriodPreference = ['today', 'week', 'month'].includes(stored('frost-control-period', ''));
  const requestControllers = new Set();
  scene.quality(getVisualMode());

  function money(amount) {
    return typeof amount === 'number' && Number.isFinite(amount)
      ? new Intl.NumberFormat(undefined, { style: 'currency', currency: data.currency || 'USD', maximumFractionDigits: 2 }).format(amount)
      : 'Cost unavailable';
  }
  function updateAnchors() {
    anchors.replaceChildren();
    for (const item of sceneNodes(id, data)) {
      const control = button('', () => {
        if (id === 'ai-cost-usage') usagePath = [item.id];
        openDetails(item.id);
      });
      control.className = 'frost-control-anchor';
      control.style.left = `${item.x * 100}%`;
      control.style.top = `${item.y * 100}%`;
      control.dataset.state = item.state;
      control.title = item.label;
      control.setAttribute('aria-label', item.label + ', view evidence');
      const symbol = item.shape === 'triangle' ? '\u25b2' : item.shape === 'diamond' ? '\u25c7' : '\u25cb';
      control.append(node('span', 'frost-control-anchor-symbol', symbol), node('span', 'frost-control-anchor-label', item.label));
      anchors.append(control);
    }
  }
  function render() {
    metrics.replaceChildren(); briefing.replaceChildren();
    const timing = data.freshness || data.dataFreshness || data;
    freshness.textContent = freshnessLabel(timing);
    const stale = timing.state === 'stale' || data.expiresAt && Date.parse(data.expiresAt) <= Date.now();
    root.dataset.state = timing.state === 'unavailable' ? 'unavailable' : stale ? 'stale'
      : data.overallState || data.budgetState || ({ error: 'critical', warning: 'attention' }[data.wan?.state]) || 'observed';
    status.textContent = stale ? 'Last confirmed evidence is stale; refresh before relying on it.' : '';
    if (id === 'frost-awareness') {
      primary.textContent = data.conclusion || 'Partial awareness';
      if (data.disabledDomains?.length) status.textContent = 'Home Automation is disabled. Household and vehicle sources are excluded; independent evidence remains available.';
      for (const line of data.briefingLines || []) {
        const sentence = button(line.text, () => { selectedLine = line.id; openDetails(line.id); });
        sentence.className = 'frost-control-sentence';
        sentence.dataset.type = line.type;
        sentence.title = `${line.type} \u00b7 ${line.evidenceRefs.length ? 'View contributing evidence' : 'Source coverage gap'}`;
        const highlight = () => {
          for (const control of anchors.children) control.classList.toggle('is-selected', line.domains.includes(control.dataset.domain));
        };
        sentence.addEventListener('pointerenter', highlight);
        sentence.addEventListener('focus', highlight);
        const clear = () => { for (const control of anchors.children) control.classList.remove('is-selected'); };
        sentence.addEventListener('pointerleave', clear); sentence.addEventListener('blur', clear);
        briefing.append(sentence);
      }
      metric(metrics, 'Covered domains', `${data.contributingDomains?.length || 0} / 9`);
      metric(metrics, 'Evidence confidence', data.confidence === null ? 'Unavailable' : value(data.confidence * 100, '%'));
    } else if (id === 'autonomous-actions') {
      const actions = data.actions || [];
      primary.textContent = actions.length ? `${actions.length} meaningful actions` : 'No evidenced autonomous actions';
      metric(metrics, 'Successful', String(actions.filter(item => item.status === 'completed').length));
      metric(metrics, 'Reverted', String(actions.filter(item => item.status === 'reverted').length));
      metric(metrics, 'Failed / approval', `${actions.filter(item => item.status === 'failed').length} / ${actions.filter(item => item.requiresApproval).length}`);
      metric(metrics, 'Irreversible', String(actions.filter(item => item.reversible === false).length));
      if (!actions.length) status.textContent = assistantText('Receipt coverage is limited; this is not proof that Frost was inactive.');
    } else if (id === 'ai-cost-usage') {
      primary.textContent = money(data.totals?.cost) + (data.partial ? ' (partial)' : '');
      metric(metrics, 'Tokens', value(data.totals?.tokens));
      metric(metrics, 'Tool calls', value(data.toolCalls));
      metric(metrics, 'Month forecast', data.period !== 'month' ? 'Select month' : money(data.forecast?.cost));
      metric(metrics, 'Budget', data.budget ? money(data.budget) : 'Not configured');
      status.textContent = (stale ? 'Stale estimate \u00b7 ' : data.partial ? 'Incomplete native estimate \u00b7 ' : 'Estimated native model cost \u00b7 ')
        + 'UTC \u00b7 not provider billing';
      if (data.missingCostEntries > 0) status.textContent += ` \u00b7 ${value(data.missingCostEntries)} entries lack cost evidence`;
    } else if (id === 'network') {
      primary.textContent = 'WAN ' + ({ ok: 'connected', warning: 'degraded', error: 'disconnected', unknown: 'unknown' }[data.wan?.state] || 'unknown');
      metric(metrics, 'Observed clients', String(data.clients?.length || 0));
      metric(metrics, 'Access points', String(data.accessPoints?.length || 0));
      metric(metrics, 'Latency', value(data.wan?.latencyMs, ' ms'));
      metric(metrics, 'Download', value(data.throughput?.downloadMbps, ' Mbps', 1));
      metric(metrics, 'Upload', value(data.throughput?.uploadMbps, ' Mbps', 1));
      if (!stale) status.textContent = 'Controller snapshot \u00b7 ' + (data.partial ? 'partial inventory' : 'bounded read-only inventory');
    } else {
      primary.textContent = value(data.batterySoc, '%');
      metric(metrics, 'Range', value(data.estimatedRangeKm, ' km'), 'route');
      metric(metrics, 'Lock', data.lockState || 'Unknown', 'lock');
      metric(metrics, 'Charge', data.charging === true ? 'Charging' : data.charging === false ? data.pluggedIn === true ? 'Plugged in, idle' : 'Not charging' : 'Unknown', 'charge');
      metric(metrics, 'Power', value(data.chargingPowerKw, ' kW', 1), 'power');
      const actions = node('div', 'frost-control-vehicle-actions');
      for (const label of ['Lock', 'Climate', 'Charging']) {
        const control = button(label, () => {});
        control.disabled = true;
        control.title = 'Read-only telemetry. No authorized vehicle command adapter is configured.';
        actions.append(control);
      }
      briefing.append(actions);
      if (!stale) status.textContent = 'Read-only telemetry \u00b7 ' + (data.missingFields?.length ? 'partial vehicle state' : 'confirmed snapshot');
      if (data.setupRequired) status.textContent = data.setupRequired;
    }
    updateAnchors();
    for (const [index, item] of sceneNodes(id, data).entries()) if (anchors.children[index]) anchors.children[index].dataset.domain = item.id;
    summary.textContent = titles[id] + ': ' + primary.textContent + '. ' + freshness.textContent + '. '
      + [...metrics.children].map(item => item.textContent).join('. ') + '. ' + status.textContent;
    scene.update(data);
    scene.pause(paused);
    if (dialog?.open) renderDetails();
  }
  function detailText(label, text) {
    const section = node('section', 'frost-control-detail-section');
    section.append(node('h3', '', label), node('p', '', text));
    detailBody.append(section);
  }
  function renderUsage() {
    rows(detailBody, [['Report computed', date(data.reportComputedAt)], ['Report checked', date(data.checkedAt)],
      ['Native freshness confirmation', date(data.confirmedAt)],
      ['Input tokens', value(data.totals?.inputTokens)], ['Output tokens', value(data.totals?.outputTokens)],
      ['Cached tokens', value(data.totals?.cachedTokens)], ['Tool calls', value(data.toolCalls)],
      ['Assistant messages', value(data.assistantMessages)], ['Errors', value(data.errors)],
      ['Mean response latency', value(data.latency?.avgMs, ' ms')], ['P95 response latency', value(data.latency?.p95Ms, ' ms')]]);
    const breadcrumb = node('nav', 'frost-control-breadcrumb');
    breadcrumb.setAttribute('aria-label', 'Usage drill-down');
    breadcrumb.append(button('Total', () => { usagePath = []; renderDetails(); }));
    usagePath.forEach((label, index) => breadcrumb.append(button(label, () => { usagePath = usagePath.slice(0, index + 1); renderDetails(); })));
    detailBody.append(breadcrumb);
    let records = data.records || [];
    for (const [index, field] of ['provider', 'model', 'agent'].entries()) if (usagePath[index]) records = records.filter(item => item[field] === usagePath[index]);
    if (!records.length) detailText('Detail coverage', 'No matching session detail was returned in this bounded report. This is not proof of zero usage; native aggregates can include sessions beyond the detail limit.');
    const key = ['provider', 'model', 'agent'][usagePath.length];
    if (key) {
      for (const name of [...new Set(records.map(item => item[key]))]) {
        const selected = records.filter(item => item[key] === name);
        const amount = selected.some(item => item.cost === null) ? null : selected.reduce((sum, item) => sum + item.cost, 0);
        detailBody.append(button(`${name} \u00b7 ${money(amount)}`, () => { usagePath.push(name); renderDetails(); }));
      }
    } else {
      detailText('Request coverage', 'Native usage exposes session totals, not individual request receipts. These are sessions; request-level latency and costs are unavailable.');
      for (const record of records) rows(detailBody, [['Session', record.id], ['Tokens', value(record.tokens)], ['Estimated cost', money(record.cost)]]);
    }
    for (const note of data.rateAssumptions || []) detailText('Measurement basis', note);
    if (data.totals?.cost === null && data.knownCostSubtotal !== null) {
      detailText('Known subtotal only', money(data.knownCostSubtotal) + '. This excludes usage with missing cost evidence.');
    }
    if (data.forecast) detailText('Forecast assumption', data.forecast.basis);
  }
  function renderDetails() {
    detailBody.replaceChildren();
    if (!Object.keys(data).length) { detailText('Unavailable', 'No verified snapshot is available. Configure the integration in Admin and refresh.'); return; }
    detailText('Freshness', freshness.textContent + (root.dataset.state === 'stale' ? '. Evidence is stale.' : ''));
    if (root.dataset.state === 'unavailable') detailText('Unavailable', status.textContent);
    if (id === 'frost-awareness') {
      const lines = selectedLine ? (data.briefingLines || []).filter(line => line.id === selectedLine || line.domains.includes(selectedLine)) : data.briefingLines || [];
      if (selectedLine) detailBody.append(button('All context', () => { selectedLine = null; renderDetails(); }));
      for (const line of lines) {
        detailText(line.type.toUpperCase(), line.text);
        rows(detailBody, [['Confidence', value(line.confidence * 100, '%')], ['Valid until', date(line.validUntil)]]);
        for (const ref of line.evidenceRefs) {
          const source = data.evidence?.find(item => item.id === ref);
          if (source) rows(detailBody, [['Source', source.source], ['Observed', date(source.observedAt)], ['Evidence', source.text]]);
        }
        if (!line.evidenceRefs.length) detailText('Coverage gap', 'This line describes an unavailable source, not an observation about that domain.');
      }
      detailText('Missing domains', (data.missingDomains || []).join(', ') || 'None');
      detailText('Prioritization', 'Current evidence is ranked by explicit source severity and freshness. This deterministic briefing does not infer calendar conflicts, priorities or urgency from missing sources.');
    } else if (id === 'autonomous-actions') {
      detailText('Evidence coverage', data.coverage);
      if (selectedLine) detailBody.append(button('All history', () => { selectedLine = null; renderDetails(); }));
      for (const action of (data.actions || []).filter(action => !selectedLine || action.id === selectedLine)) {
        detailText(action.title, action.summary || action.outcome || 'No outcome summary reported.');
        rows(detailBody, [['Time', date(action.timestamp)], ['Trigger', action.trigger], ['Initiating agent', action.agent],
          ['Tools', action.tools.join(', ') || 'Unreported'], ['Outcome', action.status],
          ['Reversibility', action.reversible === true ? 'Reversible (reported by receipt)' : action.reversible === false ? 'Irreversible' : 'Unknown'],
          ['Reversal deadline', action.reversalDeadline ? date(action.reversalDeadline) : 'Not reported'],
          ['Irreversible reason', action.irreversibleReason || 'Not reported'],
          ['Approval', action.approvalStatus || (action.requiresApproval ? 'Required' : 'Not reported')],
          ['Evidence', action.evidenceRefs.join(', ')], ['Error', action.error || 'None reported']]);
      }
    } else if (id === 'ai-cost-usage') renderUsage();
    else if (id === 'network') {
      rows(detailBody, [['WAN', data.wan?.state], ['Latency', value(data.wan?.latencyMs, ' ms')],
        ['Download', value(data.throughput?.downloadMbps, ' Mbps', 1)], ['Upload', value(data.throughput?.uploadMbps, ' Mbps', 1)],
        ['Jitter', value(data.wan?.jitterMs, ' ms')],
        ['Packet loss', value(data.wan?.packetLoss, '%')], ['Gateway', data.gateway?.name]]);
      const filter = node('select', 'frost-control-group-filter');
      filter.setAttribute('aria-label', 'Client group');
      for (const group of [{ id: '', label: 'All clients' }, ...(data.deviceGroups || []).map(group => ({ ...group, label: group.id }))]) {
        const option = node('option', '', group.label); option.value = group.id; filter.append(option);
      }
      filter.value = sceneNodes(id, data).some(item => item.id === selectedLine) && selectedLine !== 'wan' ? selectedLine : '';
      const clients = node('div', 'frost-control-client-list');
      const populate = () => {
        clients.replaceChildren();
        for (const client of (data.clients || []).filter(item => !filter.value || item.group === filter.value)) {
          rows(clients, [['Client', client.name], ['Connection', client.group], ['Signal', value(client.signal, ' dBm')],
            ['Satisfaction', value(client.satisfaction, '%')], ['Investigation', data.anomalies?.find(item => item.id === client.id)?.reason || 'No reported anomaly']]);
        }
      };
      filter.addEventListener('change', populate); populate();
      detailBody.append(filter, clients);
      for (const ap of data.accessPoints || []) rows(detailBody, [['Access point', ap.name], ['State', ap.state]]);
      for (const vpn of data.vpns || []) rows(detailBody, [['VPN scope', vpn.name], ['Reported state', vpn.state]]);
      for (const note of data.limitations || []) detailText('Scope', note);
    } else {
      rows(detailBody, [['Vehicle', data.displayName], ['SOC', value(data.batterySoc, '%')], ['Range', value(data.estimatedRangeKm, ' km')],
        ['Oldest Home Assistant report / fallback update', date(data.freshness?.observedAt)],
        ['Oldest Home Assistant state update', date(data.lastStateUpdated)],
        ['Plugged in', data.pluggedIn === null ? 'Unknown' : data.pluggedIn ? 'Yes' : 'No'],
        ['Lock state', data.lockState || 'Unknown'], ['Climate', data.climateState || 'Unknown'],
        ['Cabin', value(data.cabinTemperature, ' \u00b0C', 1)], ['Target', value(data.climateTarget, ' \u00b0C', 1)],
        ['Charge complete estimate', date(data.estimatedFullAt)], ['Doors', data.doors === null ? 'Unknown' : data.doors ? 'Open warning' : 'Closed'],
        ['Windows', data.windows === null ? 'Unknown' : data.windows ? 'Open warning' : 'Closed']]);
      for (const note of data.limitations || []) detailText('Scope', note);
    }
  }
  function openDetails(selection) {
    if (selection && ['network', 'frost-awareness', 'autonomous-actions'].includes(id)) selectedLine = selection;
    if (!dialog) {
      dialog = node('dialog', 'frost-control-detail frost-native-widget');
      dialog.setAttribute('aria-label', titles[id] + ' evidence');
      const heading = node('header', 'frost-control-detail-header');
      heading.append(node('h2', '', titles[id]), button('Close', () => dialog.close()));
      detailBody = node('div', 'frost-control-detail-body');
      dialog.append(heading, detailBody);
      root.append(dialog);
      dialog.addEventListener('close', () => detailsButton.focus());
    }
    renderDetails();
    if (!dialog.open) dialog.showModal();
  }
  function scheduleRead() {
    clearTimeout(timer);
    if (destroyed || !visible || document.hidden || loading) return;
    const delay = id === 'frost-awareness'
      ? Math.max(5000, Date.parse(data.expiresAt || '') - Date.now())
      : Math.max(0, lastAttempt + 60000 - Date.now());
    if (Number.isFinite(delay)) timer = setTimeout(() => read(), delay);
  }
  async function read(regenerate = false) {
    if (destroyed || signal?.aborted || loading) return;
    lastAttempt = Date.now();
    const current = ++generation;
    const controller = new AbortController();
    requestControllers.add(controller); loading = controller;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error('Widget request timed out')), 25000);
    refresh.disabled = true; period.disabled = true;
    status.textContent = regenerate ? 'Building evidence-backed awareness...' : 'Refreshing confirmed readings...';
    root.setAttribute('aria-busy', 'true');
    try {
      let csrf = '';
      if (regenerate) {
        const response = await fetch('/api/csrf', { credentials: 'same-origin', signal: controller.signal });
        if (!response.ok) throw new Error('Refresh authorization HTTP ' + response.status);
        const payload = await response.json();
        csrf = payload.token;
        if (!csrf) throw new Error('Refresh authorization token unavailable');
      }
      const response = await fetch('/api/frost/widgets/control/' + id
        + (regenerate ? '/refresh' : id === 'ai-cost-usage' && hasPeriodPreference ? '?period=' + period.value : ''), {
        cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
        ...(regenerate ? { method: 'POST', headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, body: '{}' } : {}),
      });
      if (!response.ok) throw new Error(response.status === 401 ? 'Authentication expired; sign in again.'
        : response.status === 403 ? 'Permission denied or administrator-disabled widget.'
          : 'Verified integration data unavailable (HTTP ' + response.status + ').');
      const payload = await response.json();
      if (payload.id !== id || !payload.data || !payload.settings) throw new Error('Invalid widget snapshot');
      if (destroyed || current !== generation || controller.signal.aborted) return;
      data = payload.data; settings = payload.settings;
      if (id === 'ai-cost-usage' && !hasPeriodPreference) period.value = data.period || settings.period;
      lastRead = Date.now(); scene.pause(paused); render();
    } catch (error) {
      if (destroyed || signal?.aborted || current !== generation) return;
      root.dataset.state = 'unavailable';
      status.textContent = error.message + (Object.keys(data).length ? ' Displayed values are last known, not current.' : ' Configure sources in Admin and retry.');
      primary.textContent = Object.keys(data).length ? primary.textContent : 'Data unavailable';
      freshness.textContent = Object.keys(data).length ? 'Last known snapshot \u00b7 not current' : 'No confirmed reading';
      scene.pause(paused);
      summary.textContent = titles[id] + ': ' + status.textContent;
      console.warn('[Frost] ' + titles[id] + ' data unavailable:', error);
    } finally {
      clearTimeout(timeout); signal?.removeEventListener('abort', abort); requestControllers.delete(controller);
      if (loading === controller) loading = null;
      if (!destroyed) { refresh.disabled = false; period.disabled = false; root.setAttribute('aria-busy', 'false'); scheduleRead(); }
    }
  }
  const qualityChanged = event => {
    if (!['eco', 'balanced', 'cinematic'].includes(event.detail)) return;
    scene.quality(event.detail);
  };
  period.value = stored('frost-control-period', 'today');
  if (!['today', 'week', 'month'].includes(period.value)) period.value = 'today';
  period.addEventListener('change', () => {
    hasPeriodPreference = true; usagePath = [];
    save('frost-control-period', period.value, status); read();
  });
  window.addEventListener('snfx-visual-mode-change', qualityChanged);
  const observer = new IntersectionObserver(entries => {
    visible = entries[0].isIntersecting;
    if (!visible) clearTimeout(timer);
    else if (lastRead && (id === 'frost-awareness' ? Date.parse(data.expiresAt) <= Date.now() : Date.now() - lastRead >= 60000)) read();
    else scheduleRead();
  });
  observer.observe(root);
  const visibility = () => {
    if (document.hidden) clearTimeout(timer);
    else if (visible && lastRead && (id === 'frost-awareness' ? Date.parse(data.expiresAt) <= Date.now() : Date.now() - lastRead >= 60000)) read();
    else scheduleRead();
  };
  document.addEventListener('visibilitychange', visibility);
  let disposed = false;
  const destroy = () => {
    if (disposed) return;
    disposed = true; destroyed = true; generation++;
    clearTimeout(timer);
    for (const controller of requestControllers) controller.abort();
    observer.disconnect();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('snfx-visual-mode-change', qualityChanged);
    signal?.removeEventListener('abort', destroy);
    if (dialog?.open) dialog.close();
    scene.destroy(); root.remove();
  };
  signal?.addEventListener('abort', destroy, { once: true });
  await read();
  return { destroy, metrics: () => scene.metrics() };
}
