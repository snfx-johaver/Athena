'use strict';

const express = require('express');
const { KeeperError } = require('./keeperKnowledge');
const { PRIVATE_KEEPER_OWNER } = require('./keeperScope');
const { ontologyRepresentation } = require('./keeperOntology');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORBIDDEN_INPUT = new Set([
  'owner', 'owner_id', 'plane', 'trust_domain', 'agentId', 'sessionKey', 'runId', 'invocationKind', 'toolCallId',
  'conversationReadOrigin', 'senderIsOwner',
]);

function nativeIdentity(req) {
  const agentId = req.get('x-openclaw-agent-id');
  const sessionKey = req.get('x-openclaw-session-key');
  const runId = req.get('x-openclaw-run-id');
  const kind = req.get('x-openclaw-invocation-kind');
  const toolCallId = req.get('x-openclaw-tool-call-id');
  const identity = { agentId, sessionKey, runId, kind, toolCallId };
  if (!resolveNativeKeeperScope(identity)) return null;
  return kind === 'operator' ? { agentId, sessionKey, kind, toolCallId }
    : { agentId, sessionKey, runId: runId.toLowerCase() };
}

function resolveNativeKeeperScope(identity) {
  if (typeof identity?.agentId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(identity.agentId)
      || typeof identity.sessionKey !== 'string' || !identity.sessionKey.trim()
      || identity.sessionKey !== identity.sessionKey.trim()
      || identity.sessionKey.length > 255 || /[\u0000-\u001f\u007f]/.test(identity.sessionKey)
      || (identity.kind === 'operator'
        ? identity.runId !== undefined || typeof identity.toolCallId !== 'string'
          || !/^[\x21-\x7e]{1,255}$/.test(identity.toolCallId)
        : identity.kind !== undefined || identity.toolCallId !== undefined
          || typeof identity.runId !== 'string' || !UUID.test(identity.runId))) return null;
  return PRIVATE_KEEPER_OWNER;
}

function object(value, label, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    const error = new Error(`${label} must be an object`);
    error.status = 400;
    throw error;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_INPUT.has(key) || allowed && !allowed.has(key)) {
      const error = new Error('Unknown Keeper input; owner and native identity are never operation inputs');
      error.status = 400;
      throw error;
    }
  }
  return value;
}

function createKeeperNativeRouter({ pool, repository, extensions, contentDiscovery, memoryReview, turnProposals, requireReadAuth, requireWriteAuth }) {
  const repositoryMethods = [
    'ontology', 'listEntities', 'listObservations', 'history', 'listState',
  ];
  if (!pool || typeof pool.query !== 'function'
      || !repositoryMethods.every(method => typeof repository?.[method] === 'function')
      || typeof requireReadAuth !== 'function') {
    throw new Error('Keeper native requires the application pool, repository and OpenClaw read-token middleware');
  }
  if (!extensions || typeof extensions.traverse !== 'function' || typeof extensions.search !== 'function'
      || typeof extensions.capabilities !== 'function') {
    throw new Error('Keeper native requires the configured graph and semantic extensions');
  }
  if (requireWriteAuth !== undefined && (typeof requireWriteAuth !== 'function'
      || !['resolveEntity', 'writeObservation', 'writeState', 'inventory', 'knowledgeProjection']
        .every(method => typeof repository[method] === 'function')
      || typeof extensions.index !== 'function')) {
    throw new Error('Keeper native writes require write-token middleware, repository writes and configured indexing');
  }

  const router = express.Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Authorization');
    next();
  });
  const reads = express.Router();
  const writes = express.Router();
  reads.use(requireReadAuth);
  writes.use(requireWriteAuth || ((_req, res) => res.status(403).json({ error: 'Keeper native write authentication is not configured' })));
  function privateRuntime(req, res, next) {
    if (req.frostKnowledgeRuntime !== 'openclaw'
        || !Array.isArray(req.frostKnowledgeDomains) || !req.frostKnowledgeDomains.includes('private')) {
      return res.status(403).json({ error: 'OpenClaw Keeper private identity required' });
    }
    return next();
  }
  reads.use(privateRuntime);
  writes.use(privateRuntime);

  function route(action) {
    return async (req, res) => {
      try {
        const identity = nativeIdentity(req);
        if (!identity) return res.status(403).json({ error: 'Trusted OpenClaw invocation required' });
        const owner = resolveNativeKeeperScope(identity);
        if (!owner) return res.status(403).json({ error: 'Trusted OpenClaw invocation required' });
        const result = await action(req, owner, res);
        return res.json(result);
      } catch (error) {
        if (error instanceof KeeperError
            || Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) {
          return res.status(error.status).json({ error: error.message });
        }
        console.error('[Keeper native] operation failed:', error?.name || 'Error');
        return res.status(503).json({ error: 'Keeper native operation unavailable; no result was confirmed. Retry writes only with the same idempotency_key.' });
      }
    };
  }

  reads.get('/capabilities', route(async () => ({ capabilities: await extensions.capabilities() })));
  reads.get('/ontology', route(async req => ({
    ontology: await ontologyRepresentation(await repository.ontology(), req.query.format),
  })));
  reads.get('/entities', route(async (req, owner) => {
    const query = req.query.query;
    const limit = req.query.limit;
    return { entities: await repository.listEntities(owner, {
      ...(query === undefined ? {} : { query }),
      ...(limit === undefined ? {} : { limit }),
    }) };
  }));
  reads.get('/observations', route(async (req, owner) => {
    const { entity_id, query, limit } = req.query;
    return { observations: await repository.listObservations(owner, {
      ...(entity_id === undefined ? {} : { entity_id }),
      ...(query === undefined ? {} : { query }),
      ...(limit === undefined ? {} : { limit }),
    }), retrieval: 'keyword' };
  }));
  reads.get('/observations/:id/history', route(async (req, owner) => {
    const revisions = await repository.history(owner, req.params.id);
    if (!revisions.length) {
      const error = new Error('Observation not found');
      error.status = 404;
      throw error;
    }
    return { revisions };
  }));
  reads.get('/state', route(async (req, owner) => {
    const { entity_id, limit } = req.query;
    return { state: await repository.listState(owner, {
      ...(entity_id === undefined ? {} : { entity_id }),
      ...(limit === undefined ? {} : { limit }),
    }) };
  }));
  reads.post('/graph/traverse', route(async (req, owner) => ({
    graph: await extensions.traverse(owner, object(req.body, 'graph traversal input',
      new Set(['entity_id', 'observation_id', 'depth', 'limit', 'direction', 'predicate']))),
  })));
  reads.post('/semantic/search', route(async (req, owner) => ({
    ...await extensions.search(owner, object(req.body, 'semantic search input',
      new Set(['query', 'limit']))),
    retrieval: 'pgvector',
  })));
  writes.post('/entities/resolve', route(async (req, owner) => ({
    entity: await repository.resolveEntity(owner, object(req.body, 'entity resolution input',
      new Set(['idempotency_key', 'entity_id', 'kind', 'name', 'observed_at', 'identities']))),
  })));
  writes.post('/observations', route(async (req, owner) => ({
    observation: await repository.writeObservation(owner, object(req.body, 'observation input',
      new Set(['idempotency_key', 'id', 'entity_id', 'predicate', 'kind', 'target_id', 'value',
        'status', 'reason', 'source', 'observed_at', 'valid_from', 'valid_until', 'expected_revision']))),
  })));
  writes.put('/state', route(async (req, owner) => ({
    state: await repository.writeState(owner, object(req.body, 'state input',
      new Set(['idempotency_key', 'entity_id', 'key', 'value', 'source', 'observed_at', 'expires_at', 'expected_revision']))),
  })));
  writes.post('/semantic/index', route(async (req, owner) => extensions.index(owner,
    object(req.body, 'semantic index input', new Set(['observation_ids'])))));
  writes.post('/inventory', route(async (req, owner) => repository.inventory(owner,
    object(req.body, 'inventory input', new Set(['idempotency_key', 'source', 'observed_at', 'records'])))));
  function discoveryIdentity(req) {
    const identity = nativeIdentity(req);
    if (!contentDiscovery) throw new KeeperError('Content discovery unavailable', 503);
    if (identity?.agentId !== 'main' || identity.kind === 'operator') {
      throw new KeeperError('Content extraction requires a current native Frost main model run', 403);
    }
    return identity;
  }
  writes.post('/discovery/next', route(async (req, owner) => {
    object(req.body, 'content batch input', new Set());
    return contentDiscovery.next(owner, discoveryIdentity(req));
  }));
  writes.post('/discovery/complete', route(async (req, owner, res) => {
    const controller = new AbortController();
    const disconnected = () => { if (!res.writableFinished) controller.abort(); };
    res.once('close', disconnected);
    if (res.destroyed) disconnected();
    try {
      return await contentDiscovery.complete(owner, discoveryIdentity(req),
        object(req.body, 'content completion input', new Set(['lease_id', 'candidates'])),
        { signal: controller.signal });
    } finally {
      res.removeListener('close', disconnected);
    }
  }));
  writes.post('/memory-review/propose', route(async (req, owner) => {
    const identity = nativeIdentity(req);
    if (!memoryReview) throw new KeeperError('Memory review unavailable', 503);
    if (identity?.agentId !== 'main' || identity.kind === 'operator') {
      throw new KeeperError('Memory proposals require a current native Frost main model run', 403);
    }
    return memoryReview.propose(owner, identity,
      object(req.body, 'memory review input', new Set(['proposals'])));
  }));
  writes.post('/memory-review/turn-proposals', route(async (req, owner) => {
    if (!turnProposals) throw new KeeperError('Turn proposals unavailable', 503);
    return turnProposals.propose(owner, nativeIdentity(req),
      object(req.body, 'turn proposal input', new Set(['claim', 'confidence'])));
  }));
  writes.post('/knowledge/projection', route(async (req, owner) => {
    if (nativeIdentity(req)?.kind !== 'operator') throw new KeeperError('Knowledge projection requires authenticated operator automation', 403);
    const result = await repository.knowledgeProjection(owner, object(req.body, 'Knowledge projection input',
      new Set(['idempotency_key', 'vault_id', 'scope', 'captured_at', 'snapshot', 'ontology', 'records'])));
    const graph = result.graph_entity_id
      ? await extensions.traverse(owner, { entity_id: result.graph_entity_id, depth: 1, limit: 1 })
      : null;
    if (graph && graph.engine !== 'apache_age') throw new KeeperError('Knowledge projection AGE rebuild was not confirmed', 503);
    return { ...result, graph_rebuilt: graph !== null, graph_engine: graph?.engine || null };
  }));
  // A read-token rejection must not intercept requests intended for the write middleware.
  router.use((req, res, next) => {
    const path = req.path.replace(/\/+$/, '').toLowerCase();
    const mutation = req.method === 'POST' && ['/entities/resolve', '/observations', '/semantic/index', '/inventory', '/knowledge/projection', '/discovery/next', '/discovery/complete', '/memory-review/propose', '/memory-review/turn-proposals'].includes(path)
      || req.method === 'PUT' && path === '/state';
    return (mutation ? writes : reads)(req, res, next);
  });
  return router;
}

module.exports = { createKeeperNativeRouter, nativeIdentity, resolveNativeKeeperScope };
