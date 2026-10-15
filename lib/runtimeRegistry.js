'use strict';

const {
  DIRECT_DEFAULTS,
  OPENCLAW_DEFAULTS,
  COPILOT_DEFAULTS,
} = require('./capabilityProfiles');

const RUNTIME_TYPES = Object.freeze([
  'direct-provider',
  'agent-runtime',
  'voice-runtime',
  'speech-to-text',
  'text-to-speech',
  'tool-fabric',
  'work-agent-runtime',
]);

const SUPPORT_NONE = Object.freeze({
  supportsCancellation: false,
  supportsApprovals: false,
  supportsBackgroundTasks: false,
  supportsStreaming: false,
  supportsArtifacts: false,
  supportsDelegation: false,
  supportsConversation: false,
  supportsToolEvents: false,
  supportsRepositoryContext: false,
});

const EXECUTION_VISIBILITY = Object.freeze({
  'github-copilot': Object.freeze({
    executionClass: 'direct-provider',
    dataBoundary: 'cloud',
    privacyLabel: 'GitHub Copilot cloud',
  }),
  local: Object.freeze({
    executionClass: 'direct-provider',
    dataBoundary: 'local',
    privacyLabel: 'Local',
  }),
  openai: Object.freeze({
    executionClass: 'direct-provider',
    dataBoundary: 'cloud',
    privacyLabel: 'Cloud',
  }),
  anthropic: Object.freeze({
    executionClass: 'direct-provider',
    dataBoundary: 'cloud',
    privacyLabel: 'Cloud',
  }),
  hermes: Object.freeze({
    executionClass: 'direct-provider',
    dataBoundary: 'configured',
    privacyLabel: 'Configured service',
  }),
  openclaw: Object.freeze({
    executionClass: 'agent-runtime',
    dataBoundary: 'runtime',
    privacyLabel: 'Agent runtime',
  }),
  copilot: Object.freeze({
    executionClass: 'work-agent-runtime',
    dataBoundary: 'cloud',
    privacyLabel: 'Cloud work agent',
  }),
});

function executionVisibility(runtimeId, routingReason = '') {
  const id = String(runtimeId || '').trim().toLowerCase();
  const visibility = EXECUTION_VISIBILITY[id] || {
    executionClass: 'unknown',
    dataBoundary: 'unknown',
    privacyLabel: 'Boundary unknown',
  };
  return {
    runtimeId: id || 'unknown',
    executionClass: visibility.executionClass,
    dataBoundary: visibility.dataBoundary,
    privacyLabel: visibility.privacyLabel,
    routingReason: String(routingReason || '').trim().toLowerCase() || 'unspecified',
  };
}

function flag(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (/^(true|1|yes|on)$/i.test(value)) return true;
    if (/^(false|0|no|off)$/i.test(value)) return false;
  }
  return fallback;
}

function has(value) {
  return Boolean(String(value || '').trim());
}

function baseRuntime(id, displayName, runtimeType, extra = {}) {
  if (!RUNTIME_TYPES.includes(runtimeType)) throw new Error(`Invalid runtime type: ${runtimeType}`);
  return {
    id,
    displayName,
    runtimeType,
    enabled: false,
    configured: false,
    availability: 'unknown',
    health: 'unknown',
    streaming: false,
    toolOwnership: 'none',
    voice: false,
    agentic: false,
    backgroundTasks: false,
    cancellation: false,
    approvals: false,
    artifacts: false,
    canStartTasks: false,
    configurationSource: 'default',
    capabilityProfiles: [],
    executionClass: 'unknown',
    dataBoundary: 'unknown',
    privacyLabel: 'Boundary unknown',
    ...SUPPORT_NONE,
    ...extra,
  };
}

function settingSource(integrations, keys, env, envKeys) {
  if (keys.some((key) => Object.prototype.hasOwnProperty.call(integrations, key))) return 'admin';
  if (envKeys.some((key) => has(env[key]))) return 'environment';
  return 'default';
}

function createRuntimeRegistry(integrations = {}, env = process.env) {
  const localUrl = integrations.localaiUrl || env.LOCALAI_BASE_URL || 'http://localhost:8080';
  const openaiKey = integrations.openaiApiKey || env.OPENAI_API_KEY || '';
  const anthropicKey = integrations.anthropicApiKey || env.ANTHROPIC_API_KEY || '';
  const hermesUrl = integrations.hermesUrl || env.HERMES_BASE_URL || '';
  const openclawUrl = integrations.openclawUrl || env.OPENCLAW_GATEWAY_URL || '';
  const copilotUrl = integrations.copilotUrl || integrations.scoutUrl
    || env.COPILOT_AGENT_URL || env.SCOUT_URL || '';
  const copilotToken = integrations.copilotToken || integrations.scoutToken
    || env.COPILOT_AGENT_TOKEN || env.SCOUT_TOKEN || '';
  const mcpConfigured = Array.isArray(integrations.mcpServers)
    && integrations.mcpServers.some((server) => server && server.enabled === true && has(server.url));
  const hermesEnabled = flag(integrations.hermesEnabled, env.HERMES_ENABLED !== 'false');
  const openclawEnabled = flag(
    integrations.openclawEnabled,
    env.OPENCLAW_GATEWAY_ENABLED !== 'false',
  );
  const openclawApprovalEvents = /^(1|true|yes|on)$/i.test(
    String(env.OPENCLAW_AGENT_APPROVAL_EVENTS || ''),
  );
  const openclawBrowserTalk = /^(1|true|yes|on)$/i.test(
    String(env.OPENCLAW_BROWSER_TALK_ENABLED || ''),
  );
  const copilotEnabled = flag(
    integrations.copilotEnabled,
    flag(
      integrations.scoutEnabled,
      env.COPILOT_AGENT_ENABLED !== 'false' && env.SCOUT_ENABLED !== 'false',
    ),
  );

  const runtimes = [
    baseRuntime('local', 'Local / Ollama', 'direct-provider', {
      ...EXECUTION_VISIBILITY.local,
      enabled: true,
      configured: has(localUrl),
      availability: has(localUrl) ? 'unknown' : 'disabled',
      streaming: true,
      toolOwnership: 'frost',
      voice: true,
      supportsStreaming: true,
      supportsConversation: true,
      capabilityProfiles: DIRECT_DEFAULTS,
      configurationSource: settingSource(integrations, ['localaiUrl'], env, ['LOCALAI_BASE_URL']),
    }),
    baseRuntime('openai', 'OpenAI', 'direct-provider', {
      ...EXECUTION_VISIBILITY.openai,
      enabled: has(openaiKey),
      configured: has(openaiKey),
      availability: has(openaiKey) ? 'unknown' : 'disabled',
      streaming: true,
      toolOwnership: 'frost',
      voice: true,
      supportsStreaming: true,
      supportsConversation: true,
      capabilityProfiles: DIRECT_DEFAULTS,
      configurationSource: settingSource(integrations, ['openaiApiKey'], env, ['OPENAI_API_KEY']),
    }),
    baseRuntime('anthropic', 'Anthropic', 'direct-provider', {
      ...EXECUTION_VISIBILITY.anthropic,
      enabled: has(anthropicKey),
      configured: has(anthropicKey),
      availability: has(anthropicKey) ? 'unknown' : 'disabled',
      streaming: true,
      toolOwnership: 'frost',
      supportsStreaming: true,
      supportsConversation: true,
      capabilityProfiles: DIRECT_DEFAULTS,
      configurationSource: settingSource(integrations, ['anthropicApiKey'], env, ['ANTHROPIC_API_KEY']),
    }),
    baseRuntime('hermes', 'Hermes', 'direct-provider', {
      ...EXECUTION_VISIBILITY.hermes,
      enabled: hermesEnabled,
      configured: has(hermesUrl),
      availability: hermesEnabled && has(hermesUrl) ? 'unknown' : 'disabled',
      streaming: true,
      toolOwnership: 'frost',
      supportsStreaming: true,
      supportsConversation: true,
      capabilityProfiles: DIRECT_DEFAULTS,
      configurationSource: settingSource(integrations, ['hermesUrl', 'hermesEnabled'], env, ['HERMES_BASE_URL']),
    }),
    baseRuntime('github-copilot', 'GitHub Copilot subscription', 'direct-provider', {
      ...EXECUTION_VISIBILITY['github-copilot'],
      enabled: has(env.COPILOT_CHAT_URL) && has(env.COPILOT_CHAT_API_TOKEN),
      configured: has(env.COPILOT_CHAT_URL) && has(env.COPILOT_CHAT_API_TOKEN),
      availability: has(env.COPILOT_CHAT_URL) && has(env.COPILOT_CHAT_API_TOKEN) ? 'unknown' : 'disabled',
      streaming: true,
      toolOwnership: 'none',
      voice: true,
      supportsStreaming: true,
      supportsConversation: true,
      configurationSource: settingSource(integrations, [], env, ['COPILOT_CHAT_URL', 'COPILOT_CHAT_API_TOKEN']),
    }),
    baseRuntime('openclaw', 'OpenClaw', 'agent-runtime', {
      ...EXECUTION_VISIBILITY.openclaw,
      enabled: openclawEnabled,
      configured: has(openclawUrl),
      availability: openclawEnabled && has(openclawUrl) ? 'unknown' : 'disabled',
      streaming: false,
      toolOwnership: 'runtime',
      voice: true,
      agentic: true,
      backgroundTasks: true,
      cancellation: true,
      approvals: openclawApprovalEvents,
      artifacts: true,
      supportsCancellation: true,
      supportsApprovals: openclawApprovalEvents,
      supportsBackgroundTasks: true,
      supportsArtifacts: true,
      canStartTasks: openclawEnabled && has(openclawUrl),
      capabilityProfiles: OPENCLAW_DEFAULTS,
      configurationSource: settingSource(integrations, ['openclawUrl', 'openclawEnabled'], env, ['OPENCLAW_GATEWAY_URL']),
    }),
    baseRuntime('openclaw-talk', 'OpenClaw Talk', 'voice-runtime', {
      enabled: openclawEnabled,
      configured: has(openclawUrl),
      availability: openclawEnabled && has(openclawUrl) ? 'unknown' : 'disabled',
      streaming: openclawBrowserTalk,
      toolOwnership: 'runtime',
      voice: true,
      agentic: true,
      supportsStreaming: openclawBrowserTalk,
      supportsConversation: openclawBrowserTalk,
      capabilityProfiles: OPENCLAW_DEFAULTS,
      operationalNote: openclawBrowserTalk
        ? 'Browser audio uses the authenticated SNFX OpenClaw WebSocket relay with local Whisper and XTTS.'
        : 'Native local XTTS Talk is configured; the browser relay is disabled by deployment configuration.',
      configurationSource: settingSource(integrations, ['openclawUrl', 'openclawEnabled'], env, ['OPENCLAW_GATEWAY_URL']),
    }),
    baseRuntime('copilot', 'Copilot', 'work-agent-runtime', {
      ...EXECUTION_VISIBILITY.copilot,
      enabled: copilotEnabled,
      configured: has(copilotUrl) && has(copilotToken),
      availability: copilotEnabled && has(copilotUrl) && has(copilotToken)
        ? 'standby'
        : 'disabled',
      toolOwnership: 'runtime',
      agentic: true,
      supportsRepositoryContext: true,
      canStartTasks: false,
      capabilityProfiles: COPILOT_DEFAULTS,
      configurationSource: settingSource(
        integrations,
        ['copilotUrl', 'copilotToken', 'scoutUrl', 'scoutToken'],
        env,
        ['COPILOT_AGENT_URL', 'COPILOT_AGENT_TOKEN', 'SCOUT_URL', 'SCOUT_TOKEN'],
      ),
      compatibilityAliases: ['scout'],
      operationalNote: 'No verified Copilot task transport is configured in this repository.',
    }),
    baseRuntime('mcp-hub', 'MCP Hub', 'tool-fabric', {
      enabled: mcpConfigured,
      configured: mcpConfigured,
      availability: mcpConfigured ? 'unknown' : 'disabled',
      toolOwnership: 'fabric',
      capabilityProfiles: Object.keys(require('./capabilityProfiles').PROFILES),
      configurationSource: settingSource(integrations, ['mcpServers'], env, ['MCP_HUB_URL']),
    }),
    baseRuntime('whisper', 'Whisper', 'speech-to-text', {
      enabled: true,
      configured: has(integrations.sttUrl || env.STT_BASE_URL || localUrl),
      availability: 'unknown',
      streaming: integrations.sttStreaming === true,
      voice: true,
      supportsStreaming: integrations.sttStreaming === true,
      configurationSource: settingSource(integrations, ['sttUrl'], env, ['STT_BASE_URL']),
    }),
    baseRuntime('xttsv2', 'XTTSv2', 'text-to-speech', {
      enabled: flag(env.FROST_ENABLED, true),
      configured: has(integrations.coquiTtsUrl || env.COQUI_TTS_URL || localUrl),
      availability: 'unknown',
      streaming: true,
      voice: true,
      supportsCancellation: true,
      supportsStreaming: true,
      configurationSource: settingSource(integrations, ['coquiTtsUrl'], env, ['COQUI_TTS_URL']),
    }),
    baseRuntime('kokoro', 'Kokoro', 'text-to-speech', {
      enabled: has(integrations.kokoroTtsUrl || env.KOKORO_TTS_URL),
      configured: has(integrations.kokoroTtsUrl || env.KOKORO_TTS_URL),
      availability: has(integrations.kokoroTtsUrl || env.KOKORO_TTS_URL) ? 'standby' : 'disabled',
      voice: true,
      configurationSource: settingSource(integrations, ['kokoroTtsUrl'], env, ['KOKORO_TTS_URL']),
    }),
  ];

  return new Map(runtimes.map((runtime) => [runtime.id, runtime]));
}

function publicRuntime(runtime) {
  return {
    id: runtime.id,
    displayName: runtime.displayName,
    runtimeType: runtime.runtimeType,
    enabled: runtime.enabled,
    configured: runtime.configured,
    availability: runtime.availability,
    health: runtime.health,
    streaming: runtime.streaming,
    toolOwnership: runtime.toolOwnership,
    voice: runtime.voice,
    agentic: runtime.agentic,
    backgroundTasks: runtime.backgroundTasks,
    cancellation: runtime.cancellation,
    approvals: runtime.approvals,
    artifacts: runtime.artifacts,
    canStartTasks: runtime.canStartTasks,
    capabilityProfiles: [...runtime.capabilityProfiles],
    supportsCancellation: runtime.supportsCancellation,
    supportsApprovals: runtime.supportsApprovals,
    supportsBackgroundTasks: runtime.supportsBackgroundTasks,
    supportsStreaming: runtime.supportsStreaming,
    supportsArtifacts: runtime.supportsArtifacts,
    supportsDelegation: runtime.supportsDelegation,
    supportsConversation: runtime.supportsConversation,
    supportsToolEvents: runtime.supportsToolEvents,
    supportsRepositoryContext: runtime.supportsRepositoryContext,
    executionClass: runtime.executionClass,
    dataBoundary: runtime.dataBoundary,
    privacyLabel: runtime.privacyLabel,
    compatibilityAliases: runtime.compatibilityAliases || [],
    operationalNote: runtime.operationalNote || null,
  };
}

function publicRegistry(registry) {
  return [...registry.values()].map(publicRuntime);
}

module.exports = {
  RUNTIME_TYPES,
  createRuntimeRegistry,
  executionVisibility,
  publicRegistry,
  publicRuntime,
};
