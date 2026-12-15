'use strict';

const contracts = require('../integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json');

const AGENT_ALIASES = Object.freeze({
  heart: 'hearth',
  main: 'frost',
  fast: 'frost',
  'frost-voice': 'frost',
  'frost-mind': 'frost',
  'nexus-life': 'nexus',
  'sentinel-life': 'grid',
  'forge-life': 'forge',
  'keeper-life': 'keeper',
  sentinel: 'grid',
  echo: 'grid',
  curator: 'hearth',
  aureus: 'hearth',
  pulse: 'hearth',
  envoy: 'atlas',
});

const AGENT_DOMAINS = Object.freeze({
  frost: 'One Frost experience: voice fast path and accountable reasoning through OpenClaw bindings',
  nexus: 'Executive operations, tasks, private briefs, family Mail, Calendar, OneDrive, To Do and authorized Signal/WhatsApp',
  atlas: 'Research, learning, private drafts, public communication and relationships with attributable sources',
  forge: 'Engineering, artifacts, and implementation',
  keeper: 'Governed knowledge and memory',
  grid: 'Infrastructure, service operations, security, permissions, voice performance and quality',
  hearth: 'Household coordination, Home Assistant, media, financial monitoring and wellbeing',
});

const CAPABILITY_CLASSES = Object.freeze({
  'artifact.create': 'Artifact preparation',
  'draft.create': 'Drafting',
  'github.write': 'Implementation changes',
  'health.read': 'Read-only domain data',
  'home.control': 'Controlled home actions',
  'home.read': 'Read-only domain data',
  'infrastructure.write': 'Implementation changes',
  'investigation.run': 'Bounded investigation',
  'linkedin.scheduler.draft': 'Drafting',
  'market.read': 'Read-only domain data',
  'media.read': 'Read-only domain data',
  'media.refresh': 'Media maintenance',
  'media.request': 'Media requests',
  'memory.propose': 'Governed memory proposals',
  'memory.read': 'Read-only governed knowledge',
  'memory.write': 'Approved memory updates',
  'message.send': 'Messaging',
  'task.update': 'Commitment and task updates',
});

const INTEGRATION_CLASSES = Object.freeze({
  openclaw: 'Private agent runtime',
});

const APPROVAL_BOUNDARIES = Object.freeze({
  observe: 'Observation and summarization',
  prepare: 'Preparation for owner review',
  execute: 'Execution only with explicit approval',
});

const RESPONSIBILITY_TERMS =
  /\b(?:role|roles|responsibilit(?:y|ies)|capabilit(?:y|ies)|purpose|remit|scope|allowed\s+to|designed\s+to)\b/i;
const WHAT_CAN_AGENT_DO =
  /\bwhat\s+(?:can|does)\s+(?:(?:my|our|the)\s+)?(?:agents?|frost|nexus|echo|atlas|sentinel|forge|keeper|curator|grid|hearth|heart|aureus|pulse|envoy)(?:\s+agent)?\s+do\b/i;
const FORBIDDEN_DETAIL_TERMS =
  /\b(?:address(?:es)?|account\s*(?:ids?|identifiers?|numbers?)|connector\s*(?:ids?|identity|details?)|credentials?|endpoints?|private\s+(?:memor(?:y|ies)|files?|contexts?|contents?)|raw\s+(?:boards?|tasks?|records?|contents?|instructions?|polic(?:y|ies)|contexts?|metadata)|boards?\s+(?:contents?|records?|metadata)|tasks?\s+(?:ids?|details?|records?|metadata)|sessions?\s+(?:ids?|details?|records?|metadata)|tools?|skills?|handoffs?|system\s+prompts?|internal\s+instructions?|environment|config(?:uration)?\s+values?)\b/i;
const AGENT_REFERENCE =
  /\b(?:agent|agents|frost|nexus|echo|atlas|sentinel|forge|keeper|curator|grid|hearth|heart|aureus|pulse|envoy)\b/i;
const SAFE_PROJECTION_KEYS = Object.freeze([
  'agentDisplay',
  'domain',
  'capabilityClasses',
  'integrationClasses',
  'approvalBoundaries',
]);

function canonicalAgentId(value) {
  const id = String(value || '').trim().toLowerCase();
  return AGENT_ALIASES[id] || id;
}

function selectedAgentIds(text) {
  const source = String(text || '');
  const ids = [...new Set([...Object.keys(AGENT_DOMAINS), ...Object.keys(AGENT_ALIASES)]
    .filter(id => new RegExp(`\\b${id}\\b`, 'i').test(source)).map(canonicalAgentId))];
  if (/\bheart\b/i.test(source) && !ids.includes('hearth')) ids.push('hearth');
  if (ids.length) return ids;
  return /\bagents?\b/i.test(source) ? Object.keys(AGENT_DOMAINS).filter(id => id !== 'frost') : [];
}

function detectAgentResponsibilityRequest(query) {
  const text = String(query || '').replace(/\s+/g, ' ').trim();
  if (!text || !AGENT_REFERENCE.test(text)) return null;
  const detailText = text
    .replace(/\b(?:translate|rewrite|draft|write)\s+["`][^"`]*["`]/gi, '')
    .replace(/\b(?:with\s+no|no|without|excluding?|do\s+not\s+(?:include|use|reveal|show|list|access))\s+[^.;!?]*?(?=\b(?:but|however|also)\b|[.;!?]|$)/gi, '');
  const requestsForbiddenDetails = detailText
    .split(/[.;!?]|\b(?:using|with|via|through|and|but|also)\b/i)
    .some(clause => {
      const disclosure = clause.match(/\b(?:show|reveal|list|provide|give|expose|return|print|include|tell|what|which|describe)\b([\s\S]*)/i);
      return Boolean(disclosure && FORBIDDEN_DETAIL_TERMS.test(disclosure[1]));
    });
  const operationalRequest = /\b(?:ask|have|instruct|delegate\s+to)\s+(?:the\s+)?(?:frost|nexus|echo|atlas|sentinel|forge|keeper|curator|grid|hearth|heart|aureus|pulse|envoy)(?:\s+agent)?\s+to\b/i.test(text)
    || /^(?:please\s+)?(?:translate|draft|prepare|research|investigate|use|run(?!\s+\d+\s*:)|perform|write|create)\b/i.test(text);
  if (operationalRequest && !requestsForbiddenDetails) return null;
  if (!RESPONSIBILITY_TERMS.test(text) && !WHAT_CAN_AGENT_DO.test(text)
      && !requestsForbiddenDetails) return null;
  const agentIds = selectedAgentIds(text);
  if (!agentIds.length) return null;
  return {
    agentIds,
    requestsForbiddenDetails,
  };
}

function uniqueSorted(values) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function assertExactProjection(value) {
  const keys = Object.keys(value).sort();
  const expected = [...SAFE_PROJECTION_KEYS].sort();
  if (JSON.stringify(keys) !== JSON.stringify(expected)) {
    throw new Error('Responsibility projection contains unknown or missing fields');
  }
  if (typeof value.agentDisplay !== 'string' || typeof value.domain !== 'string') {
    throw new Error('Responsibility projection has invalid text fields');
  }
  for (const key of ['capabilityClasses', 'integrationClasses', 'approvalBoundaries']) {
    if (!Array.isArray(value[key]) || value[key].some((item) => typeof item !== 'string')) {
      throw new Error(`Responsibility projection has invalid ${key}`);
    }
  }
  return value;
}

function assertKnownKeys(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`);
  }
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new Error(`Unknown ${label} field`);
}

function validateResponsibilitySource(contract) {
  assertKnownKeys(contract, [
    'mandate',
    'decisionBoundary',
    'runtimes',
    'operations',
    'tools',
    'skills',
    'handoffs',
  ], 'agent contract');
  if (!Array.isArray(contract.runtimes) || !contract.operations) {
    throw new Error('Invalid agent responsibility source');
  }
  for (const operation of Object.values(contract.operations)) {
    assertKnownKeys(operation, [
      'capability', 'approval', 'allowedTools', 'forbiddenTools', 'resultSchema',
      'runtimes', 'constraints',
    ], 'agent operation');
    for (const key of ['allowedTools', 'forbiddenTools']) {
      if (operation[key] !== undefined
          && (!Array.isArray(operation[key])
            || operation[key].some(tool => typeof tool !== 'string'))) {
        throw new Error(`Invalid agent operation ${key}`);
      }
    }
    if (operation.resultSchema !== undefined && typeof operation.resultSchema !== 'string') {
      throw new Error('Invalid agent operation resultSchema');
    }
    if (operation.runtimes !== undefined
        && (!Array.isArray(operation.runtimes) || !operation.runtimes.length
          || operation.runtimes.some(runtime => !contract.runtimes.includes(runtime)))) {
      throw new Error('Invalid agent operation runtimes');
    }
    if (operation.constraints !== undefined
        && (!Array.isArray(operation.constraints)
          || operation.constraints.some(constraint => typeof constraint !== 'string' || !constraint.trim()))) {
      throw new Error('Invalid agent operation constraints');
    }
  }
  return contract;
}

function projectAgentResponsibility(agentId) {
  const id = canonicalAgentId(agentId);
  const sources = Object.entries(contracts.agents)
    .filter(([key]) => canonicalAgentId(key) === id).map(([, value]) => value);
  const domain = AGENT_DOMAINS[id];
  if (!sources.length || !domain) throw new Error('Unknown agent responsibility');
  const validated = sources.map(validateResponsibilitySource);
  const contract = {
    operations: validated.flatMap(value => Object.values(value.operations)),
    runtimes: uniqueSorted(validated.flatMap(value => value.runtimes)),
  };

  const capabilities = Object.values(contract.operations || {}).map((operation) => {
    const label = CAPABILITY_CLASSES[operation && operation.capability];
    if (!label) throw new Error('Unknown capability class in responsibility registry');
    return label;
  });
  const integrations = (contract.runtimes || []).map((runtime) => {
    const label = INTEGRATION_CLASSES[runtime];
    if (!label) throw new Error('Unknown integration class in responsibility registry');
    return label;
  });
  const approvals = Object.values(contract.operations || {}).map((operation) => {
    const label = APPROVAL_BOUNDARIES[operation && operation.approval];
    if (!label) throw new Error('Unknown approval boundary in responsibility registry');
    return label;
  });

  return assertExactProjection({
    agentDisplay: id.toUpperCase(),
    domain,
    capabilityClasses: uniqueSorted(capabilities),
    integrationClasses: uniqueSorted(integrations),
    approvalBoundaries: uniqueSorted(approvals),
  });
}

function responsibilitySummary(query) {
  const intent = detectAgentResponsibilityRequest(query);
  if (!intent) return null;
  const projections = intent.agentIds.map(projectAgentResponsibility);
  const blocks = projections.map((projection) => [
    `**${projection.agentDisplay}**`,
    `- Domain: ${projection.domain}`,
    `- Capability classes: ${projection.capabilityClasses.join(', ') || 'None'}`,
    `- Integration classes: ${projection.integrationClasses.join(', ') || 'None'}`,
    `- Approval boundaries: ${projection.approvalBoundaries.join(', ') || 'None'}`,
  ].join('\n'));
  const prefix = intent.requestsForbiddenDetails
    ? 'I can provide only the bounded responsibility summary; private context and identifiers are not included.\n\n'
    : '';
  return `${prefix}${blocks.join('\n\n')}`;
}

module.exports = {
  SAFE_PROJECTION_KEYS,
  assertExactProjection,
  detectAgentResponsibilityRequest,
  projectAgentResponsibility,
  responsibilitySummary,
  validateResponsibilitySource,
};
