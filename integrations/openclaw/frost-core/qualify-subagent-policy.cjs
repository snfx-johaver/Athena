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
          tools: {
            profile: 'full',
            allow: ['keeper_semantic_search', 'hearth_assist', 'hearth_office_read'],
            byProvider: {
              llama: { alsoAllow: ['weather_inspect'] },
            },
          },
          subagents: { allowAgents: ['hearth'] },
        },
        hearth: {
          tools: { profile: 'full', allow: ['hearth_assist', 'hearth_office_read', 'pulse_boards_refresh'] },
          subagents: { allowAgents: [] },
        },
      },
    },
    tools: { subagents: { tools: { alsoAllow: ['hearth_assist', 'haassist__*'] } } },
  };
  const tools = [
    tool('keeper_semantic_search'),
    tool('hearth_assist'),
    tool('hearth_office_read'),
    tool('haassist__HassLightSet'),
    tool('future_new_mcp__unknown'),
    tool('weather_inspect'),
  ];
  const oldRestrictiveCeiling = filterToolsByPolicy(tools, { allow: ['keeper_semantic_search'] });
  assert.deepEqual(oldRestrictiveCeiling.map(entry => entry.name), ['keeper_semantic_search']);
  const afterAttemptedSubagentAddition = filterToolsByPolicy(oldRestrictiveCeiling, {
    alsoAllow: ['hearth_assist'],
  });
  assert.deepEqual(afterAttemptedSubagentAddition.map(entry => entry.name), ['keeper_semantic_search'],
    'A later subagent addition cannot restore a tool removed by the inherited ceiling');

  config.agents.entries['frost-mind'].subagents.delegateToolsTo = ['hearth'];
  assert.throws(() => selectDelegatedToolPolicy({
    config,
    requesterSessionKey,
    requesterAgentId: 'frost-mind',
    targetAgentId: 'hearth',
    inheritedToolAllowlist: ['keeper_semantic_search', 'hearth_assist'],
    inheritedToolDenylist: [],
    floor: { policyAgentId: 'frost-mind', deny: [] },
  }), /requires a host-prepared deny-only policy/);
  delete config.agents.entries['frost-mind'].subagents.delegateToolsTo;

  const parentVisible = filterToolsByPolicy(tools, config.agents.entries['frost-mind'].tools);
  assert.deepEqual(parentVisible.map(entry => entry.name), [
    'keeper_semantic_search', 'hearth_assist', 'hearth_office_read',
  ]);
  const providerVisible = filterToolsByPolicy(parentVisible,
    config.agents.entries['frost-mind'].tools.byProvider.llama);
  assert.deepEqual(providerVisible.map(entry => entry.name), [
    'keeper_semantic_search', 'hearth_assist', 'hearth_office_read',
  ], 'Provider alsoAllow must not widen a restrictive agent allowlist');
  assert.equal(providerVisible.some(entry => entry.name === 'future_new_mcp__unknown'), false,
    'An absent future tool remains unavailable through agent and provider policy');
  const childVisible = filterToolsByPolicy(
    filterToolsByPolicy(tools, config.agents.entries.hearth.tools),
    { allow: parentVisible.map(entry => entry.name) },
  );
  assert.deepEqual(childVisible.map(entry => entry.name), ['hearth_assist', 'hearth_office_read']);
  assert.equal(childVisible.some(entry => entry.name === 'haassist__HassLightSet'), false,
    'The HEARTH child receives its own tool plus the parent ceiling, not arbitrary raw MCP');
  assert.equal(childVisible.some(entry => entry.name === 'future_new_mcp__unknown'), false);

  return {
    qualified: true,
    openclaw: packageInfo.version,
    checks: 10,
    expected: 'HEARTH child retains hearth_assist and opt-in hearth_office_read while unknown and raw MCP tools remain absent',
    actual: 'restrictive parent ceiling carries explicitly allowed HEARTH tools; stock delegation widening is rejected',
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
