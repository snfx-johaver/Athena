'use strict';

const crypto = require('node:crypto');

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const digest = value => crypto.createHash('sha256').update(value).digest('base64url');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length
  && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function fetchJson(fetchImpl, url, options = {}) {
  const { allowedStatuses = [], ...request } = options;
  const response = await fetchImpl(url, { ...request, redirect: 'error', signal: options.signal || AbortSignal.timeout(15000) });
  if (!response.ok && !allowedStatuses.includes(response.status)) {
    throw Object.assign(new Error('Identity provider request failed'),
      { status: 502, providerStatus: response.status });
  }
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

module.exports = { createOidcVerifier, fetchJson, digest };
