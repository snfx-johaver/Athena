// Regression probe for the frostMarkdown denial-of-service findings (F3, F4).
// Each payload previously spun the event loop forever or backtracked
// quadratically. Every case must complete well inside the budget.
const { render } = require('../lib/frostMarkdown');

const BUDGET_MS = 1000;
let pass = 0, fail = 0;

function timed(name, input) {
  const t0 = Date.now();
  let out = '', err = null;
  try { out = render(input); } catch (e) { err = e; }
  const ms = Date.now() - t0;
  const ok = !err && ms < BUDGET_MS;
  if (ok) { pass++; console.log(`  \u2713 ${name} (${ms}ms)`); }
  else { fail++; console.error(`  \u2717 ${name} (${ms}ms)${err ? ' threw ' + err.message : ' — over budget'}`); }
  return out;
}

console.log('\nfrostMarkdown denial-of-service regression\n' + '\u2500'.repeat(52));

// F3 — fence opener / paragraph stop-condition mismatch
timed('F3 backtick fence with trailing bang', '```!');
timed('F3 fence with attribute injection attempt', '```js" onload="alert(1)\ncode\n```');
timed('F3 tilde fence with two words', '~~~a b');
timed('F3 fence with trailing dot', '```js.');
timed('F3 many stranded fences', Array(500).fill('```!').join('\n'));

// F4 — isTableDivider quadratic backtracking
timed('F4 long dash run', '| ' + '-'.repeat(4000));
timed('F4 long space/dash mix', '|' + ' -'.repeat(2000) + 'x');
timed('F4 pathological divider', '|' + '-'.repeat(60) + '|'.repeat(60) + ' '.repeat(60) + '!');

// Control cases — normal markdown must still render correctly
const fenced = timed('control fenced code block', '```js\nconst a = 1;\n```');
if (/<pre><code class="language-js">/.test(fenced)) { pass++; console.log('  \u2713 fenced code still renders with language class'); }
else { fail++; console.error('  \u2717 fenced code lost its language class'); }

const table = timed('control table', '| a | b |\n| --- | --- |\n| 1 | 2 |');
if (/<table>/.test(table) && /<th>a<\/th>/.test(table)) { pass++; console.log('  \u2713 table still renders'); }
else { fail++; console.error('  \u2717 table stopped rendering'); }

const stranded = timed('control stranded fence is still escaped', '```!<script>alert(1)</script>');
if (!/<script>/.test(stranded)) { pass++; console.log('  \u2713 stranded fence line is still HTML-escaped'); }
else { fail++; console.error('  \u2717 stranded fence line leaked raw HTML'); }

const mixed = timed('control paragraph after stranded fence', '```!\n\nreal paragraph');
if (/real paragraph/.test(mixed)) { pass++; console.log('  \u2713 content after a stranded fence still renders'); }
else { fail++; console.error('  \u2717 content after a stranded fence was dropped'); }

// Balanced parentheses in URLs. The pattern used to stop at the first ")",
// which truncated legitimate URLs, stranded the closing bracket in the output
// and handed safeUrl a mangled string to validate.
const wiki = timed('balanced-paren link', '[Mercury](https://en.wikipedia.org/wiki/Mercury_(planet))');
if (/href="https:\/\/en\.wikipedia\.org\/wiki\/Mercury_\(planet\)"/.test(wiki) && !/\)</.test(wiki.replace(/\(planet\)/g, ''))) {
  pass++; console.log('  \u2713 balanced-paren URL survives intact');
} else { fail++; console.error(`  \u2717 balanced-paren URL was truncated: ${wiki}`); }

const jsLink = timed('rejected javascript: link', '[js](javascript:alert(1))');
if (!/javascript:/i.test(jsLink) && !/\)/.test(jsLink)) {
  pass++; console.log('  \u2713 javascript: link degrades to bare label with no stray bracket');
} else { fail++; console.error(`  \u2717 javascript: link left residue: ${jsLink}`); }

const jsImg = timed('rejected javascript: image', '![js](javascript:alert(1))');
if (!/javascript:/i.test(jsImg) && !/\)/.test(jsImg) && !/<img/.test(jsImg)) {
  pass++; console.log('  \u2713 javascript: image degrades to bare alt text');
} else { fail++; console.error(`  \u2717 javascript: image left residue: ${jsImg}`); }

const img = timed('control image renders', '![logo](/images/frost/frost-logo.png)');
if (/<img src="\/images\/frost\/frost-logo\.png"/.test(img) && /loading="lazy"/.test(img)) {
  pass++; console.log('  \u2713 image markdown still renders');
} else { fail++; console.error(`  \u2717 image markdown broke: ${img}`); }

// The new URL pattern nests a quantifier; prove it cannot be made to blow up.
timed('unbalanced paren flood in link', '[x](' + '('.repeat(5000));
timed('alternating paren flood in link', '[x](' + 'a('.repeat(3000));
timed('unclosed image url flood', '![x](' + 'a'.repeat(20000));

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}`);
process.exit(fail > 0 ? 1 : 0);
