/*
 * Inline image gallery for blog posts, shared by the server validator, the
 * public reader and the admin editor.
 *
 * WHY A GALLERY AT ALL, AND WHY IT LIVES OUT HERE
 *
 * A blog post is deliberately shaped exactly like a LinkedIn post -- picture,
 * header, text -- and server.js says so in the comment above
 * POST /api/admin/posts. That shape is not negotiable: `content` stays PLAIN
 * TEXT and keeps going through normalizeForLinkedIn(), because it is the same
 * string that gets cross-posted.
 *
 * The gallery is therefore ADDITIVE and SITE-ONLY. It lives in `metadata`
 * beside the cover, it is never spliced into `content`, and nothing that
 * composes a LinkedIn post reads it. A post with no gallery is byte-for-byte
 * the post this codebase already had.
 *
 * ONE URL RULE, NOT TWO
 *
 * server.js already had validatePostImage(): same-origin /uploads/... paths and
 * plain https: URLs only, so a stored value can never become a javascript:/data:
 * payload once it reaches an <img src>. A gallery is a list of exactly that
 * kind of value, so writing a second validator here would be writing a second
 * place for the rule to drift out of. The rule MOVED here instead --
 * server.js's validatePostImage() now delegates to normalizePostImageUrl() --
 * and the browser gets the identical function via <script>, which is the same
 * shape public/utils/linkUrl.js already uses for link hrefs.
 *
 * That matters for more than tidiness. The reader re-validates every `src`
 * client-side before it builds an <img>, exactly as app.js re-validates hrefs
 * at the point of interpolation, because a stored-XSS defence whose premise is
 * "the dangerous value may already be on disk" cannot be write-only.
 *
 * ABSENT vs CLEARED vs INVALID
 *
 * Copied deliberately from resolvePostImage() in server.js, whose comment
 * explains what it cost to learn:
 *
 *   absent   the client never mentioned `gallery`. The stored gallery must be
 *            left ALONE. dal.postMetadataPatch() patches metadata by KEY, so
 *            writing the key unconditionally would turn every omission into a
 *            deliberate wipe -- which is precisely how the cover picture used
 *            to get destroyed by callers that simply did not know about it.
 *   cleared  an empty array. Means "remove the gallery".
 *   invalid  something failed validation. REFUSED with a 400 rather than
 *            filtered down to the entries that happened to parse. Silently
 *            dropping four of eight screenshots and reporting success is the
 *            same class of bug as the silent blanking above: the author only
 *            finds out by reloading the public site.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.snfxPostGallery = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Caps. A post is an article, not a media library: the eight screenshots the
  // feature was built for sit comfortably inside this, and the ceiling keeps a
  // single metadata document from growing without bound.
  var MAX_ITEMS = 24;
  var MAX_CAPTION = 200;
  // Same clamp validatePostImage() has always applied before inspecting a URL.
  var MAX_URL = 500;

  var UPLOAD_PATH_RE = /^\/uploads\/[A-Za-z0-9._-]+$/;

  /**
   * The one image-URL rule in this codebase.
   *
   * Returns the value unchanged when it is safe to interpolate into an
   * <img src>, or '' when it is not. Callers treat '' as a refusal; they must
   * never fall back to the raw input.
   */
  function normalizePostImageUrl(url) {
    if (!url) return '';
    var str = String(url).slice(0, MAX_URL).trim();
    if (!str) return '';
    if (UPLOAD_PATH_RE.test(str)) return str;
    try {
      // URL is available in every browser this site supports and in Node.
      var parsed = new URL(str);
      if (parsed.protocol === 'https:') return str;
    } catch (err) { /* not a URL at all -- refused below */ }
    return '';
  }

  function isPostImageUrl(url) {
    return normalizePostImageUrl(url) !== '';
  }

  /**
   * Captions are plain text and stay plain text. Newlines collapse to spaces
   * so a caption can never introduce structure of its own, and the value is
   * trimmed BEFORE the length clamp so trailing whitespace cannot consume the
   * budget.
   */
  function normalizeCaption(caption) {
    if (caption === null || caption === undefined) return '';
    return String(caption)
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .slice(0, MAX_CAPTION)
      .trim();
  }

  /**
   * One gallery entry. Accepts either a bare URL string or { src, caption },
   * because the admin editor and any future importer should not have to agree
   * on a shape before either can be written.
   *
   * Returns { ok: true, value: { src, caption } } or { ok: false, reason }.
   * There is no third outcome: an entry is never partially accepted.
   */
  function normalizeEntry(entry) {
    var src, caption;
    if (typeof entry === 'string') {
      src = entry;
      caption = '';
    } else if (entry && typeof entry === 'object') {
      src = entry.src;
      caption = entry.caption;
    } else {
      return { ok: false, reason: 'not-an-entry' };
    }

    var normalizedSrc = normalizePostImageUrl(src);
    if (!normalizedSrc) return { ok: false, reason: 'bad-src' };

    return { ok: true, value: { src: normalizedSrc, caption: normalizeCaption(caption) } };
  }

  /**
   * A whole gallery. All-or-nothing: one bad entry refuses the list.
   *
   * Returns { ok: true, value: [...] } or { ok: false, reason, index }.
   */
  function normalizeGallery(list) {
    if (list === null || list === undefined) return { ok: true, value: [] };
    if (!Array.isArray(list)) return { ok: false, reason: 'not-an-array', index: -1 };
    if (list.length > MAX_ITEMS) return { ok: false, reason: 'too-many', index: MAX_ITEMS };

    var out = [];
    for (var i = 0; i < list.length; i++) {
      var entry = normalizeEntry(list[i]);
      if (!entry.ok) return { ok: false, reason: entry.reason, index: i };
      out.push(entry.value);
    }
    return { ok: true, value: out };
  }

  /**
   * Three-way intent, read off a request body. See the header.
   *
   *   { absent: true }                     leave the stored gallery alone
   *   { absent: false, value: [...] }      replace it (empty array = remove)
   *   { absent: false, invalid: true, ... } refuse the whole save
   */
  function resolveGallery(body) {
    if (!body || !Object.prototype.hasOwnProperty.call(body, 'gallery')) {
      return { absent: true };
    }
    var raw = body.gallery;
    if (raw === null || raw === undefined) return { absent: false, value: [] };
    var result = normalizeGallery(raw);
    if (!result.ok) {
      return { absent: false, invalid: true, reason: result.reason, index: result.index };
    }
    return { absent: false, value: result.value };
  }

  /**
   * What comes back OUT of storage. Stored data predates every rule above and
   * is never trusted: an entry that no longer validates is dropped on READ so
   * a value written before a rule tightened cannot reach an <img src>.
   *
   * Dropping is right here and refusing is right on write -- the difference is
   * who can still act on it. An author being told "entry 3 is invalid" can fix
   * it; a visitor cannot, and refusing to render the post at all would punish
   * them for it.
   */
  function readGallery(stored) {
    if (!Array.isArray(stored)) return [];
    var out = [];
    for (var i = 0; i < stored.length && out.length < MAX_ITEMS; i++) {
      var entry = normalizeEntry(stored[i]);
      if (entry.ok) out.push(entry.value);
    }
    return out;
  }

  return {
    MAX_ITEMS: MAX_ITEMS,
    MAX_CAPTION: MAX_CAPTION,
    MAX_URL: MAX_URL,
    normalizePostImageUrl: normalizePostImageUrl,
    isPostImageUrl: isPostImageUrl,
    normalizeCaption: normalizeCaption,
    normalizeEntry: normalizeEntry,
    normalizeGallery: normalizeGallery,
    resolveGallery: resolveGallery,
    readGallery: readGallery,
  };
});
