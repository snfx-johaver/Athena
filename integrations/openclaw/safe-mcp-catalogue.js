#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const SCHEMA_VERSION = 1;
const MAX_RAW_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_SERVERS = 128;
const MAX_TOOLS = 4096;
const MAX_DESCRIPTION = 240;
const MAX_TIMEOUT_MS = 300000;
const DEFAULT_POLICY = path.join(__dirname, '..', '..', 'config', 'openclaw-mcp-catalogue.policy.json');
const SAFE_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const SAFE_PROPERTY = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const URL_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:^|[\s(])(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\]|[a-z0-9.-]+\.[a-z]{2,})(?::\d{2,5})?(?:[/?#]|$))/i;
const CREDENTIAL_LIKE = /\b(?:authorization|bearer|password|passwd|secret|token|api[_-]?key|client[_-]?secret)\b/i;
const HIGH_ENTROPY = /(?=[A-Za-z0-9_+/=-]{24,})(?=[A-Za-z0-9_+/=-]*[A-Za-z])(?=[A-Za-z0-9_+/=-]*\d)[A-Za-z0-9_+/=-]{24,}/;
const FORBIDDEN_OUTPUT_KEYS = new Set([
  'args', 'authorization', 'body', 'config', 'credentials', 'cwd', 'endpoint', 'env',
  'exception', 'fragment', 'headers', 'host', 'launch', 'password', 'path', 'port',
  'query', 'raw', 'redirect', 'stderr', 'stdout', 'token', 'url',
]);
const ROOT_KEYS = new Set(['schemaVersion', 'generatedAt', 'servers', 'tools', 'errors', 'routing']);
const SERVER_KEYS = new Set([
  'id', 'displayName', 'configured', 'enabled', 'reachable', 'transportClass',
  'authClass', 'routeClass', 'approvalMode', 'requestTimeoutMs',
  'connectionTimeoutMs', 'supportsParallelToolCalls', 'capabilities', 'toolCount',
  'healthCode',
]);
const CAPABILITY_KEYS = new Set([
  'tools', 'resources', 'prompts', 'toolListChanged', 'resourceListChanged',
  'promptListChanged',
]);
const TOOL_KEYS = new Set(['serverId', 'name', 'description', 'readOnly', 'inputSchema']);
const ERROR_KEYS = new Set(['serverId', 'code']);
const ROUTING_KEYS = new Set(['toolPrefix', 'status', 'code']);
const SCHEMA_KEYS = new Set([
  'type', 'properties', 'required', 'items', 'additionalProperties', 'enum',
  'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems',
]);
const ENUMS = {
  transportClass: new Set(['stdio', 'http', 'unknown']),
  authClass: new Set(['none', 'oauth', 'static', 'unknown']),
  routeClass: new Set(['direct', 'proxy', 'unknown']),
  approvalMode: new Set(['auto', 'prompt', 'approve', 'unknown']),
  healthCode: new Set([
    'ok', 'disabled', 'invalid', 'unreachable', 'probe_error', 'probe_unavailable',
  ]),
  errorCode: new Set([
    'auth_required', 'invalid_response', 'permission_denied', 'probe_failed', 'probe_offline_only',
    'protocol_error', 'route_class_mismatch', 'route_class_unknown',
    'namespace_owner_overlap',
    'route_not_read_only', 'timeout', 'tls_error', 'unavailable',
  ]),
  routingStatus: new Set(['accepted', 'drift', 'unverifiable']),
};

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedInteger(value, maximum = MAX_TIMEOUT_MS) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return undefined;
  return Math.min(Math.round(number), maximum);
}

function opaqueId(value, prefix) {
  const digest = crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
  return `${prefix}_${digest}`;
}

function isSuspiciousText(value) {
  const text = String(value || '');
  return URL_LIKE.test(text)
    || CREDENTIAL_LIKE.test(text)
    || HIGH_ENTROPY.test(text)
    || /[\u0000-\u001f\u007f]/.test(text);
}

function safeDescription(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text || isSuspiciousText(text)) return undefined;
  return text.slice(0, MAX_DESCRIPTION);
}

function safeToolName(value) {
  const text = String(value || '').trim();
  if (SAFE_NAME.test(text) && !isSuspiciousText(text)) return text;
  return opaqueId(text || 'unnamed', 'tool');
}

function safeSchemaScalar(value) {
  if (typeof value === 'boolean' || value === null) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length <= 80 && !isSuspiciousText(value)) return value;
  return undefined;
}

function sanitizeSchema(value, depth = 0) {
  if (!isRecord(value) || depth > 8) return undefined;
  const output = {};
  if (typeof value.type === 'string'
      && ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(value.type)) {
    output.type = value.type;
  }
  if (isRecord(value.properties)) {
    const properties = {};
    for (const [name, child] of Object.entries(value.properties).slice(0, 100)) {
      if (!SAFE_PROPERTY.test(name) || isSuspiciousText(name)) continue;
      const sanitized = sanitizeSchema(child, depth + 1);
      if (sanitized) properties[name] = sanitized;
    }
    output.properties = properties;
  }
  if (Array.isArray(value.required)) {
    output.required = [...new Set(value.required
      .filter((item) => typeof item === 'string' && SAFE_PROPERTY.test(item))
      .slice(0, 100))];
  }
  const items = sanitizeSchema(value.items, depth + 1);
  if (items) output.items = items;
  if (value.additionalProperties === false) output.additionalProperties = false;
  if (Array.isArray(value.enum)) {
    const values = value.enum.map(safeSchemaScalar).filter((item) => item !== undefined).slice(0, 50);
    if (values.length === value.enum.length && values.length > 0) output.enum = values;
  }
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems']) {
    const number = boundedInteger(value[key], 1000000);
    if (number !== undefined) output[key] = number;
  }
  return Object.keys(output).length ? output : undefined;
}

function loadPolicy(filePath = DEFAULT_POLICY) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isRecord(parsed) || parsed.schemaVersion !== SCHEMA_VERSION) {
    throw new Error('MCP catalogue policy has an unsupported schema version');
  }
  const servers = isRecord(parsed.servers) ? parsed.servers : {};
  const routing = Array.isArray(parsed.routing) ? parsed.routing : [];
  const prefixes = routing
    .filter(isRecord)
    .map((row) => String(row.toolPrefix || ''))
    .filter(Boolean);
  for (let index = 0; index < prefixes.length; index += 1) {
    for (let other = index + 1; other < prefixes.length; other += 1) {
      if (prefixes[index].startsWith(prefixes[other])
          || prefixes[other].startsWith(prefixes[index])) {
        throw new Error('MCP catalogue policy contains overlapping tool prefixes');
      }
    }
  }
  return { schemaVersion: SCHEMA_VERSION, servers, routing };
}

function transportClass(value) {
  const text = String(value || '').toLowerCase();
  if (text === 'stdio') return 'stdio';
  if (['http', 'sse', 'streamable-http'].includes(text)) return 'http';
  return 'unknown';
}

function authClass(value, transport) {
  const text = String(value || '').toLowerCase();
  if (text === 'oauth') return 'oauth';
  if (text === 'static') return 'static';
  if (!text && transport === 'stdio') return 'none';
  return 'unknown';
}

function approvalMode(value) {
  const text = String(value || '').toLowerCase();
  return ENUMS.approvalMode.has(text) ? text : 'unknown';
}

function coarseErrorCode(message, fallback = 'probe_failed') {
  const text = String(message || '').toLowerCase();
  if (/timed?\s*out|timeout/.test(text)) return 'timeout';
  if (/oauth|authoriz|auth required|unauth/.test(text)) return 'auth_required';
  if (/permission|forbidden|denied/.test(text)) return 'permission_denied';
  if (/tls|certificate|ssl/.test(text)) return 'tls_error';
  if (/protocol|json-rpc|handshake|initialize/.test(text)) return 'protocol_error';
  if (/unavailable|refused|unreachable|reset|dns|not found/.test(text)) return 'unavailable';
  return fallback;
}

function normalizeStatusServers(statusRaw) {
  if (!isRecord(statusRaw) || !Array.isArray(statusRaw.servers)) return [];
  return statusRaw.servers.filter(isRecord).slice(0, MAX_SERVERS);
}

function normalizeProbeServer(probeRaw, serverName) {
  if (!isRecord(probeRaw) || !isRecord(probeRaw.servers)) return {};
  return Object.hasOwn(probeRaw.servers, serverName) && isRecord(probeRaw.servers[serverName])
    ? probeRaw.servers[serverName]
    : {};
}

function normalizeProbeTools(probeRaw, serverId) {
  if (!isRecord(probeRaw) || !Array.isArray(probeRaw.tools)) return [];
  return probeRaw.tools.slice(0, MAX_TOOLS).map((value) => {
    const raw = isRecord(value) ? value : { name: value };
    const tool = {
      serverId,
      name: safeToolName(raw.name),
    };
    const description = safeDescription(raw.description);
    if (description) tool.description = description;
    const annotations = isRecord(raw.annotations) ? raw.annotations : {};
    if (raw.readOnly === true || raw.readOnlyHint === true || annotations.readOnlyHint === true) {
      tool.readOnly = true;
    }
    const schema = sanitizeSchema(raw.inputSchema || raw.schema);
    if (schema) tool.inputSchema = schema;
    return tool;
  });
}

function diagnosticErrors(probeRaw, serverId, fallbackCode) {
  const diagnostics = isRecord(probeRaw) && Array.isArray(probeRaw.diagnostics)
    ? probeRaw.diagnostics
    : [];
  if (!diagnostics.length && fallbackCode) return [{ serverId, code: fallbackCode }];
  return diagnostics.slice(0, 20).map((diagnostic) => ({
    serverId,
    code: coarseErrorCode(isRecord(diagnostic) ? diagnostic.message : diagnostic, fallbackCode),
  }));
}

function projectCatalogue({ statusRaw, probes, policy, generatedAt }) {
  const servers = [];
  const tools = [];
  const errors = [];

  for (const [index, status] of normalizeStatusServers(statusRaw).entries()) {
    const rawName = String(status.name || '').trim();
    const serverId = opaqueId(rawName || `server-${index}`, 'mcp');
    const policyServer = Object.hasOwn(policy.servers, rawName) && isRecord(policy.servers[rawName])
      ? policy.servers[rawName]
      : {};
    const displayName = safeDescription(policyServer.displayName) || `MCP server ${index + 1}`;
    const transport = transportClass(status.transport);
    const enabled = status.enabled !== false;
    const probe = Object.hasOwn(probes, rawName) && isRecord(probes[rawName])
      ? probes[rawName]
      : {};
    const probeRaw = isRecord(probe.value) ? probe.value : {};
    const probeServer = normalizeProbeServer(probeRaw, rawName);
    const probeErrors = !enabled
      ? []
      : probe.offlineOnly
        ? [{ serverId, code: 'probe_offline_only' }]
        : diagnosticErrors(probeRaw, serverId, probe.ok === false ? 'probe_failed' : undefined);
    const reachable = enabled
      && probe.ok !== false
      && Object.keys(probeServer).length > 0
      && probeErrors.length === 0;
    const route = ENUMS.routeClass.has(policyServer.routeClass)
      ? policyServer.routeClass
      : 'unknown';
    const serverTools = enabled ? normalizeProbeTools(probeRaw, serverId) : [];
    tools.push(...serverTools);
    errors.push(...probeErrors);
    const listChanged = isRecord(probeServer.listChanged) ? probeServer.listChanged : {};
    const server = {
      id: serverId,
      displayName,
      configured: status.configured === true,
      enabled,
      reachable,
      transportClass: transport,
      authClass: authClass(status.auth, transport),
      routeClass: route,
      approvalMode: approvalMode(probeServer.codexApprovalMode),
      supportsParallelToolCalls: status.supportsParallelToolCalls === true
        || probeServer.supportsParallelToolCalls === true,
      capabilities: {
        tools: boundedInteger(probeServer.tools, MAX_TOOLS) || serverTools.length,
        resources: probeServer.resources === true,
        prompts: probeServer.prompts === true,
        toolListChanged: listChanged.tools === true,
        resourceListChanged: listChanged.resources === true,
        promptListChanged: listChanged.prompts === true,
      },
      toolCount: serverTools.length,
      healthCode: !enabled
        ? 'disabled'
        : status.ok === false
          ? 'invalid'
          : reachable
            ? 'ok'
            : probe.offlineOnly
              ? 'probe_unavailable'
              : probe.ok === false
              ? 'probe_error'
              : 'unreachable',
    };
    const requestTimeoutMs = boundedInteger(
      probeServer.requestTimeoutMs ?? status.requestTimeoutMs
    );
    const connectionTimeoutMs = boundedInteger(status.connectionTimeoutMs);
    if (requestTimeoutMs !== undefined) server.requestTimeoutMs = requestTimeoutMs;
    if (connectionTimeoutMs !== undefined) server.connectionTimeoutMs = connectionTimeoutMs;
    servers.push(server);
  }

  const routing = [];
  for (const expectation of policy.routing.slice(0, 100)) {
    if (!isRecord(expectation) || !SAFE_NAME.test(String(expectation.toolPrefix || ''))) continue;
    const matching = tools.filter((tool) => tool.name.startsWith(expectation.toolPrefix));
    let status = 'accepted';
    let code;
    if (!matching.length) {
      status = 'unverifiable';
      code = 'route_class_unknown';
    } else {
      const owners = new Map();
      for (const tool of matching) {
        const ids = owners.get(tool.name) || new Set();
        ids.add(tool.serverId);
        owners.set(tool.name, ids);
      }
      if ([...owners.values()].some((ids) => ids.size > 1)) {
        status = 'drift';
        code = 'namespace_owner_overlap';
      }
      for (const tool of matching) {
        if (code) break;
        const server = servers.find((item) => item.id === tool.serverId);
        if (!server || server.routeClass === 'unknown') {
          status = 'unverifiable';
          code = 'route_class_unknown';
          break;
        }
        if (!Array.isArray(expectation.allowedRouteClasses)
            || !expectation.allowedRouteClasses.includes(server.routeClass)) {
          status = 'drift';
          code = 'route_class_mismatch';
          break;
        }
        if (expectation.requireReadOnly === true && tool.readOnly !== true) {
          status = 'drift';
          code = 'route_not_read_only';
          break;
        }
      }
    }
    routing.push({
      toolPrefix: expectation.toolPrefix,
      status,
      ...(code ? { code } : {}),
    });
    if (code) errors.push({ code });
  }

  const output = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: new Date(generatedAt || Date.now()).toISOString(),
    servers,
    tools: tools.slice(0, MAX_TOOLS),
    errors: errors.slice(0, 256),
    routing,
  };
  assertSafeCatalogue(output);
  return output;
}

function assertExactKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key) || FORBIDDEN_OUTPUT_KEYS.has(key.toLowerCase())) {
      throw new Error(`${label} contains forbidden additional property: ${key}`);
    }
  }
}

function assertSchema(value, label, depth = 0) {
  if (!isRecord(value) || depth > 8) throw new Error(`${label} is not a safe schema`);
  assertExactKeys(value, SCHEMA_KEYS, label);
  if (value.properties !== undefined) {
    if (!isRecord(value.properties)) throw new Error(`${label}.properties must be an object`);
    for (const [name, child] of Object.entries(value.properties)) {
      if (!SAFE_PROPERTY.test(name)) throw new Error(`${label} has an unsafe property name`);
      assertSchema(child, `${label}.properties.${name}`, depth + 1);
    }
  }
  if (value.items !== undefined) assertSchema(value.items, `${label}.items`, depth + 1);
}

function assertSafeCatalogue(value) {
  if (!isRecord(value)) throw new Error('MCP catalogue must be an object');
  assertExactKeys(value, ROOT_KEYS, 'catalogue');
  if (value.schemaVersion !== SCHEMA_VERSION) throw new Error('MCP catalogue schemaVersion is invalid');
  if (!Number.isFinite(Date.parse(value.generatedAt))) throw new Error('MCP catalogue generatedAt is invalid');
  if (!Array.isArray(value.servers) || value.servers.length > MAX_SERVERS) {
    throw new Error('MCP catalogue servers are invalid');
  }
  if (!Array.isArray(value.tools) || value.tools.length > MAX_TOOLS) {
    throw new Error('MCP catalogue tools are invalid');
  }
  if (!Array.isArray(value.errors) || !Array.isArray(value.routing)) {
    throw new Error('MCP catalogue result arrays are invalid');
  }
  for (const [index, server] of value.servers.entries()) {
    if (!isRecord(server)) throw new Error(`server ${index} is invalid`);
    assertExactKeys(server, SERVER_KEYS, `server ${index}`);
    for (const key of ['transportClass', 'authClass', 'routeClass', 'approvalMode', 'healthCode']) {
      if (!ENUMS[key].has(server[key])) throw new Error(`server ${index}.${key} is invalid`);
    }
    if (!isRecord(server.capabilities)) throw new Error(`server ${index}.capabilities is invalid`);
    assertExactKeys(server.capabilities, CAPABILITY_KEYS, `server ${index}.capabilities`);
  }
  for (const [index, tool] of value.tools.entries()) {
    if (!isRecord(tool)) throw new Error(`tool ${index} is invalid`);
    assertExactKeys(tool, TOOL_KEYS, `tool ${index}`);
    if (!SAFE_NAME.test(tool.name)
        || (isSuspiciousText(tool.name) && !/^tool_[a-f0-9]{24}$/.test(tool.name))) {
      throw new Error(`tool ${index}.name is unsafe`);
    }
    if (tool.description !== undefined && isSuspiciousText(tool.description)) {
      throw new Error(`tool ${index}.description is unsafe`);
    }
    if (tool.inputSchema !== undefined) assertSchema(tool.inputSchema, `tool ${index}.inputSchema`);
  }
  for (const [index, error] of value.errors.entries()) {
    if (!isRecord(error)) throw new Error(`error ${index} is invalid`);
    assertExactKeys(error, ERROR_KEYS, `error ${index}`);
    if (!ENUMS.errorCode.has(error.code)) throw new Error(`error ${index}.code is invalid`);
  }
  for (const [index, route] of value.routing.entries()) {
    if (!isRecord(route)) throw new Error(`routing ${index} is invalid`);
    assertExactKeys(route, ROUTING_KEYS, `routing ${index}`);
    if (!ENUMS.routingStatus.has(route.status)) throw new Error(`routing ${index}.status is invalid`);
    if (route.code !== undefined && !ENUMS.errorCode.has(route.code)) {
      throw new Error(`routing ${index}.code is invalid`);
    }
  }
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) > MAX_OUTPUT_BYTES) throw new Error('MCP catalogue output is too large');
  if (URL_LIKE.test(serialized) || CREDENTIAL_LIKE.test(serialized)) {
    throw new Error('MCP catalogue output contains secret-shaped or endpoint-shaped text');
  }
  return true;
}

function parseRawJson(result, label) {
  const stdout = String(result && result.stdout || '');
  if (Buffer.byteLength(stdout) > MAX_RAW_BYTES) throw new Error(`${label} output exceeded the safe input bound`);
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`${label} did not return valid JSON`);
  }
}

function defaultRun(command, args) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_RAW_BYTES,
    env: process.env,
  });
}

function collectCatalogue({ run = defaultRun, policy, command = 'openclaw', now = Date.now() } = {}) {
  const safePolicy = policy || loadPolicy();
  const statusResult = run(command, ['mcp', 'status', '--json']);
  if (statusResult.error || statusResult.status !== 0) {
    throw new Error('OpenClaw MCP status collection failed');
  }
  const statusRaw = parseRawJson(statusResult, 'OpenClaw MCP status');
  const probes = Object.create(null);
  for (const status of normalizeStatusServers(statusRaw)) {
    const name = String(status.name || '').trim();
    if (!name || status.enabled === false) continue;
    if (!SAFE_NAME.test(name) || isSuspiciousText(name)) {
      probes[name] = { ok: false, value: {} };
      continue;
    }
    const result = run(command, ['mcp', 'probe', name, '--json']);
    let value = {};
    try {
      value = parseRawJson(result, 'OpenClaw MCP probe');
    } catch {
      value = {};
    }
    const ok = !result.error && result.status === 0;
    probes[name] = {
      ok,
      value,
      // A running Gateway owns MCP state, so the CLI refuses without contacting the server.
      offlineOnly: !ok && value?.error?.type === 'cli_error'
        && /This command is offline-only\./.test(String(value.error.message)),
    };
  }
  return projectCatalogue({ statusRaw, probes, policy: safePolicy, generatedAt: now });
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--policy') options.policyPath = argv[++index];
    else if (arg === '--openclaw') options.command = argv[++index];
    else throw new Error(`Unsupported argument: ${arg}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const output = collectCatalogue({
    policy: loadPolicy(options.policyPath || DEFAULT_POLICY),
    command: options.command || 'openclaw',
  });
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`Safe OpenClaw MCP catalogue collection failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_POLICY,
  SCHEMA_VERSION,
  assertSafeCatalogue,
  collectCatalogue,
  coarseErrorCode,
  loadPolicy,
  projectCatalogue,
  sanitizeSchema,
};
