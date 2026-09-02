'use strict';

/**
 * BullMQ-based scheduling queue for social media posts.
 * 
 * Handles:
 * - Delayed job scheduling
 * - Exponential backoff retries
 * - Idempotency via unique job IDs
 * - Job state tracking
 * - WebSocket event emission
 */

const { Queue, Worker, QueueEvents } = require('bullmq');
const { getPool } = require('./db');
const { resolveRedisHost, resolveRedisPort } = require('../lib/redisDefaults');
const { validateLinkedInUrl, linkedInUrlFromUrn } = require('../lib/linkedInUrl');
const fs = require('fs');
const path = require('path');

const QUEUE_NAME = 'social-publish';

let queue = null;
let worker = null;
let queueEvents = null;
let wsEmitter = null; // Set externally for WebSocket notifications

const SETTINGS_FILE = path.join(__dirname, '..', 'data', 'social-settings.json');

function loadRedisSettings() {
  try {
    const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return settings.redis || {};
  } catch {
    return {};
  }
}

function serializeError(err) {
  return {
    message: err.message || 'Unknown error',
    name: err.name || 'Error',
    stack: err.stack || '',
    cause: err.cause ? String(err.cause.message || err.cause) : '',
    at: new Date().toISOString(),
  };
}

/**
 * Write a freshly published LinkedIn post's URL back onto the blog post it was
 * cross-posted from.
 *
 * WHY THIS CANNOT HAPPEN AT SAVE TIME. Publishing is asynchronous: the route
 * that "publishes" a post only enqueues a job, so at the moment the blog row is
 * written the LinkedIn post does not exist and its URL is necessarily empty.
 * This is the first moment the URL is knowable, which is why the write-back
 * lives in the worker and not in either save handler.
 *
 * THE GUARD IS LOAD-BEARING. `AND (linkedin_url IS NULL OR linkedin_url = '')`
 * means a URL the author pasted by hand -- or one written by an earlier attempt
 * of this same job -- is never overwritten. Retries are normal here (the worker
 * retries with backoff), so an unguarded UPDATE would not be an edge case.
 *
 * FAILURE IS CONTAINED HERE, ON PURPOSE. The post really did publish; a failed
 * cosmetic back-link must not fail the job and trigger a retry that posts to
 * LinkedIn a second time. Keeping the try/catch inside this function rather
 * than at the call site makes that guarantee something a test can exercise
 * directly instead of a property of how one caller happens to be written.
 *
 * Returns the URL it wrote, or '' when it wrote nothing.
 */
async function recordLinkedInUrl(db, blogPostId, providerPostId) {
  if (!db || !blogPostId) return '';
  // A bare URN is not a URL, and server.js's validator silently discards
  // anything that is not an https linkedin.com URL -- so storing the URN raw
  // would survive exactly until the next admin save of that post and then
  // vanish. Convert first, then apply the same rule every other writer applies.
  const url = validateLinkedInUrl(linkedInUrlFromUrn(providerPostId));
  if (!url) return '';
  try {
    await db.query(
      `UPDATE blog_posts SET linkedin_url = $1, updated_at = NOW()
       WHERE id = $2 AND (linkedin_url IS NULL OR linkedin_url = '')`,
      [url, blogPostId]
    );
    return url;
  } catch (err) {
    console.error('[Social] LinkedIn URL write-back failed:', err.message);
    return '';
  }
}

function getRedisConfig() {
  const saved = loadRedisSettings();
  return {
    host: resolveRedisHost(process.env.REDIS_HOST, saved.host),
    port: resolveRedisPort(process.env.REDIS_PORT, saved.port),
    maxRetriesPerRequest: null,
  };
}

/**
 * Initialize the publish queue
 */
function initQueue() {
  if (queue) return queue;

  const connection = getRedisConfig();

  queue = new Queue(QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 30000, // 30s base, doubles each retry
      },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 200 },
    },
  });

  return queue;
}

/**
 * Schedule a post for publishing
 */
async function schedulePost(postId, scheduledAt, userId) {
  const q = initQueue();
  const delay = Math.max(0, new Date(scheduledAt).getTime() - Date.now());

  const job = await q.add(
    'publish',
    { postId, userId },
    {
      delay,
      jobId: `publish-${postId}`, // Idempotency: same post won't be queued twice
    }
  );

  // Update post status in DB
  const db = getPool();
  await db.query(
    `UPDATE social_posts SET status = 'scheduled', metadata = COALESCE(metadata, '{}'::jsonb) - 'lastError', updated_at = NOW() WHERE id = $1`,
    [postId]
  );

  emitEvent(userId, 'post_scheduled', { postId, jobId: job.id, scheduledAt });
  return job;
}

/**
 * Cancel a scheduled post
 */
async function cancelPost(postId) {
  const q = initQueue();
  const job = await q.getJob(`publish-${postId}`);
  if (job) {
    await job.remove();
  }

  const db = getPool();
  await db.query(
    `UPDATE social_posts SET status = 'draft', updated_at = NOW() WHERE id = $1`,
    [postId]
  );
}

/**
 * Start the worker that processes publish jobs
 */
function startWorker(providers) {
  const connection = getRedisConfig();

  worker = new Worker(QUEUE_NAME, async (job) => {
    const { postId, userId } = job.data;
    const db = getPool();

    // Update status to processing
    await db.query(
      `UPDATE social_posts SET status = 'processing', updated_at = NOW() WHERE id = $1`,
      [postId]
    );
    emitEvent(userId, 'post_publishing', { postId, attempt: job.attemptsMade + 1 });

    // Fetch post details
    const postResult = await db.query(
      `SELECT * FROM social_posts WHERE id = $1`,
      [postId]
    );
    if (postResult.rows.length === 0) throw new Error('Post not found');
    const post = postResult.rows[0];

    // Publish to each platform
    const platforms = post.platforms || [];
    const results = [];

    for (const platform of platforms) {
      // Get the connected account for this platform
      const accountResult = await db.query(
        `SELECT * FROM social_accounts WHERE user_id = $1 AND provider = $2 LIMIT 1`,
        [userId, platform]
      );

      if (accountResult.rows.length === 0) {
        throw new Error(`No connected ${platform} account`);
      }

      const account = accountResult.rows[0];

      // Check token expiry and refresh if needed
      if (account.token_expires_at && new Date(account.token_expires_at) < new Date()) {
        const provider = providers[platform];
        if (!provider) throw new Error(`Unknown provider: ${platform}`);

        try {
          const refreshed = await provider.refreshToken(account.refresh_token || account.access_token);
          await db.query(
            `UPDATE social_accounts SET access_token = $1, refresh_token = COALESCE($2, refresh_token), 
             token_expires_at = NOW() + interval '1 second' * $3, updated_at = NOW() WHERE id = $4`,
            [refreshed.accessToken, refreshed.refreshToken, refreshed.expiresIn, account.id]
          );
          account.access_token = refreshed.accessToken;
        } catch (refreshErr) {
          throw new Error(`Token refresh failed for ${platform}: ${refreshErr.message}`);
        }
      }

      // Publish
      const provider = providers[platform];
      if (!provider) throw new Error(`Unknown provider: ${platform}`);

      // Load media buffer if needed (for LinkedIn image posts)
      let mediaBuffer = null;
      if (post.media_urls && post.media_urls.length > 0 && platform === 'linkedin') {
        const fs = require('fs');
        const path = require('path');
        const mediaPath = post.media_urls[0];
        // If it's a local upload path, read the file
        if (mediaPath.startsWith('/uploads/')) {
          const fullPath = path.join(__dirname, '..', 'public', mediaPath);
          if (fs.existsSync(fullPath)) {
            mediaBuffer = fs.readFileSync(fullPath);
          }
        }
      }

      const result = await provider.publishPost(account, post, mediaBuffer);
      results.push(result);

      // Log success
      await db.query(
        `INSERT INTO publish_logs (post_id, platform, status, provider_post_id, attempt_number)
         VALUES ($1, $2, 'published', $3, $4)`,
        [postId, platform, result.postId, job.attemptsMade + 1]
      );

      // ...and link the LinkedIn post back to the blog post it came from. The
      // id was recorded in metadata when the pair was created; see
      // recordLinkedInUrl for why this is the earliest possible moment.
      if (result && result.platform === 'linkedin') {
        await recordLinkedInUrl(db, post.metadata && post.metadata.blogPostId, result.postId);
      }
    }

    // Mark post as published
    await db.query(
      `UPDATE social_posts SET status = 'published', published_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [postId]
    );

    emitEvent(userId, 'post_published', { postId, results });
    return results;
  }, {
    connection,
    concurrency: 3,
  });

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const { postId, userId } = job.data;
    const db = getPool();
    const diagnostics = serializeError(err);

    // Log failure
    await db.query(
      `INSERT INTO publish_logs (post_id, platform, status, error_message, attempt_number)
       VALUES ($1, 'unknown', 'failed', $2, $3)`,
      [postId, err.message, job.attemptsMade]
    );

    await db.query(
      `UPDATE social_posts
       SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [postId, JSON.stringify({ lastError: diagnostics })]
    );

    if (job.attemptsMade >= (job.opts.attempts || 5)) {
      // Final failure
      await db.query(
        `UPDATE social_posts SET status = 'failed', updated_at = NOW() WHERE id = $1`,
        [postId]
      );
      emitEvent(userId, 'post_failed', { postId, error: err.message, final: true });
    } else {
      emitEvent(userId, 'retry_scheduled', {
        postId,
        attempt: job.attemptsMade,
        nextAttempt: job.attemptsMade + 1,
        error: err.message,
      });
    }
  });

  worker.on('error', (err) => {
    console.error('[Social Worker] Error:', err.message);
  });

  console.log('[Social] Publish worker started');
  return worker;
}

/**
 * Set the WebSocket emitter function
 */
function setWsEmitter(emitterFn) {
  wsEmitter = emitterFn;
}

/**
 * Emit an event to the user via WebSocket
 */
function emitEvent(userId, event, data) {
  if (wsEmitter) {
    wsEmitter(userId, event, data);
  }
}

/**
 * Get queue statistics
 */
async function getQueueStats() {
  const q = initQueue();
  const [waiting, active, delayed, completed, failed] = await Promise.all([
    q.getWaitingCount(),
    q.getActiveCount(),
    q.getDelayedCount(),
    q.getCompletedCount(),
    q.getFailedCount(),
  ]);
  return { waiting, active, delayed, completed, failed };
}

/**
 * Close queue and worker gracefully
 */
async function close() {
  if (worker) await worker.close();
  if (queueEvents) await queueEvents.close();
  if (queue) await queue.close();
}

module.exports = {
  initQueue,
  schedulePost,
  cancelPost,
  startWorker,
  setWsEmitter,
  getQueueStats,
  getRedisConfig,
  recordLinkedInUrl,
  close,
};
