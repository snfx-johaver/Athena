'use strict';

/**
 * THE BLOG EDITOR IS WHERE THE PROSE IS, SO IT IS WHERE THE WARNING MATTERS.
 *
 * The companion file tests/author-sees-public-scrub.js closed this gap for the
 * site content editor. It left the blog editor open, and the blog editor is the
 * one that actually matters: `hero.title` is a phrase, but a post body is the
 * place a human writes "the NAS answers at <a private address>" in a sentence.
 *
 * WHY THIS IS A REAL PUBLIC SURFACE AND NOT A DRAFT DRAWER
 *
 * Measured rather than assumed, because the first answer was wrong. The blog
 * WRITE path in social/router.js sits outside the publicPayloadMiddleware mount,
 * which invited the conclusion that blog text is unguarded. That is the wrong
 * route. The public does not read social/router.js; public/js/app.js fetches
 * GET /api/posts, which server.js registers BELOW the guard mount -- so the
 * public copy of a post IS scrubbed today, and a private address in a post body
 * costs the public the whole field while the author keeps seeing it.
 *
 * Section 1 pins that mount ordering, because the entire justification for this
 * file rests on it. If /api/posts ever moves above the mount, the warning here
 * becomes a lie in the dangerous direction: it would promise the public loses
 * the field when in fact the public would be receiving the address.
 *
 * WHAT IS DELIBERATELY NOT CHANGED
 *
 * Nothing about scrubPrivateHosts. This reports; it does not repair, and it does
 * not refuse the save. Blanking the whole field stays as it is.
 *
 * WHAT WOULD MAKE THIS FILE PASS VACUOUSLY
 *
 * Every "no warning" assertion is paired with the same handler producing a
 * warning from dirty input. A silence means nothing until the same code has been
 * seen to speak.
 */

const fs = require('fs');
const path = require('path');

const guard = require('../lib/publicPayloadGuard');
const formatter = require('../lib/linkedinFormatter');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const SERVER_SRC = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public', 'admin', 'index.html'), 'utf8');

const PRIVATE = 'http://192.168.1.5:10000';
const PUBLIC = 'https://www.snfx.nl/about';

// As in the companion file: run the handler that ships, not a replica.
//
// This variant keeps the `async` keyword. The original searched for
// '(req, res) =>' and sliced from there, which silently dropped the `async` off
// an async handler and turned every `await` inside it into a SyntaxError. Both
// post routes are async, so that mattered here and did not there.
function extractHandler(routeLiteral, deps) {
  const at = SERVER_SRC.indexOf(routeLiteral);
  if (at === -1) return null;
  const arrow = SERVER_SRC.indexOf('(req, res) =>', at);
  if (arrow === -1) return null;
  const asyncAt = SERVER_SRC.lastIndexOf('async ', arrow);
  const argStart = (asyncAt !== -1 && asyncAt + 'async '.length === arrow) ? asyncAt : arrow;
  const i = SERVER_SRC.indexOf('{', arrow);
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

// Faithful stand-ins for the server.js-local helpers. They are NOT under test
// here; what is under test is whether the preview is wired into the route.
function baseDeps(extra) {
  return Object.assign({
    formatter,
    previewPublicScrub: guard.previewPublicScrub,
    crypto: { randomUUID: () => 'fixed-uuid-for-the-test' },
    resolvePostImage: body => (body.image === undefined
      ? { absent: true, invalid: false, value: '' }
      : { absent: false, invalid: false, value: body.image }),
    resolvePostGallery: body => (body.gallery === undefined
      ? { absent: true, invalid: false, value: [] }
      : { absent: false, invalid: false, value: body.gallery }),
    POST_IMAGE_REJECTED: 'rejected',
    postGalleryRejection: () => 'rejected',
    validateLinkedInUrl: url => url || '',
    console: { log() {}, warn() {}, error() {} },
  }, extra || {});
}

(async function main() {
  console.log('\n=== AUTHOR SEES WHAT THE PUBLIC LOSES: BLOG POSTS ===\n');

  // -------------------------------------------------------------------------
  // 1. The premise: the public post surface really is guarded.
  // -------------------------------------------------------------------------
  console.log('1. GET /api/posts is inside the guard mount');

  const mountAt = SERVER_SRC.indexOf("app.use('/api', publicPayloadMiddleware());");
  const postsAt = SERVER_SRC.indexOf("app.get('/api/posts'");

  ok(mountAt !== -1,
    'the publicPayloadMiddleware mount was located',
    'without it the ordering assertion below is vacuous');

  ok(postsAt !== -1,
    'the public GET /api/posts route was located',
    'if this route is renamed, re-derive which route the public blog reads ' +
    'BEFORE trusting the rest of this file');

  ok(mountAt !== -1 && postsAt !== -1 && mountAt < postsAt,
    'and the route is registered BELOW the mount, so the public copy is scrubbed',
    'express applies middleware registered before a route, not after it. If ' +
    'this inverts, the public would receive the private address instead of ' +
    'losing the field -- and every warning this file guards would be telling ' +
    'the author the opposite of what is happening. That is a leak, not a ' +
    'cosmetic regression.');

  // The control for the ordering check: a route that really is above the mount.
  const cacheHeaderAt = SERVER_SRC.indexOf("app.use('/api', (req, res, next) => {");
  ok(cacheHeaderAt !== -1 && cacheHeaderAt < mountAt,
    'CONTROL: the no-store header mount is genuinely above the guard mount',
    'this proves the index comparison above can come out BOTH ways, rather ' +
    'than being a comparison that is true whatever the file looks like');

  // -------------------------------------------------------------------------
  // 2. POST /api/admin/posts, executed.
  // -------------------------------------------------------------------------
  console.log('\n2. POST /api/admin/posts reports what the public will lose');

  const prose = `We moved the archive. The NAS answers at ${PRIVATE} on the LAN.`;

  let created = null;
  const createDeps = baseDeps({
    dal: {
      posts: { create: async post => { created = post; } },
      audit: { log() {} },
    },
  });

  const create = extractHandler("app.post('/api/admin/posts'", createDeps);
  ok(create !== null,
    'the shipped POST /api/admin/posts handler was located and made callable',
    'the rest of section 2 is vacuous without it');

  if (create) {
    const dirtyRes = fakeRes();
    await create.fn({
      ip: '127.0.0.1',
      session: { username: 'joris' },
      body: { title: 'Archive move', content: prose, published: true },
    }, dirtyRes);

    ok(created !== null,
      'a post containing a private host is still CREATED',
      'the author is being told what the public loses, not being blocked -- ' +
      'refusing the save would be a different and much larger decision');

    ok(created && typeof created.content === 'string'
       && created.content.includes('192.168.1.5'),
      'and the AUTHOR\'S copy is stored intact, address and all',
      `stored content was ${JSON.stringify(created && created.content)} -- this ` +
      'also proves the fixture survived normalizeForLinkedIn, so the warning ' +
      'below is about a real private host and not about an empty string');

    ok(dirtyRes.body && Array.isArray(dirtyRes.body.publicScrubWarnings)
       && dirtyRes.body.publicScrubWarnings.length > 0,
      'while the response carries a populated publicScrubWarnings list',
      `got ${JSON.stringify(dirtyRes.body && dirtyRes.body.publicScrubWarnings)}`);

    ok(dirtyRes.body && Array.isArray(dirtyRes.body.publicScrubWarnings)
       && dirtyRes.body.publicScrubWarnings.includes('content'),
      'and it names `content`, the field the author must go and look at',
      `got ${JSON.stringify(dirtyRes.body && dirtyRes.body.publicScrubWarnings)}`);

    ok(dirtyRes.body && dirtyRes.body.id === created.id,
      'and the response is still the post, so the client can still read its id',
      'admin.js reads `saved.id` from this body to hand to the cross-poster. ' +
      'Wrapping the post in an envelope would break the LinkedIn link-back, ' +
      'which is why the warning is added ALONGSIDE the post rather than around it');

    // The control.
    created = null;
    const cleanRes = fakeRes();
    await create.fn({
      ip: '127.0.0.1',
      session: { username: 'joris' },
      body: { title: 'Archive move', content: `Everything lives at ${PUBLIC} now.`, published: true },
    }, cleanRes);

    ok(created !== null, 'CONTROL: a clean post is created too');

    ok(cleanRes.body && cleanRes.body.publicScrubWarnings === undefined,
      'CONTROL: and a clean save carries NO publicScrubWarnings key at all',
      `got ${JSON.stringify(cleanRes.body && cleanRes.body.publicScrubWarnings)} ` +
      '-- the key is additive and absent when there is nothing to say, so a ' +
      'clean response is byte-for-byte what it was before this change. This is ' +
      'also what makes the assertion above meaningful rather than a function ' +
      'that returns the same thing whatever it is handed');

    ok(cleanRes.body && cleanRes.body.title === 'Archive move',
      'CONTROL: and the clean response is still the whole post');
  }

  // -------------------------------------------------------------------------
  // 3. PUT /api/admin/posts/:id, executed.
  // -------------------------------------------------------------------------
  console.log('\n3. PUT /api/admin/posts/:id reports it too');

  // The stored post is CLEAN in the fields this request rewrites, and dirty in
  // one it does not mention. That is the whole point of the check below.
  const EXISTING = {
    id: 'p1',
    title: 'Old title',
    content: 'Clean body.',
    excerpt: 'Clean body.',
    image: `${PRIVATE}/cover.png`,
    gallery: [],
    linkedInUrl: '',
    published: true,
  };

  let updatedWith = null;
  const updateDeps = baseDeps({
    dal: {
      posts: {
        get: async () => JSON.parse(JSON.stringify(EXISTING)),
        update: async (id, patch) => { updatedWith = { id, patch }; },
      },
      audit: { log() {} },
    },
  });

  const update = extractHandler("app.put('/api/admin/posts/:id'", updateDeps);
  ok(update !== null,
    'the shipped PUT /api/admin/posts/:id handler was located and made callable',
    'the rest of section 3 is vacuous without it');

  if (update) {
    const res = fakeRes();
    await update.fn({
      ip: '127.0.0.1',
      params: { id: 'p1' },
      session: { username: 'joris' },
      body: { title: 'New title', content: 'Still a clean body.', published: true },
    }, res);

    ok(updatedWith !== null, 'the post is still updated');

    ok(res.body && Array.isArray(res.body.publicScrubWarnings)
       && res.body.publicScrubWarnings.includes('image'),
      'a private host in a field this save did NOT mention is still reported',
      `got ${JSON.stringify(res.body && res.body.publicScrubWarnings)} -- the ` +
      'preview runs on the MERGED post, not on the patch. This is a deliberate ' +
      'departure from the per-section content rule, where scoping to the saved ' +
      'section was required so one section\'s problem was not blamed on ' +
      'another\'s edit. A post is one editor screen: the cover the author left ' +
      'alone is still on it, still his, and still about to cost the public a ' +
      'field. Reporting only the changed keys would go silent exactly when the ' +
      'author is one click from publishing.');

    ok(updatedWith && updatedWith.patch
       && updatedWith.patch.image === undefined,
      'and the untouched cover is still NOT written back into the patch',
      'the preview must not turn a look into a write -- dal.posts.update ' +
      'patches metadata by key, so adding `image` here would defeat that design');

    ok(res.body && res.body.image === `${PRIVATE}/cover.png`,
      'and the AUTHOR\'S copy of that field is returned intact, address and all',
      `got ${JSON.stringify(res.body && res.body.image)} -- previewing must not ` +
      'rewrite the source of truth');

    // The control.
    updatedWith = null;
    const cleanDeps = baseDeps({
      dal: {
        posts: {
          get: async () => Object.assign(JSON.parse(JSON.stringify(EXISTING)),
            { image: '/uploads/cover.png' }),
          update: async (id, patch) => { updatedWith = { id, patch }; },
        },
        audit: { log() {} },
      },
    });
    const cleanUpdate = extractHandler("app.put('/api/admin/posts/:id'", cleanDeps);
    const cleanRes = fakeRes();
    await cleanUpdate.fn({
      ip: '127.0.0.1',
      params: { id: 'p1' },
      session: { username: 'joris' },
      body: { title: 'New title', content: 'Still a clean body.', published: true },
    }, cleanRes);

    ok(updatedWith !== null, 'CONTROL: a wholly clean update still succeeds');

    ok(cleanRes.body && cleanRes.body.publicScrubWarnings === undefined,
      'CONTROL: and reports no publicScrubWarnings key',
      `got ${JSON.stringify(cleanRes.body && cleanRes.body.publicScrubWarnings)}`);
  }

  // -------------------------------------------------------------------------
  // 4. A draft is previewed too.
  // -------------------------------------------------------------------------
  console.log('\n4. Drafts are warned about as well, on purpose');

  if (create) {
    created = null;
    const draftRes = fakeRes();
    await create.fn({
      ip: '127.0.0.1',
      session: { username: 'joris' },
      body: { title: 'Draft', content: prose, published: false },
    }, draftRes);

    ok(created && created.published === false,
      'the fixture really is an unpublished draft',
      'otherwise the assertion below is measuring a published post');

    ok(draftRes.body && Array.isArray(draftRes.body.publicScrubWarnings)
       && draftRes.body.publicScrubWarnings.includes('content'),
      'and it is still warned about, though the public cannot see it yet',
      'warning only at publish time would put the warning at the moment of ' +
      'LEAST attention -- the author is clicking publish, not reading prose. ' +
      'While the post is still being written is when the address is cheapest ' +
      'to remove. If this is ever narrowed to published posts only, that is a ' +
      'deliberate trade and this is the assertion to argue with.');
  }

  // -------------------------------------------------------------------------
  // 5. The admin page can actually show it.
  // -------------------------------------------------------------------------
  console.log('\n5. The blog panel renders the warning where it can be seen');

  ok(/function showPublicScrubWarning\(paths, options\)/.test(ADMIN_JS),
    'showPublicScrubWarning takes an options argument',
    'the blog editor cannot share the content panel\'s element');

  ok(/showPublicScrubWarning\(\s*saved && saved\.publicScrubWarnings,\s*\{[^}]*targetId:\s*'post-scrub-warning'/.test(ADMIN_JS),
    'the post save passes the response field to it, targeting the blog element',
    'if this stops reading saved.publicScrubWarnings the server can report ' +
    'perfectly and the author still sees nothing');

  const warningElAt = ADMIN_HTML.indexOf('id="post-scrub-warning"');
  const editorAt = ADMIN_HTML.indexOf('id="post-editor"');
  const editorEndAt = ADMIN_HTML.indexOf('id="post-status"');

  ok(warningElAt !== -1, '#post-scrub-warning exists in the admin page',
    'the renderer resolves the element by id and returns silently if absent, ' +
    'so a missing element is a silent no-op -- exactly the failure this ' +
    'feature exists to prevent');

  ok(editorAt !== -1 && warningElAt !== -1 && warningElAt < editorAt,
    'and it sits OUTSIDE #post-editor, which the save handler hides on success',
    `warning at ${warningElAt}, editor opens at ${editorAt}, #post-status (which ` +
    `is inside the editor) at ${editorEndAt}. The obvious implementation reuses ` +
    '#post-status and is wrong: the save handler calls ' +
    'post-editor.classList.add(\'hidden\') immediately afterwards, so the ' +
    'warning would be written into a hidden container and never read. That is ' +
    'the same silence this whole feature exists to break.');

  ok(/classList\.add\('hidden'\)/.test(ADMIN_JS),
    'CONTROL: the save handler really does hide an element on success',
    'if it stopped hiding the editor the constraint above would be stale, and ' +
    'this check is what would notice');

  ok(/clearWhenClean/.test(ADMIN_JS)
     && /clearWhenClean:\s*true/.test(ADMIN_JS),
    'and a clean save clears the dedicated blog element',
    'the blog element holds nothing but this warning, so a stale one left ' +
    'behind after the author FIXES the post would tell him it is still broken. ' +
    'The content panel must NOT do this: its element is shared with the save ' +
    'status, which its call site writes before calling the renderer.');

  ok(/if \(!statusEl\.dataset\.scrubWarning\) statusEl\.textContent = '';/.test(ADMIN_JS),
    'CONTROL: the content panel still guards its warning against the timer',
    'the shared-element behaviour this change must not disturb');

  console.log(`\n=== ${pass} passed, ${fail} failed ===\n`);
  if (fail > 0) process.exit(1);
})();
