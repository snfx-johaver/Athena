'use strict';

/**
 * WebSocket origin allowlist — the single definition shared by every upgrade
 * handler (server.js /api/ai/realtime and social/ws.js /social/ws).
 *
 * --- SECURITY: This is an exact match, never a prefix match. The check used to
 * be `origin.startsWith(allowed)`, which is trivially defeated by registering a
 * domain that begins with an allowed origin: with `https://www.snfx.nl` in the
 * list, an attacker page at `https://www.snfx.nl.evil.com` sends
 * `Origin: https://www.snfx.nl.evil.com`, which startsWith the allowed value and
 * therefore passed. The suffix is the attacker's to choose, so a prefix test
 * grants every subdomain of every domain they can register. ---
 */

/**
 * Normalise an origin for comparison.
 *
 * A browser Origin is `scheme://host[:port]` with no path and no trailing
 * slash. Scheme and host are case-insensitive per RFC 6454, so lowercasing is
 * safe. Trailing slashes are stripped so a configured `https://snfx.nl/` still
 * matches the `https://snfx.nl` a browser actually sends, rather than failing
 * closed for a reason nobody would guess from the logs.
 */
function normalizeOrigin(value) {
  return String(value == null ? '' : value).trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * Parse a comma-separated ALLOWED_ORIGINS value into a normalised list.
 * Blank entries are dropped so a trailing comma or a stray `a,,b` cannot
 * introduce an empty string — an empty allowlist entry would match nothing
 * under exact comparison, but dropping it keeps the parsed list honest for
 * the startup warning below.
 */
function parseAllowedOrigins(raw) {
  return String(raw == null ? '' : raw)
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);
}

/**
 * Resolve the effective allowlist from the environment.
 *
 * The localhost fallback is preserved exactly as it was: it keeps development
 * working without configuration. In production it is the wrong answer, which is
 * what isOriginConfigMissing/originConfigWarning exist to announce.
 */
function resolveAllowedOrigins(env, port) {
  const configured = (env && env.ALLOWED_ORIGINS) || '';
  const parsed = parseAllowedOrigins(configured);
  if (parsed.length) return parsed;
  return parseAllowedOrigins(`http://localhost:${port}`);
}

/**
 * Decide whether an upgrade request's Origin header is acceptable.
 *
 * --- SECURITY: An absent Origin must fail, not skip the check: browsers always
 * send one, so a request without it is a non-browser client (wscat, a script)
 * and is exactly what we mean to exclude from a proxy that holds our upstream
 * API key. ---
 */
function isOriginAllowed(origin, allowedOrigins) {
  if (!origin) return false;
  const candidate = normalizeOrigin(origin);
  if (!candidate) return false;
  return (allowedOrigins || []).some((allowed) => allowed === candidate);
}

/**
 * True when the deployment is production but nothing configured the allowlist,
 * so the effective list is the localhost fallback that no real browser sends.
 */
function isOriginConfigMissing(env) {
  if (!env || env.NODE_ENV !== 'production') return false;
  return parseAllowedOrigins(env.ALLOWED_ORIGINS).length === 0;
}

function originConfigWarning(port) {
  return (
    'ALLOWED_ORIGINS is not set in production. WebSocket upgrades fall back to ' +
    `the allowlist [http://localhost:${port}], which no browser ever sends as an ` +
    'Origin, so every upgrade from the real site is rejected with 403. Frost ' +
    'voice (/api/ai/realtime) and the social live-update socket (/social/ws) ' +
    'will not connect. This fails closed, so it is a broken feature and not an ' +
    'exposure. Set ALLOWED_ORIGINS to the full origins you serve, ' +
    'comma-separated, e.g. https://www.example.com,https://example.com'
  );
}

module.exports = {
  normalizeOrigin,
  parseAllowedOrigins,
  resolveAllowedOrigins,
  isOriginAllowed,
  isOriginConfigMissing,
  originConfigWarning,
};
