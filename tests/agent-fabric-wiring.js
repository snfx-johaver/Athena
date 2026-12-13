'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.message}`);
  }
}

console.log('Agent fabric wiring\n');

check('visible widget context does not prescribe native tool work for unrelated requests', () => {
  const vm = require('node:vm');
  const app = read('public/js/app.js');
  const source = app.match(/if \(nativeTurn && window\._frostNavigatorContext\) \{[\s\S]*?\n          \}/);
  assert.ok(source, 'Execute the shipped visible-context enrichment');
  const visible = { widgetInstanceId: 'fixture-widget', selectedRouteId: 'fixture-route' };
  for (const objective of ['What is the weather today?', 'How long is the selected route?']) {
    let reads = 0;
    const context = { nativeTurn: true, objective, contextualObjective: objective,
      uiContext: null, conversationId: 'fixture-conversation',
      window: { SNFXFrostExperiences: require('../public/js/frost/experienceEnvelope'),
        _frostNavigatorContext(id) {
        assert.equal(id, 'fixture-conversation');
        reads++;
        return visible;
      } } };
    vm.runInNewContext(source[0], context);
    assert.equal(reads, 1);
    assert.equal(context.contextualObjective, objective, 'UI context must not alter the objective');
    assert.deepStrictEqual(context.uiContext, objective.includes('selected route') ? visible : null);
  }
  for (const nativeTurn of [true, false]) {
    const context = { nativeTurn, objective: 'Original request', contextualObjective: 'Original request',
      uiContext: null, conversationId: 'fixture-conversation',
      window: { SNFXFrostExperiences: require('../public/js/frost/experienceEnvelope'),
        _frostNavigatorContext() {
        assert.equal(nativeTurn, true, 'Non-native requests do not read native widget context');
        return null;
      } } };
    vm.runInNewContext(source[0], context);
    assert.equal(context.contextualObjective, 'Original request');
    assert.equal(context.uiContext, null);
  }
});

check('modern recovery renders reply state without inventing current-turn descendants', () => {
  const vm = require('vm');
  const app = read('public/js/app.js');
  function renderer(source) {
    const match = source.match(/onSnapshot: (function\(latest\) \{[^]*?)\n            \},\n            onEvent:/);
    assert.ok(match, 'Execute the shipped recovery snapshot callback');
    const message = { innerHTML: '', children: [], appendChild(child) { this.children.push(child); } };
    const context = { turn: { interrupted: false }, nativeDecisionInFlight: false,
      nativeDecisionNeedsRefresh: false, visibleNativeApproval: null,
      task: { title: 'Recovered conversation' }, taskExecution: {}, cancelControl: { updateTask() {} }, nativeTurn: false,
      taskMessage: message, formatMarkdown: value => value,
      appendExecutionVisibility() {}, renderVisibleApproval() {} };
    vm.runInNewContext('this.snapshot = ' + match[1] + '\n}', context);
    return { snapshot: context.snapshot, message, context };
  }
  function verify(source) {
    const view = renderer(source);
    for (const [status, label] of Object.entries({
      reply_observed: 'Native reply received', aborted: 'Native reply stopped',
      failed: 'Native reply failed', unknown: 'Native reply state unknown',
    })) {
      view.snapshot({ status: 'completed', native_projection: {
        protocol: 'openclaw-chat-v1', turn: { status, delegation: {
          status: 'observed', attribution: 'session-only', childSessionKeys: ['child-session'],
          hasActiveSubagentRun: true,
        } }, graph: { status: 'unavailable' }, approvals: { status: 'available' },
      } });
      assert.ok(view.message.innerHTML.includes(label), label);
      assert.doesNotMatch(view.message.innerHTML, /undefined|attributed descendants|Current turn:|settled/i);
      assert.match(view.message.innerHTML, /tool effects and delegated work are not confirmed complete/i);
      assert.match(view.message.innerHTML, /session-only.*not current-turn/i);
    }
    view.snapshot({ native_projection: { protocol: 'openclaw-chat-v1',
      turn: { status: 'reply_observed' }, graph: { status: 'unavailable' },
      approvals: { status: 'unavailable' } } });
    assert.match(view.message.innerHTML, /delegation coverage unavailable/i);
    assert.match(view.message.innerHTML, /approval reconciliation unavailable/i);
    view.snapshot({ status: 'running', native_projection: {
      graph: { status: 'available', nodes: [{}, {}], activeCount: 1, unknownCount: 0 },
      turn: { status: 'active', childCount: 1 }, approvals: { status: 'available' },
    } });
    assert.match(view.message.innerHTML, /Current turn: active; 1 attributed descendants/);
    assert.match(view.message.innerHTML, /1 descendants; 1 active; 0 unknown/);
    const previous = view.message.innerHTML;
    view.context.turn.interrupted = true;
    view.snapshot({ native_projection: { protocol: 'openclaw-chat-v1' } });
    assert.equal(view.message.innerHTML, previous);
    assert.ok(view.message.children.length > 0, 'The existing cancel control remains mounted');
  }
  verify(app);
  const mutated = app.replace("latest.native_projection.protocol === 'openclaw-chat-v1'", 'false');
  assert.notEqual(mutated, app, 'CONTROL: old recovery wording mutation must apply');
  assert.throws(() => verify(mutated), assert.AssertionError,
    'CONTROL: falling back to historical descendant wording must fail');
});

check('native approval snapshots preserve disabled in-flight controls and deduplicate unchanged rendering', () => {
  const vm = require('vm');
  const app = read('public/js/app.js');
  const start = app.indexOf('          var visibleNativeApproval = null;');
  let renders = 0;
  let requests = 0;
  let complete;
  function element() {
    return { children: [], append(...items) { this.children.push(...items); },
      appendChild(item) { this.children.push(item); }, addEventListener(_type, handler) { this.click = handler; },
      querySelectorAll() { return this.children; } };
  }
  const message = element();
  message.replaceChildren = () => { renders++; message.children = []; };
  const context = { document: { createElement: element, createTextNode: text => ({ text }) },
    assistantText: require('../public/js/frost/persona').displayText,
    window: { SNFXTime: { dateTime: value => String(value) } },
    taskMessage: message, taskExecution: {}, cancelControl: {}, nativeActivity: null, appendExecutionVisibility() {},
    decideVisibleApproval() { requests++; return { then() { return this; }, catch() { return this; },
      finally(callback) { complete = callback; return this; } }; } };
  vm.createContext(context);
  const functionEnd = app.indexOf('\n          }\n', app.indexOf('function renderVisibleApproval', start)) + 13;
  vm.runInContext(app.slice(start, functionEnd), context);
  const envelope = { nativeOwner: true, approvalId: 'native-one', actions: ['approve', 'deny'] };
  context.renderVisibleApproval(envelope);
  const button = message.children[2].children[0];
  button.click();
  assert.equal(button.disabled, true);
  context.renderVisibleApproval({ ...envelope });
  context.renderVisibleApproval({ ...envelope, approvalId: 'native-two' });
  button.click();
  assert.equal(renders, 1);
  assert.equal(requests, 1);
  complete();
  context.renderVisibleApproval({ ...envelope });
  assert.equal(renders, 1, 'identical pending snapshot does not re-enable submitted decision');
  context.renderVisibleApproval({ ...envelope, approvalId: 'native-two' });
  assert.equal(renders, 2);
});

check('native failed decisions require an explicit authoritative same-pending check before another user decision', () => {
  const vm = require('vm');
  const app = read('public/js/app.js');
  const start = app.indexOf('          var visibleNativeApproval = null;');
  const end = app.indexOf('\n          }\n', app.indexOf('function renderVisibleApproval', start)) + 13;
  for (const state of ['pending', 'missing', 'expired', 'unavailable', 'http-error']) {
    let renders = 0;
    let posts = 0;
    let gets = 0;
    let rejectDecision;
    let finishDecision;
    function element() {
      return { children: [], append(...items) { this.children.push(...items); },
        appendChild(item) { this.children.push(item); }, addEventListener(_type, handler) { this.click = handler; },
        querySelectorAll() { return this.children; } };
    }
    const envelope = { nativeOwner: true, approvalId: 'same-id', actionId: 'same-id', actions: ['approve', 'deny'],
      expiresAt: new Date(Date.now() + (state === 'expired' ? -60000 : 60000)).toISOString() };
    const message = element();
    message.replaceChildren = () => { renders++; message.children = []; };
    const context = { document: { createElement: element, createTextNode: text => ({ text }) },
      assistantText: require('../public/js/frost/persona').displayText,
      window: { SNFXTime: { dateTime: value => String(value) } },
      taskMessage: message, task: { id: 'task-one' }, taskExecution: {}, cancelControl: {}, nativeActivity: null,
      appendExecutionVisibility() {},
      decideVisibleApproval() {
        posts++;
        return { then() { return this; }, catch(callback) { rejectDecision = callback; return this; },
          finally(callback) { finishDecision = callback; return this; } };
      },
      fetch(_url, options) {
        gets++;
        assert.equal(options.cache, 'no-store');
        let value = { ok: state !== 'http-error', status: 503, json: () => ({ task: {
          native_projection: { approvals: { status: state === 'unavailable' ? 'unavailable' : 'available', complete: true } },
          native_pending_approvals: state === 'missing' ? [] : [envelope],
        } }) };
        let error;
        return { then(callback) { if (!error) { try { value = callback(value); } catch (caught) { error = caught; } } return this; },
          catch(callback) { if (error) callback(error); return this; },
          finally(callback) { callback(); return this; } };
      } };
    vm.createContext(context);
    vm.runInContext(app.slice(start, end), context);
    context.renderVisibleApproval(envelope);
    const button = message.children[2].children[0];
    button.click();
    rejectDecision(new Error('Decision transport failed'));
    finishDecision();
    assert.equal(button.disabled, true, state);
    button.click();
    assert.equal(posts, 1, 'a failed native decision is guarded until explicit pending verification');
    context.renderVisibleApproval({ ...envelope, summary: 'Updated by polling' });
    assert.equal(renders, 1, 'background snapshot cannot clear explicit decision error');
    assert.equal(gets, 0, 'failed decision never automatically rereads or resends');
    message.children.at(-1).click();
    assert.equal(gets, 1);
    assert.equal(posts, 1, 'even successful pending check does not resend the decision');
    assert.equal(renders, state === 'pending' ? 2 : 1, state);
    if (state === 'pending') {
      message.children[2].children[0].click();
      assert.equal(posts, 2, 'fresh pending receipt requires another deliberate user decision');
    }
  }
});

check('startup starts dispatch before bounded handoff recovery and logs recovery failure', () => {
  const server = read('server.js');
  const start = server.indexOf('agentDispatcher.start();');
  const recovery = server.indexOf('await agentFabricService.recoverHandoffs();', start);
  assert.ok(start >= 0 && recovery > start);
  assert.match(server.slice(start, recovery + 180),
    /catch \(err\)[\s\S]*console\.error\('\[Agent Fabric\] Handoff recovery failed:'/);
});

check('production native admission is wired to runtime hello qualification, not a client boolean', () => {
  const server = read('server.js');
  const adapters = read('lib/agentRuntimeAdapters.js');
  assert.match(server, /nativeAgentAdmission: createNativeAgentAdmission\(\{/);
  assert.match(server, /persistNativeAnswers: \(owner, id\) => createChatHistoryRepository\(dal\.getPool\(\)\)\.recoverNativeAnswers\(owner, id\)/);
  assert.match(adapters, /checkNativeAdmission: hello => options\.nativeAgentAdmission\(task, \{ hello \}\)/);
  assert.ok(read('lib/nativeAgentMode.js').includes("SNFX_NATIVE_AGENT_MODE_ENABLED === 'true'"),
    'production callback does not implicitly turn native mode on');
});

check('schema block contains every durable entity and boot applies the block', () => {
  const schema = read('migrate/schema.sql');
  const server = read('server.js');
  for (const table of [
    'frost_agent_tasks',
    'frost_agent_runs',
    'frost_agent_events',
    'frost_agent_artifacts',
    'frost_agent_handoffs',
    'frost_agent_approvals',
  ]) {
    assert.ok(schema.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `missing ${table}`);
  }
  assert.ok(server.includes("split('-- >>> AGENT FABRIC BEGIN')"));
  assert.ok(server.includes("split('-- <<< AGENT FABRIC END')"));
  assert.ok(!schema.includes("WHERE tagline LIKE '%(Scout)%'"));
  const roles = require('./fixtures/board-roles.json');
  assert.ok(roles.some(role => role.key === 'nexus' && role.runtimes.includes('openclaw')));
  assert.ok(!schema.includes('INSERT INTO frost_agents'));
  assert.ok(!roles.some(role => role.key.endsWith('-life')));
});

check('agent API is authenticated, CSRF protected and rate limited on creation', () => {
  const server = read('server.js');
  const router = read('lib/agentRouter.js');
  assert.ok(server.includes("app.use('/api/frost', frostInteractiveAuth"));
  assert.ok(server.includes("return requireAuth(req, res, () => verifyCsrfUnsafe(req, res, next))"));
  assert.ok(server.includes("const machineRoute = req.method === 'POST'"));
  assert.ok(server.includes("req.path === '/boards'"));
  assert.ok(server.includes("app.post('/api/frost/boards', frostIngestLimiter, requireFrostToken"));
  assert.ok(router.includes("router.post('/tasks', writeLimiter"));
  assert.ok(router.includes("router.get('/tasks/:taskId/events/stream'"));
  assert.ok(router.includes("Cache-Control', 'no-store"));
  assert.ok(router.includes("res.on('close'"));
  assert.ok(!router.includes("req.on('close'"));
  assert.ok(router.includes("res.write(': connected\\n\\n')"));
  assert.ok(router.includes("X-Accel-Buffering', 'no'"));
  assert.ok(router.includes("typeof res.flush === 'function'"));
  assert.ok(
    router.indexOf('service.events.on(task.id, sendOrBuffer)')
      < router.indexOf('const history = await repository.listEvents(task.id)'),
    'SSE must subscribe before replay so lifecycle events cannot fall into a gap',
  );
  assert.ok(router.includes("router.param('taskId'"));
  assert.ok(router.includes("execution: publicContract(agent.id, agent.runtimes)"));
});

check('structured execution is enforced at both runtime and board boundaries', () => {
  const adapters = read('lib/agentRuntimeAdapters.js');
  const actions = read('lib/frostActions.js');
  const consumer = read('integrations/openclaw/snfx-board-publisher/action-consumer.mjs');
  assert.match(adapters, /executionPrompt\(task,\s*serialization\)/);
  assert.ok(adapters.includes('parseExecutionResult(result.text, execution, serialization)'));
  assert.ok(actions.includes('item.target && item.target.operation'));
  assert.ok(consumer.includes('requestedOperation'));
  assert.ok(consumer.includes('id === requestedOperation'));
});

check('Direct and Agent modes are explicit and persisted independently', () => {
  const app = read('public/js/app.js');
  const router = read('lib/agentRouter.js');
  assert.ok(app.includes("FROST_MODE_KEY = 'frost:interactionMode'"));
  assert.ok(app.includes('<option value="direct">Direct</option>'));
  assert.ok(app.includes('<option value="agent">Agent</option>'));
  assert.ok(app.includes("window.snfxCsrfFetch(forgeEndpoint || '/api/frost/tasks'"));
  assert.ok(app.includes("fetch('/api/ai/chat'"));
  assert.ok(app.includes("interactionMode === 'agent'"));
  assert.ok(app.includes("fetch('/api/frost/capabilities'"));
  assert.ok(app.includes('class="frost-capability-select"'));
  assert.ok(app.includes('capabilityProfiles: turnCapabilityProfiles'));
  assert.ok(router.includes('directSelectable: DIRECT_TOOL_SELECTABLE'));
  assert.ok(app.includes('isExplicitHomeAssistantControlRequest'));
  assert.ok(app.includes('resolveHomeAssistantControlProvider'));
  assert.ok(app.includes("turnCapabilityProfiles.push('home-control')"));
  assert.ok(/if \(isHomeControlRequest\s*&& turnCapabilityProfiles\.indexOf\('home-control'\) === -1\)/.test(app));
  assert.ok(app.includes("fetch('/api/ai/route'"));
  assert.ok(app.includes('pendingMcpTurnRoute = route'));
  assert.ok(app.includes('provider: requestProvider'));
  assert.ok(app.includes('mcp: requestMcpEnabled'));
  assert.ok(app.includes('Live updates interrupted; reconnecting.'));
  assert.ok(app.includes("agentId: task.agent_id || ''"));
  assert.ok(app.includes("'/images/agents/' + id + '.png'"));
  assert.ok(app.includes("portrait.className = 'frost-msg-execution-avatar'"));
  assert.ok(app.includes("routingReason === 'agent-task' ? delegatedAgentLabel(metadata) : ''"));
  assert.ok(app.includes("label.className = 'frost-msg-execution-agent'"));
  assert.ok(!/source\.onerror\s*=\s*function\(\)\s*\{\s*source\.close\(\);\s*finishTask\(\)/.test(app));
});

check('explicit Home Assistant controls keep only the unambiguous fast path', () => {
  const app = read('public/js/app.js');
  const match = app.match(/function isExplicitHomeAssistantControlRequest\(text\) \{([\s\S]*?)\n      \}\n\n      function resolveHomeAssistantControlProvider/);
  assert.ok(match, 'Home Assistant intent function should remain extractable');
  const isControl = Function('text', match[1]);
  assert.strictEqual(isControl('turn off the lights in office joris'), true);
  assert.strictEqual(isControl('can you turn off my office?'), true);
  assert.strictEqual(isControl("don't turn off the lights in office joris"), false);
  assert.strictEqual(isControl('do not turn on Home Assistant lights'), false);
  assert.strictEqual(isControl('set the lights in my office to 100% brightness'), false);
  assert.strictEqual(isControl('dim office lights to 40%'), false);
  assert.strictEqual(isControl('what is the brightness of the office lights?'), false);
  assert.strictEqual(isControl('set the speaker volume to 100%'), false);
});

check('native chat device controls remain foreground during tool progress', () => {
  const app = read('public/js/app.js');
  const source = app.match(/          function startNativeToolProgress\(progress\) \{[\s\S]*?\n          \}/);
  const classifier = app.match(/function isExplicitHomeAssistantControlRequest\(text\) \{([\s\S]*?)\n      \}\n\n      function resolveHomeAssistantControlProvider/);
  assert.ok(source && classifier);
  const vm = require('node:vm');
  const timers = [];
  const context = {
    backgroundMode: false, nativeTaskFinished: false, unconfirmedOutcomePending: false,
    toolTimers: new Map(), observedNativeTools: new Set(), experience: 'chat',
    isExplicitHomeAssistantControlRequest: Function('text', classifier[1]),
    observeNativeTool(progress) { context.observedNativeTools.add(progress.toolCallId); },
    isConcreteNativeTool: () => true,
    setTimeout: (_callback, delay) => { timers.push(delay); return delay; },
  };
  vm.createContext(context);
  vm.runInContext(source[0], context);
  for (const phrase of ['turn on the lights in my office', 'turn off office lights',
    'turn on my office', 'turn off office joris', 'turn on the office light']) {
    context.objective = phrase;
    context.startNativeToolProgress({ tool: 'hearth_assist', toolCallId: phrase });
    assert.equal(timers.length, 0, phrase);
  }
  context.objective = 'what is the weather';
  context.startNativeToolProgress({ tool: 'weather_inspect', toolCallId: 'weather' });
  assert.equal(timers.length, 1, 'unrelated tool progress retains background promotion');
});

async function nativeDispatchControls(app, surfaces = ['text', 'voice']) {
  const vm = require('node:vm');
  const send = app.match(/      function sendMessage\(\) \{[\s\S]*?\n      \}/);
  const voice = app.match(/      window\._frostTryAgentTask = function\(text, options\) \{[\s\S]*?\n      \};/);
  const navigation = app.match(/      function tryNativeBrowserNavigation\(text, signal\) \{[\s\S]*?\n      \}/);
  const browserIntent = app.match(/      function isExplicitBrowserTask\(text\) \{[\s\S]*?\n      \}/);
  const browserTask = app.match(/      function startNativeBrowserTask\(text, surface, signal\) \{[\s\S]*?\n      \}/);
  const handoffSubmission = app.match(/      function beginHandoffChatSubmission\(\) \{[\s\S]*?\n      \}/);
  assert.ok(send && voice && navigation && browserIntent && browserTask && handoffSubmission,
    'actual shared dispatch functions and their handoff submission dependency are extractable');
  for (const surface of surfaces) {
    for (const text of ['Hello Frost', 'What time is it?', 'Show the weather widget',
      'Open https://example.com in the browser', 'How are my agents doing?',
      'What is happening in the news?', 'Read my recent WhatsApp messages',
      'Ask HEART to read WhatsApp', 'ask grid on the status of my network devices',
      'Research the latest news using public sources only.']) {
      const calls = [];
      const browserRequest = text === 'Open https://example.com in the browser';
      const context = {
        historyClearGeneration: 0, historyClearing: false, isStreaming: false,
        browserConversationGeneration: 0, nativeComposer: { prepare: () => [] },
        backgroundTasksEnabled: browserRequest,
        interactionMode: 'agent', experience: 'agent', forgeCodePath: 'deliver',
        currentProvider: 'openclaw', activeBrowserTask: null,
        chatHistory: [], inputEl: { value: text, style: {} }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }, window: {
          dispatchEvent() {},
          SNFXNativeAgentModeEnabled: true,
          FrostPersona: { simpleCommandKind() { throw new Error('Legacy persona classifier called'); } },
          FrostSourcePolicy: { sourceRequestPolicy() { throw new Error('Legacy source classifier called'); } },
          SNFXHandleWidgetCommand() { throw new Error('Widget classifier called'); },
        },
        appendMessage() {}, persistDurableMessage() {}, boundSearchContext() {}, publishRequestPath() { return { id: 'fixture' }; },
        queueNativeBrowserNavigation: () => null,
        acknowledgeBackgroundTask: task => task,
        isAgentStatusRequest() { throw new Error('Legacy status classifier called'); },
        isBrowserFollowUp: () => false,
        doAgentTask: (...args) => { calls.push(args); return Promise.resolve({}); },
        resolveMcpTurnRoute() { throw new Error('Direct classifier called'); },
        isExplicitAgentDelegation() { throw new Error('Legacy specialist parser called'); },
        doChat() { throw new Error('Direct model called'); },
      };
      vm.createContext(context);
      vm.runInContext([send[0], voice[0], navigation[0], browserIntent[0], browserTask[0], handoffSubmission[0]].join('\n'), context);
      if (surface === 'text') await context.sendMessage();
      else await context.window._frostTryAgentTask(text, {});
      assert.equal(calls.length, 1, surface + ': native turn dispatched once');
      assert.equal(calls[0][0], text);
      assert.equal(calls[0][1], surface);
      assert.equal(calls[0][2], 'openclaw');
      if (browserRequest) assert.equal(calls[0][4].backgroundTask, true, 'browser work uses a task-owned background run');
      if (surface === 'voice') assert.equal(calls[0][4].draftText, undefined, 'voice admission must not consume a typed draft');
    }
  }
}

async function checkNativeDispatch() {
  const app = read('public/js/app.js');
  try {
    await nativeDispatchControls(app);
    const marker = "window.SNFXNativeAgentModeEnabled === true";
    assert.ok(app.includes(marker));
    const browserDispatch = "doAgentTask(text, taskSurface, 'openclaw', signal || null, { backgroundTask: true })";
    assert.ok(app.includes(browserDispatch));
    for (const surface of ['text', 'voice']) {
      await assert.rejects(nativeDispatchControls(app.replaceAll(marker, 'false'), [surface]),
        /Legacy .* classifier called|Legacy specialist parser called|Widget classifier called|Direct classifier called|Direct model called/,
        `CONTROL: disabling native ${surface} admission must fail`);
      await assert.rejects(nativeDispatchControls(app.replace(browserDispatch, browserDispatch.replace('true', 'false')), [surface]),
        /browser work uses a task-owned background run/,
        `CONTROL: ${surface} browser dispatch must use a background task`);
    }
    const controller = read('public/js/frost/VoiceController.js');
    assert.ok(controller.includes('sourcePolicy.publicOnly && !nativeAgentTurn ? null'),
      'public-only voice turns still reach native ownership rather than bypassing the shared bridge');
    passed++;
    console.log('  ok  native text and voice dispatch preserve native browser and Agent ownership');
  } catch (error) {
    failed++;
    console.error('  FAIL  native text and voice dispatch preserve native browser and Agent ownership');
    console.error(`        ${error.message}`);
  }
}

function attributionControls(app, frost) {
  const vm = require('node:vm');
  class Element {
    constructor() { this.children = []; this.dataset = {}; this._text = ''; this.className = ''; }
    set textContent(value) { this._text = value; this.children = []; }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    appendChild(child) { this.children.push(child); return child; }
    append(...children) { children.forEach(child => this.appendChild(child)); }
    contains(child) { return this.children.includes(child); }
    setAttribute() {}
    addEventListener() {}
    querySelector(selector) {
      for (const child of this.children) {
        if (child.className.split(' ').includes(selector.slice(1))) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }
  }
  const document = { createElement: () => new Element() };
  const context = { document, window: {}, voiceHistoryClearGeneration: 0,
    assistantText: require('../public/js/frost/persona').displayText };
  const helpers = ['readExecutionVisibility', 'executionReasonLabel', 'agentPortraitUrl',
    'delegatedAgentLabel', 'agentTaskVisibility', 'appendExecutionVisibility'].map(name => {
    const fn = app.match(new RegExp(`      function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n      \\}`));
    assert(fn, `actual attribution helper ${name} must remain extractable`);
    return fn[0];
  }).join('\n');
  vm.createContext(context);
  vm.runInContext(helpers, context);
  const pending = document.createElement('div');
  context.appendExecutionVisibility(pending,
    context.agentTaskVisibility({ agent_id: 'keeper', runtime_id: 'openclaw' }, true));
  assert.match(pending.textContent, /Keeper.*Task requested/);
  const main = context.agentTaskVisibility({ agent_id: 'main', runtime_id: 'openclaw' }, false);
  assert.strictEqual(context.delegatedAgentLabel(main), 'Frost',
    'measured main owner must never retain a requested specialist');
  const answered = document.createElement('div');
  context.appendExecutionVisibility(answered, main);
  assert.match(answered.textContent, /Frost.*Agent task/);
  assert.doesNotMatch(answered.textContent, /Delegated|Delegation/,
    'a durable root answer does not prove specialist delegation');
  assert.strictEqual(context.delegatedAgentLabel({ agentId: 'keeper-life' }), 'Keeper');
  assert.strictEqual(context.delegatedAgentLabel({ agentId: 'heart' }), 'Hearth');
  assert.strictEqual(context.delegatedAgentLabel(context.agentTaskVisibility({}, false)), '',
    'missing durable identity must not invent a specialist');

  const direct = document.createElement('div');
  const local = { runtimeId: 'local', executionClass: 'direct-model', dataBoundary: 'local',
    privacyLabel: 'Local model', routingReason: 'explicit-provider',
    agentId: 'keeper', agentName: 'Keeper' };
  context.appendExecutionVisibility(direct, local);
  assert(!direct.textContent.includes('Keeper'), 'direct Local/MCP must not claim a specialist');
  assert(!direct.querySelector('.frost-msg-execution').title.includes('Keeper'),
    'direct execution tooltip must not claim a specialist');
  assert(!direct.querySelector('.frost-msg-execution-avatar'),
    'direct Local/MCP must not borrow a specialist portrait');

  const messages = document.createElement('div');
  const panel = { querySelector: () => messages };
  context.panel = panel;
  context.window._frostAppendExecutionVisibility = context.appendExecutionVisibility;
  context.window._frostReadExecutionVisibility = context.readExecutionVisibility;
  const start = frost.indexOf('let _currentAssistantMsg = null;');
  const end = frost.indexOf('async function setupVoice()', start);
  assert(start >= 0 && end > start);
  vm.runInContext(frost.slice(start, end), context);
  const responseStart = frost.match(/onResponseStart: \(response\) => \{([\s\S]*?)\n    \},/);
  assert(responseStart, 'actual voice response-start callback must be extractable');
  const onResponseStart = vm.runInContext(`(response) => {${responseStart[1]}}`, context);
  onResponseStart({ headers: { get: name => ({
    'X-SNFX-Runtime-Id': 'local', 'X-SNFX-Execution-Class': 'direct-model',
    'X-SNFX-Data-Boundary': 'local', 'X-SNFX-Privacy-Label': 'Local model',
    'X-SNFX-Routing-Reason': 'explicit-provider',
  })[name] || null } });
  context.appendDeltaToChat(panel, 'First ');
  context.appendDeltaToChat(panel, 'second');
  const message = messages.children[0];
  assert.strictEqual(message.querySelector('.frost-msg-content').textContent, 'First second',
    'voice text must stay separate from execution label while streaming');
  assert(message.textContent.includes('Local model'), 'voice must visibly retain measured execution');
  assert.strictEqual(message.children.filter(child => child.className === 'frost-msg-execution').length, 1);
  context.resetAssistantDelta();
  context.appendDeltaToChat(panel, 'Next turn');
  assert.strictEqual(messages.children[1].textContent, 'Next turn',
    'replacement voice turn must not inherit previous attribution');
}

check('actual task and voice renderers keep per-turn attribution truthful during streaming', () => {
  attributionControls(read('public/js/app.js'), read('public/js/frost/Frost.js'));
});

check('attribution controls reject specialist labels and portraits on direct turns', () => {
  const app = read('public/js/app.js');
  const frost = read('public/js/frost/Frost.js');
  for (const [needle, replacement, failure] of [
    ["routingReason === 'agent-task' ? delegatedAgentLabel(metadata) : ''",
      "delegatedAgentLabel(metadata)", 'direct Local/MCP must not claim'],
    ["routingReason === 'agent-task' ? agentPortraitUrl(metadata.agentId) : ''",
      'agentPortraitUrl(metadata.agentId)', 'direct Local/MCP must not borrow'],
  ]) {
    assert(app.includes(needle), 'attribution mutation must match the shipped source');
    assert.throws(() => attributionControls(app.replace(needle, replacement), frost),
      error => error.message.includes(failure));
  }
});

check('explicit delegation retains intent before model routing and respects runtime compatibility', () => {
  const app = read('public/js/app.js');
  const extract = name => {
    const match = app.match(new RegExp(`function ${name}\\(text\\) \\{([\\s\\S]*?)\\n      \\}`));
    assert.ok(match, `${name} must remain extractable`);
    return match[1];
  };
  const explicitAgentTaskIntent = Function('text', extract('explicitAgentTaskIntent'));
  const explicitAgentTaskId = text => Function('text', 'explicitAgentTaskIntent',
    extract('explicitAgentTaskId'))(text, explicitAgentTaskIntent);
  const explicitExecution = text => Function('text', 'explicitAgentTaskIntent',
    extract('explicitAgentTaskExecution'))(text, explicitAgentTaskIntent);
  const isExplicitAgentDelegation = text => !!explicitAgentTaskId(text);
  const isInformation = Function('text', 'isExplicitAgentDelegation',
    extract('isAgentInformationRequest'));
  const ownerSource = app.match(/function resolveAgentTaskOwner\(text, runtimeId\) \{([\s\S]*?)\n      \}/)[1];
  const agents = ['nexus', 'hub', 'atlas', 'sentinel', 'forge', 'keeper', 'curator',
    'grid', 'hearth', 'aureus', 'pulse', 'envoy'];
  const owner = Function('text', 'explicitAgentTaskId', 'currentProvider', 'runtimeId', 'frostState',
    'frostAgentTabs', 'frostRoleOf', 'assistantText', ownerSource);
  const resolveOwner = text => owner(text, explicitAgentTaskId, 'openclaw', 'openclaw',
    { data: { tabs: agents.map(id => ({ key: id, name: id, runtimes: ['openclaw'] })) } },
    data => data.tabs, tab => tab.key, require('../public/js/frost/persona').displayText);
  const resolveRoute = Function('text', 'interactionMode', 'isExplicitAgentDelegation', 'window',
    extract('resolveMcpTurnRoute'));
  const personaWindow = { FrostPersona: require('../public/js/frost/persona'),
    FrostSourcePolicy: require('../public/js/frost/sourcePolicy') };
  for (const id of [
    'nexus', 'hub', 'atlas', 'sentinel', 'forge', 'keeper', 'curator',
    'grid', 'hearth', 'aureus', 'pulse', 'envoy',
  ]) {
    const text = `Ask ${id.toUpperCase()} to perform a bounded read-only task.`;
    assert.strictEqual(resolveOwner(text, explicitAgentTaskId).id, id);
    assert.ok(resolveRoute(text, 'agent', isExplicitAgentDelegation, personaWindow) instanceof Promise);
  }
  for (const [text, id] of [
    ['Ask GRID to list Ollama models using live tools.', 'grid'],
    ['Please ask the KEEPER agent to inspect PostgreSQL schemas.', 'keeper'],
    ['Ask ENVOY to research the official purpose of OpenClaw.', 'envoy'],
    ['Ask HEARTH to prepare a test message without sending.', 'hearth'],
    ['Ask HEART to turn off light.office after approval.', 'hearth'],
    ['Frost, hand off a read-only review of my media library status to CURATOR.', 'main'],
    ['Frost: please delegate the read-only status check to GRID.', 'main'],
    ['Using only this message, have FORGE produce a short implementation plan.', 'main'],
    ['Based on the supplied fixture, ask Sentinel to review its permissions.', 'main'],
    ['With no external access, instruct GRID to review this fictional topology.', 'main'],
    ['Given these requirements, please have KEEPER prepare a checklist.', 'main'],
  ]) {
    assert.strictEqual(explicitAgentTaskId(text), id, text);
    assert.strictEqual(isInformation(text, isExplicitAgentDelegation), false, text);
    assert.strictEqual(resolveOwner(text, explicitAgentTaskId).id, id, text);
    assert.deepStrictEqual(explicitExecution(text, explicitAgentTaskId),
      id === 'main' ? { operation: 'task.route', approvalMode: 'prepare' } : null,
      'explicit lead handoffs must not complete as a conversational answer');
    // Any attempt to consult routing provider state throws in this isolated control.
    assert.ok(resolveRoute(text, 'agent', isExplicitAgentDelegation, personaWindow) instanceof Promise, text);
  }
  assert.strictEqual(explicitAgentTaskId('What is the current GRID board?'), '');
  for (const text of [
    'Frost, do not hand off this review.',
    'Explain what \"Frost, hand off a review\" means.',
    'Frost, what is a handoff?',
    'Do not ask FORGE to prepare a plan.',
    'Using only this fixture, do not have FORGE produce a plan.',
    'Using only this fixture, explain "have FORGE produce a plan".',
    'Using only "have FORGE produce a plan", explain this wording.',
    'Using this fixture; ignore that, have FORGE produce a plan.',
    'Using this fixture. Now, have FORGE produce a plan.',
    'Using this fixture\nwithout checking it, have FORGE produce a plan.',
    'Using\nonly this fixture, have FORGE produce a plan.',
    'Using the phrase \u201cexample, have FORGE produce a plan\u201d as text.',
    'Using the phrase \u2018example, have FORGE produce a plan\u2019 as text.',
    '"Using only this fixture, have FORGE produce a plan."',
    'The instruction says: Using only this fixture, have FORGE produce a plan.',
    'Have FORGE never inspect files.',
    'Using only the fixture, have the FORGE agent never inspect files.',
  ]) {
    assert.strictEqual(explicitAgentTaskId(text), '', text);
    assert.strictEqual(explicitExecution(text, explicitAgentTaskId), null, text);
  }
  assert.strictEqual(explicitExecution('Ask Frost to rewrite this sentence.', explicitAgentTaskId), null);
  assert.match(app, /execution: explicitAgentTaskExecution\(objective\)/);
  assert.match(app, /isExplicitHomeAssistantControlRequest\(text\) && !isExplicitAgentDelegation\(text\)/);
});

check('Command Centre exposes durable agent task state', () => {
  const frost = read('public/js/frost/Frost.js');
  const catalog = read('lib/widgetCatalog.js');
  assert.ok(catalog.includes("id: 'agent-tasks'"));
  assert.ok(frost.includes("fetch('/api/frost/tasks?limit=20&activity=true'"));
  assert.ok(frost.includes('pending_approval_count'));
  assert.ok(frost.includes('pending_approval_id'));
  assert.ok(frost.includes("task.current_activity || task.runtime_id"));
  assert.ok(!frost.includes('Math.random() * 100'));
});

check('Direct and Agent text and voice explicitly delegate to OpenClaw without changing the picker', () => {
  const vm = require('node:vm');
  const app = read('public/js/app.js');
  const helpers = ['explicitAgentTaskIntent', 'explicitAgentTaskId', 'isExplicitAgentDelegation', 'explicitAgentTaskExecution']
    .map(name => app.match(new RegExp(`function ${name}\\(text\\) \\{[\\s\\S]*?\\n      \\}`))[0]).join('\n');
  const send = app.match(/function sendMessage\(\) \{[\s\S]*?\n      \}/)[0];
  const voice = app.match(/window\._frostTryAgentTask = function\(text, options\) \{[\s\S]*?\n      \};/)[0];
  for (const mode of ['direct', 'agent']) {
    for (const surface of ['text', 'voice']) {
      for (const text of [
        'Ask KEEPER to inspect memory hygiene using aggregate counts only.',
        'Ask Grid what my network status is.',
        'Ask HEARTH how many lights are on in my house.',
        'Forge, prepare a plan using this supplied fixture.',
        'Using only this message, have FORGE produce a short implementation plan for a synthetic BLUE-LANTERN badge whose states are queued, running and finished. Planning only. Neither you nor FORGE may execute shell commands, read or write files, inspect repositories, change configuration, deploy, or call external services. Include these restrictions unchanged in the delegated task. Return the plan and identify the child run.',
        'Based on this fictional topology, ask GRID to prepare a read-only review.',
      ]) {
      const calls = [];
      const context = {
        historyClearGeneration: 0,
        historyClearing: false,
        window: { FrostPersona: require('../public/js/frost/persona'),
          FrostSourcePolicy: require('../public/js/frost/sourcePolicy') },
        inputEl: { value: text, style: {} },
        sendBtn: { disabled: false },
        isStreaming: false,
        currentProvider: mode === 'direct' ? 'local' : 'openclaw',
        currentModel: 'qwen3.8:27b-q4_K_M',
        interactionMode: mode,
        chatHistory: [],
        appendMessage() {}, persistDurableMessage() {}, boundSearchContext() {},
        activeBrowserTask: null,
        isBrowserFollowUp: () => false,
        isExplicitBrowserTask: () => false,
        doAgentTask: (...args) => { calls.push(args); return Promise.resolve(null); },
      };
      const providerBefore = context.currentProvider;
      vm.runInNewContext(`${helpers}\n${surface === 'text' ? send + '\nsendMessage();'
        : voice + '\nwindow._frostTryAgentTask(' + JSON.stringify(text) + ');'}`, context);
      assert.deepStrictEqual(calls, [[text, surface, 'openclaw', ...(surface === 'voice' ? [undefined] : [])]], `${mode}/${surface}`);
      assert.strictEqual(context.currentProvider, providerBefore);
      assert.strictEqual(context.currentModel, 'qwen3.8:27b-q4_K_M');
      assert.strictEqual(context.chatHistory[0].channel, 'agent');
      }
    }
  }
  assert.match(app, /function doAgentTask\(objective, surface, runtimeId, signal, nativeInput, voiceTiming\)[\s\S]*?var taskRuntime = runtimeId \|\| currentProvider;[\s\S]*?runtimeId: taskRuntime/);
  const requestBody = app.match(/return window\.snfxCsrfFetch\(forgeEndpoint \|\| '\/api\/frost\/tasks'[\s\S]*?body: JSON\.stringify\(([\s\S]*?)\),\n          \}\);/);
  assert.ok(requestBody, 'durable task request body must be readable');
  assert.match(app, /var forgeEndpoint = forgeTask && \(forgeTask\.action === 'draft'\s*\? '\/api\/frost\/forge\/draft' : forgeTask\.action === 'confirm' \? '\/api\/frost\/forge\/confirm' : ''\)/);
  const explicitExecution = vm.runInNewContext(`${helpers}\nexplicitAgentTaskExecution`);
  const explicitOwner = vm.runInNewContext(`${helpers}\nexplicitAgentTaskId`);
  for (const [text, expected] of [
    ['Ask Grid what my network status is.', 'grid'],
    ['Ask HEARTH how many lights are on in my house.', 'hearth'],
    ['Please ask Heart whether my office lights are on.', 'hearth'],
    ['Could you ask GRID to inspect my network?', 'grid'],
    ['Do not ask GRID what my network status is.', ''],
    ['Explain the phrase "Ask GRID what my network status is".', ''],
    ['"Ask HEARTH how many lights are on".', ''],
    ['GRID is mentioned in this supplied example.', ''],
    ['Vertel me een grap.', ''],
  ]) {
    assert.strictEqual(explicitOwner(text), expected, text);
  }
  const buildPayload = Function('taskRuntime', 'requestedAgent', 'objective',
    'contextualObjective', 'conversationId', 'taskModel', 'explicitAgentTaskExecution',
    'nativeTurn = false', 'nativeTurnId', 'window', 'nativeInput',
    'taskExperience = "agent"', 'uiContext = null', 'codeWorkspace = null',
    'forgeEndpoint = null', 'forgeTask = null',
    `return (${requestBody[1]});`);
  const issueDraft = buildPayload('openclaw', null, '', '', '', '', explicitExecution,
    false, null, null, null, 'agent', null, null, '/api/frost/forge/draft',
    { action: 'draft', repository: 'owner/repo', request: 'Build a feature' });
  assert.deepStrictEqual(issueDraft, { repository: 'owner/repo', request: 'Build a feature', conversationId: '', model: '' });
  const issueConfirm = buildPayload('openclaw', null, '', '', '', '', explicitExecution,
    false, null, null, null, 'agent', null, null, '/api/frost/forge/confirm',
    { action: 'confirm', draftId: 'draft-1' });
  assert.deepStrictEqual(issueConfirm, { draftId: 'draft-1' });
  const payload = buildPayload(
    'openclaw', { id: 'keeper', name: 'Keeper' }, 'Inspect memory hygiene',
    'Inspect memory hygiene', 'conversation-1', 'github-copilot/gpt-5-mini', explicitExecution,
  );
  assert.strictEqual(payload.runtimeId, 'openclaw');
  assert.strictEqual(payload.agentId, 'keeper');
  assert.strictEqual(payload.model, 'github-copilot/gpt-5-mini');
  assert.deepStrictEqual(payload.allowedCapabilityProfiles, ['conversation-basic', 'web-research']);
  assert.strictEqual(payload.execution, undefined);
  const native = buildPayload('openclaw', { id: 'main', name: 'Frost' }, 'Ask GRID to read devices',
    'Ask GRID to read devices', 'conversation-native', 'vllm/local-fixture', explicitExecution, true, 'turn-native',
    { FrostSourcePolicy: require('../public/js/frost/sourcePolicy') });
  assert.equal(native.mode, 'native-agent');
  assert.equal(native.turnId, 'turn-native');
  assert.equal(native.conversationId, 'conversation-native');
  assert.equal(native.experience, 'agent');
  assert.equal(native.execution, undefined, 'native owner does not receive Fabric task.route grants');
  const publicOnly = buildPayload('openclaw', { id: 'main', name: 'Frost' },
    'Research official public documentation.', 'Research official public documentation.',
    'conversation-native', 'vllm/local-fixture', explicitExecution, true, 'turn-public',
    { FrostSourcePolicy: require('../public/js/frost/sourcePolicy') });
  assert.equal(publicOnly.constraints, undefined,
    'native public-only scope is server-derived, not a rejected client constraints field');
  assert.equal(publicOnly.objective, 'Research official public documentation.',
    'the original public-source intent reaches server scope admission unchanged');
  const root = buildPayload('openclaw', { id: 'main', name: 'Frost' },
    'Frost, hand off the bounded review to Sentinel.', 'Context with a bounded objective',
    'conversation-1', '', explicitExecution);
  assert.strictEqual(root.execution.operation, 'task.route');
  assert.strictEqual(root.execution.approvalMode, 'prepare');
  const scopedObjective = 'Using only this message, have FORGE produce a short plan. No files or shell commands.';
  const scopedRoot = buildPayload('openclaw', { id: explicitOwner(scopedObjective), name: 'Frost' },
    scopedObjective, scopedObjective, 'conversation-2', 'local-fixture', explicitExecution);
  assert.strictEqual(scopedRoot.agentId, 'main');
  assert.strictEqual(scopedRoot.objective, scopedObjective, 'scope text is not stripped from the task');
  assert.strictEqual(scopedRoot.model, 'local-fixture');
  assert.strictEqual(scopedRoot.execution.operation, 'task.route');
  assert.strictEqual(scopedRoot.execution.approvalMode, 'prepare');
  assert.deepStrictEqual(scopedRoot.allowedCapabilityProfiles, ['conversation-basic', 'web-research']);
  const searchSource = app.match(/function shouldUseWebSearch\(text\) \{[\s\S]*?\n      \}/)[0];
  const search = vm.runInNewContext(`${searchSource}\nshouldUseWebSearch`, {
    window: { FrostSourcePolicy: require('../public/js/frost/sourcePolicy') },
  });
  assert.strictEqual(search('Show current GRID runtime health'), false);
  assert.strictEqual(search('Summarize HUB training and person KPI overview'), false);
  assert.strictEqual(search('Search the web for official GRID software documentation'), true);
});

check('native provider account remains visible while retired work-agent inputs stay server-side', () => {
  const admin = read('public/admin/index.html');
  const settings = read('lib/copilotIntegrationSettings.js');
  assert.ok(admin.includes('id="int-openclaw-copilot-status"'));
  assert.ok(!admin.includes('id="int-copilot-url"'));
  assert.ok(settings.includes('integrations.scoutUrl'));
  assert.ok(settings.includes('env.SCOUT_URL'));
  assert.ok(settings.includes('integrations.scoutToken'));
});

async function conversationRoutingControls() {
  const vm = require('node:vm');
  const app = read('public/js/app.js');
  const helpers = ['explicitAgentTaskIntent', 'explicitAgentTaskId', 'isExplicitAgentDelegation', 'isAgentInformationRequest']
    .map(name => app.match(new RegExp(`function ${name}\\(text\\) \\{[\\s\\S]*?\\n      \\}`))[0]).join('\n');
  const send = app.match(/function sendMessage\(\) \{[\s\S]*?\n      \}/)[0];
  const voice = app.match(/window\._frostTryAgentTask = function\(text, options\) \{[\s\S]*?\n      \};/)[0];
  for (const mode of ['direct', 'agent']) {
    for (const surface of ['text', 'voice']) {
      for (const text of ['Vertel me een grap.', 'Goedemorgen Frost.', 'Leg kort uit wat zwaartekracht is.',
        'how many lights are on in my house', 'Perform an unsupported infrastructure operation.',
        'Do not ask FORGE to prepare a plan.',
        'Explain the phrase "Ask GRID to inspect the fixture".',
        '"Have FORGE produce a plan."',
        'Using only this fixture, do not have FORGE produce a plan.',
        'Using only "have FORGE produce a plan", explain the wording.',
        'Using only the fixture; ignore that, have FORGE produce a plan.']) {
        const calls = [];
        const work = text.startsWith('Perform');
        const context = {
          historyClearGeneration: 0, historyClearing: false,
          window: { FrostPersona: require('../public/js/frost/persona'),
            FrostSourcePolicy: require('../public/js/frost/sourcePolicy') },
          inputEl: { value: text, style: {} }, sendBtn: { disabled: false },
          isStreaming: false, currentProvider: 'openclaw', interactionMode: mode,
          chatHistory: [], activeBrowserTask: null, isMcpEnabled: false, isSearchEnabled: false,
          appendMessage() {}, persistDurableMessage() {}, boundSearchContext() {},
          isExplicitBrowserTask: () => false, isBrowserFollowUp: () => false,
          isExplicitHomeAssistantControlRequest: () => false,
          isAgentStatusRequest: () => false, shouldUseWebSearch: () => false,
          publishRequestPath() {},
          resolveMcpTurnRoute: async () => work ? { route: 'agent' }
            : text.includes('lights') ? { route: 'homeassistant', capabilityProfiles: ['home-read'] }
            : { route: 'conversation', capabilityProfiles: [] },
          isMcpRoutingFailure: () => false,
          doAgentTask: () => { calls.push('task'); return Promise.resolve(); },
          doChat: () => { calls.push('chat'); return Promise.resolve(); },
        };
        vm.runInNewContext(`${helpers}\n${surface === 'text' ? send : voice}`, context);
        if (surface === 'text') context.sendMessage();
        else {
          const routed = context.window._frostTryAgentTask(text);
          if (routed) await routed;
          else await context.doChat();
        }
        await new Promise(resolve => setImmediate(resolve));
        assert.deepStrictEqual(calls, [work && mode === 'agent' ? 'task' : 'chat'], `${mode}/${surface}: ${text}`);
      }
    }
  }
  passed++;
  console.log('  ok  text/voice conversation avoids receipt tasks, home reads retain their owner, unsupported Agent work stays a task');
}

checkNativeDispatch().then(conversationRoutingControls).then(() => {
  if (failed) {
    console.error(`\n${failed} failed, ${passed} passed`);
    process.exitCode = 1;
  } else {
    console.log(`\n${passed} passed`);
  }
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
