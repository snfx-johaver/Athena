import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { createHash } from 'node:crypto';
import { createKeeperBoardStore, createKeeperBoardTools } from './board-tools.mjs';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const id = { type: 'string', pattern: UUID };
const limit = { type: 'integer', minimum: 1, maximum: 100 };
const noParams = { type: 'object', additionalProperties: false, properties: {} };
const string = maxLength => ({ type: 'string', minLength: 1, maxLength });
const timestamp = { type: 'string', format: 'date-time' };
const revision = { type: 'integer', minimum: 0, maximum: 2147483646 };
const source = { type: 'object', additionalProperties: false,
  properties: { system: string(80), key: string(240) }, required: ['system', 'key'] };
const memoryReviewEvidence = { type: 'object', additionalProperties: false,
  properties: { path: string(120), start_line: { type: 'integer', minimum: 1 },
    end_line: { type: 'integer', minimum: 1 }, quote: string(500) },
  required: ['path', 'start_line', 'end_line', 'quote'] };
const memoryReviewProposal = { type: 'object', additionalProperties: false,
  properties: { kind: { type: 'string', enum: ['fact', 'decision', 'preference', 'goal', 'commitment', 'event'] },
    claim: string(500), rationale: string(300),
    evidence: { type: 'array', minItems: 1, maxItems: 1, items: memoryReviewEvidence } },
  required: ['kind', 'claim', 'evidence'] };
const GRAPH_TRAVERSE_TIMEOUT_MS = 22000;
const KNOWLEDGE_PROJECTION_TIMEOUT_MS = 50000;
const WRITE_TOOLS = {
  keeper_discovery_next: {
    method: 'POST', path: '/discovery/next', requestTimeoutMs: 120000,
    description: 'Frost main background extraction only: claim at most four admitted current private records. '
      + 'Athena resolves contact identities first and uses configured pgvector matching before returning evidence. '
      + 'One active native-bound lease; yields to interactive work. No owner/model/source override. '
      + 'Read the returned extraction contract. Empty/disabled/delayed means stop this invocation, not retry-loop.',
    properties: {}, required: [],
  },
  keeper_discovery_complete: {
    method: 'POST', path: '/discovery/complete',
    description: 'Finish the exact lease returned by keeper_discovery_next in the same Frost main native run. '
      + 'Submit at most 12 structured evidence-backed candidates or an empty array for no useful durable knowledge. '
      + 'Each candidate needs type, subject(kind,label,optional existing_entity_id), predicate, object or null, label, '
      + 'evidence(record_id,exact quote), evidence_class(explicit/inferred), uncertainty and contradiction_status. '
      + 'Use only actual evidence/identities and returned vocabulary. Proposals are not verified facts. '
      + 'Uncertain results remain candidates; canonical source changes reject the batch. Exact retry is lease-idempotent.',
    properties: { lease_id: id, candidates: { type: 'array', maxItems: 12, items: { type: 'object' } } },
    required: ['lease_id', 'candidates'],
  },
  keeper_memory_review_propose: {
    method: 'POST', path: '/memory-review/propose', maxBytes: 12 * 1024,
    description: 'Unavailable: Keeper cannot verify daily-memory provenance or current owner authority. '
      + 'Do not submit proposals or use another source or writer to bypass this hold.',
    properties: { proposals: { type: 'array', maxItems: 6, items: memoryReviewProposal } },
    required: ['proposals'],
  },
  keeper_turn_propose: {
    method: 'POST', path: '/memory-review/turn-proposals',
    description: 'Submit one frost-mind turn proposal only. It is not a Keeper fact and cannot be recalled. '
      + 'Send only the proposed fact text and confidence, never credentials or conversation excerpts.',
    properties: { claim: string(500), confidence: { type: 'number', minimum: 0, maximum: 1 } },
    required: ['claim', 'confidence'],
  },
  keeper_knowledge_project: {
    method: 'POST', path: '/knowledge/projection',
    requestTimeoutMs: KNOWLEDGE_PROJECTION_TIMEOUT_MS, maxBytes: 64 * 1024, operatorOnly: true,
    description: 'Operator automation only: publish one complete, coherent stock Knowledge vocabulary and typed metadata snapshot '
      + 'to private/home Keeper. No raw conversations, inferred links, model-authored snapshots or owner overrides. '
      + 'Exact retries require the same retained idempotency_key and payload.',
    properties: { idempotency_key: string(160), vault_id: id, scope: { type: 'string', const: 'private' },
      captured_at: timestamp, snapshot: string(64), ontology: { type: 'object' },
      records: { type: 'array', maxItems: 200, items: { type: 'object' } } },
    required: ['idempotency_key', 'vault_id', 'scope', 'captured_at', 'snapshot', 'ontology', 'records'],
  },
  keeper_inventory_reconcile: {
    method: 'POST', path: '/inventory',
    description: 'Atomically reconcile 1-40 freshly observed Home Assistant or UniFi inventory records. '
      + 'Stable source keys deduplicate entities and facts across reruns; locations use keys from the same source. '
      + 'No deletion, name-based merging, device actions or health inference. Import parent locations first. '
      + 'Only submit exact source tool evidence; facts accept model,manufacturer,type,mac,version,source_type,floor_level,'
      + 'network_id,site_id,vlan,uplink_mac,ap_mac,sw_mac '
      + '(string/number/boolean only), never connectivity, health or secrets. '
      + 'Reuse the same idempotency_key only for an identical batch and observation time.',
    properties: { idempotency_key: string(160), source: { type: 'string', enum: ['homeassistant', 'unifi-network'] },
      observed_at: timestamp, records: { type: 'array', minItems: 1, maxItems: 40,
        items: { type: 'object', additionalProperties: false, properties: {
          key: string(200), kind: { type: 'string', enum: ['device', 'service', 'place'] },
          name: string(300), facts: { type: 'object', additionalProperties: true },
          located_in: string(200), related_to: { type: 'array', maxItems: 20, items: string(200) },
        }, required: ['key', 'kind', 'name', 'facts'] } } },
    required: ['idempotency_key', 'source', 'observed_at', 'records'],
  },
  keeper_entity_resolve: {
    method: 'POST', path: '/entities/resolve',
    description: 'Resolve or create one typed Keeper entity and source identity links.',
    properties: { idempotency_key: string(160), entity_id: id, kind: string(80), name: string(300),
      observed_at: timestamp, identities: { type: 'array', minItems: 1, maxItems: 20,
        items: { type: 'object', additionalProperties: false,
          properties: { namespace: string(80), key: string(240) }, required: ['namespace', 'key'] } } },
    required: ['idempotency_key', 'kind', 'name', 'observed_at', 'identities'],
  },
  keeper_observation_write: {
    method: 'POST', path: '/observations',
    description: 'Create, correct or retract one provenance-backed fact or typed relationship. '
      + 'Corrections/retractions require its id, current expected_revision and reason; new facts use expected_revision 0.',
    properties: { idempotency_key: string(160), id, entity_id: id, predicate: string(120),
      kind: { type: 'string', enum: ['fact', 'relationship'] }, target_id: id, value: {},
      status: { type: 'string', enum: ['asserted', 'retracted'] }, reason: string(1000), source,
      observed_at: timestamp, valid_from: timestamp, valid_until: timestamp, expected_revision: revision },
    required: ['idempotency_key', 'entity_id', 'predicate', 'kind', 'value', 'source',
      'observed_at', 'valid_from', 'expected_revision'],
  },
  keeper_state_write: {
    method: 'PUT', path: '/state',
    description: 'Write one provenance-backed operational state value with explicit expiry and expected revision.',
    properties: { idempotency_key: string(160), entity_id: id, key: string(120), value: {}, source,
      observed_at: timestamp, expires_at: timestamp, expected_revision: revision },
    required: ['idempotency_key', 'entity_id', 'key', 'value', 'source', 'observed_at', 'expires_at', 'expected_revision'],
  },
  keeper_semantic_index: {
    method: 'POST', path: '/semantic/index', requestTimeoutMs: 22000,
    description: 'Index 1–50 active Keeper observations using server-configured embeddings and pgvector. '
      + 'Existing indexing handles revision races and deduplicates revision/model content; no provider or owner override.',
    properties: { observation_ids: { type: 'array', minItems: 1, maxItems: 50, items: id } },
    required: ['observation_ids'],
  },
};
const APPROVAL_MS = 120000;
const effectDenied = () => { throw new Error('Keeper write requires current native final effect authority'); };

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function effectInput(name, input) {
  const definition = WRITE_TOOLS[name];
  inputObject(input);
  if (Object.keys(input).some(key => !Object.hasOwn(definition.properties, key))
      || definition.required.some(key => !Object.hasOwn(input, key))) throw new Error('Invalid Keeper write input');
  const encoded = JSON.stringify(input, (_key, value) => {
    if (['undefined', 'function', 'symbol', 'bigint'].includes(typeof value)
        || typeof value === 'number' && !Number.isFinite(value)) throw new Error('Keeper write input must be JSON');
    return value;
  });
  const maxBytes = definition.maxBytes || 16 * 1024;
  if (Buffer.byteLength(encoded, 'utf8') > maxBytes) {
    throw new Error(`Keeper write input exceeds ${maxBytes} bytes`);
  }
  const value = canonical(JSON.parse(encoded));
  function freeze(item) {
    if (item && typeof item === 'object') {
      Object.values(item).forEach(freeze);
      Object.freeze(item);
    }
    return item;
  }
  return freeze(value);
}

export function keeperWriteApproval(event, context, config = {}) {
  if (!Object.hasOwn(WRITE_TOOLS, event.toolName)) return;
  if (!context?.agentId || !context.sessionKey || !context.toolCallId || context.abortSignal?.aborted) {
    return { block: true, blockReason: 'Keeper write requires a current native tool invocation' };
  }
  let params;
  try { params = effectInput(event.toolName, event.params); }
  catch { return { block: true, blockReason: 'Invalid bounded Keeper write input' }; }
  if (event.toolName !== 'keeper_observation_write' || params.status !== 'retracted') return;
  const hash = createHash('sha256').update(JSON.stringify(params)).digest('hex');
  const target = params.observation_ids
    ? `${params.observation_ids.length} observations (${params.observation_ids.slice(0, 2).join(', ')})`
    : String(params.id || params.entity_id || params.name).slice(0, 90);
  const field = params.predicate || params.key;
  const summary = `Allow one ${event.toolName} in private/home Keeper? `
    + `Target ${JSON.stringify(target)}${field ? `; field ${JSON.stringify(field).slice(0, 60)}` : ''}. `
    + `Endpoint ${endpointFor(config).origin.slice(0, 100)}.`;
  const binding = ` Input SHA-256 ${hash}. Persists knowledge or embeddings; native approval binds full input.`;
  return { requireApproval: {
    pluginId: 'snfx-keeper-native',
    title: `Keeper: ${event.toolName}`,
    description: summary.slice(0, 512 - binding.length) + binding,
    severity: 'warning', timeoutMs: APPROVAL_MS, allowedDecisions: ['allow-once', 'deny'],
  } };
}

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

function isDirectOperator(context) {
  return context?.conversationReadOrigin === 'direct-operator';
}

function invocationIdentity(context, toolCallId) {
  const operator = isDirectOperator(context);
  if (typeof context?.agentId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(context.agentId)
      || typeof context.sessionKey !== 'string'
      || !context.sessionKey.trim() || context.sessionKey !== context.sessionKey.trim() || context.sessionKey.length > 255
      || /[\u0000-\u001f\u007f]/.test(context.sessionKey)
      || (operator
        ? context.runId !== undefined || typeof toolCallId !== 'string'
          || !/^[\x21-\x7e]{1,255}$/.test(toolCallId)
        : typeof context.runId !== 'string' || !new RegExp(UUID, 'i').test(context.runId))
      || typeof context.assertInvocationCurrent !== 'function') {
    throw new Error('Keeper requires a current native OpenClaw invocation');
  }
  context.assertInvocationCurrent();
  return { agentId: context.agentId, sessionKey: context.sessionKey,
    ...(operator ? { kind: 'operator', toolCallId } : { runId: context.runId.toLowerCase() }) };
}

function bindNativeRun(context, toolCallId, hookContext) {
  if (!context?.sessionId || !toolCallId || isDirectOperator(context)
      || hookContext?.agentId !== context.agentId || hookContext.sessionId !== context.sessionId
      || hookContext.sessionKey !== context.sessionKey
      || context.runId !== undefined && hookContext.runId !== context.runId) {
    throw new Error('Keeper requires a matching native run invocation');
  }
  // V2 factories omit runId; the native per-call lifecycle supplies it.
  const bound = { ...context, runId: hookContext.runId };
  invocationIdentity(bound, toolCallId);
  return bound;
}

function bindReadTool(tool, context) {
  const prepared = new WeakMap();
  const finalized = new WeakMap();
  return {
    ...tool,
    prepareBeforeToolCallParams(input, { toolCallId, hookContext, signal } = {}) {
      signal?.throwIfAborted();
      const bound = bindNativeRun(context, toolCallId, hookContext);
      const params = JSON.parse(JSON.stringify(inputObject(input)));
      const encoded = JSON.stringify(params);
      if (Buffer.byteLength(encoded) > 16 * 1024) throw new Error('Keeper read input exceeds 16KB');
      prepared.set(params, { context: bound, toolCallId, signal, encoded });
      return params;
    },
    finalizeBeforeToolCallParams(input, original) {
      const binding = prepared.get(original);
      prepared.delete(original);
      if (!binding || JSON.stringify(input) !== binding.encoded) {
        throw new Error('Keeper read requires its unchanged native invocation binding');
      }
      binding.signal?.throwIfAborted();
      invocationIdentity(binding.context, binding.toolCallId);
      const params = JSON.parse(binding.encoded);
      finalized.set(params, binding);
      return params;
    },
    async execute(toolCallId, input, signal) {
      const binding = finalized.get(input);
      finalized.delete(input);
      if (binding && binding.toolCallId !== toolCallId) throw new Error('Keeper read tool call changed');
      const current = binding?.context ?? context;
      const combined = signal && binding?.signal
        ? AbortSignal.any([signal, binding.signal]) : signal || binding?.signal;
      return tool.execute(toolCallId, input, combined, current);
    },
  };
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

async function requestKeeper({ config, context, method, path, params = {}, signal, fetchImpl = fetch,
  write = false, assertAllowed = action => action?.(), toolCallId, timeoutMs = 12000 }) {
  const identity = invocationIdentity(context, toolCallId);
  if (signal?.aborted) throw signal.reason || new Error('Keeper request cancelled');
  const token = String(process.env[write ? 'SNFX_KNOWLEDGE_WRITE_TOKEN' : 'SNFX_KNOWLEDGE_READ_TOKEN'] || '').trim();
  if (token.length < 32) throw new Error(`Keeper native ${write ? 'write' : 'read'} credential is not configured`);
  const base = endpointFor(config);
  const suffix = method === 'GET' ? queryString(params) : '';
  let pending;
  await assertAllowed(() => {
    pending = fetchImpl(`${base.toString()}${path}${suffix}`, {
      method,
      redirect: 'error',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-openclaw-agent-id': identity.agentId,
        'x-openclaw-session-key': identity.sessionKey,
        ...(identity.kind === 'operator' ? {
          'x-openclaw-invocation-kind': 'operator',
          'x-openclaw-tool-call-id': identity.toolCallId,
        } : { 'x-openclaw-run-id': identity.runId }),
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(validateBody(params)) }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
  });
  const response = await pending;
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
  await assertAllowed();
  return result;
}

function inputObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Keeper input must be an object');
  if (['owner', 'owner_id', 'plane', 'trust_domain', 'agentId', 'sessionKey', 'runId', 'invocationKind', 'toolCallId',
    'conversationReadOrigin', 'senderIsOwner']
    .some(key => Object.hasOwn(value, key))) {
    throw new Error('Keeper owner and native identity are not tool inputs');
  }
  return value;
}

async function withKeeperPermissionMode(hookContext, assertOwner, action) {
  assertOwner();
  if (typeof hookContext?.getPermissionMode !== 'function') effectDenied();
  let consumed = false;
  const check = mode => {
    if (consumed) effectDenied();
    consumed = true;
    assertOwner();
    // An unset native override means normal host policy, not a read-only turn.
    if (mode !== undefined && !['guarded', 'workspace', 'full'].includes(mode)) effectDenied();
    action?.();
  };
  if (typeof hookContext.getPermissionMode.withCurrent === 'function') {
    await hookContext.getPermissionMode.withCurrent(check);
  } else {
    const mode = hookContext.getPermissionMode();
    if (mode && typeof mode.then === 'function') {
      Promise.resolve(mode).catch(() => {});
      effectDenied();
    }
    check(mode);
  }
  if (!consumed) effectDenied();
}

function createWriteTool({ name, config, context, fetchImpl, now }) {
  const definition = WRITE_TOOLS[name];
  const nativeBackground = name === 'keeper_discovery_next' || name === 'keeper_discovery_complete'
    || name === 'keeper_memory_review_propose' || name === 'keeper_turn_propose';
  const prepared = new WeakMap();
  const finalized = new WeakMap();
  const configuredEndpoint = () => endpointFor(config).toString();
  function assertCurrent(toolCallId, current = context) {
    invocationIdentity(current, toolCallId);
    if ((!isDirectOperator(context) && !context.sessionId)
        || typeof context.getRuntimeConfig !== 'function') effectDenied();
    const entry = context.getRuntimeConfig()?.plugins?.entries?.['snfx-keeper-native'];
    if (!entry || entry.enabled === false
        || endpointFor(entry.config || {}).toString() !== configuredEndpoint()) effectDenied();
  }
  return {
    name, description: `${definition.description} Follows native invocation and permission policy; `
      + 'explicit observation retraction requires native destructive-action approval. '
      + 'Never claim success after an ambiguous response; reuse the same idempotency_key for repository retries.',
    parameters: { type: 'object', additionalProperties: false,
      properties: definition.properties, required: definition.required },
    async prepareBeforeToolCallParams(input, { toolCallId, hookContext, signal } = {}) {
      if (definition.operatorOnly && !isDirectOperator(context)) effectDenied();
      if (!nativeBackground && typeof hookContext?.getPermissionMode !== 'function') effectDenied();
      const current = bindNativeRun(context, toolCallId, hookContext);
      assertCurrent(toolCallId, current);
      const params = effectInput(name, input);
      const deadline = now() + APPROVAL_MS;
      const assertOwner = () => {
        signal?.throwIfAborted();
        assertCurrent(toolCallId, current);
        if (now() >= deadline) effectDenied();
      };
      // Bounded background tools use stock native effect admission; their factory/signal revoke stale generations.
      const assertAllowed = nativeBackground
        ? action => { assertOwner(); action?.(); }
        : action => withKeeperPermissionMode(hookContext, assertOwner, action);
      await assertAllowed();
      prepared.set(params, { assertAllowed, assertOwner, toolCallId, signal, context: current });
      return params;
    },
    finalizeBeforeToolCallParams(input, original) {
      const binding = prepared.get(original);
      prepared.delete(original);
      if (!binding) effectDenied();
      const params = effectInput(name, input);
      if (JSON.stringify(params) !== JSON.stringify(original)) effectDenied();
      binding.assertOwner();
      finalized.set(params, binding);
      return params;
    },
    async execute(toolCallId, params, signal) {
      if (definition.operatorOnly && !isDirectOperator(context)) effectDenied();
      if (nativeBackground && isDirectOperator(context)) effectDenied();
      let binding = finalized.get(params);
      finalized.delete(params);
      if (isDirectOperator(context)) {
        // tools.invoke has authenticated request authority, not an agent-run effect lifecycle.
        assertCurrent(toolCallId);
        params = effectInput(name, params);
        binding = { toolCallId, assertAllowed: action => { assertCurrent(toolCallId); action?.(); } };
      }
      if (!binding || binding.toolCallId !== toolCallId) effectDenied();
      const combinedSignal = signal && binding.signal
        ? AbortSignal.any([signal, binding.signal]) : signal || binding.signal;
      const assertAllowed = action => {
        combinedSignal?.throwIfAborted();
        return binding.assertAllowed(() => {
          combinedSignal?.throwIfAborted();
          action?.();
        });
      };
      await assertAllowed();
      const result = await requestKeeper({ config, method: definition.method, path: definition.path,
        params, signal: combinedSignal, fetchImpl, write: true, assertAllowed, toolCallId,
        context: binding.context || context, timeoutMs: definition.requestTimeoutMs || 12000 });
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    },
  };
}

export function createKeeperTools({ config = {}, context, fetchImpl = fetch, now = Date.now } = {}) {
  const get = (name, route, description, parameters = noParams, map = () => ({})) => bindReadTool({
    name, description, parameters,
    async execute(callId, input, signal, current) {
      if (typeof callId !== 'string' || !callId.trim()) throw new Error('Keeper requires a native tool call ID');
      const mapped = map(inputObject(input || {}));
      return { content: [{ type: 'text', text: JSON.stringify(await requestKeeper({
        config, context: current, method: 'GET', path: mapped.path || route,
        params: mapped.params || mapped, signal, fetchImpl, toolCallId: callId,
      })) }] };
    },
  }, context);
  const post = (name, route, description, properties, required) => bindReadTool({
    name, description,
    parameters: { type: 'object', additionalProperties: false, properties, required },
    async execute(callId, input, signal, current) {
      if (typeof callId !== 'string' || !callId.trim()) throw new Error('Keeper requires a native tool call ID');
      const supplied = inputObject(input);
      const params = name === 'keeper_semantic_search' && !isDirectOperator(current)
        ? { ...supplied, limit: supplied.limit ?? 3 } : supplied;
      if (Object.keys(params).some(key => !Object.hasOwn(properties, key))) {
        throw new Error('Unknown Keeper tool input');
      }
      return { content: [{ type: 'text', text: JSON.stringify(await requestKeeper({
        config, context: current, method: 'POST', path: route, params, signal, fetchImpl, toolCallId: callId,
        timeoutMs: name === 'keeper_graph_traverse' ? GRAPH_TRAVERSE_TIMEOUT_MS : 12000,
      })) }] };
    },
  }, context);
  return [
    get('keeper_capabilities', '/capabilities', 'Read Keeper feature and extension availability.'),
    get('keeper_ontology', '/ontology', 'Read Keeper vocabulary as JSON, OWL/RDF Turtle, or SHACL validation shapes. '
      + 'This does not enable inference or export personal records.',
      { type: 'object', additionalProperties: false, properties: {
        format: { type: 'string', enum: ['json', 'turtle', 'shacl'] },
      } }, params => ({ format: params.format })),
    get('keeper_entities_search', '/entities', 'Search entities in the shared private/home Keeper store. '
      + 'For a named dependency question, resolve the entity here first, then pass its returned ID to keeper_graph_traverse.',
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
    post('keeper_graph_traverse', '/graph/traverse', 'Traverse the bounded typed Keeper graph; observation_id proves an exact one-hop relationship. '
      + 'Resolve the named entity with keeper_entities_search first. For what depends on it and what it depends on, use direction both. '
      + 'Cite returned entities and relationship provenance, not inferred dependencies. Results may be truncated.',
      { entity_id: id, observation_id: id, depth: { type: 'integer', minimum: 1, maximum: 3 },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        direction: { type: 'string', enum: ['incoming', 'outgoing', 'both'] },
        predicate: { type: 'string', maxLength: 120 } }, ['entity_id']),
    post('keeper_semantic_search', '/semantic/search', 'Search indexed Keeper knowledge using configured pgvector retrieval. '
      + 'Model runs default to 3 results; use an explicit limit only to resolve a specific evidence gap. '
      + 'Named dependency questions need keeper_entities_search followed by keeper_graph_traverse, not semantic hits as relationship proof.',
      { query: { type: 'string', minLength: 1, maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: 12 } }, ['query']),
    ...Object.keys(WRITE_TOOLS).map(name => createWriteTool({ name, config, context, fetchImpl, now })),
  ];
}

export default definePluginEntry({
  id: 'snfx-keeper-native',
  name: 'Athena Keeper Native',
  description: 'Private/home Keeper reads and native-policy knowledge writes, including background runs.',
  register(api) {
    const config = api.pluginConfig || {};
    const boardStore = createKeeperBoardStore();
    api.on('before_tool_call', (event, context) =>
      keeperWriteApproval(event, context, config));
    const names = [
      'keeper_capabilities', 'keeper_ontology', 'keeper_entities_search',
      'keeper_observations_search', 'keeper_observation_history', 'keeper_state_list',
      'keeper_graph_traverse', 'keeper_semantic_search',
      'keeper_board_snapshot', 'keeper_board_publish',
      ...Object.keys(WRITE_TOOLS),
    ];
    for (const name of names) {
      api.registerTool({
        contextVersion: 2,
        create: context => name.startsWith('keeper_board_')
          ? createKeeperBoardTools({ config, context, store: boardStore, requestKeeper,
            bindReadTool, bindNativeRun,
            logger: api.logger }).find(item => item.name === name)
          : createKeeperTools({ config, context }).find(item => item.name === name),
      }, { optional: true, names: [name] });
    }
  },
});
