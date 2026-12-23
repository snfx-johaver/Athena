// Regression probe: a SCHEDULED cross-post's blog entry must become visible
// when the social post actually publishes.
//
// THE DEFECT, MEASURED IN PRODUCTION ON 2026-09-17. A user scheduled a LinkedIn
// post with a blog cross-post attached. POST /api/posts (social/router.js)
// writes the blog row with `published = !scheduledAt` and
// `published_at = scheduledAt ? null : new Date()`. On the publish-now path
// scheduledAt is null, so published = true and the row is live at once -- which
// is exactly why this was never seen. On the SCHEDULED path the row is written
// published = false / published_at = NULL, deferred, on the evident intention
// that whatever publishes the social post flips it.
//
// NOTHING DID. social/queue.js's only write to blog_posts was recordLinkedInUrl,
// which sets linkedin_url and nothing else; social/reconcile.js does not touch
// blog_posts at all. So:
//
//   social_posts 671ef6e0 -> status 'published' at 13:15:02+00, with a real
//   LinkedIn-issued urn:li:share:7506339933402365953
//   blog_posts   d9bb5177 -> linkedin_url correctly written back, but
//   published = f and published_at = NULL
//   GET https://www.snfx.nl/api/posts -> 10 posts, d9bb5177 not among them
//
// A live, permanent, public LinkedIn post pointing at a page nobody could
// reach. Silent in every log. The one affected row was repaired by hand; this
// suite exists so the code stops producing more of them.
//
// WHY THE FAKE DB READS THE STATEMENT. The sibling suite
// blog-scheduler-alignment.js deliberately uses a fake that does NOT read SQL,
// on the correct grounds that a fake enforcing a WHERE clause only tests
// itself. That reasoning holds for a guard whose only job is to be present, and
// the guard is pinned as source text in section D below for exactly that
// reason. But "run the publish twice and prove published_at did not move" is a
// behavioural claim about a sequence, and it cannot be made against a store
// that ignores the statement. The trap is a store that ASSUMES the guard: it
// would stay green when the guard was deleted, making every idempotency
// assertion here decorative. So the store below does what Postgres does -- it
// reads `AND published = false` and `COALESCE(published_at, NOW())` off the
// statement it was handed and behaves accordingly, and nothing else. Delete
// either clause from the real SQL and the behavioural assertions go red on
// their own, independently of section D.
//
// Run: node tests/scheduled-blog-goes-live.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// ---------------------------------------------------------------------------
// Worker injection.
//
// The publish body is a closure handed to `new Worker(...)` inside
// startWorker(), so it cannot be required directly -- and a test that only
// called the exported helper would stay green if the worker stopped calling it,
// which is the precise shape of the original defect (the helper for the
// LinkedIn URL existed and worked; nothing published the blog). So bullmq and
// social/db are replaced in the require cache BEFORE social/queue.js is loaded,
// the Worker stand-in captures the real processor, and section A2 runs it.
//
// This is injection, not reimplementation: the function under test is the one
// that ships. Nothing here models publishing logic.
// ---------------------------------------------------------------------------
let capturedProcessor = null;
let currentDb = null;

function inject(id, exports) {
  require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] };
}

class FakeWorker {
  constructor(name, processor) { capturedProcessor = processor; }
  on() { return this; }
  async pause() {}
  async close() {}
}
inject(require.resolve('bullmq'), {
  Queue: class { async add() { return { id: 'j' }; } async close() {} },
  Worker: FakeWorker,
  QueueEvents: class { async close() {} },
});
inject(require.resolve('../social/db'), { getPool: () => currentDb });

const { publishCrossPostedBlog, startWorker, close } = require('../social/queue');

const BLOG_ID = 'd9bb5177-0000-4000-8000-000000000000';

// A clock the test controls, so "the timestamp did not move" is a statement
// about the SQL rather than about how fast the machine is.
let clock = Date.UTC(2026, 8, 17, 13, 15, 2);
function nowIso() { return new Date(clock).toISOString(); }
function tick(ms) { clock += ms; }

// A blog_posts stand-in. It applies the two clauses named in the header by
// READING THEM OFF THE STATEMENT, the way Postgres does -- not by assuming they
// are there. A store that assumed them would stay green when they were deleted,
// which would make every idempotency assertion below decorative.
function makeDb(rows, behaviour) {
  const store = new Map((rows || []).map((r) => [r.id, { ...r }]));
  return {
    store,
    calls: [],
    async query(sql, params) {
      this.calls.push({ sql, params });
      if (behaviour === 'throw') throw new Error('invalid input syntax for type uuid');
      return applyBlogUpdate(store, sql, params);
    },
  };
}

// The one place the statement is interpreted, shared by both stores.
function applyBlogUpdate(store, sql, params) {
  const flatSql = String(sql).replace(/\s+/g, ' ');
  const guarded = /AND published = false/.test(flatSql);
  const coalesced = /published_at = COALESCE\(published_at, NOW\(\)\)/.test(flatSql);
  const row = store.get(params[0]);
  if (!row) return { rowCount: 0, rows: [] };
  if (guarded && row.published !== false) return { rowCount: 0, rows: [] };
  row.published = true;
  row.published_at = coalesced && row.published_at != null ? row.published_at : nowIso();
  row.updated_at = nowIso();
  return { rowCount: 1, rows: [] };
}

// The blog row exactly as POST /api/posts leaves it, for a given scheduledAt.
// Mirrors the INSERT's `published = !scheduledAt` / `published_at =
// scheduledAt ? null : new Date()` so the fixture cannot drift into describing
// a row the route never writes.
function blogRowAsRouterWritesIt(scheduledAt) {
  return {
    id: BLOG_ID,
    published: !scheduledAt,
    published_at: scheduledAt ? null : nowIso(),
    metadata: { position: 1, image: '/uploads/cover.png' },
    linkedin_url: '',
  };
}

// Does GET /social/api/blog's consumer see it? The public list filters on
// `published`; an unpublished row is simply absent, which is the shape of the
// production symptom.
function isVisible(db) {
  const row = db.store.get(BLOG_ID);
  return Boolean(row && row.published === true);
}

async function main() {
  console.log('\nscheduled blog cross-post goes live\n' + '\u2500'.repeat(52));

  // Anti-vacuous. Every behavioural assertion below calls this through the
  // module export; a refactor that dropped the export would otherwise leave
  // them all calling undefined and reporting nothing.
  ok(typeof publishCrossPostedBlog === 'function',
    'social/queue.js exports publishCrossPostedBlog',
    'the assertions below would be calling undefined');

  // A missing export is THE state of the code before this defect was fixed, so
  // it is reported as a red suite with a summary rather than as a stack trace
  // from the first call. A crash and a failure are not the same evidence.
  if (typeof publishCrossPostedBlog !== 'function') {
    console.log('\u2500'.repeat(52));
    console.log('  the scheduled cross-post publish step does not exist.');
    console.log('  A scheduled blog cross-post is created unpublished and nothing');
    console.log('  ever makes it visible -- the 2026-09-17 production defect.');
    console.log(`passed ${pass}   failed ${fail}`);
    process.exitCode = 1;
    return;
  }

  // -------------------------------------------------------------------------
  // A. THE HOLE. This is the check that must be red before the fix.
  // -------------------------------------------------------------------------
  console.log('\n  A. the scheduled path');

  {
    const scheduledAt = '2026-09-17T13:15:00.000Z';
    const db = makeDb([blogRowAsRouterWritesIt(scheduledAt)]);

    eq(isVisible(db), false,
      'precondition: a scheduled cross-post starts invisible, as the route writes it');
    eq(db.store.get(BLOG_ID).published_at, null,
      'precondition: and undated');

    const wrote = await publishCrossPostedBlog(db, BLOG_ID);

    eq(wrote, true, 'the worker reports that it made the post visible');
    eq(isVisible(db), true,
      'A SCHEDULED CROSS-POST IS VISIBLE ON THE SITE AFTER THE WORKER RUNS',
      'this is the production defect: a live LinkedIn post linking to a page nobody can reach');
    eq(db.store.get(BLOG_ID).published_at, nowIso(),
      'and it is dated when it actually went out, not when it was composed');
  }

  // -------------------------------------------------------------------------
  // A2. THE SAME HOLE, END TO END, THROUGH THE REAL WORKER PROCESSOR.
  //
  // Section A proves the helper works. This proves the worker calls it, which
  // is the half the original LinkedIn-URL defect got wrong: the helper is
  // worthless if nothing invokes it, and a helper-only test cannot tell.
  // -------------------------------------------------------------------------
  console.log('\n  A2. end to end, through the real worker');

  ok(typeof startWorker === 'function', 'social/queue.js exports startWorker',
    'the worker could not be captured and A2 would be vacuous');

  // A Postgres stand-in for the whole job: it routes by statement so the
  // processor's social_posts / social_accounts / publish_logs traffic works,
  // and applies the blog_posts guard exactly as section A's store does.
  function makeJobDb(blogRow, socialPost) {
    const store = new Map();
    const effects = new Map();
    if (blogRow) store.set(blogRow.id, { ...blogRow });
    const post = { ...socialPost };
    return {
      get blog() { return blogRow ? store.get(blogRow.id) : null; },
      post, statements: [],
      async query(sql, params) {
        this.statements.push(sql.replace(/\s+/g, ' ').trim().slice(0, 60));
        if (/^\s*INSERT INTO frost_effects/i.test(sql)) {
          if (!effects.has(params[0])) effects.set(params[0], { state: 'intended', attempts: 0 });
          return { rowCount: 1, rows: [] };
        }
        if (/^\s*UPDATE frost_effects/i.test(sql)) {
          const effect = effects.get(params[0]);
          if (/SET state = 'attempting'/.test(sql)) {
            if (!effect || effect.state !== 'intended' || effect.attempts !== 0) return { rowCount: 0, rows: [] };
            effect.state = 'attempting';
            effect.attempts++;
          } else {
            if (!effect || effect.state !== 'attempting' || effect.attempts !== 1) return { rowCount: 0, rows: [] };
            effect.state = /SET state = 'unknown'/.test(sql) ? 'unknown' : 'succeeded';
          }
          return { rowCount: 1, rows: [{ state: effect.state }] };
        }
        if (/^\s*SELECT \* FROM social_posts/i.test(sql)) return { rows: [{ ...post }] };
        if (/^\s*SELECT \* FROM social_accounts/i.test(sql)) {
          return { rows: [{ id: 'acct', access_token: 't', token_expires_at: null }] };
        }
        if (/UPDATE social_posts SET status = 'published'/.test(sql)) {
          post.status = 'published'; return { rowCount: 1, rows: [] };
        }
        if (/UPDATE social_posts SET status = 'processing'/.test(sql)) {
          post.status = 'processing'; return { rowCount: 1, rows: [] };
        }
        if (/UPDATE blog_posts/i.test(sql)) {
          if (/linkedin_url/.test(sql)) return { rowCount: 1, rows: [] };
          return applyBlogUpdate(store, sql, params);
        }
        return { rowCount: 0, rows: [] };
      },
    };
  }

  const URN = 'urn:li:share:7506339933402365953';
  function linkedInProvider() {
    return { async publishPost() { return { platform: 'linkedin', postId: URN }; } };
  }
  function failingProvider(message) {
    return { async publishPost() { throw new Error(message); } };
  }

  async function runJob(db, providers) {
    await close();
    currentDb = db;
    capturedProcessor = null;
    startWorker(providers);
    if (typeof capturedProcessor !== 'function') throw new Error('worker processor was not captured');
    const job = { data: { postId: db.post.id, userId: 'u1' }, attemptsMade: 0, opts: { attempts: 5 } };
    let threw = null;
    try { await capturedProcessor(job); } catch (err) { threw = err; }
    return threw;
  }

  {
    // The production case, replayed: a scheduled LinkedIn post with a blog
    // cross-post attached, driven through the worker that ships.
    const scheduledAt = '2026-09-17T13:15:00.000Z';
    const db = makeJobDb(blogRowAsRouterWritesIt(scheduledAt), {
      id: '671ef6e0-0000-4000-8000-000000000000',
      status: 'scheduled',
      platforms: ['linkedin'],
      media_urls: [],
      metadata: { blogPostId: BLOG_ID },
    });

    eq(db.blog.published, false, 'precondition: the blog row is invisible before the worker runs');

    const threw = await runJob(db, { linkedin: linkedInProvider() });

    ok(!threw, 'the publish job completes', threw && threw.message);
    eq(db.post.status, 'published', 'the social post is marked published, as it was in production');
    eq(db.blog.published, true,
      'END TO END: the worker makes a scheduled cross-post\'s blog row visible',
      'THE DEFECT: blog_posts d9bb5177 stayed published = f while its social twin went live');
    eq(db.blog.published_at, nowIso(), 'and dates it when the post actually went out');
  }

  {
    // A social-only scheduled post. No blog row exists; the worker must not
    // invent traffic for it or fail.
    const db = makeJobDb(null, {
      id: 'social-only', status: 'scheduled', platforms: ['linkedin'], media_urls: [], metadata: {},
    });
    const threw = await runJob(db, { linkedin: linkedInProvider() });
    ok(!threw, 'a social-only post publishes normally with no blog row to touch');
    eq(db.statements.some((s) => /UPDATE blog_posts/i.test(s)), false,
      'and issues no blog_posts statement at all');
  }

  {
    // THE PARTIAL-SUCCESS DECISION, END TO END. LinkedIn publishes; Instagram
    // fails; the loop throws before the social post is marked published. The
    // LinkedIn post is nevertheless live, public and permanent, and it links to
    // the blog -- so the blog must already be visible. Deferring to the end of
    // the loop would leave it invisible for the whole retry cycle and forever
    // if Instagram never recovers.
    const db = makeJobDb(blogRowAsRouterWritesIt('2026-09-17T13:15:00.000Z'), {
      id: 'partial', status: 'scheduled',
      platforms: ['linkedin', 'instagram'], media_urls: [],
      metadata: { blogPostId: BLOG_ID },
    });

    const threw = await runJob(db, {
      linkedin: linkedInProvider(),
      instagram: failingProvider('instagram token revoked'),
    });

    ok(Boolean(threw), 'precondition: a failing second platform fails the job');
    ok(db.post.status !== 'published',
      'precondition: and the social post never reaches published');
    eq(db.blog.published, true,
      'PARTIAL SUCCESS: the blog is visible once ANY platform published',
      'the LinkedIn post is already live and links here; waiting for Instagram recreates the defect');
  }

  {
    // The mirror image: the FIRST platform fails, so nothing was published
    // anywhere. The blog must stay invisible -- there is no live post pointing
    // at it, and publishing it here would make the worker a blog publisher
    // rather than a cross-post publisher.
    const db = makeJobDb(blogRowAsRouterWritesIt('2026-09-17T13:15:00.000Z'), {
      id: 'total-failure', status: 'scheduled',
      platforms: ['linkedin'], media_urls: [],
      metadata: { blogPostId: BLOG_ID },
    });

    const threw = await runJob(db, { linkedin: failingProvider('401 invalid token') });

    ok(Boolean(threw), 'precondition: the only platform failed, so the job failed');
    eq(db.blog.published, false,
      'a cross-post that published NOWHERE leaves its blog row invisible',
      'nothing is live and linking to it, so there is nothing to repair');
  }

  {
    // A retry of the partially-failed job above re-runs the whole loop. The
    // blog row is already out; it must not be re-dated.
    const db = makeJobDb(blogRowAsRouterWritesIt('2026-09-17T13:15:00.000Z'), {
      id: 'retried', status: 'scheduled',
      platforms: ['linkedin', 'instagram'], media_urls: [],
      metadata: { blogPostId: BLOG_ID },
    });
    let linkedInPublishes = 0;
    const providers = {
      linkedin: { async publishPost() { linkedInPublishes++; return { platform: 'linkedin', postId: URN }; } },
      instagram: failingProvider('still down'),
    };

    await runJob(db, providers);
    const dateAfterFirstAttempt = db.blog.published_at;
    tick(15 * 60 * 1000);
    await runJob(db, providers);

    eq(db.blog.published_at, dateAfterFirstAttempt,
      'END TO END IDEMPOTENT: a retried job does not re-date the blog post');
    eq(db.blog.published, true, 'and leaves it visible');
    eq(linkedInPublishes, 1, 'and does not publish the successful effect again');
  }

  // -------------------------------------------------------------------------
  // B. The path that was already correct must stay correct.
  // -------------------------------------------------------------------------
  console.log('\n  B. the publish-now path is not regressed');

  {
    // scheduledAt null -> the route already wrote published = true. The worker
    // must leave that row entirely alone, including its date.
    const db = makeDb([blogRowAsRouterWritesIt(null)]);
    const originalDate = db.store.get(BLOG_ID).published_at;
    eq(isVisible(db), true, 'precondition: a publish-now cross-post is already visible');

    tick(90 * 1000);
    const wrote = await publishCrossPostedBlog(db, BLOG_ID);

    eq(wrote, false, 'the worker reports that it changed nothing');
    eq(isVisible(db), true, 'a publish-now cross-post is still visible');
    eq(db.store.get(BLOG_ID).published_at, originalDate,
      'and its publication date is untouched');
    eq(db.calls.length, 1, 'the guard was applied by the database, not by refusing to ask');
  }

  // -------------------------------------------------------------------------
  // C. Idempotency. Retries re-run this whole path; a repeat is normal.
  // -------------------------------------------------------------------------
  console.log('\n  C. idempotency across retries');

  {
    const db = makeDb([blogRowAsRouterWritesIt('2026-09-17T13:15:00.000Z')]);

    const first = await publishCrossPostedBlog(db, BLOG_ID);
    const dateAfterFirst = db.store.get(BLOG_ID).published_at;

    // A BullMQ retry lands a long way later. If the statement re-dated the row,
    // this is where it would show.
    tick(30 * 60 * 1000);
    const second = await publishCrossPostedBlog(db, BLOG_ID);

    eq(first, true, 'the first publish makes the post visible');
    eq(second, false, 'the second publish reports that it changed nothing');
    eq(db.store.get(BLOG_ID).published_at, dateAfterFirst,
      'IDEMPOTENT: published_at did not move on the second run',
      'a retried job must not re-date a post that is already out');
    eq(isVisible(db), true, 'and the post is still visible after the retry');

    // A third, for the same reason a second is not enough: convergence.
    tick(60 * 60 * 1000);
    await publishCrossPostedBlog(db, BLOG_ID);
    eq(db.store.get(BLOG_ID).published_at, dateAfterFirst,
      'repeated retries converge -- published_at is stable');
  }

  {
    // The other direction: a post the author published by hand LONG ago, then
    // cross-posted. Its history must survive.
    const HAND_DATE = '2026-01-04T09:00:00.000Z';
    const db = makeDb([{ id: BLOG_ID, published: true, published_at: HAND_DATE, metadata: {} }]);

    const wrote = await publishCrossPostedBlog(db, BLOG_ID);

    eq(wrote, false, 'an already-published post reports no write');
    eq(db.store.get(BLOG_ID).published, true,
      'AN ALREADY-PUBLISHED POST IS NEVER UN-PUBLISHED');
    eq(db.store.get(BLOG_ID).published_at, HAND_DATE,
      'AN ALREADY-PUBLISHED POST IS NEVER RE-DATED',
      'its original publication date is part of the site, not a scratch field');
  }

  // -------------------------------------------------------------------------
  // D. The guard, as source text on the statement that actually runs.
  //
  // The fake above models these two clauses. Pinning them here is what stops
  // the model and the statement drifting apart -- without this, deleting the
  // guard from the real SQL would leave section C green and meaningless.
  // -------------------------------------------------------------------------
  console.log('\n  D. the guard on the real statement (social/queue.js)');

  const QUEUE_SRC = fs.readFileSync(path.join(ROOT, 'social/queue.js'), 'utf8');

  const STMT = (/UPDATE blog_posts[^`]*published = true[^`]*/i.exec(QUEUE_SRC) || [''])[0];
  ok(STMT.length > 40,
    'the UPDATE that publishes a blog post was located in social/queue.js',
    'the assertions below would be vacuous');

  // Whitespace collapsed so reformatting the SQL is fine and deleting a clause
  // is not.
  const flat = String(STMT).replace(/\s+/g, ' ');
  ok(/WHERE id = \$1 AND published = false/.test(flat),
    'the UPDATE carries the AND published = false guard',
    'without it every retry rewrites a post that is already out');
  ok(/published_at = COALESCE\(published_at, NOW\(\)\)/.test(flat),
    'published_at is COALESCEd rather than assigned',
    'defence in depth behind the WHERE clause: while that clause stands this can never fire, '
    + 'so no behavioural check can isolate it -- remove BOTH and a retry re-dates a live post');
  ok(!/metadata\s*=/.test(flat),
    'the UPDATE does not touch metadata',
    'a bare assignment would take position and gallery with it');

  // -------------------------------------------------------------------------
  // E. The worker call site. The function is inert if nothing invokes it.
  // -------------------------------------------------------------------------
  console.log('\n  E. the worker call site');

  const CALL_LINE = (/^.*await publishCrossPostedBlog\(.*$/m.exec(QUEUE_SRC) || [''])[0];
  ok(CALL_LINE.includes('publishCrossPostedBlog('),
    'the publish step is called from the worker',
    'the function exists but nothing invokes it -- the defect would be unfixed');
  ok(/post\.metadata\s*&&\s*post\.metadata\.blogPostId/.test(CALL_LINE),
    'the blog post id comes from social_posts.metadata.blogPostId',
    'that is the only place the link between the two rows is recorded');

  const callAt = QUEUE_SRC.indexOf(CALL_LINE);

  // Ordering: after the success log, so a blog post is never made visible for a
  // platform publish that did not happen.
  const successLogAt = QUEUE_SRC.search(/INSERT INTO publish_logs[^`]*'published'/i);
  ok(successLogAt > -1 && callAt > successLogAt,
    'the publish step sits after the success log, not in the failure path',
    'an unpublished social post must not make its blog twin visible');

  // THE PARTIAL-SUCCESS DECISION, PINNED. The blog goes live on the FIRST
  // successful platform, so the call must sit INSIDE the per-platform loop --
  // strictly before the end-of-loop `UPDATE social_posts SET status =
  // 'published'`, which a partially-failed job never reaches. Moving it after
  // that statement would mean a live LinkedIn post links to an invisible page
  // for the whole retry cycle whenever a second platform fails, which is the
  // measured defect wearing a different hat.
  const statusPublishedAt = QUEUE_SRC.search(/UPDATE social_posts SET status = 'published'/);
  ok(statusPublishedAt > -1,
    "the end-of-loop 'published' status update was located",
    'the ordering assertion below would be vacuous');
  ok(callAt > -1 && statusPublishedAt > -1 && callAt < statusPublishedAt,
    'PARTIAL SUCCESS: the blog is published inside the per-platform loop, before the post is marked published',
    'after the loop, a LinkedIn-succeeded/Instagram-failed job would never reach it');

  // ...and it is NOT gated on a platform. The harm is "a live public post
  // pointing at an unreachable page", which does not depend on which network
  // the post went to.
  const GATE = QUEUE_SRC.slice(Math.max(0, callAt - 300), callAt + CALL_LINE.length);
  ok(!/result\.platform\s*===\s*'linkedin'[^]*await publishCrossPostedBlog/.test(GATE),
    'the publish step is not nested inside the linkedin-only write-back gate',
    'an instagram-only cross-post would otherwise stay invisible forever');

  // -------------------------------------------------------------------------
  // F. The cases where nothing may be written, and nothing may throw.
  //
  // recordLinkedInUrl's convention is `if (!db || !blogPostId) return ''` plus
  // a try/catch around the statement. This follows it rather than inventing a
  // second style, so both write-backs fail the same way.
  // -------------------------------------------------------------------------
  console.log('\n  F. absent, malformed and deleted ids');

  const SKIPS = [
    ['a social-only post carries no blog post id', makeDb([]), null],
    ['an undefined blog post id', makeDb([]), undefined],
    ['an empty blog post id', makeDb([]), ''],
    ['no db handle', null, BLOG_ID],
  ];
  for (const [name, db, id] of SKIPS) {
    let threw = false;
    let wrote = 'unset';
    try { wrote = await publishCrossPostedBlog(db, id); } catch { threw = true; }
    ok(!threw, `${name}: does not throw`,
      'a throw here fails the job and republishes to LinkedIn on retry');
    eq(wrote, false, `${name}: reports that it wrote nothing`);
    if (db && db.calls) eq(db.calls.length, 0, `${name}: no statement is issued`);
  }

  {
    // A malformed id reaches Postgres and is rejected there -- the same place
    // recordLinkedInUrl lets it be rejected. It must not escape.
    const db = makeDb([], 'throw');
    let threw = false;
    let wrote = 'unset';
    try { wrote = await publishCrossPostedBlog(db, 'not-a-uuid'); } catch { threw = true; }
    ok(!threw, 'a malformed blog post id does not propagate out of publishCrossPostedBlog',
      'the publish job would retry and post to LinkedIn twice');
    eq(wrote, false, 'and it reports that it wrote nothing');
    eq(db.calls.length, 1, 'the failure happened at the statement, not before it');
  }

  {
    // The blog post was deleted between composing and publishing. Postgres
    // reports 0 rows; that is a normal outcome, not an error.
    const db = makeDb([]);
    let threw = false;
    let wrote = 'unset';
    try { wrote = await publishCrossPostedBlog(db, BLOG_ID); } catch { threw = true; }
    ok(!threw, 'a blog post id pointing at a deleted row does not throw');
    eq(wrote, false, 'and reports that it wrote nothing');
    eq(db.calls.length, 1, 'the row was looked for rather than assumed missing');
  }

  {
    // A throwing database must not stop the social post being marked published.
    // The worker awaits this call in the success path, so "does not throw" IS
    // the containment -- asserted here on the exported function because that is
    // where the try/catch lives.
    const db = makeDb([blogRowAsRouterWritesIt('2026-09-17T13:15:00.000Z')], 'throw');
    let threw = false;
    try { await publishCrossPostedBlog(db, BLOG_ID); } catch { threw = true; }
    ok(!threw, 'a failed blog publish does not corrupt the social post status',
      'the post really went out; the job must be allowed to record that');
  }

  console.log('\u2500'.repeat(52));
  console.log(`passed ${pass}   failed ${fail}`);
  process.exitCode = fail > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
