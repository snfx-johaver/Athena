'use strict';

// MCP connector settings and transport remain independent of native Chat.

const { MCP_UNSUPPORTED_PROVIDERS, isMcpEnabledFor, MCP_PROVIDERS } = require('../lib/mcpSettings');
const { listTools, listToolsCached, callTool, clearCatalogueCache, toOpenAiTool, REASONS } = require('../lib/mcpClient');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nMCP provider gating\n');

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
