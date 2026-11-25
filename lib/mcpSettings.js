'use strict';

// MCP SETTINGS
//
// Storage, validation and gating for the MCP hub integration.
//
// ---------------------------------------------------------------------------
// WHY THE PER-PROVIDER FLAGS ARE ONE OBJECT AND NOT FIVE FLAT KEYS
// ---------------------------------------------------------------------------
// The shipped idiom in defaultIntegrations() is flat: openclawEnabled,
// hermesEnabled, and so on. Five keys named mcpLocalEnabled, mcpOpenaiEnabled,
// ... would match it exactly, and that is precisely the problem: hand-written
// keys are not derived from anything. Add a sixth chat provider to
// CHAT_PROVIDERS and it silently arrives with no MCP support, no key, no error
// and nothing to notice. One object keyed by provider id keeps the key set a
// FUNCTION of the provider list, and MCP_PROVIDERS below is asserted against
// server.js's own CHAT_PROVIDERS by tests/mcp-settings-independence.js, so the
// two cannot drift apart quietly.
//
// ---------------------------------------------------------------------------
// THE INDEPENDENCE INVARIANT
// ---------------------------------------------------------------------------
// The admin screen promises, in its own copy:
//
//   "Every provider below keeps its own configuration at all times,
//    independently of which one is active -- saving here never clears another
//    provider's settings."
//
// A whole-object assignment (`updated.mcpEnabledProviders = body.mcp...`) would
// break that promise with no error, no failing test and no visible symptom
// until someone notices their OpenAI tools stopped working after they touched
// the Local checkbox. So the merge below is PER PROVIDER KEY: a provider absent
// from the request body keeps whatever it had. This is the single most likely
// silent regression in this feature and it is pinned by name in the tests.
//
// ---------------------------------------------------------------------------
// EVERYTHING DEFAULTS OFF
// ---------------------------------------------------------------------------
// A fresh install, and the first boot after this ships on an existing
// deployment, must behave EXACTLY as before. The MCP path only ever activates
// because somebody ticked a box. `=== true` rather than Boolean() throughout,
// matching the sttStreaming/openclawEnabled coercion, so a stray truthy string
// from a hand-made request cannot switch a live tool-calling surface on.

// Must equal server.js's CHAT_PROVIDERS. Asserted, not assumed.
const MCP_PROVIDERS = ['local', 'openai', 'anthropic', 'hermes', 'openclaw'];

// Providers that CANNOT carry MCP tools, with the reason, because a checkbox
// that does nothing is worse than no checkbox.
//
// OpenClaw is not a policy choice and not a "two tool layers" worry -- it is a
// structural fact. runOpenclawAgentTurn() in lib/openclawAgent.js accepts
// env, messages, sessionId, clientVersion and signal. THERE IS NO TOOLS
// CHANNEL. That path hands the turn to the gateway over a WebSocket and this
// process never speaks to a model on it, so there is no request to attach a
// tools array to. The gateway runs its own tools on its own side; wiring MCP
// in would require a gateway protocol change, which is not in this repo.
//
// The UI renders the checkbox disabled with this reason next to it, AND the
// server refuses to inject for these providers even if the stored flag were
// somehow true. The UI is not the only guard.
//
// Anthropic is a DIFFERENT kind of "not yet". It could be wired -- but not on
// the OpenAI-compatible protocol the other three share. Anthropic's schema key
// is `input_schema`, calls arrive as `tool_use` content blocks assembled from
// `input_json_delta` fragments rather than a `tool_calls` array, and results go
// back as `tool_result` blocks in a user message. That is a second translation
// layer, and there is no Anthropic key available to this build to verify one
// against. Shipping an unverified protocol translation behind a checkbox that
// claims it works is the exact failure this repo keeps writing guards about, so
// it is named as absent instead. Wiring it is a follow-up with its own
// measurements, not a line in this change.
const MCP_UNSUPPORTED_PROVIDERS = {
  anthropic: 'Anthropic uses its own tool protocol, which is not wired yet.',
  openclaw: 'OpenClaw runs its own tools on the gateway; this path has no tools channel.',
};

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_TIMEOUT_MS = 60000;
const MAX_SERVERS = 10;
const MAX_NAME_LENGTH = 80;
const MAX_URL_LENGTH = 300;
const MAX_TOKEN_LENGTH = 4096;

function credentialError(message) {
  const error = new Error(message);
  error.code = 'MCP_INVALID_INPUT';
  return error;
}

function serverCredentials(integrations) {
  if (!integrations?.mcpBearerTokens) return {};
  let credentials;
  try {
    credentials = JSON.parse(integrations.mcpBearerTokens);
  } catch {
    throw credentialError('Stored MCP credentials are invalid');
  }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw credentialError('Stored MCP credentials are invalid');
  }
  for (const entry of Object.values(credentials)) {
    if (!entry || typeof entry.url !== 'string' || typeof entry.token !== 'string'
        || entry.token.length > MAX_TOKEN_LENGTH || !/^[A-Za-z0-9._~+/-]+=*$/.test(entry.token)) {
      throw credentialError('Stored MCP credentials are invalid');
    }
  }
  return credentials;
}

function defaultEnabledProviders() {
  const out = {};
  for (const provider of MCP_PROVIDERS) out[provider] = false;
  return out;
}

function defaultMcpSettings() {
  return {
    mcpEnabledProviders: defaultEnabledProviders(),
    mcpServers: [],
    mcpTimeoutMs: String(DEFAULT_TIMEOUT_MS),
  };
}

/**
 * Read the stored flags, resolving absent/partial state to the all-off default.
 *
 * Never mutates and never writes back, so a read cannot migrate a deployment
 * into a state its operator did not choose -- the same discipline as
 * resolveSilenceAfterSpeechMs() and friends in server.js.
 */
function resolveEnabledProviders(integrations = {}) {
  const stored = (integrations && integrations.mcpEnabledProviders) || {};
  const out = {};
  for (const provider of MCP_PROVIDERS) {
    out[provider] = stored[provider] === true;
  }
  return out;
}

function resolveTimeoutMs(integrations = {}) {
  const parsed = Number.parseInt(integrations && integrations.mcpTimeoutMs, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(parsed, MAX_TIMEOUT_MS);
}

function resolveServers(integrations = {}) {
  const stored = (integrations && integrations.mcpServers) || [];
  if (!Array.isArray(stored)) return [];
  const credentials = serverCredentials(integrations);
  return stored
    .filter((s) => s && typeof s === 'object' && typeof s.url === 'string' && s.url)
    .map((s) => ({
      id: String(s.id || ''),
      name: String(s.name || ''),
      url: String(s.url || ''),
      enabled: s.enabled === true,
      ...(Object.hasOwn(credentials, s.id) && credentials[s.id].url === s.url
        ? { bearerToken: credentials[s.id].token } : {}),
    }));
}

function maskServers(integrations = {}) {
  return resolveServers(integrations).map(({ bearerToken, ...server }) => ({
    ...server,
    hasBearerToken: Boolean(bearerToken),
  }));
}

/**
 * Is MCP actually live for this provider right now?
 *
 * Three conditions, all required: the provider can carry tools at all, its flag
 * is on, and at least one server is enabled. A provider whose checkbox is ticked
 * with no servers configured is not an error -- it is simply not on, and the
 * admin UI says so rather than implying a working integration.
 */
function isMcpEnabledFor(providerId, integrations = {}) {
  if (!MCP_PROVIDERS.includes(providerId)) return false;
  if (Object.prototype.hasOwnProperty.call(MCP_UNSUPPORTED_PROVIDERS, providerId)) return false;
  const flags = resolveEnabledProviders(integrations);
  if (flags[providerId] !== true) return false;
  return resolveServers(integrations).some((s) => s.enabled);
}

function sanitizeServer(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const url = String(raw.url || '').slice(0, MAX_URL_LENGTH).trim();
  // http/https only. The MCP Streamable HTTP transport is the only one this
  // client speaks; accepting a ws:// or file:// URL here would store a value
  // that can never work and report it as saved.
  if (!/^https?:\/\//i.test(url)) return null;
  let endpoint;
  try { endpoint = new URL(url); } catch { return null; }
  if (endpoint.username || endpoint.password) {
    throw credentialError('Use the separate MCP credential field, not credentials in the endpoint URL');
  }
  const id = String(raw.id || '').slice(0, 64).trim() || `mcp-${index + 1}`;
  const name = String(raw.name || '').slice(0, MAX_NAME_LENGTH).trim() || url;
  return { id, name, url, enabled: raw.enabled === true };
}

/**
 * Merge an admin save into the stored integrations.
 *
 * Follows the `if ('key' in body)` idiom used throughout the integrations PUT
 * handler: a key the client did not send is a key the client is not changing.
 *
 * The provider flags are merged PER KEY -- see the invariant note at the top.
 * Unknown provider ids in the body are dropped rather than stored, so a typo
 * cannot leave a permanent orphan key in settings.json that no UI ever renders
 * and no code ever reads.
 */
function applyMcpSettings(current = {}, body = {}) {
  const updated = { ...current };

  if ('mcpEnabledProviders' in body) {
    const incoming = (body.mcpEnabledProviders && typeof body.mcpEnabledProviders === 'object')
      ? body.mcpEnabledProviders
      : {};
    const merged = resolveEnabledProviders(current);
    for (const provider of MCP_PROVIDERS) {
      // Absent => untouched. This single line is the independence invariant.
      if (!Object.prototype.hasOwnProperty.call(incoming, provider)) continue;
      merged[provider] = incoming[provider] === true;
    }
    // A provider that cannot carry tools is stored as false regardless of what
    // arrived, so the stored state can never claim a capability that does not
    // exist on that path.
    for (const provider of Object.keys(MCP_UNSUPPORTED_PROVIDERS)) {
      if (provider in merged) merged[provider] = false;
    }
    updated.mcpEnabledProviders = merged;
  }

  if ('mcpServers' in body) {
    const incoming = Array.isArray(body.mcpServers) ? body.mcpServers : [];
    const seen = new Set();
    const seenIds = new Set();
    const servers = [];
    const previousCredentials = serverCredentials(current);
    const credentials = Object.create(null);
    for (let i = 0; i < incoming.length && servers.length < MAX_SERVERS; i += 1) {
      const server = sanitizeServer(incoming[i], i);
      if (!server) continue;
      // Two entries for the same URL would double every tool in the catalogue
      // and make the duplicate-drop warning fire on the operator's own config.
      if (seen.has(server.url)) continue;
      seen.add(server.url);
      if (seenIds.has(server.id)) throw credentialError('MCP server IDs must be unique');
      seenIds.add(server.id);
      const raw = incoming[i];
      if (raw.clearBearerToken != null && typeof raw.clearBearerToken !== 'boolean') {
        throw credentialError('MCP token removal must be a boolean');
      }
      if (raw.bearerToken != null && typeof raw.bearerToken !== 'string') {
        throw credentialError('MCP bearer tokens must be text');
      }
      const token = (raw.bearerToken || '').trim();
      if (token && (token.length > MAX_TOKEN_LENGTH || !/^[A-Za-z0-9._~+/-]+=*$/.test(token))) {
        throw credentialError('MCP bearer token has an invalid format');
      }
      if (raw.clearBearerToken !== true) {
        if (token) credentials[server.id] = { url: server.url, token };
        else if (Object.hasOwn(previousCredentials, server.id)
            && previousCredentials[server.id].url === server.url) {
          credentials[server.id] = previousCredentials[server.id];
        }
      }
      servers.push(server);
    }
    updated.mcpServers = servers;
    if (Object.keys(credentials).length || current.mcpBearerTokens) {
      updated.mcpBearerTokens = JSON.stringify(credentials);
    }
  }

  if ('mcpTimeoutMs' in body) {
    const timeout = Number.parseInt(body.mcpTimeoutMs, 10);
    updated.mcpTimeoutMs = Number.isFinite(timeout) && timeout > 0
      ? String(Math.min(timeout, MAX_TIMEOUT_MS))
      : String(DEFAULT_TIMEOUT_MS);
  }

  return updated;
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MAX_SERVERS,
  MAX_TIMEOUT_MS,
  MCP_PROVIDERS,
  MCP_UNSUPPORTED_PROVIDERS,
  applyMcpSettings,
  defaultEnabledProviders,
  defaultMcpSettings,
  isMcpEnabledFor,
  maskServers,
  resolveEnabledProviders,
  resolveServers,
  resolveTimeoutMs,
  sanitizeServer,
};
