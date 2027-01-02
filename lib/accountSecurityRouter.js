'use strict';

const express = require('express');
const { createAuthenticatedAccountGuard } = require('./platformUpdates');

async function establishAccountSession(req, user, strong = false) {
  const csrf = req.session.csrfToken;
  await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
  Object.assign(req.session, { authenticated: true, username: user.username, userId: `admin:${user.id}`,
    mustChangeCredentials: user.must_change_credentials, credentialVersion: user.credential_version,
    csrfToken: csrf, createdAt: Date.now(), ...(strong ? { strongAuthAt: Date.now() } : {}) });
  await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
}

function createAccountSecurityRouter({ security, users, getPool, requireAuth, verifyCsrf, limiter, audit, logger }) {
  const router = express.Router();
  router.use(requireAuth);
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const route = (action, handler) => async (req, res) => {
    try {
      const result = await handler(req);
      await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
      if (action) audit(req.session.username, action, null, req.ip);
      res.json(result);
    } catch (error) {
      logger.security('warn', 'Account security request rejected', { action, status: error.status || 500 }, req.ip);
      if (!error.status) logger.error('app', 'Account security request failed', { message: error.message }, req.ip);
      res.status(error.status || 500).json({ error: error.status ? error.message : 'Account security request failed' });
    }
  };
  router.get('/', route(null, async req => {
    const user = await users.getByUsername(req.session.username);
    if (!user || `admin:${user.id}` !== req.session.userId || req.session.microsoftIdentity) {
      return { localAccount: false, message: 'Manage MFA and passkeys with your Microsoft account provider. Sign in locally to manage local credentials. System access tokens are managed separately below.' };
    }
    return { localAccount: true, ...await security.overview(user.id) };
  }));
  const operations = [
    ['post', '/totp/setup', 'security.totp.setup', req => security.beginTotp(req)],
    ['post', '/totp/enable', 'security.totp.enabled', req => security.enableTotp(req)],
    ['delete', '/totp', 'security.totp.disabled', req => security.disableTotp(req)],
    ['post', '/recovery', 'security.recovery.rotated', req => security.rotateRecovery(req)],
    ['post', '/passkeys/options', null, req => security.registrationOptions(req)],
    ['post', '/passkeys', 'security.passkey.added', req => security.register(req)],
    ['delete', '/passkeys/:id', 'security.passkey.removed', req => security.removePasskey(req)],
    ['delete', '/personal-tokens/:id', 'security.token.revoked', async req => {
      if (!String(req.session.userId || '').startsWith('admin:') || req.session.microsoftIdentity) {
        const error = new Error('Sign in with a local account'); error.status = 403; throw error;
      }
      const removed = await security.store.revokeToken(req.session.userId.slice(6), req.params.id);
      if (!removed) { const error = new Error('Active personal token not found'); error.status = 404; throw error; }
      return { success: true };
    }],
  ];
  for (const [method, path, action, handler] of operations) router[method](path, limiter, verifyCsrf, route(action, handler));
  const accountAccess = createAuthenticatedAccountGuard({ getPool });
  router.get('/tokens', accountAccess, route(null, async req => ({
    localAccount: !req.session.microsoftIdentity, tokens: await security.store.systemTokens(),
  })));
  router.post('/tokens', accountAccess, limiter, verifyCsrf, route('security.system-token.created', req => security.createSystemToken(req)));
  router.delete('/tokens/:id', accountAccess, limiter, verifyCsrf, route('security.system-token.revoked', req => security.revokeSystemToken(req)));
  return router;
}

function createPasskeyLoginRouter({ security, verifyCsrf, limiter, audit, logger }) {
  const router = express.Router();
  router.use(limiter, verifyCsrf);
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.post('/options', async (req, res, next) => {
    try { res.json(await security.authenticationOptions(req)); } catch (error) { next(error); }
  });
  router.post('/verify', async (req, res, next) => {
    try {
      const user = await security.authenticate(req);
      await establishAccountSession(req, user, true);
      audit(user.username, 'login_passkey_success', null, req.ip);
      res.json({ success: true });
    } catch (error) { next(error); }
  });
  router.use((error, req, res, _next) => {
    logger.security('warn', 'Passkey sign-in rejected', { status: error.status || 500 }, req.ip);
    if (!error.status) logger.error('app', 'Passkey sign-in failed', { message: error.message }, req.ip);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Passkey sign-in failed' });
  });
  return router;
}

module.exports = { createAccountSecurityRouter, createPasskeyLoginRouter, establishAccountSession };
