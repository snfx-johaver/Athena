'use strict';

/**
 * escapeHtml must escape for ATTRIBUTE position, not merely text position.
 *
 * THE BUG THIS PINS
 *
 * All three copies of escapeHtml in public/js were written as:
 *
 *   div.textContent = str; return div.innerHTML;
 *
 * That runs the HTML *text node* serialiser, which escapes `&`, `<`, `>` and
 * U+00A0 -- and deliberately not quotes, because a quote is not special in
 * text. But all 174 call sites interpolate into a double-quoted ATTRIBUTE:
 *
 *   `<a href="${escapeHtml(url)}" target="_blank">`
 *
 * so a stored value containing `"` closes the attribute and starts a new one:
 *
 *   url = 'https://x" onmouseover="alert(1)'
 *   -> <a href="https://x" onmouseover="alert(1)" target="_blank">
 *
 * Verified in a real browser before this suite was written: the parsed element
 * came back with an `onmouseover` attribute of `alert(1)`.
 *
 * WHY THE SCHEME ALLOW-LIST DOES NOT COVER THIS
 *
 * linkUrl.js resolves the scheme and requires http/https/mailto. The payload
 * above IS `https:`, so it passes -- correctly, because there is nothing wrong
 * with its scheme. The two guards protect different halves of the same sink:
 * linkUrl decides whether the URL may be navigated to, escapeHtml decides
 * whether it can stop being a URL at all. Neither substitutes for the other,
 * which is why section 5 asserts they compose.
 *
 * WHY THIS TESTS BEHAVIOUR AND NOT SOURCE TEXT
 *
 * tests/section-heading-binding.js was recently found to have been silently
 * skipping 13 assertions because it located its target by matching literal
 * source text and the source moved. A regex-located test degrades to GREEN.
 * So each definition is extracted by brace matching, then EXECUTED against a
 * stub `document` and asserted on its output.
 *
 * The stub is itself under test in section 1. A stub that escaped quotes would
 * make every assertion below pass no matter what the real code did, so it is
 * pinned to the real serialiser's behaviour -- including, explicitly, that it
 * leaves quotes alone.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const JS_DIR = path.join(__dirname, '..', 'public', 'js');

/**
 * Every `function escapeHtml(...) { ... }` in public/js, located by brace
 * matching rather than by matching the body text, so that reformatting the
 * body cannot make this suite quietly stop finding it.
 */
function findEscapeHtmlDefinitions() {
  const found = [];
  for (const file of fs.readdirSync(JS_DIR).filter(f => f.endsWith('.js')).sort()) {
    const src = fs.readFileSync(path.join(JS_DIR, file), 'utf8');
    const re = /function\s+escapeHtml\s*\(/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const open = src.indexOf('{', m.index);
      if (open === -1) continue;
      let depth = 0, end = -1;
      for (let i = open; i < src.length; i++) {
        const ch = src[i];
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { end = i; break; } }
      }
      if (end === -1) continue;
      found.push({
        file,
        line: src.slice(0, m.index).split('\n').length,
        source: src.slice(m.index, end + 1),
      });
    }
  }
  return found;
}

/**
 * A `document` whose textContent -> innerHTML round trip mimics the HTML
 * fragment serialisation algorithm for a Text node: `&`, then U+00A0, `<`, `>`.
 * Quotes are NOT escaped, because the real one does not escape them -- that is
 * the whole point of this file.
 */
function makeStubDocument() {
  return {
    createElement() {
      const node = { _text: '' };
      Object.defineProperty(node, 'textContent', {
        set(v) { node._text = v === null ? '' : String(v); },
        get() { return node._text; },
      });
      Object.defineProperty(node, 'innerHTML', {
        get() {
          return node._text
            .replace(/&/g, '&amp;')
            .replace(/\u00a0/g, '&nbsp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        },
      });
      return node;
    },
  };
}

function compile(def) {
  const sandbox = { document: makeStubDocument() };
  vm.createContext(sandbox);
  return vm.runInContext(`(${def.source})`, sandbox);
}

/**
 * Parse `<a href="VALUE">` the way a browser would, to answer one question:
 * did anything escape the attribute? Deliberately crude -- it reads to the
 * next unescaped `"` and reports whatever follows.
 */
function attributeEscapes(escaped) {
  const html = `<a href="${escaped}" target="_blank">x</a>`;
  const afterHref = html.slice(html.indexOf('href="') + 6);
  const closeAt = afterHref.indexOf('"');
  const remainder = afterHref.slice(closeAt + 1);
  // What should follow the closing quote is exactly the rest of the tag.
  return remainder !== ' target="_blank">x</a>';
}

(function main() {
  console.log('\n=== ESCAPE HTML: ATTRIBUTE SAFETY ===\n');

  // 1. THE INSTRUMENT.
  //
  // If the stub escaped quotes, sections 3-5 would pass against the OLD,
  // vulnerable code. Prove the stub reproduces the flaw before using it to
  // prove the fix.
  console.log('1. the stub document reproduces the real serialiser, flaw included');
  const stub = makeStubDocument();
  const probe = stub.createElement('div');
  probe.textContent = '&';
  ok(probe.innerHTML === '&amp;', 'stub escapes &');
  probe.textContent = '<b>';
  ok(probe.innerHTML === '&lt;b&gt;', 'stub escapes < and >');
  probe.textContent = '"';
  ok(probe.innerHTML === '"', 'stub does NOT escape " (matches the real serialiser)');
  probe.textContent = "'";
  ok(probe.innerHTML === "'", 'stub does NOT escape \' (matches the real serialiser)');
  probe.textContent = '&<>';
  ok(probe.innerHTML === '&amp;&lt;&gt;', 'stub escapes & before < and > (no double-escaping)');

  // 2. EVERY DEFINITION IS FOUND.
  //
  // The count is pinned. Three copies exist; a fourth added later is not
  // covered by anything here, and a silent fourth copy is exactly how this bug
  // would come back. Failing on the count forces a decision.
  console.log('\n2. every escapeHtml definition is located');
  const defs = findEscapeHtmlDefinitions();
  ok(defs.length === 3, `exactly 3 definitions found (got ${defs.length})`,
    defs.map(d => `${d.file}:${d.line}`).join(', '));
  ok(defs.some(d => d.file === 'app.js'), 'app.js has at least one');
  ok(defs.some(d => d.file === 'admin.js'), 'admin.js has at least one');
  ok(defs.every(d => /textContent/.test(d.source)),
    'each definition still routes through textContent (the & < > half is intact)');

  // 3. EACH DEFINITION ESCAPES QUOTES.
  console.log('\n3. each definition escapes quotes');
  const fns = defs.map(d => ({ def: d, fn: compile(d) }));
  for (const { def, fn } of fns) {
    const at = `${def.file}:${def.line}`;
    ok(fn('"') === '&quot;', `${at} escapes a bare double quote`);
    ok(fn("'") === '&#39;', `${at} escapes a bare single quote`);
    ok(!fn('a"b').includes('"'), `${at} leaves no raw double quote in output`);
  }

  // 4. THE & < > BEHAVIOUR IS UNCHANGED.
  //
  // The fix adds escaping; it must not remove any. A regression here would be
  // a new XSS of a different shape.
  console.log('\n4. existing escaping is not regressed');
  for (const { def, fn } of fns) {
    const at = `${def.file}:${def.line}`;
    ok(fn('<script>') === '&lt;script&gt;', `${at} still escapes < and >`);
    ok(fn('a&b') === 'a&amp;b', `${at} still escapes &`);
    ok(fn('&quot;') === '&amp;quot;', `${at} does not double-escape an entity's & `);
  }

  // 5. THE ACTUAL PAYLOAD CANNOT BREAK OUT.
  //
  // The corpus is attribute breakout, not scheme abuse -- every URL here has a
  // legitimate https scheme, so linkUrl.js passes them all. That is the point.
  console.log('\n5. attribute breakout corpus (all legitimately https)');
  const BREAKOUT = [
    'https://x" onmouseover="alert(1)',
    'https://x" onerror="alert(1)',
    'https://x"><script>alert(1)</script>',
    'https://x" autofocus onfocus="alert(1)',
    "https://x' onmouseover='alert(1)",
    'https://x"',
  ];
  for (const { def, fn } of fns) {
    const at = `${def.file}:${def.line}`;
    for (const payload of BREAKOUT) {
      const escaped = fn(payload);
      ok(!attributeEscapes(escaped),
        `${at} contains ${JSON.stringify(payload.slice(0, 34))}`,
        `escaped to: ${escaped}`);
    }
  }

  // 6. REAL VALUES SURVIVE.
  //
  // An escaper that mangled ordinary URLs would pass every assertion above.
  // These are the values actually in production today.
  console.log('\n6. production values are unchanged');
  const LIVE = [
    'https://www.linkedin.com/in/jorishaverkort/',
    'https://github.com/snfx-johaver',
    'https://www.xbox.com/play/user/SNFX4594',
    'http://192.168.1.2:8002',
    'https://nas.snfx.nl',
    '#',
    '',
  ];
  const primary = fns.find(f => f.def.file === 'app.js').fn;
  for (const value of LIVE) {
    ok(primary(value) === value, `unchanged: ${JSON.stringify(value)}`, `got ${JSON.stringify(primary(value))}`);
  }
  ok(primary('Joris & Co') === 'Joris &amp; Co', 'an ampersand in a name still escapes');
  ok(primary('\u00a0') === '&nbsp;', 'non-breaking space still becomes &nbsp;');

  console.log(`\n${pass} passed, ${fail} failed\n`);
  if (fail) process.exit(1);
})();
