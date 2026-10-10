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

let checks = 0;
async function check(label, fn) {
  await fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

(async () => {
  console.log('\nbrowser task follow-up lifecycle');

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

  console.log(`\n  ${checks} checks passed\n`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
