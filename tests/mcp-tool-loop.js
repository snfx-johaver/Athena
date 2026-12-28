'use strict';

// Regression probe for the MCP tool loop.
//
// ---------------------------------------------------------------------------
// WHAT THIS GUARDS, AND WHY IT IS A TEST RATHER THAN A CODE READ
// ---------------------------------------------------------------------------
// Four failure modes have to leave chat WORKING: the hub unreachable, the hub
// slow, the hub returning garbage, and a tool returning an error. All four are
// easy to get right by inspection and easy to get wrong in fact, because the
// difference lives in control flow that only executes when something is broken
// — which is precisely the path nobody exercises by using the feature.
//
// "I read the code and it looks right" is a different instrument from "I ran
// it", and only one of them can fail. So the loop takes its transport by
// injection and every branch below is driven by a fake: no hub, no model, no
// network, deterministic.
//
// ---------------------------------------------------------------------------
// THE CAP IS A SAFETY PROPERTY, NOT A TIDINESS ONE
// ---------------------------------------------------------------------------
// A model can loop — ask for the same tool forever, or ping-pong between two.
// Unbounded, that is a request that never ends while repeatedly executing real
// actions: this hub fronts 34 WhatsApp tools and 8 Signal tools that send
// messages as the owner, 61 that reconfigure his network, and 18 that are his
// cameras. So the bound is asserted as an exact count of upstream requests, not
// as "it terminated".
//
// And it must be VISIBLE. A cap that silently truncates produces an answer that
// just stops being about the question, with nothing on screen to say why.
//
// ---------------------------------------------------------------------------
// SCOPE IS A SERVER-SIDE FACT
// ---------------------------------------------------------------------------
// The owner chose to expose every tool. That decides WHICH SERVERS are offered;
// it does not mean the model may name anything it likes. A tool that was not in
// the catalogue we sent is refused here, and the refusal is fed back as text so
// the model has to account for it.
//
// Run: node tests/mcp-tool-loop.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Module = require('module');
const { execFileSync } = require('child_process');
const { createChatStreamParser } = require('../public/js/frost/chatStream');
const {
  responsePolicyDetailsMessage,
  withResponsePolicyDetails,
} = require('../lib/aiResponsePolicy');
const root = path.join(__dirname, '..');
const sourceAtRef = file => process.env.MCP_TOOL_LOOP_REF
  ? execFileSync('git', ['show', `${process.env.MCP_TOOL_LOOP_REF}:${file}`], { cwd: root, encoding: 'utf8' })
  : fs.readFileSync(path.join(root, file), 'utf8');
const loopModule = new Module(path.join(root, 'lib', 'mcpToolLoop.js'), module);
loopModule.filename = path.join(root, 'lib', 'mcpToolLoop.js');
loopModule.paths = Module._nodeModulePaths(path.join(root, 'lib'));
loopModule._compile(sourceAtRef('lib/mcpToolLoop.js'), loopModule.filename);
const {
  MCP_MAX_TOOL_ITERATIONS,
  MCP_TOOL_INSTRUCTIONS,
  executeToolCalls,
  homeAssistantControlRequirement,
  resolveMcpUserName,
  runOpenAiToolLoop,
  withMcpToolInstructions,
} = loopModule.exports;

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const silent = { log() {}, warn() {}, error() {} };

console.log('\nMCP tool loop\n');

const instructed = withMcpToolInstructions([
  { role: 'system', content: 'base' },
  { role: 'user', content: 'turn on the lights' },
]);
ok(instructed.length === 3 && instructed[1].role === 'system'
  && instructed[1].content === MCP_TOOL_INSTRUCTIONS,
  'stable MCP instructions follow the existing system prompt');
ok(instructed[2].role === 'user' && instructed[2].content === 'turn on the lights'
  && !instructed.some(message => message.role === 'system' && !message.content.trim()),
  'empty dynamic MCP context is omitted while the user turn and stable instructions remain');
ok(/homeassistant__call_service_tool/.test(MCP_TOOL_INSTRUCTIONS)
  && /turn_on or turn_off/.test(MCP_TOOL_INSTRUCTIONS)
  && /data\.entity_id/.test(MCP_TOOL_INSTRUCTIONS)
  && /data\.color_name/.test(MCP_TOOL_INSTRUCTIONS)
  && /list the real light entity IDs/.test(MCP_TOOL_INSTRUCTIONS)
  && /instead of calling entities one by one/.test(MCP_TOOL_INSTRUCTIONS)
  && /Never invent entity IDs/.test(MCP_TOOL_INSTRUCTIONS)
  && /If no configured display name is supplied, never infer or invent a person name/.test(MCP_TOOL_INSTRUCTIONS)
  && /explicitly verifies the new state/.test(MCP_TOOL_INSTRUCTIONS),
  'generic light control uses the all-lights Home Assistant service without invented IDs');

const personal = withMcpToolInstructions([
  { role: 'user', content: 'turn off the lights in my office' },
], { userName: 'joris@example.com' });
ok(personal[0].content === MCP_TOOL_INSTRUCTIONS
  && /Office Joris/.test(personal[1].content) && /my office/.test(personal[1].content)
  && personal[2].role === 'user',
  'personal MCP context follows stable instructions and precedes the current user turn');
const constrainedMcpMessages = withResponsePolicyDetails(
  withResponsePolicyDetails(withMcpToolInstructions([
    { role: 'system', content: 'stable response policy' },
    { role: 'user', content: 'earlier turn' },
    { role: 'assistant', content: 'earlier answer' },
    { role: 'system', content: 'dynamic session context' },
    { role: 'user', content: 'current request' },
  ], {
    toolRequirement: { capability: 'message-read' },
    deferredTools: true,
  }), responsePolicyDetailsMessage('Draft exactly "Meet at noon."')),
  responsePolicyDetailsMessage('Summarize in exactly two sentences.')
);
const constrainedSystemMessages = constrainedMcpMessages
  .filter(message => message.role === 'system')
  .map(message => message.content);
ok(constrainedSystemMessages.some(content => content === 'Required literal output: "Meet at noon."')
  && constrainedSystemMessages.some(content => content === 'Required sentence count: 2.')
  && constrainedMcpMessages.at(-1).role === 'user',
  'MCP tool and response contracts remain system messages before the current user turn');
ok(resolveMcpUserName('admin', { msAllowedEmail: 'joris@example.com' }) === 'Joris',
  'generic local usernames fall back to the configured owner identity');
ok(resolveMcpUserName('alex.smith@example.com', {}) === 'Alex',
  'personal Home Assistant context is derived dynamically for other signed-in users');
ok(homeAssistantControlRequirement('turn off the lights in my office').state === 'off',
  'an explicit off request creates an off verification requirement');
ok(homeAssistantControlRequirement('no I asked to turn them off not on').state === 'off',
  'a corrective off request cannot be reversed by the trailing word on');
ok(homeAssistantControlRequirement('set the office lights to 100% brightness').brightness === 100,
  'a brightness request requires an on-state receipt with measured brightness');
ok(homeAssistantControlRequirement('set the lights on my office to red').color === 'red',
  'a named light colour creates an on-state receipt with measured colour');
ok(homeAssistantControlRequirement('turn off the red office lights').color === null,
  'a colour describing the target is not mistaken for a requested colour change');

// --- fixtures ---------------------------------------------------------------

function toolCallStream(name, args, id) {
  return [
    `data: {"choices":[{"index":0,"delta":{"content":"","tool_calls":[{"id":"${id || 'call_1'}","index":0,"type":"function","function":{"name":"${name}","arguments":${JSON.stringify(args)}}}]},"finish_reason":null}]}\n\n`,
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

function upstreamOk(body) {
  return { ok: true, status: 200, label: 'test', chunks: (async function* () { yield body; })() };
}

function completionEvent(delta, finishReason = null, message) {
  return 'data: ' + JSON.stringify({
    choices: [{ index: 0, delta, finish_reason: finishReason, ...(message ? { message } : {}) }],
  }) + '\n\n';
}

// A recorder for everything the loop writes to the client, plus the messages it
// sent upstream on each pass.
function harness(responses, options = {}) {
  const written = [];
  const sentMessages = [];
  const sentTools = [];
  let calls = 0;
  const requestUpstream = async ({ messages, tools }) => {
    sentMessages.push(messages);
    sentTools.push(tools);
    const response = responses[Math.min(calls, responses.length - 1)];
    calls += 1;
    return typeof response === 'function' ? response() : response;
  };
  return {
    written,
    sentMessages,
    sentTools,
    upstreamCalls: () => calls,
    run: (extra = {}) => runOpenAiToolLoop({
      messages: [{ role: 'user', content: 'go' }],
      tools: options.tools !== undefined ? options.tools : [{ type: 'function', function: { name: 'homeassistant__get_version' } }],
      routes: options.routes !== undefined ? options.routes : { homeassistant__get_version: { id: 'hub', url: 'http://hub/mcp' } },
      requestUpstream,
      write: (t) => written.push(t),
      callTool: options.callTool || (async () => ({ ok: true, isError: false, text: '2026.9.2' })),
      logger: silent,
      ...extra,
    }),
    text: () => written
      .filter((w) => w.startsWith('data: ') && !w.includes('[DONE]'))
      .map((w) => { try { return JSON.parse(w.slice(6)).choices[0].delta.content || ''; } catch (e) { return ''; } })
      .join(''),
  };
}

// ---------------------------------------------------------------------------
// The happy path, matching the live end-to-end measurement
// ---------------------------------------------------------------------------
// Verified against the real hub and the then-configured local reasoning model while building this:
// "Which version of Home Assistant am I running?" -> homeassistant__get_version
// -> "2026.9.2" -> finish_reason stop -> a prose answer naming the version.
(async () => {
  {
    const afterTool = body => harness([
      upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
      upstreamOk(body),
    ]);
    const message = afterTool(completionEvent(undefined, 'stop', { content: 'Measured version 2026.9.2.' })
      + 'data: [DONE]\n\n');
    ok((await message.run()).ok && message.text() === 'Measured version 2026.9.2.',
      'CONTRACT: post-tool message.content is preserved rather than mislabeled empty');
    const messageFrame = JSON.parse(message.written.find(frame => frame.includes('Measured version')).slice(6));
    ok(messageFrame.snfxModelDelta !== true, 'a completed message is not a model delta');
    const both = afterTool(completionEvent({ content: 'Measured version.' })
      + completionEvent(undefined, 'stop', { content: 'Measured version.' }) + 'data: [DONE]\n\n');
    ok((await both.run()).ok && both.text() === 'Measured version.',
      'final message.content cannot duplicate already streamed deltas');
    const deltaFrame = JSON.parse(both.written.find(frame => frame.includes('Measured version')).slice(6));
    ok(deltaFrame.snfxModelDelta === true, 'upstream model deltas retain their provenance');

    const logs = [];
    const reasoning = afterTool(completionEvent({
      reasoning: 'PRIVATE_REASONING', reasoning_content: 'PRIVATE_REASONING',
      PRIVATE_KEY: 'PRIVATE_VALUE',
    }, 'stop') + 'data: [DONE]\n\n');
    const reasoned = await reasoning.run({
      requestId: 'synthetic-request',
      logger: { log: value => logs.push(value), warn() {}, error() {} },
    });
    ok(!reasoned.ok && reasoned.reason === 'empty_response' && reasoning.upstreamCalls() === 2
      && reasoning.text() === '',
    'CONTRACT: reasoning-only synthesis stays empty without exposing reasoning or retrying tools');
    const metadata = logs.filter(value => value.startsWith('[MCP] stream round: '))
      .map(value => JSON.parse(value.slice('[MCP] stream round: '.length))).at(-1);
    ok(metadata?.hasReasoning && !metadata.hasContent && metadata.sawDone
      && metadata.finishReason === 'stop' && metadata.requestId === 'synthetic-request'
      && metadata.deltaKeys.includes('other') && !logs.join('').includes('PRIVATE_'),
    'round diagnostics retain bounded protocol metadata, not prompt/reasoning/output or arbitrary key names');

    const failures = [
      ['upstream-error', 'data: {"error":{"message":"PRIVATE_UPSTREAM_ERROR"}}\n\ndata: [DONE]\n\n', 'upstream_error'],
      ['visible-length', completionEvent({ content: 'Incomplete answer' }, 'length') + 'data: [DONE]\n\n', 'incomplete_stream'],
      ['reasoning-length', completionEvent({ reasoning: 'PRIVATE_REASONING' }, 'length') + 'data: [DONE]\n\n', 'incomplete_stream'],
      ['missing-stop', completionEvent({ content: 'Incomplete answer' }) + 'data: [DONE]\n\n', 'incomplete_stream'],
      ['missing-DONE', completionEvent({ content: 'Incomplete answer' }, 'stop'), 'incomplete_stream'],
      ['malformed', 'data: {broken}\n\n', 'malformed_stream'],
      ['error-after-partial', completionEvent({ content: 'Partial answer' })
        + 'data: {"error":{"message":"PRIVATE_UPSTREAM_ERROR"}}\n\n', 'upstream_error'],
    ];
    for (const [name, stream, reason] of failures) {
      const failed = afterTool(stream);
      const roundLogs = [];
      const result = await failed.run({ logger: { log: value => roundLogs.push(value), warn() {}, error() {} } });
      const observed = roundLogs.filter(value => value.startsWith('[MCP] stream round: '))
        .map(value => JSON.parse(value.slice('[MCP] stream round: '.length))).at(-1);
      ok(!result.ok && result.reason === reason && result.streamFailed === true
        && failed.upstreamCalls() === 2 && !failed.written.some(frame => frame.includes('"finish_reason":"stop"'))
        && !failed.written.join('').includes('PRIVATE_'),
      `CONTRACT: ${name} cannot become empty/success or replay tools`, JSON.stringify(result));
      ok(observed?.sawDone === stream.includes('[DONE]')
        && observed.errorPresent === stream.includes('"error"')
        && observed.hasDeltaContent === stream.includes('"content"')
        && !roundLogs.join('').includes('PRIVATE_'),
      `round diagnostics accurately retain ${name} DONE/error presence even after failure`);
    }

    const budgetMessage = harness([
      upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
      upstreamOk(completionEvent(undefined, 'stop', { content: 'Measured budget summary.' }) + 'data: [DONE]\n\n'),
    ]);
    ok((await budgetMessage.run({ maxIterations: 1 })).ok && budgetMessage.text().includes('Measured budget summary.'),
      'budget synthesis accepts the same valid message.content contract');
    for (const [name, stream, reason] of failures) {
      const budget = afterTool(stream);
      const result = await budget.run({ maxIterations: 1 });
      ok(!result.ok && result.reason === reason && budget.upstreamCalls() === 2 && budget.text() === '',
        `budget synthesis rejects ${name} before publishing its buffered answer`, JSON.stringify(result));
    }
    const noFinishTool = harness([
      upstreamOk(completionEvent({ tool_calls: [{
        id: 'call_1', index: 0, function: { name: 'homeassistant__get_version', arguments: '{}' },
      }] })),
      upstreamOk(textStream('Measured version.')),
    ]);
    ok((await noFinishTool.run()).ok && noFinishTool.upstreamCalls() === 2,
      'legacy tool-call deltas without a finish reason still execute normally');
    let executed = 0;
    const fragmented = completionEvent({ reasoning: 'PRIVATE_REASONING', tool_calls: [{
      id: 'call_1', index: 0, function: { name: 'homeassistant__get_version', arguments: '{' },
    }] }) + completionEvent({ tool_calls: [{ index: 0, function: { arguments: '}' } }] }, 'tool_calls')
      + 'data: [DONE]\n\n';
    const chunked = harness([{
      ok: true, status: 200, chunks: (async function* () { for (const byte of fragmented) yield byte; })(),
    }, upstreamOk(textStream('Measured version.'))], {
      callTool: async (_server, name, args) => {
        if (name !== 'homeassistant__get_version' || JSON.stringify(args) !== '{}') {
          throw new Error('fragmented tool call changed');
        }
        executed++;
        return { ok: true, text: '2026.9.2' };
      },
    });
    ok((await chunked.run()).ok && executed === 1 && chunked.text() === 'Measured version.',
      'actual loop preserves fragmented tool calls across single-character chunks and never renders reasoning');
  }
  {
    const repair = harness([
      () => upstreamOk(textStream('')),
      () => upstreamOk(textStream('The supplied HUB board has no training measurements.')),
    ]);
    const result = await repair.run();
    ok(result.ok && repair.upstreamCalls() === 2, 'empty tool-free first response gets exactly one bounded repair');
    ok(repair.sentTools[1] === null, 'empty-answer repair disables tools rather than repeating an action');
    ok(repair.text().includes('HUB board'), 'repaired board answer reaches the client');
    const empty = harness([() => upstreamOk(textStream(''))]);
    const failed = await empty.run();
    ok(!failed.ok && failed.reason === 'empty_response' && empty.upstreamCalls() === 2,
      'two empty responses are an explicit failure, never a completed answer');
    ok(!empty.written.includes('data: [DONE]\n\n'), 'failed empty turn does not emit success completion');
    let repairToolCalls = 0;
    const unexpected = harness([
      () => upstreamOk(textStream('')),
      () => upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
    ], { callTool: async () => { repairToolCalls++; return { ok: true }; } });
    const refused = await unexpected.run();
    ok(!refused.ok && refused.reason === 'unexpected_tool_call' && repairToolCalls === 0,
      'text-only repair refuses hallucinated tool calls and executes no tools');
    const afterTool = harness([
      () => upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
      () => upstreamOk(textStream('')),
    ]);
    const postTool = await afterTool.run();
    ok(!postTool.ok && postTool.reason === 'empty_response' && afterTool.upstreamCalls() === 2,
      'empty synthesis after a real tool is not retried or replayed');
  }
  const h = harness([
    upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
    upstreamOk(textStream('You are running Home Assistant 2026.9.2.')),
  ]);
  const observedToolCalls = [];
  const result = await h.run({
    onToolCalls: calls => observedToolCalls.push(...calls),
  });
  ok(result.ok, 'a tool-using turn completes', JSON.stringify(result));
  ok(h.upstreamCalls() === 2, 'one tool round trip costs exactly two upstream requests', String(h.upstreamCalls()));
  ok(h.text().includes('2026.9.2'), 'the final answer reaches the client', h.text());
  ok(h.written[h.written.length - 1] === 'data: [DONE]\n\n', 'the stream is terminated for the client parser');

  // The second upstream request must carry the assistant's tool_calls AND the
  // tool result. Dropping either leaves the model with a question it asked and
  // no answer, which models fill by guessing.
  const second = h.sentMessages[1];
  const assistant = second.find((m) => m.role === 'assistant');
  const toolMsg = second.find((m) => m.role === 'tool');
  ok(assistant && Array.isArray(assistant.tool_calls) && assistant.tool_calls.length === 1,
    'the assistant turn carrying tool_calls is appended', JSON.stringify(assistant));
  ok(toolMsg && toolMsg.content === '2026.9.2', 'the tool result is appended as a role:tool message', JSON.stringify(toolMsg));
  ok(toolMsg && assistant && toolMsg.tool_call_id === assistant.tool_calls[0].id,
    'the tool result is correlated to its call by id');
  ok(h.sentMessages[0].length === 1, 'the first request carries only the original conversation');
  ok(observedToolCalls.length === 1
    && observedToolCalls[0].name === 'homeassistant__get_version',
  'the live routing observer receives the tool namespace actually selected by the model');

  // ---------------------------------------------------------------------------
  // A turn that needs no tools is not slowed down or altered
  // ---------------------------------------------------------------------------
  // Measured on the then-configured local reasoning model with all 175 tools attached: asked "Hoe laat is het?
  // Geen tool nodig." the model correctly chose NO tool. That case must cost one
  // upstream request, exactly like today.
  const plain = harness([upstreamOk(textStream('Het is laat.'))]);
  const plainResult = await plain.run();
  ok(plainResult.ok && plain.upstreamCalls() === 1, 'a no-tool turn costs exactly one upstream request', String(plain.upstreamCalls()));
  ok(plain.text() === 'Het is laat.', 'a no-tool answer passes through unchanged', plain.text());

  {
    const control = harness([
      upstreamOk(toolCallStream(
        'homeassistant__call_service_tool',
        JSON.stringify({
          domain: 'light',
          service: 'turn_off',
          data: { entity_id: ['light.fake_office_1'] },
        }),
      )),
      upstreamOk(textStream('The lights are fully on at 100% brightness.')),
      upstreamOk(toolCallStream('homeassistant__get_entities_by_area', '{"area":"Office Joris","domain":"light"}')),
      upstreamOk(toolCallStream(
        'homeassistant__call_service_tool',
        JSON.stringify({
          domain: 'light',
          service: 'turn_off',
          data: { entity_id: ['light.office_joris_1', 'light.office_joris_2'] },
        }),
      )),
      upstreamOk(textStream('')),
    ], {
      routes: {
        homeassistant__call_service_tool: { id: 'hub', url: 'http://hub/mcp' },
        homeassistant__get_entities_by_area: { id: 'hub', url: 'http://hub/mcp' },
      },
      callTool: async (_server, name, args) => {
        if (name === 'homeassistant__get_entities_by_area') {
          return {
            ok: true,
            isError: false,
            text: JSON.stringify({
              entities: [
                { entity_id: 'light.office_joris_1', state: 'on' },
                { entity_id: 'light.office_joris_2', state: 'on' },
              ],
            }),
          };
        }

        if (name === 'homeassistant__get_entity') {
          return {
            ok: true,
            isError: false,
            text: JSON.stringify({ entity_id: args.entity_id, state: 'off' }),
          };
        }
        return { ok: true, isError: false, text: '{"success":true}' };
      },
    });
    const result = await control.run({
      messages: [{ role: 'user', content: 'turn off the lights in my office' }],
      requiredHomeAssistantAction: { state: 'off', brightness: null },
    });
    ok(result.reason === 'verified_action',
      'a control turn continues after an invented-ID refusal until the requested state is verified',
      JSON.stringify(result));
    ok(!control.text().includes('fully on'),
      'an unverified contradictory model answer is never streamed to the user',
      control.text());
    ok(control.text() === 'Verified: 2 lights are off.',
      'the final control answer is generated from the server-side verification receipt',
      control.text());
  }

  {
    const red = harness([
      upstreamOk(toolCallStream('homeassistant__get_entities_by_area', '{"area":"Office Joris","domain":"light"}')),
      upstreamOk(toolCallStream(
        'homeassistant__call_service_tool',
        JSON.stringify({
          domain: 'light',
          service: 'turn_on',
          data: {
            entity_id: ['light.office_joris_1', 'light.office_joris_2'],
            color_name: 'red',
          },
        }),
      )),
      upstreamOk(textStream('The lights should now be red.')),
    ], {
      tools: [
        { type: 'function', function: { name: 'homeassistant__get_entities_by_area' } },
        { type: 'function', function: { name: 'homeassistant__call_service_tool' } },
      ],
      routes: {
        homeassistant__get_entities_by_area: { id: 'hub', url: 'http://hub/mcp' },
        homeassistant__call_service_tool: { id: 'hub', url: 'http://hub/mcp' },
      },
      callTool: async (_server, name, args) => {
        if (name === 'homeassistant__get_entities_by_area') {
          return {
            ok: true,
            isError: false,
            text: JSON.stringify([
              { entity_id: 'light.office_joris_1' },
              { entity_id: 'light.office_joris_2' },
            ]),
          };
        }
        if (name === 'homeassistant__get_entity') {
          return {
            ok: true,
            isError: false,
            text: JSON.stringify({
              entity_id: args.entity_id,
              state: 'on',
              attributes: { rgb_color: [255, 0, 0] },
            }),
          };
        }
        return { ok: true, isError: false, text: '{"success":true}' };
      },
    });
    const result = await red.run({
      messages: [{ role: 'user', content: 'set the lights on my office to red' }],
      requiredHomeAssistantAction: { state: 'on', brightness: null, color: 'red' },
      homeAssistantVerificationDelayMs: 0,
    });
    ok(result.reason === 'verified_action',
      'a colour control turn requires an observed matching colour receipt',
      JSON.stringify(result));
    ok(red.text() === 'Verified: 2 lights are on and red.',
      'the final colour answer is generated from the observed colour receipt',
      red.text());
  }

  // ---------------------------------------------------------------------------
  // THE ITERATION CAP
  // ---------------------------------------------------------------------------
  // A model that asks for the same tool forever.
  const looper = harness([() => upstreamOk(toolCallStream('homeassistant__get_version', '{}'))]);
  const looped = await looper.run();
  ok(!looped.ok, 'a model that still calls tools during final synthesis cannot report success');
  ok(looper.upstreamCalls() === MCP_MAX_TOOL_ITERATIONS + 1,
    `the loop permits ${MCP_MAX_TOOL_ITERATIONS} tool rounds and one no-tool synthesis`,
    String(looper.upstreamCalls()));
  ok(looped.reason === 'max_iterations', 'the cap is reported to the caller', looped.reason);
  ok(looper.sentTools.at(-1) === null, 'final synthesis has no executable tools');
  ok(!looper.text().includes('Stopped after'), 'a tool-budget failure is not emitted as a successful answer');

  const summarized = harness([
    upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
    upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
    upstreamOk(textStream('The retrieved version is 2026.9.2.')),
  ]);
  const summaryResult = await summarized.run({ maxIterations: 2 });
  ok(summaryResult.ok && summaryResult.reason === 'budget_summary',
    'exhausted tool rounds still yield a bounded evidence-based final answer', JSON.stringify(summaryResult));
  ok(summarized.sentTools.at(-1) === null
    && summarized.sentMessages.at(-1).filter(message => message.role === 'tool').length === 2,
  'no-tool synthesis receives all prior tool results and cannot request another effect');
  ok(/Tool limit reached/.test(summarized.text())
    && /retrieved version is 2026\.9\.2/.test(summarized.text()),
  'the final answer includes retrieved evidence and explicitly bounded coverage', summarized.text());
  ok(summarized.written.at(-1) === 'data: [DONE]\n\n', 'a valid budget summary terminates the stream');

  const emptySummary = harness([
    upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
    upstreamOk(textStream('')),
  ]);
  ok(!(await emptySummary.run({ maxIterations: 1 })).ok,
    'an empty budget summary is a failure, not success-shaped termination');

  // The cap is configurable and honoured — proving the constant is actually
  // read rather than the loop merely terminating for some other reason.
  const capped = harness([() => upstreamOk(toolCallStream('homeassistant__get_version', '{}'))]);
  await capped.run({ maxIterations: 2 });
  ok(capped.upstreamCalls() === 3 && capped.sentTools.at(-1) === null,
    'a lower tool budget allows exactly one non-executing summary request', String(capped.upstreamCalls()));

  ok(MCP_MAX_TOOL_ITERATIONS > 0 && MCP_MAX_TOOL_ITERATIONS <= 10,
    'the shipped cap is a sane bound', String(MCP_MAX_TOOL_ITERATIONS));

  // ---------------------------------------------------------------------------
  // HUB DOWN: chat must still answer
  // ---------------------------------------------------------------------------
  // The server route omits `tools` entirely when the catalogue could not be
  // fetched. The loop must behave exactly like the ordinary path in that case.
  const hubDown = harness([upstreamOk(textStream('Answering without tools.'))], { tools: null, routes: {} });
  const hubDownResult = await hubDown.run();
  ok(hubDownResult.ok, 'a turn with NO tool catalogue still completes');
  ok(hubDown.text() === 'Answering without tools.', 'a turn with no tools answers normally', hubDown.text());
  ok(hubDown.sentTools[0] === null, 'no tools array is fabricated when the hub is down', JSON.stringify(hubDown.sentTools[0]));

  // ---------------------------------------------------------------------------
  // TOOL FAILURES ARE RENDERED, NOT SWALLOWED
  // ---------------------------------------------------------------------------
  const throwing = harness([
    upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
    upstreamOk(textStream('I could not reach Home Assistant.')),
  ], {
    callTool: async () => ({ ok: false, isError: true, reason: 'unreachable', text: 'Tool "homeassistant__get_version" failed: Cannot reach MCP hub' }),
  });
  const throwingResult = await throwing.run();
  ok(throwingResult.ok, 'a failing tool does not fail the turn');
  const failureMsg = throwing.sentMessages[1].find((m) => m.role === 'tool');
  ok(failureMsg && failureMsg.content.includes('Cannot reach MCP hub'),
    'the tool failure text is handed to the model verbatim', JSON.stringify(failureMsg));

  // isError:true — a tool that ran and refused. Same treatment: it is a result.
  const refusing = harness([
    upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
    upstreamOk(textStream('That is not permitted.')),
  ], {
    callTool: async () => ({ ok: true, isError: true, text: 'Entity not found' }),
  });
  await refusing.run();
  const refusalMsg = refusing.sentMessages[1].find((m) => m.role === 'tool');
  ok(refusalMsg && refusalMsg.content === 'Entity not found',
    'an isError:true result is fed back rather than dropped', JSON.stringify(refusalMsg));

  // ---------------------------------------------------------------------------
  // OUT-OF-SET TOOL NAMES ARE REFUSED SERVER-SIDE
  // ---------------------------------------------------------------------------
  let executed = false;
  const invented = harness([
    upstreamOk(toolCallStream('whatsapp__send_message', '{"to":"+31600000000","body":"hi"}')),
    upstreamOk(textStream('I cannot do that.')),
  ], {
    routes: { homeassistant__get_version: { id: 'hub', url: 'http://hub/mcp' } },
    callTool: async () => { executed = true; return { ok: true, isError: false, text: 'sent' }; },
  });
  await invented.run();
  ok(executed === false,
    'a tool outside the catalogue is NEVER executed',
    'callTool was invoked for a name that was not in routes');
  const refused = invented.sentMessages[1].find((m) => m.role === 'tool');
  ok(refused && /not available/i.test(refused.content),
    'the refusal is fed back to the model as text', JSON.stringify(refused));

  // ---------------------------------------------------------------------------
  // UPSTREAM FAILURE ON THE FIRST PASS
  // ---------------------------------------------------------------------------
  // Nothing has been streamed yet, so the caller must still be able to return an
  // honest HTTP status. The loop reports that rather than writing a body.
  const dead = harness([{ ok: false, status: 502 }]);
  const deadResult = await dead.run();
  ok(deadResult.ok === false, 'an upstream failure is reported, not papered over');
  ok(deadResult.reason === 'upstream_error', 'the failure carries a reason', deadResult.reason);
  ok(dead.written.length === 0,
    'nothing is written to the client, so an honest status is still possible',
    JSON.stringify(dead.written));

  const thrown = harness([() => { throw new Error('socket hang up'); }]);
  const thrownResult = await thrown.run();
  ok(thrownResult.ok === false && thrownResult.reason === 'upstream_exception',
    'a thrown upstream is caught and named', JSON.stringify(thrownResult));

  // ---------------------------------------------------------------------------
  // executeToolCalls in isolation
  // ---------------------------------------------------------------------------
  const logged = [];
  const results = await executeToolCalls(
    [
      { id: 'a', name: 'homeassistant__get_version', arguments: '{}' },
      { id: 'b', name: 'homeassistant__get_version', arguments: 'not json' },
      { id: 'c', name: 'invented__tool', arguments: '{}' },
    ],
    {
      routes: { homeassistant__get_version: { id: 'hub', url: 'http://hub/mcp' } },
      callTool: async () => ({ ok: true, isError: false, text: '2026.9.2' }),
      logger: { log: (m) => logged.push(m) },
    },
  );
  ok(results.length === 3, 'every call produces a message, including the failures', String(results.length));
  ok(results.every((r) => r.role === 'tool'), 'every result is a role:tool message');
  ok(results[0].content === '2026.9.2', 'a good call returns its text');
  ok(/not valid JSON/i.test(results[1].content), 'unparseable arguments become a readable error', results[1].content);
  ok(/not available/i.test(results[2].content), 'an unknown tool becomes a readable refusal', results[2].content);
  ok(results.map((r) => r.tool_call_id).join(',') === 'a,b,c', 'ids are preserved in order');

  // Every call is logged with privacy-safe stage timing, regardless of outcome.
  // WhatsApp, Signal, the LAN and the cameras need stage and elapsed time,
  // without arguments or returned content.
  ok(logged.length === 3, 'every call is logged, successes and failures alike', String(logged.length));
  ok(logged.every((line) => line.startsWith('[MCP] stage=tool ')), 'log lines are tagged for grepping', JSON.stringify(logged[0]));
  ok(logged[0].includes('homeassistant__get_version') && logged[0].includes('ok'), 'a success logs its name and outcome', logged[0]);
  ok(logged[2].includes('invented__tool') && logged[2].includes('error'), 'a refusal logs as an error', logged[2]);
  ok(logged.slice(1).every(line => !/\b(?:elapsedMs|budgetMs)=/.test(line)),
    'pre-dispatch refusals do not claim a tool duration or budget');

  for (const [turnCategory, expected] of [['unknown', ['mail', 'calendar']], ['web', ['web', 'web']]]) {
    const stageLogs = [];
    await executeToolCalls([
      { id: 'mail', name: 'mail__read', arguments: '{}' },
      { id: 'calendar', name: 'calendar__read', arguments: '{}' },
    ], {
      routes: { mail__read: {}, calendar__read: {} },
      callTool: async () => ({ ok: true, text: 'fixture' }),
      timingMetadata: { category: turnCategory },
      logger: { log: line => stageLogs.push(line), warn() {} },
    });
    const categories = stageLogs.filter(line => line.startsWith('[MCP] stage=tool '))
      .map(line => /\bcategory=([^ ]+)/.exec(line)?.[1]);
    ok(JSON.stringify(categories) === JSON.stringify(expected),
      `mixed tool batch uses ${turnCategory === 'unknown' ? 'per-call categories' : 'explicit turn category'}`,
      JSON.stringify(categories));
  }

  {
    let clock = 100;
    const originalNow = Date.now;
    const stageLogs = [];
    try {
      Date.now = () => clock;
      await executeToolCalls([{ id: 'timed', name: 'homeassistant__entity_action',
        arguments: '{"entity_id":"light.fixture","action":"turn_on"}' }], {
        routes: { homeassistant__entity_action: { id: 'hub', url: 'http://hub/mcp' } },
        knownEntityIds: new Set(['light.fixture']),
        timeoutMs: 20,
        perToolTimeoutMs: 50,
        callTool: async (_server, name, _args, callOptions) => {
          if (name === 'homeassistant__entity_action') {
            ok(callOptions.timeoutMs === 20, 'the dispatched timeout uses the clamped budget');
            clock += 7;
            return { ok: true, text: 'accepted' };
          }
          clock += 100;
          return { ok: true, text: JSON.stringify({ entity_id: 'light.fixture', state: 'on' }) };
        },
        logger: { log: line => stageLogs.push(line), warn() {} },
      });
    } finally {
      Date.now = originalNow;
    }
    const stage = stageLogs.find(line => line.startsWith('[MCP] stage=tool '));
    ok(!!stage && /\belapsedMs=7\b/.test(stage) && /\bbudgetMs=20\b/.test(stage),
      'stage timing measures only initial dispatch and records its effective budget', stage);
  }
  for (const [name, evidenceTools, timeoutMs, expected, label] of [
    ['homeassistant__get_version', [{ name: 'homeassistant__get_version',
      annotations: { readOnlyHint: true } }], undefined, 5000, 'fixed reads use a five-second deadline'],
    ['search__query', [], undefined, 15000, 'web and search tools use a fifteen-second deadline'],
    ['custom__execute', [], undefined, 20000, 'ordinary MCP tools use the twenty-second default'],
    ['custom__execute', [], 45000, 45000, 'an explicit forty-five-second MCP deadline is retained'],
  ]) {
    let observedTimeout;
    await executeToolCalls([{ id: 'deadline', name, arguments: '{}' }], {
      routes: { [name]: { id: 'hub', url: 'http://hub/mcp' } },
      evidenceTools,
      ...(timeoutMs ? { timeoutMs } : {}),
      callTool: async (_server, _name, _args, callOptions) => {
        observedTimeout = callOptions.timeoutMs;
        return { ok: true, text: 'fixture' };
      },
      logger: silent,
    });
    ok(observedTimeout === expected, label, String(observedTimeout));
  }
  {
    let calls = 0;
    const timedOutBatch = await executeToolCalls([
      { id: 'first', name: 'custom__first', arguments: '{}' },
      { id: 'second', name: 'custom__second', arguments: '{}' },
    ], {
      routes: {
        custom__first: { id: 'hub', url: 'http://hub/mcp' },
        custom__second: { id: 'hub', url: 'http://hub/mcp' },
      },
      callTool: async () => {
        calls++;
        throw new Error('fixture tool timeout');
      },
      logger: silent,
    });
    ok(calls === 1 && /custom__first.*timed out/i.test(timedOutBatch[0].content)
      && /custom__second.*not run/i.test(timedOutBatch[1].content),
    'a timed-out MCP tool returns a named failure and does not dispatch later batch calls');
  }
  {
    const timedOut = harness([
      upstreamOk(toolCallStream('homeassistant__get_version', '{}')),
      upstreamOk(textStream('homeassistant__get_version timed out; its result is unavailable.')),
    ], {
      callTool: async () => {
        throw new Error('fixture tool timeout');
      },
    });
    const outcome = await timedOut.run({
      timeoutMs: 120000,
      tools: [{ type: 'function', function: { name: 'homeassistant__get_version' } }],
    });
    const synthesisRequest = timedOut.sentMessages[1];
    ok(outcome.ok && timedOut.upstreamCalls() === 2
      && synthesisRequest.some(message => message.role === 'tool'
        && /homeassistant__get_version.*timed out/i.test(message.content))
      && timedOut.sentTools[1] === null
      && /timed out/i.test(timedOut.text()),
    'a timed-out MCP result is named to synthesis, with no tool retry');
  }
  {
    const stageLogs = [];
    await executeToolCalls([{ id: 'unverified', name: 'homeassistant__entity_action',
      arguments: '{"entity_id":"light.fixture","action":"turn_on"}' }], {
      routes: { homeassistant__entity_action: { id: 'hub', url: 'http://hub/mcp' } },
      knownEntityIds: new Set(['light.fixture']),
      homeAssistantVerificationAttempts: 1,
      callTool: async (_server, name) => name === 'homeassistant__entity_action'
        ? { ok: true, text: 'accepted' }
        : { ok: true, text: JSON.stringify({ entity_id: 'light.fixture', state: 'off' }) },
      logger: { log: line => stageLogs.push(line), warn() {} },
    });
    const stage = stageLogs.find(line => line.startsWith('[MCP] stage=tool '));
    ok(!!stage && /\bstatus=error\b/.test(stage) && /\belapsedMs=\d+\b/.test(stage),
      'stage status reflects failed verification after the timed wrapper succeeds', stage);
  }

  const slow = await executeToolCalls(
    [{ id: 'slow', name: 'homeassistant__get_version', arguments: '{}' }],
    {
      routes: { homeassistant__get_version: { id: 'hub', url: 'http://hub/mcp' } },
      perToolTimeoutMs: 25,
      timeoutMs: 120000,
      callTool: async (_server, _name, _args, callOptions) => {
        ok(callOptions.timeoutMs === 25, 'each tool receives its own bounded timeout', String(callOptions.timeoutMs));
        throw new Error('fixture tool timeout');
      },
      logger: silent,
    },
  );
  ok(/timed out within 25 ms.*Missing result/i.test(slow[0].content),
    'a slow tool names the missing result instead of failing the whole turn', slow[0].content);

  const failed = await executeToolCalls(
    [{ id: 'failed', name: 'homeassistant__get_version', arguments: '{}' }],
    {
      routes: { homeassistant__get_version: { id: 'hub', url: 'http://hub/mcp' } },
      perToolTimeoutMs: 25,
      timeoutMs: 120000,
      callTool: async () => { throw new Error('connection refused'); },
      logger: silent,
    },
  );
  ok(/failed before returning a result.*Missing result/i.test(failed[0].content),
    'an immediate tool failure is distinct from an explicit timeout', failed[0].content);

  // A huge tool result is bounded before it becomes a message. The hub's
  // tools/list alone is 254717 bytes; an unbounded result would be resent on
  // every subsequent pass of the loop.
  const big = await executeToolCalls([{ id: 'a', name: 't', arguments: '{}' }], {
    routes: { t: { id: 'h', url: 'http://h/mcp' } },
    callTool: async () => ({ ok: true, isError: false, text: 'x'.repeat(100000) }),
    logger: silent,
  });
  ok(big[0].content.length <= 20000, 'a huge tool result is truncated', String(big[0].content.length));

  {
    let executed = false;
    const refused = await executeToolCalls([
      {
        id: 'invented',
        name: 'homeassistant__entity_action',
        arguments: '{"entity_id":"light.office","action":"turn_on"}',
      },
    ], {
      routes: { homeassistant__entity_action: { id: 'hub', url: 'http://hub/mcp' } },
      callTool: async () => {
        executed = true;
        return { ok: true, isError: false, text: 'done' };
      },
      logger: silent,
      knownEntityIds: new Set(),
    });
    ok(executed === false, 'an invented Home Assistant entity is NEVER executed');
    ok(/has not been verified/.test(refused[0].content),
      'the model is told to search for the real entity before acting');
  }

  {
    let executed = false;
    const unsafe = await executeToolCalls([
      {
        id: 'unsafe',
        name: 'homeassistant__call_service_tool',
        arguments: '{"domain":"lock","service":"unlock","entity_id":"lock.front_door"}',
      },
    ], {
      routes: { homeassistant__call_service_tool: { id: 'hub', url: 'http://hub/mcp' } },
      callTool: async () => {
        executed = true;
        return { ok: true, isError: false, text: '{"success":true}' };
      },
      logger: silent,
      knownEntityIds: new Set(['lock.front_door']),
    });
    ok(executed === false, 'unsafe Home Assistant domains are refused before the MCP call');
    ok(/not an approved on\/off service|not approved for direct control/.test(unsafe[0].content),
      'the unsafe action refusal names the policy boundary');
  }

  {
    const knownEntityIds = new Set();
    await executeToolCalls([
      { id: 'search', name: 'homeassistant__search_entities_tool', arguments: '{"query":"office joris"}' },
    ], {
      routes: { homeassistant__search_entities_tool: { id: 'hub', url: 'http://hub/mcp' } },
      callTool: async () => ({
        ok: true,
        isError: false,
        text: '{"results":[{"entity_id":"light.office_joris","state":"off"}]}',
      }),
      logger: silent,
      knownEntityIds,
    });
    ok(knownEntityIds.has('light.office_joris'),
      'a Home Assistant search result verifies the real entity ID');

    const calls = [];
    let actionArgs;
    const acted = await executeToolCalls([
      {
        id: 'action',
        name: 'homeassistant__entity_action',
        arguments: '{"entity_id":"light.office_joris","action":"turn_on"}',
      },
    ], {
      routes: { homeassistant__entity_action: { id: 'hub', url: 'http://hub/mcp' } },
      callTool: async (_server, name, args) => {
        calls.push(name);
        if (name === 'homeassistant__entity_action') actionArgs = args;
        if (name === 'homeassistant__get_entity') {
          return { ok: true, isError: false, text: '{"entity_id":"light.office_joris","state":"on"}' };
        }
        return { ok: true, isError: false, text: '{"success":true}' };
      },
      logger: silent,
      knownEntityIds,
    });
    ok(calls.join(',') === 'homeassistant__entity_action,homeassistant__get_entity',
      'a state-changing action is followed by a real state read');
    ok(actionArgs.action === 'on',
      'service-style turn_on is translated to the entity_action vocabulary');
    ok(acted[0].content === 'Verified: light.office_joris is on.',
      'success is reported only from the observed post-action state');
  }

  {
    const calls = [];
    let serviceArgs;
    const bulk = await executeToolCalls([
      {
        id: 'bulk-action',
        name: 'homeassistant__call_service_tool',
        arguments: JSON.stringify({
          domain: 'light',
          service: 'turn_on',
          data: {
            entity_id: ['light.office_joris_1', 'light.office_joris_2'],
            brightness_pct: 100,
          },
        }),
      },
    ], {
      routes: { homeassistant__call_service_tool: { id: 'hub', url: 'http://hub/mcp' } },
      callTool: async (_server, name, args) => {
        calls.push(name);
        if (name === 'homeassistant__call_service_tool') {
          serviceArgs = args;
          return { ok: true, isError: false, text: '(tool returned no content)' };
        }
        return {
          ok: true,
          isError: false,
          text: JSON.stringify({
            entity_id: args.entity_id,
            state: 'on',
            attributes: { brightness: 255 },
          }),
        };
      },
      logger: silent,
      knownEntityIds: new Set(['light.office_joris_1', 'light.office_joris_2']),
    });
    ok(calls.filter(name => name === 'homeassistant__call_service_tool').length === 1,
      'a room of verified lights is changed with one bulk service call');
    ok(calls.filter(name => name === 'homeassistant__get_entity').length === 2,
      'every light in a bulk action is independently verified');
    ok(serviceArgs.data.entity_id.length === 2 && serviceArgs.data.brightness_pct === 100,
      'the bulk action preserves verified entity IDs and requested brightness');
    ok(bulk[0].content === 'Verified: light.office_joris_1, light.office_joris_2 are on at 100% brightness.',
      'bulk success requires the observed state and brightness of every entity');
  }

  {
    let reads = 0;
    const eventual = await executeToolCalls([
      {
        id: 'action',
        name: 'homeassistant__entity_action',
        arguments: '{"entity_id":"light.office_joris","action":"on"}',
      },
    ], {
      routes: { homeassistant__entity_action: { id: 'hub', url: 'http://hub/mcp' } },
      callTool: async (_server, name) => {
        if (name !== 'homeassistant__get_entity') {
          return { ok: true, isError: false, text: '(tool returned no content)' };
        }
        reads += 1;
        return {
          ok: true,
          isError: false,
          text: `{"entity_id":"light.office_joris","state":"${reads < 3 ? 'off' : 'on'}"}`,
        };
      },
      logger: silent,
      knownEntityIds: new Set(['light.office_joris']),
      sleep: async () => {},
    });
    ok(reads === 3, 'Home Assistant state propagation is polled instead of judged immediately');
    ok(eventual[0].content === 'Verified: light.office_joris is on.',
      'a delayed but measured state transition is reported as verified');
  }

  {
    const mismatch = await executeToolCalls([
      {
        id: 'action',
        name: 'homeassistant__entity_action',
        arguments: '{"entity_id":"light.office_joris","action":"turn_on"}',
      },
    ], {
      routes: { homeassistant__entity_action: { id: 'hub', url: 'http://hub/mcp' } },
      callTool: async (_server, name) => name === 'homeassistant__get_entity'
        ? { ok: true, isError: false, text: '{"entity_id":"light.office_joris","state":"off"}' }
        : { ok: true, isError: false, text: '{"success":true}' },
      logger: silent,
      knownEntityIds: new Set(['light.office_joris']),
      homeAssistantVerificationDelayMs: 0,
    });
    ok(/was not verified/.test(mismatch[0].content),
      'a mismatched post-action state is an error, not success-shaped text');
  }

  {
    const server = sourceAtRef('server.js');
    const start = server.indexOf("app.post('/api/ai/chat'");
    const end = server.indexOf("\n});\n\napp.post('/api/frost/voice/events'", start);
    if (start < 0 || end <= start) throw new Error('actual native chat route anchors missing');
    for (const [name, reason] of [['hub unreachable', 'hub_unreachable'], ['tool error', 'tool_error']]) {
      const frames = [];
      let turns = 0, handler;
      const res = {
        writableEnded: false, destroyed: false, setHeader() {}, flushHeaders() {},
        status(value) { this.statusCode = value; return this; }, json(value) { this.jsonBody = value; },
        write(frame) { frames.push(frame); }, end() { this.writableEnded = true; },
      };
      vm.runInNewContext(server.slice(start, end) + '\n});', {
        app: { post: (_url, _limiter, _auth, fn) => { handler = fn; } },
        aiLimiter: null, requireAuth: null, crypto: require('crypto'), DIRECT_CHAT_TIMEOUT_MS: 1000,
        KEEPER_RECALL_TURN_TIMEOUT_MS: require('../lib/keeperChatContext').KEEPER_RECALL_TURN_TIMEOUT_MS,
        shouldRecall: require('../lib/keeperChatContext').shouldRecall,
        classifyTurn: require('../lib/turnRouter').classifyTurn,
        handleFastPath: async () => null,
        logger: silent,
        safeRecallDiagnostic: require('../lib/keeperChatContext').safeRecallDiagnostic,
        buildKeeperRecallWorkContext: require('../lib/keeperChatContext').buildKeeperRecallWorkContext,
        keeperChatContext: null,
        AbortController, AbortSignal, executionVisibility: () => ({}), setExecutionVisibilityHeaders() {},
        startStreamingAiResponse() {}, bindClientAbandonment: () => () => {},
        setInterval: () => ({ unref() {} }), clearInterval() {}, getGatewayEnv: () => ({}),
        pkg: { version: 'fixture' }, console: silent, mcpContentChunk: text => text,
        greetingTemplate: require('../lib/frostGreetingTemplate').greetingTemplate,
        resolveResponseLanguage: require('../lib/responseLanguage').resolveResponseLanguage,
        responseLanguageFailure: require('../lib/responseLanguage').responseLanguageFailure,
        responseLanguageInstruction: require('../lib/responseLanguage').responseLanguageInstruction,
        handoverHoldingAnswer: require('../lib/responseLanguage').handoverHoldingAnswer,
        validateResponseLanguage: require('../lib/responseLanguage').validateResponseLanguage,
        runOpenclawConversation: async () => { turns++; return { ok: false, summary: name, reason }; },
      });
      await handler({ body: { messages: [{ role: 'user', content: 'search the hub' }] }, sessionID: 's' }, res);
      const projected = frames.join('');
      ok(turns === 1 && res.writableEnded && projected.includes('"status":424')
        && projected.includes('"reason":"' + reason + '"') && projected.endsWith('data: [DONE]\n\n'),
      `CONTRACT: ${name} native chat projection is one terminal 424 error frame without a retry\n${projected}`);
    }
  }
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail === 0 ? 0 : 1);
})();
