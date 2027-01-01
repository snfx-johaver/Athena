'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const express = require('express');
const { createNativeBrowser, createNativeBrowserRouter } = require('../lib/nativeBrowser');
const { decodeFrame, captureNativeBrowserFrame } = require('../lib/nativeBrowserFrame');
const { connectGateway } = require('../lib/openclawCopilotAuth');
const { nativeConversationBinding } = require('../lib/nativeAgentMode');
const { createChatHistoryRepository } = require('../migrate/chatHistoryRepository');
const ui = require('../public/js/frost/nativeBrowser');

const id = 'e96baba3-8634-4c07-8bf2-7aa878184e3a';
const agent = { id, mode: 'agent', provider: 'openclaw' };
const image = { mimeType: 'image/jpeg', image: '/9j/2Q==', width: 800, height: 600, url: 'https://fixture.invalid/' };
test('native Browser tab operations share the session dashboard through native runtime admission, not scope hints or prompt parsing', async () => {
  const { registerBrowserDashboardBinding } = await import('../integrations/openclaw/snfx-board-publisher/browser-dashboard.mjs');
  const calls = [], errors = [];
  const context = { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: 'physical', runId: 'turn',
    abortSignal: new AbortController().signal };
  let handler, widget, mutate, paused = false;
  const gateway = {
    readGatewayToolOperatorScopes() { throw new Error('A presentation hint must not replace native RPC admission'); },
    async callGatewayTool(method, _options, params, options) {
      calls.push({ method, params, options });
      assert.equal(options.scopes, undefined, 'The hook must not manufacture operator grants');
      assert.equal(options.requireAgentRuntimeIdentity, true);
      assert.equal(options.signal, context.abortSignal);
      if (mutate) return mutate(method, params);
      if (method === 'sessions.describe') return { session: {
        key: context.sessionKey, sessionId: context.sessionId, lifecycleRevision: 1,
        category: 'frost-agent',
      } };
      if (method === 'board.widget.put') {
        widget = { name: params.name, instanceId: 'widget-instance', contentKind: params.content.kind,
          pluginKind: params.content.pluginKind, props: params.content.props };
      }
      if (method.startsWith('board.')) return { sessionKey: context.sessionKey, widgets: widget ? [widget] : [] };
      assert.equal(method, 'browser.dashboard.request');
      assert.deepEqual(params.dashboard, { name: widget.name, instanceId: widget.instanceId });
      if (params.method === 'POST') {
        assert.deepEqual(params.body, { resume: true });
        paused = false;
      }
      return { sessionKey: context.sessionKey, name: widget.name, instanceId: widget.instanceId,
        paused, browserTab: { target: 'host', targetId: 'owned-tab', profile: 'native-default' } };
    },
  };
  registerBrowserDashboardBinding({
    on(name, callback) { assert.equal(name, 'before_tool_call'); handler = callback; },
    logger: { error: message => errors.push(message) },
  }, { loadGateway: async () => gateway });
  const invoke = (params, ctx = context) => handler({ toolName: 'browser', params }, ctx);
  const opened = await invoke({ action: 'open', targetUrl: 'https://fixture.invalid/' });
  assert.deepEqual(opened.params, { action: 'open', dashboard: 'snfx-browser', targetUrl: undefined, url: undefined });
  assert.equal(widget.props.url, 'https://fixture.invalid/');
  assert.equal(calls.filter(call => call.method === 'board.widget.put').length, 1);
  assert(calls.every(call => !['browser.request', 'chat.send', 'agent'].includes(call.method)));
  const navigate = await invoke({ action: 'open', targetUrl: 'https://fixture.invalid/next' });
  assert.equal(navigate.params.action, 'navigate');
  assert.equal(navigate.params.dashboard, widget.name);
  assert.equal(navigate.params.targetUrl, 'https://fixture.invalid/next');
  assert.equal(calls.filter(call => call.method === 'board.widget.put').length, 1,
    'Reuse the actual dashboard instead of replacing its isolated context');
  paused = true;
  const resumed = await invoke({ action: 'open', targetUrl: 'https://fixture.invalid/reopened' });
  assert.equal(resumed.params.action, 'navigate');
  assert.equal(resumed.params.targetUrl, 'https://fixture.invalid/reopened');
  assert.equal(paused, false);
  assert.equal(calls.filter(call => call.method === 'browser.dashboard.request' && call.params.method === 'POST').length, 1);
  widget = null;
  const putsBefore = calls.filter(call => call.method === 'board.widget.put').length;
  const parallel = await Promise.all([
    invoke({ action: 'open', targetUrl: 'https://fixture.invalid/first' }),
    invoke({ action: 'open', targetUrl: 'https://fixture.invalid/second' }),
  ]);
  assert(parallel.every(result => result.params.dashboard === 'snfx-browser'));
  assert.equal(calls.filter(call => call.method === 'board.widget.put').length - putsBefore, 1,
    'Concurrent ordinary opens must not replace the first dashboard instance');
  for (const id of ['browser', 'openclaw:browser:browser']) {
    const deferred = await handler({ toolName: 'tool_call',
      params: { id, args: { action: 'open', targetUrl: 'https://fixture.invalid/deferred' } } }, context);
    assert.equal(deferred.params.id, id);
    assert.equal(deferred.params.args.action, 'navigate');
    assert.equal(deferred.params.args.dashboard, 'snfx-browser');
  }
  const beforeOtherTool = calls.length;
  assert.equal(await handler({ toolName: 'tool_call',
    params: { id: 'unrelated', args: { action: 'open', targetUrl: image.url } } }, context), undefined);
  assert.equal(calls.length, beforeOtherTool);
  assert.equal((await invoke({ action: 'snapshot', targetId: 'owned-tab' })).params.targetId, undefined);
  assert.equal((await invoke({ action: 'snapshot', targetId: 'foreign-tab' })).block, true);
  assert.equal((await invoke({ action: 'close' })).params.dashboard, widget.name);
  for (const params of [{ action: 'status' }, { action: 'open', dashboard: 'explicit' },
    { action: 'open', profile: 'explicit' }, { action: 'open', node: 'remote' },
    { action: 'open', target: 'sandbox' }]) {
    const before = calls.length;
    assert.equal(await invoke(params), undefined);
    assert.equal(calls.length, before, 'Explicit native routing must remain untouched');
  }
  widget = null;
  for (const targetUrl of ['file:///private', 'javascript:alert(1)', 'https://user:password@fixture.invalid']) {
    assert.equal((await invoke({ action: 'open', targetUrl })).block, true);
    assert.equal(widget, null);
  }
  assert.equal((await invoke({ action: 'open', targetUrl: image.url }, { ...context, sessionId: '' })).block, true);
  widget = { name: 'snfx-browser', instanceId: 'collision', contentKind: 'html' };
  assert.equal((await invoke({ action: 'open', targetUrl: image.url })).block, true);
  for (const response of [{ session: { key: 'foreign', sessionId: 'physical' } },
    { session: { key: context.sessionKey, sessionId: 'retired' } },
    { session: { key: context.sessionKey, sessionId: 'physical', archived: true } }]) {
    mutate = () => response;
    assert.equal((await invoke({ action: 'open', targetUrl: image.url })).block, true);
  }
  for (const category of ['frost-chat', 'frost-code', undefined]) {
    widget = null;
    mutate = method => {
      assert.equal(method, 'sessions.describe', 'Non-Agent experiences must be denied before board access');
      return { session: { key: context.sessionKey, sessionId: context.sessionId, category } };
    };
    const before = calls.length;
    assert.equal((await invoke({ action: 'open', targetUrl: image.url })).block, true);
    assert.deepEqual(calls.slice(before).map(call => call.method), ['sessions.describe']);
  }
  let descriptions = 0;
  widget = null;
  mutate = method => method === 'sessions.describe' ? { session: { key: context.sessionKey,
    sessionId: context.sessionId, lifecycleRevision: ++descriptions, category: 'frost-agent' } }
    : { sessionKey: context.sessionKey, widgets: [] };
  assert.equal((await invoke({ action: 'open', targetUrl: image.url })).block, true,
    'Session retirement between inspection and creation must block the operation');
  assert(errors.length > 0, 'Binding failures must be logged, not swallowed into host-tab fallback');
});

test('runtime-requested browser view selects the exact existing widget without navigating another tab', async () => {
  const requests = [];
  const dashboard = { name: 'owned-browser', instanceId: 'owned-instance', running: true,
    paused: false, url: image.url };
  const controller = ui.createController({ render() {}, status() {},
    fetch: async (url, options) => {
      const operation = url.split('/').at(-1);
      requests.push({ operation, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ available: true, dashboards: [dashboard], dashboard,
        ...(operation === 'frame' ? { frame: image } : {}) }) };
    } });
  const result = await controller.open({ conversationId: id,
    dashboard: { name: dashboard.name, instanceId: dashboard.instanceId }, isCurrent: () => true });
  assert.deepEqual(requests, [
    { operation: 'state', body: { name: dashboard.name, instanceId: dashboard.instanceId } },
    { operation: 'frame', body: { name: dashboard.name, instanceId: dashboard.instanceId } },
  ]);
  assert.deepEqual(result.frame, image);
});

test('owned native Browser result opens its exact viewer once; stale turns cannot display it', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const start = source.indexOf('              var nativeBrowserProgress = eventData && eventData.metadata;');
  const end = source.indexOf("              if (nativeTurn && eventType === 'task.presentation_requested'", start);
  assert(start > 0 && end > start);
  const opened = [], errors = [];
  let owned = true;
  const dashboard = { name: 'snfx-browser', instanceId: 'native-instance', paused: false };
  const context = vm.createContext({
    nativeTurn: true, eventType: 'task.progress',
    eventData: { metadata: { code: 'tool_result_received', tool: 'browser', runtimeRunId: 'native-run', browserDashboard: dashboard } },
    task: { repository_context: { nativeAgent: { runId: 'native-run' } } },
    turn: { generation: 1 }, clientTurnGeneration: 1,
    nativeComposer: { applyRuntimeProgress() {} },
    ownsConversation: () => owned,
    nativeBrowserOpening: false, nativeBrowserView: null,
    openNativeBrowser: async (...args) => { opened.push(args); },
    appendMessage: (...args) => errors.push(args),
  });
  const run = () => vm.runInContext(source.slice(start, end), context);
  run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], undefined, 'Present the native view, not a second navigation from its URL');
  assert.equal(opened[0][2], dashboard);
  assert.equal(opened[0][3](), true);
  run();
  assert.equal(opened.length, 1, 'Deferred wrapper echoes must not open the window twice');
  owned = false;
  assert.equal(opened[0][3](), false, 'Late viewer fetches remain fenced by current turn ownership');
  for (const change of [
    () => { owned = false; },
    () => { context.eventData.metadata.runtimeRunId = 'foreign'; },
    () => { context.turn.generation = 0; },
    () => { context.eventData.metadata.browserDashboard = undefined; },
    () => { context.eventData.metadata.browserDashboard = { ...dashboard, paused: true }; },
  ]) {
    owned = true;
    context.turn = { generation: 1 };
    context.eventData.metadata.runtimeRunId = 'native-run';
    context.eventData.metadata.browserDashboard = dashboard;
    change();
    run();
    assert.equal(opened.length, 1);
  }
  assert.deepEqual(errors, []);
});

test('simple URL controls are narrow, explicit and never consume compound, quoted or negated objectives', () => {
  for (const [text, url] of [
    ['Open a browser to google.com.', 'https://google.com/'],
    ['Please open https://example.com/path?q=1', 'https://example.com/path?q=1'],
    ['Can you navigate to www.example.com', 'https://www.example.com/'],
    ['Go to https://example.com/path please', 'https://example.com/path'],
    ['Open the browser at example.com', 'https://example.com/'],
    ['open google.com in my browser', 'https://google.com/'],
  ]) assert.equal(ui.navigationUrl(text), url, text);
  for (const text of [null, '', 'Do not open a browser to example.com', 'Never open https://example.com',
    'Explain "Open https://example.com"', 'Open https://example.com and sign in',
    'Search for weather in a browser', 'Open javascript:alert(1)', 'Open file:///private',
    'Open https://user:password@example.com', 'Open a browser', 'What is example.com?',
    'Open https://example.com then fill the form']) assert.equal(ui.navigationUrl(text), null, text);
  for (const text of ['Open a browser', 'Please open the browser.', 'Can you open browser please']) {
    assert.equal(ui.isOpenCommand(text), true, text);
  }
  for (const text of ['Do not open the browser', 'Open a browser and search for cats', 'Open a browser to example.com']) {
    assert.equal(ui.isOpenCommand(text), false, text);
  }
  assert.equal(ui.isCloseCommand('Close the browser window'), true);
  assert.equal(ui.isCloseCommand('Do not close the browser'), false);
  assert.equal(ui.isCloseCommand('Close the browser and delete the history'), false);
});

test('native browser deadline reports an unconfirmed outcome and never retries a stalled request', async () => {
  const operations = [], statuses = [];
  let signal;
  const controller = ui.createController({
    timeoutMs: 20,
    status: value => statuses.push(value),
    render() {},
    fetch: async (url, init) => {
      const operation = url.split('/').at(-1);
      operations.push(operation);
      if (operation === 'state') return { ok: true, json: async () => ({ available: true, dashboards: [] }) };
      signal = init.signal;
      return new Promise(() => {});
    },
  });
  await assert.rejects(controller.open({ conversationId: id, url: image.url, isCurrent: () => true }),
    /timed out.*outcome is unconfirmed/);
  assert.equal(signal.aborted, true);
  assert.deepEqual(operations, ['state', 'open']);
  assert.match(statuses.at(-1), /timed out/);
});

test('native browser background acknowledgement precedes the actual result and failures remain failures', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const start = source.indexOf('      function queueNativeBrowserNavigation(');
  const end = source.indexOf("\n      window.addEventListener('frost:browser-task-launch'", start);
  assert(start >= 0 && end > start);
  for (const failure of [null, 'interrupted', 'timed out; outcome unconfirmed', 'native service unavailable']) {
    let settle;
    const operation = new Promise((resolve, reject) => { settle = failure && failure !== 'interrupted' ? reject : resolve; });
    const messages = [], reports = [], events = [];
    const sandbox = {
      window: { SNFXNativeBrowser: ui }, browserConversationGeneration: 1,
      backgroundPhrase: (_text, _kind, phase) => phase === 'complete' ? 'Browser opened.'
        : phase === 'failed' ? 'Browser request returned an error.'
          : phase === 'uncertain' ? 'Browser outcome unconfirmed.' : 'Opening the browser.',
      tryNativeBrowserNavigation: () => operation,
      appendMessage: (role, text) => messages.push({ role, text }),
      chatHistory: [], persistDurableMessage() {}, interactionMode: 'agent',
      inputEl: { value: 'open google.com in my browser', style: {} },
      reportBrowserTaskState: detail => reports.push(detail),
      document: { dispatchEvent: event => events.push(event.detail) },
      CustomEvent: class { constructor(_name, options) { this.detail = options.detail; } },
    };
    vm.runInNewContext(source.slice(start, end), sandbox);
    const acknowledgement = await sandbox.queueNativeBrowserNavigation('open google.com in my browser', 'text');
    assert.equal(acknowledgement.backgroundPending, true);
    assert.deepEqual(messages.map(row => row.text), ['open google.com in my browser', 'Opening the browser.']);
    assert.equal(acknowledgement.acknowledgement, messages[1].text);
    assert.equal(events.length, 0);
    settle(failure === 'interrupted' ? null : failure ? new Error(failure) : { status: 'completed' });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(messages.at(-1).text, !failure ? /Browser opened/ : failure === 'interrupted' ? /unconfirmed/
      : failure.includes('unconfirmed') ? /unconfirmed.*timed out/ : /error.*unavailable/);
    assert.equal(events.length, 1);
    assert.equal(events[0].backgroundTask, true);
    if (failure) {
      assert.equal(reports.at(-1).status, 'failed');
      assert.match(events[0].text, failure === 'interrupted' || failure.includes('unconfirmed') ? /unconfirmed/i : /error/i);
    }
  }
});

test('five background launches select local, distinct, language-matched acknowledgements before completion', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const helperStart = source.indexOf('      function backgroundPhrase(');
  const helperEnd = source.indexOf('      function acknowledgeBackgroundTask(', helperStart);
  const queueStart = source.indexOf('      function queueNativeBrowserNavigation(');
  const queueEnd = source.indexOf("\n      window.addEventListener('frost:browser-task-launch'", queueStart);
  assert(helperStart >= 0 && helperEnd > helperStart && queueStart >= 0 && queueEnd > queueStart);
  const acknowledgements = require('../public/js/frost/acknowledgements');
  const messages = [], completions = [], operations = [];
  const sandbox = {
    window: { SNFXNativeBrowser: { navigationUrl: () => 'https://example.invalid/', isOpenCommand: () => true },
      SNFXAcknowledgements: acknowledgements, FrostPersona: { userName: () => 'Taylor' } },
    document: { documentElement: { lang: 'en' }, dispatchEvent: event => completions.push(event.detail) },
    CustomEvent: class { constructor(_name, options) { this.detail = options.detail; } },
    browserConversationGeneration: 1, chatHistory: [], interactionMode: 'agent',
    inputEl: { value: '', style: {} }, persistDurableMessage() {}, reportBrowserTaskState() {},
    appendMessage: (role, text) => messages.push({ role, text }),
    tryNativeBrowserNavigation: () => new Promise(resolve => operations.push(resolve)),
  };
  vm.runInNewContext(source.slice(helperStart, helperEnd) + source.slice(queueStart, queueEnd), sandbox);
  for (const [request, expected] of [
    ['Open my browser', /^(Opening|Pulling|Starting|Bringing|I'll)/],
    ['Open mijn browser', /^(Ik |De browser)/],
  ]) {
    const selected = [];
    for (let index = 0; index < 5; index++) {
      const start = performance.now();
      const result = await sandbox.queueNativeBrowserNavigation(request, 'voice');
      assert(performance.now() - start < 1000, 'local acknowledgement must precede the unresolved operation within one second');
      assert.equal(result.backgroundPending, true);
      assert.match(result.acknowledgement, expected);
      assert(!selected.slice(-3).includes(result.acknowledgement));
      assert(result.acknowledgement.trim().split(/\s+/).length <= 6);
      assert.equal(messages.at(-1).text, result.acknowledgement);
      selected.push(result.acknowledgement);
    }
  }
  assert.equal(completions.length, 0, 'Acknowledgements cannot impersonate completed work');
  for (const resolve of operations) resolve({ status: 'completed' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(completions.length, 10);
  assert(completions.every(event => event.backgroundTask && event.text.trim().split(/\s+/).length <= 6));
  for (const [group, expected] of [
    [completions.slice(0, 5), /^(Done|The browser|Browser opened)/],
    [completions.slice(5, 10), /^(Klaar|De browser|Browser geopend)/],
  ]) {
    const previous = [];
    for (const event of group) {
      assert(!previous.slice(-3).includes(event.text), 'same-context completion notices must rotate');
      assert.match(event.text, expected);
      previous.push(event.text);
    }
  }
});

test('generic local phrases enforce recent-history and personal-address quotas', () => {
  const selector = require('../public/js/frost/acknowledgements');
  for (const language of ['en', 'nl']) {
    const previous = [];
    const perPhase = { ack: [], complete: [] };
    for (let index = 0; index < 100; index++) {
      const phase = index % 2 ? 'complete' : 'ack';
      const text = selector.select({ language, name: 'Taylor Example', phase });
      assert(!previous.slice(-3).includes(text));
      assert(text.trim().split(/\s+/).length <= 6);
      assert(!text.includes('!'));
      assert(!(/\bsir\b/i.test(text) && text.includes('Taylor')));
      const window = [...previous.slice(-4), text];
      assert(window.filter(value => /\bsir\b/i.test(value)).length <= 1);
      assert(window.filter(value => value.includes('Taylor')).length <= 1);
      const phaseWindow = [...perPhase[phase].slice(-4), text];
      assert(phaseWindow.filter(value => /\bsir\b/i.test(value)).length <= 1);
      assert(phaseWindow.filter(value => value.includes('Taylor')).length <= 1);
      previous.push(text);
      perPhase[phase].push(text);
    }
  }
});

test('handoff acknowledgements rotate all requested phrases within the six-word limit', () => {
  const selector = require('../public/js/frost/acknowledgements');
  for (const [language, expected] of [
    ['en', ["I'll report back when it's done.", "I'll come back on that."]],
    ['nl', ['Ik laat het je weten.', 'Ik kom erop terug.']],
  ]) {
    const previous = [];
    for (let index = 0; index < 12; index++) {
      const text = selector.select({ language, kind: 'handoff' });
      assert(!previous.slice(-3).includes(text));
      assert(text.split(/\s+/).length <= 6);
      assert(!/\?|frontier|Activity/.test(text));
      previous.push(text);
    }
    for (const phrase of expected) assert(previous.includes(phrase), phrase);
  }
});

test('browser addresses normalize scheme-less web URLs while preserving HTTP(S) and rejecting non-web schemes', () => {
  for (const [input, expected] of [
    ['www.google.com', 'https://www.google.com/'],
    [' www.example.com:8443/path?q=1#section ', 'https://www.example.com:8443/path?q=1#section'],
    ['example.com/path', 'https://example.com/path'],
    ['aka.ms/something', 'https://aka.ms/something'],
    ['aka.ms/something?q=1#section', 'https://aka.ms/something?q=1#section'],
    ['b\u00fccher.de/path', 'https://xn--bcher-kva.de/path'],
    ['127.0.0.1:8443/path', 'https://127.0.0.1:8443/path'],
    ['localhost:3000/path', 'https://localhost:3000/path'],
    ['[::1]:8443/path', 'https://[::1]:8443/path'],
    ['http://www.example.com/path', 'http://www.example.com/path'],
    ['https://www.example.com/path', 'https://www.example.com/path'],
  ]) assert.equal(ui.addressUrl(input), expected);
  for (const input of ['', 'not a website', 'javascript:alert(1)', 'file:/private', 'data:text/html,hi',
    'ftp://www.example.com', 'https://user:password@example.com', 'https://example.com/\npath', 'user@example.com', null]) {
    assert.equal(ui.addressUrl(input), null);
  }
});

function fixture(create = createNativeBrowser) {
  const calls = [];
  let sessionKey;
  const state = { conversation: agent, sessionId: 'physical-1', revision: 'lifecycle-1',
    widget: { name: 'snfx-browser', instanceId: 'browser-instance-1', revision: 1,
      contentKind: 'plugin', pluginKind: 'browser:dashboard', props: { url: 'https://fixture.invalid/' } },
    paused: false, running: true, stops: 0, connections: 0, frames: 0, selected: true, otherWidgets: [] };
  const readConversation = async (owner, conversationId) => owner === 'fixture-owner' && conversationId === id
    ? state.conversation : null;
  const board = () => ({ sessionKey: state.boardKey || sessionKey,
    widgets: [...state.otherWidgets, ...(state.widget ? [state.widget] : [])] });
  const connection = {
    methods: ['sessions.describe', 'sessions.create', 'board.get', 'board.widget.put', 'browser.dashboard.request'],
    stop() { state.stops++; },
    async request(method, params) {
      calls.push({ method, params });
      if (state.beforeRequest) await state.beforeRequest(method, params);
      sessionKey = params.sessionKey || params.key;
      if (state.error) throw new Error('Fixture native request failed');
      if (method === 'sessions.describe') return { session: state.sessionId === null ? null
        : { key: sessionKey, sessionId: state.sessionId, lifecycleRevision: state.revision } };
      if (method === 'sessions.create') {
        state.sessionId = 'created-physical';
        return { ok: true, key: sessionKey, sessionId: state.sessionId, runStarted: false };
      }
      if (method === 'board.get') return board();
      if (method === 'board.widget.put') {
        state.widget = { ...state.widget, name: params.name, instanceId: 'created-widget',
          revision: 1, contentKind: params.content.kind, pluginKind: params.content.pluginKind, props: params.content.props };
        return board();
      }
      assert.equal(method, 'browser.dashboard.request');
      assert.equal(params.agentId, state.conversation.native_agent_id || 'frost');
      assert.deepEqual(params.dashboard, { name: state.widget.name, instanceId: state.widget.instanceId });
      if (params.path === '/dashboard') {
        if (params.method === 'POST') { state.paused = false; state.running = !state.openWithoutTab; }
        if (params.method === 'DELETE') { state.paused = true; state.running = false; }
        return { sessionKey, ...params.dashboard, paused: state.paused,
          url: state.widget.props.url, ...(state.running
            ? { browserTab: { target: 'host', profile: 'private-native-profile', targetId: 'private-target' } } : {}) };
      }
      if (params.path === '/navigate') {
        state.paused = false;
        state.running = true;
        state.widget.props.url = params.body.url;
      }
      if (params.path === '/screencast') return { token: 'a'.repeat(48),
        wsPath: '/browser/screencast?token=' + 'a'.repeat(48), expiresAtMs: Date.now() + 60000 };
      return { ok: true };
    },
  };
  const browser = create({
    enabled: () => state.selected, readConversation,
    connect: async () => { state.connections++; return connection; },
    captureFrame: async () => {
      assert.equal(state.stops, state.connections - 1, 'The requesting SDK connection must remain alive for its native viewer');
      state.frames++;
      if (state.duringFrame) await state.duringFrame();
      return Object.hasOwn(state, 'frameResult') ? state.frameResult : image;
    },
  });
  return { state, calls, connection, browser,
    execute: (operation, body = {}) => browser.execute('fixture-owner', id, operation, body) };
}

test('native browser derives the existing owned main session and projects only native browser data', async () => {
  const f = fixture();
  const binding = await nativeConversationBinding(id, 'fixture-owner', async () => agent);
  const result = await f.execute('open');
  assert.equal(f.calls[0].params.key, binding.sessionKey);
  assert.deepEqual(result.frame, image);
  assert.equal(result.dashboard.instanceId, 'browser-instance-1');
  assert.equal(result.dashboard.running, true);
  assert.equal(result.dashboard.browserTab, undefined);
  assert.equal(result.token, undefined);
  assert.equal(f.state.stops, 1);
  assert.ok(f.calls.every(call => !['agent', 'chat.send', 'config.patch', 'browser.request'].includes(call.method)));
  assert.ok(!JSON.stringify(result).includes('private-native-profile'));
});

test('native browser stays bound to the selected native agent and physical session', async () => {
  const f = fixture();
  f.state.conversation = { ...agent, native_agent_id: 'forge',
    native_session_key: 'agent:forge:existing-conversation', native_session_id: f.state.sessionId };
  await f.execute('open');
  assert(f.calls.every(call => call.params.agentId === 'forge'));
  assert(f.calls.every(call => (call.params.key || call.params.sessionKey) === 'agent:forge:existing-conversation'));
  f.state.sessionId = 'replaced-physical-session';
  const previous = f.calls.length;
  await assert.rejects(f.execute('open'), error => error.code === 'native_browser_session_unavailable');
  assert(f.calls.slice(previous).every(call => call.method === 'sessions.describe'),
    'A reset must not create a replacement session, widget or browser');
});

test('missing session/widget is created only by explicit open with a URL, without inference or other board changes', async () => {
  const f = fixture();
  f.state.sessionId = null;
  f.state.widget = null;
  f.state.otherWidgets = [{ name: 'snfx-browser', contentKind: 'html', html: 'Keep this unrelated native widget' }];
  assert.equal((await f.execute('state')).dashboard, null);
  assert.equal(f.calls.some(call => call.method === 'sessions.create'), false);
  await f.execute('open', { url: 'https://fixture.invalid/start' });
  const put = f.calls.find(call => call.method === 'board.widget.put');
  assert.match(put.params.name, /^snfx-browser-[a-f0-9-]{36}$/);
  assert.deepEqual(put.params.content, { kind: 'plugin', pluginKind: 'browser:dashboard',
    props: { url: 'https://fixture.invalid/start' } });
  assert.equal(f.calls.some(call => call.method === 'board.update'), false);
  assert.equal(f.calls.some(call => call.params.path === '/navigate'), false,
    'A newly created widget must not navigate twice');
  assert.deepEqual(f.state.otherWidgets, [{ name: 'snfx-browser', contentKind: 'html', html: 'Keep this unrelated native widget' }]);
  const invalid = fixture();
  invalid.state.widget = null;
  await assert.rejects(invalid.execute('open'), /Enter an address/);
  assert.equal(invalid.calls.some(call => call.method === 'board.widget.put'), false);
});

test('native inspect without a resident tab is not ready; only explicit open starts it and honors a new address', async () => {
  const f = fixture();
  f.state.running = false;
  const inspected = await f.execute('state');
  assert.equal(inspected.dashboard.paused, false, 'Native inspect may be unpaused without a resident browser');
  assert.equal(inspected.dashboard.running, false);
  assert.equal(f.state.frames, 0);
  for (const operation of ['frame', 'navigate', 'act']) {
    await assert.rejects(f.execute(operation, { instanceId: 'browser-instance-1',
      ...(operation === 'navigate' ? { url: 'https://fixture.invalid/new' } : {}),
      ...(operation === 'act' ? { action: { kind: 'press', key: 'Enter' } } : {}) }),
    error => error.code === 'native_browser_not_running');
  }
  assert.equal(f.calls.some(call => ['/act', '/navigate', '/screencast'].includes(call.params.path)), false);
  const opened = await f.execute('open', { url: 'https://fixture.invalid/new' });
  assert.equal(opened.dashboard.running, true);
  assert.deepEqual(f.calls.find(call => call.params.path === '/navigate').params.body,
    { url: 'https://fixture.invalid/new' }, 'Explicit open with a new URL must not silently ignore it');
  const brokenOpen = fixture();
  brokenOpen.state.openWithoutTab = true;
  await assert.rejects(brokenOpen.execute('open'), /did not start/);
  assert.equal(brokenOpen.state.frames, 0);
  const filename = require.resolve('../lib/nativeBrowser');
  const source = fs.readFileSync(filename, 'utf8');
  const guard = 'if (!dashboard.running) fail(';
  assert.equal(source.split(guard).length, 2);
  const changed = new Module(filename, module);
  changed.filename = filename;
  changed.paths = module.paths;
  changed._compile(source.replace(guard, 'if (false) fail('), filename);
  const mutated = fixture(changed.exports.createNativeBrowser);
  mutated.state.running = false;
  await assert.rejects(assert.rejects(mutated.execute('act', { instanceId: 'browser-instance-1',
    action: { kind: 'press', key: 'Enter' } }), /Open the native browser/), /Missing expected rejection/);
  assert.equal(mutated.calls.some(call => call.params.path === '/act'), true,
    'The planted guard removal must actually admit an action into a non-running view');
});

test('explicit open resumes an existing paused or stopped native browser before navigating', async () => {
  for (const paused of [false, true]) {
    const f = fixture();
    f.state.running = false;
    f.state.paused = paused;
    const opened = await f.execute('open', {
      name: 'snfx-browser',
      instanceId: 'browser-instance-1',
      url: 'https://fixture.invalid/resumed',
    });
    assert.equal(opened.dashboard.running, true);
    assert.equal(opened.dashboard.paused, false);
    assert.deepEqual(opened.frame, image);
    assert.deepEqual(f.calls.find(call => call.params.path === '/dashboard' && call.params.method === 'POST').params.body,
      { resume: true });
    assert.deepEqual(f.calls.find(call => call.params.path === '/navigate').params.body,
      { url: 'https://fixture.invalid/resumed' });
  }
});

test('foreign ownership, disabled native mode, forged selectors and invalid actions cannot reach Gateway effects', async () => {
  const f = fixture();
  await assert.rejects(f.browser.execute('another-owner', id, 'open', {}), /not found/);
  assert.equal(f.state.connections, 0);
  f.state.selected = false;
  await assert.rejects(f.execute('open'), /not selected/);
  f.state.selected = true;
  for (const key of ['sessionKey', 'agentId', 'targetId', 'profile', 'node', 'path', 'method']) {
    await assert.rejects(f.execute('open', { [key]: 'forged' }), /Unsupported/);
  }
  for (const action of [{ kind: 'evaluate', fn: 'evil()' }, { kind: 'clickCoords', x: -1, y: 0 },
    { kind: 'insertText', text: '' }, { kind: 'press', key: 'Enter', targetId: 'forged' }]) {
    await assert.rejects(f.execute('act', { action }), /Use a click|Unsupported/);
  }
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'https://name:secret@fixture.invalid',
    ['https://fixture.invalid/']]) {
    await assert.rejects(f.execute('open', { url }), /HTTP/);
  }
  assert.equal(f.state.connections, 0);
});

test('native instance, physical-session and conversation retirement fence controls and suppress stale screenshots', async () => {
  const f = fixture();
  await assert.rejects(f.execute('frame', { instanceId: 'foreign-instance' }), /replaced/);
  assert.equal(f.state.frames, 0);
  await assert.rejects(f.execute('act', { action: { kind: 'press', key: 'Enter' } }), /instance is required/);
  f.state.duringFrame = () => { f.state.revision = 'new-incarnation'; };
  await assert.rejects(f.execute('frame', { instanceId: 'browser-instance-1' }), /session changed/);
  const g = fixture();
  g.state.duringFrame = () => { g.state.widget.instanceId = 'replacement'; };
  await assert.rejects(g.execute('frame', { instanceId: 'browser-instance-1' }), /widget changed/);
  const h = fixture();
  h.state.duringFrame = () => { h.state.conversation = null; };
  await assert.rejects(h.execute('frame', { instanceId: 'browser-instance-1' }), /no longer available/);
  const crossed = fixture();
  crossed.state.boardKey = 'agent:frost:another-session';
  await assert.rejects(crossed.execute('open'), /board session did not match/);
  assert.equal(crossed.state.frames, 0);
  const replacedSession = fixture();
  replacedSession.state.duringFrame = () => { replacedSession.state.sessionId = 'new-physical-session'; };
  await assert.rejects(replacedSession.execute('frame', { instanceId: 'browser-instance-1' }), /session changed/);
  for (const current of [f, g, h]) assert.ok(current.state.stops > 0);
});

test('a planted removed instance check fails its required rejection control, rather than passing a vacuous assertion', async () => {
  const filename = require.resolve('../lib/nativeBrowser');
  const original = fs.readFileSync(filename, 'utf8');
  const guard = 'if (input.instanceId !== undefined && input.instanceId !== widget.instanceId)';
  assert.equal(original.split(guard).length, 2);
  const altered = new Module(filename, module);
  altered.filename = filename;
  altered.paths = module.paths;
  altered._compile(original.replace(guard, 'if (false)'), filename);
  const mutated = fixture(altered.exports.createNativeBrowser);
  await assert.rejects(
    assert.rejects(mutated.execute('frame', { instanceId: 'foreign-instance' }), /replaced/),
    /Missing expected rejection/,
  );
  assert.equal(mutated.state.frames, 1, 'The planted broken instance guard must actually admit the forbidden operation');
});

test('browser admission rereads owner metadata without loading transcripts or recovering chat writes', async () => {
  const calls = [];
  const repository = createChatHistoryRepository({ query: async (sql, values) => {
    calls.push({ sql, values });
    return { rows: values[1] === 'fixture-owner' ? [agent] : [] };
  } });
  assert.deepEqual(await repository.getMetadata('fixture-owner', id), agent);
  assert.deepEqual(calls[0].values, [id, 'fixture-owner']);
  assert.equal(await repository.getMetadata('foreign', id), null);
  assert.ok(calls.every(call => call.sql.includes('FROM frost_chat_conversations')
    && !call.sql.includes('frost_chat_messages') && !/\b(INSERT|UPDATE)\b/.test(call.sql)));
});

test('controls map to the actual native dashboard routes and pause does not remove a board widget', async () => {
  const f = fixture();
  const identity = { name: 'snfx-browser', instanceId: 'browser-instance-1' };
  const navigated = await f.execute('navigate', { ...identity, url: 'https://fixture.invalid/next' });
  assert.equal(navigated.dashboard.url, 'https://fixture.invalid/next');
  await f.execute('act', { ...identity, action: { kind: 'insertText', text: 'fixture text' } });
  await f.execute('act', { ...identity, action: { kind: 'clickCoords', x: 42, y: 61 } });
  await f.execute('act', { ...identity, action: { kind: 'press', key: 'Enter' } });
  assert.deepEqual(f.calls.filter(call => call.params.path === '/act').map(call => call.params.body),
    [{ kind: 'insertText', text: 'fixture text' }, { kind: 'clickCoords', x: 42, y: 61 }, { kind: 'press', key: 'Enter' }]);
  assert.deepEqual(f.calls.find(call => call.params.path === '/navigate').params.body, { url: 'https://fixture.invalid/next' });
  const paused = await f.execute('pause', identity);
  assert.equal(paused.dashboard.paused, true);
  assert.equal(f.state.widget.instanceId, identity.instanceId);
  assert.equal(f.calls.some(call => call.params.path === '/dashboard' && call.params.method === 'DELETE'), true);
  const before = f.calls.length;
  await assert.rejects(f.execute('act', { ...identity, action: { kind: 'press', key: 'Enter' } }), /Resume/);
  assert.equal(f.calls.slice(before).some(call => call.params.path === '/act'), false);
});

test('unavailable native API, native errors and cancellation remain explicit with SDK cleanup', async () => {
  const f = fixture();
  f.connection.methods = ['sessions.describe', 'board.get'];
  await assert.rejects(f.execute('open'), /unavailable/);
  assert.equal(f.state.stops, 1);
  const g = fixture();
  g.state.error = true;
  await assert.rejects(g.execute('state'), /Fixture native/);
  assert.equal(g.state.stops, 1);
  const signal = AbortSignal.abort(new Error('Fixture viewer retired'));
  await assert.rejects(g.browser.execute('fixture-owner', id, 'state', {}, signal), /viewer retired/);
  const emptyFrame = fixture();
  emptyFrame.state.frameResult = null;
  await assert.rejects(emptyFrame.execute('frame', { instanceId: 'browser-instance-1' }), /did not return a native browser frame/);
});

test('native session policy denial is reported without exposing Gateway details or replaying a navigation', async () => {
  const f = fixture();
  const denial = Object.assign(new Error('private Gateway detail'), {
    code: 'FORBIDDEN', details: { code: 'SESSION_RESOURCE_TOOL_POLICY' },
  });
  let navigationApplied = false;
  f.state.beforeRequest = (method, params) => {
    if (method === 'browser.dashboard.request' && params.path === '/navigate') navigationApplied = true;
    else if (method === 'browser.dashboard.request' && params.path === '/dashboard' && navigationApplied) throw denial;
  };
  await assert.rejects(f.execute('navigate', { name: 'snfx-browser', instanceId: 'browser-instance-1',
    url: 'https://fixture.invalid/next' }), error => {
    assert.equal(error.status, 403);
    assert.equal(error.code, 'native_browser_session_policy_denied');
    assert.match(error.message, /earlier action may have applied/);
    assert.doesNotMatch(error.message, /private Gateway detail/);
    return true;
  });
  assert.equal(f.calls.filter(call => call.params.path === '/navigate').length, 1);
  assert.equal(f.state.stops, 1);
});

test('actual HTTP handler uses authenticated owner and rejects forged transport without dispatching native effects', async () => {
  const f = fixture();
  const app = express();
  app.use(express.json(), (req, res, next) => {
    if (req.headers['x-fixture-auth'] !== 'yes') return res.sendStatus(401);
    if (req.headers['x-fixture-csrf'] !== 'yes') return res.sendStatus(403);
    req.session = { username: req.headers['x-fixture-owner'] || 'fixture-owner' };
    next();
  }, createNativeBrowserRouter({ browser: f.browser }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/conversations/${id}`;
  const send = (operation, body, headers = {}) => fetch(base + '/' + operation, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    assert.equal((await send('open', {})).status, 401);
    const auth = { 'x-fixture-auth': 'yes', 'x-fixture-csrf': 'yes' };
    assert.equal((await send('open', {}, { 'x-fixture-auth': 'yes' })).status, 403);
    assert.equal((await send('open', {}, { ...auth, 'x-fixture-owner': 'foreign' })).status, 404);
    assert.equal(f.state.connections, 0);
    const response = await send('open', {}, auth);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal((await response.json()).dashboard.instanceId, 'browser-instance-1');
    assert.equal((await send('act', { sessionKey: 'foreign' }, auth)).status, 400);
    f.state.error = true;
    const failed = await send('state', {}, auth);
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error, 'native_browser_request_failed');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

function packet(header = {}) {
  const json = Buffer.from(JSON.stringify({ url: image.url, cssWidth: image.width, cssHeight: image.height, ...header }));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(json.length);
  return Buffer.concat([prefix, json, Buffer.from([0xff, 0xd8, 0xff, 0xd9])]);
}
test('native screencast transport decodes actual wire framing, rejects malformed metadata and cleans up one-use viewers', async () => {
  assert.deepEqual(decodeFrame(packet()), image);
  assert.throws(() => decodeFrame(packet({ cssWidth: 0 })), /viewport/);
  assert.throws(() => decodeFrame(Buffer.alloc(9, 255)), /header/);
  const wrongImage = packet();
  wrongImage[wrongImage.length - 1] = 0;
  assert.throws(() => decodeFrame(wrongImage), /JPEG/);
  const ticket = { token: 'a'.repeat(48), wsPath: '/browser/screencast?token=' + 'a'.repeat(48),
    expiresAtMs: Date.now() + 60000 };
  let viewer;
  class Socket extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.terminations = 0;
      viewer = this;
      queueMicrotask(() => this.emit('message', packet(), true));
    }
    terminate() { this.terminations++; }
  }
  const frame = await captureNativeBrowserFrame('ws://gateway.fixture:18789', ticket, { Socket });
  assert.deepEqual(frame, image);
  assert.equal(viewer.url.origin, 'ws://gateway.fixture:18789');
  assert.equal(viewer.terminations, 1);
  for (const mutation of [{ wsPath: 'ws://foreign.invalid/' }, { expiresAtMs: 1 }, { token: '../path' }]) {
    assert.throws(() => captureNativeBrowserFrame('ws://gateway.fixture', { ...ticket, ...mutation }, { Socket }), /ticket/);
  }
  const abort = new AbortController();
  class CancelSocket extends EventEmitter {
    constructor() { super(); viewer = this; this.terminations = 0; queueMicrotask(() => abort.abort(new Error('Retired viewer'))); }
    terminate() { this.terminations++; }
  }
  await assert.rejects(captureNativeBrowserFrame('ws://gateway.fixture', ticket, { Socket: CancelSocket, signal: abort.signal }),
    /Retired viewer/);
  assert.equal(viewer.terminations, 1);
  class BrokenSocket extends EventEmitter { constructor() { super(); throw new Error('Bad socket setup'); } }
  await assert.rejects(captureNativeBrowserFrame('ws://gateway.fixture', ticket, { Socket: BrokenSocket }), /Bad socket setup/);
  class ClosedSocket extends EventEmitter {
    constructor() { super(); queueMicrotask(() => this.emit('close')); }
    terminate() {}
  }
  await assert.rejects(captureNativeBrowserFrame('ws://gateway.fixture', ticket, { Socket: ClosedSocket }), /authority ended/);
  class IdleSocket extends EventEmitter { terminate() {} }
  await assert.rejects(captureNativeBrowserFrame('ws://gateway.fixture', ticket, { Socket: IdleSocket, timeoutMs: 5 }),
    /No native browser frame/);
});

test('shared paired SDK connector requests Browser read/write, not Admin, and refuses insufficient grants', async () => {
  let options;
  let scopes = ['operator.read', 'operator.write'];
  let stops = 0;
  class GatewayClient {
    constructor(value) { options = value; }
    start() { options.onHelloOk({ auth: { scopes }, features: { methods: ['browser.dashboard.request'] } }); }
    stop() { stops++; }
  }
  const input = { env: { OPENCLAW_GATEWAY_URL: 'ws://fixture.invalid', OPENCLAW_GATEWAY_PASSWORD: 'fixture' },
    dataDir: 'fixture', scopes: ['operator.read', 'operator.write'], clientDisplayName: 'SNFX native Browser UI' };
  const dependencies = { loadPackages: async () => ({ GatewayClient, PROTOCOL_VERSION: 4 }),
    createStore: (_dir, settings) => { assert.equal(settings.allowCreate, false);
      return { loadOrCreateDeviceIdentity: () => ({ fixture: true }) }; } };
  await (await connectGateway(input, dependencies)).stop();
  assert.deepEqual(options.scopes, ['operator.read', 'operator.write']);
  assert.equal(options.clientDisplayName, 'SNFX native Browser UI');
  scopes = ['operator.read'];
  await assert.rejects(connectGateway(input, dependencies), /did not grant/);
  assert.equal(stops, 2);
});

test('actual browser controller uses native-only routes, correct coordinate scaling, and current conversation fencing', async () => {
  const rendered = [];
  const requests = [];
  let current = true;
  let pending;
  const controller = ui.createController({
    render: (view, busy) => rendered.push({ view, busy }), status: () => {},
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (pending) await pending;
      return { ok: true, json: async () => ({
        available: true, dashboards: [{ name: 'snfx-browser', instanceId: 'instance' }],
        dashboard: { name: 'snfx-browser', instanceId: 'instance', paused: false, running: true, url: image.url }, frame: image,
      }) };
    },
  });

  test('explicit native navigation inspects then opens the requested URL once and requires real browser evidence', async () => {
    const f = fixture();
    const requests = [];
    let current = true;
    const controller = ui.createController({ render() {}, status() {},
      fetch: async (url, options) => {
        const operation = url.split('/').at(-1);
        const body = JSON.parse(options.body);
        requests.push({ operation, body });
        return { ok: true, json: async () => f.execute(operation, body) };
      } });
    const target = 'https://fixture.invalid/requested';
    const result = await controller.open({ conversationId: id, url: target, isCurrent: () => current });
    assert.equal(result.dashboard.running, true);
    assert.deepEqual(result.frame, image);
    assert.deepEqual(requests.map(request => request.operation), ['state', 'open']);
    assert.deepEqual(requests[1].body, { url: target, name: 'snfx-browser', instanceId: 'browser-instance-1' });
    assert.equal(f.calls.filter(call => call.params.path === '/navigate').length, 1);
    const incomplete = ui.createController({ render() {}, status() {},
      fetch: async () => ({ ok: true, json: async () => ({
        available: true, dashboards: [], dashboard: null,
      }) }) });
    await assert.rejects(incomplete.open({ conversationId: id, url: target, isCurrent: () => true }), /running browser/);
    let calls = 0;
    const retired = ui.createController({ render() {}, status() {},
      fetch: async () => {
        calls++;
        current = false;
        return { ok: true, json: async () => ({ available: true, dashboards: [], dashboard: null }) };
      } });
    current = true;
    assert.equal(await retired.open({ conversationId: id, url: target, isCurrent: () => current }), null);
    assert.equal(calls, 1, 'Retirement during inspect must prevent opening any URL');
  });

  await controller.open({ conversationId: id, isCurrent: () => current });
  await controller.click({ left: 10, top: 20, width: 400, height: 300 }, 110, 95);
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), {
    name: 'snfx-browser', instanceId: 'instance', action: { kind: 'clickCoords', x: 200, y: 150 },
  });
  assert.ok(requests.every(request => request.url.startsWith('/api/frost/native-browser/conversations/' + id)));
  assert.ok(requests.every(request => request.options.credentials === 'same-origin'));
  let release;
  pending = new Promise(resolve => { release = resolve; });
  const request = controller.request('frame');
  current = false;
  release();
  assert.equal(await request, null);
  assert.equal(rendered.at(-1).view, null);
  const count = requests.length;
  await assert.rejects(controller.request('frame'), /conversation changed/);
  assert.equal(requests.length, count);
});

test('mounted native Browser controls display fixture frame data and erase screenshots and private input on account retirement', async () => {
    class Element extends EventEmitter {
      constructor(tag) { super(); this.tag = tag; this.children = []; this.attributes = {}; this.style = {}; this.value = ''; this.isConnected = true; }
      setAttribute(key, value) { this.attributes[key] = value; }
      getAttribute(key) { return this.attributes[key]; }
      removeAttribute(key) { delete this.attributes[key]; delete this[key]; }
      appendChild(child) { this.children.push(child); return child; }
      append(...children) { this.children.push(...children); }
      prepend(child) { this.children.unshift(child); }
      replaceChildren(...children) { this.children = children; }
      addEventListener(name, fn) { this.on(name, fn); }
      removeEventListener(name, fn) { this.off(name, fn); }
      remove() { this.isConnected = false; }
      focus() { doc.activeElement = this; }
      requestSubmit() { this.emit('submit', { preventDefault() {} }); }
      setPointerCapture(id) { this.pointerCapture = id; }
    }
    const doc = new Element('document');
    doc.body = new Element('body');
    doc.defaultView = new Element('window');
    doc.defaultView.innerWidth = 1200;
    doc.defaultView.innerHeight = 800;
    doc.activeElement = new Element('launcher');
    doc.createElement = tag => new Element(tag);
    const requests = [];
    const running = new Set();
    const mounted = ui.mount({ document: doc, accountScope: 'scope-one',
      fetch: async (url, options) => {
        const operation = url.split('/').at(-1);
        const body = JSON.parse(options.body);
        requests.push({ operation, body });
        const name = body.name || 'snfx-browser';
        const viewUrl = name === 'second-view' ? 'https://fixture.invalid/second' : image.url;
        if (operation === 'open') running.add(name);
        if (operation === 'pause') running.delete(name);
        return { ok: true, json: async () => ({ available: true,
          dashboards: [{ name: 'snfx-browser', instanceId: 'instance', title: 'Private fixture browser' },
            { name: 'second-view', instanceId: 'second-instance', title: 'Second fixture browser' }],
          dashboard: { name, instanceId: name === 'second-view' ? 'second-instance' : 'instance',
            paused: operation === 'pause', running: running.has(name), url: viewUrl },
          ...operation !== 'state' && operation !== 'pause' ? { frame: { ...image, url: viewUrl } } : {},
        }) };
      } });
    assert.equal(doc.body.children.length, 1, 'The native view must be a floating window');
    const host = doc.body.children[0];
    assert.equal(host.attributes.role, 'dialog');
    assert.doesNotMatch(host.className, /\bis-embedded\b/);
    const flatten = element => [element, ...element.children.flatMap(flatten)];
    const controls = flatten(host);
    const screenshot = controls.find(element => element.tag === 'img');
    const text = controls.find(element => element.attributes['aria-label'] === 'Text to insert into focused native browser field');
    const address = controls.find(element => element.attributes['aria-label'] === 'Native browser address');
    assert.equal(address.type, 'text', 'Native URL input validation must not block scheme-less addresses before normalization');
    assert.equal(address.inputMode, 'url');
    await mounted.open({ conversationId: id, isCurrent: () => true });
    assert.equal(host.hidden, false);
    const header = controls.find(element => element.className.split(' ').includes('frost-native-browser-header'));
    host.getBoundingClientRect = () => ({ left: parseFloat(host.style.left || '100'),
      top: parseFloat(host.style.top || '60'), width: parseFloat(host.style.width || '600'),
      height: parseFloat(host.style.height || '500') });
    header.emit('pointerdown', { button: 0, target: header, pointerId: 7, clientX: 120, clientY: 80, preventDefault() {} });
    header.emit('pointermove', { pointerId: 7, clientX: 2000, clientY: 2000 });
    assert.equal(header.pointerCapture, 7);
    assert.equal(host.style.left, '600px');
    assert.equal(host.style.top, '300px');
    header.emit('pointerup', { pointerId: 7 });
    header.emit('pointermove', { pointerId: 7, clientX: 0, clientY: 0 });
    assert.equal(host.style.left, '600px');
    header.emit('keydown', { target: header, key: 'ArrowLeft', shiftKey: false, preventDefault() {} });
    assert.equal(host.style.left, '580px');
    header.emit('keydown', { target: header, key: 'ArrowLeft', shiftKey: true, preventDefault() {} });
    assert.equal(host.style.width, '580px');
    doc.defaultView.innerWidth = 700;
    doc.defaultView.emit('resize');
    assert.equal(host.style.left, '120px', 'Viewport resize keeps the window visible');
    assert.equal(controls.find(element => element.attributes['aria-label'] === 'Insert text').disabled, true);
    assert.equal(controls.find(element => element.attributes['aria-label'] === 'Refresh view').disabled, true);
    assert.equal(controls.find(element => element.attributes.role === 'status').textContent,
      'Open the native browser to start this view.');
    address.value = image.url;
    controls.find(element => element.attributes['aria-label'] === 'Open / resume').emit('click', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(screenshot.src, 'data:image/jpeg;base64,' + image.image);
    assert.equal(controls.find(element => element.attributes['aria-label'] === 'Insert text').disabled, false);
    address.value = 'www.fixture.invalid/next';
    controls.find(element => element.attributes['aria-label'] === 'Go').emit('click', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.at(-1), { operation: 'navigate',
      body: { url: 'https://www.fixture.invalid/next', name: 'snfx-browser', instanceId: 'instance' } });
    address.value = 'aka.ms/something';
    controls.find(element => element.attributes['aria-label'] === 'Go').emit('click', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.at(-1), { operation: 'navigate',
      body: { url: 'https://aka.ms/something', name: 'snfx-browser', instanceId: 'instance' } });
    const navigationCount = requests.length;
    address.value = 'javascript:alert(1)';
    controls.find(element => element.attributes['aria-label'] === 'Go').emit('click', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, navigationCount, 'Invalid addresses must not reach native navigation');
    assert.match(controls.find(element => element.attributes.role === 'status').textContent, /Enter an HTTP/);
    await mounted.refresh();
    assert.equal(requests.at(-1).operation, 'frame');
    text.value = 'Synthetic browser field';
    controls.find(element => element.attributes['aria-label'] === 'Insert text').emit('click', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.at(-1), { operation: 'act',
      body: { action: { kind: 'insertText', text: 'Synthetic browser field' }, name: 'snfx-browser', instanceId: 'instance' } });
    const select = controls.find(element => element.tag === 'select');
    select.value = 'second-view';
    select.emit('change', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(address.value, 'https://fixture.invalid/second',
      'Selecting another native view must retire the previous view address, not silently navigate it there');
    assert.equal(screenshot.src, undefined);
    assert.equal(controls.find(element => element.attributes['aria-label'] === 'Insert text').disabled, true);
    address.value = 'www.fixture.invalid/requested';
    controls.find(element => element.attributes['aria-label'] === 'Go').emit('click', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.at(-1), { operation: 'open',
      body: { url: 'https://www.fixture.invalid/requested', name: 'second-view', instanceId: 'second-instance' } });
    doc.emit('snfx-auth', { detail: { authenticated: true, accountScope: 'scope-one' } });
    assert.equal(host.hidden, false, 'Same-account auth refresh must not retire its current view');
    doc.emit('snfx-auth', { detail: { authenticated: true, accountScope: 'scope-two' } });
    assert.equal(host.hidden, true);
    assert.equal(screenshot.src, undefined);
    assert.equal(address.value, '');
    assert.equal(text.value, '');
    assert.equal(controls.find(element => element.tag === 'select').children.length, 0);
    await mounted.open({ conversationId: id, isCurrent: () => true });
    assert.equal(mounted.isOpen(), true);
    controls.find(element => element.attributes['aria-label'] === 'Close browser window').emit('click', {});
    assert.equal(mounted.isOpen(), false);
    assert.equal(screenshot.src, undefined);
    const closedRequestCount = requests.length;
    await mounted.refresh();
    assert.equal(requests.length, closedRequestCount, 'Closing the window prevents later refreshes');
    mounted.destroy();
    assert.equal(host.isConnected, false);
    assert.equal(doc.listenerCount('snfx-auth'), 0);
    assert.equal(doc.defaultView.listenerCount('resize'), 0);
});

function nativeBrowserHostFixture(options = {}, mutate = source => source) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  const presenterStart = source.indexOf('    function presentWidgetAction(action) {');
  const presenterEnd = source.indexOf('    async function applyNativeWidgetAction(', presenterStart);
  const hostStart = source.indexOf('    function presentBrowserTasks(');
  const hostEnd = source.indexOf('    function presentRequestFlow(', hostStart);
  assert.ok(presenterStart > 0 && presenterEnd > presenterStart && hostStart > 0 && hostEnd > hostStart);
  const calls = [];
  const panel = {
    dataset: { widgetReady: options.ready === false ? 'false' : 'true', defaultRail: 'right' },
    classList: { add: name => calls.push(['highlight', name]) },
    getAttribute: () => 'Browser',
    querySelector: () => ({ focus: () => calls.push(['focus']) }),
    scrollIntoView: () => calls.push(['scroll']),
  };
  let listener;
  const context = vm.createContext({
    assistantText: require('../public/js/frost/persona').displayText,
    window: {
      SNFXNativeAgentModeEnabled: options.native !== false,
      addEventListener(name, callback) {
        assert.equal(name, 'frost:native-browser-host');
        listener = callback;
      },
      matchMedia: () => ({ matches: true }),
    },
    modes: { mode: options.mode || 'command-center' },
    widgetPreferencesReady: options.preferences !== false,
    catalogLoaded: options.catalogLoaded !== false,
    catalogError: options.catalogError || '',
    catalog: options.known === false ? [] : [{ id: 'browser-tasks' }],
    enabled: options.enabled !== false,
    shadow: options.shadow === true,
    widgetRegistry: new Map(options.mounted === false ? [] : [['browser-tasks', panel]]),
    savedWidgetLayout: { 'browser-tasks': { removed: true, rail: 'right' } },
    nativeActivityEnabled: false,
    activityWidgetId: value => value,
    placeWidget: (_panel, rail) => calls.push(['place', rail]),
    setWidgetMinimized: (_panel, minimized) => calls.push(['minimized', minimized]),
    persistWidgetLayout: () => calls.push(['persist']),
    usesChatFirstMobileLayout: () => false,
    contextNotice: {},
    presentationRequestId: () => 'explicit-browser-fixture',
    setTimeout: () => 1,
    clearTimeout() {},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'widgetCoordinator.js'), 'utf8'), context);
  vm.runInContext(`
    const enabledWidgetIds = new Set(enabled ? ['browser-tasks'] : []);
    const activePresentations = new Map();
    const presentationCoordinator = FrostWidgetPresentation.createWidgetCoordinator({
      shadowEnabled: shadow, activeWidgetIds: new Set(), presenter: presentWidgetAction,
      policy: { knownWidgetIds: new Set(catalog.map(item => item.id)),
        enabledWidgetIds, authorizedWidgetIds: enabledWidgetIds },
    });
    ${source.slice(presenterStart, presenterEnd)}
    ${mutate(source.slice(hostStart, hostEnd))}
  `, context);
  const detail = {};
  listener({ detail });
  return { detail, calls, context };
}

test('shipped native host opens the enabled widget with contextual presentation off or shadow-only', () => {
  for (const shadow of [false, true]) {
    const f = nativeBrowserHostFixture({ shadow });
    assert.equal(f.detail.error, undefined);
    assert.equal(f.detail.available, true);
    assert.equal(f.context.savedWidgetLayout['browser-tasks'].removed, false);
    assert.deepEqual(f.calls, [
      ['place', 'right'], ['minimized', false], ['persist'], ['highlight', 'is-context-widget'], ['focus'], ['scroll'],
    ]);
    assert.equal(vm.runInContext("presentationCoordinator.present({}).error.code", f.context),
      shadow ? 'invalid_type' : 'presentation_disabled', 'Explicit launch must not activate contextual presentation');
  }
});

test('native host preserves admin policy, account readiness and actual widget availability', () => {
  for (const [options, message] of [
    [{ enabled: false }, /Widget is disabled/],
    [{ known: false }, /Unknown widget/],
    [{ ready: false }, /Widget is unavailable/],
    [{ mounted: false }, /Widget is unavailable/],
    [{ preferences: false }, /current account widget settings/],
    [{ catalogLoaded: false }, /current account widget settings/],
    [{ catalogError: 'Policy refresh failed' }, /current account widget settings/],
    [{ mode: 'ambient' }, /Open Frost/],
  ]) {
    const f = nativeBrowserHostFixture(options);
    assert.equal(f.detail.available, undefined);
    assert.match(f.detail.error, message);
    assert.equal(f.calls.length, 0, 'Rejected launch must not alter or persist widget layout');
  }
  const legacy = nativeBrowserHostFixture({ native: false });
  assert.equal(legacy.detail.available, undefined);
  assert.equal(legacy.calls.length, 0);
});

test('native host regression detects reuse of the disabled or shadow-only contextual coordinator', () => {
  const mutation = source => {
    const changed = source.replace("presentBrowserTasks('native_browser_requested', coordinator)",
      "presentBrowserTasks('native_browser_requested')");
    assert.notEqual(changed, source, 'Mutation must actually restore the defective gate');
    return changed;
  };
  for (const shadow of [false, true]) {
    const f = nativeBrowserHostFixture({ shadow }, mutation);
    assert.equal(f.detail.available, undefined);
    assert.equal(f.calls.length, 0);
    assert.match(f.detail.error, shadow ? /could not be displayed/ : /presentation is disabled/);
  }
});

test('native launcher executes the shipped handler without changing chat draft or invoking the legacy worker', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const start = source.indexOf('      function openNativeBrowser(');
  const end = source.indexOf('\n      function sendMessage()', start);
  assert.ok(start > 0 && end > start);
  let listener;
  let opened;
  const events = [];
  const draft = { value: 'Keep my unsent draft' };
  const context = {
    assistantText: require('../public/js/frost/persona').displayText,
    window: { SNFXNativeAgentModeEnabled: true, SNFXNativeBrowser: { mount: () => ({
      open: async value => { opened = value; return { dashboards: [] }; }, close() {}, unavailable: message => { throw new Error(message); },
    }) }, addEventListener: (_event, fn) => { listener = fn; },
      dispatchEvent(event) {
        events.push(event);
        if (event.type === 'frost:native-browser-host') { event.detail.available = true; delete event.detail.error; }
      } },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    historyClearing: false, nativeBrowserView: null, nativeBrowserOpening: false, browserConversationGeneration: 4,
    mcpAccountScope: 'fixture-scope', currentConversationId: id, inputEl: draft,
    ensureConversation: async () => id,
  };
  vm.runInNewContext(source.slice(start, end), context);
  const detail = { error: 'Old error' };
  listener({ detail });
  await detail.operation;
  assert.equal(draft.value, 'Keep my unsent draft');
  assert.equal(detail.error, undefined);
  assert.ok(detail.operation instanceof Promise || typeof detail.operation.then === 'function');
  assert.equal(opened.conversationId, id);
  assert.equal(opened.isCurrent(), true);
  context.browserConversationGeneration++;
  assert.equal(opened.isCurrent(), false);
});

test('explicit voice and text browser commands open and close the window without consuming compound requests', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const start = source.indexOf('      function tryNativeBrowserNavigation(');
  const end = source.indexOf("\n      window.addEventListener('frost:browser-task-launch'", start);
  assert.ok(start > 0 && end > start);
  const opened = [];
  let visible = false;
  const context = {
    window: { SNFXNativeBrowser: ui },
    nativeBrowserView: { isOpen: () => visible, close: () => { visible = false; } },
    chatInFlight: false, nativeConversationReadOnly: false,
    openNativeBrowser: async url => { opened.push(url); visible = true; return {}; },
  };
  vm.runInNewContext(source.slice(start, end), context);
  await context.tryNativeBrowserNavigation('Open the browser');
  assert.equal(visible, true);
  await context.tryNativeBrowserNavigation('Open https://example.com');
  assert.deepEqual(opened, [null, 'https://example.com/']);
  await context.tryNativeBrowserNavigation('Close the browser');
  assert.equal(visible, false);
  await assert.rejects(context.tryNativeBrowserNavigation('Close the browser'), /not open/);
  assert.equal(context.tryNativeBrowserNavigation('Open the browser and search for cats'), null);
});

test('shipped native text and voice send every turn, including browser-shaped ones, to one native OpenClaw turn', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const voiceStart = source.indexOf('      window._frostTryAgentTask = function(text, options) {');
  const voiceEnd = source.indexOf('\n      function openNativeBrowser(', voiceStart);
  const textStart = source.indexOf('      function sendMessage() {');
  const textEnd = source.indexOf('\n      sendBtn.addEventListener(\'click\', sendMessage);', textStart);
  assert(voiceStart > 0 && voiceEnd > voiceStart && textStart > 0 && textEnd > textStart);
  const controls = [];
  const modelTurns = [];
  const presentations = [];
  let attachments = [];
  const context = vm.createContext({
    window: { SNFXNativeAgentModeEnabled: true, dispatchEvent: event => presentations.push(event.detail) },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    experience: 'agent', interactionMode: 'agent', backgroundTasksEnabled: true,
    historyClearGeneration: 0, browserConversationGeneration: 1,
    historyClearing: false, isStreaming: false, chatTurnLookups: new Map(), chatHistory: [],
    sendBtn: { disabled: false }, inputEl: { value: '', style: {} },
    nativeComposer: { prepare: () => attachments, report: message => { throw new Error(message); } },
    appendMessage() {}, persistDurableMessage() {},
    publishRequestPath: () => ({ id: 'fixture' }),
    tryNativeBrowserNavigation: text => { controls.push(text); return Promise.resolve({ status: 'completed' }); },
    startNativeBrowserTask: text => { controls.push(text); return Promise.resolve({ status: 'completed' }); },
    doOpenclawTurn: (...args) => { modelTurns.push(args); return Promise.resolve({ status: 'completed' }); },
  });
  vm.runInContext(source.match(/function beginHandoffChatSubmission\(\) \{[\s\S]*?\n      \}/)[0] + '\n'
    + source.slice(voiceStart, voiceEnd) + source.slice(textStart, textEnd), context);
  const typed = ['Open a browser to example.com.', 'Open https://example.com and search for documentation',
    'What time is it?'];
  for (const text of typed) {
    context.inputEl.value = text;
    await context.sendMessage();
    const turn = modelTurns.at(-1);
    assert.equal(turn[0], text);
    assert.deepEqual(turn.slice(1, 4), ['text', 'openclaw', null]);
    assert.notEqual(turn[4].backgroundTask, true, 'the browser does not decide background ownership');
  }
  for (const text of ['Open https://fixture.invalid/', 'Open https://example.com and search for documentation']) {
    await context.window._frostTryAgentTask(text);
    const turn = modelTurns.at(-1);
    assert.equal(turn[0], text);
    assert.deepEqual(turn.slice(1, 3), ['voice', 'openclaw']);
    assert.notEqual(turn[4].backgroundTask, true);
  }
  assert.equal(modelTurns.length, typed.length + 2, 'every turn is exactly one native dispatch');
  assert.equal(controls.length, 0, 'no browser-side URL or browser classification may intercept a turn');
  assert.equal(presentations.length, 0, 'Native objectives cannot infer browser-side widget presentation');
  attachments = [{ fileName: 'fixture.txt' }];
  context.inputEl.value = 'Open https://example.com';
  await context.sendMessage();
  assert.equal(modelTurns.length, typed.length + 3, 'Attached objectives must retain their files and model transport');
  assert.equal(modelTurns.at(-1)[4].attachments, attachments);
  assert.equal(controls.length, 0);
});