'use strict';

const crypto = require('crypto');

const RUNTIME_DOMAINS = Object.freeze({
  scout: Object.freeze(['work', 'shared']),
  openclaw: Object.freeze(['private', 'shared']),
  'access-token': Object.freeze(['work', 'private', 'shared']),
});
const PROVENANCE_MAX_BYTES = 4096;

function trustDomainsFor(runtime) {
  return RUNTIME_DOMAINS[runtime] ? [...RUNTIME_DOMAINS[runtime]] : [];
}

function safeKey(value, max) {
  return String(value || '').trim().replace(/[^a-zA-Z0-9._:/-]/g, '-').slice(0, max);
}

function validTimestamp(value) {
  if (value == null || value === '') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function boundedProvenanceInput(raw) {
  const candidates = [
    raw.provenance,
    raw.metadata && raw.metadata.provenance,
  ].filter((value) => value != null);
  for (const value of candidates) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { error: 'provenance must be an object' };
    }
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > PROVENANCE_MAX_BYTES) {
      return { error: `provenance exceeds ${PROVENANCE_MAX_BYTES} bytes` };
    }
    for (const key of ['source_updated_at', 'observed_at', 'ingested_at']) {
      if (Object.prototype.hasOwnProperty.call(value, key)
          && validTimestamp(value[key]) === undefined) {
        return { error: `provenance.${key} is invalid` };
      }
    }
  }
  return { value: {} };
}

function authoritativeProvenance(fields) {
  return {
    schema_version: 1,
    publisher_runtime: fields.sourceSystem,
    source_system: fields.sourceSystem,
    source_key: fields.sourceKey,
    source_path: fields.sourcePath,
    source_hash: fields.sourceHash,
    source_updated_at: fields.sourceUpdatedAt,
    observed_at: fields.observedAt,
    ingested_at: fields.observedAt,
    trust_domain: fields.trustDomain,
    ...(fields.agentKey ? { canonical_agent: fields.agentKey } : {}),
    ...(fields.documentType ? { document_type: fields.documentType } : {}),
  };
}

function normaliseKnowledgeDocument(raw, runtime, options = {}) {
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

  const provenanceInput = boundedProvenanceInput(raw);
  if (provenanceInput.error) return { error: provenanceInput.error, sourceKey };

  const sourceUpdatedAt = raw.source_updated_at || raw.sourceUpdatedAt;
  const normalizedUpdatedAt = validTimestamp(sourceUpdatedAt);
  if (normalizedUpdatedAt === undefined) {
    return { error: 'source_updated_at is invalid', sourceKey };
  }
  const sourcePath = String(raw.source_path || raw.sourcePath || '').trim().slice(0, 500);
  const sourceHash = crypto.createHash('sha256').update(content).digest('hex');
  const declaredHash = String(raw.source_hash || raw.sourceHash || '').trim().toLowerCase();
  if (declaredHash && declaredHash !== sourceHash) {
    return { error: 'source_hash does not match content', sourceKey };
  }
  const documentType = safeKey(raw.document_type || raw.documentType || 'document', 80) || 'document';
  const agentKey = safeKey(raw.agent_key || raw.agentKey, 40) || null;
  if (['nexus', 'nexus-life'].includes(agentKey) && (trustDomain === 'work' || runtime === 'scout')) {
    return { error: 'Corporate Nexus documents are retired from Communication.', sourceKey };
  }
  const observedAt = validTimestamp(options.observedAt || options.now || new Date());
  const provenance = authoritativeProvenance({
    sourceSystem: runtime,
    sourceKey,
    sourcePath,
    sourceHash,
    sourceUpdatedAt: normalizedUpdatedAt,
    observedAt,
    trustDomain,
    agentKey,
    documentType,
  });

  return {
    document: {
      sourceSystem: runtime,
      sourceKey,
      documentType,
      agentKey,
      title: String(raw.title || sourceKey).trim().slice(0, 500),
      content,
      visibility: 'private',
      trustDomain,
      sourcePath,
      sourceHash,
      sourceUpdatedAt: normalizedUpdatedAt,
      metadata: {
        ...metadata,
        producer: runtime,
        trust_domain: trustDomain,
        provenance,
      },
    },
  };
}

function publicKnowledgeResult(row) {
  const metadata = row.metadata || {};
  const sourceSystem = row.source_system || metadata.source_system
    || metadata.producer || metadata.action_runtime || '';
  const sourceKey = row.source_key || metadata.source_key || row.slug || String(row.source_id || '');
  const documentType = row.document_type || metadata.document_type || row.source_type || 'document';
  const agentKey = row.agent_key || metadata.agent_key || metadata.agentId || null;
  const trustDomain = row.trust_domain || metadata.trust_domain || null;
  const sourcePath = row.source_path || metadata.source_path || row.slug || '';
  const sourceHash = row.source_hash || metadata.source_hash || '';
  const sourceUpdatedAt = row.source_updated_at
    ? new Date(row.source_updated_at).toISOString()
    : null;
  const observedAt = row.updated_at
    ? new Date(row.updated_at).toISOString()
    : validTimestamp(metadata.provenance && metadata.provenance.observed_at);
  return {
    id: row.id,
    source_system: sourceSystem,
    source_key: sourceKey,
    document_type: documentType,
    agent_key: agentKey,
    title: row.title,
    content: String(row.content || row.content_preview || '').slice(0, 1600),
    trust_domain: trustDomain,
    source_path: sourcePath,
    source_hash: sourceHash,
    source_updated_at: row.source_updated_at,
    updated_at: row.updated_at,
    similarity: row.similarity == null ? null : Number(row.similarity),
    metadata,
    provenance: authoritativeProvenance({
      sourceSystem,
      sourceKey,
      sourcePath,
      sourceHash,
      sourceUpdatedAt,
      observedAt,
      trustDomain,
      agentKey,
      documentType,
    }),
  };
}

module.exports = {
  PROVENANCE_MAX_BYTES,
  RUNTIME_DOMAINS,
  authoritativeProvenance,
  normaliseKnowledgeDocument,
  publicKnowledgeResult,
  trustDomainsFor,
};
