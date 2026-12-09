// Regression probe for binding the builtin section headings to content.json,
// and for the editor fields that are hidden because nothing renders them.
//
// Three failure modes here are invisible until they reach production, which is
// why this gets its own file.
//
//   1. AN EMPTY STORED TITLE MUST NOT BLANK A HEADING. Quill writes an empty
//      field as `<p><br></p>`, and blog, social and tubeqr all store exactly
//      that today. That string is truthy, so the obvious `section.title || ''`
//      test paints it straight over the <h2> and "Thoughts & Insights" and
//      "Social Scheduler" disappear from the live site. The hardcoded strings in
//      index.html are the fallback, so empty has to mean "leave the markup
//      alone". Asserted against the real stored values, not invented ones.
//
//   2. HIDING AN EDITOR FIELD MUST NOT DELETE THE STORED VALUE. The save
//      handler builds its whole payload from the DOM and PUT /api/admin/content
//      replaces the entire document, so a field with no input on screen is not
//      merely left alone -- `title`/`body` default to '' at the top of the map
//      callback and that empty string is written to disk. Removing the Content
//      box from blog without carrying the stored value through would destroy it
//      on the next save, silently, with the UI reporting success.
//
//   3. A MISSING TITLE EDITOR MUST NOT THROW. `editors.title.root.innerHTML`
//      was unguarded while `editors.body` was guarded. tubeqr, command and
//      kometa now have no title editor, and a TypeError there does not lose one
//      section -- it aborts the whole sections.map() and "Save All Content"
//      dies for every section at once.
//
// The field map is also checked against public/index.html itself: an editor
// field is only legitimate if the markup has somewhere to paint it. That is the
// bug this feature exists to fix, so a static table alone would not catch the
// map drifting away from the page.
//
// Like tests/music-logged-in.js and tests/kometa-sort.js, these assertions run
// the SHIPPED source -- lifted out of app.js / admin.js by pattern and evaluated
// in a vm sandbox -- rather than a re-implementation, which would pass forever
// while the real code was broken.
//
// Run: node tests/section-heading-binding.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const COMMUNICATION_CONFIG = require('../public/js/communication/config');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}

console.log('\nsection heading binding\n' + '\u2500'.repeat(52));

const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');
const STYLE_CSS = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');

const RENDER_SECTIONS_SRC = (/^  function renderSections\(content\) \{[^]*?^  \}\n\n  function renderPosts/m.exec(APP_JS) || [null])[0]
  ?.replace(/\n\n  function renderPosts$/, '');
ok(typeof RENDER_SECTIONS_SRC === 'string', 'renderSections was lifted from app.js for the missing-container check');
if (RENDER_SECTIONS_SRC) {
  const sandbox = {
    window: { SNFXCommunication: { groupSections: sections => sections } },
    document: { getElementById: () => null },
    requireContentSections: content => content.sections,
    socialInitialized: false,
  };
  vm.createContext(sandbox);
  vm.runInContext(RENDER_SECTIONS_SRC + '\nthis.renderSections = renderSections;', sandbox);
  let error;
  try { sandbox.renderSections({ sections: [{ id: 'missing-page', visible: true }] }); }
  catch (caught) { error = caught; }
  ok(error?.message === 'Missing #scroll-container; cannot render sections: missing-page',
    'a missing section container identifies the affected section instead of throwing an appendChild TypeError');
}

ok(/<div class="infra-heading">\s*<div class="section-label">Systems<\/div>\s*<h2 class="section-title">Homelab Infrastructure<\/h2>\s*<\/div>/.test(INDEX_HTML),
  'Systems label and title share one aligned heading container');
ok(!/\.section-infra \.section-(?:label|title)\s*\{/.test(STYLE_CSS),
  'Systems headings inherit the standard label and title spacing');

// The values really stored in data/content.json. Three of the six are empty,
// which is the whole reason assertion group A exists.
const STORED_TITLES = {
  about: '<p>Who I Am</p>',
  blog: '<p><br></p>',
  infra: '<p><span style="color: rgb(108, 99, 255);">Homelab Infrastructure</span></p>',
  contact: '<p>Get in Touch</p>',
  tubeqr: '<p><br></p>',
  social: '<p><br></p>',
};

// ---------------------------------------------------------------------------
// A. hasRichText -- the guard that decides whether a stored value is paintable
// ---------------------------------------------------------------------------
console.log('\n  hasRichText (app.js)');

const HAS_RICH_TEXT_SRC = (/^ {2}function hasRichText\(html\) \{[^]*?^ {2}\}$/m.exec(APP_JS) || [null])[0];

// Anti-vacuous: a failed lift would leave every assertion below running against
// an empty string, and the suite would report success while the guard was gone.
ok(typeof HAS_RICH_TEXT_SRC === 'string' && HAS_RICH_TEXT_SRC.includes('replace'),
  'hasRichText was lifted out of app.js',
  'it was renamed, reindented or removed -- assertions below would be vacuous');

let hasRichText = () => { throw new Error('not lifted'); };
if (HAS_RICH_TEXT_SRC) {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(HAS_RICH_TEXT_SRC + '\nthis.fn = hasRichText;', sandbox);
  hasRichText = sandbox.fn;
}

if (HAS_RICH_TEXT_SRC) {
  ok(hasRichText(STORED_TITLES.blog) === false,
    'blog\'s stored title `<p><br></p>` counts as empty',
    'painting it would delete "Thoughts & Insights" from the page');
  ok(hasRichText(STORED_TITLES.social) === false,
    'social\'s stored title counts as empty',
    'painting it would delete "Social Scheduler" from the page');
  ok(hasRichText(STORED_TITLES.tubeqr) === false, 'tubeqr\'s stored title counts as empty');
  ok(hasRichText(STORED_TITLES.about) === true, 'a real title counts as present');
  ok(hasRichText(STORED_TITLES.infra) === true,
    'a title wrapped in an inline-coloured span counts as present',
    'stripping tags must not strip the text inside them');
  ok(hasRichText('<p>&nbsp;</p>') === false, 'a non-breaking space alone counts as empty');
  ok(hasRichText('<p>  </p>') === false, 'whitespace alone counts as empty');
  ok(hasRichText('') === false, 'an empty string counts as empty');
  ok(hasRichText(undefined) === false, 'undefined counts as empty');
  ok(hasRichText(null) === false, 'null counts as empty');
}

// ---------------------------------------------------------------------------
// B. The binding pass -- run against a stub DOM
// ---------------------------------------------------------------------------
console.log('\n  the heading binding pass (app.js)');

const BIND_SRC = (/^ {4}\/\/ Bind the on-page headings[^]*?^ {4}\}\);$/m.exec(APP_JS) || [null])[0];
const LABEL_SRC = (/function sectionDisplayLabel\(section\) \{[\s\S]*?\n  \}/.exec(APP_JS) || [null])[0];
ok(typeof LABEL_SRC === 'string', 'the shared section label helper was lifted out of app.js');

ok(typeof BIND_SRC === 'string' && BIND_SRC.includes('.section-label') && BIND_SRC.includes('.section-title'),
  'the binding pass was lifted out of app.js',
  'assertions below would be vacuous');

// Minimal stand-ins for the two nodes the pass writes to. Keeping textContent
// and innerHTML separate is the point: the label must be written as text and
// the title as HTML, and a stub with one shared field could not tell them apart.
function makeNode(text) {
  return { textContent: text, innerHTML: text };
}
function makeSection(id, opts) {
  const labelNode = 'label' in opts ? makeNode(opts.label) : null;
  const titleNode = 'title' in opts ? makeNode(opts.title) : null;
  const el = {
    id,
    querySelector(sel) {
      if (sel === '.section-label') return labelNode;
      if (sel === '.section-title') return titleNode;
      return null;
    },
    closest() { return el; },
  };
  el.labelNode = labelNode;
  el.titleNode = titleNode;
  return el;
}

// Runs the shipped pass over a stub document and hands back the nodes.
function bind(sections, elements) {
  const sandbox = {
    sections,
    hasRichText,
    window: { SNFXCommunication: COMMUNICATION_CONFIG },
    document: {
      getElementById: id => elements[id] || null,
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(LABEL_SRC + '\n' + BIND_SRC, sandbox);
  return elements;
}

if (BIND_SRC && HAS_RICH_TEXT_SRC) {
  const tubeqr = makeSection('tubeqr', { label: 'TubeQR' });
  bind([{ id: 'tubeqr', label: 'TubeQR', template: 'builtin' }], { tubeqr });
  ok(tubeqr.labelNode.textContent === 'TubeQR',
    'existing TubeQR sections retain their saved label without changing their stored ID');
  for (const [id, template] of [
    ['tubeqr', 'builtin'], ['custom-video', 'tubeqr'], ['custom-boards', 'command'],
    ['custom-topology', 'architecture'], ['custom-library', 'kometa'], ['custom-home', 'heart'],
  ]) {
    const section = makeSection(id, { label: 'Previous name' });
    bind([{ id, template, label: 'Q & A <b>' }], { [id]: section });
    ok(section.labelNode.textContent === 'Q & A <b>' && section.labelNode.innerHTML === 'Previous name',
      `${template}/${id}: saved names drive the kicker as plain text, not the template name`);
    bind([{ id, template, label: 'Renamed again' }], { [id]: section });
    ok(section.labelNode.textContent === 'Renamed again', `${id}: reloading content updates an existing kicker`);
  }

  // The headline case: blog ships an empty title and a hardcoded heading.
  const blog = makeSection('blog', { label: 'Blog', title: 'Thoughts & Insights' });
  bind([{ id: 'blog', label: 'Blog', title: STORED_TITLES.blog }], { blog });
  ok(blog.titleNode.innerHTML === 'Thoughts & Insights',
    'an empty stored title leaves the hardcoded heading untouched',
    `heading became "${blog.titleNode.innerHTML}" -- a visible production regression`);

  const social = makeSection('social', { label: 'Social', title: 'Social Scheduler' });
  bind([{ id: 'social', label: 'Social', title: STORED_TITLES.social }], { social });
  ok(social.titleNode.innerHTML === 'Social Scheduler',
    'the same holds for social, the other section shipping an empty title');

  // A real value must actually win, or the fallback above is just "never paint".
  // These starting values are deliberately NOT the current index.html markup --
  // they stand for "whatever the DOM happened to hold". Keeping them different
  // from the stored values below is what makes both assertions discriminating:
  // if the fixture started at the stored value, "it was painted" and "it was
  // already there" would be indistinguishable.
  const infra = makeSection('infra', { label: 'Infrastructure', title: 'Systems' });
  bind([{ id: 'infra', label: 'Systems', title: STORED_TITLES.infra }], { infra });
  ok(infra.titleNode.innerHTML === STORED_TITLES.infra,
    'a non-empty stored title IS painted, as rich HTML',
    'the fallback must not swallow real values');
  ok(infra.labelNode.textContent === 'Systems',
    'the section label drives the on-page kicker, not just the nav link',
    'this is the bug the whole change exists to fix');

  // Label is a plain string from an <input>; writing it as HTML would let a
  // stray < in a label break the page.
  const escaped = makeSection('blog', { label: 'Blog', title: 'Thoughts' });
  bind([{ id: 'blog', label: 'Q & A <b>', title: '' }], { blog: escaped });
  ok(escaped.labelNode.textContent === 'Q & A <b>' && escaped.labelNode.innerHTML === 'Blog',
    'the label is written with textContent, never innerHTML',
    'nav links use textContent -- the kicker must match');

  const blank = makeSection('blog', { label: 'Blog', title: 'Thoughts' });
  bind([{ id: 'blog', label: '   ', title: '' }], { blog: blank });
  ok(blank.labelNode.textContent === 'Blog',
    'a blank label leaves the hardcoded kicker untouched');

  // about and tubeqr have a kicker but no heading element at all.
  const about = makeSection('about', { label: 'About' });
  let threw = null;
  try {
    bind([{ id: 'about', label: 'Who I Am', title: STORED_TITLES.about }], { about });
  } catch (e) { threw = e; }
  ok(!threw, 'a section with no .section-title does not throw', threw && threw.message);
  ok(about.labelNode.textContent === 'Who I Am',
    'that section still gets its kicker bound');

  // A section in content.json that is not in the DOM at all (hidden, or a
  // custom page not yet created) must be skipped rather than crash the render.
  let missingThrew = null;
  try {
    bind([{ id: 'nope', label: 'Nope', title: '<p>x</p>' }], {});
  } catch (e) { missingThrew = e; }
  ok(!missingThrew, 'a section with no element in the DOM is skipped',
    missingThrew && missingThrew.message);
}

// ---------------------------------------------------------------------------
// C. The field map -- and whether it matches what the page can actually paint
// ---------------------------------------------------------------------------
console.log('\n  the editor field map (admin.js)');

const FIELDS_SRC = (/^ {2}const SECTION_FIELDS = \{[^]*?^ {2}function sectionFields[^]*?^ {2}\}$/m.exec(ADMIN_JS) || [null])[0];

ok(typeof FIELDS_SRC === 'string' && FIELDS_SRC.includes('sectionFields'),
  'the field map and sectionFields were lifted out of admin.js',
  'assertions below would be vacuous');

let sectionFields = () => { throw new Error('not lifted'); };
let SECTION_FIELDS = {};
if (FIELDS_SRC) {
  const sandbox = { window: { SNFXCommunication: COMMUNICATION_CONFIG } };
  vm.createContext(sandbox);
  vm.runInContext(FIELDS_SRC + '\nthis.fn = sectionFields; this.map = SECTION_FIELDS;', sandbox);
  sectionFields = sandbox.fn;
  SECTION_FIELDS = sandbox.map;
}

// The agreed table, spelled out. Deliberately duplicated from the source rather
// than derived from it, so an edit to the map has to be a deliberate edit here.
const EXPECTED = {
  about:   { title: false, body: true  },
  blog:    { title: true,  body: false },
  shop:    { title: true,  body: true  },
  infra:   { title: true,  body: false },
  social:  { title: true,  body: false },
  tubeqr:  { title: false, body: false },
  contact: { title: true,  body: false },
};

if (FIELDS_SRC) {
  Object.keys(EXPECTED).forEach(id => {
    const got = sectionFields(id, 'builtin');
    ok(got.title === EXPECTED[id].title && got.body === EXPECTED[id].body,
      `${id}: title=${EXPECTED[id].title}, body=${EXPECTED[id].body}`,
      `got title=${got.title}, body=${got.body}`);
  });

  // TRAP: blog, infra, social and tubeqr all store template:"builtin", so the
  // map has to key on id. If it ever keys on template these four collapse into
  // one another.
  const byTemplate = ['blog', 'infra', 'social', 'tubeqr'].map(id => JSON.stringify(sectionFields(id, 'builtin')));
  ok(new Set(byTemplate).size > 1,
    'sections sharing template:"builtin" are still told apart',
    'the map is keyed on template, not id -- blog/infra/social/tubeqr are indistinguishable that way');

  // command and kometa are created with generated ids, so they can only be
  // recognised by template.
  const cmd = sectionFields('page-1737000000000', 'command');
  ok(cmd.title === false && cmd.body === false,
    'a command page keyed by its generated id still resolves by template');
  const kom = sectionFields('page-1737000000001', 'kometa');
  ok(kom.title === false && kom.body === false,
    'the same holds for kometa');
  for (const template of COMMUNICATION_CONFIG.templates) {
    const fields = sectionFields('page-communication', template);
    ok(fields.title === false && fields.body === false,
      `${template} renders its own content without unused rich-text fields`);
  }

  // Everything else keeps both fields.
  const custom = sectionFields('page-1737000000002', 'text');
  ok(custom.title === true && custom.body === true,
    'an ordinary custom page is unaffected and keeps both fields');
  ['gallery', 'timeline', 'split', 'highlight', 'cards'].forEach(t => {
    const f = sectionFields('page-x', t);
    ok(f.title === true && f.body === true, `a ${t} page keeps both fields`);
  });
}

console.log('\n  the map agrees with public/index.html');

// Slice each builtin section out of the markup: from its <section> tag to the
// start of the next one. The headings sit at the top of each section, so this
// needs no <section> matching to be accurate for what it checks.
function sectionMarkup(id) {
  const start = INDEX_HTML.search(new RegExp(`<section[^>]*\\bid="${id}"`));
  if (start === -1) return null;
  const next = INDEX_HTML.indexOf('<section', start + 8);
  return INDEX_HTML.slice(start, next === -1 ? INDEX_HTML.length : next);
}

if (FIELDS_SRC) {
  Object.keys(EXPECTED).forEach(id => {
    const markup = sectionMarkup(id);
    if (markup === null) {
      // shop was removed from content.json but is still in the markup; if a
      // section really is gone from index.html, say so rather than pass quietly.
      ok(false, `${id} exists in public/index.html`, 'section not found in the markup');
      return;
    }
    // Somewhere to paint a title: either the generic <h2 class="section-title">
    // the binding pass writes to, or the hand-wired #<id>-title-content node.
    const paintsTitle = /class="section-title"/.test(markup) || markup.includes(`id="${id}-title-content"`);
    ok(paintsTitle === SECTION_FIELDS[id].title,
      `${id}: the markup ${paintsTitle ? 'has' : 'has no'} title node, and the editor ${SECTION_FIELDS[id].title ? 'offers' : 'hides'} the field`,
      'the editor is offering a Title field the page never paints, or hiding one it does');

    // Every one of these sections has a kicker, so the Section Label field is
    // always justified -- including about, which was missing it entirely.
    ok(/class="section-label"/.test(markup),
      `${id}: the markup has a .section-label kicker for the label to drive`);
  });
}

// ---------------------------------------------------------------------------
// D. The save handler -- the only genuinely destructive path in this change
// ---------------------------------------------------------------------------
console.log('\n  saving does not delete hidden fields (admin.js)');

// The payload builder used to sit inline inside the "Save All Content" map.
// It has been lifted into a named function so the per-section Save button can
// send exactly the same shape -- two builders would mean a field that survives
// one button and not the other, and since the whole-document save is a replace,
// "does not survive" means "erased".
//
// So extract the function by brace-matching rather than by pinning the map's
// literal text, and separately assert the map still delegates to it. If a later
// change re-inlines a second copy into the map, the delegation assertion fails
// even though the extracted function would still evaluate happily.
function braceSliceFrom(src, needle) {
  const start = src.indexOf(needle);
  if (start === -1) return null;
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}

const SAVE_MAP_SRC = braceSliceFrom(ADMIN_JS, 'function buildSectionPayload(page, i) {');

ok(typeof SAVE_MAP_SRC === 'string' && SAVE_MAP_SRC.includes('storedSections'),
  'the save handler\'s section builder was lifted out of admin.js',
  'assertions below would be vacuous');

ok(/const sections = pages\.map\(\(page, i\) => buildSectionPayload\(page, i\)\);/.test(ADMIN_JS),
  'the whole-document save still routes through that one builder',
  'the map has grown its own inline copy again -- it can now drift from the per-section save');

// A stand-in for a Quill instance.
const quill = html => ({ root: { innerHTML: html } });

// Runs the shipped payload builder. Everything it closes over is injected, so
// this exercises the real branching rather than a paraphrase of it.
function buildSections(opts) {
  const aboutFields = {
    'ce-about-photo': '/uploads/profile.png',
    'ce-about-photo-alt': 'Profile photo',
    'ce-about-roles': 'Engineer\nWriter',
    'ce-about-company': 'Example',
  };
  const sandbox = {
    window: { SNFXCommunication: COMMUNICATION_CONFIG },
    document: {
      getElementById(id) {
        if (!Object.hasOwn(aboutFields, id)) throw new Error(`Unexpected section field: ${id}`);
        return { value: aboutFields[id] };
      },
    },
    pages: opts.pages,
    builtinPages: new Set(['about']),
    aboutEditor: opts.aboutEditor || quill(''),
    customEditors: opts.customEditors || {},
    currentCustomPages: opts.currentCustomPages || {},
    storedSections: opts.storedSections || {},
    getTimelineBodyHTML: () => '<timeline>',
    getGalleryBodyHTML: () => '<gallery>',
    getSplitBodyHTML: () => '<split>',
    getContactData: () => ({ email: 'a@b.c', socials: [] }),
    getInfraLinkRows: () => [{ name: 'stub', url: 'https://stub', icon: '*' }],
  };
  vm.createContext(sandbox);
  vm.runInContext(
    FIELDS_SRC + '\n' + SAVE_MAP_SRC +
    '\nthis.out = pages.map((page, i) => buildSectionPayload(page, i));',
    sandbox);
  return sandbox.out;
}

if (SAVE_MAP_SRC && FIELDS_SRC) {
  // 1. blog: Content box removed, so there is no body editor. The stored body
  //    must survive. This is the data-loss path.
  const blogOut = buildSections({
    pages: [{ id: 'blog', label: 'Blog', visible: true, template: 'builtin' }],
    customEditors: { blog: { title: quill('<p>New Blog Title</p>'), body: null } },
    storedSections: { blog: { title: '<p>old</p>', body: '<p>STORED BLOG BODY</p>' } },
  })[0];
  ok(blogOut.body === '<p>STORED BLOG BODY</p>',
    'blog: hiding the Content box preserves the stored body',
    `body was written back as ${JSON.stringify(blogOut.body)} -- PUT /api/admin/content is a whole-document replace, so that is data loss on disk`);
  ok(blogOut.title === '<p>New Blog Title</p>',
    'blog: the title the user actually edited is still saved',
    'preserving hidden fields must not clobber visible ones');

  // 2. tubeqr: neither field is shown, so there is no title editor at all. The
  //    unguarded `editors.title.root` would throw here and abort the whole map.
  let tubeThrew = null, tubeOut = null;
  try {
    tubeOut = buildSections({
      pages: [{ id: 'tubeqr', label: 'TubeQR', visible: true, template: 'builtin' }],
      customEditors: { tubeqr: { title: null, body: null } },
      storedSections: { tubeqr: { title: '<p><br></p>', body: '<p>STORED TUBEQR BODY</p>' } },
    })[0];
  } catch (e) { tubeThrew = e; }
  ok(!tubeThrew, 'tubeqr: a missing title editor does not throw',
    tubeThrew && `${tubeThrew.message} -- this aborts sections.map() and breaks Save All Content for EVERY section`);
  ok(tubeOut && tubeOut.title === '<p><br></p>' && tubeOut.body === '<p>STORED TUBEQR BODY</p>',
    'tubeqr: both hidden fields are preserved');

  // 3. The same, but for a whole document at once -- one throwing section must
  //    not be able to take its neighbours down with it.
  let allThrew = null, all = null;
  try {
    all = buildSections({
      pages: [
        { id: 'about', label: 'About', visible: true, template: 'about' },
        { id: 'blog', label: 'Blog', visible: true, template: 'builtin' },
        { id: 'tubeqr', label: 'TubeQR', visible: true, template: 'builtin' },
        { id: 'infra', label: 'Systems', visible: true, template: 'builtin' },
      ],
      aboutEditor: quill('<p>the bio</p>'),
      customEditors: {
        blog: { title: quill('<p>b</p>'), body: null },
        tubeqr: { title: null, body: null },
        infra: { title: quill('<p>i</p>'), body: null },
      },
      storedSections: {
        about: { title: '<p>Who I Am</p>', body: '<p>old bio</p>' },
        blog: { title: '', body: '<p>bb</p>' },
        tubeqr: { title: '', body: '<p>tt</p>' },
        infra: { title: '', body: '<p>ii</p>' },
      },
    });
  } catch (e) { allThrew = e; }
  ok(!allThrew, 'a full document with a fieldless section saves without throwing',
    allThrew && allThrew.message);
  ok(all && all.length === 4, 'every section still makes it into the payload');

  // 4. about lost its Title editor, so its stored title must be carried through
  //    rather than emptied -- and its bio must still come from the live editor.
  const aboutOut = all && all.find(s => s.id === 'about');
  ok(aboutOut && aboutOut.title === '<p>Who I Am</p>',
    'about: the stored title survives losing its Title editor');
  ok(aboutOut && aboutOut.body === '<p>the bio</p>',
    'about: the bio is still taken from the editor the user typed into');
  ok(aboutOut && aboutOut.label === 'About',
    'about: the label still reaches the payload, so the new input is wired through');
  ok(aboutOut && aboutOut.photo === '/uploads/profile.png'
    && aboutOut.photoAlt === 'Profile photo'
    && JSON.stringify(aboutOut.roles) === '["Engineer","Writer"]'
    && aboutOut.company === 'Example',
  'about: saved profile fields travel alongside the preserved title and edited bio');

  // 5. A section with nothing stored yet (just added) must not invent content.
  const fresh = buildSections({
    pages: [{ id: 'blog', label: 'Blog', visible: true, template: 'builtin' }],
    customEditors: { blog: { title: quill('<p>t</p>'), body: null } },
    storedSections: {},
  })[0];
  ok(fresh.body === '', 'a section with nothing stored saves an empty body rather than crashing');

  // 6. Custom pages are untouched by all of this.
  const customOut = buildSections({
    pages: [{ id: 'page-123', label: 'Notes', visible: true, template: 'text' }],
    customEditors: { 'page-123': { title: quill('<p>T</p>'), body: quill('<p>B</p>') } },
    storedSections: { 'page-123': { title: '<p>old</p>', body: '<p>old</p>' } },
  })[0];
  ok(customOut.title === '<p>T</p>' && customOut.body === '<p>B</p>',
    'a custom page still saves both fields straight from its editors',
    'the preserve step must only apply to fields that are actually hidden');

  // 7. command/kometa: recognised by template despite a generated id.
  const cmdOut = buildSections({
    pages: [{ id: 'page-9', label: 'Command', visible: true, template: 'command' }],
    customEditors: { 'page-9': { title: null, body: null } },
    storedSections: { 'page-9': { title: '<p>ct</p>', body: '<p>cb</p>' } },
  })[0];
  ok(cmdOut.title === '<p>ct</p>' && cmdOut.body === '<p>cb</p>',
    'a command page preserves both stored fields');
}

// ---------------------------------------------------------------------------
// E. The traps that only show up as source-level regressions
// ---------------------------------------------------------------------------
console.log('\n  guards against re-introducing the failure modes');

// builtinPages drives which page may be DELETED. The `builtinPages.has(page.id)`
// branch in the save handler writes nothing, leaving title:'' and body:'' -- it
// is dead today because only 'about' is in the set and about is caught earlier.
// Adding blog/infra/social/tubeqr to it looks like a tidy-up and would blank all
// four on the next save.
const BUILTIN_PAGES_SRC = (/^ {2}const builtinPages = new Set\(\[[^\]]*\]\);/m.exec(ADMIN_JS) || [null])[0];
ok(typeof BUILTIN_PAGES_SRC === 'string', 'builtinPages was found in admin.js');
ok(BUILTIN_PAGES_SRC && !/'(blog|infra|social|tubeqr|shop|contact)'/.test(BUILTIN_PAGES_SRC),
  'builtinPages still contains only \'about\'',
  'adding a section here activates the save handler\'s dead branch, which writes empty title and body');

ok(!/aboutTitleEditor/.test(ADMIN_JS),
  'the about Title editor is gone from admin.js',
  'about has no heading element on the page, so the field had nothing to render into');
ok(!/id="ce-about-title"/.test(ADMIN_HTML),
  'the about Title field is gone from the admin markup');
ok(/id="ce-about-label"/.test(ADMIN_HTML),
  'the about Section Label field exists in the admin markup',
  'about was the only section whose label could not be edited from the editor');

// The hardcoded headings are the fallback path. Deleting them, or blanking one,
// would mean an empty stored title or a failed /api/content renders a blank
// heading. Assert STRUCTURE and non-emptiness, not wording: pinning the exact
// text turns this into a tripwire that goes red whenever someone legitimately
// retitles a section, which is the very thing the content editor exists to do.
const hardcodedTitles = INDEX_HTML.match(/<h2 class="section-title">([^<]*)<\/h2>/g) || [];
ok(hardcodedTitles.length === 3,
  'index.html still has exactly three .section-title headings (blog, infra, social)',
  `found ${hardcodedTitles.length} -- the binding pass keys off this element, so adding or removing one changes which sections bind`);
ok(hardcodedTitles.every(t => /<h2 class="section-title">\s*\S[^<]*<\/h2>/.test(t)),
  'every hardcoded heading has non-empty text as the fallback',
  'an empty stored title leaves the markup untouched -- if the markup is blank too, the heading disappears');

// Rich text painted into an <h2> nests a <p>, whose default margins would break
// the heading. Same idiom as #contact-title-content.
ok(/\.section-title p\s*\{[^}]*margin:\s*0/.test(STYLE_CSS.replace(/\.section-title h1,\s*\n\.section-title h2,\s*\n/g, '')) ||
   /\.section-title h1,\s*\.section-title h2,\s*\.section-title p\s*\{\s*margin:\s*0;/.test(STYLE_CSS.replace(/\n\s*/g, ' ')),
  'nested <p> margins are reset inside .section-title',
  'a stored title is rich text -- without this the heading spacing breaks');
ok(!/\.section-title (h1|h2|p)[^{]*\{[^}]*color:\s*inherit/.test(STYLE_CSS),
  'the reset does not force colour to inherit',
  'an inline colour in a stored title is the author\'s choice');

async function checkProductModuleReload() {
  const assert = require('node:assert/strict');
  const ownership = APP_JS.match(/^  const frostStandalonePage = .+;$/m)?.[0];
  const listener = APP_JS.match(/^  window\.addEventListener\('snfx:product-modules', event => \{[^]*?^  \}\);/m)?.[0];
  const validator = APP_JS.match(/^  function requireContentSections\(content\) \{[^]*?^  \}/m)?.[0];
  const start = APP_JS.indexOf('  function renderSections(content) {');
  const end = APP_JS.indexOf('    // Fill custom page content', start);
  const reload = APP_JS.match(/^  async function reloadSections\(\) \{[^]*?^  \}/m)?.[0];
  assert(ownership && listener && validator && start > 0 && end > start && reload,
    'Execute the shipped page ownership, module listener and section reload path');
  const frostHtml = fs.readFileSync(path.join(ROOT, 'public/frost/index.html'), 'utf8');
  assert.match(frostHtml, /<body data-frost-standalone="true">/);
  assert(!/id="scroll-container"/.test(frostHtml), 'Standalone Frost deliberately has no section container');
  for (const standalone of [true, false]) {
    let onModules;
    let modules;
    let fetches = 0, renders = 0, resets = 0, reveals = 0, refreshes = 0;
    let missingContainer = standalone;
    const warnings = [];
    const context = {
      window: {
        SNFXProductModules: { 'home-automation': { enabled: false } },
        SNFXCommunication: COMMUNICATION_CONFIG,
        addEventListener(name, callback) {
          assert.equal(name, 'snfx:product-modules');
          onModules = callback;
        },
        resetHeart() { resets++; },
        wireCustomPageReveals() { reveals++; },
        ScrollTrigger: { refresh() { refreshes++; } },
      },
      document: {
        body: { dataset: { frostStandalone: String(standalone) } },
        getElementById(id) {
          if (id !== 'scroll-container') return null;
          renders++;
          return missingContainer ? null : { appendChild() {} };
        },
      },
      renderedCustomIds: new Set(), renderedAuthState: false,
      console: { warn: (...args) => warnings.push(args) },
      fetch: async url => {
        assert.equal(url, '/api/content');
        fetches++;
        return { ok: true, json: async () => ({ sections: [], productModules: modules }) };
      },
    };
    vm.createContext(context);
    vm.runInContext(ownership + '\n' + validator + '\n' + APP_JS.slice(start, end)
      + '\n  }\n' + reload + '\n' + listener, context);
    async function dispatch(detail) {
      modules = detail;
      onModules({ detail });
      await new Promise(setImmediate);
    }
    for (const enabled of [true, false]) {
      const detail = { 'home-automation': { enabled }, media: { enabled: true } };
      await dispatch(detail);
      assert.equal(context.window.SNFXProductModules, detail, 'Module state still propagates on either page');
    }
    assert.equal(warnings.length, 0,
      'Valid module changes do not emit reload errors: ' + warnings.map(args => args[1].message).join('; '));
    assert(resets >= 1, 'Disabling home automation still clears its runtime');
    if (standalone) assert.equal(resets, 1, 'Standalone Frost only performs module cleanup');
    assert.equal(fetches, standalone ? 0 : 2, 'Only the main site fetches sections when modules change');
    assert.equal(renders, standalone ? 0 : 2, 'Only the main site renders sections when modules change');
    assert.equal(reveals, standalone ? 0 : 2, 'Main-site reloads still reveal new sections');
    assert.equal(refreshes, standalone ? 0 : 2, 'Main-site reloads still refresh scroll animations');
    const previous = { 'home-automation': { enabled: false }, media: { enabled: false } };
    await dispatch(previous);
    assert.equal(context.window.SNFXProductModules, previous, 'Unchanged home automation still propagates other module changes');
    await dispatch({ 'home-automation': { enabled: 'true' } });
    assert.equal(context.window.SNFXProductModules, previous, 'Invalid events do not replace module state');
    assert.equal(fetches, standalone ? 0 : 2, 'Unchanged and invalid events do not reload sections');
    if (!standalone) {
      missingContainer = true;
      await dispatch({ 'home-automation': { enabled: true } });
      assert.equal(fetches, 3, 'A section page with a broken DOM still attempts its reload');
      assert.equal(warnings.length, 1, 'A missing container on the main site is still reported');
      assert.match(warnings[0][1].message, /^Missing #scroll-container; cannot render sections:/);
    }
  }
  pass++;
  console.log('  \u2713 product-module events skip standalone section work, preserve cleanup and reload the main site');
}

async function checkVisibilityFailures() {
  const assert = require('node:assert/strict');
  const ids = ['about', 'blog', 'shop', 'tubeqr', 'contact', 'infra', 'social'];
  for (const id of ids) {
    const tag = INDEX_HTML.match(new RegExp(`<section\\b[^>]*id="${id}"[^>]*>`))?.[0];
    assert(tag, 'Find actual section markup: ' + id);
    assert.match(tag, /class="[^"]*\bhidden\b/, id + ' must be hidden before content loads');
  }
  assert.match(STYLE_CSS, /\.hidden\s*\{[^}]*display:\s*none\s*!important/);
  const validator = APP_JS.match(/^  function requireContentSections\(content\) \{[^]*?^  \}/m)?.[0];
  const start = APP_JS.indexOf('  function renderSections(content) {');
  const end = APP_JS.indexOf('    // Fill custom page content', start);
  const load = APP_JS.match(/^  async function loadContent\(\) \{[^]*?^  \}/m)?.[0];
  const reload = APP_JS.match(/^  async function reloadSections\(\) \{[^]*?^  \}/m)?.[0];
  assert(validator && start > 0 && end > start && load && reload, 'Execute nonempty shipped visibility/load code');
  const nodes = Object.fromEntries(ids.map(id => {
    const classes = new Set(['hidden']);
    return [id, { style: {}, classList: {
      add: value => classes.add(value), remove: value => classes.delete(value),
      contains: value => classes.has(value),
    }, closest() { return this; } }];
  }));
  let response;
  let postsFail = false;
  let warnings = 0;
  const context = {
    window: { SNFXTime: { ready: Promise.resolve() }, SNFXCommunication: COMMUNICATION_CONFIG },
    renderedAuthState: false, renderedCustomIds: new Set(),
    document: { getElementById: id => id === 'scroll-container' ? { appendChild() {} } : nodes[id] },
    renderPosts() {}, console: { warn() { warnings++; } },
    fetch: async url => {
      if (url === '/api/posts') return { ok: !postsFail, status: postsFail ? 503 : 200, json: async () => [] };
      if (response instanceof Error) throw response;
      return response;
    },
  };
  vm.createContext(context);
  vm.runInContext(validator + '\n' + APP_JS.slice(start, end) + '\n  }\n' + load + '\n' + reload, context);
  const visible = () => !nodes.shop.classList.contains('hidden') && nodes.shop.style.display !== 'none';
  const valid = sections => ({ ok: true, status: 200, json: async () => ({ sections }) });
  for (const fixture of [
    new Error('network unavailable'),
    { ok: false, status: 503, json: async () => ({ sections: [{ id: 'shop', visible: true }] }) },
    valid(undefined), valid(null), valid({ shop: true }), valid([null]),
    valid([{ id: 'shop', visible: 'false' }]),
    { ok: true, json: async () => { throw new SyntaxError('Invalid JSON'); } },
  ]) {
    response = fixture;
    await context.loadContent();
    assert.equal(visible(), false, 'Failed initial loads cannot expose Shop');
    assert.equal(await context.reloadSections(), false, 'Failed reloads remain explicit failures');
    assert.equal(visible(), false, 'Failed reloads cannot expose Shop');
  }
  assert.equal(warnings, 16, 'Every failed initial/reload attempt is reported');
  response = valid([{ id: 'shop', visible: false }]);
  await context.loadContent();
  assert.equal(visible(), false);
  response = valid([{ id: 'shop', visible: true }]);
  await context.loadContent();
  assert.equal(visible(), true, 'Only explicit saved visibility reveals Shop');
  response = valid([{ id: 'shop', visible: false }]);
  postsFail = true;
  await context.loadContent();
  assert.equal(visible(), false, 'Blog response failure cannot block applying saved page visibility');
  postsFail = false;
  response = valid([]);
  assert.equal(await context.reloadSections(), true, 'An empty valid page list is not a failed read');
  assert.equal(visible(), false);
  assert.equal(context.window._snfxSections.length, 0, 'No legacy pages are invented for an empty list');
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const routes = {};
  let savedContent;
  let serverWarnings = 0;
  let moduleSelection;
  const productModules = require('../lib/productModuleLifecycle').createProductModuleLifecycle({
    repository: {
      setIfAbsent: async (_scope, _key, value) => (moduleSelection ??= value),
      set: async (_scope, _key, value) => (moduleSelection = value),
    },
  });
  await productModules.initialize({ fresh: true });
  const serverContext = {
    app: { get: (route, handler) => { routes[route] = handler; } },
    readJSON: () => savedContent, migrateInfraLinksIntoContent() {},
    sessionGuard: require('../lib/sessionGuard'),
    productModules, getSectionTitleFallbacks: () => ({}),
    contentSections: { sectionVersions: () => ({}) },
    sanitizeSiteMetadata: value => value, require: () => ({ CANONICAL_ORIGIN: 'https://example.test' }),
    escapeMetadata: value => value, console: { error() { serverWarnings++; } },
  };
  function loadServerRoutes(source) {
    for (const name of ['publicContentView', 'moduleContentView']) {
      const helper = source.match(new RegExp(`^function ${name}\\([^]*?^\\}`, 'm'))?.[0];
      assert(helper, 'Find actual server projection ' + name);
      vm.runInNewContext(helper, serverContext);
    }
    for (const route of ['/api/content', '/sitemap.xml']) {
      const handler = source.match(new RegExp(`app\\.get\\('${route.replace('.', '\\.')}',[^]*?^\\}\\);`, 'm'))?.[0];
      assert(handler, 'Find actual server handler ' + route);
      vm.runInNewContext(handler, serverContext);
    }
  }
  loadServerRoutes(serverSource);
  function callRoute(route, { query = {}, authenticated = false } = {}) {
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; },
      type() { return this; }, set() {}, json(body) { this.body = body; }, send(body) { this.body = body; } };
    routes[route]({ session: { authenticated, createdAt: Date.now() }, query }, response);
    return response;
  }
  for (savedContent of [null, {}, { sections: null }]) {
    for (const route of Object.keys(routes)) {
      const response = callRoute(route);
      assert.equal(response.statusCode, 503, 'Missing saved content is not a successful default document');
      assert(!JSON.stringify(response.body).includes('shop'), 'No route invents Shop visibility');
    }
  }
  assert.equal(serverWarnings, 6);
  savedContent = { sections: [] };
  assert.equal(callRoute('/api/content').statusCode, 200, 'Empty configured sections remain valid');
  assert(!callRoute('/sitemap.xml').body.includes('#shop'));
  savedContent = { sections: [{ id: 'shop', visible: false }, { id: 'blog', visible: true }] };
  assert(!callRoute('/sitemap.xml').body.includes('#shop'));
  assert(callRoute('/sitemap.xml').body.includes('#blog'), 'Valid public sections still appear in sitemap');
  savedContent = { sections: [
    { id: 'blog', visible: true, links: [{ url: 'https://private.invalid' }] },
    { id: 'social', visible: true },
    { id: 'custom-social', template: 'social', visible: true },
    { id: 'kometa', visible: true },
    { id: 'private', visible: true, authOnly: true },
  ] };
  function checkAnonymousProjection() {
    for (const query of [{}, { editor: '1' }]) {
      const view = callRoute('/api/content', { query }).body;
      assert.deepEqual(Array.from(view.sections, section => section.id), ['blog'],
        'Anonymous editor input cannot expose disabled modules or private sections');
      assert(!view.sections[0].links, 'Actual public projection removes private links');
      assert.equal(view.productModules.social.enabled, false);
    }
  }
  checkAnonymousProjection();
  const editorView = callRoute('/api/content', { query: { editor: '1' }, authenticated: true }).body;
  assert.equal(editorView.sections.length, 5, 'Authenticated editor retains saved compositions without enabling them');
  assert.deepEqual(Array.from(callRoute('/api/content', { authenticated: true }).body.sections,
    section => section.id), ['blog', 'private'], 'Authenticated normal reads still exclude disabled modules');
  for (const [before, after] of [
    ["const editor = req.query.editor === '1' && authed;", "const editor = req.query.editor === '1';"],
    ['const view = editor ? content : moduleContentView(content);', 'const view = content;'],
    ['authed ? view : publicContentView(view)', 'view'],
    ['productModules.templateEnabled(section.template) && ', ''],
    [' && productModules.templateEnabled(section.id)', ''],
  ]) {
    assert.equal(serverSource.split(before).length, 2, 'The projection mutation anchor must be unique');
    const planted = serverSource.replace(before, after);
    loadServerRoutes(planted);
    assert.throws(checkAnonymousProjection, assert.AssertionError, before);
  }
  loadServerRoutes(serverSource);
  await productModules.transition('social', 'install');
  await productModules.transition('social', 'enable');
  assert.deepEqual(Array.from(callRoute('/api/content').body.sections, section => section.id),
    ['blog', 'social', 'custom-social'], 'Actual module enablement restores only its public compositions');
  pass++;
  console.log('  \u2713 saved visibility fails closed on network, HTTP, malformed and missing content; explicit visibility and empty lists recover correctly');
}

checkProductModuleReload().then(checkVisibilityFailures).then(() => {
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exitCode = fail ? 1 : 0;
}).catch(error => { console.error(error); process.exitCode = 1; });
