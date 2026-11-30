'use strict';

const crypto = require('node:crypto');
const express = require('express');

const APPLE_ISSUER = 'https://appleid.apple.com';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const digest = value => crypto.createHash('sha256').update(value).digest('base64url');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length
  && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function fetchJson(fetchImpl, url, options = {}) {
  const { allowedStatuses = [], ...request } = options;
  const response = await fetchImpl(url, { ...request, redirect: 'error', signal: options.signal || AbortSignal.timeout(15000) });
  if (!response.ok && !allowedStatuses.includes(response.status)) fail(502, 'Identity provider request failed');
  let raw = '';
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 131072) fail(502, 'Identity provider response too large');
        chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel().catch(() => {}); }
    raw = Buffer.concat(chunks).toString('utf8');
  } else {
    raw = await response.text();
    if (Buffer.byteLength(raw) > 131072) fail(502, 'Identity provider response too large');
  }
  try { return JSON.parse(raw); } catch { fail(502, 'Invalid identity provider response'); }
}

function createOidcVerifier({ fetchImpl = global.fetch, now = Date.now } = {}) {
  const cache = new Map();
  return async function verify(idToken, { audience, issuer, jwksUri, nonce, validate }) {
    if (typeof idToken !== 'string' || idToken.length > 20000 || !audience) fail(401, 'Invalid identity token');
    const parts = idToken.split('.');
    if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) fail(401, 'Invalid identity token');
    let header, claims;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url'));
      claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
    } catch { fail(401, 'Invalid identity token'); }
    if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 200
        || header.crit !== undefined || !claims || typeof claims !== 'object') fail(401, 'Invalid identity token');
    let entry = cache.get(jwksUri);
    if (!entry || entry.expires <= now() || !entry.keys.some(key => key.kid === header.kid)) {
      const jwks = await fetchJson(fetchImpl, jwksUri);
      if (!Array.isArray(jwks?.keys) || jwks.keys.length > 100) fail(401, 'Signing keys unavailable');
      entry = { expires: now() + 3600000, keys: jwks.keys };
      cache.set(jwksUri, entry);
    }
    const jwk = entry.keys.find(key => key.kid === header.kid && key.kty === 'RSA'
      && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256'));
    if (!jwk) fail(401, 'Invalid signing key');
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    if (!crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'))) {
      fail(401, 'Invalid identity signature');
    }
    const seconds = Math.floor(now() / 1000);
    if (claims.iss !== issuer || !(claims.aud === audience
        || Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === audience)
        || !Number.isSafeInteger(claims.exp) || claims.exp <= seconds
        || !Number.isSafeInteger(claims.iat) || claims.iat > seconds + 60
        || claims.iat > claims.exp || claims.nbf !== undefined
          && (!Number.isSafeInteger(claims.nbf) || claims.nbf > seconds + 60)
        || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255
        || nonce !== undefined && !equal(claims.nonce, nonce)) fail(401, 'Invalid identity claims');
    if (validate) validate(claims);
    return claims;
  };
}

function getAppleAuthConfig(settings = {}) {
  const values = settings.integrations || {};
  return {
    enabled: values.appleEnabled === true, clientId: String(values.appleClientId || '').trim(),
    teamId: String(values.appleTeamId || '').trim(), keyId: String(values.appleKeyId || '').trim(),
    privateKey: String(values.applePrivateKey || ''), redirectUri: String(values.appleRedirectUri || '').trim(),
    accountLinks: Array.isArray(values.appleAccountLinks) ? values.appleAccountLinks : [],
  };
}

function validateAppleConfig(config) {
  let redirect;
  try { redirect = new URL(config.redirectUri); } catch { fail(503, 'Apple sign-in is not configured'); }
  if (!config.enabled || !/^[A-Za-z0-9.-]{3,200}$/.test(config.clientId)
      || !/^[A-Z0-9]{10}$/.test(config.teamId) || !/^[A-Z0-9]{10}$/.test(config.keyId)
      || redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.search || redirect.hash
      || redirect.pathname !== '/api/auth/apple/callback' || !config.privateKey) {
    fail(503, 'Apple sign-in is not configured');
  }
  return config;
}

function createAppleClientSecret(config, now = Date.now()) {
  validateAppleConfig(config);
  const key = crypto.createPrivateKey(config.privateKey);
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    fail(503, 'Apple signing key must be P-256');
  }
  const iat = Math.floor(now / 1000);
  const unsigned = encode({ alg: 'ES256', kid: config.keyId, typ: 'JWT' }) + '.'
    + encode({ iss: config.teamId, iat, exp: iat + 300, aud: APPLE_ISSUER, sub: config.clientId });
  return unsigned + '.' + crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

function getPublicAppleAuthSettings(settings) {
  const config = getAppleAuthConfig(settings);
  try {
    validateAppleConfig(config);
    return { appleEnabled: true };
  } catch { return { appleEnabled: false }; }
}

function sanitizeAppleAuth(current = {}, input = {}) {
  const output = { ...current };
  for (const [field, max] of Object.entries({
    appleClientId: 200, appleTeamId: 10, appleKeyId: 10, appleRedirectUri: 2048, applePrivateKey: 8192,
  })) {
    if (!Object.hasOwn(input, field)) continue;
    if (typeof input[field] !== 'string' || input[field].length > max) fail(400, 'Invalid Apple auth settings');
    if (field !== 'applePrivateKey' || input[field].trim()) output[field] = input[field].trim();
  }
  if (Object.hasOwn(input, 'appleEnabled')) {
    if (typeof input.appleEnabled !== 'boolean') fail(400, 'Invalid Apple enabled flag');
    output.appleEnabled = input.appleEnabled;
  }
  if (Object.hasOwn(input, 'appleAccountLinks')) {
    const links = input.appleAccountLinks;
    if (!Array.isArray(links) || links.length > 100 || links.some(link => !link || typeof link.subject !== 'string'
        || !/^[A-Za-z0-9._-]{1,255}$/.test(link.subject) || typeof link.username !== 'string'
        || !/^[A-Za-z0-9_.-]{1,50}$/.test(link.username))
        || new Set(links.map(link => link.subject)).size !== links.length) fail(400, 'Invalid Apple account links');
    output.appleAccountLinks = links.map(({ subject, username }) => ({ subject, username }));
  }
  if (output.appleEnabled) createAppleClientSecret(getAppleAuthConfig({ integrations: output }));
  return output;
}

function linkAppleIdentity(current, { subject, username }) {
  const links = Array.isArray(current.appleAccountLinks) ? current.appleAccountLinks : [];
  const existing = links.find(link => link.subject === subject);
  if (existing && existing.username !== username) fail(409, 'Apple identity is already linked to another account');
  return sanitizeAppleAuth(current, { appleAccountLinks: [
    ...links.filter(link => link.subject !== subject), { subject, username },
  ] });
}

function createAppleSessionGate({ getSettings }) {
  return function appleSessionGate(req, res, next) {
    if (!req.session?.appleIdentity) return next();
    const config = getAppleAuthConfig(getSettings());
    const identity = req.session.appleIdentity;
    if (config.enabled && identity.issuer === APPLE_ISSUER && config.accountLinks.some(link =>
      link.subject === identity.subject && link.username === req.session.username)) return next();
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'Apple identity access changed; sign in again' });
  };
}

function createAppleAuthRouter({ getSettings, users, verifyCsrf, limiter, establishSession,
  reauthenticate, saveLink, fetchImpl = global.fetch, now = Date.now, onError = () => {} }) {
  if (typeof verifyCsrf !== 'function' || typeof limiter !== 'function' || typeof getSettings !== 'function'
      || typeof establishSession !== 'function') throw new TypeError('Apple auth requires session, CSRF and limiter dependencies');
  const router = express.Router();
  const verify = createOidcVerifier({ fetchImpl, now });
  const save = req => new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/config', (_req, res) => res.json(getPublicAppleAuthSettings(getSettings())));
  router.post('/start', limiter, verifyCsrf, async (req, res) => {
    try {
      const config = validateAppleConfig(getAppleAuthConfig(getSettings()));
      let link;
      if (req.body?.link === true) {
        if (!req.session?.authenticated || typeof reauthenticate !== 'function' || typeof saveLink !== 'function') {
          fail(403, 'Local reauthentication is required to link Apple');
        }
        const user = await reauthenticate(req);
        if (!user || req.session.userId !== `admin:${user.id}`) fail(403, 'Local account required');
        link = { username: user.username, id: user.id, credentialVersion: user.credential_version };
      }
      const state = crypto.randomBytes(32).toString('base64url');
      const nonce = crypto.randomBytes(32).toString('base64url');
      req.session.appleAuth = { state, nonce, createdAt: now(), clientId: config.clientId,
        redirectUri: config.redirectUri, ...(link ? { link } : {}) };
      await save(req);
      // No profile/email scopes: query mode preserves the normal SameSite=Lax session.
      const url = new URL(APPLE_ISSUER + '/auth/authorize');
      url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectUri,
        response_type: 'code', response_mode: 'query', state, nonce }).toString();
      res.json({ url: url.href });
    } catch (error) {
      onError(error);
      res.status(error.status || 503).json({ error: 'Apple sign-in unavailable' });
    }
  });
  router.get('/callback', limiter, async (req, res) => {
    try {
      const pending = req.session?.appleAuth;
      delete req.session.appleAuth;
      await save(req);
      if (!pending || now() - pending.createdAt > 300000 || now() < pending.createdAt
          || !equal(req.query.state, pending.state) || typeof req.query.code !== 'string'
          || req.query.code.length > 4096 || req.query.error !== undefined) fail(401, 'Apple sign-in expired or invalid');
      const config = validateAppleConfig(getAppleAuthConfig(getSettings()));
      if (pending.clientId !== config.clientId || pending.redirectUri !== config.redirectUri) fail(401, 'Apple configuration changed');
      const token = await fetchJson(fetchImpl, APPLE_ISSUER + '/auth/token', { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId,
          client_secret: createAppleClientSecret(config, now()), redirect_uri: config.redirectUri, code: req.query.code }) });
      const claims = await verify(token.id_token, { audience: config.clientId, issuer: APPLE_ISSUER,
        jwksUri: APPLE_ISSUER + '/auth/keys', nonce: pending.nonce });
      if (claims.c_hash !== undefined && !equal(claims.c_hash, crypto.createHash('sha256')
        .update(req.query.code).digest().subarray(0, 16).toString('base64url'))) fail(401, 'Invalid authorization code binding');
      let username = config.accountLinks.find(link => link.subject === claims.sub)?.username;
      if (pending.link) {
        const user = await users.getByUsername(pending.link.username);
        if (!user || user.id !== pending.link.id || user.credential_version !== pending.link.credentialVersion
            || req.session.userId !== `admin:${user.id}` || username && username !== user.username) {
          fail(403, 'Apple account linking rejected');
        }
        await saveLink({ subject: claims.sub, username: user.username });
        username = user.username;
      }
      // Email, including a verified private relay address, never links identities.
      const user = username ? await users.getByUsername(username) : null;
      if (!user || user.must_change_credentials) fail(403, 'Apple account is not linked to an authorized Athena account');
      await establishSession(req, user, false);
      req.session.appleIdentity = { issuer: APPLE_ISSUER, subject: claims.sub };
      await save(req);
      res.redirect('/admin/');
    } catch (error) {
      onError(error);
      res.status(error.status || 401).send('Apple sign-in failed. Return to Athena and try again.');
    }
  });
  return router;
}

function createAppleAuthAdminRouter({ getSettings, saveSettings, requireAdmin, verifyCsrf, limiter }) {
  if ([getSettings, saveSettings, requireAdmin, verifyCsrf, limiter].some(value => typeof value !== 'function')) {
    throw new TypeError('Apple auth Admin requires settings persistence and administrator/CSRF guards');
  }
  const router = express.Router();
  router.use(requireAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const status = () => {
    const config = getAppleAuthConfig(getSettings());
    return { enabled: config.enabled, clientId: config.clientId, teamId: config.teamId, keyId: config.keyId,
      redirectUri: config.redirectUri, privateKeyConfigured: Boolean(config.privateKey),
      accountLinks: config.accountLinks.map(({ subject, username }) => ({ subject, username })) };
  };
  router.get('/', (_req, res) => res.json(status()));
  router.put('/', limiter, verifyCsrf, async (req, res) => {
    try {
      const current = getSettings();
      const next = sanitizeAppleAuth(current.integrations || {}, req.body);
      await saveSettings({ ...current, integrations: next }, req);
      res.json(status());
    } catch (error) {
      res.status(error.status || 503).json({ error: error.status ? error.message : 'Apple sign-in settings unavailable' });
    }
  });
  return router;
}

module.exports = { APPLE_ISSUER, createOidcVerifier, fetchJson, getAppleAuthConfig, getPublicAppleAuthSettings,
  sanitizeAppleAuth, linkAppleIdentity, createAppleSessionGate, createAppleClientSecret,
  createAppleAuthRouter, createAppleAuthAdminRouter, digest };
