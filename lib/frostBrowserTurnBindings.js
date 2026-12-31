'use strict';

const { evaluateSession, SESSION_OK } = require('./sessionGuard');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
  && !/[\u0000-\u001f\u007f]/.test(value);
const unavailable = () => Object.assign(new Error('approval-ingress-unverified'), {
  code: 'approval-ingress-unverified', status: 503,
});

// Keep only the identity fields verifyOwnerAccount needs, never the session's CSRF token or cookie.
function ownerSession(session) {
  const result = {};
  for (const key of ['authenticated', 'createdAt', 'mustChangeCredentials', 'gridFindingScope',
    'userId', 'username', 'linkedAdminId', 'credentialVersion', 'microsoftOwnerGeneration']) {
    if (session[key] !== undefined) result[key] = session[key];
  }
  if (session.microsoftIdentity) {
    result.microsoftIdentity = {
      issuer: session.microsoftIdentity.issuer,
      subject: session.microsoftIdentity.subject,
    };
  }
  return result;
}

function createFrostBrowserTurnBindings({ now = Date.now, maxAgeMs = 30 * 60 * 1000, capacity = 10000 } = {}) {
  const runs = new Map();
  function prune() {
    const time = now();
    for (const [runId, entry] of runs) if (entry.expiresAt <= time) runs.delete(runId);
  }
  function bind({ request, runId, agentId, sessionKey, nativeSessionId }) {
    const sessionId = request?.sessionID;
    const session = request?.session;
    if (!text(sessionId) || !session || evaluateSession({ session }) !== SESSION_OK
        || !Number.isSafeInteger(session.createdAt) || session.createdAt <= 0
        || !text(session.userId) || !text(session.username) || !UUID.test(runId || '')
        || !/^[a-z0-9_-]{1,80}$/i.test(agentId || '')
        || !text(sessionKey) || !sessionKey.startsWith(`agent:${agentId}:`)
        || nativeSessionId !== undefined && !text(nativeSessionId)) {
      return { ok: false, code: 'approval-ingress-unverified' };
    }
    prune();
    const previous = runs.get(runId);
    if (previous) {
      previous.ambiguous = true;
      return { ok: false, code: 'approval-ingress-ambiguous' };
    }
    if (runs.size >= capacity) return { ok: false, code: 'approval-ingress-capacity' };
    const entry = { sessionId, session: ownerSession(session), agentId, sessionKey,
      expectedNativeSessionId: nativeSessionId, nativeSessionId: null, lifecycleRevision: null,
      expiresAt: now() + maxAgeMs, ambiguous: false };
    runs.set(runId, entry);
    return { ok: true, release() { if (runs.get(runId) === entry && !entry.ambiguous) runs.delete(runId); } };
  }
  function confirm({ runId, agentId, sessionKey, sessionId, lifecycleRevision }) {
    if (!UUID.test(runId || '')) return false;
    prune();
    const entry = runs.get(runId);
    if (!entry || entry.ambiguous) return false;
    if (!text(agentId) || !text(sessionKey) || !text(sessionId) || !text(lifecycleRevision)
        || entry.agentId !== agentId || entry.sessionKey !== sessionKey
        || entry.expectedNativeSessionId !== undefined && entry.expectedNativeSessionId !== sessionId) {
      entry.ambiguous = true;
      return false;
    }
    if (entry.nativeSessionId && (entry.nativeSessionId !== sessionId || entry.lifecycleRevision !== lifecycleRevision)) {
      entry.ambiguous = true;
      return false;
    }
    entry.nativeSessionId = sessionId;
    entry.lifecycleRevision = lifecycleRevision;
    return true;
  }
  function end({ runId, agentId, sessionKey }) {
    const entry = runs.get(runId);
    if (entry && !entry.ambiguous && entry.agentId === agentId && entry.sessionKey === sessionKey) runs.delete(runId);
  }
  // The caller must separately verify the current Gateway run and tool-call authority.
  async function resolve({ origin, client, verifyOwnerAccount }) {
    const root = origin?.root;
    if (!root || !UUID.test(root.runId || '') || !text(root.agentId) || !text(root.sessionKey)
        || !text(root.sessionId) || !text(root.lifecycleRevision) || !text(origin.toolCallId)
        || typeof verifyOwnerAccount !== 'function' || typeof client?.query !== 'function') {
      throw unavailable();
    }
    prune();
    const entry = runs.get(root.runId);
    if (!entry || entry.ambiguous || root.agentId !== entry.agentId || root.sessionKey !== entry.sessionKey
        || entry.nativeSessionId !== root.sessionId || entry.lifecycleRevision !== root.lifecycleRevision) throw unavailable();
    const stored = await client.query(`SELECT sess FROM user_sessions
      WHERE sid=$1 AND expire > clock_timestamp() FOR SHARE`, [entry.sessionId]);
    if (!stored.rows[0]?.sess || JSON.stringify(ownerSession(stored.rows[0].sess)) !== JSON.stringify(entry.session)) {
      throw unavailable();
    }
    const principal = await verifyOwnerAccount(client, { session: structuredClone(entry.session), sessionId: entry.sessionId });
    if (!principal || !text(principal.id) || principal.username !== entry.session.username
        || !Number.isInteger(principal.credentialVersion)
        || runs.get(root.runId) !== entry || entry.ambiguous || entry.expiresAt <= now()) throw unavailable();
    return { principal, sessionId: entry.sessionId, session: structuredClone(entry.session) };
  }
  return { bind, confirm, end, resolve };
}

module.exports = { createFrostBrowserTurnBindings };
