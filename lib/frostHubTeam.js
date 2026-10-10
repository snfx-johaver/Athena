'use strict';

const { safeUrl } = require('./frostExecutiveMetadata');
const frostMarkdown = require('./frostMarkdown');

const PREP_FIELDS = Object.freeze([
  'Headline', 'Wins', 'Priorities', 'Open loops', 'Coaching angle',
  'Safe business/training context', 'Business-audit prompts', 'Questions to ask',
]);
const PREP_OPERATIONS = new Set([
  'one_on_one.prepare', 'engagement.closeout', 'team.followup.prepare',
]);
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function text(value, max) {
  return typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : '';
}

function date(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)
    && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : '';
}

function normaliseHubTeam(value) {
  if (value == null) return { team: null };
  if (!object(value) || value.schema_version !== 1 || !date(value.as_of)
      || !date(value.stale_after) || Date.parse(value.stale_after) <= Date.parse(value.as_of)
      || !Array.isArray(value.members) || value.members.length > 50) {
    return { error: 'metadata.hub_team requires schema_version 1, freshness dates and at most 50 members' };
  }
  const seen = new Set();
  const members = [];
  for (const member of value.members) {
    if (!object(member) || typeof member.id !== 'string' || !ID.test(member.id) || seen.has(member.id)
        || !text(member.name, 100) || !['employee', 'vendor'].includes(member.role)
        || !['available', 'unavailable'].includes(member.availability)
        || !Array.isArray(member.sources) || member.sources.length > 20) {
      return { error: 'Each HUB member requires a unique real employee id, name, role, availability and sources' };
    }
    seen.add(member.id);
    const sourceIds = new Set();
    const sources = [];
    for (const source of member.sources) {
      if (!object(source) || typeof source.id !== 'string' || !ID.test(source.id) || sourceIds.has(source.id)
          || source.employee_id !== member.id || source.manager_safe !== true
          || !['one_on_one', 'call', 'safe_summary'].includes(source.type)
          || !text(source.source_key, 500) || !text(source.label, 200)
          || !safeUrl(source.url) || !date(source.observed_at)
          || Date.parse(source.observed_at) > Date.parse(value.as_of)) {
        return { error: `HUB member ${member.id} has an invalid, unsafe or mismatched source` };
      }
      sourceIds.add(source.id);
      sources.push({
        id: source.id, employee_id: member.id, type: source.type,
        source_key: source.source_key.trim(), label: source.label.trim(),
        url: safeUrl(source.url), observed_at: date(source.observed_at), manager_safe: true,
        ...(source.source_path ? {
          source_path: source.source_path, section_key: source.section_key,
          source_hash: source.source_hash, content: source.content,
        } : {}),
      });
      if (source.source_path && (!/^(?:30-Areas\/team|40-Resources\/leadership)\/[a-zA-Z0-9._/-]+\.md$/.test(source.source_path)
          || source.source_path.includes('..') || !text(source.section_key, 200)
          || !/^[a-f0-9]{64}$/.test(source.source_hash) || !text(source.content, 6000))) {
        return { error: `HUB member ${member.id} has invalid projected source provenance` };
      }
    }
    const evidenceText = (entry, max) => {
      if (!object(entry) || !text(entry.text, max) || !Array.isArray(entry.source_ids)
          || !entry.source_ids.length || entry.source_ids.length > 20
          || entry.source_ids.some(id => !sourceIds.has(id))) return null;
      return { text: entry.text.trim(), source_ids: [...new Set(entry.source_ids)] };
    };
    if (member.availability === 'unavailable') {
      if (!text(member.unavailable_reason, 1000) || member.status_sentences?.length
          || member.recent_summary || member.prep) {
        return { error: `Unavailable HUB member ${member.id} must state why, without unsupported summaries` };
      }
      members.push({
        id: member.id, name: member.name.trim(), role: member.role,
        availability: 'unavailable', unavailable_reason: member.unavailable_reason.trim(), sources,
        status_sentences: [], recent_summary: null, prep: null,
      });
      continue;
    }
    const sentences = Array.isArray(member.status_sentences)
      ? member.status_sentences.map(entry => evidenceText(entry, 1000)) : [];
    const recent = evidenceText(member.recent_summary, 3000);
    const prep = object(member.prep)
      ? Object.fromEntries(PREP_FIELDS.map(field => [field, evidenceText(member.prep[field], 2000)]))
      : null;
    if (sentences.length !== 5 || sentences.some(entry => !entry
        || [...sentenceSegmenter.segment(entry.text)].length !== 1 || !/[.!?]$/.test(entry.text))
        || !recent || !prep || PREP_FIELDS.some(field => !prep[field])
        || Object.keys(member.prep).some(field => !PREP_FIELDS.includes(field))
        || !sources.some(source => source.type === 'one_on_one')
          && !(member.transcript_availability === 'unavailable'
            && text(member.transcript_unavailable_reason, 1000)
            && sources.some(source => source.type === 'safe_summary'))) {
      return { error: `HUB member ${member.id} requires exactly five evidenced sentences, a recent summary, all eight prep fields and a real one-on-one source` };
    }
    members.push({
      id: member.id, name: member.name.trim(), role: member.role, availability: 'available',
      unavailable_reason: '', sources, status_sentences: sentences, recent_summary: recent, prep,
      ...(member.transcript_availability === 'unavailable' ? {
        transcript_availability: 'unavailable',
        transcript_unavailable_reason: member.transcript_unavailable_reason.trim(),
      } : {}),
    });
  }
  return { team: {
    schema_version: 1, as_of: date(value.as_of), stale_after: date(value.stale_after), members,
  } };
}

function hubPreparationInput(item) {
  if (!item || item.capability !== 'draft.create') return null;
  const target = item.target || {};
  const payload = item.payload || {};
  if (target.type !== 'hub-preparation' || !PREP_OPERATIONS.has(target.operation)
      || Object.keys(target).some(key => !['type', 'operation'].includes(key))
      || Object.keys(payload).some(key => !['employee_id', 'source_refs'].includes(key))
      || typeof payload.employee_id !== 'string' || !ID.test(payload.employee_id)
      || item.employee_id && item.employee_id !== payload.employee_id || !Array.isArray(payload.source_refs)
      || !payload.source_refs.length || payload.source_refs.length > 20
      || payload.source_refs.some(ref => !object(ref) || ref.employee_id !== payload.employee_id
        || ref.manager_safe !== true || !text(ref.source_key, 500) || !safeUrl(ref.url)
        || !date(ref.observed_at)
        || Object.keys(ref).some(key =>
          !['employee_id', 'manager_safe', 'source_key', 'url', 'observed_at'].includes(key)))) return null;
  return { operation: target.operation, employeeId: payload.employee_id, sourceRefs: payload.source_refs };
}

function projectHubProgressOverview(markdown, members) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const sections = lines.map((line, index) =>
    /^## SE progress overview(?:\s+-\s+.+)?\s*$/.test(line) ? index : -1).filter(index => index >= 0);
  if (sections.length !== 1) return null;
  const start = sections[0] + 1;
  let end = lines.findIndex((line, index) => index >= start && /^##\s/.test(line));
  if (end < 0) end = lines.length;
  const section = lines.slice(start, end);
  const table = section.findIndex((line, index) => line.trim().startsWith('|')
    && /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(section[index + 1] || ''));
  if (table < 0) return null;
  const cells = line => line.trim().slice(1, -1).split('|').map(value => value.trim());
  const headers = cells(section[table]);
  if (headers.length < 2 || headers.length > 25 || headers[0] !== 'SE') return null;
  const renderCell = value => frostMarkdown.render(value || 'Unknown');
  const identity = value => String(value).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  let after = table + 2;
  const sourceRows = [];
  while (after < section.length && section[after].trim().startsWith('|')) {
    sourceRows.push(cells(section[after++]));
  }
  const roster = Array.isArray(members) ? members : [];
  const rows = roster.filter(member => member.id && member.role === 'employee').map(member => {
    const name = identity(member.name);
    const matches = sourceRows.filter(row => identity(row[0]) === name);
    const unique = roster.filter(person => identity(person.name) === name).length === 1;
    const row = unique && matches.length === 1 ? matches[0] : [];
    return {
      employee_id: member.id,
      cells_html: headers.slice(1).map((_, index) => renderCell(row[index + 1])),
      unavailable_reason: row.length ? '' : 'No unique progress row matches this canonical employee.',
    };
  });
  const contextEnd = section.findIndex((line, index) => index >= after && /^#{1,6}\s/.test(line));
  return {
    heading: lines[sections[0]].replace(/^##\s+/, ''),
    headers_html: headers.slice(1).map(renderCell),
    rows,
    context_html: frostMarkdown.render([
      ...section.slice(0, table),
      ...section.slice(after, contextEnd < 0 ? section.length : contextEnd),
    ].join('\n')),
  };
}

function validateHubPreparationSources(item, board, now = Date.now()) {
  const input = hubPreparationInput(item);
  const normalized = normaliseHubTeam(board && board.metadata && board.metadata.hub_team);
  if (!input || board?.slug !== 'hub-one-on-one-prep' || board.agent_key !== 'hub'
      || board.visibility !== 'private' || normalized.error || !normalized.team) {
    return 'Verified HUB employee preparation and safe source metadata are unavailable';
  }
  if (Date.parse(normalized.team.stale_after) <= now) {
    return 'HUB safe source preparation is stale; refresh it before delegating';
  }
  const member = normalized.team.members.find(person => person.id === input.employeeId);
  if (!member || member.availability !== 'available') {
    return 'Verified safe preparation for this employee is unavailable';
  }
  if (input.sourceRefs.some(ref => !member.sources.some(source =>
    source.source_key === ref.source_key && source.url === safeUrl(ref.url)
      && source.observed_at === date(ref.observed_at)))) {
    return 'HUB action sources do not match this employee current safe preparation';
  }
  return '';
}

module.exports = {
  PREP_FIELDS, PREP_OPERATIONS, hubPreparationInput, normaliseHubTeam, validateHubPreparationSources,
  projectHubProgressOverview,
};
