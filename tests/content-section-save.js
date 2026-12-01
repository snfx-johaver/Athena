'use strict';

/**
 * Per-section save: PUT /api/admin/content/section/:id
 *
 * WHY THE ROUTE EXISTS AT ALL
 *
 * PUT /api/admin/content replaces the WHOLE document. A per-section Save
 * button wired to it would therefore re-send every other section as well --
 * including whatever those sections looked like when the page was LOADED. Edit
 * Contact in one tab, edit About in another, save About: Contact silently
 * reverts. The user never sees an error, because from the server's point of
 * view nothing went wrong. That is the lost-update this route removes.
 *
 * WHAT THIS FILE GUARDS, IN ORDER
 *
 *   2. one sanitiser, not two. The rules used to live inline inside the
 *      whole-document PUT; a second route needed the same rules and the cheap
 *      way to get them is to copy the literal. Two sanitisers are identical the
 *      day they are written and quietly different a year later, so section 2
 *      drives a fully-populated section through BOTH paths and demands the same
 *      bytes out.
 *   3. absent means UNCHANGED. The whole-document sanitiser reads a missing key
 *      as empty, which is right for a full replacement and catastrophic for a
 *      patch -- it would blank authOnly on every section whose editor block has
 *      no Admin checkbox.
 *   4. the version token. Deterministic over what is stored, or the first save
 *      after a deploy 409s for no reason.
 *   5-8. the route itself, executed. Not a replica of it: section 5 lifts the
 *      real handler out of server.js and runs it, so a change to the shipped
 *      code that this file does not anticipate shows up as a failure here
 *      rather than passing against a stand-in that nobody deploys.
 */

const fs = require('fs');
const path = require('path');

const contentSections = require('../lib/contentSections');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const SERVER_PATH = path.join(__dirname, '..', 'server.js');
const SERVER_SRC = fs.readFileSync(SERVER_PATH, 'utf8');

// A section that exercises every key the sanitiser knows about, so "the two
// paths agree" is a claim about all of them and not just the two that a
// minimal fixture happens to carry.
function fullSection() {
  return {
    id: 'contact',
    label: 'Get In Touch',
    visible: true,
    authOnly: false,
    sortOrder: 3,
    template: 'contact',
    navImage: '/images/agents/envoy.png',
    title: '<p>Contact</p>',
    body: '<p>Say hello.</p>',
    email: 'joris@example.com',
    socials: [
      { name: 'GitHub', url: 'https://github.com/snfx', icon: 'github' },
      { name: 'Twitter', url: '#' },
    ],
    links: [
      { name: 'Jellyfin', url: 'http://192.168.1.10:8096', icon: '\ud83c\udfac' },
    ],
  };
}

/**
 * Lift the shipped route handler out of server.js and make it callable.
 *
 * server.js listens on require and needs Postgres, so it cannot simply be
 * imported here. Extracting the handler is the compromise: the code under test
 * is the code that ships, and its collaborators (readJSON/writeJSON/dal) are
 * supplied by the caller so the effects are observable.
 */
function extractHandler(routeLiteral, deps, source = SERVER_SRC) {
  const at = source.indexOf(routeLiteral);
  if (at === -1) return null;
  const argStart = source.indexOf('(req, res) =>', at);
  if (argStart === -1) return null;
  let i = source.indexOf('{', argStart);
  let depth = 0;
  for (let j = i; j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') {
      depth--;
      if (depth === 0) {
        const src = source.slice(argStart, j + 1);
        const names = Object.keys(deps);
        // eslint-disable-next-line no-new-func
        const make = new Function(...names, `return ${src};`);
        return { fn: make(...names.map(n => deps[n])), src };
      }
    }
  }
  return null;
}

function fakeRes() {
  const res = { statusCode: 200, body: null, ended: false };
  res.status = code => { res.statusCode = code; return res; };
  res.json = payload => { res.body = payload; res.ended = true; return res; };
  return res;
}

(async function main() {
  console.log('\n=== CONTENT SECTION SAVE ===\n');

  // 1. THE FIXTURE IS NOT EMPTY.
  //
  // Anti-vacuous floor: section 2 compares two sanitiser outputs, and two
  // empty objects compare equal.
  console.log('1. the fixture actually carries content');
  const probe = contentSections.sanitizeSection(fullSection(), 3);
  ok(probe.errors.length === 0, 'the fixture sanitises cleanly',
    JSON.stringify(probe.errors));
  ok(Object.keys(probe.section).length >= 8,
    'and produces a section with every key populated',
    `got ${JSON.stringify(Object.keys(probe.section))}`);
  ok(probe.section.socials.length === 2 && probe.section.links.length === 1,
    'including both collections');
  const legacyGrid = contentSections.sanitizeSection({
    id: 'legacy-grid',
    label: 'Architecture',
    template: 'architecture',
  }, 0).section;
  ok(legacyGrid.label === 'Architecture',
    'saving an Architecture label does not silently rename it to Grid');
  const customGrid = contentSections.sanitizeSection({
    id: 'custom-grid',
    label: 'My systems',
    template: 'architecture',
  }, 0).section;
  ok(customGrid.label === 'My systems',
    'a deliberately customized Grid label remains editable');
  const heart = contentSections.sanitizeSection({
    id: 'my-household', label: 'Home', template: 'heart',
    visible: true, authOnly: false, sortOrder: 7,
  }, 0).section;
  ok(heart.authOnly && heart.visible && heart.sortOrder === 7 && heart.id === 'my-household',
    'Home keeps the configured section ID, visibility and order but cannot be made public');
  for (const template of require('../public/js/communication/config').templates) {
    const result = contentSections.sanitizeSection({ id: 'private-workspace', template, visible: true, authOnly: false }, 0);
    ok(result.section.template === template && result.section.authOnly && result.errors.length === 0,
      'Communication template survives saving and stays private: ' + template);
  }
  const nav = '/images/agents/grid-tag.png';
  const storedNav = { ...fullSection(), navImage: nav };
  ok(contentSections.sanitizeSection(contentSections.mergeSectionPatch(storedNav, { title: 'Updated' }), 0).section.navImage === nav,
    'saving section text preserves its menu image');
  ok(contentSections.sanitizeContent({ sections: [fullSection()] }, { sections: [storedNav] }).content.sections[0].navImage
    === fullSection().navImage, 'an explicitly selected menu image replaces the old selection');
  const oldClient = fullSection();
  delete oldClient.navImage;
  ok(contentSections.sanitizeContent({ sections: [oldClient] }, { sections: [storedNav] }).content.sections[0].navImage === nav,
    'an older whole-document editor cannot erase the stored menu image');
  ok(contentSections.sanitizeSection({ ...storedNav, navImage: '' }, 0).section.navImage === '',
    'removing an image persists an explicit empty selection');
  for (const navImage of ['javascript:alert(1)', '//elsewhere/image.png', '/images/agents/../secret.png',
    '/images/agents/%2e%2e.png', '/images/agents/image.svg', '/uploads/other.png', null, 1]) {
    ok(contentSections.sanitizeSection({ ...storedNav, navImage }, 0).errors.some(error => error.field === 'navImage'),
      'unsafe or out-of-library menu image is rejected: ' + JSON.stringify(navImage));
  }

  // 2. ONE SANITISER, PROVEN.
  console.log('\n2. both routes sanitise identically');

  // The whole-document path, exactly as PUT /api/admin/content calls it.
  const whole = contentSections.sanitizeContent({
    hero: {}, sections: [
      { id: 'about', label: 'About', template: 'about', title: 'A', body: 'B' },
      { id: 'blog', label: 'Blog', template: 'builtin' },
      { id: 'x', label: 'X', template: 'custom' },
      fullSection(),
    ],
  });
  const viaWhole = whole.content.sections[3];

  // The per-section path, exactly as the new route calls it: merge onto the
  // stored section, then sanitise.
  const merged = contentSections.mergeSectionPatch(fullSection(), fullSection());
  const viaSection = contentSections.sanitizeSection(merged, 3).section;

  ok(JSON.stringify(viaWhole) === JSON.stringify(viaSection),
    'a fully-populated section comes out byte-identical from both paths',
    `whole:   ${JSON.stringify(viaWhole)}\n      section: ${JSON.stringify(viaSection)}`);

  // And that is because there is literally one function, not two that agree.
  ok(/contentSections\.sanitizeContent\(/.test(SERVER_SRC),
    'the whole-document route calls the shared sanitiser');
  ok(/contentSections\.sanitizeSection\(/.test(SERVER_SRC),
    'and so does the per-section route');
  const inlineSanitiser = /sections:\s*\(?\s*(?:req\.body\.sections|sections)\s*\|\|\s*\[\]\s*\)?\s*\.map\(/;
  ok(!inlineSanitiser.test(SERVER_SRC),
    'and server.js no longer maps sections through an inline literal',
    'an inline copy is the drift this file exists to catch');

  // Nasty input must be cleaned the same way by both, not just clean input.
  const nasty = {
    id: 'contact', label: 'x'.repeat(500), template: 'contact',
    socials: [{ name: 'E', url: 'javascript:alert(1)', icon: 'nope' }],
    links: [{ name: 'L', url: 'ftp://evil.example', icon: '\u2795' }],
  };
  const nastyWhole = contentSections.sanitizeContent({ sections: [nasty] });
  const nastySection = contentSections.sanitizeSection(
    contentSections.mergeSectionPatch(nasty, nasty), 0);
  ok(JSON.stringify(nastyWhole.content.sections[0]) === JSON.stringify(nastySection.section),
    'and hostile input is cleaned identically by both paths',
    `whole:   ${JSON.stringify(nastyWhole.content.sections[0])}\n`
    + `      section: ${JSON.stringify(nastySection.section)}`);
  ok(nastyWhole.errors.length === nastySection.errors.length
     && nastyWhole.errors.length > 0,
    'and both report the same number of problems -- a non-zero number',
    `${nastyWhole.errors.length} vs ${nastySection.errors.length}`);

  // 3. ABSENT MEANS UNCHANGED.
  console.log('\n3. a patch leaves out what it does not mean to change');
  const stored = fullSection();
  stored.authOnly = true;
  stored.visible = false;

  const patched = contentSections.mergeSectionPatch(stored, { title: '<p>New</p>' });
  ok(patched.title === '<p>New</p>', 'the supplied key is applied');
  ok(patched.authOnly === true,
    'an ABSENT authOnly keeps its stored value',
    'the whole-document sanitiser reads absent as false, which would silently '
    + 'publish every private section saved through this route');
  ok(patched.visible === false, 'and so does an absent visible');
  ok(patched.body === stored.body, 'and an absent body is not blanked');
  ok(JSON.stringify(patched.socials) === JSON.stringify(stored.socials),
    'and absent collections are not emptied');

  // An explicitly-false value is a value, not an absence.
  const explicitly = contentSections.mergeSectionPatch(stored, { authOnly: false });
  ok(explicitly.authOnly === false,
    'but an EXPLICIT false is honoured',
    'otherwise a section could never be un-privated through this route');
  const emptied = contentSections.mergeSectionPatch(stored, { socials: [] });
  ok(Array.isArray(emptied.socials) && emptied.socials.length === 0,
    'and an explicit empty array really does clear the collection');

  // id and sortOrder are not patchable.
  const hijack = contentSections.mergeSectionPatch(stored, {
    id: 'about', sortOrder: 0, evil: 'yes',
  });
  ok(hijack.id === 'contact',
    'a body cannot rename the section the URL named',
    'otherwise "save contact" could overwrite about');
  ok(hijack.sortOrder === stored.sortOrder,
    'and cannot reorder the nav',
    'sortOrder only means something relative to siblings this request cannot see');
  ok(!('evil' in hijack), 'and an unknown key is not introduced into content.json');

  // 4. THE VERSION TOKEN.
  console.log('\n4. the version token is deterministic and sensitive');
  const vA = contentSections.sectionVersion(fullSection(), 3);
  const vB = contentSections.sectionVersion(fullSection(), 3);
  ok(typeof vA === 'string' && vA.length >= 8, 'it is a non-trivial string', vA);
  ok(vA === vB, 'the same section hashes the same twice');

  const reordered = fullSection();
  const keys = Object.keys(reordered).reverse();
  const shuffled = {};
  keys.forEach(k => { shuffled[k] = reordered[k]; });
  ok(contentSections.sectionVersion(shuffled, 3) === vA,
    'key order in the stored JSON does not change it',
    'sanitising before hashing is what makes this true -- without it, the first '
    + 'save after any reshuffle would 409 for no reason');

  const changed = fullSection();
  changed.title = '<p>Different</p>';
  ok(contentSections.sectionVersion(changed, 3) !== vA, 'but a changed title does');
  const changedIcon = fullSection();
  changedIcon.socials[0].icon = 'youtube';
  ok(contentSections.sectionVersion(changedIcon, 3) !== vA, 'and so does a changed icon');
  const changedLink = fullSection();
  changedLink.links[0].url = 'http://192.168.1.11:8096';
  ok(contentSections.sectionVersion(changedLink, 3) !== vA, 'and a changed infra link');

  const versions = contentSections.sectionVersions([
    { id: 'a', label: 'A' }, { id: 'b', label: 'B' },
  ]);
  ok(versions.a && versions.b && versions.a !== versions.b,
    'sectionVersions keys by id and distinguishes siblings',
    JSON.stringify(versions));
  const viaDoc = contentSections.sectionVersions({
    sections: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
  });
  ok(JSON.stringify(viaDoc) === JSON.stringify(versions),
    'and accepts the document or a bare array, identically',
    'the wrong shape used to return {} -- which reads as "no sections" and '
    + 'would 428 every per-section save without saying why');
  ok(Object.keys(contentSections.sectionVersions(null)).length === 0
     && Object.keys(contentSections.sectionVersions({})).length === 0,
    'while a genuinely empty input is still an empty map');

  // 5. THE SHIPPED HANDLER, EXECUTED.
  console.log('\n5. the real route handler runs');

  let written = null;
  const audits = [];
  const deps = {
    contentSections,
    productModules: { compositionError: () => null },
    // Supplied because the shipped handler now calls it to report which fields
    // the PUBLIC copy will lose. The real function, not a stub: this file's
    // whole premise is that it runs the code that ships, and a stub here would
    // quietly excuse a change in what that call returns.
    previewPublicScrub: require('../lib/publicPayloadGuard').previewPublicScrub,
    readJSON: () => JSON.parse(JSON.stringify(DISK)),
    writeJSON: (file, data) => { written = { file, data }; },
    dal: { audit: { log: (...a) => audits.push(a) } },
    syncSiteContentEmbeddings: () => Promise.resolve(),
    contentSanitiseError: errors => ({ error: 'Invalid content', details: errors }),
    console: { log() {}, warn() {}, error() {} },
  };

  const DISK = {
    hero: { title: 'Hero' },
    sections: [
      { id: 'about', label: 'About', template: 'about', title: 'About', body: 'Bio', sortOrder: 0 },
      fullSection(),
    ],
  };

  const extracted = extractHandler("app.put('/api/admin/content/section/:id'", deps);
  ok(extracted !== null,
    "the PUT /api/admin/content/section/:id handler was located in server.js",
    'every assertion in sections 5-8 is vacuous without it');
  if (!extracted) {
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(1);
  }
  const handler = extracted.fn;

  ok(/requireAuth/.test(SERVER_SRC.slice(
      SERVER_SRC.indexOf("app.put('/api/admin/content/section/:id'"),
      SERVER_SRC.indexOf("app.put('/api/admin/content/section/:id'") + 120))
     && /verifyCsrf/.test(SERVER_SRC.slice(
      SERVER_SRC.indexOf("app.put('/api/admin/content/section/:id'"),
      SERVER_SRC.indexOf("app.put('/api/admin/content/section/:id'") + 120)),
    'and it is mounted behind requireAuth AND verifyCsrf',
    'a write route reachable without either is the bug, not the feature');

  function call(id, body) {
    written = null;
    const res = fakeRes();
    handler({
      params: { id },
      body,
      ip: '127.0.0.1',
      session: { username: 'joris' },
    }, res);
    return res;
  }

  const goodVersion = contentSections.sectionVersion(DISK.sections[1], 1);

  // 6. THE FAILURE MODES.
  console.log('\n6. it refuses what it should refuse');

  const unknown = call('does-not-exist', { baseVersion: goodVersion, title: 'x' });
  ok(unknown.statusCode === 404, 'an unknown id is a 404', `got ${unknown.statusCode}`);
  ok(written === null, 'and writes nothing',
    'a 404 that still creates a section would be worse than the 500 it replaced');

  // The id is matched RAW. `cont!act` must not be normalised onto `contact`.
  const fuzzy = call('cont!act', { baseVersion: goodVersion, title: 'x' });
  ok(fuzzy.statusCode === 404,
    'an id that would only match after sanitising is still a 404',
    'normalising here would let one section be written through another\'s URL');
  ok(written === null, 'and still writes nothing');

  const noVersion = call('contact', { title: 'x' });
  ok(noVersion.statusCode === 428,
    'a body with no baseVersion is refused',
    `got ${noVersion.statusCode} -- a check the client can skip by omission is not a check`);
  ok(written === null, 'and writes nothing');

  const blankVersion = call('contact', { baseVersion: '', title: 'x' });
  ok(blankVersion.statusCode === 428, 'and an empty baseVersion is refused too');

  const nonString = call('contact', { baseVersion: { toString: () => goodVersion }, title: 'x' });
  ok(nonString.statusCode === 428,
    'and a non-string baseVersion cannot smuggle its way past the comparison');

  const stale = call('contact', { baseVersion: 'deadbeefdeadbeef', title: 'x' });
  ok(stale.statusCode === 409,
    'a stale baseVersion is a LOUD 409',
    `got ${stale.statusCode} -- the one outcome ruled out is the stale write silently winning`);
  ok(written === null, 'and the stale write is not applied');
  ok(stale.body && typeof stale.body.error === 'string' && stale.body.error.length > 20,
    'with an error a human can act on', JSON.stringify(stale.body));
  ok(stale.body && stale.body.currentVersion === goodVersion,
    'and the current token, so a client could resync deliberately');

  const badIcon = call('contact', {
    baseVersion: goodVersion,
    socials: [{ name: 'M', url: '#', icon: 'mastodon' }],
  });
  ok(badIcon.statusCode === 400,
    'an icon outside the known set is a 400, not a silent coercion',
    `got ${badIcon.statusCode}`);
  ok(written === null, 'and nothing is written');

  // 7. THE HAPPY PATH, AND THE SIBLINGS.
  console.log('\n7. it updates one section and only one');

  const okRes = call('contact', {
    baseVersion: goodVersion,
    title: '<p>New Title</p>',
    socials: [{ name: 'GitHub', url: 'https://github.com/snfx', icon: 'youtube' }],
  });
  ok(okRes.statusCode === 200, 'a valid save succeeds', `got ${okRes.statusCode}`);
  ok(written !== null && written.file === 'content.json', 'and writes content.json');

  const out = written.data;
  ok(out.sections.length === DISK.sections.length,
    'the document still has the same number of sections');
  ok(JSON.stringify(out.sections[0]) === JSON.stringify(DISK.sections[0]),
    'the SIBLING section is byte-identical to what was on disk',
    'this is the lost-update the whole route exists to prevent\n'
    + `      before: ${JSON.stringify(DISK.sections[0])}\n`
    + `      after:  ${JSON.stringify(out.sections[0])}`);
  ok(JSON.stringify(out.hero) === JSON.stringify(DISK.hero),
    'and so is the hero block, which this route never mentions');

  const savedContact = out.sections[1];
  ok(savedContact.title === '<p>New Title</p>', 'the targeted section took the edit');
  ok(savedContact.socials.length === 1 && savedContact.socials[0].icon === 'youtube',
    'including the icon choice');
  ok(savedContact.email === 'joris@example.com',
    'a field the patch did not mention survived',
    'merge-then-sanitise -- the whole-document sanitiser would have blanked it');
  ok(Array.isArray(savedContact.links) && savedContact.links.length === 1,
    'and so did the infra links',
    'losing these on a contact save would be the item-4 data loss, via item 1');
  ok(savedContact.id === 'contact', 'the id is unchanged');

  ok(okRes.body && okRes.body.success === true, 'the response reports success');
  ok(okRes.body && okRes.body.version
     && okRes.body.version === contentSections.sectionVersion(savedContact, 1),
    'and returns the NEW token, so a second save from the same tab is not a 409',
    'without this the button works exactly once per page load');
  ok(okRes.body && okRes.body.version !== goodVersion,
    'which differs from the one that was submitted');
  ok(audits.length === 1 && audits[0][1] === 'content_section_updated',
    'and the write is audited', JSON.stringify(audits));

  // 8. THE WHOLE-DOCUMENT SAVE IS STILL THERE.
  //
  // The brief is explicit that the per-section button is an ADDITION.
  console.log('\n8. the whole-document save still exists');
  ok(/app\.put\('\/api\/admin\/content',\s*requireAuth,\s*verifyCsrf/.test(SERVER_SRC),
    'PUT /api/admin/content is still mounted, still behind auth and CSRF');
  const ADMIN_SRC = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
  ok(/getElementById\('save-content-btn'\)/.test(ADMIN_SRC),
    'and the admin UI still wires "Save All Content"');
  ok(/window\.saveContentSection\s*=/.test(ADMIN_SRC),
    'alongside the new per-section save');
  ok(/buildSectionPayload/.test(ADMIN_SRC),
    'both of which build their payload from ONE function',
    'two payload builders drift exactly like two sanitisers do');
  const perSectionCalls = (ADMIN_SRC.match(/buildSectionPayload\(/g) || []).length;
  ok(perSectionCalls >= 3,
    'used by the definition and by both save paths',
    `found ${perSectionCalls} occurrences`);

  const ADMIN_HTML = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'admin', 'index.html'), 'utf8');
  ok(/saveContentSection\('about', this\)/.test(ADMIN_HTML),
    'the hand-written About block has a Save Section button too',
    'it is not generated by createCustomPageEditor, so it needs its own');
  ok(/id="save-content-btn"/.test(ADMIN_HTML),
    'and Save All Content is still on the page');

  console.log('\n9. social preview uses the durable upload endpoint without publishing content');
  const assert = require('node:assert/strict');
  const vm = require('node:vm');
  const setup = ADMIN_SRC.match(/^  function setupSocialPreviewImage\(\) \{[^]*?^  \}/m)?.[0];
  assert.ok(setup, 'Execute the shipped preview and upload wiring');
  const nodes = new Map();
  for (const name of ['image', 'image-preview', 'image-upload', 'image-file', 'image-status']) {
    nodes.set(`ce-seo-${name}`, {
      value: '', files: [], listeners: {}, disabled: false,
      addEventListener(name, fn) { this.listeners[name] = fn; },
      removeAttribute(name) { delete this[name]; },
      click() { this.clicked = true; },
    });
  }
  const calls = [];
  let responseOk = true;
  class Reader {
    readAsDataURL() { this.result = 'data:image/png;base64,fixture'; this.onload(); }
  }
  const context = {
    document: { getElementById: id => nodes.get(id) },
    window: { location: { origin: 'https://site.example' } }, URL, FileReader: Reader,
    csrfToken: 'fixture-token', fetchCsrf: async () => {},
    headers: () => ({ 'X-CSRF-Token': 'fixture-token' }),
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: responseOk, status: responseOk ? 200 : 503,
        json: async () => responseOk ? { url: '/uploads/new-preview.png' } : { error: 'Durable storage unavailable' } };
    },
  };
  vm.runInNewContext(setup + '\nglobalThis.refresh = setupSocialPreviewImage();', context);
  const image = nodes.get('ce-seo-image');
  const preview = nodes.get('ce-seo-image-preview');
  const picker = nodes.get('ce-seo-image-file');
  const button = nodes.get('ce-seo-image-upload');
  const status = nodes.get('ce-seo-image-status');
  image.value = '/images/og-image.png';
  context.refresh();
  assert.equal(preview.src, 'https://site.example/images/og-image.png');
  preview.listeners.load();
  assert.equal(preview.hidden, false);
  for (const invalid of ['javascript:alert(1)', '//external.example/a.png', 'https://user:pass@site.example/a.png']) {
    image.value = invalid;
    image.listeners.input();
    assert.equal(preview.src, undefined);
    assert.equal(preview.hidden, true);
    assert.match(status.className, /error/);
  }
  image.value = '/images/og-image.png';
  context.refresh();
  preview.listeners.error();
  assert.equal(preview.hidden, true);
  assert.match(status.textContent, /could not be loaded/);
  button.listeners.click();
  assert.equal(picker.clicked, true);
  picker.files = [{ type: 'image/png', name: 'preview.png', size: 100 }];
  await picker.listeners.change();
  assert.equal(image.value, '/uploads/new-preview.png');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/admin/upload');
  assert.equal(calls[0].options.headers['X-CSRF-Token'], 'fixture-token');
  assert.match(status.textContent, /Save All Content/);
  assert.equal(button.disabled, false);
  assert.equal(picker.value, '');
  responseOk = false;
  await picker.listeners.change();
  assert.equal(image.value, '/uploads/new-preview.png', 'A failed upload preserves the previous choice');
  assert.match(status.textContent, /Durable storage unavailable/);
  assert.equal(button.disabled, false);
  for (const file of [{ type: 'image/svg+xml', size: 1 }, { type: 'image/png', size: 6 * 1024 * 1024 }]) {
    picker.files = [file];
    await picker.listeners.change();
    assert.match(status.className, /error/);
  }
  assert.equal(calls.length, 2, 'Invalid files never reach the upload endpoint');
  ok(true, 'preview, input safety, upload, failure preservation and size/type controls passed');

  console.log('\n10. rich content stays formatted without executing stored HTML');
  const rich = '<h2 class="ql-align-center"><span class="text-gradient" '
    + 'style=\'font-family: "Space Grotesk"; font-size: 96px; color: rgb(10, 20, 30); '
    + 'background-color: #ffee00\'>Executive &amp; readable</span></h2>'
    + '<p><strong>Bold</strong> <em>Italic</em> <u>Underline</u> <s>Strike</s></p>'
    + '<ol><li class="ql-indent-1">Ordered</li></ol><ul><li>Bullet</li></ul>'
    + '<p title=""><a href="https://example.test/" target="_blank" rel="noopener noreferrer">Link</a>'
    + '<a href="mailto:operator@example.test">Mail</a><a href="tel:+123456">Phone</a></p>';
  const richResult = contentSections.sanitizeSection({ ...fullSection(), body: rich }, 0);
  assert.deepEqual(richResult.errors, []);
  for (const fragment of ['text-gradient', 'ql-align-center', 'ql-indent-1', 'font-family:',
    'font-size:96px', 'color:rgb(10, 20, 30)', 'background-color:#ffee00',
    '<strong>', '<em>', '<u>', '<s>', '<ol>', '<ul>', 'https://example.test/', 'mailto:', 'tel:']) {
    assert.ok(richResult.section.body.includes(fragment), `Preserve ${fragment}`);
  }
  assert.equal(contentSections.sanitizeSection(richResult.section, 0).section.body, richResult.section.body);
  const hostileHtml = [
    '<script>alert(1)</script><p>Keep</p>',
    '<img src="/uploads/fixture.png" onerror="alert(1)">',
    '<a href="jav&#x61;script:alert(1)">Click</a>',
    '<a href="java&#10;script:alert(1)">Click</a>',
    '<svg onload="alert(1)"><circle /></svg>',
    '<iframe src="https://example.test"></iframe>',
    '<p style="color:red; background-image:url(https://example.test/track)">Text</p>',
    '<span style="font-size:expression(alert(1))">Text</span>',
    '<img src="data:image/svg+xml,test">',
  ];
  for (const html of hostileHtml) {
    const section = contentSections.sanitizeSection({ ...fullSection(), title: html, body: html }, 0);
    assert.ok(section.errors.some(error => error.field === 'title'), 'Reject unsafe title');
    assert.ok(section.errors.some(error => error.field === 'body'), 'Reject unsafe body');
    const document = contentSections.sanitizeContent({
      hero: { mainTitle: html, title: html, subtitle: html }, sections: [],
    });
    for (const key of ['mainTitle', 'title', 'subtitle']) {
      assert.ok(document.errors.some(error => error.field === `hero.${key}`), `Reject unsafe hero.${key}`);
    }
    assert.doesNotMatch(section.section.body, /<script|onerror|onload|javascript:|<svg|<iframe|background-image|expression\(|data:image/i);
  }
  const safeImage = contentSections.sanitizeSection({
    body: '<p>Photo<img src="/uploads/fixture.png" alt="Example" width="100"></p>',
  }, 0);
  assert.deepEqual(safeImage.errors, []);
  assert.match(safeImage.section.body, /src="\/uploads\/fixture.png"/);
  const hostileSave = call('about', {
    baseVersion: contentSections.sectionVersion(DISK.sections[0], 0),
    body: '<img src="/uploads/fixture.png" onerror="alert(1)">',
  });
  assert.equal(hostileSave.statusCode, 400, 'The real save route rejects active HTML');
  assert.equal(written, null, 'Rejected HTML is not written');
  ok(true, 'Quill formatting survives; unsafe section/hero HTML and real saves are rejected');

  console.log('\n11. legacy content is safe on first read without rewriting the source');
  const legacyDocument = {
    hero: { mainTitle: '<p onmouseover="alert(1)">Welcome</p>', title: rich, subtitle: 'Hello' },
    extra: { preserve: true },
    sections: [
      { id: 'public', title: '<script>alert(1)</script>Public', body: '<p>Keep</p>',
        visible: true, links: [{ name: 'Private service', url: 'http://fixture.invalid' }] },
      { id: 'private', title: 'Private', body: '<img src="javascript:alert(1)">', authOnly: true },
    ],
  };
  const storedBytes = JSON.stringify(legacyDocument);
  let reads = 0;
  const warnings = [];
  const readContext = {
    jsonCache: new Map(), instanceSettingsPersistence: null, DATA_DIR: 'fixture', path, contentSections,
    fs: { existsSync: () => true, readFileSync: () => { reads++; return storedBytes; } },
    logger: { security: (...args) => warnings.push(args) },
    console: { error: (...args) => assert.fail(JSON.stringify(args)) },
  };
  const actualRead = SERVER_SRC.match(/^function readJSON\(file\) \{[^]*?^\}/m)?.[0];
  assert.ok(actualRead);
  vm.runInNewContext(actualRead, readContext);
  const safeDocument = readContext.readJSON('content.json');
  assert.equal(readContext.readJSON('content.json'), safeDocument, 'Sanitize only the initial cached read');
  assert.equal(reads, 1);
  assert.equal(warnings.length, 1, 'Filtering is explicitly logged once');
  assert.doesNotMatch(JSON.stringify(safeDocument), /onmouseover|<script|javascript:/i);
  assert.equal(JSON.stringify(legacyDocument), storedBytes, 'The stored source is not mutated');
  assert.notEqual(safeDocument.extra, legacyDocument.extra);
  assert.deepEqual(JSON.parse(JSON.stringify(safeDocument.extra)), legacyDocument.extra);
  assert.equal(safeDocument.sections[0].links[0].url, 'http://fixture.invalid');
  assert.match(safeDocument.hero.title, /text-gradient/);
  assert.doesNotMatch(JSON.stringify(warnings), /alert\(1\)|fixture\.invalid/);
  ok(true, 'Actual readJSON filters and caches legacy HTML, logs field names, preserves metadata and never writes');

  console.log('\n12. public content uses the existing absolute session policy');
  const sessionGuard = require('../lib/sessionGuard');
  const publicViewSource = SERVER_SRC.match(/^function publicContentView\(content\) \{[^]*?^\}/m)?.[0];
  const publicContext = {};
  vm.runInNewContext(publicViewSource, publicContext);
  const privateHeart = { sections: [{ id: 'heart', template: 'heart', visible: true, authOnly: false }] };
  assert.equal(publicContext.publicContentView(privateHeart).sections.length, 0,
    'Even restored Home content with an obsolete unlocked flag stays private');
  let migrations = 0;
  const contentDeps = {
    sessionGuard, contentSections, publicContentView: publicContext.publicContentView,
    productModules: { snapshot: () => ({ modules: {} }) },
    moduleContentView: content => content,
    readJSON: () => safeDocument,
    migrateInfraLinksIntoContent: () => { migrations++; },
    getSectionTitleFallbacks: () => ({ public: 'Public' }), console,
  };
  const route = extractHandler("app.get('/api/content',", contentDeps);
  assert.ok(route);
  function contentResponse(handler, session) {
    const res = fakeRes();
    res.headers = {};
    res.set = (key, value) => { res.headers[key] = value; };
    handler({ session, query: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['Cache-Control'], /no-store/);
    assert.equal(res.headers.Vary, 'Cookie');
    return res.body;
  }
  function assertPublic(handler, session) {
    const body = contentResponse(handler, session);
    assert.equal(body.authenticated, false, 'Invalid sessions must receive the public representation');
    assert.deepEqual(Array.from(body.sections, section => section.id), ['public']);
    assert.equal(body.sections[0].links, undefined);
    assert.equal(body.sectionVersions, undefined);
    assert.equal(body.titleFallbacks, undefined);
  }
  let destroyed = 0;
  const staleSession = () => ({
    authenticated: true, createdAt: Date.now() - sessionGuard.MAX_SESSION_AGE_MS - 60000,
    destroy(callback) { destroyed++; callback(); },
  });
  assertPublic(route.fn, undefined);
  assertPublic(route.fn, { authenticated: false });
  assertPublic(route.fn, staleSession());
  assertPublic(route.fn, { authenticated: true, createdAt: Date.now(), mustChangeCredentials: true });
  assert.equal(destroyed, 1, 'Expired sessions are destroyed through the shared guard');
  assert.equal(migrations, 0, 'Invalid sessions cannot cause migration writes');
  for (const session of [
    { authenticated: true, createdAt: Date.now() },
    { authenticated: true },
  ]) {
    const body = contentResponse(route.fn, session);
    assert.equal(body.authenticated, true);
    assert.equal(body.sections.length, 2);
    assert.equal(body.sections[0].links.length, 1);
    assert.equal(body.sectionVersions.public, contentSections.sectionVersion(safeDocument.sections[0], 0));
  }
  assert.equal(migrations, 2, 'Valid operator reads retain existing migration behavior');
  const oldAuthSource = SERVER_SRC.replace(
    'const authed = sessionGuard.evaluateSession(req) === sessionGuard.SESSION_OK;',
    'const authed = !!(req.session && req.session.authenticated);',
  );
  assert.notEqual(oldAuthSource, SERVER_SRC, 'The negative control must land');
  const oldAuthRoute = extractHandler("app.get('/api/content',", contentDeps, oldAuthSource);
  assert.throws(() => assertPublic(oldAuthRoute.fn, staleSession()), /public representation/);
  ok(true, 'Actual handler protects expired/anonymous/initial sessions; valid and legacy sessions keep private access');

  console.log('\n13. saved labels survive editor hydration, both save buttons and reload');
  const clone = value => JSON.parse(JSON.stringify(value));
  const fixtures = [
    { id: 'about', template: 'about', label: 'Profile' },
    { id: 'tubeqr', template: 'builtin', label: 'Video <QR> & "links"' },
    { id: 'page-boards', template: 'command', label: 'Command' },
    { id: 'page-grid', template: 'architecture', label: 'Architecture' },
    { id: 'page-media', template: 'kometa', label: 'My library' },
    { id: 'page-home', template: 'heart', label: 'Household' },
    { id: 'page-notes', template: 'text', label: 'Notes' },
  ].map((section, sortOrder) => ({
    ...section, visible: true, authOnly: true, sortOrder, title: '', body: '',
  }));
  let saved = { hero: {}, sections: clone(fixtures) };
  const routeDeps = {
    ...deps,
    readJSON: () => clone(saved),
    writeJSON: (_file, value) => { saved = clone(value); },
  };
  const saveOne = extractHandler("app.put('/api/admin/content/section/:id'", routeDeps).fn;
  const saveAll = extractHandler("app.put('/api/admin/content',", routeDeps).fn;
  const decode = value => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const nodesById = new Map();
  let rows = [];
  function node() {
    return {
      value: '', dataset: {}, listeners: {},
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(name, fn) { this.listeners[name] = fn; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      appendChild(child) { nodesById.set(child.id, child); },
      remove() { nodesById.delete(this.id); },
      set innerHTML(html) {
        this.html = html;
        if (this.id === 'page-manager') {
          rows = [...html.matchAll(/<div class="page-row(?: page-hidden)?" data-page-id="([^"]*)" data-page-template="([^"]*)" data-page-authonly="([^"]*)" data-page-image="([^"]*)"[^]*?<span class="page-label">([^]*?)<\/span>/g)]
            .map(match => ({
              dataset: { pageId: decode(match[1]), pageTemplate: decode(match[2]),
                pageAuthonly: match[3], pageImage: decode(match[4]) },
              querySelector(selector) {
                if (selector === '.page-label') return { textContent: decode(match[5]) };
                return { classList: { contains: () => selector === '.btn-lock' ? !!match[3]
                  : !match[0].includes('page-hidden') } };
              },
            }));
        } else if (this.id?.startsWith('custom-block-')) {
          const input = node();
          input.value = decode(html.match(/class="input custom-page-label" value="([^"]*)"/)[1]);
          const heading = { textContent: decode(html.match(/<h3>([^]*?)<\/h3>/)[1]) };
          this.querySelector = selector => selector === '.custom-page-label' ? input
            : selector === '.custom-block-header h3' ? heading : null;
        }
      },
      get innerHTML() {
        return this.html ?? String(this.textContent || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      },
    };
  }
  function byId(id) {
    if (id.startsWith('custom-block-')) return nodesById.get(id) || null;
    if (!nodesById.has(id)) nodesById.set(id, { ...node(), id });
    return nodesById.get(id);
  }
  // Keep the setters on these nodes rather than copying their current values.
  for (const id of ['page-manager', 'custom-page-editors']) {
    const element = node();
    element.id = id;
    nodesById.set(id, element);
  }
  const ui = {
    document: {
      getElementById: byId, createElement: node,
      querySelectorAll: selector => selector === '.page-row[data-page-id]' ? rows : [],
    },
    window: { SNFXNavigationImages: require('../public/utils/navigationImages'),
      SNFXCommunication: require('../public/js/communication/config') },
    sectionTitleFallbacks: {}, sectionVersions: {}, currentCustomPages: {}, storedSections: {},
    groupedCommunicationSections: [],
    builtinPages: new Set(['about']), customEditors: {}, pageIcons: {}, pageTemplateIcons: {},
    pageTemplateName: template => ({ architecture: 'Architecture', kometa: 'Media', heart: 'Home' }[template] || template),
    heroMainTitleEditor: null, heroTitleEditor: null, heroSubtitleEditor: null, aboutEditor: null,
    createSectionEditors: (_selector, configs) => configs.map(config => ({ root: { innerHTML: config.content || '' } })),
    refreshSocialPreviewImage() {}, initPageDrag() {}, showPublicScrubWarning() {}, setTimeout() {},
    headers: () => ({}), alert: text => assert.fail(text),
    fetch: async (url, options) => {
      if (url === '/api/content?editor=1') {
        return { ok: true, json: async () => ({ ...clone(saved), sectionVersions: contentSections.sectionVersions(saved) }) };
      }
      const request = { body: JSON.parse(options.body), session: { username: 'fixture' } };
      const res = fakeRes();
      assert.equal(options.method, 'PUT');
      if (url === '/api/admin/content') saveAll(request, res);
      else {
        assert.ok(url.startsWith('/api/admin/content/section/'));
        request.params = { id: decodeURIComponent(url.split('/').pop()) };
        saveOne(request, res);
      }
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      return { ok: true, json: async () => res.body };
    },
  };
  const lift = name => {
    const source = ADMIN_SRC.match(new RegExp('^  (?:async )?function ' + name + '\\([^\\n]*\\) \\{[^]*?^  \\}', 'm'))?.[0];
    assert.ok(source, 'Execute shipped ' + name);
    return source;
  };
  const fields = ADMIN_SRC.match(/^  const SECTION_FIELDS = \{[^]*?^  function sectionFields[^]*?^  \}/m)?.[0];
  const oneSave = ADMIN_SRC.match(/^  window\.saveContentSection = async function[^]*?^  \};/m)?.[0];
  assert.ok(fields && oneSave);
  vm.createContext(ui);
  vm.runInContext([fields, ...['escapeHtml', 'titleFallbackHint', 'pageDisplayLabel', 'loadContent', 'renderPageManager', 'getPageData',
    'createCustomPageEditor', 'renderCustomPageEditors', 'buildSectionPayload', 'saveContentAndLayout'].map(lift), oneSave].join('\n'), ui);
  function assertLoaded(expected) {
    assert.deepEqual(clone(ui.getPageData()).map(page => [page.id, page.label]),
      expected.map(page => [page.id, page.label]), 'Pages & Order reflects saved labels');
    for (const section of expected) {
      const input = section.id === 'about' ? byId('ce-about-label')
        : byId('custom-block-' + section.id).querySelector('.custom-page-label');
      assert.equal(input.value, section.label, section.id + ': label input reflects saved content');
      if (section.id !== 'about') {
        const block = byId('custom-block-' + section.id);
        assert.ok(block.querySelector('.custom-block-header h3').textContent.endsWith(' ' + section.label));
        assert.ok(block.innerHTML.includes('page-template-badge">' + ui.pageTemplateName(section.template) + '</span>'),
          'Template badge remains separate from the display name');
      }
    }
  }
  await ui.loadContent();
  assertLoaded(fixtures);
  const saveButton = () => ({ textContent: 'Save', classList: { add() {}, remove() {} } });
  for (const section of fixtures) {
    const input = section.id === 'about' ? byId('ce-about-label')
      : byId('custom-block-' + section.id).querySelector('.custom-page-label');
    input.value = '  Renamed <' + section.id + '> & "ok"  ';
    input.listeners.input({ target: input });
    const siblings = clone(saved.sections.filter(other => other.id !== section.id));
    await ui.window.saveContentSection(section.id, saveButton());
    assert.equal(saved.sections.find(other => other.id === section.id).label, input.value.trim());
    assert.deepEqual(saved.sections.filter(other => other.id !== section.id), siblings,
      'Per-section rename never rewrites siblings');
  }
  const renamed = clone(saved.sections);
  await ui.loadContent();
  assertLoaded(renamed);
  // Existing blank-input contract: retain the loaded name rather than publish an empty label.
  for (const section of renamed) {
    const input = section.id === 'about' ? byId('ce-about-label')
      : byId('custom-block-' + section.id).querySelector('.custom-page-label');
    input.value = '   ';
    input.listeners.input({ target: input });
  }
  // About historically falls back to its generic label on a blank input.
  const blankExpected = renamed.map(section => section.id === 'about' ? { ...section, label: 'About' } : section);
  await ui.saveContentAndLayout({ currentTarget: { ...saveButton(), id: 'save-content-btn' } });
  assert.deepEqual(saved.sections.map(section => section.label), blankExpected.map(section => section.label));
  await ui.loadContent();
  assertLoaded(blankExpected);
  for (const section of fixtures.filter(section => section.id !== 'about')) {
    const input = byId('custom-block-' + section.id).querySelector('.custom-page-label');
    input.value = section.label;
    input.listeners.input({ target: input });
  }
  await ui.saveContentAndLayout({ currentTarget: { ...saveButton(), id: 'save-layout-btn' } });
  await ui.loadContent();
  assertLoaded(fixtures.map(section => section.id === 'about' ? { ...section, label: 'About' } : section));
  assert.deepEqual(saved.sections.map(section => [section.id, section.template]),
    fixtures.map(section => [section.id, section.template]), 'Renames preserve internal identity and template keys');
  ok(true, 'Actual editor listeners, headings, badges, escaping, blank edits, both saves and reload preserve the label contract');

  console.log('\n14. Communication workspaces are not standalone editor sections');
  const communication = ui.window.SNFXCommunication;
  const root = { id: 'personal-office', template: 'communication', label: 'My office',
    visible: true, authOnly: true, title: 'Saved reports', body: 'Retained content', sortOrder: 1 };
  const workspaces = communication.sections.slice(1).map((entry, index) => ({
    id: 'legacy-' + index, template: entry.template, label: 'My ' + entry.label,
    visible: index !== 2, authOnly: true, sortOrder: index + 2,
    title: 'Stored ' + entry.label, body: 'Preserved ' + entry.label,
    navImage: '/images/agents/envoy.png',
  }));
  const resetEditor = () => {
    for (const id of [...nodesById.keys()]) if (id.startsWith('custom-block-')) nodesById.delete(id);
  };
  const assertGrouped = () => {
    assertLoaded([fixtures[0], root, fixtures.at(-1)]);
    for (const workspace of workspaces) {
      assert.equal(byId('custom-block-' + workspace.id), null, 'No standalone workspace content editor');
    }
    assert.match(byId('custom-block-' + root.id).innerHTML, /Calendar, To Do, Messaging, Calls, Contacts and Email/);
  };
  saved = { hero: {}, sections: clone([fixtures[0], workspaces[0], root, ...workspaces.slice(1), fixtures.at(-1)]) };
  resetEditor();
  await ui.loadContent();
  assertGrouped();
  const beforeRootSave = clone(saved.sections.filter(section => section.id !== root.id));
  await ui.window.saveContentSection(root.id, saveButton());
  assert.deepEqual(saved.sections.filter(section => section.id !== root.id), beforeRootSave);
  for (const id of ['save-content-btn', 'save-layout-btn']) {
    await ui.saveContentAndLayout({ currentTarget: { ...saveButton(), id } });
    const withoutOrder = sections => sections.map(({ sortOrder: _sortOrder, ...section }) => section);
    assert.deepEqual(withoutOrder(saved.sections.filter(section => section.template.startsWith('communication-'))),
      withoutOrder(workspaces), 'Whole-document saves retain every workspace field, including hidden tabs');
    resetEditor();
    await ui.loadContent();
    assertGrouped();
  }
  const reorderedGroups = ui.getPageData();
  [reorderedGroups[1], reorderedGroups[2]] = [reorderedGroups[2], reorderedGroups[1]];
  ui.renderPageManager(reorderedGroups);
  await ui.saveContentAndLayout({ currentTarget: { ...saveButton(), id: 'save-layout-btn' } });
  resetEditor();
  await ui.loadContent();
  assert.deepEqual(clone(ui.getPageData()).map(page => page.id), [fixtures[0].id, fixtures.at(-1).id, root.id],
    'Reordering operates on the visible sections, not their legacy children');
  const deletePage = ADMIN_SRC.match(/^  window\.deletePage = function[^]*?^  \};/m)?.[0];
  assert.ok(deletePage);
  let confirmation;
  ui.confirm = text => { confirmation = text; return false; };
  vm.runInContext(deletePage, ui);
  ui.window.deletePage(root.id);
  assert.match(confirmation, /Communication and its workspace settings/);
  assert.equal(ui.groupedCommunicationSections.length, workspaces.length, 'Cancelled deletion preserves grouped settings');
  ui.confirm = () => true;
  ui.window.deletePage(root.id);
  await ui.saveContentAndLayout({ currentTarget: { ...saveButton(), id: 'save-layout-btn' } });
  assert.deepEqual(saved.sections.map(section => section.id), [fixtures[0].id, fixtures.at(-1).id],
    'Deleting Communication cannot resurrect its old standalone pages on reload');
  // Without a parent, legacy pages must remain editable rather than disappear.
  saved.sections = clone(workspaces);
  resetEditor();
  await ui.loadContent();
  assertLoaded(workspaces);
  assert.equal(ui.groupedCommunicationSections.length, 0);
  ok(true, 'Communication is the sole editor entry; both save buttons preserve workspace content and visibility');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
