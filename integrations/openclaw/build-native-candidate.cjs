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

function enableAutonomousWorkshop(config) {
  const skills = object(config.skills ?? {}, 'skills');
  const workshop = object(skills.workshop ?? {}, 'skills.workshop');
  const autonomous = object(workshop.autonomous ?? {}, 'skills.workshop.autonomous');
  config.skills = {
    ...skills,
    workshop: {
      ...workshop,
      autonomous: { ...autonomous, mode: 'auto' },
    },
  };
}

function buildNativeCandidate(source) {
  object(source, 'config');
  assertResolved(source);
  const candidate = structuredClone(source);
  enableAutonomousWorkshop(candidate);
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
  const byProvider = object(candidate.tools.byProvider ?? {}, 'tools.byProvider');
  const localKeys = new Set(['ollama', 'vllm', ...Object.keys(byProvider)
    .filter(key => /^(?:ollama|vllm)(?:\/|$)/i.test(key))]);
  for (const key of localKeys) {
    const policy = object(byProvider[key] ?? {}, `tools.byProvider.${key}`);
    if (policy.deny !== undefined && (!Array.isArray(policy.deny)
        || policy.deny.some(name => typeof name !== 'string'))) {
      throw new Error(`tools.byProvider.${key}.deny must be a tool-name array`);
    }
    byProvider[key] = { ...policy, deny: [...new Set([...(policy.deny || []),
      'image_generate', 'music_generate', 'video_generate', 'tts'])] };
  }
  candidate.tools.byProvider = byProvider;
  // Discovery does not grant optional plugin tools or erase native restrictions.
  const plugins = candidate.plugins?.entries || {};
  object(plugins, 'plugins.entries');
  const unifi = plugins['snfx-unifi'];
  if (unifi) {
    unifi.config = { ...object(unifi.config || {}, 'snfx-unifi.config'), authorityMode: 'frost-primary' };
  }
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
module.exports = {
  buildNativeCandidate,
  enableAutonomousWorkshop,
  preservedPolicyPaths,
};
