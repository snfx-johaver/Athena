// Markdown rendering is fed to innerHTML in the Frost chat panel, so this
// suite EXECUTES the real functions rather than grepping for them.
//
// A static check here would be worth very little. The whole point is what the
// output does in a browser, and "the source contains escapeHtml" is satisfied
// by a function that escapes nothing. So the three functions are extracted
// from the shipped app.js by source slice and run against real payloads.
//
// Run: node tests/frost-markdown-escaping.js
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nfrost markdown escaping\n');

// --- extract the three functions from the shipped file ----------------------
//
// Sliced by name and brace-matched rather than eval'ing all of app.js, which
// needs a DOM. If a function is renamed or removed the slice fails loudly
// instead of silently testing nothing.
function extract(fnName) {
  const start = src.indexOf(`function ${fnName}(`);
  if (start === -1) return null;
  let depth = 0;
  let seenBrace = false;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') { depth++; seenBrace = true; }
    else if (src[i] === '}') {
      depth--;
      if (seenBrace && depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

const parts = ['escapeChatHtml', 'safeChatUrl', 'formatMarkdown'].map(extract);
check(
  'all three rendering functions were found in app.js',
  parts.every(Boolean),
  'the slice failed, so nothing below is actually testing the shipped code'
);
if (!parts.every(Boolean)) { process.exit(1); }

let formatMarkdown;
try {
  // eslint-disable-next-line no-new-func
  formatMarkdown = new Function(`${parts.join('\n')}\nreturn formatMarkdown;`)();
} catch (err) {
  check('the extracted functions evaluate', false, String(err));
  process.exit(1);
}
check('the extracted functions evaluate', typeof formatMarkdown === 'function');

// --- the control, first -----------------------------------------------------
//
// Every assertion below is "dangerous input does not survive". A function that
// returned the empty string would pass all of them. This proves the renderer
// still renders.
const md = formatMarkdown('**bold** and `code` and [x](https://a.example/)');
check(
  'CONTROL: ordinary markdown still renders',
  md.includes('<strong>bold</strong>')
  && md.includes('<code>code</code>')
  && md.includes('href="https://a.example/"'),
  `a renderer that escaped everything would pass the safety checks below.\n      got: ${md}`
);

// --- script injection -------------------------------------------------------
const s1 = formatMarkdown('<script>alert(1)</script>');
check(
  'a script tag is inert',
  !/<script/i.test(s1) && s1.includes('&lt;script&gt;'),
  `got: ${s1}`
);

const s2 = formatMarkdown('<img src=x onerror=alert(1)>');
check(
  'an img/onerror payload is inert',
  !/<img/i.test(s2),
  `the classic no-script-tag-needed vector.\n      got: ${s2}`
);

// This is the payload that matters most: /api/ai/search proxies SearXNG, so
// third-party page text reaches the model and can be echoed back verbatim.
const s3 = formatMarkdown('Search result: <iframe src="//evil.example"></iframe> done');
check(
  'third-party HTML echoed by the model is inert',
  !/<iframe/i.test(s3),
  `got: ${s3}`
);

// --- URL schemes ------------------------------------------------------------
//
// Escaping alone does not help here: javascript: contains no escapable
// character, so it survives escapeHtml untouched and lands in an href.
check(
  'a javascript: link is neutralised',
  !/href="javascript:/i.test(formatMarkdown('[click](javascript:alert(1))')),
  `got: ${formatMarkdown('[click](javascript:alert(1))')}`
);
check(
  'a JaVaScRiPt: link is neutralised too',
  !/href="[^"]*script:/i.test(formatMarkdown('[click](JaVaScRiPt:alert(1))')),
  'an allow-list fails closed on case, so this alone cannot fail; the control '
  + 'below is what actually pins the case-insensitivity'
);
check(
  'CONTROL: an uppercase HTTPS link still works',
  /href="HTTPS:\/\/EXAMPLE\.COM/.test(formatMarkdown('[x](HTTPS://EXAMPLE.COM/a)')),
  'this is what the /i flag buys: without it the allow-list rejects a valid '
  + 'link and the user silently loses it'
);
check(
  'a data: URL is neutralised',
  !/href="data:/i.test(formatMarkdown('[click](data:text/html,<script>alert(1)</script>)')),
  'data: URLs can carry a document'
);
check(
  'a leading-whitespace javascript: link is neutralised',
  !/href="\s*javascript:/i.test(formatMarkdown('[click](  javascript:alert(1))')),
  'also fails closed; the control below is what pins the trim'
);
check(
  'CONTROL: a whitespace-padded https link still works',
  /href="\s*https:\/\/ok\.example/.test(formatMarkdown('[x](  https://ok.example/  )')),
  'this is what .trim() buys. Both of these are usability properties, not '
  + 'security ones, and naming them honestly matters: a test called '
  + '"is neutralised" that cannot fail reads as protection and is not'
);

// A deny-list is the realistic way this regresses -- it is the intuitive fix
// and it is the wrong one, because it has to enumerate every dangerous scheme
// and gets case, whitespace and novel schemes wrong. Pinned explicitly.
check(
  'the URL filter is an allow-list, not a deny-list',
  /\^\(\?:https\?:\|mailto:\)/.test(parts[1]),
  `safeChatUrl must test what is permitted, not what is forbidden.\n      got: ${parts[1]}`
);
check(
  'CONTROL: an ordinary https link still works',
  /href="https:\/\/example\.com\/a\?b=1/.test(formatMarkdown('[x](https://example.com/a?b=1&c=2)')),
  'proves the URL filter is not simply rejecting everything'
);

// --- attribute breakout -----------------------------------------------------
check(
  'a quote in a link target cannot break out of the href attribute',
  !/href="[^"]*"[^>]*onmouseover/i.test(
    formatMarkdown('[x](https://a.example/" onmouseover="alert(1))')
  ),
  'the double quote must be escaped before it reaches the attribute'
);

// --- code blocks ------------------------------------------------------------
const s4 = formatMarkdown('```\n<script>alert(1)</script>\n```');
check(
  'HTML inside a fenced code block is displayed, not executed',
  s4.includes('<pre><code>') && !/<script>alert/i.test(s4),
  `got: ${s4}`
);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
