'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { gridServiceSessionAllowed } = require('./sessionGuard');

const PROOF = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const regenerate = session => new Promise((resolve, reject) =>
  session.regenerate(error => error ? reject(error) : resolve()));
const save = session => new Promise((resolve, reject) =>
  session.save(error => error ? reject(error) : resolve()));

function createGridServiceSessions({ verifyProof, users, readOwner, logger }) {
  async function proofFor(proof) {
    if (!PROOF.test(proof || '')) return null;
    let binding;
    try {
      binding = await verifyProof(proof);
    } catch (error) {
      if (error.code !== 'UNAVAILABLE') throw error;
      return null;
    }
    if (binding?.agentId !== 'grid' || !UUID.test(binding.runId || '')
        || typeof binding.sessionKey !== 'string' || !binding.sessionKey.startsWith('agent:grid:')
        || !PROOF.test(binding.bodyHash || '') || !Number.isSafeInteger(binding.expiresAt)
        || binding.expiresAt <= Date.now() || binding.expiresAt > Date.now() + 60000) return null;
    return binding;
  }
  function scopeGuard(req, res, next) {
    if (!req.session?.gridFindingScope || gridServiceSessionAllowed(req)) return next();
    return res.status(403).json({ error: 'GRID service session is restricted or expired' });
  }
  async function bootstrap(req, res) {
    res.set('Cache-Control', 'no-store, private');
    try {
      if (req.frostActionRuntime !== 'openclaw' || req.session?.authenticated) {
        return res.status(403).json({ error: 'A new OpenClaw service session is required' });
      }
      if (!req.body || Object.keys(req.body).join(',') !== 'proof' || !PROOF.test(req.body.proof || '')) {
        return res.status(400).json({ error: 'An exact native finding proof is required' });
      }
      const owner = readOwner();
      const user = typeof owner === 'string' && owner.trim() ? await users.getByUsername(owner) : null;
      if (!user || user.must_change_credentials) {
        return res.status(503).json({ error: 'GRID service owner is not configured' });
      }
      const binding = await proofFor(req.body.proof);
      if (!binding) return res.status(403).json({ error: 'Current native ECHO authority is required' });
      await regenerate(req.session);
      Object.assign(req.session, {
        authenticated: true, username: user.username, userId: `admin:${user.id}`,
        credentialVersion: user.credential_version, createdAt: Date.now(),
        csrfToken: randomBytes(32).toString('hex'),
        gridFindingScope: { ...binding, proof: req.body.proof, owner: user.username },
      });
      req.session.cookie.maxAge = Math.max(1, binding.expiresAt - Date.now());
      await save(req.session);
      return res.json({ csrfToken: req.session.csrfToken, runId: binding.runId });
    } catch (error) {
      logger.error('app', 'ECHO service session rejected', { code: 'ECHO_SESSION_UNAVAILABLE' }, req.ip);
      return res.status(503).json({ error: 'ECHO service session verification is unavailable' });
    }
  }
  async function authorize(req, res, next) {
    const scope = req.session?.gridFindingScope;
    if (!scope) return next();
    try {
      if (!gridServiceSessionAllowed(req) || req.frostActionRuntime !== 'openclaw'
          || req.session.username !== scope.owner || readOwner() !== scope.owner
          || req.body?.idempotencyKey !== scope.runId
          || createHash('sha256').update(JSON.stringify(req.body)).digest('hex') !== scope.bodyHash) {
        return res.status(403).json({ error: 'GRID service session does not authorize this finding' });
      }
      const current = await proofFor(scope.proof);
      if (!current || current.runId !== scope.runId || current.sessionKey !== scope.sessionKey
          || current.bodyHash !== scope.bodyHash || current.expiresAt !== scope.expiresAt) {
        return res.status(403).json({ error: 'Native ECHO finding authority was revoked' });
      }
      return next();
    } catch (error) {
      logger.error('app', 'ECHO finding authority rejected', { code: 'ECHO_AUTHORITY_UNAVAILABLE' }, req.ip);
      return res.status(503).json({ error: 'ECHO finding authority verification is unavailable' });
    }
  }
  return { scopeGuard, bootstrap, authorize };
}

module.exports = { createGridServiceSessions };
