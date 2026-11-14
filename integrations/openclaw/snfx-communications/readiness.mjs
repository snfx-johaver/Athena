import { digest, fail, object, within } from './access.mjs';
import boundary from './boundary.cjs';

const READINESS_ERRORS = new Set(['native-invocation-required', 'messaging-readiness-sdk-timeout',
  'messaging-readiness-caller-not-authorized', 'messaging-readiness-policy-required',
  'messaging-readiness-source-not-supported', 'messaging-readiness-source-changed',
  'messaging-readiness-protocol-rejected', 'messaging-readiness-source-timeout',
  'messaging-readiness-evidence-invalid']);

export function createMessagingReadiness({ getEntry, getConfig, now = Date.now, fetchImpl = globalThis.fetch,
  loadMcp = async () => ({
    ...(await import('@modelcontextprotocol/sdk/client/index.js')),
    ...(await import('@modelcontextprotocol/sdk/client/streamableHttp.js')),
  }) }) {
  return async (context, input, signal) => {
    if (!object(input) || Object.keys(input).length) fail('invalid-messaging-readiness-request');
    const deadline = new AbortController();
    const activeSignal = AbortSignal.any([deadline.signal, AbortSignal.timeout(8000), signal,
      context?.abortSignal].filter(Boolean));
    const reject = error => fail(
      READINESS_ERRORS.has(error?.code) ? error.code
        : activeSignal.aborted ? 'messaging-readiness-aborted' : 'messaging-readiness-unavailable');
    let binding, sourceHash, client, projection;
    const check = () => {
      activeSignal.throwIfAborted();
      if (typeof context?.assertInvocationCurrent !== 'function') fail('native-invocation-required');
      context.assertInvocationCurrent();
      if (typeof context.agentId !== 'string' || typeof context.sessionKey !== 'string'
          || !context.sessionKey.startsWith(`agent:${context.agentId}:`) || !context.sessionId) {
        fail('messaging-readiness-caller-not-authorized');
      }
      const entry = getEntry(context.agentId, context.sessionKey);
      if (!entry || entry.sessionId !== context.sessionId
          || entry.archivedAt || entry.incognito
          || [entry.chatType, entry.origin?.chatType, entry.delivery?.origin?.chatType, entry.delivery?.context?.chatType]
            .some(type => type !== undefined && type !== 'direct')) fail('messaging-readiness-caller-not-authorized');
      // The public SDK omits private lifecycle revisions; native invocation authority owns that admission.
      const currentBinding = { sessionId: entry.sessionId, sessionStartedAt: entry.sessionStartedAt, createdAt: entry.createdAt };
      if (binding && Object.keys(binding).some(key => binding[key] !== currentBinding[key])) {
        fail('messaging-readiness-caller-not-authorized');
      }
      binding ??= currentBinding;
      const config = context.getRuntimeConfig?.() ?? getConfig();
      if (config?.plugins?.entries?.['snfx-communications']?.enabled !== true
          || !boundary.hasCoreMessagingDenials(config)) fail('messaging-readiness-policy-required');
      const server = config.mcp?.servers?.whatsapp;
      if (server?.enabled !== true || server.transport !== 'streamable-http'
          || Object.keys(server).some(key => !['url', 'enabled', 'transport', 'toolFilter'].includes(key))
          || !server.toolFilter?.include?.includes('get_connection_status')
          || server.toolFilter.exclude?.length) fail('messaging-readiness-source-not-supported');
      let url;
      try { url = new URL(server.url); } catch { fail('messaging-readiness-source-not-supported'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
        fail('messaging-readiness-source-not-supported');
      }
      const hash = digest(server);
      if (sourceHash && hash !== sourceHash) fail('messaging-readiness-source-changed');
      sourceHash ??= hash;
      return url;
    };
    try {
      const url = check();
      const { Client, StreamableHTTPClientTransport } = await within(loadMcp(), 2000, 'messaging-readiness-sdk-timeout');
      check();
      client = new Client({ name: 'athena-messaging-readiness', version: '1.0.0' }, { capabilities: {} });
      let called = false;
      const transport = new StreamableHTTPClientTransport(url, {
        fetch: (target, init) => {
          check();
          if (new URL(target).href !== url.href) fail('messaging-readiness-source-changed');
          if (typeof init?.body === 'string') {
            let request;
            try { request = JSON.parse(init.body); } catch { fail('messaging-readiness-protocol-rejected'); }
            if (!['initialize', 'notifications/initialized', 'notifications/cancelled', 'ping', 'tools/call']
              .includes(request.method)) fail('messaging-readiness-protocol-rejected');
            if (request.method === 'tools/call') {
              if (called || request.params?.name !== 'get_connection_status'
                  || !object(request.params.arguments) || Object.keys(request.params.arguments).length) {
                fail('messaging-readiness-protocol-rejected');
              }
              called = true;
            }
          } else if (init?.method === 'POST') fail('messaging-readiness-protocol-rejected');
          return fetchImpl(target, { ...init, redirect: 'error',
            signal: AbortSignal.any([activeSignal, init?.signal].filter(Boolean)) });
        },
      });
      await within(client.connect(transport, { timeout: 2000 }), 2500, 'messaging-readiness-source-timeout');
      check();
      const result = await within(client.callTool({ name: 'get_connection_status', arguments: {} }, undefined,
        { timeout: 3000, signal: activeSignal }), 3500, 'messaging-readiness-source-timeout');
      check();
      const text = result?.content?.length === 1 && result.content[0]?.type === 'text' ? result.content[0].text : null;
      if (!called || result?.isError || typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 16384) {
        fail('messaging-readiness-evidence-invalid');
      }
      const matches = text.split(/\r?\n/).filter(line => /\bConnected[ \t]*:/i.test(line));
      const status = matches.length === 1
        && /^[ \t]*(?:(\u2705|\u274c)[ \t]+)?Connected:[ \t]*(Yes|No)[ \t]*$/i.exec(matches[0]);
      if (!status || status[0] !== matches[0]) fail('messaging-readiness-evidence-invalid');
      const connected = status[2].toLowerCase() === 'yes';
      if (status[1] && status[1] !== (connected ? '\u2705' : '\u274c')) {
        fail('messaging-readiness-evidence-invalid');
      }
      projection = { schemaVersion: 1, channel: 'whatsapp', connected,
        observedAt: new Date(now()).toISOString(), scope: 'connection-only' };
    } catch (error) {
      reject(error);
    } finally {
      try {
        if (client) {
          try { await within(client.close(), 1500, 'messaging-readiness-cleanup-failed'); }
          catch { fail('messaging-readiness-cleanup-failed'); }
        }
        if (projection) {
          try { check(); } catch (error) { reject(error); }
        }
      } finally { deadline.abort(); }
    }
    return projection;
  };
}
