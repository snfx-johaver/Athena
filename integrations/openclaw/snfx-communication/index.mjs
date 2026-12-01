import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';

const services = new Set(['accounts', 'calendar', 'todo', 'contacts', 'mail']);
const readOperations = {
  accounts: new Set(['list']),
  calendar: new Set(['calendars', 'events', 'event']),
  todo: new Set(['status', 'lists', 'tasks']),
  contacts: new Set(['accounts', 'list', 'get', 'receipt']),
  mail: new Set(['accounts', 'folders', 'list', 'read', 'attachment']),
};
export function validateRequest(value) {
  if (!value || !services.has(value.service) || value.method !== 'POST' || value.path !== '/'
      || !value.body || typeof value.body !== 'object' || Array.isArray(value.body)
      || Buffer.byteLength(JSON.stringify(value)) > 4 * 1024 * 1024
      || Object.keys(value).some(key => !['service', 'method', 'path', 'body'].includes(key))) {
    throw new Error('invalid-communication-request');
  }
  return value;
}

export async function forwardRequest(config, value, { fetchImpl = fetch, signal, assertCurrent = () => {} } = {}) {
  validateRequest(value);
  const origin = new URL(config?.origin);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash
      || origin.pathname !== '/' || !/^[A-Za-z0-9_-]{43}$/.test(config?.token || '')) {
    throw new Error('communication-bridge-not-configured');
  }
  const url = new URL('/api/communication/native/' + value.service + value.path, origin);
  assertCurrent();
  const response = await fetchImpl(url, {
    method: value.method, redirect: 'error', signal: signal || AbortSignal.timeout(60000),
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
    ...(value.body === undefined ? {} : { body: JSON.stringify(value.body) }),
  });
  const length = Number(response.headers.get('content-length'));
  if (length > 8 * 1024 * 1024) throw new Error('communication-response-too-large');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.byteLength;
    if (bytes > 8 * 1024 * 1024) { await reader.cancel(); throw new Error('communication-response-too-large'); }
    chunks.push(Buffer.from(part.value));
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assertCurrent();
  if (!body || typeof body !== 'object') throw new Error('invalid-communication-response');
  return { source: 'athena-communication-bridge', service: value.service, status: response.status, body };
}

export default definePluginEntry({
  id: 'snfx-communication',
  name: 'Athena Communication bridge',
  description: 'Routes Frost interaction to the same personal provider services used by Athena pages. No provider credentials are stored in OpenClaw.',
  register(api) {
    api.registerTool({
      contextVersion: 2,
      create: context => ({
        name: 'communication_read',
        description: 'Read connected personal Calendar, Contacts, To Do and Email through Athena. Discover available account IDs using accounts/list. Account credentials stay in Athena. Use a shared widget for explicit review of edits, transfers, deletions or sending; this read tool cannot authorize or execute them.',
        parameters: { type: 'object', additionalProperties: false, required: ['service', 'input'],
          properties: { service: { type: 'string', enum: [...services] },
            input: { type: 'object', properties: { operation: { type: 'string' } }, required: ['operation'] } } },
        async execute(_toolCallId, params, signal) {
          if (!params || !readOperations[params.service]?.has(params.input?.operation)) {
            throw new Error('Review this change through the shared Communication widget. AI-supplied confirmation is not human approval.');
          }
          const assertCurrent = () => {
            signal?.throwIfAborted();
            if (!context?.agentId || !context.sessionId || !context.sessionKey
                || typeof context.assertInvocationCurrent !== 'function') throw new Error('Current native invocation required.');
            context.assertInvocationCurrent();
          };
          const result = await forwardRequest(api.pluginConfig, {
            service: params.service, method: 'POST', path: '/', body: params.input,
          }, { signal, assertCurrent });
          if (result.status >= 400) throw new Error(result.body.error || result.body.message || 'Communication read failed.');
          return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
        },
      }),
    }, { optional: true, names: ['communication_read'] });
    api.registerGatewayMethod('snfx.communication.request', async options => {
      const { params, client, signal, hasCurrentClientAuthority, respond } = options;
      const read = readOperations[params?.service]?.has(params?.body?.operation) === true;
      const scope = read ? 'operator.read' : 'operator.write';
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (client?.connect?.role !== 'operator' || !client.connect.scopes?.includes(scope)
            || typeof hasCurrentClientAuthority !== 'function' || hasCurrentClientAuthority() !== true) {
          throw new Error('communication-authority-required');
        }
      };
      try {
        const result = await forwardRequest(api.pluginConfig, params, { signal, assertCurrent });
        respond(true, result);
      } catch {
        api.logger.warn('Athena Communication operation was not confirmed; no automatic retry.');
        respond(false, undefined, { code: 'INVALID_REQUEST', message: 'communication-operation-unconfirmed' });
      }
    }, { scope: 'operator.write' });
  },
});
