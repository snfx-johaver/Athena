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
const { isConcreteReadTool } = require('../lib/mcpTelemetryContract');
const { responsePolicyDetailsMessage, withResponsePolicyDetails } = require('../lib/aiResponsePolicy');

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
    { name: 'signal__status', annotations: { readOnlyHint: true },
      description: 'Signal status', inputSchema: { type: 'object', properties: {} } },
    { name: 'media__delete_movie', annotations: { readOnlyHint: true, destructiveHint: true }, inputSchema: bigSchema },
    { name: 'media__unknown_tool', inputSchema: bigSchema },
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
  const diagnostics = [];
  const toRouting = overrides.toRoutingOpenAiTool || toRoutingOpenAiTool;
  const fn = vm.runInNewContext(
    server.slice(start, end) + '\nclassifyMcpTurn',
    {
      filterMcpCatalogue,
      isConcreteReadTool,
      DIRECT_TOOL_SELECTABLE,
      toOpenAiMcpTool: toOpenAiTool,
      toRoutingOpenAiTool: toRouting,
      createSseLineReader,
      createToolCallAccumulator,
      console: { warn: (...args) => diagnostics.push(args) },
      mcpUpstreamRequest: async (_provider, options) => {
        sent.push(options);
        return upstreamImpl(options);
      },
    },
  );
  return { fn, sent, diagnostics };
}

(async () => {
  const chunksOf = (text) => ({ ok: true, chunks: (async function* g() { yield text; })() });

  // the classifier request carries every selectable tool by exact name, no schema/description
  {
    const { fn, sent } = build(() => chunksOf(streamOf('media__search_movies')));
    const decision = await fn('local', 'qwen3.8:27b-q4_K_M', 'Search media', {}, catalogue, new AbortController().signal);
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
      ['unknown tool name', streamOf('made_up__tool'), 'routing-error'],
      ['tool outside the selectable set', streamOf('github__create_issue'), 'routing-error'],
      ['conflicting mutation metadata', streamOf('media__delete_movie'), 'routing-error'],
      ['unknown read surface', streamOf('media__unknown_tool'), 'routing-error'],
      ['retired UniFi Network hub tool', streamOf('network__get_health'), 'routing-error'],
      ['retired UniFi Protect hub tool', streamOf('protect__list_cameras'), 'routing-error'],
      ['unsupported action', 'data: {"choices":[{"delta":{"content":"NO_MCP_TOOL"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', 'agent'],
      ['ordinary conversation', 'data: {"choices":[{"delta":{"content":"CONVERSATION"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', 'conversation'],
      ['truncated conversation', 'data: {"choices":[{"delta":{"content":"CONVERSATION"}}]}\n\n', 'routing-error'],
      ['unknown intent', 'data: {"choices":[{"delta":{"content":"SURE"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', 'routing-error'],
      ['malformed stream', 'data: {broken}\n\ndata: [DONE]\n\n', 'routing-error'],
    ];
    for (const [label, body, route] of cases) {
      const { fn, diagnostics } = build(() => chunksOf(body));
      const d = await fn('local', 'qwen3.8:27b-q4_K_M', 'private-request-control', {}, catalogue,
        new AbortController().signal, { requestId: 'unsafe\nrequest-id' });
      ok(d.route === route && (!d.capabilityProfiles || d.capabilityProfiles.length === 0),
        'classifier ' + label + ' has explicit safe routing and no grant', JSON.stringify(d));
      if (route === 'routing-error') {
        const record = JSON.parse(diagnostics[0][1]);
        ok(diagnostics.length === 1 && record.requestId === null
          && !JSON.stringify(diagnostics).includes('private-request-control')
          && !JSON.stringify(diagnostics).includes('unsafe')
          && (label !== 'truncated conversation' || (!record.sawDone && record.finishReason === 'other'))
          && (label !== 'malformed stream' || record.malformed),
        'rejection shape is correlated without retaining private content or invalid IDs: ' + label);
      }
    }
    const { fn } = build(() => ({ ok: false, chunks: null }));
    const d = await fn('local', 'qwen3.8:27b-q4_K_M', 'x', {}, catalogue, new AbortController().signal);
    ok(d.route === 'routing-error' && d.reason === 'intent_classifier_unavailable',
      'upstream failure is explicit rather than a conversational fallback');
  }

  {
    const { fn, sent } = build(() => chunksOf(
      'data: {"choices":[{"delta":{"content":"CONVERSATION"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ));
    const decision = await fn('local', 'offline-model', 'Leg kort uit wat zwaartekracht is.', {},
      { ok: true, tools: [], routes: {} }, new AbortController().signal);
    ok(decision.route === 'conversation' && !decision.capabilityProfiles.length,
      'ordinary Dutch conversation is classified without any installed integration tool');
    ok(sent[0].tools.length === 0 && /delegated assignment/.test(sent[0].messages[0].content),
      'empty catalog still distinguishes conversation from real work without granting authority');
  }

  {
    const routeStart = server.indexOf("app.post('/api/ai/route'");
    const routeEnd = server.indexOf('// Chat completions', routeStart);
    assert.ok(routeStart > 0 && routeEnd > routeStart);
    const requestText = 'Tell me in 3 sentences what a rainbow is';
    for (const answer of ['CONVERSATION', 'CONVERSATION.']) {
      const { fn, sent, diagnostics } = build(() => chunksOf(
        'data: ' + JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: 'stop' }] })
          + '\n\ndata: [DONE]\n\n'));
      let handler;
      let cleaned = 0;
      vm.runInNewContext(server.slice(routeStart, routeEnd), {
        app: { post: (_path, _limit, _auth, route) => { handler = route; } },
        aiLimiter() {}, requireAuth() {}, CHAT_PROVIDERS: ['local'],
        simpleCommandKind: () => null, readJSON: () => ({ integrations: {} }),
        isChatProviderUsable: () => true,
        resolveMcpTrustBoundary: () => ({ privateMcpAllowed: true, trust: 'private' }),
        resolveMcpTimeoutMs: () => 1000, AbortController, AbortSignal,
        bindClientAbandonment: () => () => { cleaned++; },
        connectorTelemetryToolRequirement: () => ({ mode: 'none' }),
        unifiRouteDecision: () => null,
        resolveRequestChatModel: async () => ({ ok: true, model: 'local-fixture' }),
        setChatModelSelectionHeaders() {},
        classifyHomeAssistantTurn: async () => ({ ok: true, decision: null }),
        homeAssistantContext: () => null, isMcpEnabledFor: () => false,
        classifyMcpTurn: fn,
      });
      const response = { code: 200, status(code) { this.code = code; return this; },
        json(body) { this.body = body; return body; } };
      await handler({ id: 'rainbow-control', body: { text: requestText, provider: 'local' }, session: {} }, response);
      ok(response.code === (answer === 'CONVERSATION' ? 200 : 503)
        && response.body.route === (answer === 'CONVERSATION' ? 'conversation' : 'routing-error')
        && !(response.body.capabilityProfiles || []).length && cleaned === 1,
      'actual route admits only exact complete conversation classification, not a success fallback: ' + answer);
      ok(sent.length === 1 && sent[0].messages[1].content === requestText
        && sent[0].requestId === 'rainbow-control',
      'actual route preserves the exact rainbow request and correlates classifier lifecycle');
      if (answer !== 'CONVERSATION') {
        const record = JSON.parse(diagnostics[0][1]);
        ok(record.stage === 'intent-classifier' && record.requestId === 'rainbow-control'
          && record.reason === 'invalid_intent_classification' && record.finishReason === 'stop'
          && record.answerKind === 'other' && record.callCount === 0,
        'rejection diagnostics distinguish complete but invalid classifier output from provider failure');
        ok(!JSON.stringify(diagnostics).includes(requestText) && !JSON.stringify(diagnostics).includes(answer)
          && !JSON.stringify(diagnostics).includes('messages'),
        'bounded rejection diagnostics contain no prompt, answer text or tool payload');
      } else ok(diagnostics.length === 0, 'valid conversation is not logged as a rejected turn');
    }
  }

  // several selections keep every profile
  {
    const { fn } = build(() => chunksOf(streamOf('media__search_movies', 'signal__status')));
    const d = await fn('local', 'qwen3.8:27b-q4_K_M', 'x', {}, catalogue, new AbortController().signal);
    ok(d.capabilityProfiles.slice().sort().join() === 'communications-read,media-read', 'multiple chosen tools keep each profile', JSON.stringify(d));
  }

  // negative control: the old full-definition serialisation is detected by the size check
  {
    const { fn, sent } = build(() => chunksOf(streamOf('media__search_movies')), { toRoutingOpenAiTool: toOpenAiTool });
    await fn('local', 'qwen3.8:27b-q4_K_M', 'x', {}, catalogue, new AbortController().signal);
    const stub = Buffer.byteLength(JSON.stringify(sent[0].tools), 'utf8');
    const full = Buffer.byteLength(JSON.stringify(filterMcpCatalogue(catalogue, DIRECT_TOOL_SELECTABLE).tools.map(toOpenAiTool)), 'utf8');
    ok(!(stub < full / 4), 'control: serialising full definitions would fail the size assertion');
    ok(sent[0].tools.some((t) => t.function.description), 'control: full definitions would carry descriptions');
  }

  // server wiring is the helper, not the full serialiser
  ok(/tools: routingTools\.map\(toRoutingOpenAiTool\)/.test(server) && !/tools: routingTools\.map\(toOpenAiMcpTool\)/.test(server),
    'server routes through toRoutingOpenAiTool');

  {
    const policyStart = server.indexOf('  const conversationOnly = req.body.conversationOnly === true;');
    const policyEnd = server.indexOf('  const exactPersonaAnswer', policyStart);
    assert.ok(policyStart > 0 && policyEnd > policyStart);
    const policy = server.slice(policyStart, policyEnd);
    for (const extra of [{ mcp: true }, { webSearch: true }, { capabilityProfiles: ['home-control'] },
      { requireCapabilityEvidence: true }]) {
      const response = { status(code) { this.code = code; return this; },
        json(body) { this.body = body; return body; } };
      vm.runInNewContext(`(() => { ${policy} })()`, {
        req: { body: { conversationOnly: true, ...extra } }, res: response,
      });
      ok(response.code === 400 && response.body.reason === 'conversation_tool_conflict',
        'malicious conversation/tool combination is rejected before execution: ' + JSON.stringify(extra));
    }
    const nativeStart = server.indexOf("} else if (provider === 'openclaw') {");
    const native = server.slice(nativeStart);
    const call = native.match(/result = await runOpenclawAgentTurn\((\{[\s\S]*?\n        \})\);/);
    assert.ok(call, 'native chat call options found');
    const modelMessages = [{ role: 'user', content: 'Leg kort uit wat zwaartekracht is.' }];
    const responseModelMessages = withResponsePolicyDetails(
      modelMessages, responsePolicyDetailsMessage(modelMessages[0].content),
    );
    const options = vm.runInNewContext(`(${call[1]})`, {
      conversationOnly: true, req: { sessionID: 'owner-session' }, getGatewayEnv: () => ({}),
      model: '', responseModelMessages,
      pkg: { version: 'offline' }, openclawAbort: new AbortController(),
    });
    ok(options.toolPolicy === 'none' && options.preflightTools === true
      && options.sessionId === 'owner-session:conversation:v1',
    'real native conversation dispatch enforces server-owned tools-denied admission in an isolated session');
    ok(/const unifiDecision = !conversationOnly/.test(server)
      && /const homeAssistantClassification = !conversationOnly/.test(server)
      && /const sentinelLinkedin = !conversationOnly/.test(server),
    'conversation-only requests cannot enter competing private integration paths');

    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const bodyStart = app.indexOf('        var routedMcpTurn = pendingMcpTurnRoute;');
    const bodyEnd = app.indexOf('\n        .then(function(response)', bodyStart);
    assert.ok(bodyStart > 0 && bodyEnd > bodyStart);
    let body;
    vm.runInNewContext(`(() => { ${app.slice(bodyStart, bodyEnd)}; })()`, {
      pendingMcpTurnRoute: { route: 'conversation', provider: 'local', capabilityProfiles: [] },
      latestUserMessage: 'Leg kort uit wat zwaartekracht is.',
      isExplicitHomeAssistantControlRequest: () => false, resolveHomeAssistantControlProvider: () => '',
      currentProvider: 'openclaw', isMcpEnabled: true, directCapabilityDefaults: [],
      chatModel: 'selected-native-model', controller: { signal: undefined },
      chatHistory: [{ role: 'user', content: 'Leg kort uit wat zwaartekracht is.' }],
      window: { SNFXTime: require('../public/utils/siteTime') }, Intl,
      fetch: (_url, options) => { body = JSON.parse(options.body); },
    });
    ok(body.conversationOnly === true && body.mcp === false && !body.capabilityProfiles.length
      && body.provider === 'openclaw' && body.model === 'selected-native-model',
    'actual text conversation payload denies tools and preserves the selected native assistant/model');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
