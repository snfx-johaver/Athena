'use strict';

const crypto = require('crypto');

const RUNTIME_DOMAINS = Object.freeze({
  scout: Object.freeze(['work', 'shared']),
  openclaw: Object.freeze(['private', 'shared']),
});

function trustDomainsFor(runtime) {
  return RUNTIME_DOMAINS[runtime] ? [...RUNTIME_DOMAINS[runtime]] : [];
}

function safeKey(value, max) {
  return String(value || '').trim().replace(/[^a-zA-Z0-9._:/-]/g, '-').slice(0, max);
}

function normaliseKnowledgeDocument(raw, runtime) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Document must be an object' };
  }
  const allowedDomains = trustDomainsFor(runtime);
  if (!allowedDomains.length) return { error: 'Unknown knowledge publisher' };

  const sourceKey = safeKey(raw.source_key || raw.sourceKey, 240);
  if (!sourceKey) return { error: 'source_key is required' };
  const content = String(raw.content || '').trim();
  if (!content) return { error: 'content is required', sourceKey };
  if (content.length > 50000) return { error: 'content exceeds 50000 characters', sourceKey };

  const trustDomain = String(
    raw.trust_domain || raw.trustDomain || (runtime === 'scout' ? 'work' : 'private')
  ).trim().toLowerCase();
  if (!allowedDomains.includes(trustDomain)) {
    return { error: `${runtime} cannot publish to the ${trustDomain || 'empty'} trust domain`, sourceKey };
  }

  const metadata = raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
    ? raw.metadata
    : {};
  if (JSON.stringify(metadata).length > 32768) {
    return { error: 'metadata exceeds 32768 characters', sourceKey };
  }

  const sourceUpdatedAt = raw.source_updated_at || raw.sourceUpdatedAt;
  const parsedUpdatedAt = sourceUpdatedAt ? new Date(sourceUpdatedAt) : null;
  if (parsedUpdatedAt && Number.isNaN(parsedUpdatedAt.getTime())) {
    return { error: 'source_updated_at is invalid', sourceKey };
  }

  return {
    document: {
      sourceSystem: runtime,
      sourceKey,
      documentType: safeKey(raw.document_type || raw.documentType || 'document', 80) || 'document',
      agentKey: safeKey(raw.agent_key || raw.agentKey, 40) || null,
      title: String(raw.title || sourceKey).trim().slice(0, 500),
      content,
      visibility: 'private',
      trustDomain,
      sourcePath: String(raw.source_path || raw.sourcePath || '').trim().slice(0, 500),
      sourceHash: String(raw.source_hash || raw.sourceHash || '').trim().toLowerCase()
        .replace(/[^a-f0-9]/g, '').slice(0, 64)
        || crypto.createHash('sha256').update(content).digest('hex'),
      sourceUpdatedAt: parsedUpdatedAt ? parsedUpdatedAt.toISOString() : null,
      metadata: {
        ...metadata,
        producer: runtime,
        trust_domain: trustDomain,
      },
    },
  };
}

function publicKnowledgeResult(row) {
  const metadata = row.metadata || {};
  return {
    id: row.id,
    source_system: row.source_system || metadata.source_system
      || metadata.producer || metadata.action_runtime || '',
    source_key: row.source_key || metadata.source_key || row.slug || String(row.source_id || ''),
    document_type: row.document_type || metadata.document_type || row.source_type || 'document',
    agent_key: row.agent_key || metadata.agent_key || metadata.agentId || null,
    title: row.title,
    content: String(row.content || row.content_preview || '').slice(0, 1600),
    trust_domain: row.trust_domain || metadata.trust_domain || null,
    source_path: row.source_path || metadata.source_path || row.slug || '',
    source_hash: row.source_hash || metadata.source_hash || '',
    source_updated_at: row.source_updated_at,
    updated_at: row.updated_at,
    similarity: row.similarity == null ? null : Number(row.similarity),
    metadata,
  };
}

module.exports = {
  RUNTIME_DOMAINS,
  normaliseKnowledgeDocument,
  publicKnowledgeResult,
  trustDomainsFor,
};
