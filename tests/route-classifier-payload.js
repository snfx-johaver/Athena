'use strict';
// Executes the real classifyMcpTurn (extracted from server.js) against a fake
// upstream, to pin what the /api/ai/route classifier sends and how it maps the
// model's choice back onto capability profiles.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { filterMcpCatalogue, DIRECT_TOOL_SELECTABLE } = require('../lib/capabilityProfiles');
const { toOpenAiTool, toRoutingOpenAiTool } = require('../lib/mcpClient');
const { createSseLineReader, createToolCallAccumulator } = require('../lib/mcpToolLoop');

let passed = 0;
let failed = 0;
function ok(cond, name, detail) {
  if (cond) { passed++; console.log('  ok  ' + name); } else { failed++; console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8').replace(/\r\n/g, '\n');
const start = server.indexOf('async function classifyMcpTurn(');
const end = server.indexOf('\nasync function classifyHomeAssistantTurn', start);
assert.ok(start > 0 && end > start, 'classifyMcpTurn source not found');

const bigSchema = {
  type: 'object',
  properties: { site: { type: 'string', description: 'x'.repeat(400) }, limit: { type: 'integer' } },
  required: ['site'],
};
const catalogue = {
  ok: true,
  tools: [
    { name: 'network__get_health', description: 'Read UniFi Network health. ' + 'long '.repeat(80), inputSchema: bigSchema },
    { name: 'network__list_clients', description: 'List clients', inputSchema: bigSchema },
    { name: 'protect__list_cameras', description: 'List cameras', inputSchema: { type: 'object', properties: {} } },
    { name: 'media__search_movies', description: 'Search media. ' + 'long '.repeat(80), inputSchema: bigSchema },
    { name: 'signal__status', description: 'Signal status', inputSchema: { type: 'object', properties: {} } },
    { name: 'github__create_issue', description: 'Outside the selectable set', inputSchema: bigSchema },
  ],
  routes: {},
};
for (const tool of catalogue.tools) catalogue.routes[tool.name] = { name: 'hub', url: 'http://hub.invalid' };

function streamOf(...names) {
  const calls = names.map((name, index) => ({ index, id: 'c' + index, function: { name, arguments: '{}' } }));
  return 'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n';
}

function build(upstreamImpl, overrides = {}) {
  const sent = [];
  const toRouting = overrides.toRoutingOpenAiTool || toRoutingOpenAiTool;
  const fn = vm.runInNewContext(
    server.slice(start, end) + '\nclassifyMcpTurn',
    {
      filterMcpCatalogue,
      DIRECT_TOOL_SELECTABLE,
      toOpenAiMcpTool: toOpenAiTool,
      toRoutingOpenAiTool: toRouting,
      createSseLineReader,
      createToolCallAccumulator,
      mcpUpstreamRequest: async (_provider, options) => {
        sent.push(options);
        return upstreamImpl(options);
      },
    },
  );
  return { fn, sent };
}

(async () => {
  const chunksOf = (text) => ({ ok: true, chunks: (async function* g() { yield text; })() });

  // the classifier request carries every selectable tool by exact name, no schema/description
  {
    const { fn, sent } = build(() => chunksOf(streamOf('media__search_movies')));
    const decision = await fn('local', 'qwen3:8b', 'Search media', {}, catalogue, new AbortController().signal);
    const tools = sent[0].tools;
    const names = tools.map((t) => t.function.name);
    ok(JSON.stringify(names) === JSON.stringify(['media__search_movies', 'signal__status']),
      'every selectable tool is offered, by exact name, and ungranted tools are not', names.join(','));
    ok(tools.every((t) => t.function.description === undefined
        && JSON.stringify(t.function.parameters) === '{"type":"object","properties":{}}'),
      'routing tools carry neither description nor argument schema');
    const full = Buffer.byteLength(JSON.stringify(filterMcpCatalogue(catalogue, DIRECT_TOOL_SELECTABLE).tools.map(toOpenAiTool)), 'utf8');
    const stub = Buffer.byteLength(JSON.stringify(tools), 'utf8');
    ok(stub < full / 4, 'routing payload is a fraction of the full definitions', stub + ' vs ' + full);
    ok(decision.route === 'mcp' && decision.capabilityProfiles.join() === 'media-read'
        && decision.toolNames.join() === 'media__search_movies',
      'the chosen name still maps onto its capability profile', JSON.stringify(decision));
    ok(/name only/.test(sent[0].messages[0].content) && /\{\}/.test(sent[0].messages[0].content),
      'the instruction says tools are name-only and to call with {}');
    ok(sent[0].routingOnly === true, 'still a routing-only request');
  }

  // outcomes that must not widen the grant
  {
    const cases = [
      ['unknown tool name', streamOf('made_up__tool'), 'agent'],
      ['tool outside the selectable set', streamOf('github__create_issue'), 'agent'],
      ['retired UniFi Network hub tool', streamOf('network__get_health'), 'agent'],
      ['retired UniFi Protect hub tool', streamOf('protect__list_cameras'), 'agent'],
      ['no tool call', 'data: {"choices":[{"delta":{"content":"NO_MCP_TOOL"}}]}\n\ndata: [DONE]\n\n', 'agent'],
    ];
    for (const [label, body, route] of cases) {
      const { fn } = build(() => chunksOf(body));
      const d = await fn('local', 'qwen3:8b', 'x', {}, catalogue, new AbortController().signal);
      ok(d.route === route && d.capabilityProfiles.length === 0, 'classifier ' + label + ' routes to the agent with no profiles', JSON.stringify(d));
    }
    const { fn } = build(() => ({ ok: false, chunks: null }));
    const d = await fn('local', 'qwen3:8b', 'x', {}, catalogue, new AbortController().signal);
    ok(d.route === 'agent' && d.capabilityProfiles.length === 0, 'upstream failure still falls back to the agent');
  }

  // several selections keep every profile
  {
    const { fn } = build(() => chunksOf(streamOf('media__search_movies', 'signal__status')));
    const d = await fn('local', 'qwen3:8b', 'x', {}, catalogue, new AbortController().signal);
    ok(d.capabilityProfiles.slice().sort().join() === 'communications-read,media-read', 'multiple chosen tools keep each profile', JSON.stringify(d));
  }

  // negative control: the old full-definition serialisation is detected by the size check
  {
    const { fn, sent } = build(() => chunksOf(streamOf('media__search_movies')), { toRoutingOpenAiTool: toOpenAiTool });
    await fn('local', 'qwen3:8b', 'x', {}, catalogue, new AbortController().signal);
    const stub = Buffer.byteLength(JSON.stringify(sent[0].tools), 'utf8');
    const full = Buffer.byteLength(JSON.stringify(filterMcpCatalogue(catalogue, DIRECT_TOOL_SELECTABLE).tools.map(toOpenAiTool)), 'utf8');
    ok(!(stub < full / 4), 'control: serialising full definitions would fail the size assertion');
    ok(sent[0].tools.some((t) => t.function.description), 'control: full definitions would carry descriptions');
  }

  // server wiring is the helper, not the full serialiser
  ok(/tools: routingTools\.map\(toRoutingOpenAiTool\)/.test(server) && !/tools: routingTools\.map\(toOpenAiMcpTool\)/.test(server),
    'server routes through toRoutingOpenAiTool');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
