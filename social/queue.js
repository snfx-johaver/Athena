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

const { Queue, Worker, QueueEvents, UnrecoverableError } = require('bullmq');
const { getPool } = require('./db');
const { selectLinkedInAccount } = require('../lib/socialAccountSelection');
const { resolveRedisHost, resolveRedisPort } = require('../lib/redisDefaults');
const { validateLinkedInUrl, linkedInUrlFromUrn } = require('../lib/linkedInUrl');
const {
  decidePublishToken,
  describePublishFailure,
  ACTIONS: TOKEN_ACTIONS,
} = require('../lib/socialTokenPreflight');
const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');
const { effectKey, argsHash } = require('../lib/frostEffects');

const QUEUE_NAME = 'social-publish';

let queue = null;
let worker = null;
let queueEvents = null;
let wsEmitter = null; // Set externally for WebSocket notifications
let activityAllowed = () => true;
let activityGeneration = 0;
const activePosts = new Set();

function setActivityGuard(guard) {
  if (typeof guard !== 'function') throw new TypeError('Social activity guard required');
  activityAllowed = guard;
}

function assertActivity() {
  if (!activityAllowed()) throw Object.assign(
    new UnrecoverableError('Social module disabled; publishing was not started or replayed'), { permanent: true });
}

function assertRetryable(postId) {
  assertActivity();
  if (activePosts.has(postId)) throw new Error('Publishing is still settling; inspect provider receipts before retrying');
}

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

/**
 * Make the blog post a social post was cross-posted from visible, at the moment
 * the social post actually goes out.
 *
 * THE DEFECT THIS REPAIRS. POST /api/posts writes the blog row with
 * `published = !scheduledAt` and `published_at = scheduledAt ? null : new Date()`.
 * For a publish-now post that is `published = true` and the row is live
 * immediately, which is why this was never noticed. For a SCHEDULED post it is
 * `published = false, published_at = NULL` -- deliberately deferred, on the
 * evident intention that whatever publishes the social post also flips the blog
 * row. Nothing did. Verified in production on 2026-09-17: social_posts
 * 671ef6e0 reached status 'published' at 13:15:02+00 with a real
 * urn:li:share:7506339933402365953, while blog_posts d9bb5177 still read
 * published = f / published_at = NULL and was absent from GET /api/posts. The
 * LinkedIn post was live and pointed at a page nobody could reach.
 *
 * WHY HERE. This is the first moment the deferral is resolvable: the worker is
 * the only thing that knows the social post really went out, and
 * social_posts.metadata.blogPostId is already in hand here for the LinkedIn
 * write-back. A route cannot do it -- the routes only enqueue.
 *
 * PARTIAL SUCCESS: THE BLOG GOES LIVE ON THE FIRST SUCCESSFUL PLATFORM, not
 * after all of them. A multi-platform post publishes platform by platform and
 * throws on the first failure, so "LinkedIn published, Instagram failed" never
 * reaches the end-of-loop status update. Deferring to there would mean the
 * LinkedIn post -- already public, already permanent, already linking to the
 * blog -- points at an unreachable page for the whole retry cycle (five
 * attempts, exponential from 30s) and forever if Instagram never recovers. The
 * harm being fixed exists the instant ANY platform publishes, so the repair
 * happens there. The failure mode this chooses is a visible blog post for a
 * cross-post that only partly went out, which the author can unpublish in one
 * click; the failure mode it rejects is the measured one, which is invisible.
 *
 * FAILURE IS CONTAINED HERE, for the same reason recordLinkedInUrl contains
 * its own: the platform post is already live. Throwing would fail the job and
 * the retry would publish to LinkedIn a SECOND time -- a duplicate public post
 * traded for a database visibility flag. A blog row left invisible is
 * repairable by hand; a duplicate LinkedIn post is not.
 *
 * THE WHERE CLAUSE IS THE LOAD-BEARING GUARD. `AND published = false` means an
 * already-published post is never rewritten -- not un-published, not re-dated.
 * Retries re-run this whole path, so a repeat call is normal rather than an
 * edge case.
 *
 * `COALESCE(published_at, NOW())` is DEFENCE IN DEPTH BEHIND IT, not a second
 * guard. While the WHERE clause stands the statement never reaches a published
 * row, so the COALESCE can never fire and no behavioural test can isolate it --
 * the two are mutually redundant, and a test suite that claimed otherwise would
 * be lying. It is pinned as source text in tests/scheduled-blog-goes-live.js
 * for exactly that reason. It earns its place if the WHERE clause is ever
 * weakened: remove both and a retry re-dates a live post, which is the shape
 * the pair exists to make impossible.
 *
 * Returns true when it made a post visible, false when it did nothing.
 */
async function publishCrossPostedBlog(db, blogPostId) {
  if (!db || !blogPostId) return false;
  try {
    const result = await db.query(
      `UPDATE blog_posts
       SET published = true, published_at = COALESCE(published_at, NOW()), updated_at = NOW()
       WHERE id = $1 AND published = false`,
      [blogPostId]
    );
    return Boolean(result && result.rowCount);
  } catch (err) {
    console.error('[Social] Blog cross-post publish failed:', err.message);
    return false;
  }
}

/**
 * Read back, from Postgres, which platforms this post has ALREADY been
 * published to -- and the provider-issued id that proves it.
 *
 * THE DEFECT THIS REPAIRS. The worker publishes platform by platform. Any
 * platform that throws fails the whole job, BullMQ retries it (attempts: 5,
 * exponential from 30s, see defaultJobOptions), and the retry re-runs the loop
 * FROM THE START. Nothing anywhere skipped a platform that had already gone
 * out. A post targeting [linkedin, instagram] whose Instagram leg fails
 * therefore publishes to LinkedIn again on every attempt: measured at five
 * duplicate, public, permanent posts across one retry cycle. This has never
 * fired only because every post so far has targeted a single platform. It is
 * one checkbox away.
 *
 * WHY THE STATE MUST BE IN POSTGRES, AND NOWHERE ELSE. The obvious cheap
 * guards are all the same bug in different clothing:
 *
 *   - An in-memory Set in the worker dies with the process. A crash mid-job is
 *     precisely the scenario the guard exists for, so it would be absent at the
 *     only moment it mattered.
 *   - job.data / job.updateData lives in Redis. Redis here is a cache: the
 *     compose file mounts no volume for it and `removeOnComplete`/`removeOnFail`
 *     already prune, so a restart or a FLUSHALL silently empties the guard while
 *     leaving it looking present.
 *   - social_posts.status is per-POST, not per-PLATFORM. It cannot express
 *     "LinkedIn is out, Instagram is not", which is exactly the state that
 *     produces the duplicate.
 *
 * publish_logs is already written on the success path, already carries the
 * platform and the provider id, and lives in the same durable store as
 * everything else. It was write-only: there are two INSERTs in this file and,
 * before this function, the codebase's ONLY read of the table was
 * social/router.js rendering an admin view. The data needed to prevent the
 * duplicate was being recorded and thrown away.
 *
 * WHAT COUNTS AS EVIDENCE, AND WHY THE STRICTER TEST WAS WRONG. The first
 * version of this function required a non-empty provider_post_id, reasoning
 * that "we attempted LinkedIn" is a different fact from "LinkedIn issued us a
 * URN". The principle is sound and it is wrong HERE, because it assumes an
 * attempt row exists that could be mistaken for a success row. In this schema
 * none does. There are exactly two writers of publish_logs and no UPDATE or
 * DELETE anywhere in the repository:
 *
 *   - the success INSERT in publishToPlatform, which writes status 'published'
 *     with the real platform name and is reached ONLY after provider.publishPost
 *     has returned without throwing;
 *   - the failure INSERT in the worker's catch, which writes status 'failed'
 *     and always the literal platform 'unknown'.
 *
 * Every publishPost path in every provider either throws or performs a real
 * HTTP publish that came back ok. So a 'published' row naming a real platform
 * is ALREADY proof that a post went out. The provider id proves WHICH post --
 * which is why it is still selected and still written back as the blog link --
 * but it is not what makes the row evidence that a post happened.
 *
 * Requiring it made the evidence test stricter than the fact it was testing,
 * and the gap between the two was a live duplicate: LinkedIn returns the id in
 * the x-restli-id or location header, Headers.get() yields null when a header
 * is absent, and neither createTextPost nor createImagePost treats a missing
 * one as an error. LinkedIn accepts the post, we record provider_post_id NULL,
 * the strict read filters our own success row out, and the retry posts again.
 *
 * Hence: a 'published' row for a named platform suppresses a re-send, id or no
 * id. The 'unknown' sentinel needs no special handling -- it is only ever
 * written with status 'failed', and no real platform is named 'unknown', so it
 * can neither be selected here nor match a platform being iterated.
 *
 * THIS DELIBERATELY DOES NOT CATCH. Every other write-back in this file
 * swallows its errors, because there the post is already live and failing the
 * job would cause the duplicate. Here the reasoning inverts: if the guard
 * cannot be read, we do not know what has already been published, and
 * publishing blind is the one outcome that is not recoverable. A thrown error
 * fails the job before anything is sent, and the retry re-reads. Unavailable
 * must mean "do not publish", never "publish unguarded".
 *
 * Returns a Map of platform -> provider post id, the id being null when the
 * provider issued none. MEMBERSHIP is the guard; the value is only the payload
 * for the blog write-back. Callers must test with .has(), never truthiness of
 * .get() -- that truthiness test was the bug described above.
 */
async function publishedPlatforms(db, postId) {
  const seen = new Map();
  if (!db || !postId) return seen;

  const result = await db.query(
    `SELECT platform, provider_post_id FROM publish_logs
     WHERE post_id = $1 AND status = 'published'`,
    [postId]
  );

  for (const row of (result && result.rows) || []) {
    if (row && row.platform) {
      seen.set(row.platform, row.provider_post_id || null);
    }
  }
  return seen;
}

/**
 * Publish one post to one platform, and record the provider-issued id.
 *
 * Lifted out of the worker loop so the loop can wrap it in a single
 * per-platform try/catch without a forty-line try block, and so the success
 * INSERT sits in one place. Everything here is unchanged in substance from the
 * inline version it replaces: account lookup, token refresh, media load,
 * publish, log.
 *
 * THE INSERT IS THE EVIDENCE publishedPlatforms reads back, so it must stay
 * immediately after the publish and must carry result.postId. A publish that
 * succeeded but was not logged is indistinguishable, on the next attempt, from
 * a publish that never happened -- and will be sent again. That window (the
 * provider has accepted; the INSERT has not yet landed) is the one duplicate
 * this design cannot close, because closing it needs an idempotency key the
 * provider honours, which the LinkedIn share call used here does not give us.
 * It is narrow -- a single statement against the database the job is already
 * connected to -- and it is stated rather than hidden.
 *
 * Returns the provider's result: { platform, postId }.
 */
async function publishToPlatform(db, providers, post, platform, userId, postId, attemptNumber, assertCurrentActivity = assertActivity) {
  assertCurrentActivity();
  let settings = {};
  if (platform === 'linkedin') {
    try { settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('LinkedIn connection settings could not be read', { cause: error });
    }
  }
  // Get the connected account for this platform
  const shared = platform === 'linkedin' && settings.linkedin?.sharedConnection === true;
  const account = shared ? await selectLinkedInAccount(db, null, settings, 'a.*') : (await db.query(
    `SELECT * FROM social_accounts WHERE user_id = $1 AND provider = $2
     ORDER BY updated_at DESC, id DESC LIMIT 1`,
    [userId, platform]
  )).rows[0];
  if (!account) {
    throw new Error(`No connected ${platform} account`);
  }

  // --- TOKEN PREFLIGHT ---
  //
  // Decided from data already in hand, before any network call. See
  // lib/socialTokenPreflight.js for the three untruths this replaced; the one
  // worth repeating here is that the old condition let an UNPARSEABLE expiry
  // through untouched, because `new Date('x') < new Date()` is false like every
  // other NaN comparison. A corrupt date took the same branch as a healthy one.
  //
  // This sits AFTER the double-post guard, which lives in the caller. The order
  // is load-bearing in that direction: asking "is the token alive?" before
  // "has this already gone out?" would let a doomed-token refusal mask a leg
  // that already published, turning a known duplicate into an unknown one.
  const tokenCheck = decidePublishToken(account, Date.now(), platform);

  if (tokenCheck.action === TOKEN_ACTIONS.REFUSE) {
    // UnrecoverableError, not Error: an expired token does not un-expire over
    // five retries and eight minutes of exponential backoff, and each doomed
    // attempt pushes the honest verdict further from the moment the operator
    // could act on it. Renewal is a manual browser round trip by a human; the
    // queue cannot do it and must stop pretending it might.
    throw Object.assign(new UnrecoverableError(tokenCheck.message), {
      permanent: true,
      tokenState: tokenCheck.state,
      tokenReason: tokenCheck.reason,
      platform,
    });
  }

  if (tokenCheck.action === TOKEN_ACTIONS.REFRESH) {
    const refreshProvider = providers[platform];
    if (!refreshProvider) throw new Error(`Unknown provider: ${platform}`);

    try {
      // account.refresh_token ONLY. The old `|| account.access_token` fallback
      // sent an expired ACCESS token to the token endpoint dressed as a refresh
      // token, then reported "Token refresh failed" -- naming a mechanism this
      // application does not have. This path is now only reached when a real
      // refresh token exists, because decidePublishToken checks that first.
      assertCurrentActivity();
      const refreshed = await refreshProvider.refreshToken(account.refresh_token);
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

  assertCurrentActivity();
  // Publish
  const provider = providers[platform];
  if (!provider) throw new Error(`Unknown provider: ${platform}`);

  // Load media buffer if needed (for LinkedIn image posts)
  let mediaBuffer = null;
  if (post.media_urls && post.media_urls.length > 0 && platform === 'linkedin') {
    const mediaPath = post.media_urls[0];
    // If it's a local upload path, read the file
    if (mediaPath.startsWith('/uploads/')) {
      const fullPath = path.join(__dirname, '..', 'public', mediaPath);
      if (fs.existsSync(fullPath)) {
        mediaBuffer = fs.readFileSync(fullPath);
      }
    }
  }

  let result;
  const effectArgs = { postId, userId, platform, attemptNumber };
  const effectKeyValue = effectKey({
    taskId: postId,
    step: `social.${platform}.publish`,
    args: effectArgs,
  });
  await db.query(
    `INSERT INTO frost_effects
     (action_id, idempotency_key, task_id, tool, args_hash, state)
     VALUES ($5, $1, $2, $3, $4, 'intended')
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [effectKeyValue, postId, `social.${platform}`, argsHash(effectArgs), crypto.randomUUID()]
  );
  const existing = await db.query(
    'SELECT state FROM frost_effects WHERE idempotency_key = $1',
    [effectKeyValue]
  );
  if (existing.rows?.[0]?.state === 'unknown') {
    throw Object.assign(new Error('Social effect is unknown; reconcile before retry'), {
      code: 'frost-effect-unknown',
      permanent: true,
    });
  }
  await db.query(
    `UPDATE frost_effects SET state = 'attempting', attempt_count = attempt_count + 1,
     updated_at = clock_timestamp()
     WHERE idempotency_key = $1 AND state IN ('intended', 'failed')`,
    [effectKeyValue]
  );
  try {
    assertCurrentActivity();
    result = await provider.publishPost(account, post, mediaBuffer);
  } catch (err) {
    // A 401/403 from the provider is described but NOT marked permanent. The
    // preflight refusal above is permanent because we know it from our own
    // stored data before any call; a 401 against a stored expiry that said
    // "alive" means one of the two is wrong and we cannot tell which. Retrying
    // a dead token wastes five cheap attempts; refusing to retry a transient
    // provider fault loses the post.
    const described = describePublishFailure(err);
    if (described) err.message = `${described} ${err.message}`;
    await db.query(
      `UPDATE frost_effects SET state = 'unknown', last_error = $2, updated_at = clock_timestamp()
       WHERE idempotency_key = $1`,
      [effectKeyValue, err.message]
    );
    throw err;
  }

  await db.query(
    `UPDATE frost_effects SET state = 'succeeded', external_ref = $2,
     updated_at = clock_timestamp() WHERE idempotency_key = $1`,
    [effectKeyValue, result && result.postId ? String(result.postId) : null]
  );

  // Log success
  await db.query(
    `INSERT INTO publish_logs (post_id, platform, status, provider_post_id, attempt_number)
     VALUES ($1, $2, 'published', $3, $4)`,
    [postId, platform, result && result.postId, attemptNumber]
  );

  return result;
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
  assertActivity();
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
  assertRetryable(postId);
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
  const temporary = !activityAllowed();
  const q = temporary ? new Queue(QUEUE_NAME, { connection: getRedisConfig() }) : initQueue();
  try {
    const job = await q.getJob(`publish-${postId}`);
    if (job) await job.remove();
    const db = getPool();
    await db.query(
      `UPDATE social_posts SET status = 'draft', updated_at = NOW() WHERE id = $1`,
      [postId]
    );
  } finally { if (temporary) await q.close(); }
}

/**
 * Start the worker that processes publish jobs
 */
function startWorker(providers) {
  if (worker) return worker;
  const generation = activityGeneration;
  const assertWorkerActivity = () => {
    assertActivity();
    if (generation !== activityGeneration) throw Object.assign(
      new UnrecoverableError('Social worker superseded; no further platform was published'), { permanent: true });
  };
  const connection = getRedisConfig();

  async function processJob(job) {
    assertWorkerActivity();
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
    if (post.metadata?.moduleInterrupted === true) throw Object.assign(
      new UnrecoverableError('Interrupted Social effect is UNKNOWN; explicit review/retry required'), { permanent: true });

    // Publish to each platform
    const platforms = post.platforms || [];
    const results = [];
    const failures = [];

    // THE DOUBLE-POST GUARD, READ ONCE BEFORE ANYTHING IS SENT. See
    // publishedPlatforms for why this fact has to come out of Postgres and why
    // this read is allowed to throw. One query rather than one per platform:
    // the answer cannot change under us mid-loop, because this job is the only
    // thing publishing this post (BullMQ pins jobId to `publish-${postId}`).
    const alreadyPublished = await publishedPlatforms(db, postId);

    for (const platform of platforms) {
      assertWorkerActivity();
      let result = null;

      const provenPostId = alreadyPublished.get(platform);
      if (alreadyPublished.has(platform)) {
        // This platform already published on an earlier attempt. Sending again
        // is the defect. MEMBERSHIP, not truthiness: LinkedIn can accept a post
        // and return no id at all (both header candidates absent), and testing
        // `provenPostId` here would treat our own success row as no evidence
        // and re-post. Note that the account lookup, the token refresh and the
        // media read are all skipped with it: a revoked token or a deleted
        // upload must not be able to fail a leg that is already out.
        console.log(`[Social] ${platform} already published for post ${postId} (${provenPostId || 'no provider id'}) -- skipping`);
        result = { platform, postId: provenPostId, alreadyPublished: true };
      } else {
        try {
          result = await publishToPlatform(db, providers, post, platform, userId, postId, job.attemptsMade + 1, assertWorkerActivity);
        } catch (err) {
          // PER-PLATFORM CONTAINMENT. Without this the first failing platform
          // aborts the loop, so a post to [instagram, linkedin] with a revoked
          // Instagram token never reaches LinkedIn on ANY of the five attempts
          // -- a working platform held hostage by a broken one, silently and
          // order-dependently. The job still fails below, so the retry and the
          // 'failed' status are unchanged; what changes is that every platform
          // now gets its own chance, and the guard above stops the ones that
          // took it from being asked twice.
          console.error(`[Social] ${platform} publish failed for post ${postId}: ${err.message}`);
          failures.push({ platform, error: err });
        }
      }

      if (!result) continue;
      results.push(result);

      // ...and link the LinkedIn post back to the blog post it came from. The
      // id was recorded in metadata when the pair was created; see
      // recordLinkedInUrl for why this is the earliest possible moment.
      if (result && result.platform === 'linkedin') {
        await recordLinkedInUrl(db, post.metadata && post.metadata.blogPostId, result.postId);
      }

      // A scheduled cross-post's blog row was created deliberately unpublished,
      // waiting for this moment. Platform-agnostic and inside the loop on
      // purpose: see publishCrossPostedBlog for why the first success is the
      // right trigger rather than the end of the loop. Reached on the skip path
      // too, deliberately: if an earlier attempt published the platform but died
      // before the blog row was flipped, skipping the write-back here would
      // strand it invisible forever -- the 2026-09-17 defect reintroduced by
      // its own fix. Both write-backs are idempotent and guarded in SQL, so
      // running them against an already-published leg changes nothing.
      await publishCrossPostedBlog(db, post.metadata && post.metadata.blogPostId);
    }

    // The job still fails if any platform did, so BullMQ retries and the
    // 'failed' bookkeeping is untouched -- but the message now names every
    // platform that failed rather than only whichever one happened to be first.
    if (failures.length > 0) {
      const detail = failures.map((f) => `${f.platform}: ${f.error.message}`).join('; ');

      // PERMANENCE SURVIVES THE AGGREGATION, BUT ONLY UNANIMOUSLY.
      //
      // The per-platform containment above catches every leg's error and
      // rebuilds one aggregate here. That is correct for reporting and it
      // silently destroyed permanence: an UnrecoverableError thrown by the
      // token preflight arrived here, was summarised into a plain Error, and
      // BullMQ went back to retrying a refusal that can never change its mind.
      // The containment and the refusal are both right; the aggregation between
      // them is where the fact got dropped.
      //
      // Unanimous, not any: if even one leg failed for a reason that might
      // clear, the retry is still worth having. The permanently-failed legs
      // cost nothing on that retry -- the preflight refuses them before any
      // network call, and the double-post guard covers the ones that succeeded.
      const allPermanent = failures.every((f) => f.error && f.error.permanent === true);

      const err = allPermanent
        ? new UnrecoverableError(
            `Publish failed for ${failures.length} of ${platforms.length} platform(s) -- ${detail}`
          )
        : new Error(
            `Publish failed for ${failures.length} of ${platforms.length} platform(s) -- ${detail}`
          );

      if (allPermanent) {
        err.permanent = true;
        const first = failures[0].error;
        if (first.tokenState) err.tokenState = first.tokenState;
        if (first.tokenReason) err.tokenReason = first.tokenReason;
      }

      err.platformFailures = failures.map((f) => ({
        platform: f.platform,
        message: f.error.message,
        permanent: Boolean(f.error && f.error.permanent === true),
      }));
      throw err;
    }

    // Mark post as published
    assertWorkerActivity();
    await db.query(
      `UPDATE social_posts SET status = 'published', published_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [postId]
    );

    emitEvent(userId, 'post_published', { postId, results });
    return results;
  }
  worker = new Worker(QUEUE_NAME, async job => {
    assertWorkerActivity();
    const postId = job.data.postId;
    activePosts.add(postId);
    try { return await processJob(job); }
    finally { activePosts.delete(postId); }
  }, {
    connection,
    concurrency: 3,
  });

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const { postId, userId } = job.data;
    const db = getPool();
    const diagnostics = serializeError(err);

    // PERMANENCE IS CHECKED BEFORE THE ATTEMPT COUNT, AND THE ORDER MATTERS.
    // UnrecoverableError makes BullMQ stop at attemptsMade = 1, so the count
    // branch below would read 1 < 5 and emit 'retry_scheduled' for a retry that
    // BullMQ has already cancelled -- telling the operator to wait for
    // something that is never coming, which is the exact failure this change
    // exists to remove.
    const permanent = Boolean(err && err.permanent === true);

    // Log failure
    await db.query(
      `INSERT INTO publish_logs (post_id, platform, status, error_message, attempt_number)
       VALUES ($1, 'unknown', 'failed', $2, $3)`,
      [postId, err.message, job.attemptsMade]
    );

    await db.query(
      `UPDATE social_posts
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
             'lastError', ($2::jsonb->'lastError') ||
             CASE WHEN metadata->>'moduleInterrupted' = 'true'
               THEN '{"effectState":"UNKNOWN"}'::jsonb ELSE '{}'::jsonb END),
           updated_at = NOW()
       WHERE id = $1`,
      [postId, JSON.stringify({ lastError: diagnostics })]
    );

    if (permanent || job.attemptsMade >= (job.opts.attempts || 5)) {
      // Final failure
      await db.query(
        `UPDATE social_posts SET status = 'failed', updated_at = NOW() WHERE id = $1`,
        [postId]
      );
      emitEvent(userId, 'post_failed', {
        postId,
        error: err.message,
        final: true,
        permanent,
        tokenState: (err && err.tokenState) || null,
        tokenReason: (err && err.tokenReason) || null,
      });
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
  activityGeneration++;
  if (worker) {
    const current = worker;
    await current.pause(true);
    for (const postId of activePosts) {
      await getPool().query(
        `UPDATE social_posts SET status = 'failed',
           metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb, updated_at = NOW()
         WHERE id = $1 AND status = 'processing'`,
        [postId, JSON.stringify({ moduleInterrupted: true,
          lastError: { message: 'Module disabled during publishing; inspect provider receipts before retrying',
            effectState: 'UNKNOWN', at: new Date().toISOString() } })],
      );
    }
    await current.close(true);
    worker = null;
  }
  if (queueEvents) { await queueEvents.close(); queueEvents = null; }
  if (queue) { await queue.close(); queue = null; }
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
  publishCrossPostedBlog,
  publishedPlatforms,
  publishToPlatform,
  close,
  setActivityGuard,
  assertRetryable,
};
