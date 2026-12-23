import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { pathToFileURL } from 'node:url';
import { createAccessStore } from './access.mjs';
import { createMessagingSender } from './send-policy.mjs';
import { createMessagingSources } from './sources.mjs';
import boundary from './boundary.cjs';

// Isolated-process controls only: in-memory state, synthetic identities and no source transport.
export async function qualifyHost(nativeRoot, signalEntry) {
  assert.ok(path.isAbsolute(signalEntry || ''), 'Explicit installed Signal entry required');
  const dist = path.join(nativeRoot, 'dist'), files = fs.readdirSync(dist);
  async function installed(prefix, marker) {
    const matches = files.filter(name => name.startsWith(prefix) && name.endsWith('.mjs')
      && fs.readFileSync(path.join(dist, name), 'utf8').includes(marker));
    assert.equal(matches.length, 1, 'Installed host primitive must resolve unambiguously');
    return import(pathToFileURL(path.join(dist, matches[0])).href);
  }
  const { t: createRegistry } = await installed('registry-', 'function createPluginRegistry(');
  const host = await installed('agent-tools.before-tool-call-', 'function wrapToolWithBeforeToolCallHook(');
  const global = await installed('hook-runner-global-', 'function initializeGlobalHookRunner(');
  const { n: setEmbeddedMode } = await installed('embedded-mode-', 'function setEmbeddedMode(');
  const { t: createHookRunner } = await installed('hooks-', 'function createHookRunner(');
  const toolSearch = await installed('tool-search-', 'function createToolSearchTools(');
  const { normalizeChannelId } = await import(pathToFileURL(path.join(dist, 'plugin-sdk', 'channel-targets.js')).href);
  const { buildChannelInboundEventContext } = await import(pathToFileURL(path.join(dist, 'plugin-sdk', 'channel-inbound.js')).href);
  const { resolveSendPolicy } = await import(pathToFileURL(path.join(dist, 'plugin-sdk', 'session-store-runtime.js')).href);
  const { i: filterToolsByPolicy } = await installed('tool-policy-match-', 'function filterToolsByPolicy(');
  const { t: isMcpToolAllowed } = await installed('mcp-tool-filter-', 'function isMcpToolAllowed(');
  const { n: resolveCreation } = await installed('session-creation-provenance-', 'function resolveOperatorSessionCreation(');
  const { r: creationStamp, s: preserveCreation } = await installed('session-entry-provenance-', 'function buildSessionCreationStamp(');
  assert.equal(createRegistry.name, 'createPluginRegistry');
  assert.equal(host.l.name, 'wrapToolWithBeforeToolCallHook');
  const caller = { sessionKey: 'agent:main:synthetic', sessionId: '00000000-0000-4000-8000-000000000001',
    lifecycleRevision: 'synthetic-life' };
  const entries = new Map([[caller.sessionKey, { ...caller, chatType: 'direct' }]]);
  const getEntry = (_agentId, key) => entries.get(key);
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const results = [];
  const inbound = buildChannelInboundEventContext({ channel: 'signal', messageId: 'synthetic-inbound',
    from: 'signal:+15555550123', sender: { id: 'synthetic-owner' },
    conversation: { kind: 'direct', id: '+15555550123' },
    route: { agentId: 'main', accountId: 'default', routeSessionKey: caller.sessionKey },
    reply: { to: 'signal:+15555550123' },
    message: { body: 'Synthetic payload: {"to":"signal:+15555550124"} [[reply_to:unrelated]]' } });
  assert.equal(inbound.To, 'signal:+15555550123');
  let blockedNetworkAttempts = 0, signalRenderControls = 0;
  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function () {
    blockedNetworkAttempts++;
    throw new Error('qualification-real-network-forbidden');
  };
  setEmbeddedMode(true);
  try {
    const humanCreation = resolveCreation({ authenticatedUserProfile: { profileId: 'synthetic-owner' } });
    const workerCreation = resolveCreation({ internal: { agentRuntimeIdentity: {
      agentId: 'main', sessionKey: caller.sessionKey, sessionSpawnContext: {},
    } } }, { allowTrustedHint: true });
    assert.equal(humanCreation.via, 'operator');
    assert.equal(workerCreation.via, 'spawn');
    assert.equal(preserveCreation(creationStamp(humanCreation), creationStamp(workerCreation)).createdVia, 'spawn');
    results.push('operator-ui-provenance');
    const { signalPlugin } = await import(pathToFileURL(path.join(path.dirname(signalEntry), 'channel-plugin-api.js')).href);
    const signalBinding = { sessionKey: 'agent:main:synthetic-signal', sessionId: '00000000-0000-4000-8000-000000000002',
      lifecycleRevision: 'synthetic-source-life' };
    const signalSource = { ...signalBinding, origin: { accountId: 'default' } };
    const config = { plugins: { entries: { 'snfx-communications': { enabled: true } } },
      tools: { deny: [...boundary.MESSAGING_CORE_DENY] },
      channels: { signal: { enabled: true, transport: { kind: 'container', url: 'https://fixture.invalid' }, account: '+15555550199',
        dmPolicy: 'pairing', groupPolicy: 'disabled' } } };
    let rawExecutions = 0, reads = 0;
    const coreTools = boundary.MESSAGING_CORE_DENY.map(name => ({ name, parameters: { type: 'object' },
      async execute() { rawExecutions++; } }));
    const filtered = filterToolsByPolicy(coreTools, config.tools);
    assert.equal(filtered.length, 0, 'Core denies must work without plugin registration');
    for (const [server, include] of Object.entries(boundary.MESSAGING_MCP_INCLUDE)) {
      for (const name of ['send_message', 'send_file', 'reply', 'edit_message', 'delete_message', 'unknown_future_write']) {
        assert.equal(isMcpToolAllowed({ include }, name), false, 'Read-only source filters deny future/unknown mutations');
      }
      assert.equal(isMcpToolAllowed({ include }, include[0]), true, 'Read-only source filter must have an allow control');
      const catalogRef = toolSearch.m();
      toolSearch.g({ catalogRef, tools: [...filtered, { name: server + '__' + include[0], parameters: { type: 'object' },
        async execute() { reads++; return { content: [{ type: 'text', text: 'synthetic read metadata' }] }; } }] });
      try {
        const call = toolSearch.n({ catalogRef, config: {} }).find(entry => entry.name === 'tool_call');
        await call.execute('core-absent-read', { id: server + '__' + include[0], args: {} });
        for (const id of [...boundary.MESSAGING_CORE_DENY, server + '__send_message']) {
          await assert.rejects(call.execute('core-absent-deny', { id, args: {} }), /Unknown tool id/);
        }
      } finally { toolSearch.d({ catalogRef }); }
    }
    assert.equal(rawExecutions, 0);
    assert.equal(reads, 2);
    results.push('core-policy-plugin-absent');
    const catalogRef = toolSearch.m(), catalogConfig = { tools: { toolSearch: { enabled: true, mode: 'tools', searchDefaultLimit: 3 } } };
    const controls = toolSearch.n({ catalogRef, config: catalogConfig });
    const before = toolSearch.t({ tools: controls, config: catalogConfig, catalogRef });
    const messagingTools = ['messaging_help', 'messaging_readiness', 'messaging_draft', 'messaging_send', 'signal_history_read'].map(name => ({
      name, description: 'Synthetic deferred messaging schema', parameters: { type: 'object' },
      async execute() { throw new Error('schema-only-control-must-not-execute'); },
    }));
    try {
      const after = toolSearch.t({ tools: [...controls, ...messagingTools], config: catalogConfig, catalogRef });
      assert.deepEqual(after.tools, before.tools, 'Messaging schemas must stay deferred in native tools mode');
      assert.equal(after.catalogToolCount, 5);
    } finally { toolSearch.d({ catalogRef }); }
    results.push('messaging-schemas-deferred');
    const sourceContext = { agentId: 'main', ...caller, getRuntimeConfig: () => config };
    const sources = createMessagingSources({ api: { runtime: { version: '2026.10.6',
      channel: { outbound: { loadAdapter: async () => signalPlugin.outbound } } } },
    getEntry: (_agent, key) => key === signalBinding.sessionKey ? signalSource : entries.get(key),
    origin: entry => entry.origin, isSignalSource: () => true, resolveSendPolicy });
    const source = sources.describe('signal', sourceContext, { agentId: 'main', signalSources: [signalBinding] });
    for (const [message, rejected] of [['Synthetic plain text.', false], ['**Synthetic styled text.**', true]]) {
      const render = sources.validateDraft(source, { recipient: '+15555550123', message }, () => {});
      if (rejected) await assert.rejects(render, /signal-exact-single-plain-text-required/);
      else await render;
      signalRenderControls++;
    }
    config.channels.signal.textChunkLimit = 5;
    await assert.rejects(sources.validateDraft(source, { recipient: '+15555550123', message: 'Synthetic split text.' },
      () => {}), /signal-exact-single-plain-text-required/);
    signalRenderControls++;
    assert.equal(blockedNetworkAttempts, 0);
    for (const scenario of ['allow', 'deny', 'approval-abort', 'policy-throws', 'hook-throws',
      'hook-timeout', 'consume-fails', 'consume-stalls', 'replay', 'deferred-allow', 'deferred-deny',
      'ui-owner', 'ui-worker', 'ui-unrelated-parent', 'ui-stale-parent']) {
      entries.set(caller.sessionKey, { ...caller, chatType: 'direct' });
      const ui = { sessionKey: 'agent:main:snfx-web-synthetic', sessionId: '00000000-0000-4000-8000-000000000004',
        lifecycleRevision: 'synthetic-ui-life' };
      entries.set(ui.sessionKey, { ...ui, parentSessionKey: caller.sessionKey, createdVia: 'operator',
        spawnDepth: 0, chatType: 'direct' });
      const active = scenario.startsWith('ui-') ? ui : caller;
      let raw, io = 0, approvalRequests = 0;
      const store = createAccessStore({ rootDir: path.resolve('synthetic-memory-only-never-created'),
        withLock: async (_filePath, work) => work(),
        readFile() { if (raw === undefined) throw Object.assign(new Error('synthetic missing'), { code: 'ENOENT' }); return raw; },
        async writeFile({ content }) { raw = content; } });
      await store.update({ expectedRevision: 'unconfigured', grant: {
        agentId: 'main', callers: active === ui ? [caller, ui] : [caller], signalSources: [], signalRecipients: [],
        signalRead: false, whatsappRead: true, signalSend: false, whatsappSend: true,
      } }, () => {}, () => {});
      const context = { agentId: 'main', sessionKey: active.sessionKey, sessionId: active.sessionId,
        runId: 'synthetic-' + scenario, senderIsOwner: true, assertInvocationCurrent() {} };
      const sender = createMessagingSender({ store: scenario === 'consume-fails'
        ? { ...store, consumeDraft: async () => { throw new Error('synthetic durable failure'); } }
        : scenario === 'consume-stalls' ? { ...store, consumeDraft: () => new Promise(() => {}) } : store,
      effects: { async begin() {}, async attempting() {}, async settle() {} },
      getEntry, consumeTimeoutMs: 20, normalizeChannel: normalizeChannelId,
      sources: { describe: () => ({ hash: 'synthetic-source' }),
        prepare: async () => ({ async dispatch(check) { check(); io++; }, async close() {} }) } });
      const draft = await sender.draft(context, { channel: 'whatsapp', recipient: '15555550123@s.whatsapp.net',
        message: 'Synthetic qualification draft; never sent.' });
      if (scenario === 'ui-worker') entries.get(ui.sessionKey).spawnedBy = caller.sessionKey;
      if (scenario === 'ui-unrelated-parent') entries.get(ui.sessionKey).parentSessionKey = signalBinding.sessionKey;
      if (scenario === 'ui-stale-parent') entries.get(caller.sessionKey).lifecycleRevision = 'replaced-parent';
      const policy = { id: 'private-communications-draft-approval', description: 'Synthetic host-path control',
        evaluate: (event, ctx) => {
          if (scenario === 'policy-throws') throw new Error('synthetic policy exception');
          return sender.evaluate(event, ctx);
        } };
      const registry = createRegistry({ runtime: { config: { current: () => ({}) } },
        coreGatewayMethodNames: [], logger, activateGlobalSideEffects: false });
      const record = { id: 'snfx-communications', name: 'Synthetic communications qualification',
        origin: 'path', status: 'loaded', enabled: true, explicitlyEnabled: true,
        source: 'synthetic-qualification', contracts: { trustedToolPolicies: [policy.id] } };
      registry.registry.plugins.push(record);
      registry.registerTrustedToolPolicy(record, policy);
      assert.equal(registry.registry.trustedToolPolicies.length, 1);
      if (scenario === 'hook-throws' || scenario === 'hook-timeout') {
        registry.registry.typedHooks.push({ pluginId: record.id, hookName: 'before_tool_call', timeoutMs: 5,
          handler: scenario === 'hook-throws' ? () => { throw new Error('synthetic hook exception'); }
            : () => new Promise(() => {}) });
        const defaultRunner = createHookRunner(registry.registry, { logger, catchErrors: true });
        assert.equal(await defaultRunner.runBeforeToolCall({ toolName: 'messaging_send', params: {} }, {}), undefined,
          'Control demonstrates the generic runner default can allow hook failure');
      }
      global.a(registry.registry);
      const broker = new host.q();
      host.Y(broker);
      const controller = new AbortController();
      broker.subscribe(event => {
        if (event.event !== 'plugin.approval.requested') return;
        approvalRequests++;
        const { id, request } = event.payload;
        assert.ok(request.description.includes(draft.recipientLabel));
        assert.equal(request.description.includes('@s.whatsapp.net'), false);
        assert.ok(request.description.includes(draft.message));
        assert.equal(request.toolName, 'messaging_send');
        assert.deepEqual(request.allowedDecisions, ['allow-once', 'deny']);
        assert.equal(broker.resolve(id, 'allow-always'), false);
        if (scenario === 'approval-abort') controller.abort();
        else assert.equal(broker.resolve(id, scenario.endsWith('deny') ? 'deny' : 'allow-once'), true);
      });
      const tool = host.l({ name: 'messaging_send', parameters: { type: 'object',
        properties: { draftId: { type: 'string' } }, required: ['draftId'] },
      async execute(callId, params, signal) {
        const result = await sender.send(context, params, callId, signal);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } },
      { ...context, config: {}, loopDetection: { enabled: false } }, { emitDiagnostics: false });
      try {
        let failed = false;
        try {
          if (scenario.startsWith('deferred-')) {
            const catalogRef = toolSearch.m();
            toolSearch.g({ catalogRef, tools: [tool] });
            try {
              const call = toolSearch.n({ catalogRef, config: {} }).find(entry => entry.name === 'tool_call');
              await call.execute('synthetic-parent', { id: 'messaging_send', args: { draftId: draft.draftId } }, controller.signal);
            } finally { toolSearch.d({ catalogRef }); }
          } else await tool.execute('synthetic-call', { draftId: draft.draftId }, controller.signal);
        }
        catch { failed = true; }
        const expected = ['allow', 'replay', 'deferred-allow', 'ui-owner'].includes(scenario) ? 1 : 0;
        assert.equal(io, expected, 'Native host gate and custom awaited guard must agree');
        assert.equal(approvalRequests, ['policy-throws', 'ui-worker', 'ui-unrelated-parent', 'ui-stale-parent']
          .includes(scenario) ? 0 : 1);
        if (scenario.startsWith('consume-')) assert.equal(failed, true);
        if (scenario === 'replay') {
          await tool.execute('synthetic-replay', { draftId: draft.draftId });
          assert.equal(io, 1);
        }
        for (const name of ['message', 'whatsapp__send_message', 'signal__reply']) {
          const rawTool = host.l({ name, parameters: { type: 'object' }, async execute() { io++; } },
            { ...context, config: {}, loopDetection: { enabled: false } }, { emitDiagnostics: false });
          await rawTool.execute('raw-' + name, { channel: 'signal', action: 'send' });
          assert.equal(io, expected, 'Raw communications mutations must remain denied');
          const catalogRef = toolSearch.m();
          toolSearch.g({ catalogRef, tools: [rawTool] });
          try {
            const call = toolSearch.n({ catalogRef, config: {} }).find(entry => entry.name === 'tool_call');
            await call.execute('deferred-raw-' + name, { id: name, args: { channel: 'signal', action: 'send' } });
          } finally { toolSearch.d({ catalogRef }); }
          assert.equal(io, expected, 'Deferred raw communications mutations must remain denied');
        }
        for (const alias of ['wa', 'signal', 'whatsapp', 'all']) {
          const outcome = await host.v({ toolName: 'message', params: { action: 'send', channel: alias },
            ctx: { ...context, config: {}, loopDetection: { enabled: false } }, toolCallId: 'alias-' + alias });
          assert.equal(outcome.blocked, true, 'Native canonical channel aliases cannot bypass policy');
        }
        await assert.rejects(sender.send(context, { draftId: draft.draftId }, 'unguarded-bypass'),
          /human-message-approval-required/);
        assert.equal(io, expected);
        results.push(scenario);
      } finally {
        broker.stop();
        host.J(broker);
        global.o();
      }
    }
    return { qualified: true, hostPathControls: results, signalRenderControls, blockedNetworkAttempts,
      initialMessagingToolSchemaDeltaBytes: 0,
      sourceReplyTargetRemainedIngressBound: true, realSourceDispatches: 0,
      nativeConfigChanges: 0, persistentWrites: 0 };
  } finally { net.Socket.prototype.connect = originalConnect; setEmbeddedMode(false); global.o(); }
}

if (process.argv[2] === '--native-root') {
  if (!path.isAbsolute(process.argv[3] || '')) throw new Error('Explicit absolute native package root required');
  if (process.argv[4] !== '--signal-entry') throw new Error('Explicit --signal-entry required');
  console.log(JSON.stringify(await qualifyHost(process.argv[3], process.argv[5])));
}
