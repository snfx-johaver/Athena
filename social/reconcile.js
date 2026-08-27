'use strict';

/**
 * Boot reconciler for scheduled social posts.
 *
 * The scheduler's durable state is split: PostgreSQL `social_posts` holds the
 * content, platforms and schedule, while Redis/BullMQ holds only a pointer
 * ({ postId, userId }) that fires at the right time. Nothing reconciled the
 * two. If a delayed job was ever lost — Redis wiped, volume replaced, a failed
 * migration — the Postgres row stayed `status='scheduled'` forever and nothing
 * fired it. The post simply never published, with no error anywhere. For a
 * scheduler that is the worst possible failure: silent omission.
 *
 * `social/db.js` already creates the index this needs
 * (idx_social_posts_scheduled ON social_posts(scheduled_at) WHERE status =
 * 'scheduled') — it was added for a reconciler that was never written.
 *
 * --- SAFETY: The overriding requirement is that this can never cause a
 * duplicate publish. Two independent properties guarantee that:
 *
 *   1. This module NEVER removes, retries or mutates an existing job. It only
 *      calls queue.add(), and only for a postId that currently has no job at
 *      all. Any existing job — delayed, active, completed or failed — causes
 *      the row to be left alone. There is no cancel-then-reschedule path here,
 *      which is the only way a live or already-run job could be re-fired.
 *
 *   2. BullMQ's own dedupe backs that up. Job IDs are deterministic
 *      (`publish-<postId>`), and in bullmq 5.x every add path
 *      (addStandardJob / addDelayedJob / addPrioritizedJob) begins with
 *      `if rcall("EXISTS", jobIdKey) == 1 then return handleDuplicatedJob(...)`.
 *      handleDuplicatedJob emits a 'duplicated' event and returns the existing
 *      id WITHOUT writing job data or pushing to any set. The test is on the
 *      job hash key, not on set membership, and completed/failed jobs are
 *      retained (removeOnComplete: 500, removeOnFail: 200), so re-adding the id
 *      of a finished job is a no-op rather than a resurrection.
 *
 * Consequence for the two jobs currently sitting in bull:social-publish:failed:
 * their rows are `status='failed'` (the worker sets that on final failure), so
 * the query below never selects them. Even if a row were somehow still
 * 'scheduled', getJob() would return the retained failed job and we would flag
 * it rather than add. They cannot be resurrected or duplicated by this code. ---
 */

const { getPool } = require('./db');
const { initQueue, schedulePost } = require('./queue');
const logger = require('../lib/logger');

// How late a post may be and still be published on catch-up. Anything older is
// treated as a missed publish and surfaced for a human rather than fired.
const DEFAULT_GRACE_MINUTES = 60;

// BullMQ job states that mean the job has finished. Anything else that exists
// is still live and must be left strictly alone.
const TERMINAL_STATES = new Set(['completed', 'failed']);

function getGraceMs() {
  const raw = parseInt(process.env.SOCIAL_RECONCILE_GRACE_MINUTES || '', 10);
  const minutes = Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_GRACE_MINUTES;
  return minutes * 60 * 1000;
}

/**
 * Mark a row as needing attention instead of publishing it.
 *
 * --- The row becomes 'failed' rather than staying 'scheduled'. That is
 * deliberate: 'failed' is a state the UI already renders and the existing
 * /api/posts/:id/retry endpoint already accepts, so a missed post turns into
 * something visible that a human can re-fire with one click. Leaving it
 * 'scheduled' would preserve exactly the silent-omission failure this module
 * exists to remove, and would make the reconciler re-report it on every boot
 * forever. It also makes the pass idempotent: the row no longer matches the
 * status='scheduled' query, so the reconciler converges. ---
 *
 * The status guard also absorbs a boot race: the worker starts just before this
 * sweep, so a job can fire between the SELECT and the UPDATE. If it does, the
 * row is no longer 'scheduled' and this writes nothing — a post that actually
 * published is never mislabelled 'failed'.
 *
 * @returns {Promise<boolean>} whether a row was actually updated.
 */
async function flagForAttention(db, post, reason) {
  const res = await db.query(
    `UPDATE social_posts
        SET status = 'failed',
            metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'scheduled'`,
    [
      post.id,
      JSON.stringify({
        lastError: {
          message: reason,
          name: 'MissedSchedule',
          stack: '',
          cause: '',
          at: new Date().toISOString(),
        },
        reconciler: {
          flaggedAt: new Date().toISOString(),
          reason,
          scheduledAt: post.scheduled_at ? new Date(post.scheduled_at).toISOString() : null,
        },
      }),
    ]
  );
  // pg always reports rowCount on an UPDATE; if a stand-in does not, assume the
  // write landed rather than reporting a race that did not happen.
  return !res || res.rowCount == null ? true : res.rowCount > 0;
}

/**
 * Reconcile `social_posts` rows in 'scheduled' against live BullMQ jobs.
 *
 * Idempotent by construction: a row with a live job is skipped without any
 * write, a re-enqueued row gains a job that the next pass will see and skip,
 * and a flagged row leaves 'scheduled' so it is never selected again.
 *
 * @returns {Promise<{found:number, alreadyQueued:number, reEnqueued:number, flagged:number, raced:number, errors:number}>}
 */
async function reconcileScheduledPosts(options = {}) {
  const db = options.db || getPool();
  const queue = options.queue || initQueue();
  const enqueue = options.schedulePost || schedulePost;
  const graceMs = options.graceMs != null ? options.graceMs : getGraceMs();
  const now = options.now || Date.now();

  const summary = { found: 0, alreadyQueued: 0, reEnqueued: 0, flagged: 0, raced: 0, errors: 0 };

  // Uses idx_social_posts_scheduled.
  const { rows } = await db.query(
    `SELECT id, user_id, scheduled_at
       FROM social_posts
      WHERE status = 'scheduled'
      ORDER BY scheduled_at ASC NULLS FIRST`
  );
  summary.found = rows.length;
  if (rows.length === 0) return summary;

  for (const post of rows) {
    try {
      // Counts what actually happened: an UPDATE that matches nothing means the
      // row left 'scheduled' mid-sweep (the worker published it), which is a
      // race, not a flag.
      const flag = async (reason) => {
        if (await flagForAttention(db, post, reason)) summary.flagged++;
        else summary.raced++;
      };

      const jobId = `publish-${post.id}`;
      const job = await queue.getJob(jobId);

      if (job) {
        // --- SAFETY: A job exists. Never touch it. Re-adding would be a no-op
        // and removing it could destroy work that is in flight or re-fire work
        // that already ran. A terminal job against a still-'scheduled' row is
        // an inconsistency worth surfacing, but it is emphatically not
        // something to re-publish. ---
        let state = 'unknown';
        try {
          state = await job.getState();
        } catch { /* treat an unreadable state as live and leave it alone */ }

        if (TERMINAL_STATES.has(state)) {
          await flag(
            `Post is still marked scheduled but its publish job already finished in state '${state}'. ` +
            'Not re-published automatically; retry it manually if it did not go out.'
          );
        } else {
          summary.alreadyQueued++;
        }
        continue;
      }

      // No job at all — this is the lost-job case the reconciler exists for.
      if (!post.scheduled_at) {
        await flag(
          'Post is marked scheduled but has no scheduled_at time and no queued job, so there is nothing to fire.'
        );
        continue;
      }

      const scheduledMs = new Date(post.scheduled_at).getTime();
      if (!Number.isFinite(scheduledMs)) {
        await flag(
          'Post is marked scheduled but scheduled_at could not be parsed, and it has no queued job.'
        );
        continue;
      }

      const lateBy = now - scheduledMs;
      if (lateBy > graceMs) {
        // --- SAFETY: Past-due beyond the grace window. Do NOT publish. Firing
        // these on boot would blast a batch of stale posts out at once, which
        // for real LinkedIn traffic is worse than not publishing at all. The
        // row is surfaced for a human decision instead. ---
        await flag(
          `Scheduled publish was missed by ${Math.round(lateBy / 60000)} minutes while the app was not running ` +
          `(grace window is ${Math.round(graceMs / 60000)} minutes). Not published automatically — ` +
          'review the content and retry it if it is still wanted.'
        );
        continue;
      }

      // Either still in the future, or late but within the grace window. Both
      // are safe to hand back to the queue: schedulePost clamps a past time to
      // a zero delay, and the deterministic job id means a concurrent add
      // cannot double-schedule it.
      await enqueue(post.id, post.scheduled_at, post.user_id);
      summary.reEnqueued++;
    } catch (err) {
      summary.errors++;
      console.warn(`[Social Reconciler] Post ${post.id} could not be reconciled:`, err.message);
      logger.scheduler('error', 'Reconcile failed for scheduled post', {
        postId: post.id,
        error: err.message,
      });
    }
  }

  return summary;
}

/**
 * Run the reconciler as a startup step.
 *
 * --- Never allowed to break boot. A scheduler consistency check is worth
 * having, but the site must come up whether or not it succeeds, so every
 * failure is caught here and reported rather than propagated. ---
 */
async function runStartupReconcile(options = {}) {
  try {
    const summary = await reconcileScheduledPosts(options);
    const line =
      `[Social Reconciler] scheduled rows found: ${summary.found}, ` +
      `already queued: ${summary.alreadyQueued}, re-enqueued: ${summary.reEnqueued}, ` +
      `flagged for attention: ${summary.flagged}, published mid-sweep: ${summary.raced}, ` +
      `errors: ${summary.errors}`;
    console.log(line);
    logger.scheduler(
      summary.flagged > 0 || summary.errors > 0 ? 'warn' : 'info',
      'Scheduled post reconcile complete',
      summary
    );
    return summary;
  } catch (err) {
    console.warn('[Social Reconciler] Skipped —', err.message);
    logger.scheduler('error', 'Scheduled post reconcile failed', { error: err.message });
    return null;
  }
}

module.exports = {
  DEFAULT_GRACE_MINUTES,
  TERMINAL_STATES,
  reconcileScheduledPosts,
  runStartupReconcile,
};
