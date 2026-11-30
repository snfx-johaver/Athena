// Regression probe for the homepage Google Fonts request.
//
// The bug this defends against: public/index.html carried a single
// render-blocking <link> to fonts.googleapis.com asking for 29 families.
// Measured with a Chrome UA that response was 69,417 bytes across 166
// @font-face rules. Only four of those families are reachable from any CSS the
// public page loads. Trimming the list to those four took the response to
// 21,064 bytes across 57 rules, a saving of 48,353 bytes (69.7%).
//
// Nothing could catch that, because the two halves are maintained
// independently and neither one mentions the other. A designer removing a
// font-family rule from the CSS has no reason to open index.html, and whoever
// edits the <link> cannot see which families the stylesheets use. The families
// only meet in the browser, where an unused one costs bytes silently rather
// than erroring.
//
// So this file DERIVES both sides and compares them. It deliberately does NOT
// hardcode the family names -- a test spelling out the answer would stay green
// forever while the CSS moved underneath it, which is the same class of dead
// assertion as the enumerated list it replaces.
//
// There are TWO independent arms, because there are two opposite defects:
//
//   SUBSET      -- a family is requested that no CSS references. Wasted bytes
//                  on the critical path. Loud in a waterfall, invisible in a
//                  diff.
//   STARVATION  -- a font stack is left with no requested family at all. This
//                  is the worse one: the page looks correct to whoever made
//                  the change, because their machine has the host font. It
//                  breaks only on the platforms that do not.
//
// The starvation arm exists because that defect was very nearly shipped here.
// The first cut of this change went to three families on the reasoning that
// "Fira Code sits after JetBrains Mono, so it can only paint if JetBrains Mono
// fails". That is true of one stack and false of the other: style.css also
// carries `'SF Mono', 'Fira Code', Consolas, monospace`, which has no
// JetBrains Mono in it anywhere. SF Mono is macOS-only and Consolas is
// Windows-only, so Fira Code is the only candidate there that Linux and
// Android can paint. The subset arm stayed green the whole time -- Fira Code
// IS referenced, so removing it from the request violated nothing the subset
// arm measures. One correct-sounding sentence about ordering, generalised from
// one stack to two, is the entire distance between this and a silent
// regression for most visitors.
//
// Three decoding traps are load-bearing here and all are asserted below rather
// than assumed:
//
//   1. Google plus-encodes spaces, so the href says `Space+Grotesk`. A scan
//      that compares the raw token against CSS scores every multi-word family
//      as unreferenced.
//
//   2. `Space Grotesk` appears in NO plain font-family declaration anywhere in
//      the public CSS -- tokens.css has zero `font-family:` declarations at
//      all, only `--font:` and `--font-body:`. A scanner that greps for
//      `font-family:` therefore finds no trace of it and reports it unused,
//      which reads as a clean result and would license deleting it.
//
//   3. `--font-mono` is referenced by frost-command-center.css and defined by
//      no stylesheet the site serves, so `var(--font-mono, monospace)` must
//      resolve to its fallback the way a browser does. Ignoring the
//      declaration or throwing on it would both be wrong.
//
// Run: node tests/homepage-font-payload.js

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${expected}\n      actual   ${actual}`); }
}

const ROOT = path.join(__dirname, '..');
const INDEX_PATH = path.join(ROOT, 'public', 'index.html');

console.log('\nhomepage font payload\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Pure parsers. No I/O, so the controls below can drive them with synthetic
// input -- including the mutated href that must be rejected.
// ---------------------------------------------------------------------------

// Pull the fonts.googleapis.com/css2 stylesheet href out of an HTML document.
// Returns null when there is none, which is a legitimate state (the page could
// stop using Google Fonts entirely) and is handled at the call site rather
// than by throwing.
function findGoogleFontsHref(html) {
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    if (!/rel\s*=\s*["']stylesheet["']/i.test(tag)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!href) continue;
    if (!/^https:\/\/fonts\.googleapis\.com\/css2\b/i.test(href[1])) continue;
    // HTML-unescape: the query separator is legally written &amp; in HTML.
    return href[1].replace(/&amp;/g, '&');
  }
  return null;
}

// Extract family names from a css2 href.
//
// `family=Space+Grotesk:wght@400;500;700` yields `Space Grotesk`: the axis
// spec after the colon is a weight request, not part of the name. Plus signs
// are spaces per the URL query encoding, and percent escapes are decoded too
// so a `%20`-encoded href cannot slip an unreferenced family past the check.
function familiesFromHref(href) {
  const query = href.slice(href.indexOf('?') + 1);
  const out = [];
  for (const param of query.split('&')) {
    const eqAt = param.indexOf('=');
    if (eqAt === -1) continue;
    if (param.slice(0, eqAt) !== 'family') continue;
    let value = param.slice(eqAt + 1);
    const colon = value.indexOf(':');
    if (colon !== -1) value = value.slice(0, colon);
    value = value.replace(/\+/g, ' ');
    try { value = decodeURIComponent(value); } catch { /* keep the raw token */ }
    value = value.trim();
    if (value) out.push(value);
  }
  return out;
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

// Keep scoped alternatives: a theme override does not replace the default
// token everywhere. This measures reachability, not one element's cascade.
function collectCustomProperties(cssTexts) {
  const map = new Map();
  for (const css of cssTexts) {
    for (const m of stripComments(css).matchAll(/(?:^|[;{])\s*(--[\w-]+)\s*:\s*([^;}]+)/g)) {
      if (!map.has(m[1])) map.set(m[1], new Set());
      map.get(m[1]).add(m[2].trim());
    }
  }
  return map;
}

// Substitute var() references until nothing expands. An undefined property
// collapses to its fallback -- `var(--font-mono, monospace)` becomes
// `monospace` -- which is what the browser does and is why an undefined
// property is invisible here rather than an error. The depth cap stops a
// self-referential definition from spinning.
function resolveVars(value, props, depth = 0) {
  if (depth > 10 || !value.includes('var(')) return [value];

  let out = [''];
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf('var(', i);
    if (at === -1) { out = out.map(prefix => prefix + value.slice(i)); break; }
    out = out.map(prefix => prefix + value.slice(i, at));

    // Walk to the matching close paren so a fallback containing its own var()
    // is captured whole rather than cut at the first ')'.
    let cursor = at + 4, open = 1;
    while (cursor < value.length && open > 0) {
      if (value[cursor] === '(') open++;
      else if (value[cursor] === ')') open--;
      if (open > 0) cursor++;
    }
    const inner = value.slice(at + 4, cursor);
    const comma = inner.indexOf(',');
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma === -1 ? '' : inner.slice(comma + 1).trim();

    const alternatives = props.has(name) ? [...props.get(name)] : [fallback];
    out = out.flatMap(prefix => alternatives.map(alternative => prefix + alternative));
    i = cursor + 1;
  }
  return [...new Set(out.flatMap(expanded => resolveVars(expanded, props, depth + 1)))];
}

// Every font family name the given CSS can reach. Quoted names only: an
// unquoted token in a font stack is either a generic (sans-serif) or a system
// keyword (-apple-system), neither of which is ever fetched from Google.
//
// `resolve` is a parameter rather than a constant so the control below can run
// the identical scanner with resolution disabled and show the difference.
function referencedFamilies(cssTexts, { resolve = true } = {}) {
  const names = new Set();
  for (const stack of fontStacks(cssTexts, { resolve })) {
    for (const name of stack.families) names.add(name);
  }
  return names;
}

// Each font-family declaration as an ORDERED stack of quoted candidates.
//
// Order is the whole point of this function and is why it exists separately
// from the flat set above. A family's position decides whether it can ever
// paint, and flattening to a set destroys exactly the information needed to
// answer that -- which is how "Fira Code sits after JetBrains Mono, so it is
// unreachable" got stated about a stack that contains no JetBrains Mono.
function fontStacks(cssTexts, { resolve = true } = {}) {
  const props = collectCustomProperties(cssTexts);
  const stacks = [];

  for (const css of cssTexts) {
    for (const m of stripComments(css).matchAll(/(?:^|[;{}])\s*font-family\s*:\s*([^;}]+)/gi)) {
      for (const value of resolve ? resolveVars(m[1], props) : [m[1]]) {
        const families = [...value.matchAll(/["']([^"']+)["']/g)]
          .map((q) => q[1].trim())
          .filter(Boolean);
        stacks.push({ value: value.trim(), families });
      }
    }
  }
  return stacks;
}

// The assertion itself, as a function so both the real href and the mutated
// one go through the same code path. Returns the families that are requested
// but unreachable -- empty means the page pays for nothing it cannot paint.
function unusedFamilies(href, referenced) {
  const lower = new Set([...referenced].map((n) => n.toLowerCase()));
  return familiesFromHref(href).filter((f) => !lower.has(f.toLowerCase()));
}

// The second, independent arm: which stacks would be left with no downloadable
// font at all.
//
// The subset rule above answers "are we paying for bytes nothing references".
// It cannot answer "did we just delete the only font this stack could paint",
// because a family can be referenced by CSS and still be dropped from the
// request -- which is a different, and worse, defect: it is silent, and it
// only shows up on the platforms where the remaining candidates do not exist.
//
// Except for explicit system-only stacks with a generic fallback, a stack
// that quotes a family is asking for a webfont. If NONE of
// its quoted candidates are requested from Google, every one of them depends
// on the visitor happening to have it installed, and the stack degrades to
// whatever generic terminates it.
//
// This is not hypothetical. `'SF Mono', 'Fira Code', Consolas, monospace`
// contains no JetBrains Mono, so trimming the request to Inter + Space Grotesk
// + JetBrains Mono left it with two host-only fonts: SF Mono is macOS-only and
// Consolas is Windows-only, so Linux and Android would have fallen through to
// generic monospace. The subset rule stayed green throughout -- Fira Code IS
// referenced, so dropping it broke nothing the subset rule measures. This
// function is the arm that goes red on it.
function starvedStacks(href, stacks) {
  const requested = new Set(familiesFromHref(href).map((f) => f.toLowerCase()));
  const systemFamilies = new Set([
    'comic sans ms', 'trebuchet ms', 'courier new', 'arial black', 'times new roman',
  ]);
  return stacks
    .filter((s) => s.families.length > 0)
    .filter((s) => !(s.families.every(f => systemFamilies.has(f.toLowerCase()))
      && /,\s*(?:sans-serif|serif|monospace)\s*$/i.test(s.value)))
    .filter((s) => !s.families.some((f) => requested.has(f.toLowerCase())))
    .map((s) => s.value);
}

// Rebuild an href without one family. Done by reconstructing the query rather
// than by regex surgery on the string: the FIRST family sits after `?` and
// every later one after `&`, so a pattern anchored on `&family=` silently
// fails to remove Inter and reports a survivor as a pass. The applied-check at
// the call site caught exactly that.
function removeFamily(href, name) {
  const cut = href.indexOf('?');
  const params = href.slice(cut + 1).split('&').filter((param) => {
    if (!param.startsWith('family=')) return true;
    let value = param.slice('family='.length);
    const colon = value.indexOf(':');
    if (colon !== -1) value = value.slice(0, colon);
    return value.replace(/\+/g, ' ').toLowerCase() !== name.toLowerCase();
  });
  return href.slice(0, cut + 1) + params.join('&');
}

const scopedFixture = [
  ':root { --font: "Default Webfont", sans-serif; --heading: var(--font); }',
  'html[data-instance-theme="retro"] { --font: "Comic Sans MS", sans-serif; }',
  '.heading { font-family: var(--heading); }',
];
const fixtureHref = 'https://fonts.googleapis.com/css2?family=Default+Webfont&display=swap';
const scopedStacks = fontStacks(scopedFixture);
eq([...referencedFamilies(scopedFixture)].sort().join(', '), 'Comic Sans MS, Default Webfont',
  'scoped overrides preserve default and theme families through nested variables');
eq(starvedStacks(fixtureHref, scopedStacks).length, 0,
  'system-only theme stacks with explicit generic fallbacks do not require downloads');
eq(starvedStacks(removeFamily(fixtureHref, 'Default Webfont'), scopedStacks).length > 0, true,
  'MUST-FAIL: a system-font theme must not hide a missing default webfont');
eq(starvedStacks(fixtureHref, fontStacks([
  ...scopedFixture, 'html[data-instance-theme="other"] { --font: "Missing Webfont", serif; }',
])).length > 0, true,
  'MUST-FAIL: a missing webfont in a scoped alternative is still rejected');
eq(starvedStacks(fixtureHref, fontStacks([
  '.code { font-family: "Missing Webfont", "Courier New", monospace; }',
])).length > 0, true,
  'MUST-FAIL: a local fallback must not disguise a missing webfont in the same stack');
eq(starvedStacks(fixtureHref, fontStacks([
  '.code { font-family: "Courier New"; }',
])).length > 0, true,
  'MUST-FAIL: a local-only stack still needs a generic fallback');

// ---------------------------------------------------------------------------
// Anti-vacuous guards. Everything below is conditional on these.
//
// The stylesheet list is derived from index.html rather than written out here,
// so a newly added stylesheet is scanned automatically. A hardcoded list would
// let someone introduce a font in a new file and have this check keep passing
// against CSS the page no longer only consists of.
// ---------------------------------------------------------------------------
eq(fs.existsSync(INDEX_PATH), true, 'public/index.html is tracked and readable');

if (fs.existsSync(INDEX_PATH)) {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');

  const localStylesheets = (html.match(/<link\b[^>]*>/gi) || [])
    .filter((tag) => /rel\s*=\s*["']stylesheet["']/i.test(tag))
    .map((tag) => (/href\s*=\s*["']([^"']+)["']/i.exec(tag) || [])[1])
    .filter(Boolean)
    .filter((href) => href.startsWith('/'))
    .map((href) => href.split('?')[0])
    .map((href) => path.join(ROOT, 'public', href.replace(/^\//, '').split('/').join(path.sep)));

  eq(localStylesheets.length >= 4, true,
    'the page\'s own stylesheets are discovered from its <link> tags');
  eq(localStylesheets.every((p) => fs.existsSync(p)), true,
    'every discovered stylesheet exists on disk (a renamed file must not '
    + 'silently shrink the reference set)');

  const cssTexts = localStylesheets.filter((p) => fs.existsSync(p))
    .map((p) => fs.readFileSync(p, 'utf8'));

  const href = findGoogleFontsHref(html);
  eq(typeof href === 'string', true, 'the Google Fonts href is found in index.html');

  const referenced = referencedFamilies(cssTexts);
  const stacks = fontStacks(cssTexts);

  // -------------------------------------------------------------------------
  // Scanner controls. The subset check below is worthless if the reference set
  // is empty or the href parser returns nothing -- both would make it pass
  // against anything.
  // -------------------------------------------------------------------------
  eq(referenced.size > 0, true,
    'the CSS scan found at least one font family (an empty reference set '
    + 'would make the subset check pass vacuously)');
  eq(referenced.size >= 3, true,
    'the CSS scan found several families, not just one lucky match');
  eq(stacks.filter((s) => s.families.length > 0).length > 0, true,
    'the stack scan found ordered font stacks (an empty stack list would make '
    + 'the starvation check pass vacuously)');

  // The token indirection, pinned by name.
  //
  // tokens.css contains ZERO `font-family:` declarations -- it defines --font
  // and --font-body. So a scanner that greps only for `font-family:` finds no
  // trace of Space Grotesk anywhere in the tree and concludes it is unused,
  // which reads as a clean result and is completely wrong. The families are
  // read back out of the --font* definitions rather than typed in here, so
  // this stays honest if the tokens are renamed or restyled.
  const tokenProps = collectCustomProperties(cssTexts);
  const tokenFamilies = [...tokenProps.entries()]
    .filter(([name]) => /font/i.test(name))
    .flatMap(([, values]) => [...values])
    .flatMap(value => [...value.matchAll(/["']([^"']+)["']/g)].map((q) => q[1].trim()));
  eq(tokenFamilies.length > 0, true,
    'the typography tokens define at least one quoted family (if this goes to '
    + 'zero the control below stops proving anything)');
  eq(tokenFamilies.every((f) => referenced.has(f)), true,
    'every family named in a --font* token is in the derived reference set, so '
    + 'removing the token resolution would take these families with it');

  if (typeof href === 'string') {
    const requested = familiesFromHref(href);
    eq(requested.length > 0, true,
      'the href parser extracted at least one family (a parser returning '
      + 'nothing would make every subset check trivially true)');

    // Plus-decoding control. Not decoding is the specific mistake this file
    // was written after, so it is pinned: at least one requested family must
    // contain a space, and its raw plus-encoded form must NOT appear in the
    // CSS. If both hold, a scanner that skipped the decode would go red here.
    const multiWord = requested.filter((f) => f.includes(' '));
    eq(multiWord.length > 0, true,
      'at least one requested family is multi-word, so the plus-decode is '
      + 'exercised rather than merely present');
    const plusDecodeControl = multiWord.every((f) => {
      const lower = new Set([...referenced].map((n) => n.toLowerCase()));
      return lower.has(f.toLowerCase()) && !lower.has(f.replace(/ /g, '+').toLowerCase());
    });
    eq(plusDecodeControl, true,
      'multi-word families match the CSS only once plus-decoded, proving the '
      + 'decode is load-bearing and not decoration');

    // var() resolution control. Space Grotesk is quoted nowhere except the
    // --font definition in tokens.css, so scanning without resolution must
    // lose at least one family that the real scan finds. This is measured, not
    // asserted by name, so it keeps working if the token set is reshuffled.
    const unresolved = referencedFamilies(cssTexts, { resolve: false });
    eq(unresolved.size < referenced.size, true,
      'resolving var(--font)/var(--font-body) reaches families that a scan '
      + 'treating var() as opaque would miss');
    eq(unusedFamilies(href, unresolved).length > 0, true,
      'without var resolution the subset check would FAIL on a correct file '
      + '-- confirming the resolution is required for a true verdict, not an '
      + 'optimisation');

    // -----------------------------------------------------------------------
    // MUST-FAIL control, and its pair.
    //
    // A green assertion only means something if it can go red. Pacifico is
    // injected into the parsed href in memory -- no file is written -- and the
    // check must reject it. The paired control runs the untouched href through
    // the same function and requires a pass, so this cannot be a checker that
    // simply rejects everything.
    // -----------------------------------------------------------------------
    const mutatedHref = href.replace('&display=swap', '&family=Pacifico&display=swap');
    eq(mutatedHref !== href, true,
      'the mutation actually applied (an unapplied mutation would report a '
      + 'survivor as a pass)');
    eq(familiesFromHref(mutatedHref).length, requested.length + 1,
      'the mutated href parses as exactly one extra family');
    eq(unusedFamilies(mutatedHref, referenced).includes('Pacifico'), true,
      'MUST-FAIL: an injected unreferenced family is rejected');
    eq(unusedFamilies(href, referenced).length, 0,
      'CONTROL: the real, unmutated href passes -- so the check above is not '
      + 'simply rejecting everything');

    // -----------------------------------------------------------------------
    // The real assertions.
    // -----------------------------------------------------------------------
    const unused = unusedFamilies(href, referenced);
    eq(unused.join(', '), '',
      'every family requested from Google Fonts is referenced by CSS the page '
      + 'loads (an unreferenced family is bytes on the critical path that can '
      + 'never paint a glyph)');

    const starved = starvedStacks(href, stacks);
    eq(starved.join(' | '), '',
      'every non-system font stack still has a family the page downloads '
      + '(intentional system-only stacks retain their generic fallback)');

    // MUST-FAIL control for the starvation arm, paired with the pass above.
    // Dropping Fira Code is the exact mistake this arm exists to catch, so the
    // family to remove is DERIVED: take the stack with no other requested
    // family and pull its candidate out of the href. If a future edit makes
    // every stack multiply-covered this control reports that rather than
    // silently testing nothing.
    const requestedNow = new Set(familiesFromHref(href).map((f) => f.toLowerCase()));
    const singlyCovered = [...new Set(stacks
      .filter((s) => s.families.filter((f) => requestedNow.has(f.toLowerCase())).length === 1)
      .map((s) => s.families.find((f) => requestedNow.has(f.toLowerCase()))))];
    eq(singlyCovered.length > 0, true,
      'at least one stack depends on exactly one requested family, so the '
      + 'starvation control below has something real to remove');

    if (singlyCovered.length > 0) {
      // Every singly-covered family is mutated, not just the first. Testing
      // one would leave the choice to iteration order, and Fira Code -- the
      // family this whole arm exists for -- is not the first one found.
      const results = singlyCovered.map((victim) => {
        const starvedHref = removeFamily(href, victim);
        return {
          victim,
          applied: familiesFromHref(starvedHref).length === requested.length - 1,
          caught: starvedStacks(starvedHref, stacks).length > 0,
        };
      });
      eq(results.every((r) => r.applied), true,
        'every starvation mutation actually applied (an unapplied mutation '
        + 'would report a survivor as a pass)');
      eq(results.filter((r) => !r.caught).map((r) => r.victim).join(', '), '',
        'MUST-FAIL: removing any singly-covering family strands its stack, and '
        + `the check catches every one (mutated: ${singlyCovered.join(', ')})`);
    }

    // The <link> is render-blocking whatever display= says, so the comment
    // above it must not claim otherwise. This is the false claim that sat
    // there while 26 unused families blocked first paint.
    const commentBlock = html.slice(0, html.indexOf(href));
    const lastComment = commentBlock.lastIndexOf('<!--');
    const precedingComment = lastComment === -1 ? '' : commentBlock.slice(lastComment);
    eq(/non-blocking/i.test(precedingComment), false,
      'the comment above the font link does not call the load non-blocking '
      + '(a rel=stylesheet link blocks render regardless of &display=swap)');
  }

  // -------------------------------------------------------------------------
  // Boundary: the admin editor keeps its own, deliberately larger font list
  // for the Quill family picker. Those families are offered as choices, not
  // referenced by CSS, so they are correctly out of scope for the subset rule
  // -- and the public page must not be "fixed" by pointing it at that list.
  // -------------------------------------------------------------------------
  const ADMIN_JS = path.join(ROOT, 'public', 'js', 'admin.js');
  if (fs.existsSync(ADMIN_JS)) {
    const adminJs = fs.readFileSync(ADMIN_JS, 'utf8');
    const adminHref = /https:\/\/fonts\.googleapis\.com\/css2[^'"]+/.exec(adminJs);
    eq(Boolean(adminHref), true,
      'the admin editor still loads its own font list (this rule must not be '
      + 'satisfied by deleting it)');
    if (adminHref && typeof href === 'string') {
      eq(familiesFromHref(adminHref[0]).length > familiesFromHref(href).length, true,
        'the admin picker list is larger than the public one, confirming the '
        + 'two are separate and the public page was not merged into it');
    }
  }
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
