'use strict';

const { evaluateSession, SESSION_OK, SESSION_CREDENTIAL_CHANGE_REQUIRED } = require('./sessionGuard');

// The single owner definition for owner-tap receipts and reviews: any active local
// administrator account with a current, persisted browser session.
const PRINCIPAL = /^admin:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
  && !/[\u0000-\u001f\u007f]/.test(value);

// ownerReason is for audit and Admin diagnostics only; never send it to the client.
function ownerRefusal(reason) {
  return Object.assign(new Error('owner-account-required'), { code: 'owner-account-required', ownerReason: reason });
}

function sessionReason(session) {
  const verdict = evaluateSession({ session });
  if (verdict === SESSION_OK) return null;
  return verdict === SESSION_CREDENTIAL_CHANGE_REQUIRED ? 'must-change-credentials' : 'session-stale';
}

async function verifyOwnerAccount(client, { session, sessionId }) {
  const liveReason = sessionReason(session);
  if (liveReason) throw ownerRefusal(liveReason);
  if (!PRINCIPAL.test(session.userId || '') || !text(session.username)
      || !Number.isInteger(session.credentialVersion)) throw ownerRefusal();
  if (!text(sessionId)) throw ownerRefusal('session-row-missing');
  const { rows } = await client.query(`SELECT sess FROM user_sessions
    WHERE sid=$1 AND expire > clock_timestamp() FOR SHARE`, [sessionId]);
  const stored = rows[0]?.sess;
  if (!stored) throw ownerRefusal('session-row-missing');
  const storedReason = sessionReason(stored);
  if (storedReason) throw ownerRefusal(storedReason);
  if (stored.userId !== session.userId || stored.username !== session.username) throw ownerRefusal('session-stale');
  if (stored.credentialVersion !== session.credentialVersion) throw ownerRefusal('credential-version');
  const id = session.userId.slice(6);
  const user = (await client.query(`SELECT role, credential_version, must_change_credentials
    FROM admin_users WHERE id=$1 AND username=$2 FOR SHARE`, [id, session.username])).rows[0];
  if (!user || user.role !== 'admin') throw ownerRefusal();
  if (user.credential_version !== session.credentialVersion) throw ownerRefusal('credential-version');
  if (user.must_change_credentials) throw ownerRefusal('must-change-credentials');
  return { id, username: session.username, credentialVersion: session.credentialVersion };
}

module.exports = { verifyOwnerAccount, ownerRefusal };
