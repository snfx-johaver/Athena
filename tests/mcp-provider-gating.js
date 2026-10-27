'use strict';

// Regression probe for WHERE MCP tools are allowed to appear, and for the
// client's promise that a broken hub can never take chat down.
//
// ---------------------------------------------------------------------------
// TWO GATES, BOTH REQUIRED
// ---------------------------------------------------------------------------
// The admin checkbox grants the CAPABILITY for a provider. The chat toggle asks
// for tools on THIS turn. /api/ai/chat must require both. Dropping either is a
// one-word edit that no behavioural test would notice on a correctly configured
// machine — the feature keeps working, it just also works when it should not.
// Given what is behind this hub (34 WhatsApp and 8 Signal tools that message
// people as the owner, 61 that reconfigure his network, 18 cameras), "it
// activates when nobody asked" is the failure that matters.
//
// So the gate is asserted structurally, out of server.js itself. A behavioural
// test cannot see a missing condition; a source assertion can.
//
// ---------------------------------------------------------------------------
// AND THE PROVIDERS THAT MUST NEVER BE OFFERED TOOLS
// ---------------------------------------------------------------------------
// OpenClaw cannot carry them: runOpenclawAgentTurn() takes env, messages,
// sessionId, clientVersion and signal — there is no tools channel, because that
// path hands the turn to a gateway over a WebSocket and this process never
// speaks to a model on it. Anthropic could carry them but on a different
// protocol that is not wired here. Both are named in MCP_UNSUPPORTED_PROVIDERS
// and both must be absent from the upstream request builder — not present and
// unreachable, ABSENT, so there is no half-written translation for a later edit
// to accidentally enable.
//
// Run: node tests/mcp-provider-gating.js

const fs = require('fs');
const path = require('path');
const { MCP_UNSUPPORTED_PROVIDERS, isMcpEnabledFor, MCP_PROVIDERS } = require('../lib/mcpSettings');
const { listTools, listToolsCached, callTool, clearCatalogueCache, toOpenAiTool, REASONS } = require('../lib/mcpClient');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nMCP provider gating\n');

// ---------------------------------------------------------------------------
// The gate, read out of server.js
// ---------------------------------------------------------------------------
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const capabilityProfiles = fs.readFileSync(
  path.join(__dirname, '..', 'lib', 'capabilityProfiles.js'),
  'utf8',
);

// Non-emptiness before anything is judged: a read that returned nothing would
// make every "contains" assertion below vacuously false and every "does not
// contain" vacuously true, which is the silent-success shape these guards exist
// to prevent.
ok(source.length > 10000, 'server.js was actually read', `${source.length} bytes`);

const chatRouteStart = source.indexOf("app.post('/api/ai/chat'");
ok(chatRouteStart > 0, 'the chat route is still findable');
const routeStart = source.indexOf("app.post('/api/ai/route'");
ok(routeStart > 0 && routeStart < chatRouteStart,
  'the MCP-aware route classifier is registered before chat');
const routeSource = source.slice(routeStart, chatRouteStart);
ok(/listMcpToolsCached\(resolveMcpServers\(int\)/.test(routeSource)
    && /classifyMcpTurn\(\s*provider,\s*model,\s*text,\s*int,\s*catalogue,/.test(routeSource),
  'Agent-mode routing is based on the live MCP catalogue');
ok(/For any state-changing request, answer exactly NO_MCP_TOOL; never substitute a prerequisite read/.test(source),
  'aggregate state-changing work stays outside the automatic read route');
ok(/const routingTools = filtered\.tools\.filter\(isConcreteReadTool\)/.test(source)
    && /routingNames\.has\(call\.name\)/.test(source),
  'classifier admission requires an actually offered concrete read, not just its namespace');
ok(/classifyHomeAssistantTurn\([^]*?tools:\s*\[HOME_ASSISTANT_ROUTE_TOOL\]/.test(source)
    && /const homeAssistantClassification = await classifyHomeAssistantTurn\(/.test(routeSource),
  'Home Assistant classification uses a non-executing synthetic route tool');
ok(/classifyHomeAssistantTurn\([^]*?const homeAssistantDecision = homeAssistantClassification\.decision;[^]*?if \(homeAssistantDecision\) return res\.json\(homeAssistantDecision\)/.test(routeSource),
  'Home Assistant routing is decided before the aggregate MCP catalogue is required');
ok(/homeAssistantClassifierProvider\(provider\)/.test(source)
    && /classifierProvider !== provider[^]*?resolveRequestChatModel\(\s*classifierProvider,\s*''/.test(source),
  'unsupported answer providers use the deterministic local-only classifier fallback');
ok(/if \(!homeAssistantClassification\.ok\)[^]*?status\(503\)[^]*?Home Assistant routing classifier is unavailable/.test(routeSource),
  'an unavailable HA classifier fails explicitly instead of falling through to agent routing');
ok(/async function classifyHomeAssistantTurn[^]*?createHomeAssistantClassifierCallAccumulator\(\)[^]*?let sawDone = false;[^]*?let finishReason = '';[^]*?let malformed = false;[^]*?for await \(const chunk of upstream\.chunks\)[^]*?return homeAssistantClassificationFromStream\([^]*?catch \{[^]*?homeassistant_classifier_unavailable/.test(source),
  'classifier model, transport, stream, and malformed tool-call failures share the explicit unavailable path');
const chatRouteEnd = source.indexOf("\n// Audio transcription", chatRouteStart);
const chatRoute = source.slice(chatRouteStart, chatRouteEnd > chatRouteStart ? chatRouteEnd : chatRouteStart + 30000);

ok(/const homeAssistantClassification = !conversationOnly && latestUserText\.trim\(\)[^]*?await classifyHomeAssistantTurn\([^]*?const homeAssistantDecision = homeAssistantClassification[^]*?if \(homeAssistantDecision\)/.test(chatRoute)
    && /agentId:\s*HOME_ASSISTANT_AGENT_ID/.test(chatRoute),
  'tool-enabled chat turns are server-classified and only HA decisions execute through OpenClaw HEARTH');
ok(!/allowHomeAssistant/.test(chatRoute)
    && /if \(capability === 'homeassistant'\) continue;/.test(capabilityProfiles),
  'the aggregate MCP catalogue can never restore a second Home Assistant owner');
ok(/parseHomeAssistantReceipt\(result\.text\)/.test(chatRoute)
    && /Home Assistant result could not be verified/.test(chatRoute),
  'HEARTH results require a valid structured verification receipt');
ok(/const mcpRequested = req\.body\.mcp === true \|\| directToolRequirement\.mode === 'required'/.test(chatRoute),
  'optional tools require the per-turn toggle while required read-only telemetry activates automatically',
  'the optional toggle or required telemetry exception is missing');
ok(/isMcpEnabledFor\(provider, int\)/.test(chatRoute),
  'the chat route requires the admin flag for the ACTIVE provider',
  'the admin gate is missing, or is not keyed to the resolved provider');
ok(/if \(toolRequirement\.mode === 'required' && !res\.writableEnded\)[^]*?unavailableTelemetryFrames[^]*?return res\.end\(\)[^]*?if \(!started && !res\.writableEnded\)[^]*?mcpUpstreamRequest\(provider,\s*\{[^]*?tools:\s*null[^]*?Tools failed for this turn/.test(chatRoute),
  'only optional tool-loop failures retry the selected provider without tools',
  'an optional tool failure can still take the entire chat turn down');
ok(/\[MCP\] chat tool loop failed:/.test(chatRoute),
  'tool-loop failures are logged with their actual reason');

// `provider` must already be resolved where the gate runs. Gating on the admin
// DEFAULT while the turn is served by a picker-selected provider would inject
// tools for the wrong backend — correct-looking and wrong.
const gateIndex = chatRoute.indexOf('isMcpEnabledFor(provider, int)');
const resolveIndex = chatRoute.indexOf('provider = getCloudProvider()');
ok(resolveIndex > 0 && gateIndex > resolveIndex,
  'the gate runs AFTER the provider for this turn is resolved',
  `resolve at ${resolveIndex}, gate at ${gateIndex}`);

// ---------------------------------------------------------------------------
// The upstream builder offers no path for the unsupported providers
// ---------------------------------------------------------------------------
const builderStart = source.indexOf('async function mcpUpstreamRequest');
ok(builderStart > 0, 'the MCP upstream request builder is still findable');
const builderEnd = source.indexOf("\n// Chat completions", builderStart);
const builder = source.slice(builderStart, builderEnd > 0 ? builderEnd : builderStart + 4000);
ok(builder.length > 200, 'the builder body was actually extracted', `${builder.length} bytes`);

for (const provider of Object.keys(MCP_UNSUPPORTED_PROVIDERS)) {
  ok(!new RegExp(`provider === '${provider}'`).test(builder),
    `the upstream builder has no '${provider}' branch`,
    `an unsupported provider has a code path in mcpUpstreamRequest`);
}
ok(/provider === 'openai'/.test(builder), 'the builder does handle openai');
ok(/provider === 'hermes'/.test(builder), 'the builder does handle hermes');
ok(/tool_choice:\s*'auto'/.test(builder),
  'OpenAI-compatible MCP requests explicitly allow automatic tool selection');

// Anthropic's own endpoint must not appear in the MCP builder at all. It is a
// different protocol; a stray reference would be the beginning of a half-wired
// translation.
ok(!/api\.anthropic\.com/.test(builder), 'the builder never calls the Anthropic API');

// ---------------------------------------------------------------------------
// The behavioural matrix
// ---------------------------------------------------------------------------
const servers = [{ id: 'hub', name: 'NAS hub', url: 'http://192.168.1.5:10550/mcp', enabled: true }];
const allOn = {
  mcpServers: servers,
  mcpEnabledProviders: Object.fromEntries(MCP_PROVIDERS.map((p) => [p, true])),
};
for (const provider of MCP_PROVIDERS) {
  const unsupported = Object.prototype.hasOwnProperty.call(MCP_UNSUPPORTED_PROVIDERS, provider);
  ok(isMcpEnabledFor(provider, allOn) === !unsupported,
    `with every flag forced on, ${provider} is ${unsupported ? 'still refused' : 'enabled'}`,
    String(isMcpEnabledFor(provider, allOn)));
}

const allOff = { mcpServers: servers, mcpEnabledProviders: {} };
ok(MCP_PROVIDERS.every((p) => isMcpEnabledFor(p, allOff) === false),
  'with no flags set, no provider gets tools even with a server configured');

const onlyLocal = { mcpServers: servers, mcpEnabledProviders: { local: true } };
ok(isMcpEnabledFor('local', onlyLocal) === true, 'the one enabled provider gets tools');
ok(['openai', 'hermes'].every((p) => isMcpEnabledFor(p, onlyLocal) === false),
  'the other providers do not get tools because one is enabled');

// THE THIRD LEG OF THE GATE, and the one a mutation probe caught missing here.
//
// A ticked provider with nothing to call is not "enabled with an empty
// catalogue" -- it must be off. Without this, a fresh install where somebody
// ticks LOCAL before adding a hub starts sending a tools array built from a
// failed lookup on every turn, and the only symptom is latency. Worse, the
// gate would then be satisfied by configuration that does not exist, so
// "enabled" would stop meaning "can actually call something".
ok(isMcpEnabledFor('local', { mcpServers: [], mcpEnabledProviders: { local: true } }) === false,
  'A TICKED PROVIDER WITH NO SERVERS AT ALL IS STILL OFF',
  'the gate must require somewhere to call, not just permission to call');
ok(isMcpEnabledFor('local', {
  mcpServers: [{ id: 'a', name: 'a', url: 'http://a/mcp', enabled: false }],
  mcpEnabledProviders: { local: true },
}) === false,
  'a ticked provider whose only server is DISABLED is off',
  'disabling the last server is how an operator turns this off in a hurry --\n      '
  + 'it has to be as final as unticking the provider');
ok(isMcpEnabledFor('local', {
  mcpServers: [
    { id: 'a', name: 'a', url: 'http://a/mcp', enabled: false },
    { id: 'b', name: 'b', url: 'http://b/mcp', enabled: true },
  ],
  mcpEnabledProviders: { local: true },
}) === true,
  'one enabled server among disabled ones is enough',
  'the requirement is "somewhere to call", not "every server enabled"');

// ---------------------------------------------------------------------------
// THE CLIENT NEVER REJECTS -- the four ways a hub goes wrong
// ---------------------------------------------------------------------------
// Every one of these must RESOLVE. A rejection here would propagate out of the
// chat route as an unhandled failure and take the turn with it, which is the
// exact outcome the whole fail-safe design exists to prevent.
const oneServer = [{ id: 'a', name: 'hub', url: 'http://hub.invalid/mcp', enabled: true }];

async function main() {
  // 1. unreachable
  const unreachable = await listTools(oneServer, {
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  ok(unreachable.ok === false, 'an unreachable hub resolves to not-ok rather than throwing');
  ok(unreachable.tools.length === 0, 'an unreachable hub yields no tools');
  ok(unreachable.errors[0] && unreachable.errors[0].reason === REASONS.UNREACHABLE,
    'an unreachable hub is named as unreachable', JSON.stringify(unreachable.errors));

  // 2. slow -> the abort surfaces as a timeout, distinctly from unreachable.
  // Those need different fixes (raise the timeout vs. fix the host), so
  // collapsing them would make the admin panel's diagnosis wrong.
  const timedOut = await listTools(oneServer, {
    fetchImpl: async () => { const e = new Error('The operation was aborted'); e.name = 'TimeoutError'; throw e; },
  });
  ok(timedOut.errors[0] && timedOut.errors[0].reason === REASONS.TIMEOUT,
    'a slow hub is named as a timeout, not as unreachable', JSON.stringify(timedOut.errors));

  // 3. garbage
  const garbage = await listTools(oneServer, {
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>proxy error</html>' }),
  });
  ok(garbage.ok === false, 'a garbled body resolves to not-ok rather than throwing');
  ok(garbage.errors[0] && garbage.errors[0].reason === REASONS.BAD_BODY,
    'a garbled body is named as a bad body', JSON.stringify(garbage.errors));

  // 4. HTTP error
  const http500 = await listTools(oneServer, {
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => '' }),
  });
  ok(http500.errors[0] && http500.errors[0].reason === REASONS.HTTP_ERROR,
    'an HTTP error is named as such', JSON.stringify(http500.errors));

  // A JSON-RPC level error is not a transport error.
  const rpcError = await listTools(oneServer, {
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'event: message\ndata: {"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Method not found"}}\n\n' }),
  });
  ok(rpcError.errors[0] && rpcError.errors[0].reason === REASONS.RPC_ERROR,
    'a JSON-RPC error is distinguished from a transport failure', JSON.stringify(rpcError.errors));

  // No servers configured at all.
  const none = await listTools([], {});
  ok(none.ok === false && none.reason === REASONS.NOT_CONFIGURED, 'no configured servers is its own reason', none.reason);
  const disabledOnly = await listTools([{ id: 'a', name: 'a', url: 'http://a/mcp', enabled: false }], {});
  ok(disabledOnly.reason === REASONS.NOT_CONFIGURED, 'only-disabled servers reads as not configured');

  // callTool has the same contract.
  const deadCall = await callTool({ id: 'a', url: 'http://hub.invalid/mcp' }, 'homeassistant__get_version', {}, {
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  ok(deadCall.ok === false && deadCall.isError === true, 'a tool call against a dead hub resolves to an error result');
  ok(deadCall.text.includes('homeassistant__get_version'),
    'the error text names the tool so the model can explain it', deadCall.text);
  const noServer = await callTool(null, 'x', {});
  ok(noServer.isError === true, 'a tool with no routed server resolves rather than throwing');

  // ---------------------------------------------------------------------------
  // PARTIAL AVAILABILITY -- one hub up, one down
  // ---------------------------------------------------------------------------
  // A degraded catalogue is still useful. Losing the working hub because a
  // second one is offline would turn one broken server into a total outage.
  const toolsBody = (names) => 'event: message\ndata: '
    + JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: names.map((n) => ({ name: n, description: n, inputSchema: { type: 'object', properties: {} } })) } })
    + '\n\n';

  const mixed = await listTools(
    [
      { id: 'up', name: 'up', url: 'http://up/mcp', enabled: true },
      { id: 'down', name: 'down', url: 'http://down/mcp', enabled: true },
    ],
    {
      fetchImpl: async (url) => {
        if (url.includes('down')) throw new Error('ECONNREFUSED');
        return { ok: true, status: 200, text: async () => toolsBody(['homeassistant__get_version']) };
      },
    },
  );
  ok(mixed.ok === true, 'one working hub survives another being down');
  ok(mixed.tools.length === 1, 'the working hub contributes its tools', String(mixed.tools.length));
  ok(mixed.errors.length === 1, 'the broken hub is still reported', JSON.stringify(mixed.errors));
  ok(mixed.routes.homeassistant__get_version.id === 'up', 'the tool routes back to the hub that offered it');

  // ---------------------------------------------------------------------------
  // DUPLICATE TOOLS ARE DROPPED AND NAMED, NOT SHADOWED
  // ---------------------------------------------------------------------------
  // Two hubs both fronting a Home Assistant is a configuration an operator can
  // reach. "First one wins" silently routes the owner's house to whichever
  // happens to be listed first. A capability the model cannot see is visible;
  // one that runs against the wrong house is not.
  const dup = await listTools(
    [
      { id: 'one', name: 'one', url: 'http://one/mcp', enabled: true },
      { id: 'two', name: 'two', url: 'http://two/mcp', enabled: true },
    ],
    { fetchImpl: async () => ({ ok: true, status: 200, text: async () => toolsBody(['homeassistant__entity_action']) }) },
  );
  ok(dup.tools.length === 1, 'a duplicate tool name appears once', String(dup.tools.length));
  ok(dup.warnings.length === 1, 'the dropped duplicate produces a warning', JSON.stringify(dup.warnings));
  ok(dup.warnings[0].includes('homeassistant__entity_action'), 'the warning names the tool', dup.warnings[0]);

  // ---------------------------------------------------------------------------
  // Cache: a dead host must not add its timeout to every request
  // ---------------------------------------------------------------------------
  clearCatalogueCache();
  let fetches = 0;
  const countingFetch = async () => { fetches += 1; return { ok: true, status: 200, text: async () => toolsBody(['a__b']) }; };
  const cachedServers = [{ id: 'c', name: 'c', url: 'http://cached/mcp', enabled: true }];
  await listToolsCached(cachedServers, { fetchImpl: countingFetch });
  await listToolsCached(cachedServers, { fetchImpl: countingFetch });
  ok(fetches === 1, 'a second lookup is served from cache', String(fetches));

  // Editing the server list must invalidate it, otherwise an operator fixes
  // their config and nothing happens — indistinguishable from a broken feature.
  await listToolsCached([{ id: 'd', name: 'd', url: 'http://other/mcp', enabled: true }], { fetchImpl: countingFetch });
  ok(fetches === 2, 'changing the server list bypasses the cache', String(fetches));
  clearCatalogueCache();
  await listToolsCached(cachedServers, { fetchImpl: countingFetch });
  ok(fetches === 3, 'clearing the cache forces a refetch', String(fetches));

  // ---------------------------------------------------------------------------
  // Tool conversion
  // ---------------------------------------------------------------------------
  // `parameters` is load-bearing, not padding: Ollama rejects a tool without it,
  // and this hub ships tools that legitimately take no arguments —
  // homeassistant__get_version, the one verified end to end, is one of them.
  const converted = toOpenAiTool({ name: 'homeassistant__get_version', description: 'v' });
  ok(converted.type === 'function', 'a converted tool is an OpenAI function tool');
  ok(converted.function.parameters && converted.function.parameters.type === 'object',
    'a tool with no inputSchema still gets an object schema', JSON.stringify(converted));
  const withSchema = toOpenAiTool({ name: 'x', description: 'y', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } });
  ok(withSchema.function.parameters.properties.q.type === 'string', 'a real inputSchema is passed through');
  ok(toOpenAiTool({ name: 'x', description: 'z'.repeat(5000) }).function.description.length <= 1024,
    'an overlong description is bounded');

  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
