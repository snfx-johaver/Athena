import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const id = { type: 'string', pattern: UUID };
const limit = { type: 'integer', minimum: 1, maximum: 100 };
const noParams = { type: 'object', additionalProperties: false, properties: {} };

function endpointFor(config = {}) {
  const value = String(config.endpoint || process.env.SNFX_KEEPER_NATIVE_URL || '').trim();
  let url;
  try { url = new URL(value); } catch { throw new Error('Keeper native endpoint is not configured'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || !url.pathname.replace(/\/+$/, '').endsWith('/api/frost/keeper-native')) {
    throw new Error('Keeper native endpoint must be an HTTPS /api/frost/keeper-native URL');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url;
}

function invocationIdentity(context) {
  if (typeof context?.agentId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(context.agentId)
      || typeof context.sessionKey !== 'string'
      || !context.sessionKey.trim() || context.sessionKey.length > 255
      || /[\u0000-\u001f\u007f]/.test(context.sessionKey)
      || typeof context.runId !== 'string' || !new RegExp(UUID, 'i').test(context.runId)
      || typeof context.assertInvocationCurrent !== 'function') {
    throw new Error('Keeper requires a current native OpenClaw invocation');
  }
  context.assertInvocationCurrent();
  return { agentId: context.agentId, sessionKey: context.sessionKey, runId: context.runId.toLowerCase() };
}

function queryString(params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  return query.size ? `?${query}` : '';
}

function validateBody(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('Keeper input must be an object');
  return params;
}

async function requestKeeper({ config, context, method, path, params = {}, signal, fetchImpl = fetch }) {
  const identity = invocationIdentity(context);
  if (signal?.aborted) throw signal.reason || new Error('Keeper request cancelled');
  const token = String(process.env.SNFX_KNOWLEDGE_READ_TOKEN || '').trim();
  if (token.length < 32) throw new Error('Keeper native read credential is not configured');
  const base = endpointFor(config);
  const suffix = method === 'GET' ? queryString(params) : '';
  const response = await fetchImpl(`${base.toString()}${path}${suffix}`, {
    method,
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-openclaw-agent-id': identity.agentId,
      'x-openclaw-session-key': identity.sessionKey,
      'x-openclaw-run-id': identity.runId,
    },
    ...(method === 'GET' ? {} : { body: JSON.stringify(validateBody(params)) }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
  });
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > 256 * 1024) throw new Error('Keeper native response exceeds size limit');
  let result;
  try { result = JSON.parse(text); } catch { throw new Error('Keeper native returned invalid JSON'); }
  if (!response.ok) {
    const message = typeof result?.error === 'string' ? result.error : `Keeper native returned HTTP ${response.status}`;
    throw new Error(message.slice(0, 240));
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('Keeper native returned an invalid result');
  }
  if (signal?.aborted) throw signal.reason || new Error('Keeper request cancelled');
  context.assertInvocationCurrent();
  return result;
}

function inputObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Keeper input must be an object');
  if (['owner', 'owner_id', 'plane', 'trust_domain', 'agentId', 'sessionKey', 'runId']
    .some(key => Object.hasOwn(value, key))) {
    throw new Error('Keeper owner and native identity are not tool inputs');
  }
  return value;
}

export function createKeeperTools({ config = {}, context, fetchImpl = fetch } = {}) {
  const get = (name, route, description, parameters = noParams, map = () => ({})) => ({
    name, description, parameters,
    async execute(callId, input, signal) {
      if (typeof callId !== 'string' || !callId.trim()) throw new Error('Keeper requires a native tool call ID');
      const mapped = map(inputObject(input || {}));
      return { content: [{ type: 'text', text: JSON.stringify(await requestKeeper({
        config, context, method: 'GET', path: mapped.path || route,
        params: mapped.params || mapped, signal, fetchImpl,
      })) }] };
    },
  });
  const post = (name, route, description, properties, required) => ({
    name, description,
    parameters: { type: 'object', additionalProperties: false, properties, required },
    async execute(callId, input, signal) {
      if (typeof callId !== 'string' || !callId.trim()) throw new Error('Keeper requires a native tool call ID');
      const params = inputObject(input);
      if (Object.keys(params).some(key => !Object.hasOwn(properties, key))) {
        throw new Error('Unknown Keeper tool input');
      }
      return { content: [{ type: 'text', text: JSON.stringify(await requestKeeper({
        config, context, method: 'POST', path: route, params, signal, fetchImpl,
      })) }] };
    },
  });
  return [
    get('keeper_capabilities', '/capabilities', 'Read Keeper feature and extension availability.'),
    get('keeper_ontology', '/ontology', 'Read the typed Keeper ontology and relationship domain/range definitions.'),
    get('keeper_entities_search', '/entities', 'Search entities in the shared private/home Keeper store.',
      { type: 'object', additionalProperties: false, properties: {
        query: { type: 'string', maxLength: 500 }, limit,
      } }, params => ({ query: params.query, limit: params.limit })),
    get('keeper_observations_search', '/observations', 'Search owner-scoped observations using bounded keyword retrieval.',
      { type: 'object', additionalProperties: false, properties: {
        entity_id: id, query: { type: 'string', maxLength: 500 }, limit,
      } }, params => ({ entity_id: params.entity_id, query: params.query, limit: params.limit })),
    get('keeper_observation_history', '/observations/', 'Read the revision history for one owner-scoped observation.',
      { type: 'object', additionalProperties: false, properties: { observation_id: id }, required: ['observation_id'] },
      params => ({ path: `/observations/${encodeURIComponent(params.observation_id)}/history`, params: {} })),
    get('keeper_state_list', '/state', 'Read owner-scoped operational state and its freshness.',
      { type: 'object', additionalProperties: false, properties: { entity_id: id, limit },
      }, params => ({ entity_id: params.entity_id, limit: params.limit })),
    post('keeper_graph_traverse', '/graph/traverse', 'Traverse the bounded typed Keeper graph.',
      { entity_id: id, depth: { type: 'integer', minimum: 1, maximum: 3 },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        direction: { type: 'string', enum: ['incoming', 'outgoing', 'both'] },
        predicate: { type: 'string', maxLength: 120 } }, ['entity_id']),
    post('keeper_semantic_search', '/semantic/search', 'Search indexed Keeper knowledge using configured pgvector retrieval.',
      { query: { type: 'string', minLength: 1, maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: 12 } }, ['query']),
  ];
}

export default definePluginEntry({
  id: 'snfx-keeper-native',
  name: 'SNFX Keeper Native',
  description: 'Read-only private/home Keeper tools for native main, including background runs.',
  register(api) {
    const config = api.pluginConfig || {};
    const names = [
      'keeper_capabilities', 'keeper_ontology', 'keeper_entities_search',
      'keeper_observations_search', 'keeper_observation_history', 'keeper_state_list',
      'keeper_graph_traverse', 'keeper_semantic_search',
    ];
    for (const name of names) {
      api.registerTool({
        contextVersion: 2,
        create: context => createKeeperTools({ config, context }).find(item => item.name === name),
      }, { optional: true, names: [name] });
    }
  },
});
