'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const { configureV4 } = require('../integrations/openclaw/frost-core/v4.cjs');
const { assertGlobalModelMode, assertModelSources } = require('../integrations/openclaw/frost-core/model-sources.cjs');

const MAIN_PROVIDER = 'llama/qwen3.8-27b';
const options = { mindUrl: 'http://127.0.0.1:8081/v1', voiceUrl: 'http://127.0.0.1:8082/v1',
  embeddingUrl: 'http://127.0.0.1:8083/v1', frontierModel: 'github-copilot/gpt-5.3-codex',
  modelCatalogs: { forge: { models: [{ key: 'github-copilot/gpt-5.3-codex', available: true }] } } };

function source() {
  return {
    agents: { defaults: {}, entries: {
      main: { tools: { profile: 'minimal', allow: ['keeper_semantic_search', 'frost_tasks'],
        alsoAllow: ['outlook_calendar_read'], deny: ['github_publish'],
        byProvider: { [MAIN_PROVIDER]: { profile: 'minimal',
          alsoAllow: ['group:web', 'weather_inspect', 'keeper_board_snapshot'], deny: ['github_publish'] } } } },
      grid: {}, hearth: { tools: { allow: ['hearth_assist'] } }, sentinel: {}, echo: {}, curator: {}, envoy: {},
    } },
    models: { providers: { llama: { baseUrl: 'http://old/v1', apiKey: 'local-test', timeoutSeconds: 120, models: [] } } },
    plugins: { entries: {
      'snfx-unifi': { config: { authorityMode: 'frost-primary', enableWrites: false } },
      'microsoft-graph': { config: { policy: { services: {
        mail: { agents: { main: { read: true } } },
        calendar: { agents: { main: { read: true, write: false } } },
        onedrive: { allowed_roots: [{ path: '/Documents', agents: { main: { read: true } } }] },
        todo: { agents: { main: { read: true } } },
      } } } },
      'snfx-board-publisher': { config: {} },
    } },
    bindings: [],
  };
}

function effective(agent, provider) {
  const tools = agent.tools || {};
  const scoped = tools.byProvider?.[provider] || {};
  const allowed = new Set([...(tools.allow || []), ...(tools.alsoAllow || []), ...(scoped.alsoAllow || [])]);
  const denied = new Set([...(tools.deny || []), ...(scoped.deny || [])]);
  return [...allowed].filter(name => !denied.has(name));
}

function changedKeys(before, after, prefix = '') {
  if (Object.is(before, after)) return [];
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length
      && before.every((item, index) => item && after[index]
        && typeof item === 'object' && typeof after[index] === 'object')) {
    return before.flatMap((item, index) => changedKeys(item, after[index], `${prefix}.${index}`));
  }
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object'
      || Array.isArray(before) || Array.isArray(after)) {
    return JSON.stringify(before) === JSON.stringify(after) ? [] : [prefix];
  }
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    .flatMap(key => changedKeys(before[key], after[key], prefix ? `${prefix}.${key}` : key));
}

function assertConfigDriftManifest() {
  const seed = source();
  seed.agents.defaults.model = { primary: 'legacy/model', fallbacks: [] };
  seed.agents.defaults.utilityModel = { primary: 'legacy/utility', fallbacks: [] };
  const input = configureV4(seed, options);
  input.plugins.entries['memory-core'].config.dreaming.enabled = true;
  input.agents.defaults.subagents.allowAgents = ['*'];
  input.agents.defaults.subagents.maxConcurrent = 8;
  input.agents.entries['frost-mind'].memory = { search: { enabled: true } };
  input.agents.entries.forge.utilityModel = { primary: 'placeholder/model', fallbacks: [] };
  input.agents.entries.forge.tools.profile = 'minimal';
  input.models.providers.llama.models[0].contextWindow = 65536;
  input.models.providers.llama.models[0].maxTokens = 2048;
  input.plugins.entries['active-memory'] = { config: { agents: ['main', 'frost-mind', 'main'] } };

  const before = structuredClone(input);
  const output = configureV4(input, options);
  assert.deepEqual(input, before, 'migration must not mutate its input');
  const changes = changedKeys(input, output);
  assert.deepEqual(changes, [
    'agents.defaults.subagents.allowAgents',
    'agents.defaults.subagents.maxConcurrent',
    'agents.entries.forge.tools.profile',
    'agents.entries.forge.utilityModel.primary',
    'models.providers.llama.models.0.contextWindow',
    'models.providers.llama.models.0.maxTokens',
    'plugins.entries.active-memory.config.agents',
    'plugins.entries.memory-core.config.dreaming.enabled',
  ], `migration changed keys outside the expected manifest: ${changes.join(', ')}`);
  assert.deepEqual(output.plugins.entries['active-memory'].config.agents, ['frost-mind']);
  assert.equal(output.plugins.entries['memory-core'].config.dreaming.enabled, false);
  assert.equal(output.agents.entries['frost-mind'].memory.search.enabled, true);
  assert.deepEqual(output.agents.defaults.subagents.allowAgents, []);
  assert.equal(output.agents.defaults.subagents.maxConcurrent, 1);
  assert.deepEqual(output.agents.entries.forge.utilityModel, {
    primary: options.frontierModel, fallbacks: [],
  });
  assert.equal(output.agents.entries.forge.model.primary, options.frontierModel);
  assert.equal(output.agents.entries.forge.tools.profile, undefined);
  assert.equal(output.models.providers.llama.models[0].contextWindow, 32768);
  assert.equal(output.models.providers.llama.models[0].maxTokens, 1024);
  const disabledMemory = structuredClone(input);
  disabledMemory.agents.entries['frost-mind'].memory.search.enabled = false;
  assert.equal(configureV4(disabledMemory, options).agents.entries['frost-mind'].memory.search.enabled, false);
  for (const [agents, expected] of [
    [['main'], ['frost-mind']],
    [['frost-mind'], ['frost-mind']],
    [['grid'], []],
    [[], []],
  ]) {
    const candidate = structuredClone(input);
    candidate.plugins.entries['active-memory'].config.agents = agents;
    assert.deepEqual(configureV4(candidate, options).plugins.entries['active-memory'].config.agents, expected);
  }
}

function assertWidgetControls() {
  const generated = configureV4(source(), options);
  for (const [id, entry] of Object.entries(generated.agents.entries)) {
    if (id === 'frost-voice') continue;
    for (const name of ['presentation_catalog', 'presentation_present_widget',
      'presentation_update_widget', 'presentation_clear_widget']) {
      assert(entry.tools.allow.includes(name), `${id} must allow ${name}`);
    }
  }
  assert(!generated.agents.entries['frost-voice'].tools.allow.some(name => name.startsWith('presentation_')),
    'Voice-only Fast model must not gain widget tool authority');
}

function assertModelRouting() {
  const generated = configureV4(source(), options);
  assert.equal(generated.agents.entries.forge.model.primary, options.frontierModel);
  assert.equal(generated.agents.entries.forge.utilityModel.primary, options.frontierModel);
  for (const [id, entry] of Object.entries(generated.agents.entries)) {
    if (id === 'forge') continue;
    assert.match(entry.model.primary, /^llama(?:-voice|-embed)?\//, id);
    assert.match(entry.utilityModel.primary, /^llama(?:-voice|-embed)?\//, id);
  }
  assert.throws(() => configureV4(source(), { ...options, modelCatalogs: {} }), /models list/);
  assert.throws(() => configureV4(source(), { ...options,
    modelCatalogs: { forge: { models: [{ key: options.frontierModel, available: false }] } } }), /models list/);
  assert.throws(() => configureV4(source(), { ...options, frontierModel: 'frontier/placeholder',
    modelCatalogs: { forge: { models: [{ key: 'frontier/placeholder', available: true }] } } }), /models list/);

  const manual = structuredClone(generated);
  manual.agents.entries.grid.model = { primary: options.frontierModel, fallbacks: [] };
  manual.agents.entries.grid.modelPolicy = { allow: [options.frontierModel] };
  assert.throws(() => assertModelSources(manual), /requires an explicit manual/);
  assertModelSources(manual, { grid: 'frontier' });
  const manualOptions = { ...options, modelSources: { grid: 'frontier' },
    modelCatalogs: { ...options.modelCatalogs, grid: options.modelCatalogs.forge } };
  const preserved = configureV4(manual, manualOptions);
  assert.equal(preserved.agents.entries.grid.model.primary, options.frontierModel);
  assert.equal(preserved.agents.entries.grid.utilityModel.primary, MAIN_PROVIDER);
  assert.equal(preserved.agents.entries.forge.model.primary, options.frontierModel);
  assert.equal(preserved.agents.entries.hearth.model.primary, MAIN_PROVIDER);
  assert.deepEqual(configureV4(preserved, manualOptions), preserved);
  assert.throws(() => configureV4(manual, { ...options, modelSources: { grid: 'frontier' } }), /models list/);
  assert.throws(() => configureV4(manual, { ...manualOptions, modelCatalogs: {
    ...options.modelCatalogs, grid: { models: [{ key: options.frontierModel, available: false }] },
  } }), /models list/);
  assert.throws(() => configureV4(manual, options), /requires an explicit manual/);
  assert.equal(configureV4(manual, { ...options, modelSources: { grid: 'local' } })
    .agents.entries.grid.model.primary, MAIN_PROVIDER);
  assert.throws(() => configureV4(generated, manualOptions), /existing frontier model selection/);
  assert.throws(() => configureV4(manual, { ...manualOptions, mode: 'local' }), /without per-agent/);
  assert.throws(() => configureV4(manual, { ...manualOptions, mode: 'frontier' }), /without per-agent/);
  for (const id of ['forge', 'frost-voice', 'unknown']) {
    assert.throws(() => configureV4(manual, { ...options, modelSources: { [id]: 'frontier' } }),
      /Invalid per-agent/);
  }
  assert.equal(configureV4(manual, { ...options, mode: 'local' }).agents.entries.grid.model.primary, MAIN_PROVIDER);
  assert.equal(configureV4(manual, { ...options, mode: 'frontier' }).agents.entries.hearth.model.primary,
    options.frontierModel);
  const frontier = configureV4(source(), { ...options, mode: 'frontier' });
  for (const [id, entry] of Object.entries(frontier.agents.entries)) {
    const expected = id === 'frost-voice' ? 'llama-voice/qwen3-4b-instruct-2507' : options.frontierModel;
    assert.deepEqual(entry.model, { primary: expected, fallbacks: [] }, id);
    assert.deepEqual(entry.utilityModel, { primary: expected, fallbacks: [] }, id);
  }
  assert.deepEqual(configureV4(frontier, { ...options, mode: 'frontier' }), frontier);
  assertGlobalModelMode(frontier, 'frontier');
  assert.throws(() => assertGlobalModelMode(frontier, 'local'), /global model mode|explicit manual/);
  const mixed = structuredClone(frontier);
  mixed.agents.entries.grid.model = { primary: MAIN_PROVIDER, fallbacks: [] };
  assert.throws(() => assertGlobalModelMode(mixed, 'frontier'), /global model mode/);
  mixed.agents.entries['frost-voice'].model = { primary: options.frontierModel, fallbacks: [] };
  assert.throws(() => assertGlobalModelMode(mixed, 'frontier'), /explicit manual|global model mode/);
  assert.throws(() => configureV4(source(), { ...options, mode: 'auto' }), /global/);
  const unavailable = structuredClone(generated);
  unavailable.agents.entries.forge.utilityModel.primary = MAIN_PROVIDER;
  assert.throws(() => assertModelSources(unavailable), /FORGE utilityModel must be frontier/);
  unavailable.agents.entries.forge.utilityModel.primary = 'frontier/placeholder';
  assert.throws(() => assertModelSources(unavailable), /Invalid model reference/);
  const fallback = structuredClone(generated);
  fallback.agents.entries.grid.model.fallbacks = [options.frontierModel];
  assert.throws(() => assertModelSources(fallback), /frontier fallback/);
  const forgeFallback = structuredClone(generated);
  forgeFallback.agents.entries.forge.model.fallbacks = [MAIN_PROVIDER];
  assert.throws(() => assertModelSources(forgeFallback), /must not fall back/);
  const badCatalog = structuredClone(generated);
  badCatalog.models.providers.llama.models[0].id = 'placeholder';
  assert.throws(() => assertModelSources(badCatalog), /provider catalog/);
  const stale = source();
  stale.agents.defaults.models = { 'frontier/placeholder': {} };
  assert.equal(Object.hasOwn(configureV4(stale, options).agents.defaults.models, 'frontier/placeholder'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-model-gate-'));
  const file = path.join(dir, 'config.json');
  const policyFile = path.join(dir, 'options.json');
  const composeFile = path.join(dir, 'compose.yml');
  const secondCompose = path.join(dir, 'compose-extra.yml');
  const envFile = path.join(dir, 'runtime.env');
  const inputFile = path.join(dir, 'proxy-servers.json');
  const endpointFile = path.join(dir, 'retired-endpoints.env');
  try {
    const gate = path.join(__dirname, '..', 'scripts', 'check-model-source.cjs');
    const retired = 'ol' + 'lama';
    fs.writeFileSync(file, JSON.stringify(generated));
    const good = spawnSync(process.execPath, [gate, '--config', file], { encoding: 'utf8' });
    assert.equal(good.status, 0, good.stderr);
    fs.writeFileSync(file, JSON.stringify(unavailable));
    const bad = spawnSync(process.execPath, [gate, '--config', file], { encoding: 'utf8' });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Invalid model reference/);
    fs.writeFileSync(file, JSON.stringify(preserved));
    const noOptIn = spawnSync(process.execPath, [gate, '--config', file], { encoding: 'utf8' });
    assert.notEqual(noOptIn.status, 0);
    assert.match(noOptIn.stderr, /requires an explicit manual/);
    fs.writeFileSync(policyFile, JSON.stringify({ modelSources: { grid: 'frontier' } }));
    const optedIn = spawnSync(process.execPath, [gate, '--config', file, '--options', policyFile], { encoding: 'utf8' });
    assert.equal(optedIn.status, 0, optedIn.stderr);
    fs.writeFileSync(policyFile, JSON.stringify({ mode: 'local', modelSources: { grid: 'frontier' } }));
    const conflicting = spawnSync(process.execPath, [gate, '--config', file, '--options', policyFile], { encoding: 'utf8' });
    assert.notEqual(conflicting.status, 0);
    assert.match(conflicting.stderr, /without per-agent/);
    fs.writeFileSync(file, JSON.stringify(frontier));
    fs.writeFileSync(policyFile, JSON.stringify({ mode: 'frontier' }));
    const global = spawnSync(process.execPath, [gate, '--config', file, '--options', policyFile], { encoding: 'utf8' });
    assert.equal(global.status, 0, global.stderr);
    fs.writeFileSync(policyFile, JSON.stringify({ mode: 'local' }));
    const wrongMode = spawnSync(process.execPath, [gate, '--config', file, '--options', policyFile], { encoding: 'utf8' });
    assert.notEqual(wrongMode.status, 0);

    fs.writeFileSync(file, JSON.stringify(generated));
    fs.writeFileSync(composeFile, 'services:\n  model:\n    image: example/model\n');
    fs.writeFileSync(secondCompose, 'services:\n  other:\n    image: example/other\n');
    fs.writeFileSync(envFile, 'MODEL_URL=http://127.0.0.1:8080\n');
    fs.writeFileSync(inputFile, JSON.stringify({ BROWSER_LLM_BASE_URL: 'http://llama-server:8080/v1' }));
    const hostKey = retired.toUpperCase() + '_HOST';
    const aliasKey = retired.toUpperCase() + '_ENDPOINT_ALIAS';
    fs.writeFileSync(endpointFile, `${hostKey}=http://host.example:36117\n`
      + `${aliasKey}=http://127.0.0.1:36117\n`);
    const retirementArgs = [gate, '--retirement', '--config', file, '--compose', composeFile,
      '--compose', secondCompose, '--env', envFile, '--input', inputFile,
      '--retired-endpoint-source', endpointFile];
    const runRetirement = () => spawnSync(process.execPath, retirementArgs, { encoding: 'utf8' });
    const retirement = runRetirement();
    assert.equal(retirement.status, 0, retirement.stderr);
    assert.match(retirement.stdout, /Supplied private retirement inputs passed/);
    const secret = 'fixture-private-value';
    const badConfig = structuredClone(generated);
    badConfig.fixture = `http://${retired}:1234/${secret}`;
    fs.writeFileSync(file, JSON.stringify(badConfig).replace(retired, '\\u006f' + retired.slice(1)));
    const badRetirementConfig = runRetirement();
    assert.notEqual(badRetirementConfig.status, 0);
    assert.match(badRetirementConfig.stderr, /Retired backend reference/);
    assert.doesNotMatch(badRetirementConfig.stderr + badRetirementConfig.stdout, /fixture-private-value/);
    fs.writeFileSync(file, JSON.stringify(generated));
    for (const endpoint of ['http://host.example:36117/v1', 'http://127.0.0.1:36117/api/tags']) {
      fs.writeFileSync(inputFile, JSON.stringify({ endpoint }));
      const badEndpoint = runRetirement();
      assert.notEqual(badEndpoint.status, 0);
      assert.match(badEndpoint.stderr, /Retired backend endpoint reference/);
      assert.doesNotMatch(badEndpoint.stderr + badEndpoint.stdout, /host\.example|36117/);
    }
    fs.writeFileSync(inputFile, JSON.stringify({ BROWSER_LLM_BASE_URL: 'http://llama-server:8080/v1' }));
    for (const [target, content, clean] of [
      [secondCompose, `services:\n  ${retired}:\n    image: ${secret}\n`, 'services:\n  other:\n    image: example/other\n'],
      [secondCompose, `services:\n  other:\n    image: "http://\\u006f${retired.slice(1)}/${secret}"\n`,
        'services:\n  other:\n    image: example/other\n'],
      [envFile, `MODEL_URL=http://localhost:${'114' + '34'}/${secret}\n`, 'MODEL_URL=http://127.0.0.1:8080\n'],
    ]) {
      fs.writeFileSync(target, content);
      const badInput = runRetirement();
      assert.notEqual(badInput.status, 0);
      assert.match(badInput.stderr, /Retired backend reference/);
      assert.doesNotMatch(badInput.stderr + badInput.stdout, /fixture-private-value/);
      fs.writeFileSync(target, clean);
    }
    const incomplete = spawnSync(process.execPath, [gate, '--retirement', '--config', file,
      '--compose', composeFile], { encoding: 'utf8' });
    assert.notEqual(incomplete.status, 0, 'retirement requires an environment input');
    fs.writeFileSync(secondCompose, 'services:\n  other: !fixture-private-value {}\n');
    const invalidCompose = runRetirement();
    assert.notEqual(invalidCompose.status, 0);
    assert.doesNotMatch(invalidCompose.stderr + invalidCompose.stdout, /fixture-private-value/);
    fs.writeFileSync(secondCompose, 'services:\n  other:\n    image: example/other\n');
    fs.writeFileSync(envFile, '');
    assert.notEqual(runRetirement().status, 0, 'empty environment evidence must fail');
    fs.rmSync(envFile);
    const missing = runRetirement();
    assert.notEqual(missing.status, 0);
    assert.doesNotMatch(missing.stderr, /runtime\.env/);
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmSync(policyFile, { force: true });
    fs.rmSync(composeFile, { force: true });
    fs.rmSync(secondCompose, { force: true });
    fs.rmSync(envFile, { force: true });
    fs.rmSync(inputFile, { force: true });
    fs.rmSync(endpointFile, { force: true });
    fs.rmdirSync(dir);
  }
}

function assertMemoryCredentialPreservation() {
  for (const apiKey of ['existing-test-key', { source: 'env', provider: 'default', id: 'TEST_KEY' }]) {
    const input = source();
    input.memory = { search: { enabled: true, remote: { baseUrl: `${options.embeddingUrl}/`, apiKey } } };
    const output = configureV4(input, options);
    assert.deepEqual(output.memory.search.remote.apiKey, apiKey);
    assert.deepEqual(input.memory.search.remote.apiKey, apiKey);
    assert.deepEqual(configureV4(output, options).memory.search.remote.apiKey, apiKey);
    input.memory.search.remote.baseUrl = 'http://127.0.0.1:9999/v1';
    assert.equal(configureV4(input, options).memory.search.remote.apiKey, 'local-llama');
  }
  const missingKey = source();
  missingKey.memory = { search: { enabled: true, remote: { baseUrl: options.embeddingUrl } } };
  assert.equal(configureV4(missingKey, options).memory.search.remote.apiKey, 'local-llama');
}

(async () => {
  for (const inherited of [undefined, { enabled: true }, { enabled: false }]) {
    const seed = source();
    seed.plugins.slots = { memory: 'knowledge' };
    seed.plugins.entries['memory-core'] = { enabled: false, config: {
      dreaming: { ...inherited }, fixtureSetting: 'preserved',
    } };
    const before = structuredClone(seed);
    const generated = configureV4(seed, options);
    assert.deepEqual(seed, before, 'dreaming policy never mutates the source configuration');
    assert.equal(generated.plugins.entries['memory-core'].config.dreaming.enabled, false);
    assert.equal(generated.plugins.entries['memory-core'].enabled, false);
    assert.equal(generated.plugins.entries['memory-core'].config.fixtureSetting, 'preserved');
    assert.deepEqual(generated.plugins.slots, seed.plugins.slots, 'the memory slot is not switched');
    assert.deepEqual(configureV4(generated, options), generated, 'dreaming stays disabled on regeneration');
  }
  const missingPlugins = source();
  delete missingPlugins.plugins;
  assert.equal(configureV4(missingPlugins, options).plugins.entries['memory-core'].config.dreaming.enabled, false);
  assertConfigDriftManifest();
  assertModelRouting();
  assertWidgetControls();
  assertMemoryCredentialPreservation();
  const { createExtractor, createEmbedder } = require('../lib/keeperGraphRebuild');
  for (const mode of ['local', 'frontier']) {
    configureV4(source(), { ...options, mode });
    const calls = [];
    const runModelCall = async (admission, execute) =>
      execute({ ...admission, signal: new AbortController().signal });
    const fetchImpl = async (url, request) => {
      const body = JSON.parse(request.body);
      calls.push({ url: String(url), model: body.model, id_slot: body.id_slot });
      return { ok: true, json: async () => body.model === 'nomic-embed'
        ? { model: body.model, data: [{ index: 0, embedding: [1] }] }
        : { model: body.model, choices: [{ finish_reason: 'stop',
          message: { content: '{"nodes":[],"edges":[]}' } }] } };
    };
    await createExtractor({ baseUrl: 'http://127.0.0.1:8081', runModelCall, fetchImpl })([]);
    await createEmbedder({ baseUrl: 'http://127.0.0.1:8083', runModelCall, fetchImpl })('fixture');
    assert.deepEqual(calls, [
      { url: 'http://127.0.0.1:8081/v1/chat/completions', model: 'frost-bg', id_slot: 1 },
      { url: 'http://127.0.0.1:8083/v1/embeddings', model: 'nomic-embed', id_slot: undefined },
    ], `independently configured graph endpoints in ${mode} mode`);
  }
  const input = source();
  const config = configureV4(input, options);
  const mindEntry = config.agents.entries['frost-mind'];
  const mind = new Set(effective(mindEntry, MAIN_PROVIDER));
  assert.deepEqual(Object.keys(config.agents.entries).sort(),
    ['frost-voice', 'frost-mind', 'hearth', 'grid', 'atlas', 'keeper', 'forge', 'nexus'].sort());
  assert.equal(config.talk.agentId, 'frost-voice');
  assert.deepEqual(config.agents.entries['frost-voice'].subagents.allowAgents, []);
  assert.deepEqual(config.agents.entries['frost-voice'].tools,
    { allow: [], deny: ['*'], codeMode: { enabled: false } });
  const fallbackInput = source();
  fallbackInput.bindings = [
    { agentId: 'frost-voice', match: { channel: 'fixture' } },
    { agentId: 'main', match: { channel: 'main' } },
    { agentId: 'envoy', match: { channel: 'legacy' } },
  ];
  for (const voiceOptions of [options, { ...options, voiceEnabled: true }]) {
    const enabled = configureV4(fallbackInput, voiceOptions);
    assert.deepEqual(enabled.bindings, [
      fallbackInput.bindings[0],
      { ...fallbackInput.bindings[1], agentId: 'frost-mind' },
      { ...fallbackInput.bindings[2], agentId: 'atlas' },
    ]);
  }
  const fallbackOptions = { ...options, voiceEnabled: false };
  const fallback = configureV4(fallbackInput, fallbackOptions);
  assert.deepEqual(Object.keys(fallback.agents.entries).sort(), Object.keys(config.agents.entries).sort());
  assert.equal(fallback.talk.agentId, 'frost-voice');
  assert.deepEqual(fallback.bindings, [
    { ...fallbackInput.bindings[0], agentId: 'frost-mind' },
    { ...fallbackInput.bindings[1], agentId: 'frost-mind' },
    { ...fallbackInput.bindings[2], agentId: 'atlas' },
  ]);
  assert.deepEqual(fallback.agents.entries['frost-voice'].subagents.allowAgents, []);
  assert.deepEqual(fallback.agents.entries['frost-voice'].tools,
    { allow: [], deny: ['*'], codeMode: { enabled: false } });
  assert.equal(fallback.agents.entries['frost-voice'].model.primary, 'llama-voice/qwen3-4b-instruct-2507');
  assert.deepEqual(fallback.agents.entries['frost-mind'].tools, config.agents.entries['frost-mind'].tools);
  assert.deepEqual(configureV4(fallback, fallbackOptions), fallback);
  assert.equal(configureV4(fallback, options).talk.agentId, 'frost-voice');
  const frontierFallback = configureV4(fallbackInput, { ...fallbackOptions, mode: 'frontier' });
  assert.equal(frontierFallback.agents.entries['frost-voice'].model.primary, 'llama-voice/qwen3-4b-instruct-2507');
  assert.equal(frontierFallback.agents.entries['frost-mind'].model.primary, options.frontierModel);
  assert.equal(frontierFallback.agents.entries.forge.model.primary, options.frontierModel);
  assert.throws(() => configureV4(source(), { ...options, voiceEnabled: 'false' }), /voiceEnabled must be a boolean/);
  assert.deepEqual(mindEntry.subagents.allowAgents, ['grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper']);
  for (const id of ['grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper']) {
    assert.deepEqual(config.agents.entries[id].subagents.allowAgents, [], id);
    assert.notEqual(config.agents.entries[id].tools.profile, 'full', id);
  }
  for (const [owner, tool] of Object.entries({ grid: 'infrastructure_inspect', hearth: 'hearth_assist',
    atlas: 'communication_read', nexus: 'nexus_brief_inspect', forge: 'repository_inspect',
    keeper: 'keeper_board_snapshot' })) {
    for (const id of ['grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper', 'frost-mind']) {
      assert.equal(config.agents.entries[id].tools.allow.includes(tool), id === owner, `${id}: ${tool}`);
    }
  }
  const broad = source();
  broad.tools = { profile: 'full', toolSearch: { enabled: true } };
  broad.agents.defaults.tools = { profile: 'full' };
  const restricted = configureV4(broad, options);
  assert.equal(restricted.tools.profile, undefined);
  assert.equal(restricted.agents.defaults.tools.profile, undefined);
  assert.deepEqual(restricted.tools.toolSearch, broad.tools.toolSearch);
  assert.ok(!mind.has('frost_tasks'), 'legacy donor grants do not widen the mind allowlist');
  assert.ok(Array.isArray(mindEntry.tools.allow), 'frost-mind remains an exact restrictive allowlist');
  assert.equal(mindEntry.subagents.delegateToolsTo, undefined);
  assert.ok(!mind.has('hearth_assist'), 'only HEARTH receives the Home Assistant tool');
  const deniedInput = source();
  deniedInput.agents.entries.main.tools.byProvider[MAIN_PROVIDER].deny.push('hearth_assist');
  const deniedMind = configureV4(deniedInput, options).agents.entries['frost-mind'];
  assert.ok(deniedMind.tools.byProvider[MAIN_PROVIDER].deny.includes('hearth_assist'),
    'an explicit provider denial remains in force');
  assert.ok(!mind.has('future_new_mcp__unknown'), 'unknown future tools remain unavailable to frost-mind');
  assert.ok(config.agents.entries.hearth.tools.allow.includes('hearth_assist'),
    'HEARTH retains its delegated Home Assistant tool');
  assert.ok(!config.agents.entries.hearth.tools.allow.includes('hearth_office_read'),
    'the office exact-read route remains opt-in and absent by default');
  assert.ok(!mind.has('hearth_office_read'),
    'the frost-mind inheritance ceiling does not gain the office route by default');
  const optIn = source();
  optIn.plugins.entries['snfx-board-publisher'].config.hearthOfficeReadEntityIds = ['light.office_fixture'];
  const optInConfig = configureV4(optIn, options);
  assert.ok(optInConfig.agents.entries.hearth.tools.allow.includes('hearth_office_read'),
    'the private office allowlist opt-in adds only the exact-read HEARTH tool');
  const optInMind = effective(optInConfig.agents.entries['frost-mind'], MAIN_PROVIDER);
  assert.ok(!optInMind.includes('hearth_office_read'), 'the office route remains HEARTH-only');

  const services = config.plugins.entries['microsoft-graph'].config.policy.services;
  for (const name of ['mail', 'calendar', 'todo']) {
    assert.deepEqual(services[name].agents, {}, `${name} retired grant removed without reassignment`);
  }
  assert.deepEqual(services.onedrive.allowed_roots[0].agents, {});

  const grantSeed = source();
  grantSeed.plugins.entries['voice-call'] = { enabled: true, config: { agentId: 'main', token: 'fixture' } };
  const graph = grantSeed.plugins.entries['microsoft-graph'];
  graph.config.account = { credential: 'fixture-account' };
  graph.config.agents = { main: { credential: 'fixture-agent' } };
  const graphServices = graph.config.policy.services;
  const graphMaps = [graphServices.mail.agents, graphServices.calendar.agents, graphServices.todo.agents,
    graphServices.onedrive.allowed_roots[0].agents];
  for (const agents of graphMaps) {
    Object.assign(agents, { sentinel: { write: true }, echo: { write: true }, curator: { write: true },
      aureus: { write: true }, pulse: { write: true }, envoy: { write: true },
      'frost-mind': { read: true, write: false }, atlas: { read: false }, unknown: { read: true } });
  }
  grantSeed.plugins.entries.fixture = { config: {
    agentIds: ['grid', 'main', 'main', 'atlas'],
    nested: { allowedAgents: ['main', 'frost-mind', 'keeper'] },
    agents: { main: { read: true, write: true }, 'frost-mind': { read: true, write: false },
      hearth: { read: false } },
    untouched: ['main'],
  } };
  grantSeed.models.providers.other = { baseUrl: 'http://example.test/v1', models: [{ id: 'existing' }] };
  const grantBefore = structuredClone(grantSeed);
  const grantConfig = configureV4(grantSeed, options);
  assert.deepEqual(grantConfig.plugins.entries['voice-call'],
    { enabled: true, config: { agentId: 'frost-voice', token: 'fixture' } });
  const outputGraph = grantConfig.plugins.entries['microsoft-graph'];
  const expectedGraph = structuredClone(graph);
  for (const agents of [expectedGraph.config.policy.services.mail.agents,
    expectedGraph.config.policy.services.calendar.agents, expectedGraph.config.policy.services.todo.agents,
    expectedGraph.config.policy.services.onedrive.allowed_roots[0].agents]) {
    for (const id of ['main', 'sentinel', 'echo', 'curator', 'aureus', 'pulse', 'envoy']) delete agents[id];
  }
  assert.deepEqual(outputGraph, expectedGraph, 'only retired Graph policy grants change');
  for (const [enabled, agentId] of [[false, 'main'], [true, 'atlas']]) {
    const seed = source();
    seed.plugins.entries['voice-call'] = { enabled, config: { agentId } };
    assert.deepEqual(configureV4(seed, options).plugins.entries['voice-call'], seed.plugins.entries['voice-call']);
  }
  const grant = grantConfig.plugins.entries.fixture.config;
  assert.deepEqual(grant.agentIds, ['grid', 'frost-mind', 'atlas']);
  assert.deepEqual(grant.nested.allowedAgents, ['frost-mind', 'keeper']);
  assert.deepEqual(grant.agents, { 'frost-mind': { read: true, write: false }, hearth: { read: false } });
  assert.deepEqual(grant.untouched, ['main']);
  assert.deepEqual(grantConfig.models.providers.other, grantSeed.models.providers.other);
  assert.deepEqual(grantSeed, grantBefore, 'migration must not modify the source configuration');
  assert.deepEqual(configureV4(grantConfig, options), grantConfig);

  for (const name of ['llama', 'llama-voice', 'llama-embed']) {
    assert.equal(config.models.providers[name].apiKey, 'local-test', `${name} keeps provider auth`);
  }
  assert.equal(config.models.providers.llama.timeoutSeconds, 120, 'llama keeps its request timeout');

  const unifi = config.plugins.entries['snfx-unifi'].config;
  assert.equal(unifi.authorityMode, 'frost-primary', 'UniFi authority mode is preserved');
  const { ownsUnifi } = await import(pathToFileURL(path.join(__dirname, '..', 'integrations', 'openclaw',
    'snfx-unifi', 'controls.mjs')));
  assert.equal(ownsUnifi('frost', unifi), true);
  assert.equal(ownsUnifi('main', unifi), false);
  assert.equal(ownsUnifi('frost-mind', unifi), false);
  assert.equal(ownsUnifi('frost-voice', unifi), false);

  assert.ok(config.agents.defaults.timeoutSeconds <= 90, 'per-turn runtime is capped at 90 s');
  assert.ok(config.agents.defaults.params.maxTokens <= 1024, 'per-turn tokens are capped');

  console.log('Frost roster and restrictive tool policies verified');
})().catch(error => { console.error(error); process.exit(1); });
