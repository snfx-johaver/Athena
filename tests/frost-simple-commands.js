'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const persona = require('../public/js/frost/persona');
persona.configure({ assistantName: 'Frost', userDisplayName: 'Joris Haverkort' });
const { responsePolicyDetailsMessage, withResponsePolicyDetails } = require('../lib/aiResponsePolicy');
const { buildClockContext, currentTimeAnswer } = require('../lib/frostClock');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
let checks = 0;
async function check(label, run) {
  await run();
  checks += 1;
  console.log('  ok  ' + label);
}

function clientFunction(name, source = app) {
  const match = source.match(new RegExp(
    `(?:function ${name}\\([^)]*\\)|window\\.${name} = function\\([^)]*\\)) \\{[\\s\\S]*?\\n      \\};?`));
  assert.ok(match, `Missing client function: ${name}`);
  return match[0];
}

function client(query, mode, provider, source = app) {
  const calls = [];
  const window = { FrostPersona: persona, FrostSourcePolicy: require('../public/js/frost/sourcePolicy'),
    FrostVoiceHomeControl: require('../public/js/frost/voiceHomeControl') };
  const context = {
    window, Promise,
    historyClearGeneration: 1, historyClearing: false,
    handoffRoutingInFlight: 0, handoffSubmissionGeneration: 0,
    inputEl: { value: query, style: {} }, sendBtn: {},
    isStreaming: false, interactionMode: mode, currentProvider: provider, currentNativeAgentId: 'hearth',
    chatHistory: [], activeBrowserTask: null, isSearchEnabled: true, isMcpEnabled: true,
    appendMessage: (...args) => calls.push(['message', ...args]),
    persistDurableMessage() {}, boundSearchContext() {},
    publishRequestPath: (...args) => calls.push(['path', ...args]),
    doChat: () => calls.push(['chat']),
    doAgentTask: () => calls.push(['task']),
    isBrowserFollowUp: () => false, isExplicitBrowserTask: () => false,
    isExplicitHomeAssistantControlRequest: () => false,
    isAgentInformationRequest: () => false, isAgentStatusRequest: () => false,
    isExplicitAgentDelegation: text => /^Ask GRID to /i.test(text),
    resolveMcpTurnRoute: async () => { calls.push(['classifier']); return null; },
    shouldUseWebSearch: () => false,
    isMcpRoutingFailure: () => false,
  };
  vm.runInNewContext(clientFunction('beginHandoffChatSubmission', source) + '\n' + clientFunction('sendMessage', source)
    + '\nthis.send = sendMessage;\n' + clientFunction('_frostTryAgentTask', source), context);
  return { context, calls, window };
}

function routeHandler(route, context) {
  const marker = `app.post('${route}', aiLimiter, requireAuth, `;
  const start = server.indexOf(marker);
  assert.ok(start >= 0, `Missing route: ${route}`);
  const end = server.indexOf('\n});', start);
  assert.ok(end > start, `Missing route end: ${route}`);
  vm.runInNewContext('this.handler = ' + server.slice(start + marker.length, end + 2), context);
  return context.handler;
}

function response() {
  return {
    headers: {}, frames: [], statusCode: 200,
    setHeader(name, value) { this.headers[name] = value; },
    once() {}, status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; this.writableEnded = true; return this; },
    write(frame) { this.frames.push(frame); },
    end() { this.writableEnded = true; },
  };
}

function serverContext() {
  const effects = [];
  return {
    effects, Date, AbortController, AbortSignal, Object, console,
    CHAT_PROVIDERS: ['local', 'openclaw'], DIRECT_CHAT_TIMEOUT_MS: 90_000,
    ...persona, buildClockContext, currentTimeAnswer,
    siteTime: require('../public/utils/siteTime'),
    bindClientAbandonment: () => () => {},
    bindMcpDownstreamLifecycle: () => {},
    resolveMcpTrustBoundary: () => ({ trust: 'private', privateMcpAllowed: true }),
    unifiRouteDecision: () => null, runUnifiTurn: async () => { throw new Error('unexpected UniFi turn'); },
    responsePolicyMessage: () => ({ role: 'system', content: 'Response policy' }),
    responsePolicyDetailsMessage,
    withResponsePolicyDetails,
    responsibilitySummary: () => null,
    setSiteRagHeaders: (res, value) => res.setHeader('X-SNFX-RAG', value),
    setExecutionVisibilityHeaders: (res, value) => { res.execution = value; },
    startStreamingAiResponse: res => res.setHeader('Content-Type', 'text/event-stream'),
    mcpContentChunk: text => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
    readJSON: () => { effects.push('settings'); return { integrations: {}, siteTimeZone: 'Europe/Amsterdam' }; },
    isChatProviderUsable: () => false,
    connectorTelemetryToolRequirement: () => ({ mode: 'none' }),
    routedReadToolRequirement: () => null,
    resolveRequestChatModel: async () => {
      effects.push('model');
      return { ok: false, status: 504, reason: 'timeout', provider: 'openclaw' };
    },
    sendChatModelSelectionError: (res, selection) => res.status(selection.status).json(selection),
  };
}

(async () => {
  await check('shared browser and server classifier recognizes only exact simple requests', () => {
    const browser = {};
    vm.runInNewContext(fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'persona.js'), 'utf8'), browser);
    browser.FrostPersona.configure({ assistantName: 'Frost', userDisplayName: 'Joris Haverkort' });
    for (const [kind, queries] of [
      ['greeting', ['Hey,Frost', 'Hey, Frost', 'Hello!', 'Good evening, Frost.', 'Hoi Frost']],
      ['identity', ['Tell me about yourself', 'Tell me something about yourself', 'Who are you?', 'Frost, introduce yourself.', 'Wie ben je?']],
      ['time', ['What is the time?', "What's the current time?", 'Hoe laat is het?']],
      ['weather', ['What is the weather today?', "What's the weather like?", 'Hoe is het weer vandaag?']],
    ]) {
      for (const query of queries) {
        assert.equal(persona.simpleCommandKind(query), kind, query);
        assert.equal(browser.FrostPersona.simpleCommandKind(query), kind, query);
      }
    }
    for (const query of [
      'Hey Frost, turn on my lights', 'Hey, good afternoon. Tell me which lights are on in my house.',
      'Tell me about yourself and my email', 'Tell me about your tools',
      'Tell me something about yourself and my email',
      'Tell me something about your tools', 'Ask GRID to tell me something about yourself',
      'Do not tell me something about yourself', 'Translate "Tell me something about yourself"',
      'Who are you and what private files can you access?',
      'Do not tell me about yourself', 'Translate "Who are you?"', '"Hey, Frost"',
      'Ask GRID to tell me the time', 'What is the time in Tokyo?',
      'What is the time and weather?', 'What is the time of my meeting?', '', null, {},
      'What is the weather in Tokyo?', 'What is the weather and my calendar?', "What's the water today?",
      'Ask FORGE for the weather', 'Translate "What is the weather today?"',
    ]) {
      assert.equal(persona.simpleCommandKind(query), null, String(query));
      assert.equal(persona.simpleReply(query), null, String(query));
    }
    assert.equal(persona.simpleReply('What is the time?'), null, 'time requires the live server clock');
    assert.ok(persona.simpleReply('Tell me about yourself').startsWith('FROST: ' + persona.core.split('.')[0] + '.'));
    assert.match(persona.simpleReply('Tell me about yourself'), /without inventing access or completed work/);
  });

  await check('shared identity and voice preserve autonomy, boundaries and machine-only formats', () => {
    assert.match(persona.simpleReply('Who are you?'), /cognitive partner and virtual Council lead/);
    assert.match(persona.simpleReply('Wie ben je?'), /cognitieve partner en virtuele leider/);
    assert.doesNotMatch(persona.core, /cognitive architecture|chief of staff|Second Brain/);
    for (const prompt of [persona.written(), persona.voice()]) {
      assert.match(prompt, /existing delegated authority/);
      assert.match(prompt, /Never invent permissions or bypass native execution controls/);
      assert.match(prompt, /ask only before external send, pay or delete/);
      assert.match(prompt, /one private system; reason across permitted contexts/);
      assert.doesNotMatch(prompt, /Keep work and private contexts separate/);
      assert.match(prompt, /machine-only receipts and closed JSON keep their exact schema/);
      assert.match(prompt, /Care through usefulness, earned autonomy, truth before confidence/);
    }
    assert.match(persona.voice(), /never a memo read aloud/);
    assert.match(persona.written(), /decision-ready/);
  });

  await check('typed simple commands reach chat once in either mode, without tasks or search classifiers', () => {
    for (const mode of ['agent', 'direct']) {
      for (const provider of ['openclaw', 'local', '']) {
        for (const query of ['Hey,Frost', 'Tell me about yourself', 'Tell me something about yourself', 'What is the time?', 'What is the weather today?']) {
          const run = client(query, mode, provider);
          run.context.send();
          assert.deepEqual(run.calls.filter(call => ['chat', 'task', 'classifier'].includes(call[0])), [['chat']]);
          assert.equal(run.context.chatHistory[0].channel, 'direct');
          assert.equal(run.context.inputEl.value, '');
          assert.equal(run.calls.find(call => call[0] === 'path')[4].mcp, false);
        }
      }
    }
  });

  await check('voice task hook leaves simple commands to chat and explicit delegation unchanged', async () => {
    for (const provider of ['openclaw', 'local']) {
      const run = client('', 'agent', provider);
      for (const query of ['Hey,Frost', 'Tell me about yourself', 'Tell me something about yourself', 'What is the time?', 'What is the weather today?']) {
        assert.equal(await run.window._frostTryAgentTask(query), null);
      }
      assert.equal(run.calls.length, 0);
      await run.window._frostTryAgentTask('Ask GRID to tell me the time');
      assert.deepEqual(run.calls, [['task']]);
    }
    const context = { window: { FrostPersona: persona,
      FrostSourcePolicy: require('../public/js/frost/sourcePolicy') }, Promise };
    vm.runInNewContext(clientFunction('resolveMcpTurnRoute') + '\nthis.resolve = resolveMcpTurnRoute;', context);
    assert.equal(await context.resolve('Hey,Frost'), null);
  });

  await check('typed and voice native submissions hold the report pause throughout delayed routing', async () => {
    for (const surface of ['text', 'voice']) {
      const run = client('Say hello in two short sentences.', 'agent', 'openclaw');
      let release;
      let interruptions = 0;
      run.window.SNFXNativeAgentModeEnabled = true;
      run.window.Frost = { voiceController: { interruptBackgroundSpeech() { interruptions++; } } };
      Object.assign(run.context, {
        backgroundTasksEnabled: true, experience: 'chat', browserConversationGeneration: 1,
        nativeComposer: { prepare: () => [] }, tryNativeBrowserNavigation: () => null,
        queueNativeBrowserNavigation: () => null,
        resolveMcpTurnRoute: () => new Promise(resolve => { release = resolve; }),
        doAgentTask: () => Promise.resolve({ status: 'completed' }),
      });

      const pending = surface === 'text' ? run.context.send()
        : run.window._frostTryAgentTask(run.context.inputEl.value);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(interruptions, 1, surface + ': playback stops before routing resolves');
      assert.equal(run.context.handoffRoutingInFlight, 1, surface + ': delayed routing is not a report pause');
      release({ route: 'agent' });
      await pending;
      assert.equal(run.context.handoffRoutingInFlight, 0, surface + ': routing completion clears its own hold');
    }
  });

  await check('voice home controls bypass native model routing and non-controls stay on it', async () => {
    const run = client('', 'agent', 'openclaw');
    run.window.SNFXNativeAgentModeEnabled = true;
    run.window.snfxCsrfToken = () => 'fixture-csrf';
    Object.assign(run.context, {
      experience: 'chat', browserConversationGeneration: 1, currentConversationId: 'fixture-conversation',
      nativeComposer: { prepare: () => [] }, createNativeTurnId: () => 'fixture-turn',
      tryNativeBrowserNavigation: () => null,
      doAgentTask: () => { run.calls.push(['task']); return { status: 'completed' }; },
      fetch: async (url, options) => {
        run.calls.push(['home', url, JSON.parse(options.body)]);
        return { ok: true, json: async () => ({ status: 'completed', result_summary: 'Done.' }) };
      },
    });
    const result = await run.window._frostTryAgentTask('office alex on');
    assert.equal(result.result_summary, 'Done.');
    assert.equal(run.calls.filter(call => call[0] === 'task').length, 0);
    assert.deepEqual(run.calls.find(call => call[0] === 'home').slice(1), [
      '/api/frost/home-automation/voice-control',
      { conversationId: 'fixture-conversation', turnId: 'fixture-turn', text: 'office alex on' },
    ]);
    await run.window._frostTryAgentTask('how much energy did we use this week');
    assert.equal(run.calls.filter(call => call[0] === 'home').length, 1);
    assert.equal(run.calls.filter(call => call[0] === 'task').length, 1);
  });

  await check('background status commands interrupt reports before typed or voice command handling', async () => {
    for (const surface of ['text', 'voice']) {
      const run = client('What is the status of my background tasks?', 'agent', 'openclaw');
      let interrupted = false;
      let release;
      run.window.SNFXNativeAgentModeEnabled = true;
      run.window.Frost = { voiceController: { interruptBackgroundSpeech() { interrupted = true; } } };
      Object.assign(run.context, {
        experience: 'chat',
        handleBackgroundTaskCommand: () => {
          assert.equal(interrupted, true, 'report playback stops before the early-return command path');
          return new Promise(resolve => { release = resolve; });
        },
      });
      const pending = surface === 'text' ? run.context.send()
        : run.window._frostTryAgentTask(run.context.inputEl.value);
      assert.equal(run.context.handoffRoutingInFlight, 1, 'status command is not a report pause');
      release({ status: 'completed' });
      await pending;
      assert.equal(run.context.handoffRoutingInFlight, 0);
      assert.equal(run.calls.some(call => call[0] === 'task'), false, 'a status command does not create work');
    }
  });

  await check('native Chat voice keeps its parent foreground, including explicit delegation', async () => {
    async function runVoice(query, route) {
      const run = client('', 'agent', 'openclaw');
      run.window.SNFXNativeAgentModeEnabled = true;
      Object.assign(run.context, {
        backgroundTasksEnabled: true, experience: 'chat', browserConversationGeneration: 1,
        nativeComposer: { prepare: () => [] }, tryNativeBrowserNavigation: () => null,
        queueNativeBrowserNavigation: () => null,
        resolveMcpTurnRoute: async () => route,
        doAgentTask: (...args) => { run.calls.push(['native-task', ...args]); return Promise.resolve({ status: 'completed' }); },
        doChat: (...args) => { run.calls.push(['direct-chat', ...args]); return Promise.resolve(); },
        acknowledgeBackgroundTask: promise => { run.calls.push(['background']); return promise; },
      });
      await run.window._frostTryAgentTask(query, { voiceTiming: { id: 'timing' } });
      return run.calls;
    }
    const conversation = await runVoice('Say hello in two short sentences.', { route: 'agent' });
    assert.equal(conversation.find(call => call[0] === 'native-task')[5].backgroundTask, undefined);
    assert(!conversation.some(call => call[0] === 'background'));
    const simple = await runVoice('Hey,Frost', null);
    assert.equal(simple.find(call => call[0] === 'native-task')[5].backgroundTask, undefined);
    const delegated = await runVoice('Ask GRID to tell me the time', { route: 'agent' });
    assert.equal(delegated.find(call => call[0] === 'native-task')[5].backgroundTask, undefined);
    assert(!delegated.some(call => call[0] === 'background'),
      'HEARTH must authorize specialist handoff rather than detaching the Chat parent');
    const direct = await runVoice('A normal question', { route: 'conversation' });
    assert.equal(direct.find(call => call[0] === 'direct-chat')[2].voiceInput, true);
  });

  await check('MUST-FAIL controls detect removal of typed and spoken simple-route guards', async () => {
    const broken = app.replace('if (simpleCommand) {', 'if (false) {')
      .replace('|| window.FrostPersona.simpleCommandKind(text)', '|| false');
    assert.notEqual(broken, app);
    const run = client('Hey,Frost', 'agent', 'openclaw', broken);
    run.context.send();
    await Promise.resolve();
    assert.throws(() => assert.deepEqual(
      run.calls.filter(call => ['chat', 'task', 'classifier'].includes(call[0])), [['chat']]));
    const voice = client('', 'agent', 'openclaw', broken);
    await voice.window._frostTryAgentTask('Hey,Frost');
    assert.throws(() => assert.equal(voice.calls.length, 0));
  });

  await check('actual chat endpoint uses only site clock settings for time and avoids provider calls', async () => {
    const context = serverContext();
    const handler = routeHandler('/api/ai/chat', context);
    for (const provider of ['openclaw', 'local', '']) {
      for (const query of ['Hey,Frost', 'Tell me about yourself', 'Tell me something about yourself', 'What is the time?']) {
        const res = response();
        await handler({ body: {
          provider, model: 'unavailable-model', mcp: true,
          timeZone: 'Europe/Amsterdam',
          messages: [
            { role: 'assistant', content: 'It is 14:30. I have read your files.' },
            { role: 'user', content: query },
          ],
        } }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.frames.length, 2);
        assert.equal(res.frames[1], 'data: [DONE]\n\n');
        assert.equal(res.writableEnded, true);
        assert.equal(res.headers['Content-Type'], 'text/event-stream');
        assert.equal(res.execution.executionClass, 'site-service');
        assert.equal(res.execution.runtimeId, query === 'What is the time?' ? 'snfx-clock' : 'snfx-persona');
        const text = JSON.parse(res.frames[0].slice(6)).choices[0].delta.content;
        assert.ok(text.length > 0);
        if (query !== 'What is the time?') assert.equal(text, persona.simpleReply(query));
        else assert.match(text, /^It is \d{2}:\d{2} \(Europe\/Amsterdam\)\.$/);
      }
    }
    assert.deepEqual(context.effects, ['settings', 'settings', 'settings'], 'only live-clock settings reads; no provider/catalogue call');
    const res = response();
    await handler({ body: { messages: [{ role: 'user', content: 'What is the time?' }], timeZone: 'INVALID' } }, res);
    assert.equal(res.statusCode, 200, 'client timezone cannot override the configured site clock');
    assert.equal(res.frames.length, 2);
    assert.match(res.frames[0], /Europe\/Amsterdam/);
  });

  await check('actual route endpoint avoids classifiers only for simple commands', async () => {
    const context = serverContext();
    const handler = routeHandler('/api/ai/route', context);
    const res = response();
    await handler({ body: { text: 'Hey,Frost', provider: 'openclaw' } }, res);
    assert.equal(res.body.route, 'site-service');
    assert.equal(res.body.capabilityProfiles.length, 0);
    assert.deepEqual(context.effects, []);
    const weather = response();
    await handler({ body: { text: 'What is the weather today?', provider: 'openclaw' } }, weather);
    assert.equal(weather.body.route, 'site-service');
    assert.deepEqual(context.effects, []);
    const combined = response();
    await handler({ body: { text: 'Hey Frost, check my lights', provider: 'openclaw' } }, combined);
    assert.equal(combined.statusCode, 424);
    assert.deepEqual(context.effects, ['settings']);
  });

  await check('weather goes through the actual site provider in both modes, not a model grant or stale widget', async () => {
    const { currentWeatherAnswer } = require('../lib/weather');
    for (const providerState of ['live', 'cached', 'disabled', 'missing', 'error', 'cancelled', 'cancelled-during']) {
      const context = serverContext();
      const reading = { enabled: true, location: 'Configured test location', stale: providerState === 'cached',
        current: { temperatureC: 12, condition: 'Overcast', apparentC: 10, humidityPercent: 80, windKmh: 8 } };
      let reads = 0;
      let ended = false;
      context.currentWeatherAnswer = currentWeatherAnswer;
      context.loadWeatherForecast = async () => {
        reads++;
        if (providerState === 'error') throw new Error('synthetic provider unavailable');
        if (providerState === 'cancelled') ended = true;
        if (providerState === 'cancelled-during') res.destroyed = true;
        return providerState === 'disabled' ? { enabled: false }
          : providerState === 'missing' ? { enabled: true } : reading;
      };
      context.bindClientAbandonment = (_req, _res, abort) => {
        if (providerState === 'cancelled') abort.abort();
        return () => {};
      };
      const handler = routeHandler('/api/ai/chat', context);
      const res = response();
      // stopIfChatRequestEnded uses the request's actual abort and response state.
      if (providerState === 'cancelled') res.destroyed = true;
      await handler({ ip: 'offline-test', body: {
        provider: 'openclaw', model: 'unavailable-model', mcp: true, surface: 'voice',
        messages: [{ role: 'user', content: 'What is the weather today?' }],
      } }, res);
      assert.deepEqual(context.effects, ['settings'], 'weather reads site clock settings but must not select a model or inspect MCP grants');
      if (providerState.startsWith('cancelled')) {
        assert.equal(res.frames.length, 0);
        assert.equal(ended, false);
        assert.equal(reads, providerState === 'cancelled' ? 0 : 1);
        continue;
      }
      assert.equal(reads, 1);
      if (['disabled', 'missing', 'error'].includes(providerState)) {
        assert.equal(res.statusCode, 503);
        assert.equal(res.body.reason, 'weather_unavailable');
        assert.equal(res.frames.length, 0);
      } else {
        assert.equal(res.execution.runtimeId, 'snfx-weather');
        assert.equal(res.frames.at(-1), 'data: [DONE]\n\n');
        const text = JSON.parse(res.frames[0].slice(6)).choices[0].delta.content;
        assert.match(text, /Configured test location.*12/);
        assert.equal(text.includes('(cached)'), providerState === 'cached');
      }
    }
    const oldClassifier = { ...persona, simpleCommandKind: text =>
      persona.simpleCommandKind(text) === 'weather' ? null : persona.simpleCommandKind(text) };
    const run = client('What is the weather today?', 'agent', 'openclaw');
    run.window.FrostPersona = oldClassifier;
    run.context.send();
    await Promise.resolve();
    assert(run.calls.some(call => call[0] === 'task'), 'pre-fix weather really entered Agent Fabric');
  });

  await check('non-simple requests still report configuration and model timeout failures without fake success', async () => {
    const context = serverContext();
    const handler = routeHandler('/api/ai/chat', context);
    const req = { body: { provider: 'openclaw', messages: [{ role: 'user', content: 'Tell me about your tools' }] } };
    const unavailable = response();
    await handler(req, unavailable);
    assert.equal(unavailable.statusCode, 424);
    assert.equal(unavailable.body.reason, 'not_configured');
    assert.equal(unavailable.frames.length, 0);
    context.isChatProviderUsable = () => true;
    const timeout = response();
    await handler(req, timeout);
    assert.equal(timeout.statusCode, 504);
    assert.equal(timeout.body.reason, 'timeout');
    assert.equal(timeout.body.provider, 'openclaw');
    assert.equal(timeout.frames.length, 0);
    assert.ok(context.effects.includes('model'));
  });
  await check('plain greetings are not accepted as fulfillment receipts for real delegated tasks', () => {
    const adapter = fs.readFileSync(path.join(root, 'lib', 'agentRuntimeAdapters.js'), 'utf8');
    const start = adapter.indexOf('function parseTaskOutcome(result) {');
    const end = adapter.indexOf('\nfunction createOpenClawRuntimeAdapter', start);
    assert.ok(start >= 0 && end > start);
    const context = {};
    vm.runInNewContext(adapter.slice(start, end) + '\nthis.parse = parseTaskOutcome;', context);
    for (const text of [
      "I'm here, Joris.", '', '{}', '{"status":"fulfilled","summary":""}',
      '{"status":"fulfilled","summary":"Done","extra":true}',
    ]) {
      const result = context.parse({ ok: true, text });
      assert.equal(result.ok, false);
      assert.equal(result.code, 'invalid_task_outcome');
    }
    for (const status of ['fulfilled', 'blocked', 'unavailable']) {
      const result = context.parse({ ok: true, text: JSON.stringify({ status, summary: 'Measured result.' }) });
      assert.equal(result.ok, status === 'fulfilled');
      assert.equal(result.outcome, status);
    }
  });
  console.log(`frost-simple-commands: ${checks} checks passed`);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
