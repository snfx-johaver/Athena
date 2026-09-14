// Regression probe for the blog-image WebP fields (imageWebp, imageWebpThumb)
// crossing the DB-row -> API-object boundary.
//
// WHY THIS TEST EXISTS. An earlier version of this feature was reviewed and
// found "inert but correct": the front-end render logic (public/js/app.js)
// was verified against synthetic post objects that already had imageWebp /
// imageWebpThumb set, and every fallback arm behaved correctly. That test
// could not fail, because it fed the render logic an input from AFTER the
// boundary it needed to check. The actual defect was one layer earlier:
// migrate/dal.js's mapPostRow() builds an explicit object literal for the
// public API and did not copy either field out of row.metadata -- so
// GET /api/posts always returned post.imageWebp === undefined regardless of
// what was stored in Postgres, and the front-end fallback (working exactly
// as designed) always took the "no known variant" branch.
//
// The lesson this test encodes: assert on the output of the boundary-crossing
// function itself (a raw DB row shape in, an API object out), not on a
// hand-built object that already assumes the boundary was crossed correctly.
//
// Run: node tests/blog-image-webp-fields.js

const path = require('path');
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nblog image WebP fields cross the DB row -> API object boundary\n' + '\u2500'.repeat(52));

const dal = require(path.join(ROOT, 'migrate/dal.js'));

ok(typeof dal.mapPostRow === 'function',
  'migrate/dal.js exports mapPostRow for testing',
  'without this export the assertions below cannot reach the real function');

// A minimal but realistic Postgres row shape: mapPostRow reads row.metadata,
// row.content, row.title, row.excerpt, row.linkedin_url, row.published,
// row.published_at / row.created_at, row.id, row.published.
function makeRow(metadata) {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'row-1',
    title: 'Test post',
    excerpt: '',
    content: 'Body text.',
    linkedin_url: '',
    published: true,
    published_at: now,
    created_at: now,
    metadata,
  };
}

// ---------------------------------------------------------------------------
// A. Both keys present in metadata -> both keys present on the mapped object
// ---------------------------------------------------------------------------
console.log('\n  both webp keys, when present in metadata, are copied out');

{
  const row = makeRow({
    image: '/uploads/1779892112716-AI_business_platform.png',
    imageWebp: '/uploads/1779892112716-AI_business_platform.webp',
    imageWebpThumb: '/uploads/1779892112716-AI_business_platform-thumb700.webp',
  });
  const mapped = dal.mapPostRow(row);
  ok(mapped.image === '/uploads/1779892112716-AI_business_platform.png',
    'image is carried through unchanged');
  ok(mapped.imageWebp === '/uploads/1779892112716-AI_business_platform.webp',
    'imageWebp is carried through from metadata (this is the field the earlier defect dropped)');
  ok(mapped.imageWebpThumb === '/uploads/1779892112716-AI_business_platform-thumb700.webp',
    'imageWebpThumb is carried through from metadata');
}

// ---------------------------------------------------------------------------
// B. Neither key present -> neither key present on the mapped object (today's
// production state for all 10 referenced posts). Absent, not empty-string, so
// the front end's `post.imageWebp` presence check stays a clean falsy test.
// ---------------------------------------------------------------------------
console.log('\n  posts without either key (today\'s state) map to an object with neither key');

{
  const row = makeRow({ image: '/uploads/1778444422457-loop1.jpg' });
  const mapped = dal.mapPostRow(row);
  ok(mapped.image === '/uploads/1778444422457-loop1.jpg', 'image is still carried through');
  ok(!('imageWebp' in mapped), 'imageWebp is absent, not present-and-falsy',
    `got: ${JSON.stringify(mapped.imageWebp)}`);
  ok(!('imageWebpThumb' in mapped), 'imageWebpThumb is absent, not present-and-falsy',
    `got: ${JSON.stringify(mapped.imageWebpThumb)}`);
}

// ---------------------------------------------------------------------------
// C. Only the thumb key present (full-size variant not yet made for a post) --
// the reader-side field must not appear as an empty string, matching the
// front end's `post.imageWebpThumb || post.imageWebp` fallback expectations.
// ---------------------------------------------------------------------------
console.log('\n  a post with only imageWebpThumb set does not also get an imageWebp key');

{
  const row = makeRow({
    image: '/uploads/1788385914721-patterns_deepdive.png',
    imageWebpThumb: '/uploads/1788385914721-patterns_deepdive-thumb700.webp',
  });
  const mapped = dal.mapPostRow(row);
  ok(mapped.imageWebpThumb === '/uploads/1788385914721-patterns_deepdive-thumb700.webp',
    'imageWebpThumb is carried through');
  ok(!('imageWebp' in mapped), 'imageWebp remains absent when metadata never set it');
}

// ---------------------------------------------------------------------------
// D. Anti-vacuous control: metadata that is not a plain object (null, or
// missing) must not crash mapPostRow and must not fabricate either key.
// mapPostRow already guards this for `image`; confirm it holds for the new
// fields too, since they are read from the same `metadata` local.
// ---------------------------------------------------------------------------
console.log('\n  a row with no metadata at all does not crash and adds neither key');

{
  const row = makeRow(null);
  let mapped;
  let threw = false;
  try {
    mapped = dal.mapPostRow(row);
  } catch (e) {
    threw = true;
  }
  ok(!threw, 'mapPostRow does not throw when metadata is null');
  ok(!threw && mapped.image === '', 'image falls back to empty string, as it always has');
  ok(!threw && !('imageWebp' in mapped), 'imageWebp is absent when metadata is null');
  ok(!threw && !('imageWebpThumb' in mapped), 'imageWebpThumb is absent when metadata is null');
}

// ---------------------------------------------------------------------------
// E. A stored value that fails the shared URL validator (same rule `image`
// and `gallery` are already routed through) must not reach the API at all --
// absent, same as an unset key, never a raw String() passthrough. This is the
// one URL rule in the project; a second unvalidated path around it would let
// a stored javascript:/data: payload survive intact into an <img>/<source>.
// ---------------------------------------------------------------------------
console.log('\n  a stored value that fails the shared URL validator is dropped, not passed through raw');

{
  const row = makeRow({
    image: '/uploads/1779892112716-AI_business_platform.png',
    imageWebp: 'javascript:alert(1)',
    imageWebpThumb: 'not a url at all',
  });
  const mapped = dal.mapPostRow(row);
  ok(!('imageWebp' in mapped), 'imageWebp is absent, not the raw javascript: string',
    `got: ${JSON.stringify(mapped.imageWebp)}`);
  ok(!('imageWebpThumb' in mapped), 'imageWebpThumb is absent, not the raw invalid string',
    `got: ${JSON.stringify(mapped.imageWebpThumb)}`);
}

console.log(`\n${'\u2500'.repeat(52)}\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
