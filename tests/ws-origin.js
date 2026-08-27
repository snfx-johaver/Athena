// Regression probe for the WebSocket origin allowlist.
//
// The bug this defends against: `allowedOrigins.some(o => origin.startsWith(o))`.
// A prefix test hands the attacker the suffix. With `https://www.snfx.nl` in the
// allowlist, a page at `https://www.snfx.nl.evil.com` sends
// `Origin: https://www.snfx.nl.evil.com`, which startsWith the allowed value and
// was therefore accepted — granting a cross-origin page a WebSocket to a proxy
// that holds our upstream API key. The check must be exact equality.
//
// Run: node tests/ws-origin.js

const {
  normalizeOrigin,
  parseAllowedOrigins,
  resolveAllowedOrigins,
  isOriginAllowed,
  isOriginConfigMissing,
} = require('../lib/allowedOrigins');

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${expected}\n      actual   ${actual}`); }
}

console.log('\nWebSocket origin allowlist\n' + '\u2500'.repeat(52));

const PROD = parseAllowedOrigins('https://www.snfx.nl,https://snfx.nl');

// --- The attack. This is the whole reason this module exists. ---
eq(isOriginAllowed('https://www.snfx.nl.evil.com', PROD), false,
  'a domain that merely starts with an allowed origin is rejected');
eq(isOriginAllowed('https://snfx.nl.evil.com', PROD), false,
  'the apex origin cannot be extended into an attacker domain either');
eq(isOriginAllowed('https://www.snfx.nl', PROD), true,
  'the real origin is still accepted');
eq(isOriginAllowed('https://snfx.nl', PROD), true,
  'the apex origin is still accepted');

// Nearby shapes that a prefix test would also have waved through.
eq(isOriginAllowed('https://www.snfx.nl@evil.com', PROD), false,
  'userinfo-style suffix is rejected');
eq(isOriginAllowed('https://www.snfx.nl.evil.com:443', PROD), false,
  'prefix match with an added port is rejected');
eq(isOriginAllowed('https://www.snfx.nlevil.com', PROD), false,
  'prefix match without a separator is rejected');

// A shorter origin must not match a longer allowed entry either.
eq(isOriginAllowed('https://www.snfx.n', PROD), false,
  'a truncated origin is rejected');

// Scheme and port are part of the origin and must match.
eq(isOriginAllowed('http://www.snfx.nl', PROD), false,
  'a different scheme is rejected');
eq(isOriginAllowed('https://www.snfx.nl:8443', PROD), false,
  'a different port is rejected');

// --- SECURITY: an absent Origin must fail, not skip the check. ---
eq(isOriginAllowed('', PROD), false, 'an empty Origin is rejected');
eq(isOriginAllowed(undefined, PROD), false, 'a missing Origin is rejected');
eq(isOriginAllowed(null, PROD), false, 'a null Origin is rejected');
eq(isOriginAllowed('   ', PROD), false, 'a whitespace-only Origin is rejected');
eq(isOriginAllowed('https://www.snfx.nl', []), false,
  'an empty allowlist accepts nothing');

// Case-insensitive comparison (scheme and host are case-insensitive per RFC 6454).
eq(isOriginAllowed('HTTPS://WWW.SNFX.NL', PROD), true,
  'an uppercase Origin matches a lowercase allowlist entry');
eq(isOriginAllowed('https://www.snfx.nl', parseAllowedOrigins('HTTPS://WWW.SNFX.NL')), true,
  'an uppercase allowlist entry matches a lowercase Origin');

// Parsing: trim, drop blanks, normalise trailing slashes.
eq(parseAllowedOrigins(' https://a.nl , https://b.nl ').join('|'), 'https://a.nl|https://b.nl',
  'entries are trimmed');
eq(parseAllowedOrigins('https://a.nl,,  ,https://b.nl').join('|'), 'https://a.nl|https://b.nl',
  'empty entries are dropped');
eq(parseAllowedOrigins('').length, 0, 'an empty value parses to an empty list');
eq(parseAllowedOrigins(undefined).length, 0, 'an undefined value parses to an empty list');
eq(normalizeOrigin('https://www.snfx.nl/'), 'https://www.snfx.nl',
  'a configured trailing slash is normalised away');
eq(isOriginAllowed('https://www.snfx.nl', parseAllowedOrigins('https://www.snfx.nl/')), true,
  'a trailing slash in config still matches what a browser sends');
eq(isOriginAllowed('https://www.snfx.nl/admin', PROD), false,
  'an Origin carrying a path is rejected');

// A blank-only allowlist must not degrade into "allow everything".
eq(isOriginAllowed('https://evil.com', parseAllowedOrigins(' , , ')), false,
  'an allowlist of only blanks accepts nothing');

// Fallback resolution keeps development working unconfigured.
eq(resolveAllowedOrigins({}, 3000).join('|'), 'http://localhost:3000',
  'an unset ALLOWED_ORIGINS falls back to localhost');
eq(resolveAllowedOrigins({ ALLOWED_ORIGINS: '  ' }, 3000).join('|'), 'http://localhost:3000',
  'a blank ALLOWED_ORIGINS falls back to localhost');
eq(resolveAllowedOrigins({ ALLOWED_ORIGINS: 'https://a.nl' }, 3000).join('|'), 'https://a.nl',
  'a configured ALLOWED_ORIGINS replaces the fallback entirely');
eq(isOriginAllowed('https://www.snfx.nl', resolveAllowedOrigins({}, 3000)), false,
  'the localhost fallback rejects the real site — the silent-breakage case');

// The startup warning fires exactly when production has no allowlist.
eq(isOriginConfigMissing({ NODE_ENV: 'production' }), true,
  'production with no ALLOWED_ORIGINS is reported as misconfigured');
eq(isOriginConfigMissing({ NODE_ENV: 'production', ALLOWED_ORIGINS: '' }), true,
  'production with an empty ALLOWED_ORIGINS is reported as misconfigured');
eq(isOriginConfigMissing({ NODE_ENV: 'production', ALLOWED_ORIGINS: ' , ' }), true,
  'production with a blanks-only ALLOWED_ORIGINS is reported as misconfigured');
eq(isOriginConfigMissing({ NODE_ENV: 'production', ALLOWED_ORIGINS: 'https://www.snfx.nl' }), false,
  'production with a real ALLOWED_ORIGINS is not reported');
eq(isOriginConfigMissing({ NODE_ENV: 'development' }), false,
  'development is never reported');

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}`);
process.exit(fail > 0 ? 1 : 0);
