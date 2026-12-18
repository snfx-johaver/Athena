'use strict';

const { KeeperError } = require('./keeperKnowledge');

const NAMESPACE = 'https://www.snfx.nl/ontology/keeper#';
const ONTOLOGY_IRI = 'https://www.snfx.nl/ontology/keeper';
const PREFIXES = {
  keeper: NAMESPACE,
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  owl: 'http://www.w3.org/2002/07/owl#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  sh: 'http://www.w3.org/ns/shacl#',
};
function validateVocabulary(vocabulary) {
  if (!Array.isArray(vocabulary?.concepts) || !vocabulary.concepts.length
      || !Array.isArray(vocabulary.relationship_types)) throw new KeeperError('Keeper ontology vocabulary is unavailable', 503);
  const keys = new Set();
  for (const item of [...vocabulary.concepts, ...vocabulary.relationship_types]) {
    if (!/^[a-z][a-z0-9_]{0,119}$/.test(item.key) || keys.has(item.key)
        || typeof item.description !== 'string' || !item.description.trim()) {
      throw new KeeperError('Invalid or duplicate Keeper ontology term', 503);
    }
    keys.add(item.key);
  }
  const concepts = new Set(vocabulary.concepts.map(item => item.key));
  for (const relationship of vocabulary.relationship_types) {
    for (const side of ['domain_concepts', 'range_concepts']) {
      if (!Array.isArray(relationship[side]) || !relationship[side].length
          || new Set(relationship[side]).size !== relationship[side].length
          || relationship[side].some(key => !concepts.has(key))) {
        throw new KeeperError('Unknown Keeper relationship endpoint concept', 503);
      }
    }
  }
}

async function serializeOntology(vocabulary, format = 'turtle') {
  if (!['turtle', 'shacl'].includes(format)) throw new KeeperError('Ontology format must be json, turtle or shacl');
  validateVocabulary(vocabulary);
  const { DataFactory, Writer } = require('n3');
  const { namedNode, blankNode, literal, quad } = DataFactory;
  const term = name => {
    const [prefix, local] = name.split(':');
    return namedNode(PREFIXES[prefix] + local);
  };
  const writer = new Writer({ prefixes: PREFIXES });
  const add = (subject, predicate, object) => writer.addQuad(quad(subject, term(predicate), object));
  let node = 0;
  const blank = () => blankNode(`keeper${++node}`);
  function list(values) {
    if (!values.length) return term('rdf:nil');
    const head = blank();
    let current = head;
    values.forEach((value, index) => {
      add(current, 'rdf:first', value);
      const next = index === values.length - 1 ? term('rdf:nil') : blank();
      add(current, 'rdf:rest', next);
      current = next;
    });
    return head;
  }
  const cls = key => term(`keeper:${key}`);
  const integer = value => literal(String(value), term('xsd:integer'));
  function propertyShape(subject, path, constraints) {
    const shape = blank();
    add(subject, 'sh:property', shape);
    add(shape, 'sh:path', path);
    for (const [predicate, value] of constraints) add(shape, predicate, value);
  }
  if (format === 'turtle') {
    const ontology = namedNode(ONTOLOGY_IRI);
    add(ontology, 'rdf:type', term('owl:Ontology'));
    add(ontology, 'owl:versionIRI', namedNode(`${ONTOLOGY_IRI}/1.0.0`));
    add(ontology, 'owl:versionInfo', literal('1.0.0'));
    add(ontology, 'rdfs:label', literal('Keeper knowledge ontology', 'en'));
    add(ontology, 'rdfs:comment', literal(
      'Vocabulary, not personal data. Source observations are claims, not verified live truth. '
      + 'No reasoner, identity inference or device authority is activated by this document.', 'en'));
    const classes = [
      ['Entity', 'An explicitly identified entity. Names do not establish identity.'],
      ['SourceIdentity', 'An explicit namespace/source-key mapping to an entity; not owl:sameAs.'],
      ['Observation', 'Stable identity of a source-backed claim; its revisions carry evidence and status.'],
      ['Revision', 'An immutable assertion or retraction of an observation, with source and validity.'],
      ['OperationalState', 'A separately expiring state observation; expiry is not a live probe.'],
    ];
    for (const [key, description] of classes) {
      add(cls(key), 'rdf:type', term('owl:Class'));
      add(cls(key), 'rdfs:label', literal(key, 'en'));
      add(cls(key), 'rdfs:comment', literal(description, 'en'));
    }
    for (const concept of vocabulary.concepts) {
      add(cls(concept.key), 'rdf:type', term('owl:Class'));
      add(cls(concept.key), 'rdfs:subClassOf', cls('Entity'));
      add(cls(concept.key), 'rdfs:label', literal(concept.key, 'en'));
      add(cls(concept.key), 'rdfs:comment', literal(concept.description, 'en'));
    }
    function union(keys) {
      if (keys.length === 1) return cls(keys[0]);
      const expression = blank();
      add(expression, 'rdf:type', term('owl:Class'));
      add(expression, 'owl:unionOf', list(keys.map(cls)));
      return expression;
    }
    for (const relationship of vocabulary.relationship_types) {
      const property = cls(relationship.key);
      add(property, 'rdf:type', term('owl:ObjectProperty'));
      add(property, 'rdfs:label', literal(relationship.key, 'en'));
      add(property, 'rdfs:comment', literal(relationship.description, 'en'));
      add(property, 'rdfs:domain', union(relationship.domain_concepts));
      add(property, 'rdfs:range', union(relationship.range_concepts));
    }
    for (const [key, domain, range, description] of [
      ['identityEntity', 'SourceIdentity', 'Entity', 'The entity explicitly linked by this source identity.'],
      ['subjectEntity', 'Observation', 'Entity', 'The subject of a remembered claim.'],
      ['targetEntity', 'Observation', 'Entity', 'The target of a relationship claim, absent for a fact.'],
      ['observation', 'Revision', 'Observation', 'The stable observation revised by this immutable revision.'],
      ['stateEntity', 'OperationalState', 'Entity', 'The entity whose expiring state was observed.'],
    ]) {
      add(cls(key), 'rdf:type', term('owl:ObjectProperty'));
      add(cls(key), 'rdfs:domain', cls(domain));
      add(cls(key), 'rdfs:range', cls(range));
      add(cls(key), 'rdfs:comment', literal(description, 'en'));
    }
    for (const [key, range, description] of [
      ['name', 'string', 'Display name, not an identity key.'],
      ['namespace', 'string', 'Case-sensitive source identity namespace.'],
      ['sourceKey', 'string', 'Case-sensitive key supplied by the source.'],
      ['sourceSystem', 'string', 'Evidence source, not an authentication or verification claim.'],
      ['predicate', 'string', 'Source-described predicate key of an observation.'],
      ['value', null, 'JSON value represented using the rdf:JSON datatype; relationship values may be JSON null.'],
      ['status', 'string', 'Revision status: asserted or retracted. Retraction is not a negative OWL assertion.'],
      ['reason', 'string', 'Explicit explanation of a correction or retraction.'],
      ['revision', 'positiveInteger', 'Positive optimistic revision number.'],
      ['observedAt', 'dateTime', 'When the source evidence was observed.'],
      ['recordedAt', 'dateTime', 'When Keeper recorded the evidence.'],
      ['validFrom', 'dateTime', 'Inclusive start of claim validity; not proof of live truth.'],
      ['validUntil', 'dateTime', 'Optional exclusive end of claim validity.'],
      ['expiresAt', 'dateTime', 'Exclusive expiry of operational-state evidence.'],
      ['stateKey', 'string', 'Key of a separately expiring state value.'],
    ]) {
      add(cls(key), 'rdf:type', term('owl:DatatypeProperty'));
      if (range) add(cls(key), 'rdfs:range', term(`xsd:${range}`));
      add(cls(key), 'rdfs:comment', literal(description, 'en'));
    }
  } else {
    const shape = cls('EntityShape');
    add(shape, 'rdf:type', term('sh:NodeShape'));
    for (const concept of vocabulary.concepts) add(shape, 'sh:targetClass', cls(concept.key));
    add(shape, 'sh:nodeKind', term('sh:IRI'));
    propertyShape(shape, cls('name'), [
      ['sh:minCount', integer(1)], ['sh:maxCount', integer(1)],
      ['sh:datatype', term('xsd:string')], ['sh:minLength', integer(1)], ['sh:maxLength', integer(300)],
    ]);
    function allowedClasses(keys) {
      return list(keys.map(key => {
        const option = blank();
        add(option, 'sh:class', cls(key));
        return option;
      }));
    }
    for (const relationship of vocabulary.relationship_types) {
      const relationShape = cls(`${relationship.key}Shape`);
      add(relationShape, 'rdf:type', term('sh:NodeShape'));
      add(relationShape, 'sh:targetSubjectsOf', cls(relationship.key));
      add(relationShape, 'sh:nodeKind', term('sh:IRI'));
      add(relationShape, 'sh:or', allowedClasses(relationship.domain_concepts));
      propertyShape(relationShape, cls(relationship.key), [
        ['sh:nodeKind', term('sh:IRI')], ['sh:or', allowedClasses(relationship.range_concepts)],
      ]);
    }
  }
  return new Promise((resolve, reject) => writer.end((error, result) => error ? reject(error) : resolve(result)));
}

async function ontologyRepresentation(vocabulary, format = 'json') {
  if (format === 'json') return vocabulary;
  return { format, media_type: 'text/turtle', ontology_iri: ONTOLOGY_IRI,
    inference: false, content: await serializeOntology(vocabulary, format) };
}

module.exports = { NAMESPACE, ONTOLOGY_IRI, serializeOntology, ontologyRepresentation, validateVocabulary };
