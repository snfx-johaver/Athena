'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { contracts } = require('./agentExecutionContracts');

const TRACKED_SKILLS = Object.freeze([
  'integrations/openclaw/skills/execution-contract/SKILL.md',
  'integrations/openclaw/skills/envoy-linkedin/SKILL.md',
  'integrations/openclaw/skills/stock-tracker/SKILL.md',
  'integrations/openclaw/homeassistant-authoritative/SKILL.md',
]);
const FRONTMATTER_KEYS = new Set(['name', 'description', 'compatibility', 'metadata']);
const METADATA_KEYS = new Set([
  'owner',
  'version',
  'canonical_agents',
  'trust_domains',
  'risk_level',
  'allowed_tools',
  'allowed_capabilities',
  'approval_mode',
  'capability_approvals',
  'input_schema_version',
  'receipt_schema_version',
  'timeout_ms',
  'retry_policy',
  'provenance_requirements',
  'independent_verification',
]);
const RETRY_KEYS = new Set(['max_attempts', 'retryable', 'never_retry']);
const PROVENANCE_KEYS = new Set(['required', 'fields']);
const VERIFICATION_KEYS = new Set(['required', 'method']);
const TRUST_DOMAINS = new Set(['work', 'private', 'shared']);
const RISK_LEVELS = new Set(['low', 'medium', 'high', 'critical']);
const APPROVAL_MODES = new Set(['observe', 'prepare', 'execute', 'canonical-contract']);
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value, allowed, label) {
  if (!plainObject(value)) throw new Error(`${label} must be an object`);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) throw new Error(`${label} contains unknown field: ${unknown[0]}`);
}

function stringArray(value, label, { allowEmpty = false } = {}) {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.length > 100) {
    throw new Error(`${label} must be a bounded array`);
  }
  const normalized = value.map((item) => String(item || '').trim());
  if (normalized.some((item) => !item || item.length > 160)) {
    throw new Error(`${label} contains an invalid value`);
  }
  if (new Set(normalized).size !== normalized.length) {
    throw new Error(`${label} contains a duplicate value`);
  }
  return normalized;
}

function parseFrontmatter(source, skillPath = 'SKILL.md') {
  const text = String(source || '');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) throw new Error(`${skillPath} requires YAML frontmatter`);
  const frontmatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(':');
    if (separator <= 0) throw new Error(`${skillPath} contains invalid frontmatter`);
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!FRONTMATTER_KEYS.has(key)) throw new Error(`${skillPath} contains unknown frontmatter field: ${key}`);
    if (Object.prototype.hasOwnProperty.call(frontmatter, key)) {
      throw new Error(`${skillPath} contains duplicate frontmatter field: ${key}`);
    }
    frontmatter[key] = key === 'metadata' ? JSON.parse(value) : value;
  }
  if (!frontmatter.name || !frontmatter.description || !frontmatter.metadata) {
    throw new Error(`${skillPath} is missing required frontmatter`);
  }
  return { frontmatter, body: text.slice(match[0].length) };
}

function contractCapabilities(agentIds) {
  const result = new Map();
  for (const agentId of agentIds) {
    const contract = contracts.agents[agentId];
    if (!contract) throw new Error(`Unknown canonical agent: ${agentId}`);
    for (const operation of Object.values(contract.operations)) {
      if (!result.has(operation.capability)) result.set(operation.capability, new Set());
      result.get(operation.capability).add(operation.approval);
    }
  }
  return result;
}

function validateSkillGovernance(source, skillPath = 'SKILL.md') {
  const parsed = parseFrontmatter(source, skillPath);
  const metadata = parsed.frontmatter.metadata;
  exactKeys(metadata, METADATA_KEYS, `${skillPath} metadata`);

  if (typeof metadata.owner !== 'string' || !metadata.owner.trim() || metadata.owner.length > 120) {
    throw new Error(`${skillPath} metadata.owner is invalid`);
  }
  if (!SEMVER_RE.test(String(metadata.version || ''))) {
    throw new Error(`${skillPath} metadata.version must be semantic version`);
  }
  const canonicalAgents = stringArray(metadata.canonical_agents, `${skillPath} canonical_agents`);
  const capabilities = contractCapabilities(canonicalAgents);
  const trustDomains = stringArray(metadata.trust_domains, `${skillPath} trust_domains`);
  if (trustDomains.some((domain) => !TRUST_DOMAINS.has(domain))) {
    throw new Error(`${skillPath} contains an invalid trust domain`);
  }
  if (!RISK_LEVELS.has(metadata.risk_level)) {
    throw new Error(`${skillPath} contains an invalid risk level`);
  }
  const allowedTools = stringArray(metadata.allowed_tools, `${skillPath} allowed_tools`, { allowEmpty: true });
  const allowedCapabilities = stringArray(
    metadata.allowed_capabilities,
    `${skillPath} allowed_capabilities`,
    { allowEmpty: true },
  );
  if (allowedCapabilities.some((capability) => !capabilities.has(capability))) {
    throw new Error(`${skillPath} grants a capability outside its canonical agent contracts`);
  }
  if (!APPROVAL_MODES.has(metadata.approval_mode)) {
    throw new Error(`${skillPath} contains an invalid approval mode`);
  }
  exactKeys(metadata.capability_approvals, new Set(allowedCapabilities), `${skillPath} capability_approvals`);
  for (const capability of allowedCapabilities) {
    const approval = metadata.capability_approvals[capability];
    if (!APPROVAL_MODES.has(approval) || approval === 'canonical-contract') {
      throw new Error(`${skillPath} contains an invalid capability approval`);
    }
    if (!capabilities.get(capability).has(approval)) {
      throw new Error(`${skillPath} contradicts the canonical approval for ${capability}`);
    }
  }
  if (metadata.approval_mode !== 'canonical-contract') {
    const approvals = new Set(Object.values(metadata.capability_approvals));
    if (approvals.size > 1 || (approvals.size === 1 && !approvals.has(metadata.approval_mode))) {
      throw new Error(`${skillPath} approval_mode contradicts capability approvals`);
    }
  }
  if (!Number.isInteger(metadata.input_schema_version) || metadata.input_schema_version < 1
      || metadata.input_schema_version > contracts.schemaVersion) {
    throw new Error(`${skillPath} contains an invalid input schema version`);
  }
  if (!Number.isInteger(metadata.receipt_schema_version)
      || metadata.receipt_schema_version !== contracts.receiptSchemaVersion) {
    throw new Error(`${skillPath} contains an invalid receipt schema version`);
  }
  if (!Number.isInteger(metadata.timeout_ms) || metadata.timeout_ms < 1000 || metadata.timeout_ms > 300000) {
    throw new Error(`${skillPath} contains an invalid timeout`);
  }

  exactKeys(metadata.retry_policy, RETRY_KEYS, `${skillPath} retry_policy`);
  if (metadata.retry_policy.max_attempts !== contracts.defaults.retry.maxAttempts) {
    throw new Error(`${skillPath} retry attempts contradict the canonical contract`);
  }
  const retryable = stringArray(metadata.retry_policy.retryable, `${skillPath} retryable`);
  const neverRetry = stringArray(metadata.retry_policy.never_retry, `${skillPath} never_retry`);
  if (JSON.stringify(retryable) !== JSON.stringify(contracts.defaults.retry.retryable)
      || JSON.stringify(neverRetry) !== JSON.stringify(contracts.defaults.retry.neverRetry)) {
    throw new Error(`${skillPath} retry policy contradicts the canonical contract`);
  }

  exactKeys(metadata.provenance_requirements, PROVENANCE_KEYS, `${skillPath} provenance_requirements`);
  if (metadata.provenance_requirements.required !== true) {
    throw new Error(`${skillPath} must require provenance`);
  }
  const provenanceFields = stringArray(
    metadata.provenance_requirements.fields,
    `${skillPath} provenance fields`,
  );
  for (const required of ['skill_path', 'content_sha256', 'canonical_contract_schema_version']) {
    if (!provenanceFields.includes(required)) {
      throw new Error(`${skillPath} provenance is missing ${required}`);
    }
  }

  exactKeys(
    metadata.independent_verification,
    VERIFICATION_KEYS,
    `${skillPath} independent_verification`,
  );
  if (metadata.independent_verification.required !== true
      || typeof metadata.independent_verification.method !== 'string'
      || !metadata.independent_verification.method.trim()) {
    throw new Error(`${skillPath} must define independent verification`);
  }

  return {
    name: parsed.frontmatter.name,
    path: skillPath.replaceAll('\\', '/'),
    metadata: structuredClone(metadata),
    body: parsed.body,
    contentSha256: crypto.createHash('sha256').update(String(source), 'utf8').digest('hex'),
    allowedTools,
  };
}

function validateTrackedSkills(root) {
  return TRACKED_SKILLS.map((relativePath) => {
    const absolutePath = path.join(root, ...relativePath.split('/'));
    return validateSkillGovernance(fs.readFileSync(absolutePath, 'utf8'), relativePath);
  });
}

module.exports = {
  TRACKED_SKILLS,
  parseFrontmatter,
  validateSkillGovernance,
  validateTrackedSkills,
};
