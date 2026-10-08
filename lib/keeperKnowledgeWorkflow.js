'use strict';

const crypto = require('crypto');
const { parseFlag } = require('./ttsProvider');
const { contractFor, operationFor } = require('./agentExecutionContracts');
const { trustDomainsFor } = require('./sharedKnowledge');

const FLAG_ENV = 'FROST_KEEPER_KNOWLEDGE_WORKFLOW_ENABLED';
const SCHEMA_VERSION = 1;
const WORKFLOW_TYPE = 'keeper-knowledge-proposal';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INPUT_KEYS = new Set([
  'schema_version',
  'workflow_id',
  'idempotency_key',
  'correlation_id',
  'source_task_id',
  'source_agent',
  'source_runtime',
  'source_trust_domain',
  'target_agent',
  'target_runtime',
  'target_trust_domain',
  'proposal_key',
  'evidence_refs',
  'approval_state',
]);
const EVIDENCE_KEYS = new Set(['type', 'id', 'sha256']);
const EVIDENCE_TYPES = new Set(['task_event', 'task_artifact', 'board']);

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (!plainObject(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function boundedId(value, label) {
  const id = String(value || '').trim();
  if (!UUID_RE.test(id)) throw new Error(`${label} must be a UUID`);
  return id.toLowerCase();
}

function safeKey(value) {
  const key = String(value || '').trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,239}$/.test(key) ? key : '';
}

function isKeeperKnowledgeWorkflowEnabled(env = process.env) {
  return parseFlag(env && env[FLAG_ENV]) === true;
}

function publicWorkflowAvailability() {
  return {
    type: WORKFLOW_TYPE,
    schema_version: SCHEMA_VERSION,
    source_requirement: 'completed-specialist-task',
    target_agent: 'keeper',
    operation: 'memory.propose',
    durable_write_operation: 'memory.write_approved',
    durable_write_requires_approval: true,
    external_execution: false,
    evidence_types: [...EVIDENCE_TYPES],
  };
}

function normaliseEvidenceRefs(value) {
  if (!Array.isArray(value) || value.length < 2 || value.length > 20) {
    throw new Error('evidence_refs must contain 2-20 measured references');
  }
  let hasTaskEvidence = false;
  let hasBoardEvidence = false;
  const refs = value.map((raw) => {
    if (!plainObject(raw)) throw new Error('Each evidence reference must be an object');
    const unknown = Object.keys(raw).filter((key) => !EVIDENCE_KEYS.has(key));
    if (unknown.length) throw new Error(`Evidence reference contains unknown field: ${unknown[0]}`);
    const type = String(raw.type || '').trim();
    if (!EVIDENCE_TYPES.has(type)) throw new Error('Evidence reference type is invalid');
    const id = String(raw.id || '').trim();
    if (type === 'task_event' && !/^[1-9]\d{0,19}$/.test(id)) {
      throw new Error('Task event evidence requires a numeric event ID');
    }
    if (type === 'task_artifact' && !UUID_RE.test(id)) {
      throw new Error('Task artifact evidence requires a UUID');
    }
    if (type === 'board' && !/^[a-z0-9][a-z0-9._-]{0,119}$/.test(id)) {
      throw new Error('Board evidence requires a stable slug');
    }
    const sha256 = String(raw.sha256 || '').trim().toLowerCase();
    if (type === 'board' && !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error('Board evidence requires an exact SHA-256 checksum');
    }
    if (type !== 'board' && sha256) {
      throw new Error('Only board evidence accepts sha256');
    }
    hasTaskEvidence ||= type === 'task_event' || type === 'task_artifact';
    hasBoardEvidence ||= type === 'board';
    return { type, id: id.toLowerCase(), ...(sha256 ? { sha256 } : {}) };
  });
  if (!hasTaskEvidence || !hasBoardEvidence) {
    throw new Error('evidence_refs require both task evidence and board evidence');
  }
  const identities = refs.map((ref) => `${ref.type}:${ref.id}:${ref.sha256 || ''}`);
  if (new Set(identities).size !== identities.length) {
    throw new Error('evidence_refs contains a duplicate');
  }
  return refs.sort((left, right) =>
    `${left.type}:${left.id}`.localeCompare(`${right.type}:${right.id}`));
}

function normaliseKeeperKnowledgeProposal(value) {
  if (!plainObject(value)) return { error: 'Workflow request must be an object' };
  const unknown = Object.keys(value).filter((key) => !INPUT_KEYS.has(key));
  if (unknown.length) return { error: `Workflow request contains unknown field: ${unknown[0]}` };
  try {
    if (value.schema_version !== SCHEMA_VERSION) throw new Error('Unsupported workflow schema version');
    const workflowId = boundedId(value.workflow_id, 'workflow_id');
    const idempotencyKey = boundedId(value.idempotency_key, 'idempotency_key');
    const correlationId = boundedId(value.correlation_id, 'correlation_id');
    const sourceTaskId = boundedId(value.source_task_id, 'source_task_id');
    const sourceAgent = String(value.source_agent || '').trim().toLowerCase();
    const sourceRuntime = String(value.source_runtime || '').trim().toLowerCase();
    const sourceTrustDomain = String(value.source_trust_domain || '').trim().toLowerCase();
    const targetAgent = String(value.target_agent || '').trim().toLowerCase();
    const targetRuntime = String(value.target_runtime || '').trim().toLowerCase();
    const targetTrustDomain = String(value.target_trust_domain || '').trim().toLowerCase();
    const proposalKey = safeKey(value.proposal_key);
    const evidenceRefs = normaliseEvidenceRefs(value.evidence_refs);

    if (!contractFor(sourceAgent, sourceRuntime) || ['frost', 'keeper'].includes(sourceAgent)) {
      throw new Error('source_agent must be a canonical specialist for source_runtime');
    }
    if (targetAgent !== 'keeper' || targetRuntime !== 'openclaw'
        || !contractFor(targetAgent, targetRuntime)) {
      throw new Error('target_agent must be KEEPER on the receipt-persisting OpenClaw runtime');
    }
    if (!trustDomainsFor(sourceRuntime).includes(sourceTrustDomain)) {
      throw new Error('source_trust_domain is not allowed for source_runtime');
    }
    if (!trustDomainsFor(targetRuntime).includes(targetTrustDomain)) {
      throw new Error('target_trust_domain is not allowed for target_runtime');
    }
    if (sourceTrustDomain === targetTrustDomain) {
      throw new Error('The governed workflow requires an explicit trust-domain crossing');
    }
    if (!proposalKey) throw new Error('proposal_key is invalid');
    if (value.approval_state !== 'required') {
      throw new Error('approval_state must remain required for durable writes');
    }
    const proposalOperation = operationFor('keeper', targetRuntime, 'memory.propose');
    const writeOperation = operationFor('keeper', targetRuntime, 'memory.write_approved');
    if (!proposalOperation || proposalOperation.policy.approval !== 'prepare'
        || !writeOperation || writeOperation.policy.approval !== 'execute') {
      throw new Error('Canonical KEEPER approval contracts are unavailable');
    }

    const workflow = {
      schemaVersion: SCHEMA_VERSION,
      type: WORKFLOW_TYPE,
      workflowId,
      idempotencyKey,
      correlationId,
      sourceTaskId,
      sourceAgent,
      sourceRuntime,
      sourceTrustDomain,
      targetAgent,
      targetRuntime,
      targetTrustDomain,
      proposalKey,
      evidenceRefs,
      approvalState: 'required',
      proposalOperation: 'memory.propose',
      durableWriteOperation: 'memory.write_approved',
      externalExecution: false,
    };
    return {
      workflow: {
        ...workflow,
        fingerprint: crypto.createHash('sha256').update(stableJson(workflow)).digest('hex'),
      },
    };
  } catch (error) {
    return { error: error.message };
  }
}

function taskInputForProposal(workflow, sourceTask) {
  const sourceResultHash = crypto.createHash('sha256')
    .update(String(sourceTask.result_summary || ''), 'utf8')
    .digest('hex');
  return {
    title: `KEEPER proposal: ${workflow.proposalKey}`,
    objective: `Review measured evidence and prepare the governed knowledge proposal ${workflow.proposalKey}. Do not write durable memory.`,
    runtimeId: workflow.targetRuntime,
    agentId: 'keeper',
    parentTaskId: workflow.sourceTaskId,
    correlationId: workflow.correlationId,
    sensitivity: workflow.targetTrustDomain,
    allowedCapabilityProfiles: ['conversation-basic'],
    execution: {
      operation: 'memory.propose',
      approvalMode: 'prepare',
      contextRefs: workflow.evidenceRefs.map((ref) =>
        `${ref.type}:${ref.id}${ref.sha256 ? `:${ref.sha256}` : ''}`),
      constraints: [
        'Return a proposal only; do not perform durable memory writes.',
        'Do not include raw secrets or private source content in the receipt.',
        'Preserve the measured evidence references and trust-domain crossing.',
      ],
    },
    repositoryContext: {
      workflow: {
        ...workflow,
        sourceProvenance: {
          taskId: sourceTask.id,
          correlationId: sourceTask.correlation_id,
          runtime: sourceTask.runtime_id,
          agent: sourceTask.agent_id,
          trustDomain: workflow.sourceTrustDomain,
          completedAt: sourceTask.completed_at || null,
          resultSha256: sourceResultHash,
        },
      },
    },
  };
}

module.exports = {
  FLAG_ENV,
  SCHEMA_VERSION,
  WORKFLOW_TYPE,
  isKeeperKnowledgeWorkflowEnabled,
  normaliseKeeperKnowledgeProposal,
  publicWorkflowAvailability,
  stableJson,
  taskInputForProposal,
};
