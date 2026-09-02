// Regression probe for the blog reader's INLINE IMAGE GALLERY.
//
// WHAT THIS FEATURE IS ALLOWED TO BE
//
// server.js says it in the comment above POST /api/admin/posts, and
// tests/linkedin-post-shape.js already guards it:
//
//     "A post carries exactly what a LinkedIn post carries: picture, header
//      (`title`, which becomes the first line of the LinkedIn text) and text."
//
// A gallery is not part of that shape. It is therefore ADDITIVE and SITE-ONLY:
// it lives in the `metadata` jsonb beside the cover, `content` stays plain text
// and keeps going through normalizeForLinkedIn(), and nothing that composes a
// LinkedIn post reads it. The load-bearing claims are:
//
//   1. a post with no gallery renders EXACTLY as it did before this existed;
//   2. the LinkedIn cross-post payload is unchanged by a gallery;
//   3. no post field reaches innerHTML in the new render path.
//
// Each of those is asserted here rather than asserted in a commit message.
//
// THE STORAGE HALF is the absent/cleared/invalid distinction that server.js
// documents at length above resolvePostImage(). The cover learned it the
// expensive way -- an omitted key was read as "delete it", and a value that
// failed validation was coerced to '' and saved, so the save reported success
// while discarding the author's picture. A gallery makes both worse by a factor
// of eight, so the same three-way distinction is asserted here for it.
//
// WHY SO MUCH SOURCE-TEXT ASSERTION. The browser half of this feature cannot be
// require()d -- app.js is an IIFE that touches `document` at load. The rendering
// claims are therefore checked by lifting the function out of the shipped file
// and running it against a minimal DOM, which is stronger than grepping for a
// pattern: a stub that records every innerHTML assignment cannot be satisfied by
// a comment promising not to use it.
//
// Run: node tests/blog-gallery.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stripComments } = require('./helpers/stripComments');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nblog inline image gallery\n' + '\u2500'.repeat(52));

const gallery = require('../lib/postGallery');

// Anti-vacuous: every assertion below calls one of these. If the module stops
// exporting them the suite would throw rather than report, or worse, exercise
// `undefined` and pass.
for (const fn of ['normalizePostImageUrl', 'normalizeCaption', 'normalizeEntry',
  'normalizeGallery', 'resolveGallery', 'readGallery']) {
  ok(typeof gallery[fn] === 'function', `lib/postGallery exports ${fn}()`);
}

// ---------------------------------------------------------------------------
// A. ONE url rule, not two
//
// The brief for this feature said: reuse validatePostImage(), do not write a
// second validator. server.js's copy was MOVED into the shared module and the
// name kept as a delegating wrapper, so what has to be proved is that the
// server really delegates rather than keeping a private copy that can drift.
// ---------------------------------------------------------------------------
console.log('\n  the image URL rule has exactly one definition');

const SERVER_SRC = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const SERVER_CODE = stripComments(SERVER_SRC);

ok(/require\(['"]\.\/lib\/postGallery['"]\)/.test(SERVER_CODE),
  'server.js requires the shared gallery module');

// The body of validatePostImage must be the delegation and nothing else. A
// re-implementation would still pass a behavioural comparison on the cases
// anyone thought to write down, which is exactly how allow-lists drift.
const validateBody = /function validatePostImage\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/.exec(SERVER_CODE);
ok(!!validateBody, 'validatePostImage() is still defined in server.js',
  'the routes call it by name; if it moved, re-point this assertion rather than deleting it');
ok(!!validateBody && /postGallery\.normalizePostImageUrl\(/.test(validateBody[1]),
  'validatePostImage() delegates to the shared rule');
ok(!!validateBody && !/\/\^\\\/uploads/.test(validateBody[1]) && !validateBody[1].includes('https:'),
  'validatePostImage() carries no second copy of the allow-list',
  'a lifted copy of the pattern is a second place for the rule to drift');

// And the rule still behaves the way the original did. These are the cases the
// original regex encoded; if the move changed any of them it changed the
// security boundary.
for (const [input, expected, why] of [
  ['/uploads/a.png', '/uploads/a.png', 'same-origin upload path'],
  ['/uploads/AZ-az_09.webp', '/uploads/AZ-az_09.webp', 'the full permitted charset'],
  ['https://example.com/a.png', 'https://example.com/a.png', 'plain https URL'],
  ['http://example.com/a.png', '', 'http is not https'],
  ['javascript:alert(1)', '', 'the payload the rule exists to stop'],
  ['data:image/svg+xml;base64,AAA', '', 'data: URLs'],
  ['/uploads/../../etc/passwd', '', 'traversal out of the uploads directory'],
  ['/uploads/a b.png', '', 'a space is outside the permitted charset'],
  ['/other/a.png', '', 'a same-origin path that is not an upload'],
  ['', '', 'empty'],
  [null, '', 'null'],
  [undefined, '', 'undefined'],
  [{}, '', 'a non-string'],
]) {
  ok(gallery.normalizePostImageUrl(input) === expected,
    `url rule: ${why}`,
    `${JSON.stringify(input)} -> ${JSON.stringify(gallery.normalizePostImageUrl(input))}, expected ${JSON.stringify(expected)}`);
}

// A 500-char clamp is applied BEFORE inspection, same as the original. A URL
// longer than that must not be accepted on the strength of its first 500 bytes.
const longButValid = 'https://example.com/' + 'a'.repeat(600);
ok(gallery.normalizePostImageUrl(longButValid) === longButValid.slice(0, 500),
  'an over-long URL is clamped, not accepted whole');

// ---------------------------------------------------------------------------
// B. entry and list validation
// ---------------------------------------------------------------------------
console.log('\n  entries validate, captions are plain text');

ok(gallery.normalizeEntry({ src: '/uploads/a.png', caption: '  spaced  ' }).value.caption === 'spaced',
  'captions are trimmed');
ok(gallery.normalizeEntry({ src: '/uploads/a.png', caption: 'a\nb\tc' }).value.caption === 'a b c',
  'newlines and tabs collapse to spaces so a caption cannot introduce structure');
ok(gallery.normalizeCaption('x'.repeat(400)).length === gallery.MAX_CAPTION,
  `captions are capped at ${gallery.MAX_CAPTION}`);
ok(gallery.normalizeEntry({ src: '/uploads/a.png' }).value.caption === '',
  'a missing caption is the empty string, not undefined');
ok(gallery.normalizeEntry('/uploads/a.png').ok,
  'a bare URL string is accepted as an entry');
ok(!gallery.normalizeEntry({ src: 'javascript:alert(1)', caption: 'x' }).ok,
  'an entry with a refused src is refused');
ok(!gallery.normalizeEntry(null).ok, 'null is not an entry');
ok(!gallery.normalizeEntry(42).ok, 'a number is not an entry');

// ALL-OR-NOTHING. This is the point of the feature's storage design: an author
// who uploads eight screenshots and gets five saved has been lied to.
const mixed = gallery.normalizeGallery([
  { src: '/uploads/a.png' },
  { src: 'javascript:alert(1)' },
  { src: '/uploads/c.png' },
]);
ok(!mixed.ok, 'one bad entry refuses the WHOLE list',
  'filtering the bad one out would silently save 2 of 3 and report success');
ok(mixed.index === 1, 'the refusal names which entry failed',
  `expected index 1, got ${mixed.index}`);

const good = gallery.normalizeGallery([
  { src: '/uploads/a.png', caption: 'one' },
  '/uploads/b.png',
]);
ok(good.ok && good.value.length === 2, 'a clean list is accepted');
ok(good.ok && good.value[0].caption === 'one' && good.value[1].caption === '',
  'order and captions survive normalisation');

ok(!gallery.normalizeGallery('nope').ok, 'a non-array is refused');
ok(!gallery.normalizeGallery(new Array(gallery.MAX_ITEMS + 1).fill('/uploads/a.png')).ok,
  `more than ${gallery.MAX_ITEMS} entries is refused`);
ok(gallery.normalizeGallery(new Array(gallery.MAX_ITEMS).fill('/uploads/a.png')).ok,
  `exactly ${gallery.MAX_ITEMS} entries is accepted (the cap is not off by one)`);
ok(gallery.MAX_ITEMS >= 8,
  'the cap leaves room for the eight-screenshot post this was built for');

// ---------------------------------------------------------------------------
// C. absent vs cleared vs invalid
//
// The distinction server.js documents above resolvePostImage(). Collapsing any
// two of these three is a data-loss bug, and it has already happened once in
// this repo to the cover picture.
// ---------------------------------------------------------------------------
console.log('\n  absent / cleared / invalid are three different things');

const absent = gallery.resolveGallery({ title: 'no gallery key here' });
ok(absent.absent === true && !('value' in absent),
  'a body with no `gallery` key is ABSENT',
  'absent must carry no value at all, or a caller could write it by accident');

const cleared = gallery.resolveGallery({ gallery: [] });
ok(cleared.absent === false && Array.isArray(cleared.value) && cleared.value.length === 0,
  'an empty array is CLEARED, not absent');

const clearedNull = gallery.resolveGallery({ gallery: null });
ok(clearedNull.absent === false && clearedNull.value.length === 0,
  'an explicit null is CLEARED');

const invalid = gallery.resolveGallery({ gallery: [{ src: 'javascript:alert(1)' }] });
ok(invalid.absent === false && invalid.invalid === true,
  'a failing entry is INVALID');
ok(invalid.invalid === true && !('value' in invalid),
  'an invalid resolution carries no value',
  'handing back a filtered value is how "saved 5 of 8" happens');

ok(gallery.resolveGallery(null).absent === true,
  'no body at all is absent, not a wipe');

// ---------------------------------------------------------------------------
// D. the server refuses rather than drops
// ---------------------------------------------------------------------------
console.log('\n  both admin write paths refuse an invalid gallery with a 400');

// Both routes, located by content rather than line number.
const CREATE_ROUTE = /app\.post\('\/api\/admin\/posts'[\s\S]*?\n\}\);/.exec(SERVER_CODE);
const UPDATE_ROUTE = /app\.put\('\/api\/admin\/posts\/:id'[\s\S]*?\n\}\);/.exec(SERVER_CODE);

ok(!!CREATE_ROUTE, 'POST /api/admin/posts was located in server.js');
ok(!!UPDATE_ROUTE, 'PUT /api/admin/posts/:id was located in server.js');

for (const [label, match] of [['POST', CREATE_ROUTE], ['PUT', UPDATE_ROUTE]]) {
  const body = match ? match[0] : '';
  ok(/resolvePostGallery\(req\.body\)/.test(body),
    `${label} resolves the gallery from the request body`);
  ok(/gallery\.invalid[\s\S]{0,120}status\(400\)/.test(body),
    `${label} answers 400 when the gallery is invalid`,
    'coercing to [] here would report success while discarding the images');
}

// The PUT is the one that can destroy stored data, so its guard is asserted
// specifically: the key must be written CONDITIONALLY.
const putBody = UPDATE_ROUTE ? UPDATE_ROUTE[0] : '';
ok(/if\s*\(!gallery\.absent\)\s*updated\.gallery\s*=/.test(putBody),
  'PUT only writes `gallery` when the client mentioned it',
  'writing it unconditionally makes every caller that omits it delete the gallery');
ok(!/^\s*gallery:/m.test(putBody.replace(/if\s*\(!gallery\.absent\)[^\n]*\n/, '')),
  'PUT does not also set `gallery` unconditionally in the update object');

// ---------------------------------------------------------------------------
// E. the DAL patches metadata BY KEY
//
// `metadata` is one jsonb document holding position, cover and now gallery, and
// both writers merge a fragment into it. A fragment that names a key the caller
// never mentioned deletes that key's old value.
// ---------------------------------------------------------------------------
console.log('\n  metadata is patched by key, never rewritten');

const DAL_SRC = fs.readFileSync(path.join(ROOT, 'migrate', 'dal.js'), 'utf8');
const DAL_CODE = stripComments(DAL_SRC);

const patchFn = /function postMetadataPatch\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/.exec(DAL_CODE);
ok(!!patchFn, 'postMetadataPatch() is still the single place the fragment is built');

// Exercise it rather than read it: this is the function whose behaviour matters.
const patchOf = (obj) => {
  const raw = new Function('postGallery', 'post', `${patchFn[1]}`)(gallery, obj);
  return raw === null ? null : JSON.parse(raw);
};

ok(patchOf({ title: 'x' }) === null,
  'a post mentioning neither image nor gallery yields NO fragment',
  'an empty {} fragment is harmless today but invites a future key being added unguarded');
ok(patchOf({ image: '/uploads/a.png' }) && !('gallery' in patchOf({ image: '/uploads/a.png' })),
  'setting only the cover does not name `gallery`',
  'THE BUG: naming it here deletes a stored gallery for every cover-only save');
ok(patchOf({ gallery: [] }) && !('image' in patchOf({ gallery: [] })),
  'setting only the gallery does not name `image`',
  'the mirror of the same bug -- this is how the cover used to get blanked');

const both = patchOf({ image: '/uploads/a.png', gallery: [{ src: '/uploads/b.png', caption: 'c' }] });
ok(both && both.image === '/uploads/a.png' && both.gallery.length === 1 && both.gallery[0].caption === 'c',
  'naming both writes both');
ok(patchOf({ gallery: [] }).gallery.length === 0,
  'an explicitly empty gallery is written as [], which is how removal happens');
ok(patchOf({ gallery: [{ src: 'javascript:alert(1)' }] }).gallery.length === 0,
  'the DAL still refuses to store an unsafe src even if a caller gets past the route',
  'the route is the gate, but the DAL is the last thing before the database');

// The SQL either side of it must still MERGE rather than replace.
ok(/metadata = COALESCE\(metadata, '\{\}'::jsonb\) \|\| COALESCE\(\$7::jsonb, '\{\}'::jsonb\)/.test(DAL_CODE),
  'dal.posts.update MERGES the fragment into the stored metadata',
  'a bare `metadata = $7` would drop position and every key the fragment omits');
ok(/jsonb_set\(COALESCE\(\$9::jsonb, '\{\}'::jsonb\), '\{position\}'/.test(DAL_CODE),
  'dal.posts.create merges position INTO the fragment rather than replacing it');

// mapPostRow must hand the gallery out through the validator, not raw.
ok(/gallery:\s*postGallery\.readGallery\(metadata\.gallery\)/.test(DAL_CODE),
  'mapPostRow re-validates the stored gallery on READ',
  'stored rows predate every rule here; a write-only check cannot help them');
ok(gallery.readGallery([{ src: '/uploads/a.png' }, { src: 'javascript:alert(1)' }]).length === 1,
  'readGallery drops an entry that no longer validates rather than refusing the post',
  'a visitor cannot fix bad stored data, so refusing to render would punish them for it');
ok(gallery.readGallery(undefined).length === 0 && gallery.readGallery('x').length === 0,
  'readGallery is total: a post with no gallery key yields []');

// ---------------------------------------------------------------------------
// F. the OTHER write path does not clobber metadata
//
// social/router.js writes the same blog_posts rows. Its UPDATE must not name
// `metadata` at all (it has nothing to say about it), and its INSERTs must
// merge rather than replace.
// ---------------------------------------------------------------------------
console.log('\n  social/router.js cannot destroy a gallery');

const SOCIAL_SRC = fs.readFileSync(path.join(ROOT, 'social', 'router.js'), 'utf8');
const SOCIAL_CODE = stripComments(SOCIAL_SRC);

// Every statement that writes blog_posts, found by content.
const blogWrites = [...SOCIAL_CODE.matchAll(/(INSERT INTO blog_posts|UPDATE blog_posts)[\s\S]*?`/g)]
  .map(m => m[0]);

ok(blogWrites.length >= 3,
  `found the blog_posts writers in social/router.js (${blogWrites.length})`,
  'too few matched -- the scan is broken and every assertion below is vacuous');

const updates = blogWrites.filter(s => s.startsWith('UPDATE blog_posts'));
ok(updates.length >= 1, 'at least one UPDATE blog_posts was found to check');
for (const stmt of updates) {
  // An UPDATE may touch metadata, but only by MERGING. A bare assignment
  // replaces the whole document and takes position and gallery with it.
  const assigns = /metadata\s*=/.test(stmt);
  const merges = /metadata\s*=\s*(COALESCE\(metadata|jsonb_set\(COALESCE\(metadata|metadata\s*\|\|)/.test(stmt);
  ok(!assigns || merges,
    'UPDATE blog_posts either leaves metadata alone or merges into it',
    `this statement replaces it wholesale:\n      ${stmt.slice(0, 220).replace(/\s+/g, ' ')}`);
}

// The queue's write-back to blog_posts is the third writer and has the same
// obligation.
const QUEUE_CODE = stripComments(fs.readFileSync(path.join(ROOT, 'social', 'queue.js'), 'utf8'));
for (const stmt of [...QUEUE_CODE.matchAll(/UPDATE blog_posts[\s\S]*?`/g)].map(m => m[0])) {
  const assigns = /metadata\s*=/.test(stmt);
  const merges = /metadata\s*=\s*(COALESCE\(metadata|jsonb_set\(COALESCE\(metadata|metadata\s*\|\|)/.test(stmt);
  ok(!assigns || merges,
    'social/queue.js UPDATE blog_posts does not replace metadata',
    stmt.slice(0, 220).replace(/\s+/g, ' '));
}

// ---------------------------------------------------------------------------
// G. LINKEDIN COMPATIBILITY -- the hard constraint
// ---------------------------------------------------------------------------
console.log('\n  the LinkedIn path is untouched by the gallery');

const formatter = require('../lib/linkedinFormatter');

// The composer takes a post-shaped object. Handing it one WITH a gallery must
// produce a byte-identical string to one without.
const basePost = { title: 'A title', content: 'Body line one\n\nBody line two' };
const withGallery = Object.assign({}, basePost, {
  gallery: [{ src: '/uploads/a.png', caption: 'a caption that must not appear' }],
});
ok(formatter.composeLinkedInPost(withGallery) === formatter.composeLinkedInPost(basePost),
  'composeLinkedInPost() output is byte-identical with and without a gallery');
ok(!formatter.composeLinkedInPost(withGallery).includes('a caption that must not appear'),
  'no caption text leaks into the composed LinkedIn post');
ok(!formatter.composeLinkedInPost(withGallery).includes('/uploads/'),
  'no gallery URL leaks into the composed LinkedIn post');

// Nothing in the modules that build a LinkedIn post may even mention it.
for (const rel of ['lib/linkedinFormatter.js', 'social/providers/linkedinProvider.js']) {
  const src = stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  ok(!/\bgallery\b/i.test(src), `${rel} never reads a gallery`,
    'the LinkedIn composition path must be unaware this feature exists');
}

// `content` must still be the plain LinkedIn text on both admin write paths --
// no markup is ever spliced into it.
for (const [label, match] of [['POST', CREATE_ROUTE], ['PUT', UPDATE_ROUTE]]) {
  const body = match ? match[0] : '';
  ok(/formatter\.normalizeForLinkedIn\(req\.body\.content \|\| ''\)/.test(body),
    `${label} still normalises content for LinkedIn`);
  // Scoped to the assignment itself. A window of N characters around the word
  // `content` would also catch the (entirely correct) gallery resolution that
  // happens to sit nearby, and a test that fails for being adjacent teaches
  // people to loosen it.
  const contentAssign = body.split(/\r?\n/).filter(l => /^\s*content:/.test(l));
  ok(contentAssign.length === 1,
    `${label} assigns content exactly once`,
    `found ${contentAssign.length}`);
  ok(contentAssign.every(l => !/gallery/i.test(l)),
    `${label} never mixes the gallery into content`,
    'content is the LinkedIn text; markup or image URLs in it would cross-post verbatim');
}

// The admin editor's cross-post payload carries the cover and nothing else.
const ADMIN_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
const ADMIN_CODE = stripComments(ADMIN_SRC);
const crossPost = /fetch\('\/social\/api\/posts'[\s\S]*?\}\),/.exec(ADMIN_CODE);
ok(!!crossPost, 'the admin cross-post call was located');
ok(!!crossPost && /mediaUrls: data\.image \? \[data\.image\] : \[\]/.test(crossPost[0]),
  'the cross-post still sends only the cover as mediaUrls',
  'this payload must be byte-identical to what it was before the gallery existed');
ok(!!crossPost && !/gallery/.test(crossPost[0]),
  'the cross-post payload never mentions the gallery');

// ---------------------------------------------------------------------------
// H. RENDERING -- lifted out of the shipped app.js and run for real
// ---------------------------------------------------------------------------
console.log('\n  the reader builds the gallery without innerHTML');

const APP_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');

const builderMatch = /function buildReaderGallery\(post\) \{[\s\S]*?\n  \}/.exec(APP_SRC);
ok(!!builderMatch, 'buildReaderGallery() was located in the shipped app.js',
  'if it was renamed, re-point this assertion -- do not delete it');

// A DOM small enough to be obviously correct, and instrumented: every element
// records innerHTML assignments so "never innerHTML" is enforced rather than
// asserted in prose.
const innerHtmlWrites = [];
function makeElement(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    children: [],
    attrs: {},
    _text: '',
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
  };
  Object.defineProperty(node, 'textContent', {
    get() { return this._text; },
    set(v) { this._text = String(v); this.children = []; },
  });
  Object.defineProperty(node, 'innerHTML', {
    get() { return ''; },
    set(v) { innerHtmlWrites.push({ tag: node.tagName, value: String(v) }); },
  });
  return node;
}

function runBuilder(post, galleryModule) {
  const sandbox = {
    document: { createElement: makeElement },
    window: { snfxPostGallery: galleryModule },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${builderMatch[0]}\nvar __out = buildReaderGallery(__post);`,
    Object.assign(sandbox, { __post: post }));
  return sandbox.__out;
}

// 1. THE REGRESSION THAT MATTERS MOST: a post with no gallery produces nothing
//    at all, so the reader's DOM is exactly what it was before this feature.
for (const [label, post] of [
  ['a post with no gallery key', { title: 't', content: 'c' }],
  ['a post with an empty gallery', { title: 't', content: 'c', gallery: [] }],
  ['a post whose gallery is not an array', { title: 't', content: 'c', gallery: 'x' }],
  ['a post whose entries are all unsafe', { title: 't', content: 'c', gallery: [{ src: 'javascript:alert(1)' }] }],
]) {
  ok(runBuilder(post, gallery) === null,
    `${label} builds NO gallery element`,
    'a gallery-less post must render identically to the pre-feature reader');
}

// 2. A real gallery builds figure > img + figcaption.
const built = runBuilder({
  gallery: [
    { src: '/uploads/one.png', caption: 'First shot' },
    { src: '/uploads/two.png', caption: '' },
  ],
}, gallery);

ok(built && built.className === 'blog-reader-gallery', 'the gallery gets its own container class');
ok(built && built.children.length === 2, 'both valid entries render',
  `expected 2 figures, got ${built ? built.children.length : 'null'}`);

const fig0 = built && built.children[0];
ok(fig0 && fig0.tagName === 'FIGURE', 'each entry is a <figure>');
ok(fig0 && fig0.children[0].tagName === 'IMG', 'the figure contains an <img>');
ok(fig0 && fig0.children[0].src === '/uploads/one.png', 'the img src is the validated value');
ok(fig0 && fig0.children[0].loading === 'lazy', 'images are lazy-loaded');
ok(fig0 && fig0.children[1] && fig0.children[1].tagName === 'FIGCAPTION',
  'a captioned entry gets a <figcaption>');
ok(fig0 && fig0.children[1]._text === 'First shot',
  'the caption is set as TEXT',
  'textContent is what makes a caption unable to become an element');

const fig1 = built && built.children[1];
ok(fig1 && fig1.children.length === 1,
  'an uncaptioned entry gets no empty <figcaption>');

// 3. Order is the author's order.
const ordered = runBuilder({
  gallery: [{ src: '/uploads/a.png' }, { src: '/uploads/b.png' }, { src: '/uploads/c.png' }],
}, gallery);
ok(ordered && ordered.children.map(f => f.children[0].src).join(',') === '/uploads/a.png,/uploads/b.png,/uploads/c.png',
  'entries render in stored order');

// 4. THE SECURITY CLAIM, enforced by the instrumented DOM: nothing in the whole
//    render path ever assigned innerHTML.
ok(innerHtmlWrites.length === 0,
  'no post field reaches innerHTML anywhere in the gallery render path',
  innerHtmlWrites.map(w => `${w.tag}.innerHTML = ${JSON.stringify(w.value).slice(0, 120)}`).join('\n      '));

// 5. Client-side re-validation really happens: an unsafe src mixed into an
//    otherwise-good list is dropped by the RENDERER, not merely by the server.
const mixedRender = runBuilder({
  gallery: [
    { src: '/uploads/ok.png' },
    { src: 'javascript:alert(1)', caption: 'xss' },
    { src: 'data:text/html,<script>alert(1)</script>' },
  ],
}, gallery);
ok(mixedRender && mixedRender.children.length === 1,
  'the renderer drops entries that fail the client-side URL check',
  'the server validates on write, but stored rows predate every rule');
ok(mixedRender && !JSON.stringify(mixedRender).includes('javascript:'),
  'no refused scheme survives anywhere in the built DOM');

// 6. Fail CLOSED when the shared validator is missing. Rendering unchecked URLs
//    because a <script> failed to load is the one outcome worse than no gallery.
ok(runBuilder({ gallery: [{ src: '/uploads/a.png' }] }, undefined) === null,
  'with the validator module absent, nothing is rendered at all');
ok(runBuilder({ gallery: [{ src: '/uploads/a.png' }] }, {}) === null,
  'a module without normalizePostImageUrl() is treated as absent');

// ---------------------------------------------------------------------------
// I. wiring: the reader is reachable and the CARD is untouched
// ---------------------------------------------------------------------------
console.log('\n  wiring');

ok(/buildReaderGallery\(post\)/.test(stripComments(APP_SRC)),
  'openPost() actually calls the builder',
  'a builder nothing calls is decoration');

// The blog card must stay cover-only. Located by content: renderPosts builds it.
const renderPosts = /function renderPosts\(posts\) \{[\s\S]*?\n  \}/.exec(stripComments(APP_SRC));
ok(!!renderPosts, 'renderPosts() was located');
ok(!!renderPosts && !/gallery/i.test(renderPosts[0]),
  'the blog CARD is unchanged -- cover image only',
  'the gallery belongs in the reader, not in the grid');

// The gallery must be inserted after the body and before the LinkedIn block, so
// that a post with both renders text, then its own illustrations, then the
// LinkedIn embed.
// The gallery must end up between the body and the LinkedIn block. Both are
// inserted with readerBody.after(), which places a node immediately after the
// body -- so the LAST insertion is the one nearest the text. Asserting the
// insertion ORDER is therefore asserting the rendered order, and it also keeps
// the LinkedIn call site literally unchanged, which tests/linkedin-embed-url.js
// pins by exact text.
const openPost = /function openPost\(index\) \{[\s\S]*?\n    \}/.exec(stripComments(APP_SRC));
ok(!!openPost, 'openPost() was located');
ok(!!openPost && /readerBody\.after\(liSection\);/.test(openPost[0]),
  'the LinkedIn block still anchors with the unchanged readerBody.after(liSection)',
  'tests/linkedin-embed-url.js pins this literally; restructuring it there is not the fix');
ok(!!openPost && openPost[0].indexOf('readerBody.after(liSection)') < openPost[0].indexOf('readerBody.after(gallerySection)'),
  'the gallery is inserted AFTER the LinkedIn block, so it renders BEFORE it',
  'inserting it first would leave the LinkedIn embed between the text and its own illustrations');

// Both pages must actually LOAD the shared module, or the reader fails closed
// (see H.6) and the admin editor loses its cap.
for (const page of ['public/index.html', 'public/admin/index.html']) {
  const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
  ok(/src="\/utils\/postGallery\.js\?v=\d+"/.test(html),
    `${page} loads /utils/postGallery.js with a version parameter`);
}

// The admin editor's own render path is author-facing but the captions it shows
// are the same strings the public site renders, so it gets the same rule.
const adminGallery = /function renderPostGallery\(\) \{[\s\S]*?\n  \}/.exec(ADMIN_CODE);
ok(!!adminGallery, 'the admin gallery renderer was located');
ok(!!adminGallery && !/innerHTML/.test(adminGallery[0]),
  'the admin gallery editor uses no innerHTML either');
ok(!!adminGallery && /createElement/.test(adminGallery[0]),
  'the admin gallery editor builds nodes with createElement');
ok(/gallery: postGalleryItems\.map/.test(ADMIN_CODE),
  'the editor sends the gallery on every save',
  'omitting it when empty would mean "leave it alone" and make removal impossible');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
