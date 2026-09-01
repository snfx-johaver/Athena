'use strict';

/**
 * Turn a FAILED OAuth token exchange into a sentence we are willing to put on
 * the admin page.
 *
 * --- WHY THIS EXISTS ---
 * The callback's catch block used to redirect with `oauth_error=linkedin_failed`
 * and no detail, so the page said "the token exchange failed -- see the server
 * log". That is correct and useless: the single most common cause is a missing
 * or mistyped client secret, LinkedIn names it precisely (`invalid_client`), and
 * the person who needs to know is standing in front of the panel that holds the
 * field. Sending them to a log on the NAS to read a value we already have is the
 * failure mode this codebase keeps finding: a mechanism that reports honestly
 * and helps nobody.
 *
 * --- WHY NOT JUST FORWARD THE PROVIDER'S TEXT ---
 * The obvious fix -- whitelist the `error` and `error_description` FIELDS out of
 * the provider's JSON and echo them -- still ships bytes a third party chose
 * onto an authenticated admin page. The field names would be ours; the VALUES
 * would not be. That makes `textContent` on the client load-bearing: it is the
 * only thing standing between a provider (or anyone who can shape a provider's
 * response) and the DOM. It holds today, and there is a test pinning it, but a
 * guarantee that depends on one property assignment never being changed is a
 * guarantee with a maintenance cost.
 *
 * So nothing from the provider is forwarded. The error CODE is used only as a
 * lookup key against a closed set -- the six values RFC 6749 s5.2 permits -- and
 * what reaches the page is a string from the frozen table below, which we wrote.
 * A code outside the set matches nothing and the caller degrades to exactly
 * today's behaviour. `error_description` is deliberately never read at all: it
 * is free-form prose by specification, which is precisely the thing that cannot
 * be whitelisted.
 *
 * The consequence worth stating plainly: `describeTokenError` can only ever
 * return one of seven values -- the six strings below, or ''. That is an
 * identity property, not a shape property, and the tests assert it as one.
 *
 * --- WHY THE PRECONDITIONS ARE THIS FUSSY ---
 * The hazard is not a hostile provider. It is US: a TypeError in our own catch
 * block, a DNS failure, a 502 from a proxy, or a timeout all arrive at the same
 * `catch (err)` as a real rejection. If any of those could be read as a provider
 * verdict, the page would confidently name a cause that never happened -- worse
 * than "see the server log", because it sends the reader somewhere specific and
 * wrong. Hence: a marker the provider attaches only on a genuine HTTP 4xx, and
 * no string-matching on `err.message` anywhere. Prose is not evidence.
 *
 * @see social/providers/linkedinProvider.js -- attaches the marker.
 */

// RFC 6749 s5.2. This list is closed by specification: a token endpoint is not
// permitted to invent codes, so a value outside it is either a provider being
// creative or something that is not a token-endpoint error at all. Either way it
// is not something we can safely describe, so it maps to nothing.
//
// Phrasing rule: name the code, describe what the PROVIDER did, and suggest what
// to check -- never assert a cause. Providers are loose with s5.2 and LinkedIn in
// particular returns `invalid_client` for several distinct configuration
// mistakes. "LinkedIn rejected the app credentials" is true in all of them;
// "your client secret is wrong" would be a guess wearing a fact's clothes.
const TOKEN_ERROR_DESCRIPTIONS = Object.freeze({
  invalid_client:
    'LinkedIn rejected the app credentials (invalid_client). Check the Client ID and '
    + 'Client Secret above match the LinkedIn app, press Save, then Link again.',
  invalid_grant:
    'LinkedIn rejected the authorization code (invalid_grant). It expires within minutes '
    + 'and is single-use, so this usually just means Link again.',
  invalid_request:
    'LinkedIn rejected the token request as malformed (invalid_request). Check the '
    + 'Redirect URI above is character-for-character the one registered on the app.',
  unauthorized_client:
    'LinkedIn says the app is not authorised to use this grant type (unauthorized_client). '
    + 'Check the products enabled on the LinkedIn app.',
  unsupported_grant_type:
    'LinkedIn rejected the grant type (unsupported_grant_type). This is a code-level '
    + 'mismatch rather than a settings problem.',
  invalid_scope:
    'LinkedIn rejected the requested permissions (invalid_scope). Check that Sign In with '
    + 'LinkedIn and Share on LinkedIn are both added to the app.',
});

/**
 * True only for an object we can safely treat as a decoded JSON body.
 *
 * `JSON.parse` can return a string, a number, null or an array, and only a plain
 * object has the shape being tested. The prototype check rejects
 * `{"__proto__": ...}` reaching us as anything other than an own property --
 * belt and braces alongside `Object.hasOwn`, since the two guard different
 * halves of the same trick.
 */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * @param {*} err  whatever reached the callback's catch block
 * @returns {string} one of the six authored descriptions, or '' to say "I have
 *                   nothing trustworthy to add" -- which the caller must treat
 *                   as "behave exactly as before".
 *
 * Cannot throw. That is structural rather than argued, because the only caller
 * is INSIDE a catch block: an exception raised here would escape the handler and
 * turn a redirect back to the admin page into a 500 on a top-level browser
 * navigation -- the exact failure tests/social-oauth-callback.js exists to
 * prevent, reintroduced by the code meant to improve the error message. The
 * guards below already make every known input safe; the wrapper means an unknown
 * one degrades to '' instead of to a broken page.
 *
 * Not claimed: the caller's own `console.error(..., err.message)` runs first and
 * is a separate exposure. This function is not the place to fix that.
 */
function describeTokenError(err) {
  try {
    return classifyTokenError(err);
  } catch {
    return '';
  }
}

/**
 * The guards themselves, without the catch-all.
 *
 * Exported so the tests can drive them DIRECTLY. That is not incidental: while
 * writing this module, removing the isPlainObject check below was found to leave
 * the whole suite green, because a body of JSON `null` then made Object.hasOwn
 * throw and describeTokenError's catch turned the throw back into ''. Same
 * output, no failing test -- the safety net was hiding the hole it was there to
 * make survivable. Testing this function directly means every guard has to earn
 * its place on its own, and the wrapper is tested for exactly one property: that
 * it never throws.
 */
function classifyTokenError(err) {
  if (err === null || typeof err !== 'object') return '';

  // A genuine rejection BY THE PROVIDER. 5xx is a provider outage and carries no
  // verdict about our credentials; a network error, an abort or one of our own
  // exceptions never gets the marker at all and stops here.
  const status = err.httpStatus;
  if (!Number.isInteger(status) || status < 400 || status > 499) return '';

  if (typeof err.responseBody !== 'string' || err.responseBody === '') return '';

  let body;
  try {
    body = JSON.parse(err.responseBody);
  } catch {
    return '';
  }
  if (!isPlainObject(body)) return '';

  // `Object.hasOwn`, not `in`: `'toString' in {}` is true, so `in` would let
  // `{"error":"toString"}` through and then read a function off the prototype.
  // The same reasoning applies to the lookup below.
  if (!Object.hasOwn(body, 'error') || typeof body.error !== 'string') return '';

  const code = body.error;
  if (!Object.hasOwn(TOKEN_ERROR_DESCRIPTIONS, code)) return '';

  // Returned by reference from the frozen table. Nothing is concatenated here on
  // purpose: the moment this line interpolates `code`, the return value stops
  // being one of six known strings and the identity property the tests rely on
  // is gone.
  return TOKEN_ERROR_DESCRIPTIONS[code];
}

module.exports = { describeTokenError, classifyTokenError, TOKEN_ERROR_DESCRIPTIONS };
