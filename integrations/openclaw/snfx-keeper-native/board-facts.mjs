import { createHash } from 'node:crypto';

const AREAS = [
  ['native', 'Frost / OpenClaw'],
  ['browser', 'Athena / browser / voice'],
  ['keeper', 'Keeper / data'],
  ['models', 'Models / providers'],
  ['tools', 'Tools / MCP'],
  ['workers', 'Workers'],
  ['schedules', 'Schedules'],
  ['messaging', 'Messaging / social'],
  ['infrastructure', 'Home / network / infrastructure'],
  ['work', 'Scout / work separation'],
];
const CONFIG_FIELDS = [
  ['models', 'agents.defaults.model'],
  ['models', 'agents.defaults.contextTokens'],
  ['native', 'agents.defaults.compaction.mode'],
  ['native', 'agents.defaults.compaction.midTurnPrecheck.enabled'],
  ['native', 'agents.defaults.thinkingDefault'],
  ['native', 'gateway.auth.mode'],
  ['native', 'gateway.bind'],
  ['native', 'gateway.tls.enabled'],
  ['tools', 'tools.profile'],
  ['tools', 'tools.allow'],
  ['tools', 'tools.deny'],
  ['tools', 'tools.exec.security'],
  ['tools', 'tools.exec.ask'],
  ['tools', 'tools.fs.workspaceOnly'],
  ['workers', 'agents.defaults.subagents.maxConcurrent'],
  ['workers', 'agents.defaults.subagents.maxSpawnDepth'],
  ['browser', 'browser.enabled'],
  ['browser', 'browser.headless'],
  ['browser', 'browser.evaluateEnabled'],
  ['schedules', 'cron.enabled'],
];
const hash = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value);
const cell = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
const table = (headings, rows) => [
  `| ${headings.join(' | ')} |`, `| ${headings.map(() => '---').join(' | ')} |`,
  ...rows.map(row => `| ${row.map(cell).join(' | ')} |`),
].join('\n');

function sourceError(source) {
  return source?.error || 'Not inspected; no absence, unrestricted access or healthy state is inferred.';
}

function valueAt(config, key) {
  return key.split('.').reduce((value, part) =>
    value && Object.hasOwn(value, part) ? value[part] : undefined, config);
}

export function projectRuntimeControls(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Current native configuration is unavailable');
  }
  const rows = CONFIG_FIELDS.flatMap(([area, path]) => {
    let value = valueAt(config, path);
    if (path === 'agents.defaults.model' && value && typeof value === 'object') {
      value = { primary: value.primary, ...(value.fallbacks ? { fallbacks: value.fallbacks } : {}) };
    }
    return value === undefined ? [] : [{ area, key: path, value,
      meaning: 'Declared; effective enforcement unverified.' }];
  });
  for (const [id, entry] of Object.entries(config.plugins?.entries || {})) {
    rows.push({ area: 'tools', key: `plugins.entries.${id}.enabled`,
      value: entry.enabled === undefined ? 'not explicitly set' : entry.enabled,
      meaning: 'Selected, not runtime-probed.' });
  }
  for (const [id, entry] of Object.entries(config.channels || {})) {
    if (entry && typeof entry === 'object' && typeof entry.enabled === 'boolean') {
      rows.push({ area: 'messaging', key: `channels.${id}.enabled`, value: entry.enabled,
        meaning: 'Enabled setting; not a delivery check.' });
    }
  }
  const primary = typeof config.agents?.defaults?.model === 'string'
    ? config.agents.defaults.model : config.agents?.defaults?.model?.primary;
  for (const [providerId, provider] of Object.entries(config.models?.providers || {})) {
    for (const model of provider.models || []) {
      if (`${providerId}/${model.id}` !== primary) continue;
      for (const field of ['contextTokens', 'contextWindow', 'maxTokens']) {
        if (typeof model[field] === 'number') rows.push({
          area: 'models', key: `models.providers.${providerId}.models.${model.id}.${field}`,
          value: model[field], meaning: 'Declared limit, not resolved budget/health.',
        });
      }
    }
  }
  return rows;
}

function guidanceRows(source) {
  if (typeof source?.text !== 'string' || !source.text.trim()) {
    throw new Error('Current FROST guidance is unavailable');
  }
  let heading = 'Current native guidance';
  return source.text.split(/\r?\n\s*\r?\n/).flatMap(paragraph => {
    const lines = paragraph.trim().split(/\r?\n/);
    const rows = [];
    for (const line of lines) {
      const match = line.match(/^#{1,6}\s+(.+)/);
      if (match) heading = match[1];
      else if (line.trim()) rows.push({ heading, text: line });
    }
    return rows;
  });
}

function checkedSource(source, name, validate) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error(`Missing ${name} source outcome`);
  }
  if (source.error) {
    if (typeof source.error !== 'string' || !source.error.trim()) throw new Error(`Invalid ${name} error`);
    return;
  }
  if (!Number.isFinite(Date.parse(source.observed_at)) || !validate(source.value)) {
    throw new Error(`Invalid ${name} source evidence`);
  }
}

function section(id, label, source) {
  return { id, label, source: source.source,
    state: source.error ? 'error' : 'available',
    detail: source.error ? source.error : source.scope,
    ...(source.error ? {} : { observed_at: source.observed_at }) };
}

export function buildKeeperBoardFacts(sources, { now = Date.now() } = {}) {
  const asOf = new Date(now).toISOString();
  for (const [name, validate] of [
    ['configuration', Array.isArray],
    ['guidance', value => typeof value?.text === 'string' && !!value.text.trim()],
    ['capabilities', value => value?.capabilities && typeof value.capabilities === 'object'],
    ['observations', value => Array.isArray(value?.observations) && value.retrieval === 'keyword'
      && value.observations.every(record => record && typeof record === 'object'
        && ['id', 'entity_id', 'predicate', 'status'].every(key => typeof record[key] === 'string' && record[key])
        && Object.hasOwn(record, 'value') && Number.isFinite(Date.parse(record.observed_at)))],
    ['infrastructure', value => Array.isArray(value?.sections) && Array.isArray(value?.kpis)],
  ]) {
    checkedSource(sources[name], name, validate);
    if (Date.parse(sources[name].observed_at) > now) throw new Error(`${name} observation is in the future`);
    if (typeof sources[name].source !== 'string' || !sources[name].source
        || typeof sources[name].scope !== 'string' || !sources[name].scope) {
      throw new Error(`${name} requires source identity and scope`);
    }
  }
  const configRows = sources.configuration.error ? [] : sources.configuration.value;
  const rows = configRows.map(row => [
    AREAS.find(([id]) => id === row.area)?.[1] || row.area,
    `${row.key} = ${json(row.value)}`, row.meaning, 'Unattributed', 'C1',
  ]);
  if (!sources.guidance.error) {
    for (const row of guidanceRows(sources.guidance.value)) {
      rows.push([row.heading, row.text, 'Declared guidance', 'Unattributed', 'G1']);
    }
  }
  const observedControls = rows.length;
  for (const [id, label] of AREAS) {
    if (!configRows.some(row => row.area === id)) rows.push([
      label, 'Unknown / uninspected', 'No absence or unrestricted access inferred',
      'No current configuration evidence for this area', sources.configuration.observed_at || 'not observed',
    ]);
  }
  const sections = Object.entries({
    configuration: 'Native configuration', guidance: 'Current declared guidance',
    capabilities: 'Keeper feature declarations', observations: 'Remembered Keeper records',
    infrastructure: 'Configured infrastructure evidence',
  }).map(([id, label]) => section(id, label, sources[id]));
  const coverage = [
    '# Data, Models & Governance', '', `Snapshot observed at ${asOf}.`,
    'Configuration and guidance are declarations, not proof of enforcement, performance, recovery or live provider health.',
    `C1: current native configuration; read at ${sources.configuration.observed_at || 'not observed'}.`,
    `G1: current workspace FROST.md; read at ${sources.guidance.observed_at || 'not observed'}.`,
    'These sources do not establish who originally set each rule. Full read scope and failures are listed below.',
    '', '## Observed controls and declared guidance', '',
    table(['Area', 'Current rule or guideline', 'Everyday impact / evidence limits', 'Why / who set it', 'Evidence / last checked'], rows),
    ...(sources.guidance.error ? [] : ['', `FROST.md source SHA-256: ${hash(sources.guidance.value.text)}`]),
    '', '## Keeper capabilities', '',
    sources.capabilities.error ? sourceError(sources.capabilities)
      : table(['Source field', 'Returned value'], Object.entries(sources.capabilities.value.capabilities)
        .map(([key, value]) => [key, json(value)])),
    '', '## Configured infrastructure sources', '',
    sources.infrastructure.error ? sourceError(sources.infrastructure)
      : table(['Source ID', 'Label', 'State', 'Original observation', 'Returned scope / detail'],
        sources.infrastructure.value.sections.map(s => [s.id, s.label, s.state, s.observed_at, s.detail])),
    ...(sources.infrastructure.error ? [] : ['', table(
      ['KPI ID', 'Label', 'Returned value', 'Unit', 'Original measurement', 'Returned status'],
      sources.infrastructure.value.kpis.map(kpi =>
        [kpi.id, kpi.label, json(kpi.value), kpi.unit, kpi.measured_at, kpi.status]))]),
    '', '## Source coverage and unknowns', '',
    table(['Source', 'Read state', 'Scope / actual failure', 'Observed at'],
      sections.map(s => [s.source, s.state, s.detail, s.observed_at || 'not observed'])),
    '', 'Schedules were not inventoried. No estate-wide automation count or last-run result is asserted.',
    'Changes since a previous source snapshot are unknown; earlier boards are not a fresh baseline.',
  ].join('\n');
  const observations = sources.observations.error ? [] : sources.observations.value.observations;
  const recordRows = observations.map(record => [
    record.id, record.entity_id, record.predicate, json(record.value), record.status,
    record.kind, record.target_id, record.revision, record.reason,
    `${record.source?.system ?? record.source_system ?? ''}:${record.source?.key ?? record.source_key ?? ''}`,
    record.observed_at, record.recorded_at, record.valid_from,
    record.valid_until ?? 'no expiry supplied', record.validity,
  ]);
  const browser = [
    '# Knowledge Source Browser', '', `Snapshot observed at ${asOf}.`,
    'These are returned Keeper observations, not live device state or evidence of connector health.',
    '', `Scope: ${sources.observations.scope}`,
    sources.observations.error ? sourceError(sources.observations)
      : `Returned records: ${observations.length}. Retrieval: keyword; no similarity score is supplied.`,
    '', table(['Record ID', 'Entity ID', 'Predicate', 'Exact returned value', 'Status',
      'Kind', 'Target ID', 'Revision', 'Reason', 'Source identity',
      'Source observation', 'Recorded at', 'Valid from', 'Valid until', 'Returned validity'], recordRows),
    '', '## Coverage limits', '',
    'This bounded read does not enumerate the complete knowledge store. No unqueried source is declared empty.',
    'No manufacturer, model, capacity, RAID level, health, timestamp or score is filled from memory.',
  ].join('\n');
  const failed = sections.filter(s => s.state === 'error');
  const areas = AREAS.map(([id, label]) => {
    const declarations = configRows.filter(row => row.area === id);
    return { id: `area-${id}`, label, source: sources.configuration.source,
      state: declarations.length ? 'available' : 'unavailable',
      detail: declarations.length
        ? `${declarations.length} current configuration declarations; complete values and evidence limits are in the register. Guidance is listed separately; enforcement is unverified.`
        : 'No configuration evidence inspected for this area; not evidence of absence or unrestricted access.',
      ...(declarations.length ? { observed_at: sources.configuration.observed_at } : {}) };
  });
  const executive = headline => ({ schema_version: 1, headline, as_of: asOf,
    stale_after: new Date(now + 24 * 60 * 60 * 1000).toISOString(), source_sections: sections });
  const boards = [
    { persona: 'keeper', boardId: 'source-coverage', title: 'Data, Models & Governance',
      summary: 'Source-generated current declarations and bounded evidence; uninspected enforcement and estate coverage remain unknown.',
      body_md: coverage, executive: {
        ...executive(`${observedControls} observed configuration/guidance rows; ${failed.length} source-read errors; estate coverage remains partial`),
        source_sections: [...sections, ...areas],
      } },
    { persona: 'keeper', boardId: 'knowledge-browser', title: 'Knowledge Source Browser',
      summary: sources.observations.error ? 'Remembered records unavailable; the actual source failure is retained, not an empty-store result.'
        : `${observations.length} returned remembered records in a bounded keyword read; not live connector state.`,
      body_md: browser, executive: executive(sources.observations.error
        ? 'Keeper records unavailable; actual source failure retained'
        : `${observations.length} returned Keeper records; source values retained without inferred fields`) },
  ];
  for (const board of boards) {
    if (board.body_md.length > 17000) throw new Error(`${board.boardId} factual register exceeds the publication budget; no records were silently dropped`);
  }
  return { schema_version: 1, as_of: asOf, boards, facts_sha256: hash(json(boards)),
    review: { controls: sources.configuration.error && sources.guidance.error ? null : observedControls,
      records: sources.observations.error ? null : observations.length, source_sections: sections,
      refresh_status: failed.length === sections.length ? 'blocked' : 'partial',
      limits: 'Partial source coverage. AI interpretation is separate and is not verified factual evidence.' } };
}
