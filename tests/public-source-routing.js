'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { responsePolicyDetailsMessage, withResponsePolicyDetails } = require('../lib/aiResponsePolicy');
const root = path.join(__dirname, '..');
const paths = {
  policy: 'public/js/frost/sourcePolicy.js',
  boundary: 'lib/mcpTrustBoundary.js',
  app: 'public/js/app.js',
  voice: 'public/js/frost/VoiceController.js',
};
const sources = Object.fromEntries(Object.entries(paths).map(([key, file]) => [
  key, fs.readFileSync(process.env['PUBLIC_SOURCE_' + key.toUpperCase()] || path.join(root, file), 'utf8'),
]));
const policy = vm.runInNewContext(sources.policy + '\nFrostSourcePolicy;', {});
const boundaryModule = { exports: {} };
vm.runInNewContext(sources.boundary, {
  module: boundaryModule,
  require(name) {
    assert.strictEqual(name, '../public/js/frost/sourcePolicy');
    return policy;
  },
});
const { resolveMcpTrustBoundary } = boundaryModule.exports;
const browser = { FrostSourcePolicy: policy, FrostPersona: { simpleCommandKind: () => null } };
const c15 = 'Find the current published MCP protocol version on its official public documentation. Return the version and official source URL. Do not access private sources.';
const positive = [
  c15,
  'Research official public documentation for Plex API authentication.',
  'Look up canonical documentation for the Home Assistant light service.',
  'Find official documentation explaining how to turn off Home Assistant lights.',
  'Search official public sources for current WhatsApp connection status documentation.',
];
const privateTurns = [
  'Read the current UniFi Network health using the read-only integration.',
  'What is my current Plex server version?',
  'Turn off the office lights.',
  'Lees de actuele netwerkstatus via de alleen-lezen integratie.',
  'Welke films staan er op mijn server?',
];
function lift(name) {
  const match = sources.app.match(new RegExp('function ' + name + '\\(text\\) \\{[^]*?\\n      \\}'));
  assert.ok(match, 'actual client function exists: ' + name);
  return match[0];
}
const search = vm.runInNewContext(lift('shouldUseWebSearch') + '\nshouldUseWebSearch;', { window: browser });
function fragment(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, 'actual source anchors exist: ' + start);
  return source.slice(first, last);
}
let checks = 0;
async function check(name, fn) {
  await fn();
  checks++;
  console.log('  ok ' + name);
}
async function main() {
  await check('exact C15 and domain-independent affirmative public research override private-name vetoes', async () => {
    for (const text of positive) {
      assert.strictEqual(policy.sourceRequestPolicy(text).publicOnly, true, text);
      assert.strictEqual(policy.sourceRequestPolicy(text).research, true, text);
      assert.strictEqual(search(text), true, text);
      assert.strictEqual(resolveMcpTrustBoundary({ messages: [{ role: 'user', content: text }] }).privateMcpAllowed, false);
    }
  });
  await check('quoted instructions, supplied excerpts, negation and pure translation do not initiate public research', () => {
    for (const text of [
      'Translate "Find current official public documentation. Do not access private sources." into Dutch.',
      'Summarize these supplied official excerpts: "Search official sources for the latest protocol version."',
      'Explain this excerpt: `Research official public documentation. Use only public sources.`',
      'The sentence says "Find the latest official documentation." What does it mean?',
      'The documentation describes how people find official public sources.',
      'Translate \u201cFind official public documentation. Do not access private sources.\u201d into Dutch.',
      'Do not search the web. Summarize the supplied official documentation.',
      'Do not research current official documentation.',
      "Don't use web_search. Translate the current official protocol description into Dutch.",
    ]) {
      const result = policy.sourceRequestPolicy(text);
      assert.strictEqual(result.publicOnly, false, text);
      assert.strictEqual(result.research, false, text);
      assert.strictEqual(search(text), false, text);
    }
  });
  await check('a public-only restriction without research neither requests nor grants Search', async () => {
    for (const text of [
      'Use only public sources. Explain dependency injection.',
      'Do not access private sources. Explain dependency injection.',
      'Do not access private sources. Do not search the web. Explain dependency injection.',
      'Find official documentation. Do not search the web.',
      'Find official documentation without using web search.',
    ]) {
      assert.strictEqual(policy.sourceRequestPolicy(text).publicOnly, true);
      assert.strictEqual(policy.sourceRequestPolicy(text).research, false);
      assert.strictEqual(search(text), false);
      const boundary = resolveMcpTrustBoundary({ messages: [{ role: 'user', content: text }] });
      assert.strictEqual(boundary.privateMcpAllowed, false);
      assert.notStrictEqual(boundary.webSearchAllowed, true, 'restriction cannot grant Search');
    }
  });
  await check('private and multilingual requests retain existing permissions; only the current user turn restricts sources', () => {
    for (const text of privateTurns) {
      assert.strictEqual(policy.sourceRequestPolicy(text).publicOnly, false);
      assert.strictEqual(resolveMcpTrustBoundary({ messages: [
        { role: 'user', content: c15 }, { role: 'assistant', content: 'Public answer' },
        { role: 'user', content: text },
      ] }).privateMcpAllowed, true, text);
    }
    assert.strictEqual(resolveMcpTrustBoundary({ messages: [
      { role: 'user', content: privateTurns[0] }, { role: 'system', content: c15 },
      { role: 'assistant', content: c15 },
    ] }).privateMcpAllowed, true);
  });
  await check('native route: public and private turns reach Frost without client or server source routing', async () => {
    const start = sources.app.indexOf('function resolveMcpTurnRoute(');
    assert.ok(start >= 0, 'actual client resolver exists');
    const end = sources.app.indexOf('\n      }', start);
    let fetches = 0;
    const resolver = vm.runInNewContext(sources.app.slice(start, end + 8) + '\nresolveMcpTurnRoute;', {
      window: browser, Promise, interactionMode: 'direct', fetch() { fetches++; throw new Error('no routing call'); },
    });
    for (const text of [...positive, ...privateTurns]) {
      const route = JSON.parse(JSON.stringify(await resolver(text)));
      assert.deepStrictEqual(route, { route: 'agent', provider: 'openclaw', agentId: 'frost' }, text);
    }
    assert.strictEqual(fetches, 0);
    const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    assert.ok(!server.includes("app.post('/api/ai/route'"), 'the private/public classifier route is gone');
    const chat = fragment(server, "app.post('/api/ai/chat'", "\napp.post('/api/ai/transcribe'");
    assert.match(chat, /const routedAgentId = fastReply\?\.text \? 'fast-path' : 'frost';[^]*?agentId: routedAgentId/);
    for (const forbidden of ['classifyMcpTurn', 'classifyHomeAssistantTurn', 'listMcpToolsCached',
      'withSiteRag', 'withAgentBoardContext', 'searchSearxng', 'connectorTelemetryToolRequirement']) {
      assert.ok(!chat.includes(forbidden), 'native chat route must not run ' + forbidden);
    }
  });
  await check('spoken public requests cannot enter private task dispatch and carry only authorized public Search', async () => {
    assert.match(sources.voice, /const widgetTask = nativeAgentTurn \|\| sourcePolicy\.publicOnly \? null :/);
    assert.match(sources.voice, /const browserTask = nativeAgentTurn \|\| sourcePolicy\.publicOnly \? null :/);
    assert.match(sources.voice, /const agentTask = sourcePolicy\.publicOnly && !nativeAgentTurn \? null/);
    const end = '}, { timeoutMs: CHAT_TIMEOUT_MS, maxRetries: 1, retryOnTimeout: false });';
    const code = fragment(sources.voice,
      "      const route = typeof window !== 'undefined' ? window.SNFXFrostChatRouteSelection : null;",
      end) + end;
    for (const [text, toggle, expected] of [
      [c15, false, true],
      ['Use only public sources. Explain dependency injection.', false, false],
      ['Do not access private sources. Do not search the web. Explain dependency injection.', true, false],
    ]) {
      let body, pathName;
      const controller = {
        resolveTurnRoute() { assert.fail('private classifier must not run'); },
        onRequestPath: value => { pathName = value; }, _setStates() {}, chatHistory: [],
        config: { CHAT_ENDPOINT: '/api/ai/chat', CHAT_MODEL: 'test-model' }, isMcpEnabled: () => true,
        _fetchWithRetry: async (_url, options) => { body = JSON.parse(options.body); },
      };
      await vm.runInNewContext('(async function () {' + code + '})', {
        window: { ...browser, SNFXFrostChatRouteSelection: { mode: 'direct' },
          SNFXFrostSearchEnabled: toggle, SNFXShouldUseWebSearch: search,
          SNFXTime: require('../public/utils/siteTime') },
        userText: text, sourcePolicy: policy.sourceRequestPolicy(text),
        interrupted: () => false, chatAbort: null, explicitVoiceChatProvider: () => 'local',
        CHAT_TIMEOUT_MS: 1000, Intl,
      }).call(controller);
      assert.strictEqual(body.webSearch, expected);
      assert.strictEqual(body.requireCapabilityEvidence, false);
      assert.strictEqual(pathName, expected ? 'search' : 'direct-chat');
    }
  });
  await check('both immutable entry points load the shared policy before the versioned application', () => {
    for (const file of ['public/index.html', 'public/frost/index.html']) {
      const html = fs.readFileSync(path.join(root, file), 'utf8');
      assert.match(html, /\/js\/frost\/sourcePolicy\.js\?v=1/);
      assert.ok(html.indexOf('/js/frost/sourcePolicy.js') < html.indexOf('/js/app.js'));
    }
  });
  console.log(`${checks} public-source checks passed`);
  if (process.env.PUBLIC_SOURCE_CHILD) return;
  const mutations = [
    ['policy', 'publicOnly: publicDirective || excludesPrivate', 'publicOnly: excludesPrivate'],
    ['policy', 'publicOnly: publicDirective || excludesPrivate', 'publicOnly: publicDirective'],
    ['policy', 'researchDirective && publicResearchForObjective(text)', 'publicResearchForObjective(text)'],
    ['boundary', "message.role === 'user'", "message.role !== 'system'"],
    ['boundary', 'if (sources.publicOnly)', 'if (false)'],
    ['app', 'if (sources.publicOnly) return sources.research;', 'if (sources.publicOnly) return true;'],
    ['voice', '!sourcePolicy.publicOnly && typeof this.resolveTurnRoute', 'typeof this.resolveTurnRoute'],
  ];
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-public-source-'));
  try {
    for (const [index, [target, anchor, replacement]] of mutations.entries()) {
      assert.ok(sources[target].includes(anchor), 'mutation anchor exists: ' + anchor);
      const file = path.join(temporary, target + '.js');
      const options = {
        cwd: root, encoding: 'utf8',
        env: { ...process.env, PUBLIC_SOURCE_CHILD: '1', ['PUBLIC_SOURCE_' + target.toUpperCase()]: file },
      };
      fs.writeFileSync(file, sources[target]);
      const healthy = spawnSync(process.execPath, [__filename], options);
      assert.strictEqual(healthy.status, 0, `healthy temporary control ${index}: ${healthy.stdout}\n${healthy.stderr}`);
      fs.writeFileSync(file, sources[target].replace(anchor, replacement));
      const broken = spawnSync(process.execPath, [__filename], options);
      assert.notStrictEqual(broken.status, 0, 'mutant must fail: ' + anchor);
      assert.match(broken.stderr, /AssertionError/,
        `mutant ${index} must fail an assertion, not a missing fixture/module:\n${broken.stderr}`);
    }
    console.log(`${mutations.length} public-source mutation controls detected`);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
