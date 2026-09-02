'use strict';

/**
 * The contact social icon picker.
 *
 * Icons used to be DERIVED: getSocialIcon(name, url) matched a fixed SVG set
 * against whatever the author typed. There was no way to say "this one is a
 * Mastodon link but show the generic globe", and worse, the socials sanitiser
 * accepted only {name, url} -- so an `icon` field sent by the admin UI was
 * dropped between the request and the disk WITHOUT COMPLAINT. The author would
 * watch it save and find it gone on reload. That silent discard is the bug
 * this file mostly guards.
 *
 * Three properties matter and each has its own section:
 *
 *   - the list is ONE list (section 2). A client array and a server array that
 *     start equal end up unequal; this repo already carries lib/featureDefaults
 *     as the scar from that. So the browser module IS the server module and
 *     section 2 proves it rather than comparing two literals.
 *   - 'auto' is the default (section 3), so every row stored before the picker
 *     existed renders exactly as it did.
 *   - a bad value is OBSERVABLE (section 4). Coerced-and-reported, never
 *     coerced-and-silent: the route turns the report into a 400.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const socialIcons = require('../lib/socialIcons');
const contentSections = require('../lib/contentSections');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const BROWSER_PATH = path.join(__dirname, '..', 'public', 'utils', 'socialIcons.js');
const ADMIN_JS = path.join(__dirname, '..', 'public', 'js', 'admin.js');
const APP_JS = path.join(__dirname, '..', 'public', 'js', 'app.js');

(function main() {
  console.log('\n=== SOCIAL ICON CHOICE ===\n');

  // 1. THE SET IS NON-TRIVIAL.
  //
  // Anti-vacuous floor. Every later assertion is of the form "x is in the
  // set" or "y is not"; an empty or one-element set would make several of
  // them true for uninteresting reasons.
  console.log('1. the icon set is real');
  ok(Array.isArray(socialIcons.ICON_NAMES), 'ICON_NAMES is an array');
  ok(socialIcons.ICON_NAMES.length >= 6,
    'and holds the whole shipped SVG set, not a stub',
    `got ${socialIcons.ICON_NAMES.length}: ${JSON.stringify(socialIcons.ICON_NAMES)}`);
  ok(socialIcons.AUTO === 'auto', "AUTO is the string 'auto'");
  ok(socialIcons.ICON_CHOICES[0] === socialIcons.AUTO,
    'auto is the FIRST choice, so it is what a dropdown lands on');
  ok(socialIcons.ICON_CHOICES.length === socialIcons.ICON_NAMES.length + 1,
    'ICON_CHOICES is exactly the names plus auto',
    `${socialIcons.ICON_CHOICES.length} vs ${socialIcons.ICON_NAMES.length} + 1`);

  // Every advertised name must actually resolve to markup. A name in the list
  // with no SVG behind it renders an empty icon and looks like a CSS bug.
  socialIcons.ICON_NAMES.forEach(name => {
    const svg = socialIcons.markup[name];
    ok(typeof svg === 'string' && svg.indexOf('<svg') === 0,
      `'${name}' maps to real SVG markup`,
      `got ${JSON.stringify(String(svg).slice(0, 40))}`);
  });

  // 2. ONE SOURCE OF TRUTH.
  console.log('\n2. client and server cannot drift');
  ok(fs.existsSync(BROWSER_PATH), 'public/utils/socialIcons.js exists');
  ok(require.resolve('../lib/socialIcons') !== require.resolve('../public/utils/socialIcons'),
    'lib and public are distinct files');
  ok(require('../lib/socialIcons') === require('../public/utils/socialIcons'),
    'but lib/socialIcons.js re-exports the browser module rather than copying it');

  // The browser form has to work as a <script>, because that is how app.js and
  // admin.js get it. Load it the way a browser would and compare the LISTS,
  // which is the specific thing the brief asked to be asserted.
  const sandbox = { window: {}, globalThis: undefined };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(BROWSER_PATH, 'utf8'), sandbox, { filename: 'socialIcons.js' });
  ok(sandbox.snfxSocialIcons && Array.isArray(sandbox.snfxSocialIcons.ICON_CHOICES),
    'as a plain <script> it defines snfxSocialIcons on the global');
  ok(JSON.stringify(sandbox.snfxSocialIcons.ICON_CHOICES) ===
     JSON.stringify(socialIcons.ICON_CHOICES),
    'the list the BROWSER sees is the same list the SERVER validates against',
    `browser ${JSON.stringify(sandbox.snfxSocialIcons.ICON_CHOICES)} vs `
    + `server ${JSON.stringify(socialIcons.ICON_CHOICES)}`);

  // Deliberately NOT claimed as a drift guard. While lib/socialIcons.js is a
  // re-export there is exactly one list, so the comparison above cannot fail --
  // editing the set changes both sides at once. It is worth keeping because it
  // pins the browser build's SHAPE (that a <script> tag really does yield the
  // same object), but the thing that would actually let the two drift is
  // somebody typing the names out a second time. That is what the next three
  // assertions cover, and they are the ones with teeth.
  const LIB_SRC = fs.readFileSync(path.join(__dirname, '..', 'lib', 'socialIcons.js'), 'utf8');
  const libBody = LIB_SRC.split('\n').filter(l => l.trim() && !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  ok(/module\.exports\s*=\s*require\(/.test(libBody) && !/<svg/.test(LIB_SRC),
    'lib/socialIcons.js re-exports the browser module instead of restating it',
    'a second copy of the set here is exactly the drift lib/featureDefaults.js exists because of');

  // A hand-typed list in a consumer is the real failure mode: it keeps working
  // until somebody adds a glyph, and then the dropdown and the validator
  // disagree and a legitimate choice starts returning 400.
  //
  // Matched as a RUN of three or more quoted names all drawn from the set.
  // A single one proves nothing -- admin.js legitimately has
  // `new Map([['linkedin', 'db-li-link-status'], ...])` for the OAuth badges,
  // which is not an icon list and must not be flagged.
  const CONSUMERS = ['public/js/admin.js', 'public/js/app.js', 'lib/contentSections.js'];
  const NAME = '(?:\'|")(?:' + socialIcons.ICON_NAMES.join('|') + ')(?:\'|")';
  const NAME_LIST_RE = new RegExp(
    '\\[\\s*' + NAME + '\\s*,\\s*' + NAME + '\\s*,\\s*' + NAME, 'i');
  CONSUMERS.forEach(rel => {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    ok(!NAME_LIST_RE.test(src),
      `${rel} does not hard-code its own array of icon names`,
      'it must read snfxSocialIcons.ICON_CHOICES / ICON_NAMES so there stays one list');
  });

  // Anti-vacuous: prove that regex actually fires on the thing it is looking
  // for, otherwise the three assertions above pass because it matches nothing.
  ok(NAME_LIST_RE.test(`const icons = [${socialIcons.ICON_NAMES.slice(0, 3)
    .map(n => `'${n}'`).join(', ')}];`),
    'and that check recognises a hand-typed list when it sees one',
    'the pattern matches nothing, so the three assertions above are decoration');

  // The global is deliberately snfxSocialIcons, not socialIcons: app.js has a
  // local `const socialIcons` holding the SVG map and a collision there would
  // be a silent shadowing bug.
  ok(!Object.prototype.hasOwnProperty.call(sandbox, 'socialIcons'),
    'it does not squat the bare name `socialIcons`',
    'app.js has a local const of that name');

  // 3. 'auto' PRESERVES TODAY'S BEHAVIOUR.
  console.log("\n3. 'auto' keeps deriving, and is the default");
  ok(socialIcons.isIconChoice('auto'), 'auto is a valid choice');

  const legacy = contentSections.sanitizeSocials([
    { name: 'GitHub', url: 'https://github.com/snfx' },
  ], '');
  ok(legacy.socials[0].icon === 'auto',
    'a row with NO icon field stores auto',
    `got ${JSON.stringify(legacy.socials[0].icon)}`);
  ok(legacy.errors.length === 0, 'and that is not reported as an error');

  const blank = contentSections.sanitizeSocials([
    { name: 'GitHub', url: 'https://github.com/snfx', icon: '' },
  ], '');
  ok(blank.socials[0].icon === 'auto', 'an empty icon reads as auto too');
  ok(blank.errors.length === 0, 'also silently, because empty means "unset" not "wrong"');

  // The derivation itself must be unchanged, or 'auto' rows would shift.
  ok(socialIcons.deriveIconName('GitHub', 'https://github.com/x') === 'github',
    'derivation still matches on name');
  // The original getSocialIcon derived from the NAME only, with one exception:
  // 'xbox' also matched on the URL. Pinned because 'auto' means "behave as
  // before", so widening the derivation would silently change existing rows.
  ok(socialIcons.deriveIconName('', 'https://youtube.com/x') === '',
    'a URL alone does NOT derive an icon',
    'the shipped derivation keyed off the name; auto must not start guessing more');
  ok(socialIcons.deriveIconName('My Xbox', '') === 'xbox'
    && socialIcons.deriveIconName('Games', 'https://xbox.com/p') === 'xbox',
    'except for xbox, which matched on either -- the one documented exception');
  ok(socialIcons.resolveSocialIcon({ name: 'GitHub', url: '', icon: 'auto' })
     === socialIcons.markup.github,
    'resolveSocialIcon on auto returns the DERIVED markup');
  ok(socialIcons.resolveSocialIcon({ name: 'GitHub', url: '', icon: 'youtube' })
     === socialIcons.markup.youtube,
    'and an explicit choice overrides the derivation',
    'this is the whole feature: the author disagrees with the guess');

  // A row with no name at all must not throw -- the old getSocialIcon would
  // have, on `undefined.toLowerCase()`.
  let threw = false;
  try { socialIcons.resolveSocialIcon({}); } catch (e) { threw = true; }
  ok(!threw, 'a socials row with neither name nor url does not throw');

  // 4. A BAD VALUE IS OBSERVABLE.
  console.log('\n4. an unknown icon is reported, never silently dropped');
  const bad = contentSections.sanitizeSocials([
    { name: 'Mastodon', url: 'https://m.example/@x', icon: 'mastodon' },
  ], 'sections[2].');
  ok(bad.socials[0].icon === 'auto',
    'the stored value is coerced to auto so the row is always storable');
  ok(bad.errors.length === 1, 'and the coercion is REPORTED',
    `errors: ${JSON.stringify(bad.errors)}`);
  ok(bad.errors[0].field === 'sections[2].socials[0].icon',
    'the report names the exact field, path prefix included',
    `got ${JSON.stringify(bad.errors[0].field)}`);
  ok(bad.errors[0].value === 'mastodon', 'and echoes what was rejected');
  ok(Array.isArray(bad.errors[0].allowed) && bad.errors[0].allowed.indexOf('auto') !== -1,
    'and lists what would have been accepted');

  // Case matters: 'GitHub' is not 'github'. Accepting it loosely would mean
  // the value stored differs from the value sent, quietly.
  const cased = contentSections.sanitizeSocials([
    { name: 'x', url: '#', icon: 'GitHub' },
  ], '');
  ok(cased.errors.length === 1, 'a mis-cased name is rejected rather than guessed at');

  // Prototype keys are not icons. `icon: 'constructor'` must not pass because
  // markup.constructor happens to exist.
  ['constructor', 'toString', '__proto__', 'hasOwnProperty'].forEach(key => {
    ok(socialIcons.isIconChoice(key) === false,
      `'${key}' is not accepted as an icon name`,
      'an inherited property is not a member of the set');
  });

  // Non-strings must not slip through either.
  [null, 0, 1, true, {}, [], ['github']].forEach(v => {
    ok(socialIcons.isIconChoice(v) === false,
      `${JSON.stringify(v)} is not an icon choice`);
  });

  // 5. THE ADMIN UI OFFERS A CLOSED LIST.
  //
  // The brief is explicit that this is a dropdown and NOT free text -- in
  // deliberate contrast with the Systems panel's emoji box, because a social
  // icon's value selects markup that gets injected into the public page.
  console.log('\n5. the editor offers the set, not a text box');
  const ADMIN_SRC = fs.readFileSync(ADMIN_JS, 'utf8');

  // Slice out the two row builders so the assertions below are about the
  // control they name, not about whatever else the 175KB file happens to
  // contain. A whole-file regex would have let the infra editor's free-text
  // icon box satisfy an assertion meant for the socials picker.
  function fnSource(src, header) {
    const start = src.indexOf(header);
    if (start === -1) return '';
    let depth = 0, i = src.indexOf('{', start);
    if (i === -1) return '';
    for (let j = i; j < src.length; j++) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return '';
  }

  const SOCIAL_ROW = fnSource(ADMIN_SRC, 'function socialRowHTML');
  const INFRA_ROW = fnSource(ADMIN_SRC, 'function renderInfraEditor');
  const CONTACT_READ = fnSource(ADMIN_SRC, 'function getContactData');

  ok(SOCIAL_ROW.length > 100, 'socialRowHTML was located',
    'the assertions below are vacuous on an empty slice');
  ok(INFRA_ROW.length > 100, 'renderInfraEditor was located');
  ok(CONTACT_READ.length > 100, 'getContactData was located');

  ok(/function socialIconOptions/.test(ADMIN_SRC),
    'admin.js builds the option list in one place');
  ok(/window\.snfxSocialIcons\.ICON_CHOICES/.test(ADMIN_SRC),
    'and builds it from the SHARED list, not a hand-typed copy',
    'a literal here is the drift this whole file exists to prevent');
  ok(/<select[^>]*class="input social-icon-select"[^>]*data-field="icon"/.test(SOCIAL_ROW),
    'the social row icon control is a <select>');
  ok(!/<input[^>]*data-field="icon"/.test(SOCIAL_ROW),
    'and the social row has NO <input> bound to the icon field',
    'free text would let an author store a value the server then rejects');
  ok(/\[data-field="icon"\]/.test(CONTACT_READ) && /\bicon\b/.test(CONTACT_READ)
     && /socials\.push\(\{ name, url, icon \}\)/.test(CONTACT_READ),
    'and getContactData reads the control back into the payload',
    'a picker whose value is never collected saves nothing');
  ok(/window\.snfxSocialIcons\.AUTO/.test(CONTACT_READ),
    'falling back to auto for a row rendered before the field existed');

  // The infra editor keeps its free-text emoji box. Asserted so a later
  // "harmonise the two pickers" refactor has to argue with a test.
  ok(/<input[^>]*data-field="icon"/.test(INFRA_ROW),
    'the infra editor still uses a free-text icon <input>',
    'the asymmetry between the two icon controls is deliberate: an infra icon '
    + 'is an emoji typed by one admin, a social icon selects injected markup');
  ok(!/<select[^>]*data-field="icon"/.test(INFRA_ROW),
    'and has not been "harmonised" into a dropdown');

  // 6. THE PUBLIC PAGE HONOURS THE STORED CHOICE.
  //
  // The sanitiser could store `icon` perfectly and app.js could ignore it.
  console.log('\n6. the public renderer honours it');
  const APP_SRC = fs.readFileSync(APP_JS, 'utf8');
  ok(/window\.snfxSocialIcons\.resolveSocialIcon\(s\)/.test(APP_SRC),
    'the contact renderer resolves the icon through the shared module');
  ok(!/const icon = getSocialIcon\(s\.name, s\.url\)/.test(APP_SRC),
    'and no longer derives it unconditionally',
    'if this fires the stored choice is being computed and then thrown away');

  // 7. THE FIELD SURVIVES A FULL ROUND TRIP.
  //
  // The original bug was a field that existed in the request and not on disk.
  // Drive the real whole-document sanitiser, which is what the route calls.
  console.log('\n7. icon survives the document sanitiser end to end');
  const result = contentSections.sanitizeContent({
    hero: {},
    sections: [{
      id: 'contact', label: 'Contact', template: 'contact', visible: true,
      title: 'Contact', body: '', email: 'a@b.co',
      socials: [
        { name: 'GitHub', url: 'https://github.com/snfx', icon: 'youtube' },
        { name: 'Twitter', url: '#' },
      ],
    }],
  });
  ok(result.errors.length === 0, 'a valid document sanitises cleanly',
    JSON.stringify(result.errors));
  const stored = result.content.sections[0].socials;
  ok(stored[0].icon === 'youtube',
    'the deliberately-odd explicit choice is on the stored object',
    'this exact assertion is the one the old sanitiser failed');
  ok(stored[1].icon === 'auto', 'and the untouched row is auto');
  ok(stored[0].name === 'GitHub' && stored[0].url === 'https://github.com/snfx',
    'without disturbing the fields that already worked');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
