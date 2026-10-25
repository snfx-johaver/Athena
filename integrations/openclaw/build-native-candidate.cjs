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
function resetTools(value = {}) {
  const tools = object(value, 'tools');
  for (const key of SELECTORS) delete tools[key];
  return tools;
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
  // An absent allowAgents means self-only in OpenClaw, not unrestricted delegation.
  agents.defaults.subagents = { ...agents.defaults.subagents, allowAgents: ['*'] };
  for (const [id, value] of Object.entries(entries)) {
    const entry = object(value, `agents.entries.${id}`);
    delete entry.default; // explicit ownership rejects legacy default markers; main is the native default id
    if (entry.tools !== undefined) entry.tools = resetTools(entry.tools);
    if (entry.subagents) delete entry.subagents.allowAgents;
  }
  candidate.tools = resetTools(candidate.tools);
  candidate.tools.profile = 'full';
  candidate.tools.toolSearch = { ...candidate.tools.toolSearch, enabled: true, mode: 'tools' };
  // Plugin IDs select native optional capabilities, not persona-specific permission silos.
  const plugins = candidate.plugins?.entries || {};
  object(plugins, 'plugins.entries');
  candidate.tools.alsoAllow = Object.entries(plugins)
    .filter(([, entry]) => entry?.enabled === true)
    .map(([id]) => id).sort();
  const unifi = plugins['snfx-unifi'];
  if (unifi) {
    unifi.config = { ...object(unifi.config || {}, 'snfx-unifi.config'), authorityMode: 'frost-primary' };
  }
  alignGraphNativeAccess(candidate);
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
  const candidate = buildNativeCandidate(JSON.parse(fs.readFileSync(input, 'utf8')));
  fs.writeFileSync(output, `${JSON.stringify(candidate, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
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
module.exports = { buildNativeCandidate, alignGraphNativeAccess, enableNativeNemotronReasoning };
