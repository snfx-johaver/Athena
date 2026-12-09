'use strict';

// Direct Chat sent every granted MCP tool schema in full on every turn: 40
// tools / 29.8 KB / ~6k prompt tokens on the live hub, which at ~100 tok/s CPU
// prefill outran the 60 s reverse proxy (HTTP 504 on a trivial prompt).
//
// The fix is size, not scope. Nothing is removed from the grant and nothing is
// inferred from the wording of the turn, so language, history length and an
// explicit full selection cannot change which tools exist. Heavy schemas are
// sent as names + `required` and disclosed, unexecuted, on first call.
//
// Run: node tests/direct-chat-tool-payload.js

const fs = require('fs');
const path = require('path');
const { buildDirectToolPayload, toCompactOpenAiTool, toOpenAiTool } = require('../lib/mcpClient');
const { filterMcpCatalogue, DIRECT_TOOL_DEFAULTS, DIRECT_TOOL_SELECTABLE } = require('../lib/capabilityProfiles');
const { runOpenAiToolLoop } = require('../lib/mcpToolLoop');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
const silent = { log() {}, warn() {}, error() {} };

const prose = 'Collects bounded, read-only evidence for one incident window. '.repeat(6);
const heavySchema = {
  type: 'object',
  title: 'Args',
  properties: {
    start: { type: 'string', description: prose },
    end: { type: 'string', description: prose },
    macs: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }], default: null, description: prose },
    mode: { type: 'string', enum: ['fast', 'full'], description: prose },
    max_events: { type: 'integer', default: 1000, description: prose },
  },
  required: ['start', 'end'],
};
const smallSchema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };

function catalogueOf(prefix, heavyCount, smallCount) {
  const tools = [];
  for (let i = 0; i < heavyCount; i++) tools.push({ name: `${prefix}__heavy_${i}`, description: prose, inputSchema: heavySchema });
  for (let i = 0; i < smallCount; i++) tools.push({ name: `${prefix}__small_${i}`, description: prose, inputSchema: smallSchema });
  return tools;
}

const tools = [...catalogueOf('network', 3, 10), ...catalogueOf('media', 1, 10), { name: 'ollama__list_models', description: 'List models' }];
const names = (list) => list.map((t) => t.function.name).sort();

console.log('\nDirect Chat tool payload\n');

// --- size -------------------------------------------------------------------
const full = Buffer.byteLength(JSON.stringify(tools.map(toOpenAiTool)), 'utf8');
const built = buildDirectToolPayload(tools);
const small = Buffer.byteLength(JSON.stringify(built.tools), 'utf8');
ok(small < full * 0.25, 'the payload is under a quarter of the full serialisation', `${small} vs ${full}`);

// --- nothing is dropped, whatever the turn says -----------------------------
ok(JSON.stringify(names(built.tools)) === JSON.stringify(names(tools.map(toOpenAiTool))),
  'every granted tool is still sent (same names, same count)');
const again = buildDirectToolPayload(tools);
ok(JSON.stringify(again.tools) === JSON.stringify(built.tools),
  'the payload takes no turn text or history: identical for any prompt, language or follow-up depth');
ok(JSON.stringify(buildDirectToolPayload([...tools].reverse()).tools) === JSON.stringify(built.tools),
  'tool payload order is stable regardless of catalogue order');
ok(built.tools.every((t) => t.function.parameters && t.function.parameters.type === 'object'),
  'every tool keeps an object parameters schema (Ollama rejects tools without one)');

// --- the contract of a compact tool -----------------------------------------
const compact = toCompactOpenAiTool({ name: 'x__y', description: prose, inputSchema: heavySchema }).function.parameters;
ok(JSON.stringify(compact.required) === JSON.stringify(['start', 'end']), 'required arguments are preserved');
ok(JSON.stringify(compact.properties.mode.enum) === JSON.stringify(['fast', 'full'])
  && compact.properties.max_events.type === 'integer'
  && compact.properties.macs.anyOf.length === 2
  && Object.keys(compact.properties).length === 5,
  'types, enums, unions and every property name survive compaction');
ok(!('title' in compact) && compact.properties.start.description.length <= 80,
  'only prose is trimmed');

// --- semantic preservation: literal data and name maps are never rewritten ---
const longText = 'x'.repeat(200);
const literalSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  title: 'drop me',
  properties: {
    title: { type: 'string', title: 'drop', description: longText },
    mode: { enum: [{ title: 'keep', description: longText, examples: [1] }, 'plain'], default: { title: 'keep', description: longText } },
    fixed: { const: { examples: [1, 2], description: longText } },
    nested: { type: 'object', properties: { examples: { type: 'array', items: { type: 'string', title: 'drop' } } }, required: ['examples'] },
  },
  patternProperties: { '^x-': { type: 'string', title: 'drop' } },
  $defs: { title: { type: 'integer', examples: [3] } },
  dependentSchemas: { title: { required: ['mode'] } },
  required: ['title'],
};
const compactLit = toCompactOpenAiTool({ name: 'a__b', description: 'd', inputSchema: JSON.parse(JSON.stringify(literalSchema)) }).function.parameters;
ok(JSON.stringify(compactLit.properties.mode.enum) === JSON.stringify(literalSchema.properties.mode.enum)
  && JSON.stringify(compactLit.properties.mode.default) === JSON.stringify(literalSchema.properties.mode.default)
  && JSON.stringify(compactLit.properties.fixed.const) === JSON.stringify(literalSchema.properties.fixed.const),
'enum, default and const literals are byte-identical after compaction');
ok('title' in compactLit.properties && 'title' in compactLit.$defs && 'title' in compactLit.dependentSchemas
  && 'examples' in compactLit.properties.nested.properties && compactLit.required[0] === 'title',
'a property, $defs entry or dependent schema NAMED title/examples is kept');
ok(!('title' in compactLit.properties.title) && !('title' in compactLit) && !('examples' in compactLit.$defs.title)
  && !('title' in compactLit.patternProperties['^x-']) && !('title' in compactLit.properties.nested.properties.examples.items),
'annotation keywords are dropped at schema positions, including nested items and pattern schemas');
ok(compactLit.$schema === literalSchema.$schema, 'the $schema dialect is preserved');
ok(JSON.stringify(compactLit.required) === JSON.stringify(literalSchema.required)
  && JSON.stringify(compactLit.dependentSchemas.title.required) === '["mode"]',
'required lists are untouched');
{
  const mutated = JSON.parse(JSON.stringify(literalSchema.properties.mode.enum));
  mutated[0].title = undefined;
  ok(JSON.stringify(mutated) !== JSON.stringify(compactLit.properties.mode.enum),
    'control: a compactor that recursed into enum literals would be detected');
}

// --- names-only stubs; full definition held for disclosure -------------------
const stubFn = built.tools.find((t) => t.function.name === 'network__heavy_0').function;
ok(Object.keys(stubFn).sort().join() === 'name,parameters' && JSON.stringify(stubFn.parameters) === '{"type":"object","properties":{}}',
  'an argument-taking tool is sent as its exact name with an empty parameter object');
ok(JSON.stringify(built.deferred.get('network__heavy_0').parameters.required) === '["start","end"]'
  && Object.keys(built.deferred.get('network__heavy_0').parameters.properties).length === 5,
'its full compact definition, with required and every argument, is held for disclosure');
ok(built.deferred.size === 24 && !built.deferred.has('ollama__list_models'),
  'every argument-taking tool is deferred; a no-argument tool has nothing to disclose');
const payloadBytes = Buffer.byteLength(JSON.stringify(built.tools), 'utf8');
ok(payloadBytes < tools.length * 130, 'the sent payload is bounded per tool and independent of schema size', String(payloadBytes));
// --- scope is still the grant's: filterMcpCatalogue decides, not the payload --
const hub = { ok: true, tools: [...tools, { name: 'whatsapp__send_message', description: 'send', inputSchema: smallSchema }], routes: {} };
for (const t of hub.tools) hub.routes[t.name] = { id: 'hub' };
const granted = filterMcpCatalogue(hub, DIRECT_TOOL_DEFAULTS);
const grantedPayload = buildDirectToolPayload(granted.tools);
ok(!names(grantedPayload.tools).includes('whatsapp__send_message'),
  'a tool outside the grant never enters the payload');
const selectable = filterMcpCatalogue(hub, DIRECT_TOOL_SELECTABLE);
ok(JSON.stringify(names(buildDirectToolPayload(selectable.tools).tools))
  === JSON.stringify(names(selectable.tools.map(toOpenAiTool))),
'an explicit full selection yields exactly its own granted names');

// --- execution through the real tool loop -----------------------------------
function toolCallStream(name, args, id) {
  return [
    `data: {"choices":[{"index":0,"delta":{"content":"","tool_calls":[{"id":"${id}","index":0,"type":"function","function":{"name":"${name}","arguments":${JSON.stringify(args)}}}]},"finish_reason":null}]}\n\n`,
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  ].join('');
}
function textStream(text) {
  return [
    `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}},"finish_reason":null}]}\n\n`,
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ].join('');
}
const upstream = (body) => ({ ok: true, status: 200, label: 't', chunks: (async function* () { yield body; })() });

async function drive(script, { payload, routes, history = [] }) {
  const executed = [];
  const sent = [];
  let n = 0;
  const outcome = await runOpenAiToolLoop({
    messages: [...history, { role: 'user', content: 'Controleer mijn wifi' }],
    tools: payload.tools,
    deferredSchemas: payload.deferred,
    routes,
    requestUpstream: async ({ messages, tools: sentTools }) => {
      sent.push({ messages, tools: sentTools });
      const next = script[Math.min(n, script.length - 1)];
      n += 1;
      return upstream(next);
    },
    write() {},
    callTool: async (server, name, args) => { executed.push({ name, args }); return { ok: true, isError: false, text: 'done' }; },
    logger: silent,
  });
  return { executed, sent, outcome };
}

(async () => {
  const routes = Object.fromEntries(tools.map((t) => [t.name, { id: 'hub' }]));
  const args = '{"start":"2026-01-01T00:00:00Z","end":"2026-01-02T00:00:00Z"}';

  // a non-English, uncued read on a deferred tool: disclosed first, executed on the retry
  let r = await drive([toolCallStream('network__heavy_0', args, 'c1'), toolCallStream('network__heavy_0', args, 'c2'), textStream('klaar')],
    { payload: buildDirectToolPayload(tools), routes });
  ok(r.executed.length === 1 && r.executed[0].name === 'network__heavy_0' && r.executed[0].args.start === '2026-01-01T00:00:00Z',
    'a deferred tool is not run on first call and runs exactly once, with the model\'s arguments, on the retry');
  const disclosure = r.sent[1].messages.find((m) => m.role === 'tool');
  ok(disclosure && /NOT run/.test(disclosure.content) && /"enum":\["fast","full"\]/.test(disclosure.content),
    'the first call returns the full definition to the model instead of running');
  const toolOf = (round, name) => r.sent[round].tools.find((t) => t.function.name === name).function;
  ok(JSON.stringify(toolOf(0, 'network__heavy_0').parameters) === '{"type":"object","properties":{}}'
    && JSON.stringify(toolOf(1, 'network__heavy_0').parameters) === JSON.stringify(built.deferred.get('network__heavy_0').parameters)
    && JSON.stringify(toolOf(1, 'network__heavy_0').parameters.required) === '["start","end"]',
  'after disclosure the NEXT model round offers that tool with its full definition');
  ok(JSON.stringify(toolOf(1, 'network__heavy_1').parameters) === '{"type":"object","properties":{}}'
    && JSON.stringify(toolOf(1, 'media__heavy_0').parameters) === '{"type":"object","properties":{}}',
  'every other tool is still a name-only stub on that round');
  ok(r.sent[0].tools !== r.sent[1].tools && JSON.stringify(r.sent[0].tools.map((t) => t.function.name)) === JSON.stringify(r.sent[1].tools.map((t) => t.function.name)),
    'promotion replaces the definition in place: same tools, same order');
  ok(Object.keys(toolOf(1, 'ollama__list_models')).join() === 'name,parameters', 'an undisclosed tool is not promoted');
  ok(r.sent.length === 3 && r.sent.every((s) => s.tools.length === tools.length),
    'the full tool list is offered on every round');
  ok(r.outcome && r.outcome.ok === true && r.outcome.reason === 'complete', 'the loop ends complete after disclosure and execution', JSON.stringify(r.outcome));

  // two same-name calls in ONE batch: disclose only, never execute before the model has seen the schema
  const twoCalls = ['c1', 'c2'].map((id, i) => `{\"id\":\"${id}\",\"index\":${i},\"type\":\"function\",\"function\":{\"name\":\"network__heavy_0\",\"arguments\":${JSON.stringify(args)}}}`).join(',');
  const batch = `data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"\",\"tool_calls\":[${twoCalls}]},\"finish_reason\":null}]}\n\ndata: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n`;
  r = await drive([batch, toolCallStream('network__heavy_0', args, 'c3'), textStream('klaar')], { payload: buildDirectToolPayload(tools), routes });
  ok(r.executed.length === 1 && r.sent.length === 3 && r.outcome.reason === 'complete',
    'two same-name calls in one batch both disclose; only the later round executes (once)', JSON.stringify({ n: r.executed.length, sent: r.sent.length, o: r.outcome }));

  // the instruction teaching the disclosure protocol appears only on deferred turns
  const { withMcpToolInstructions, MCP_DEFERRED_TOOL_INSTRUCTIONS } = require('../lib/mcpToolLoop');
  const plain = withMcpToolInstructions([{ role: 'user', content: 'hi' }], {});
  const deferredTurn = withMcpToolInstructions([{ role: 'user', content: 'hi' }], { deferredTools: true });
  const includesDeferred = messages => messages.some(message =>
    message.content.includes(MCP_DEFERRED_TOOL_INSTRUCTIONS));
  ok(!includesDeferred(plain) && includesDeferred(deferredTurn)
    && /\{\}/.test(MCP_DEFERRED_TOOL_INSTRUCTIONS) && /not run/.test(MCP_DEFERRED_TOOL_INSTRUCTIONS),
  'the call-with-{} disclosure instruction is added only on deferred turns');
  ok(/deferredTools: !!\(directPayload && directPayload\.deferred\.size\)/.test(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')),
    'server.js passes deferredTools only when something was deferred');

  // a model that discloses forever is still stopped by the unchanged iteration cap
  const { MCP_MAX_TOOL_ITERATIONS } = require('../lib/mcpToolLoop');
  r = await drive([toolCallStream('network__heavy_0', '{}', 'c1'), toolCallStream('network__heavy_1', '{}', 'c2')], { payload: buildDirectToolPayload(tools), routes });
  ok(r.executed.length === MCP_MAX_TOOL_ITERATIONS - 2
    && r.executed.every((e) => e.name === 'network__heavy_1')
    && r.sent.length === MCP_MAX_TOOL_ITERATIONS + 1
    && r.sent.at(-1).tools === null
    && r.outcome.ok === false && r.outcome.reason === 'max_iterations'
    && r.outcome.iterations === MCP_MAX_TOOL_ITERATIONS,
    'each name runs only after its own disclosure round, and the loop still stops at the iteration cap', JSON.stringify({ n: r.executed.length, sent: r.sent.length, o: r.outcome }));
  // a no-argument tool is called immediately, no extra round
  r = await drive([toolCallStream('ollama__list_models', '{}', 'c1'), textStream('ok')], { payload: buildDirectToolPayload(tools), routes });
  ok(r.executed.length === 1 && r.sent.length === 2, 'a no-argument tool runs on its first call');

  // a tool the grant never contained is still refused
  r = await drive([toolCallStream('whatsapp__send_message', '{"name":"a"}', 'c1'), textStream('no')], { payload: buildDirectToolPayload(tools), routes });
  ok(r.executed.length === 0, 'a tool outside routes is refused and nothing runs');

  // long history does not alter the tools the model is offered
  const history = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `turn ${i}` }));
  r = await drive([textStream('hoi')], { payload: buildDirectToolPayload(tools), routes, history });
  ok(r.sent[0].tools.length === tools.length, 'more than three prior turns still offer every granted tool');

  // the loop with no deferred map (required/telemetry path) behaves as before
  r = await drive([toolCallStream('network__heavy_0', args, 'c1'), textStream('ok')],
    { payload: { tools: tools.map(toOpenAiTool), deferred: null }, routes });
  ok(r.executed.length === 1 && r.sent.length === 2, 'without a deferred map a heavy tool runs on its first call');

  // --- failure controls: the checks above must be capable of failing -------
  const lossy = { tools: built.tools.slice(1), deferred: built.deferred };
  ok(JSON.stringify(names(lossy.tools)) !== JSON.stringify(names(tools.map(toOpenAiTool))),
    'control: a payload that silently drops a tool is detected by the name check');
  const noRequired = JSON.parse(JSON.stringify(built.tools));
  delete noRequired[0].function.parameters.required;
  ok(JSON.stringify(noRequired[0].function.parameters.required) !== JSON.stringify(['start', 'end']),
    'control: a stub that loses required is detected');
  r = await drive([toolCallStream('network__heavy_0', args, 'c1'), textStream('ok')],
    { payload: buildDirectToolPayload(tools), routes });
  ok(r.executed.length === 0, 'control: with deferral on, a single heavy call executes nothing (an always-run loop would fail this)');

  // --- wiring ----------------------------------------------------------------
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok(/buildDirectToolPayload\(catalogue\.tools\)/.test(server)
    && /toolRequirement\.mode !== 'required'/.test(server)
    && /deferredSchemas: directPayload \? directPayload\.deferred : null/.test(server),
  'server.js sends the compact payload, passes deferred schemas to the loop, and leaves required-telemetry turns whole');
  ok(!/narrowAmbientDirectProfiles|X-SNFX-MCP-Tool-Scope/.test(server), 'no keyword gate remains in the chat handler');

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})();
