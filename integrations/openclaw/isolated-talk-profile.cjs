'use strict';

const path = require('node:path');
const { localEndpoint } = require('./local-endpoint.cjs');

function createIsolatedTalkProfile({ workspace, fixturePlugin, modelBaseUrl, port = 18790 }) {
  if (typeof workspace !== 'string' || !path.posix.isAbsolute(workspace) ||
      workspace.split('/').includes('..') || !workspace.startsWith('/tmp/snfx-talk-')) {
    throw new Error('Talk test workspace must be contained in /tmp/snfx-talk-*');
  }
  if (fixturePlugin !== undefined && (typeof fixturePlugin !== 'string' ||
      !fixturePlugin.startsWith('/tmp/snfx-talk-') || fixturePlugin.split('/').includes('..'))) {
    throw new Error('Fixture plugin must be contained in /tmp/snfx-talk-*');
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 18789) {
    throw new Error('A non-production test gateway port is required');
  }
  const endpoint = localEndpoint(modelBaseUrl, { label: 'Talk test model', pathname: '/v1' });
  return {
    gateway: {
      mode: 'local',
      bind: 'loopback',
      port,
      auth: { mode: 'token', token: 'synthetic-isolated-gateway-test' },
    },
    cron: { enabled: false, triggers: { enabled: false } },
    models: {
      providers: {
        vllm: {
          baseUrl: endpoint,
          apiKey: 'synthetic-local-test',
          api: 'openai-completions',
          timeoutSeconds: 90,
          models: [{
            id: 'local-fixture',
            name: 'Isolated Frost Talk evaluation',
            reasoning: true,
            input: ['text'],
            contextWindow: 8192,
            maxTokens: 1024,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          }],
        },
      },
    },
    agents: {
      defaults: {
        workspace,
        skipBootstrap: true,
        skills: [],
        heartbeat: { every: '0m' },
        model: { primary: 'vllm/local-fixture' },
        models: {
          'vllm/local-fixture': { params: { chat_template_kwargs: { enable_thinking: false } } },
        },
        thinkingDefault: 'off',
        timeoutSeconds: 90,
        compaction: {
          enabled: true,
          mode: 'safeguard',
          thinkingLevel: 'off',
          keepRecentTokens: 512,
          recentTurnsPreserve: 1,
          identifierPolicy: 'strict',
          qualityGuard: { enabled: true, maxRetries: 1 },
          midTurnPrecheck: { enabled: true },
          maxActiveTranscriptBytes: 6000,
          // This isolated profile has neither durable memory nor embeddings.
          memoryFlush: { enabled: false },
          postIndexSync: 'off',
        },
      },
    },
    tools: fixturePlugin ? { allow: ['synthetic_lookup'] } : { deny: ['*'] },
    plugins: {
      allow: fixturePlugin ? ['vllm', 'snfx-talk-fixture'] : ['vllm'],
      slots: { memory: 'none' },
      ...(fixturePlugin ? { load: { paths: [fixturePlugin] } } : {}),
    },
  };
}

module.exports = { createIsolatedTalkProfile };
