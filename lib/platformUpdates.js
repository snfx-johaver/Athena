'use strict';

const express = require('express');
const { product, ReleaseError, compareVersions, trustFromEnv, fetchRelease } = require('./platformRelease');
const path = require('node:path');
const { executorStatus, enqueue, readJson } = require('./updateSpool');
const { evaluateSession, SESSION_OK } = require('./sessionGuard');

function updateMaintenance(env = process.env) {
  return (req, res, next) => {
    if (!env.ATHENA_UPDATE_STATUS_DIR || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    try {
      const operation = readJson(path.join(env.ATHENA_UPDATE_STATUS_DIR, 'operation.json'));
      if (operation && ['running', 'recovery_required', 'rollback_failed'].includes(operation.state)) {
        return res.status(503).json({ error: 'Platform maintenance in progress; instance writes are paused' });
      }
      next();
    } catch (e) {
      console.warn('[Updates] Maintenance status unreadable', e.code || e.name);
      res.status(503).json({ error: 'Platform maintenance state unavailable; instance writes are paused' });
    }
  };
}

function createUpdateService({ env = process.env, loadRelease = fetchRelease, now = Date.now, getGithubToken,
  schedule = setInterval, cancel = clearInterval } = {}) {
  let latest = null, checkedAt = null, checkError = null, inFlight = null, lastAttempt = -Infinity;
  function status() {
    return {
      product, installedVersion: product.version, latestVersion: latest?.version || null,
      updateAvailable: !!latest && !checkError && compareVersions(latest.version, product.version) > 0,
      release: latest, checkedAt, checkError, executor: executorStatus(env, now()),
    };
  }
  async function check() {
    if (inFlight) return inFlight;
    if (now() - lastAttempt < 30000) return status();
    lastAttempt = now();
    inFlight = (async () => {
      try {
        const trust = trustFromEnv(env);
        if (getGithubToken) trust.githubToken = await getGithubToken();
        latest = await loadRelease(trust);
        checkError = null;
      } catch (e) {
        latest = null;
        // Fetch errors can contain credential-bearing proxy URLs; only expose a fixed diagnostic.
        checkError = `Release check failed: ${e instanceof ReleaseError ? e.message
          : ['ENOENT', 'EACCES'].includes(e.code) ? 'public key file is missing or unreadable'
            : 'source connection failed; inspect the configured URL, TLS and connectivity'}`;
        console.warn('[Updates] Release check failed', e.code || e.name);
      }
      checkedAt = new Date(now()).toISOString();
      return status();
    })();
    try { return await inFlight; } finally { inFlight = null; }
  }
  function preflight(version) {
    const s = status();
    const errors = [];
    if (!s.updateAvailable || version !== latest?.version) errors.push('No verified newer release selected');
    if (!checkedAt || now() - Date.parse(checkedAt) > 15 * 60000) errors.push('Release check is stale');
    if (latest && compareVersions(product.version, latest.minimumVersion) < 0) errors.push('Installed version is below the supported upgrade floor');
    if (!s.executor.available) errors.push(s.executor.reason);
    if (s.executor.operation && ['running', 'recovery_required', 'rollback_failed'].includes(s.executor.operation.state)) {
      errors.push('Host operation requires completion or recovery');
    }
    return { ...s, preflight: { ready: errors.length === 0, errors } };
  }
  function apply(version) {
    const s = preflight(version);
    if (!s.preflight.ready) throw new Error(s.preflight.errors.join('; '));
    return { state: 'queued', request: enqueue(env, latest) };
  }
  let timer = null;
  function start() {
    if (timer !== null || !env.ATHENA_RELEASE_URL) return;
    const poll = () => check().catch(error => console.warn('[Updates] Background check failed', error.code || error.name));
    timer = schedule(poll, 3600000);
    timer.unref?.();
    poll();
  }
  function stop() {
    if (timer !== null) cancel(timer);
    timer = null;
  }
  return { status, check, preflight, apply, start, stop };
}

async function isAdministrator(req, { users, microsoftConfig = () => ({}) }) {
  if (req.session.microsoftIdentity) {
    const config = microsoftConfig();
    const email = String(req.session.username || '').trim().toLowerCase();
    return !!config.clientId && !!email && (email === config.allowedEmail
      || await users.isAdminAllowedEmail(email));
  }
  return (await users.getByUsername(req.session.username))?.role === 'admin';
}
async function isActiveAuthenticatedAccount(req, { users, microsoftConfig = () => ({}) }) {
  if (evaluateSession(req) !== SESSION_OK) return false;
  if (!req.session?.authenticated) return false;

  const username = String(req.session.username || '').trim();
  if (!username) return false;

  if (req.session.microsoftIdentity) {
    const config = microsoftConfig();
    const email = username.toLowerCase();
    if (!config.clientId || !email) return false;
    if (email === config.allowedEmail) return true;

    if (typeof users.getLinkedAdmin === 'function') {
      const linked = await users.getLinkedAdmin(email);
      if (!linked) return false;
      if (req.session.linkedAdminId && req.session.linkedAdminId !== linked.id) return false;
      if (Number.isInteger(req.session.credentialVersion)
        && req.session.credentialVersion !== linked.credential_version) return false;
      if (linked.must_change_credentials) return false;
      return true;
    }
    return typeof users.isAdminAllowedEmail === 'function'
      ? await users.isAdminAllowedEmail(email) : false;
  }

  if (username.includes('@')) return false;
  const user = await users.getByUsername(username);
  if (!user) return false;
  if (typeof req.session.userId === 'string'
    && req.session.userId !== `admin:${user.id}`) return false;
  if (Number.isInteger(req.session.credentialVersion)
    && req.session.credentialVersion !== user.credential_version) return false;
  return !user.must_change_credentials;
}
function createAuthenticatedAccountGuard(options) {
  return async (req, res, next) => {
    try {
      // Admin routes are available to every active authenticated account.
      // Current account/credential/Microsoft eligibility is re-read on each request.
      const active = await isActiveAuthenticatedAccount(req, options);
      if (!active) return res.status(403).json({ error: 'Authenticated account access required' });
      res.set('Cache-Control', 'no-store, private');
      next();
    } catch (e) { next(e); }
  };
}
const createAdministratorGuard = createAuthenticatedAccountGuard;
function createUpdatesRouter({ requireAuth, verifyCsrf, users, microsoftConfig = () => ({}),
  service = createUpdateService() }) {
  const router = express.Router();
  router.use(requireAuth);
  router.use(createAuthenticatedAccountGuard({ users, microsoftConfig }));
  router.get('/', (req, res, next) => {
    try { res.json(service.status()); } catch (e) { next(e); }
  });
  router.post('/check', verifyCsrf, async (req, res, next) => {
    try { res.json(await service.check()); } catch (e) { next(e); }
  });
  router.post('/preflight', verifyCsrf, (req, res, next) => {
    try { res.json(service.preflight(req.body?.version)); } catch (e) { next(e); }
  });
  router.post('/apply', verifyCsrf, (req, res) => {
    if (!req.body || Object.keys(req.body).some(k => k !== 'version')) {
      return res.status(400).json({ error: 'Only a verified release version may be requested' });
    }
    try { res.status(202).json(service.apply(req.body.version)); }
    catch { res.status(409).json({ error: 'Update not queued: check preflight and existing host operation' }); }
  });
  router.use((err, req, res, _next) => {
    console.warn('[Updates] Status storage error', err.code || err.name);
    res.status(503).json({ error: 'Update status unavailable; inspect host updater storage' });
  });
  return router;
}

module.exports = {
  createUpdateService,
  createUpdatesRouter,
  updateMaintenance,
  createAuthenticatedAccountGuard,
  createAdministratorGuard,
  isAdministrator,
  isActiveAuthenticatedAccount,
};
