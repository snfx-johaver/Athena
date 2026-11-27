'use strict';

// SHORT LINKS -- slug rules, reserved-name derivation and target-URL safety.
//
// This lives in lib/ rather than in server.js for two reasons: server.js is
// being edited by several parallel branches and a tight diff there is worth
// having, and every rule below needs to be reachable from a test without
// standing up the whole app.
//
// --- SECURITY: the route this feeds, GET /:slug, is the highest-risk route
// shape in this codebase. It sits at the root, in front of every other root
// path and in front of the 404 handler -- and that handler has already carried
// a soft-404 bug (see the long comment at the final app.use in server.js). The
// three things keeping it safe are: it is mounted last, the slug charset is
// strict, and the reserved list below is DERIVED rather than guessed. ---

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// --- Slug charset ---------------------------------------------------------
//
// Must start alphanumeric, then alphanumerics, hyphen and underscore, 1-64
// characters.
//
// No dot, deliberately. The final 404 handler branches on
// `path.extname(req.path)` to decide between an empty-bodied 404 and 404.html,
// and every reserved *file* under public/ (index.html, robots.txt, 404.html,
// auth-redirect.html, sitemap.xml) contains one. Banning the dot means a slug
// can never be spelled like a file, which removes a whole class of collision
// before the reserved list is even consulted.
//
// No slash: a slug is one path segment. No unicode: lookalike characters would
// let two visually identical slugs coexist.
const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const SLUG_RULE_TEXT =
  'Use 1-64 characters: letters, numbers, hyphen or underscore, starting with a letter or number.';

// --- Root routes registered in server.js ----------------------------------
//
// Every non-/api path registered at the root of the app, plus 'api' itself.
// Kept as a literal because reading and parsing server.js at runtime, in
// production, to decide whether a redirect is safe would be a far more fragile
// thing than a list.
//
// It is not left to drift, though: tests/shortlink-slug-safety.js parses the
// real app.<method>('/...') registrations out of server.js and asserts this
// list covers every one of them -- and asserts its own parse matched something
// first, because an empty parse and a clean route table look identical from the
// outside. Add a root route without adding it here and that test goes red.
const ROOT_ROUTES = Object.freeze([
  'api',
  'vendor',
  'sitemap.xml',
  'robots.txt',
  'myspace',
  'admin',
  'tubeqr',
  'social',
]);

// Sentinels that must survive the derivation. These are load-bearing: 'admin'
// is the admin panel, 'css' and 'js' are the asset trees the whole site depends
// on. If a derivation cannot see them it did not work, whatever it returned.
const DERIVATION_SENTINELS = Object.freeze(['admin', 'css', 'js']);

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

/**
 * Build the reserved-slug set: everything at the top level of public/ (so a
 * slug can never be spelled like a served directory or file) unioned with the
 * root route table.
 *
 * Note that express.static is mounted ahead of every route in server.js, so a
 * slug could not actually shadow a static file even if this missed one -- the
 * static handler answers first. The public/ half of this is therefore belt to
 * the static mount's braces, and it is worth having because it makes the
 * failure a clear "that name is reserved" at creation time rather than a link
 * that silently never resolves.
 *
 * @throws if the derivation produced nothing, or lost a sentinel.
 */
function buildReservedSlugs(publicDir = PUBLIC_DIR) {
  const reserved = new Set(ROOT_ROUTES.map((r) => r.toLowerCase()));

  let entries = [];
  try {
    entries = fs.readdirSync(publicDir);
  } catch (err) {
    // Fall through to the assertion below, which produces a far more useful
    // message than a bare ENOENT would.
    entries = [];
  }

  for (const name of entries) {
    const lower = String(name).toLowerCase();
    reserved.add(lower);
    // A directory called 'models-alternative' should also reserve nothing else,
    // but a FILE called 'index.html' should additionally reserve 'index' -- a
    // slug cannot contain a dot, so the bare stem is the only spelling that
    // could ever reach the route.
    const stem = lower.replace(/\.[^.]+$/, '');
    if (stem && stem !== lower) reserved.add(stem);
  }

  // --- The vacuity check. ---
  //
  // An empty reserved set built from a wrong path and an empty reserved set
  // built from a clean route table are indistinguishable from the outside, and
  // the first one is a live site-wide shadowing hazard rather than merely a red
  // test: it would let /:slug claim /admin.
  //
  // So this fails CLOSED and LOUD, at startup, which is the opposite of how the
  // rest of this feature behaves -- every other failure path here 404s quietly,
  // because a broken shortener must not take the site down. A missing reserved
  // list is the one condition where continuing is worse than not booting.
  if (reserved.size === 0) {
    throw new Error('[shortLinks] Reserved-slug derivation produced an empty set; refusing to start.');
  }
  const missing = DERIVATION_SENTINELS.filter((s) => !reserved.has(s));
  if (missing.length) {
    throw new Error(
      `[shortLinks] Reserved-slug derivation lost sentinel(s): ${missing.join(', ')}. ` +
      `Read ${entries.length} entries from ${publicDir}. Refusing to start.`
    );
  }

  return reserved;
}

const RESERVED_SLUGS = buildReservedSlugs();

function isReservedSlug(slug) {
  return RESERVED_SLUGS.has(String(slug || '').toLowerCase());
}

/**
 * Validate a slug a human asked for. Returns { slug } or { error }.
 *
 * This REJECTS; it does not normalise. frostSlug() in server.js coerces -- it
 * lowercases and strips illegal characters -- which is right for an inbound
 * Frost board whose slug is machine-derived, and wrong here. Silently turning
 * a requested "My Link!" into "my-link" would hand the admin a URL that is not
 * the one they asked for, and they would find out by sending it to someone.
 */
function validateSlug(raw) {
  const slug = typeof raw === 'string' ? raw.trim() : '';
  if (!slug) return { error: 'Slug is required.' };
  if (!SLUG_PATTERN.test(slug)) return { error: `Invalid slug. ${SLUG_RULE_TEXT}` };
  if (isReservedSlug(slug)) {
    return { error: `"${slug}" is reserved by the site and cannot be used as a short link.` };
  }
  return { slug };
}

// --- Target URL safety ----------------------------------------------------
//
// Neither existing helper fits, and both were considered:
//
//   lib/frostMarkdown.js safeUrl()  -- permits mailto: and relative same-site
//     paths. A short link must target neither.
//   lib/canonicalHost.js canonicalTargetFor() -- deliberately same-origin only;
//     it DISCARDS absolute URLs. That is exactly backwards for a shortener,
//     whose entire purpose is an external absolute target.
//
// So this is its own validator. It parses rather than pattern-matches, because
// the WHATWG parser settles protocol-relative //evil.com, the backslash variant
// /\evil.com, and obfuscated scheme spellings in one step -- see the payload
// list in the block comment at lib/canonicalHost.js's ORIGIN_FORM, which
// documents these against the same class of bug.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function validateTargetUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return { error: 'Destination URL is required.' };

  // Checked before parsing: the URL parser strips tabs and newlines rather than
  // rejecting them, so an embedded CR/LF would survive as a silently different
  // URL. A CR/LF reaching the Location header is a response-splitting attempt.
  if (CONTROL_CHARS.test(value)) {
    return { error: 'Destination URL must not contain control characters.' };
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch (err) {
    // No base is passed on purpose. Without one, "//evil.com", "/path" and
    // "evil.com" all fail to parse, so a relative or protocol-relative target
    // is rejected here rather than being resolved against something.
    return { error: 'Destination must be a full URL starting with http:// or https://' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: 'Destination must use http:// or https:// only.' };
  }
  if (!parsed.hostname) {
    return { error: 'Destination URL must include a hostname.' };
  }

  return { url: parsed.href };
}

// --- Slug generation ------------------------------------------------------
//
// Ambiguity removed on purpose: no 0/O, no 1/l/I. These slugs get read aloud,
// written down and retyped, and a link that fails because someone heard an O
// for a zero is a link that does not work.
const GENERATOR_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const GENERATED_SLUG_LENGTH = 7;

/**
 * Generate a random slug. Rejection-sampled so every character is uniform --
 * a plain byte % alphabet.length would bias the first few characters.
 *
 * The result is NOT trusted on its way back in: the create path validates a
 * generated slug through exactly the same validateSlug() a typed one goes
 * through. A generator that skipped the reserved check would be the easiest
 * imaginable way to reintroduce the shadowing bug this module exists to stop.
 */
function generateSlug(length = GENERATED_SLUG_LENGTH) {
  const n = GENERATOR_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = '';
  while (out.length < length) {
    for (const byte of crypto.randomBytes(length * 2)) {
      if (byte >= limit) continue;
      out += GENERATOR_ALPHABET[byte % n];
      if (out.length === length) break;
    }
  }
  return out;
}

// --- The redirect handler -------------------------------------------------
//
// --- SECURITY: THE POSITION OF THIS HANDLER IS LOAD-BEARING. It is mounted at
// GET /:slug, which is a root-level catch-all sitting in front of every other
// root path and in front of the 404 handler -- and that handler has already
// carried a soft-404 bug in this repo's history. It MUST be mounted last, after
// every real route and after express.static. ---
//
// It is a factory taking its dependencies rather than requiring them, so a test
// can drive the REAL handler over real HTTP with a synthetic store instead of
// re-implementing the logic in a replica and then testing the replica.
//
// Every miss calls next(), which lands on the app's real 404 handler. This
// handler never sends a 200 and never sends the homepage.
function createRedirectHandler({ dal, logger }) {
  return async function shortLinkRedirect(req, res, next) {
    const raw = req.params.slug;

    // Cheap rejections first, and all of them fall through to the real 404
    // rather than answering here. A malformed or reserved slug is not a short
    // link that is missing -- it is a path this route must not claim at all.
    if (!SLUG_PATTERN.test(raw) || isReservedSlug(raw)) return next();

    // --- The store being down must not become a 500 and must not become the
    // homepage. An unreachable database means "this is not a short link I can
    // resolve", and the honest answer is the same 404 any unknown path gets. ---
    if (!dal.pgAvailable) return next();

    let link;
    try {
      link = await dal.shortLinks.getBySlug(raw);
    } catch (err) {
      logger.error('app', 'Short link lookup failed', { slug: raw, message: err.message }, req.ip);
      return next();
    }

    if (!link || !link.enabled) return next();

    // --- Hit counting is BEST-EFFORT and deliberately not awaited. ---
    // A shortener that stopped redirecting because its analytics write failed
    // would be a self-inflicted outage. The failure is logged and swallowed; it
    // never reaches the visitor and never delays the redirect. The increment
    // happens in SQL (see dal.shortLinks.recordHit) so concurrent hits cannot
    // lose counts.
    Promise.resolve(dal.shortLinks.recordHit(link.id)).catch((err) => {
      logger.warn('app', 'Short link hit count write failed', { slug: raw, message: err.message }, req.ip);
    });

    // --- 302, NOT 301, and this is settled. ---
    // lib/canonicalHost.js argues for 301/308 and against 302 -- correctly, for
    // ITS case: the canonical host is a permanent fact. A short link is the
    // opposite. It is mutable by design, and a 301 is cached by browsers that
    // cannot be reached to invalidate it, so editing or deleting a link would
    // silently keep working for everyone who had already followed it. The edit
    // and delete features would not actually work. no-store says the same to
    // any cache in between.
    res.set('Cache-Control', 'no-store');
    res.redirect(302, link.target_url);
  };
}

module.exports = {
  SLUG_PATTERN,
  SLUG_RULE_TEXT,
  ROOT_ROUTES,
  DERIVATION_SENTINELS,
  RESERVED_SLUGS,
  buildReservedSlugs,
  isReservedSlug,
  validateSlug,
  validateTargetUrl,
  generateSlug,
  GENERATOR_ALPHABET,
  createRedirectHandler,
};
