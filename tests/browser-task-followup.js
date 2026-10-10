'use strict';

const assert = require('assert');
const {
  resumeBrowserTask,
  runBrowserTaskSteps,
} = require('../browser-worker/taskFlow');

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
      cancelled: false,
      controlVersion: 1,
      prompt: 'accept the terms, and then search for the postoffice in naarden',
      result: null,
      status: 'running',
      step: 0,
    };
    await runBrowserTaskSteps(job, {
      addEvent(_job, type, message) {
        events.push({ type, message });
      },
      deadline: 10_000,
      execute(_job, action) {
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
  });

  console.log(`\n  ${checks} checks passed\n`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
