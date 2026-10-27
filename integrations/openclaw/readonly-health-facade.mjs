import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';

export const DOMAINS = Object.freeze({
  network: Object.freeze({
    index: 'unifi_tool_index',
    execute: 'unifi_execute',
    tools: Object.freeze({
      read_health: 'unifi_get_network_health',
      read_system_health: 'unifi_get_system_info',
    }),
  }),
  protect: Object.freeze({
    index: 'protect_tool_index',
    execute: 'protect_execute',
    tools: Object.freeze({
      read_health: 'protect_get_health',
      read_system_health: 'protect_get_system_info',
    }),
  }),
});

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const FAILURE_CODES = new Set([
  'upstream_read_failed', 'upstream_response_unrecognized', 'read_schema_unavailable',
  'read_schema_changed', 'health_response_unrecognized', 'unknown_read_operation', 'read_arguments_denied',
]);

function unavailable(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

export function unwrap(result) {
  if (!record(result) || result.isError === true) throw unavailable('upstream_read_failed');
  if (record(result.structuredContent)) return result.structuredContent;
  const text = Array.isArray(result.content) && result.content.find(part =>
    part && part.type === 'text' && typeof part.text === 'string' && part.text.length <= 128 * 1024);
  if (!text) throw unavailable('upstream_response_unrecognized');
  try { return JSON.parse(text.text); } catch { throw unavailable('upstream_response_unrecognized'); }
}

export function verifyReadSchema(index, operation) {
  if (!record(index) || !Array.isArray(index.tools)) throw unavailable('read_schema_unavailable');
  const entries = index.tools.filter(tool => tool && tool.name === operation);
  const tool = entries.length === 1 && entries[0];
  const schema = tool && tool.schema && tool.schema.input;
  if (!tool || !tool.annotations || tool.annotations.readOnlyHint !== true
      || tool.annotations.destructiveHint === true || !record(schema)
      || schema.type !== 'object' || !record(schema.properties)
      || Object.keys(schema.properties).length !== 0
      || schema.required && (!Array.isArray(schema.required) || schema.required.length)
      || Object.keys(schema).some(key => !['type', 'properties', 'required', 'additionalProperties', 'title', 'description'].includes(key))) {
    throw unavailable('read_schema_changed');
  }
}

export function projectHealth(domain, tool, response) {
  if (!record(response) || response.success !== true || response.error
      || response.requires_confirmation === true) throw unavailable('upstream_read_failed');
  if (domain === 'network' && tool === 'read_health') {
    if (!Array.isArray(response.health_summary) || !response.health_summary.length
        || response.health_summary.length > 8) throw unavailable('health_response_unrecognized');
    const subsystems = response.health_summary.map(item => {
      if (!record(item) || !['wan', 'lan', 'wlan', 'vpn', 'www'].includes(item.subsystem)
          || !['ok', 'warning', 'error', 'unknown'].includes(item.status)) {
        throw unavailable('health_response_unrecognized');
      }
      const output = { subsystem: item.subsystem, status: item.status };
      for (const field of ['num_user', 'num_guest', 'num_iot', 'num_gw', 'num_sw', 'num_ap', 'num_sta']) {
        if (item[field] !== undefined) {
          if (item[field] !== null && !count(item[field])) throw unavailable('health_response_unrecognized');
          output[field] = item[field];
        }
      }
      return output;
    });
    if (new Set(subsystems.map(item => item.subsystem)).size !== subsystems.length) {
      throw unavailable('health_response_unrecognized');
    }
    return { domain, subsystems };
  }
  if (domain === 'network' && tool === 'read_system_health') {
    const info = response.system_info;
    if (!record(info) || !number(info.uptime)) throw unavailable('health_response_unrecognized');
    const output = { domain, uptimeSeconds: info.uptime };
    for (const field of ['num_devices', 'num_clients']) {
      if (info[field] !== undefined) {
        if (info[field] !== null && !count(info[field])) throw unavailable('health_response_unrecognized');
        output[field] = info[field];
      }
    }
    return output;
  }
  const data = response.data;
  if (!record(data)) throw unavailable('health_response_unrecognized');
  if (domain === 'protect' && tool === 'read_health') {
    const cpu = data.cpu;
    const memory = data.memory;
    const storage = data.storage;
    if (!record(cpu) || !number(cpu.average_load) || !number(cpu.temperature_c)
        || !record(memory) || !['available_bytes', 'free_bytes', 'total_bytes'].every(key => number(memory[key]))
        || !record(storage) || !['available_bytes', 'size_bytes', 'used_bytes'].every(key => number(storage[key]))
        || typeof data.is_updating !== 'boolean') throw unavailable('health_response_unrecognized');
    return {
      domain,
      cpu: { averageLoad: cpu.average_load, temperatureC: cpu.temperature_c },
      memory: { availableBytes: memory.available_bytes, freeBytes: memory.free_bytes, totalBytes: memory.total_bytes },
      storage: { availableBytes: storage.available_bytes, totalBytes: storage.size_bytes, usedBytes: storage.used_bytes },
      updating: data.is_updating,
    };
  }
  if (domain === 'protect' && tool === 'read_system_health') {
    const fields = ['camera_count', 'light_count', 'sensor_count', 'viewer_count', 'chime_count'];
    if (!fields.every(key => count(data[key])) || typeof data.is_updating !== 'boolean') {
      throw unavailable('health_response_unrecognized');
    }
    return { domain, updating: data.is_updating,
      deviceCounts: Object.fromEntries(fields.map(key => [key, data[key]])) };
  }
  throw unavailable('unknown_read_operation');
}

export function createFacade({ domain, invoke }) {
  const policy = Object.hasOwn(DOMAINS, domain) ? DOMAINS[domain] : null;
  if (!policy || typeof invoke !== 'function') throw unavailable('invalid_facade_configuration');
  return {
    listTools() {
      return Object.keys(policy.tools).map(name => ({
        name,
        description: `Read-only aggregate ${domain} ${name === 'read_health' ? 'health' : 'system health'}. No identifiers, raw output or mutations.`,
        inputSchema: { type: 'object', additionalProperties: false, properties: {} },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      }));
    },
    async callTool(name, args = {}) {
      if (!Object.hasOwn(policy.tools, name) || !record(args) || Object.keys(args).length) {
        throw unavailable('read_arguments_denied');
      }
      const operation = policy.tools[name];
      const index = unwrap(await invoke(policy.index, { name: operation, include_schemas: true }));
      verifyReadSchema(index, operation);
      const response = unwrap(await invoke(policy.execute, { tool: operation, arguments: {} }));
      return projectHealth(domain, name, response);
    },
  };
}

export function startStdio(facade, { input = process.stdin, output = process.stdout } = {}) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  async function dispatch(line) {
    let message;
    try { message = JSON.parse(line); } catch {
      output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }) + '\n');
      return;
    }
    if (!record(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }) + '\n');
      return;
    }
    if (message.id === undefined) return;
    let result;
    let error;
    try {
      if (message.method === 'initialize') {
        const requested = message.params && message.params.protocolVersion;
        result = { protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(requested)
          ? requested : '2025-11-25', capabilities: { tools: {} },
        serverInfo: { name: 'snfx-readonly-health', version: '1.0.0' } };
      } else if (message.method === 'ping') result = {};
      else if (message.method === 'tools/list') result = { tools: facade.listTools() };
      else if (message.method === 'tools/call') {
        const params = message.params;
        if (!record(params) || Object.keys(params).some(key => !['name', 'arguments', '_meta'].includes(key))) {
          throw unavailable('read_arguments_denied');
        }
        const value = await facade.callTool(params.name, params.arguments);
        result = { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: false };
      } else error = { code: -32601, message: 'Method unavailable' };
    } catch (cause) {
      result = { content: [{ type: 'text', text: JSON.stringify({
        status: 'unavailable', error: FAILURE_CODES.has(cause && cause.code) ? cause.code : 'upstream_read_unavailable',
      }) }], isError: true };
    }
    output.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...(error ? { error } : { result }) }) + '\n');
  }
  lines.on('line', line => {
    if (Buffer.byteLength(line) > 64 * 1024) {
      output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }) + '\n');
      return;
    }
    void dispatch(line).catch(() => {
      process.stderr.write('Read-only facade output failed\n');
      process.exitCode = 1;
    });
  });
  return lines;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  if (argv.length !== 4 || argv[0] !== '--domain' || argv[2] !== '--sdk-root' || !Object.hasOwn(DOMAINS, argv[1])) {
    throw unavailable('invalid_facade_configuration');
  }
  const url = new URL(env.SNFX_MCP_UPSTREAM_URL || '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw unavailable('invalid_upstream_configuration');
  }
  const require = createRequire(argv[3]);
  const { Client } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')).href);
  const { StreamableHTTPClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js')).href);
  startStdio(createFacade({
    domain: argv[1],
    async invoke(name, args) {
      const client = new Client({ name: 'snfx-verified-health-read', version: '1.0.0' });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        await client.connect(new StreamableHTTPClientTransport(url, {
          requestInit: { signal: controller.signal },
        }));
        return await client.callTool({ name, arguments: args }, undefined,
          { timeout: 10000, signal: controller.signal });
      } finally {
        clearTimeout(timer);
        await client.close();
      }
    },
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write('Read-only health facade configuration failed\n');
    process.exitCode = 1;
  });
}
