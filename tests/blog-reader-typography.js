// Regression probe for the blog reader's typography scale.
//
// WHY THIS IS A TEST AND NOT JUST A DIFF. `.blog-reader-title` is declared
// TWICE -- once at the top level and once inside `@media (max-width: 768px)`:
//
//     .blog-reader-title { font-size: 32px; }             /* desktop */
//     @media (max-width: 768px) {
//       .blog-reader-title { font-size: 24px; }           /* mobile   */
//     }
//
// Anyone shrinking the desktop rule in isolation walks into one of two traps:
//
//   1. Set desktop to exactly the mobile value and the override silently
//      becomes a no-op -- dead code that lies to the next reader.
//   2. Set desktop BELOW the mobile value and the breakpoint inverts: phones
//      render the title LARGER than desktops. That is a real, shipped bug that
//      no unit test catches and no desktop browser reveals. It only shows up on
//      an actual phone.
//
// So the invariant asserted here is `mobile < desktop, strictly` for every
// reader font-size that has a breakpoint override. It is deliberately expressed
// as an inequality over the PARSED stylesheet rather than as expected literal
// values, so it keeps holding when the sizes are tuned again later.
//
// Run: node tests/blog-reader-typography.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}

console.log('\nblog reader typography\n' + '\u2500'.repeat(52));

const CSS = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');

// ---------------------------------------------------------------------------
// Parse the stylesheet into "the desktop rules" and "the <=768px rules".
// ---------------------------------------------------------------------------

// The mobile reader block. Anchored on its comment so it cannot accidentally
// match one of the stylesheet's many other max-width:768px blocks.
const MOBILE_BLOCK = (/\/\* Mobile reader adjustments \*\/\s*@media \(max-width: 768px\) \{([^]*?)\n\}/m
  .exec(CSS) || [null, null])[1];

ok(typeof MOBILE_BLOCK === 'string' && MOBILE_BLOCK.includes('.blog-reader-title'),
  'the mobile reader @media block was located in style.css',
  'the block was renamed or restructured -- assertions below would be vacuous');

// Everything outside that block, for reading the desktop declarations.
const DESKTOP_CSS = MOBILE_BLOCK ? CSS.replace(MOBILE_BLOCK, '') : CSS;

// Measure baseline pixels at 100%; the shared scale applies equally at both breakpoints.
function fontSize(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The selector, then anything up to the first `}` -- i.e. its own block.
  const rule = new RegExp('(^|[,}\\s])' + escaped + '\\s*(,[^{]*)?\\{([^}]*)\\}', 'm').exec(css);
  if (!rule) return null;
  const size = /font-size:\s*calc\((\d+(?:\.\d+)?)px \* var\(--site-font-scale, 1\)\)/.exec(rule[3]);
  return size ? Number(size[1]) : null;
}

// ---------------------------------------------------------------------------
// A. The breakpoint must not be inverted or made redundant
// ---------------------------------------------------------------------------
console.log('\n  the mobile override stays strictly smaller than desktop');

for (const selector of ['.blog-reader-title', '.blog-reader-body']) {
  const desktop = fontSize(DESKTOP_CSS, selector);
  const mobile = MOBILE_BLOCK ? fontSize(MOBILE_BLOCK, selector) : null;

  ok(typeof desktop === 'number',
    `${selector} declares a desktop font-size (${desktop}px)`,
    'the rule or its font-size was removed');

  // Not every selector is required to have an override -- but if it has one, it
  // has to be a real one.
  if (mobile !== null) {
    ok(mobile < desktop,
      `${selector} is smaller on mobile than desktop (${mobile}px < ${desktop}px)`,
      mobile === desktop
        ? 'the override is now a no-op -- delete it or make it smaller'
        : 'THE BREAKPOINT IS INVERTED: phones would render this LARGER than desktops');
  }
}

// ---------------------------------------------------------------------------
// B. The sizes are actually comfortable to read
// ---------------------------------------------------------------------------
// Bounds, not exact values: the point is "nobody re-inflates this to 32px" and
// "nobody shrinks it into unreadability", not a particular taste.
console.log('\n  the sizes are within comfortable reading bounds');

const titleDesktop = fontSize(DESKTOP_CSS, '.blog-reader-title');
const bodyDesktop = fontSize(DESKTOP_CSS, '.blog-reader-body');

ok(titleDesktop !== null && titleDesktop >= 20 && titleDesktop <= 26,
  `the desktop title is comfortable, not oversized (${titleDesktop}px, was 32px)`,
  'outside 20-26px -- 32px was the complaint that started this');
ok(bodyDesktop !== null && bodyDesktop >= 14 && bodyDesktop <= 16,
  `the desktop body is comfortable (${bodyDesktop}px, was 16px)`,
  'outside 14-16px');

// The title still has to read as a title.
ok(titleDesktop !== null && bodyDesktop !== null && titleDesktop > bodyDesktop,
  `the title is still larger than the body (${titleDesktop}px > ${bodyDesktop}px)`,
  'the heading hierarchy collapsed');

// ---------------------------------------------------------------------------
// C. Spacing scaled with the type, rather than being left behind
// ---------------------------------------------------------------------------
// Fixed pixel margins tuned for 32px/16px look disproportionate once the type
// shrinks, so they were reduced too. This asserts they moved at all, which is
// what stops a future size change from silently leaving them stranded.
console.log('\n  spacing scaled with the type');

function decl(css, selector, prop) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp('(^|[,}\\s])' + escaped + '\\s*(,[^{]*)?\\{([^}]*)\\}', 'm').exec(css);
  if (!rule) return null;
  const m = new RegExp(prop + ':\\s*([^;]+);').exec(rule[3]);
  return m ? m[1].trim() : null;
}

const titleMargin = decl(DESKTOP_CSS, '.blog-reader-title', 'margin-bottom');
ok(titleMargin !== null && Number(/(\d+)/.exec(titleMargin)[1]) <= 28,
  `the title's margin-bottom came down with it (${titleMargin}, was 32px)`,
  '32px under a 24px title is disproportionate');

const paraMargin = decl(DESKTOP_CSS, '.blog-reader-body p', 'margin-bottom');
ok(paraMargin !== null && Number(/(\d+)/.exec(paraMargin)[1]) <= 20,
  `paragraph spacing came down with the body size (${paraMargin}, was 20px)`);

// pre-wrap is load-bearing: app.js paints the body with textContent, so the
// newlines an author typed are the ONLY paragraph breaks the reader gets.
const preWrap = decl(DESKTOP_CSS, '.blog-reader-body.blog-post-content', 'white-space');
ok(preWrap === 'pre-wrap',
  'the body still renders with white-space: pre-wrap',
  'app.js paints content with textContent -- without pre-wrap every post collapses to one paragraph');

// ---------------------------------------------------------------------------
// D. Cache busting -- style.css changed, so visitors must refetch it
// ---------------------------------------------------------------------------
console.log('\n  cache busting');

const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const cssRef = /style\.css\?v=(\d+)/.exec(INDEX_HTML);
ok(cssRef && Number(cssRef[1]) >= 19,
  `index.html requests style.css at v>=19 (found ${cssRef ? cssRef[1] : 'none'})`,
  'style.css changed; returning visitors would keep the oversized type from cache');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
