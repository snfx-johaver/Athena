// The Frost Command Center tables -- fitting six columns in a panel.
//
// #command-table has six columns (Board, Tab, Visibility, Updated, Source,
// Actions) where the other .logs-table instances have three or four, and the
// last column holds buttons. With the shared padding it did not fit its
// container, so content was pushed out of the panel.
//
// The fix has to hold three lines at once, and each of them is a way to get it
// wrong:
//
//   1. DO NOT FIX IT ON `.logs-table`. That class is shared with the Logs and
//      Audit panels, which fit fine today. Tightening the base rule to rescue
//      one table silently restyles the others. The fix is a modifier applied to
//      the two tables that need it.
//
//   2. DO NOT REACH FOR style.css. The admin panel has its own stylesheet,
//      deliberately decoupled from the main site's design system. A fix that
//      referenced a variable or class defined only in style.css would quietly
//      recouple them.
//
//   3. NARROW WINDOWS MUST STILL WORK. `table-layout: fixed` with a min-width
//      floor is what makes six columns readable on a desktop, and it is exactly
//      what breaks a phone: below 768px admin.css restyles .logs-table into
//      stacked cards and sets .logs-table-wrap { overflow: visible }, so a
//      720px floor would push the whole PAGE sideways with no scroll container
//      to absorb it. The modifier has to be reset inside that media query.
//
// CSS cannot be executed here the way a function can, so these assertions parse
// the shipped stylesheet and check the rules that actually ship, rather than
// asserting that a string appears somewhere in the file.
//
// Run: node tests/command-table-fit.js

const fs = require('fs');
const path = require('path');
const { stripCssComments } = require('./helpers/stripCssComments');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}

console.log('\nFrost Command Center table fit\n' + '\u2500'.repeat(52));

const CSS = fs.readFileSync(path.join(ROOT, 'public/css/admin.css'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');
const TOKENS = fs.readFileSync(path.join(ROOT, 'public/ui/styles/tokens.css'), 'utf8');

// A deliberately small CSS reader: strip comments, then split into
// `selector { body }` pairs. Good enough for a flat stylesheet, and the
// self-tests below prove it works before anything relies on it.
function rules(css) {
  const clean = stripCssComments(css);
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean)) !== null) {
    out.push({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2].trim() });
  }
  return out;
}
function find(list, pattern) {
  return list.filter(r => pattern.test(r.selector));
}
function decl(rule, prop) {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(rule.body);
  return m ? m[1].trim() : null;
}

// Anti-vacuous: a parser that returned nothing would make every check below
// pass by finding no counter-examples.
{
  const fixture = rules('.a { color: red; } @media (max-width: 10px) { .b { color: blue; } }');
  ok(fixture.length === 2 && decl(fixture[0], 'color') === 'red',
    'the CSS reader parses rules and declarations (positive control)',
    `parsed ${fixture.length} rules`);
}

// ---- the instrument itself ----
//
// These three readers all begin by stripping comments, and every assertion in
// this file is a search for a counter-example in what survives. So a stripper
// that deletes too much cannot fail loudly -- it produces a green run over a
// stylesheet that is mostly gone. That is not hypothetical: the naive regex
// these once used, /\/\*[^]*?\*\//g, deleted 68% of server.js in
// tests/api-404.js by treating a `/*` inside a string literal as a comment.
//
// admin.css carries 26 `content:` declarations for the stacked-card ::before
// labels. None contains `/*` today, so this is a latent hazard rather than a
// live bug -- but a single label like content: "n/*" would have silently
// hollowed out this suite.
{
  const NAIVE = (css) => css.replace(/\/\*[^]*?\*\//g, '');
  // The trigger needs BOTH halves: a comment marker inside a string, and a real
  // comment later in the file supplying the `*/` that closes the phantom
  // comment. Everything between them is deleted. My first fixture omitted the
  // second half, and the control assertion below caught it -- which is the
  // whole reason a demonstration of the bug is asserted rather than assumed.
  const poisoned = '.keep { color: red; }\n' +
    '.label::before { content: "/*"; }\n' +
    '.middle { color: teal; }\n' +
    '/* an ordinary comment */\n' +
    '.after { color: blue; }\n';

  ok(NAIVE(poisoned).indexOf('.middle') === -1,
    'the naive stripper really does delete CSS between a marker in a string and the next comment close',
    'if this passes trivially the comparison below proves nothing');

  const cleaned = stripCssComments(poisoned);
  ok(/\.middle\s*\{\s*color:\s*teal/.test(cleaned),
    'the shared stripper keeps rules that follow a comment marker inside a string',
    `got: ${JSON.stringify(cleaned)}`);
  ok(/content:\s*"\/\*"/.test(cleaned),
    'and leaves the string literal itself intact');
  ok(cleaned.indexOf('an ordinary comment') === -1,
    'while still removing the ordinary comment that follows it');

  // The other direction: it must still remove real comments, or the readers
  // would parse commented-out rules as live ones.
  const commented = '.a { color: red; } /* .b { color: blue; } */ .c { color: green; }';
  const strippedRules = rules(commented);
  ok(strippedRules.length === 2 && !strippedRules.some(r => r.selector === '.b'),
    'real comments are still removed, so commented-out rules are not parsed as live',
    `parsed selectors: ${strippedRules.map(r => r.selector).join(', ')}`);

  // A quote inside a comment must not open a phantom string.
  ok(/\.z\s*\{/.test(stripCssComments("/* it's fine */ .z { color: red; }")),
    'an apostrophe inside a comment does not swallow the rest of the sheet');

  // And the real stylesheet must survive: if stripping ate admin.css, every
  // assertion in this file would pass by finding nothing.
  const kept = stripCssComments(CSS).length / CSS.length;
  ok(kept > 0.5,
    `stripping admin.css retains most of it (${(kept * 100).toFixed(0)}%)`,
    'the stripper removed more than half the stylesheet -- assertions below would be vacuous');
}

const ALL = rules(CSS);
ok(ALL.length > 100, 'admin.css was parsed (positive control)', `only ${ALL.length} rules found`);

// The media query bodies are needed separately: a min-width set at desktop and
// reset on mobile are two rules with the same selector, and only the context
// tells them apart. admin.css has more than one 768px block, so the blocks are
// matched by brace depth and the one holding the logs-table rules is selected
// rather than the first one that matches the header.
function mediaBlocks(css, header) {
  const clean = stripCssComments(css);
  const out = [];
  let from = 0;
  for (;;) {
    const start = clean.indexOf(header, from);
    if (start === -1) break;
    const open = clean.indexOf('{', start);
    let depth = 0, i = open;
    for (; i < clean.length; i++) {
      if (clean[i] === '{') depth++;
      else if (clean[i] === '}' && --depth === 0) break;
    }
    out.push(clean.slice(open + 1, i));
    from = i + 1;
  }
  return out;
}

const MOBILE_BLOCK = mediaBlocks(CSS, '@media (max-width: 768px)')
  .find(b => /\.logs-table/.test(b)) || null;
ok(typeof MOBILE_BLOCK === 'string' && /logs-table/.test(MOBILE_BLOCK),
  'the mobile logs-table block was located',
  'the stacked-card rules moved -- the narrow-window assertions would be vacuous');

// "Desktop" is everything outside any @media block. Removing the blocks whole,
// rather than splitting on the first one, keeps the base rules that live after
// them further down the file.
function stripMedia(css) {
  const clean = stripCssComments(css);
  let out = '';
  for (let i = 0; i < clean.length;) {
    if (clean.startsWith('@media', i)) {
      const open = clean.indexOf('{', i);
      let depth = 0, j = open;
      for (; j < clean.length; j++) {
        if (clean[j] === '{') depth++;
        else if (clean[j] === '}' && --depth === 0) break;
      }
      i = j + 1;
    } else {
      out += clean[i++];
    }
  }
  return out;
}

const DESKTOP = rules(stripMedia(CSS));
const MOBILE = MOBILE_BLOCK ? rules(MOBILE_BLOCK) : [];

// Anti-vacuous: the split has to actually separate the two contexts, or the
// desktop/mobile assertions below are reading the same rules twice.
ok(DESKTOP.length > 100 && MOBILE.length > 5 && DESKTOP.length > MOBILE.length,
  'the stylesheet split into desktop and mobile rule sets (positive control)',
  `desktop=${DESKTOP.length} mobile=${MOBILE.length}`);
ok(!DESKTOP.some(r => /logs-table--compact/.test(r.selector) && decl(r, 'min-width') === '0'),
  'the desktop set does not contain the mobile reset (the split is real)',
  'the two contexts leaked into each other -- every assertion below is unreliable');

// ---------------------------------------------------------------------------
// A. The markup opts in
// ---------------------------------------------------------------------------
console.log('\n  the markup (public/admin/index.html)');

for (const id of ['command-table', 'command-log-table']) {
  const tag = new RegExp(`<table[^>]*id="${id}"[^>]*>`).exec(HTML)
    || new RegExp(`<table[^>]*class="[^"]*"[^>]*id="${id}"`).exec(HTML);
  ok(tag !== null, `#${id} was located in the admin markup`);
  if (tag) {
    ok(/logs-table--compact/.test(tag[0]),
      `#${id} opts into the compact modifier`,
      `class list: ${tag[0]}`);
    ok(/\blogs-table\b/.test(tag[0]),
      `#${id} keeps the shared logs-table class`,
      'the modifier is additive; dropping the base class loses the borders and header styling');
  }
}

// Trap 3's prerequisite: a table wider than its panel needs something to scroll
// inside, and that is the wrap element.
{
  const wrapped = [...HTML.matchAll(/<div class="logs-table-wrap">\s*<table[^>]*id="(command-table|command-log-table)"/g)];
  ok(wrapped.length === 2,
    'both command tables sit inside a .logs-table-wrap scroll container',
    `found ${wrapped.length} of 2 -- without the wrap, an over-wide table clips instead of scrolling`);
}

// Trap 1, from the other side: the panels that were fine must not have been
// opted in as a drive-by.
{
  const optedIn = [...HTML.matchAll(/<table[^>]*logs-table--compact[^>]*id="([^"]+)"/g)].map(m => m[1]);
  const unexpected = optedIn.filter(id => !['command-table', 'command-log-table'].includes(id));
  ok(unexpected.length === 0,
    'no other table was opted into the compact modifier',
    `also compact: ${unexpected.join(', ')} -- those panels fit before this change`);
}

// ---------------------------------------------------------------------------
// B. The fix is a modifier, not an edit to the shared rule -- trap 1
// ---------------------------------------------------------------------------
console.log('\n  scoping (public/css/admin.css)');

{
  const compact = find(DESKTOP, /logs-table--compact/);
  ok(compact.length > 0,
    'the compact modifier exists in the stylesheet (positive control)',
    'the assertions below would be vacuous');

  const base = find(DESKTOP, /^\.logs-table (th|td)$|^\.logs-table th,\s*\.logs-table td$/);
  const basePadding = base.map(r => decl(r, 'padding')).filter(Boolean);
  ok(basePadding.length > 0,
    'the shared .logs-table cell padding rule was located');

  // The tightened padding must live on the modifier, not on the shared rule.
  const compactPadding = compact.map(r => decl(r, 'padding')).filter(Boolean);
  ok(compactPadding.length > 0,
    'the modifier sets its own cell padding',
    'if the tightening is not here, it is somewhere shared');

  const toPx = (v) => {
    const m = /([\d.]+)\s*(rem|px)/.exec(v || '');
    if (!m) return null;
    return m[2] === 'rem' ? parseFloat(m[1]) * 16 : parseFloat(m[1]);
  };
  const baseH = Math.max(...basePadding.map(p => toPx(p.split(/\s+/)[0]) || 0));
  const compactH = Math.max(...compactPadding.map(p => toPx(p.split(/\s+/)[0]) || 0));
  ok(compactH > 0 && compactH < baseH,
    'the compact cells are tighter than the shared ones',
    `compact ${compactH}px vs shared ${baseH}px -- a modifier that does not tighten anything is decoration`);
}

// Trap 2: variables must come from admin.css or the shared tokens it loads,
// never from the main site's style.css.
{
  const compactRules = [...find(DESKTOP, /logs-table--compact/), ...find(MOBILE, /logs-table--compact/)];
  const vars = [...new Set(compactRules.flatMap(r =>
    [...r.body.matchAll(/var\((--[a-z0-9-]+)/gi)].map(m => m[1])))];
  // Only the properties the fix actually declares are checked -- a var used
  // elsewhere in admin.css is not this change's business.
  const tokenLink = /<link\b[^>]*href="\/ui\/styles\/tokens\.css(?:\?[^"]*)?"[^>]*>/;
  const definedHere = (name, html = HTML) => {
    const shared = tokenLink.test(html) ? TOKENS : '';
    return new RegExp(`^\\s*${name}\\s*:`, 'm').test(stripCssComments(CSS + '\n' + shared));
  };
  const missing = vars.filter(v => !definedHere(v));
  ok(missing.length === 0,
    'every custom property the fix uses is defined by admin.css or its loaded shared tokens',
    `not defined by admin styles: ${missing.join(', ')} -- that is a dependency on style.css`);

  ok(!definedHere('--totally-not-a-real-admin-var'),
    'the custom-property check rejects an unknown variable (positive control)');
  ok(definedHere('--site-min-font-size') &&
    !definedHere('--site-min-font-size', HTML.replace(tokenLink, '')),
  'the shared font-floor check rejects a missing tokens stylesheet');
}

// ---------------------------------------------------------------------------
// C. It actually fits -- the column widths add up
// ---------------------------------------------------------------------------
console.log('\n  the column budget');

{
  const compact = find(DESKTOP, /logs-table--compact/);
  const layout = compact.map(r => decl(r, 'table-layout')).filter(Boolean);
  ok(layout.includes('fixed'),
    'the compact tables use a fixed layout',
    'auto layout lets one long cell push the table past its container regardless of padding');

  const wraps = compact.some(r => /anywhere|break-word/.test(decl(r, 'overflow-wrap') || decl(r, 'word-break') || ''));
  ok(wraps,
    'long unbroken values wrap instead of widening a column',
    'a fixed layout without wrapping just clips or overflows instead');

  // Percentage widths that sum to something other than 100 mean the browser is
  // improvising, which is what "does not fit" looks like.
  for (const id of ['command-table', 'command-log-table']) {
    const cols = find(DESKTOP, new RegExp(`#${id} th:nth-child`));
    ok(cols.length > 0, `#${id} declares explicit column widths`,
      'without them a fixed layout divides the width evenly, which suits none of these columns');
    if (cols.length) {
      const total = cols.reduce((sum, r) => sum + (parseFloat(decl(r, 'width')) || 0), 0);
      ok(Math.abs(total - 100) < 0.01,
        `#${id} column widths sum to 100% (got ${total.toFixed(2)}%)`,
        'anything else leaves the browser to reconcile the difference');
    }
  }
}

// ---------------------------------------------------------------------------
// D. Narrow windows -- trap 3
// ---------------------------------------------------------------------------
console.log('\n  narrow windows');

{
  const compactDesktop = find(DESKTOP, /logs-table--compact/);
  const floors = compactDesktop.map(r => decl(r, 'min-width')).filter(Boolean);
  ok(floors.length > 0,
    'the compact tables declare a minimum width on desktop',
    'six columns squeezed into a narrow panel are unreadable; the wrap scrolls instead');

  // The rule that makes the fix safe on a phone.
  const compactMobile = find(MOBILE, /logs-table--compact/);
  const reset = compactMobile.map(r => decl(r, 'min-width')).filter(Boolean);
  ok(reset.includes('0'),
    'the minimum width is reset inside the mobile block',
    'trap 3: below 768px .logs-table-wrap is overflow:visible, so a 720px floor scrolls the whole page sideways');

  const mobileLayout = compactMobile.map(r => decl(r, 'table-layout')).filter(Boolean);
  ok(mobileLayout.includes('auto'),
    'the fixed layout is released on mobile, where the table is a stack of cards',
    'fixed column percentages are meaningless once the cells are display:grid');

  // The stacked cards hide the header row, so each cell needs its own label.
  // #logs-table and #audit-table already had these; the command tables did not.
  const labels = (id) => find(MOBILE, new RegExp(`#${id} td:nth-child\\(\\d+\\)::before`)).length;
  ok(labels('command-table') === 6,
    'all six #command-table columns get a mobile label',
    `found ${labels('command-table')} -- unlabelled cells are six anonymous lines of text`);
  ok(labels('command-log-table') === 3,
    'all three #command-log-table columns get a mobile label',
    `found ${labels('command-log-table')}`);

  // Same treatment as the tables that already had it, not a new invention.
  ok(labels('logs-table') > 0 && labels('audit-table') > 0,
    'the existing labelled tables still have their labels (no collateral damage)');
}

// ---------------------------------------------------------------------------
// E. Cache busting
// ---------------------------------------------------------------------------
console.log('\n  cache busting (public/admin/index.html)');
{
  const adminCss = /\/css\/admin\.css\?v=(\d+)/.exec(HTML);
  ok(adminCss && Number(adminCss[1]) >= 15,
    'admin.css is referenced at v=15 or later',
    `a cached stylesheet renders the new markup with the old rules (found v=${adminCss && adminCss[1]})`);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
