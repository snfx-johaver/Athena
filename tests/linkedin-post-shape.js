// Regression probe for "a blog post is structurally a LinkedIn post".
//
// THE SHAPE. A LinkedIn post is picture + header + text, and it has NO title
// field -- its "header" is simply the first line of the post body. A blog post
// here is therefore stored as:
//
//     image    the picture
//     title    the header, which BECOMES line one of the LinkedIn text
//     content  the text
//
// and nothing else that an author has to fill in. `excerpt` is derived from
// `content`, never authored, because LinkedIn has no field for it. That is the
// deliberate resolution of a real drift on the live site, where the newest post
// had `excerpt: ""` while `content` held the whole body -- and the server was
// running normalizeForLinkedIn() over the empty one.
//
// THE IDEMPOTENCY TRAP, which is the main reason this file exists. Real titles
// and bodies are ALREADY Unicode-styled by hand -- mathematical-bold codepoints
// like "\u{1D400}\u{1D408} \u{1D419}\u{1D428}\u{1D428}\u{1D429}". So the
// readiness checker's input is frequently already formatted. Running it twice
// must not double-encode, mangle or strip those characters. The fixtures below
// are lifted from real published posts and the property asserted is
// format(format(x)) === format(x).
//
// The formatter is required directly rather than lifted, because lib/ re-exports
// the same shipped browser module the site loads -- there is no second copy to
// drift from. The call sites that must USE it are lifted, so this file cannot
// pass while the wiring is broken.
//
// Run: node tests/linkedin-post-shape.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}

console.log('\nblog post == LinkedIn post shape\n' + '\u2500'.repeat(52));

const formatter = require('../lib/linkedinFormatter');

// Anti-vacuous: if the module ever stops exporting these, every assertion below
// would be exercising `undefined` and throwing rather than reporting.
for (const fn of ['composeLinkedInPost', 'splitLinkedInPost', 'deriveExcerpt', 'reviewForLinkedIn']) {
  ok(typeof formatter[fn] === 'function', `the shared formatter exports ${fn}()`);
}

// Real published content. The bold runs are U+1D400-block mathematical bold,
// typed by hand in the LinkedIn composer and pasted in.
const REAL_TITLE = '\u{1D400}\u{1D408} \u{1D419}\u{1D428}\u{1D428}\u{1D429} #\u{1D7D6} | The Next AI Platform Is Your Company';
const REAL_BODY = [
  '\u{1D413}\u{1D421}\u{1D41E} \u{1D42C}\u{1D422}\u{1D428}\u{1D427}\u{1D41A}\u{1D425}\u{1D42C} \u{1D41A}\u{1D42B}\u{1D41E} \u{1D41E}\u{1D42F}\u{1D41E}\u{1D42B}\u{1D432}\u{1D430}\u{1D421}\u{1D41E}\u{1D42B}\u{1D41E}.',
  '',
  'Every org is quietly assembling the same stack.',
  '',
  'Read more at https://snfx.nl/blog and tell me what I missed.',
  '',
  '#AItransformation #AIstrategy @jorishaverkort',
].join('\n');

// ---------------------------------------------------------------------------
// A. compose / split -- the title IS line one, and the round trip is lossless
// ---------------------------------------------------------------------------
console.log('\n  title <-> first line of the LinkedIn text');

const composed = formatter.composeLinkedInPost({ title: REAL_TITLE, content: REAL_BODY });

ok(composed.split('\n')[0] === REAL_TITLE,
  'the blog title becomes the first line of the LinkedIn text',
  'LinkedIn has no title field -- if it is not line one it is lost entirely');

ok(composed.includes(REAL_BODY),
  'the body survives composition intact');

// The duplication bug this replaces: the social router used to store the WHOLE
// text as the blog content while ALSO deriving the title from its first line,
// so the reader printed the header twice.
const split = formatter.splitLinkedInPost(composed);
ok(split.title === REAL_TITLE,
  'splitting recovers the title');
ok(split.content === REAL_BODY,
  'splitting recovers the body WITHOUT the header line',
  'leaving the header in the content is what made the reader repeat the title');
ok(!split.content.startsWith(REAL_TITLE),
  'the recovered content does not begin with the title again',
  'this is the exact duplication the blog reader used to show');

// Round trip as a property, not a single example.
for (const [title, content] of [
  [REAL_TITLE, REAL_BODY],
  ['Plain title', 'One line body'],
  ['Title', 'Body\n\nwith\n\nmany\n\nparagraphs'],
  ['Title with #hashtag', 'Body with https://example.com/a_b_c'],
]) {
  const r = formatter.splitLinkedInPost(formatter.composeLinkedInPost({ title, content }));
  ok(r.title === title && r.content === content,
    `compose->split round-trips: ${JSON.stringify(title.slice(0, 24))}`,
    `got ${JSON.stringify(r)}`);
}

// A post with no title is just text -- exactly what a LinkedIn post with no
// header line is.
ok(formatter.composeLinkedInPost({ title: '', content: 'Just text' }) === 'Just text',
  'an untitled post composes to the body alone');

// ---------------------------------------------------------------------------
// B. excerpt is derived, never authored
// ---------------------------------------------------------------------------
console.log('\n  excerpt is derived from content');

const derived = formatter.deriveExcerpt(REAL_BODY);
ok(derived.length > 0,
  'a real body yields a non-empty excerpt',
  'the live drift was excerpt:"" alongside a full content -- that must be impossible now');
ok(!derived.includes('\n'),
  'the excerpt is a single line');
ok(formatter.deriveExcerpt('') === '',
  'an empty body yields an empty excerpt');

const long = 'word '.repeat(200);
const short = formatter.deriveExcerpt(long);
ok(short.length <= formatter.DEFAULT_EXCERPT_LENGTH + 2,
  `a long body is truncated to about ${formatter.DEFAULT_EXCERPT_LENGTH} chars (got ${short.length})`);
ok(/\u2026$/.test(short),
  'a truncated excerpt is marked with an ellipsis');

// Deriving is a pure function of content, so it can never drift from it.
ok(formatter.deriveExcerpt(REAL_BODY) === formatter.deriveExcerpt(REAL_BODY),
  'deriveExcerpt is deterministic');

// ---------------------------------------------------------------------------
// C. IDEMPOTENCY -- the checker's input is usually already formatted
// ---------------------------------------------------------------------------
console.log('\n  reviewForLinkedIn is idempotent on already-styled text');

function reviewText(s) { return formatter.reviewForLinkedIn(s).text; }

const ALREADY_FORMATTED = [
  ['a real styled title', REAL_TITLE],
  ['a real styled body', REAL_BODY],
  ['a composed real post', composed],
];

for (const [label, fixture] of ALREADY_FORMATTED) {
  const once = reviewText(fixture);
  const twice = reviewText(once);

  ok(once === fixture,
    `${label} is left completely untouched`,
    'hand-styled Unicode must not be rewritten by the checker');
  ok(once === twice,
    `format(format(x)) === format(x) for ${label}`,
    'the checker double-encodes or mangles its own output');

  // Stronger than string equality: the bold codepoints must still BE bold
  // codepoints, not stripped to ASCII or mojibake'd.
  const boldBefore = Array.from(fixture).filter(c => c.codePointAt(0) >= 0x1D400 && c.codePointAt(0) <= 0x1D7FF).length;
  const boldAfter = Array.from(twice).filter(c => c.codePointAt(0) >= 0x1D400 && c.codePointAt(0) <= 0x1D7FF).length;
  ok(boldBefore > 0 && boldBefore === boldAfter,
    `${label} keeps all ${boldBefore} styled codepoints after two passes`,
    `had ${boldBefore}, now ${boldAfter}`);
}

// And idempotent on input that DOES need correcting: pass one converts, pass
// two must be a no-op rather than converting its own output again.
console.log('\n  ...and idempotent after it has corrected something');

const MESSY = '# Heading\n\n**bold** and *italic*\n\n- one\n- two\n\n\n\nhttps://a.b/c_d_e #Tag @me';
const fixed1 = formatter.reviewForLinkedIn(MESSY);
const fixed2 = formatter.reviewForLinkedIn(fixed1.text);
const fixed3 = formatter.reviewForLinkedIn(fixed2.text);

ok(fixed1.changed === true && fixed1.changes.length > 0,
  'messy input is reported as changed on the first pass');
ok(fixed2.changed === false && fixed2.changes.length === 0,
  'the second pass reports no changes',
  'the checker is re-processing its own output');
ok(fixed1.text === fixed2.text && fixed2.text === fixed3.text,
  'format(format(format(x))) is stable');

// ---------------------------------------------------------------------------
// D. What the checker actually corrects, and what it must leave alone
// ---------------------------------------------------------------------------
console.log('\n  the corrections it reports');

function changeIds(s) { return formatter.reviewForLinkedIn(s).changes.map(c => c.id); }
function warnIds(s) { return formatter.reviewForLinkedIn(s).warnings.map(w => w.id); }

ok(changeIds('# Heading').includes('headings'),
  'a Markdown heading is converted and reported');
ok(changeIds('- one\n- two').includes('lists'),
  'Markdown list markers are converted and reported');
ok(changeIds('**bold**').includes('emphasis'),
  'Markdown emphasis is converted and reported');
ok(changeIds('a\n\n\n\n\nb').includes('blank-lines'),
  'excessive blank lines are collapsed and reported');
ok(changeIds('<p>hi</p>').includes('markup'),
  'HTML markup is stripped and reported');

// Nothing is silent: a change that is applied must always come with a message.
const allChanges = formatter.reviewForLinkedIn(MESSY).changes;
ok(allChanges.every(c => typeof c.message === 'string' && c.message.length > 10),
  'every applied correction carries a human-readable message',
  'the button must report what it changed, not silently rewrite');

// Limits are WARNED about, never auto-truncated -- silently deleting an
// author's words would be far worse than the error it prevents.
console.log('\n  limits are warned, never silently truncated');

const over = formatter.reviewForLinkedIn('x'.repeat(3100));
ok(warnIds('x'.repeat(3100)).includes('limit'),
  'over 3000 characters raises a warning');
ok(over.text.length === 3100,
  'over-limit text is NOT truncated',
  'silently deleting the end of a post is worse than the error it avoids');
ok(warnIds('x'.repeat(2850)).includes('limit-near'),
  'at least 2800 characters raises a near-limit warning');
ok(warnIds('x'.repeat(100)).length === 0,
  'a short post raises no limit warning');

// The formatter deliberately does NOT style URLs or #/@ tokens, because
// LinkedIn stops linkifying them once their characters leave ASCII. The
// checker must preserve that.
console.log('\n  links and #/@ tokens stay literal ASCII');

const TOKENS = 'See https://snfx.nl/a_b_c and http://x.test/p?q=1 plus #AIstrategy and @jorishaverkort';
const tokenReview = formatter.reviewForLinkedIn('**bold** ' + TOKENS);
ok(tokenReview.text.includes('https://snfx.nl/a_b_c'),
  'an https URL survives verbatim, underscores and all',
  'styling a URL breaks LinkedIn linkification');
ok(tokenReview.text.includes('http://x.test/p?q=1'),
  'a URL with a query survives verbatim');
ok(tokenReview.text.includes('#AIstrategy'),
  'a hashtag survives verbatim');
ok(tokenReview.text.includes('@jorishaverkort'),
  'an @mention survives verbatim');
ok(tokenReview.tokens.before === tokenReview.tokens.after,
  'the token count is unchanged by the review',
  `${tokenReview.tokens.before} -> ${tokenReview.tokens.after}`);

// The counter has to agree with LinkedIn on astral-plane characters: the bold
// codepoints are surrogate pairs, so a naive .length double-counts every one.
console.log('\n  the character counter');

const styledCount = formatter.reviewForLinkedIn(REAL_TITLE).summary.count;
ok(styledCount === Array.from(REAL_TITLE).length,
  'styled text is counted by codepoint, not UTF-16 unit',
  `counted ${styledCount}, codepoints ${Array.from(REAL_TITLE).length}, .length ${REAL_TITLE.length}`);
ok(styledCount < REAL_TITLE.length,
  'the naive .length really would have over-counted (so this assertion is not vacuous)');
ok(formatter.reviewForLinkedIn('x').summary.limit === formatter.LINKEDIN_POST_CHARACTER_LIMIT,
  'the reported limit is the shared 3000-char constant');

// ---------------------------------------------------------------------------
// E. The wiring -- the shape is meaningless if the call sites ignore it
// ---------------------------------------------------------------------------
console.log('\n  the call sites actually use it');

const SERVER_JS = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const DAL_JS = fs.readFileSync(path.join(ROOT, 'migrate/dal.js'), 'utf8');
const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'social/router.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

// The excerpt field is gone from the editor, and no longer read from the body.
ok(!ADMIN_HTML.includes('pe-excerpt'),
  'the admin editor has no excerpt field',
  'LinkedIn has no excerpt -- keeping the field reintroduces the extra-field problem');
ok(!ADMIN_JS.includes('pe-excerpt'),
  'admin.js no longer reads an excerpt field');
ok(!/excerpt: formatter\.normalizeForLinkedIn\(req\.body\.excerpt/.test(SERVER_JS),
  'server.js no longer takes excerpt from the request body',
  'that is the code path that normalised the empty field while content held the real text');
ok(/excerpt: formatter\.deriveExcerpt\(/.test(SERVER_JS),
  'server.js derives the excerpt from the content instead');

// The picture is accepted and validated.
ok(/function validatePostImage\(/.test(SERVER_JS),
  'server.js validates the picture URL',
  'an unvalidated value reaches an <img src> in the reader');
ok(/function resolvePostImage\(/.test(SERVER_JS) &&
   /validatePostImage\(raw\)/.test(SERVER_JS),
  'the POST/PUT handlers run the picture through that validator',
  'resolvePostImage() is the single place the body picture is validated');
ok(ADMIN_HTML.includes('pe-image'),
  'the admin editor has a picture field');
ok(/image:\s*metadata\.image/.test(DAL_JS) || /metadata\.image/.test(DAL_JS),
  'the DAL exposes the picture from the post metadata');

// --- The cover has three distinct intents, and collapsing them loses pictures.
// dal.posts.update() patches metadata by KEY, so an unconditional `image` in the
// update object turns "client omitted it" into "author cleared it". Both admin
// clients happen to send it today, which is exactly why this needs a test: the
// defect is invisible until some other caller omits the field.
{
  // Lift the two real functions out of server.js and run them, rather than
  // asserting on their source text. A regex over source proves the code is
  // shaped a certain way; running it proves it BEHAVES that way. Both matter
  // here, so this block does both.
  const vm = require('vm');
  function liftFn(name) {
    const re = new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}');
    const hit = re.exec(SERVER_JS);
    ok(hit !== null, `${name}() was lifted out of server.js`,
      'renamed or reindented -- the assertions below would be vacuous');
    return hit ? hit[0] : '';
  }
  // The sandbox carries the module validatePostImage now delegates to. The URL
  // allow-list moved into lib/postGallery.js when the inline gallery arrived,
  // so that a picture and a gallery entry cannot be judged by two rules that
  // drift apart; validatePostImage() stayed as the name the routes call. Every
  // assertion below is unchanged and still runs the real rule -- this line only
  // supplies a dependency the lifted source now has.
  const sandbox = { URL, Object, String, postGallery: require('../lib/postGallery') };
  vm.createContext(sandbox);
  vm.runInContext(liftFn('validatePostImage') + '\n' + liftFn('resolvePostImage') +
    '\nthis.resolve = resolvePostImage;', sandbox);
  const resolve = sandbox.resolve;

  function eqv(actual, expected, name) {
    ok(actual === expected, name, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }

  eqv(resolve({}).absent, true,
    'cover: a body with no image key is ABSENT, not blank');
  eqv(resolve({ title: 'x' }).absent, true,
    'cover: absence is decided by the key, not by truthiness');
  eqv(resolve({ image: '' }).value, '',
    'cover: an empty image is a deliberate CLEAR');
  eqv(resolve({ image: '' }).absent, false,
    'cover: a clear is distinguishable from an omission');
  eqv(resolve({ image: '/uploads/a-b_1.png' }).value, '/uploads/a-b_1.png',
    'cover: an uploaded picture survives');
  eqv(resolve({ image: 'https://example.test/a.png' }).value, 'https://example.test/a.png',
    'cover: an https picture survives');
  eqv(resolve({ image: 'http://example.test/a.png' }).invalid, true,
    'cover: an http picture is REFUSED, not silently blanked');
  eqv(resolve({ image: 'javascript:alert(1)' }).invalid, true,
    'cover: a javascript: URL is refused');
  eqv(resolve({ image: '/uploads/../../etc/passwd' }).invalid, true,
    'cover: a traversal attempt is refused');
  eqv(resolve({ image: '   ' }).value, '',
    'cover: whitespace only is a clear, not an invalid value');
  eqv(resolve({ image: null }).value, '',
    'cover: an explicit null is a clear');

  // The route must act on those three answers differently.
  ok(/if \(cover\.invalid\) return res\.status\(400\)/.test(SERVER_JS),
    'cover: an invalid picture is answered with 400 rather than saved as blank',
    'silently coercing to "" reports success while discarding the author\'s picture');
  ok(/if \(!cover\.absent\) updated\.image = cover\.value;/.test(SERVER_JS),
    'cover: the PUT only writes image when the client mentioned it',
    'this is the assertion that stops the cover being wiped by a partial update');
  ok(!/image: validatePostImage\(req\.body\.image\)/.test(SERVER_JS),
    'cover: neither handler still assigns the picture unconditionally');
  ok(/image: cover\.absent \? '' : cover\.value/.test(SERVER_JS),
    'cover: a NEW post treats absence as "no cover", since there is none to keep');
}

// The social cross-post must split rather than duplicate.
//
// This used to match the literal string `formatter.splitLinkedInPost(normalized.text)`
// in the router source. That derivation now lives in the exported helper
// resolveBlogTitleAndContent, because the scheduler gained a real Title field
// and a supplied title has to win over a derived one. A literal-text probe
// would simply have gone red at a refactor that preserved the behaviour, so the
// behaviour is asserted directly and only the routing is checked structurally.
const { resolveBlogTitleAndContent } = require('../social/router');
ok(typeof resolveBlogTitleAndContent === 'function',
  'the router exports its blog title/content derivation',
  'the assertions below would be vacuous');
{
  const roundTrip = resolveBlogTitleAndContent(composed, '');
  ok(roundTrip.title === formatter.splitLinkedInPost(composed).title && roundTrip.title !== '',
    'the social->blog cross-post splits the header off the body',
    'storing the whole text as content is what duplicated the title in the reader');
  ok(!roundTrip.content.startsWith(roundTrip.title),
    'the header is not left at the top of the body as well',
    'that is the literal duplication this suite exists to prevent');
}
ok(/createBlogCrossPost\(db,\s*\{[^}]*text:\s*normalized\.text/.test(ROUTER_JS)
    && /resolveBlogTitleAndContent\(text,\s*title\)/.test(ROUTER_JS),
  'the cross-post handler routes the text through that derivation',
  'the helper is correct but unused -- the duplication would be back');
ok(!/normalized\.text, !scheduledAt/.test(ROUTER_JS),
  'the cross-post no longer stores the whole normalized text as the blog content',
  'that is the literal duplication: header kept in the body AND lifted into the title');

// The admin cross-post must compose rather than concatenate title+excerpt+body.
ok(/composeLinkedInPost\(\{ title: data\.title, content: data\.content \}\)/.test(ADMIN_JS),
  'the admin share text is composed as title-then-content',
  'the old title+excerpt+content concatenation repeated the opening');
ok(!/data\.excerpt/.test(ADMIN_JS),
  'the admin share text no longer references an excerpt');

// The readiness button exists and is wired to the shared module.
ok(INDEX_HTML.includes('socialCheckLinkedInBtn'),
  'the Social Scheduler has a "Check LinkedIn-ready" button');
ok(INDEX_HTML.includes('socialLinkedInReadiness'),
  'the Social Scheduler has a place to report what changed');
ok(/window\.linkedinFormatter\.reviewForLinkedIn\(/.test(APP_JS),
  'the button routes through the shared formatter',
  'a second copy of this logic is exactly what the task forbids');
ok(/getElementById\('socialCheckLinkedInBtn'\)/.test(APP_JS),
  'the button is bound to a click handler',
  'the markup would otherwise be inert');

// The picture reaches the reader and the cards.
ok(INDEX_HTML.includes('blogReaderImage'),
  'the blog reader has a picture element');
ok(/blog-card-image/.test(APP_JS),
  'the blog cards render the picture');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
