'use strict';

const express = require('express');
const { KeeperError } = require('./keeperKnowledge');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { createKeeperExtensions } = require('./keeperExtensions');
const { createKeeperGraphExplorer } = require('./keeperGraphExplorer');
const { PRIVATE_KEEPER_OWNER } = require('./keeperScope');
const { ontologyRepresentation } = require('./keeperOntology');
const { createKeeperMemoryReview } = require('./keeperMemoryReview');
const { createKeeperTurnProposals } = require('./keeperTurnProposals');

function createKeeperRouter({ pool, requireAuth, verifyCsrfUnsafe, embeddingConfig, extensions: configuredExtensions, onDiagnostic, turnProposals }) {
  if (typeof requireAuth !== 'function' || typeof verifyCsrfUnsafe !== 'function') {
    throw new Error('Keeper requires application authentication and CSRF middleware');
  }
  const repository = createKeeperRepository(pool, { onDiagnostic });
  const memoryReview = createKeeperMemoryReview({ pool });
  const proposals = turnProposals || createKeeperTurnProposals({ pool });
  const extensions = configuredExtensions || createKeeperExtensions(pool, { embeddingConfig, onDiagnostic });
  if (typeof extensions.requireGraph !== 'function' || typeof extensions.traverse !== 'function') {
    throw new Error('Keeper requires graph-capable extensions');
  }
  const graphExplorer = createKeeperGraphExplorer(pool, { requireGraph: extensions.requireGraph, onDiagnostic });
  const router = express.Router();
  router.use(requireAuth, verifyCsrfUnsafe, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie');
    if (!req.session?.authenticated || typeof req.session.username !== 'string' || !req.session.username.trim()) {
      return res.status(401).json({ error: 'Authenticated account identity required' });
    }
    res.locals.keeperOwner = PRIVATE_KEEPER_OWNER;
    next();
  });

  function route(action) {
    return async (req, res) => {
      try {
        return await action(req, res, res.locals.keeperOwner);
      } catch (error) {
        if (error instanceof KeeperError) return res.status(error.status).json({ error: error.message });
        console.error('[Keeper] Storage request failed:', error.message);
        return res.status(503).json({ error: 'Keeper storage unavailable; operation not confirmed. Retry writes with the same idempotency_key.' });
      }
    };
  }
  function body(req) {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new KeeperError('JSON object required');
    if (['owner', 'owner_id', 'plane', 'trust_domain'].some(key => Object.hasOwn(req.body, key))) {
      throw new KeeperError('Owner and authority are determined by the authenticated service, not request input');
    }
    return req.body;
  }

  router.get('/status', route(async (req, res) => {
    const status = await repository.status();
    res.status(status.ready ? 200 : 503).json({ ...status, staged: true, capabilities_path: '/capabilities' });
  }));
  router.get('/capabilities', route(async (req, res) => {
    res.json(await extensions.capabilities());
  }));
  router.get('/memory-review', route(async (req, res, owner) => {
    res.json({ candidates: await memoryReview.listPending(owner) });
  }));
  router.post('/memory-review/:id/decision', route(async (req, res, owner) => {
    const input = body(req);
    if (Object.keys(input).some(key => key !== 'decision')) throw new KeeperError('Unknown memory review input');
    res.json({ candidate: await memoryReview.review(owner, req.params.id, input.decision, req.session.username) });
  }));
  const reviewActor = req => ({ userId: req.session.userId, username: req.session.username,
    credentialVersion: req.session.credentialVersion || 0 });
  router.get('/turn-proposals', route(async (req, res, owner) => {
    res.json({ candidates: await proposals.listPending(owner, reviewActor(req)) });
  }));
  router.post('/turn-proposals/:id/decision', route(async (req, res, owner) => {
    const input = body(req);
    if (Object.keys(input).some(key => !['decision', 'claim'].includes(key))) throw new KeeperError('Unknown memory review input');
    const result = await proposals.review(owner, reviewActor(req), req.params.id, input.decision, input.claim);
    if (result.status === 'approved') {
      try {
        await extensions.index(owner, { observation_ids: [result.observation_id] });
        result.indexing = 'indexed';
      } catch (error) {
        console.error('[Keeper] Approved memory indexing failed:', error?.name || 'Error');
        result.indexing = 'unavailable';
      }
    }
    res.json(result);
  }));
  router.post('/graph/traverse', route(async (req, res, owner) => {
    res.json(await extensions.traverse(owner, body(req)));
  }));
  router.get('/graph-explorer/overview', route(async (req, res, owner) => {
    res.json(await graphExplorer.overview(owner));
  }));
  router.post('/graph-explorer/universe', route(async (req, res, owner) => {
    res.json(await graphExplorer.universe(owner, body(req)));
  }));
  router.post('/graph-explorer/landscape', route(async (req, res, owner) => {
    res.json(await graphExplorer.landscape(owner, body(req)));
  }));
  router.post('/graph-explorer/search', route(async (req, res, owner) => {
    res.json(await graphExplorer.search(owner, body(req)));
  }));
  router.post('/graph-explorer/neighborhood', route(async (req, res, owner) => {
    res.json(await graphExplorer.neighborhood(owner, body(req)));
  }));
  router.post('/graph-explorer/paths', route(async (req, res, owner) => {
    res.json(await graphExplorer.paths(owner, body(req)));
  }));
  router.post('/graph-explorer/timeline', route(async (req, res, owner) => {
    res.json(await graphExplorer.timeline(owner, body(req)));
  }));
  router.post('/graph-explorer/provenance', route(async (req, res, owner) => {
    res.json(await graphExplorer.provenance(owner, body(req)));
  }));
  router.get('/graph-explorer/health', route(async (req, res, owner) => {
    res.json(await graphExplorer.health(owner));
  }));
  router.post('/semantic/index', route(async (req, res, owner) => {
    res.json(await extensions.index(owner, body(req)));
  }));
  router.post('/semantic/search', route(async (req, res, owner) => {
    res.json(await extensions.search(owner, body(req)));
  }));
  router.get('/entities', route(async (req, res, owner) => {
    res.json({ entities: await repository.listEntities(owner, req.query) });
  }));
  router.get('/ontology', route(async (req, res) => {
    res.json(await ontologyRepresentation(await repository.ontology(), req.query.format));
  }));
  router.post('/entities/resolve', route(async (req, res, owner) => {
    res.json({ entity: await repository.resolveEntity(owner, body(req)) });
  }));
  router.get('/observations', route(async (req, res, owner) => {
    res.json({ observations: await repository.listObservations(owner, req.query), retrieval: 'keyword' });
  }));
  router.post('/observations', route(async (req, res, owner) => {
    res.json({ observation: await repository.writeObservation(owner, body(req)) });
  }));
  router.get('/observations/:id/history', route(async (req, res, owner) => {
    const revisions = await repository.history(owner, req.params.id);
    res.status(revisions.length ? 200 : 404).json(revisions.length ? { revisions } : { error: 'Observation not found' });
  }));
  router.get('/state', route(async (req, res, owner) => {
    res.json({ state: await repository.listState(owner, req.query) });
  }));
  router.put('/state', route(async (req, res, owner) => {
    res.json({ state: await repository.writeState(owner, body(req)) });
  }));
  return router;
}

module.exports = { createKeeperRouter };
