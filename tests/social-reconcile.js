// Regression probe for the scheduled-post boot reconciler.
//
// What this guards: the reconciler re-enqueues social_posts rows that are still
// 'scheduled' but have lost their BullMQ job. The failure it repairs is silent
// omission — a post that simply never publishes. The failure it must never
// cause is far worse: publishing something twice, to a real LinkedIn account.
//
// So the assertions below are mostly negative. The reconciler must never remove
// a job, never re-add against an id that already exists in any state (including
// the two jobs currently sitting in bull:social-publish:failed), and never fire
// a stale post that was missed while the app was down.
//
// The fake queue models bullmq 5.x add semantics exactly: every add path
// (addStandardJob / addDelayedJob / addPrioritizedJob) starts with
// `if rcall("EXISTS", jobIdKey) == 1 then return handleDuplicatedJob(...)`,
// which returns the existing id without writing job data or pushing to any set.
//
// Run: node tests/social-reconcile.js

const { reconcileScheduledPosts } = require('../social/reconcile');

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`); }
}

const MIN = 60 * 1000;
const NOW = Date.UTC(2026, 7, 27, 12, 0, 0);

function makeQueue(jobs) {
  const store = new Map(Object.entries(jobs || {}));
  const q = {
    removeCalls: 0,
    addCalls: [],
    duplicateAdds: 0,
    async getJob(id) {
      const state = store.get(id);
      if (!state) return null;
      return {
        id,
        async getState() { return state; },
        // If the reconciler ever calls this, the test fails loudly.
        async remove() { q.removeCalls++; store.delete(id); },
      };
    },
    // Mirrors BullMQ: EXISTS on the job hash key short-circuits the add.
    async add(id, state) {
      if (store.has(id)) { q.duplicateAdds++; return { id, duplicated: true }; }
      store.set(id, state || 'delayed');
      q.addCalls.push(id);
      return { id };
    },
  };
  return q;
}

function makeDb(rows) {
  const store = new Map(rows.map((r) => [r.id, { ...r }]));
  return {
    store,
    updates: [],
    async query(sql, params) {
      if (/^\s*SELECT/i.test(sql)) {
        return { rows: [...store.values()].filter((r) => r.status === 'scheduled').map((r) => ({ ...r })) };
      }
      // flagForAttention: UPDATE ... WHERE id = $1 AND status = 'scheduled'
      const row = store.get(params[0]);
      this.updates.push({ id: params[0], metadata: JSON.parse(params[1]) });
      const matched = Boolean(row) && row.status === 'scheduled';
      if (matched) row.status = 'failed';
      return { rows: [], rowCount: matched ? 1 : 0 };
    },
  };
}

// A schedulePost stand-in with the real function's contract: deterministic job
// id, and it marks the row scheduled.
function makeEnqueue(queue, db) {
  const calls = [];
  const fn = async (postId, scheduledAt, userId) => {
    calls.push({ postId, scheduledAt, userId });
    await queue.add(`publish-${postId}`, 'delayed');
    const row = db.store.get(postId);
    if (row) row.status = 'scheduled';
  };
  fn.calls = calls;
  return fn;
}

(async () => {
  console.log('\nscheduled-post boot reconciler\n' + '\u2500'.repeat(52));

  // ---- 1. Mixed population, one pass ----
  const rows = [
    { id: 'live',        user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW + 60 * MIN).toISOString() },
    { id: 'lost-future', user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW + 30 * MIN).toISOString() },
    { id: 'lost-recent', user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW - 10 * MIN).toISOString() },
    { id: 'lost-stale',  user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW - 600 * MIN).toISOString() },
    { id: 'no-time',     user_id: 'u1', status: 'scheduled', scheduled_at: null },
    { id: 'failed-job',  user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW - 5 * MIN).toISOString() },
    { id: 'done-job',    user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW - 5 * MIN).toISOString() },
    { id: 'draft',       user_id: 'u1', status: 'draft',     scheduled_at: null },
    { id: 'published',   user_id: 'u1', status: 'published', scheduled_at: new Date(NOW - 5 * MIN).toISOString() },
  ];
  const db = makeDb(rows);
  const queue = makeQueue({
    'publish-live': 'delayed',
    'publish-failed-job': 'failed',
    'publish-done-job': 'completed',
  });
  const enqueue = makeEnqueue(queue, db);

  const s = await reconcileScheduledPosts({ db, queue, schedulePost: enqueue, graceMs: 60 * MIN, now: NOW });

  eq(s.found, 7, 'only rows in status=scheduled are considered');
  eq(s.alreadyQueued, 1, 'a row with a live delayed job is left alone');
  eq(s.reEnqueued, 2, 'a future row and a recently-missed row are re-enqueued');
  eq(s.flagged, 4, 'stale, timeless and terminal-job rows are flagged');
  eq(s.errors, 0, 'no errors on the happy path');

  eq(queue.removeCalls, 0, 'THE SAFETY INVARIANT: the reconciler never removes a job');
  eq(queue.duplicateAdds, 0, 'the reconciler never even attempts an add against an existing job id');
  eq(queue.addCalls.sort().join(','), 'publish-lost-future,publish-lost-recent',
    'exactly the two jobless in-window rows were enqueued');

  // The two failed jobs on production must not be resurrected.
  eq(enqueue.calls.some((c) => c.postId === 'failed-job'), false,
    'a row whose job already failed is NOT re-published');
  eq(enqueue.calls.some((c) => c.postId === 'done-job'), false,
    'a row whose job already completed is NOT re-published');
  eq(db.store.get('failed-job').status, 'failed', 'the failed-job row is flagged rather than fired');
  eq(db.store.get('done-job').status, 'failed', 'the completed-job row is flagged rather than fired');

  // Past-due policy.
  eq(enqueue.calls.some((c) => c.postId === 'lost-stale'), false,
    'a post missed by more than the grace window is NOT blasted out on boot');
  eq(db.store.get('lost-stale').status, 'failed',
    'the stale row becomes visible as failed instead of silently sitting scheduled');
  eq(enqueue.calls.some((c) => c.postId === 'lost-recent'), true,
    'a post missed inside the grace window IS caught up');
  eq(db.store.get('no-time').status, 'failed', 'a scheduled row with no scheduled_at is flagged');

  // Untouched rows.
  eq(db.store.get('draft').status, 'draft', 'draft rows are untouched');
  eq(db.store.get('published').status, 'published', 'published rows are untouched');
  eq(db.updates.every((u) => u.metadata.lastError && u.metadata.reconciler), true,
    'every flag records both a surfaced error and reconciler provenance');

  // ---- 2. Idempotency: a second and third pass must be no-ops ----
  const s2 = await reconcileScheduledPosts({ db, queue, schedulePost: enqueue, graceMs: 60 * MIN, now: NOW });
  eq(s2.found, 3, 'the still-live row plus the two re-enqueued rows remain scheduled');
  eq(s2.alreadyQueued, 3, 'all three now have jobs and are skipped');
  eq(s2.reEnqueued, 0, 'a second pass enqueues nothing');
  eq(s2.flagged, 0, 'a second pass flags nothing');
  const addsAfterTwo = queue.addCalls.length;
  const s3 = await reconcileScheduledPosts({ db, queue, schedulePost: enqueue, graceMs: 60 * MIN, now: NOW });
  eq(s3.reEnqueued, 0, 'a third pass also enqueues nothing');
  eq(queue.addCalls.length, addsAfterTwo, 'repeated boots converge — no post is ever queued twice');
  eq(queue.removeCalls, 0, 'still no job was ever removed');

  // ---- 3. BullMQ dedupe backstop: even a forced duplicate add is a no-op ----
  const before = queue.addCalls.length;
  await queue.add('publish-lost-future', 'delayed');
  eq(queue.addCalls.length, before, 'adding an existing job id does not create a second job');
  eq(queue.duplicateAdds, 1, 'the duplicate add was recognised as a duplicate');

  // ---- 4. A row that throws must not abort the sweep ----
  const db4 = makeDb([
    { id: 'boom', user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW + 10 * MIN).toISOString() },
    { id: 'fine', user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW + 10 * MIN).toISOString() },
  ]);
  const queue4 = makeQueue({});
  const enqueue4 = async (postId, at, uid) => {
    if (postId === 'boom') throw new Error('redis went away mid-sweep');
    await queue4.add(`publish-${postId}`, 'delayed');
  };
  const s4 = await reconcileScheduledPosts({ db: db4, queue: queue4, schedulePost: enqueue4, graceMs: 60 * MIN, now: NOW });
  eq(s4.errors, 1, 'a failing row is counted as an error');
  eq(s4.reEnqueued, 1, 'the remaining row is still reconciled after a failure');

  // ---- 5. An empty queue with no scheduled rows does nothing ----
  const s5 = await reconcileScheduledPosts({ db: makeDb([]), queue: makeQueue({}), schedulePost: async () => {}, graceMs: 60 * MIN, now: NOW });
  eq(s5.found, 0, 'nothing scheduled means nothing to do');
  eq(s5.reEnqueued, 0, 'and nothing is enqueued');

  // ---- 6. Grace window boundary ----
  function boundary(offsetMin) {
    const d = makeDb([{ id: 'p', user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW - offsetMin * MIN).toISOString() }]);
    const q = makeQueue({});
    return reconcileScheduledPosts({ db: d, queue: q, schedulePost: makeEnqueue(q, d), graceMs: 60 * MIN, now: NOW });
  }
  eq((await boundary(59)).reEnqueued, 1, 'just inside the grace window is caught up');
  eq((await boundary(60)).reEnqueued, 1, 'exactly at the grace window is caught up');
  eq((await boundary(61)).flagged, 1, 'just outside the grace window is flagged, not published');

  // ---- 7. Boot race: the worker publishes a row mid-sweep ----
  // The reconciler's UPDATE is guarded by status = 'scheduled', so a row that
  // has already moved on is not rewritten. It must be reported as a race, not
  // as a flag, or the summary claims a published post needs attention.
  const db7 = makeDb([
    { id: 'raced', user_id: 'u1', status: 'scheduled', scheduled_at: new Date(NOW - 120 * MIN).toISOString() },
  ]);
  // The worker wins the race: the row is still 'scheduled' when the sweep
  // SELECTs it, and 'published' by the time the guarded UPDATE runs.
  const innerQuery = db7.query.bind(db7);
  db7.query = async function (sql, params) {
    const res = await innerQuery(sql, params);
    if (sql.includes('SELECT')) db7.store.get('raced').status = 'published';
    return res;
  };
  const s7 = await reconcileScheduledPosts({
    db: db7, queue: makeQueue({}), schedulePost: async () => {}, graceMs: 60 * MIN, now: NOW,
  });
  eq(s7.found, 1, 'the row was still scheduled when the sweep read it');
  eq(s7.raced, 1, 'a row published mid-sweep is counted as a race');
  eq(s7.flagged, 0, 'and is not counted as flagged');
  eq(db7.store.get('raced').status, 'published', 'a published post is never rewritten to failed');
  eq(s7.reEnqueued, 0, 'and is never re-enqueued');

  console.log('\u2500'.repeat(52));
  console.log(`passed ${pass}   failed ${fail}`);
  process.exitCode = fail > 0 ? 1 : 0;
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
