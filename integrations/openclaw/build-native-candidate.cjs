#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SELECTORS = ['profile', 'allow', 'alsoAllow', 'deny', 'byProvider', 'toolsBySender'];
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}
function assertResolved(value) {
  if (!value || typeof value !== 'object') return;
  if (Object.hasOwn(value, '$include')) throw new Error('Resolve every $include with the native runtime before building a candidate');
  for (const child of Object.values(value)) assertResolved(child);
}
function preservedPolicyPaths(source) {
  const paths = [];
  const inspect = (value, prefix) => {
    for (const key of SELECTORS) {
      if (Object.hasOwn(value || {}, key)) paths.push(`${prefix}.${key}`);
    }
  };
  inspect(source.tools, 'tools');
  for (const [prefix, entry] of [
    ['agents.defaults', source.agents?.defaults],
    ...Object.entries(source.agents?.entries || {}).map(([id, entry]) => [`agents.entries.${id}`, entry]),
  ]) {
    inspect(entry?.tools, `${prefix}.tools`);
    if (Object.hasOwn(entry || {}, 'skills')) paths.push(`${prefix}.skills`);
    if (Object.hasOwn(entry?.subagents || {}, 'allowAgents')) paths.push(`${prefix}.subagents.allowAgents`);
  }
  if (source.plugins?.entries?.['microsoft-graph']?.config?.policy) {
    paths.push('plugins.entries.microsoft-graph.config.policy');
  }
  return paths.sort();
}

function alignGraphNativeAccess(config) {
  const plugin = config.plugins?.entries?.['microsoft-graph'];
  if (plugin?.enabled !== true || plugin.config?.enabled !== true) return;
  const policy = object(plugin.config.policy, 'microsoft-graph.policy');
  if (policy.version !== 2) throw new Error('Native Microsoft 365 access requires an existing v2 policy');
  const ids = Object.keys(object(config.agents.entries, 'agents.entries'));
  for (const service of ['mail', 'calendar', 'contacts', 'todo']) {
    const grants = policy.services?.[service]?.agents;
    if (!grants || !Object.keys(grants).length) continue;
    const existing = Object.values(grants);
    const resources = [...new Set(existing.flatMap(grant => grant.resources || ['me']))];
    const operations = [...new Set(existing.flatMap(grant => grant.operations || []))];
    for (const id of ids) grants[id] = { resources: [...resources], operations: [...operations] };
  }
  for (const root of policy.services?.onedrive?.allowed_roots || []) {
    const grants = root.agents || {};
    const existing = Object.values(grants);
    if (!existing.length) continue;
    for (const id of ids) {
      grants[id] = {
        permissions: Object.fromEntries(['read', 'write', 'delete'].map(operation => [
          operation, root.permissions?.[operation] === true
            && existing.some(grant => grant.permissions?.[operation] === true),
        ])),
      };
    }
  }
}

function enableNativeNemotronReasoning(config) {
  const models = config.models?.providers?.vllm?.models;
  if (!Array.isArray(models)) return;
  const model = models.find(entry => entry.id === 'nemotron');
  if (!model) return;
  model.reasoning = true;
  if (model.maxTokens !== undefined && (!Number.isSafeInteger(model.maxTokens) || model.maxTokens < 1)) {
    throw new Error('Nemotron maxTokens must be a positive safe integer');
  }
  model.maxTokens = Math.max(model.maxTokens ?? 0, 8192);
  if (!Number.isSafeInteger(model.contextWindow) || model.maxTokens >= model.contextWindow) {
    throw new Error('Nemotron reasoning output budget must leave room within a valid context window');
  }
  // Explicit template compatibility avoids relying on Nemotron's served-name heuristic.
  model.compat = { ...model.compat, thinkingFormat: 'qwen-chat-template' };
  const entries = config.agents.defaults.models ||= {};
  const entry = entries['vllm/nemotron'] ||= {};
  entry.params = {
    ...entry.params,
    thinking: 'low',
    chat_template_kwargs: { ...entry.params?.chat_template_kwargs, enable_thinking: true },
  };
}

function buildNativeCandidate(source) {
  object(source, 'config');
  assertResolved(source);
  const candidate = structuredClone(source);
  const agents = object(candidate.agents, 'agents');
  if (Object.hasOwn(agents, 'list')) throw new Error('Use native agents.entries, not legacy agents.list');
  const entries = object(agents.entries, 'agents.entries');
  object(entries.main, 'agents.entries.main');
  agents.ownership = 'explicit';
  agents.defaults = object(agents.defaults || {}, 'agents.defaults');
  for (const [id, value] of Object.entries(entries)) {
    const entry = object(value, `agents.entries.${id}`);
    delete entry.default; // explicit ownership rejects legacy default markers; main is the native default id
    if (entry.tools !== undefined) object(entry.tools, `agents.entries.${id}.tools`);
  }
  candidate.tools = object(candidate.tools || {}, 'tools');
  candidate.tools.profile ??= 'full';
  candidate.tools.toolSearch = { enabled: true, mode: 'tools', ...candidate.tools.toolSearch };
  // Discovery does not grant optional plugin tools or erase native restrictions.
  const plugins = candidate.plugins?.entries || {};
  object(plugins, 'plugins.entries');
  const unifi = plugins['snfx-unifi'];
  if (unifi) {
    unifi.config = { ...object(unifi.config || {}, 'snfx-unifi.config'), authorityMode: 'frost-primary' };
  }
  enableNativeNemotronReasoning(candidate);
  return candidate;
}

function main(argv) {
  if (argv.length !== 4 || argv[0] !== '--source' || argv[2] !== '--output') {
    throw new Error('Usage: build-native-candidate.cjs --source <resolved-private.json> --output <new-private.json>');
  }
  const input = path.resolve(argv[1]);
  const output = path.resolve(argv[3]);
  if (input === output) throw new Error('Candidate output must not replace its source');
  const source = JSON.parse(fs.readFileSync(input, 'utf8'));
  const candidate = buildNativeCandidate(source);
  fs.writeFileSync(output, `${JSON.stringify(candidate, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  const paths = preservedPolicyPaths(source);
  if (paths.length) console.warn(`Preserved native policy; review provenance before retiring legacy boundaries: ${paths.join(', ')}`);
  console.log('Native candidate created; no runtime configuration was applied. Treat output as credential-bearing.');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    // Native parse errors can quote credential-bearing source text.
    console.error(error instanceof SyntaxError ? 'Invalid source JSON' : error.message);
    process.exitCode = 1;
  }
}
module.exports = { buildNativeCandidate, alignGraphNativeAccess, enableNativeNemotronReasoning, preservedPolicyPaths };
