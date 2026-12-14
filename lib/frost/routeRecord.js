'use strict';

const CATEGORIES = Object.freeze(['device', 'energy', 'weather', 'time', 'current', 'nexus', 'general', 'agent']);
const nullableMs = { type: ['number', 'null'], minimum: 0 };
const nullableCount = { type: ['integer', 'null'], minimum: 0 };
const properties = {
  turnId: { type: 'string', minLength: 1, maxLength: 128 },
  sessionId: { type: 'string', minLength: 1, maxLength: 200 },
  trigger: { enum: ['wake', 'main', 'manual', 'continue'] },
  inputMode: { enum: ['voice', 'text'] },
  transcript: { type: 'string', maxLength: 4000 },
  sttMs: nullableMs,
  category: { enum: CATEGORIES },
  decidedBy: { enum: ['rule', 'classifier'] },
  confidence: { type: ['number', 'null'], minimum: 0, maximum: 1 },
  path: { type: 'array', maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 80 } },
  persona: { type: ['string', 'null'], maxLength: 80 },
  model: { type: ['string', 'null'], maxLength: 200 },
  tools: {
    type: 'array', maxItems: 64,
    items: {
      type: 'object', additionalProperties: false, required: ['name', 'ms', 'ok'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        ms: nullableMs,
        ok: { type: 'boolean' },
      },
    },
  },
  promptTokens: nullableCount,
  firstTokenMs: nullableMs,
  firstAudioMs: nullableMs,
  foreground: { type: 'boolean' },
  grounded: { type: 'boolean' },
  deviceChanges: { type: 'integer', minimum: 0 },
  status: { enum: ['ok', 'mismatch', 'failed'] },
  reason: { type: 'string', maxLength: 100 },
  startedAt: { type: 'string', format: 'date-time' },
  finishedAt: { type: ['string', 'null'], format: 'date-time' },
  totalMs: nullableMs,
  stage: { enum: ['input', 'thinking', 'speaking', 'done'] },
};

// Null timings mean unobserved, never zero. A null finishedAt is a live turn,
// not a successful outcome. Path entries name observed steps, not planned ones.
const ROUTE_RECORD_SCHEMA = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Frost route record',
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

function assertValue(value, schema, field) {
  if (schema.enum) {
    if (!schema.enum.includes(value)) throw new TypeError(`Invalid route record ${field}`);
    return;
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const matches = types.some(type => {
    if (type === 'null') return value === null;
    if (type === 'array') return Array.isArray(value);
    if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
    if (type === 'integer') return Number.isSafeInteger(value);
    if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
    return typeof value === type;
  });
  if (!matches) throw new TypeError(`Invalid route record ${field}`);
  if (value === null) return;
  if (typeof value === 'number'
      && ((schema.minimum !== undefined && value < schema.minimum)
        || (schema.maximum !== undefined && value > schema.maximum))) {
    throw new TypeError(`Invalid route record ${field}`);
  }
  if (typeof value === 'string') {
    if ((schema.minLength !== undefined && [...value].length < schema.minLength)
        || (schema.maxLength !== undefined && [...value].length > schema.maxLength)
        || (schema.format === 'date-time'
          && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
            || !Number.isFinite(Date.parse(value))))) {
      throw new TypeError(`Invalid route record ${field}`);
    }
  }
  if (Array.isArray(value)) {
    if (value.length > schema.maxItems) throw new TypeError(`Invalid route record ${field}`);
    value.forEach((item, index) => assertValue(item, schema.items, `${field}[${index}]`));
  } else if (typeof value === 'object') {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) throw new TypeError(`Missing route record ${field}.${key}`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) throw new TypeError(`Unknown route record ${field} field`);
      assertValue(item, schema.properties[key], `${field}.${key}`);
    }
  }
}

function validateRouteRecord(record) {
  assertValue(record, ROUTE_RECORD_SCHEMA, 'record');
  if (record.reason.trim().split(/\s+/).filter(Boolean).length > 5) {
    throw new TypeError('Route record reason exceeds five words');
  }
  if (record.finishedAt !== null && Date.parse(record.finishedAt) < Date.parse(record.startedAt)) {
    throw new TypeError('Route record finishes before starting');
  }
  if ((record.finishedAt === null) !== (record.stage !== 'done')) {
    throw new TypeError('Route record stage and completion disagree');
  }
  if (record.status !== 'ok' && !record.reason.trim()) {
    throw new TypeError('Route record failure needs a reason');
  }
  return record;
}

module.exports = { CATEGORIES, ROUTE_RECORD_SCHEMA, validateRouteRecord };
