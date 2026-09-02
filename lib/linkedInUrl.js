'use strict';

/**
 * ONE definition of "a LinkedIn URL this site is willing to store", plus the
 * conversion from the id LinkedIn's API hands back into a URL of that shape.
 *
 * WHY THIS IS A MODULE AND NOT A FUNCTION IN server.js.
 *
 * `validateLinkedInUrl` lived in server.js and was applied on exactly one path:
 * the admin post editor. `social/router.js` writes to the SAME `blog_posts`
 * rows from the scheduler and had no equivalent check at all, and the publish
 * worker now writes that column too. Three writers, one column, one rule -- so
 * the rule lives in one place. A lifted copy is worse than no check, because
 * copies drift silently and the drift only shows up as data that one path
 * accepts and another later blanks.
 *
 * THE SILENT-DROP TRAP. `validateLinkedInUrl` returns '' rather than throwing
 * for anything that is not an https linkedin.com URL. That is deliberate -- a
 * bad paste should not fail the save -- but it means a value that is *nearly*
 * right is discarded with no signal. A bare `urn:li:share:123` is exactly such
 * a value: meaningful, resolvable, and rejected. So a URN must be converted to
 * a URL BEFORE it goes near the validator, which is what `linkedInUrlFromUrn`
 * is for. Writing a raw URN into `blog_posts.linkedin_url` would survive until
 * the next admin save of that post and then vanish without a trace.
 *
 * The client half of this round trip is `linkedInEmbedUrl()` in
 * public/js/app.js, which parses a stored URL back into an /embed/feed/update/
 * iframe src. It is deliberately NOT this module: it is browser code with no
 * `require`, and it is defensive against values this module would never emit.
 * The shapes are kept compatible -- `linkedInUrlFromUrn` emits the
 * /feed/update/<urn> form that `linkedInEmbedUrl` already parses -- and
 * tests/linkedin-url-shared.js asserts that round trip against the real
 * shipped function rather than trusting the comment.
 */

// LinkedIn does NOT resolve `urn:li:ugcpost:...`. The type is matched
// case-insensitively so a provider that lower-cases its headers still links,
// but it is always EMITTED in the casing LinkedIn accepts.
const CANONICAL_URN_TYPES = { activity: 'activity', share: 'share', ugcpost: 'ugcPost' };

// Anchored, and the id is digits only. An unanchored pattern would happily
// pull a URN out of an error message or an arbitrary URL and launder it into a
// linkedin.com link.
const URN_PATTERN = /^urn:li:(activity|share|ugcPost):(\d+)$/i;

const FEED_UPDATE_PREFIX = 'https://www.linkedin.com/feed/update/';

// --- SECURITY: Validate LinkedIn URLs — only allow linkedin.com origins ---
function validateLinkedInUrl(url) {
  if (!url) return '';
  const str = String(url).slice(0, 500).trim();
  if (!str) return '';
  try {
    const parsed = new URL(str);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.hostname === 'www.linkedin.com' || parsed.hostname === 'linkedin.com') {
      return str;
    }
  } catch {}
  return '';
}

/**
 * `urn:li:share:7501034244648062976` -> the canonical public URL for it.
 *
 * That URN is what LinkedIn returns in the `x-restli-id` response header when
 * a post is created (verified against production, 2026-09-02). Anything that
 * is not exactly a URN -- including the `location` header, an error string, or
 * a URL that merely CONTAINS a URN -- yields '' and is skipped by the caller.
 * Refusing to guess is the whole point: the alternative is writing a link that
 * 404s into a column the reader renders as an iframe.
 */
function linkedInUrlFromUrn(urn) {
  if (!urn) return '';
  const match = URN_PATTERN.exec(String(urn).slice(0, 500).trim());
  if (!match) return '';
  const type = CANONICAL_URN_TYPES[match[1].toLowerCase()];
  if (!type) return '';
  return FEED_UPDATE_PREFIX + 'urn:li:' + type + ':' + match[2];
}

module.exports = {
  validateLinkedInUrl,
  linkedInUrlFromUrn,
  CANONICAL_URN_TYPES,
  FEED_UPDATE_PREFIX,
};
