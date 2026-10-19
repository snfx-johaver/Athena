'use strict';

const ITEM_TYPES = new Set(['task', 'issue', 'risk', 'blocker', 'decision', 'approval']);
const ITEM_STATUSES = new Set([
  'open', 'in_progress', 'blocked', 'waiting', 'overdue', 'done', 'dismissed',
]);
const PRIORITIES = new Set(['critical', 'high', 'medium', 'low']);
const KPI_STATUSES = new Set(['good', 'watch', 'bad', 'neutral']);
const LINK_TYPES = new Set(['source', 'issue', 'pull_request', 'task', 'document', 'board']);
const PROCESS_NARRATION = /\b(?:bottom line|today(?:'s)? summary|acting agent|supporting agents?|schema|audit (?:loop|mechanics?)|how (?:this|the) (?:board|process) works?|publication held|run cutoff|source identities?|reconciled privately|no business action)\b/i;

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value, max) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function stableId(value) {
  const id = boundedText(value, 120);
  return /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(id) ? id : '';
}

function safeUrl(value) {
  const input = String(value || '').trim();
  if (!input || input.length > 1000 || /[\u0000-\u001f\u007f]/.test(input)) return '';
  if (/^\/(?!\/)[^\s]*$/.test(input)) return input;
  try {
    const url = new URL(input);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : '';
  } catch {
    return '';
  }
}

function isoDate(value, { dateOnly = false } = {}) {
  const input = String(value || '').trim();
  if (!input) return '';
  if (dateOnly && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const parsed = new Date(`${input}T00:00:00.000Z`);
    return Number.isNaN(parsed.getTime()) ? '' : input;
  }
  const parsed = new Date(input);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function unknownKeys(raw, allowed) {
  return Object.keys(raw).filter(key => !allowed.has(key));
}

function normaliseItem(raw) {
  if (!plainObject(raw)) return { error: 'Each executive item must be an object' };
  const allowed = new Set([
    'id', 'type', 'title', 'detail', 'status', 'owner', 'due_date', 'dueDate',
    'priority', 'url', 'action_id', 'actionId',
  ]);
  const extra = unknownKeys(raw, allowed);
  if (extra.length) return { error: `Executive item has unknown field: ${extra[0]}` };
  const id = stableId(raw.id);
  const type = boundedText(raw.type, 30).toLowerCase();
  const title = boundedText(raw.title, 300);
  const status = boundedText(raw.status || 'open', 30).toLowerCase();
  const priority = boundedText(raw.priority || 'medium', 20).toLowerCase();
  if (!id) return { error: 'Each executive item requires a stable id' };
  if (!ITEM_TYPES.has(type)) return { error: `Executive item ${id} has an invalid type` };
  if (!title) return { error: `Executive item ${id} requires a title` };
  if (!ITEM_STATUSES.has(status)) return { error: `Executive item ${id} has an invalid status` };
  if (!PRIORITIES.has(priority)) return { error: `Executive item ${id} has an invalid priority` };
  const dueDateInput = raw.due_date || raw.dueDate;
  const dueDate = isoDate(dueDateInput, { dateOnly: true });
  if (dueDateInput && !dueDate) return { error: `Executive item ${id} has an invalid due date` };
  const url = safeUrl(raw.url);
  if (raw.url && !url) return { error: `Executive item ${id} has an invalid URL` };
  const actionIdInput = raw.action_id || raw.actionId;
  const actionId = actionIdInput ? stableId(actionIdInput) : '';
  if (actionIdInput && !actionId) return { error: `Executive item ${id} has an invalid action binding` };
  return {
    item: {
      id,
      type,
      title,
      detail: boundedText(raw.detail, 1000),
      status,
      owner: boundedText(raw.owner, 120),
      due_date: dueDate,
      priority,
      url,
      action_id: actionId,
    },
  };
}

function normaliseKpi(raw) {
  if (!plainObject(raw)) return { error: 'Each executive KPI must be an object' };
  const allowed = new Set([
    'id', 'label', 'value', 'unit', 'status', 'url', 'measured_at', 'measuredAt',
  ]);
  const extra = unknownKeys(raw, allowed);
  if (extra.length) return { error: `Executive KPI has unknown field: ${extra[0]}` };
  const id = stableId(raw.id);
  const label = boundedText(raw.label, 160);
  const value = boundedText(raw.value, 160);
  const status = boundedText(raw.status || 'neutral', 20).toLowerCase();
  if (!id || !label || !value) return { error: 'Each executive KPI requires id, label, and value' };
  if (!KPI_STATUSES.has(status)) return { error: `Executive KPI ${id} has an invalid status` };
  const measuredAtInput = raw.measured_at || raw.measuredAt;
  const measuredAt = isoDate(measuredAtInput);
  if (measuredAtInput && !measuredAt) return { error: `Executive KPI ${id} has an invalid measured_at` };
  const url = safeUrl(raw.url);
  if (raw.url && !url) return { error: `Executive KPI ${id} has an invalid URL` };
  return {
    kpi: {
      id,
      label,
      value,
      unit: boundedText(raw.unit, 40),
      status,
      url,
      measured_at: measuredAt,
    },
  };
}

function normaliseLink(raw) {
  if (!plainObject(raw)) return { error: 'Each executive source link must be an object' };
  const allowed = new Set(['id', 'label', 'url', 'type']);
  const extra = unknownKeys(raw, allowed);
  if (extra.length) return { error: `Executive source link has unknown field: ${extra[0]}` };
  const id = stableId(raw.id);
  const label = boundedText(raw.label, 160);
  const type = boundedText(raw.type || 'source', 30).toLowerCase();
  const url = safeUrl(raw.url);
  if (!id || !label || !url) return { error: 'Each executive source link requires id, label, and URL' };
  if (!LINK_TYPES.has(type)) return { error: `Executive source link ${id} has an invalid type` };
  return { link: { id, label, url, type } };
}

function normaliseExecutiveMetadata(value) {
  if (value == null) return { executive: null };
  if (!plainObject(value)) return { error: 'metadata.executive must be an object' };
  const allowed = new Set([
    'schema_version', 'schemaVersion', 'headline', 'items', 'kpis', 'source_links',
    'sourceLinks', 'as_of', 'asOf', 'stale_after', 'staleAfter',
  ]);
  const extra = unknownKeys(value, allowed);
  if (extra.length) return { error: `metadata.executive has unknown field: ${extra[0]}` };
  const schemaVersion = Number(value.schema_version || value.schemaVersion);
  if (schemaVersion !== 1) return { error: 'metadata.executive.schema_version must be 1' };
  const itemValues = value.items == null ? [] : value.items;
  const kpiValues = value.kpis == null ? [] : value.kpis;
  const linkValues = value.source_links == null ? (value.sourceLinks || []) : value.source_links;
  if (!Array.isArray(itemValues) || itemValues.length > 100) {
    return { error: 'metadata.executive.items must contain at most 100 items' };
  }
  if (!Array.isArray(kpiValues) || kpiValues.length > 24) {
    return { error: 'metadata.executive.kpis must contain at most 24 items' };
  }
  if (!Array.isArray(linkValues) || linkValues.length > 30) {
    return { error: 'metadata.executive.source_links must contain at most 30 items' };
  }
  const items = [];
  const kpis = [];
  const sourceLinks = [];
  const seen = new Set();
  for (const raw of itemValues) {
    const result = normaliseItem(raw);
    if (result.error) return result;
    if (seen.has(`item:${result.item.id}`)) return { error: `Duplicate executive item id: ${result.item.id}` };
    seen.add(`item:${result.item.id}`);
    items.push(result.item);
  }
  for (const raw of kpiValues) {
    const result = normaliseKpi(raw);
    if (result.error) return result;
    if (seen.has(`kpi:${result.kpi.id}`)) return { error: `Duplicate executive KPI id: ${result.kpi.id}` };
    seen.add(`kpi:${result.kpi.id}`);
    kpis.push(result.kpi);
  }
  for (const raw of linkValues) {
    const result = normaliseLink(raw);
    if (result.error) return result;
    if (seen.has(`link:${result.link.id}`)) return { error: `Duplicate executive source link id: ${result.link.id}` };
    seen.add(`link:${result.link.id}`);
    sourceLinks.push(result.link);
  }
  const actionIds = new Set(items.map(item => item.action_id).filter(Boolean));
  if (actionIds.size !== items.filter(item => item.action_id).length) {
    return { error: 'Each executive action binding must be unique' };
  }
  const asOfInput = value.as_of || value.asOf;
  const staleAfterInput = value.stale_after || value.staleAfter;
  const asOf = isoDate(asOfInput);
  const staleAfter = isoDate(staleAfterInput);
  if (asOfInput && !asOf) return { error: 'metadata.executive.as_of is invalid' };
  if (staleAfterInput && !staleAfter) return { error: 'metadata.executive.stale_after is invalid' };
  return {
    executive: {
      schema_version: 1,
      headline: boundedText(value.headline, 300),
      items,
      kpis,
      source_links: sourceLinks,
      as_of: asOf,
      stale_after: staleAfter,
    },
  };
}

function isProcessNarration(value) {
  return PROCESS_NARRATION.test(String(value || ''));
}

module.exports = {
  ITEM_STATUSES,
  ITEM_TYPES,
  KPI_STATUSES,
  LINK_TYPES,
  PRIORITIES,
  isProcessNarration,
  normaliseExecutiveMetadata,
  safeUrl,
};
