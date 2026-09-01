'use strict';

const DEFAULT_MS_CLIENT_ID = 'b2174432-31b8-4677-af39-6a13015a612a';
const DEFAULT_MS_ALLOWED_EMAIL = 'joris.haverkort@live.com';
const VALID_MS_ISSUERS = [
  'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0',
  'https://login.microsoftonline.com/consumers/v2.0',
];

function getMicrosoftAuthConfig(settings = {}) {
  const integrations = settings.integrations || {};
  return {
    clientId: String(integrations.msClientId || DEFAULT_MS_CLIENT_ID).trim(),
    allowedEmail: String(integrations.msAllowedEmail || DEFAULT_MS_ALLOWED_EMAIL).trim().toLowerCase(),
  };
}

function getPublicMicrosoftAuthSettings(settings = {}) {
  return { msClientId: getMicrosoftAuthConfig(settings).clientId };
}

function sanitizeMicrosoftAuth(current = {}, body = {}) {
  const updated = { ...current };

  if ('msClientId' in body) {
    const id = String(body.msClientId || '').slice(0, 100).trim();
    updated.msClientId = /^[0-9a-f-]{36}$/i.test(id) ? id : (current.msClientId || '');
  }
  if ('msAllowedEmail' in body) {
    updated.msAllowedEmail = String(body.msAllowedEmail || '').slice(0, 200).trim().toLowerCase();
  }

  return updated;
}

function validateMsIdTokenClaims(payload, expectedAudience, now = Date.now()) {
  if (!expectedAudience) throw new Error('Microsoft authentication is not configured');
  const audienceMatches = payload.aud === expectedAudience
    || (Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === expectedAudience);
  if (!audienceMatches) throw new Error('Invalid audience');
  if (payload.exp && payload.exp * 1000 < now) throw new Error('Token expired');
  if (payload.iat && payload.iat * 1000 > now + 300000) throw new Error('Token issued in future');
  if (!VALID_MS_ISSUERS.includes(payload.iss)) throw new Error('Invalid issuer: ' + payload.iss);
}

function isMicrosoftEmailAllowed(email, allowedEmail, additionalEmails = []) {
  const normalized = String(email || '').trim().toLowerCase();
  return normalized === allowedEmail || additionalEmails.includes(normalized);
}

module.exports = {
  DEFAULT_MS_CLIENT_ID,
  DEFAULT_MS_ALLOWED_EMAIL,
  getMicrosoftAuthConfig,
  getPublicMicrosoftAuthSettings,
  sanitizeMicrosoftAuth,
  validateMsIdTokenClaims,
  isMicrosoftEmailAllowed,
};
