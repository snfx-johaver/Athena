'use strict';

const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const { configureV4 } = require('../integrations/openclaw/frost-core/v4.cjs');

const MAIN_PROVIDER = 'llama/qwen3.8-27b';
const options = { mindUrl: 'http://127.0.0.1:8081/v1', voiceUrl: 'http://127.0.0.1:8082/v1',
  embeddingUrl: 'http://127.0.0.1:8083/v1', frontierModel: 'github-copilot/gpt-5.3-codex' };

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
  input.agents.defaults.subagents.allowAgents = ['*'];
  input.agents.defaults.subagents.maxConcurrent = 8;
  input.agents.entries.main.memory = { search: { enabled: true } };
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
  ], `migration changed keys outside the expected manifest: ${changes.join(', ')}`);
  assert.deepEqual(output.plugins.entries['active-memory'].config.agents, ['frost-mind']);
  assert.equal(output.agents.entries.main.memory.search.enabled, true);
  assert.equal(output.agents.entries['frost-mind'].memory.search.enabled, true);
  assert.deepEqual(output.agents.defaults.subagents.allowAgents, []);
  assert.equal(output.agents.defaults.subagents.maxConcurrent, 1);
  assert.deepEqual(output.agents.entries.forge.utilityModel, {
    primary: MAIN_PROVIDER, fallbacks: [],
  });
  assert.equal(output.agents.entries.forge.model.primary, options.frontierModel);
  assert.equal(output.agents.entries.forge.tools.profile, 'full');
  assert.equal(output.models.providers.llama.models[0].contextWindow, 32768);
  assert.equal(output.models.providers.llama.models[0].maxTokens, 1024);
  const disabledMemory = structuredClone(input);
  disabledMemory.agents.entries.main.memory.search.enabled = false;
  assert.equal(configureV4(disabledMemory, options).agents.entries.main.memory.search.enabled, false);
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

(async () => {
  assertConfigDriftManifest();
  const input = source();
  const config = configureV4(input, options);
  const main = effective(input.agents.entries.main, MAIN_PROVIDER);
  const mind = new Set(effective(config.agents.entries['frost-mind'], MAIN_PROVIDER));
  const missing = main.filter(name => !mind.has(name));
  assert.deepEqual(missing, [], `frost-mind lacks main's live-turn tools: ${missing.join(', ')}`);

  const services = config.plugins.entries['microsoft-graph'].config.policy.services;
  for (const name of ['mail', 'calendar', 'todo']) {
    assert.deepEqual(services[name].agents['frost-mind'], services[name].agents.main, `${name} grant mirrored`);
  }
  assert.deepEqual(services.onedrive.allowed_roots[0].agents['frost-mind'],
    services.onedrive.allowed_roots[0].agents.main);
  assert.ok(services.calendar.agents.main, 'legacy main grant is retained for cron');

  for (const name of ['llama', 'llama-voice', 'llama-embed']) {
    assert.equal(config.models.providers[name].apiKey, 'local-test', `${name} keeps provider auth`);
  }
  assert.equal(config.models.providers.llama.timeoutSeconds, 120, 'llama keeps its request timeout');

  const unifi = config.plugins.entries['snfx-unifi'].config;
  assert.equal(unifi.authorityMode, 'frost-primary', 'UniFi authority mode is preserved');
  const { ownsUnifi } = await import(pathToFileURL(path.join(__dirname, '..', 'integrations', 'openclaw',
    'snfx-unifi', 'controls.mjs')));
  assert.equal(ownsUnifi('frost-mind', unifi), true);
  assert.equal(ownsUnifi('main', unifi), true);
  assert.equal(ownsUnifi('frost-voice', unifi), false);

  assert.ok(config.agents.defaults.timeoutSeconds <= 90, 'per-turn runtime is capped at 90 s');
  assert.ok(config.agents.defaults.params.maxTokens <= 1024, 'per-turn tokens are capped');

  console.log('Frost v4 authority parity: frost-mind retains every main tool, grant and authority binding');
})().catch(error => { console.error(error); process.exit(1); });
