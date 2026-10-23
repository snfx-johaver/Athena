'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function loadPlugin() {
  const file = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-keeper-native', 'index.mjs');
  const source = fs.readFileSync(file, 'utf8');
  const importLine = "import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';";
  assert.equal(source.split(importLine).length, 2);
  const moduleSource = source.replace(importLine, 'const definePluginEntry = entry => entry;');
  return (await import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`)).default;
}

async function main() {
  const plugin = await loadPlugin();
  const definitions = [];
  plugin.register({ pluginConfig: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
    registerTool(definition, options) { definitions.push({ definition, options }); } });
  const names = [
    'keeper_capabilities', 'keeper_ontology', 'keeper_entities_search',
    'keeper_observations_search', 'keeper_observation_history', 'keeper_state_list',
    'keeper_graph_traverse', 'keeper_semantic_search',
  ];
  assert.equal(definitions.length, names.length);
  for (const [index, entry] of definitions.entries()) {
    assert.equal(entry.definition.contextVersion, 2);
    assert.equal(entry.options.optional, true);
    assert.deepEqual(entry.options.names, [names[index]]);
  }

  const context = {
    agentId: 'main', sessionKey: 'agent:main:test',
    runId: '123e4567-e89b-42d3-a456-426614174000',
    assertInvocationCurrent() {},
  };
  const tools = definitions.map(entry => entry.definition.create(context));
  assert.deepEqual(tools.map(item => item.name), names);
  for (const item of tools) {
    assert.equal(item.parameters.additionalProperties, false, item.name);
  }
  const requests = [];
  const fakeFetch = async (url, init) => {
    requests.push({ url: String(url), init });
    return { ok: true, status: 200, async text() { return '{"result":[]}'; } };
  };
  const envToken = process.env.SNFX_KNOWLEDGE_READ_TOKEN;
  process.env.SNFX_KNOWLEDGE_READ_TOKEN = 'x'.repeat(40);
  try {
    const pluginSource = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw',
      'snfx-keeper-native', 'index.mjs'), 'utf8')
      .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';",
        'const definePluginEntry = entry => entry;');
    const pluginModule = await import(`data:text/javascript;base64,${Buffer.from(pluginSource).toString('base64')}`);
    const clientTools = pluginModule.createKeeperTools({
      config: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
      context: {
        agentId: 'main', sessionKey: 'agent:main:test',
        runId: '123e4567-e89b-42d3-a456-426614174000',
        assertInvocationCurrent() {},
      },
      fetchImpl: fakeFetch,
    });
    const byName = Object.fromEntries(clientTools.map(tool => [tool.name, tool]));
    await byName.keeper_observation_history.execute('call-1', {
      observation_id: '123e4567-e89b-42d3-a456-426614174001',
    });
    assert.match(requests.at(-1).url, /observations\/123e4567-e89b-42d3-a456-426614174001\/history$/);
    await byName.keeper_semantic_search.execute('call-2', { query: 'hello', limit: 2 });
    assert.equal(requests.at(-1).init.method, 'POST');
    assert.deepEqual(JSON.parse(requests.at(-1).init.body), { query: 'hello', limit: 2 });
    for (const request of requests) {
      assert.equal(request.init.headers['x-openclaw-agent-id'], 'main');
      assert.equal(request.init.headers['x-openclaw-session-key'], 'agent:main:test');
      assert.equal(request.init.headers['x-openclaw-run-id'], '123e4567-e89b-42d3-a456-426614174000');
      assert.equal(request.init.headers.authorization, `Bearer ${process.env.SNFX_KNOWLEDGE_READ_TOKEN}`);
      assert.doesNotMatch(request.init.body || '', /owner|sessionKey|runId|agentId/i);
    }
    await assert.rejects(byName.keeper_graph_traverse.execute('call-3', {
      entity_id: 'e', owner: 'attacker',
    }), /not tool inputs/);
    const workerTool = pluginModule.createKeeperTools({
      config: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
      context: { ...context, agentId: 'keeper', sessionKey: 'agent:keeper:worker' },
      fetchImpl: fakeFetch,
    })[0];
    await workerTool.execute('worker-call', {});
    assert.equal(requests.at(-1).init.headers['x-openclaw-agent-id'], 'keeper');
    assert.equal(requests.at(-1).init.headers['x-openclaw-session-key'], 'agent:keeper:worker');
  } finally {
    if (envToken === undefined) delete process.env.SNFX_KNOWLEDGE_READ_TOKEN;
    else process.env.SNFX_KNOWLEDGE_READ_TOKEN = envToken;
  }

  let currentChecks = 0;
  const pluginSource = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw',
    'snfx-keeper-native', 'index.mjs'), 'utf8')
    .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';",
      'const definePluginEntry = entry => entry;');
  const pluginModule = await import(`data:text/javascript;base64,${Buffer.from(pluginSource).toString('base64')}`);
  const revokedDuringFetch = pluginModule.createKeeperTools({
    config: { endpoint: 'https://snfx.invalid/api/frost/keeper-native' },
    fetchImpl: fakeFetch,
    context: {
    agentId: 'main', sessionKey: 'agent:main:test',
    runId: '123e4567-e89b-42d3-a456-426614174000',
    assertInvocationCurrent() {
      currentChecks += 1;
      if (currentChecks > 1) throw new Error('invocation revoked during request');
    },
    },
  })[0];
  process.env.SNFX_KNOWLEDGE_READ_TOKEN = 'x'.repeat(40);
  try {
    await assert.rejects(revokedDuringFetch.execute('call', {}, undefined), /revoked during request/);
  } finally {
    if (envToken === undefined) delete process.env.SNFX_KNOWLEDGE_READ_TOKEN;
    else process.env.SNFX_KNOWLEDGE_READ_TOKEN = envToken;
  }

  const stale = definitions[0].definition.create({
    agentId: 'main', sessionKey: 'agent:main:test',
    runId: '123e4567-e89b-42d3-a456-426614174000',
    assertInvocationCurrent() { throw new Error('invocation closed'); },
  });
  await assert.rejects(stale.execute('call', {}), /invocation closed/);
  for (const context of [
    { agentId: '', sessionKey: 'x', runId: '123e4567-e89b-42d3-a456-426614174000', assertInvocationCurrent() {} },
    { agentId: 'main', sessionKey: 'x', runId: 'bad', assertInvocationCurrent() {} },
    { agentId: 'main', sessionKey: 'x', runId: '123e4567-e89b-42d3-a456-426614174000' },
  ]) {
    const tool = definitions[0].definition.create(context);
    await assert.rejects(tool.execute('call', {}), /current native OpenClaw invocation/);
  }
  console.log('OpenClaw Keeper plugin: trusted context, tool schemas, bounded reads and transport identity passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
