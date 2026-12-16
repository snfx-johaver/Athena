'use strict';

const { localEndpoint } = require('../local-endpoint.cjs');

function configurePrivateMemory(source, { embeddingModel = source.memory?.search?.model } = {}) {
  if (!source.agents?.entries?.main || !source.models?.providers?.llama?.baseUrl) {
    throw new Error('Private memory requires the native main agent and a configured local Llama provider');
  }
  if (typeof embeddingModel !== 'string' || !embeddingModel.trim()) {
    throw new Error('Private memory requires an explicit served embedding model');
  }
  const endpoint = localEndpoint(source.models.providers.llama.baseUrl,
    { label: 'Private memory', pathname: '/v1', allowRoot: true });
  const config = structuredClone(source);
  config.memory = {
    ...config.memory,
    search: {
      ...config.memory?.search,
      enabled: true,
      provider: 'openai',
      model: embeddingModel,
      fallback: 'none',
      remote: { baseUrl: endpoint, ...(source.models.providers.llama.apiKey
        ? { apiKey: source.models.providers.llama.apiKey } : {}) },
      rememberAcrossConversations: false,
      sources: ['memory'],
      experimental: { sessionMemory: false },
      extraPaths: [],
      query: { maxResults: 5, minScore: 0.35 },
    },
  };
  for (const [id, agent] of Object.entries(config.agents.entries)) {
    agent.memory = {
      ...agent.memory,
      search: {
        enabled: id === 'main',
        rememberAcrossConversations: id === 'main',
        sources: id === 'main' ? ['memory', 'sessions'] : ['memory'],
        experimental: { sessionMemory: id === 'main' },
      },
    };
    if (agent.compaction?.memoryFlush) agent.compaction.memoryFlush.enabled = false;
  }
  config.agents.defaults.compaction = {
    ...config.agents.defaults.compaction,
    memoryFlush: { ...config.agents.defaults.compaction?.memoryFlush, enabled: false },
  };
  config.plugins.slots = { ...config.plugins.slots, memory: 'memory-core' };
  config.plugins.entries['memory-core'] = {
    ...config.plugins.entries['memory-core'],
    enabled: true,
    config: {
      ...config.plugins.entries['memory-core']?.config,
      dreaming: { enabled: false },
    },
  };
  config.plugins.entries['active-memory'] = {
    enabled: true,
    config: {
      enabled: true, mode: 'escalate', agents: ['main'],
      allowedChatTypes: ['direct', 'explicit'], queryMode: 'recent',
      promptStyle: 'balanced', timeoutMs: 60000, maxSummaryChars: 600,
      persistTranscripts: false, logging: true,
    },
  };
  if (config.plugins.allow) {
    config.plugins.allow = [...new Set([...config.plugins.allow, 'memory-core', 'active-memory'])];
  }
  config.tools.alsoAllow = [...new Set([...config.tools.alsoAllow,
    'memory-core', 'skill_workshop'])];
  return config;
}

module.exports = { configurePrivateMemory };
