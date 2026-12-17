'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { localEndpoint } = require('../../../integrations/openclaw/local-endpoint.cjs');

function createConfig({ workspace, plugin, mindUrl, voiceUrl, apiKey, port, scope, modelRequest, promptModification }) {
  if (!path.isAbsolute(workspace) || !path.isAbsolute(plugin)) throw new Error('Absolute fixture paths are required');
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 18789) {
    throw new Error('A non-production gateway port is required');
  }
  if (!['default', 'plugin'].includes(scope)
      || typeof modelRequest !== 'boolean' || typeof promptModification !== 'boolean') {
    throw new Error('Invalid hook policy');
  }
  const provider = (url, id, contextWindow) => ({
    baseUrl: localEndpoint(url, { label: 'Model', pathname: '/v1' }),
    apiKey: apiKey || 'isolated-local-test',
    api: 'openai-completions',
    models: [{ id, name: id, reasoning: false, input: ['text'], contextWindow,
      maxTokens: 256, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
  return {
    gateway: { mode: 'local', bind: 'loopback', port,
      auth: { mode: 'token', token: crypto.randomBytes(32).toString('hex') } },
    cron: { enabled: false, triggers: { enabled: false } },
    models: { providers: {
      llama: provider(mindUrl, 'qwen3.8-27b', 32768),
      'llama-voice': provider(voiceUrl, 'qwen3-4b-instruct-2507', 4096),
    } },
    agents: {
      defaults: { workspace, skipBootstrap: true, skills: [], heartbeat: { every: '0m' },
        model: { primary: 'llama/qwen3.8-27b', fallbacks: [] }, thinkingDefault: 'off',
        timeoutSeconds: 90 },
      entries: { 'frost-mind': { model: { primary: 'llama/qwen3.8-27b', fallbacks: [] },
        thinkingDefault: 'off' } },
    },
    tools: { deny: ['*'] },
    plugins: {
      load: { paths: [plugin] }, allow: ['greeting-hook-repro'], slots: { memory: 'none' },
      entries: { 'greeting-hook-repro': { enabled: true,
        ...(scope === 'plugin' ? { hooks: {
          allowConversationAccess: true, allowModelRequest: modelRequest, allowPromptModification: promptModification,
        } } : {}) } },
    },
  };
}

module.exports = { createConfig };
