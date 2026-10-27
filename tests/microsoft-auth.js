// Regression probes for Microsoft ID-token validation and saved auth settings.

const fs = require('fs');
const path = require('path');
const {
  DEFAULT_MS_CLIENT_ID,
  DEFAULT_MS_ALLOWED_EMAIL,
  getMicrosoftAuthConfig,
  getPublicMicrosoftAuthSettings,
  isMicrosoftEmailAllowed,
  sanitizeMicrosoftAuth,
  validateMsIdTokenClaims,
} = require('../lib/microsoftAuth');

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`); }
}

function throws(fn, message, name) {
  try {
    fn();
    eq('no error', message, name);
  } catch (err) {
    eq(err.message, message, name);
  }
}

console.log('\nMicrosoft authentication\n' + '\u2500'.repeat(52));

const clientId = '11111111-2222-3333-4444-555555555555';
const issuer = 'https://login.microsoftonline.com/consumers/v2.0';
const now = Date.now();
const validClaims = {
  aud: clientId,
  iss: issuer,
  exp: Math.floor((now + 60000) / 1000),
  iat: Math.floor(now / 1000),
};

validateMsIdTokenClaims(validClaims, clientId, now);
pass++;
console.log('  \u2713 a token issued for the configured client is accepted');
validateMsIdTokenClaims({ ...validClaims, aud: [clientId] }, clientId, now);
pass++;
console.log('  \u2713 an exact singleton audience array is accepted');
throws(
  () => validateMsIdTokenClaims({ ...validClaims, aud: 'another-client' }, clientId, now),
  'Invalid audience',
  'a valid Microsoft token for another application is rejected'
);
throws(
  () => validateMsIdTokenClaims({ ...validClaims, aud: [clientId, 'another-client'] }, clientId, now),
  'Invalid audience',
  'an audience array containing additional applications is rejected'
);
throws(
  () => validateMsIdTokenClaims({ ...validClaims, iss: 'https://attacker.example/v2.0' }, clientId, now),
  'Invalid issuer: https://attacker.example/v2.0',
  'the pre-existing issuer validation remains enforced'
);
throws(
  () => validateMsIdTokenClaims(validClaims, '', now),
  'Microsoft authentication is not configured',
  'validation fails closed without a configured client ID'
);
throws(
  () => validateMsIdTokenClaims({ ...validClaims, aud: '' }, '', now),
  'Microsoft authentication is not configured',
  'an empty configured audience rejects even a token with an empty audience'
);

const saved = JSON.parse(JSON.stringify({
  integrations: sanitizeMicrosoftAuth(
    { localaiUrl: 'http://localai:8080' },
    { msClientId: clientId, msAllowedEmail: ' Admin@Example.com ' }
  ),
}));
const roundTripped = getMicrosoftAuthConfig(saved);
eq(
  JSON.stringify(roundTripped),
  JSON.stringify({ clientId, allowedEmail: 'admin@example.com' }),
  'msClientId and msAllowedEmail survive one settings save round-trip together'
);
eq(roundTripped.clientId, clientId, 'msClientId survives a settings save round-trip');
eq(roundTripped.allowedEmail, 'admin@example.com', 'msAllowedEmail survives a settings save round-trip');
eq(saved.integrations.localaiUrl, 'http://localai:8080', 'saving Microsoft settings preserves other integrations');
const inProgressSave = sanitizeMicrosoftAuth(
  { ...saved.integrations, localaiUrl: 'http://new-localai:8080' },
  { msClientId: clientId, msAllowedEmail: 'admin@example.com' }
);
eq(inProgressSave.localaiUrl, 'http://new-localai:8080', 'Microsoft sanitization preserves changes made earlier in the same save');

const preserved = sanitizeMicrosoftAuth(saved.integrations, { gaId: 'G-TEST' });
eq(preserved.msClientId, clientId, 'an unrelated integration save preserves msClientId');
eq(preserved.msAllowedEmail, 'admin@example.com', 'an unrelated integration save preserves msAllowedEmail');

const cleared = sanitizeMicrosoftAuth(saved.integrations, {
  msClientId: '',
  msAllowedEmail: '',
});
eq(cleared.msClientId, clientId, 'an empty client ID safely retains the working value');
eq(cleared.msAllowedEmail, '', 'an empty allowed email uses replace semantics in saved settings');
const effectiveCleared = getMicrosoftAuthConfig({ integrations: cleared });
eq(effectiveCleared.clientId, clientId, 'an empty client ID setting falls back to the working value');
eq(effectiveCleared.allowedEmail, DEFAULT_MS_ALLOWED_EMAIL, 'an empty allowed email setting falls back to the working default');
eq(
  getMicrosoftAuthConfig({ integrations: {} }).clientId,
  DEFAULT_MS_CLIENT_ID,
  'a legacy empty client ID falls back to the working default'
);
eq(
  isMicrosoftEmailAllowed(DEFAULT_MS_ALLOWED_EMAIL, 'admin@example.com'),
  false,
  'a custom allowed email replaces the hardcoded default instead of adding to it'
);

const publicPayload = getPublicMicrosoftAuthSettings(saved);
eq(publicPayload.msClientId, clientId, 'the public payload exposes the effective Microsoft client ID');
eq(Object.prototype.hasOwnProperty.call(publicPayload, 'msAllowedEmail'), false, 'the public payload has no msAllowedEmail key');
eq(
  getPublicMicrosoftAuthSettings({ integrations: {} }).msClientId,
  '',
  'a fresh instance does not inherit a Microsoft application'
);
eq(DEFAULT_MS_ALLOWED_EMAIL, '', 'a fresh instance does not inherit an allowed account');
eq(isMicrosoftEmailAllowed('', ''), false, 'unconfigured empty identities never authorize a user');

const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const publicRoute = serverSource.slice(
  serverSource.indexOf("app.get('/api/settings/public'"),
  serverSource.indexOf('// SEO: Sitemap')
);
eq(publicRoute.includes('msAllowedEmail'), false, 'the public settings route does not expose msAllowedEmail');

const adminSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
eq(adminSource.includes('data.microsoft.clientId && data.microsoft.allowedEmail'), true,
  'Users Microsoft status requires both client ID and primary allowed email');
eq(adminSource.includes("document.getElementById('int-ms-client-id')"), false,
  'integration saves no longer depend on relocated Microsoft inputs');

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
