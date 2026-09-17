// Regression probe: no stylesheet may shadow a themed token back to one value.
//
// THE BUG THIS IS BORN FROM (#233). public/ui/styles/tokens.css declares the
// palette twice -- once on `:root` for dark, once on `[data-theme="light"],
// [data-admin-theme="light"]` for light. public/css/style.css then re-declared
// four of those same tokens on a bare `:root`:
//
//     :root { --bg: #050508; --bg2: #0a0a12; --card-bg: ...; --glow: ...; }
//
// `:root` and `[data-theme="light"]` are BOTH specificity (0,1,0). That is a
// tie, ties are broken by source order, and index.html loads style.css after
// tokens.css -- so the dark value won even with the light theme active. The
// half that made it lethal is what was NOT re-declared: --text was left alone,
// so it flipped to #1a1a2e as intended. Light mode rendered rgb(26,26,46) text
// on rgb(5,5,8), a contrast ratio of 1.09:1. Site-wide, and invisible to anyone
// who browses in dark mode.
//
// WHY THIS TEST ASSERTS A STRUCTURE AND NOT A COLOUR. "light --bg is #f0f0f5"
// would have caught this one instance and nothing else: the next re-declaration
// of --text, or --border, or a token added next year, walks straight past it.
// The durable property is the one the cascade actually turns on --
//
//     a stylesheet that loads after tokens.css must not declare a themed token
//     from a selector that still applies while the light theme is active, at a
//     specificity that ties or beats tokens.css's light block
//
// -- because that is the precondition for the defect, not a symptom of it.
//
// THE FIX THIS PROTECTS, AND THE ONE IT REFUSES. The repaired style.css narrows
// its selector to `:root:not([data-theme="light"])`, which simply does not match
// in light mode. The tempting alternative -- bumping tokens.css's light block to
// a higher specificity -- is NOT accepted by this guard, and deliberately so: it
// moves the tie up one notch and leaves the next `:root` override free to re-win
// it. A selector that does not match cannot be out-bid at any specificity.
//
// HOW THIS COULD BE BORN VACUOUS, which is the failure mode worth naming in a
// guard whose real-tree assertion is "found nothing". If the parser returned no
// declarations, or the themed-token set came back empty, or the load order never
// resolved, the headline assertion would pass by noticing nothing at all. So the
// engine is exercised against synthetic fixtures FIRST -- including a byte-exact
// reconstruction of the pre-fix style.css block, which MUST be convicted -- and
// the real-tree pass is only meaningful because those controls fail on demand.
//
// Run: node tests/theme-token-shadowing.js
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const TOKENS_REL = 'ui/styles/tokens.css';

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\ntheme token shadowing\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// The engine. Pure functions over CSS text -- no filesystem, so the fixtures
// below exercise exactly the code the real tree runs through.
// ---------------------------------------------------------------------------

// Brace walker rather than a regex, so at-rule context survives. Returns
// { atStack, selector, decls: {prop: value}, line } for every declaration block.
function parseRules(css) {
  const src = css.replace(/\/\*[^]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
  const out = [];
  const stack = [];
  let buf = '', line = 1, startLine = 1;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\n') line++;
    if (ch === '{') {
      const prelude = buf.trim().replace(/\s+/g, ' ');
      stack.push({ prelude, startLine });
      buf = ''; startLine = line;
      continue;
    }
    if (ch === '}') {
      const frame = stack.pop();
      if (frame && frame.prelude && !frame.prelude.startsWith('@')) {
        const decls = {};
        for (const d of buf.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) decls[d[1]] = d[2].trim();
        if (Object.keys(decls).length) {
          out.push({
            atStack: stack.map(f => f.prelude).filter(p => p.startsWith('@')),
            selector: frame.prelude,
            decls,
            line: frame.startLine,
          });
        }
      }
      buf = ''; startLine = line;
      continue;
    }
    buf += ch;
  }
  return out;
}

const LIGHT_ATTR = /\[data-(?:admin-)?theme\s*=\s*["']?light["']?\]/;

// Specificity of one compound selector, per CSS Selectors 4. :not()/:is() take
// the specificity of their most specific argument and add nothing themselves.
function specificity(sel) {
  let s = sel;
  let acc = [0, 0, 0];
  const add = v => { acc = [acc[0] + v[0], acc[1] + v[1], acc[2] + v[2]]; };
  // Pull functional pseudo-classes out first and score their arguments.
  const fn = /:(?:not|is|has|where)\(([^()]*)\)/g;
  let m;
  while ((m = fn.exec(s)) !== null) {
    const inner = m[0].startsWith(':where')
      ? [0, 0, 0]
      : m[1].split(',').map(a => specificity(a.trim()))
          .reduce((best, cur) => (cmpSpec(cur, best) > 0 ? cur : best), [0, 0, 0]);
    add(inner);
  }
  s = s.replace(fn, ' ');
  add([(s.match(/#[\w-]+/g) || []).length, 0, 0]);
  s = s.replace(/#[\w-]+/g, ' ');
  const b = (s.match(/\.[\w-]+/g) || []).length
    + (s.match(/\[[^\]]*\]/g) || []).length
    + (s.match(/:{1}(?!:)[\w-]+/g) || []).length;
  add([0, b, 0]);
  s = s.replace(/\.[\w-]+|\[[^\]]*\]|::?[\w-]+/g, ' ');
  add([0, 0, (s.match(/\b[a-zA-Z][\w-]*\b/g) || []).length]);
  return acc;
}

function cmpSpec(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

// Can this rule still paint while the light theme is active, WITHOUT the light
// theme being what selected it?
//   'requires-light' -- only ever applies in light. Safe: it IS the light value.
//   'excludes-light' -- cannot apply in light. Safe: no contest.
//   'agnostic'       -- applies in both. This is the shape that shadows.
function classify(selector, atStack = []) {
  const media = atStack.join(' ');
  if (/prefers-color-scheme\s*:\s*light/.test(media)) return 'requires-light';
  if (/prefers-color-scheme\s*:\s*dark/.test(media)) return 'excludes-light';
  const negated = [...selector.matchAll(/:not\(([^()]*)\)/g)].map(x => x[1]).join(' ');
  if (LIGHT_ATTR.test(negated)) return 'excludes-light';
  const outside = selector.replace(/:not\([^()]*\)/g, ' ');
  if (LIGHT_ATTR.test(outside)) return 'requires-light';
  return 'agnostic';
}

// The tokens tokens.css gives more than one value to, keyed by theme block.
// A token with one value everywhere is NOT themed and is nobody's business here.
function themedTokens(tokensCss) {
  const byProp = new Map();
  for (const r of parseRules(tokensCss)) {
    for (const [prop, value] of Object.entries(r.decls)) {
      if (!byProp.has(prop)) byProp.set(prop, new Map());
      byProp.get(prop).set(r.selector, value);
    }
  }
  const themed = new Map();
  for (const [prop, blocks] of byProp) {
    if (blocks.size > 1 && new Set(blocks.values()).size > 1) themed.set(prop, blocks);
  }
  return themed;
}

// Specificity of the light block(s) in tokens.css -- the bar an override has to
// stay under. Read, not hardcoded, so raising it in tokens.css cannot quietly
// disarm this guard: the bar moves with it and the agnostic override is still
// convicted for being agnostic.
function lightBlockSpecificity(tokensCss) {
  let best = null;
  for (const r of parseRules(tokensCss)) {
    for (const part of r.selector.split(',')) {
      if (!LIGHT_ATTR.test(part)) continue;
      const s = specificity(part.trim());
      if (!best || cmpSpec(s, best) > 0) best = s;
    }
  }
  return best;
}

/**
 * The property.
 * @param tokensCss  text of tokens.css
 * @param sheets     [{ rel, css, afterTokens }] -- every stylesheet to judge
 * @returns { violations, examined } -- examined is the vacuity counter
 */
function shadowings({ tokensCss, sheets }) {
  const themed = themedTokens(tokensCss);
  const bar = lightBlockSpecificity(tokensCss);
  const violations = [];
  let examined = 0;
  for (const sheet of sheets) {
    if (!sheet.afterTokens) continue;
    for (const rule of parseRules(sheet.css)) {
      for (const part of rule.selector.split(',')) {
        const sel = part.trim();
        if (!sel) continue;
        const kind = classify(sel, rule.atStack);
        const spec = specificity(sel);
        for (const prop of Object.keys(rule.decls)) {
          if (!themed.has(prop)) continue;
          examined++;
          if (kind !== 'agnostic') continue;
          if (bar && cmpSpec(spec, bar) < 0) continue;
          violations.push({
            rel: sheet.rel, line: rule.line, selector: sel, prop,
            value: rule.decls[prop], spec: spec.join(','),
          });
        }
      }
    }
  }
  return { violations, examined };
}

// ---------------------------------------------------------------------------
// A. The engine, against fixtures. Every claim below has a control that must
//    come out the other way, so a rule of "flag everything" or "flag nothing"
//    cannot survive this section.
// ---------------------------------------------------------------------------
console.log('\n  engine: the parts');

const FIXTURE_TOKENS = `
:root { --accent: #6c63ff; --bg: #0a0a12; --bg2: #12121c; --text: #e8e6e3; --radius: 12px; }
[data-theme="light"], [data-admin-theme="light"] { --bg: #f0f0f5; --bg2: #e4e4ec; --text: #1a1a2e; }
`;

const themed = themedTokens(FIXTURE_TOKENS);
ok(themed.has('--bg') && themed.has('--text'),
  'themed set contains the tokens that really do differ per theme',
  `got ${[...themed.keys()].join(', ')}`);
// CONTROL. --accent has one value and --radius never appears in the light block.
// If they were included, every bare :root in the repo would be a false positive
// and the guard would be unusable noise rather than a property.
ok(!themed.has('--accent') && !themed.has('--radius'),
  'CONTROL: tokens with a single value are NOT treated as themed',
  `--accent/--radius leaked in: ${[...themed.keys()].join(', ')}`);

ok(cmpSpec(specificity(':root'), [0, 1, 0]) === 0,
  'specificity(:root) is (0,1,0) -- the tie that caused #233');
ok(cmpSpec(specificity('[data-theme="light"]'), [0, 1, 0]) === 0,
  'specificity([data-theme="light"]) is (0,1,0) -- the other half of the tie');
// CONTROL. :not() contributes its ARGUMENT's specificity, so the repaired
// selector outranks the tie as well as dodging it. A scorer that ignored :not()
// would report (0,1,0) here and the two claims above would prove nothing.
ok(cmpSpec(specificity(':root:not([data-theme="light"])'), [0, 2, 0]) === 0,
  'CONTROL: :not() adds its argument\'s specificity -- (0,2,0), not (0,1,0)',
  `got (${specificity(':root:not([data-theme="light"])').join(',')})`);
ok(cmpSpec(specificity('html'), [0, 0, 1]) === 0,
  'CONTROL: a bare element selector scores below the tie -- (0,0,1)');

ok(classify(':root') === 'agnostic', 'classify: :root is agnostic');
ok(classify(':root:not([data-theme="light"])') === 'excludes-light',
  'classify: :root:not([data-theme="light"]) excludes light');
// CONTROL. The light block itself must NOT be convicted. It re-declares themed
// tokens at a tying specificity from a later file every single time -- that is
// what a light override IS. A guard that flagged it would be unsatisfiable.
ok(classify('[data-theme="light"]') === 'requires-light',
  'CONTROL: [data-theme="light"] requires light -- it is the light value, not a shadow');
ok(classify('[data-admin-theme="light"] .card') === 'requires-light',
  'CONTROL: the admin light attribute counts too');
ok(classify(':root', ['@media (prefers-color-scheme: light)']) === 'requires-light',
  'CONTROL: a light media query scopes an otherwise-agnostic selector');

// ---------------------------------------------------------------------------
// B. The engine, against whole stylesheets. The headline mutant is first.
// ---------------------------------------------------------------------------
console.log('\n  engine: the verdict');

const run = css => shadowings({
  tokensCss: FIXTURE_TOKENS,
  sheets: [{ rel: 'fixture.css', css, afterTokens: true }],
});

// THE MUTANT THAT MATTERS. This is the pre-fix style.css block, reconstructed.
// If this is ever reported clean, the guard has stopped seeing #233 itself and
// everything else in this file is decoration.
const PRE_FIX = ':root { --bg: #050508; --bg2: #0a0a12; --glow: 0 0 40px rgba(108,99,255,0.3); }';
const preFix = run(PRE_FIX);
ok(preFix.violations.some(v => v.prop === '--bg'),
  'MUST FAIL: the pre-fix `:root { --bg: #050508 }` is convicted',
  'the guard can no longer see the defect it was written for');
// Every themed token in that block, not just the first one found. --glow is
// absent from this list on purpose: the fixture does not theme it, and a token
// tokens.css gives one value to is not this guard's business.
ok(preFix.violations.map(v => v.prop).sort().join(' ') === '--bg --bg2',
  'MUST FAIL: every themed token in the pre-fix block is convicted, and only those',
  `convicted: ${preFix.violations.map(v => v.prop).join(', ') || 'nothing'}`);

ok(run(':root:not([data-theme="light"]) { --bg: #050508; }').violations.length === 0,
  'the shipped fix is clean');
ok(run('[data-theme="light"] { --bg: #ffffff; }').violations.length === 0,
  'CONTROL: a light-scoped override is clean');
ok(run(':root { --fox-hue: 220deg; }').violations.length === 0,
  'CONTROL: an un-themed token on a bare :root is clean -- --fox-hue stays put');
ok(run('html { --bg: #050508; }').violations.length === 0,
  'CONTROL: an agnostic selector that LOSES the tie is clean -- it never applies');

// Raising specificity is not an escape hatch: it is the fix this guard exists to
// refuse. `.theme :root` beats the light block and still applies in light mode.
ok(run('.theme :root { --bg: #050508; }').violations.length > 0,
  'MUST FAIL: out-bidding the light block on specificity is still a shadow',
  'a guard that accepts this endorses the fix that re-breaks on the next override');

// Load order is load-bearing. A sheet that loads BEFORE tokens.css loses the tie
// to tokens.css's own later blocks and shadows nothing.
ok(shadowings({
  tokensCss: FIXTURE_TOKENS,
  sheets: [{ rel: 'early.css', css: PRE_FIX, afterTokens: false }],
}).violations.length === 0,
  'CONTROL: the same block loaded BEFORE tokens.css is clean -- order decides');

// A vacuity tell of its own: the convicting fixture must have been looked at.
ok(preFix.examined >= 2,
  'the engine reports how many themed declarations it examined',
  `examined ${preFix.examined} -- a zero here would make every clean verdict meaningless`);

// ---------------------------------------------------------------------------
// C. The real tree.
// ---------------------------------------------------------------------------
console.log('\n  the repository');

const TOKENS_CSS = fs.readFileSync(path.join(PUBLIC, TOKENS_REL), 'utf8');
const realThemed = themedTokens(TOKENS_CSS);

ok(realThemed.size >= 5,
  `tokens.css themes a meaningful number of properties (${realThemed.size}: ${[...realThemed.keys()].join(' ')})`,
  'too few -- the parse is probably broken, which would make the verdict vacuous');
ok(realThemed.has('--bg') && realThemed.has('--text'),
  'tokens.css still themes --bg and --text -- the pair #233 pulled apart',
  'if either stopped being themed the theme itself has been dismantled');

const realBar = lightBlockSpecificity(TOKENS_CSS);
ok(realBar !== null, 'tokens.css has a light block to read a specificity bar from',
  'no [data-theme="light"] selector found -- light mode has no values at all');

// Load order comes from the documents, not from an assumption about filenames.
const DOCS = ['index.html', 'admin/index.html', 'apps/tubeqr/index.html'];
const afterTokens = new Set();
const allRefs = new Map(); // rel -> [{doc, version}]
for (const doc of DOCS) {
  const html = fs.readFileSync(path.join(PUBLIC, doc), 'utf8');
  const links = [...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]*>/gi)]
    .map(m => (/href=["']([^"']+)["']/.exec(m[0]) || [])[1])
    .filter(Boolean)
    .filter(h => h.startsWith('/'))
    .map(h => ({ rel: h.split('?')[0].replace(/^\/+/, ''), version: (/\?v=(\d+)/.exec(h) || [])[1] }));
  const at = links.findIndex(l => l.rel === TOKENS_REL);
  links.forEach((l, i) => {
    if (at !== -1 && i > at) afterTokens.add(l.rel);
    if (!allRefs.has(l.rel)) allRefs.set(l.rel, []);
    allRefs.get(l.rel).push({ doc, version: l.version });
  });
}

ok(afterTokens.has('css/style.css'),
  'index.html was parsed and style.css does load after tokens.css',
  'the link parse failed -- style.css would be skipped and the verdict vacuous');
ok(afterTokens.has('css/admin.css'),
  'admin/index.html was parsed and admin.css does load after tokens.css');

// Every stylesheet under public/, judged on whether any document puts it after
// tokens.css. Walking the tree rather than the link lists means a stylesheet
// added later is in scope the moment it is linked.
function walkCss(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkCss(p, out);
    else if (e.name.endsWith('.css')) out.push(p);
  }
  return out;
}

const sheets = walkCss(PUBLIC)
  .map(abs => ({ abs, rel: path.relative(PUBLIC, abs).split(path.sep).join('/') }))
  .filter(s => s.rel !== TOKENS_REL)
  .map(s => ({ rel: s.rel, css: fs.readFileSync(s.abs, 'utf8'), afterTokens: afterTokens.has(s.rel) }));

ok(sheets.length >= 5, `found the stylesheets under public/ (${sheets.length})`,
  'too few -- the walk is broken');

const real = shadowings({ tokensCss: TOKENS_CSS, sheets });

// The floor that stops "no violations" from meaning "nothing was read". There
// ARE themed declarations outside tokens.css today -- style.css re-tunes --glow
// in both directions -- so a zero here is an instrument failure, not a clean bill.
ok(real.examined > 0,
  `the engine examined themed declarations in the real tree (${real.examined})`,
  'zero examined -- the clean verdict below would be vacuous');

ok(real.violations.length === 0,
  'no stylesheet shadows a themed token from a light-applicable selector',
  real.violations.length
    ? real.violations.map(v =>
        `${v.rel}:${v.line}  {${v.selector}} (${v.spec})  ${v.prop}: ${v.value}`).join('\n      ') +
      '\n      This selector still applies with the light theme active and ties or beats ' +
      'tokens.css\'s light block, so the dark value wins on source order.\n      ' +
      'Scope it to `:root:not([data-theme="light"])`, or pair it with a light value. ' +
      'Do NOT raise specificity in tokens.css -- that moves the tie up one notch ' +
      'and the next override re-breaks it.'
    : undefined);

// ---------------------------------------------------------------------------
// D. Cache busting. The CSS changed; returning visitors hold the broken copy.
// ---------------------------------------------------------------------------
console.log('\n  cache busting');

const styleRefs = allRefs.get('css/style.css') || [];
ok(styleRefs.length >= 2,
  `style.css is referenced from more than one document (${styleRefs.map(r => r.doc).join(', ')})`,
  'the reference scan is broken, or a document stopped loading it');
ok(styleRefs.every(r => Number(r.version) >= 32),
  `every style.css reference asks for v>=32 (${styleRefs.map(r => `${r.doc}:${r.version}`).join(', ')})`,
  'style.css changed -- a stale reference serves the cached stylesheet that ties the light theme');
ok(new Set(styleRefs.map(r => r.version)).size === 1,
  'all style.css references agree on one version',
  `they disagree: ${styleRefs.map(r => `${r.doc}=${r.version}`).join(', ')} -- ` +
  'one document would serve the old stylesheet');

const adminRefs = allRefs.get('css/admin.css') || [];
ok(adminRefs.length >= 1 && adminRefs.every(r => Number(r.version) >= 22),
  `admin.css is requested at v>=22 (${adminRefs.map(r => r.version).join(', ')})`,
  'admin.css changed too');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
