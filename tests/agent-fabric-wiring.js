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
  assert.ok(schema.includes("'nexus',    'nexus',    'NEXUS'"));
  assert.ok(schema.includes("'[\"scout\",\"openclaw\"]'"));
  const rosterSeed = schema.match(/INSERT INTO frost_agents[\s\S]*?tools = EXCLUDED\.tools;/)[0];
  assert.ok(!rosterSeed.includes("('nexus-life',"));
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
  assert.ok(adapters.includes('executionPrompt(task)'));
  assert.ok(adapters.includes('parseExecutionResult(result.text, execution)'));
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
  assert.ok(app.includes("window.snfxCsrfFetch('/api/frost/tasks'"));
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
  assert.ok(app.includes("agentId: task.agent_id || requestedAgent.id"));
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
  assert.strictEqual(isControl("don't turn off the lights in office joris"), false);
  assert.strictEqual(isControl('do not turn on Home Assistant lights'), false);
  assert.strictEqual(isControl('set the lights in my office to 100% brightness'), false);
  assert.strictEqual(isControl('dim office lights to 40%'), false);
  assert.strictEqual(isControl('what is the brightness of the office lights?'), false);
  assert.strictEqual(isControl('set the speaker volume to 100%'), false);
});

check('explicit specialist delegation retains its owner before model routing or roster refresh', () => {
  const app = read('public/js/app.js');
  const extract = name => {
    const match = app.match(new RegExp(`function ${name}\\(text\\) \\{([\\s\\S]*?)\\n      \\}`));
    assert.ok(match, `${name} must remain extractable`);
    return match[1];
  };
  const explicitAgentTaskId = Function('text', extract('explicitAgentTaskId'));
  const isExplicitAgentDelegation = text => !!explicitAgentTaskId(text);
  const isInformation = Function('text', 'isExplicitAgentDelegation',
    extract('isAgentInformationRequest'));
  const resolveOwner = Function('text', 'explicitAgentTaskId', extract('resolveAgentTaskOwner'));
  const resolveRoute = Function('text', 'interactionMode', 'isExplicitAgentDelegation', 'window',
    extract('resolveMcpTurnRoute'));
  const personaWindow = { FrostPersona: require('../public/js/frost/persona') };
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
  ]) {
    assert.strictEqual(explicitAgentTaskId(text), id, text);
    assert.strictEqual(isInformation(text, isExplicitAgentDelegation), false, text);
    assert.strictEqual(resolveOwner(text, explicitAgentTaskId).id, id, text);
    // Any attempt to consult routing provider state throws in this isolated control.
    assert.ok(resolveRoute(text, 'agent', isExplicitAgentDelegation, personaWindow) instanceof Promise, text);
  }
  assert.strictEqual(explicitAgentTaskId('What is the current GRID board?'), '');
  assert.match(app, /isExplicitHomeAssistantControlRequest\(text\) && !isExplicitAgentDelegation\(text\)/);
});

check('Command Centre exposes durable agent task state', () => {
  const frost = read('public/js/frost/Frost.js');
  const catalog = read('lib/widgetCatalog.js');
  assert.ok(catalog.includes("id: 'agent-tasks'"));
  assert.ok(frost.includes("fetch('/api/frost/tasks?limit=20'"));
  assert.ok(frost.includes('pending_approval_count'));
  assert.ok(frost.includes('pending_approval_id'));
  assert.ok(frost.includes("task.current_activity || task.runtime_id"));
  assert.ok(!frost.includes('Math.random() * 100'));
});

check('Direct and Agent text and voice explicitly delegate to OpenClaw without changing the picker', () => {
  const vm = require('node:vm');
  const app = read('public/js/app.js');
  const helpers = ['explicitAgentTaskId', 'isExplicitAgentDelegation']
    .map(name => app.match(new RegExp(`function ${name}\\(text\\) \\{[\\s\\S]*?\\n      \\}`))[0]).join('\n');
  const send = app.match(/function sendMessage\(\) \{[\s\S]*?\n      \}/)[0];
  const voice = app.match(/window\._frostTryAgentTask = function\(text\) \{[\s\S]*?\n      \};/)[0];
  for (const mode of ['direct', 'agent']) {
    for (const surface of ['text', 'voice']) {
      const calls = [];
      const text = 'Ask KEEPER to inspect memory hygiene using aggregate counts only.';
      const context = {
        historyClearGeneration: 0,
        historyClearing: false,
        window: { FrostPersona: require('../public/js/frost/persona') },
        inputEl: { value: text, style: {} },
        sendBtn: { disabled: false },
        isStreaming: false,
        currentProvider: mode === 'direct' ? 'local' : 'openclaw',
        currentModel: 'qwen3:8b',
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
      assert.deepStrictEqual(calls, [[text, surface, 'openclaw']], `${mode}/${surface}`);
      assert.strictEqual(context.currentProvider, providerBefore);
      assert.strictEqual(context.currentModel, 'qwen3:8b');
      assert.strictEqual(context.chatHistory[0].channel, 'agent');
    }
  }
  assert.match(app, /function doAgentTask\(objective, surface, runtimeId\)[\s\S]*?var taskRuntime = runtimeId \|\| currentProvider;[\s\S]*?runtimeId: taskRuntime/);
  const requestBody = app.match(/return window\.snfxCsrfFetch\('\/api\/frost\/tasks'[\s\S]*?body: JSON\.stringify\((\{[\s\S]*?\n            \})\)/);
  assert.ok(requestBody, 'durable task request body must be readable');
  const payload = Function('taskRuntime', 'requestedAgent', 'objective',
    'contextualObjective', 'conversationId', `return (${requestBody[1]});`)(
    'openclaw', { id: 'keeper', name: 'Keeper' }, 'Inspect memory hygiene',
    'Inspect memory hygiene', 'conversation-1',
  );
  assert.strictEqual(payload.runtimeId, 'openclaw');
  assert.strictEqual(payload.agentId, 'keeper');
  assert.deepStrictEqual(payload.allowedCapabilityProfiles, ['conversation-basic', 'web-research']);
  const searchSource = app.match(/function shouldUseWebSearch\(text\) \{[\s\S]*?\n      \}/)[0];
  const search = vm.runInNewContext(`${searchSource}\nshouldUseWebSearch`);
  assert.strictEqual(search('Show current GRID runtime health'), false);
  assert.strictEqual(search('Summarize HUB training and person KPI overview'), false);
  assert.strictEqual(search('Search the web for official GRID software documentation'), true);
});

check('Copilot UI wording keeps Scout compatibility inputs server-side', () => {
  const admin = read('public/admin/index.html');
  const settings = read('lib/copilotIntegrationSettings.js');
  assert.ok(admin.includes('Copilot work-agent runtime'));
  assert.ok(settings.includes('integrations.scoutUrl'));
  assert.ok(settings.includes('env.SCOUT_URL'));
  assert.ok(settings.includes('integrations.scoutToken'));
});

if (failed) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
