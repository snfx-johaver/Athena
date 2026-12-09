#!/usr/bin/env node
'use strict';

// Search context grew without bound and was resent on every turn.
//
// THE DEFECT
//
// Historically a web-search turn pushed a system message into chatHistory:
//
//     chatHistory.push({ role: 'system', content: searchContext + '\nUse these
//       results to answer the user\'s question. Cite sources when relevant.' });
//
// and NOTHING EVER REMOVED IT. chatHistory is sent in full on every subsequent
// turn, so the cost of one search is not paid once. It is paid again on every
// turn for the rest of the conversation.
//
// MEASURED, against the shipped format and the server's own caps (at most 5
// results, each `content` sliced to 300 chars in /api/ai/search):
//
//     one block at the server ceiling   ~2402 chars  ~601 tokens (chars/4)
//     realistic mid case                ~1627 chars  ~407 tokens
//
// and because it is resent, 3 searches followed by 20 further turns sent
// ~36,000 tokens of search context in total, with ~1,800 tokens permanently
// occupying the window. That compounding, not the latency, is the specific
// reason web search is not on by default.
//
// THE TRAP THIS SUITE IS BUILT AROUND
//
// A token bound is trivially "correct" if it simply deletes the blocks: drop
// everything and the cost is zero. It is also, at that point, a feature
// deletion with a worse failure mode than the one it replaced. Search results
// are EVIDENCE FOR A SPECIFIC ANSWER. An assistant that cited a source two
// turns ago and can no longer name it has visibly forgotten something it just
// said, which reads as a fault in a way that being slow does not.
//
// So bounding alone is not the property. There are three, and they pull
// against each other on purpose:
//
//   1. BOUNDED   -- total search context is flat in conversation length
//   2. RECENT    -- the search just performed is still there in full
//   3. CITABLE   -- an evicted search can still be named and its sources cited
//
// A fix that deletes everything satisfies 1 and fails 2 and 3. A fix that
// keeps everything satisfies 2 and 3 and fails 1. Only 1-and-2-and-3 together
// describe something worth shipping, and each has its own arm below.
//
// HOW IT IS TESTED
//
// The SHIPPED functions are lifted out of public/js/app.js and a real
// conversation is driven through sendMessage() -- the function that actually
// resends the history -- for dozens of turns. Nothing here is re-implemented,
// and the bounding function is lifted OPTIONALLY, so this suite RUNS against
// the pre-fix source (where it does not exist and is not called) and fails on
// the MEASURED SIZE rather than on a missing symbol.
//
// Search context now uses an untrusted user-role message so external snippets
// cannot outrank system policy. Size is measured by the explicit searchContext
// provenance marker, independent of role or wording. Compaction must preserve
// that marker; changing the role cannot make unbounded context disappear from
// this measurement.
//
// Run: node tests/frost-search-context-bound.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_JS_PATH = process.env.SEARCH_CONTEXT_SRC
  || path.join(__dirname, '..', 'public', 'js', 'app.js');
const APP_JS = fs.readFileSync(APP_JS_PATH, 'utf8');

let checks = 0;
let failed = 0;
function ok(cond, what, why) {
  checks++;
  if (cond) { console.log('  \u2713 ' + what); return; }
  failed++;
  console.log('  \u2717 ' + what);
  if (why) console.log('      ' + why);
}
function eq(actual, expected, what, why) {
  ok(actual === expected, what,
    (why ? why + '\n      ' : '') + 'expected ' + JSON.stringify(expected) +
    ', got ' + JSON.stringify(actual));
}

console.log('frost-search-context-bound');

// ---------------------------------------------------------------------------
function liftSig(signature) {
  const re = new RegExp(
    '^      function ' + signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
    ' \\{[^]*?^      \\}$', 'm');
  const m = re.exec(APP_JS);
  return m ? m[0] : null;
}
function lift(name, signature) {
  const src = liftSig(signature);
  ok(src !== null, 'lifted ' + name + '() out of the shipped app.js',
    'the anchor no longer matches -- this suite would otherwise test a fiction');
  return src || 'function ' + name + '() { throw new Error("not lifted"); }';
}
// Absent before the fix. Returning '' rather than a throwing stub is what lets
// the PRE-FIX source run a full conversation and fail on the number.
function liftOptional(signature) { return liftSig(signature) || ''; }

const SRC_SEND = lift('sendMessage', 'sendMessage()');
const SRC_SEARCH = lift('doSearchThenChat', 'doSearchThenChat(query)');
const SRC_BEGINTURN = lift('beginClientTurn', 'beginClientTurn(cancel, signal, voiceInput)');
const SRC_DOCHAT = lift('doChat', 'doChat(signal, voiceOptions)');
const SRC_ENDTURN = lift('endChatTurn', 'endChatTurn(turn, keepMonitor)');
const SRC_TIMEOUT_ERR = lift('searchTimeoutError', 'searchTimeoutError(url, timeoutMs)');
const SRC_FAIL_SURFACE = lift('searchFailureSurface', 'searchFailureSurface(err)');
const SRC_SHOULD_SEARCH = lift('shouldUseWebSearch', 'shouldUseWebSearch(text)');
const SRC_AGENT_INFORMATION = lift('explicitAgentTaskIntent', 'explicitAgentTaskIntent(text)') + '\n'
  + lift('explicitAgentTaskId', 'explicitAgentTaskId(text)') + '\n'
  + lift('isExplicitAgentDelegation', 'isExplicitAgentDelegation(text)') + '\n'
  + lift('isAgentInformationRequest', 'isAgentInformationRequest(text)');
const SRC_AGENT_STATUS = lift('isAgentStatusRequest', 'isAgentStatusRequest(text)');

const SRC_DEADLINE = liftSig('searchJsonWithDeadline(url, options, timeoutMs)')
  || liftSig('searchFetchWithDeadline(url, options, timeoutMs)')
  || 'function noHelper() { throw new Error("no deadline helper"); }';

const SRC_BOUND = liftOptional('boundSearchContext()');
const SRC_COMPACT_REF = liftOptional('compactSearchReference(query, results)');
const SRC_REMEMBER = liftOptional('rememberSearchContext(query, results, fullContent)');
const SRC_CTX_CONSTS = (APP_JS.match(/^      var SEARCH_(?:CONTEXT|REF)_[A-Z_]+ = \d+;$/gm) || []).join('\n');
const SRC_ENTRIES = /^      var searchContextEntries = \[\];$/m.test(APP_JS)
  ? '      var searchContextEntries = [];' : '';

const SYSTEM_PROMPT = 'SYSTEM PROMPT, not search context, and not this suite\'s business.';

// The server's caps, restated because this suite's realism depends on them and
// tests/searxng-request-deadline.js is what keeps them true.
const RESULTS_PER_SEARCH = 5;
const CONTENT_CHARS = 300;

// No tokenizer is vendored in this repo, so token figures printed here are
// ESTIMATES at 4 chars/token -- the conventional English BPE figure. Prose
// carrying URLs tokenizes DENSER than that, so 4.0 is the optimistic end and
// the real count is at or above what is reported. Every ASSERTION below is on
// characters, which are exact; tokens are printed for the reader, not relied
// upon.
const tok = (chars) => Math.round(chars / 4);

function makeEl() {
  return {
    className: '', _html: '', _text: '', style: {},
    set innerHTML(v) { this._html = String(v); this._text = String(v); },
    get innerHTML() { return this._html; },
    set textContent(v) { this._text = String(v); this._html = String(v); },
    get textContent() { return this._text; },
    appendChild() {}, scrollTop: 0, scrollHeight: 0,
  };
}

function resultsFor(n) {
  const out = [];
  for (let i = 0; i < RESULTS_PER_SEARCH; i++) {
    out.push({
      title: 'Search ' + n + ' result ' + i + ' title',
      // Unique and findable, so "is this particular search still citable?" is
      // an exact question rather than a guess.
      url: 'https://example.test/s' + n + '/r' + i,
      content: ('S' + n + 'R' + i + ' ').repeat(40).slice(0, CONTENT_CHARS),
    });
  }
  return out;
}

// Drive a real conversation.
//   turns          : total user turns
//   searchEveryNth : a search on every Nth turn (1 = every turn)
function converse(turns, searchEveryNth) {
  const chatHistory = [{ role: 'system', content: SYSTEM_PROMPT }];
  const inputEl = makeEl();
  let searchNo = 0;

  const sandbox = {
    console: { log() {}, error() {} },
    performance: { now: () => 0 },
    JSON, Promise, Error, String, Array, Boolean, Number, Object,
    setTimeout, clearTimeout, AbortController,
    SEARCH_DEADLINE_MS: 10000,
    isStreaming: false,
    historyClearGeneration: 0,
    historyClearing: false,
    window: {
      FrostPersona: require('../public/js/frost/persona'),
      FrostSourcePolicy: require('../public/js/frost/sourcePolicy'),
    },
    chatInFlight: false,
    activeClientTurn: null,
    clientTurnGeneration: 0,
    syncStopResponseControl() {},
    isSearchEnabled: false,
    browserWorkerCutoverEnabled: false,
    interactionMode: 'direct',
    currentProvider: 'local',
    isMcpEnabled: false,
    sendBtn: { disabled: false },
    inputEl,
    messagesEl: makeEl(),
    chatHistory,
    document: { createElement: () => makeEl() },
    recordActivity() {},
    hideTyping() {},
    appendMessage() {},
    persistDurableMessage() {},
    activeBrowserTask: null,
    canContinueBrowserTask() { return false; },
    isBrowserFollowUp() { return false; },
    continueBrowserTask() {},
    isExplicitBrowserTask() { return false; },
    isExplicitHomeAssistantControlRequest() { return false; },
    resolveMcpTurnRoute() { return Promise.resolve(null); },
    isMcpRoutingFailure() { return false; },
    surfaceMcpRoutingFailure() {},
    startBrowserTask() {},
    doAgentTask() {},
    publishRequestPath() {},
    chatFailureMessage() { return 'GENERIC FAILURE BUBBLE'; },
    renderSearchResults() { return '<ol>results</ol>'; },
    fetch() {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ results: resultsFor(searchNo) }),
      });
    },
    // A chat turn that completes and, like the real one, leaves the
    // assistant's answer in the history.
    doChatInner() {
      chatHistory.push({ role: 'assistant', content: 'An answer of a fairly ordinary length, roughly what Frost replies with.' });
      vm.runInContext('endChatTurn()', sandbox);
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    SRC_CTX_CONSTS + '\n' + SRC_ENTRIES + '\n'
    + SRC_BEGINTURN + '\n' + SRC_ENDTURN + '\n' + SRC_DOCHAT + '\n' + SRC_TIMEOUT_ERR + '\n'
    + SRC_DEADLINE + '\n' + SRC_FAIL_SURFACE + '\n'
    + SRC_SHOULD_SEARCH + '\n'
    + SRC_AGENT_INFORMATION + '\n' + SRC_AGENT_STATUS + '\n'
    + SRC_COMPACT_REF + '\n' + SRC_REMEMBER + '\n' + SRC_BOUND + '\n'
    + SRC_SEARCH + '\n' + SRC_SEND + '\n', sandbox);

  const settle = () => new Promise((r) => setImmediate(r));

  let chain = Promise.resolve();
  const snapshots = [];
  for (let t = 1; t <= turns; t++) {
    chain = chain.then(() => {
      const doSearch = (t % searchEveryNth) === 0;
      if (doSearch) searchNo++;
      sandbox.isSearchEnabled = doSearch;
      inputEl.value = 'User question number ' + t + ', of a fairly ordinary length.';
      vm.runInContext('sendMessage()', sandbox);
    })
      .then(settle).then(settle).then(settle).then(settle).then(settle)
      .then(() => {
        snapshots.push({
          turn: t,
          searches: searchNo,
          searchChars: searchContextChars(chatHistory),
          totalChars: JSON.stringify(chatHistory).length,
          latestUser: chatHistory.filter((message) => message.role === 'user')
            .at(-1)?.content,
          history: chatHistory.slice(),
        });
      });
  }
  return chain.then(() => ({ chatHistory, snapshots, searches: searchNo }));
}

// Measure provenance, not role or marker-adjacent wording, so the guard still
// catches growth when search excerpts use an untrusted non-system role.
function searchContextChars(history) {
  return history
    .filter((message) => message && message.searchContext === true)
    .reduce((n, m) => n + m.content.length, 0);
}
function serialised(history) { return JSON.stringify(history); }

// ---------------------------------------------------------------------------
(async function main() {

  // ---- 0. the pre-fix cost, restated as a measurement ---------------------
  {
    const short = await converse(6, 3);   // 2 searches
    const one = short.snapshots.find((s) => s.searches === 1);
    ok(one && one.searchChars > 0,
      'a web-search turn does inject context (the harness is exercising the path)',
      'if this is 0 nothing below is measuring anything');
    eq(one.latestUser, 'User question number 3, of a fairly ordinary length.',
      'the actual question remains the latest user message after search');
    ok(one.history.some((message) => message.searchContext === true && message.role === 'user'),
      'search context is measured even though it now has user role',
      'the provenance marker, not the message role, identifies bounded search data');
    console.log('      measured: one search block = ' + (one ? one.searchChars : 0)
      + ' chars (~' + tok(one ? one.searchChars : 0) + ' tokens, chars/4 estimate)');
  }

  // ---- 1. BOUNDED: flat in conversation length ----------------------------
  //
  // Measured AT CONSTANT SEARCH DENSITY. The first version of this arm
  // compared a run searching every 3rd turn against one searching every 2nd
  // turn and reported the difference as growth, which it was not: a denser
  // conversation legitimately holds more blocks inside the "still full"
  // window. That is a different ceiling, not a rising one. Comparing densities
  // conflates "bounded" with "equal", and the property being defended is the
  // first. Density is therefore held fixed within each comparison, and the
  // worst density gets its own absolute ceiling below.
  {
    const shortRun = await converse(12, 3);   // 4 searches, every 3rd turn
    const longRun = await converse(36, 3);    // 12 searches, same density

    const shortChars = searchContextChars(shortRun.chatHistory);
    const longChars = searchContextChars(longRun.chatHistory);

    console.log('      measured: 12 turns /  4 searches (every 3rd) -> ' + shortChars
      + ' chars (~' + tok(shortChars) + ' tokens)');
    console.log('      measured: 36 turns / 12 searches (every 3rd) -> ' + longChars
      + ' chars (~' + tok(longChars) + ' tokens)');

    eq(longRun.searches, 12, 'the long run really did perform 12 searches');

    ok(longChars <= shortChars * 1.2,
      'SEARCH CONTEXT IS FLAT IN CONVERSATION LENGTH',
      'THIS IS THE BUG. Tripling the number of searches tripled the permanent\n      '
      + 'context cost, and every one of those blocks is resent on every\n      '
      + 'subsequent turn. Measured ' + shortChars + ' -> ' + longChars + ' chars '
      + '(~' + tok(shortChars) + ' -> ~' + tok(longChars) + ' tokens)');

    // WORST CASE: a search on every single turn, which is the densest a
    // conversation can be and the case a naive window handles worst.
    const dense10 = await converse(10, 1);
    const dense40 = await converse(40, 1);
    const d10 = searchContextChars(dense10.chatHistory);
    const d40 = searchContextChars(dense40.chatHistory);

    console.log('      measured: 10 turns / 10 searches (EVERY turn) -> ' + d10
      + ' chars (~' + tok(d10) + ' tokens)');
    console.log('      measured: 40 turns / 40 searches (EVERY turn) -> ' + d40
      + ' chars (~' + tok(d40) + ' tokens)');

    eq(dense40.searches, 40, 'the dense run really did perform 40 searches');
    ok(dense40.snapshots.every((snapshot) =>
      snapshot.latestUser === 'User question number ' + snapshot.turn + ', of a fairly ordinary length.'),
    'repeated searches and history eviction preserve the newest user question',
    'search-context insertion and compaction must not displace the active question');
    ok(dense40.chatHistory.filter((message) => message.searchContext === true)
      .every((message) => message.role === 'user'),
    'bounded dense-search history retains snippets only as untrusted user-role context');

    ok(d40 <= d10 * 1.2,
      'THIRTY MORE SEARCHES COST NOTHING MORE, AT THE WORST DENSITY',
      'a scheme that compacts but never CAPS still grows without limit, just\n      '
      + 'more slowly -- and slower unbounded growth is still unbounded.\n      '
      + 'Measured ' + d10 + ' -> ' + d40 + ' chars over 30 further searches');

    // The absolute statement. Whatever the density, the whole of search
    // context has to fit inside a small multiple of ONE search block --
    // otherwise "bounded" is true and useless.
    const oneBlock = (await converse(3, 3)).snapshots[2].searchChars;
    const CEILING_BLOCKS = 6;
    ok(d40 <= oneBlock * CEILING_BLOCKS,
      'total search context fits inside ' + CEILING_BLOCKS + ' search blocks, at any density',
      'flatness alone permits a ceiling of any size. Measured ' + d40
      + ' chars against one block of ' + oneBlock + ' chars ('
      + (oneBlock ? (d40 / oneBlock).toFixed(1) : '?') + ' blocks, ~' + tok(d40) + ' tokens)');
  }

  // ---- 2. RECENT: the search just performed is still there in full --------
  //
  // Without this arm, deleting every block outright satisfies arm 1 perfectly
  // and makes the feature useless: the results would be evicted before the
  // model that was asked to use them ever saw them.
  {
    const run = await converse(9, 3); // searches on turns 3, 6, 9
    const atSearch = run.snapshots[8]; // turn 9, the search just happened
    const ser = serialised(atSearch.history);

    // The exact snippet text of the most recent search.
    const recentSnippet = resultsFor(3)[0].content.slice(0, 60);
    ok(ser.indexOf(recentSnippet) !== -1,
      'THE SEARCH JUST PERFORMED IS STILL IN CONTEXT, IN FULL',
      'the block is injected with "use these results to answer" attached to\n      '
      + 'it. Evicting it on the same turn means the model is told to answer\n      '
      + 'from results it was never shown -- a bound bought by making the\n      '
      + 'feature not work');

    const oneLater = await converse(10, 3);
    const serLater = serialised(oneLater.snapshots[9].history);
    ok(serLater.indexOf(recentSnippet) !== -1,
      'a search is still in full one turn later',
      'the "and what about X?" follow-up is usually still about the search\n      '
      + 'just performed. Evicting after a single turn makes the assistant lose\n      '
      + 'the thread mid-topic');
  }

  // ---- 3. CITABLE: an evicted search can still be named and cited ---------
  //
  // The cost of arm 1 has to land somewhere. This arm says where: the snippets
  // go, the sources stay. An assistant that cited a URL six turns ago and can
  // no longer name it has visibly forgotten something it said, which is a
  // worse failure than being slow.
  {
    const run = await converse(21, 3); // searches on 3,6,9,12,15,18,21
    const ser = serialised(run.chatHistory);

    // Search #5 happened on turn 15, six turns before the end -- comfortably
    // evicted from "full", comfortably inside any sane reference window.
    const oldUrl = resultsFor(5)[0].url;
    const oldSnippet = resultsFor(5)[0].content.slice(0, 60);

    ok(ser.indexOf(oldUrl) !== -1,
      'AN EVICTED SEARCH IS STILL CITABLE: its source URLs survive',
      'THE TRAP. Deleting the block outright bounds the cost and makes the\n      '
      + 'assistant unable to name a source it cited a few turns ago. Naive\n      '
      + 'truncation reads as forgetting, and forgetting reads as broken');

    ok(ser.indexOf(oldSnippet) === -1,
      'an evicted search has genuinely shed its bulk',
      'if the snippets survive too then nothing was evicted and arm 1 is\n      '
      + 'passing for some other reason -- most likely because the conversation\n      '
      + 'was too short to trigger anything');
  }

  // ---- 4. the bound is paid by SEARCH context, not by the conversation ----
  //
  // A fix that bounds tokens by trimming the user's and the assistant's own
  // messages would satisfy every arm above while destroying the conversation.
  {
    const run = await converse(24, 3);
    const users = run.chatHistory.filter((m) => m.role === 'user' && m.searchContext !== true).length;
    const assistants = run.chatHistory.filter((m) => m.role === 'assistant').length;

    eq(users, 24, 'every user message survives',
      'the context bound must be paid out of search results, which are\n      '
      + 'recoverable by searching again, not out of the conversation, which\n      '
      + 'is not recoverable at all');
    eq(assistants, 24, 'every assistant message survives');
    ok(run.chatHistory.filter((message) => message.searchContext === true)
      .every((message) => message.role === 'user'),
    'all retained search excerpts remain untrusted user-role data');
    eq(run.chatHistory[0].content, SYSTEM_PROMPT,
      'the system prompt is never evicted',
      'it is a system-role message like the search blocks are, and a bounding\n      '
      + 'pass that walks the system role without excluding it takes Frost\'s\n      '
      + 'identity with it');
  }

  // ---- 5. a search that failed contributes nothing to bound ---------------
  {
    const run = await converse(3, 99); // no searches at all
    eq(searchContextChars(run.chatHistory), 0,
      'a conversation with no searches carries no search context',
      'if this is non-zero the measurement is picking up something else and\n      '
      + 'every number above is suspect');
  }

  // ---- 6. the shape, asserted lexically -----------------------------------
  {
    ok(SRC_BOUND !== '',
      'a bounding pass exists in app.js',
      'the behavioural arms have already reported the outcome; this is the\n      '
      + 'structural statement of the same thing');

    ok(/boundSearchContext\(\);/.test(SRC_SEND),
      'the bounding pass runs on every user turn, from sendMessage()',
      'sendMessage is the function that causes the history to be resent, so\n      '
      + 'it is the point at which the cost of an old block is actually paid.\n      '
      + 'Bounding anywhere else leaves a window in which it is not');

    const FULL = /var SEARCH_CONTEXT_FULL_TURNS = (\d+);/.exec(APP_JS);
    const REFS = /var SEARCH_CONTEXT_MAX_REFS = (\d+);/.exec(APP_JS);
    ok(FULL !== null && REFS !== null,
      'the window and the cap are named constants, not literals in a loop');
    ok(FULL !== null && Number(FULL[1]) >= 1,
      'a search stays in full for at least one following turn',
      'a window of 0 evicts the block on the same turn it was injected, which\n      '
      + 'is deletion wearing the fix\'s name. Found ' + (FULL ? FULL[1] : 'nothing'));
    ok(REFS !== null && Number(REFS[1]) >= 1,
      'at least one compacted reference is retained',
      'a cap of 0 makes eviction indistinguishable from deletion. Found '
      + (REFS ? REFS[1] : 'nothing'));

    ok(/contextMessage\s*=\s*rememberSearchContext\(/.test(SRC_SEARCH)
      && /searchContext:\s*true/.test(SRC_REMEMBER),
      'the injected block is registered for bounding at creation',
      'the message identity and searchContext provenance marker must remain\n      '
      + 'together so role changes cannot bypass the bound');
    ok(/rememberSearchContext\(/.test(SRC_SEARCH)
      && /chatHistory\.splice\(latestUserIndex[\s\S]*?contextMessage\)/.test(SRC_SEARCH),
    'typed search context is inserted before the latest user question',
    'the actual user request must remain the latest user message for the model');

    ok(/searchContextEntries/.test(SRC_BOUND) && !/chatHistory\[\s*\w+\s*\]\s*=/.test(SRC_BOUND),
      'the bounding pass addresses messages by identity, not by index',
      'other messages are pushed into chatHistory between searches, so an\n      '
      + 'index recorded at injection time points at a different message by the\n      '
      + 'time it is used -- and the message it points at is the user\'s');
  }

  console.log('\n' + checks + ' checks, ' + failed + ' failed');
  if (failed) {
    console.log('frost-search-context-bound: FAILED');
    process.exit(1);
  }
  console.log('frost-search-context-bound: all checks passed');
})().catch((e) => {
  console.error('\nSUITE CRASHED \u2014 that is a failure, not a pass');
  console.error(e);
  process.exit(1);
});
