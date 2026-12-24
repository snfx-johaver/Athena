import { digest, fail, sameBinding, within } from './access.mjs';
import boundary from './boundary.cjs';

export function createMessagingSources({ api, getEntry, origin, isSignalSource, channel, getConfig, resolveSendPolicy,
  fetchImpl = globalThis.fetch, loadMcp = async () => ({
    ...(await import('@modelcontextprotocol/sdk/client/index.js')),
    ...(await import('@modelcontextprotocol/sdk/client/streamableHttp.js')),
  }) }) {
  function describe(name, context, grant) {
    const config = context.getRuntimeConfig?.() ?? getConfig();
    if (config?.plugins?.entries?.['snfx-communications']?.enabled !== true) fail('communications-plugin-disabled');
    if (!boundary.hasCoreMessagingDenials(config)) fail('native-core-messaging-denials-required');
    const callerEntry = getEntry(context.agentId, context.sessionKey);
    if (!callerEntry) fail('native-source-authority-changed');
    if (typeof resolveSendPolicy !== 'function' || resolveSendPolicy({ cfg: config, entry: callerEntry,
      sessionKey: context.sessionKey, channel: name, chatType: 'direct' }) !== 'allow') fail('native-source-send-policy-denied');
    const policyBinding = [config.session?.sendPolicy ?? null, callerEntry.sendPolicy ?? null];
    if (name === 'whatsapp') {
      const server = config.mcp?.servers?.whatsapp;
      if (!server || server.enabled !== true || server.transport !== 'streamable-http'
          || Object.keys(server).some(key => !['url', 'enabled', 'transport', 'toolFilter'].includes(key))) {
        fail('existing-whatsapp-mcp-source-not-supported');
      }
      let url;
      try { url = new URL(server.url); } catch { fail('existing-whatsapp-mcp-source-invalid'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('existing-whatsapp-mcp-source-invalid');
      return { channel: name, config, server, hash: digest([server, policyBinding]) };
    }
    if (name !== 'signal') fail('invalid-message-channel');
    if (api.runtime.version !== '2026.10.6') fail('signal-direct-handoff-runtime-not-qualified');
    const accountIds = new Set();
    const sourcePolicies = [];
    for (const binding of grant.signalSources) {
      const entry = getEntry(grant.agentId, binding.sessionKey);
      if (!sameBinding(binding, entry) || !isSignalSource(entry, channel, origin)) fail('signal-source-changed');
      const accountId = origin(entry).accountId;
      if (typeof accountId !== 'string' || !accountId) fail('exact-signal-source-account-required');
      if (resolveSendPolicy({ cfg: config, entry, sessionKey: binding.sessionKey,
        channel: name, chatType: 'direct' }) !== 'allow') fail('native-source-send-policy-denied');
      accountIds.add(accountId);
      sourcePolicies.push(entry.sendPolicy ?? null);
    }
    const account = config.channels?.signal;
    if (accountIds.size !== 1 || !account || account.enabled !== true || account.accounts
        || account.dmPolicy !== 'pairing' || account.groupPolicy !== 'disabled' || account.transport?.kind !== 'container') {
      fail('existing-personal-signal-source-not-supported');
    }
    const accountId = [...accountIds][0];
    return { channel: name, config, accountId,
      hash: digest([account, accountId, grant.signalSources, sourcePolicies, policyBinding, config.messages ?? null]) };
  }
  async function signalPreview(adapter, source, draft, check) {
    if (typeof adapter?.sendFormattedText !== 'function') fail('native-signal-send-adapter-unavailable');
    const parts = [];
    check();
    // The supported source dependency seam renders only; no real source transport is supplied.
    await adapter.sendFormattedText({ cfg: source.config, accountId: source.accountId, to: draft.recipient,
      text: draft.message, deps: { signal: async (to, text, options) => {
        check();
        if (to !== draft.recipient || options.textMode !== 'plain' || !Array.isArray(options.textStyles)
            || options.textStyles.length || text !== draft.message || parts.length) fail('signal-exact-single-plain-text-required');
        parts.push(text);
        return { messageId: 'draft-preview-only' };
      } } });
    check();
    if (parts.length !== 1) fail('signal-exact-single-plain-text-required');
  }
  return {
    describe,
    async validateDraft(source, draft, check) {
      if (source.channel !== 'signal') return;
      const adapter = await within(api.runtime.channel.outbound.loadAdapter('signal'), 2000, 'signal-adapter-load-timeout');
      await within(signalPreview(adapter, source, draft, check), 2000, 'signal-draft-preview-timeout');
    },
    async prepare(source, draft, _context, signal, check) {
      check();
      if (source.channel === 'signal') {
        const adapter = await api.runtime.channel.outbound.loadAdapter('signal');
        check();
        await within(signalPreview(adapter, source, draft, check), 2000, 'signal-draft-preview-timeout');
        let started = false;
        return {
          async dispatch() {
            let result;
            try { result = await adapter.sendFormattedText({
              cfg: source.config, accountId: source.accountId, to: draft.recipient, text: draft.message,
              abortSignal: signal,
              assertDirectAdapterHandoff() {
                check();
                if (started) fail('message-source-network-replay-blocked');
                started = true;
              },
            }); } catch { fail('message-outcome-unknown-approval-consumed-do-not-retry'); }
            if (!started || !Array.isArray(result) || result.length !== 1
                || typeof result[0]?.messageId !== 'string' || !result[0].messageId || result[0].messageId === 'unknown') {
              fail('message-outcome-unknown-approval-consumed-do-not-retry');
            }
            return { messageId: result[0].messageId, deliveryConfirmed: false };
          },
          async close() {},
        };
      }
      const { Client, StreamableHTTPClientTransport } = await loadMcp();
      check();
      const client = new Client({ name: 'athena-approved-messaging', version: '1.0.0' }, { capabilities: {} });
      let mayDispatch = false, started = false;
      const transport = new StreamableHTTPClientTransport(new URL(source.server.url), {
        fetch: (url, init) => {
          signal?.throwIfAborted();
          if (typeof init?.body === 'string') {
            let request;
            try { request = JSON.parse(init.body); } catch { fail('invalid-source-protocol-request'); }
            if (request.method === 'tools/call') {
              if (!mayDispatch || started || request.params?.name !== 'send_message'
                  || request.params.arguments?.to !== draft.recipient
                  || request.params.arguments?.message !== draft.message
                  || Object.keys(request.params.arguments).length !== 2) fail('message-source-network-replay-blocked');
              check();
              started = true;
            }
          }
          return fetchImpl(url, { ...init, redirect: 'error',
            signal: signal ? AbortSignal.any([signal, init.signal].filter(Boolean)) : init.signal });
        },
      });
      const close = async () => {
        try { await within(client.close(), 1500, 'message-source-cleanup-failed'); }
        catch { fail('message-source-cleanup-failed'); }
      };
      try {
        await client.connect(transport, { timeout: 5000 });
        const listed = await client.listTools(undefined, { timeout: 5000, signal });
        check();
        if (!listed.tools.some(tool => tool.name === 'send_message')) fail('existing-whatsapp-send-tool-unavailable');
      } catch {
        await close();
        fail('existing-whatsapp-source-prepare-failed');
      }
      return {
        async dispatch() {
          check();
          mayDispatch = true;
          let result;
          try {
            result = await client.callTool({ name: 'send_message',
              arguments: { to: draft.recipient, message: draft.message } }, undefined, { timeout: 15000, signal });
          } catch { fail('message-outcome-unknown-approval-consumed-do-not-retry'); }
          if (result.isError === true) fail('message-source-rejected-approval-consumed-do-not-retry');
          const text = result.content?.length === 1 && result.content[0]?.type === 'text' ? result.content[0].text : '';
          const receipt = /^Message sent to [\s\S]* \(([^()\r\n]+)\)\.\nMessage ID: (\S{1,160})$/.exec(text);
          if (!started || !receipt || receipt[1] !== draft.recipient) fail('message-outcome-unknown-approval-consumed-do-not-retry');
          return { messageId: receipt[2], deliveryConfirmed: false };
        },
        close,
      };
    },
  };
}
