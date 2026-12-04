'use strict';

const express = require('express');
const { randomUUID } = require('node:crypto');

function createEnvoyQueueEvidence({ repository, store, enabled = () => true, now = Date.now }) {
  const readBinding = () => repository.get('boards', 'envoyQueueReader');
  const valid = binding => binding?.version === 1 && binding.enabled === true
    && typeof binding.owner === 'string' && binding.owner.trim()
    && typeof binding.revision === 'string' && binding.revision;
  const status = (binding, owner) => ({
    configured: Boolean(binding), enabled: Boolean(valid(binding)),
    boundToMe: Boolean(owner && binding?.owner === owner),
  });
  const admin = express.Router();
  admin.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    next();
  });
  admin.get('/', async (req, res, next) => {
    try { res.json(status(await readBinding(), req.session.username)); } catch (error) { next(error); }
  });
  admin.put('/', async (req, res, next) => {
    if (!req.body || Array.isArray(req.body) || Object.keys(req.body).length !== 1
        || typeof req.body.enabled !== 'boolean'
        || typeof req.session?.username !== 'string' || !req.session.username.trim()) {
      return res.status(400).json({ error: 'Use enabled:true or enabled:false with an authenticated account; owner overrides are not accepted.' });
    }
    try {
      const current = await readBinding();
      if (!req.body.enabled && current?.owner !== req.session.username) {
        return res.status(409).json({ error: 'Only the bound account can disable its private draft reader.' });
      }
      const binding = await repository.set('boards', 'envoyQueueReader', {
        version: 1, enabled: req.body.enabled, owner: req.session.username, revision: randomUUID(),
      }, req.session.username);
      res.json(status(binding, req.session.username));
    } catch (error) { next(error); }
  });
  async function read() {
    const binding = await readBinding();
    if (!enabled() || !valid(binding)) {
      throw new Error('Enable the private draft reader for your signed-in account in Admin > Boards.');
    }
    const rows = await store.listPrivateDraftEvidence(binding.owner, { details: true });
    const current = await readBinding();
    if (!enabled() || !valid(current) || current.revision !== binding.revision || current.owner !== binding.owner) {
      throw new Error('Private draft reader authorization changed during the read.');
    }
    const checkedAt = new Date(now()).toISOString();
    const drafts = rows.slice(0, 100);
    const truncated = rows.length > 100;
    return {
      checkedAt,
      scope: 'Bound account only: current unscheduled LinkedIn drafts saved by completed private OpenClaw ENVOY actions. Excludes Scout/work, other draft sources and unsaved preparation actions. No post bodies or account identities.',
      drafts, coverage: { limit: 100, returned: drafts.length, truncated, completeQueue: false },
      sections: [{ id: 'private-envoy-drafts', label: 'Saved private ENVOY drafts',
        source: 'Athena LinkedIn scheduler; owner-bound saved-draft readback',
        state: 'available', observed_at: checkedAt,
        detail: `${drafts.length}${truncated ? '+' : ''} saved draft records in this bounded source scope; not the entire scheduler or unsaved preparation queue.` }],
      kpis: [{ id: 'saved-private-drafts', label: 'Saved private ENVOY drafts',
        value: `${drafts.length}${truncated ? '+' : ''}`, measured_at: checkedAt, status: 'neutral' }],
    };
  }
  return { admin, read };
}

module.exports = { createEnvoyQueueEvidence };
