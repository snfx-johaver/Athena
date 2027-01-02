'use strict';

const { createHash } = require('node:crypto');
const { getMicrosoftAuthConfig } = require('./microsoftAuth');
const { evaluateSession, SESSION_OK, SESSION_CREDENTIAL_CHANGE_REQUIRED } = require('./sessionGuard');

// The owner definition for owner-tap receipts and reviews: an active account
// with a current, persisted browser session.
const PRINCIPAL = /^admin:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const MICROSOFT_PRINCIPAL = /^microsoft:[0-9a-f]{64}$/;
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

const microsoftLinked = session => Boolean(session.microsoftIdentity) && MICROSOFT_PRINCIPAL.test(session.userId || '');

async function microsoftOwnerGeneration(client, username, clientId) {
  const { rows } = await client.query(`SELECT s.value, g.generation FROM instance_settings s
    CROSS JOIN microsoft_owner_auth_generation g
    WHERE s.scope='system' AND s.setting_key='settings' AND g.singleton=true`);
  const config = getMicrosoftAuthConfig(rows[0]?.value);
  if (!rows[0] || !clientId || config.clientId !== clientId || config.allowedEmail !== username) {
    throw ownerRefusal('session-stale');
  }
  return rows[0].generation;
}

async function verifyGlobalMicrosoftOwner(client, session, stored, sessionId) {
  const identity = session.microsoftIdentity;
  if (!text(identity?.issuer) || !text(identity?.subject)
      || identity.issuer !== stored.microsoftIdentity?.issuer || identity.subject !== stored.microsoftIdentity?.subject
      || session.createdAt !== stored.createdAt
      || session.credentialVersion !== undefined || stored.credentialVersion !== undefined
      || session.microsoftOwnerGeneration !== stored.microsoftOwnerGeneration
      || session.userId !== 'microsoft:' + createHash('sha256')
        .update(JSON.stringify([identity.issuer, identity.subject])).digest('hex')) {
    throw ownerRefusal('session-stale');
  }
  const setting = (await client.query(`SELECT value FROM instance_settings
    WHERE scope='system' AND setting_key='settings' FOR SHARE`)).rows[0];
  const epoch = (await client.query(`SELECT generation FROM microsoft_owner_auth_generation
    WHERE singleton=true FOR SHARE`)).rows[0];
  const config = getMicrosoftAuthConfig(setting?.value);
  if (!setting || !epoch || !config.clientId || config.allowedEmail !== session.username) {
    throw ownerRefusal('session-stale');
  }
  let owner;
  if (session.microsoftOwnerGeneration === undefined) {
    const hash = createHash('sha256').update(sessionId).digest('hex');
    const legacy = (await client.query(`SELECT i.id, l.generation
      FROM microsoft_owner_legacy_sessions l JOIN microsoft_owner_identities i ON i.id=l.owner_id
      WHERE l.session_hash=$1 AND i.principal=$2 AND l.session_created_at=$3 FOR SHARE OF l,i`,
    [hash, session.userId, session.createdAt])).rows[0];
    if (!legacy || legacy.generation !== epoch.generation) throw ownerRefusal('credential-version');
    owner = legacy;
  } else {
    if (session.microsoftOwnerGeneration !== epoch.generation) throw ownerRefusal('credential-version');
    await client.query(`INSERT INTO microsoft_owner_identities(principal) VALUES($1)
      ON CONFLICT (principal) DO NOTHING`, [session.userId]);
    owner = (await client.query(
      'SELECT id FROM microsoft_owner_identities WHERE principal=$1 FOR SHARE', [session.userId])).rows[0];
  }
  const links = await client.query(`SELECT id FROM admin_users
    WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(allowed_emails) AS entry
      WHERE lower(btrim(entry->>'email'))=$1) LIMIT 1`, [session.username]);
  if (links.rows.length) throw ownerRefusal('session-stale');
  if (!owner) throw ownerRefusal('session-stale');
  return { id: owner.id, username: session.username, credentialVersion: epoch.generation };
}

// The Microsoft sign-in method must still be linked to the account the session acts as, and bound to the
// same Microsoft identity when the link records one. Unlinking revokes sessions made through it.
async function verifyLinkedLogin(client, session, adminId) {
  const identity = session.microsoftIdentity;
  const email = text(session.loginEmail) ? session.loginEmail.trim().toLowerCase() : '';
  if (session.linkedAdminId !== adminId || !email || !text(identity?.issuer) || !text(identity?.subject)) {
    throw ownerRefusal('session-stale');
  }
  const { rows } = await client.query(`SELECT 1 FROM admin_users WHERE id=$1
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(allowed_emails) AS entry
      WHERE lower(btrim(entry->>'email'))=$2
        AND (entry->>'microsoftSubject' IS NULL
          OR (entry->>'microsoftSubject'=$3 AND entry->>'microsoftIssuer'=$4))) FOR SHARE`,
  [adminId, email, identity.subject, identity.issuer]);
  if (!rows.length) throw ownerRefusal('session-stale');
}

async function verifyOwnerAccount(client, { session, sessionId }) {
  const liveReason = sessionReason(session);
  if (liveReason) throw ownerRefusal(liveReason);
  const linked = microsoftLinked(session);
  if (!text(session.username)) throw ownerRefusal('session-stale');
  if (!text(sessionId)) throw ownerRefusal('session-row-missing');
  const { rows } = await client.query(`SELECT sess FROM user_sessions
    WHERE sid=$1 AND expire > clock_timestamp() FOR SHARE`, [sessionId]);
  const stored = rows[0]?.sess;
  if (!stored) throw ownerRefusal('session-row-missing');
  const storedReason = sessionReason(stored);
  if (storedReason) throw ownerRefusal(storedReason);
  if (stored.userId !== session.userId || stored.username !== session.username
      || stored.linkedAdminId !== session.linkedAdminId) throw ownerRefusal('session-stale');
  if (linked && !session.linkedAdminId) return verifyGlobalMicrosoftOwner(client, session, stored, sessionId);
  // A Microsoft sign-in linked to an account carries that account's principal (admin:<id>); a session still
  // holding the Microsoft principal next to a link predates that and must sign in again.
  if (linked) throw ownerRefusal('session-stale');
  const id = PRINCIPAL.exec(session.userId || '')?.[1];
  if (!id) throw ownerRefusal('session-stale');
  if (!Number.isInteger(session.credentialVersion)) throw ownerRefusal('credential-version');
  if (stored.credentialVersion !== session.credentialVersion) throw ownerRefusal('credential-version');
  const user = (await client.query(`SELECT role, credential_version, must_change_credentials FROM admin_users
    WHERE id=$1 AND username=$2 FOR SHARE`, [id, session.username])).rows[0];
  if (!user) throw ownerRefusal('session-stale');
  if (user.credential_version !== session.credentialVersion) throw ownerRefusal('credential-version');
  if (user.must_change_credentials) throw ownerRefusal('must-change-credentials');
  if (session.microsoftIdentity) await verifyLinkedLogin(client, session, id);
  return { id, username: session.username, credentialVersion: session.credentialVersion };
}

module.exports = { verifyOwnerAccount, ownerRefusal, microsoftOwnerGeneration };
