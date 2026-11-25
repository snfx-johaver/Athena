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
const frostSrc = fs.readFileSync(path.join(ROOT, 'public/js/frost/Frost.js'), 'utf8');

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

const NAMES = [
  'escapeChatHtml',
  'safeChatUrl',
  'stripAssistantStatusBlocks',
  'formatMarkdown',
  'renderSearchResults',
];
const parts = NAMES.map(extract);
check(
  'all five rendering functions were found in app.js',
  parts.every(Boolean),
  'the slice failed, so nothing below is actually testing the shipped code'
);
if (!parts.every(Boolean)) { process.exit(1); }

let escapeChatHtml;
let formatMarkdown;
let renderSearchResults;
let stripAssistantStatusBlocks;
try {
  // eslint-disable-next-line no-new-func
  const api = new Function(
    `${parts.join('\n')}\nreturn { escapeChatHtml, formatMarkdown, renderSearchResults, stripAssistantStatusBlocks };`
  )();
  escapeChatHtml = api.escapeChatHtml;
  formatMarkdown = api.formatMarkdown;
  renderSearchResults = api.renderSearchResults;
  stripAssistantStatusBlocks = api.stripAssistantStatusBlocks;
} catch (err) {
  check('the extracted functions evaluate', false, String(err));
  process.exit(1);
}
check(
  'the extracted functions evaluate',
  typeof escapeChatHtml === 'function'
  && typeof formatMarkdown === 'function'
  && typeof stripAssistantStatusBlocks === 'function'
  && typeof renderSearchResults === 'function'
);
if (typeof renderSearchResults !== 'function') { process.exit(1); }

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
const emptyStatus = formatMarkdown('<status> \n </status>', 'assistant');
check(
  'empty assistant status blocks are not rendered',
  emptyStatus === '',
  `got: ${emptyStatus}`
);
const mixedStatus = formatMarkdown('Visible answer\n<status>internal progress</status>\nMore answer', 'assistant');
check(
  'assistant status blocks are hidden while surrounding answer text remains',
  !/status|internal progress/i.test(mixedStatus)
  && mixedStatus.includes('Visible answer')
  && mixedStatus.includes('More answer'),
  `got: ${mixedStatus}`
);
const partialStatus = formatMarkdown('Visible answer\n<status>internal progress', 'assistant');
check(
  'an open streaming status block is withheld',
  !/status|internal progress/i.test(partialStatus)
  && partialStatus.includes('Visible answer'),
  `got: ${partialStatus}`
);
const userStatus = formatMarkdown('<status>literal user text</status>', 'user');
check(
  'user-authored status markup remains visible as inert text',
  userStatus.includes('&lt;status&gt;literal user text&lt;/status&gt;'),
  `got: ${userStatus}`
);

const injectionPayload = '<img src=x onerror=alert(1)>';

function liveHtmlFlags(html) {
  return {
    imgOnError: /<img\b[^>]*\sonerror\s*=/i.test(html),
    script: /<script\b/i.test(html),
    iframe: /<iframe\b/i.test(html),
  };
}

function hasLiveInjection(node) {
  return Boolean(node && node._liveHtml && (
    node._liveHtml.imgOnError || node._liveHtml.script || node._liveHtml.iframe
  ));
}

function fakeDocument(nodes) {
  return {
    createElement() {
      const node = {
        className: '',
        childElementCount: 0,
        _html: '',
        _text: '',
        _liveHtml: liveHtmlFlags(''),
      };
      Object.defineProperty(node, 'innerHTML', {
        get() { return this._html; },
        set(value) {
          this._html = String(value);
          this._liveHtml = liveHtmlFlags(this._html);
        },
      });
      Object.defineProperty(node, 'textContent', {
        get() { return this._text; },
        set(value) {
          this._text = String(value);
          this._html = '';
          this._liveHtml = liveHtmlFlags('');
        },
      });
      nodes.push(node);
      return node;
    },
  };
}

const escapedProbe = escapeChatHtml('&<>"');
check(
  'escapeChatHtml escapes the load-bearing HTML text characters',
  escapedProbe === '&amp;&lt;&gt;&quot;',
  `got: ${escapedProbe}`
);
check(
  'escapeChatHtml leaves no tag opener for the classic payload',
  !/<img\b/i.test(escapeChatHtml(injectionPayload))
  && escapeChatHtml(injectionPayload).includes('&lt;img'),
  `got: ${escapeChatHtml(injectionPayload)}`
);

const appendMessageSource = extract('appendMessage');
check(
  'legacy appendMessage was found',
  Boolean(appendMessageSource),
  'the user-bubble path must be exercised, not inferred from formatMarkdown'
);

if (appendMessageSource) {
  const rendered = [];
  const messagesEl = {
    appendChild(node) { this.lastChild = node; },
    scrollHeight: 1,
    scrollTop: 0,
    lastChild: null,
  };
  const documentStub = fakeDocument(rendered);
  // eslint-disable-next-line no-new-func
  const appendMessage = new Function(
    'document',
    'formatMarkdown',
    'stripAssistantStatusBlocks',
    'messagesEl',
    'window',
    `${appendMessageSource}\nreturn appendMessage;`
  )(documentStub, formatMarkdown, stripAssistantStatusBlocks, messagesEl,
    { SNFXNativeReplyMedia: require('../public/js/frost/nativeReplyMedia') });

  const unsafeNodes = [];
  const unsafeMessages = { appendChild(node) { this.lastChild = node; }, scrollHeight: 1, scrollTop: 0 };
  const unsafeDocument = fakeDocument(unsafeNodes);
  // eslint-disable-next-line no-new-func
  const unsafeAppend = new Function(
    'document',
    'messagesEl',
    'function appendMessage(role, content) {\n'
    + '  var div = document.createElement("div");\n'
    + '  div.className = "frost-msg frost-msg-" + role;\n'
    + '  div.innerHTML = content;\n'
    + '  messagesEl.appendChild(div);\n'
    + '  return div;\n'
    + '}\nreturn appendMessage;'
  )(unsafeDocument, unsafeMessages);

  const unsafeRendered = unsafeAppend('user', injectionPayload);
  check(
    'CONTROL: rendered injection detector sees a live user-bubble payload',
    hasLiveInjection(unsafeRendered),
    `control flags: ${JSON.stringify(unsafeRendered && unsafeRendered._liveHtml)}`
  );

  const legacyUser = appendMessage('user', injectionPayload);
  const legacyAssistant = appendMessage('assistant', injectionPayload);
  const legacyStatusUser = appendMessage('user', '<status>literal user text</status>');
  const legacyStatusAssistant = appendMessage('assistant', '<status>internal progress</status>');
  check(
    'legacy user bubble renders the injected payload as inert text',
    !hasLiveInjection(legacyUser)
    && legacyUser.innerHTML.includes('&lt;img')
    && !/<img\b/i.test(legacyUser.innerHTML),
    `got: ${legacyUser && legacyUser.innerHTML}`
  );
  check(
    'legacy assistant bubble renders the injected payload as inert text',
    !hasLiveInjection(legacyAssistant)
    && legacyAssistant.innerHTML.includes('&lt;img')
    && !/<img\b/i.test(legacyAssistant.innerHTML),
    `got: ${legacyAssistant && legacyAssistant.innerHTML}`
  );
  check(
    'legacy user bubble preserves literal status markup as inert text',
    legacyStatusUser.innerHTML.includes('&lt;status&gt;literal user text&lt;/status&gt;'),
    `got: ${legacyStatusUser && legacyStatusUser.innerHTML}`
  );
  check(
    'legacy assistant bubble suppresses status blocks',
    legacyStatusAssistant.innerHTML === '' && legacyStatusAssistant.hidden === true,
    `got: ${legacyStatusAssistant && JSON.stringify({
      html: legacyStatusAssistant.innerHTML,
      hidden: legacyStatusAssistant.hidden,
    })}`
  );
}

function extractFrom(source, fnName) {
  const start = source.indexOf(`function ${fnName}(`);
  if (start === -1) return null;
  let depth = 0;
  let seenBrace = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') { depth++; seenBrace = true; }
    else if (source[i] === '}') {
      depth--;
      if (seenBrace && depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

const appendMessageToChatSource = extractFrom(frostSrc, 'appendMessageToChat');
check(
  'modular appendMessageToChat was found',
  Boolean(appendMessageToChatSource),
  'the voice chat path must be exercised independently from app.js'
);

if (appendMessageToChatSource) {
  const nodes = [];
  const messages = {
    appendChild(node) { this.children.push(node); },
    children: [],
    scrollHeight: 1,
    scrollTop: 0,
  };
  const panel = { querySelector() { return messages; } };
  // eslint-disable-next-line no-new-func
  const appendMessageToChat = new Function(
    'document',
    `${appendMessageToChatSource}\nreturn appendMessageToChat;`
  )(fakeDocument(nodes));

  appendMessageToChat(panel, 'user', injectionPayload);
  appendMessageToChat(panel, 'assistant', injectionPayload);
  check(
    'modular user bubble inserts the injected payload as textContent',
    messages.children[0]
    && messages.children[0].textContent === injectionPayload
    && !hasLiveInjection(messages.children[0]),
    JSON.stringify(messages.children[0])
  );
  check(
    'modular assistant bubble inserts the injected payload as textContent',
    messages.children[1]
    && messages.children[1].textContent === injectionPayload
    && !hasLiveInjection(messages.children[1]),
    JSON.stringify(messages.children[1])
  );
}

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


// --- the search-result renderer ---------------------------------------------
//
// This path is SHORTER than the assistant bubble: SearXNG returns third-party
// page titles and URLs, and they went straight into innerHTML with no model in
// the loop to maybe-echo them. Whatever a page puts in its <title> was rendered
// unconditionally. Found only because a colleague asked whether the fix covered
// the sites or the property.
const hostile = renderSearchResults([
  { title: '<img src=x onerror=alert(1)>', url: 'https://ok.example/a' },
  { title: 'javascript link',              url: 'javascript:alert(1)' },
  { title: 'quote" onmouseover=alert(1) x', url: 'https://ok.example/b' },
]);

check(
  'CONTROL: the search renderer still renders results',
  hostile.includes('Web results') && (hostile.match(/<a /g) || []).length === 3,
  `all three assertions below would pass for a renderer that returned ''.\n      got: ${hostile}`
);
check(
  'a hostile search-result title cannot inject an element',
  !/<img/i.test(hostile),
  `a page's <title> reaches this unconditionally.\n      got: ${hostile}`
);
check(
  'a javascript: search-result URL is neutralised',
  !/href="javascript:/i.test(hostile),
  `got: ${hostile}`
);
check(
  'a quote in a search-result title cannot break out of the anchor',
  !(hostile.match(/<a\s[^>]*>/g) || []).some((tag) => /\son[a-z]+\s*=/i.test(tag)),
  'the check is attribute position, not string presence. An escaped\n'
  + '      `onmouseover=` sitting in the anchor TEXT is inert, and an earlier\n'
  + '      version of this assertion failed on exactly that -- the same\n'
  + '      "string is present, defect is absent" mistake this release keeps\n'
  + `      recording.\n      got: ${hostile}`
);

// --- the property, not the site ---------------------------------------------
//
// Every assertion above names a function that was found. The defect was defined
// by a property -- remote data reaching innerHTML unescaped -- and the first fix
// named the two sites it had found and missed a third. This pins the property
// across the whole chat region, so a fourth site cannot be added silently.
const chat = src.slice(src.indexOf('function appendMessage'), src.indexOf('function frostVoice'));
const rawSinks = chat
  .split('\n')
  .map((line, i) => ({ line: line.trim(), n: i }))
  .filter(({ line }) => /\.innerHTML\s*=/.test(line))
  .filter(({ line }) => !/innerHTML\s*=\s*(formatMarkdown|renderSearchResults)\(/.test(line))
  .filter(({ line }) => !/innerHTML\s*=\s*['"`]/.test(line));

check(
  'no unreviewed innerHTML sink exists in the chat region',
  rawSinks.length === 0,
  'every innerHTML assignment between appendMessage and frostVoice must be a\n'
  + '      static literal or go through an escaping renderer. Found:\n'
  + rawSinks.map((s) => `        ${s.line}`).join('\n')
);
check(
  'CONTROL: the chat region was actually located',
  chat.length > 2000 && chat.includes('formatMarkdown'),
  `the slice is ${chat.length} chars; an empty slice would pass the check above `
  + 'for the wrong reason'
);
console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
