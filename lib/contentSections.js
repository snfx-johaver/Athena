'use strict';

/**
 * The content document's sanitisers, in one place.
 *
 * WHY THIS FILE EXISTS
 *
 * PUT /api/admin/content replaces the WHOLE document, and its sanitiser used
 * to be written inline inside that route. Adding a per-section save meant a
 * second route needed the same rules, and the cheap way to get them -- copy
 * the object literal -- produces two sanitisers that are identical on the day
 * they are written and quietly different a year later. This repo has already
 * paid for that shape twice (the session-validity rule that lived in two files
 * with two different lifetimes; the readme tree that documented a directory
 * that never existed), so the rules live here and BOTH routes call in.
 *
 * tests/content-section-save.js asserts the two paths agree, by driving a
 * fully-populated section through each and comparing the results. A copy made
 * in either route fails that test rather than drifting silently.
 *
 * ON `errors`
 *
 * Every sanitiser returns a value that is safe to store, ALWAYS -- an input it
 * dislikes is coerced, not left dangerous. What it additionally returns is a
 * list of what it had to coerce, so the HTTP layer can answer 400 instead of
 * accepting a request whose meaning it just changed. That split matters: a
 * route can be strict at the boundary while internal callers (the version
 * hash, the infra migration) still get a usable object out of legacy data on
 * disk that no request is responsible for.
 */

const crypto = require('crypto');
const sanitizeHtml = require('sanitize-html');
const socialIcons = require('./socialIcons');
const { imageUrl, sanitizeSiteMetadata } = require('./siteMetadata');
const navigationImages = require('../public/utils/navigationImages');
const communication = require('../public/js/communication/config');

const MAX_SECTIONS = 30;
const MAX_SOCIALS = 10;
const MAX_INFRA_LINKS = 50;
const DEFAULT_INFRA_ICON = '\u2795';

// Counted in code points. Four UTF-16 units used to be the limit, which is
// narrower than a single 🖥️ plus its variation selector and cuts a ZWJ
// sequence in half; eight code points holds a person-plus-object emoji whole.
const MAX_INFRA_ICON_CODE_POINTS = 8;

/**
 * Clamp a string to `limit` CODE POINTS, never splitting a surrogate pair.
 *
 * `Array.from` iterates code points rather than UTF-16 units, so an astral
 * character is kept or dropped whole. A half-dropped one is worse than either:
 * a lone surrogate is not valid UTF-8, so it survives in memory, reaches disk
 * through JSON.stringify, and shows up as a replacement character on the page.
 */
function clampCodePoints(value, limit) {
  const points = Array.from(String(value));
  return points.length <= limit ? points.join('') : points.slice(0, limit).join('');
}

// Every key sanitizeSection can emit. The merge below uses this as its
// allowlist, so a field that is not named here cannot be introduced into
// content.json by a partial update either.
const SECTION_KEYS = [
  'id', 'label', 'visible', 'authOnly', 'sortOrder', 'template',
  'title', 'body', 'email', 'socials', 'links', 'photo', 'photoAlt', 'roles', 'company', 'navImage',
];

// What a per-section PATCH may carry.
//
// `id` is excluded because the URL names the section and a body that disagreed
// would be an invitation to write one section's content over another's.
//
// `sortOrder` is excluded because it is not a property of a section at all --
// it only means something RELATIVE TO ITS SIBLINGS, and a request that can see
// exactly one section cannot have an opinion about the order of the rest.
// Letting it through would make "save this section" able to reshuffle the nav.
// Ordering stays with the Page Manager and the whole-document save.
const PATCHABLE_SECTION_KEYS = SECTION_KEYS.filter(k => k !== 'id' && k !== 'sortOrder');

// --- SECURITY: schemes that may appear in a stored link.
//
// The infra sanitiser has always required http(s), but the contact socials
// sanitiser never checked at all, and app.js interpolates the value straight
// into `href="..."`. escapeHtml stops the attribute being broken out of; it
// does NOT stop `javascript:` from being a working href. Since the contact
// section is public, that made a stored social link an unauthenticated-execute
// XSS: admin session to plant, every visitor to run.
//
// The rule is an ALLOW-list on the resolved scheme, and lives in
// lib/linkUrl.js so the renderer applies exactly the same one -- see that file
// for why a deny-list was the wrong shape and how the seed's `url: '#'`
// placeholders are kept working. Rejection degrades to '#' rather than ''.
//
// Note the infra sanitiser below keeps its own stricter `^https?://` rule. It
// is already an allow-list, infra links are always absolute, and loosening it
// to accept fragments would let a malformed row start rendering on the page
// where today it is dropped.
const linkUrl = require('./linkUrl');

const SAFE_LINK_SCHEMES = new Set(linkUrl.SAFE_SCHEMES);
const sanitizeLinkUrl = linkUrl.safeLinkUrl;

const HTML_TAGS = [...sanitizeHtml.defaults.allowedTags, 'img'];
const HTML_COLORS = [/^#[\da-f]{3,8}$/i, /^rgba?\([\d.,% /]+\)$/i, /^[a-z]+$/i, /^var\(--[a-z\d-]+\)$/i];
const HTML_OPTIONS = {
  allowedTags: HTML_TAGS,
  allowedAttributes: {
    '*': ['class', 'style', 'title', 'lang', 'dir', 'role', 'aria-*'],
    a: ['href', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height', 'loading'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['http', 'https'] },
  allowedStyles: {
    '*': {
      color: HTML_COLORS,
      'background-color': HTML_COLORS,
      'font-family': [/^[a-z\d\s"',_-]+$/i],
      'font-size': [/^\d+(?:\.\d+)?(?:px|em|rem|%)$/],
      'font-weight': [/^(?:normal|bold|[1-9]00)$/],
      'font-style': [/^(?:normal|italic|oblique)$/],
      'text-align': [/^(?:left|right|center|justify)$/],
      'text-decoration': [/^(?:none|underline|line-through)(?:\s+(?:underline|line-through))*$/],
    },
  },
};
const HTML_TAG_SET = new Set(HTML_TAGS);
// Version reads reuse the same editor fields; bound both raw and normalized forms.
const htmlCache = new Map();
const HTML_CACHE_LIMIT = MAX_SECTIONS * 4 + 8;

function sanitizeRichText(value, field, errors) {
  const input = String(value || '');
  let result = htmlCache.get(input);
  if (!result) {
    let unsafe = false;
    let html = input;
    if (/[<&]/.test(input)) {
      const originalAttributes = new WeakMap();
      html = sanitizeHtml(input, {
        ...HTML_OPTIONS,
        onOpenTag(name, attributes) {
          if (!HTML_TAG_SET.has(name)) unsafe = true;
          originalAttributes.set(attributes, Object.keys(attributes).filter(key => attributes[key].trim()));
        },
        exclusiveFilter(frame) {
          const original = originalAttributes.get(frame.attribs) || [];
          if (original.some(name => !Object.hasOwn(frame.attribs, name))) unsafe = true;
          return false;
        },
      });
      if (!unsafe) {
        // Compare normalized markup, not raw strings: valid Quill styles/quotes
        // may serialize differently without losing any formatting.
        const normalized = sanitizeHtml(input, {
          allowedTags: false,
          allowedAttributes: false,
          allowedSchemes: HTML_OPTIONS.allowedSchemes,
          allowedSchemesByTag: HTML_OPTIONS.allowedSchemesByTag,
          allowVulnerableTags: true,
        });
        unsafe = normalized !== html;
      }
    }
    result = { html, unsafe };
    htmlCache.set(input, result);
    if (!unsafe && html !== input) htmlCache.set(html, { html, unsafe: false });
    while (htmlCache.size > HTML_CACHE_LIMIT) htmlCache.delete(htmlCache.keys().next().value);
  }
  if (result.unsafe) errors.push({ field, message: 'Executable or unsupported rich-text HTML is not allowed' });
  return result.html;
}

function sanitizeStoredHtml(content) {
  const errors = [];
  if (!content || typeof content !== 'object' || Array.isArray(content)) return { content, errors };
  const clean = { ...content };
  if (content.hero && typeof content.hero === 'object' && !Array.isArray(content.hero)) {
    clean.hero = { ...content.hero };
    for (const key of ['mainTitle', 'title', 'subtitle']) {
      if (Object.hasOwn(content.hero, key)) {
        clean.hero[key] = sanitizeRichText(content.hero[key], `hero.${key}`, errors);
      }
    }
  }
  if (Array.isArray(content.sections)) {
    clean.sections = content.sections.map((section, index) => {
      if (!section || typeof section !== 'object' || Array.isArray(section)) return section;
      const safe = { ...section };
      for (const key of ['title', 'body']) {
        if (Object.hasOwn(section, key)) {
          safe[key] = sanitizeRichText(section[key], `sections[${index}].${key}`, errors);
        }
      }
      return safe;
    });
  }
  return { content: clean, errors };
}

/**
 * Infra/system links: `{name, url, icon}`.
 *
 * Shared with PUT /api/admin/settings, which sanitised settings.infraLinks
 * with its own inline copy of these rules until the links moved into the
 * content document. Both call here now, so the storage move cannot change what
 * a link is allowed to be.
 *
 * The icon is FREE TEXT (an emoji), unlike a contact social's icon, which is a
 * key into a fixed SVG set. That difference is deliberate and is not a
 * candidate for harmonising: an infra icon is decoration typed by the one
 * person who administers the box, while a social icon selects markup that gets
 * injected into the page.
 *
 * The icon clamp counts CODE POINTS, not UTF-16 units. `String#slice(0, 4)`
 * cuts a ZWJ emoji in half -- `👨‍💻` is five units, so it came back as
 * `👨‍\ud83d`, a lone surrogate that renders as a replacement character and is
 * not representable in UTF-8. That was survivable while these links only ever
 * passed through the settings route on save; now that a migration rewrites
 * every stored link through here, a clamp that mangles input would corrupt data
 * nobody asked to change. The limit is stated in code points and sized for a
 * ZWJ sequence rather than a single glyph.
 */
function sanitizeInfraLinks(links) {
  if (!Array.isArray(links)) return [];
  return links.slice(0, MAX_INFRA_LINKS).map(raw => {
    const link = raw && typeof raw === 'object' ? raw : {};
    // --- SECURITY: Validate infra link URLs — allow only http(s) ---
    // Deliberately stricter than the contact sanitiser's allow-list: these have
    // always been absolute http(s) URLs, and loosening the rule here would let
    // malformed rows start rendering rather than staying blank. Plain `http:`
    // is required, not merely tolerated -- the live panel points at LAN
    // addresses like `http://192.168.1.2:8002`, which have no certificate.
    let url = String(link.url || '').slice(0, 200);
    if (url && !/^https?:\/\//i.test(url)) url = '';
    return {
      name: String(link.name || '').slice(0, 50),
      url,
      icon: clampCodePoints(String(link.icon || DEFAULT_INFRA_ICON), MAX_INFRA_ICON_CODE_POINTS),
    };
  });
}

/**
 * Contact social links: `{name, url, icon}`.
 *
 * `icon` names an entry in the shared SVG set, or 'auto' to keep deriving it
 * from the name and URL the way the site always has. Absent reads as 'auto',
 * so every row stored before this field existed renders unchanged.
 *
 * A value outside the set is coerced to 'auto' AND reported. The route turns
 * the report into a 400: the one outcome ruled out is the old behaviour, where
 * the field vanished between the request and the disk and the author found out
 * by reloading.
 */
function sanitizeSocials(socials, pathPrefix) {
  const errors = [];
  if (!Array.isArray(socials)) return { socials: [], errors };
  const cleaned = socials.slice(0, MAX_SOCIALS).map((raw, i) => {
    const soc = raw && typeof raw === 'object' ? raw : {};
    let icon = socialIcons.AUTO;
    if (soc.icon !== undefined && soc.icon !== null && soc.icon !== '') {
      if (socialIcons.isIconChoice(soc.icon)) {
        icon = soc.icon;
      } else {
        errors.push({
          field: `${pathPrefix}socials[${i}].icon`,
          value: String(soc.icon).slice(0, 50),
          allowed: socialIcons.ICON_CHOICES,
        });
      }
    }
    return {
      name: String(soc.name || '').slice(0, 50),
      url: sanitizeLinkUrl(soc.url).slice(0, 200),
      icon,
    };
  });
  return { socials: cleaned, errors };
}

/**
 * One section of the content document.
 *
 * `index` supplies the sortOrder fallback for a section that arrives without a
 * numeric one, matching the position it occupies in the submitted array.
 */
function sanitizeSection(raw, index) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const id = String(s.id || '').slice(0, 50).replace(/[^a-z0-9_-]/gi, '');
  const template = communication.templates.includes(s.template)
    ? s.template : String(s.template || 'text').slice(0, 20);
  const rawLabel = String(s.label || '').slice(0, 50);
  const errors = [];
  const section = {
    id,
    label: rawLabel,
    visible: !!s.visible,
    // Normally the operator's choice. For private topology and household
    // templates it is forced HERE rather than in the admin UI on purpose.
    //
    // The admin page also disables its lock button for this template, but that
    // is a courtesy to the person using the screen, not a control. Anything
    // that can PUT the content document can send `authOnly: false` — a curl,
    // a stale tab, a future bulk-edit endpoint, a restored backup written by
    // an older build. A UI-only guard protects against none of those.
    //
    // What that section publishes if it ever renders anonymously is the full
    // internal topology: both hosts, the container inventory, every internal
    // port, and the wiring diagrams that label their boxes with host
    // addresses. There is no partial or redacted public rendering of it, so
    // there is no setting worth honouring here. The value is not clamped on
    // the way out either — it is clamped on the way IN, so the stored document
    // is correct at rest and a reader that forgets to re-clamp cannot be
    // wrong.
    authOnly: ['architecture', 'heart', 'forge', ...communication.templates].includes(template) ? true : !!s.authOnly,
    sortOrder: typeof s.sortOrder === 'number' ? s.sortOrder : index,
    template,
    title: sanitizeRichText(String(s.title || '').slice(0, 500), 'title', errors),
    body: sanitizeRichText(String(s.body || '').slice(0, 50000), 'body', errors),
  };
  if (s.navImage !== undefined) {
    if (navigationImages.valid(s.navImage)) section.navImage = s.navImage;
    else errors.push({ field: 'navImage', message: 'Choose a menu image from /images/agents/, or remove the image' });
  }
  if (s.photo !== undefined) {
    try { section.photo = imageUrl(s.photo); }
    catch (error) { errors.push({ field: 'photo', message: error.message }); }
  }
  if (s.photoAlt !== undefined) section.photoAlt = String(s.photoAlt || '').slice(0, 200);
  if (s.company !== undefined) section.company = String(s.company || '').slice(0, 200);
  if (s.roles !== undefined) {
    if (!Array.isArray(s.roles) || s.roles.length > 10 || s.roles.some(role => typeof role !== 'string' || role.length > 80)) {
      errors.push({ field: 'roles', message: 'Roles must be at most ten labels of up to 80 characters' });
    } else section.roles = s.roles.map(role => role.trim()).filter(Boolean);
  }
  // Template-specific fields. Emitted only when the caller mentioned them, so
  // a section that has never had an email does not acquire an empty one.
  if (s.email !== undefined) {
    section.email = String(s.email || '').slice(0, 100);
  }
  if (Array.isArray(s.socials)) {
    const result = sanitizeSocials(s.socials, `sections[${index}].`);
    section.socials = result.socials;
    for (const err of result.errors) errors.push(err);
  }
  // The Systems links. They live in the content document as of the infra move;
  // without this branch the first whole-document save after the migration
  // would drop them, which is the migration failing in the least visible way
  // available to it.
  if (Array.isArray(s.links)) {
    section.links = sanitizeInfraLinks(s.links);
  }
  return { section, errors };
}

/** The whole document: `{hero, sections}`. */
function sanitizeContent(body, previous = {}) {
  const raw = body && typeof body === 'object' ? body : {};
  const hero = raw.hero && typeof raw.hero === 'object' ? raw.hero : {};
  const errors = [];
  const content = {
    hero: {
      mainTitle: sanitizeRichText(hero.mainTitle, 'hero.mainTitle', errors),
      title: sanitizeRichText(hero.title, 'hero.title', errors),
      subtitle: sanitizeRichText(hero.subtitle, 'hero.subtitle', errors),
    },
    sections: [],
  };
  if (Object.hasOwn(raw, 'seo')) {
    try { content.seo = sanitizeSiteMetadata(raw.seo); }
    catch (error) { errors.push({ field: 'seo', message: error.message }); }
  } else if (previous.seo) content.seo = structuredClone(previous.seo);
  if (Array.isArray(raw.sections)) {
    content.sections = raw.sections.slice(0, MAX_SECTIONS).map((s, i) => {
      const supplied = s && typeof s === 'object' ? { ...s } : {};
      const stored = Array.isArray(previous.sections) ? previous.sections.find(section => section.id === supplied.id) : null;
      for (const key of ['photo', 'photoAlt', 'roles', 'company', 'navImage']) {
        if (!Object.hasOwn(supplied, key) && stored && Object.hasOwn(stored, key)) supplied[key] = stored[key];
      }
      const result = sanitizeSection(supplied, i);
      for (const err of result.errors) errors.push(err);
      return result.section;
    });
  }
  return { content, errors };
}

/**
 * Fold a partial section update onto the stored section.
 *
 * ABSENT MEANS UNCHANGED. This is the whole reason the per-section route is
 * safe to point at a form that shows six of a section's eleven fields: the
 * whole-document sanitiser reads absent as EMPTY (correct for a full replace,
 * and why admin.js has to carry hidden fields through by hand), and reusing
 * that reading for a partial update would blank `authOnly` on every section
 * whose editor block has no Admin checkbox.
 *
 * The merged object is then handed to the ONE sanitiser above, so a patched
 * field is validated by exactly the same rules as a fully-submitted one.
 */
function mergeSectionPatch(stored, patch) {
  const base = stored && typeof stored === 'object' ? stored : {};
  const incoming = patch && typeof patch === 'object' ? patch : {};
  const merged = {};
  for (const key of SECTION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(base, key)) merged[key] = base[key];
  }
  for (const key of PATCHABLE_SECTION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(incoming, key)) merged[key] = incoming[key];
  }
  return merged;
}

/**
 * An opaque version token for one section, used for optimistic concurrency.
 *
 * It is a hash of the SANITISED section rather than a counter or a timestamp,
 * which buys three things:
 *
 *   - nothing has to be stamped on write, so no migration and no new field;
 *   - a save that rewrites a section to the identical bytes does not invalidate
 *     anyone's token, so "Save All Content" does not spray spurious conflicts
 *     over an editor that is still in agreement with the disk;
 *   - it is computed from what is actually stored, so it cannot claim a section
 *     is unchanged when it is.
 *
 * Sanitising first is what makes it deterministic: legacy sections on disk
 * carry whatever key order and stray fields history gave them, and hashing
 * those directly would produce a token that changes when nothing has.
 */
function sectionVersion(section, index) {
  const clean = sanitizeSection(section, typeof index === 'number' ? index : 0).section;
  return crypto.createHash('sha256').update(JSON.stringify(clean)).digest('hex').slice(0, 16);
}

/**
 * `{ id: version }` for a whole document, for the editor to hold on to.
 *
 * Accepts either the content document or a bare sections array. Not liberality
 * for its own sake: the wrong shape used to return `{}`, and an empty map is
 * indistinguishable from "a document with no sections". The editor would then
 * hold no tokens, every per-section save would 428, and the failure would look
 * like a broken button rather than a mis-typed call.
 */
function sectionVersions(content) {
  const out = {};
  const sections = Array.isArray(content)
    ? content
    : (content && Array.isArray(content.sections) ? content.sections : []);
  sections.forEach((s, i) => {
    if (s && typeof s === 'object' && s.id) out[String(s.id)] = sectionVersion(s, i);
  });
  return out;
}

module.exports = {
  MAX_SECTIONS,
  MAX_SOCIALS,
  MAX_INFRA_LINKS,
  MAX_INFRA_ICON_CODE_POINTS,
  DEFAULT_INFRA_ICON,
  SECTION_KEYS,
  PATCHABLE_SECTION_KEYS,
  SAFE_LINK_SCHEMES,
  sanitizeLinkUrl,
  sanitizeInfraLinks,
  sanitizeSocials,
  sanitizeSection,
  sanitizeContent,
  sanitizeStoredHtml,
  mergeSectionPatch,
  sectionVersion,
  sectionVersions,
};
