#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { assertSafeCatalogue } = require('./safe-mcp-catalogue');

const GRID_PREFIXES = Object.freeze(['network__', 'protect__']);

function fail(message) {
  throw new Error(message);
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

function exactGridReadTools(catalogue) {
  assertSafeCatalogue(catalogue);
  for (const prefix of GRID_PREFIXES) {
    const route = catalogue.routing.find((row) => row.toolPrefix === prefix);
    if (!route || route.status !== 'accepted') {
      fail(`${prefix} ownership is not accepted by the safe catalogue`);
    }
  }
  const selected = catalogue.tools
    .filter((tool) => tool.readOnly === true
      && GRID_PREFIXES.some((prefix) => tool.name.startsWith(prefix)))
    .map((tool) => tool.name)
    .sort();
  for (const prefix of GRID_PREFIXES) {
    if (!selected.some((name) => name.startsWith(prefix))) {
      fail(`${prefix} has no verified read-only tool`);
    }
  }
  return selected;
}

function patchConfig(config, { agentId = 'GRID', catalogue }) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    fail('config root must be an object');
  }
  const agents = agentIndex(config.agents && config.agents.entries);
  const agent = agents.get(agentId);
  if (!agent || typeof agent !== 'object') fail(`configured agent not found: ${agentId}`);
  const verified = exactGridReadTools(catalogue);
  agent.tools = agent.tools && typeof agent.tools === 'object' && !Array.isArray(agent.tools)
    ? agent.tools : {};
  if (agent.tools.allow !== undefined && !Array.isArray(agent.tools.allow)) {
    fail('GRID tools.allow must be an array');
  }
  const unrelated = (agent.tools.allow || []).filter((name) =>
    typeof name === 'string' && !GRID_PREFIXES.some((prefix) => name.startsWith(prefix)));
  agent.tools.allow = [...new Set([...unrelated, ...verified])];
  return config;
}

function parseArgs(argv) {
  const options = { agentId: 'GRID', write: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--config') options.config = argv[++index];
    else if (arg === '--catalogue') options.catalogue = argv[++index];
    else if (arg === '--agent') options.agentId = argv[++index];
    else if (arg === '--write') options.write = true;
    else fail(`unknown argument: ${arg}`);
  }
  if (!options.config) fail('--config is required');
  if (!options.catalogue) fail('--catalogue is required');
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const configPath = path.resolve(options.config);
  const source = fs.readFileSync(configPath, 'utf8');
  const catalogue = JSON.parse(fs.readFileSync(path.resolve(options.catalogue), 'utf8'));
  const patched = `${JSON.stringify(
    patchConfig(JSON.parse(source), { agentId: options.agentId, catalogue }),
    null,
    2,
  )}\n`;
  if (!options.write) {
    process.stdout.write(patched);
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${configPath}.pre-grid-tools-${stamp}.bak`;
  fs.copyFileSync(configPath, backupPath, fs.constants.COPYFILE_EXCL);
  const tempPath = `${configPath}.grid-tools-${process.pid}.tmp`;
  fs.writeFileSync(tempPath, patched, { mode: fs.statSync(configPath).mode });
  fs.renameSync(tempPath, configPath);
  console.log(JSON.stringify({
    changed: patched !== source,
    configPath,
    backupPath,
    agentId: options.agentId,
  }));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`configure-grid-tools: ${error.message}`);
    process.exit(1);
  }
}

module.exports = {
  GRID_PREFIXES,
  exactGridReadTools,
  patchConfig,
};
