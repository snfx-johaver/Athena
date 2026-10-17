'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
  filterMcpCatalogue,
  isConnectorTelemetryTool,
} = require('../lib/capabilityProfiles');
const {
  catalogueSatisfiesRequirement,
  connectorRequirementProfiles,
  connectorTelemetryToolRequirement,
  publicUnavailableReason,
  unavailableTelemetryFrames,
} = require(process.env.MCP_TELEMETRY_CONTRACT_SRC || '../lib/mcpTelemetryContract');
const {
  runOpenAiToolLoop,
} = require(process.env.MCP_TOOL_LOOP_SRC || '../lib/mcpToolLoop');
const {
  clearCatalogueCache,
  listTools,
  listToolsCached,
  REASONS,
} = require('../lib/mcpClient');

let pass = 0;
let fail = 0;
async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  \u2713 ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`  \u2717 ${name}\n      ${error.stack || error.message}`);
  }
}

function parseFrame(frame) {
  return JSON.parse(frame.replace(/^data: /, '').trim());
}

function catalogue(tools) {
  const route = { id: 'hub', url: 'http://hub.invalid/mcp' };
  return {
    ok: tools.length > 0,
    tools: tools.map(name => ({ name, description: name, inputSchema: { type: 'object' } })),
    routes: Object.fromEntries(tools.map(name => [name, route])),
    errors: [],
    warnings: [],
  };
}

console.log('\nMCP telemetry fail-closed contract\n');

async function main() {
  await check('WhatsApp connection questions require live connector telemetry', () => {
    assert.deepStrictEqual(
      connectorTelemetryToolRequirement('Is WhatsApp connected right now?'),
      {
        mode: 'required',
        capability: 'connector-telemetry',
        connector: 'whatsapp',
        label: 'WhatsApp',
        namespaces: ['whatsapp'],
        evidence: 'successful_tool_result',
      },
    );
  });

  await check('Signal accessibility questions require live connector telemetry', () => {
    assert.deepStrictEqual(
      connectorTelemetryToolRequirement('Can you check whether Signal is accessible?'),
      {
        mode: 'required',
        capability: 'connector-telemetry',
        connector: 'signal',
        label: 'Signal',
        namespaces: ['signal'],
        evidence: 'successful_tool_result',
      },
    );
  });

  await check('the reported message prompts select real reads, never connection telemetry', () => {
    for (const prompt of [
      'Alright, so what I would like you to do next is to check my WhatsApp messages and give me a summary of all the things that I need to respond to.',
      "So what's the latest WhatsApp message I have?",
      "What's the latest WhatsApp message I have? Read-only; do not send or change anything. State if your checked coverage is incomplete.",
    ]) {
      const requirement = connectorTelemetryToolRequirement(prompt);
      assert.strictEqual(requirement.capability, 'message-read', prompt);
      assert.deepStrictEqual(connectorRequirementProfiles(requirement), ['whatsapp-message-read']);
      assert.ok(!catalogueSatisfiesRequirement(catalogue(['whatsapp__get_connection_status']), requirement));
      assert.ok(catalogueSatisfiesRequirement(catalogue(['whatsapp__list_messages']), requirement));
      assert.ok(!catalogueSatisfiesRequirement(catalogue(['whatsapp__get_tool_info']), requirement));
      assert.ok(!catalogueSatisfiesRequirement(catalogue(['whatsapp__list_chats']), requirement));
    }
  });

  await check('read routing does not intercept instructions, negation, delegation or effects', () => {
    for (const prompt of [
      'Read my WhatsApp messages and send a reply',
      'Read my WhatsApp messages; do not send anything. Then send a reply.',
      'Delete the latest WhatsApp message',
      'Do not check my WhatsApp messages',
      'Ask HEARTH to check my WhatsApp messages',
      'Explain "check my WhatsApp messages"',
      'How can I read WhatsApp messages?',
    ]) {
      assert.notStrictEqual(connectorTelemetryToolRequirement(prompt).capability, 'message-read', prompt);
    }
  });

  await check('message-read tools are an exact allowlist, not all apparently readable operations', () => {
    const filtered = filterMcpCatalogue(catalogue([
      'whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__search_messages',
      'whatsapp__search_contacts', 'whatsapp__get_tool_info', 'whatsapp__send_message',
      'whatsapp__mark_read', 'whatsapp__get_user_info', 'whatsapp__get_group_invite_link',
      'whatsapp__delete_message', 'whatsapp__get_connection_status', 'signal__health',
    ]), ['whatsapp-message-read']);
    assert.deepStrictEqual(filtered.tools.map(tool => tool.name), [
      'whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__search_messages',
      'whatsapp__search_contacts', 'whatsapp__get_tool_info',
    ]);
    assert.deepStrictEqual(Object.keys(filtered.routes), filtered.tools.map(tool => tool.name));
  });

  await check('missing message evidence emits a message-read failure, not a status claim', () => {
    const requirement = connectorTelemetryToolRequirement("What's my latest WhatsApp message?");
    const frames = unavailableTelemetryFrames(requirement, { reason: 'timeout' });
    assert.strictEqual(parseFrame(frames[0]).snfx.mcp.capability, 'message-read');
    assert.match(parseFrame(frames[1]).choices[0].delta.content, /No message summary or completed read/);
  });

  await check('the actual route handler bypasses model classification for both reported message prompts', async () => {
    const source = fs.readFileSync(process.env.MCP_SERVER_SRC || path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf("app.post('/api/ai/route'");
    const end = source.indexOf("app.post('/api/ai/chat'", start);
    assert.ok(start > 0 && end > start);
    let handler;
    let modelRequests = 0;
    const context = {
      app: { post(_path, _limiter, _auth, fn) { handler = fn; } },
      aiLimiter() {}, requireAuth() {},
      CHAT_PROVIDERS: ['local'],
      simpleCommandKind: () => null,
      readJSON: () => ({ integrations: {} }),
      isChatProviderUsable: () => true,
      isMcpEnabledFor: () => true,
      resolveMcpTrustBoundary: require('../lib/mcpTrustBoundary').resolveMcpTrustBoundary,
      resolveMcpTimeoutMs: () => 1000,
      resolveMcpServers: () => [],
      bindClientAbandonment: () => () => {},
      connectorTelemetryToolRequirement, connectorRequirementProfiles,
      catalogueSatisfiesRequirement, publicUnavailableReason, filterMcpCatalogue,
      listMcpToolsCached: async () => catalogue([
        'whatsapp__get_connection_status', 'whatsapp__list_chats',
        'whatsapp__list_messages', 'whatsapp__send_message',
      ]),
      resolveRequestChatModel: async () => { modelRequests += 1; throw new Error('Classifier must not run'); },
      AbortController, AbortSignal, console,
    };
    vm.runInNewContext(source.slice(start, end), context);
    for (const prompt of [
      'Check my WhatsApp messages and give me a summary of all the things that I need to respond to.',
      "So what's the latest WhatsApp message I have?",
    ]) {
      let body;
      const res = { destroyed: false, status() { return this; }, json(value) { body = value; } };
      await handler({ body: { text: prompt, provider: 'local' } }, res);
      assert.strictEqual(body.route, 'mcp');
      assert.deepStrictEqual(Array.from(body.capabilityProfiles), ['whatsapp-message-read']);
      assert.deepStrictEqual(Array.from(body.toolNames), ['whatsapp__list_chats', 'whatsapp__list_messages']);
    }
    assert.strictEqual(modelRequests, 0);
    let blocked;
    await handler({
      body: { text: 'Read my WhatsApp messages', provider: 'local', webSearch: true },
    }, { destroyed: false, status() { return this; }, json(value) { blocked = value; } });
    assert.strictEqual(blocked.requiredTelemetryUnavailable, true);
    assert.strictEqual(modelRequests, 0);
  });

  await check('common current availability wording also requires live evidence', () => {
    for (const prompt of [
      'Is WhatsApp down right now?',
      'Is WhatsApp up?',
      'Can I use Signal right now?',
      'Is Signal operational?',
    ]) {
      assert.strictEqual(connectorTelemetryToolRequirement(prompt).mode, 'required', prompt);
    }
  });

  await check('optional non-telemetry MCP augmentation remains best effort', () => {
    assert.deepStrictEqual(
      connectorTelemetryToolRequirement('Explain how Signal safety numbers work'),
      { mode: 'optional', namespaces: [], evidence: null },
    );
    assert.deepStrictEqual(
      connectorTelemetryToolRequirement('Draft a WhatsApp announcement'),
      { mode: 'optional', namespaces: [], evidence: null },
    );
    assert.deepStrictEqual(
      connectorTelemetryToolRequirement('Can I use Signal on two phones?'),
      { mode: 'optional', namespaces: [], evidence: null },
    );
    assert.deepStrictEqual(
      connectorTelemetryToolRequirement('How can I check WhatsApp connection status?'),
      { mode: 'optional', namespaces: [], evidence: null },
    );
  });

  await check('the read-only communications profile exposes status but not send tools', () => {
    const filtered = filterMcpCatalogue(catalogue([
      'whatsapp__connection_status',
      'whatsapp__send_message',
      'signal__health',
      'signal__send',
    ]), ['communications-read']);
    assert.strictEqual(filtered.ok, true);
    assert.deepStrictEqual(
      filtered.tools.map(tool => tool.name),
      ['whatsapp__connection_status', 'signal__health'],
    );
    assert.ok(isConnectorTelemetryTool('whatsapp__status'));
    assert.ok(!isConnectorTelemetryTool('whatsapp__send_message'));
    assert.ok(catalogueSatisfiesRequirement(
      filtered,
      connectorTelemetryToolRequirement('Is WhatsApp connected?'),
    ));
    assert.ok(!catalogueSatisfiesRequirement(
      filterMcpCatalogue(catalogue(['whatsapp__connection_status']), ['communications-read']),
      connectorTelemetryToolRequirement('Is Signal connected?'),
    ));
  });

  await check('catalogue-unavailable preflight makes exactly zero model requests', () => {
    let modelRequests = 0;
    const requirement = connectorTelemetryToolRequirement('Is WhatsApp connected?');
    const filtered = filterMcpCatalogue(catalogue([]), ['communications-read']);
    if (catalogueSatisfiesRequirement(filtered, requirement)) modelRequests += 1;
    assert.strictEqual(modelRequests, 0);
  });

  for (const fixture of [
    { name: 'catalogue error', value: { ok: false, reason: 'unreachable', errors: [] }, reason: 'unavailable' },
    { name: 'empty catalogue', value: { ok: true, tools: [] }, reason: 'no_matching_tools' },
    { name: 'catalogue timeout', value: { ok: false, reason: 'timeout', errors: [] }, reason: 'timeout' },
  ]) {
    await check(`${fixture.name} returns a structured visible terminal error`, () => {
      const requirement = connectorTelemetryToolRequirement('Is WhatsApp connected?');
      const frames = unavailableTelemetryFrames(requirement, fixture.value);
      assert.strictEqual(frames.length, 4);
      const metadata = parseFrame(frames[0]).snfx.mcp;
      assert.strictEqual(metadata.type, 'unavailable');
      assert.strictEqual(metadata.reason, fixture.reason);
      assert.deepStrictEqual(metadata.requiredNamespaces, ['whatsapp']);
      assert.strictEqual(metadata.evidence, 'successful_tool_result');
      assert.strictEqual(metadata.toolAttempted, false);
      assert.strictEqual(metadata.receipt, null);
      const content = parseFrame(frames[1]).choices[0].delta.content;
      assert.match(content, /unavailable/i);
      assert.match(content, /No connection status is being asserted/);
      assert.doesNotMatch(content, /not connected|not accessible/i);
      assert.strictEqual(parseFrame(frames[2]).choices[0].finish_reason, 'stop');
      assert.strictEqual(frames[3], 'data: [DONE]\n\n');
    });
  }

  await check('client cancellation emits no fallback and is not cached', async () => {
    assert.deepStrictEqual(
      unavailableTelemetryFrames(connectorTelemetryToolRequirement('Is Signal online?'), { reason: 'cancelled' }),
      [],
    );
    clearCatalogueCache();
    let calls = 0;
    const servers = [{ id: 'hub', name: 'hub', url: 'http://hub.invalid/mcp', enabled: true }];
    const controller = new AbortController();
    controller.abort();
    const cancelled = await listToolsCached(servers, {
      signal: controller.signal,
      fetchImpl: async (_url, init) => {
        calls += 1;
        const error = new Error('aborted');
        error.name = init.signal.aborted ? 'AbortError' : 'Error';
        throw error;
      },
    });
    assert.strictEqual(cancelled.reason, REASONS.CANCELLED);
    await listToolsCached(servers, {
      fetchImpl: async () => {
        calls += 1;
        throw new Error('offline');
      },
    });
    assert.strictEqual(calls, 2);
  });

  await check('cancellation while reading the catalogue body is not cached', async () => {
    clearCatalogueCache();
    let calls = 0;
    const servers = [{ id: 'hub', name: 'hub', url: 'http://hub.invalid/mcp', enabled: true }];
    const controller = new AbortController();
    const cancelled = await listToolsCached(servers, {
      signal: controller.signal,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => {
          calls += 1;
          controller.abort();
          const error = new Error('aborted while reading');
          error.name = 'AbortError';
          throw error;
        },
      }),
    });
    assert.strictEqual(cancelled.reason, REASONS.CANCELLED);
    await listToolsCached(servers, {
      fetchImpl: async () => {
        calls += 1;
        throw new Error('offline');
      },
    });
    assert.strictEqual(calls, 2);
  });

  await check('catalogue timeout remains distinct from cancellation', async () => {
    const result = await listTools(
      [{ id: 'hub', name: 'hub', url: 'http://hub.invalid/mcp', enabled: true }],
      {
        fetchImpl: async () => {
          const error = new Error('timed out');
          error.name = 'TimeoutError';
          throw error;
        },
      },
    );
    assert.strictEqual(result.reason, REASONS.TIMEOUT);
    assert.strictEqual(publicUnavailableReason(result), 'timeout');
  });

  await check('a required tool failure makes no downstream model request or claim', async () => {
    let upstreamRequests = 0;
    const written = [];
    const result = await runOpenAiToolLoop({
      messages: [{ role: 'user', content: 'Is WhatsApp connected?' }],
      tools: [{ type: 'function', function: { name: 'whatsapp__connection_status', parameters: {} } }],
      routes: { whatsapp__connection_status: { id: 'hub', url: 'http://hub.invalid/mcp' } },
      toolRequirement: connectorTelemetryToolRequirement('Is WhatsApp connected?'),
      requestUpstream: async () => {
        upstreamRequests += 1;
        return {
          ok: true,
          chunks: (async function* chunks() {
            yield 'data: {"choices":[{"delta":{"content":"WhatsApp is not connected.","tool_calls":[{"index":0,"id":"status","function":{"name":"whatsapp__connection_status","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n';
            yield 'data: [DONE]\n\n';
          }()),
        };
      },
      callTool: async () => ({ ok: false, isError: true, text: 'connector unavailable' }),
      write: chunk => written.push(chunk),
      logger: { log() {}, warn() {} },
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'required_tool_failed');
    assert.strictEqual(result.toolAttempted, true);
    assert.strictEqual(upstreamRequests, 1);
    assert.deepStrictEqual(written, []);
  });

  await check('tool documentation cannot satisfy message-read evidence', async () => {
    let requests = 0;
    const written = [];
    const result = await runOpenAiToolLoop({
      messages: [{ role: 'user', content: 'Read my WhatsApp messages' }],
      tools: [{ type: 'function', function: { name: 'whatsapp__get_tool_info' } }],
      routes: { whatsapp__get_tool_info: { id: 'hub', url: 'http://hub.invalid/mcp' } },
      toolRequirement: connectorTelemetryToolRequirement('Read my WhatsApp messages'),
      requestUpstream: async () => ({
        ok: true,
        chunks: (async function* chunks() {
          requests += 1;
          yield requests === 1
            ? 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"help","function":{"name":"whatsapp__get_tool_info","arguments":"{\\"tool_name\\":\\"list_messages\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n'
            : 'data: {"choices":[{"delta":{"content":"Your latest message says hello."},"finish_reason":"stop"}]}\n\n';
          yield 'data: [DONE]\n\n';
        }()),
      }),
      callTool: async () => ({ ok: true, isError: false, text: 'Documentation only; no messages.' }),
      write: chunk => written.push(chunk),
      logger: { log() {}, warn() {} },
    });
    assert.strictEqual(requests, 2);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'required_tool_not_used');
    assert.deepStrictEqual(written, []);
  });

  await check('budget synthesis never receives tools and rejects a disguised tool call', async () => {
    let requests = 0;
    let calls = 0;
    let finalTools;
    const written = [];
    const result = await runOpenAiToolLoop({
      messages: [{ role: 'user', content: 'List my WhatsApp chats' }],
      tools: [{ type: 'function', function: { name: 'whatsapp__list_chats' } }],
      routes: { whatsapp__list_chats: { id: 'hub', url: 'http://hub.invalid/mcp' } },
      toolRequirement: connectorTelemetryToolRequirement('List my WhatsApp chats'),
      maxIterations: 1,
      requestUpstream: async ({ tools }) => {
        requests += 1;
        if (requests === 2) finalTools = tools;
        return {
          ok: true,
          chunks: (async function* chunks() {
            yield 'data: {"choices":[{"delta":{"content":"A fabricated final answer.","tool_calls":[{"index":0,"id":"chat","function":{"name":"whatsapp__list_chats","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n';
          }()),
        };
      },
      callTool: async () => { calls += 1; return { ok: true, isError: false, text: 'Synthetic chat preview.' }; },
      write: chunk => written.push(chunk),
      logger: { log() {}, warn() {} },
    });
    assert.strictEqual(requests, 2);
    assert.strictEqual(finalTools, null);
    assert.strictEqual(calls, 1);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'max_iterations');
    assert.deepStrictEqual(written, []);
  });

  for (const readsMessage of [false, true]) {
    await check(`chat discovery cannot satisfy received-message evidence (${readsMessage ? 'corrected read' : 'still missing'})`, async () => {
      let requests = 0;
      const calls = [];
      const written = [];
      const result = await runOpenAiToolLoop({
        messages: [{ role: 'user', content: "What's my latest received WhatsApp message?" }],
        tools: ['whatsapp__list_chats', 'whatsapp__list_messages'].map(name => ({
          type: 'function', function: { name, parameters: {} },
        })),
        routes: {
          whatsapp__list_chats: { id: 'hub', url: 'http://hub.invalid/mcp' },
          whatsapp__list_messages: { id: 'hub', url: 'http://hub.invalid/mcp' },
        },
        toolRequirement: connectorTelemetryToolRequirement("What's my latest received WhatsApp message?"),
        requestUpstream: async ({ messages }) => {
          requests += 1;
          if (requests === 3) assert.match(messages.at(-1).content, /not a received-message read/);
          const tool = requests === 1 ? 'whatsapp__list_chats'
            : requests === 3 && readsMessage ? 'whatsapp__list_messages' : null;
          const delta = tool ? {
            tool_calls: [{
              index: 0, id: `read-${requests}`,
              function: { name: tool, arguments: tool.endsWith('list_messages') ? '{"chat":"123@lid"}' : '{}' },
            }],
          } : { content: requests === 4 ? 'Incoming evidence, scoped to one chat.' : 'Invented received message from activity preview.' };
          return {
            ok: true,
            chunks: (async function* chunks() {
              yield `data: ${JSON.stringify({ choices: [{ delta, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\n`;
              yield 'data: [DONE]\n\n';
            }()),
          };
        },
        callTool: async (_server, name) => {
          calls.push(name);
          return { ok: true, isError: false, text: name.endsWith('list_chats')
            ? '{"conversationOnly":true,"chats":[{"jid":"123@lid","lastActivity":"outgoing preview"}]}'
            : '[2026-10-12] Friend: Incoming evidence' };
        },
        write: chunk => written.push(chunk),
        logger: { log() {}, warn() {} },
      });
      assert.strictEqual(result.ok, readsMessage);
      assert.strictEqual(requests, readsMessage ? 4 : 3);
      assert.deepStrictEqual(calls, readsMessage
        ? ['whatsapp__list_chats', 'whatsapp__list_messages'] : ['whatsapp__list_chats']);
      assert.doesNotMatch(written.join(''), /Invented received message/);
      if (readsMessage) assert.match(written.join(''), /Incoming evidence/);
      else {
        assert.strictEqual(result.reason, 'required_tool_not_used');
        assert.deepStrictEqual(written, []);
      }
    });
  }

  await check('successful required telemetry permits one evidence-grounded answer', async () => {
    let upstreamRequests = 0;
    let toolCalls = 0;
    const written = [];
    const result = await runOpenAiToolLoop({
      messages: [{ role: 'user', content: 'Is Signal ready?' }],
      tools: [{ type: 'function', function: { name: 'signal__status', parameters: {} } }],
      routes: { signal__status: { id: 'hub', url: 'http://hub.invalid/mcp' } },
      toolRequirement: connectorTelemetryToolRequirement('Is Signal ready?'),
      requestUpstream: async () => {
        upstreamRequests += 1;
        if (upstreamRequests === 1) {
          return {
            ok: true,
            chunks: (async function* chunks() {
              yield 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"status","function":{"name":"signal__status","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n';
              yield 'data: [DONE]\n\n';
            }()),
          };
        }
        return {
          ok: true,
          chunks: (async function* chunks() {
            yield 'data: {"choices":[{"delta":{"content":"Signal reports ready."},"finish_reason":"stop"}]}\n\n';
            yield 'data: [DONE]\n\n';
          }()),
        };
      },
      callTool: async () => {
        toolCalls += 1;
        return { ok: true, isError: false, text: '{"ready":true}' };
      },
      write: chunk => written.push(chunk),
      logger: { log() {}, warn() {} },
    });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(upstreamRequests, 2);
    assert.strictEqual(toolCalls, 1);
    assert.match(written.join(''), /Signal reports ready/);
    assert.strictEqual(written[written.length - 1], 'data: [DONE]\n\n');
  });

  await check('the direct chat route fails closed before model generation', () => {
    const source = fs.readFileSync(
      process.env.MCP_SERVER_SRC || path.join(__dirname, '..', 'server.js'),
      'utf8',
    );
    assert.ok(source.length > 10000);
    const classifierStart = source.indexOf("app.post('/api/ai/route'");
    const routeStart = source.indexOf("app.post('/api/ai/chat'", classifierStart);
    const classifier = source.slice(classifierStart, routeStart);
    const route = source.slice(routeStart, source.indexOf('\n// Audio transcription', routeStart));
    const routeRequirement = classifier.indexOf('connectorTelemetryToolRequirement(text)');
    const routeModelSelection = classifier.indexOf('resolveRequestChatModel');
    assert.ok(routeRequirement > 0 && routeModelSelection > routeRequirement);
    assert.match(classifier, /toolRequirement\.mode === 'required'[^]*?connectorRequirementProfiles\(toolRequirement\)[^]*?return res\.json\(\{[^]*?route: 'mcp'/);
    const requirement = route.indexOf('connectorTelemetryToolRequirement(');
    const modelSelection = route.indexOf('resolveRequestChatModel');
    const siteRag = route.indexOf('withSiteRag');
    const unavailable = route.indexOf("toolRequirement.mode === 'required'");
    const loop = route.indexOf('runOpenAiToolLoop');
    assert.ok(requirement > 0 && modelSelection > requirement && siteRag > modelSelection);
    assert.match(route, /directToolRequirement\.mode === 'required'[^]*?connectorRequirementProfiles\(directToolRequirement\)[^]*?requiredTelemetryPreflight/);
    assert.match(route, /directToolRequirement\.mode === 'required'\s*\|\|\s*mcpBoundary\.reason === 'public-source-request'\s*\?\s*clean\s*:\s*await withAgentBoardContext/);
    assert.match(route, /req\.body\.mcp === true \|\| directToolRequirement\.mode === 'required'/);
    assert.match(route, /directToolRequirement\.mode === 'required'\s*\?\s*connectorRequirementProfiles\(directToolRequirement\)/);
    assert.ok(unavailable > requirement && loop > unavailable);
    assert.match(route, /catalogueSatisfiesRequirement\(catalogue, toolRequirement\)[^]*?unavailableTelemetryFrames[^]*?return res\.end\(\)/);
    assert.match(route, /if \(toolRequirement\.mode === 'required' && !res\.writableEnded\)[^]*?return res\.end\(\)[^]*?if \(!started && !res\.writableEnded\)/);
    assert.match(route, /Tools failed for this turn[^]*?answering with the selected model without tools/);
  });

  await check('client routing renders required telemetry failure instead of delegating to an agent', () => {
    const app = fs.readFileSync(
      process.env.MCP_APP_SRC || path.join(__dirname, '..', 'public', 'js', 'app.js'),
      'utf8',
    );
    assert.match(app, /body\.requiredTelemetryUnavailable === true[^]*?route: 'required-telemetry-unavailable'/);
    const classifierMatch = app.match(
      /function requiredConnectorTelemetryLabel\(text\) \{([^]*?)\n      \}\n      var pendingMcpTurnRoute/,
    );
    assert.ok(classifierMatch, 'browser telemetry classifier must be extractable');
    const capabilityMatch = app.match(
      /function requiredConnectorTelemetryCapability\(text\) \{([^]*?)\n      \}\n      function requiredConnectorTelemetryLabel/,
    );
    assert.ok(capabilityMatch, 'browser failure-copy capability helper must be extractable');
    const browserCapability = new Function('text', capabilityMatch[1]);
    const browserRequirement = new Function('text', 'requiredConnectorTelemetryCapability', classifierMatch[1]);
    assert.strictEqual(browserRequirement('Is WhatsApp connected right now?', browserCapability), 'WhatsApp');
    assert.strictEqual(browserRequirement('Can you check whether Signal is accessible?', browserCapability), 'Signal');
    assert.strictEqual(browserRequirement('Can I use Signal on two phones?', browserCapability), '');
    assert.strictEqual(browserRequirement('How can I check WhatsApp connection status?', browserCapability), '');
    assert.strictEqual(browserRequirement("What's my latest WhatsApp message?", browserCapability), 'WhatsApp');
    assert.strictEqual(browserCapability("What's my latest WhatsApp message?"), 'message-read');
    assert.match(app, /function renderRequiredTelemetryUnavailable\(route\)[^]*?No connection status is being asserted/);
    assert.match(app, /setTimeout\(function\(\) \{ controller\.abort\(\); \}, 65000\)/);
    assert.match(app, /\.catch\(function\(error\) \{\s*if \(requiredTelemetryLabel\) \{[^]*?requiredTelemetryUnavailable: true/);
    assert.match(app, /resolveMcpTurnRoute\(text\)\.then\(function\(route\) \{\s*if \(clearGeneration !== historyClearGeneration \|\| \(signal && signal\.aborted\)\) return null;\s*if \(route && route\.requiredTelemetryUnavailable === true\)[^]*?renderRequiredTelemetryUnavailable\(route\)[^]*?return;/);
  });

  await check('the actual Search-enabled dispatch preserves explicit private reads and their failures', async () => {
    const source = fs.readFileSync(
      process.env.MCP_APP_SRC || path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8',
    );
    const block = source.match(/\} else if \(\(isSearchEnabled \|\| shouldUseWebSearch\(text\)\)\s*&& !window\.FrostSourcePolicy\.sourceRequestPolicy\(text\)\.researchDenied\) \{([^]*?)^        \} else \{/m);
    assert.ok(block, 'the live Search-enabled dispatch must be extractable');
    for (const fixture of [
      { route: { route: 'mcp', provider: 'local', capabilityProfiles: ['whatsapp-message-read'] }, chats: 1, searches: 0, failures: 0 },
      { route: { route: 'mcp', provider: 'local', capabilityProfiles: ['communications-read'] }, chats: 1, searches: 0, failures: 0 },
      { route: { route: 'homeassistant', provider: 'openclaw', capabilityProfiles: ['home-control'] }, chats: 1, searches: 0, failures: 0 },
      { route: { requiredTelemetryUnavailable: true, capability: 'message-read', provider: 'local' }, chats: 0, searches: 0, failures: 1 },
      ...['network-read', 'media-read', 'protect-read', 'infrastructure-read', 'home-read', 'home-control']
        .map(profile => ({
          route: { route: 'mcp', provider: 'local', capabilityProfiles: [profile] },
          chats: 1, searches: 0, failures: 0,
        })),
      { route: { route: 'mcp', provider: 'local', capabilityProfiles: ['web-research'] }, chats: 0, searches: 1, failures: 0 },
      { route: { route: 'mcp', provider: 'local', capabilityProfiles: ['web-research', 'network-read'] }, chats: 1, searches: 0, failures: 0 },
      { route: { route: 'routing-error', error: 'Routing unavailable' }, chats: 0, searches: 0, failures: 1 },
      { route: null, chats: 0, searches: 1, failures: 0 },
    ]) {
      const calls = { chats: 0, searches: 0, failures: 0 };
      const context = {
        text: 'Read the current UniFi Network health using the read-only integration. Report actual health and its source; do not change anything.',
        userHistoryEntry: {},
        clearGeneration: 0, historyClearGeneration: 0, isStreaming: false,
        sendBtn: { disabled: true }, pendingMcpTurnRoute: null, isMcpEnabled: false,
        resolveMcpTurnRoute: async () => fixture.route,
        isMcpRoutingFailure: route => route && route.route === 'routing-error',
        publishRequestPath() {},
        renderRequiredTelemetryUnavailable: () => { calls.failures += 1; },
        surfaceMcpRoutingFailure: () => { calls.failures += 1; context.sendBtn.disabled = false; },
        doChat: () => { calls.chats += 1; },
        doSearchThenChat: () => { calls.searches += 1; },
      };
      vm.runInNewContext(block[1], context);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepStrictEqual(calls, { chats: fixture.chats, searches: fixture.searches, failures: fixture.failures });
      if (fixture.chats) {
        assert.strictEqual(context.pendingMcpTurnRoute, fixture.route);
        assert.deepStrictEqual(context.pendingMcpTurnRoute.capabilityProfiles, fixture.route.capabilityProfiles);
      } else {
        assert.strictEqual(context.pendingMcpTurnRoute, null);
      }
      if (fixture.failures) assert.strictEqual(context.sendBtn.disabled, false);
    }
  });

  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
