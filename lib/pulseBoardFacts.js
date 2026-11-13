'use strict';

const crypto = require('node:crypto');
const { DEFAULT_TTL_MS } = require('./architectureStatus');
const { normaliseExecutiveMetadata } = require('./frostExecutiveMetadata');
const { definitions } = require('../public/js/frost/boardProducts');

function timestamp(value) {
  const parsed = typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;
  if (!Number.isFinite(parsed)) throw new Error('PULSE source observation time is missing or invalid');
  return parsed;
}

function buildPulseBoardFacts(snapshot, now = Date.now()) {
  if (!snapshot || typeof snapshot.connected !== 'boolean' || !Number.isFinite(now)) {
    throw new Error('PULSE requires a qualified Home Assistant snapshot');
  }
  const checked = !snapshot.connected && snapshot.checkedAt == null ? null : timestamp(snapshot.checkedAt);
  if (checked !== null && checked > now) throw new Error('PULSE source check cannot be in the future');
  if (snapshot.measurements !== undefined && !Array.isArray(snapshot.measurements)) {
    throw new Error('PULSE source measurements are invalid');
  }
  const readings = (snapshot.measurements || []).filter(reading => reading.id === 'configured-room-temperature');
  if (readings.length > 1) throw new Error('PULSE received ambiguous mapped temperature observations');
  const reading = snapshot.connected ? readings[0] : undefined;
  let observed, sourceUpdated;
  if (reading) {
    observed = timestamp(reading.observed_at);
    if (!Number.isFinite(reading.value) || !['°C', '°F', 'K'].includes(reading.unit)
        || observed > checked || observed > now) throw new Error('PULSE received an invalid mapped temperature observation');
    sourceUpdated = reading.source_updated_at ? timestamp(reading.source_updated_at) : null;
    if (sourceUpdated !== null && sourceUpdated > checked) {
      throw new Error('PULSE source-update time cannot be later than its read');
    }
  }
  const stale = Boolean(reading && now - (sourceUpdated ?? observed) >= DEFAULT_TTL_MS);
  const asOf = new Date(now).toISOString();
  const readAt = reading ? new Date(observed).toISOString() : '';
  const measured = reading ? new Date(sourceUpdated ?? observed).toISOString() : '';
  const updated = sourceUpdated != null ? new Date(sourceUpdated).toISOString() : 'unknown';
  const environment = {
    id: 'configured-environment', label: 'Configured room temperature',
    source: 'Home Assistant widget mapping: configured-room-temperature',
    state: reading ? stale ? 'stale' : 'available' : 'unavailable',
    ...(reading ? { observed_at: readAt } : {}),
    detail: reading
      ? `Mapped environment state: ${reading.value} ${reading.unit}. Read ${readAt}; source state last updated ${updated}. A state read is not proof of a new physical sample or a health, activity, sleep or recovery measurement.`
      : 'No usable configured room-temperature observation was returned. This does not establish a sensor outage or any health state.'
        + (typeof snapshot.summary === 'string' ? ` Adapter: ${snapshot.summary.replace(/\s+/g, ' ').slice(0, 250)}` : ''),
  };
  const healthGap = {
    id: 'health-history', label: 'Health and comparable history',
    source: 'Configured PULSE source scope', state: 'unavailable',
    detail: 'This adapter is limited to the explicit environment mapping. No wearable, sleep, activity, clinical or comparable seven-day history was read. No wellbeing trend, diagnosis, score or progress is inferred.',
  };
  const boards = definitions.pulse.map(({ id, title }) => {
    const weekly = id === 'quiet-weekly-review';
    const headline = weekly ? 'Weekly review needs comparable seven-day observations and chosen goals.'
      : reading ? `Environment state: ${reading.value} ${reading.unit}${stale ? ' (stale)' : ''}; health trends remain unverified.`
        : 'No qualified environment state; health trends remain unverified.';
    const executive = {
      schema_version: 1, headline, as_of: asOf,
      stale_after: new Date(now + DEFAULT_TTL_MS).toISOString(),
      items: [{
        id: weekly ? 'weekly-evidence-gap' : 'health-evidence-gap', type: 'blocker',
        title: weekly ? 'Confirm review goals and obtain comparable seven-day evidence' : 'Connect and verify intended wellbeing sources',
        detail: weekly ? 'A current environment sample is not a weekly wellbeing review. Confirm the desired goals and authorized history before drawing conclusions.'
          : 'Review only explicitly authorized configured sources, retaining source IDs, sample times and units. Do not reuse generated summaries as source evidence.',
        status: 'blocked', priority: 'medium',
      }],
      kpis: !weekly && reading ? [{
        id: 'configured-room-temperature', label: sourceUpdated != null ? 'Configured room temperature' : 'Room temperature (state read; sample time unknown)',
        value: String(reading.value), unit: reading.unit, measured_at: measured,
        status: stale ? 'watch' : 'neutral',
      }] : [],
      source_sections: [...(weekly ? [] : [environment]), healthGap, ...(weekly ? [{
        id: 'chosen-goals', label: 'Chosen review goals', source: 'PULSE review inputs', state: 'unavailable',
        detail: 'This bounded adapter has no configured chosen-goal source. Goals, commitments and completion are not inferred from memory or environment measurements.',
      }] : [])],
    };
    const normalized = normaliseExecutiveMetadata(executive);
    if (normalized.error) throw new Error(normalized.error);
    return {
      persona: 'pulse', boardId: id, title, summary: headline,
      body_md: `# ${title}\n\n${headline}\n\n`
        + (weekly ? '## Review inputs\nThe current environment state is listed once on Wellbeing Trends; it is not comparable weekly evidence.'
          : `## Observed environment\n${environment.detail}`)
        + `\n\n## Evidence limits\n${healthGap.detail}`
        + (weekly ? '\n\nNo chosen goals or seven-day evidence were read. No review completion or progress is claimed.' : '')
        + `\n\n## Proposed next step\n${executive.items[0].detail}\n\nSource checked: ${checked === null ? 'no source observation time available' : new Date(checked).toISOString()}. Report assembled: ${asOf}. No external action was taken.\n`,
      executive,
    };
  });
  return { schema_version: 1, checkedAt: asOf, source_status: reading ? 'partial' : 'blocked',
    scope: 'Only the configured Home Assistant temperature-mapping adapter; no health, history, work data or estate changes.',
    facts_sha256: crypto.createHash('sha256').update(JSON.stringify(boards)).digest('hex'), boards };
}

module.exports = { buildPulseBoardFacts };
