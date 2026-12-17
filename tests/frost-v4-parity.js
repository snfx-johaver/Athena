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
  if (tools.allow === undefined) return [];
  const allowed = new Set([...(tools.allow || []), ...(tools.alsoAllow || []), ...(scoped.alsoAllow || [])]);
  const denied = new Set([...(tools.deny || []), ...(scoped.deny || [])]);
  return [...allowed].filter(name => !denied.has(name));
}

(async () => {
  const input = source();
  const config = configureV4(input, options);
  const main = effective(input.agents.entries.main, MAIN_PROVIDER);
  const mindEntry = config.agents.entries['frost-mind'];
  const mindDenied = new Set([
    ...(mindEntry.tools.deny || []),
    ...(mindEntry.tools.byProvider?.[MAIN_PROVIDER]?.deny || []),
  ]);
  const missing = main.filter(name => mindDenied.has(name));
  assert.deepEqual(missing, [], `frost-mind denies a main live-turn tool: ${missing.join(', ')}`);
  assert.equal(mindEntry.tools.allow, undefined,
    'delegateToolsTo requires a deny-only requester policy, not a restrictive allowlist');
  assert.deepEqual(mindEntry.subagents.delegateToolsTo,
    ['grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper']);
  assert.ok(mindDenied.has('hearth_assist'), 'frost-mind cannot call HEARTH directly');
  assert.ok(config.agents.entries.hearth.tools.allow.includes('hearth_assist'),
    'HEARTH retains its delegated Home Assistant tool');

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
