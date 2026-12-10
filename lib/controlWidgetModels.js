'use strict';

const IDS = ['frost-awareness', 'autonomous-actions', 'ai-cost-usage', 'network', 'audi'];
const DOMAINS = ['calendar', 'communication', 'work', 'knowledge', 'infrastructure', 'home', 'energy', 'vehicle', 'security'];
const VEHICLE_FIELDS = ['batterySoc', 'estimatedRangeKm', 'pluggedIn', 'charging', 'chargingPowerKw',
  'estimatedFullAt', 'lockState', 'climateState', 'cabinTemperature', 'climateTarget', 'doors', 'windows', 'chargePort'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 300) => typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const iso = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const timestamp = (value, now) => {
  const result = iso(value);
  return result && Date.parse(result) <= now + 60000 ? result : null;
};

function controlWidgetSettings(value = {}) {
  if (!object(value) || Object.keys(value).some(key => !['quality', 'period', 'staleSeconds', 'currency', 'budgets', 'vehicleMapping'].includes(key))) {
    throw new Error('Unsupported control widget settings');
  }
  const result = {
    quality: value.quality ?? 'balanced', period: value.period ?? 'today',
    staleSeconds: value.staleSeconds ?? 900, currency: value.currency ?? 'USD',
    budgets: {}, vehicleMapping: {},
  };
  if (!['eco', 'balanced', 'cinematic'].includes(result.quality)
      || !['today', 'week', 'month'].includes(result.period)
      || !Number.isInteger(result.staleSeconds) || result.staleSeconds < 60 || result.staleSeconds > 86400
      || !/^[A-Z]{3}$/.test(result.currency)) throw new Error('Invalid quality, period, freshness or currency');
  try { new Intl.NumberFormat('en', { style: 'currency', currency: result.currency }); }
  catch { throw new Error('Invalid currency'); }
  if (value.budgets !== undefined && !object(value.budgets)) throw new Error('Budgets must be an object');
  for (const [period, amount] of Object.entries(value.budgets || {})) {
    if (!['today', 'week', 'month'].includes(period) || number(amount) === null || amount <= 0) throw new Error('Budget must be a positive amount for today, week or month');
    result.budgets[period] = amount;
  }
  if (value.vehicleMapping !== undefined && !object(value.vehicleMapping)) throw new Error('Vehicle mapping must be an object');
  for (const [field, entity] of Object.entries(value.vehicleMapping || {})) {
    if (!VEHICLE_FIELDS.includes(field) || typeof entity !== 'string'
        || !/^(?:sensor|binary_sensor|lock|climate)\.[a-z0-9_]{1,200}$/.test(entity)) throw new Error('Invalid vehicle field or entity');
    result.vehicleMapping[field] = entity;
  }
  return result;
}

function freshness(value, now, staleSeconds = 900) {
  const at = timestamp(value, now);
  return { observedAt: at, state: !at ? 'unavailable' : now - Date.parse(at) >= staleSeconds * 1000 ? 'stale' : 'current' };
}

function meaningfulActions(rows, now = Date.now()) {
  if (!Array.isArray(rows)) throw new Error('Action evidence must be a list');
  const actions = [];
  for (const row of rows) {
    const receipt = row.receipt;
    // Operator-requested work and mere task completion are not autonomous effects.
    if (!object(receipt) || !row.id || !text(row.item_label || receipt.title)
        || receipt.autonomous !== true || !text(receipt.trigger)
        || !Array.isArray(receipt.evidenceRefs) || !receipt.evidenceRefs.some(ref => text(ref))
        || receipt.tools !== undefined && !Array.isArray(receipt.tools)
        || receipt.relatedActionIds !== undefined && !Array.isArray(receipt.relatedActionIds)
        || !['completed', 'failed', 'running', 'needs_approval', 'reverted'].includes(row.status)
        || !timestamp(row.updated_at || row.requested_at, now)) continue;
    if (!Array.isArray(receipt.changes) || !receipt.changes.some(change => text(change))) {
      if (!['failed', 'needs_approval', 'running'].includes(row.status)) continue;
      if (receipt.meaningful !== true) continue;
    }
    const reversible = typeof receipt.reversible === 'boolean' ? receipt.reversible : null;
    actions.push({
      id: String(row.id), title: text(row.item_label || receipt.title), summary: text(receipt.summary, 1000),
      timestamp: iso(row.updated_at || row.requested_at), trigger: text(receipt.trigger),
      agent: text(row.agent_key), tools: (receipt.tools || []).filter(v => typeof v === 'string').slice(0, 20).map(v => text(v)),
      domain: text(receipt.domain) || 'automation', status: row.status,
      significance: Math.min(1, number(receipt.significance) ?? .5), reversible,
      reversalDeadline: reversible === true ? iso(receipt.reversalDeadline) : null,
      irreversibleReason: reversible === false ? text(receipt.irreversibleReason) : null,
      requiresApproval: row.status === 'needs_approval', approvalStatus: text(receipt.approvalStatus) || null,
      outcome: text(receipt.outcome || receipt.summary), error: text(row.error),
      evidenceRefs: receipt.evidenceRefs.filter(v => typeof v === 'string').slice(0, 20).map(v => text(v)),
      relatedActionIds: (receipt.relatedActionIds || []).filter(v => typeof v === 'string').slice(0, 10),
    });
  }
  return actions.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 10);
}

function buildAwareness(observations, now, staleSeconds = 900) {
  const seen = new Set();
  const evidence = observations.filter(item => {
    if (!object(item) || !text(item.id) || seen.has(item.id) || !text(item.text)
        || !DOMAINS.includes(item.domain) || !timestamp(item.observedAt, now)) return false;
    seen.add(item.id);
    return true;
  }).map(item => ({
    id: text(item.id), text: text(item.text), domain: item.domain,
    source: text(item.source), observedAt: iso(item.observedAt),
    validUntil: iso(item.validUntil) || new Date(Date.parse(item.observedAt) + staleSeconds * 1000).toISOString(),
    severity: ['attention', 'critical'].includes(item.severity) ? item.severity : 'normal',
    type: ['fact', 'inference', 'forecast', 'recommendation'].includes(item.type) ? item.type : 'fact',
    confidence: Math.min(1, number(item.confidence) ?? 1),
  }));
  const current = evidence.filter(item => Date.parse(item.validUntil) > now);
  const staleDomains = [...new Set(evidence.filter(item => Date.parse(item.validUntil) <= now).map(item => item.domain))];
  const contributingDomains = [...new Set(current.map(item => item.domain))];
  const missingDomains = DOMAINS.filter(domain => !contributingDomains.includes(domain));
  const rank = { critical: 2, attention: 1, normal: 0 };
  current.sort((a, b) => rank[b.severity] - rank[a.severity] || Date.parse(b.observedAt) - Date.parse(a.observedAt));
  const briefingLines = current.slice(0, 5).map(item => ({
    id: item.id, text: item.text, type: item.type, importance: rank[item.severity] / 2,
    confidence: item.confidence, domains: [item.domain], evidenceRefs: [item.id], validUntil: item.validUntil,
  }));
  while (briefingLines.length < 4) {
    const domain = missingDomains[briefingLines.filter(item => !item.evidenceRefs.length).length];
    briefingLines.push({ id: 'gap-' + domain, text: domain.charAt(0).toUpperCase() + domain.slice(1) + ' context is unavailable.',
      type: 'fact', importance: 0, confidence: 1, domains: [domain], evidenceRefs: [], validUntil: new Date(now + 300000).toISOString() });
  }
  if (missingDomains.length && briefingLines.length < 6) briefingLines.push({
    id: 'coverage', text: 'Awareness is partial; unavailable sources have not been assessed.', type: 'fact',
    importance: 0, confidence: 1, domains: missingDomains, evidenceRefs: [], validUntil: new Date(now + 300000).toISOString(),
  });
  const urgent = current.filter(item => item.severity !== 'normal');
  const overallState = urgent.some(item => item.severity === 'critical') ? 'critical'
    : urgent.length ? 'attention' : missingDomains.length ? 'partial' : 'normal';
  const expiresAt = new Date(Math.min(now + 300000, ...current.map(item => Date.parse(item.validUntil)))).toISOString();
  return { generatedAt: new Date(now).toISOString(), expiresAt, overallState,
    confidence: current.length ? Math.min(...current.map(item => item.confidence)) : null,
    dominantContext: current[0]?.domain || null, briefingLines,
    conclusion: urgent.length ? `${urgent.length} EVIDENCED ITEMS NEED ATTENTION`
      : missingDomains.length ? 'PARTIAL AWARENESS' : 'NO EVIDENCE OF URGENT ISSUES',
    contributingDomains, missingDomains, staleDomains, evidence };
}

function validateAwareness(value) {
  if (!object(value) || !['normal', 'attention', 'critical', 'partial'].includes(value.overallState)
      || !iso(value.generatedAt) || !iso(value.expiresAt) || !Array.isArray(value.evidence)
      || !Array.isArray(value.briefingLines) || value.briefingLines.length < 4 || value.briefingLines.length > 6) {
    throw new Error('Invalid awareness structure');
  }
  const refs = new Map(value.evidence.map(item => [item.id, item]));
  for (const line of value.briefingLines) {
    if (!text(line.text) || !['fact', 'inference', 'forecast', 'recommendation'].includes(line.type)
        || !Array.isArray(line.evidenceRefs) || !Array.isArray(line.domains) || !iso(line.validUntil)
        || line.evidenceRefs.some(ref => !refs.has(ref))) throw new Error('Awareness statement lacks evidence');
    if (line.evidenceRefs.length) {
      if (!line.evidenceRefs.some(ref => refs.get(ref).text === line.text)) throw new Error('Awareness statement differs from evidence');
    } else if (!line.id.startsWith('gap-') && line.id !== 'coverage') throw new Error('Unsupported awareness statement');
  }
  const rebuilt = buildAwareness(value.evidence, Date.parse(value.generatedAt));
  for (const key of ['overallState', 'conclusion', 'briefingLines', 'missingDomains', 'expiresAt']) {
    if (JSON.stringify(value[key]) !== JSON.stringify(rebuilt[key])) throw new Error('Awareness claims do not match source evidence');
  }
  return value;
}

function periodWindow(period, now) {
  if (!['today', 'week', 'month'].includes(period)) throw new Error('Unknown usage period');
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  if (period === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  if (period === 'month') start.setUTCDate(1);
  return { start: start.toISOString(), end: new Date(now).toISOString() };
}

function budgetState(cost, budget) {
  if (number(cost) === null || number(budget) === null || budget <= 0) return 'neutral';
  const ratio = cost / budget;
  return ratio >= .9 ? 'critical' : ratio >= .7 ? 'attention' : 'normal';
}

function nativeUsage(snapshot, period, settings, now) {
  if (!object(snapshot) || !Array.isArray(snapshot.sessions) || !object(snapshot.totals)
      || snapshot.sessions.length > 1000) throw new Error('Invalid native usage snapshot');
  const metrics = ['tokens', 'inputTokens', 'outputTokens', 'cachedTokens', 'cost', 'requests'];
  const { start, end } = periodWindow(period, now);
  if (snapshot.startDate !== start.slice(0, 10) || snapshot.endDate !== end.slice(0, 10)
      || number(snapshot.updatedAt) === null || snapshot.updatedAt > now + 60000) throw new Error('Native usage report has an unverified period or timestamp');
  const normalize = value => ({
    tokens: number(value.totalTokens), inputTokens: number(value.input), outputTokens: number(value.output),
    cachedTokens: number(value.cacheRead), cost: value.usageReport?.state === 'unavailable' || number(value.missingCostEntries) > 0
      ? null : number(value.totalCost), requests: null,
  });
  const records = snapshot.sessions.flatMap(session => {
    if (!text(session.key, 200) || session.usage !== null && !object(session.usage)) throw new Error('Invalid usage session');
    const id = text(session.sessionId || session.key, 200);
    const agent = text(session.agentId) || 'unreported';
    if (session.usage === null) return [{ id, provider: 'unreported', model: 'unreported', agent, ...normalize({}), computing: true }];
    if (Array.isArray(session.usage.modelUsage) && session.usage.modelUsage.length) {
      if (session.usage.modelUsage.length > 200) throw new Error('Usage model breakdown exceeds limit');
      return session.usage.modelUsage.map(entry => {
        if (!object(entry) || !object(entry.totals)) throw new Error('Invalid usage model breakdown');
        return { id, provider: text(entry.provider) || 'unreported', model: text(entry.model) || 'unreported', agent,
          ...normalize(entry.totals), usageEntries: number(entry.count) };
      });
    }
    return [{ id, provider: 'unreported', model: 'unreported', agent, ...normalize(session.usage) }];
  });
  const totals = normalize(snapshot.totals);
  const group = key => {
    const groups = new Map();
    for (const record of records) {
      const id = record[key];
      if (!groups.has(id)) groups.set(id, { id, records: [], ...Object.fromEntries(metrics.map(metric => [metric, 0])) });
      const entry = groups.get(id);
      entry.records.push(record.id);
      for (const metric of metrics) entry[metric] = entry[metric] === null || record[metric] === null ? null : entry[metric] + record[metric];
    }
    return [...groups.values()];
  };
  const aggregate = (name, key) => {
    const entries = snapshot.aggregates?.[name];
    if (entries === undefined) return group(key === 'agentId' ? 'agent' : key);
    if (!Array.isArray(entries) || entries.length > 2000 || entries.some(entry => !object(entry) || !object(entry.totals))) {
      throw new Error('Invalid native usage aggregates');
    }
    return entries.map(entry => ({ id: text(entry[key]) || 'unreported', ...normalize(entry.totals) }));
  };
  const partial = Boolean(snapshot.partial || snapshot.totals.usageReport?.state === 'unavailable'
    || snapshot.sessions.some(session => session.usage === null || session.computing === true || session.usage?.usageReport?.state === 'unavailable'
    || session.usage?.refreshing === true) || ['partial', 'stale', 'refreshing', 'unavailable'].includes(snapshot.cacheStatus?.status)
    || number(snapshot.cacheStatus?.pendingFiles) > 0 || number(snapshot.cacheStatus?.staleFiles) > 0);
  const checkedAt = new Date(now).toISOString();
  const reportComputedAt = new Date(snapshot.updatedAt).toISOString();
  // A revision-validated native cache can confirm an unchanged, older report.
  const confirmedAt = !partial && snapshot.cacheStatus?.status === 'fresh' ? checkedAt : null;
  const dataFreshness = freshness(confirmedAt || reportComputedAt, now, settings.staleSeconds);
  if (partial) dataFreshness.state = snapshot.cacheStatus?.status === 'stale' ? 'stale' : 'unavailable';
  const completeCurrent = !partial && dataFreshness.state === 'current';
  const latency = snapshot.aggregates?.latency;
  const latencyStats = object(latency) && Number.isInteger(latency.count) && latency.count > 0
    && ['avgMs', 'p95Ms', 'minMs', 'maxMs'].every(key => number(latency[key]) !== null)
    && latency.minMs <= latency.avgMs && latency.avgMs <= latency.maxMs
    && latency.minMs <= latency.p95Ms && latency.p95Ms <= latency.maxMs
    ? Object.fromEntries(['count', 'avgMs', 'p95Ms', 'minMs', 'maxMs'].map(key => [key, latency[key]])) : null;
  const budget = settings.currency === 'USD' ? settings.budgets[period] || null : null;
  const elapsedDays = (now - Date.parse(start)) / 86400000;
  const monthDays = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 0)).getUTCDate();
  return { period, windowStart: start, windowEnd: end, timezone: 'UTC', totals, records,
    providers: aggregate('byProvider', 'provider'), models: aggregate('byModel', 'model'), agents: aggregate('byAgent', 'agentId'), currency: 'USD',
    partial, knownCostSubtotal: number(snapshot.totals.totalCost), missingCostEntries: number(snapshot.totals.missingCostEntries),
    toolCalls: number(snapshot.aggregates?.tools?.totalCalls),
    assistantMessages: number(snapshot.aggregates?.messages?.assistant),
    errors: number(snapshot.aggregates?.messages?.errors), latency: latencyStats,
    localCloudSplit: null, budget, budgetState: completeCurrent ? budgetState(totals.cost, budget) : 'neutral',
    forecast: completeCurrent && period === 'month' && elapsedDays >= 1 && totals.cost !== null
      ? { cost: totals.cost / elapsedDays * monthDays, estimated: true, basis: 'Linear elapsed UTC month; not a billing prediction' } : null,
    anomalies: [], checkedAt, reportComputedAt, confirmedAt, dataFreshness,
    rateAssumptions: ['Native totalCost is an estimated model-rate cost, not provider billing.',
      'Unreported model/provider dimensions remain unreported; session totals are not request-level receipts.',
      'Tool calls and assistant messages are native aggregate counts, not provider API request counts.',
      'Response latency is the native session metric, not provider-only inference time.',
      ...(partial ? ['Native usage is incomplete or still computing. Displayed totals are known subtotals; no forecast or budget-health conclusion is made.'] : []),
      ...(number(snapshot.totals.missingCostEntries) > 0 ? ['Some usage entries lack cost evidence. Complete cost and forecast are unavailable.'] : []),
      'Local/cloud classification, electricity cost and comparable avoided cost are unavailable.',
      ...(snapshot.sessions.length >= 1000 ? ['Session detail reached the 1,000-entry limit; details may be incomplete.'] : []),
      ...(settings.currency !== 'USD' ? ['Budgets use a different currency; no conversion or budget warning is applied.'] : [])] };
}

function networkSnapshot(receipts, now, staleSeconds) {
  const reads = new Map();
  for (const { operation, receipt } of receipts) {
    const source = receipt?.output?.structuredContent;
    if (receipt?.ok !== true || receipt.toolName !== 'unifi_network__read' || receipt.source !== 'plugin'
        || receipt.output.isError === true || source?.source !== 'unifi-direct' || source.domain !== 'network'
        || source.operation !== operation || !timestamp(source.observedAt, now) || !object(source.data)) throw new Error('Unverified network receipt');
    if (operation !== 'health' && (!Array.isArray(source.data.items) || source.data.items.length > 200
        || !Number.isInteger(source.data.count) || source.data.count < source.data.items.length
        || typeof source.data.truncated !== 'boolean')) throw new Error('Invalid network inventory');
    reads.set(operation, source);
  }
  const health = reads.get('health');
  if (!Array.isArray(health?.data.subsystems)) throw new Error('Network health unavailable');
  const subsystems = health.data.subsystems;
  if (subsystems.some(item => !['wan', 'lan', 'wlan', 'vpn', 'www'].includes(item.subsystem)
      || !['ok', 'warning', 'error', 'unknown'].includes(item.status))) throw new Error('Invalid network health');
  const status = subsystem => subsystems.find(item => item.subsystem === subsystem)?.status || 'unknown';
  const wan = subsystems.find(item => item.subsystem === 'wan');
  const internet = subsystems.find(item => item.subsystem === 'www');
  const bytesToMbps = value => number(value) === null ? null : value * 8 / 1000000;
  const devices = (reads.get('devices')?.data.items || []).map(item => ({
    id: text(item._id), name: text(item.name) || 'Unnamed device', kind: text(item.type),
    state: number(item.state) === 1 ? 'connected' : number(item.state) === 0 ? 'disconnected' : 'unknown',
  }));
  const clients = (reads.get('clients')?.data.items || []).map(item => ({
    id: text(item._id), name: text(item.name || item.hostname) || 'Unrecognized client',
    group: item.is_guest === true ? 'guests' : item.is_wired === true ? 'wired' : item.is_wired === false ? 'wireless' : 'unreported',
    signal: typeof item.signal === 'number' && Number.isFinite(item.signal) ? item.signal : null,
    satisfaction: number(item.satisfaction), unrecognized: !text(item.name || item.hostname),
  }));
  return { wan: { state: status('wan'), latencyMs: number(internet?.latency), jitterMs: null, packetLoss: null },
    gateway: devices.find(item => ['udm', 'ugw'].includes(item.kind)) || null,
    segments: (reads.get('networks')?.data.items || []).map(item => ({ id: text(item._id), name: text(item.name), vlan: number(item.vlan) })),
    accessPoints: devices.filter(item => item.kind === 'uap'), devices, clients,
    deviceGroups: ['wired', 'wireless', 'guests', 'unreported'].map(id => ({ id, count: clients.filter(item => item.group === id).length })),
    vpns: [{ id: 'vpn-health', state: status('vpn'), name: 'Controller VPN subsystem' }],
    throughput: { downloadMbps: bytesToMbps(wan?.['rx_bytes-r']), uploadMbps: bytesToMbps(wan?.['tx_bytes-r']) }, links: [], history: [],
    anomalies: clients.filter(item => item.unrecognized || item.satisfaction !== null && item.satisfaction < 60).map(item => ({
      id: item.id, reason: item.unrecognized ? 'Unrecognized name; identification suggested' : 'Degraded client satisfaction',
    })),
    freshness: freshness([...reads.values()].map(item => item.observedAt).sort()[0], now, staleSeconds),
    partial: [...reads.values()].some(item => item.data.truncated === true) || reads.size < 4,
    limitations: ['Topology groups observed clients by connection type; segment membership and physical coverage are not reported.',
      'WAN rates use controller rx_bytes-r/tx_bytes-r in bytes per second converted to decimal Mbps; latency uses the www subsystem in milliseconds. Missing fields remain unavailable.',
      'Jitter, packet loss, DNS and connection history are not supplied by these reads. Speed-test results and byte totals are not live traffic. No traffic is simulated.',
      'Device/network mutations are not enabled by this read-only widget.'] };
}

function vehicleSnapshot(states, mapping, now, staleSeconds) {
  const fields = {}, observations = [], stateUpdates = [], missingFields = [];
  for (const field of VEHICLE_FIELDS) {
    const entity = states.get(mapping[field]);
    const reportedAt = typeof entity?.last_reported === 'string'
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(entity.last_reported)
      ? timestamp(entity.last_reported, now) : null;
    const at = reportedAt && Date.parse(reportedAt) <= now ? reportedAt : timestamp(entity?.last_updated, now);
    const available = entity && !['unknown', 'unavailable', ''].includes(entity.state) && at;
    const state = available ? entity.state : null;
    const climateTemperature = mapping[field]?.startsWith('climate.')
      && ['cabinTemperature', 'climateTarget'].includes(field);
    const unit = climateTemperature ? entity?.attributes?.temperature_unit : entity?.attributes?.unit_of_measurement;
    let value = null;
    if (['batterySoc', 'estimatedRangeKm', 'chargingPowerKw', 'cabinTemperature', 'climateTarget'].includes(field)) {
      const units = {
        batterySoc: { '%': value => value },
        estimatedRangeKm: { km: value => value, mi: value => value * 1.609344, m: value => value / 1000 },
        chargingPowerKw: { kW: value => value, W: value => value / 1000 },
        cabinTemperature: { '\u00b0C': value => value, '\u00b0F': value => (value - 32) * 5 / 9 },
        climateTarget: { '\u00b0C': value => value, '\u00b0F': value => (value - 32) * 5 / 9 },
      };
      const reading = climateTemperature ? entity?.attributes?.[field === 'climateTarget' ? 'temperature' : 'current_temperature'] : state;
      const parsed = state !== null && reading !== null && reading !== undefined
        && (!climateTemperature || typeof reading === 'number') && String(reading).trim() !== '' ? Number(reading) : NaN;
      value = Number.isFinite(parsed) && Object.hasOwn(units[field], unit) ? units[field][unit](parsed) : null;
      if (field === 'batterySoc' && (value < 0 || value > 100)) value = null;
      if (['estimatedRangeKm', 'chargingPowerKw'].includes(field) && value < 0) value = null;
    } else if (['pluggedIn', 'charging', 'doors', 'windows', 'chargePort'].includes(field)) {
      value = ['on', 'off'].includes(state) ? state === 'on' : null;
      if (field === 'charging' && state === 'notReadyForCharging') value = false;
    } else if (field === 'lockState') value = ['locked', 'unlocked'].includes(state) ? state : null;
    else if (field === 'climateState') value = ['off', 'heat', 'cool', 'auto', 'heat_cool'].includes(state) ? state : null;
    else if (field === 'estimatedFullAt') value = iso(state);
    fields[field] = value;
    if (value !== null) {
      observations.push(at);
      const updatedAt = timestamp(entity?.last_updated, now);
      if (updatedAt) stateUpdates.push(updatedAt);
    }
    else missingFields.push(field);
  }
  const lastUpdated = observations.length ? observations.sort()[0] : null;
  return { displayName: 'Car', vehicleId: null, lastUpdated,
    lastStateUpdated: stateUpdates.length ? stateUpdates.sort()[0] : null,
    freshness: freshness(lastUpdated, now, staleSeconds),
    setupRequired: !Object.keys(mapping).length ? 'Vehicle entities are not mapped. Configure Car vehicleMapping in Admin using existing Home Assistant entities.' : null,
    connectivity: lastUpdated ? 'observed' : 'unavailable', ...fields, missingFields,
    locationCategory: null, energySourceMix: null, availableActions: [], pendingCommands: [], recentCommands: [],
    limitations: ['Abstract electric SUV, not licensed manufacturer geometry.', 'Read-only mapped Home Assistant states; vehicle command authority and acknowledgement are unavailable.',
      'Freshness uses the oldest valid field report to Home Assistant, falling back to its last update. Neither a Home Assistant report nor a widget read proves a new on-vehicle or manufacturer measurement.',
      'Exact location and arbitrary entity attributes are never projected. Unknown fields are not confirmed states.'] };
}

module.exports = { IDS, DOMAINS, VEHICLE_FIELDS, controlWidgetSettings, freshness, meaningfulActions, buildAwareness,
  validateAwareness, periodWindow, budgetState, nativeUsage, networkSnapshot, vehicleSnapshot };
