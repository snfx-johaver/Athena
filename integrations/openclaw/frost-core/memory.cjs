'use strict';

function configurePrivateMemory(source) {
  if (!source.agents?.entries?.main || !source.models?.providers?.ollama?.baseUrl) {
    throw new Error('Private memory requires the native main agent and a configured local Ollama provider');
  }
  const endpoint = new URL(source.models.providers.ollama.baseUrl);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '192.168.1.5'
      || endpoint.port !== '10000' || endpoint.username || endpoint.password
      || endpoint.search || endpoint.hash || !['', '/'].includes(endpoint.pathname)) {
    throw new Error('Private memory requires the reviewed local Ollama endpoint');
  }
  const config = structuredClone(source);
  config.memory = {
    ...config.memory,
    search: {
      ...config.memory?.search,
      enabled: true,
      provider: 'ollama',
      model: 'nomic-embed-text:latest',
      fallback: 'none',
      remote: { baseUrl: endpoint.origin, apiKey: 'ollama-local' },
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
  config.skills = {
    ...config.skills,
    workshop: {
      ...config.skills?.workshop,
      autonomous: { ...config.skills?.workshop?.autonomous, mode: 'off' },
    },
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
