'use strict';

const { DIRECT_TOOL_SELECTABLE, PROFILES, WHATSAPP_MESSAGE_READ_TOOLS } = require('./capabilityProfiles');

function readOnlyNamespacesForProfiles(profiles = []) {
  return [...new Set(profiles.filter(profile => PROFILES[profile]?.readOnly === true)
    .flatMap(profile => PROFILES[profile].tools))];
}

function routedReadToolRequirement(body) {
  if (!body || body.requireCapabilityEvidence !== true) return null;
  const profiles = Array.isArray(body.capabilityProfiles) ? body.capabilityProfiles : [];
  const valid = body.mcp === true && profiles.length > 0 && profiles.every(profile =>
    DIRECT_TOOL_SELECTABLE.includes(profile)
      && (PROFILES[profile].readOnly === true || profile === 'web-research'));
  const privateProfiles = valid ? profiles.filter(profile => PROFILES[profile].readOnly === true) : [];
  return {
    mode: 'required',
    capability: 'routed-read',
    profiles: valid ? profiles.slice() : [],
    label: 'private integration',
    namespaces: [...new Set(privateProfiles.flatMap(profile => PROFILES[profile].tools))],
    evidence: 'successful_tool_result',
  };
}

// These are concrete reads in the existing direct catalogue, not new grants.
// New descriptor-annotated reads also qualify. Meta-tool discovery never does.
const DIRECT_READ_TOOLS = new Set([
  'ollama__list_models', 'ollama__show_model',
  'postgres__list_schemas', 'postgres__list_objects', 'postgres__get_object_details',
  'postgres__analyze_db_health', 'postgres__get_top_queries',
  'media__search_movies', 'media__get_quality_profiles', 'media__search_series',
  'media__get_download_status', 'media__get_library', 'media__get_recently_added',
  'media__search_library', 'media__get_active_sessions', 'media__get_subtitle_status',
  'network__unifi_get_incident_evidence', 'network__unifi_get_client_details',
  'protect__protect_get_incident_evidence', 'protect__protect_get_camera',
]);

function isConcreteReadTool(tool) {
  return typeof tool?.name === 'string'
    && tool.annotations?.destructiveHint !== true
    && tool.annotations?.readOnlyHint !== false
    && (DIRECT_READ_TOOLS.has(tool.name) || WHATSAPP_MESSAGE_READ_TOOLS.has(tool.name)
      || tool.annotations?.readOnlyHint === true);
}

function unsuccessfulReadPayload(value, depth = 0) {
  if (!value || typeof value !== 'object') return false;
  if (depth > 32) return true;
  if (value.success === false || value.ok === false || value.error
      || value.requires_confirmation === true) return true;
  return Object.values(value).some(child => unsuccessfulReadPayload(child, depth + 1));
}

function hasReadPayload(value) {
  return value !== undefined && value !== null
    && (typeof value !== 'string' || value.trim().length > 0)
    && !unsuccessfulReadPayload(value);
}

function wrapperReadPayload(value, operation) {
  if (value?.success !== true || unsuccessfulReadPayload(value)) return false;
  // UniFiToolResponse explicitly names data as its successful result payload.
  if (hasReadPayload(value.data)) return true;
  // Older Network responses use these domain fields (see projectHealth in
  // readonly-health-facade.mjs), while the generic data field defaults to null.
  if (operation === 'unifi_get_network_health') {
    return Array.isArray(value.health_summary) && value.health_summary.length > 0
      && value.health_summary.every(item => item
        && ['wan', 'lan', 'wlan', 'vpn', 'www'].includes(item.subsystem)
        && ['ok', 'warning', 'error', 'unknown'].includes(item.status));
  }
  if (operation === 'unifi_get_system_info') {
    return typeof value.system_info?.uptime === 'number'
      && Number.isFinite(value.system_info.uptime) && value.system_info.uptime >= 0;
  }
  return false;
}

function createRoutedReadEvidence(tools = []) {
  const descriptors = new Map(tools.map(tool => [tool.name, tool]));
  const discovered = new Map();
  const metadata = /(?:^|_)(?:tool_index|load_tools|get_tool_info|support_bundle|documentation|schema|docs?)(?:_|$)/;
  const parse = response => {
    try { return JSON.parse(response.text); } catch { return null; }
  };
  const successful = response => {
    if (!response || response.ok !== true || response.isError === true
        || !String(response.text || '').trim() || response.text === '(tool returned no content)') return false;
    if (String(response.text).trim() === 'null') return false;
    const value = parse(response);
    return (typeof value !== 'string' || value.trim().length > 0)
      && !(value?.success === false || value?.ok === false || value?.error
        || value?.requires_confirmation === true);
  };
  const allows = (name, args) => {
    const descriptor = descriptors.get(name);
    if (!descriptor || descriptor.annotations?.destructiveHint === true
        || descriptor.annotations?.readOnlyHint === false) return false;
    const namespace = name.split('__')[0];
    const operation = name.split('__').slice(1).join('__');
    const wrapper = namespace === 'network' ? 'unifi' : namespace === 'protect' ? 'protect' : null;
    if (wrapper && operation === `${wrapper}_tool_index`) return true;
    if (wrapper && operation === `${wrapper}_execute`) {
      return discovered.has(`${namespace}__${args?.tool}`);
    }
    return isConcreteReadTool(descriptor);
  };
  return {
    allows,
    observe(name, args, response) {
      if (!allows(name, args) || !successful(response)) return false;
      const namespace = name.split('__')[0];
      const operation = name.split('__').slice(1).join('__');
      const value = parse(response);
      if (/^(?:unifi|protect)_tool_index$/.test(operation)) {
        for (const tool of value && Array.isArray(value.tools) ? value.tools : []) {
          if (typeof tool.name === 'string' && tool.annotations?.readOnlyHint === true
              && tool.annotations.destructiveHint !== true && !metadata.test(tool.name)) {
            discovered.set(`${namespace}__${tool.name}`, tool);
          }
        }
        return false;
      }
      if (metadata.test(operation)) return false;
      if (/^(?:unifi|protect)_execute$/.test(operation)) {
        // Same read-only descriptor boundary as readonly-health-facade.mjs.
        return discovered.has(`${namespace}__${args?.tool}`) && wrapperReadPayload(value, args?.tool);
      }
      if (value && Object.hasOwn(value, 'data') && !hasReadPayload(value.data)
          && !wrapperReadPayload(value, operation)) return false;
      if (unsuccessfulReadPayload(value)) return false;
      return isConcreteReadTool(descriptors.get(name));
    },
  };
}

const CONNECTOR_TARGETS = Object.freeze([
  { id: 'whatsapp', label: 'WhatsApp', pattern: /\bwhats\s*app\b|\bwhatsapp\b/i },
  { id: 'signal', label: 'Signal', pattern: /\bsignal\b/i },
]);

const LIVE_STATUS_PATTERN =
  /\b(?:accessible|available|connected|connection|configured|down|enabled|health|healthy|online|operational|ready|readiness|reachable|running|status|up|working)\b/i;
const CURRENT_TIME_PATTERN = /\b(?:at the moment|currently|now|right now)\b/i;
const INSTRUCTIONAL_PATTERN = /\b(?:how|where|when|why)\s+(?:can|could|do|does|should|would)\b/i;

function connectorTelemetryToolRequirement(text) {
  const value = String(text || '');
  const target = CONNECTOR_TARGETS.find(candidate => candidate.pattern.test(value));
  if (!target || INSTRUCTIONAL_PATTERN.test(value)) {
    return { mode: 'optional', namespaces: [], evidence: null };
  }
  const readIntent = value.replace(
    /\b(?:do not|don't)\s+(?:send|change|modify|delete)(?:\s+or\s+(?:send|change|modify|delete))*\s+anything\b/gi,
    '',
  );
  if (target.id === 'whatsapp' && /\b(?:messages?|chats?|conversations?)\b/i.test(value)
      && /\b(?:check|read|summari[sz]e|summary|show|list|latest|last|unread)\b/i.test(value)
      && !/\b(?:send|delete|remove|forward|publish|post|mark|archive|mute|block|disconnect|authenticate)\b/i.test(readIntent)
      && !/\b(?:do not|don't|never)\b|["`]|^\s*(?:explain|describe)\b/i.test(readIntent)
      && !/\b(?:ask|delegate|tell)\s+(?:[a-z]+\s+)?to\b/i.test(value)) {
    return {
      mode: 'required',
      capability: 'message-read',
      connector: target.id,
      label: target.label,
      namespaces: [target.id],
      toolNames: ['whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__search_messages'],
      evidenceToolNames: /\bmessages?\b/i.test(value)
        ? ['whatsapp__list_messages', 'whatsapp__search_messages']
        : ['whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__search_messages'],
      evidence: 'successful_tool_result',
    };
  }
  const hasLiveStatus = LIVE_STATUS_PATTERN.test(value);
  const asksForCheck = /\b(?:check|confirm|verify)\b/i.test(value);
  const asksCurrentState = /\b(?:is|are)\b/i.test(value) && hasLiveStatus;
  const asksForStatus = /\bwhat(?:'s| is)\b/i.test(value) && hasLiveStatus;
  const asksWhetherUsableNow = /\bcan\s+(?:i|we)\s+use\b/i.test(value)
    && CURRENT_TIME_PATTERN.test(value);
  if ((!asksForCheck || /\b(?:messages?|chats?|conversations?)\b/i.test(value))
      && !asksCurrentState && !asksForStatus && !asksWhetherUsableNow) {
    return { mode: 'optional', namespaces: [], evidence: null };
  }
  return {
    mode: 'required',
    capability: 'connector-telemetry',
    connector: target.id,
    label: target.label,
    namespaces: [target.id],
    evidence: 'successful_tool_result',
  };
}

function catalogueSatisfiesRequirement(catalogue, requirement) {
  if (!requirement || requirement.mode !== 'required') return true;
  const namespaces = new Set(requirement.namespaces || []);
  const evidenceTools = requirement.evidenceToolNames || requirement.toolNames;
  return (catalogue && catalogue.tools || []).some(tool =>
    namespaces.has(String(tool && tool.name || '').split('__')[0].toLowerCase())
      && (!evidenceTools || evidenceTools.includes(tool.name)));
}

function connectorRequirementProfiles(requirement) {
  if (requirement.capability === 'routed-read') return requirement.profiles;
  return requirement.capability === 'message-read' ? ['whatsapp-message-read'] : ['communications-read'];
}

function publicUnavailableReason(catalogue) {
  if (!catalogue || catalogue.reason === 'cancelled') return 'cancelled';
  const reasons = [
    catalogue.reason,
    ...(Array.isArray(catalogue.errors) ? catalogue.errors.map(error => error && error.reason) : []),
  ].filter(Boolean);
  if (reasons.includes('timeout')) return 'timeout';
  if (!catalogue.reason
      && (!catalogue.tools || catalogue.tools.length === 0)
      && (!catalogue.errors || catalogue.errors.length === 0)) return 'no_matching_tools';
  return 'unavailable';
}

function sse(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function unavailableTelemetryFrames(requirement, catalogue, options = {}) {
  const reason = publicUnavailableReason(catalogue);
  if (!requirement || requirement.mode !== 'required' || reason === 'cancelled') return [];
  const message = requirement.capability === 'routed-read'
    ? 'The requested private integration read could not be verified from a successful authorized read. '
      + 'No live health, status, or completed read is being claimed. Public web results are not private integration evidence.'
    : requirement.capability === 'message-read'
    ? `The requested ${requirement.label} messages could not be verified from the authorized read tools. `
      + 'No message summary or completed read is being claimed.'
    : `Live ${requirement.label} status is unavailable because the authorized connector `
      + 'telemetry tool could not be reached. No connection status is being asserted.';
  return [
    sse({
      snfx: {
        mcp: {
          type: 'unavailable',
          capability: requirement.capability,
          connector: requirement.connector,
          requiredNamespaces: requirement.namespaces,
          evidence: requirement.evidence,
          reason,
          toolAttempted: options.toolAttempted === true,
          receipt: null,
        },
      },
    }),
    sse({ choices: [{ index: 0, delta: { content: message }, finish_reason: null }] }),
    sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    'data: [DONE]\n\n',
  ];
}

module.exports = {
  readOnlyNamespacesForProfiles,
  isConcreteReadTool,
  createRoutedReadEvidence,
  routedReadToolRequirement,
  catalogueSatisfiesRequirement,
  connectorTelemetryToolRequirement,
  connectorRequirementProfiles,
  publicUnavailableReason,
  unavailableTelemetryFrames,
};
