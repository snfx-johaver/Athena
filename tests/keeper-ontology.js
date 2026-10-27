'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Parser, Store, DataFactory } = require('n3');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { NAMESPACE, ONTOLOGY_IRI, serializeOntology, ontologyRepresentation } = require('../lib/keeperOntology');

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

async function main() {
  const { default: Validator } = await import('rdf-validate-shacl');
  const db = new PGlite();
  try {
    await db.waitReady;
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql']) {
      await db.exec(await fs.readFile(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    const vocabulary = await createKeeperRepository(db).ontology();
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
