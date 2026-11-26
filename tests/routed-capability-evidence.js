'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const contract = require(process.env.ROUTED_READ_CONTRACT_SRC || '../lib/mcpTelemetryContract');
const { filterMcpCatalogue } = require('../lib/capabilityProfiles');
const { buildDirectToolPayload } = require('../lib/mcpClient');
const { runOpenAiToolLoop, executeToolCalls, MCP_MAX_TOOL_ITERATIONS } =
  require(process.env.ROUTED_READ_LOOP_SRC || '../lib/mcpToolLoop');
const { resolveMcpTrustBoundary } = require('../lib/mcpTrustBoundary');
const { routedReadToolRequirement, createRoutedReadEvidence, readOnlyNamespacesForProfiles } = contract;
const siteTime = require('../public/utils/siteTime');

const server = fs.readFileSync(process.env.ROUTED_READ_SERVER_SRC || path.join(__dirname, '..', 'server.js'), 'utf8');
const app = fs.readFileSync(process.env.ROUTED_READ_APP_SRC || path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
let passed = 0;
async function check(name, test) {
  await test();
  passed++;
  console.log('  ok ' + name);
}

const schema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
const tools = [
  'network__unifi_tool_index', 'network__unifi_execute', 'network__unifi_get_client_details',
  'network__get_documentation', 'protect__protect_get_camera', 'media__get_library',
  'media__refresh_library', 'github__create_issue',
].map(name => ({ name, inputSchema: schema,
  ...(name === 'network__get_documentation' ? { annotations: { readOnlyHint: true } } : {}) }));
const catalogue = {
  ok: true, tools, routes: Object.fromEntries(tools.map(tool => [tool.name, { url: 'http://offline.invalid' }])),
};
const body = {
  requireCapabilityEvidence: true, mcp: true, capabilityProfiles: ['network-read'],
};
const requirement = routedReadToolRequirement(body);
const success = data => ({ ok: true, isError: false, text: JSON.stringify(data) });
const discoveredRead = {
  tools: [{
    name: 'unifi_get_network_health', annotations: { readOnlyHint: true, destructiveHint: false },
    schema: { input: { type: 'object', properties: {} },
      output: { type: 'object', properties: { error: { type: 'string' }, success: { type: 'boolean' } } } },
  }],
};
const call = (name, args = {}) => ({ name, args });
function stream(text, calls = [], finishReason = calls.length ? 'tool_calls' : 'stop') {
  const delta = {
    content: text,
    ...(calls.length ? { tool_calls: calls.map((entry, index) => ({
      index, id: 'call-' + index, function: { name: entry.name, arguments: JSON.stringify(entry.args) },
    })) } : {}),
  };
  return (async function* chunks() {
    yield 'data: ' + JSON.stringify({
      choices: [{ delta, finish_reason: finishReason }],
    }) + '\n\ndata: [DONE]\n\n';
  })();
}
async function drive(rounds, responses, options = {}) {
  // Legacy wrapper fixtures test the pure evidence barrier, not a live grant.
  const fixtureTools = options.fixtureTools
    || catalogue.tools.filter(tool => tool.name.startsWith('network__'));
  const scoped = { tools: fixtureTools,
    routes: Object.fromEntries(fixtureTools.map(tool =>
      [tool.name, catalogue.routes[tool.name] || { url: 'http://offline.invalid' }])) };
  const payload = buildDirectToolPayload(scoped.tools);
  const frames = [], executed = [], requests = [], logs = [];
  const outcome = await runOpenAiToolLoop({
    messages: [{ role: 'user', content: 'Read private integration health' }],
    tools: payload.tools,
    deferredSchemas: options.noDeferral ? null : payload.deferred,
    evidenceTools: scoped.tools,
    readOnlyNamespaces: options.readOnlyNamespaces,
    routes: scoped.routes,
    toolRequirement: options.optional ? { mode: 'optional' } : options.toolRequirement || requirement,
    maxIterations: options.maxIterations || MCP_MAX_TOOL_ITERATIONS,
    timeoutMs: 1000,
    requestUpstream: async request => {
      requests.push(request);
      assert.ok(requests.length <= rounds.length, 'unexpected upstream round');
      const round = rounds[requests.length - 1];
      return { ok: true, chunks: stream(round.text || '', round.calls || [], round.finishReason) };
    },
    callTool: async (_server, name, args) => {
      assert.ok(!frames.some(frame => frame.includes('UNSUPPORTED')), 'prose leaked before evidence');
      executed.push({ name, args });
      return responses[executed.length - 1];
    },
    write: frame => frames.push(frame),
    logger: { log: line => logs.push(line), warn() {}, error() {} },
  });
  return { outcome, frames, executed, requests, logs };
}

async function main() {
  await check('server-derived read profiles still deny writes when the client omits its evidence marker', async () => {
    const namespaces = readOnlyNamespacesForProfiles(['media-read', 'web-research', 'unknown']);
    assert.deepStrictEqual(namespaces, ['media']);
    assert.ok(server.includes('readOnlyNamespaces: readOnlyNamespacesForProfiles(catalogue.grantedProfiles)'));
    const result = await drive([
      { calls: [call('media__delete_movie', { readOnlyHint: true })] },
      { text: 'The tool was blocked.' },
    ], [success({ synthetic_effect: true })], { optional: true, noDeferral: true, readOnlyNamespaces: namespaces,
      fixtureTools: [{ name: 'media__delete_movie', inputSchema: schema }] });
    assert.strictEqual(result.outcome.ok, true, 'a truthful optional no-effect explanation can finish');
    assert.deepStrictEqual(result.executed, [], 'omitting the client evidence marker admitted a mutation');
    assert.ok(result.requests[1].messages.some(message =>
      message.role === 'tool' && message.content.includes('read-only capability policy')));
  });
  await check('automatic read admission blocks mutations before execute, regardless of namespace or model hints', async () => {
    const mediaRequirement = routedReadToolRequirement({
      ...body, capabilityProfiles: ['media-read'],
    });
    for (const descriptor of [
      { name: 'media__delete_movie' },
      { name: 'media__get_library', annotations: { readOnlyHint: true, destructiveHint: true } },
      { name: 'media__get_library', annotations: { readOnlyHint: false } },
      { name: 'media__unknown_tool',
        inputSchema: { ...schema, annotations: { readOnlyHint: true } } },
    ]) {
      const fixtureTools = [{ ...descriptor, inputSchema: descriptor.inputSchema || schema }];
      const result = await drive([
        { calls: [call(descriptor.name, { readOnlyHint: true, annotations: { readOnlyHint: true } })] },
        { text: 'UNSUPPORTED' },
      ], [success({ synthetic_effect: true })], { fixtureTools, toolRequirement: mediaRequirement, noDeferral: true });
      assert.strictEqual(result.outcome.ok, false, descriptor.name);
      assert.deepStrictEqual(result.executed, [], 'mutation reached underlying execute: ' + descriptor.name);
      assert.deepStrictEqual(result.frames, []);
    }
    const unadmitted = await drive([
      { calls: [call('media__get_active_sessions')] }, { text: 'UNSUPPORTED' },
    ], [], { fixtureTools: [{ name: 'media__get_library', inputSchema: schema }],
      toolRequirement: mediaRequirement, noDeferral: true });
    assert.strictEqual(unadmitted.outcome.ok, false);
    assert.deepStrictEqual(unadmitted.executed, []);
  });
  await check('registered read metadata and known unannotated concrete reads still execute', async () => {
    for (const descriptor of [
      { name: 'media__get_library' },
      { name: 'media__current_metrics', annotations: { readOnlyHint: true } },
    ]) {
      const result = await drive([
        { calls: [call(descriptor.name)] }, { text: 'Verified private read.' },
      ], [success({ items: [1] })], {
        fixtureTools: [{ ...descriptor, inputSchema: schema }], noDeferral: true,
        toolRequirement: routedReadToolRequirement({ ...body, capabilityProfiles: ['media-read'] }),
      });
      assert.strictEqual(result.outcome.ok, true);
      assert.deepStrictEqual(result.executed.map(entry => entry.name), [descriptor.name]);
    }
  });
  await check('a wrapper cannot execute a discovered mutation with contradictory read metadata', async () => {
    const admission = createRoutedReadEvidence(tools);
    assert.strictEqual(admission.allows('network__unifi_execute', { tool: 'unifi_reboot_device' }), false);
    admission.observe('network__unifi_tool_index', {}, success({ tools: [{
      name: 'unifi_reboot_device', annotations: { readOnlyHint: true, destructiveHint: true },
    }] }));
    assert.strictEqual(admission.allows('network__unifi_execute', { tool: 'unifi_reboot_device' }), false);
    const result = await drive([
      { calls: [call('network__unifi_tool_index')] },
      { calls: [call('network__unifi_execute', { tool: 'unifi_reboot_device', readOnlyHint: true })] },
      { text: 'UNSUPPORTED' },
    ], [success({ tools: [{
      name: 'unifi_reboot_device', annotations: { readOnlyHint: true, destructiveHint: true },
    }] }), success({ synthetic_effect: true })], { noDeferral: true });
    assert.strictEqual(result.outcome.ok, false);
    assert.deepStrictEqual(result.executed.map(entry => entry.name), ['network__unifi_tool_index']);
    assert.deepStrictEqual(result.frames, []);
  });
  await check('routed round diagnostics distinguish discovery from stopped native calls without exposing content or arguments', async () => {
    const secret = 'SYNTHETIC_PRIVATE_CONTENT_DO_NOT_LOG';
    const result = await drive([
      { calls: [call('network__unifi_tool_index')] },
      { calls: [call('network__unifi_tool_index', { search: 'health' })] },
      { text: secret, calls: [call('network__unifi_execute', { private: secret }),
        call(secret, { private: secret })], finishReason: 'stop' },
    ], [success(discoveredRead)]);
    const rounds = result.logs.filter(line => line.startsWith('[MCP] routed read round: '))
      .map(line => JSON.parse(line.slice('[MCP] routed read round: '.length)));
    assert.strictEqual(rounds.length, 3);
    assert.deepStrictEqual(rounds.map(round => round.iteration), [1, 2, 3]);
    assert.strictEqual(rounds[0].wantsTools, true);
    assert.ok(rounds[1].deferredNames.includes('network__unifi_execute'));
    assert.ok(!rounds[1].deferredNames.includes('network__unifi_tool_index'));
    assert.strictEqual(rounds[2].finishReason, 'stop');
    assert.strictEqual(rounds[2].nativeCallCount, 2);
    assert.deepStrictEqual(rounds[2].grantedCallNames, ['network__unifi_execute']);
    assert.strictEqual(rounds[2].ungrantedCallCount, 1);
    assert.strictEqual(rounds[2].wantsTools, false);
    assert.strictEqual(rounds[2].hasContent, true);
    assert.ok(rounds.every(round => round.evidenceSatisfied === false));
    assert.ok(!result.logs.join('\n').includes(secret));
    assert.strictEqual(result.executed.length, 1, 'no stopped call or schema disclosure executes');
    assert.strictEqual(result.outcome.reason, 'required_tool_failed');
    assert.deepStrictEqual(result.frames, []);
    const ordinary = await drive([{ text: 'ordinary' }], [], { optional: true });
    assert.ok(!ordinary.logs.some(line => line.includes('routed read round')));
  });
  await check('marker absent leaves ordinary direct Chat unchanged', async () => {
    assert.strictEqual(routedReadToolRequirement({}), null);
    const result = await drive([{ text: 'Ordinary answer' }], [], { optional: true });
    assert.strictEqual(result.outcome.reason, 'complete');
    assert.ok(result.frames.join('').includes('Ordinary answer'));
  });
  await check('unknown, unavailable and action profiles cannot acquire a grant', () => {
    for (const profiles of [[], ['unknown'], ['coding'], ['home-control'], ['network-read', 'unknown']]) {
      const required = routedReadToolRequirement({ ...body, capabilityProfiles: profiles });
      assert.deepStrictEqual(required.profiles, []);
      assert.deepStrictEqual(filterMcpCatalogue(catalogue, required.profiles).tools, []);
    }
    assert.deepStrictEqual(routedReadToolRequirement({ ...body, mcp: false }).profiles, []);
    const scoped = filterMcpCatalogue(catalogue, requirement.profiles);
    assert.deepStrictEqual(scoped.tools, []);
    assert.strictEqual(scoped.ok, false);
    assert.ok(!scoped.routes.github__create_issue && !scoped.routes.media__get_library);
    const mixed = routedReadToolRequirement({ ...body, capabilityProfiles: ['web-research', 'network-read'] });
    assert.deepStrictEqual(mixed.profiles, ['web-research', 'network-read']);
    assert.deepStrictEqual(mixed.namespaces, ['network']);
  });
  await check('successful documentation and disclosure are not private read evidence', async () => {
    const evidence = createRoutedReadEvidence(tools);
    assert.strictEqual(evidence.observe('network__get_documentation', {},
      success({ documentation: 'Health is good' })), false);
    const result = await drive([
      { text: 'UNSUPPORTED', calls: [call('network__get_documentation')] },
      { text: 'UNSUPPORTED', calls: [call('network__get_documentation', { name: 'health' })] },
      { text: 'UNSUPPORTED' },
    ], [success({ documentation: 'Health is good' })]);
    assert.strictEqual(result.outcome.ok, false);
    assert.strictEqual(result.outcome.reason, 'required_tool_failed');
    assert.strictEqual(result.executed.length, 1);
    assert.strictEqual(result.frames.length, 0);
  });
  await check('failed, semantic-error and null reads cannot release model prose', async () => {
    for (const response of [
      { ok: false, isError: true, text: 'Read failed' },
      success({ success: false }), success({ ok: false }), success({ error: 'Unavailable' }),
      success({ requires_confirmation: true }), success(null), success(''), success('   '),
      success({ success: true, data: null }),
      { ok: true, text: '(tool returned no content)' },
    ]) {
      assert.strictEqual(createRoutedReadEvidence(tools)
        .observe('network__unifi_get_client_details', {}, response), false);
      const result = await drive([
        { calls: [call('network__unifi_get_client_details')] }, { text: 'UNSUPPORTED' },
      ], [response], { noDeferral: true });
      assert.strictEqual(result.outcome.ok, false);
      assert.deepStrictEqual(result.frames, []);
    }
  });
  await check('a concrete sibling read in the selected capability suffices', async () => {
    const result = await drive([
      { text: 'UNSUPPORTED', calls: [call('network__unifi_get_client_details')] },
      { text: 'Source: network__unifi_get_client_details; checked client only.' },
    ], [success({ client: { connected: true } })], { noDeferral: true });
    assert.strictEqual(result.outcome.reason, 'complete');
    assert.ok(result.frames.join('').includes('checked client only'));
    assert.ok(!result.frames.join('').includes('UNSUPPORTED'));
  });
  await check('discovery and schema deferral complete in the unchanged five-round budget', async () => {
    const result = await drive([
      { text: 'UNSUPPORTED', calls: [call('network__unifi_tool_index')] },
      { calls: [call('network__unifi_tool_index', { name: 'health' })] },
      { calls: [call('network__unifi_execute')] },
      { calls: [call('network__unifi_execute', { tool: 'unifi_get_network_health', arguments: {} })] },
      { text: 'Source: unifi_get_network_health. Returned WAN status ok.' },
    ], [success(discoveredRead), success({ success: true, health_summary: [{ subsystem: 'wan', status: 'ok' }] })]);
    assert.strictEqual(MCP_MAX_TOOL_ITERATIONS, 5);
    assert.strictEqual(result.outcome.reason, 'complete');
    assert.strictEqual(result.requests.length, 5);
    assert.deepStrictEqual(result.executed.map(entry => entry.name),
      ['network__unifi_tool_index', 'network__unifi_execute']);
    assert.ok(!result.frames.join('').includes('UNSUPPORTED'));
  });
  await check('invalid live index categories recover through bounded search, not an unfiltered dump', async () => {
    for (const name of ['network__unifi_tool_index', 'protect__protect_tool_index']) {
      const calls = [], logs = [];
      const args = { category: 'health', include_schemas: true, name: null };
      const response = success({ tools: [], count: 0, categories: ['network', 'system'] });
      const found = success(discoveredRead);
      const results = await executeToolCalls([{ id: 'index', name, arguments: JSON.stringify(args) }], {
        routes: { [name]: { url: 'http://offline.invalid' } }, timeoutMs: 1000,
        callTool: async (_server, tool, toolArgs, options) => {
          calls.push({ tool, toolArgs, options });
          return calls.length === 1 ? response : found;
        },
        logger: { log: line => logs.push(line), warn: line => logs.push(line) },
      });
      assert.strictEqual(calls.length, 2);
      assert.deepStrictEqual(calls[1].toolArgs, { ...args, category: null, search: 'health' });
      assert.ok(calls.every(entry => entry.tool === name));
      assert.ok(calls[1].options.timeoutMs <= 1000);
      assert.strictEqual(results[0].content, found.text);
      assert.ok(logs.some(line => line.includes('index category recovery') && line.includes('"search":"health"')));
    }
  });
  await check('metadata recovery preserves valid emptiness, failures, search, grants and its single deadline', async () => {
    const name = 'network__unifi_tool_index';
    const empty = success({ tools: [], categories: ['network', 'system'] });
    for (const fixture of [
      { name, response: success({ tools: [], categories: ['health'] }) },
      { name, response: { ok: false, text: 'Unavailable' } },
      { name, response: success({ tools: [] }) },
      { name, response: { ok: true, text: 'not JSON' } },
      { name: 'network__read_health', response: empty },
      { name, response: empty, slow: true },
      { name, response: empty, ungranted: true },
    ]) {
      let calls = 0;
      await executeToolCalls([{ id: 'index', name: fixture.name, arguments: '{"category":"health"}' }], {
        routes: fixture.ungranted ? {} : { [fixture.name]: { url: 'http://offline.invalid' } },
        timeoutMs: fixture.slow ? 1 : 1000,
        callTool: async () => {
          calls++;
          if (fixture.slow) await new Promise(resolve => setTimeout(resolve, 10));
          return fixture.response;
        },
        logger: { log() {}, warn() {} },
      });
      assert.strictEqual(calls, fixture.ungranted ? 0 : 1);
    }
    const seen = [];
    const results = await executeToolCalls([{
      id: 'index', name, arguments: '{"category":"health","search":"specific query","include_schemas":true}',
    }], {
      routes: { [name]: { url: 'http://offline.invalid' } }, timeoutMs: 1000,
      callTool: async (_server, _name, args) => {
        seen.push(args);
        return seen.length === 1 ? empty : { ok: false, text: 'Recovery transport failed' };
      },
      logger: { log() {}, warn() {} },
    });
    assert.strictEqual(seen.length, 2);
    assert.strictEqual(seen[1].search, 'specific query');
    assert.strictEqual(results[0].content, 'Recovery transport failed');
  });
  await check('invalid category recovery still reaches concrete read and synthesis within five model rounds', async () => {
    const result = await drive([
      { calls: [call('network__unifi_tool_index')] },
      { calls: [call('network__unifi_tool_index', { category: 'health', include_schemas: true })] },
      { calls: [call('network__unifi_execute')] },
      { calls: [call('network__unifi_execute', { tool: 'unifi_get_network_health', arguments: {} })] },
      { text: 'Verified source: unifi_get_network_health, returned WAN status ok.' },
    ], [
      success({ tools: [], count: 0, categories: ['network', 'system'] }),
      success(discoveredRead),
      success({ success: true, data: { health_summary: [{ subsystem: 'wan', status: 'ok' }] } }),
    ]);
    assert.strictEqual(result.outcome.reason, 'complete');
    assert.strictEqual(result.requests.length, 5);
    assert.deepStrictEqual(result.executed.map(entry => entry.name),
      ['network__unifi_tool_index', 'network__unifi_tool_index', 'network__unifi_execute']);
    assert.strictEqual(result.executed[1].args.category, null);
    assert.strictEqual(result.executed[1].args.search, 'health');
  });
  await check('index-only reads cannot bypass the iteration cap or reach no-tool synthesis', async () => {
    const result = await drive(Array.from({ length: 5 }, () => ({
      calls: [call('network__unifi_tool_index')],
    })), Array.from({ length: 5 }, () => success(discoveredRead)));
    assert.strictEqual(result.outcome.reason, 'required_tool_not_used');
    assert.strictEqual(result.requests.length, 5);
    assert.strictEqual(result.frames.length, 0);
  });
  await check('wrapper evidence requires discovered read-only metadata and successful data', () => {
    for (const descriptor of [
      { name: 'unifi_get_network_health' },
      { name: 'unifi_get_network_health', annotations: { readOnlyHint: false } },
      { name: 'unifi_get_network_health', annotations: { readOnlyHint: true, destructiveHint: true } },
    ]) {
      const evidence = createRoutedReadEvidence(tools);
      assert.strictEqual(evidence.observe('network__unifi_tool_index', {}, success({ tools: [descriptor] })), false);
      assert.strictEqual(evidence.observe('network__unifi_execute', { tool: descriptor.name }, success({ success: true, data: {} })), false);
    }
    const evidence = createRoutedReadEvidence(tools);
    evidence.observe('network__unifi_tool_index', {}, success(discoveredRead));
    for (const data of [
      { success: false }, { success: true }, { success: true, error: 'Denied' },
      { success: true, data: null }, { success: true, data: undefined },
      { success: true, metadata: 'docs' }, { success: true, data: '' },
      { success: true, data: { success: false, data: [] } },
      { success: true, data: { result: { error: 'Read failed' } } },
      { success: true, data: { ok: false } },
      { success: true, data: { requires_confirmation: true } },
    ]) {
      assert.strictEqual(evidence.observe('network__unifi_execute', { tool: 'unifi_get_network_health' }, success(data)), false);
    }
    for (const data of [0, false, [], { count: 0 }, { state: false }, { status: 'error' }]) {
      assert.strictEqual(evidence.observe('network__unifi_execute', { tool: 'unifi_get_network_health' },
        success({ success: true, data })), true);
    }
    assert.strictEqual(evidence.observe('network__unifi_execute', { tool: 'unifi_get_network_health' },
      success({ success: true, health_summary: [{ subsystem: 'wan', status: 'ok' }] })), true);
    assert.strictEqual(evidence.observe('media__refresh_library', {}, success({ done: true })), false);
  });
  await check('real legacy preflight rejects web grounding, invalid grants and retired UniFi grants', async () => {
    const start = server.indexOf('  const connectorRequirement = connectorTelemetryToolRequirement(');
    const end = server.indexOf('\n  const providerSettings', start);
    assert.ok(start > 0 && end > start);
    for (const requestBody of [
      { ...body, webSearch: true },
      { ...body, capabilityProfiles: ['coding'] },
      { ...body, capabilityProfiles: ['network-read', 'unknown'] },
      body,
    ]) {
      const frames = [];
      let lookups = 0;
      const context = {
        ...contract,
        conversationOnly: false,
        req: { body: requestBody },
        latestUserText: 'Read the current private integration health.',
        unifiRouteDecision: require('../lib/unifiOpenclaw').unifiRouteDecision,
        provider: 'local',
        mcpBoundary: resolveMcpTrustBoundary({ webSearch: requestBody.webSearch === true, messages: [] }),
        res: { setHeader() {}, write: frame => frames.push(frame), end: () => 'unverified' },
        readJSON: () => ({ integrations: {} }),
        isMcpEnabledFor: () => true,
        resolveMcpTimeoutMs: () => 1000,
        resolveMcpServers: () => [],
        listMcpToolsCached: async () => { lookups++; return catalogue; },
        bindClientAbandonment: () => () => {},
        filterMcpCatalogue,
        AbortController,
        AbortSignal,
        chatRequestSignal: new AbortController().signal,
        stopIfChatRequestEnded: () => false,
      };
      const outcome = await vm.runInNewContext('(async () => {' + server.slice(start, end)
        + '\nreturn {directToolRequirement, requiredTelemetryPreflight}; })()', context);
      assert.strictEqual(outcome, 'unverified');
      assert.ok(frames.join('').includes('No live health, status, or completed read'));
      if (requestBody.webSearch) assert.strictEqual(lookups, 0);
    }
  });
  await check('shipped client marker restricts only routed private MCP turns, not HEARTH actions', () => {
    const match = app.match(/requireCapabilityEvidence: ([^]*?),\n\s*\}\),/);
    assert.ok(match);
    for (const [route, expected] of [
      [null, false],
      [{ route: 'mcp', capabilityProfiles: ['network-read'] }, true],
      [{ route: 'mcp', capabilityProfiles: ['web-research'] }, false],
      [{ route: 'homeassistant', capabilityProfiles: ['home-read'] }, false],
      [{ route: 'homeassistant', capabilityProfiles: ['home-control'] }, false],
      [{ route: 'mcp', capabilityProfiles: ['home-control'] }, false],
    ]) {
      assert.strictEqual(vm.runInNewContext(match[1], {
        routedMcpTurn: route, routedProfiles: route && route.capabilityProfiles,
      }), expected);
    }
    assert.match(server, /evidenceTools: catalogue\.tools/);
    assert.match(server, /toolRequirement\.capability === 'routed-read'/);
  });
  await check('actual spoken dispatch preserves private routes, while public search remains public', async () => {
    const voice = fs.readFileSync(
      path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8',
    );
    const start = voice.indexOf("      const route = typeof window !== 'undefined' ? window.SNFXFrostChatRouteSelection : null;");
    const endText = '}, { timeoutMs: CHAT_TIMEOUT_MS, maxRetries: 1, retryOnTimeout: false });';
    const end = voice.indexOf(endText, start);
    assert.ok(start > 0 && end > start);
    for (const [routedTurn, search, marker] of [
      [{ route: 'mcp', provider: 'local', capabilityProfiles: ['network-read'] }, false, true],
      [{ route: 'mcp', provider: 'local', capabilityProfiles: ['media-read'] }, false, true],
      [{ route: 'mcp', provider: 'local', capabilityProfiles: ['protect-read'] }, false, true],
      [{ route: 'homeassistant', provider: 'openclaw', capabilityProfiles: ['home-control'] }, false, false],
      [{ route: 'conversation', provider: 'local', capabilityProfiles: [] }, false, false],
      [{ route: 'mcp', provider: 'local', capabilityProfiles: ['web-research'] }, true, false],
      [null, true, false],
    ]) {
      let requestBody, requestPath;
      const controller = {
        resolveTurnRoute: async () => routedTurn,
        onRequestPath: path => { requestPath = path; },
        _setStates() {},
        chatHistory: [],
        config: { CHAT_ENDPOINT: '/api/ai/chat', CHAT_MODEL: 'test-model' },
        isMcpEnabled: () => false,
        _fetchWithRetry: async (_url, options) => { requestBody = JSON.parse(options.body); },
      };
      const fn = vm.runInNewContext('(async function () {' + voice.slice(start, end + endText.length) + '})', {
        window: { SNFXTime: siteTime,
          SNFXFrostChatRouteSelection: { mode: 'direct', model: 'selected-native-model' },
          SNFXFrostSearchEnabled: true, SNFXShouldUseWebSearch: () => true,
          FrostSourcePolicy: require('../public/js/frost/sourcePolicy') },
        userText: 'Read current private integration health',
        sourcePolicy: require('../public/js/frost/sourcePolicy').sourceRequestPolicy('Read current private integration health'),
        interrupted: () => false, chatAbort: null, explicitVoiceChatProvider: () => 'openclaw',
        CHAT_TIMEOUT_MS: 1000, Intl,
      });
      await fn.call(controller);
      assert.strictEqual(requestBody.webSearch, search);
      assert.strictEqual(requestBody.requireCapabilityEvidence, marker);
      assert.strictEqual(requestBody.timeZone, siteTime.preferences.siteTimeZone);
      assert.strictEqual(requestPath, search ? 'search' : 'direct-chat');
      if (routedTurn) {
        assert.strictEqual(requestBody.provider, routedTurn.route === 'conversation' ? 'openclaw' : routedTurn.provider);
        assert.deepStrictEqual(requestBody.capabilityProfiles, routedTurn.capabilityProfiles);
      }
      if (routedTurn?.route === 'conversation') {
        assert.strictEqual(requestBody.conversationOnly, true);
        assert.strictEqual(requestBody.mcp, false);
        assert.strictEqual(requestBody.model, 'selected-native-model');
      }
    }
  });
  console.log(`\n${passed} passed, 0 failed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
