'use strict';

// Regression probe for the MCP per-provider settings invariant.
//
// ---------------------------------------------------------------------------
// THE PROMISE THIS DEFENDS IS WRITTEN ON THE SCREEN
// ---------------------------------------------------------------------------
// public/admin/index.html, in the AI Chat Provider block, tells the operator:
//
//   "Every provider below keeps its own configuration at all times,
//    independently of which one is active -- saving here never clears another
//    provider's settings."
//
// The MCP checkboxes live inside that same block, under that same sentence. If
// ticking Local's box clears OpenAI's, the screen is lying — and it lies
// SILENTLY. There is no exception, no failed request, no log line, and no other
// test in this repo that would go red. The operator finds out when their tools
// stop working on a provider they never touched, days later, with no event to
// correlate it to.
//
// One line in lib/mcpSettings.js is the whole invariant:
//
//     if (!hasOwnProperty(incoming, provider)) continue;   // absent => untouched
//
// Replace that per-key merge with a whole-object assignment and everything
// still works, right up until someone saves a form that omits a provider.
// That is exactly the mutation exercised at the bottom of this file.
//
// ---------------------------------------------------------------------------
// AND THE SECOND INVARIANT: DEFAULT OFF
// ---------------------------------------------------------------------------
// This hub fronts 175 tools including 34 WhatsApp and 8 Signal tools that can
// send messages as the owner, 61 that can reconfigure his network, and 18 that
// are his cameras. A settings migration that defaults any provider to ON is a
// live tool-calling surface nobody asked for, arriving in an upgrade.
//
// Run: node tests/mcp-settings-independence.js

const fs = require('fs');
const path = require('path');
const {
  MCP_PROVIDERS,
  MCP_UNSUPPORTED_PROVIDERS,
  applyMcpSettings,
  defaultMcpSettings,
  isMcpEnabledFor,
  resolveEnabledProviders,
  resolveServers,
  resolveTimeoutMs,
  MAX_SERVERS,
  MAX_TIMEOUT_MS,
} = require('../lib/mcpSettings');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nMCP settings\n');

// ---------------------------------------------------------------------------
// The provider list is DERIVED, and that has to stay true
// ---------------------------------------------------------------------------
// MCP_PROVIDERS is a hand-written copy of server.js's CHAT_PROVIDERS. Five
// hand-written keys is exactly how a sixth chat provider gets added with no MCP
// support, no checkbox and nothing to notice. So the two lists are parsed out of
// their respective files and compared: adding a provider to server.js without
// adding it here turns this suite RED rather than shipping a silent gap.
const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const chatProvidersMatch = serverSource.match(/const CHAT_PROVIDERS = \[([^\]]+)\]/);
ok(Boolean(chatProvidersMatch), 'CHAT_PROVIDERS is still findable in server.js');
const chatProviders = chatProvidersMatch
  ? chatProvidersMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
  : [];
// Non-emptiness first: a regex that matched nothing would make every comparison
// below vacuously true, which is the same silent-success shape this guard exists
// to prevent.
ok(chatProviders.length >= 5, 'the parsed provider list is non-empty', JSON.stringify(chatProviders));
ok(chatProviders.join(',') === MCP_PROVIDERS.join(','),
  'MCP_PROVIDERS matches server.js CHAT_PROVIDERS exactly',
  `server.js: ${chatProviders.join(',')}\n      mcpSettings: ${MCP_PROVIDERS.join(',')}`);

// ---------------------------------------------------------------------------
// Default off
// ---------------------------------------------------------------------------
const defaults = defaultMcpSettings();
ok(MCP_PROVIDERS.every((p) => defaults.mcpEnabledProviders[p] === false),
  'every provider defaults to OFF',
  JSON.stringify(defaults.mcpEnabledProviders));
ok(Array.isArray(defaults.mcpServers) && defaults.mcpServers.length === 0,
  'no MCP servers are configured by default');
ok(MCP_PROVIDERS.every((p) => isMcpEnabledFor(p, {}) === false),
  'a deployment with no MCP settings at all has MCP off for every provider');
ok(MCP_PROVIDERS.every((p) => isMcpEnabledFor(p, defaults) === false),
  'a freshly defaulted deployment has MCP off for every provider');

// ---------------------------------------------------------------------------
// THE INDEPENDENCE INVARIANT
// ---------------------------------------------------------------------------
const configured = {
  mcpEnabledProviders: { local: true, openai: true, anthropic: false, hermes: true, openclaw: false },
  mcpServers: [{ id: 'hub', name: 'NAS hub', url: 'http://192.168.1.5:10550/mcp', enabled: true }],
  mcpTimeoutMs: '15000',
};

// Saving ONLY the local flag.
const afterLocalSave = applyMcpSettings(configured, { mcpEnabledProviders: { local: false } });
ok(afterLocalSave.mcpEnabledProviders.local === false, 'the saved provider changes');
ok(afterLocalSave.mcpEnabledProviders.openai === true,
  'saving LOCAL does not clear OPENAI',
  JSON.stringify(afterLocalSave.mcpEnabledProviders));
ok(afterLocalSave.mcpEnabledProviders.hermes === true,
  'saving LOCAL does not clear HERMES',
  JSON.stringify(afterLocalSave.mcpEnabledProviders));

// Saving ONLY the openai flag, from the other direction — because a merge bug
// that happens to preserve the first key tested is a real possibility.
const afterOpenAiSave = applyMcpSettings(configured, { mcpEnabledProviders: { openai: false } });
ok(afterOpenAiSave.mcpEnabledProviders.local === true,
  'saving OPENAI does not clear LOCAL',
  JSON.stringify(afterOpenAiSave.mcpEnabledProviders));
ok(afterOpenAiSave.mcpEnabledProviders.hermes === true, 'saving OPENAI does not clear HERMES');

// A save that touches only the server list must not disturb any flag.
const afterServerSave = applyMcpSettings(configured, {
  mcpServers: [{ id: 'hub', name: 'NAS hub', url: 'http://192.168.1.5:10550/mcp', enabled: true }],
});
ok(afterServerSave.mcpEnabledProviders.local === true && afterServerSave.mcpEnabledProviders.openai === true,
  'editing the server list leaves every provider flag alone',
  JSON.stringify(afterServerSave.mcpEnabledProviders));

// A save that mentions no MCP key at all must not create or clear anything.
const unrelated = applyMcpSettings(configured, { openaiModel: 'gpt-4o' });
ok(JSON.stringify(unrelated.mcpEnabledProviders) === JSON.stringify(configured.mcpEnabledProviders),
  'a save with no MCP keys leaves the flags byte-identical');
ok(JSON.stringify(unrelated.mcpServers) === JSON.stringify(configured.mcpServers),
  'a save with no MCP keys leaves the server list byte-identical');

// The original object is not mutated. A merge that writes through to `current`
// would make the "before" state unobservable and every comparison above
// meaningless.
ok(configured.mcpEnabledProviders.local === true, 'applyMcpSettings does not mutate its input');

// ---------------------------------------------------------------------------
// Coercion: only a real JSON true switches a tool surface on
// ---------------------------------------------------------------------------
const truthy = applyMcpSettings({}, { mcpEnabledProviders: { local: 'true' } });
ok(truthy.mcpEnabledProviders.local === false,
  'the STRING "true" does not enable a provider',
  JSON.stringify(truthy.mcpEnabledProviders));
ok(applyMcpSettings({}, { mcpEnabledProviders: { local: 1 } }).mcpEnabledProviders.local === false,
  'the number 1 does not enable a provider');
ok(applyMcpSettings({}, { mcpEnabledProviders: { local: true } }).mcpEnabledProviders.local === true,
  'a real JSON true does enable a provider');

// An unknown provider id is dropped, not stored. Storing it would leave a
// permanent orphan key in settings.json that no UI renders and no code reads.
const typo = applyMcpSettings({}, { mcpEnabledProviders: { locel: true, local: true } });
ok(!('locel' in typo.mcpEnabledProviders), 'an unknown provider id is dropped', JSON.stringify(typo.mcpEnabledProviders));
ok(typo.mcpEnabledProviders.local === true, 'the valid sibling of a typo still applies');

// ---------------------------------------------------------------------------
// Providers that cannot carry tools are pinned false at the storage layer
// ---------------------------------------------------------------------------
// The admin UI disables these checkboxes, but the UI is not the only guard: a
// hand-made PUT must not be able to store a claim the code cannot honour.
for (const provider of Object.keys(MCP_UNSUPPORTED_PROVIDERS)) {
  const forced = applyMcpSettings({}, { mcpEnabledProviders: { [provider]: true } });
  ok(forced.mcpEnabledProviders[provider] === false,
    `${provider} cannot be stored as enabled`,
    JSON.stringify(forced.mcpEnabledProviders));
  ok(isMcpEnabledFor(provider, {
    mcpEnabledProviders: { [provider]: true },
    mcpServers: [{ id: 'h', name: 'h', url: 'http://x/mcp', enabled: true }],
  }) === false, `${provider} is refused at the gate even with the flag forced true`);
  ok(typeof MCP_UNSUPPORTED_PROVIDERS[provider] === 'string' && MCP_UNSUPPORTED_PROVIDERS[provider].trim(),
    `${provider} carries a reason the UI can render`);
}

// ---------------------------------------------------------------------------
// Server list sanitising
// ---------------------------------------------------------------------------
const servers = applyMcpSettings({}, {
  mcpServers: [
    { name: 'good', url: 'http://192.168.1.5:10550/mcp', enabled: true },
    { name: 'ws', url: 'ws://192.168.1.5:10550/mcp', enabled: true },
    { name: 'file', url: 'file:///etc/passwd', enabled: true },
    { name: 'dup', url: 'http://192.168.1.5:10550/mcp', enabled: true },
    { name: 'nourl', enabled: true },
    null,
  ],
});
ok(servers.mcpServers.length === 1, 'only the valid, unique http server survives', JSON.stringify(servers.mcpServers));
ok(servers.mcpServers[0].url === 'http://192.168.1.5:10550/mcp', 'the surviving server keeps its URL');
ok(servers.mcpServers[0].id, 'a server with no id is given one');
ok(applyMcpSettings({}, { mcpServers: [{ url: 'http://a/mcp' }] }).mcpServers[0].enabled === false,
  'a server with no explicit enabled flag is stored disabled');

const many = applyMcpSettings({}, {
  mcpServers: Array.from({ length: MAX_SERVERS + 5 }, (_, i) => ({ url: `http://h${i}/mcp`, enabled: true })),
});
ok(many.mcpServers.length === MAX_SERVERS, `the server list is capped at ${MAX_SERVERS}`, String(many.mcpServers.length));

ok(applyMcpSettings({}, { mcpServers: 'not an array' }).mcpServers.length === 0,
  'a non-array server list becomes empty rather than throwing');
ok(resolveServers({ mcpServers: 'nope' }).length === 0, 'a corrupt stored server list reads as empty');

// ---------------------------------------------------------------------------
// Timeout
// ---------------------------------------------------------------------------
ok(resolveTimeoutMs({}) === Number(defaults.mcpTimeoutMs),
  'an absent timeout resolves to exactly the documented default',
  `${resolveTimeoutMs({})} vs ${defaults.mcpTimeoutMs}`);
ok(resolveTimeoutMs({ mcpTimeoutMs: '' }) > 0, 'an empty timeout resolves to the default');
ok(resolveTimeoutMs({ mcpTimeoutMs: 'abc' }) > 0, 'a non-numeric timeout resolves to the default');
ok(resolveTimeoutMs({ mcpTimeoutMs: '999999' }) === MAX_TIMEOUT_MS, 'an oversized timeout is clamped');
ok(applyMcpSettings({}, { mcpTimeoutMs: '-5' }).mcpTimeoutMs === String(defaults.mcpTimeoutMs),
  'a negative timeout falls back to the default rather than being stored');

// ---------------------------------------------------------------------------
// The gate: capability AND flag AND a server
// ---------------------------------------------------------------------------
const withServerNoFlag = { mcpEnabledProviders: { local: false }, mcpServers: [{ id: 'a', name: 'a', url: 'http://a/mcp', enabled: true }] };
ok(isMcpEnabledFor('local', withServerNoFlag) === false, 'a configured server with the flag off is off');

const withFlagNoServer = { mcpEnabledProviders: { local: true }, mcpServers: [] };
ok(isMcpEnabledFor('local', withFlagNoServer) === false, 'a ticked flag with no servers is off, not an error');

const withDisabledServer = { mcpEnabledProviders: { local: true }, mcpServers: [{ id: 'a', name: 'a', url: 'http://a/mcp', enabled: false }] };
ok(isMcpEnabledFor('local', withDisabledServer) === false, 'a ticked flag with only DISABLED servers is off');

const live = { mcpEnabledProviders: { local: true }, mcpServers: [{ id: 'a', name: 'a', url: 'http://a/mcp', enabled: true }] };
ok(isMcpEnabledFor('local', live) === true, 'flag on plus an enabled server is on');
ok(isMcpEnabledFor('openai', live) === false, 'a provider whose flag is absent stays off even when another is on');
ok(isMcpEnabledFor('nonsense', live) === false, 'an unknown provider id is never enabled');

// resolveEnabledProviders never invents a key and never omits one.
const resolved = resolveEnabledProviders({ mcpEnabledProviders: { local: true, ghost: true } });
ok(Object.keys(resolved).join(',') === MCP_PROVIDERS.join(','),
  'resolveEnabledProviders returns exactly the known providers',
  JSON.stringify(resolved));

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
