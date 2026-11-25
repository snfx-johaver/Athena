import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '/app/dist/config.js';
import { readServiceCredential } from '/app/dist/serviceBearer.js';

const timer = setTimeout(() => {
  console.error('MCP catalogue probe exceeded its deadline');
  process.exit(1);
}, 24000);
let client;
try {
  const config = loadConfig('/config/hub.json');
  const name = process.argv[2];
  const hub = name === '__hub';
  const spec = hub
    ? { name: 'hub', url: 'http://127.0.0.1:10550', transport: 'http',
      bearerTokenFile: process.env.MCP_AUTH_FILE }
    : config.upstreams.find(upstream => upstream.name === name && upstream.enabled);
  assert(spec, 'Unknown or disabled MCP probe target');
  const credential = spec.bearerTokenFile ? readServiceCredential(spec.bearerTokenFile) : null;
  const requestInit = credential
    ? { headers: { Authorization: `Bearer ${credential.token}` }, redirect: 'error' }
    : undefined;
  if (hub) {
    const response = await fetch(`${spec.url}/healthz`, {
      ...requestInit, signal: AbortSignal.timeout(4000),
    });
    assert.equal(response.status, 200, 'Authenticated hub health request failed');
    const health = await response.json();
    assert(health.status === 'ok' && Number.isInteger(health.upstreamsTotal)
      && health.upstreamsTotal > 0 && health.upstreamsReady === health.upstreamsTotal,
    'Hub reports invalid or incomplete upstream readiness');
  }
  const endpoint = new URL(`${spec.url.replace(/\/+$/, '')}/${spec.transport === 'http' ? 'mcp' : 'sse'}`);
  const transport = spec.transport === 'http'
    ? new StreamableHTTPClientTransport(endpoint, { requestInit })
    : new SSEClientTransport(endpoint, { requestInit });
  client = new Client({ name: 'deployment-catalogue-health', version: '1' });
  await client.connect(transport);
  const result = await client.listTools();
  assert(Array.isArray(result.tools) && result.tools.length > 0
    && result.tools.every(tool => typeof tool.name === 'string' && tool.name.length > 0),
  'MCP server returned an invalid or empty tool catalogue');
  const names = result.tools.map(tool => tool.name).sort();
  console.log(JSON.stringify({ target: spec.name, tools: names.length,
    catalogueHash: createHash('sha256').update(JSON.stringify(names)).digest('hex') }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client?.close();
  clearTimeout(timer);
}
