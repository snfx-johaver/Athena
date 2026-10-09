'use strict';

const assert = require('assert');
const {
  createPoller,
  BROWSER_TASK_POLL_MS,
  BROWSER_TASK_BACKGROUND_POLL_MS,
} = require('../public/js/agent-task-recovery');

class FakeClock {
  constructor() {
    this.now = 0;
    this.nextId = 1;
    this.jobs = new Map();
  }

  schedule(fn, delay) {
    const id = this.nextId++;
    this.jobs.set(id, { at: this.now + delay, fn });
    return id;
  }

  cancel(id) {
    this.jobs.delete(id);
  }

  async advance(ms) {
    const target = this.now + ms;
    while (true) {
      const next = [...this.jobs.entries()]
        .filter(([, job]) => job.at <= target)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])[0];
      if (!next) break;
      this.jobs.delete(next[0]);
      this.now = next[1].at;
      next[1].fn();
      await flush();
    }
    this.now = target;
    await flush();
  }
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makePoller(clock, options) {
  return createPoller({
    ...options,
    schedule: clock.schedule.bind(clock),
    cancelSchedule: clock.cancel.bind(clock),
  });
}

async function measureMinute(visibility) {
  const clock = new FakeClock();
  let requests = 0;
  const poller = makePoller(clock, {
    visibility: () => visibility,
    poll() {
      requests += 1;
      return true;
    },
  });
  poller.start();
  await flush();
  await clock.advance(60_000);
  return requests;
}

async function main() {
  const visibleRequests = await measureMinute('visible');
  assert.strictEqual(BROWSER_TASK_POLL_MS, 1500);
  assert.strictEqual(visibleRequests, 41,
    'the active visible control must observe the immediate request and 40 refreshes');

  const backgroundRequests = await measureMinute('hidden');
  assert.strictEqual(BROWSER_TASK_BACKGROUND_POLL_MS, 15000);
  assert.strictEqual(backgroundRequests, 5,
    'a hidden tab must make one immediate request and only four refreshes per minute');
  assert.ok(backgroundRequests < visibleRequests / 8,
    'background cadence must reduce browser-task status load by more than 87.5%');

  const terminalClock = new FakeClock();
  let terminalRequests = 0;
  const terminalPoller = makePoller(terminalClock, {
    visibility: () => 'visible',
    poll() {
      terminalRequests += 1;
      return false;
    },
  });
  terminalPoller.start();
  await terminalClock.advance(60_000);
  assert.strictEqual(terminalRequests, 1,
    'the no-work control must stop after the terminal response instead of looking healthy through an idle clock');

  const overlapClock = new FakeClock();
  let overlapRequests = 0;
  let resolveRequest;
  const overlapPoller = makePoller(overlapClock, {
    visibility: () => 'visible',
    poll() {
      overlapRequests += 1;
      return new Promise((resolve) => { resolveRequest = resolve; });
    },
  });
  overlapPoller.start();
  await flush();
  await overlapClock.advance(60_000);
  assert.strictEqual(overlapRequests, 1,
    'a slow status request must not accumulate duplicate interval requests');
  resolveRequest(true);
  await flush();
  await overlapClock.advance(BROWSER_TASK_POLL_MS);
  assert.strictEqual(overlapRequests, 2,
    'polling must resume one cadence after a slow request completes');

  let currentVisibility = 'hidden';
  const resumeClock = new FakeClock();
  let resumeRequests = 0;
  const resumePoller = makePoller(resumeClock, {
    visibility: () => currentVisibility,
    poll() {
      resumeRequests += 1;
      return true;
    },
  });
  resumePoller.start();
  await flush();
  await resumeClock.advance(BROWSER_TASK_BACKGROUND_POLL_MS);
  assert.strictEqual(resumeRequests, 2);
  currentVisibility = 'visible';
  resumePoller.visibilityChanged();
  await flush();
  assert.strictEqual(resumeRequests, 3,
    'returning to the visible tab must refresh immediately for progress visibility');

  const retryClock = new FakeClock();
  let retryRequests = 0;
  const retryPoller = makePoller(retryClock, {
    visibility: () => 'visible',
    poll() {
      retryRequests += 1;
      if (retryRequests === 1) return Promise.reject(new Error('temporary status failure'));
      return true;
    },
  });
  retryPoller.start();
  await flush();
  await retryClock.advance(BROWSER_TASK_POLL_MS);
  assert.strictEqual(retryRequests, 2,
    'a failed status request must retry on the normal cadence');
  retryPoller.stop();
  await retryClock.advance(60_000);
  assert.strictEqual(retryRequests, 2,
    'stopping or closing a task must cancel future retries');

  console.log(
    `Browser task polling: visible=${visibleRequests}/min, hidden=${backgroundRequests}/min, `
    + 'terminal=1, single-flight, retry, cancellation and visibility resume passed'
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
