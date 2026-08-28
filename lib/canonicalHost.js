'use strict';

/**
 * Canonical host redirect — the site is served from exactly one host.
 *
 * --- SECURITY: The destination is a hardcoded constant and must stay that way.
 * `app.set('trust proxy', 1)` is in force in server.js, and with a *numeric*
 * trust setting Express compiles the trust function to `(addr, i) => i < n`.
 * `req.host` then calls `trust(socket.remoteAddress, 0)`, so the socket address
 * is never actually consulted and `X-Forwarded-Host` is trusted unconditionally
 * — any direct client can set `req.hostname` to whatever it likes. That is
 * acceptable for *deciding whether* to redirect (the worst a caller achieves is
 * redirecting itself, or opting itself out). It would be fatal if it ever
 * reached the *destination*: building the target from `Host`, `X-Forwarded-Host`
 * or any other request input turns this into an open redirect, which is a
 * credential-phishing primitive. Hence a constant, and hence no env override —
 * see the note on CANONICAL_HOST below. ---
 */

/**
 * The one host this site is served from.
 *
 * Deliberately not configurable. An env-driven target would be a
 * config-injected destination that CI cannot exercise, and the natural
 * fail-safe ("unset means no redirect") would make the fix depend on an
 * untracked variable being present on the deployment host — the same
 * build-critical-boundary-outside-version-control shape that broke the Docker
 * build context and the redis port mapping. There is also nothing to opt out
 * of: the redirect fires only on the literal apex, which never occurs on
 * localhost, in CI, in the container, or on the LAN address.
 */
const CANONICAL_HOST = 'www.snfx.nl';
const CANONICAL_ORIGIN = `https://${CANONICAL_HOST}`;

/**
 * Hosts that are redirected to the canonical origin. Only the bare apex.
 *
 * `www.snfx.nl` must never appear here: it is the destination, and including it
 * would produce a redirect loop that every browser reports as
 * ERR_TOO_MANY_REDIRECTS with no clue as to the cause.
 */
const REDIRECT_HOSTS = new Set(['snfx.nl']);

/**
 * Normalise a hostname for comparison.
 *
 * `req.hostname` already lowercases nothing and already strips the port
 * (express/lib/request.js), but this module is also called directly from tests
 * and could be called with a raw `Host` header by a future caller, so the
 * normalisation is repeated here rather than assumed. A trailing dot is the
 * fully-qualified form of the same name and must not defeat the match.
 */
function normalizeHostname(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return '';
  // Strip a port, but only from a plain hostname or a bracketed IPv6 literal.
  // A bare IPv6 address such as `::1` must not have its last group eaten.
  const withoutPort = trimmed.startsWith('[')
    ? trimmed.replace(/\]:\d+$/, ']')
    : trimmed.replace(/^([^:]+):\d+$/, '$1');
  // A single trailing dot is the root label; more than one is malformed.
  return withoutPort.replace(/(?<!\.)\.$/, '');
}

/**
 * Is this host one we redirect away from?
 *
 * Exact match against the set, never a prefix or suffix test — `snfx.nl.evil.com`
 * and `evilsnfx.nl` are other people's domains and must not match.
 */
function isRedirectableHost(value) {
  const hostname = normalizeHostname(value);
  return hostname !== '' && REDIRECT_HOSTS.has(hostname);
}

/**
 * Which redirect status to use for a given method.
 *
 * --- SECURITY: 308, not 301, for anything other than GET/HEAD. A 301 permits
 * the client to rewrite the request to GET and drop the body, which browsers
 * and most HTTP clients duly do. A form POST or an API call redirected with 301
 * therefore arrives at the canonical host as a bodyless GET, and the failure is
 * silent — the caller sees a 404 or a validation error, not a redirect problem.
 * 308 is the permanent redirect that preserves both method and body. 302 is
 * wrong for the same reason and additionally is not cacheable as permanent. ---
 */
function redirectStatusFor(method) {
  const verb = String(method == null ? '' : method).trim().toUpperCase();
  return verb === 'GET' || verb === 'HEAD' ? 301 : 308;
}

/**
 * Build the absolute destination for a request target.
 *
 * Only an origin-form target (a single leading slash, no control characters) is
 * carried across. Everything else collapses to the site root rather than being
 * concatenated onto the origin:
 *
 *   - absolute-form (`http://evil/x`, legal in a request line to a proxy) would
 *     otherwise yield `https://www.snfx.nlhttp://evil/x`
 *   - protocol-relative (`//evil.com`) and backslash variants (`/\evil.com`) are
 *     the classic open-redirect payloads, normalised by some clients into a
 *     different authority
 *   - CR/LF would be a response-splitting attempt against the Location header
 *
 * The origin itself is a constant, so none of these can change the destination
 * host; discarding them keeps the Location header well-formed regardless.
 */
const ORIGIN_FORM = /^\/(?![/\\])[^\u0000-\u0020\u007f]*$/;

function canonicalTargetFor(originalUrl) {
  const raw = typeof originalUrl === 'string' ? originalUrl : '';
  return CANONICAL_ORIGIN + (ORIGIN_FORM.test(raw) ? raw : '/');
}

/**
 * Express middleware. Mount it first — above the session and rate-limit layers.
 * See the block comment at the mount point in server.js for why the ordering is
 * load-bearing rather than cosmetic.
 */
function canonicalHostRedirect(req, res, next) {
  if (!isRedirectableHost(req.hostname)) return next();
  return res.redirect(redirectStatusFor(req.method), canonicalTargetFor(req.originalUrl));
}

module.exports = {
  CANONICAL_HOST,
  CANONICAL_ORIGIN,
  REDIRECT_HOSTS,
  normalizeHostname,
  isRedirectableHost,
  redirectStatusFor,
  canonicalTargetFor,
  canonicalHostRedirect,
};
