#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function installed(root, prefix, marker) {
  const dist = path.join(root, 'dist');
  const matches = fs.readdirSync(dist).filter(name => name.startsWith(prefix) && name.endsWith('.mjs')
    && fs.readFileSync(path.join(dist, name), 'utf8').includes(marker));
  assert.equal(matches.length, 1, `Installed ${prefix} primitive must resolve unambiguously`);
  return import(pathToFileURL(path.join(dist, matches[0])).href);
}

function exportNamed(module, name) {
  const value = Object.values(module).find(entry => entry?.name === name);
  assert.equal(typeof value, 'function', `Installed ${name} export is required`);
  return value;
}

function tool(name) {
  return { name, parameters: { type: 'object' }, async execute() {
    throw new Error('qualification tool must not execute');
  } };
}

async function qualify(nativeRoot) {
  assert.ok(path.isAbsolute(nativeRoot), 'Supply an absolute installed OpenClaw root');
  const packageInfo = JSON.parse(fs.readFileSync(path.join(nativeRoot, 'package.json'), 'utf8'));
  const capabilities = await installed(nativeRoot, 'subagent-capabilities-',
    'function selectDelegatedToolPolicy(');
  const matching = await installed(nativeRoot, 'tool-policy-match-',
    'function filterToolsByPolicy(');
  const selectDelegatedToolPolicy = exportNamed(capabilities, 'selectDelegatedToolPolicy');
  const filterToolsByPolicy = exportNamed(matching, 'filterToolsByPolicy');

  const requesterSessionKey = 'agent:frost-mind:subagent-policy-qualification';
  const config = {
    agents: {
      defaults: { subagents: { maxSpawnDepth: 2 } },
      entries: {
        'frost-mind': {
          tools: { profile: 'full', allow: ['keeper_semantic_search'] },
          subagents: { allowAgents: ['hearth'], delegateToolsTo: ['hearth'] },
        },
        hearth: {
          tools: { profile: 'full', allow: ['hearth_assist', 'pulse_boards_refresh'] },
          subagents: { allowAgents: [] },
        },
      },
    },
    tools: { subagents: { tools: { alsoAllow: ['hearth_assist', 'haassist__*'] } } },
  };
  const tools = [
    tool('keeper_semantic_search'),
    tool('hearth_assist'),
    tool('haassist__HassLightSet'),
  ];
  const restrictiveCeiling = filterToolsByPolicy(tools, { allow: ['keeper_semantic_search'] });
  const afterAttemptedSubagentAddition = filterToolsByPolicy(restrictiveCeiling, { deny: [] });
  assert.deepEqual(afterAttemptedSubagentAddition.map(entry => entry.name), ['keeper_semantic_search'],
    'A later subagent addition cannot restore a tool removed by the inherited ceiling');
  assert.throws(() => selectDelegatedToolPolicy({
    config,
    requesterSessionKey,
    requesterAgentId: 'frost-mind',
    targetAgentId: 'hearth',
    inheritedToolAllowlist: ['keeper_semantic_search'],
    inheritedToolDenylist: [],
    floor: { policyAgentId: 'frost-mind', deny: [] },
  }), /requires a host-prepared deny-only policy/);

  delete config.agents.entries['frost-mind'].tools.allow;
  config.agents.entries['frost-mind'].tools.deny = ['hearth_assist', 'haassist__*'];
  const delegated = selectDelegatedToolPolicy({
    config,
    requesterSessionKey,
    requesterAgentId: 'frost-mind',
    targetAgentId: 'hearth',
    inheritedToolAllowlist: [],
    inheritedToolDenylist: [],
    floor: { policyAgentId: 'frost-mind', deny: [] },
  });
  assert.deepEqual(delegated, {
    requesterSessionKey,
    targetAgentId: 'hearth',
    deny: [],
    requesterDeny: [],
  });

  const parentVisible = filterToolsByPolicy(tools, config.agents.entries['frost-mind'].tools);
  assert.deepEqual(parentVisible.map(entry => entry.name), ['keeper_semantic_search']);
  const childVisible = filterToolsByPolicy(
    filterToolsByPolicy(tools, config.agents.entries.hearth.tools),
    { deny: delegated.deny },
  );
  assert.deepEqual(childVisible.map(entry => entry.name), ['hearth_assist', 'pulse_boards_refresh'].filter(name =>
    tools.some(entry => entry.name === name)));
  assert.equal(childVisible.some(entry => entry.name === 'haassist__HassLightSet'), false,
    'The delegated child receives its HEARTH policy, not arbitrary raw MCP tools');

  return {
    qualified: true,
    openclaw: packageInfo.version,
    checks: 8,
    expected: 'HEARTH child retains hearth_assist through a deny-only delegated ceiling; raw HA MCP stays excluded',
    actual: 'restrictive requester ceiling drops hearth_assist; alsoAllow cannot restore it; deny-only delegation passes',
    modelCalls: 0,
    networkCalls: 0,
    configWrites: 0,
  };
}

if (require.main === module) {
  const root = process.argv[2] === '--native-root' ? process.argv[3] : undefined;
  qualify(root).then(result => console.log(JSON.stringify(result)))
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { qualify };
