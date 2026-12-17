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
  }, 'openclaw', { observedAt: '2026-10-08T20:00:00.000Z' });
  assert.strictEqual(privateDocument.document.sourceSystem, 'openclaw');
  assert.strictEqual(privateDocument.document.visibility, 'private');
  assert.match(privateDocument.document.sourceHash, /^[a-f0-9]{64}$/);
  assert.deepStrictEqual(privateDocument.document.metadata.provenance, {
    schema_version: 1,
    publisher_runtime: 'openclaw',
    source_system: 'openclaw',
    source_key: 'agents/nexus',
    source_path: '',
    source_hash: privateDocument.document.sourceHash,
    source_updated_at: null,
    observed_at: '2026-10-08T20:00:00.000Z',
    ingested_at: '2026-10-08T20:00:00.000Z',
    trust_domain: 'private',
    document_type: 'document',
  });

  assert.match(
    sharedKnowledge.normaliseKnowledgeDocument({
      source_key: 'forbidden',
      content: 'Must not cross the boundary.',
      trust_domain: 'work',
    }, 'openclaw').error,
    /cannot publish/
  );

  const spoofed = sharedKnowledge.normaliseKnowledgeDocument({
    source_key: 'agents/aureus',
    content: 'Measured private knowledge.',
    trust_domain: 'private',
    metadata: {
      producer: 'scout',
      trust_domain: 'work',
      provenance: {
        publisher_runtime: 'scout',
        source_system: 'scout',
        source_key: 'spoofed',
        source_path: 'spoofed',
        source_hash: 'f'.repeat(64),
        trust_domain: 'work',
        observed_at: '2026-01-01T00:00:00Z',
      },
    },
    provenance: {
      publisher_runtime: 'scout',
      source_system: 'scout',
      source_key: 'spoofed',
      source_path: 'spoofed',
      source_hash: 'f'.repeat(64),
      trust_domain: 'work',
      observed_at: '2026-01-01T00:00:00Z',
    },
  }, 'openclaw', { observedAt: '2026-10-08T21:00:00Z' });
  assert.ifError(spoofed.error);
  assert.strictEqual(spoofed.document.metadata.producer, 'openclaw');
  assert.strictEqual(spoofed.document.metadata.trust_domain, 'private');
  assert.strictEqual(spoofed.document.metadata.provenance.source_system, 'openclaw');
  assert.strictEqual(spoofed.document.metadata.provenance.source_key, 'agents/aureus');
  assert.strictEqual(spoofed.document.metadata.provenance.source_path, '');
  assert.strictEqual(spoofed.document.metadata.provenance.trust_domain, 'private');
  assert.notStrictEqual(spoofed.document.metadata.provenance.source_hash, 'f'.repeat(64));

  assert.match(sharedKnowledge.normaliseKnowledgeDocument({
    source_key: 'bad-hash',
    content: 'Measured content.',
    trust_domain: 'private',
    source_hash: 'f'.repeat(64),
  }, 'openclaw').error, /does not match content/);
  assert.match(sharedKnowledge.normaliseKnowledgeDocument({
    source_key: 'bad-time',
    content: 'Measured content.',
    trust_domain: 'private',
    provenance: { observed_at: 'not-a-time' },
  }, 'openclaw').error, /observed_at is invalid/);
  assert.match(sharedKnowledge.normaliseKnowledgeDocument({
    source_key: 'large-provenance',
    content: 'Measured content.',
    trust_domain: 'private',
    provenance: { note: 'x'.repeat(sharedKnowledge.PROVENANCE_MAX_BYTES) },
  }, 'openclaw').error, /provenance exceeds/);
  assert.match(sharedKnowledge.normaliseKnowledgeDocument({
    source_key: 'large-metadata-provenance',
    content: 'Measured content.',
    trust_domain: 'private',
    provenance: {},
    metadata: { provenance: { note: 'x'.repeat(sharedKnowledge.PROVENANCE_MAX_BYTES) } },
  }, 'openclaw').error, /provenance exceeds/);

  const deterministicA = sharedKnowledge.normaliseKnowledgeDocument({
    source_key: 'deterministic',
    content: 'Same bytes.',
    trust_domain: 'private',
  }, 'openclaw');
  const deterministicB = sharedKnowledge.normaliseKnowledgeDocument({
    source_key: 'deterministic',
    content: 'Same bytes.',
    trust_domain: 'private',
  }, 'openclaw');
  assert.strictEqual(deterministicA.document.sourceHash, deterministicB.document.sourceHash);

  const publicResult = sharedKnowledge.publicKnowledgeResult({
    id: 'knowledge-1',
    source_system: 'openclaw',
    source_key: 'agents/aureus',
    document_type: 'agent-note',
    agent_key: 'aureus',
    title: 'Measured note',
    content: 'Measured content.',
    trust_domain: 'private',
    source_path: 'notes/aureus.md',
    source_hash: deterministicA.document.sourceHash,
    source_updated_at: new Date('2026-10-08T19:00:00Z'),
    updated_at: new Date('2026-10-08T21:00:00Z'),
    metadata: {
      producer: 'scout',
      trust_domain: 'work',
      provenance: { source_key: 'spoofed', source_hash: 'f'.repeat(64) },
    },
  });
  assert.strictEqual(publicResult.source_system, 'openclaw');
  assert.strictEqual(publicResult.trust_domain, 'private');
  assert.strictEqual(publicResult.provenance.source_key, 'agents/aureus');
  assert.strictEqual(publicResult.provenance.source_hash, deterministicA.document.sourceHash);
  assert.strictEqual(publicResult.provenance.observed_at, '2026-10-08T21:00:00.000Z');
  assert.strictEqual(publicResult.metadata.provenance.source_key, 'spoofed');
  assert.strictEqual(siteKnowledge.frostBoardSource({
    id: 'board-id',
    slug: 'nexus-status',
    body_md: 'Current work.',
    metadata: { trust_domain: 'work', producer: 'scout' },
  }).metadata.trust_domain, 'work');
  assert.strictEqual(siteKnowledge.frostBoardSource({ id: 'legacy-public', visibility: 'public' }).visibility, 'private');
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => ({ ok: true, json: async () => ({ data: [{ embedding: [1, 2, 3] }] }) });
    const stored = [
      { source_type: 'blog_post', source_id: 'public-blog', visibility: 'public' },
      { source_type: 'frost_board', source_id: 'private-board', visibility: 'public',
        metadata: { agent_key: 'grid', board_slug: 'openclaw-grid-presentation-actions', trust_domain: 'private' } },
      { source_type: 'frost_board', source_id: 'old-people', visibility: 'private',
        metadata: { agent_key: 'hub', board_slug: 'hub-one-on-one-prep' } },
      { source_type: 'frost_board', source_id: 'old-work', visibility: 'private',
        metadata: { agent_key: 'atlas', producer: ' SCOUT ' } },
    ];
    const config = { localaiUrl: 'http://127.0.0.1:8080', embeddingModel: 'fixture', embeddingDimensions: 3,
      db: { async query(sql) {
        assert.match(sql, /source_type <> 'frost_board'/);
        return { rows: stored };
      } } };
    const rag = require('../social/embeddings');
    assert.deepStrictEqual((await rag.search('query', config)).map(row => row.source_id), ['public-blog']);
    assert.deepStrictEqual((await rag.search('query', config, { isAdmin: true })).map(row => row.source_id),
      ['public-blog', 'private-board']);
    assert.strictEqual(stored[1].visibility, 'public', 'Reads must not rewrite preserved historical metadata');
  } finally { global.fetch = originalFetch; }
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
  assert.equal(documents.length, 9, 'execution contracts must publish defaults and each of the eight canonical agents');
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
