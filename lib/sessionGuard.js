'use strict';

/**
 * Session validity — the single definition of "is this session still usable".
 *
 * --- SECURITY: This module exists because there used to be two answers to that
 * question. server.js's requireAuth enforced an absolute 24h session cap, while
 * the /social sub-router had its own inline gate that checked only
 * `req.session.authenticated`. Sessions are `rolling: true` with an 8h idle
 * maxAge, so a session driven purely by /social/* traffic refreshed its idle
 * window forever and never reached the cap: the same cookie had two different
 * lifetimes depending on which route tree it was presented to. Both trees now
 * call evaluateSession, so there is exactly one rule. ---
 */

// --- SECURITY: Absolute session timeout regardless of activity. Defined once;
// every guard below derives from it. ---
const MAX_SESSION_AGE_MS = 24 * 60 * 60 * 1000;

const SESSION_OK = 'ok';
const SESSION_UNAUTHENTICATED = 'unauthenticated';
const SESSION_EXPIRED = 'expired';
const SESSION_CREDENTIAL_CHANGE_REQUIRED = 'credential_change_required';

function gridServiceSessionAllowed(req) {
  const scope = req.session?.gridFindingScope;
  return scope?.agentId === 'grid' && Number.isSafeInteger(scope.expiresAt)
    && scope.expiresAt > Date.now() && req.method === 'POST'
    && !req.headers?.upgrade
    && (req.originalUrl || req.url || req.path || '').split('?')[0] === '/api/frost/grid/findings';
}

/**
 * Classify a request's session. Destroys the session as a side effect when the
 * absolute age cap is exceeded, matching the original requireAuth behaviour —
 * an expired session must not survive to be retried against another route.
 *
 * @returns {'ok'|'unauthenticated'|'expired'}
 */
function evaluateSession(req) {
  if (!req || !req.session || !req.session.authenticated) {
    return SESSION_UNAUTHENTICATED;
  }
  if (req.session.gridFindingScope && !gridServiceSessionAllowed(req)) {
    return SESSION_UNAUTHENTICATED;
  }
  if (req.session.createdAt && Date.now() - req.session.createdAt > MAX_SESSION_AGE_MS) {
    if (typeof req.session.destroy === 'function') {
      req.session.destroy(() => {});
    }
    return SESSION_EXPIRED;
  }
  if (req.session.mustChangeCredentials) return SESSION_CREDENTIAL_CHANGE_REQUIRED;
  return SESSION_OK;
}

function requestHasCookie(req, name) {
  const cookieHeader = req && req.headers && req.headers.cookie;
  if (typeof cookieHeader !== 'string' || typeof name !== 'string') return false;
  return cookieHeader.split(';').some((part) => {
    const separator = part.indexOf('=');
    return separator >= 0 && part.slice(0, separator).trim() === name;
  });
}

function isChatMessageSavePost(req) {
  return Boolean(req && req.method === 'POST'
    && typeof req.path === 'string'
    && /^\/conversations\/[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/messages$/i.test(req.path));
}

/**
 * Build an Express middleware around evaluateSession. The two route trees
 * differ only in how they *report* a rejection, never in what counts as valid,
 * so the response shape is the only thing a caller supplies.
 */
function createSessionGuard(reject, onReject) {
  return function sessionGuard(req, res, next) {
    const verdict = evaluateSession(req);
    if (verdict === SESSION_OK) return next();
    if (typeof onReject === 'function') onReject(req, verdict);
    return reject(req, res, verdict);
  };
}

/**
 * API-style rejection: 401 JSON. This is byte-for-byte what requireAuth
 * returned before the refactor — 'Unauthorized' when unauthenticated,
 * 'Session expired' when the absolute cap is hit.
 */
function rejectJson(req, res, verdict) {
  if (verdict === SESSION_CREDENTIAL_CHANGE_REQUIRED) {
    return res.status(403).json({ error: 'Initial credentials must be changed', code: 'CREDENTIAL_CHANGE_REQUIRED' });
  }
  return res
    .status(401)
    .json({ error: verdict === SESSION_EXPIRED ? 'Session expired' : 'Unauthorized' });
}

/**
 * Browser-page rejection: redirect to the login prompt.
 *
 * --- The /social tree serves six plain HTML page routes (/, /dashboard,
 * /composer, /calendar, /accounts, /admin) that a browser navigates to
 * directly. Answering those with raw 401 JSON would show the user
 * {"error":"Unauthorized"} instead of the login page, so anything that is not
 * an /api/ path redirects instead. The validity rule is identical either way;
 * only the response differs. ---
 */
function rejectRedirect(req, res, verdict) {
  if (req.path && req.path.startsWith('/api/')) {
    return rejectJson(req, res, verdict);
  }
  return res.redirect(verdict === SESSION_CREDENTIAL_CHANGE_REQUIRED ? '/admin/' : '/?login=required');
}

module.exports = {
  MAX_SESSION_AGE_MS,
  SESSION_OK,
  SESSION_UNAUTHENTICATED,
  SESSION_EXPIRED,
  SESSION_CREDENTIAL_CHANGE_REQUIRED,
  evaluateSession,
  requestHasCookie,
  isChatMessageSavePost,
  gridServiceSessionAllowed,
  createSessionGuard,
  rejectJson,
  rejectRedirect,
  // Ready-made guards: JSON for the API trees, redirect-aware for /social.
  requireAuth: createSessionGuard(rejectJson),
  requireAuthOrRedirect: createSessionGuard(rejectRedirect),
};
