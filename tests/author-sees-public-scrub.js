'use strict';

/**
 * THE AUTHOR IS THE ONE PERSON WHO NEVER SEES THE SCRUB.
 *
 * publicPayloadMiddleware returns early when the request is authenticated:
 *
 *     if (isAuthenticated(req)) return sendJson(body);
 *
 * That is correct -- an author fetching his own admin pages has nothing to be
 * protected from. But it creates an asymmetry with a sharp edge. scrubPrivateHosts
 * blanks the WHOLE STRING containing a private host, not the address inside it.
 * So the day someone writes "the NAS is at <a private address>" in an About
 * section, the public gets an empty field where the paragraph was -- and the
 * author, previewing his own site while signed in, sees the paragraph intact.
 * No error, no placeholder, and nothing anywhere saying the two views differ.
 *
 * This file guards the reporting that closes that gap, and it guards the thing
 * that must NOT change along with it.
 *
 * WHAT IS DELIBERATELY NOT FIXED HERE
 *
 * Blanking the whole field stays exactly as it is. Redacting just the substring
 * would change what every guarded route emits, all at once, and blanking is the
 * safe direction to be wrong in. Section 1 pins that semantics so a later change
 * to it has to be argued rather than slipped in behind a warning message.
 *
 * WHAT WOULD MAKE THIS FILE PASS VACUOUSLY
 *
 * Every "no warning" assertion below is satisfied by a feature that was never
 * wired up. So each one is paired with the same call producing a warning from
 * dirty input. A silence only means something once the same code has been seen
 * to speak.
 */

const fs = require('fs');
const path = require('path');

const guard = require('../lib/publicPayloadGuard');
const contentSections = require('../lib/contentSections');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const SERVER_SRC = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
const ADMIN_CSS = fs.readFileSync(path.join(ROOT, 'public', 'css', 'admin.css'), 'utf8');

// A real private address, written once. Every fixture below builds from this so
// a fixture cannot drift into using an address the guard does not recognise --
// which would make the whole file pass while testing nothing.
const PRIVATE = 'http://192.168.1.5:10000';
const PUBLIC = 'https://www.snfx.nl/about';

// Lifted from tests/content-section-save.js, which established the pattern: run
// the handler that ships, not a replica of it. A replica agrees with the real
// route on the day it is written and silently diverges afterwards.
function extractHandler(routeLiteral, deps) {
  const at = SERVER_SRC.indexOf(routeLiteral);
  if (at === -1) return null;
  const argStart = SERVER_SRC.indexOf('(req, res) =>', at);
  if (argStart === -1) return null;
  const i = SERVER_SRC.indexOf('{', argStart);
  let depth = 0;
  for (let j = i; j < SERVER_SRC.length; j++) {
    if (SERVER_SRC[j] === '{') depth++;
    else if (SERVER_SRC[j] === '}') {
      depth--;
      if (depth === 0) {
        const src = SERVER_SRC.slice(argStart, j + 1);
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
  const res = { statusCode: 200, body: null };
  res.status = code => { res.statusCode = code; return res; };
  res.json = payload => { res.body = payload; return res; };
  return res;
}

(function main() {
  console.log('\n=== AUTHOR SEES WHAT THE PUBLIC LOSES ===\n');

  // -------------------------------------------------------------------------
  // 1. THE SEMANTICS THIS CHANGE MUST NOT TOUCH.
  // -------------------------------------------------------------------------
  console.log('1. scrubPrivateHosts still blanks the WHOLE field');

  const prose = `We moved the archive. The NAS answers at ${PRIVATE} on the LAN.`;
  const scrubbed = guard.scrubPrivateHosts({ body: prose });

  ok(scrubbed.value.body === '',
    'a paragraph mentioning a private host is emptied, not redacted',
    `got ${JSON.stringify(scrubbed.value.body)} -- if this now returns the ` +
    'sentence with the address removed, the scrub semantics have been changed. ' +
    'That is a real proposal with a blast radius across every guarded route, ' +
    'and it is not this change. Argue it, do not land it here.');

  ok(scrubbed.value.body !== prose,
    'and the original prose is definitely not passed through untouched',
    'an unchanged value would mean the scrub did not run at all, which would ' +
    'make section 2 measure nothing');

  ok(scrubbed.removed.length === 1 && scrubbed.removed[0] === 'body',
    'and the path of the lost field is reported as "body"',
    `got ${JSON.stringify(scrubbed.removed)}`);

  // -------------------------------------------------------------------------
  // 2. previewPublicScrub: reports, does not repair.
  // -------------------------------------------------------------------------
  console.log('\n2. previewPublicScrub reports the paths and changes nothing');

  ok(typeof guard.previewPublicScrub === 'function',
    'lib/publicPayloadGuard.js exports previewPublicScrub',
    'without it every assertion below is vacuous');

  const doc = {
    sections: [
      { id: 'about', title: 'About', body: prose },
      { id: 'contact', title: 'Contact', body: `Write to us at ${PUBLIC}` },
    ],
  };
  const before = JSON.stringify(doc);
  const paths = guard.previewPublicScrub(doc);

  ok(JSON.stringify(doc) === before,
    'the caller\'s object is not mutated',
    'the author\'s copy is authoritative -- a function whose job was to LOOK ' +
    'must not quietly rewrite what gets stored');

  ok(paths.length === 1 && paths[0] === 'sections[0].body',
    'and the offending field is named by full path, not merely counted',
    `got ${JSON.stringify(paths)} -- a count tells the author something is ` +
    'wrong without telling him where, which is barely better than silence');

  ok(guard.previewPublicScrub({ sections: [{ body: `See ${PUBLIC}` }] }).length === 0,
    'CONTROL: a document with only public URLs produces no paths',
    'if this also returned a path, the warning would fire on every save and ' +
    'be trained away within a week');

  // The preview must agree with what actually ships. Two implementations of
  // "would this be stripped?" are identical the day they are written.
  const viaGuard = guard.scrubPrivateHosts(doc).removed;
  ok(JSON.stringify(viaGuard) === JSON.stringify(paths),
    'and it agrees exactly with the scrub the middleware performs',
    `scrub: ${JSON.stringify(viaGuard)}  preview: ${JSON.stringify(paths)} -- ` +
    'a preview that disagrees with the real thing is worse than no preview, ' +
    'because it would tell the author his paragraph is safe on the way to ' +
    'it being dropped');

  ok(/previewPublicScrub[\s\S]{0,400}scrubPrivateHosts\(/.test(
      fs.readFileSync(path.join(ROOT, 'lib', 'publicPayloadGuard.js'), 'utf8')),
    'and it does so by CALLING scrubPrivateHosts, not by re-deriving the rule',
    'agreement proven above is agreement today; sharing the function is ' +
    'agreement tomorrow');

  // -------------------------------------------------------------------------
  // 3. The whole-document save route, executed.
  // -------------------------------------------------------------------------
  console.log('\n3. PUT /api/admin/content reports it on the save response');

  let written = null;
  const deps = {
    contentSections,
    productModules: { compositionError: () => null },
    previewPublicScrub: guard.previewPublicScrub,
    readJSON: () => ({ sections: [] }),
    writeJSON: (file, data) => { written = { file, data }; },
    dal: { audit: { log() {} } },
    syncSiteContentEmbeddings: () => Promise.resolve(),
    contentSanitiseError: errors => ({ error: 'Invalid content', details: errors }),
    console: { log() {}, warn() {}, error() {} },
  };

  const whole = extractHandler("app.put('/api/admin/content'", deps);
  ok(whole !== null,
    'the shipped PUT /api/admin/content handler was located and made callable',
    'the rest of section 3 is vacuous without it');

  if (whole) {
    const dirtyReq = {
      ip: '127.0.0.1',
      session: { username: 'joris' },
      body: {
        hero: {},
        sections: [
          { id: 'about', label: 'About', template: 'about', title: 'About', body: prose },
        ],
      },
    };
    const dirtyRes = fakeRes();
    whole.fn(dirtyReq, dirtyRes);

    ok(dirtyRes.body && dirtyRes.body.success === true,
      'a save containing a private host still SUCCEEDS',
      'the author is being told what the public loses, not being blocked -- ' +
      'refusing the save would be a different and much larger decision');

    ok(written && written.file === 'content.json',
      'and the document is still written to disk');

    const storedBody = written
      && written.data.sections
      && written.data.sections[0]
      && written.data.sections[0].body;
    ok(typeof storedBody === 'string' && storedBody.includes('192.168.1.5'),
      'and the AUTHOR\'S copy is stored intact, address and all',
      `stored body was ${JSON.stringify(storedBody)} -- the warning must not ` +
      'sanitise the source of truth; only the public response is scrubbed');

    ok(Array.isArray(dirtyRes.body.publicScrubWarnings)
       && dirtyRes.body.publicScrubWarnings.length === 1,
      'while the response carries exactly one publicScrubWarnings entry',
      `got ${JSON.stringify(dirtyRes.body && dirtyRes.body.publicScrubWarnings)}`);

    ok(Array.isArray(dirtyRes.body.publicScrubWarnings)
       && /sections\[0\]\.body/.test(dirtyRes.body.publicScrubWarnings.join(',')),
      'and it names the field path the author must go and look at',
      `got ${JSON.stringify(dirtyRes.body && dirtyRes.body.publicScrubWarnings)}`);

    // The control. Same handler, same shape, clean text.
    const cleanRes = fakeRes();
    whole.fn({
      ip: '127.0.0.1',
      session: { username: 'joris' },
      body: {
        hero: {},
        sections: [
          { id: 'about', label: 'About', template: 'about', title: 'About',
            body: `Everything lives at ${PUBLIC} now.` },
        ],
      },
    }, cleanRes);

    ok(cleanRes.body && cleanRes.body.success === true,
      'CONTROL: a clean save also succeeds');
    ok(cleanRes.body && Array.isArray(cleanRes.body.publicScrubWarnings)
       && cleanRes.body.publicScrubWarnings.length === 0,
      'CONTROL: and reports an EMPTY warning list, not a populated one',
      `got ${JSON.stringify(cleanRes.body && cleanRes.body.publicScrubWarnings)} ` +
      '-- this is what makes the assertion above meaningful rather than a ' +
      'function that returns the same thing whatever it is handed');

    ok(cleanRes.body && cleanRes.body.sectionVersions
       && dirtyRes.body.sectionVersions,
      'and sectionVersions is still returned by both, unchanged by this work',
      'the concurrency token must not be a casualty of adding a warning');
  }

  // -------------------------------------------------------------------------
  // 4. The per-section save route, executed.
  // -------------------------------------------------------------------------
  console.log('\n4. PUT /api/admin/content/section/:id reports it too');

  const STORED = {
    sections: [
      { id: 'about', label: 'About', template: 'about', title: 'About',
        body: 'Clean bio.', sortOrder: 0 },
      { id: 'contact', label: 'Contact', template: 'contact', title: 'Contact',
        body: `Reach us via ${PRIVATE}`, sortOrder: 1 },
    ],
  };

  let sectionWritten = null;
  const sectionDeps = {
    contentSections,
    productModules: { compositionError: () => null },
    previewPublicScrub: guard.previewPublicScrub,
    readJSON: () => JSON.parse(JSON.stringify(STORED)),
    writeJSON: (file, data) => { sectionWritten = { file, data }; },
    dal: { audit: { log() {} } },
    syncSiteContentEmbeddings: () => Promise.resolve(),
    contentSanitiseError: errors => ({ error: 'Invalid content', details: errors }),
    console: { log() {}, warn() {}, error() {} },
  };

  const section = extractHandler("app.put('/api/admin/content/section/:id'", sectionDeps);
  ok(section !== null,
    'the shipped per-section handler was located and made callable',
    'the rest of section 4 is vacuous without it');

  if (section) {
    const version = contentSections.sectionVersion(STORED.sections[0], 0);
    const res = fakeRes();
    section.fn({
      ip: '127.0.0.1',
      params: { id: 'about' },
      session: { username: 'joris' },
      body: { baseVersion: version, title: 'About', body: prose },
    }, res);

    ok(res.statusCode === 200 && res.body && res.body.success === true,
      'a per-section save with a private host succeeds',
      `status ${res.statusCode}, body ${JSON.stringify(res.body)}`);

    ok(Array.isArray(res.body.publicScrubWarnings)
       && res.body.publicScrubWarnings.length === 1
       && /body/.test(res.body.publicScrubWarnings[0]),
      'and reports the lost field on this section',
      `got ${JSON.stringify(res.body.publicScrubWarnings)}`);

    // THE SCOPING CHECK, AND THE REASON IT MATTERS.
    //
    // 'contact' in the stored document also carries a private address. If the
    // per-section route previewed the whole document, saving 'about' cleanly
    // would report a problem that is real but is NOT in the text the author is
    // looking at. He would search the About editor for an address that lives in
    // Contact, find nothing, and learn that the warning lies.
    const cleanRes = fakeRes();
    section.fn({
      ip: '127.0.0.1',
      params: { id: 'about' },
      session: { username: 'joris' },
      body: { baseVersion: version, title: 'About', body: 'Nothing private here.' },
    }, cleanRes);

    ok(cleanRes.body && cleanRes.body.success === true,
      'CONTROL: a clean per-section save succeeds');

    ok(Array.isArray(cleanRes.body.publicScrubWarnings)
       && cleanRes.body.publicScrubWarnings.length === 0,
      'CONTROL: and reports nothing, even though a SIBLING section is dirty',
      `got ${JSON.stringify(cleanRes.body && cleanRes.body.publicScrubWarnings)} ` +
      '-- the fixture deliberately leaves a private address in "contact". A ' +
      'warning here would send the author hunting through the wrong editor, ' +
      'and a warning that points at the wrong place gets ignored everywhere');

    ok(sectionWritten !== null,
      'and the section was still written');
  }

  // -------------------------------------------------------------------------
  // 5. The admin UI actually renders it.
  // -------------------------------------------------------------------------
  console.log('\n5. the admin page shows it, and does not erase it');

  ok(/function showPublicScrubWarning\(/.test(ADMIN_JS),
    'public/js/admin.js defines showPublicScrubWarning',
    'a warning the server emits and the page ignores is not a warning');

  ok(/showPublicScrubWarning\(body[\s\S]{0,40}publicScrubWarnings\)/.test(ADMIN_JS),
    'and the whole-document save passes the response field into it');

  ok((ADMIN_JS.match(/showPublicScrubWarning\(/g) || []).length >= 3,
    'and it is called from BOTH save paths, not only the one that was easiest',
    'one definition plus two call sites; a per-section save is the one an ' +
    'author actually uses when editing prose');

  // THE AUTO-CLEAR EXEMPTION, WHICH IS THE WHOLE POINT OF THE UI HALF.
  //
  // Every other status in this panel is wiped after 2500ms. That is right for
  // "Saved" and wrong for this: a warning that erases itself before it has been
  // read reproduces the silence it exists to break.
  ok(/scrubWarning/.test(ADMIN_JS),
    'the renderer marks the element so the save timer can recognise a warning');

  ok(/if \(!statusEl\.dataset\.scrubWarning\) statusEl\.textContent = '';/.test(ADMIN_JS),
    'and the 2.5s auto-clear SKIPS the element while a warning is showing',
    'without this guard the warning is destroyed by the same timer that ' +
    'clears "Saved", and the author sees it for two seconds at most');

  const timerBlock = ADMIN_JS.slice(
    ADMIN_JS.indexOf("saveBtn.textContent = '\uD83D\uDCBE Save All Content'") - 400,
    ADMIN_JS.indexOf("saveBtn.textContent = '\uD83D\uDCBE Save All Content'") + 200);
  ok(!/^\s*statusEl\.textContent = '';\s*$/m.test(timerBlock),
    'MUST-FAIL CONTROL: no unguarded clear survives in that same timer',
    'a second unconditional clear would silently defeat the guard above while ' +
    'leaving its assertion green');

  ok(/status-msg warning/.test(ADMIN_JS),
    'and the warning is rendered with its own class, not as an error',
    'the save SUCCEEDED -- styling it as a failure would teach the author to ' +
    'dismiss it as a glitch');

  ok(/\.status-msg\.warning\s*\{/.test(ADMIN_CSS),
    'public/css/admin.css defines .status-msg.warning',
    'an undefined class inherits the default colour and reads as ordinary ' +
    'status text');

  ok(/\.panel-header-actions \.status-msg\.warning[\s\S]{0,160}white-space:\s*normal/.test(ADMIN_CSS),
    'and it is exempted from the nowrap rule that governs that header row',
    'the warning names field paths and is far longer than "Saved"; left to ' +
    'nowrap it runs off the panel and the author reads half a sentence');

  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail ? 1 : 0);
})();
