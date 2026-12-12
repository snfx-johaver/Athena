'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'browser-worker/worker.js'), 'utf8');
const taskFlow = fs.readFileSync(path.join(root, 'browser-worker/taskFlow.js'), 'utf8');
const voice = fs.readFileSync(path.join(root, 'public/js/frost/VoiceController.js'), 'utf8');
const frost = fs.readFileSync(path.join(root, 'public/js/frost/Frost.js'), 'utf8');
const architecture = fs.readFileSync(path.join(root, 'public/apps/architecture/architecture.js'), 'utf8');
const architectureCss = fs.readFileSync(path.join(root, 'public/apps/architecture/architecture.css'), 'utf8');
const requestFlow = fs.readFileSync(path.join(root, 'public/js/frost/requestFlowWidget.js'), 'utf8');
const widgetContextSource = fs.readFileSync(path.join(root, 'public/js/frost/widgetContext.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const delegationHelpers = ['explicitAgentTaskIntent', 'explicitAgentTaskId', 'isExplicitAgentDelegation']
  .map(name => app.match(new RegExp(`function ${name}\\(text\\) \\{[\\s\\S]*?\\n      \\}`))[0]).join('\n');
const handoffSubmission = app.match(/function beginHandoffChatSubmission\(\) \{[\s\S]*?\n      \}/);
assert.ok(handoffSubmission, 'execute the actual shared handoff submission dependency');
const persona = require('../public/js/frost/persona');
const sourcePolicy = require('../public/js/frost/sourcePolicy');
const personaPrelude = 'globalThis.window = globalThis.window || {}; '
  + fs.readFileSync(path.join(root, 'public/js/frost/persona.js'), 'utf8')
  + '\nwindow.FrostPersona = globalThis.FrostPersona;\n'
  + fs.readFileSync(path.join(root, 'public/js/frost/sourcePolicy.js'), 'utf8')
  + '\nwindow.FrostSourcePolicy = globalThis.FrostSourcePolicy;\n'
  + handoffSubmission[0] + '\n'
  + 'window.dispatchEvent = window.dispatchEvent || function() {};\n'
  + 'function tryNativeBrowserNavigation() { return null; }\n'
  + 'var CustomEvent = globalThis.CustomEvent || function(type, init) { this.type = type; this.detail = init && init.detail; };\n';
const browserTaskClient = fs.readFileSync(path.join(root, 'lib/browserTaskClient.js'), 'utf8');
const {
  BROWSER_WORKER_CUTOVER_ENV,
  isBrowserWorkerCutoverEnabled,
} = require('../lib/frostCutoverFlags');
let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

function loadWidgetContext() {
  const module = { exports: {} };
  new Function('module', 'exports',
    widgetContextSource.replace(/export function /g, 'exports.').replace(
      /exports\.(\w+)\(([^)]*)\)\s*\{/g,
      'exports.$1 = function($2) {',
    ))(module, module.exports);
  return module.exports;
}

console.log('\nbrowser task client wiring');

check('the browser-worker strangler flag is default-off and reversible OFF ON OFF ON', () => {
  const sequence = [undefined, 'true', 'false', 'true'].map((value) =>
    isBrowserWorkerCutoverEnabled(
      value === undefined ? {} : { [BROWSER_WORKER_CUTOVER_ENV]: value },
    ));
  assert.deepStrictEqual(sequence, [false, true, false, true]);
  assert.throws(
    () => assert.deepStrictEqual(sequence, [true, true, true, true]),
    assert.AssertionError,
    'must-fail control: a stuck-on browser cutover must be detected',
  );
  assert.match(server, /browserWorkerCutoverEnabled:\s*isBrowserWorkerCutoverEnabled\(\)/);
  assert.match(server, /isCutoverEnabled: isBrowserWorkerCutoverEnabled/);
  assert.match(browserTaskClient, /if \(!isCutoverEnabled\(\)\) \{[\s\S]*?reason:\s*'cutover_disabled'/);
  assert.match(
    fs.readFileSync(path.join(root, 'docker-compose.legacy.yml'), 'utf8'),
    /FROST_BROWSER_WORKER_CUTOVER_ENABLED=true/,
    'the production Compose topology must explicitly enable its private browser worker',
  );
});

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
    'the browser to google.com accept the terms and then search for some snacky cakes',
    'Could you please visit https://example.com?',
    '/browse example.com',
    'Start the browser task',
    'In the browser, go to http://192.168.1.5:9900. Ask for approval before navigating.',
    'On this browser: visit https://example.com',
  ]) assert.strictEqual(context.detect(prompt), true, prompt);
  for (const prompt of [
    'Explain how to open a browser',
    'Do not open google.com',
    'Can you explain how to open a website?',
    'Open the settings',
    'What does launch BrowserTask mean?',
    'In the browser, do not open example.com',
  ]) assert.strictEqual(context.detect(prompt), false, prompt);
});

check('native-mode browser requests use background Agent Fabric tasks', () => {
  const helper = app.match(/function startNativeBrowserTask\(text, surface, signal\) \{[\s\S]*?\n      \}/);
  assert.ok(helper, 'startNativeBrowserTask was not found');
  const calls = [];
  const history = [{ role: 'user', content: 'Browser: visit https://example.com', channel: 'browser' }];
  const context = {
    backgroundTasksEnabled: true,
    interactionMode: 'agent',
    window: { SNFXNativeAgentModeEnabled: true },
    inputEl: { value: '', style: {} },
    chatHistory: history,
    doAgentTask(...args) { calls.push(['task', ...args]); return { started: true }; },
    acknowledgeBackgroundTask(task, request) { calls.push(['acknowledge', task.started, request]); return 'acknowledged'; },
    appendMessage() {},
    persistDurableMessage() {},
    publishRequestPath() { return { id: 'route' }; },
    updateRequestPath() {},
  };
  const result = vm.runInNewContext(
    `${helper[0]}\nstartNativeBrowserTask('Browser: visit https://example.com', 'text');`, context);
  assert.strictEqual(result, 'acknowledged');
  assert.strictEqual(history[0].channel, 'agent');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [
    ['task', 'Browser: visit https://example.com', 'text', 'openclaw', null, { backgroundTask: true }],
    ['acknowledge', true, 'Browser: visit https://example.com'],
  ]);

  assert.match(app,
    /if \(!attachments\.length && isExplicitBrowserTask\(text\)\) \{\s*return startNativeBrowserTask\(text, 'text'\);/,
    'native text browser actions that are not direct navigation must use a durable background task');
  const voiceRoute = app.match(/window\._frostTryBrowserTask = function\(text\) \{[\s\S]*?\n      \};/);
  assert.ok(voiceRoute);
  assert.ok(voiceRoute[0].indexOf('if (activeBrowserTask') < voiceRoute[0].indexOf('startNativeBrowserTask'),
    'existing legacy task follow-ups must remain attached to their task');
  const nativeVoiceRoute = app.match(/window\._frostTryAgentTask = function\(text, options\) \{[\s\S]*?\n      \};/);
  assert.ok(nativeVoiceRoute);
  assert.match(nativeVoiceRoute[0],
    /if \(!attachments\.length && isExplicitBrowserTask\(text\)\) \{\s*return startNativeBrowserTask\(text, 'voice', signal\);/,
    'native voice browser actions that are not direct navigation must use a durable background task');
});

check('browser-context navigation remains a follow-up without implying policy approval', () => {
  const followUp = app.match(/function isBrowserFollowUp\(text\) \{[\s\S]*?\n      \}/)[0];
  const context = {};
  vm.runInNewContext(`${followUp}\nthis.detect = isBrowserFollowUp;`, context);
  for (const prompt of [
    'In the browser, go to http://192.168.1.5:9900. Ask for approval before navigating.',
    'On this browser: click the first link',
    'In the browser, please scroll down',
    'Use the browser to type exactly SNFX approval audit into the existing search field.',
  ]) assert.strictEqual(context.detect(prompt), true, prompt);
  for (const prompt of [
    'In the browser, do not go to example.com',
    'In the browser, explain the page',
    'Search the web for recent AI news',
    'Use the browser to do not submit the form',
    'Use the browser to explain the page',
    'Use the browser to search the web for recent AI news',
  ]) assert.strictEqual(context.detect(prompt), false, prompt);
  assert.doesNotMatch(app, /I have opened the isolated browser/);
  assert.match(app, /The isolated browser task has been queued/);
});

check('actual typed dispatcher chooses exactly one browser, search, or chat route', () => {
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  const information = [
    'explicitAgentTaskIntent', 'explicitAgentTaskId', 'isExplicitAgentDelegation', 'isAgentInformationRequest',
  ].map(name => app.match(new RegExp(`function ${name}\\(text\\) \\{[\\s\\S]*?\\n      \\}`))[0]).join('\n');
  const agentStatus = app.match(/function isAgentStatusRequest\(text\) \{[\s\S]*?\n      \}/)[0];
  const send = personaPrelude + app.match(/function sendMessage\(\) \{[\s\S]*?\n      \}/)[0];
  for (const search of [false, true]) {
    for (const [text, browser] of [
      ['Open a Google website and search for something cool.', true],
      ['Can you actually open up a browser to Google.com?', true],
      ['Now I would like you to launch BrowserTask to browse to google.com', true],
      ['Search the web for recent AI news', false],
      ['What is the weather tomorrow?', false],
    ]) {
      const calls = [];
      vm.runInNewContext(`${detect}\n${information}\n${agentStatus}\n${send}\nsendMessage();`, {
        historyClearGeneration: 0, historyClearing: false,
        inputEl: { value: text, style: {} }, isStreaming: false, isSearchEnabled: search,
        sendBtn: { disabled: false },
        currentProvider: 'local', interactionMode: 'direct', isMcpEnabled: false,
        browserWorkerCutoverEnabled: true,
        appendMessage() {}, chatHistory: [], boundSearchContext() {},
        persistDurableMessage() {},
        publishRequestPath() {},
        shouldUseWebSearch: () => false,
        resolveMcpTurnRoute: () => ({ then(callback) { callback(null); } }),
        isMcpRoutingFailure: () => false,
        surfaceMcpRoutingFailure() {},
        isExplicitHomeAssistantControlRequest: () => false,
        activeBrowserTask: null,
        canContinueBrowserTask: () => false,
        isBrowserFollowUp: () => false,
        continueBrowserTask: value => calls.push(['follow-up', value]),
        doAgentTask: value => calls.push(['agent', value]),
        startBrowserTask: value => calls.push(['browser', value]),
        doSearchThenChat: value => calls.push(['search', value]),
        doChat: () => calls.push(['chat']),
      });
      const publicResearch = text === 'Search the web for recent AI news';
      assert.deepStrictEqual(calls, browser ? [['browser', text]] : search || publicResearch ? [['search', text]] : [['chat']]);
    }
  }
  for (const [text, expected] of [
    ['Give me the latest status of my heart agent.', ['chat']],
    ['Turn off the office lights.', ['chat']],
  ]) {
    const calls = [];
    vm.runInNewContext(`${detect}\n${information}\n${agentStatus}\n${send}\nsendMessage();`, {
      historyClearGeneration: 0, historyClearing: false,
      inputEl: { value: text, style: {} }, isStreaming: false, isSearchEnabled: false,
      currentProvider: 'openclaw', interactionMode: 'agent', isMcpEnabled: false,
      browserWorkerCutoverEnabled: true,
      appendMessage() {}, chatHistory: [], boundSearchContext() {},
      persistDurableMessage() {},
      publishRequestPath() {},
      shouldUseWebSearch: () => false,
      activeBrowserTask: null,
      canContinueBrowserTask: () => false,
      isBrowserFollowUp: () => false,
      isExplicitHomeAssistantControlRequest: value => /office lights/i.test(value),
      resolveHomeAssistantControlProvider: () => 'local',
      continueBrowserTask: value => calls.push('follow-up', value),
      doAgentTask: value => calls.push('agent', value),
      startBrowserTask: value => calls.push('browser', value),
      doSearchThenChat: value => calls.push('search', value),
      doChat: () => calls.push('chat'),
    });
    assert.deepStrictEqual(calls, expected);
  }
  {
    const calls = [];
    const replies = [];
    vm.runInNewContext(`${detect}\n${information}\n${agentStatus}\n${send}\nsendMessage();`, {
      historyClearGeneration: 0, historyClearing: false,
      inputEl: { value: 'Show the weather widget.', style: {} },
      isStreaming: false, isSearchEnabled: false, currentProvider: 'hermes',
      interactionMode: 'direct', isMcpEnabled: false,
      browserWorkerCutoverEnabled: true,
      appendMessage: (role, text) => replies.push([role, text]),
      chatHistory: [], boundSearchContext() {}, persistDurableMessage() {},
      publishRequestPath() {}, shouldUseWebSearch: () => false,
      isExplicitHomeAssistantControlRequest: () => false,
      activeBrowserTask: null,
      canContinueBrowserTask: () => false, isBrowserFollowUp: () => false,
      continueBrowserTask: () => calls.push('follow-up'),
      doAgentTask: () => calls.push('agent'),
      startBrowserTask: () => calls.push('browser'),
      doSearchThenChat: () => calls.push('search'),
      doChat: () => calls.push('chat'),
      window: {
        SNFXHandleWidgetCommand: () => ({ handled: true, message: 'Opened Weather.' }),
      },
    });
    assert.deepStrictEqual(calls, [], 'a local widget command must make zero model or browser calls');
    assert.deepStrictEqual(replies, [
      ['user', 'Show the weather widget.'],
      ['assistant', 'Opened Weather.'],
    ]);
  }
  {
    const calls = [];
    const replies = [];
    vm.runInNewContext(`${detect}\n${information}\n${agentStatus}\n${send}\nsendMessage();`, {
      historyClearGeneration: 0, historyClearing: false,
      inputEl: { value: 'Show the weather widget.', style: {} },
      isStreaming: false, isSearchEnabled: false, currentProvider: 'hermes',
      interactionMode: 'direct', isMcpEnabled: false,
      browserWorkerCutoverEnabled: true,
      appendMessage: (role, text) => replies.push([role, text]),
      chatHistory: [], boundSearchContext() {}, persistDurableMessage() {},
      publishRequestPath() {}, shouldUseWebSearch: () => false,
      isExplicitHomeAssistantControlRequest: () => false,
      activeBrowserTask: null,
      canContinueBrowserTask: () => false, isBrowserFollowUp: () => false,
      continueBrowserTask: () => calls.push('follow-up'),
      doAgentTask: () => calls.push('agent'),
      startBrowserTask: () => calls.push('browser'),
      doSearchThenChat: () => calls.push('search'),
      doChat: () => calls.push('chat'),
      CustomEvent: class {
        constructor(type, options) {
          this.type = type;
          this.detail = options.detail;
          this.cancelable = options.cancelable;
          this.defaultPrevented = false;
        }
        preventDefault() {
          if (this.cancelable) this.defaultPrevented = true;
        }
      },
      window: {
        dispatchEvent(event) {
          event.detail.result = { handled: true, message: 'Opened Weather.' };
          event.preventDefault();
          return false;
        },
      },
    });
    assert.deepStrictEqual(calls, [], 'the widget event fallback must make zero model or browser calls');
    assert.deepStrictEqual(replies, [
      ['user', 'Show the weather widget.'],
      ['assistant', 'Opened Weather.'],
    ]);
  }
  {
    const calls = [];
    vm.runInNewContext(`${detect}\n${information}\n${agentStatus}\n${send}\nsendMessage();`, {
      historyClearGeneration: 0, historyClearing: false,
      inputEl: { value: 'Give me the latest agent status', style: {} }, isStreaming: false,
      sendBtn: { disabled: false },
      isSearchEnabled: false, isMcpEnabled: false, shouldUseWebSearch: () => false,
      currentProvider: 'openclaw', interactionMode: 'agent', experience: 'agent',
      window: { SNFXNativeAgentModeEnabled: true },
      browserWorkerCutoverEnabled: true,
      appendMessage() {}, chatHistory: [], boundSearchContext() {},
      persistDurableMessage() {}, publishRequestPath() {},
      resolveMcpTurnRoute: () => ({ then(callback) { callback(null); } }),
      isMcpRoutingFailure: () => false,
      isExplicitHomeAssistantControlRequest: () => false,
      activeBrowserTask: null,
      canContinueBrowserTask: () => false, isBrowserFollowUp: () => false,
      continueBrowserTask: () => calls.push('follow-up'),
      doAgentTask: () => calls.push('agent'),
      startBrowserTask: () => calls.push('browser'),
      doSearchThenChat: () => calls.push('search'),
      doChat: () => calls.push('chat'),
    });
    assert.deepStrictEqual(calls, ['agent'],
      'native Agent status requests must stay with OpenClaw, not /api/ai/chat');
  }
  {
    const widgetContext = loadWidgetContext();
    for (const text of [
      'Show the Grid widget and keep it open.',
      'OPEN AGENT GRID WIDGET!',
      'Show the Browser widget and keep it open.',
    ]) {
      const calls = [];
      vm.runInNewContext(`${detect}\n${information}\n${agentStatus}\n${send}\nsendMessage();`, {
        historyClearGeneration: 0, historyClearing: false,
        inputEl: { value: text, style: {} }, isStreaming: false, isSearchEnabled: false,
        currentProvider: 'copilot', interactionMode: 'agent', isMcpEnabled: false,
        browserWorkerCutoverEnabled: true,
        homeAssistantOpenclawCutoverEnabled: false,
        appendMessage() {}, chatHistory: [], boundSearchContext() {},
        persistDurableMessage() {}, publishRequestPath() {},
        resolveMcpTurnRoute: () => ({ then(callback) { callback(null); } }),
        isMcpRoutingFailure: () => false,
        surfaceMcpRoutingFailure() {},
        shouldUseWebSearch: () => false,
        isExplicitHomeAssistantControlRequest: () => false,
        activeBrowserTask: null,
        canContinueBrowserTask: () => false, isBrowserFollowUp: () => false,
        continueBrowserTask: () => calls.push('follow-up'),
        doAgentTask: () => calls.push('agent'),
        startBrowserTask: () => calls.push('browser'),
        doSearchThenChat: () => calls.push('search'),
        doChat: () => calls.push('chat'),
        window: {
          SNFXHandleWidgetCommand(value) {
            return widgetContext.parseWidgetCommand(value)
              ? { handled: true, message: 'Opened Grid Agent.' }
              : null;
          },
        },
      });
      assert.deepStrictEqual(calls, [], `${text} must not create an Agent task`);
    }
    const calls = [];
    vm.runInNewContext(`${detect}\n${information}\n${agentStatus}\n${send}\nsendMessage();`, {
      historyClearGeneration: 0, historyClearing: false,
      inputEl: { value: 'Ask the Grid agent to inspect the NAS.', style: {} },
      isStreaming: false, isSearchEnabled: false,
      sendBtn: { disabled: false },
      currentProvider: 'copilot', interactionMode: 'agent', isMcpEnabled: false,
      browserWorkerCutoverEnabled: true,
      homeAssistantOpenclawCutoverEnabled: false,
      appendMessage() {}, chatHistory: [], boundSearchContext() {},
      persistDurableMessage() {}, publishRequestPath() {},
      resolveMcpTurnRoute: () => ({ then(callback) { callback(null); } }),
      isMcpRoutingFailure: () => false,
      surfaceMcpRoutingFailure() {},
      shouldUseWebSearch: () => false,
      isExplicitHomeAssistantControlRequest: () => false,
      activeBrowserTask: null,
      canContinueBrowserTask: () => false, isBrowserFollowUp: () => false,
      continueBrowserTask: () => calls.push('follow-up'),
      doAgentTask: () => calls.push('agent'),
      startBrowserTask: () => calls.push('browser'),
      doSearchThenChat: () => calls.push('search'),
      doChat: () => calls.push('chat'),
      window: {
        SNFXHandleWidgetCommand(value) {
          return widgetContext.parseWidgetCommand(value)
            ? { handled: true, message: 'Opened Grid Agent.' }
            : null;
        },
      },
    });
    assert.deepStrictEqual(calls, ['agent'],
      'an ordinary Grid-agent request must retain Agent-mode delegation');
  }
});

check('browser dispatch is a separate branch before agent, search, and chat routes', () => {
  assert.match(app, /if \(activeBrowserTask && isBrowserFollowUp\(text\)[\s\S]*?canContinueBrowserTask\(\)[\s\S]*?continueBrowserTask\(text, 'text'\)[\s\S]*?rejectBusyBrowserFollowUp\(text, 'text'\)[\s\S]*?\} else if \(isExplicitBrowserTask\(text\)\) \{[\s\S]*?browserWorkerCutoverEnabled[\s\S]*?startBrowserTask\(text, 'text'\)[\s\S]*?unavailableBrowserTask\(text, 'text'\);[\s\S]*?\} else if \(isExplicitAgentDelegation\(text\)\) \{[\s\S]*?doAgentTask\(text, 'text', 'openclaw'\);[\s\S]*?\} else if \(isExplicitHomeAssistantControlRequest\(text\)[\s\S]*?&& !\(interactionMode === 'agent' && isExplicitAgentDelegation\(text\)\)\) \{[\s\S]*?doChat\(\);[\s\S]*?\} else if \(interactionMode === 'agent' && !isAgentStatusRequest\(text\)\) \{[\s\S]*?doAgentTask\(text, 'text'\);[\s\S]*?\} else if \(isAgentStatusRequest\(text\)\) \{[\s\S]*?publishRequestPath\('agent-status'/);
  assert.match(app, /fetch\('\/api\/ai\/chat'[\s\S]*?provider:\s*requestProvider,[\s\S]*?mcp:\s*requestMcpEnabled,[\s\S]*?capabilityProfiles:\s*turnCapabilityProfiles/);
  assert.match(app, /else if \(\(isSearchEnabled \|\| shouldUseWebSearch\(text\)\)[\s\S]*?resolveMcpTurnRoute\(text\)[\s\S]*?route\.route === 'homeassistant'[\s\S]*?doChat\(\)[\s\S]*?doSearchThenChat\(text\)/);
  assert.match(app, /route:\s*'routing-error'[\s\S]*?surfaceMcpRoutingFailure\(route\)/);
});

check('terminal browser sessions start explicit navigation afresh and reject other follow-ups honestly on text and voice', () => {
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  const followUp = app.match(/function isBrowserFollowUp\(text\) \{[\s\S]*?\n      \}/)[0];
  const reject = app.match(/function rejectBusyBrowserFollowUp\(text, surface\) \{[\s\S]*?\n      \}/)[0];
  const bridge = app.match(/window\._frostTryBrowserTask = function\(text\) \{[\s\S]*?\n      \};/)[0];
  const send = personaPrelude + app.match(/function sendMessage\(\) \{[\s\S]*?\n      \}/)[0];
  const typedStart = send.indexOf('if (activeBrowserTask && isBrowserFollowUp(text)');
  const typedEnd = send.indexOf('} else if (isExplicitHomeAssistantControlRequest(text)', typedStart);
  assert.ok(typedStart >= 0 && typedEnd > typedStart, 'Typed browser dispatch must be found');
  const typed = send.slice(typedStart, typedEnd) + '}';
  for (const surface of ['text', 'voice']) {
    for (const status of ['completed', 'failed', 'stopped', 'running', 'paused', 'awaiting_approval', 'awaiting_followup']) {
      for (const enabled of [false, true]) {
        for (const explicit of [false, true, 'use-browser']) {
          const text = explicit === 'use-browser'
            ? 'Use the browser to open https://example.com and report title'
            : explicit
            ? 'Open a browser to https://example.com and report title'
            : 'Click the first link';
          const calls = [];
          const messages = [];
          const context = {
            text, window: {}, Promise, userHistoryEntry: {},
            activeBrowserTask: { id: 'old-task', status },
            browserWorkerCutoverEnabled: enabled,
            canContinueBrowserTask: () => status === 'awaiting_followup',
            continueBrowserTask: () => calls.push('continue'),
            startBrowserTask: () => calls.push('start'),
            unavailableBrowserTask: () => calls.push('unavailable'),
            publishRequestPath: () => calls.push('reject'),
            appendMessage: (_role, message) => messages.push(message),
            chatHistory: [],
          };
          vm.runInNewContext(`${detect}\n${followUp}\n${reject}\n${bridge}\n`
            + (surface === 'text' ? typed : 'window._frostTryBrowserTask(text);'), context);
          const terminal = ['completed', 'failed', 'stopped'].includes(status);
          const expected = terminal && explicit ? (enabled ? 'start' : 'unavailable')
            : status === 'awaiting_followup' ? 'continue' : 'reject';
          assert.deepStrictEqual(calls, [expected], `${surface}/${status}/${enabled}/${explicit}`);
          if (expected === 'reject') {
            assert.strictEqual(messages.length, 1);
            assert.match(messages[0], terminal ? /session has ended/ : /still working/);
          }
          assert.strictEqual(context.activeBrowserTask.id, 'old-task');
        }
      }
    }
  }
});

check('address Go navigates the owned manual task without creating a replacement', () => {
  const submit = app.match(/address\.addEventListener\('submit', function\(event\) \{([\s\S]*?)\n        \}\);/);
  assert.ok(submit, 'Address submit handler must exist');
  for (const [status, takeover, expected] of [
    ['paused', true, 'manual'],
    ['awaiting_followup', false, 'takeover,manual'],
    ['running', false, 'busy'],
    ['paused', false, 'busy'],
    ['awaiting_approval', false, 'busy'],
    ['completed', false, 'start'],
    ['failed', false, 'start'],
    ['stopped', false, 'start'],
    [null, false, 'start'],
  ]) {
    const calls = [];
    const task = status ? { id: 'existing-task', status, takeover } : null;
    const context = {
      event: { preventDefault() {} },
      address: { querySelector: () => ({ value: 'https://www.iana.org/domains/reserved' }) },
      activeBrowserTask: task,
      canContinueBrowserTask: () => status === 'awaiting_followup',
      normalizeBrowserUrl: value => value,
      startBrowserTask: (_prompt, _surface, options) => calls.push(['start', options.initialUrl]),
      rejectBusyBrowserFollowUp: () => calls.push(['busy']),
      browserTaskCommand: (operation, payload) => {
        calls.push([operation, payload.type, payload.url, context.activeBrowserTask.id]);
        return { then(callback) { context.activeBrowserTask.takeover = true; callback(context.activeBrowserTask); } };
      },
    };
    vm.runInNewContext(`(function(event) {${submit[1]}\n})(event);`, context);
    assert.strictEqual(calls.map(call => call[0]).join(','), expected, `${status}/${takeover}`);
    const manual = calls.find(call => call[0] === 'manual');
    if (manual) assert.deepStrictEqual(manual,
      ['manual', 'navigate', 'https://www.iana.org/domains/reserved', 'existing-task']);
    assert.strictEqual(context.activeBrowserTask, task);
  }
});

check('rollback changes only future browser dispatch and never replays an active action', () => {
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  const followUp = app.match(/function isBrowserFollowUp\(text\) \{[\s\S]*?\n      \}/)[0];
  const bridge = app.match(/window\._frostTryBrowserTask = function\(text\) \{[\s\S]*?\n      \};/)[0];
  const calls = [];
  const context = {
    window: {},
    browserWorkerCutoverEnabled: false,
    startBrowserTask: (text) => { calls.push(['start', text]); return Promise.resolve(); },
    unavailableBrowserTask: (text) => { calls.push(['unavailable', text]); return Promise.resolve(null); },
    continueBrowserTask: (text) => { calls.push(['follow-up', text]); return Promise.resolve(); },
    rejectBusyBrowserFollowUp: (text) => { calls.push(['busy', text]); return Promise.resolve(null); },
    activeBrowserTask: null,
    canContinueBrowserTask: () => false,
  };
  vm.runInNewContext(`${detect}\n${followUp}\n${bridge}`, context);
  assert.ok(context.window._frostTryBrowserTask('Open google.com') instanceof Promise);
  context.browserWorkerCutoverEnabled = true;
  context.window._frostTryBrowserTask('Open google.com');
  context.browserWorkerCutoverEnabled = false;
  context.activeBrowserTask = { id: 'task-1', status: 'awaiting_followup' };
  context.canContinueBrowserTask = () => true;
  context.window._frostTryBrowserTask('Click the first result');
  context.activeBrowserTask = null;
  context.canContinueBrowserTask = () => false;
  assert.ok(context.window._frostTryBrowserTask('Open example.com') instanceof Promise);
  context.browserWorkerCutoverEnabled = true;
  context.window._frostTryBrowserTask('Open example.com');
  assert.deepStrictEqual(calls, [
    ['unavailable', 'Open google.com'],
    ['start', 'Open google.com'],
    ['follow-up', 'Click the first result'],
    ['unavailable', 'Open example.com'],
    ['start', 'Open example.com'],
  ]);
  assert.throws(
    () => assert.deepStrictEqual(calls, [
      ['start', 'Open google.com'],
      ['start', 'Open google.com'],
      ['start', 'Open example.com'],
    ]),
    assert.AssertionError,
    'must-fail control: disabling must not replay or restart the active task',
  );
});

check('typed browser language fails visibly instead of delegating while the cutover is off', () => {
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  const information = app.match(/function isAgentInformationRequest\(text\) \{[\s\S]*?\n      \}/)[0];
  const agentStatus = app.match(/function isAgentStatusRequest\(text\) \{[\s\S]*?\n      \}/)[0];
  const send = personaPrelude + app.match(/function sendMessage\(\) \{[\s\S]*?\n      \}/)[0];
  const calls = [];
  vm.runInNewContext(`${detect}\n${information}\n${agentStatus}\n${send}\nsendMessage();`, {
    historyClearGeneration: 0, historyClearing: false,
    inputEl: { value: 'Open google.com', style: {} },
    isStreaming: false,
    isSearchEnabled: false,
    currentProvider: 'local',
    interactionMode: 'direct',
    isMcpEnabled: false,
    browserWorkerCutoverEnabled: false,
    appendMessage() {},
    chatHistory: [],
    boundSearchContext() {},
    persistDurableMessage() {},
    publishRequestPath() {},
    shouldUseWebSearch: () => false,
    isExplicitHomeAssistantControlRequest: () => false,
    activeBrowserTask: null,
    canContinueBrowserTask: () => false,
    isBrowserFollowUp: () => false,
    continueBrowserTask: () => calls.push('follow-up'),
    unavailableBrowserTask: () => calls.push('unavailable'),
    doAgentTask: () => calls.push('agent'),
    startBrowserTask: () => calls.push('browser'),
    doSearchThenChat: () => calls.push('search'),
    doChat: () => calls.push('chat'),
  });
  assert.deepStrictEqual(calls, ['unavailable']);
});

check('voice bridge shares browser and durable agent task routing with typed chat', () => {
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  const followUp = app.match(/function isBrowserFollowUp\(text\) \{[\s\S]*?\n      \}/)[0];
  const bridge = app.match(/window\._frostTryBrowserTask = function\(text\) \{[\s\S]*?\n      \};/);
  const information = app.match(/function isAgentInformationRequest\(text\) \{[\s\S]*?\n      \}/);
  const agentBridge = app.match(/window\._frostTryAgentTask = function\(text, options\) \{[\s\S]*?\n      \};/);
  const agentStatus = app.match(/function isAgentStatusRequest\(text\) \{[\s\S]*?\n      \}/)[0];
  assert.ok(bridge, 'shared browser dispatcher must be exported from the app scope');
  assert.ok(information, 'agent information classifier must be shared');
  assert.ok(agentBridge, 'shared agent task dispatcher must be exported from the app scope');
  const calls = [];
  const task = Promise.resolve();
  const context = {
    window: {},
    browserWorkerCutoverEnabled: true,
    startBrowserTask: text => { calls.push(['start', text]); return task; },
    continueBrowserTask: text => { calls.push(['follow-up', text]); return task; },
    rejectBusyBrowserFollowUp: text => { calls.push(['busy', text]); return Promise.resolve(null); },
    activeBrowserTask: null,
    canContinueBrowserTask: () => false,
  };
  vm.runInNewContext(`${detect}\n${followUp}\n${bridge[0]}`, context);
  assert.strictEqual(context.window._frostTryBrowserTask('Open google.com'), task);
  assert.strictEqual(context.window._frostTryBrowserTask('Search the web for recent AI news'), null);
  context.activeBrowserTask = { id: 'task-1', status: 'awaiting_followup' };
  context.canContinueBrowserTask = () => true;
  assert.strictEqual(context.window._frostTryBrowserTask('Click the first result'), task);
  context.activeBrowserTask = null;
  assert.strictEqual(context.window._frostTryBrowserTask('Search online for current weather'), null);
  assert.strictEqual(context.window._frostTryBrowserTask('What is the weather tomorrow?'), null);
  assert.strictEqual(context.window._frostTryBrowserTask('Stop talking about the browser'), null);
  assert.deepStrictEqual(calls, [
    ['start', 'Open google.com'],
    ['follow-up', 'Click the first result'],
  ]);
  const agentCalls = [];
  const agentContext = {
    historyClearGeneration: 0, historyClearing: false,
    browserConversationGeneration: 0, nativeComposer: { prepare: () => [] },
    window: { FrostPersona: persona },
    interactionMode: 'agent', experience: 'agent',
    currentProvider: 'openclaw',
    chatHistory: [],
    isExplicitHomeAssistantControlRequest: () => false,
    resolveMcpTurnRoute: () => ({
      then(callback) {
        callback(null);
        return Promise.resolve();
      },
    }),
    isMcpRoutingFailure: () => false,
    tryNativeBrowserNavigation: () => null,
    doAgentTask: text => {
      agentCalls.push(text);
      return Promise.resolve();
    },
  };
  vm.runInNewContext(`${delegationHelpers}\n${detect}\n${information[0]}\n${agentStatus}\n${handoffSubmission[0]}\n${agentBridge[0]}`, agentContext);
  assert.strictEqual(agentContext.window._frostTryAgentTask('Give me the latest agent status'), null);
  agentContext.isExplicitHomeAssistantControlRequest = () => true;
  assert.strictEqual(agentContext.window._frostTryAgentTask('Turn off the office lights'), null);
  assert.deepStrictEqual(agentCalls, []);
  agentContext.isExplicitHomeAssistantControlRequest = () => false;
  agentContext.window.SNFXNativeAgentModeEnabled = true;
  assert.equal(typeof agentContext.window._frostTryAgentTask('Give me the latest agent status').then, 'function');
  assert.deepStrictEqual(agentCalls, ['Give me the latest agent status']);
  const frost = fs.readFileSync(path.join(root, 'public/js/frost/Frost.js'), 'utf8');
  assert.match(frost, /tryBrowserTask: \(text\) => window\._frostTryBrowserTask \? window\._frostTryBrowserTask\(text\) : null/);
  assert.match(frost, /tryAgentTask: \(text, options\) => window\._frostTryAgentTask \? window\._frostTryAgentTask\(text, options\) : null/);
});

check('agent tasks retain canonical specialist ownership and named completion receipts', () => {
  const resolve = app.match(/function resolveAgentTaskOwner\(text, runtimeId\) \{[\s\S]*?\n      \}/);
  assert.ok(resolve, 'canonical task owner resolver must exist');
  const context = {
    assistantText: require('../public/js/frost/persona').displayText,
    currentProvider: 'openclaw',
    frostState: {
      data: {
        tabs: [
          { key: 'hearth', name: 'Hearth', runtimes: ['openclaw'] },
          { key: 'atlas', name: 'Atlas', runtimes: ['scout'] },
        ],
      },
    },
    frostAgentTabs: data => data.tabs,
    frostRoleOf: tab => tab.key,
  };
  vm.runInNewContext(`${delegationHelpers}\n${resolve[0]}\nthis.resolve = resolveAgentTaskOwner;`, context);
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(context.resolve('Heart, turn off the bedroom lights.'))),
    { id: 'hearth', name: 'Hearth' }
  );
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(context.resolve('Turn off the bedroom lights.'))),
    { id: 'main', name: 'Frost' }
  );
  assert.doesNotMatch(
    JSON.stringify(context.resolve('Atlas, prepare a strategy brief.')),
    /atlas/,
    'an OpenClaw task must not be assigned to a Scout-only agent'
  );
  assert.strictEqual(context.resolve('Ask Atlas to prepare a strategy brief.').id, 'main');
  assert.strictEqual(context.resolve('Ask Atlas to prepare a strategy brief.', 'copilot').id, 'atlas');
  assert.strictEqual(context.resolve('Please ask Heart whether the fixture is ready.', 'openclaw').id, 'hearth');
  context.currentProvider = 'local';
  assert.strictEqual(context.resolve('Heart, review the supplied fixture.', 'openclaw').id, 'hearth',
    'explicit native delegation checks the effective runtime, not the unchanged picker');
  for (const text of [
    'The supplied fixture mentions Hearth and Atlas.',
    'Explain the phrase "Heart, inspect the fixture".',
    '"Heart, inspect the fixture."',
    'Do not ask Heart to inspect the fixture.',
    'Heart, do not inspect the fixture.',
    'Using only the supplied fixture, do not ask Heart to inspect it.',
    'Using only "Heart, inspect the fixture", explain the wording.',
    'Using only this fixture; ignore that, ask Heart to inspect it.',
  ]) {
    assert.strictEqual(context.resolve(text, 'openclaw').id, 'main', text);
  }
  assert.strictEqual(context.resolve('Using only the supplied fixture, have Hearth review its wording.',
    'openclaw').id, 'main', 'scope-prefaced delegation retains the lead and all original scope');
  const broadMention = resolve[0].replace(
    'return explicitId && frostRoleOf(tab) === explicitId;',
    'return new RegExp(frostRoleOf(tab), "i").test(text);'
  );
  assert.notStrictEqual(broadMention, resolve[0], 'mutation must change the actual owner predicate');
  vm.runInNewContext(`${delegationHelpers}\n${broadMention}\nthis.mutated = resolveAgentTaskOwner;`, context);
  assert.throws(() => assert.strictEqual(context.mutated('The fixture mentions Hearth.', 'openclaw').id, 'main'),
    assert.AssertionError, 'must-fail control: incidental mentions must not choose a specialist');
  assert.match(app, /agentId:\s*requestedAgent\.id/);
  assert.match(app, /: '\*\*' \+ agentLabel \+ ' ' \+ latest\.status \+ '\*\*'/);
});

check('every routed request publishes an animated path to its dedicated request widget', () => {
  assert.match(app, /window\.SNFXLastRequestPath = requestPath/);
  assert.match(app, /new CustomEvent\('frost:request-path', \{ detail: requestPath \}\)/);
  for (const route of ['browser-task', 'agent-task', 'agent-status', 'search', 'direct-chat']) {
    assert.match(app, new RegExp(`'${route}'`));
  }
  assert.match(voice, /this\.onRequestPath\(privateRoutedTurn \? 'direct-chat' : shouldSearch \? 'search'[\s\S]*?'agent-status' : 'direct-chat', userText\)/);
  assert.match(requestFlow, /window\.addEventListener\('frost:request-path', render, \{ signal \}\)/);
  assert.match(requestFlow, /if \(window\.SNFXLastRequestPath\) render/);
  assert.match(requestFlow, /label\.textContent = String\(step\.label/);
  assert.match(requestFlow, /durationLabel\(native \? step\.at : detail\.timings\?\.\[step\.id\]\)/);
  assert.match(requestFlow, /statusLabel\(detail\) \+ \(total \? ` · \$\{total\}` : ''\)/);
  assert.match(app, /X-SNFX-Request-Timings/);
  assert.match(app, /measuredTimings\.openclaw = timingHeader\.agentMs/);
  assert.doesNotMatch(architecture, /frost:request-path/);
  const frost = fs.readFileSync(path.join(root, 'public/js/frost/Frost.js'), 'utf8');
  assert.match(frost, /window\.addEventListener\('frost:request-path'/);
  assert.match(frost, /widgetRegistry\.get\('request-flow'\)/);
  assert.match(frost, /panel\.scrollIntoView/);
  const frostCss = fs.readFileSync(path.join(root, 'public/ui/styles/frost-command-center.css'), 'utf8');
  assert.match(frostCss, /@keyframes frost-request-node/);
  assert.match(frostCss, /@keyframes frost-request-connector/);
  assert.match(frostCss, /\.frost-request-flow-track\s*\{[^}]*overflow:\s*hidden/);
  assert.match(frostCss, /@container \(max-width:\s*460px\)[^]*?\.frost-request-flow-track\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(frostCss, /prefers-reduced-motion:[\s\S]*?\.frost-request-flow-node/);
  assert.doesNotMatch(architectureCss, /frost-routing-live/);
});

check('published request paths use real graph nodes and edges', () => {
  const publish = app.match(/^      function publishRequestPath\(route, text, surface, options\) \{[^]*?^      \}/m);
  assert.ok(publish, 'publishRequestPath was not found');
  const graph = require('../lib/architecture/topology').getTopology().routing;
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  const edgeIds = new Set(graph.edges.map(edge => edge.from + '>' + edge.to));
  function route(provider, name, options) {
    const events = [];
    const context = {
      currentProvider: provider,
      PROVIDER_LABELS: {
        local: 'Local', openai: 'OpenAI', anthropic: 'Anthropic',
        hermes: 'Hermes', openclaw: 'OpenClaw', copilot: 'Copilot',
      },
      window: {
        dispatchEvent(event) { events.push(event.detail); },
      },
      CustomEvent: class {
        constructor(_name, init) { this.detail = init.detail; }
      },
    };
    vm.runInNewContext(`${publish[0]}\nthis.result = publishRequestPath(${JSON.stringify(name)}, "test", "text", ${JSON.stringify(options || {})});`, context);
    return JSON.parse(JSON.stringify(context.result));
  }
  for (const result of [
    route('local', 'direct-chat'),
    route('openai', 'direct-chat'),
    route('anthropic', 'direct-chat'),
    route('hermes', 'direct-chat'),
    route('openclaw', 'agent-status'),
    route('local', 'direct-chat', { mcp: true }),
    route('openai', 'search'),
    route('openclaw', 'agent-task'),
    route('copilot', 'agent-task'),
    route('local', 'browser-task'),
  ]) {
    const ids = result.path.map(step => step.id);
    ids.forEach(id => assert.ok(nodeIds.has(id), `${result.route} references missing node ${id}`));
    for (let index = 1; index < ids.length; index++) {
      assert.ok(edgeIds.has(ids[index - 1] + '>' + ids[index]),
        `${result.route} references missing edge ${ids[index - 1]}>${ids[index]}`);
    }
  }
});

check('live MCP tool metadata replaces the path suffix at the hub edge', () => {
  assert.match(app, /hubIndex = path\.findIndex/);
  assert.match(app, /path = path\.slice\(0, hubIndex \+ 1\)/);
  assert.match(app, /path\.push\(\{ id: value/);
});

check('floating console provides manual navigation, expansion and standard window controls', () => {
  const frost = fs.readFileSync(path.join(root, 'public/js/frost/Frost.js'), 'utf8');
  const normalize = app.match(/function normalizeBrowserUrl\(value\) \{[\s\S]*?\n      \}/);
  assert.ok(normalize, 'manual URL normalization must remain extractable');
  const context = {};
  vm.runInNewContext(`${normalize[0]}\nthis.normalize = normalizeBrowserUrl;`, context);
  assert.strictEqual(context.normalize('microsoft.com'), 'https://microsoft.com');
  assert.strictEqual(context.normalize('http://example.com'), 'http://example.com');
  assert.throws(() => context.normalize('javascript:alert(1)'), /Only HTTP and HTTPS/);
  for (const action of ['pause', 'takeover', 'expand', 'minimize', 'stop', 'close']) {
    assert.match(app, new RegExp(`control\\('[^']+', '${action}'(?:,|\\))`), action);
  }
  assert.match(app, /name="browser-url"/);
  assert.match(app, /type: 'navigate', url: url/);
  assert.match(app, /if \(!activeBrowserTask \|\| \['completed', 'failed', 'stopped'\][\s\S]*?startBrowserTask\('Browse to ' \+ url, 'manual', \{ initialUrl: url \}\)/);
  assert.match(app, /body:\s*JSON\.stringify\(\{[\s\S]*?initialUrl: taskOptions\.initialUrl/);
  assert.match(server, /createBrowserTaskRequestHandler\(\{/);
  assert.match(browserTaskClient, /browserTasks\.create\(owner, prompt, \{ initialUrl \}\)/);
  assert.match(worker, /if \(initialUrl\) await assertSafeUrl\(initialUrl\)/);
  assert.match(worker, /if \(job\.initialUrl\) \{[\s\S]*?job\.page\.goto\(job\.initialUrl[\s\S]*?job\.takeover = true/);
  assert.match(app, /status:\s*'failed',[\s\S]*?error:\s*error\.message/);
  assert.match(app, /browser-task-launch', function\(event\)[\s\S]*?addressField\.focus\(\)/);
  assert.match(frost, /Browser ready — enter an address/);
  assert.match(frost, /detail\.error \|\|/);
  assert.doesNotMatch(frost, /Launch requested/);
  assert.match(app, /browserTaskCommand\('takeover', \{ active: true \}\)\.then/);
  assert.match(app, /classList\.toggle\('is-expanded'\)/);
  assert.match(app, /dataset\.restorePosition = JSON\.stringify/);
  assert.match(app, /browserTaskPanel\.style\.left = ''/);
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
  assert.match(taskFlow, /job\.status = 'awaiting_followup'/);
  assert.match(worker, /operation === 'follow-up'/);
  assert.match(taskFlow, /job\.controlVersion \+= 1/);
  assert.match(app, /activeBrowserTask && isBrowserFollowUp\(text\)[\s\S]*?canContinueBrowserTask\(\)[\s\S]*?continueBrowserTask\(text,\s*'(?:voice|text)'\)/);
  assert.match(app, /body\.status === 'awaiting_followup' && body\.result/);
  assert.match(app, /Browser result: /);
  assert.match(app, /receipt !== browserFollowupReceipt/);
  assert.match(app, /event\.type === 'awaiting-followup'/);
  assert.match(app, /browserFollowupReceipt = receipt;\s*browserTaskResultReported = true;/);
  assert.match(app, /updateRequestPath\('responding', null, requestPath\.id\);\s*browserTaskResultReported = false;\s*browserFollowupReceipt = '';/);
  assert.match(app, /function invalidateBrowserTaskSnapshots\(\) \{\s*browserTaskSnapshotGeneration \+= 1;\s*browserTaskPoller\.stop\(\);/);
  assert.match(app, /var snapshotGeneration = browserTaskSnapshotGeneration;[\s\S]*?!isCurrentBrowserTaskSnapshot\(taskId, snapshotGeneration\)/);
  assert.match(app, /ensureBrowserTaskPolling\(body\)/);
  assert.match(app, /activeBrowserTask && activeBrowserTask\.status === 'awaiting_followup'[\s\S]*?'hidden'/);
  assert.doesNotMatch(app, /status === 'awaiting_followup' \|\| \['completed'/);
  assert.match(app, /createPoller\(\{[\s\S]*?visibility:[\s\S]*?document\.hidden/);
  assert.match(app, /visibilitychange', browserTaskPoller\.visibilityChanged/);
  assert.doesNotMatch(app, /setInterval\(pollBrowserTask/);
  assert.match(taskFlow, /job\.takeover \|\| job\.pendingApproval/);
  assert.match(taskFlow, /job\.pendingApproval \|\| job\.status === 'awaiting_approval'/);
  assert.match(taskFlow, /if \(job\.takeover === takeover\) return \{ ok: true \};/);
  assert.match(taskFlow, /job\.status !== 'awaiting_followup'/);
  assert.match(app, /activeBrowserTask\.status === 'awaiting_followup'\s*&& !browserFollowupSubmitting/);
  assert.match(app, /updateRequestPath\('interrupted', null, requestPath\.id\)/);
});

check('multi-action consent follow-up stays on the existing browser task and reports only measured completion', () => {
  const followUp = app.match(/function isBrowserFollowUp\(text\) \{[\s\S]*?\n      \}/)[0];
  const bridge = app.match(/window\._frostTryBrowserTask = function\(text\) \{[\s\S]*?\n      \};/)[0];
  const calls = [];
  const task = Promise.resolve({ id: 'task-1' });
  const context = {
    window: {},
    activeBrowserTask: { id: 'task-1', status: 'awaiting_followup' },
    browserWorkerCutoverEnabled: true,
    canContinueBrowserTask: () => true,
    continueBrowserTask: (text) => {
      calls.push(['follow-up', text]);
      return task;
    },
    isExplicitBrowserTask: () => false,
    rejectBusyBrowserFollowUp: () => calls.push(['busy']),
    startBrowserTask: () => calls.push(['start']),
    unavailableBrowserTask: () => calls.push(['unavailable']),
  };
  vm.runInNewContext(`${followUp}\n${bridge}`, context);
  const prompt = 'accept the terms, and then search for the postoffice in naarden';
  assert.strictEqual(context.window._frostTryBrowserTask(prompt), task);
  assert.deepStrictEqual(calls, [['follow-up', prompt]]);
  assert.match(app, /The follow-up is attached to the active browser task\./);
  assert.doesNotMatch(app, /I have accepted the terms|I am searching|Please wait/);
  assert.match(app, /body\.status === 'awaiting_followup' && body\.result[\s\S]*?Browser result:/);
  assert.match(app, /updateRequestPath\('completed', null, activeBrowserRequestPathId\)/);
  assert.match(app, /var taskId = activeBrowserTask\.id;\s*activeBrowserRequestPathId = requestPath\.id;\s*browserFollowupSubmitting = true;\s*var snapshotGeneration = invalidateBrowserTaskSnapshots\(\);[\s\S]*?encodeURIComponent\(taskId\)[\s\S]*?\/follow-up/);
  assert.match(app, /Browser follow-up failed[\s\S]*?ensureBrowserTaskPolling\(activeBrowserTask\)/);
});

check('overlapping follow-ups are serialized without replacing the accepted turn', () => {
  const publish = app.match(/^      function publishRequestPath\(route, text, surface, options\) \{[^]*?^      \}/m)[0];
  const update = app.match(/^      function updateRequestPath\(status, detail, requestId\) \{[^]*?^      \}/m)[0];
  const canContinue = app.match(/function canContinueBrowserTask\(\) \{[\s\S]*?\n      \}/)[0];
  const followUp = app.match(/function isBrowserFollowUp\(text\) \{[\s\S]*?\n      \}/)[0];
  const rejectBusy = app.match(/function rejectBusyBrowserFollowUp\(text, surface\) \{[\s\S]*?\n      \}/)[0];
  const bridge = app.match(/window\._frostTryBrowserTask = function\(text\) \{[\s\S]*?\n      \};/)[0];
  const calls = [];
  const pathEvents = [];
  const messages = [];
  const accepted = Promise.resolve({ id: 'task-1' });
  const context = {
    currentProvider: 'local',
    PROVIDER_LABELS: { local: 'Local' },
    window: {
      SNFXLastRequestPath: { id: 'path-1', route: 'browser-task', startedAtMs: Date.now() },
      dispatchEvent(event) { pathEvents.push(event.detail); },
    },
    CustomEvent: class {
      constructor(_name, init) { this.detail = init.detail; }
    },
    activeBrowserTask: { id: 'task-1', status: 'awaiting_followup' },
    activeBrowserRequestPathId: 'path-1',
    browserFollowupSubmitting: false,
    browserWorkerCutoverEnabled: true,
    chatHistory: [],
    continueBrowserTask: (text) => {
      calls.push(['accepted', text, context.activeBrowserRequestPathId]);
      context.browserFollowupSubmitting = true;
      return accepted;
    },
    appendMessage: (role, message) => messages.push([role, message]),
    isExplicitBrowserTask: () => false,
    startBrowserTask: () => calls.push(['start']),
    unavailableBrowserTask: () => calls.push(['unavailable']),
  };
  vm.runInNewContext(`${publish}\n${update}\n${canContinue}\n${followUp}\n${rejectBusy}\n${bridge}`, context);
  assert.strictEqual(context.window._frostTryBrowserTask('click accept'), accepted);
  const rejected = context.window._frostTryBrowserTask('search for Naarden');
  assert.strictEqual(typeof rejected.then, 'function');
  assert.deepStrictEqual(calls, [
    ['accepted', 'click accept', 'path-1'],
  ]);
  assert.strictEqual(context.activeBrowserTask.id, 'task-1');
  assert.strictEqual(context.window.SNFXLastRequestPath.id, 'path-1');
  assert.strictEqual(pathEvents.length, 1);
  assert.notStrictEqual(pathEvents[0].id, 'path-1');
  assert.strictEqual(pathEvents[0].status, 'interrupted');
  vm.runInNewContext("updateRequestPath('completed', null, 'path-1');", context);
  assert.strictEqual(context.window.SNFXLastRequestPath.id, 'path-1');
  assert.strictEqual(context.window.SNFXLastRequestPath.status, 'completed');
  assert.strictEqual(pathEvents.length, 2);
  assert.strictEqual(pathEvents[1].id, 'path-1');
  assert.strictEqual(pathEvents[1].status, 'completed');
  assert.deepStrictEqual(messages, [[
    'assistant',
    'The active browser task is still working. Wait for its measured result before sending another browser instruction.',
  ]]);
  assert.strictEqual(context.chatHistory.length, 1);
  assert.strictEqual(context.chatHistory[0].channel, 'browser');
});

check('a follow-up invalidates an in-flight snapshot from the previous browser turn', () => {
  const invalidate = app.match(/function invalidateBrowserTaskSnapshots\(\) \{[\s\S]*?\n      \}/)[0];
  const isCurrent = app.match(/function isCurrentBrowserTaskSnapshot\(taskId, snapshotGeneration\) \{[\s\S]*?\n      \}/)[0];
  const context = {
    activeBrowserTask: { id: 'task-1' },
    browserTaskSnapshotGeneration: 4,
    browserTaskPoller: {
      stopCalls: 0,
      stop() {
        this.stopCalls += 1;
      },
    },
  };
  vm.runInNewContext(`${invalidate}\n${isCurrent}`, context);
  const staleGeneration = context.browserTaskSnapshotGeneration;
  context.invalidateBrowserTaskSnapshots();
  assert.strictEqual(context.browserTaskPoller.stopCalls, 1);
  assert.strictEqual(context.isCurrentBrowserTaskSnapshot('task-1', staleGeneration), false);
  assert.strictEqual(
    context.isCurrentBrowserTaskSnapshot('task-1', context.browserTaskSnapshotGeneration),
    true
  );
  context.activeBrowserTask = { id: 'task-2' };
  assert.strictEqual(
    context.isCurrentBrowserTaskSnapshot('task-1', context.browserTaskSnapshotGeneration),
    false
  );
});

check('all browser header controls share the live action handler', () => {
  assert.match(app, /header\.append\(heading, taskControls, controls\)/);
  assert.match(app, /header\.addEventListener\('click'[\s\S]*?action === 'pause'/);
  assert.match(app, /browserTaskCommand\('pause', \{ paused:/);
  assert.match(app, /browserTaskCommand\('takeover', \{ active:/);
  assert.match(app, /browserTaskCommand\('stop', \{\}\)/);
});

check('browser console becomes a full-screen mobile surface', () => {
  assert.match(css, /@media \(max-width: 700px\)[^]*?\.frost-browser-console\s*\{[^}]*inset:\s*0/);
  assert.match(css, /\.frost-browser-console-task-controls button\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.frost-browser-console \.frost-browser-console-controls button\s*\{[^}]*width:\s*28px[^}]*border-radius:\s*50%/);
  assert.match(css, /\.frost-browser-console\.is-expanded\s*\{[^}]*inset:\s*16px/);
});

check('console layer clears both Frost surfaces and minimized console releases page space', () => {
  const frostCss = fs.readFileSync(path.join(root, 'public/ui/styles/frost-command-center.css'), 'utf8');
  const layer = Number(css.match(/\.frost-browser-console\s*\{[^}]*z-index:\s*(\d+)/)[1]);
  assert.ok(layer > Number(frostCss.match(/\.frost-cc-surface\s*\{[^}]*z-index:\s*(\d+)/)[1]));
  assert.ok(layer > Number(css.match(/\.frost-panel\s*\{[^}]*z-index:\s*(\d+)/)[1]));
  assert.match(css, /\.frost-browser-console\.is-minimized\s*\{[^}]*bottom:\s*auto/);
});

check('manual takeover invalidates model actions planned from stale snapshots', () => {
  assert.match(taskFlow, /const controlVersion = job\.controlVersion;\s*const current = await options\.snapshot\(job\);[\s\S]*?if \(job\.controlVersion !== controlVersion\) continue;[\s\S]*?const action = await options\.plan\(job, current\);\s*await options\.waitIfPaused\(job\);[\s\S]*?if \(job\.controlVersion !== controlVersion\) continue;/);
  assert.match(worker, /job\.controlVersion \+= 1;[\s\S]*?job\.page\.mouse\.click/);
});

check('stop invalidates in-flight planner work before stale actions or results can publish', () => {
  assert.match(worker, /operation === 'stop'[\s\S]*?job\.cancelled = true;\s*if \(job\.plannerController\) job\.plannerController\.abort\(\);\s*job\.controlVersion \+= 1/);
  assert.match(taskFlow, /const action = await options\.plan\(job, current\);[\s\S]*?if \(job\.cancelled\) throw new Error\('Task stopped'\);[\s\S]*?if \(job\.controlVersion !== controlVersion\) continue;/);
});

check('direct chat excludes task-only and stale search context', () => {
  assert.match(app, /\['agent', 'browser', 'widget'\]\.indexOf\(message\.channel\) === -1/);
  assert.match(app, /window\.SNFXLastRequestPath\.route === 'search'/);
  assert.match(app, /message === latestSearch\.msg/);
});

check('direct chat cannot complete a role-only or truncated SSE stream', () => {
  assert.match(app, /window\.FrostChatStream\.createChatStreamParser/);
  assert.match(app, /streamParser\.finish\(\)/);
  assert.match(app, /failureReason: reason \|\| 'stream_failed'/);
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
  const lifecycle = ['beginPendingModelTurn', '_interruptHttpSpeech'].map(name => {
    const match = voice.match(new RegExp(`^ {2}${name}\\([^]*?^ {2}\\}`, 'm'));
    assert.ok(match, `actual ${name} lifecycle must be exercised`);
    return match[0];
  }).join(',\n');
  function attachVoiceLifecycle(controller) {
    Object.assign(controller, vm.runInNewContext(`({${lifecycle}})`, { window: {} }));
    controller.activeTrigger = () => null;
    controller._armHttpBargeIn = () => {};
    controller._cancelHttpBargeInMonitor = () => {};
    controller._stopAudioPlayback = () => {};
    controller._continueConversation = () => false;
    controller.onInterrupted = () => {};
    controller.onResponseStart = () => {};
    return controller;
  }
  function assertVoiceTurnFinished(controller) {
    assert.strictEqual(controller._pendingModelTurn, null, 'completed dispatch must release its pending turn');
    assert.strictEqual(controller._activeChatAbort, null, 'completed dispatch must release its abort owner');
  }
  const widgetBridge = frost.match(/tryWidgetTask: \(text\) => \{[\s\S]*?\n    \},/);
  assert.ok(widgetBridge, 'actual voice widget bridge must be exercised');
  const detect = app.match(/function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/)[0];
  for (const text of ['Open a Google website and search for something cool.', 'What is the weather tomorrow?']) {
    const calls = [];
    const controller = {
      tryBrowserTask: null,
      tryAgentTask: () => null,
      tryWidgetTask: () => null,
      onRequestPath() {},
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
      controller: attachVoiceLifecycle(controller), console, TextDecoder, AbortController, CHAT_TIMEOUT_MS: 1000,
      window: { SNFXTime: { preferences: { siteTimeZone: 'UTC' } }, FrostSourcePolicy: sourcePolicy,
        FrostChatStream: { createChatStreamParser: () => ({ push() {}, finish() {} }) } },
      explicitVoiceChatProvider: () => '',
      recordVoiceActivity() {}, voiceChatFailureMessage: error => error.message,
      startBrowserTask: async () => { calls.push('browser'); },
    };
    vm.runInNewContext(`${detect}
      this.tryWidgetTask = ({ ${widgetBridge[0]} }).tryWidgetTask;
      controller.tryBrowserTask = text => isExplicitBrowserTask(text) ? startBrowserTask(text) : null;
      controller.tryWidgetTask = tryWidgetTask;
      controller._doChat = ({${method[0]}})._doChat;`, {
      ...context,
      panel: {},
      appendMessageToChat: () => calls.push('widget-message'),
      window: {
        ...context.window,
        SNFXHandleWidgetCommand: () => ({ handled: false, status: 'not_applicable' }),
      },
    });
    await controller._doChat(text);
    assert.deepStrictEqual(calls, text.startsWith('Open') ? ['browser', 'listen'] : ['chat']);
    assertVoiceTurnFinished(controller);
  }
  {
    const calls = [];
    const controller = {
      tryBrowserTask: () => null,
      tryAgentTask: async () => { calls.push('agent'); },
      tryWidgetTask: () => null,
      onRequestPath() {},
      config: {}, chatHistory: [], conversationActive: true,
      _setState() {}, _setStates() {}, resumeListening() { calls.push('listen'); },
    };
    vm.runInNewContext(`
      controller._doChat = ({${method[0]}})._doChat;
    `, {
      controller: attachVoiceLifecycle(controller), console, AbortController, CHAT_TIMEOUT_MS: 1000,
      window: { SNFXTime: { preferences: { siteTimeZone: 'UTC' } }, FrostSourcePolicy: sourcePolicy },
      explicitVoiceChatProvider: () => '',
      recordVoiceActivity() {}, voiceChatFailureMessage: error => error.message,
    });
    await controller._doChat('Turn off the office lights');
    assert.deepStrictEqual(calls, ['agent', 'listen']);
    assertVoiceTurnFinished(controller);
  }
  {
    let fetchCalls = 0;
    const errors = [];
    const controller = {
      tryBrowserTask: () => null,
      tryAgentTask: () => null,
      tryWidgetTask: () => null,
      resolveTurnRoute: async () => ({
        route: 'routing-error',
        status: 503,
        reason: 'homeassistant_classifier_unavailable',
        error: 'Home Assistant routing classifier is unavailable',
      }),
      onRequestPath() {},
      config: { CHAT_ENDPOINT: '/api/ai/chat', CHAT_MODEL: 'voice-model' },
      chatHistory: [],
      conversationActive: true,
      _setState() {},
      _setStates() {},
      resumeListening() {},
      async _fetchWithRetry() {
        fetchCalls++;
        throw new Error('must not fetch');
      },
      isMcpEnabled: () => false,
      onError: message => errors.push(message),
    };
    vm.runInNewContext(`
      controller._doChat = ({${method[0]}})._doChat;
    `, {
      controller: attachVoiceLifecycle(controller), console, AbortController, CHAT_TIMEOUT_MS: 1000,
      window: { SNFXTime: { preferences: { siteTimeZone: 'UTC' } }, FrostSourcePolicy: sourcePolicy },
      explicitVoiceChatProvider: () => '',
      recordVoiceActivity() {},
      voiceChatFailureMessage: error => error.message,
    });
    await controller._doChat('Are the office lights on?');
    assert.strictEqual(fetchCalls, 0);
    assert.deepStrictEqual(errors, ['Home Assistant routing classifier is unavailable']);
    assertVoiceTurnFinished(controller);
  }
  {
    let requestBody;
    const controller = {
      tryBrowserTask: () => null,
      tryAgentTask: () => null,
      tryWidgetTask: () => null,
      resolveTurnRoute: async () => ({
        route: 'homeassistant',
        provider: 'openclaw',
        capabilityProfiles: ['home-read', 'home-control'],
      }),
      onRequestPath() {},
      config: { CHAT_ENDPOINT: '/api/ai/chat', CHAT_MODEL: 'voice-model' },
      chatHistory: [],
      conversationActive: true,
      _setState() {},
      _setStates() {},
      resumeListening() {},
      async _fetchWithRetry(_url, options) {
        requestBody = JSON.parse(options.body);
        return {
          ok: true,
          headers: { get: () => null },
          body: { getReader: () => ({ read: async () => ({ done: true }) }) },
        };
      },
      _createStreamingSpeech: () => ({ finish: async () => {}, feed() {} }),
      isMcpEnabled: () => false,
      onResponseComplete() {},
      onError: message => { throw new Error(message); },
    };
    vm.runInNewContext(`
      controller._doChat = ({${method[0]}})._doChat;
    `, {
      controller: attachVoiceLifecycle(controller), console, TextDecoder, AbortController, CHAT_TIMEOUT_MS: 1000,
      window: { SNFXTime: { preferences: { siteTimeZone: 'UTC' } }, FrostSourcePolicy: sourcePolicy,
        FrostChatStream: { createChatStreamParser: () => ({ push() {}, finish() {} }) } },
      explicitVoiceChatProvider: () => 'local',
      recordVoiceActivity() {},
      voiceChatFailureMessage: error => error.message,
    });
    await controller._doChat('Turn off the office lights');
    assert.strictEqual(requestBody.provider, 'openclaw');
    assert.strictEqual(requestBody.mcp, true);
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(requestBody.capabilityProfiles)),
      ['home-read', 'home-control'],
    );
    assertVoiceTurnFinished(controller);
  }
  for (const route of ['browser', 'agent']) {
    const calls = [];
    let resolveTask;
    let agentSignal;
    const task = new Promise(resolve => { resolveTask = resolve; });
    const controller = attachVoiceLifecycle({
      tryBrowserTask: () => route === 'browser' ? (calls.push('browser'), task) : null,
      tryAgentTask: (_text, options) => {
        if (route !== 'agent') return null;
        agentSignal = options.signal;
        calls.push('agent');
        return task;
      },
      tryWidgetTask: () => null,
      config: {}, chatHistory: [], conversationActive: true,
      _setState() {}, _setStates() {},
      resumeListening() { calls.push('listen'); },
      async _fetchWithRetry() { throw new Error('task route must not dispatch chat'); },
      onError(message) { throw new Error(message); },
    });
    vm.runInNewContext(`controller._doChat = ({${method[0]}})._doChat;`, {
      controller, console, AbortController, CHAT_TIMEOUT_MS: 1000,
      window: { SNFXTime: { preferences: { siteTimeZone: 'UTC' } }, FrostSourcePolicy: sourcePolicy },
      explicitVoiceChatProvider: () => '',
      recordVoiceActivity() {}, voiceChatFailureMessage: error => error.message,
    });
    const pending = controller._doChat('A bounded task request');
    const oldTurn = controller._pendingModelTurn;
    assert.ok(oldTurn, 'task route must establish pending-model ownership');
    controller._interruptHttpSpeech();
    assert.strictEqual(oldTurn.interrupted, true);
    if (route === 'agent') {
      assert.ok(agentSignal instanceof AbortSignal, 'agent dispatch must receive its actual abort signal');
      assert.strictEqual(agentSignal.aborted, true, 'voice interruption must propagate to the agent hook');
    }
    const replacement = controller.beginPendingModelTurn(() => {}, { voiceInput: true });
    resolveTask({});
    await pending;
    assert.deepStrictEqual(calls, [route], 'late task completion must not dispatch chat or resume old listening');
    assert.strictEqual(controller._pendingModelTurn, replacement,
      'late task cleanup must not release the replacement pending turn');
    replacement.finish();
    assertVoiceTurnFinished(controller);
  }
  checks++;
  console.log('  ok  actual voice dispatcher shares browser and agent routing without duplicate chat dispatch');
  console.log(`\n  ${checks} checks passed\n`);
}
checkVoiceDispatch().catch(error => { console.error(error); process.exitCode = 1; });
