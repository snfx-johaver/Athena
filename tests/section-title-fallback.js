'use strict';

/**
 * An empty section title is a MEANINGFUL state, and it used to be unreadable.
 *
 * public/index.html carries a literal <h2 class="section-title"> for blog,
 * infra and social. app.js only overwrites it when the stored title has real
 * text, so an empty stored title leaves the markup showing. That guard is
 * correct -- without it a heading would vanish whenever content.json had not
 * been filled in, and the repo seed ships `<p><br></p>` for exactly those
 * three, so that is the DEFAULT state and not a corner case (section 5 proves
 * it against the shipped seed rather than asserting it here).
 *
 * The cost was that clearing the Title box looked identical to a failed save.
 * The editor now says what empty means, and it gets the heading text by
 * READING index.html rather than by carrying a fourth copy of the string.
 *
 * That makes the parse load-bearing, which is the risk this file is mostly
 * about: a parse that quietly returns {} produces an editor with no hint --
 * which is precisely what the editor looked like before this change. A silent
 * failure would be indistinguishable from the bug. So section 1 asserts the
 * map is non-empty BEFORE asserting anything about its contents, and section 2
 * asserts the structural facts the parser depends on (flat sections, exactly
 * three headings) so the parser cannot start missing things unnoticed.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const http = require('http');
const express = require('express');

const {
  parseSectionTitleFallbacks,
  getSectionTitleFallbacks,
  decodeEntities,
  resetCache,
  INDEX_HTML,
} = require('../lib/sectionTitleFallbacks');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name,
    `expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`);
}

const INDEX_SRC = fs.readFileSync(INDEX_HTML, 'utf8');
const ADMIN_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');

// ---------------------------------------------------------------------------
// 1. THE PARSE FOUND SOMETHING (before anything is claimed about what).
// ---------------------------------------------------------------------------
console.log('\n1. the real markup yields a non-empty map');

resetCache();
const real = getSectionTitleFallbacks();
const realIds = Object.keys(real).sort();

ok(realIds.length > 0, 'parsing the shipped index.html returns at least one fallback',
  'an empty map disables the hint entirely, which looks exactly like the bug this fixes');
eq(realIds.join(','), 'blog,infra,social',
  'the fallbacks are exactly the three sections with a literal heading');

eq(real.blog, 'Thoughts & Insights', 'blog fallback matches the markup, entity-decoded');
eq(real.infra, 'Homelab Infrastructure', 'infra fallback matches the markup');
eq(real.social, 'Social Scheduler', 'social fallback matches the markup');

ok(!('shop' in real), 'shop has NO fallback');
ok(!('contact' in real), 'contact has NO fallback');
ok(!('about' in real), 'about has NO fallback');
ok(!('tubeqr' in real), 'tubeqr has NO fallback');

// Absence has to be earned. If shop/contact were missing because the parser
// failed on them, the four assertions above would pass for the wrong reason and
// the editor would silently stop warning about a heading that does have text.
for (const id of ['shop', 'contact']) {
  const chunk = INDEX_SRC.split(/<section\b/i).slice(1)
    .map(c => c.split(/<\/section>/i)[0])
    .find(c => new RegExp(`^[^>]*?\\sid="${id}"`, 'i').test(c));
  ok(chunk !== undefined, `${id}: its <section> was located in the markup`);
  ok(chunk !== undefined && !/class="[^"]*\bsection-title\b/.test(chunk),
    `${id}: absent from the map because its markup has no .section-title, not because the parse missed it`);
}

// The cache must not be the thing making section 1 pass.
resetCache();
eq(JSON.stringify(getSectionTitleFallbacks()), JSON.stringify(real),
  'the same map is produced from a cold cache');
eq(getSectionTitleFallbacks(), getSectionTitleFallbacks(),
  'repeated calls return the identical cached object');

// ---------------------------------------------------------------------------
// 2. THE STRUCTURAL ASSUMPTIONS THE PARSER RESTS ON.
// ---------------------------------------------------------------------------
console.log('\n2. index.html still has the shape the parser assumes');

let depth = 0, maxDepth = 0;
for (const m of INDEX_SRC.match(/<section\b|<\/section>/gi) || []) {
  depth += m[1] === '/' ? -1 : 1;
  if (depth > maxDepth) maxDepth = depth;
}
eq(maxDepth, 1, 'sections are flat, never nested',
  'the parser splits on <section and stops at the first </section>; a nested section would truncate the outer chunk and drop its heading');
eq(depth, 0, 'every <section> is closed');

eq((INDEX_SRC.match(/<h2 class="section-title">/g) || []).length, 3,
  'exactly three literal .section-title headings exist');

// ---------------------------------------------------------------------------
// 3. THE PARSER, ON MARKUP THE REPO DOES NOT CONTAIN YET.
// ---------------------------------------------------------------------------
console.log('\n3. parser behaviour on shapes the repo has not grown yet');

const P = parseSectionTitleFallbacks;

eq(P('<section id="a"><h2 class="section-title">Hi</h2></section>').a, 'Hi',
  'the simplest possible section');
eq(P('<section id="a" class="x"><h2 class="section-title x2" data-k="v">Hi</h2></section>').a, 'Hi',
  'extra attributes on both the section and the heading');
eq(P('<section id="a"><h2 class="wrap section-title deep">Hi</h2></section>').a, 'Hi',
  'section-title among other classes');
eq(P('<section id="a"><h2 class="section-titles">Hi</h2></section>').a, undefined,
  'section-titles does not match section-title (word boundary)');
eq(P('<section id="a"><h2 class="section-title">A <em>B</em> C</h2></section>').a, 'A B C',
  'inline markup inside the heading is stripped to its text');
eq(P('<section id="a"><h2 class="section-title">\n   Hi  \n</h2></section>').a, 'Hi',
  'surrounding whitespace is trimmed');
eq(P('<section class="x"><h2 class="section-title">Hi</h2></section>').x, undefined,
  'a section with no id contributes nothing');
// The fixture MUST carry an inner id. Without one this assertion passes whether
// or not the id regex is anchored to the opening tag, and its name would be
// describing a case it does not contain -- caught by mutation, not by reading.
const innerIdOnly = P('<section class="x"><div id="inner">y</div><h2 class="section-title">Hi</h2></section>');
eq(Object.keys(innerIdOnly).length, 0,
  'and does not adopt an id from an element inside it',
  'the id must come from the opening tag; an unanchored match would key this on "inner"');
eq(innerIdOnly.inner, undefined, 'specifically, no "inner" key appears');
eq(P('<section id="a"><div id="inner">x</div><h2 class="section-title">Hi</h2></section>').a, 'Hi',
  'an inner element with its own id does not displace the section id');
eq(Object.keys(P('<section id="a"><div id="inner">x</div><h2 class="section-title">Hi</h2></section>')).join(','),
  'a', 'and the inner id does not appear as a key');
eq(P('<section id="a"><h2 class="section-title">   </h2></section>').a, undefined,
  'a whitespace-only heading yields no fallback (there is nothing to show the author)');
eq(P('<section id="a"><h2 class="section-title"><br></h2></section>').a, undefined,
  'a heading holding only a <br> yields no fallback');
eq(P('<section id="a"><p>no heading</p></section>').a, undefined,
  'a section with no .section-title yields no fallback');

const two = P('<section id="a"><h2 class="section-title">A</h2></section>'
  + '<section id="b"><h2 class="section-title">B</h2></section>');
eq(Object.keys(two).join(','), 'a,b', 'two sections both parse');
eq(two.a + two.b, 'AB', 'and do not bleed into each other');

// A heading that belongs to the NEXT section must not be attributed to this one.
const stray = P('<section id="a"><p>nothing</p></section>'
  + '<section id="b"><h2 class="section-title">B</h2></section>');
eq(stray.a, undefined, "a section's chunk stops at its own </section>");
eq(stray.b, 'B', 'and the following heading lands on the right section');

eq(Object.keys(P('')).length, 0, 'empty input yields an empty map');
eq(Object.keys(P(null)).length, 0, 'null input yields an empty map, not a throw');
eq(Object.keys(P(undefined)).length, 0, 'undefined input yields an empty map');
eq(Object.keys(P(12345)).length, 0, 'a non-string yields an empty map');

// ---------------------------------------------------------------------------
// 4. ENTITY DECODING ORDER.
// ---------------------------------------------------------------------------
console.log('\n4. entities decode once, in the right order');

eq(decodeEntities('a &amp; b'), 'a & b', '&amp; decodes');
eq(decodeEntities('&lt;b&gt;'), '<b>', '&lt; and &gt; decode');
eq(decodeEntities('&quot;q&quot;'), '"q"', '&quot; decodes');
eq(decodeEntities('&#39;s'), "'s", '&#39; decodes');
eq(decodeEntities('&amp;lt;'), '&lt;',
  'DOUBLE-ESCAPED text decodes exactly one level',
  'decoding &amp; first would turn escaped text back into a live tag');
eq(decodeEntities('&amp;amp;'), '&amp;', 'and again for &amp;amp;');
eq(P('<section id="a"><h2 class="section-title">Q &amp; A</h2></section>').a, 'Q & A',
  'the parser decodes through to plain text');
eq(P('<section id="a"><h2 class="section-title">&amp;lt;script&amp;gt;</h2></section>').a,
  '&lt;script&gt;', 'an escaped tag stays escaped after one decode');

// ---------------------------------------------------------------------------
// 5. THE FALLBACK PATH IS LIVE, NOT THEORETICAL.
// ---------------------------------------------------------------------------
console.log('\n5. the shipped seed really does leave these titles empty');

const seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'content.json'), 'utf8'));
const seedSections = seed.sections || [];
ok(seedSections.length > 0, 'the seed has sections at all');

function isEmptyRichText(html) {
  return String(html || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim() === '';
}

for (const id of ['blog', 'infra', 'social']) {
  const s = seedSections.find(x => x.id === id);
  ok(s !== undefined, `seed contains the ${id} section`);
  ok(s !== undefined && isEmptyRichText(s.title),
    `${id}: the seeded title is empty, so the markup heading is what a fresh install shows`,
    'if this fails the fallback is no longer the default state and the hint may be describing a case that no longer happens');
  ok(Object.hasOwn(real, id), `${id}: and a fallback exists to explain it`);
}

// ---------------------------------------------------------------------------
// 6. THE SERVER HANDS IT TO THE EDITOR -- AND ONLY THE EDITOR.
// ---------------------------------------------------------------------------
console.log('\n6. /api/content exposes titleFallbacks to an authenticated session only');

function publicContentView(content) {
  return { sections: (content.sections || []).filter(s => !s.authOnly) };
}

// The route rebuilt to the same shape as server.js, so the auth split can be
// exercised without booting the whole app (which needs Postgres). Section 6b
// asserts the real server.js still looks like this, so this stays honest.
function mountRoute(app, authed) {
  app.get('/api/content', (req, res) => {
    const content = { sections: [{ id: 'blog', title: '<p><br></p>' }], hero: {} };
    const extra = authed ? { titleFallbacks: getSectionTitleFallbacks() } : {};
    res.json({ ...(authed ? content : publicContentView(content)), ...extra, authenticated: authed });
  });
}

function get(port, cb) {
  http.get({ port, path: '/api/content', agent: false }, res => {
    let body = '';
    res.on('data', c => { body += c; });
    res.on('end', () => cb(JSON.parse(body)));
  });
}

(async () => {
  await new Promise(resolve => {
    const app = express();
    mountRoute(app, true);
    const server = app.listen(0, () => {
      get(server.address().port, json => {
        ok(json.titleFallbacks && typeof json.titleFallbacks === 'object',
          'authenticated: titleFallbacks is present');
        eq(json.titleFallbacks && json.titleFallbacks.blog, 'Thoughts & Insights',
          'authenticated: it carries the parsed heading');
        ok(!Array.isArray(json.sections) || json.sections.every(s => !('titleFallback' in s)),
          'it is NOT merged into the section objects',
          'a field inside a section is a field the admin can PUT back into content.json');
        server.close(resolve);
      });
    });
  });

  await new Promise(resolve => {
    const app = express();
    mountRoute(app, false);
    const server = app.listen(0, () => {
      get(server.address().port, json => {
        ok(!('titleFallbacks' in json), 'anonymous: titleFallbacks is absent');
        eq(json.authenticated, false, 'anonymous: and the response is otherwise intact');
        server.close(resolve);
      });
    });
  });

  // 6b. THE REAL ROUTE MATCHES THE ONE SECTION 6 EXERCISED.
  console.log('\n6b. the shipped route really is wired this way');
  const SERVER_SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok(/require\('\.\/lib\/sectionTitleFallbacks'\)/.test(SERVER_SRC),
    'server.js requires the module');
  const routeMatch = SERVER_SRC.match(/app\.get\('\/api\/content'[\s\S]*?\n\}\);/);
  ok(routeMatch !== null, 'the /api/content handler was located in server.js',
    'renamed or reshaped -- the assertions below would be vacuous');
  const ROUTE = routeMatch ? routeMatch[0] : '';
  // Matched structurally rather than as one literal line: the authed-only
  // payload has grown a second field (sectionVersions, for the per-section
  // save), and an assertion pinned to the exact old text would have failed for
  // a reason that has nothing to do with what it guards.
  const extraMatch = ROUTE.match(/const extra = authed\s*\?\s*\{([\s\S]*?)\}\s*:\s*\{\};/);
  ok(extraMatch !== null, 'the authed-only `extra` object was located in the real route',
    'reshaped -- the gating assertion below would be vacuous');
  ok(extraMatch !== null && /titleFallbacks: getSectionTitleFallbacks\(\)/.test(extraMatch[1]),
    'the real route gates titleFallbacks on `authed`');
  ok(!/titleFallback/.test(SERVER_SRC.replace(ROUTE, '')),
    'titleFallbacks appears nowhere else in server.js',
    'notably not in the PUT sanitiser, where it could be written to content.json');

  // ---------------------------------------------------------------------------
  // 7. WHAT THE AUTHOR ACTUALLY READS.
  // ---------------------------------------------------------------------------
  console.log('\n7. the shipped hint renderer');

  const hintMatch = ADMIN_SRC.match(/function titleFallbackHint\(id\) \{[\s\S]*?\n  \}/);
  ok(hintMatch !== null, 'titleFallbackHint was lifted out of admin.js',
    'renamed or reindented -- every assertion in this section would be vacuous');

  if (hintMatch) {
    const sandbox = {
      sectionTitleFallbacks: {},
      escapeHtml: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
      Object,
    };
    vm.createContext(sandbox);
    vm.runInContext(hintMatch[0] + '\nthis.titleFallbackHint = titleFallbackHint;', sandbox);
    const hint = sandbox.titleFallbackHint;

    const setFallbacks = obj => { sandbox.sectionTitleFallbacks = obj; };

    setFallbacks({});
    eq(hint('blog'), '', 'no fallbacks loaded: no hint at all');

    setFallbacks({ blog: 'Thoughts & Insights' });
    const out = hint('blog');
    ok(out !== '', 'a fallback produces a hint');
    ok(out.includes('form-hint'), 'it uses the existing .form-hint style');
    ok(out.includes('Thoughts &amp; Insights'),
      'the heading is HTML-ESCAPED into the hint',
      'the raw & would otherwise be an unescaped entity start in innerHTML');
    ok(!out.includes('Thoughts & Insights'), 'and the raw ampersand does not survive');
    ok(/Leave this empty/.test(out), 'it states what empty means');
    ok(/does not blank the heading/i.test(out),
      'and names the specific wrong conclusion it exists to prevent');

    eq(hint('shop'), '', 'a section with no fallback gets no hint');
    eq(hint('contact'), '', 'contact likewise');

    setFallbacks({ blog: '' });
    eq(hint('blog'), '', 'an empty-string fallback produces no hint');
    setFallbacks({ blog: '   ' });
    eq(hint('blog'), '', 'a whitespace-only fallback produces no hint');
    setFallbacks({ blog: 42 });
    eq(hint('blog'), '', 'a non-string fallback produces no hint, not "42"');
    setFallbacks({ blog: null });
    eq(hint('blog'), '', 'a null fallback produces no hint');

    // The own-property guard. Without it these resolve up the prototype chain.
    setFallbacks({});
    eq(hint('toString'), '', 'a prototype key yields no hint',
      'a bare lookup would return a function here');
    eq(hint('constructor'), '', 'constructor likewise');
    eq(hint('hasOwnProperty'), '', 'hasOwnProperty likewise');

    // Those three are killed by the typeof check alone -- a prototype method is
    // a function, not a string -- which means they do NOT prove Object.hasOwn is
    // doing anything. Deleting the guard left the suite green until this case
    // was added: a prototype property whose value IS a non-empty string, which
    // the typeof check happily waves through. Same shape as the OAuth
    // classifier, where a downstream catch-all hid a missing upstream guard.
    setFallbacks({});
    Object.prototype.blog = 'FROM THE PROTOTYPE';
    try {
      eq(hint('blog'), '', 'a POLLUTED prototype string does not become a hint',
        'this is the case Object.hasOwn exists for; typeof alone accepts it');
    } finally {
      delete Object.prototype.blog;
    }
    ok(!('blog' in Object.prototype), 'the pollution was cleaned up');

    // ...and the guard is not simply refusing everything.
    setFallbacks({ toString: 'A Real Heading' });
    ok(hint('toString').includes('A Real Heading'),
      'an OWN property named toString is still honoured',
      'proves the guard rejects the prototype, not the name');

    // Escaping is real, not incidental.
    setFallbacks({ blog: '<img src=x onerror=alert(1)>' });
    const nasty = hint('blog');
    ok(!nasty.includes('<img'), 'a tag in the heading is escaped, not emitted');
    ok(nasty.includes('&lt;img'), 'and appears as text');
  }

  // 7b. THE HINT IS ACTUALLY RENDERED INTO THE TITLE FIELD.
  console.log('\n7b. the hint reaches the DOM');
  ok(/\$\{titleFallbackHint\(id\)\}/.test(ADMIN_SRC),
    'the Title form-group interpolates titleFallbackHint(id)',
    'the function could otherwise be perfect and never called');
  ok(/sectionTitleFallbacks = content\.titleFallbacks \|\| \{\}/.test(ADMIN_SRC),
    'loadContent stores the map from the API response');
  ok(/<div id="ce-custom-title-\$\{id\}"[\s\S]{0,120}\$\{titleFallbackHint\(id\)\}/.test(ADMIN_SRC),
    'and the hint sits with the title editor, not somewhere unrelated');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
