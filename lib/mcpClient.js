'use strict';

const { readConversations } = require('./whatsappConversationRead');
const { createHash } = require('node:crypto');
const { DEFAULT_TIMEOUT_MS } = require('./mcpSettings');

// MCP HUB CLIENT
//
// Joris runs an MCP hub on the NAS that fronts every tool server he owns:
// Home Assistant, his network gear, WhatsApp, Signal, UniFi Protect, Plex,
// Postgres and SearXNG. This module is the transport to it.
//
// ---------------------------------------------------------------------------
// WHAT WAS MEASURED, NOT ASSUMED
// ---------------------------------------------------------------------------
// Against the live hub at http://192.168.1.5:10550/mcp:
//
//   initialize      -> 200, serverInfo mcp-hub 1.0.0, protocol 2024-11-05,
//                      capabilities { tools: {} }
//   mcp-session-id  -> ABSENT on the initialize response
//   tools/list      -> 175 tools, 254717 bytes
//   tools/call      -> homeassistant__get_version => "2026.9.2", isError false
//
// Two of those facts shape this file.
//
// STATELESS. `initialize` returns no `mcp-session-id` header, so there is no
// session to hold, resume, or keep alive. Every call is one self-contained
// POST. There is deliberately no connection state in this module: adding
// reconnect or keepalive logic would be inventing a lifecycle the server does
// not have, and that code could only ever be exercised by a fault it cannot
// actually experience.
//
// SSE-FRAMED EVEN FOR A POST. The response Content-Type is `text/event-stream`
// and the body literally begins:
//
//     event: message
//     data: {"result":{...}}
//
// so `JSON.parse(await resp.text())` fails on every single call. See
// parseJsonRpcBody below for why the obvious fixes are wrong.
//
// ---------------------------------------------------------------------------
// FAIL SAFE -- the same contract as lib/openclawGateway.js, on purpose
// ---------------------------------------------------------------------------
// The site must behave EXACTLY as it does today when the hub is unreachable,
// which for a LAN-only NAS service is the normal case for any deploy that is
// not on that LAN. So, matching the gateway client rather than inventing a
// second shape:
//
//   - nothing here runs at startup; the first call happens on request
//   - every call is bounded by a timeout and can only RESOLVE, never reject
//   - an unreachable hub is reported as unreachable, not thrown
//   - results are cached briefly so a dead host cannot add its timeout to
//     every request, which is how a fail-safe probe becomes a site-wide stall
//
// The consequence the caller must honour depends on the request. Optional
// augmentation may run with no tools and say so. A factual answer about live
// connector or system state must fail closed instead: answering without the
// requested telemetry would turn an unavailable measurement into a claim.

// Successes cached longer than failures, for the same reason as the gateway
// client: a hub's tool list does not change second to second, but a hub that
// just came back should be noticed quickly rather than reported dead.
const OK_TTL_MS = 30000;
const FAIL_TTL_MS = 5000;

// A hostile or broken peer on the configured URL must not be able to stream
// unbounded memory into this process. The real list measured 254717 bytes, so
// this is ~4x headroom over the largest thing we have actually seen.
const MAX_BODY_BYTES = 1024 * 1024;

const PROTOCOL_VERSION = '2024-11-05';

// Reason codes are a closed set so the UI and the tool loop can branch on them
// without parsing prose. Same discipline as the gateway client.
const REASONS = {
  NOT_CONFIGURED: 'not_configured',
  TIMEOUT: 'timeout',
  UNREACHABLE: 'unreachable',
  HTTP_ERROR: 'http_error',
  BAD_BODY: 'bad_body',
  RPC_ERROR: 'rpc_error',
  TOO_LARGE: 'too_large',
  TOOL_ERROR: 'tool_error',
  CANCELLED: 'cancelled',
};

/**
 * Parse a JSON-RPC response body that may or may not be SSE-framed.
 *
 * THE TWO OBVIOUS IMPLEMENTATIONS ARE BOTH WRONG, which is why this is a named
 * function with its own test file rather than three inline lines.
 *
 *   JSON.parse(body)
 *     fails on every real response, because the body starts with
 *     "event: message\n".
 *
 *   body.split('data: ')[1]
 *     looks right and breaks on content. `data: ` is not a delimiter, it is a
 *     line prefix -- any tool description containing that string splits the
 *     payload in the wrong place. The hub ships 175 tool descriptions.
 *
 * "Take everything from the first `{`" is closer but also wrong on its own: a
 * multi-event body is `{...}\n\nevent: message\ndata: {...}`, and parsing from
 * the first brace swallows the trailing frame and throws.
 *
 * So: if it already looks like JSON, parse it. Otherwise walk the body LINE BY
 * LINE, take only lines whose prefix is `data:`, and parse each candidate
 * independently. The first one that carries a JSON-RPC `result` or `error` is
 * the answer.
 *
 * An unparseable or empty body is an explicit throw, never a silent `{}`. A
 * blank response is CANNOT TELL, not "no tools" -- resolving it to an empty
 * object would present a broken hub as a working hub with nothing to offer,
 * and that is indistinguishable from success at every layer above.
 */
function parseJsonRpcBody(body) {
  const text = typeof body === 'string' ? body : '';
  if (!text.trim()) {
    const err = new Error('Empty response body');
    err.reason = REASONS.BAD_BODY;
    throw err;
  }

  const candidates = [];
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    candidates.push(trimmed);
  } else {
    for (const rawLine of text.split(/\r?\n/)) {
      // `data:` with or without the conventional single space. Anything that
      // is not a data line (event:, id:, retry:, comments, blanks) is skipped
      // rather than guessed at.
      if (!/^data:/.test(rawLine)) continue;
      const payload = rawLine.replace(/^data:\s?/, '').trim();
      if (!payload || payload === '[DONE]') continue;
      candidates.push(payload);
    }
  }

  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch (e) {
      continue;
    }
    if (parsed && typeof parsed === 'object'
      && (Object.prototype.hasOwnProperty.call(parsed, 'result')
        || Object.prototype.hasOwnProperty.call(parsed, 'error'))) {
      return parsed;
    }
  }

  const err = new Error('No JSON-RPC payload in response body');
  err.reason = REASONS.BAD_BODY;
  throw err;
}

/**
 * One bounded JSON-RPC POST. Resolves to { ok, result } or { ok:false, reason,
 * error }. NEVER rejects -- see the fail-safe note at the top.
 */
async function rpc(url, method, params, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const id = options.id || Math.floor(Math.random() * 1e9);
  const bearerToken = String(options.bearerToken || '').trim();
  const redactError = (message) => bearerToken
    ? String(message).split(bearerToken).join('[REDACTED]')
    : message;

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
  let resp;
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // The hub answers SSE regardless, but declaring both is what the MCP
        // Streamable HTTP transport specifies and costs nothing.
        'Accept': 'application/json, text/event-stream',
        ...(bearerToken
          ? { Authorization: `Bearer ${bearerToken}` }
          : {}),
      },
      ...(bearerToken ? { redirect: 'error' } : {}),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }),
      signal,
    });
  } catch (e) {
    const cancelled = options.signal && options.signal.aborted;
    const timedOut = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return {
      ok: false,
      reason: cancelled ? REASONS.CANCELLED : timedOut ? REASONS.TIMEOUT : REASONS.UNREACHABLE,
      error: cancelled
        ? 'MCP request was cancelled'
        : timedOut
          ? `MCP request timed out after ${timeoutMs}ms`
          : redactError((e && e.message) || 'Cannot reach MCP hub'),
    };
  }

  if (!resp.ok) {
    return { ok: false, reason: REASONS.HTTP_ERROR, error: `MCP hub returned HTTP ${resp.status}` };
  }

  let text;
  try {
    text = await resp.text();
  } catch (e) {
    const cancelled = options.signal && options.signal.aborted;
    const timedOut = timeoutSignal.aborted || (e && e.name === 'TimeoutError');
    if (cancelled || timedOut) {
      return {
        ok: false,
        reason: cancelled ? REASONS.CANCELLED : REASONS.TIMEOUT,
        error: cancelled
          ? 'MCP request was cancelled'
          : `MCP request timed out after ${timeoutMs}ms`,
      };
    }
    return { ok: false, reason: REASONS.BAD_BODY, error: 'Could not read MCP response body' };
  }

  if (text.length > MAX_BODY_BYTES) {
    return { ok: false, reason: REASONS.TOO_LARGE, error: `MCP response exceeded ${MAX_BODY_BYTES} bytes` };
  }

  let payload;
  try {
    payload = parseJsonRpcBody(text);
  } catch (e) {
    return { ok: false, reason: e.reason || REASONS.BAD_BODY, error: e.message };
  }

  if (payload.error) {
    const message = (payload.error && payload.error.message) || 'MCP hub returned an error';
    return { ok: false, reason: REASONS.RPC_ERROR, error: redactError(message) };
  }

  return { ok: true, result: payload.result || {} };
}

/**
 * Handshake. Kept as its own call rather than folded into listTools because the
 * admin "Test connection" button reports both legs separately -- knowing that
 * initialize succeeded and tools/list failed is a different diagnosis from the
 * hub being down, and a single green dot cannot say which happened.
 */
async function initialize(url, options = {}) {
  return rpc(url, 'initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'snfx-online', version: options.clientVersion || '0' },
  }, options);
}

/**
 * Convert one MCP tool descriptor to an OpenAI-compatible function tool.
 *
 * `parameters` falls back to an empty object schema rather than being omitted.
 * The hub ships tools that legitimately take no arguments
 * (homeassistant__get_version is one); preserve an explicit schema for them.
 */
function toOpenAiTool(tool) {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: String(tool.description || '').slice(0, 1024),
      parameters: tool.inputSchema || { type: 'object', properties: {} },
    },
  };
}

const COMPACT_TOOL_DESCRIPTION_MAX = 160;
const COMPACT_PARAM_DESCRIPTION_MAX = 80;
// Annotation-only keywords, removed ONLY where a schema is expected. $schema
// is deliberately kept: it names the dialect the rest of the schema is read in.
const COMPACT_DROPPED_KEYS = new Set(['title', 'examples', 'example', '$comment']);
// Keywords whose value is one schema, a map of name -> schema, or a list of
// schemas. Every other keyword (enum, const, default, required, type, ...)
// carries literal data and is copied verbatim.
const SCHEMA_VALUED = new Set(['items', 'additionalItems', 'additionalProperties', 'unevaluatedItems',
  'unevaluatedProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames', 'contentSchema']);
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);
const SCHEMA_LISTS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
function clipSentence(text, max) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return (stop > max * 0.4 ? cut.slice(0, stop + 1) : cut.slice(0, max - 1) + '\u2026');
}

function compactSchema(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (COMPACT_DROPPED_KEYS.has(key)) continue;
    if (key === 'description' && typeof value === 'string') {
      const text = clipSentence(value, COMPACT_PARAM_DESCRIPTION_MAX);
      if (text) out.description = text;
    } else if (SCHEMA_MAPS.has(key) && value && typeof value === 'object' && !Array.isArray(value)) {
      // Keys of these maps are names (data), values are schemas.
      out[key] = Object.fromEntries(Object.entries(value).map(([name, schema]) => [name, compactSchema(schema)]));
    } else if (SCHEMA_LISTS.has(key) && Array.isArray(value)) {
      out[key] = value.map(compactSchema);
    } else if (key === 'items' && Array.isArray(value)) {
      out[key] = value.map(compactSchema);
    } else if (SCHEMA_VALUED.has(key)) {
      out[key] = compactSchema(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
/**
 * Same tool, same name, same accepted arguments (types, enums, required,
 * nesting), but with prose trimmed. Nothing is removed from the grant: the
 * model still sees every tool and can call every one, and execution/approval
 * are untouched because they key on the name and arguments.
 */
function toCompactOpenAiTool(tool) {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: clipSentence(tool.description, COMPACT_TOOL_DESCRIPTION_MAX),
      parameters: compactSchema(tool.inputSchema || { type: 'object', properties: {} }),
    },
  };
}

function isEmptyObjectSchema(params) {
  return !!params && typeof params === 'object' && params.type === 'object'
    && Object.keys(params).every((key) => key === 'type' || key === 'properties')
    && Object.keys(params.properties || {}).length === 0;
}

/**
 * Split a granted tool list into what is sent to the model now and what is
 * disclosed on first use.
 *
 * Every granted tool stays in the list and callable, by its exact name. A tool
 * that takes arguments is sent as its name alone with an empty parameter
 * object; its full compact definition (description, argument names, types,
 * enums, required) is held in `deferred` and returned by the tool loop,
 * unexecuted, the first time the model calls that tool in the turn. A tool that
 * takes no arguments has nothing to disclose and runs on its first call.
 * Deferral therefore adds one round trip per argument-taking tool and never
 * changes which tools exist, who may call them, or what runs.
 */
function buildDirectToolPayload(tools) {
  const deferred = new Map();
  const payload = [];
  for (const tool of sortMcpTools(tools)) {
    const compact = toCompactOpenAiTool(tool);
    if (!isEmptyObjectSchema(compact.function.parameters)) deferred.set(compact.function.name, compact.function);
    payload.push({
      type: 'function',
      function: { name: compact.function.name, parameters: { type: 'object', properties: {} } },
    });
  }
  return { tools: payload, deferred };
}
/**
 * The route classifier only reads WHICH tool the model picked: the name is
 * mapped back onto the live catalogue and its capability profiles, and no
 * argument is ever executed or inspected. Every selectable tool is therefore
 * offered by exact name with an empty parameter object. The selectable set,
 * the names and the validation against the live routes are unchanged; only
 * descriptions and argument schemas, which cannot influence the outcome, are
 * not serialised.
 */
function toRoutingOpenAiTool(tool) {
  return {
    type: 'function',
    function: { name: tool.name, parameters: { type: 'object', properties: {} } },
  };
}
/**
 * Fetch the tool catalogue from every enabled server and return one flat list,
 * plus a name -> server routing map.
 *
 * COLLISIONS ARE DROPPED AND REPORTED, NOT SHADOWED. The hub namespaces its own
 * tools as `server__tool`, but nothing stops an operator configuring two hubs
 * that both front a Home Assistant. If both export `homeassistant__get_version`
 * then "first one wins" silently routes the owner's house to whichever server
 * happens to be listed first. So the duplicate is dropped from the injected set
 * and named in `warnings`: a tool the model cannot see is a missing capability,
 * which is visible; a tool that runs against the wrong house is not.
 *
 * Never rejects. A server that fails contributes its failure to `errors` and
 * nothing to `tools`.
 * Automatic publishers may requireComplete: unfinished pages or malformed
 * declarations then contribute errors instead of an executable partial list.
 */
async function listTools(servers, options = {}) {
  const enabled = (Array.isArray(servers) ? servers : []).filter((s) => s && s.enabled && s.url);
  if (!enabled.length) {
    return { ok: false, reason: REASONS.NOT_CONFIGURED, tools: [], routes: {}, errors: [], warnings: [] };
  }

  const tools = [];
  const routes = {};
  const errors = [];
  const warnings = [];

  for (const server of enabled) {
    const res = await rpc(server.url, 'tools/list', {},
      { ...options, bearerToken: server.bearerToken ?? options.bearerToken });
    if (!res.ok) {
      errors.push({ server: server.name || server.url, reason: res.reason, error: res.error });
      continue;
    }
    if (options.requireComplete === true) {
      const result = res.result;
      const tools = result && result.tools;
      const validTool = tool => tool && typeof tool.name === 'string' && tool.name.trim()
        && tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
        && tool.inputSchema.type === 'object'
        && (tool.inputSchema.properties === undefined || tool.inputSchema.properties
          && typeof tool.inputSchema.properties === 'object' && !Array.isArray(tool.inputSchema.properties))
        && (tool.inputSchema.required === undefined || Array.isArray(tool.inputSchema.required)
          && tool.inputSchema.required.every(key => typeof key === 'string'))
        && (tool.annotations === undefined || tool.annotations && typeof tool.annotations === 'object'
          && !Array.isArray(tool.annotations)
          && ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].every(key =>
            tool.annotations[key] === undefined || typeof tool.annotations[key] === 'boolean')
          && !(tool.annotations.readOnlyHint === true && tool.annotations.destructiveHint === true));
      if (!Array.isArray(tools) || !tools.every(validTool)
          || result.nextCursor !== undefined && result.nextCursor !== '') {
        errors.push({ server: server.name || server.url, reason: REASONS.BAD_BODY,
          error: 'Tool catalogue is incomplete or contains invalid declarations; strict collection is blocked' });
        continue;
      }
    }
    const list = Array.isArray(res.result && res.result.tools) ? res.result.tools : [];
    for (const tool of list) {
      if (!tool || typeof tool.name !== 'string' || !tool.name) continue;
      if (Object.prototype.hasOwnProperty.call(routes, tool.name)) {
        warnings.push(`Duplicate tool "${tool.name}" from ${server.name || server.url} was dropped`);
        continue;
      }
      routes[tool.name] = server;
      tools.push(tool);
    }
  }

  // ok means "we have something to offer", not "nothing went wrong". A partial
  // catalogue is still useful; an empty one is not, and the caller must be able
  // to tell those apart without inspecting `errors`.
  return {
    ok: tools.length > 0,
    reason: tools.length === 0 && errors.length ? errors[0].reason : undefined,
    tools: sortMcpTools(tools),
    routes,
    errors,
    warnings,
  };
}

function sortMcpTools(tools) {
  return (Array.isArray(tools) ? tools : []).slice().sort((left, right) => {
    const leftName = String(left && left.name || '');
    const rightName = String(right && right.name || '');
    return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
  });
}

/**
 * Execute one tool. Resolves to { ok, isError, text } and never rejects.
 *
 * A tool that fails and a tool that refuses both come back as text the caller
 * feeds to the model. That is deliberate: the failure has to reach the user in
 * words. A swallowed tool error produces an answer that is confidently wrong
 * with nothing on screen to suggest it.
 */
async function callTool(server, name, args, options = {}) {
  return readConversations(name, args || {}, (toolName, toolArgs) =>
    callToolRaw(server, toolName, toolArgs, options));
}

async function callToolRaw(server, name, args, options = {}) {
  if (!server || !server.url) {
    return { ok: false, isError: true, reason: REASONS.NOT_CONFIGURED, text: `No MCP server is configured for tool "${name}"` };
  }
  const res = await rpc(server.url, 'tools/call', { name, arguments: args || {} },
    { ...options, bearerToken: server.bearerToken ?? options.bearerToken });
  if (!res.ok) {
    const timedOut = res.reason === REASONS.TIMEOUT;
    return {
      ok: false,
      isError: true,
      reason: res.reason,
      ...(timedOut ? { code: 'tool_timeout', timedOut: true } : {}),
      text: timedOut
        ? `Tool "${name}" timed out after the bounded request deadline.`
        : `Tool "${name}" failed: ${res.error}`,
    };
  }
  const result = res.result || {};
  const text = extractContentText(result);
  const semanticError = extractSemanticToolError(text);
  if (result.isError === true || semanticError) {
    return {
      ok: false,
      isError: true,
      reason: REASONS.TOOL_ERROR,
      text: semanticError
        ? `Tool "${name}" failed: ${semanticError}`
        : text,
    };
  }
  return { ok: true, isError: false, text };
}

function extractSemanticToolError(text) {
  const value = String(text == null ? '' : text).trim();
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim();
    }
  } catch (e) {
    // Plain-text tools are normal. Only recognise explicit error shapes.
  }
  const match = /^(?:error:\s*)?(HTTP error:\s*\d+[^\n]*)$/i.exec(value);
  return match ? match[1] : null;
}

/**
 * Flatten MCP content blocks to the single string the model gets back.
 *
 * Text blocks are joined; non-text blocks (images, embedded resources) are
 * named rather than dropped, because a tool that returned a camera snapshot and
 * a tool that returned nothing must not look identical to the model.
 */
function extractContentText(result) {
  const content = Array.isArray(result && result.content) ? result.content : [];
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (typeof block.text === 'string') { parts.push(block.text); continue; }
    if (block.type) parts.push(`[${block.type} content omitted]`);
  }
  if (parts.length) return parts.join('\n');
  // structuredContent is optional in the spec and most of this hub's tools also
  // ship an outputSchema, so it is worth reading before giving up.
  if (result && result.structuredContent !== undefined) {
    try { return JSON.stringify(result.structuredContent); } catch (e) { /* fall through */ }
  }
  return '(tool returned no content)';
}

// ---------------------------------------------------------------------------
// Catalogue cache
// ---------------------------------------------------------------------------
// Keyed by URLs and credential fingerprints, so editing the server list invalidates it
// without anyone remembering to. Bounded by construction: one entry per distinct
// configuration, and configurations come from an admin form.
const catalogueCache = new Map();

function cacheKeyFor(servers, options) {
  return (Array.isArray(servers) ? servers : [])
    .filter((s) => s && s.enabled && s.url)
    .map((s) => JSON.stringify([s.id, s.url,
      createHash('sha256').update(s.bearerToken ?? options.bearerToken ?? '').digest('hex')]))
    .join('|');
}

async function listToolsCached(servers, options = {}) {
  const key = cacheKeyFor(servers, options);
  if (!key) {
    return { ok: false, reason: REASONS.NOT_CONFIGURED, tools: [], routes: {}, errors: [], warnings: [] };
  }
  const now = options.now || Date.now();
  const hit = catalogueCache.get(key);
  if (hit && hit.expires > now) return hit.value;

  const value = await listTools(servers, options);
  if (value.reason !== REASONS.CANCELLED) {
    catalogueCache.set(key, { value, expires: now + (value.ok ? OK_TTL_MS : FAIL_TTL_MS) });
  }
  return value;
}

function clearCatalogueCache() {
  catalogueCache.clear();
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MAX_BODY_BYTES,
  OK_TTL_MS,
  FAIL_TTL_MS,
  PROTOCOL_VERSION,
  REASONS,
  callTool,
  clearCatalogueCache,
  extractSemanticToolError,
  extractContentText,
  initialize,
  listTools,
  listToolsCached,
  parseJsonRpcBody,
  rpc,
  toOpenAiTool,
  toCompactOpenAiTool,
  buildDirectToolPayload,
  toRoutingOpenAiTool,
};
