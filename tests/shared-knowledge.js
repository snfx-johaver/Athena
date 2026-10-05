'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const sharedKnowledge = require('../lib/sharedKnowledge');
const siteKnowledge = require('../lib/siteKnowledgeSources');

async function main() {
  const root = path.join(__dirname, '..');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const schema = fs.readFileSync(path.join(root, 'migrate', 'schema.sql'), 'utf8');
  const embeddings = fs.readFileSync(path.join(root, 'social', 'embeddings.js'), 'utf8');

  assert.deepStrictEqual(sharedKnowledge.trustDomainsFor('openclaw'), ['private', 'shared']);
  assert.deepStrictEqual(sharedKnowledge.trustDomainsFor('scout'), ['work', 'shared']);
  assert.deepStrictEqual(sharedKnowledge.trustDomainsFor('unknown'), []);

  const privateDocument = sharedKnowledge.normaliseKnowledgeDocument({
    source_key: 'agents/nexus',
    title: 'NEXUS',
    content: 'Current private operating knowledge.',
    trust_domain: 'private',
  }, 'openclaw');
  assert.strictEqual(privateDocument.document.sourceSystem, 'openclaw');
  assert.strictEqual(privateDocument.document.visibility, 'private');
  assert.match(privateDocument.document.sourceHash, /^[a-f0-9]{64}$/);

  assert.match(
    sharedKnowledge.normaliseKnowledgeDocument({
      source_key: 'forbidden',
      content: 'Must not cross the boundary.',
      trust_domain: 'work',
    }, 'openclaw').error,
    /cannot publish/
  );
  assert.strictEqual(siteKnowledge.frostBoardSource({
    id: 'board-id',
    slug: 'nexus-status',
    body_md: 'Current work.',
    metadata: { trust_domain: 'work', producer: 'scout' },
  }).metadata.trust_domain, 'work');
  assert.match(
    sharedKnowledge.normaliseKnowledgeDocument({
      source_key: 'forbidden',
      content: 'Must not cross the boundary.',
      trust_domain: 'private',
    }, 'scout').error,
    /cannot publish/
  );

  const syncModule = await import(pathToFileURL(path.join(
    root,
    'integrations',
    'openclaw',
    'snfx-board-publisher',
    'knowledge-sync.mjs'
  )).href);
  const manifestPath = path.join(
    root,
    'integrations',
    'openclaw',
    'snfx-board-publisher',
    'knowledge-manifest.json'
  );
  const documents = await syncModule.manifestDocuments(manifestPath);
  assert(documents.length >= 13, 'execution contracts must publish defaults and every canonical agent');
  assert(documents.every(document => document.trust_domain === 'shared'));
  assert(documents.some(document => document.agent_key === 'nexus'));
  assert(documents.some(document => document.document_type === 'execution-contract-defaults'));

  assert.match(schema, /CREATE TABLE IF NOT EXISTS knowledge_documents/);
  assert.match(schema, /UNIQUE \(source_system, source_key\)/);
  assert.match(schema, /CHECK \(trust_domain IN \('work', 'private', 'shared'\)\)/);
  assert.match(server, /FROST_SCOUT_KNOWLEDGE/);
  assert.match(server, /FROST_OPENCLAW_KNOWLEDGE/);
  assert.match(server, /`\$\{prefix\}_WRITE_TOKEN`/);
  assert.match(server, /`\$\{prefix\}_READ_TOKEN`/);
  assert.match(server, /req\.frostKnowledgeDomains = sharedKnowledge\.trustDomainsFor\(runtime\)/);
  assert.match(server, /\/api\/frost\/knowledge\/documents/);
  assert.match(server, /\/api\/frost\/knowledge\/search/);
  assert.match(server, /\/api\/frost\/knowledge\/get/);
  assert.match(server, /siteEmbeddings\.SOURCE_SITE_CONTENT/);
  assert.match(server, /siteEmbeddings\.SOURCE_FROST_BOARD/);
  assert.match(server, /trustDomains: req\.frostKnowledgeDomains/);
  assert.match(embeddings, /metadata->>'trust_domain' = ANY\(\$8::text\[\]\)/);

  console.log(`shared-knowledge: ${documents.length} allowlisted documents validated`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
