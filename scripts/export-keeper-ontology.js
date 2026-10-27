'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { serializeOntology } = require('../lib/keeperOntology');

async function main() {
  const db = new PGlite();
  try {
    await db.waitReady;
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql']) {
      await db.exec(await fs.readFile(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    const vocabulary = await createKeeperRepository(db).ontology();
    const directory = path.join(__dirname, '..', 'docs', 'ontology');
    await fs.mkdir(directory, { recursive: true });
    for (const [file, format] of [['keeper.ttl', 'turtle'], ['keeper.shacl.ttl', 'shacl']]) {
      await fs.writeFile(path.join(directory, file), await serializeOntology(vocabulary, format), 'utf8');
    }
    console.log('Exported OWL/RDF and SHACL from the actual disposable Keeper SQL vocabulary; no live data accessed.');
  } finally { await db.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
