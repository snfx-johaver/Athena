/*
 * Safe-scheme checking for author-supplied link URLs, shared by the server
 * sanitiser and the browser renderer.
 *
 * WHY THIS FILE EXISTS
 *
 * The contact section's social links were stored with a length clamp and
 * nothing else, and app.js interpolates them into `href="..."`. escapeHtml is
 * no defence there: `javascript:alert(1)` contains no HTML-special character,
 * so it passes through untouched and becomes a live URL. Planting one needs an
 * admin session, but the contact section is PUBLIC -- the payload then runs in
 * every visitor's browser, which turns an admin compromise into a visitor
 * compromise.
 *
 * ALLOW-LIST, NOT DENY-LIST
 *
 * The first cut of this rejected a list of dangerous schemes. That is the
 * wrong shape: a missed case is a live XSS rather than a cosmetic bug, and the
 * misses are the ones that survive review --
 *
 *   JaVaScRiPt:alert(1)        case variation
 *   java<TAB>script:alert(1)   browsers strip control characters BEFORE
 *   java<LF>script:alert(1)    resolving the scheme, so these navigate
 *   <SOH>javascript:alert(1)   leading control character, same reason
 *     javascript:alert(1)      leading whitespace
 *   data:text/html;base64,...  a different scheme you also had to remember
 *   vbscript:alert(1)          and another
 *
 * So the scheme is RESOLVED the way a browser resolves it -- control
 * characters and whitespace removed, lowercased -- and then required to be one
 * of three. Anything unrecognised is refused by default, which is the only
 * rule that stays correct as new schemes are invented.
 *
 * WHY IT DOES NOT SIMPLY REQUIRE http(s)
 *
 * The shipped seed contains `{ name: 'Twitter', url: '#' }` placeholders, and
 * relative links are legitimate. A naive allow-list would blank both, swapping
 * an XSS hole for silent data loss. Values that carry no scheme at all -- '',
 * '#', '#anchor', '/about' -- are therefore permitted explicitly: they cannot
 * name a scheme, so they cannot name a dangerous one.
 *
 * WHY REJECTION YIELDS '#' RATHER THAN ''
 *
 * '#' is the same inert placeholder the seed already uses. Blanking would make
 * the row vanish from the page, which reads as "my link was deleted" and sends
 * the author looking for a data-loss bug instead of a bad URL.
 *
 * APPLIED ON READ AS WELL AS ON WRITE
 *
 * Sanitising on write does nothing for rows already in content.json, and a
 * stored-XSS fix whose whole premise is "the dangerous value may already be
 * stored" cannot be write-only. app.js runs every href through this at the
 * point of interpolation, so the guard holds for existing data and for any
 * future write path that forgets.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.snfxLinkUrl = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SAFE_SCHEMES = ['http:', 'https:', 'mailto:'];
  var PLACEHOLDER = '#';

  // Matches a scheme only in the position a browser would read one.
  var SCHEME_RE = /^([a-z][a-z0-9+.\-]*):/;

  // ASCII control characters and every kind of whitespace. Removed before the
  // scheme is inspected because browsers ignore them when parsing it.
  var IGNORED_RE = /[\u0000-\u001f\u007f\s]/g;

  function isSafeScheme(scheme) {
    return SAFE_SCHEMES.indexOf(scheme) !== -1;
  }

  /**
   * The scheme a browser would resolve, lowercased and with its colon, or ''
   * for a value that names no scheme (relative paths, fragments, empties).
   */
  function resolveScheme(value) {
    var probe = String(value == null ? '' : value).replace(IGNORED_RE, '').toLowerCase();
    var match = SCHEME_RE.exec(probe);
    return match ? match[1] + ':' : '';
  }

  function isSafeLinkUrl(value) {
    var raw = String(value == null ? '' : value).trim();
    if (raw === '') return true;
    // No scheme is possible past these two: everything after the first
    // character is path or fragment.
    if (raw.charAt(0) === '#' || raw.charAt(0) === '/') return true;
    var scheme = resolveScheme(raw);
    if (scheme === '') return true;
    return isSafeScheme(scheme);
  }

  /**
   * The value if its scheme is safe, otherwise the inert placeholder.
   * Whitespace is trimmed so a stored value cannot differ from the one that
   * was checked.
   */
  function safeLinkUrl(value) {
    var raw = String(value == null ? '' : value).trim();
    if (raw === '') return '';
    return isSafeLinkUrl(raw) ? raw : PLACEHOLDER;
  }

  return {
    SAFE_SCHEMES: SAFE_SCHEMES,
    PLACEHOLDER: PLACEHOLDER,
    resolveScheme: resolveScheme,
    isSafeScheme: isSafeScheme,
    isSafeLinkUrl: isSafeLinkUrl,
    safeLinkUrl: safeLinkUrl,
  };
});
