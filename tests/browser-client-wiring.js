'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'browser-worker/worker.js'), 'utf8');
const voice = fs.readFileSync(path.join(root, 'public/js/frost/VoiceController.js'), 'utf8');
let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nbrowser task client wiring');

check('browser intent is narrow and leaves ordinary questions and search alone', () => {
  const match = app.match(/function isExplicitBrowserTask\(text\) \{([\s\S]*?)\n      \}/);
  assert.ok(match, 'isExplicitBrowserTask was not found');
  const context = {};
  vm.runInNewContext(`this.detect = function isExplicitBrowserTask(text) {${match[1]}\n}`, context);
  assert.strictEqual(context.detect('Browser: visit https://example.com'), true);
  assert.strictEqual(context.detect('Browse the web and open the example website'), true);
  assert.strictEqual(context.detect('Click submit on the website'), true);
  assert.strictEqual(context.detect('What is the weather tomorrow?'), false);
  assert.strictEqual(context.detect('Search the web for recent AI news'), false);
  assert.strictEqual(context.detect('Use LOCAL and turn on MCP'), false);
  for (const prompt of [
    'Open a Google website and search for something cool.',
    'Can you actually open up a browser to Google.com?',
    'Now I would like you to launch BrowserTask to browse to google.com',
    'Please open google.com',
    'Could you please visit https://example.com?',
    '/browse example.com',
    'Start the browser task',
  ]) assert.strictEqual(context.detect(prompt), true, prompt);
  for (const prompt of [
    'Explain how to open a browser',
    'Do not open google.com',
    'Can you explain how to open a website?',
    'Open the settings',
    'What does launch BrowserTask mean?',
  ]) assert.strictEqual(context.detect(prompt), false, prompt);
});

check('actual typed dispatcher chooses exactly one browser, search, or chat route', () => {
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  const send = app.match(/function sendMessage\(\) \{[\s\S]*?\n      \}/)[0];
  for (const search of [false, true]) {
    for (const [text, browser] of [
      ['Open a Google website and search for something cool.', true],
      ['Can you actually open up a browser to Google.com?', true],
      ['Now I would like you to launch BrowserTask to browse to google.com', true],
      ['Search the web for recent AI news', false],
      ['What is the weather tomorrow?', false],
    ]) {
      const calls = [];
      vm.runInNewContext(`${detect}\n${send}\nsendMessage();`, {
        inputEl: { value: text, style: {} }, isStreaming: false, isSearchEnabled: search,
        currentProvider: 'local', interactionMode: 'direct',
        appendMessage() {}, chatHistory: [], boundSearchContext() {},
        persistDurableMessage() {},
        canContinueBrowserTask: () => false,
        isBrowserFollowUp: () => false,
        continueBrowserTask: value => calls.push(['follow-up', value]),
        doAgentTask: value => calls.push(['agent', value]),
        startBrowserTask: value => calls.push(['browser', value]),
        doSearchThenChat: value => calls.push(['search', value]),
        doChat: () => calls.push(['chat']),
      });
      assert.deepStrictEqual(calls, browser ? [['browser', text]] : search ? [['search', text]] : [['chat']]);
    }
  }
});

check('browser dispatch is a separate branch before agent, search, and chat routes', () => {
  assert.match(app, /if \(canContinueBrowserTask\(\) && isBrowserFollowUp\(text\)\) \{\s*continueBrowserTask\(text\);\s*\} else if \(isExplicitBrowserTask\(text\)\) \{\s*startBrowserTask\(text\);\s*\} else if \(interactionMode === 'agent'\) \{\s*doAgentTask\(text\);/);
  assert.match(app, /fetch\('\/api\/ai\/chat'[\s\S]*?mcp:\s*isMcpEnabled,[\s\S]*?capabilityProfiles:\s*isMcpEnabled/);
});

check('voice bridge launches explicit tasks and keeps follow-ups on the active browser', () => {
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  const followUp = app.match(/function isBrowserFollowUp\(text\) \{[\s\S]*?\n      \}/)[0];
  const bridge = app.match(/window\._frostTryBrowserTask = function\(text\) \{[\s\S]*?\n      \};/);
  assert.ok(bridge, 'shared browser dispatcher must be exported from the app scope');
  const calls = [];
  const task = Promise.resolve();
  const context = {
    window: {},
    startBrowserTask: text => { calls.push(['start', text]); return task; },
    continueBrowserTask: text => { calls.push(['follow-up', text]); return task; },
    canContinueBrowserTask: () => false,
  };
  vm.runInNewContext(`${detect}\n${followUp}\n${bridge[0]}`, context);
  assert.strictEqual(context.window._frostTryBrowserTask('Open google.com'), task);
  assert.strictEqual(context.window._frostTryBrowserTask('Search the web for recent AI news'), null);
  context.canContinueBrowserTask = () => true;
  assert.strictEqual(context.window._frostTryBrowserTask('Click the first result'), task);
  assert.strictEqual(context.window._frostTryBrowserTask('What is the weather tomorrow?'), null);
  assert.strictEqual(context.window._frostTryBrowserTask('Stop talking about the browser'), null);
  assert.deepStrictEqual(calls, [
    ['start', 'Open google.com'],
    ['follow-up', 'Click the first result'],
  ]);
  const frost = fs.readFileSync(path.join(root, 'public/js/frost/Frost.js'), 'utf8');
  assert.match(frost, /tryBrowserTask: \(text\) => window\._frostTryBrowserTask \? window\._frostTryBrowserTask\(text\) : null/);
});

check('floating console provides pause, stop, takeover, minimize and close', () => {
  for (const action of ['pause', 'takeover', 'minimize', 'stop', 'close']) {
    assert.match(app, new RegExp(`control\\('[^']+', '${action}'\\)`), action);
  }
  assert.match(app, /data-browser-approval/);
  assert.match(app, /Approve once/);
  assert.match(app, /browserTaskImage\.addEventListener\('click'/);
  assert.match(app, /header\.addEventListener\('pointerdown'/);
  assert.match(app, /header\.addEventListener\('keydown'/);
  assert.match(app, /window\.confirm\('Stop this browser task\?'\)/);
  assert.match(app, /window\.confirm\('Stop this browser task and close the browser window\?'\)/);
});

check('every browser mutation carries CSRF and task ids are encoded', () => {
  assert.match(app, /'X-CSRF-Token': window\.snfxCsrfToken/);
  assert.match(app, /encodeURIComponent\(activeBrowserTask\.id\)/);
});

check('browser sessions remain open for follow-up instructions', () => {
  assert.match(worker, /job\.status = 'awaiting_followup'/);
  assert.match(worker, /operation === 'follow-up'/);
  assert.match(worker, /job\.controlVersion \+= 1/);
  assert.match(app, /canContinueBrowserTask\(\) && isBrowserFollowUp\(text\)[\s\S]*?continueBrowserTask\(text\)/);
  assert.match(worker, /job\.takeover \|\| job\.pendingApproval/);
});

check('browser console becomes a full-screen mobile surface', () => {
  assert.match(css, /@media \(max-width: 700px\)[^]*?\.frost-browser-console\s*\{[^}]*inset:\s*0/);
  assert.match(css, /\.frost-browser-console-controls button\s*\{[^}]*min-height:\s*44px/);
});

check('console layer clears both Frost surfaces and minimized console releases page space', () => {
  const frostCss = fs.readFileSync(path.join(root, 'public/ui/styles/frost-command-center.css'), 'utf8');
  const layer = Number(css.match(/\.frost-browser-console\s*\{[^}]*z-index:\s*(\d+)/)[1]);
  assert.ok(layer > Number(frostCss.match(/\.frost-cc-surface\s*\{[^}]*z-index:\s*(\d+)/)[1]));
  assert.ok(layer > Number(css.match(/\.frost-panel\s*\{[^}]*z-index:\s*(\d+)/)[1]));
  assert.match(css, /\.frost-browser-console\.is-minimized\s*\{[^}]*bottom:\s*auto/);
});

check('manual takeover invalidates model actions planned from stale snapshots', () => {
  assert.match(worker, /const controlVersion = job\.controlVersion;\s*const action = await plan\(job, current\);\s*await waitIfPaused\(job\);\s*if \(job\.controlVersion !== controlVersion\) continue;/);
  assert.match(worker, /job\.controlVersion \+= 1;\s*addEvent\(job, 'manual-action'/);
});

check('logout tears down the private Frost surface and releases voice resources', () => {
  assert.match(app, /function teardownFrostWidget\(\)/);
  assert.match(app, /window\.Frost\.voiceController\.dismiss\(\)/);
  assert.match(app, /\.frost-orb, \.frost-mute-btn, \.frost-panel, \.frost-browser-task-panel/);
  assert.match(app, /else teardownFrostWidget\(\)/);
});

async function checkVoiceDispatch() {
  const method = voice.match(/^ {2}async _doChat\([^]*?^ {2}\}$/m);
  assert.ok(method, 'actual voice dispatcher must be exercised');
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  for (const text of ['Open a Google website and search for something cool.', 'What is the weather tomorrow?']) {
    const calls = [];
    const controller = {
      tryBrowserTask: null,
      config: {}, chatHistory: [], conversationActive: true,
      _setState() {}, _setStates() {}, resumeListening() { calls.push('listen'); },
      async _fetchWithRetry() {
        calls.push('chat');
        return { ok: true, body: { getReader: () => ({ read: async () => ({ done: true }) }) } };
      },
      _createStreamingSpeech: () => ({ finish: async () => {}, feed() {} }),
      isMcpEnabled: () => false, onResponseComplete() {},
      onError: message => { throw new Error(message); },
    };
    const context = {
      controller, console, TextDecoder, CHAT_TIMEOUT_MS: 1000,
      window: { FrostChatStream: { createChatStreamParser: () => ({ push() {}, finish() {} }) } },
      explicitVoiceChatProvider: () => '',
      recordVoiceActivity() {}, voiceChatFailureMessage: error => error.message,
      startBrowserTask: async () => { calls.push('browser'); },
    };
    vm.runInNewContext(`${detect}
      controller.tryBrowserTask = text => isExplicitBrowserTask(text) ? startBrowserTask(text) : null;
      controller._doChat = ({${method[0]}})._doChat;`, context);
    await controller._doChat(text);
    assert.deepStrictEqual(calls, text.startsWith('Open') ? ['browser', 'listen'] : ['chat']);
  }
  checks++;
  console.log('  ok  actual voice dispatcher shares browser intent without duplicate chat dispatch');
  console.log(`\n  ${checks} checks passed\n`);
}
checkVoiceDispatch().catch(error => { console.error(error); process.exitCode = 1; });
