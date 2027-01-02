'use strict';

const crypto = require('node:crypto');
const OTPAuth = require('otpauth');
const webauthn = require('@simplewebauthn/server');
const { createAccountSecurityStore } = require('./accountSecurityStore');

const SCOPES = Object.freeze(['boards:read', 'boards:write', 'knowledge:read', 'knowledge:write']);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function fail(status, message) { const error = new Error(message); error.status = status; throw error; }
function resolvePasskeyOrigin(env = process.env) {
  const value = env.AUTH_ORIGIN || env.CANONICAL_ORIGIN || '';
  if (!value) return null;
  const url = new URL(value);
  if (value !== url.origin || url.username || url.password
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost'))) {
    throw new Error('AUTH_ORIGIN must be an exact HTTPS origin (http://localhost is allowed for development)');
  }
  return { origin: url.origin, rpID: url.hostname };
}

function createAccountSecurity({ users, getPool, encryptionSecret, passkeyOrigin = resolvePasskeyOrigin(), webAuthn = webauthn }) {
  const store = createAccountSecurityStore(getPool);
  // Unlike legacy provider tokens, MFA must never accept plaintext or an ephemeral encryption key.
  const key = typeof encryptionSecret === 'string' && encryptionSecret.length >= 32
    ? crypto.createHash('sha256').update('athena-totp:' + encryptionSecret).digest() : null;
  function encrypt(value) {
    if (!key) fail(503, 'Set a persistent SESSION_SECRET of at least 32 characters before enabling authenticator MFA');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }
  function decrypt(value) {
    if (!key) fail(503, 'The deployment MFA encryption key is unavailable');
    const bytes = Buffer.from(value, 'base64url');
    const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
  }
  function totp(secret) {
    return new OTPAuth.TOTP({ issuer: 'Athena', algorithm: 'SHA1', digits: 6, period: 30,
      secret: OTPAuth.Secret.fromBase32(secret) });
  }
  function stepFor(secret, code) {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
    const timestamp = Date.now();
    const delta = totp(secret).validate({ token: code, timestamp, window: 1 });
    return delta === null ? null : Math.floor(timestamp / 30000) + delta;
  }
  async function factor(db, user, proof) {
    const state = await store.state(user.id, db);
    if (proof.recoveryKey) {
      if (typeof proof.recoveryKey !== 'string' || !/^athena-recovery_[A-Za-z0-9_-]{43}$/.test(proof.recoveryKey)) {
        fail(401, 'Invalid or already used recovery key');
      }
      const { rows } = await db.query(`UPDATE admin_account_security SET recovery_hash=NULL
        WHERE user_id=$1 AND recovery_hash=$2 RETURNING user_id`, [user.id, hash(proof.recoveryKey)]);
      if (!rows[0]) fail(401, 'Invalid or already used recovery key');
      return true;
    }
    if (!state.totp_secret) return false;
    const step = stepFor(decrypt(state.totp_secret), proof.code);
    if (step === null) fail(401, 'Enter a valid authenticator code or recovery key');
    const { rows } = await db.query(`UPDATE admin_account_security SET last_totp_step=$2
      WHERE user_id=$1 AND last_totp_step<$2 RETURNING user_id`, [user.id, step]);
    if (!rows[0]) fail(401, 'This authenticator code was already used; wait for the next code');
    return true;
  }
  async function reauthenticate(req) {
    if (!String(req.session.userId || '').startsWith('admin:') || req.session.microsoftIdentity) fail(403, 'Sign in with a local account to manage its security');
    if (typeof req.body?.currentPassword !== 'string' || !req.body.currentPassword
      || Buffer.byteLength(req.body.currentPassword, 'utf8') > 72) fail(400, 'Current password is required');
    const user = await users.verifyPassword(req.session.username, req.body.currentPassword);
    if (!user || `admin:${user.id}` !== req.session.userId
      || user.credential_version !== req.session.credentialVersion) fail(401, 'Current credentials are incorrect');
    // A very recent verified passkey/MFA login can authorize multiple settings changes.
    const recent = req.session.strongAuthAt && Date.now() - req.session.strongAuthAt < 5 * 60 * 1000;
    if (!recent && await store.locked(user, db => factor(db, user, req.body))) req.session.strongAuthAt = Date.now();
    return user;
  }
  async function invalidate(db, user) {
    const { rows } = await db.query(`UPDATE admin_users SET credential_version=credential_version+1,updated_at=NOW()
      WHERE id=$1 RETURNING credential_version`, [user.id]);
    return rows[0].credential_version;
  }
  async function recovery(db, user) {
    const value = 'athena-recovery_' + crypto.randomBytes(32).toString('base64url');
    await db.query('UPDATE admin_account_security SET recovery_hash=$2 WHERE user_id=$1', [user.id, hash(value)]);
    return value;
  }
  async function freshUser(challenge) {
    if (!challenge) fail(401, 'Passkey challenge expired or already used; start again');
    const { rows } = await getPool().query('SELECT * FROM admin_users WHERE id=$1', [challenge.user_id]);
    const user = rows[0];
    if (!user || user.must_change_credentials || user.credential_version !== challenge.credential_version) {
      fail(401, 'Credentials changed; sign in again');
    }
    return user;
  }
  function origin() {
    if (!passkeyOrigin) fail(503, 'Set AUTH_ORIGIN to this deployment HTTPS origin before using passkeys');
    return passkeyOrigin;
  }
  async function authorizeSystemToken(req) {
    if (!req.session.microsoftIdentity) return reauthenticate(req);
    const authenticatedAt = req.session.microsoftAuthenticatedAt;
    const age = Date.now() - authenticatedAt;
    if (!Number.isSafeInteger(authenticatedAt) || authenticatedAt <= 0 || age < 0 || age >= 5 * 60 * 1000) {
      fail(401, 'Sign in again with Microsoft before managing system access tokens (authentication must be within five minutes)');
    }
  }
  function tokenInput(body = {}) {
    const { label, scopes, days } = body;
    if (typeof label !== 'string' || !label.trim() || label.length > 100) fail(400, 'Enter a token name (1-100 characters)');
    if (!Array.isArray(scopes) || !scopes.length || scopes.length > SCOPES.length
      || scopes.some(s => !SCOPES.includes(s)) || new Set(scopes).size !== scopes.length) fail(400, 'Select valid token scopes');
    if (!Number.isInteger(days) || days < 1 || days > 365) fail(400, 'Token lifetime must be 1-365 days');
    const token = 'athena_pat_' + crypto.randomBytes(32).toString('base64url');
    return { token, record: { label: label.trim(), hash: hash(token), prefix: token.slice(0, 18),
      scopes, expiresAt: new Date(Date.now() + days * 86400000) } };
  }
  return {
    store,
    reauthenticate,
    async passwordFactor(user, proof) {
      return store.locked(user, db => factor(db, user, proof));
    },
    async overview(userId) {
      const [state, passkeys, tokens] = await Promise.all([store.state(userId), store.passkeys(userId), store.tokens(userId)]);
      return { mfaEnabled: !!state.totp_secret, recoveryAvailable: !!state.recovery_hash,
        passkeysAvailable: !!passkeyOrigin, mfaAvailable: !!key, scopes: SCOPES,
        passkeys: passkeys.map(p => ({ id: p.credential_id, label: p.label, createdAt: p.created_at })), tokens };
    },
    async beginTotp(req) {
      const user = await reauthenticate(req);
      if ((await store.state(user.id)).totp_secret) fail(409, 'Authenticator MFA is already enabled');
      const secret = new OTPAuth.Secret({ size: 20 }).base32;
      req.session.totpSetup = { userId: user.id, version: user.credential_version,
        secret: encrypt(secret), expires: Date.now() + 5 * 60 * 1000 };
      const otp = totp(secret);
      otp.label = user.username;
      return { secret, uri: otp.toString() };
    },
    async enableTotp(req) {
      const user = await reauthenticate(req);
      const pending = req.session.totpSetup;
      if (!pending || pending.userId !== user.id || pending.version !== user.credential_version || pending.expires < Date.now()) {
        fail(400, 'Authenticator setup expired; start again');
      }
      const step = stepFor(decrypt(pending.secret), req.body.setupCode);
      if (step === null) fail(400, 'Enter the code from the newly added authenticator');
      const result = await store.locked(user, async db => {
        if ((await store.state(user.id, db)).totp_secret) fail(409, 'Authenticator MFA is already enabled');
        await db.query('UPDATE admin_account_security SET totp_secret=$2,last_totp_step=$3 WHERE user_id=$1',
          [user.id, pending.secret, step]);
        return { recoveryKey: await recovery(db, user), version: await invalidate(db, user) };
      });
      delete req.session.totpSetup;
      req.session.credentialVersion = result.version;
      req.session.strongAuthAt = Date.now();
      return { recoveryKey: result.recoveryKey };
    },
    async disableTotp(req) {
      const user = await reauthenticate(req);
      req.session.credentialVersion = await store.locked(user, async db => {
        await db.query('UPDATE admin_account_security SET totp_secret=NULL,last_totp_step=-1 WHERE user_id=$1', [user.id]);
        return invalidate(db, user);
      });
      return { success: true };
    },
    async rotateRecovery(req) {
      const user = await reauthenticate(req);
      return store.locked(user, async db => ({ recoveryKey: await recovery(db, user) }));
    },
    async registrationOptions(req) {
      const user = await reauthenticate(req);
      const selected = origin();
      const passkeys = await store.passkeys(user.id);
      if (passkeys.length >= 10) fail(400, 'Remove a passkey before adding another (maximum 10)');
      const options = await webAuthn.generateRegistrationOptions({
        rpName: 'Athena', rpID: selected.rpID, userName: user.username,
        userID: new TextEncoder().encode(user.id), attestationType: 'none',
        excludeCredentials: passkeys.map(p => ({ id: p.credential_id, transports: p.transports })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      });
      const id = crypto.randomBytes(32).toString('base64url');
      await store.challenge({ id, sessionId: req.sessionID, user, purpose: 'register', challenge: options.challenge });
      return { id, options };
    },
    async register(req) {
      const selected = origin();
      const challenge = await store.consumeChallenge(req.body.id, req.sessionID, 'register');
      const user = await freshUser(challenge);
      if (`admin:${user.id}` !== req.session.userId) fail(401, 'Passkey account does not match');
      let verified;
      try {
        verified = await webAuthn.verifyRegistrationResponse({
          response: req.body.credential, expectedChallenge: challenge.challenge,
          expectedOrigin: selected.origin, expectedRPID: selected.rpID, requireUserVerification: true,
        });
      } catch { fail(400, 'Passkey registration could not be verified'); }
      if (!verified.verified) fail(400, 'Passkey registration could not be verified');
      const credential = verified.registrationInfo.credential;
      const label = typeof req.body.label === 'string' ? req.body.label.trim() : '';
      if (!label || label.length > 100) fail(400, 'Enter a passkey name (1-100 characters)');
      const result = await store.locked(user, async db => {
        if ((await store.passkeys(user.id, db)).length >= 10) fail(400, 'Maximum 10 passkeys per account');
        await db.query(`INSERT INTO admin_passkeys(credential_id,user_id,public_key,counter,transports,label)
          VALUES ($1,$2,$3,$4,$5,$6)`, [credential.id, user.id, Buffer.from(credential.publicKey),
          credential.counter, JSON.stringify(credential.transports || []), label]);
        const state = await store.state(user.id, db);
        return { recoveryKey: state.recovery_hash ? undefined : await recovery(db, user),
          version: await invalidate(db, user) };
      });
      req.session.credentialVersion = result.version;
      req.session.strongAuthAt = Date.now();
      return { success: true, recoveryKey: result.recoveryKey };
    },
    async removePasskey(req) {
      const user = await reauthenticate(req);
      req.session.credentialVersion = await store.locked(user, async db => {
        const result = await db.query('DELETE FROM admin_passkeys WHERE credential_id=$1 AND user_id=$2 RETURNING credential_id',
          [req.params.id, user.id]);
        if (!result.rows[0]) fail(404, 'Passkey not found');
        return invalidate(db, user);
      });
      return { success: true };
    },
    async authenticationOptions(req) {
      const selected = origin();
      if (typeof req.body.username !== 'string' || req.body.username.length > 50) fail(400, 'Enter your local username');
      const user = await users.getByUsername(req.body.username);
      // Do not disclose whether the username has registered passkeys.
      const options = await webAuthn.generateAuthenticationOptions({
        rpID: selected.rpID, userVerification: 'required',
      });
      const id = crypto.randomBytes(32).toString('base64url');
      if (user && !user.must_change_credentials) {
        await store.challenge({ id, sessionId: req.sessionID, user, purpose: 'authenticate', challenge: options.challenge });
      }
      return { id, options };
    },
    async authenticate(req) {
      const selected = origin();
      const challenge = await store.consumeChallenge(req.body.id, req.sessionID, 'authenticate');
      const user = await freshUser(challenge);
      const passkey = (await store.passkeys(user.id)).find(p => p.credential_id === req.body.credential?.id);
      if (!passkey) fail(401, 'Passkey sign-in failed');
      let result;
      try {
        result = await webAuthn.verifyAuthenticationResponse({
          response: req.body.credential, expectedChallenge: challenge.challenge,
          expectedOrigin: selected.origin, expectedRPID: selected.rpID, requireUserVerification: true,
          credential: { id: passkey.credential_id, publicKey: new Uint8Array(passkey.public_key),
            counter: Number(passkey.counter), transports: passkey.transports },
        });
      } catch { fail(401, 'Passkey sign-in failed'); }
      if (!result.verified) fail(401, 'Passkey sign-in failed');
      await store.locked(user, async db => {
        const { rows } = await db.query(`UPDATE admin_passkeys SET counter=$3
          WHERE credential_id=$1 AND user_id=$2 AND counter=$4 RETURNING credential_id`,
        [passkey.credential_id, user.id, result.authenticationInfo.newCounter, passkey.counter]);
        if (!rows[0]) fail(401, 'Passkey changed; start sign-in again');
      });
      return user;
    },
    async createToken(req) {
      const user = await reauthenticate(req);
      const { token, record } = tokenInput(req.body);
      const saved = await store.locked(user, db => store.createToken(user, record, db));
      return { ...saved, token };
    },
    async createSystemToken(req) {
      await authorizeSystemToken(req);
      const { token, record } = tokenInput(req.body);
      const saved = await store.createSystemToken(req.session.username, record);
      return { ...saved, token };
    },
    async revokeSystemToken(req) {
      await authorizeSystemToken(req);
      if (!await store.revokeSystemToken(req.session.username, req.params.id)) fail(404, 'Active system token not found');
      return { success: true };
    },
  };
}

module.exports = { createAccountSecurity, resolvePasskeyOrigin, SCOPES, hash };
