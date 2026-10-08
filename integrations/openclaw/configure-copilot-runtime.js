#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_MODEL = 'github-copilot/auto';
const DEFAULT_AGENTS = ['FORGE'];

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const options = {
    agents: DEFAULT_AGENTS,
    model: DEFAULT_MODEL,
    write: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config') options.config = argv[++i];
    else if (arg === '--agents') options.agents = argv[++i].split(',').map(v => v.trim()).filter(Boolean);
    else if (arg === '--model') options.model = argv[++i];
    else if (arg === '--write') options.write = true;
    else fail(`unknown argument: ${arg}`);
  }

  if (!options.config) fail('--config is required');
  if (!options.agents.length) fail('--agents must name at least one agent');
  if (!/^[a-z0-9-]+\/[A-Za-z0-9._-]+$/.test(options.model)) {
    fail(`invalid provider/model reference: ${options.model}`);
  }
  return options;
}

function agentIndex(entries) {
  if (Array.isArray(entries)) {
    return new Map(entries.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') {
        fail(`agents.entries[${index}] must be an object with an id`);
      }
      return [entry.id, entry];
    }));
  }
  if (entries && typeof entries === 'object') return new Map(Object.entries(entries));
  fail('agents.entries must be an object or array');
}

function patchConfig(config, { agents, model }) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('config root must be an object');
  if (!config.agents || typeof config.agents !== 'object') fail('config must contain agents');

  const entries = agentIndex(config.agents.entries);
  for (const agentId of agents) {
    const agent = entries.get(agentId);
    if (!agent || typeof agent !== 'object') fail(`configured agent not found: ${agentId}`);
    agent.models = agent.models && typeof agent.models === 'object' ? agent.models : {};
    agent.models[model] = agent.models[model] && typeof agent.models[model] === 'object'
      ? agent.models[model]
      : {};
    agent.models[model].agentRuntime = { id: 'copilot' };
  }

  const pluginInclude = config.plugins
    && typeof config.plugins === 'object'
    && Object.keys(config.plugins).length === 1
    && typeof config.plugins.$include === 'string';
  if (!pluginInclude) {
    config.plugins = config.plugins && typeof config.plugins === 'object' ? config.plugins : {};
    config.plugins.entries = config.plugins.entries && typeof config.plugins.entries === 'object'
      ? config.plugins.entries
      : {};
    config.plugins.entries.copilot = {
      ...(config.plugins.entries.copilot || {}),
      enabled: true,
    };

    if (Array.isArray(config.plugins.allow) && !config.plugins.allow.includes('copilot')) {
      config.plugins.allow.push('copilot');
    }
    if (Array.isArray(config.plugins.deny)) {
      config.plugins.deny = config.plugins.deny.filter(id => id !== 'copilot');
    }
  }

  return config;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const configPath = path.resolve(options.config);
  const source = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(source);
  const patched = `${JSON.stringify(patchConfig(config, options), null, 2)}\n`;

  if (!options.write) {
    process.stdout.write(patched);
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${configPath}.pre-copilot-${stamp}.bak`;
  fs.copyFileSync(configPath, backupPath, fs.constants.COPYFILE_EXCL);
  const tempPath = `${configPath}.copilot-${process.pid}.tmp`;
  fs.writeFileSync(tempPath, patched, { mode: fs.statSync(configPath).mode });
  fs.renameSync(tempPath, configPath);
  console.log(JSON.stringify({
    changed: true,
    configPath,
    backupPath,
    agents: options.agents,
    model: options.model,
    runtime: 'copilot',
  }));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`configure-copilot-runtime: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { patchConfig };
