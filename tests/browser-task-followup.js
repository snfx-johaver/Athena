'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
  resumeBrowserTask,
  runBrowserTaskSteps,
  setBrowserTakeover,
} = require('../browser-worker/taskFlow');
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
const worker = fs.readFileSync(path.join(__dirname, '..', 'browser-worker', 'worker.js'), 'utf8');

function loadWorker(env = {}) {
  const timers = [];
  const effects = [];
  const policy = require('../browser-worker/policy');
  const context = {
    console: { log() {} },
    URL, Map, Buffer, AbortController,
    Date: class extends Date { static now() { return 0; } },
    process: { env: {
      BROWSER_LLM_BASE_URL: 'http://127.0.0.1:18000', BROWSER_LLM_MODEL: 'local-fixture',
      BROWSER_WORKER_TOKEN: 'test-token', ...env,
    }, once() {} },
    setTimeout(fn, ms) { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimeout(timer) { timer.cleared = true; },
    setInterval() { return { unref() {} }; },
    fetch: async (url, request) => {
      context.request = JSON.parse(request.body);
      context.requestUrl = url;
      context.requestHeaders = request.headers;
      return { ok: true, json: async () => ({ choices: [{ message: context.message }] }) };
    },
    require(name) {
      if (name === 'http') return { createServer: handler => {
        context.handler = handler;
        return { listen() {}, close() {} };
      } };
      if (name === 'playwright') return { chromium: {} };
      if (name === './taskFlow') return require('../browser-worker/taskFlow');
      if (name === '../lib/aiChatOptions') return require('../lib/aiChatOptions');
      if (name === '../lib/llamaConnection') return {
        fetchLocalInference: (baseUrl, route, init) => require('../lib/llamaConnection')
          .fetchLocalInference(baseUrl, route, init, { fetchImpl: (...args) => context.fetch(...args) }),
      };
      if (name === './policy') return {
        ...policy,
        assertSafeUrl: url => policy.assertSafeUrl(url, async () => [{ address: '93.184.216.34' }]),
      };
      return require(name);
    },
  };
  vm.runInNewContext(`${worker}\nthis.api = { snapshot, plan, execute, approval, manualAction, waitIfPaused, jobs, publicJob };`, context);
  const job = {
    page: {
      goto: async url => effects.push(['navigate', url]),
      url: () => 'https://example.com',
      locator: () => ({ nth: () => ({
        click: async () => effects.push(['click']),
        fill: async text => effects.push(['type', text]),
        dispose: async () => {},
      }) }),
      goBack: async () => effects.push(['back']),
      mouse: { wheel: async (...args) => effects.push(['scroll', ...args]) },
      waitForTimeout: async () => effects.push(['wait']),
    },
    events: [], refs: new Map([['e1', { index: 0, text: 'Read details' }]]),
    status: 'running', takeover: false, cancelled: false, controlVersion: 1, deadline: 10_000,
  };
  job.refs.get('e1').handle = job.page.locator('').nth(0);
  return { context, timers, effects, job, api: context.api };
}

let checks = 0;
async function check(label, fn) {
  await fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

(async () => {
  console.log('\nbrowser task follow-up lifecycle');

  await check('snapshot bounds visible controls after prioritizing dialogs and executes the same referenced target', async () => {
    for (const hidden of [true, false]) {
      const { api, job, effects } = loadWorker();
      const nodes = [
        ...Array.from({ length: 80 }, () => ({
          hidden, tagName: 'BUTTON', innerText: 'Background control',
          closest: () => null, getAttribute: () => null,
        })),
        {
          tagName: 'BUTTON', innerText: 'Accept fixture terms',
          closest: () => ({}), getAttribute: () => null,
        },
      ];
      job.page.locator = (selector) => {
        if (selector === 'body') return { innerText: async () => 'Local consent fixture' };
        const selected = selector.includes(':visible') ? nodes.filter(node => !node.hidden) : nodes;
        return {
          count: async () => selected.length,
          evaluateAll: async fn => fn(selected),
          nth: index => ({ elementHandle: async () => ({
            isVisible: async () => !selected[index].hidden,
            evaluate: async fn => fn(selected[index]),
            click: async () => effects.push(['click', selected[index].innerText]),
            dispose: async () => {},
          }) }),
        };
      };
      job.page.screenshot = async () => Buffer.from('fixture');
      job.page.title = async () => 'Local consent fixture';
      const observed = await api.snapshot(job);
      assert.strictEqual(observed.elements[0].text, 'Accept fixture terms');
      assert.strictEqual(observed.elements.length, hidden ? 1 : 80);
      assert.strictEqual(observed.elements[0].index, hidden ? 0 : 80);
      const pending = api.execute(job, { type: 'click', ref: observed.elements[0].ref });
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(job.status, 'awaiting_approval');
      assert.deepStrictEqual(effects, []);
      job.page.locator = () => assert.fail('An approved target must not be resolved again by DOM index');
      job.resolveApproval(true);
      await pending;
      assert.deepStrictEqual(effects, [['click', 'Accept fixture terms']]);
    }
  });

  await check('follow-up resumes the same browser job without creating replacement state', async () => {
    let resolved = 0;
    const events = [];
    const job = {
      id: 'task-1',
      status: 'awaiting_followup',
      prompt: 'Open google.com',
      result: 'Google is open',
      error: null,
      page: {},
      takeover: false,
      pendingApproval: null,
      controlVersion: 3,
      resolveFollowup() {
        resolved += 1;
      },
    };
    const identity = job;
    const outcome = resumeBrowserTask(
      job,
      'accept the terms, and then search for the postoffice in naarden',
      (_job, type, message) => events.push({ type, message })
    );
    assert.deepStrictEqual(outcome, { ok: true });
    assert.strictEqual(job, identity);
    assert.strictEqual(job.id, 'task-1');
    assert.strictEqual(job.status, 'running');
    assert.strictEqual(job.result, null);
    assert.strictEqual(job.prompt, 'accept the terms, and then search for the postoffice in naarden');
    assert.strictEqual(job.controlVersion, 4);
    assert.strictEqual(resolved, 1);
    assert.deepStrictEqual(events, [{
      type: 'follow-up',
      message: 'accept the terms, and then search for the postoffice in naarden',
    }]);
  });

  await check('one follow-up drives ordered actions and publishes only the planner terminal summary', async () => {
    const executed = [];
    const events = [];
    const actions = [
      { type: 'click', ref: 'terms' },
      { type: 'type', ref: 'search', text: 'postoffice in naarden' },
      { type: 'click', ref: 'submit' },
      { type: 'finish', summary: 'Search results for post offices in Naarden are visible.' },
    ];
    const job = {
      id: 'task-1',
      cancelled: false,
      controlVersion: 1,
      prompt: 'accept the terms, and then search for the postoffice in naarden',
      result: null,
      status: 'running',
      step: 0,
    };
    await runBrowserTaskSteps(job, {
      addEvent(eventJob, type, message) {
        events.push({ jobId: eventJob.id, type, message });
      },
      deadline: 10_000,
      execute(actionJob, action) {
        assert.strictEqual(actionJob, job);
        executed.push(action.type);
      },
      maxSteps: 10,
      now: () => 0,
      plan: async () => actions.shift(),
      snapshot: async () => ({ url: 'https://www.google.com/' }),
      waitForFollowup: async () => false,
      waitIfPaused: async () => {},
    });
    assert.deepStrictEqual(executed, ['click', 'type', 'click']);
    assert.strictEqual(job.step, 3);
    assert.strictEqual(job.status, 'awaiting_followup');
    assert.strictEqual(job.result, 'Search results for post offices in Naarden are visible.');
    assert.deepStrictEqual(events.map((event) => event.type), [
      'action', 'action', 'action', 'awaiting-followup',
    ]);
    assert.deepStrictEqual(events.map((event) => event.jobId), [
      'task-1', 'task-1', 'task-1', 'task-1',
    ]);
    assert.ok(!events.some((event) => /accepted|searching|please wait/i.test(event.message)
      && event.type !== 'awaiting-followup'));
  });

  await check('follow-up cannot attach while manual takeover owns the page', async () => {
    const job = {
      status: 'awaiting_followup',
      page: {},
      takeover: true,
      pendingApproval: null,
    };
    assert.deepStrictEqual(resumeBrowserTask(job, 'search for post offices', () => {}), {
      ok: false,
      status: 409,
      error: 'Browser task is not ready for a follow-up',
    });

    await check('follow-up cannot overwrite an active or paused browser turn', async () => {
      for (const status of ['running', 'paused']) {
        const job = {
          status,
          prompt: 'first instruction',
          page: {},
          takeover: false,
          pendingApproval: null,
        };
        assert.deepStrictEqual(resumeBrowserTask(job, 'second instruction', () => {}), {
          ok: false,
          status: 409,
          error: 'Browser task is not ready for a follow-up',
        });
        assert.strictEqual(job.prompt, 'first instruction');
      }
    });
  });

  await check('stale follow-up responses cannot restore a closed or replaced task', async () => {
    const invalidate = app.match(/^      function invalidateBrowserTaskSnapshots\(\) \{[^]*?^      \}/m)[0];
    const isCurrent = app.match(/^      function isCurrentBrowserTaskSnapshot\(taskId, snapshotGeneration\) \{[^]*?^      \}/m)[0];
    const continueTask = app.match(/^      function continueBrowserTask\(text, surface\) \{[^]*?^      \}/m)[0];

    async function runRace(replacementTask) {
      let resolveFetch;
      const updates = [];
      const renders = [];
      const polls = [];
      const messages = [];
      const context = {
        Promise,
        Error,
        JSON,
        encodeURIComponent,
        activeBrowserTask: { id: 'task-1', status: 'awaiting_followup' },
        activeBrowserRequestPathId: '',
        browserConversationGeneration: 0,
        activeBrowserConversationGeneration: 0,
        browserFollowupSubmitting: false,
        browserTaskSnapshotGeneration: 0,
        browserTaskResultReported: false,
        browserFollowupReceipt: '',
        browserTaskPoller: { stop() {} },
        browserTaskStatus: { textContent: '' },
        chatHistory: [],
        canContinueBrowserTask: () => true,
        publishRequestPath: () => ({ id: 'path-1' }),
        browserTaskHeaders: () => ({}),
        updateRequestPath: (status, _detail, id) => updates.push([status, id]),
        renderBrowserTask: body => renders.push(body),
        ensureBrowserTaskPolling: body => polls.push(body),
        appendMessage: (role, text) => messages.push([role, text]),
        window: {
          snfxCsrfFetch: () => new Promise(resolve => { resolveFetch = resolve; }),
        },
      };
      vm.runInNewContext(
        `${invalidate}\n${isCurrent}\n${continueTask}\nthis.run = continueBrowserTask;`,
        context
      );
      const pending = context.run('search for Naarden', 'text');
      context.activeBrowserTask = replacementTask;
      context.browserFollowupSubmitting = false;
      vm.runInNewContext('invalidateBrowserTaskSnapshots();', context);
      resolveFetch({
        ok: true,
        json: () => Promise.resolve({ id: 'task-1', status: 'running' }),
      });
      assert.strictEqual(await pending, null);
      assert.deepStrictEqual(updates, []);
      assert.deepStrictEqual(renders, []);
      assert.deepStrictEqual(polls, []);
      assert.deepStrictEqual(messages, []);
      assert.strictEqual(context.activeBrowserTask, replacementTask);
      assert.strictEqual(context.browserFollowupSubmitting, false);
    }

    await runRace(null);
    await runRace({ id: 'task-2', status: 'queued' });
  });

  await check('returning control restores awaiting-followup instead of claiming active execution', async () => {
    const events = [];
    const job = {
      controlVersion: 5,
      page: {},
      status: 'awaiting_followup',
      takeover: false,
    };
    assert.deepStrictEqual(
      await setBrowserTakeover(job, true, async () => {}, (_job, type) => events.push(type)),
      { ok: true }
    );
    assert.strictEqual(job.status, 'paused');
    assert.strictEqual(job.statusBeforeTakeover, 'awaiting_followup');
    assert.deepStrictEqual(
      await setBrowserTakeover(job, false, async () => {}, (_job, type) => events.push(type)),
      { ok: true }
    );
    assert.strictEqual(job.status, 'awaiting_followup');
    assert.strictEqual(job.statusBeforeTakeover, null);
    assert.strictEqual(job.controlVersion, 7);
    assert.deepStrictEqual(events, ['takeover', 'takeover']);
  });

  await check('duplicate takeover release is idempotent and preserves the restored lifecycle', async () => {
    const events = [];
    const job = {
      controlVersion: 7,
      page: {},
      status: 'awaiting_followup',
      takeover: false,
      statusBeforeTakeover: null,
    };
    assert.deepStrictEqual(
      await setBrowserTakeover(job, false, async () => {}, (_job, type) => events.push(type)),
      { ok: true }
    );
    assert.strictEqual(job.status, 'awaiting_followup');
    assert.strictEqual(job.controlVersion, 7);
    assert.deepStrictEqual(events, []);
  });

  await check('manual takeover cannot preserve a stale consequential approval', async () => {
    const job = {
      controlVersion: 2,
      page: {},
      status: 'awaiting_approval',
      takeover: false,
      pendingApproval: { id: 'approval-1' },
    };
    assert.deepStrictEqual(
      await setBrowserTakeover(job, true, async () => {
        throw new Error('snapshot must not run');
      }, () => {}),
      {
        ok: false,
        status: 409,
        error: 'Resolve the pending approval before taking control',
      }
    );
    assert.strictEqual(job.status, 'awaiting_approval');
    assert.strictEqual(job.takeover, false);
    assert.strictEqual(job.controlVersion, 2);
  });

  await check('stop during planning cannot publish a stale successful result', async () => {
    let releasePlan;
    const job = {
      cancelled: false,
      controlVersion: 1,
      result: null,
      status: 'running',
      step: 0,
    };
    const running = runBrowserTaskSteps(job, {
      addEvent() {},
      deadline: 10_000,
      execute() {
        throw new Error('stale action must not execute');
      },
      maxSteps: 10,
      now: () => 0,
      plan: () => new Promise((resolve) => { releasePlan = resolve; }),
      snapshot: async () => ({}),
      waitForFollowup: async () => false,
      waitIfPaused: async () => {},
    });
    await new Promise((resolve) => setImmediate(resolve));
    job.cancelled = true;
    job.controlVersion += 1;
    job.status = 'stopped';
    releasePlan({ type: 'finish', summary: 'Success' });
    await assert.rejects(running, /Task stopped/);
    assert.strictEqual(job.status, 'stopped');
    assert.strictEqual(job.result, null);
  });

  await check('takeover during snapshot invalidates the observation before planning', async () => {
    const job = { step: 0, controlVersion: 1, cancelled: false };
    let snapshots = 0;
    let plans = 0;
    await runBrowserTaskSteps(job, {
      deadline: 10_000, maxSteps: 10, now: () => 0, addEvent() {},
      waitIfPaused: async () => {},
      snapshot: async () => { snapshots += 1; if (snapshots === 1) job.controlVersion += 1; return {}; },
      plan: async () => { plans += 1; return { type: 'finish', summary: 'Current page' }; },
      execute: () => assert.fail('No action expected'),
      waitForFollowup: async () => false,
    });
    assert.strictEqual(snapshots, 2);
    assert.strictEqual(plans, 1);
  });

  await check('deadline expiry after a pause, snapshot or planner never executes or reports success', async () => {
    for (const phase of ['pause', 'snapshot', 'plan']) {
      let now = 0;
      const job = { step: 0, controlVersion: 1, cancelled: false, result: null };
      await assert.rejects(runBrowserTaskSteps(job, {
        deadline: 100, maxSteps: 10, now: () => now, addEvent() { assert.fail('No result or action expected'); },
        waitIfPaused: async () => { if (phase === 'pause') now = 100; },
        snapshot: async () => { if (phase === 'snapshot') now = 100; return {}; },
        plan: async () => { if (phase === 'plan') now = 100; return { type: 'finish', summary: 'Stale success' }; },
        execute: () => assert.fail('Expired action must not execute'),
        waitForFollowup: () => assert.fail('Expired result must not wait for follow-up'),
      }), /time limit/);
      assert.strictEqual(job.result, null);
      assert.strictEqual(job.step, 0);
    }
  });

  await check('planner fails explicitly for missing, unsupported, malformed and incomplete tool actions', async () => {
    const { context, api } = loadWorker();
    for (const message of [
      { content: 'I have successfully opened the page.' },
      { tool_calls: [{ function: { name: 'shell', arguments: '{}' } }] },
      { tool_calls: [{ function: { name: 'navigate', arguments: '{bad' } }] },
      { tool_calls: [{ function: { name: 'navigate', arguments: '[]' } }] },
      { tool_calls: [{ function: { name: 'navigate', arguments: '{}' } }] },
      { tool_calls: [{ function: { name: 'finish', arguments: '{"summary":""}' } }] },
      { tool_calls: [
        { function: { name: 'click', arguments: '{"ref":"e1"}' } },
        { function: { name: 'finish', arguments: '{"summary":"Ignored second action"}' } },
      ] },
    ]) {
      context.message = message;
      await assert.rejects(api.plan({ prompt: 'Open example.com' }, {}), /Browser planner/);
    }
    context.message = { tool_calls: [{ function: {
      name: 'navigate', arguments: '{"url":"https://example.com","type":"finish"}',
    } }] };
    const action = await api.plan({ prompt: 'Open example.com' }, {});
    assert.strictEqual(action.type, 'navigate');
    assert.strictEqual(action.url, 'https://example.com');
    assert.strictEqual(context.request.reasoning_effort, 'none');
    assert.strictEqual(context.request.max_tokens, 1024);
    assert.strictEqual(context.request.stream, false);
    assert.strictEqual(context.request.tool_choice, 'required');
    context.message = { tool_calls: [{ function: {
      name: 'type', arguments: '{"ref":"e1","text":""}',
    } }] };
    assert.strictEqual((await api.plan({ prompt: 'Clear the field' }, {})).text, '');
  });

  await check('planner rejects missing model configuration before making a request', async () => {
    for (const model of [undefined, '', '   ']) {
      const { api, context, job } = loadWorker({ BROWSER_LLM_MODEL: model });
      context.fetch = () => assert.fail('Missing model must not invoke inference');
      await assert.rejects(api.plan(job, {}), /Browser LLM model is not configured/);
    }
  });

  await check('planner selects its explicit endpoint, non-thinking budget and independent authentication', async () => {
    for (const [key, expected] of [[undefined, undefined], ['', undefined], ['worker-key', 'Bearer worker-key']]) {
      const env = {
        BROWSER_LLM_BASE_URL: 'http://127.0.0.1:18000/',
        BROWSER_LLM_MODEL: 'local-fixture', LOCALAI_API_KEY: 'inherited',
        ...(key === undefined ? {} : { BROWSER_LLM_API_KEY: key }),
      };
      const { api, context, job } = loadWorker(env);
      context.message = { tool_calls: [{ function: { name: 'click', arguments: '{"ref":"e1"}' } }] };
      const action = await api.plan(job, { elements: [{ ref: 'e1', text: 'Accept fixture terms' }] });
      assert.strictEqual(action.type, 'click');
      assert.strictEqual(action.ref, 'e1');
      assert.strictEqual(context.requestUrl, 'http://127.0.0.1:18000/v1/chat/completions');
      assert.strictEqual(context.requestHeaders.Authorization, expected);
      assert.strictEqual(context.request.model, 'local-fixture');
      assert.strictEqual(context.request.max_tokens, 1024);
      assert.strictEqual(context.request.stream, false);
      assert.strictEqual(context.request.chat_template_kwargs, undefined);
      assert.strictEqual(context.request.top_k, undefined);
      assert.strictEqual(context.request.tool_choice, 'required');
      assert.strictEqual(context.request.reasoning_effort, 'none');
      assert.strictEqual(job.plannerController, null);
    }
  });

  await check('a public planner cannot receive browser snapshots or credentials', async () => {
    const { api, context, job } = loadWorker({
      BROWSER_LLM_BASE_URL: 'http://8.8.8.8', BROWSER_LLM_API_KEY: 'private-fixture-key',
    });
    context.fetch = () => assert.fail('Public planner must never receive a request');
    await assert.rejects(api.plan(job, { text: 'Private fixture' }), /not_local/);
    assert.strictEqual(job.plannerController, null);
  });

  await check('HTTP planner errors and malformed JSON are explicit and never fall back to another model', async () => {
    for (const response of [
      { ok: false, status: 400 },
      { ok: false, status: 503 },
      { ok: true, json: async () => { throw new SyntaxError('invalid planner JSON'); } },
    ]) {
      const { api, context, job } = loadWorker({ BROWSER_LLM_MODEL: 'local-fixture' });
      let calls = 0;
      context.fetch = async () => { calls += 1; return response; };
      await assert.rejects(api.plan(job, {}), /Browser planner failed with HTTP|invalid planner JSON/);
      assert.strictEqual(calls, 1);
      assert.strictEqual(job.plannerController, null);
      assert.deepStrictEqual(job.events, []);
    }
  });

  await check('stopping an owned job aborts the actual in-flight planner without claiming timeout or success', async () => {
    const { api, context, job, timers } = loadWorker({ BROWSER_LLM_MODEL: 'local-fixture' });
    let signal;
    let entered;
    const ready = new Promise(resolve => { entered = resolve; });
    context.fetch = async (_url, request) => new Promise((_resolve, reject) => {
      signal = request.signal;
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      entered();
    });
    api.jobs.set('abc-1', job);
    const pending = api.plan(job, {});
    const rejected = assert.rejects(pending, /Task stopped/);
    await ready;
    assert.strictEqual(signal.aborted, false);
    let status;
    await context.handler({
      url: '/jobs/abc-1/stop', method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      async *[Symbol.asyncIterator]() {},
    }, { writeHead(code) { status = code; }, end() {} });
    await rejected;
    assert.strictEqual(status, 200);
    assert.strictEqual(signal.aborted, true);
    assert.strictEqual(job.status, 'stopped');
    assert.strictEqual(job.plannerController, null);
    assert.strictEqual(timers[0].cleared, true);
    assert.strictEqual(job.result, undefined);
    context.fetch = () => assert.fail('A stopped task must not invoke the model');
    await assert.rejects(api.plan(job, {}), /Task stopped/);
  });

  await check('actual worker executes safe navigation, link, back, scroll and wait in order', async () => {
    const { api, job, effects } = loadWorker();
    for (const action of [
      { type: 'navigate', url: 'https://example.com' }, { type: 'click', ref: 'e1' },
      { type: 'back' }, { type: 'scroll', direction: 'down' }, { type: 'wait' },
    ]) await api.execute(job, action);
    assert.deepStrictEqual(effects.map(effect => effect[0]), ['navigate', 'click', 'back', 'scroll', 'wait']);
    await assert.rejects(api.execute(job, { type: 'click' }), /current element reference/);
    await assert.rejects(api.execute(job, { type: 'shell' }), /Unsupported browser action/);
    await assert.rejects(api.execute(job, { type: 'navigate', url: 'http://192.168.1.5' }), /Private and local/);
    assert.strictEqual(job.pendingApproval, undefined);
    assert.strictEqual(effects.length, 5);
    assert.deepStrictEqual(job.events.filter(event => event.type === 'action-completed').map(event => event.message),
      ['navigate', 'click', 'back', 'scroll', 'wait']);
  });

  await check('planner timeout has explicit attribution without extending its 45-second bound', async () => {
    const { context, api, timers } = loadWorker();
    context.fetch = async (_url, request) => {
      assert.strictEqual(timers[0].ms, 45_000);
      timers[0].fn();
      assert.strictEqual(request.signal.aborted, true);
      throw new Error('This operation was aborted');
    };
    await assert.rejects(api.plan({ prompt: 'Open example.com', events: [] }, {}),
      /Browser planner timed out after 45 seconds/);
    assert.strictEqual(timers[0].cleared, true);
  });

  await check('planner receives bounded successful actions for this follow-up, not attempts or previous turns', async () => {
    const { context, api, job } = loadWorker();
    context.message = { tool_calls: [{ function: { name: 'finish', arguments: '{"summary":"Example Domain"}' } }] };
    job.events = [
      { type: 'action-completed', message: 'navigate', detail: { url: 'https://previous.example' } },
      { type: 'follow-up', message: 'Click the link' },
      { type: 'action', message: 'click', detail: { url: 'https://attempt.example' } },
      ...Array.from({ length: 10 }, (_, index) => ({
        type: 'action-completed', message: 'click', detail: { url: `https://example.com/${index}` },
      })),
    ];
    await api.plan(job, {});
    const message = context.request.messages.find(item => item.content.startsWith('Completed browser actions:'));
    const actions = JSON.parse(message.content.split('\n')[1]);
    assert.strictEqual(actions.length, 8);
    assert.strictEqual(actions[0].url, 'https://example.com/2');
    assert.strictEqual(actions[7].url, 'https://example.com/9');
    assert.ok(!message.content.includes('previous.example'));
    assert.ok(!message.content.includes('attempt.example'));
  });

  await check('browser controls reflect terminal and manual ownership instead of offering impossible operations', async () => {
    const render = app.match(/^      function renderBrowserTask\(task\) \{[^]*?^      \}/m)[0];
    const buttons = { pause: {}, takeover: {}, stop: {} };
    const context = {
      ensureBrowserTaskPanel() {}, activeBrowserTask: null, document: { activeElement: null },
      browserTaskStatus: {}, browserTaskImage: {}, browserTaskTakeover: {},
      browserTaskLog: { replaceChildren() {} },
      browserTaskApproval: { replaceChildren() {} },
      reportBrowserTaskState() {}, lifecycleProjector: null,
      browserTaskPanel: { querySelector(selector) {
        const action = selector.match(/data-browser-action="([^"]+)"/);
        return action ? buttons[action[1]] : null;
      } },
    };
    vm.runInNewContext(`${render}\nthis.render = renderBrowserTask;`, context);
    for (const status of ['completed', 'failed', 'stopped']) {
      context.render({ id: 'task-1', status });
      for (const button of Object.values(buttons)) assert.strictEqual(button.disabled, true, status);
    }
    context.render({ id: 'task-1', status: 'running' });
    for (const button of Object.values(buttons)) assert.strictEqual(button.disabled, false);
    context.render({ id: 'task-1', status: 'paused', takeover: true });
    assert.strictEqual(buttons.pause.disabled, true);
    assert.strictEqual(buttons.takeover.disabled, false);
    assert.strictEqual(buttons.stop.disabled, false);
    context.render({ id: 'task-1', status: 'awaiting_followup' });
    assert.strictEqual(buttons.pause.disabled, true);
    assert.strictEqual(buttons.takeover.disabled, false);
  });

  await check('approval denial, expiry, stop and changed control cannot send text', async () => {
    for (const decision of ['deny', 'expire', 'stop', 'takeover']) {
      const { api, job, effects, timers } = loadWorker();
      const pending = api.execute(job, { type: 'type', ref: 'e1', text: 'hello' });
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(job.status, 'awaiting_approval');
      assert.strictEqual(timers[0].ms, 10_000, 'Approval must not outlive the task deadline');
      if (decision === 'expire') timers[0].fn();
      else {
        if (decision === 'stop') job.cancelled = true;
        if (decision === 'takeover') job.controlVersion += 1;
        job.resolveApproval(decision !== 'deny');
      }
      if (decision === 'stop') await assert.rejects(pending, /Task stopped/);
      else await pending;
      assert.deepStrictEqual(effects, []);
      assert.strictEqual(job.pendingApproval, null);
      assert.strictEqual(job.resolveApproval, null);
      assert.strictEqual(job.allowUnsafeRequestsUntil, undefined);
    }
    const { api, job, effects } = loadWorker();
    const pending = api.execute(job, { type: 'type', ref: 'e1', text: 'hello' });
    await new Promise(resolve => setImmediate(resolve));
    job.resolveApproval(true);
    await pending;
    assert.deepStrictEqual(effects, [['type', 'hello']]);
    assert.strictEqual(job.allowUnsafeRequestsUntil, 10_000);
  });

  await check('manual takeover and approval never bypass private-destination checks', async () => {
    const { api, job, effects } = loadWorker();
    job.takeover = true;
    job.allowUnsafeRequestsUntil = 10_000;
    await assert.rejects(api.manualAction(job, { type: 'navigate', url: 'http://192.168.1.5:9900' }), /Private and local/);
    await assert.rejects(api.manualAction(job, { type: 'navigate', url: 'http://127.0.0.1:3210' }), /Private and local/);
    await assert.rejects(api.manualAction(job, { type: 'shell' }), /Unsupported manual action/);
    assert.deepStrictEqual(effects, []);
    assert.strictEqual(job.controlVersion, 1);
  });

  await check('typing approval exposes the exact bounded text and target through worker receipt and inert UI before sending', async () => {
    const render = app.match(/^      function renderBrowserTask\(task\) \{[^]*?^      \}/m)[0];
    for (const fieldType of ['text', 'password']) {
      const { api, job, effects } = loadWorker();
      job.refs.set('e1', {
        index: 0, tag: 'input', type: fieldType, label: 'Search Wikipedia',
        handle: job.refs.get('e1').handle,
      });
      job.url = 'https://example.com';
      const text = '<img src=x onerror=alert(1)>\n"SNFX audit" ' + 'x'.repeat(4100);
      const pending = api.execute(job, { type: 'type', ref: 'e1', text });
      await new Promise(resolve => setImmediate(resolve));
      const receipt = JSON.parse(JSON.stringify(api.publicJob(job)));
      assert.deepStrictEqual(effects, [], 'Approval preview must precede every website write');
      const preview = receipt.pendingApproval.preview;
      assert.deepStrictEqual(preview.target, {
        ref: 'e1', label: 'Search Wikipedia', tag: 'input', type: fieldType, index: 0,
      });
      assert.strictEqual(preview.redacted, fieldType === 'password');
      assert.strictEqual(preview.text, fieldType === 'password' ? null : text.slice(0, 4000));
      const nodes = [];
      const panelNodes = [];
      const context = {
        JSON, String,
        ensureBrowserTaskPanel() {}, activeBrowserTask: null, document: {
          activeElement: null,
          createElement(tag) {
            const node = { tag, dataset: {}, style: {} };
            Object.defineProperty(node, 'innerHTML', { set() { assert.fail('Approval previews must never parse HTML'); } });
            nodes.push(node);
            return node;
          },
        },
        browserTaskStatus: {}, browserTaskImage: {}, browserTaskTakeover: {},
        browserTaskLog: { replaceChildren() {}, appendChild() {} },
        browserTaskApproval: { replaceChildren() {}, append(...children) { panelNodes.push(...children); } },
        reportBrowserTaskState() {}, lifecycleProjector: null,
        browserTaskPanel: { querySelector: () => null },
      };
      vm.runInNewContext(`${render}\nthis.render = renderBrowserTask;`, context);
      context.render(receipt);
      assert.ok(panelNodes.some(node => /Search Wikipedia.*snapshot e1, index 0/.test(node.textContent)));
      const pre = panelNodes.find(node => node.tag === 'pre');
      assert.ok(pre);
      assert.strictEqual(pre.textContent, fieldType === 'password'
        ? 'Password text is hidden.' : 'Exact text to send:\n' + JSON.stringify(text.slice(0, 4000)));
      assert.strictEqual(panelNodes.find(node => node.dataset.browserApproval === 'deny').dataset.approvalId,
        receipt.pendingApproval.id);
      job.resolveApproval(fieldType !== 'password');
      await pending;
      assert.deepStrictEqual(effects, fieldType === 'password' ? [] : [['type', preview.text]]);
      if (fieldType === 'password') assert.ok(!JSON.stringify(receipt).includes('SNFX audit'), 'Password content must not enter the receipt or audit');
    }
  });

  await check('denied or expired typing ends the turn without repeated approval and a new follow-up remains usable', async () => {
    for (const expired of [false, true]) {
      const { api, job, effects, timers } = loadWorker();
      job.step = 0;
      let plans = 0;
      let followups = 0;
      const pending = runBrowserTaskSteps(job, {
        deadline: 10_000, maxSteps: 10, now: () => 0,
        snapshot: async () => ({}), waitIfPaused: async () => {},
        plan: async () => {
          plans += 1;
          return plans === 1 ? { type: 'type', ref: 'e1', text: 'SNFX audit' }
            : { type: 'finish', summary: 'Read-only follow-up completed' };
        },
        execute: api.execute,
        addEvent: (_job, type, message) => job.events.push({ type, message }),
        waitForFollowup: async () => {
          followups += 1;
          assert.strictEqual(job.status, 'awaiting_followup');
          if (followups > 1) return false;
          assert.match(job.result, /not approved.*proposed action was not sent/);
          assert.strictEqual(job.pendingApproval, null);
          assert.strictEqual(plans, 1, 'No replanning is allowed until a new instruction');
          const resumed = resumeBrowserTask(job, 'Read the current title instead', () => {});
          assert.strictEqual(resumed.ok, true);
          return true;
        },
      });
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(job.status, 'awaiting_approval');
      if (expired) timers[0].fn();
      else job.resolveApproval(false);
      await pending;
      assert.deepStrictEqual(effects, []);
      assert.strictEqual(job.events.filter(event => event.type === 'approval').length, 1);
      assert.strictEqual(plans, 2);
      assert.strictEqual(job.result, 'Read-only follow-up completed');
    }
  });

  await check('pause and resume preserve ownership and reject mixed manual/agent control', async () => {
    const { context, api, job } = loadWorker();
    api.jobs.set('abc-1', job);
    async function pause(paused) {
      let status;
      let result;
      await context.handler({
        url: '/jobs/abc-1/pause', method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ paused })); },
      }, {
        writeHead(code) { status = code; },
        end(payload) { result = JSON.parse(payload); },
      });
      return { status, result };
    }
    assert.strictEqual((await pause(true)).status, 200);
    assert.strictEqual(job.status, 'paused');
    assert.strictEqual((await pause(false)).status, 200);
    assert.strictEqual(job.status, 'running');
    job.takeover = true;
    job.status = 'paused';
    assert.strictEqual((await pause(false)).status, 409);
    assert.strictEqual(job.status, 'paused');
    assert.strictEqual(job.takeover, true);
  });

  await check('stale browser command responses cannot restore a replaced or closed task', async () => {
    const command = app.match(/^      function browserTaskCommand\(operation, payload\) \{[^]*?^      \}/m)[0];
    const invalidate = app.match(/^      function invalidateBrowserTaskSnapshots\(\) \{[^]*?^      \}/m)[0];
    const current = app.match(/^      function isCurrentBrowserTaskSnapshot\(taskId, snapshotGeneration\) \{[^]*?^      \}/m)[0];
    for (const replacement of [null, { id: 'task-2', status: 'running' }]) {
      let resolveFetch;
      const context = {
        Promise, JSON, Error, encodeURIComponent,
        activeBrowserTask: { id: 'task-1', status: 'running' },
        browserTaskSnapshotGeneration: 0, browserTaskPoller: { stop() {} },
        browserTaskHeaders: () => ({}), browserTaskStatus: {},
        renderBrowserTask: () => assert.fail('Stale command must not render'),
        ensureBrowserTaskPolling: () => assert.fail('Stale command must not restart polling'),
        window: { snfxCsrfFetch: () => new Promise(resolve => { resolveFetch = resolve; }) },
      };
      vm.runInNewContext(`${invalidate}\n${current}\n${command}\nthis.command = browserTaskCommand;`, context);
      const pending = context.command('pause', { paused: true });
      context.activeBrowserTask = replacement;
      context.browserTaskSnapshotGeneration += 1;
      resolveFetch({ ok: true, json: async () => ({ id: 'task-1', status: 'paused' }) });
      assert.strictEqual(await pending, null);
      assert.strictEqual(context.activeBrowserTask, replacement);
    }
  });

  await check('late browser results keep the panel live without speaking, appending or saving into another conversation', async () => {
    const poll = app.match(/^      function pollBrowserTask\(\) \{[^]*?^      \}/m)[0];
    for (const status of ['awaiting_followup', 'completed', 'failed', 'stopped']) {
      for (const switched of [false, true]) {
        let resolveFetch;
        const renders = [];
        const messages = [];
        const saves = [];
        const context = {
          Promise, encodeURIComponent, Array, String,
          activeBrowserTask: { id: 'task-1' }, browserTaskSnapshotGeneration: 0,
          activeBrowserConversationGeneration: 3, browserConversationGeneration: 3,
          browserFollowupReceipt: '', browserTaskResultReported: false,
          activeBrowserRequestPathId: 'path-1', interactionMode: 'direct',
          isCurrentBrowserTaskSnapshot: () => true,
          renderBrowserTask: task => renders.push(task),
          updateRequestPath() {},
          appendMessage: (_role, message) => messages.push(message),
          persistDurableMessage: (...args) => saves.push(args),
          chatHistory: [],
          fetch: () => new Promise(resolve => { resolveFetch = resolve; }),
        };
        vm.runInNewContext(`${poll}\nthis.poll = pollBrowserTask;`, context);
        const pending = context.poll();
        if (switched) context.browserConversationGeneration += 1;
        resolveFetch({ ok: true, json: async () => ({
          id: 'task-1', status,
          result: status === 'failed' ? null : 'Example Domain',
          error: status === 'failed' ? 'Private and local network destinations are blocked' : null,
        }) });
        assert.strictEqual(await pending, status === 'awaiting_followup');
        assert.strictEqual(renders.length, 1, 'Panel must still receive late worker state');
        assert.strictEqual(messages.length, switched ? 0 : 1, status);
        assert.strictEqual(context.chatHistory.length, switched ? 0 : 1, status);
        assert.strictEqual(saves.length, !switched && status === 'awaiting_followup' ? 1 : 0);
        if (saves.length) assert.strictEqual(saves[0][3], 3);
        assert.strictEqual(context.browserTaskResultReported, true);
      }
    }
  });

  await check('queued browser history writes cannot migrate to a conversation selected before persistence', async () => {
    const persist = app.match(/^      function persistDurableMessage\(role, content, metadata, conversationGeneration\) \{[^]*?^      \}/m)[0];
    for (const switchPhase of ['before-ensure', 'during-ensure', 'none']) {
      let releaseReady;
      const writes = [];
      const context = {
        String, Promise, encodeURIComponent, nativeConversationMode: false,
        browserConversationGeneration: 1,
        historyClearGeneration: 0,
        historyClearing: false,
        historyWriteChain: Promise.resolve(),
        historyReady: new Promise(resolve => { releaseReady = resolve; }),
        currentConversationTitle: 'Browser task', currentConversationId: 'thread-1',
        ensureConversation: async () => {
          if (switchPhase === 'during-ensure') context.browserConversationGeneration = 2;
          return 'thread-1';
        },
        historyHeaders: () => ({}),
        refreshConversationList: async () => [],
        window: { snfxCsrfFetch: async url => {
          writes.push(url);
          return { ok: true, json: async () => ({}) };
        } },
        console,
      };
      vm.runInNewContext(`${persist}\nthis.persist = persistDurableMessage;`, context);
      const pending = context.persist('assistant', 'Browser result: Example Domain', {}, 1);
      if (switchPhase === 'before-ensure') context.browserConversationGeneration = 2;
      releaseReady();
      await pending;
      assert.strictEqual(writes.length, switchPhase === 'none' ? 1 : 0);
    }
    const open = app.match(/^      function openConversation\(id\) \{[^]*?^      \}/m)[0];
    function checkSwitch(source) {
      for (const phase of ['missing-id', 'clearing', 'switch']) {
        for (const native of [false, true]) {
          const reads = [];
          const events = [];
          let closed = 0;
          const context = {
            Promise, encodeURIComponent, nativeConversationMode: native,
            nativeConversationReadOnly: false, visionPreviousModel: null,
            activeClientTurn: { clearHolding() { events.push('holding'); } },
            retireChatTurnView() { events.push('retire'); },
            historyClearing: phase === 'clearing', historyClearGeneration: 0,
            browserConversationGeneration: 1, historyStatus: {},
            nativeBrowserView: { close() {
              events.push('close');
              assert.strictEqual(context.nativeConversationReadOnly, native);
              assert.strictEqual(context.browserConversationGeneration, 1);
              closed++;
            } },
            window: { Frost: { voiceController: { stopNativeSpeech() {
              events.push('speech');
              assert.strictEqual(context.nativeConversationReadOnly, false);
              assert.strictEqual(context.browserConversationGeneration, 1);
            } } } },
            conversationApi: () => '/api/frost/conversations',
            fetch: url => {
              events.push('fetch');
              reads.push({ url, generation: context.browserConversationGeneration, closed });
              return new Promise(() => {});
            },
          };
          vm.runInNewContext(`${source}\nthis.open = openConversation;`, context);
          context.open(phase === 'missing-id' ? '' : 'thread-2');
          assert.strictEqual(reads.length, phase === 'switch' ? 1 : 0);
          assert.deepStrictEqual(events, phase === 'switch' ? ['retire', 'holding', 'speech', 'close', 'fetch'] : [],
            'Guarded switches retire recovery, clear holding, cancel speech and close browsing before reading history');
          assert.strictEqual(context.browserConversationGeneration, phase === 'switch' ? 2 : 1,
            'Switching invalidates older browser writes before starting the history read');
          if (reads.length) assert.deepStrictEqual(reads[0],
            { url: '/api/frost/conversations/thread-2', generation: 2, closed: 1 });
        }
      }
    }
    checkSwitch(open);
    for (const protection of [
      'if (!id) return Promise.resolve();',
      'if (historyClearing) return Promise.resolve();',
      'retireChatTurnView();',
      'if (activeClientTurn && activeClientTurn.clearHolding) activeClientTurn.clearHolding();',
      'window.Frost?.voiceController?.stopNativeSpeech?.();',
      'if (nativeConversationMode) nativeConversationReadOnly = true;',
      'if (nativeBrowserView) nativeBrowserView.close();',
      'browserConversationGeneration += 1;',
    ]) {
      assert.strictEqual(open.split(protection).length, 2, 'The switch mutation anchor must be unique');
      const planted = open.replace(protection, '');
      assert.throws(() => checkSwitch(planted), assert.AssertionError, protection);
    }
    for (const [first, second] of [
      ['stopNativeSpeech', 'nativeConversationReadOnly = true'],
      ['nativeBrowserView.close()', 'browserConversationGeneration += 1'],
    ]) {
      const lines = open.split('\n');
      const firstLine = lines.findIndex(line => line.includes(first));
      const secondLine = lines.findIndex(line => line.includes(second));
      assert(firstLine > -1 && secondLine > firstLine, 'Locate the ordered switch protections');
      [lines[firstLine], lines[secondLine]] = [lines[secondLine], lines[firstLine]];
      assert.throws(() => checkSwitch(lines.join('\n')), assert.AssertionError,
        'Reordering ' + first + ' and ' + second + ' must fail');
    }
    assert.match(app, /newConversationBtn\.addEventListener\('click', function\(\) \{\s*(?:if \(nativeConversationMode\) \{[^}]*\}\s*)?if \(historyClearing\) return;\s*retireChatTurnView\(\);\s*nativeComposer\.reset\(\);\s*browserConversationGeneration \+= 1;/);
  });

  await check('pending browser admission and follow-up acknowledgements or errors stay out of a new conversation', async () => {
    for (const name of ['startBrowserTask', 'continueBrowserTask']) {
      const fn = app.match(new RegExp(`^      function ${name}\\([^]*?^      \\}`, 'm'))[0];
      for (const ok of [true, false]) {
        let resolveFetch;
        const messages = [];
        const renders = [];
        const context = {
          Promise, JSON, Error, encodeURIComponent,
          browserConversationGeneration: 1, activeBrowserConversationGeneration: -1,
          activeBrowserTask: { id: 'task-1', status: 'awaiting_followup' },
          activeBrowserRequestPathId: '', browserFollowupSubmitting: false,
          browserTaskResultReported: false, browserFollowupReceipt: '',
          chatHistory: [], browserTaskStatus: {}, browserTaskBody: {},
          browserTaskPoller: { stop() {}, start() {} },
          browserTaskPanel: { classList: { remove() {} }, querySelector: () => ({
            setAttribute() {}, focus() {},
          }) },
          ensureBrowserTaskPanel() {}, canContinueBrowserTask: () => true,
          invalidateBrowserTaskSnapshots: () => 1, isCurrentBrowserTaskSnapshot: () => true,
          publishRequestPath: () => ({ id: 'path-1' }), updateRequestPath() {},
          browserTaskHeaders: () => ({}), reportBrowserTaskState() {},
          renderBrowserTask: body => renders.push(body), ensureBrowserTaskPolling() {},
          appendMessage: (_role, message) => messages.push(message),
          window: { snfxCsrfFetch: () => new Promise(resolve => { resolveFetch = resolve; }) },
        };
        vm.runInNewContext(`${fn}\nthis.run = ${name};`, context);
        const pending = context.run('Open example.com', 'text');
        assert.strictEqual(context.activeBrowserConversationGeneration, 1);
        context.browserConversationGeneration = 2;
        resolveFetch({ ok, status: ok ? 202 : 503, json: async () => ({
          id: 'task-1', status: 'running', error: 'Worker unavailable',
        }) });
        await pending;
        assert.deepStrictEqual(messages, []);
        assert.strictEqual(context.chatHistory.length, 0);
        assert.strictEqual(renders.length, ok ? 1 : 0);
      }
    }
  });

  console.log(`\n  ${checks} checks passed\n`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
