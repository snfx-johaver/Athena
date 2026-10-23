'use strict';

const express = require('express');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORBIDDEN_INPUT = new Set([
  'owner', 'owner_id', 'plane', 'trust_domain', 'agentId', 'sessionKey', 'runId',
]);

function nativeIdentity(req) {
  const agentId = req.get('x-openclaw-agent-id');
  const sessionKey = req.get('x-openclaw-session-key');
  const runId = req.get('x-openclaw-run-id');
  if (agentId !== 'main' || typeof sessionKey !== 'string' || !sessionKey.trim()
      || sessionKey !== sessionKey.trim()
      || sessionKey.length > 255 || /[\u0000-\u001f\u007f]/.test(sessionKey)
      || typeof runId !== 'string' || !UUID.test(runId)) return null;
  return { agentId, sessionKey, runId: runId.toLowerCase() };
}

async function resolveActiveNativeOwner(pool, identity) {
  if (!pool || typeof pool.query !== 'function' || identity?.agentId !== 'main'
      || typeof identity.sessionKey !== 'string' || !identity.sessionKey.trim()
      || identity.sessionKey !== identity.sessionKey.trim()
      || identity.sessionKey.length > 255 || /[\u0000-\u001f\u007f]/.test(identity.sessionKey)
      || typeof identity.runId !== 'string' || !UUID.test(identity.runId)) return null;
  const { rows } = await pool.query(
    `SELECT t.owner
     FROM frost_agent_tasks t
     JOIN frost_agent_runs r ON r.task_id = t.id AND r.runtime_id = t.runtime_id
     WHERE t.runtime_id = 'openclaw' AND t.agent_id = 'main' AND t.sensitivity = 'private'
       AND t.parent_task_id IS NULL AND t.status = 'running' AND t.started_at IS NOT NULL
       AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
       AND t.repository_context->'nativeAgent'->>'sessionKey' = $1
       AND t.repository_context->'nativeAgent'->>'runId' = $2
       AND r.runtime_id = 'openclaw' AND r.status = 'running' AND r.completed_at IS NULL
       AND (SELECT count(*) FROM frost_agent_runs active WHERE active.task_id = t.id) = 1
     LIMIT 2`,
    [identity.sessionKey, identity.runId],
  );
  if (rows.length !== 1 || typeof rows[0].owner !== 'string' || !rows[0].owner.trim()
      || rows[0].owner.length > 255 || /[\u0000-\u001f\u007f]/.test(rows[0].owner)) return null;
  return rows[0].owner;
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

function createKeeperNativeRouter({ pool, repository, extensions, requireReadAuth }) {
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

  const router = express.Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Authorization');
    next();
  });
  router.use(requireReadAuth);
  router.use((req, res, next) => {
    if (req.frostKnowledgeRuntime !== 'openclaw'
        || !Array.isArray(req.frostKnowledgeDomains) || !req.frostKnowledgeDomains.includes('private')) {
      return res.status(403).json({ error: 'OpenClaw Keeper read identity required' });
    }
    return next();
  });

  function route(action) {
    return async (req, res) => {
      try {
        const identity = nativeIdentity(req);
        if (!identity) return res.status(403).json({ error: 'Trusted OpenClaw main invocation required' });
        const owner = await resolveActiveNativeOwner(pool, identity);
        if (!owner) return res.status(403).json({ error: 'No active SNFX native task is bound to this invocation' });
        const result = await action(req, owner);
        return res.json(result);
      } catch (error) {
        if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) {
          return res.status(error.status).json({ error: error.message });
        }
        console.error('[Keeper native] operation failed:', error?.name || 'Error');
        return res.status(503).json({ error: 'Keeper native read unavailable; no result was confirmed' });
      }
    };
  }

  router.get('/capabilities', route(async () => ({ capabilities: await extensions.capabilities() })));
  router.get('/ontology', route(async () => ({ ontology: await repository.ontology() })));
  router.get('/entities', route(async (req, owner) => {
    const query = req.query.query;
    const limit = req.query.limit;
    return { entities: await repository.listEntities(owner, {
      ...(query === undefined ? {} : { query }),
      ...(limit === undefined ? {} : { limit }),
    }) };
  }));
  router.get('/observations', route(async (req, owner) => {
    const { entity_id, query, limit } = req.query;
    return { observations: await repository.listObservations(owner, {
      ...(entity_id === undefined ? {} : { entity_id }),
      ...(query === undefined ? {} : { query }),
      ...(limit === undefined ? {} : { limit }),
    }), retrieval: 'keyword' };
  }));
  router.get('/observations/:id/history', route(async (req, owner) => {
    const revisions = await repository.history(owner, req.params.id);
    if (!revisions.length) {
      const error = new Error('Observation not found');
      error.status = 404;
      throw error;
    }
    return { revisions };
  }));
  router.get('/state', route(async (req, owner) => {
    const { entity_id, limit } = req.query;
    return { state: await repository.listState(owner, {
      ...(entity_id === undefined ? {} : { entity_id }),
      ...(limit === undefined ? {} : { limit }),
    }) };
  }));
  router.post('/graph/traverse', route(async (req, owner) => ({
    graph: await extensions.traverse(owner, object(req.body, 'graph traversal input',
      new Set(['entity_id', 'depth', 'limit', 'direction', 'predicate']))),
  })));
  router.post('/semantic/search', route(async (req, owner) => ({
    results: await extensions.search(owner, object(req.body, 'semantic search input',
      new Set(['query', 'limit']))),
    retrieval: 'pgvector',
  })));
  return router;
}

module.exports = { createKeeperNativeRouter, nativeIdentity, resolveActiveNativeOwner };
