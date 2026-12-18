'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Parser, Store, DataFactory } = require('n3');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { NAMESPACE, ONTOLOGY_IRI, serializeOntology, ontologyRepresentation } = require('../lib/keeperOntology');
const { fingerprint } = require('../lib/keeperKnowledge');
const { createInventory, createVocabularyCopy, createLensesPlan, createMemoryReview,
  restoreVocabularyCopy } = require('../lib/frostMigration');
const { main: stageMigration } = require('../scripts/stage-frost-migration');

const { namedNode } = DataFactory;
const prefixes = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  owl: 'http://www.w3.org/2002/07/owl#',
  keeper: NAMESPACE,
};
const term = (prefix, key) => namedNode(prefixes[prefix] + key);
const parse = content => new Store(new Parser({ format: 'text/turtle' }).parse(content));
function one(store, subject, predicate) {
  const values = store.getObjects(subject, predicate, null);
  assert.equal(values.length, 1);
  return values[0];
}
function list(store, head) {
  const values = [];
  while (!head.equals(term('rdf', 'nil'))) {
    assert.ok(values.length < 100, 'RDF list must terminate');
    values.push(one(store, head, term('rdf', 'first')));
    head = one(store, head, term('rdf', 'rest'));
  }
  return values;
}

async function migrationControls(vocabulary) {
  const hash = 'a'.repeat(64);
  const proof = { reference: 'private:fixture-evidence', sha256: hash, passed: true,
    instanceId: 'fixture-runtime', observedAt: '2026-02-01T00:00:00Z' };
  const definition = (name, kind = 'page', fromTypes = [], toTypes = []) =>
    ({ name, kind, aliases: [], fromTypes, toTypes });
  const record = (id, type, metadata = {}, kind = 'page') => ({
    id, title: id, kind, type, path: `${id}.md`, revision: 3, hash,
    lifecycle: 'active', valid: true, eligible: true,
    metadata: { recorded_at: '2026-01-01T00:00:00Z', fields: { qualifier: 'asserted, not inferred' }, ...metadata },
  });
  const input = {
    scope: 'private', capturedAt: '2026-02-01T00:00:00Z', sourceRevision: 'b'.repeat(40),
    checkpoint: { reference: 'private:fixture-backup', sha256: hash, restoreEvidence: proof,
      covers: ['identities', 'knowledge', 'workspaces', 'memories', 'schedules', 'sessions', 'grants', 'consumers'] },
    runtime: { instanceId: 'fixture-runtime', backendRevision: 'fixture-stock-revision' },
    config: { agents: { entries: { main: { name: 'Frost' }, grid: { tools: { allow: ['network-read'] } },
      hearth: { tools: { allow: ['home-read'] } } } },
    bindings: [{ agentId: 'grid', match: { channel: 'fixture' } }],
    plugins: { slots: { memory: 'knowledge' }, entries: {
      knowledge: { enabled: true }, 'active-memory': { enabled: true }, 'memory-core': { enabled: false },
    } } },
    targetVocabulary: vocabulary,
    baselines: { recall: proof, permissions: proof, historicalOwnership: proof },
    knowledge: {
      vault_id: '00000000-0000-4000-8000-000000000001', scope: 'private',
      captured_at: '2026-02-01T00:00:00Z', snapshot: hash,
      ontology: { name: 'fixture', version: '1', fingerprint: hash, definitions: [
        definition('Person'), definition('Company'), definition('Project'), definition('Writing'), definition('Event'),
        definition('Works At', 'relationship', ['Person'], ['Company']),
        definition('Discusses', 'relationship', ['Writing'], ['Project']),
        definition('Supports', 'relationship', ['Company'], ['Project']),
      ] },
      records: [
        record('person', 'Person'), record('company', 'Company'), record('project', 'Project'),
        record('writing', 'Writing'), record('event', 'Event'),
        record('employment', 'Works At', { from: 'person', to: 'company' }, 'relationship'),
        record('discussion', 'Discusses', { from: 'writing', to: 'project' }, 'relationship'),
        record('support', 'Supports', { from: 'company', to: 'project',
          evidence: [{ path: 'fixture.md', sha256: hash, attribution: 'fixture source' }] }, 'relationship'),
      ],
    },
  };
  for (const section of ['workspaces', 'memories', 'schedules', 'sessions', 'grants', 'consumers']) {
    input[section] = ['main', 'grid', 'hearth'].map(agentId => ({
      id: `${section}-${agentId}`, agentId, retained: { privatePointer: `private:${section}:${agentId}` },
    }));
  }
  for (const row of input.grants) Object.assign(row, {
    effective: row.agentId === 'grid' ? ['network-read'] : row.agentId === 'hearth' ? ['home-read'] : [],
    authority: 'effective', instanceId: 'fixture-runtime',
  });
  input.counts = Object.fromEntries(['workspaces', 'memories', 'schedules', 'sessions', 'grants', 'consumers']
    .map(key => [key, input[key].length]));
  Object.assign(input.counts, { identities: 3, records: input.knowledge.records.length,
    definitions: input.knowledge.ontology.definitions.length });
  const before = structuredClone(input);
  const inventory = createInventory(input);
  assert.deepEqual(input, before);
  assert.throws(() => createVocabularyCopy(input), /prerequisite/);
  assert.throws(() => createLensesPlan(inventory), /prerequisite/);
  assert.throws(() => createMemoryReview(inventory), /prerequisite/);
  const tampered = structuredClone(inventory);
  tampered.source.grants[0].effective = ['all'];
  assert.throws(() => createVocabularyCopy(tampered), /source changed/);
  for (const mutate of [
    value => { value.counts.sessions++; },
    value => { value.sessions[0].agentId = 'unknown'; },
    value => { value.checkpoint.restoreEvidence = {}; },
    value => { value.checkpoint.covers = ['identities']; },
  ]) {
    const invalid = structuredClone(input);
    mutate(invalid);
    assert.throws(() => createInventory(invalid));
  }
  const pending = createVocabularyCopy(inventory);
  assert.equal(pending.stages[1].data.unresolved.length, 6);
  assert.throws(() => createLensesPlan(pending), /review gaps/);
  const decide = (id, target, qualification) => ({ id, target, qualification, evidence: proof,
    reason: 'Reviewed fixture evidence without widening its meaning',
    sourceSha256: fingerprint(input.knowledge.records.find(row => row.id === id)) });
  const decisions = [
    decide('company', 'organization', 'business'),
    decide('writing', 'document', 'source-addressable-artifact'),
    decide('event', 'concept', 'lossy-event-or-transaction-semantics-retained'),
    decide('employment', 'member_of', 'established-person-organization'),
    decide('discussion', 'documents', 'source-document-describes-target'),
    decide('support', 'related_to', 'directed-association-with-legacy-subtype'),
  ];
  assert.throws(() => createVocabularyCopy(inventory, [{ ...decisions[0], sourceSha256: 'c'.repeat(64) }]), /stale/);
  assert.throws(() => createVocabularyCopy(inventory, [decisions[0], decisions[0]]), /duplicate/);
  assert.throws(() => createVocabularyCopy(inventory, [{ ...decisions[0], qualification: 'product' }]), /unsupported/);
  const copied = createVocabularyCopy(inventory, decisions);
  for (const mutate of [
    value => { value.memories.pop(); value.counts.memories--; },
    value => { value.baselines.recall.passed = false; },
    value => { value.grants[0].authority = 'configured'; },
    value => { value.grants[0].instanceId = 'previous-runtime'; },
    value => { value.baselines.permissions.instanceId = 'previous-runtime'; },
    value => { value.checkpoint.covers = ['knowledge']; delete value.checkpoint.restoreEvidence; },
  ]) {
    const scoped = structuredClone(input);
    mutate(scoped);
    const scopedInventory = createInventory(scoped);
    assert.equal(scopedInventory.stages[0].data.comprehensive, false);
    const scopedCopy = createVocabularyCopy(scopedInventory, decisions);
    assert.deepEqual(scopedCopy.stages[1].data.unresolved, []);
    assert.throws(() => createLensesPlan(scopedCopy), /comprehensive inventory/);
  }
  const stage = copied.stages[1].data;
  assert.deepEqual(stage.unresolved, []);
  assert.deepEqual(stage.copy.records.map(row => row.type),
    ['person', 'organization', 'project', 'document', 'concept', 'member_of', 'documents', 'related_to']);
  assert.equal(stage.comparison.sourceRecords, 8);
  assert.equal(stage.comparison.copyRecords, 8);
  assert.equal(stage.comparison.typeChanges, 8);
  for (const [index, original] of input.knowledge.records.entries()) {
    assert.deepEqual({ ...stage.copy.records[index], type: original.type }, original);
  }
  assert.deepEqual(restoreVocabularyCopy(copied), input.knowledge);
  assert.deepEqual(copied.source, input);
  const wrongEndpoint = structuredClone(input);
  wrongEndpoint.knowledge.records.find(row => row.id === 'employment').metadata.from = 'project';
  assert.throws(() => createInventory(wrongEndpoint), /incompatible/);
  const reversed = structuredClone(input);
  const employment = reversed.knowledge.records.find(row => row.id === 'employment');
  employment.eligible = false;
  [employment.metadata.from, employment.metadata.to] = [employment.metadata.to, employment.metadata.from];
  const reversedDecisions = decisions.map(row => row.id === 'employment' ? {
    ...row, sourceSha256: fingerprint(employment),
  } : row);
  const reversedCopy = createVocabularyCopy(createInventory(reversed), reversedDecisions);
  assert.equal(reversedCopy.stages[1].data.mappings.find(row => row.id === 'employment').target, null);
  assert.equal(reversedCopy.stages[1].data.copy.records.find(row => row.id === 'employment').metadata.from, 'company');
  const lenses = createLensesPlan(copied);
  assert.deepEqual(lenses.stages[2].data.personas.map(row => row.id), ['grid', 'hearth']);
  assert.equal(lenses.stages[2].data.grantsAuthority, false);
  assert.deepEqual(lenses.source.config, input.config);
  assert.deepEqual(lenses.source.grants, input.grants);
  const memory = createMemoryReview(lenses);
  assert.equal(memory.stages[3].data.memorySlot, 'knowledge');
  assert.equal(memory.stages[3].data.plugins.entries['memory-core'].enabled, false);
  assert.equal(memory.productionCutover, false);
  assert.deepEqual(memory.source, input);

  const imported = (name, kind = 'page') => ({ key: 'oc_' + fingerprint({ name, kind }).slice(0, 40),
    description: JSON.stringify(definition(name, kind)),
    ...(kind === 'relationship' ? { domain_concepts: ['person'], range_concepts: ['project'] } : {}) });
  const definitionVocabulary = { ...vocabulary,
    concepts: [...vocabulary.concepts, ...['Person', 'Project', 'Concept', 'Company'].map(name => imported(name))],
    relationship_types: [...vocabulary.relationship_types, imported('Supports', 'relationship')],
  };
  const structuralInventory = { schemaVersion: 1, capturedAt: input.capturedAt,
    agents: [{ id: 'main' }, { id: 'grid', configuredTools: { allow: ['network-read'] } }], schedules: [] };
  const definitionInput = { scope: 'private', inventoryScope: 'structural-and-definitions',
    structuralInventory, definitionVocabulary, structuralSha256: hash, definitionsSha256: hash };
  const definitionInventory = createInventory(definitionInput);
  const definitionCopy = createVocabularyCopy(definitionInventory);
  const definitionData = definitionCopy.stages[1].data;
  assert.equal(definitionData.unresolved.length, 2);
  assert.equal(definitionData.collisions.length, 3, 'Case-mapped legacy definitions cannot silently merge with native types');
  assert.deepEqual(definitionData.comparison.keyChanges.map(row => row.to), ['person', 'project', 'concept']);
  assert.deepEqual(definitionData.comparison.counts, { concepts: { source: 12, copy: 12 },
    relationship_types: { source: 6, copy: 6 } });
  assert.deepEqual(definitionData.copy.relationship_types, definitionVocabulary.relationship_types);
  for (const [index, original] of definitionVocabulary.concepts.entries()) {
    assert.deepEqual({ ...definitionData.copy.concepts[index], key: original.key }, original);
  }
  assert.deepEqual(restoreVocabularyCopy(definitionCopy), definitionVocabulary);
  assert.throws(() => createLensesPlan(definitionCopy), /comprehensive inventory/);
  assert.throws(() => createVocabularyCopy(definitionInventory, decisions), /Definition-only/);
  const lowercaseInput = structuredClone(definitionInput);
  const aliases = { Person: 'person', Project: 'project', Concept: 'concept' };
  lowercaseInput.definitionVocabulary.concepts = definitionVocabulary.concepts.map(row => {
    if (!row.key.startsWith('oc_')) return row;
    const name = JSON.parse(row.description).name;
    return Object.hasOwn(aliases, name) ? imported(aliases[name]) : row;
  });
  const lowercaseCopy = createVocabularyCopy(createInventory(lowercaseInput));
  assert.deepEqual(lowercaseCopy.stages[1].data.comparison.keyChanges.map(row => row.to), ['person', 'project', 'concept']);
  assert.equal(lowercaseCopy.stages[1].data.collisions.length, 3);
  assert.equal(lowercaseCopy.stages[1].data.unresolved.length, 2);
  assert.deepEqual(restoreVocabularyCopy(lowercaseCopy), lowercaseInput.definitionVocabulary);
  const importedNativeName = structuredClone(definitionInput);
  importedNativeName.definitionVocabulary.concepts.push(imported('organization'));
  const importedNativeCopy = createVocabularyCopy(createInventory(importedNativeName));
  assert.equal(importedNativeCopy.stages[1].data.mappings.find(row =>
    row.originalKey === imported('organization').key).target, null, 'Other imported native-looking names are not semantic equivalence');

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'frost-migration-'));
  try {
    const backup = Buffer.from('fixture complete checkpoint bytes\n');
    input.checkpoint.sha256 = createHash('sha256').update(backup).digest('hex');
    const sourceFile = path.join(directory, 'export.json'), checkpoint = path.join(directory, 'backup.bin');
    const sourceBytes = JSON.stringify(input) + '\n';
    await fs.writeFile(sourceFile, sourceBytes);
    await fs.writeFile(checkpoint, backup);
    const inventoryDirectory = path.join(directory, 'inventory');
    const args = ['--phase', 'inventory', '--source', sourceFile, '--checkpoint', checkpoint, '--output', inventoryDirectory];
    stageMigration(args);
    assert.equal(await fs.readFile(path.join(inventoryDirectory, 'source.private.json'), 'utf8'), sourceBytes);
    assert.deepEqual(await fs.readFile(path.join(inventoryDirectory, 'checkpoint.private.bin')), backup);
    assert.throws(() => stageMigration(args), /new directory/);
    await fs.writeFile(checkpoint, 'damaged');
    assert.throws(() => stageMigration([...args.slice(0, -1), path.join(directory, 'bad-checkpoint')]), /Checkpoint bytes/);
    await fs.writeFile(checkpoint, backup);
    assert.throws(() => stageMigration([...args.slice(0, -1), path.join(__dirname, '..', 'private-migration-test')]),
      /outside the repository/);
    const decisionsFile = path.join(directory, 'decisions.json');
    await fs.writeFile(decisionsFile, JSON.stringify(decisions));
    const copyDirectory = path.join(directory, 'copy');
    stageMigration(['--phase', 'vocabulary', '--source', path.join(inventoryDirectory, 'bundle.private.json'),
      '--decisions', decisionsFile, '--output', copyDirectory]);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(copyDirectory, 'rollback.private.json'), 'utf8')), input.knowledge);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(copyDirectory, 'vocabulary-copy.private.json'), 'utf8')), stage.copy);
    assert.equal(await fs.readFile(sourceFile, 'utf8'), sourceBytes);
    const receipt = JSON.parse(await fs.readFile(path.join(copyDirectory, 'receipt.json'), 'utf8'));
    for (const [name, expected] of Object.entries(receipt.files)) {
      assert.equal(createHash('sha256').update(await fs.readFile(path.join(copyDirectory, name))).digest('hex'), expected);
    }
    const structureFile = path.join(directory, 'structure.json'), definitionsFile = path.join(directory, 'definitions.json');
    await fs.writeFile(structureFile, JSON.stringify(structuralInventory));
    await fs.writeFile(definitionsFile, JSON.stringify(definitionVocabulary));
    const scopedDirectory = path.join(directory, 'scoped');
    stageMigration(['--phase', 'inventory', '--source', structureFile, '--definitions', definitionsFile,
      '--output', scopedDirectory]);
    const scopedCopyDirectory = path.join(directory, 'scoped-copy');
    stageMigration(['--phase', 'vocabulary', '--source', path.join(scopedDirectory, 'bundle.private.json'),
      '--output', scopedCopyDirectory]);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(scopedCopyDirectory, 'vocabulary-copy.private.json'), 'utf8')),
      definitionData.copy);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(scopedCopyDirectory, 'rollback.private.json'), 'utf8')),
      definitionVocabulary);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
  console.log('Offline staged migration: ordered gates, private byte copies, semantic review, directed endpoints, rollback, '
    + 'original grants/history and occupied memory slot preserved; no native operations.');
}

async function main() {
  const ontologyModule = path.join(__dirname, '..', 'lib', 'keeperOntology.js');
  const migrationModule = path.join(__dirname, '..', 'lib', 'frostMigration.js');
  const stagingModule = path.join(__dirname, '..', 'scripts', 'stage-frost-migration.js');
  const noN3Script = `
    const assert = require('node:assert/strict');
    const Module = require('node:module');
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
      if (request === 'n3') {
        const error = new Error("Cannot find module 'n3'");
        error.code = 'MODULE_NOT_FOUND';
        throw error;
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    const { validateVocabulary, serializeOntology } = require(${JSON.stringify(ontologyModule)});
    const migration = require(${JSON.stringify(migrationModule)});
    const staging = require(${JSON.stringify(stagingModule)});
    const vocabulary = { concepts: [{ key: 'entity', description: 'Entity' }], relationship_types: [] };
    validateVocabulary(vocabulary);
    assert.equal(typeof migration.createVocabularyCopy, 'function');
    assert.equal(typeof staging.main, 'function');
    (async () => {
      await assert.rejects(serializeOntology(vocabulary),
        error => error.code === 'MODULE_NOT_FOUND' && /n3/.test(error.message));
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  execFileSync(process.execPath, ['-e', noN3Script], { encoding: 'utf8' });

  const { default: Validator } = await import('rdf-validate-shacl');
  const db = new PGlite();
  try {
    await db.waitReady;
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql']) {
      await db.exec(await fs.readFile(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    const vocabulary = await createKeeperRepository(db).ontology();
    await migrationControls(vocabulary);
    assert.equal(vocabulary.concepts.length, 8);
    assert.equal(vocabulary.relationship_types.length, 5);
    assert.deepEqual(await ontologyRepresentation(vocabulary), vocabulary, 'Existing JSON clients are unchanged');
    const turtle = await serializeOntology(vocabulary);
    const shapes = await serializeOntology(vocabulary, 'shacl');
    const owl = parse(turtle);
    assert.ok(owl.has(DataFactory.quad(namedNode(ONTOLOGY_IRI), term('rdf', 'type'), term('owl', 'Ontology'))));
    for (const concept of vocabulary.concepts) {
      assert.ok(owl.has(DataFactory.quad(term('keeper', concept.key), term('rdf', 'type'), term('owl', 'Class'))));
      assert.equal(one(owl, term('keeper', concept.key), term('rdfs', 'comment')).value, concept.description);
    }
    for (const relationship of vocabulary.relationship_types) {
      const property = term('keeper', relationship.key);
      assert.ok(owl.has(DataFactory.quad(property, term('rdf', 'type'), term('owl', 'ObjectProperty'))));
      for (const [side, column] of [['domain', 'domain_concepts'], ['range', 'range_concepts']]) {
        const expression = one(owl, property, term('rdfs', side));
        const classes = expression.termType === 'BlankNode'
          ? list(owl, one(owl, expression, term('owl', 'unionOf'))) : [expression];
        assert.deepEqual(classes.map(item => item.value).sort(),
          relationship[column].map(key => NAMESPACE + key).sort(),
          'Multiple SQL endpoint choices are a union, never intersecting domain/range axioms');
      }
    }
    for (const characteristic of ['TransitiveProperty', 'SymmetricProperty', 'FunctionalProperty', 'InverseFunctionalProperty']) {
      assert.equal(owl.countQuads(null, term('rdf', 'type'), term('owl', characteristic), null), 0);
    }
    for (const predicate of ['sameAs', 'equivalentClass', 'equivalentProperty', 'hasKey', 'imports']) {
      assert.equal(owl.countQuads(null, term('owl', predicate), null, null), 0);
    }
    const preamble = `@prefix k: <${NAMESPACE}> . @prefix e: <urn:fixture:> .\n`;
    async function conforms(data) {
      const report = await new Validator(parse(shapes)).validate(parse(preamble + data));
      return report.conforms;
    }
    assert.equal(await conforms('e:device a k:device; k:name "Router"; k:located_in e:room. '
      + 'e:room a k:place; k:name "Office".'), true);
    assert.equal(await conforms('e:person a k:person; k:name "Fixture"; k:member_of e:org. '
      + 'e:org a k:organization; k:name "Group".'), true);
    for (const invalid of [
      'e:device a k:device; k:name "Router"; k:located_in e:service. e:service a k:service; k:name "DNS".',
      'e:place a k:place; k:name "Office"; k:depends_on e:service. e:service a k:service; k:name "DNS".',
      'e:device a k:device; k:name "Router"; k:located_in e:untyped.',
      'e:device a k:device; k:name "Router"; k:located_in "Office".',
      'e:device a k:device.',
      'e:device a k:device; k:name ""; k:name "Router".',
    ]) assert.equal(await conforms(invalid), false, 'Planted invalid data must fail actual SHACL validation');
    const escaped = structuredClone(vocabulary);
    escaped.concepts[0].description = 'Quotes " and backslash \\ and\nnewlines';
    assert.equal(one(parse(await serializeOntology(escaped)), term('keeper', escaped.concepts[0].key),
      term('rdfs', 'comment')).value, escaped.concepts[0].description);
    const broken = structuredClone(vocabulary);
    broken.relationship_types[0].range_concepts = ['unknown'];
    await assert.rejects(serializeOntology(broken), /Unknown Keeper/);
    await assert.rejects(ontologyRepresentation(vocabulary, 'xml'), /Ontology format/);
    for (const [file, actual] of [['keeper.ttl', turtle], ['keeper.shacl.ttl', shapes]]) {
      assert.equal(await fs.readFile(path.join(__dirname, '..', 'docs', 'ontology', file), 'utf8'), actual,
        'Committed artifacts must match the actual SQL vocabulary; regenerate with npm run ontology:export');
    }
    console.log('Keeper OWL/RDF: parsed SQL-aligned classes/unions, evidence vocabulary, deterministic artifacts, '
      + 'escaping and actual SHACL positive/failing controls passed; no inference or live graph export claimed.');
  } finally { await db.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
