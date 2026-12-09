'use strict';

// One search, one chat turn. Ever.
//
// THE DEFECT
//
// doSearchThenChat() was `.then(onOk).catch(onErr)` with BOTH handlers ending
// in doChat(). The .catch was attached to the chain INCLUDING the .then, so a
// synchronous throw inside doChat() propagated out of the success handler and
// ran the failure handler, which called doChat() again. Two POSTs to
// /api/ai/chat, two assistant bubbles, two `frost-response` events -- and
// because Frost.js listens for `frost-response` and speaks it, two spoken
// answers. That is the same shape as the duplicate-audio defect fixed in
// 5.17.x, reached from the search path instead of the TTS path.
//
// WHAT THE MECHANISM ACTUALLY IS, MEASURED
//
// The mechanism is narrower than the code shape suggests, and the difference
// decides what this suite has to assert. Counting dispatches through the
// shipped shape, before the fix:
//
//   throw in renderSearchResults()   -> 1 dispatch, surface says SEARCH FAILED
//   throw in the results forEach     -> 1 dispatch, surface says SEARCH FAILED
//   synchronous throw inside doChat()-> 2 dispatches            <== the double
//
// So the two throw sites inside the success handler do NOT double dispatch --
// they run before doChat() is reached, so only the .catch calls it. What they
// do instead is report a search that SUCCEEDED as a search that FAILED,
// because the only handler that can catch them is the one that owns that
// message. Two different defects from one code shape. Both are asserted here;
// neither is assumed to imply the other.
//
// WHY THE GUARD IS NOT `isStreaming`
//
// doSearchThenChat() sets isStreaming = true before the search even starts, so
// it is already true when the legitimate post-search doChat() runs. A guard on
// isStreaming would block exactly the dispatch we want and turn a
// double-dispatch bug into a no-dispatch bug. That arm is asserted explicitly,
// because a guard that is merely "safe" by being too strict is not a fix.
//
// HOW IT IS TESTED
//
// The SHIPPED source of doSearchThenChat, doChat and endChatTurn is lifted out
// of public/js/app.js by regex and executed in a vm sandbox against fakes --
// the same idiom tests/tts-provider-health.js uses to execute the real
// getTtsRoute(). Asserting on a copy of the logic would pass forever after the
// original changed. doChatInner is faked, so the real guard in the real doChat
// is what decides whether a dispatch happens.
//
// Run: node tests/search-dispatch-once.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Source under test. Overridable so the mutation harness can point this suite
// at a mutated COPY in a temp directory instead of editing tracked source --
// the same discipline voice-turn-state-and-chunk-spacing.mutations.js uses,
// and the reason that harness is safe to run in CI while the older ones are
// not. A harness that rewrites public/js/app.js in place would leave the tree
// corrupted if it crashed between mutate and revert.
const APP_JS_PATH = process.env.SEARCH_DISPATCH_SRC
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

console.log('search-dispatch-once');

// ---------------------------------------------------------------------------
// Lift the shipped functions
// ---------------------------------------------------------------------------
// Anchored on the exact indentation they carry inside buildFrostWidget's IIFE.
// A function that moves or is re-indented fails to lift, and a failure to lift
// is reported as a failure rather than silently testing nothing.

function lift(name, signature) {
  const re = new RegExp(
    '^      function ' + signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
    ' \\{[^]*?^      \\}$', 'm');
  const m = re.exec(APP_JS);
  ok(m !== null, 'lifted ' + name + '() out of the shipped app.js',
    'the anchor no longer matches -- this suite would otherwise test a fiction');
  return m ? m[0] : 'function ' + name + '() { throw new Error("not lifted"); }';
}

const SRC_SEARCH = lift('doSearchThenChat', 'doSearchThenChat(query)');
const SRC_DOCHAT = lift('doChat', 'doChat(signal, voiceOptions)');
const SRC_ENDTURN = lift('endChatTurn', 'endChatTurn(turn, keepMonitor)');
const SRC_BEGINTURN = lift('beginClientTurn', 'beginClientTurn(cancel, signal, voiceInput)');
// The search fetch is wrapped in a deadline, so the helper that wraps it is
// part of the path under test and is lifted too rather than faked. Faking it
// would put a stub between this suite and the dispatch it counts, and the
// dispatch is the entire subject. tests/frost-search-deadline.js is where the
// deadline's own behaviour is asserted; here it just has to be the real thing.
const SRC_TIMEOUT_ERR = lift('searchTimeoutError', 'searchTimeoutError(url, timeoutMs)');
const SRC_DEADLINE = lift('searchJsonWithDeadline', 'searchJsonWithDeadline(url, options, timeoutMs)');
const SRC_FAIL_SURFACE = lift('searchFailureSurface', 'searchFailureSurface(err)');
// Registration of the injected block for later context bounding. Lifted, not
// stubbed: if the shipped registration throws, doSearchThenChat's own
// try/catch swallows it and every healthy search is quietly downgraded to
// "couldn't read the web results" -- which is precisely the misreported
// success this suite exists to prevent.
const SRC_COMPACT_REF = lift('compactSearchReference', 'compactSearchReference(query, results)');
const SRC_REMEMBER = lift('rememberSearchContext', 'rememberSearchContext(query, results, fullContent)');
const SRC_CTX_CONSTS = (APP_JS.match(/^      var SEARCH_(?:CONTEXT|REF)_[A-Z_]+ = \d+;$/gm) || []).join('\n');

// ---------------------------------------------------------------------------
// The sandbox
// ---------------------------------------------------------------------------

function makeEl() {
  return {
    className: '', _html: '', _text: '',
    set innerHTML(v) { this._html = String(v); this._text = String(v); },
    get innerHTML() { return this._html; },
    set textContent(v) { this._text = String(v); this._html = String(v); },
    get textContent() { return this._text; },
    appendChild() {}, scrollTop: 0, scrollHeight: 0,
  };
}

// opts.searchOutcome : 'ok' | 'reject' | 'badjson'
// opts.throwIn       : null | 'render' | 'forEach' | 'doChatInner'
// opts.throwOnce     : only throw the first time (doChatInner)
function run(opts) {
  const o = opts || {};
  const state = {
    dispatches: 0,
    surfaced: null,
    chatHistory: [{ role: 'user', content: 'q' }],
    errorBubbles: [],
  };
  const searchDiv = makeEl();

  const results = [{ title: 't', url: 'https://e.test', content: 'c' }];

  const sandbox = {
    console: { log() {}, error() {} },
    performance: { now: () => 0 },
    JSON,
    Promise,
    Error,
    // The deadline helper needs a clock and a controller. Real ones: nothing
    // in THIS suite hangs, so the timer never fires, and the assertions here
    // are about dispatch counts rather than about time.
    setTimeout,
    clearTimeout,
    AbortController,
    SEARCH_DEADLINE_MS: 10000,
    // ---- fakes the lifted code closes over ----
    isStreaming: false,
    historyClearGeneration: 0,
    chatInFlight: false,
    activeClientTurn: null,
    clientTurnGeneration: 0,
    syncStopResponseControl() {},
    window: {},
    sendBtn: { disabled: false },
    messagesEl: makeEl(),
    chatHistory: state.chatHistory,
    searchContextEntries: [],
    document: { createElement: () => searchDiv },
    recordActivity() {},
    hideTyping() {},
    appendMessage(role, content) { state.errorBubbles.push(String(content)); },
    chatFailureMessage() { return 'GENERIC FAILURE BUBBLE'; },
    renderSearchResults() {
      if (o.throwIn === 'render') throw new Error('malformed third-party title');
      return '<ol>results</ol>';
    },
    fetch() {
      if (o.searchOutcome === 'reject') return Promise.reject(new Error('network'));
      return Promise.resolve({
        json: () => Promise.resolve(
          o.searchOutcome === 'badjson'
            ? { results: { forEach() { throw new Error('not an array'); } , length: 1 } }
            : { results: results }),
      });
    },
    // The real doChat's guard decides whether this ever runs.
    doChatInner() {
      state.dispatches++;
      if (o.throwIn === 'doChatInner' && (!o.throwOnce || state.dispatches === 1)) {
        throw new Error('synchronous throw in the doChat prologue');
      }
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  vm.runInContext(
    SRC_CTX_CONSTS + '\n'
    + SRC_BEGINTURN + '\n' + SRC_ENDTURN + '\n' + SRC_DOCHAT + '\n' + SRC_TIMEOUT_ERR + '\n'
    + SRC_DEADLINE + '\n' + SRC_FAIL_SURFACE + '\n'
    + SRC_COMPACT_REF + '\n' + SRC_REMEMBER + '\n' + SRC_SEARCH + '\n', sandbox);

  // forEach-throw is injected by making results.forEach throw, which is what a
  // malformed payload does in the shipped code.
  if (o.throwIn === 'forEach') {
    results.forEach = function () { throw new Error('forEach over bad data'); };
  }

  return Promise.resolve(vm.runInContext('doSearchThenChat("q")', sandbox))
    .then(() => new Promise((r) => setImmediate(r)))
    .then(() => new Promise((r) => setImmediate(r)))
    .then(() => new Promise((r) => setImmediate(r)))
    .then(() => ({
      dispatches: state.dispatches,
      surfaced: searchDiv.textContent,
      errorBubbles: state.errorBubbles,
      isStreaming: vm.runInContext('isStreaming', sandbox),
      chatInFlight: vm.runInContext('chatInFlight', sandbox),
      sendDisabled: vm.runInContext('sendBtn.disabled', sandbox),
      historyLen: state.chatHistory.length,
      searchRole: state.chatHistory.find(message => message.searchContext)?.role || null,
      searchIndex: state.chatHistory.findIndex(message => message.searchContext),
      latestUserIndex: state.chatHistory.map(message => message.role).lastIndexOf('user'),
    }));
}

const SEARCH_FAILED = 'Search failed';

// ---------------------------------------------------------------------------
(async function main() {

  // ---- 1. exactly one dispatch, on every path ----------------------------
  {
    const r = await run({ searchOutcome: 'ok' });
    eq(r.dispatches, 1, 'happy path dispatches the chat turn exactly once',
      'the whole point of the search path is that it ends in one chat turn');
    ok(r.historyLen === 2, 'the search context was added alongside the user turn',
      'the results were fetched and rendered but never reached the model');
    eq(r.searchRole, 'user', 'search snippets use an unprivileged message role',
      'third-party text must not be placed in a system message');
    ok(r.searchIndex >= 0 && r.searchIndex < r.latestUserIndex,
      'the actual question remains the latest user message',
      'search excerpts must precede, not replace or follow, the user question');
  }

  {
    const r = await run({ searchOutcome: 'reject' });
    eq(r.dispatches, 1, 'a REJECTED search still dispatches exactly once',
      'the user asked a question; a dead search engine must not cost them the turn');
    ok(r.surfaced.indexOf(SEARCH_FAILED) !== -1,
      'a rejected search still RENDERS the search-failure message',
      'the fix must not become "swallow the error and dispatch once" -- the\n      '
      + 'user has to be told the answer has no web context behind it');
  }

  // ---- 2. THE DOUBLE DISPATCH, killed -------------------------------------
  {
    const r = await run({ searchOutcome: 'ok', throwIn: 'doChatInner', throwOnce: true });
    eq(r.dispatches, 1,
      'a synchronous throw inside doChat dispatches ONCE, not twice',
      'THIS IS THE BUG. Before the fix the throw escaped the success handler,\n      '
      + 'ran the failure handler, and called doChat() a second time -- two POSTs,\n      '
      + 'two bubbles, two frost-response events, two spoken answers');
  }

  {
    const r = await run({ searchOutcome: 'ok', throwIn: 'doChatInner', throwOnce: false });
    eq(r.dispatches, 1,
      'a doChat that throws on EVERY call still dispatches only once',
      'the always-throwing variant is what produced an unhandled rejection');
    ok(r.chatInFlight === false && r.isStreaming === false && r.sendDisabled === false,
      'a synchronous throw releases the turn instead of wedging the composer',
      'closing the double dispatch must not trade it for a permanently\n      '
      + 'disabled send button -- the guard has to be cleared on this path too');
    ok(r.errorBubbles.length === 1,
      'the synchronous failure surfaces exactly one bubble to the user');
  }

  // ---- 3. a RENDER failure is not a SEARCH failure ------------------------
  //
  // Measured: these throw sites never double-dispatched. They mislabelled.
  {
    const r = await run({ searchOutcome: 'ok', throwIn: 'render' });
    eq(r.dispatches, 1, 'a throw in renderSearchResults dispatches exactly once',
      'this site was never the double-dispatch mechanism; it must stay single');
    ok(r.surfaced.indexOf(SEARCH_FAILED) === -1,
      'a RENDERING failure is NOT reported as a SEARCH failure',
      'the search succeeded. Saying it failed is the lie the old .catch told,\n      '
      + 'and it sends the owner to debug SearXNG for a bad <title>');
    ok(r.surfaced.length > 0,
      'a rendering failure still says something to the user',
      'silently answering without web context is the other way to be dishonest');
  }

  {
    const r = await run({ searchOutcome: 'badjson', throwIn: 'forEach' });
    eq(r.dispatches, 1, 'a throw in the results forEach dispatches exactly once');
    ok(r.surfaced.indexOf(SEARCH_FAILED) === -1,
      'a malformed results payload is not reported as a search failure either');
  }

  // ---- 4. the guard is real, and it is not too strict ---------------------
  {
    // doSearchThenChat sets isStreaming = true at its top, BEFORE the search.
    // If the guard were on isStreaming, the happy path above would have
    // dispatched zero times. Assert the precondition explicitly so the reason
    // that test passes is visible rather than incidental.
    ok(/function doSearchThenChat\(query\) \{\s*var clearGeneration = historyClearGeneration;\s*isStreaming = true;/.test(SRC_SEARCH),
      'doSearchThenChat still sets isStreaming BEFORE dispatching',
      'if this stops being true, the "guard is not isStreaming" argument below\n      '
      + 'stops being load-bearing and this suite gets weaker without failing');

    ok(/if \(chatInFlight\) \{[\s\S]*?return;[\s\S]*?\}/.test(SRC_DOCHAT),
      'doChat carries a re-entrancy guard of its own',
      'sendMessage() checked isStreaming, but nothing else did -- every other\n      '
      + 'call site could start a turn on top of a live one');

    ok(!/if \(isStreaming\) return;/.test(SRC_DOCHAT),
      'the guard is NOT isStreaming',
      'isStreaming is already true when the legitimate post-search dispatch\n      '
      + 'runs, so guarding on it converts a double dispatch into NO dispatch');

    // THE SHAPE HAS TO CARRY ITS OWN WEIGHT.
    //
    // Found by the mutation harness, and it is the reason that harness exists.
    // Restoring the ORIGINAL .then().catch() shape -- doChat() inside both
    // handlers, .catch attached to the chain including the .then -- SURVIVED
    // every behavioural test above, because the chatInFlight guard refuses the
    // second dispatch on its own. Belt and braces working as intended, and
    // exactly why neither belt nor braces is individually observable while the
    // other holds.
    //
    // That is not acceptable for a defence in depth: if the guard is ever
    // weakened or scoped differently, the promise shape has to still be there,
    // and nothing would have told us it had silently reverted. So the shape is
    // asserted lexically, the same way the single-flight suite matches on the
    // fetch being INSIDE the queued task rather than merely present nearby.
    // The parameter list is `(err)` now, not `()`: the failure handler has to
    // read the rejection to tell OUR expired deadline from a transport
    // failure, because those two are different things to tell the user. The
    // load-bearing part of this assertion is the `}, function` -- the handler
    // being the SECOND ARGUMENT rather than a chained .catch -- so the
    // parameter is matched loosely and the position strictly.
    ok(/\}, function\([A-Za-z_$][\w$]*\) \{|\}, function\(\) \{/.test(SRC_SEARCH),
      'the failure handler is the SECOND ARGUMENT to .then, not a .catch',
      'a .catch attached after the success handler also catches throws FROM\n      '
      + 'it, which is the entire mechanism of the double dispatch');

    ok(/\.then\(function\(\) \{ if \(clearGeneration === historyClearGeneration\) doChat\(\); \}\);/.test(SRC_SEARCH),
      'dispatch happens in a TERMINAL .then, after both handlers have settled',
      'lifting it out of the handlers is what makes "exactly once" structural\n      '
      + 'rather than a property of how the handlers happen to be written');

    // The handlers themselves must be dispatch-free. Counting is the check:
    // exactly one doChat() call may appear in the whole function, and the
    // assertion above has already established where it is.
    //
    // Comments are stripped first. The long block above this function explains
    // the bug and therefore says "doChat()" five times; counting raw text
    // scored 6 and went red on clean source. Caught by this suite's own
    // mutation control, which is the argument for having one.
    const codeOnly = SRC_SEARCH.replace(/^\s*\/\/.*$/gm, '');
    const dispatchSites = (codeOnly.match(/doChat\(\)/g) || []).length;
    ok(dispatchSites === 1,
      'doChat() appears exactly ONCE in doSearchThenChat',
      `found ${dispatchSites} call sites; a handler that dispatches is the bug,\n      `
      + 'and two dispatch sites is the bug regardless of what the guard does');
  }

  // ---- 5. the guard releases, so a second turn is still possible ----------
  {
    const counter = { n: 0 };
    const sandbox = {
      console: { log() {}, error() {} },
      isStreaming: false, chatInFlight: false, activeClientTurn: null,
      clientTurnGeneration: 0, syncStopResponseControl() {},
      AbortController, window: {},
      sendBtn: { disabled: false },
      hideTyping() {}, appendMessage() {}, chatFailureMessage() { return ''; },
      doChatInner() { counter.n++; },
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(SRC_BEGINTURN + '\n' + SRC_ENDTURN + '\n' + SRC_DOCHAT + '\n', sandbox);

    vm.runInContext('doChat()', sandbox);
    eq(counter.n, 1, 'the first turn dispatches');

    vm.runInContext('doChat()', sandbox);
    eq(counter.n, 1,
      're-entering while a turn is in flight is refused',
      'this is the guard doing its job');

    vm.runInContext('endChatTurn()', sandbox);
    vm.runInContext('doChat()', sandbox);
    eq(counter.n, 2,
      'a NEW turn after the previous one ended is allowed',
      'A GUARD THAT NEVER RELEASES IS NOT A FIX, IT IS A WEDGE. This is the\n      '
      + '"too aggressive" arm: difference alone is satisfied by failure, so the\n      '
      + 'suite must also prove the legitimate case still works');
  }

  // ---- 6. every turn-end path clears the guard ----------------------------
  {
    // The guard is only safe if it is cleared everywhere isStreaming is. Three
    // sites were open-coded before; a fourth condition to clear is exactly how
    // one gets missed, so assert the teardown is centralised rather than
    // trusting that it was.
    const inner = APP_JS.slice(APP_JS.indexOf('      function doChatInner(turn, controller, voiceOptions) {'));
    const strayClears = (inner.match(/isStreaming = false;/g) || []).length;
    eq(strayClears, 0,
      'no open-coded `isStreaming = false` survives inside the chat turn',
      'every turn-end path must go through endChatTurn(), or chatInFlight is\n      '
      + 'left set on the path that forgot it and the composer never recovers');

    ok(/chatInFlight = false;/.test(SRC_ENDTURN)
      && /isStreaming = false;/.test(SRC_ENDTURN)
      && /sendBtn\.disabled = false;/.test(SRC_ENDTURN),
      'endChatTurn() clears all three pieces of turn state together',
      'they are one fact -- "the turn is over" -- and splitting them is what\n      '
      + 'let them drift apart in the first place');
  }

  console.log('\n' + checks + ' checks, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
  else console.log('search-dispatch-once: all checks passed');
})().catch((err) => {
  console.error('\nSUITE CRASHED — that is a failure, not a pass');
  console.error(err && err.stack || err);
  process.exitCode = 1;
});
