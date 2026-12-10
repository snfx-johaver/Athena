'use strict';

const { fingerprint, timestamp, text } = require('./keeperKnowledge');
const { normalizeKnowledgeProjection } = require('./keeperKnowledgeProjection');
const { validateVocabulary } = require('./keeperOntology');
const { PERSONAS, personaContext } = require('../integrations/openclaw/frost-core/personas.cjs');

const PHASES = ['inventory', 'vocabulary-copy', 'lenses-plan', 'memory-review'];
const SECTIONS = ['workspaces', 'memories', 'schedules', 'sessions', 'grants', 'consumers'];
const CONCEPTS = ['service', 'device', 'person', 'organization', 'project', 'place', 'document', 'concept'];
const RELATIONS = ['depends_on', 'member_of', 'located_in', 'documents', 'related_to'];
const ARTIFACTS = ['Writing', 'Diary', 'Tweet', 'Source', 'Email', 'Note', 'Analysis', 'Media', 'Social Digest', 'Slack'];
const ASSOCIATIONS = ['catalogued_in', 'configured_connection', 'observed_in', 'participated_in', 'provides',
  'recurs_with', 'retained_in', 'Owes To', 'Sourced From', 'Relates To', 'Attributed To', 'Awaiting Reply From',
  'Supports', 'Leads', 'Founded', 'Attended', 'Authored', 'Invested In', 'Redirects To', 'Supersedes',
  'Partner Of', 'Advises', 'Derived From'];

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value;
}

function sha(value, label) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error(`${label} must be SHA-256`);
}

function evidence(value, label) {
  object(value, label);
  text(value.reference, `${label}.reference`, 1000);
  sha(value.sha256, `${label}.sha256`);
}

function validateDefinitionVocabulary(vocabulary) {
  object(vocabulary, 'Definition vocabulary');
  for (const field of ['concepts', 'relationship_types']) {
    if (!Array.isArray(vocabulary[field]) || !vocabulary[field].length) throw new Error('Incomplete source definitions');
    const keys = new Set();
    for (const row of vocabulary[field]) {
      text(row.key, 'Definition key');
      text(row.description, 'Definition description', 16000);
      if (keys.has(row.key)) throw new Error('Duplicate original definition');
      keys.add(row.key);
      if (field === 'relationship_types') {
        for (const side of ['domain_concepts', 'range_concepts']) {
          if (!Array.isArray(row[side]) || row[side].some(key => typeof key !== 'string' || !key.trim())) {
            throw new Error('Incomplete original directed constraints');
          }
        }
      }
    }
  }
}

function seal(bundle, phase, data) {
  const stages = bundle?.stages || [];
  const entry = { phase, previous: stages.at(-1)?.sha256 || null, data };
  return { schemaVersion: 1, scope: 'private', productionCutover: false,
    source: structuredClone(bundle.source), stages: [...structuredClone(stages), { ...entry, sha256: fingerprint(entry) }] };
}

function verifyBundle(bundle, expectedPhase) {
  object(bundle, 'Migration bundle');
  if (bundle.schemaVersion !== 1 || bundle.scope !== 'private' || bundle.productionCutover !== false
      || !Array.isArray(bundle.stages) || bundle.stages.length !== PHASES.indexOf(expectedPhase) + 1) {
    throw new Error(`Requires completed ${expectedPhase} prerequisite, in approved order`);
  }
  let previous = null;
  for (const [index, stage] of bundle.stages.entries()) {
    if (stage.phase !== PHASES[index] || stage.previous !== previous
        || stage.sha256 !== fingerprint({ phase: stage.phase, previous, data: stage.data })) {
      throw new Error('Migration stage receipt is changed or out of order');
    }
    previous = stage.sha256;
  }
  if (bundle.stages[0].data.sourceSha256 !== fingerprint(bundle.source)) {
    throw new Error('Private inventory source changed after checkpoint');
  }
  return bundle.source;
}

function createInventory(input) {
  const source = structuredClone(object(input, 'Private export'));
  if (source.scope !== 'private') throw new Error('Inventory requires an explicitly private export');
  if (source.inventoryScope === 'structural-and-definitions') {
    object(source.structuralInventory, 'Structural inventory');
    validateDefinitionVocabulary(source.definitionVocabulary);
    for (const key of ['structuralSha256', 'definitionsSha256']) sha(source[key], key);
    if (!Array.isArray(source.structuralInventory.agents) || !source.structuralInventory.agents.length
        || !Array.isArray(source.structuralInventory.schedules)) throw new Error('Incomplete scoped structural inventory');
    return seal({ source }, 'inventory', {
      sourceSha256: fingerprint(source), comprehensive: false,
      counts: { identities: source.structuralInventory.agents.length,
        schedules: source.structuralInventory.schedules.length,
        concepts: source.definitionVocabulary.concepts.length,
        relations: source.definitionVocabulary.relationship_types.length },
      gaps: ['Structural export and definitions only, not a recoverable full checkpoint',
        'Effective same-incarnation grants and full historical ownership unproven',
        'No assertion/record snapshot or ordinary-recall result qualified by this tool'],
      nativeCompleteness: 'not-probed',
    });
  }
  const gaps = [];
  timestamp(source.capturedAt, 'capturedAt');
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.sourceRevision)) throw new Error('Source revision is required');
  evidence(source.checkpoint, 'checkpoint');
  if (!Array.isArray(source.checkpoint.covers) || !source.checkpoint.covers.includes('knowledge')) {
    throw new Error('Copy experiment requires at least a scoped Knowledge checkpoint');
  }
  if (source.checkpoint.restoreEvidence) evidence(source.checkpoint.restoreEvidence, 'checkpoint.restoreEvidence');
  if (source.checkpoint.restoreEvidence?.passed !== true
      || ['identities', 'knowledge', ...SECTIONS].some(section => !source.checkpoint.covers.includes(section))) {
    gaps.push('Complete migration checkpoint and passing restore evidence unavailable');
  }
  text(source.runtime?.instanceId, 'Runtime instance');
  text(source.runtime?.backendRevision, 'Runtime backend revision');
  const agents = object(source.config?.agents?.entries, 'config.agents.entries');
  if (!Object.hasOwn(agents, 'main') || Object.keys(agents).some(id => !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id))) {
    throw new Error('Inventory requires main and explicit valid agent identities');
  }
  for (const value of Object.values(agents)) object(value, 'Agent identity');
  normalizeKnowledgeProjection(source.knowledge);
  validateVocabulary(source.targetVocabulary);
  for (const [entries, expected] of [[source.targetVocabulary.concepts, CONCEPTS],
    [source.targetVocabulary.relationship_types, RELATIONS]]) {
    if (entries.length !== expected.length || entries.some(entry => !expected.includes(entry.key))) {
      throw new Error('Review target must contain exactly the approved eight concepts and five relations');
    }
  }
  object(source.counts, 'Export counts');
  for (const section of SECTIONS) {
    const rows = source[section];
    if (!Array.isArray(rows) || source.counts[section] !== rows.length) throw new Error(`Incomplete ${section} inventory`);
    const ids = new Set();
    for (const row of rows) {
      object(row, section);
      text(row.id, `${section}.id`);
      if (ids.has(row.id) || !Object.hasOwn(agents, row.agentId)) throw new Error(`Duplicate or unowned ${section} entry`);
      ids.add(row.id);
      if (section === 'grants' && (row.authority !== 'effective' || row.instanceId !== source.runtime.instanceId
          || !Array.isArray(row.effective))) gaps.push('Same-incarnation effective grants unproven');
    }
  }
  for (const [key, count] of [['identities', Object.keys(agents).length], ['records', source.knowledge.records.length],
    ['definitions', source.knowledge.ontology.definitions.length]]) {
    if (source.counts[key] !== count) throw new Error(`Incomplete ${key} inventory`);
  }
  for (const id of Object.keys(agents)) {
    for (const section of ['workspaces', 'memories', 'grants']) {
      if (!source[section].some(row => row.agentId === id)) gaps.push(`Missing ${section} ownership for an identity`);
    }
  }
  for (const key of ['recall', 'permissions', 'historicalOwnership']) {
    evidence(source.baselines?.[key], `${key} baseline`);
    const baseline = source.baselines[key];
    timestamp(baseline.observedAt, `${key}.observedAt`);
    if (typeof baseline.passed !== 'boolean') throw new Error(`${key} baseline must record actual pass/fail`);
    if (baseline.passed !== true || baseline.instanceId !== source.runtime.instanceId
        || Date.parse(baseline.observedAt) > Date.parse(source.capturedAt)) {
      gaps.push(`${key} baseline has not passed for this runtime inventory`);
    }
  }
  text(source.config.plugins?.slots?.memory, 'Current memory slot');
  return seal({ source }, 'inventory', {
    sourceSha256: fingerprint(source), counts: source.counts,
    checkpointSha256: source.checkpoint.sha256, nativeCompleteness: 'operator-attested-not-probed',
    comprehensive: gaps.length === 0, gaps: [...new Set(gaps)],
  });
}

function mappingChoices(record) {
  if (record.kind === 'page') {
    if (CONCEPTS.includes(record.type)) return [[record.type, 'native']];
    const direct = { Person: 'person', Project: 'project', Concept: 'concept' };
    if (Object.hasOwn(direct, record.type)) return [[direct[record.type], 'case-normalization']];
    if (record.type === 'Company') return [['organization', 'business']];
    if (ARTIFACTS.includes(record.type)) return [['document', 'source-addressable-artifact']];
    if (record.type === 'Atom') return [['concept', 'idea'], ['document', 'annotation']];
    if (['Conversation', 'Meeting', 'Event', 'Deal'].includes(record.type)) {
      return [['concept', 'lossy-event-or-transaction-semantics-retained']];
    }
  } else {
    if (RELATIONS.includes(record.type)) return [[record.type, 'native']];
    if (record.type === 'Works At') return [['member_of', 'established-person-organization'],
      ['related_to', 'directed-association-with-legacy-subtype']];
    if (['Discusses', 'Mentions'].includes(record.type)) return [['documents', 'source-document-describes-target'],
      ['related_to', 'directed-association-with-legacy-subtype']];
    if (ASSOCIATIONS.includes(record.type)) return [['related_to', 'directed-association-with-legacy-subtype']];
  }
  return [];
}

function createVocabularyCopy(bundle, decisions = []) {
  const source = verifyBundle(bundle, 'inventory');
  if (!Array.isArray(decisions)) throw new Error('Mapping decisions must be an array');
  if (source.inventoryScope === 'structural-and-definitions') {
    if (decisions.length) throw new Error('Definition-only copies cannot qualify per-record semantic decisions');
    const copy = structuredClone(source.definitionVocabulary);
    const mappings = [];
    for (const [field, kind] of [['concepts', 'page'], ['relationship_types', 'relationship']]) {
      for (const definition of copy[field]) {
        let name = definition.key;
        const imported = /^oc_[a-f0-9]{40}$/.test(definition.key);
        if (imported) {
          const original = object(JSON.parse(definition.description), 'Imported original definition');
          text(original.name, 'Imported definition name');
          name = original.kind === kind ? original.name : null;
        }
        const choices = mappingChoices({ kind, type: name });
        const approvedImportedAlias = imported && kind === 'page' && ['person', 'project', 'concept'].includes(name);
        const automatic = choices.find(([, qualification]) =>
          qualification === 'case-normalization' || qualification === 'native' && (!imported || approvedImportedAlias));
        mappings.push({ kind, originalKey: definition.key, originalName: name, target: automatic?.[0] || null,
          issue: automatic ? null : 'Requires record-level semantic evidence; definition alone is insufficient' });
        if (automatic) definition.key = automatic[0];
      }
    }
    const collisions = [];
    for (const field of ['concepts', 'relationship_types']) {
      const keys = copy[field].map(row => row.key);
      collisions.push(...keys.filter((key, index) => keys.indexOf(key) !== index).map(key => ({ field, key })));
    }
    const data = { copy, mappings, collisions, unresolved: mappings.filter(row => !row.target)
      .map(row => `${row.kind}:${row.originalKey}`), representation: 'definition-only-review-copy-not-native-import',
    requiresBeforeLiveCutover: ['Complete checkpoint, effective grants and historical ownership evidence',
      'Record-level semantic decisions and count/query controls', 'Canonical PostgreSQL/AGE/pgvector rehearsal',
      'Separate live vocabulary cutover approval'] };
    data.comparison = compareDefinitionCopy(source, data);
    return seal(bundle, 'vocabulary-copy', data);
  }
  const records = source.knowledge.records;
  const byId = new Map(records.map(record => [record.id, record]));
  const reviewed = new Map();
  for (const decision of decisions) {
    object(decision, 'Mapping decision');
    const record = byId.get(decision.id);
    if (!record || reviewed.has(decision.id) || decision.sourceSha256 !== fingerprint(record)
        || !mappingChoices(record).some(([target, qualification]) =>
          decision.target === target && decision.qualification === qualification)) {
      throw new Error('Unknown, duplicate, stale or unsupported mapping decision');
    }
    evidence(decision.evidence, 'Mapping evidence');
    text(decision.reason, 'Mapping reason', 2000);
    reviewed.set(decision.id, decision);
  }
  const mappings = records.map(record => {
    const choices = mappingChoices(record);
    const automatic = choices.find(([, qualification]) => ['native', 'case-normalization'].includes(qualification));
    const decision = reviewed.get(record.id);
    return { id: record.id, originalType: record.type, sourceSha256: fingerprint(record),
      target: decision?.target || automatic?.[0] || null,
      qualification: decision?.qualification || automatic?.[1] || null,
      review: decision || null, issue: decision || automatic ? null : 'Requires per-record semantic review' };
  });
  const mapped = new Map(mappings.map(mapping => [mapping.id, mapping]));
  const definitions = new Map();
  for (const definition of source.knowledge.ontology.definitions) {
    for (const name of [definition.name, ...definition.aliases]) definitions.set(name, definition);
  }
  for (const record of records) {
    const mapping = mapped.get(record.id);
    if (!mapping.target) continue;
    if (definitions.get(record.type)?.kind !== record.kind) {
      mapping.target = null;
      mapping.issue = 'Original type definition is missing or incompatible';
    }
  }
  for (const record of records.filter(row => row.kind === 'relationship')) {
    const mapping = mapped.get(record.id);
    if (!mapping.target) continue;
    const relation = source.targetVocabulary.relationship_types.find(row => row.key === mapping.target);
    const from = mapped.get(record.metadata.from), to = mapped.get(record.metadata.to);
    const original = definitions.get(record.type);
    const compatible = (side, endpoint) => !original[side].length
      || original[side].some(type => definitions.get(type) === definitions.get(endpoint?.type));
    if (!relation || byId.get(record.metadata.from)?.kind !== 'page'
        || byId.get(record.metadata.to)?.kind !== 'page'
        || !compatible('fromTypes', byId.get(record.metadata.from))
        || !compatible('toTypes', byId.get(record.metadata.to))
        || !relation.domain_concepts.includes(from?.target) || !relation.range_concepts.includes(to?.target)
        || mapping.qualification === 'established-person-organization'
          && (from.target !== 'person' || to.target !== 'organization')) {
      mapping.target = null;
      mapping.issue = 'Directed endpoints are unresolved or incompatible; never reverse them';
    }
  }
  const copy = structuredClone(source.knowledge);
  for (const record of copy.records) record.type = mapped.get(record.id).target || record.type;
  const data = {
    mappings, copy, unresolved: mappings.filter(row => !row.target).map(row => row.id),
    representation: 'private-review-copy-not-native-import',
    requiresBeforeLiveCutover: ['Private count/query/semantic comparison', 'Canonical PostgreSQL copy and rollback proof',
      'Rebuild AGE and pgvector from that canonical copy', 'Separate live vocabulary cutover approval'],
  };
  data.comparison = compareVocabularyCopy(source, data);
  return seal(bundle, 'vocabulary-copy', data);
}

function compareDefinitionCopy(source, data) {
  const counts = {};
  const keyChanges = [];
  let index = 0;
  for (const field of ['concepts', 'relationship_types']) {
    const originals = source.definitionVocabulary[field], copy = data.copy[field];
    if (!Array.isArray(copy) || copy.length !== originals.length) throw new Error('Definition copy lost rows');
    counts[field] = { source: originals.length, copy: copy.length };
    for (const [offset, original] of originals.entries()) {
      const mapping = data.mappings[index++], row = copy[offset];
      if (mapping.originalKey !== original.key || row.key !== (mapping.target || original.key)
          || fingerprint({ ...row, key: original.key }) !== fingerprint(original)) {
        throw new Error('Definition copy lost original descriptions or directed constraints');
      }
      if (row.key !== original.key) keyChanges.push({ from: original.key, to: row.key });
    }
  }
  return { counts, keyChanges, metadataAndDirectedConstraintsPreserved: true,
    rollbackSha256: fingerprint(source.definitionVocabulary) };
}

function compareVocabularyCopy(source, data) {
  const originals = source.knowledge.records;
  const copy = data.copy;
  if (copy.records.length !== originals.length || data.mappings.length !== originals.length
      || fingerprint({ ...copy, records: [] }) !== fingerprint({ ...source.knowledge, records: [] })) {
    throw new Error('Vocabulary copy lost source records or original ontology/provenance');
  }
  const originalTypes = Object.create(null), targetTypes = Object.create(null);
  let typeChanges = 0;
  for (const [index, original] of originals.entries()) {
    const record = copy.records[index], mapping = data.mappings[index];
    if (mapping.id !== original.id || mapping.sourceSha256 !== fingerprint(original)
        || record.type !== (mapping.target || original.type)
        || fingerprint({ ...record, type: original.type }) !== fingerprint(original)) {
      throw new Error('Vocabulary copy changed identity, direction, qualifiers, history or provenance');
    }
    originalTypes[original.type] = (Object.hasOwn(originalTypes, original.type) ? originalTypes[original.type] : 0) + 1;
    targetTypes[record.type] = (Object.hasOwn(targetTypes, record.type) ? targetTypes[record.type] : 0) + 1;
    if (record.type !== original.type) typeChanges++;
  }
  return { sourceRecords: originals.length, copyRecords: copy.records.length, typeChanges,
    originalTypes, targetTypes, metadataAndDirectedEndpointsPreserved: true,
    rollbackSha256: fingerprint(source.knowledge) };
}

function restoreVocabularyCopy(bundle) {
  const source = verifyBundle(bundle, 'vocabulary-copy');
  if (source.inventoryScope === 'structural-and-definitions') {
    compareDefinitionCopy(source, bundle.stages[1].data);
    return structuredClone(source.definitionVocabulary);
  }
  compareVocabularyCopy(source, bundle.stages[1].data);
  return structuredClone(source.knowledge);
}

function createLensesPlan(bundle) {
  const source = verifyBundle(bundle, 'vocabulary-copy');
  if (!bundle.stages[0].data.comprehensive) throw new Error('Lens continuity requires comprehensive inventory; scoped copy is not sufficient');
  compareVocabularyCopy(source, bundle.stages[1].data);
  if (bundle.stages[1].data.unresolved.length) throw new Error('Resolve vocabulary-copy review gaps before lens planning');
  const ids = Object.keys(source.config.agents.entries).filter(id => PERSONAS.some(persona => persona.id === id));
  if (!ids.length) throw new Error('No existing persona identities to plan; new personas are out of scope');
  return seal(bundle, 'lenses-plan', {
    ...personaContext(ids),
    retainedIdentityIds: Object.keys(source.config.agents.entries),
    originalGrantsSha256: fingerprint(source.grants),
    originalOwnershipSha256: fingerprint({ schedules: source.schedules, sessions: source.sessions,
      consumers: source.consumers, bindings: source.config.bindings }),
    changesApplied: false,
    requiresBeforeLiveCutover: ['Authorized history and memory dual-read comparison under original grants',
      'Per-consumer and per-schedule capability/task authorization; never union persona permissions into main',
      'Retain identities, workspaces, memories, historical sessions and rollback checkpoint',
      'Separate approval for each caller/schedule cutover; no retirement or regrant implied'],
  });
}

function createMemoryReview(bundle) {
  const source = verifyBundle(bundle, 'lenses-plan');
  const memorySlot = source.config.plugins.slots.memory;
  return seal(bundle, 'memory-review', {
    memorySlot, plugins: structuredClone(source.config.plugins), changesApplied: false,
    recommendation: 'Retain current slot and plugins until supported stock coexistence is qualified on a private copy',
    requiresBeforeLiveCutover: ['Ordinary recall, citations, privacy and cross-session ownership controls',
      'Supported coexistence with occupied memory slot; if conflicting, retain current configuration and propose amendment',
      'Prove restore of original slot and memories', 'Separate explicit live memory-slot approval'],
  });
}

module.exports = { createInventory, createVocabularyCopy, createLensesPlan, createMemoryReview,
  restoreVocabularyCopy, verifyBundle };
