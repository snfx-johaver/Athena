// Regression probe: a platform that has already published MUST NOT be
// published to a second time, across retries and across process restarts.
//
// THE DEFECT, READ OFF THE CODE ON origin/main (f34d007). social/queue.js's
// worker loops over a post's platforms and publishes to each one:
//
//   - There was no per-platform try/catch. Any platform that threw exited the
//     whole job.
//   - BullMQ retries the job -- `attempts: 5`, exponential from a 30s base,
//     see defaultJobOptions.
//   - A retry re-runs the loop FROM THE START. There was no per-platform skip.
//   - publish_logs rows were written and never read. Two INSERTs in
//     social/queue.js; the codebase's only SELECT was social/router.js:866,
//     rendering an admin view. The worker never consulted it.
//
// So a post targeting [linkedin, instagram] whose Instagram leg fails publishes
// to LinkedIn AGAIN on every attempt: up to five duplicate, public, permanent
// posts on a real professional profile. Nothing in the repository forbade it.
// It has not fired only because every post so far has targeted one platform.
//
// The mirror defect, same loop, same cause: with the platforms in the other
// order -- [instagram, linkedin] -- Instagram throws first and LinkedIn is
// never reached on ANY of the five attempts. A working platform held hostage
// by a broken one, silently, depending on array order.
//
// WHAT THIS SUITE IS RED AGAINST. Not a missing export. Every headline check
// below drives the REAL worker processor, start to finish, against a Postgres
// stand-in, and counts how many times the LinkedIn provider was actually asked
// to publish. Against pre-fix code the processor runs to completion and the
// count is wrong; that is the evidence. Section E's helper checks are the only
// ones that name the new function, and they are reported rather than thrown so
// a pre-fix run still produces a full red set instead of a stack trace.
//
// WHY THE FAKE DATABASE READS THE STATEMENT. A store that ASSUMED the guard's
// predicate would stay green when the predicate was deleted, which would make
// every assertion here decorative -- the trap named in the sibling suite
// scheduled-blog-goes-live.js. So the publish_logs stand-in below does what
// Postgres does and nothing else: it filters on `status = 'published'`,
// `provider_post_id IS NOT NULL` and `provider_post_id <> ''` ONLY when it
// reads those clauses off the SQL it was handed, and it builds an inserted row
// by reading the INSERT's own column list. Weaken the real query or drop
// provider_post_id from the real INSERT and these checks go red on their own.
//
// Run: node tests/social-no-double-post.js

const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const redSet = [];
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; redSet.push(name); console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function eq(actual, expected, name, detail) {
  ok(actual === expected, name,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}${detail ? `\n      ${detail}` : ''}`);
}

// ---------------------------------------------------------------------------
// Worker injection.
//
// The publish body is a closure handed to `new Worker(...)` inside
// startWorker(), so it cannot be required directly. bullmq and social/db are
// replaced in the require cache BEFORE social/queue.js loads, the Worker
// stand-in captures the real processor, and every scenario runs it.
//
// This is injection, not reimplementation: the function under test is the one
// that ships. Nothing here models publishing logic.
// ---------------------------------------------------------------------------
let capturedProcessor = null;
let capturedHandlers = {};
let currentDb = null;

function inject(id, exports) {
  require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] };
}

class FakeWorker {
  constructor(name, processor) { capturedProcessor = processor; capturedHandlers = {}; }
  on(name, handler) { capturedHandlers[name] = handler; return this; }
  async pause() {}
  async close() {}
}
inject(require.resolve('bullmq'), {
  UnrecoverableError: class extends Error {},
  Queue: class { async add() { return { id: 'j' }; } async close() {} },
  Worker: FakeWorker,
  QueueEvents: class { async close() {} },
});
inject(require.resolve('../social/db'), { getPool: () => currentDb });

let connectionSettings = {};
const originalLoad = Module._load;
let queueModule;
try {
  Module._load = function (name, parent, ...args) {
    if (name === 'fs' && parent?.filename === require.resolve('../social/queue')) return {
      ...fs,
      readFileSync(file, ...readArgs) {
        if (String(file).endsWith('social-settings.json')) {
          return typeof connectionSettings === 'string' ? connectionSettings : JSON.stringify(connectionSettings);
        }
        return fs.readFileSync(file, ...readArgs);
      },
    };
    return originalLoad.call(this, name, parent, ...args);
  };
  queueModule = require('../social/queue');
} finally { Module._load = originalLoad; }
const { startWorker, publishedPlatforms } = queueModule;

const POST_ID = '671ef6e0-0000-4000-8000-000000000000';
const BLOG_ID = 'd9bb5177-0000-4000-8000-000000000000';
const URN = 'urn:li:share:7506339933402365953';

// ---------------------------------------------------------------------------
// The Postgres stand-in.
//
// `logs` is the durable half: it is owned by the FIXTURE, not by the worker and
// not by the job, so it survives everything the worker can lose. Handing the
// same array to a brand-new worker and a brand-new job is exactly what
// "the process restarted and Redis was flushed" looks like from the database's
// side, which is the scenario section B uses it for.
// ---------------------------------------------------------------------------
function makeDb(opts) {
  const o = opts || {};
  const logs = o.logs || [];
  const effects = o.effects || new Map();
  const post = {
    id: POST_ID,
    status: 'scheduled',
    platforms: o.platforms || ['linkedin'],
    media_urls: [],
    metadata: o.metadata || {},
    ...(o.post || {}),
  };
  const blog = o.blog ? { ...o.blog } : null;

  return {
    logs,
    post,
    get blog() { return blog; },
    statements: [],
    guardReads: 0,

    async query(sql, params) {
      const flat = String(sql).replace(/\s+/g, ' ').trim();
      this.statements.push(flat.slice(0, 70));

      if (/^INSERT INTO frost_effects/i.test(flat)) {
        if (!effects.has(params[0])) effects.set(params[0], { state: 'intended', attemptCount: 0 });
        return { rowCount: 1, rows: [] };
      }
      if (/^UPDATE frost_effects/i.test(flat)) {
        const row = effects.get(params[0]);
        if (/SET state = 'attempting'/.test(flat)) {
          if (!row || row.state !== 'intended' || row.attemptCount !== 0) return { rowCount: 0, rows: [] };
          row.state = 'attempting'; row.attemptCount++;
        } else {
          if (!row || row.state !== 'attempting') return { rowCount: 0, rows: [] };
          row.state = /SET state = 'unknown'/.test(flat) ? 'unknown' : 'succeeded';
        }
        return { rowCount: 1, rows: [{ state: row.state }] };
      }
      if (/^SELECT \* FROM social_posts/i.test(flat)) return { rows: [{ ...post }] };

      if (/^SELECT (?:\*|a\.\*) FROM social_accounts/i.test(flat)) {
        if (o.noAccountFor && o.noAccountFor.includes(params[1])) return { rows: [] };
        if (o.accounts) {
          let accounts = o.accounts.filter(account => /a\.id = \$1/.test(flat)
            ? account.id === params[0] && account.provider === 'linkedin'
            : account.user_id === params[0] && account.provider === params[1]);
          if (/ORDER BY updated_at DESC, id DESC/.test(flat)) {
            accounts = [...accounts].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id.localeCompare(a.id));
          }
          return { rows: accounts.slice(0, 1) };
        }
        return { rows: [{ id: `acct-${params[1]}`, access_token: 't', token_expires_at: null }] };
      }

      // THE GUARD READ. Filters are applied only where the statement actually
      // carries them, so deleting a clause from the real query is visible here
      // rather than absorbed.
      if (/^SELECT[^]*FROM publish_logs/i.test(flat)) {
        this.guardReads++;
        if (o.guardReadThrows) throw new Error('connection terminated unexpectedly');
        let rows = logs.filter((r) => true);
        // Scoping is applied only where the statement carries it, so a guard
        // that stopped scoping to this post is visible behaviourally rather
        // than only as a source pin.
        if (/post_id = \$1/.test(flat)) rows = rows.filter((r) => r.post_id === params[0]);
        if (/status = 'published'/.test(flat)) rows = rows.filter((r) => r.status === 'published');
        if (/provider_post_id IS NOT NULL/.test(flat)) rows = rows.filter((r) => r.provider_post_id != null);
        if (/provider_post_id <> ''/.test(flat)) rows = rows.filter((r) => r.provider_post_id !== '');
        return { rows: rows.map((r) => ({ ...r })) };
      }

      // The column list is read off the INSERT rather than assumed, so dropping
      // provider_post_id from the real statement produces a row with no id --
      // which is then no longer evidence, and the duplicate checks go red.
      if (/^INSERT INTO publish_logs/i.test(flat)) {
        const cols = (/INSERT INTO publish_logs \(([^)]*)\)/i.exec(flat) || [, ''])[1]
          .split(',').map((c) => c.trim()).filter(Boolean);
        const row = {};
        const literals = (/VALUES \(([^)]*)\)/i.exec(flat) || [, ''])[1]
          .split(',').map((v) => v.trim());
        cols.forEach((c, i) => {
          const lit = literals[i];
          // 'published' / 'unknown' are written inline in the SQL, not bound.
          if (lit && /^'.*'$/.test(lit)) row[c] = lit.slice(1, -1);
          else row[c] = params[Number(String(lit).replace('$', '')) - 1];
        });
        // What Postgres would do with uniq_publish_logs_published_platform.
        // Predicate deliberately mirrors the shipped index: status alone. It
        // was widened along with the read -- see section C.
        if (o.enforceUniqueIndex && row.status === 'published') {
          const clash = logs.some((r) => r.post_id === row.post_id && r.platform === row.platform
            && r.status === 'published');
          if (clash) {
            throw new Error('duplicate key value violates unique constraint '
              + '"uniq_publish_logs_published_platform"');
          }
        }
        logs.push(row);
        return { rowCount: 1, rows: [] };
      }

      if (/^UPDATE social_posts SET status = 'published'/.test(flat)) {
        post.status = 'published'; return { rowCount: 1, rows: [] };
      }
      if (/^UPDATE social_posts SET status = 'processing'/.test(flat)) {
        post.status = 'processing'; return { rowCount: 1, rows: [] };
      }
      if (/^UPDATE social_posts SET metadata/.test(flat)) {
        Object.assign(post.metadata, JSON.parse(params[1]));
        if (/WHEN metadata->>'moduleInterrupted' = 'true'/.test(flat) && post.metadata.moduleInterrupted) {
          post.metadata.lastError.effectState = 'UNKNOWN';
        }
        return { rowCount: 1, rows: [] };
      }
      if (/^UPDATE social_posts SET status = 'failed'/.test(flat) && post.status === 'processing') {
        post.status = 'failed';
        if (/metadata = COALESCE\(metadata[^]*\|\| \$2::jsonb/.test(flat)) Object.assign(post.metadata, JSON.parse(params[1]));
        return { rowCount: 1, rows: [] };
      }
      if (/^UPDATE blog_posts/i.test(flat)) {
        if (!blog) return { rowCount: 0, rows: [] };
        if (/linkedin_url/.test(flat)) {
          // Models the URL write-back being lost on the first attempt -- the blog
          // row not yet committed, a dropped connection, a transient error that
          // recordLinkedInUrl swallows by design. The retry must repair it from
          // the durable row rather than from the provider's return value.
          if (o.blogUrlWriteFailsOnce && !this._blogUrlFailed) {
            this._blogUrlFailed = true;
            return { rowCount: 0, rows: [] };
          }
          if (blog.linkedin_url) return { rowCount: 0, rows: [] };
          blog.linkedin_url = params[0];
          return { rowCount: 1, rows: [] };
        }
        if (/AND published = false/.test(flat) && blog.published !== false) {
          return { rowCount: 0, rows: [] };
        }
        blog.published = true;
        return { rowCount: 1, rows: [] };
      }

      return { rowCount: 0, rows: [] };
    },
  };
}

// A provider that counts every single call. This counter IS the acceptance
// criterion: "ik moet nooit dubbel kunnen posten naar linkedin".
function countingProvider(platform, idFactory) {
  const calls = [];
  return {
    calls,
    async publishPost(account, post) {
      calls.push({ postContent: post && post.content });
      return { platform, postId: idFactory ? idFactory(calls.length) : `${platform}-id-${calls.length}` };
    },
  };
}
function failingProvider(message, calls) {
  return {
    calls: calls || [],
    async publishPost() { this.calls.push({}); throw new Error(message); },
  };
}

// One BullMQ attempt. A fresh worker and a fresh job object every time, which
// is what a retry after a process restart actually looks like: nothing carries
// over except the database.
async function runAttempt(db, providers, attemptsMade) {
  await queueModule.close();
  currentDb = db;
  capturedProcessor = null;
  startWorker(providers);
  if (typeof capturedProcessor !== 'function') throw new Error('worker processor was not captured');
  const job = {
    data: { postId: POST_ID, userId: 'u1' },
    attemptsMade: attemptsMade || 0,
    opts: { attempts: 5 },
  };
  try { await capturedProcessor(job); return null; } catch (err) { return err; }
}

// The full BullMQ retry cycle: attempts: 5. Stops early on success, exactly as
// BullMQ does.
async function runFullRetryCycle(db, providers) {
  const errors = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    const err = await runAttempt(db, providers, attempt);
    errors.push(err);
    if (!err) break;
  }
  return errors;
}

// Rows that record a real platform actually going out. The provider id is NOT
// required: LinkedIn can accept a post and issue no id, and counting only
// id-bearing rows here would hide exactly the duplicate this suite exists for.
function publishedRowsFor(db, platform) {
  return db.logs.filter((r) => r.platform === platform && r.status === 'published');
}

async function main() {
  console.log('\nno duplicate posts to a platform that already published\n' + '\u2500'.repeat(58));

  // Anti-vacuous. If the processor cannot be captured, every behavioural check
  // below would be measuring nothing at all.
  ok(typeof startWorker === 'function', 'social/queue.js exports startWorker',
    'the worker could not be captured and this entire suite would be vacuous');
  {
    const probe = makeDb({});
    await runAttempt(probe, { linkedin: countingProvider('linkedin') }, 0);
    ok(probe.statements.length > 0,
      'the captured processor really ran and issued statements',
      'a processor that does nothing would satisfy every "did not publish twice" check');
  }
  {
    const future = '2099-01-01T00:00:00Z';
    const base = { user_id: 'u1', provider: 'linkedin', token_expires_at: future };
    const accounts = [
      { ...base, id: 'old', access_token: 'old-app-token', updated_at: '2026-01-01T00:00:00Z' },
      { ...base, id: 'new-a', access_token: 'earlier-id-token', updated_at: '2026-02-01T00:00:00Z' },
      { ...base, id: 'new-b', access_token: 'shared-app-token', updated_at: '2026-02-01T00:00:00Z' },
    ];
    const tokens = [];
    const provider = { async publishPost(account) {
      tokens.push(account.access_token);
      return { platform: 'linkedin', postId: URN };
    } };
    const db = makeDb({ accounts });
    eq((await db.query('SELECT * FROM social_accounts WHERE user_id = $1 AND provider = $2 LIMIT 1', ['u1', 'linkedin']))
      .rows[0].access_token, 'old-app-token', 'control: an unordered lookup selects the old app token in this fixture');
    const error = await runAttempt(db, { linkedin: provider }, 0);
    ok(!error, 'switching LinkedIn apps keeps publishing available');
    eq(tokens[0], 'shared-app-token', 'posting selects the same newest connection as Insights, with an ID tie-break');
  }
  {
    const sharedId = '00000000-0000-4000-8000-000000000001';
    const accounts = [
      { id: sharedId, user_id: 'other-owner', provider: 'linkedin', access_token: 'selected-shared-token',
        token_expires_at: '2099-01-01T00:00:00Z' },
      { id: 'personal', user_id: 'u1', provider: 'linkedin', access_token: 'personal-token',
        updated_at: '2099-01-01T00:00:00Z', token_expires_at: '2099-01-01T00:00:00Z' },
    ];
    const tokens = [];
    const provider = { async publishPost(account) {
      tokens.push(account.access_token);
      return { platform: 'linkedin', postId: URN };
    } };
    connectionSettings = { linkedin: { sharedConnection: true, sharedAccountId: sharedId } };
    try {
      const error = await runAttempt(makeDb({ accounts }), { linkedin: provider }, 0);
      ok(!error, 'explicitly shared connection can serve another creator without changing post ownership');
      eq(tokens[0], 'selected-shared-token', 'worker uses the exact pinned shared account, not the creator or newest row');
      const missing = await runAttempt(makeDb({ accounts: accounts.slice(1) }), { linkedin: provider }, 0);
      ok(Boolean(missing), 'missing shared connection fails instead of falling back to a personal token');
      connectionSettings = '{invalid';
      const unreadable = await runAttempt(makeDb({ accounts }), { linkedin: provider }, 0);
      ok(Boolean(unreadable), 'invalid connection settings fail instead of selecting a personal account');
      eq(tokens.length, 1, 'neither invalid shared selection publishes with another account');
    } finally { connectionSettings = {}; }
  }

  // -------------------------------------------------------------------------
  // A. THE DEFECT. This is the check that must be red before the fix.
  // -------------------------------------------------------------------------
  console.log('\n  A. the duplicate, through the real worker');

  {
    // The owner's scenario: LinkedIn and Instagram, Instagram broken.
    const linkedin = countingProvider('linkedin', () => URN);
    const instagram = failingProvider('instagram token revoked');
    const db = makeDb({ platforms: ['linkedin', 'instagram'] });

    const first = await runAttempt(db, { linkedin, instagram }, 0);
    ok(Boolean(first), 'precondition: the failing Instagram leg fails the job, so BullMQ will retry');
    eq(linkedin.calls.length, 1, 'precondition: the first attempt published to LinkedIn exactly once');

    // The retry. Pre-fix this re-runs the loop from the start and posts again.
    const second = await runAttempt(db, { linkedin, instagram }, 1);

    ok(Boolean(second), 'the retry still fails, because Instagram is still broken');
    eq(linkedin.calls.length, 1,
      'A RETRY DOES NOT POST TO LINKEDIN A SECOND TIME',
      'THE DEFECT: the loop restarts and republishes every platform that already succeeded');
    eq(publishedRowsFor(db, 'linkedin').length, 1,
      'and exactly one proven LinkedIn publish is on record');
  }

  {
    // Convergence over the whole retry policy, not just one retry. attempts: 5.
    const linkedin = countingProvider('linkedin', () => URN);
    const instagram = failingProvider('instagram is down for good');
    const db = makeDb({ platforms: ['linkedin', 'instagram'] });

    const errors = await runFullRetryCycle(db, { linkedin, instagram });

    eq(errors.length, 5, 'precondition: all five BullMQ attempts ran');
    eq(errors.every(Boolean), true, 'precondition: every attempt failed on Instagram');
    eq(linkedin.calls.length, 1,
      'ACROSS THE ENTIRE FIVE-ATTEMPT RETRY POLICY, LINKEDIN IS POSTED TO ONCE',
      'this is the five duplicate public posts the owner must never be able to produce');
    eq(instagram.calls.length, 1,
      'an unconfirmed Instagram publish is not retried without provider reconciliation');
  }

  // -------------------------------------------------------------------------
  // B. DURABILITY. The guard must survive what the process and Redis cannot.
  // -------------------------------------------------------------------------
  console.log('\n  B. the guard outlives the worker and Redis');

  {
    // Attempt 1 runs, LinkedIn goes out, and then everything volatile is thrown
    // away: new worker, new job, attemptsMade back to 0, nothing carried over
    // in memory or in job data. Only the database survives -- which is the
    // whole point, and the reason an in-memory Set or a job.data flag would be
    // absent at precisely the moment it was needed.
    const logs = [];
    const linkedin = countingProvider('linkedin', () => URN);
    const instagram = failingProvider('instagram token revoked');

    const before = makeDb({ platforms: ['linkedin', 'instagram'], logs });
    await runAttempt(before, { linkedin, instagram }, 0);
    eq(linkedin.calls.length, 1, 'precondition: LinkedIn published before the crash');
    eq(logs.length > 0, true, 'precondition: the publish left durable evidence in publish_logs');

    // Everything volatile is gone. Same database, brand-new everything else.
    const after = makeDb({ platforms: ['linkedin', 'instagram'], logs });
    await runAttempt(after, { linkedin, instagram }, 0);

    eq(linkedin.calls.length, 1,
      'A WORKER THAT RESTARTED FROM SCRATCH STILL DOES NOT REPUBLISH',
      'the guard is read from Postgres, so a crash or a Redis flush cannot erase it');
    eq(after.guardReads > 0, true,
      'and it got that answer by asking the database',
      'if the worker never reads publish_logs it is guessing, and the pass above is luck');
  }

  // -------------------------------------------------------------------------
  // C. WHAT COUNTS AS EVIDENCE.
  //
  // The first version of this suite asserted the opposite of what follows: that
  // only a provider-issued id may suppress a publish, on the reasoning that "we
  // attempted LinkedIn" is a weaker fact than "LinkedIn issued us a URN". That
  // reasoning assumes an attempt row exists that could be mistaken for a
  // success row. In this schema none does -- there are two writers of
  // publish_logs and no UPDATE, and the only one that writes 'published' with a
  // real platform name sits immediately after a provider.publishPost that
  // returned without throwing.
  //
  // So the id proves WHICH post, not THAT a post happened, and requiring it
  // made the test stricter than the fact. The gap was a live duplicate, and
  // the first check below is that duplicate.
  // -------------------------------------------------------------------------
  console.log('\n  C. a published row for a named platform is the evidence');

  {
    // THE HOLE. LinkedIn returns the id in x-restli-id or location; Headers.get
    // yields null when a header is absent; createTextPost treats a missing one
    // as success. So resp.ok can be true with postId null -- the post IS live.
    // A guard keyed on the id filters our own success row out and re-sends.
    const linkedin = countingProvider('linkedin', () => null);
    const instagram = countingProvider('instagram', () => { throw new Error('IG down'); });
    const db = makeDb({ platforms: ['linkedin', 'instagram'] });

    await runAttempt(db, { linkedin, instagram }, 0);
    eq(linkedin.calls.length, 1, 'a publish that returns NO provider id still goes out once',
      'precondition: the first attempt must actually reach LinkedIn');

    await runAttempt(db, { linkedin, instagram }, 1);
    eq(linkedin.calls.length, 1,
      'A SUCCESSFUL PUBLISH THAT RETURNED NO PROVIDER ID IS NOT SENT TWICE',
      'LinkedIn accepted the post and issued no id; requiring an id to suppress '
      + 'discards our own success row and posts to the real profile again');
  }

  {
    // ...and across the whole retry policy, not just one retry.
    const linkedin = countingProvider('linkedin', () => null);
    const instagram = countingProvider('instagram', () => { throw new Error('IG down'); });
    const db = makeDb({ platforms: ['linkedin', 'instagram'] });
    await runFullRetryCycle(db, { linkedin, instagram });
    eq(linkedin.calls.length, 1,
      'AN ID-LESS PUBLISH SURVIVES THE ENTIRE FIVE-ATTEMPT POLICY WITHOUT REPEATING',
      'this is the owner\'s "never", not "usually"');
  }

  {
    // Same fact, across a process restart: the row alone must carry it.
    const logs = [];
    const first = makeDb({ platforms: ['linkedin', 'instagram'], logs });
    await runAttempt(first, {
      linkedin: countingProvider('linkedin', () => null),
      instagram: countingProvider('instagram', () => { throw new Error('IG down'); }),
    }, 0);

    const linkedin = countingProvider('linkedin', () => null);
    const after = makeDb({ platforms: ['linkedin', 'instagram'], logs });
    await runAttempt(after, {
      linkedin,
      instagram: countingProvider('instagram', () => { throw new Error('IG down'); }),
    }, 0);
    eq(linkedin.calls.length, 0,
      'a restarted worker does not republish an id-less success either',
      'the durable row is the only thing that remembers, so it must be enough on its own');
  }

  const WEAK_ROWS = [
    ['a failed attempt', { post_id: POST_ID, platform: 'linkedin', status: 'failed', provider_post_id: null }],
    ['a failure row logged against platform unknown',
      { post_id: POST_ID, platform: 'unknown', status: 'failed', provider_post_id: null }],
    // A row carrying a real URN but NOT claiming success is not proof the post
    // is live. The status is the fact; the id is the payload.
    ['a FAILED row that nevertheless carries a provider id',
      { post_id: POST_ID, platform: 'linkedin', status: 'failed', provider_post_id: URN }],
    ['a proven publish belonging to a DIFFERENT post',
      { post_id: 'another-post', platform: 'linkedin', status: 'published', provider_post_id: URN }],
    ['a proven publish belonging to a DIFFERENT platform',
      { post_id: POST_ID, platform: 'instagram', status: 'published', provider_post_id: 'ig-1' }],
  ];

  for (const [label, row] of WEAK_ROWS) {
    const linkedin = countingProvider('linkedin', () => URN);
    const db = makeDb({ platforms: ['linkedin'], logs: [row] });
    const threw = await runAttempt(db, { linkedin }, 0);
    ok(!threw, `${label}: the job still completes`, threw && threw.message);
    eq(linkedin.calls.length, 1,
      `${label} does NOT suppress the publish`,
      'the post was scheduled and has not gone out; refusing to send it is a silent drop');
  }

  const STRONG_ROWS = [
    ['a published row with a provider id',
      { post_id: POST_ID, platform: 'linkedin', status: 'published', provider_post_id: URN }],
    ['a published row with a NULL provider id',
      { post_id: POST_ID, platform: 'linkedin', status: 'published', provider_post_id: null }],
    ['a published row with an empty provider id',
      { post_id: POST_ID, platform: 'linkedin', status: 'published', provider_post_id: '' }],
  ];

  for (const [label, row] of STRONG_ROWS) {
    const linkedin = countingProvider('linkedin', () => URN);
    const db = makeDb({ platforms: ['linkedin'], logs: [row] });
    const threw = await runAttempt(db, { linkedin }, 0);
    ok(!threw, `${label}: the job still completes`, threw && threw.message);
    eq(linkedin.calls.length, 0,
      `${label} DOES suppress the publish`,
      'the platform is already out; sending again is the defect this exists to prevent');
    eq(db.post.status, 'published',
      `${label}: and the post is marked published rather than left stuck in processing`);
  }

  // -------------------------------------------------------------------------
  // D. UNREADABLE MUST MEAN "DO NOT PUBLISH".
  //
  // Every other write-back in social/queue.js swallows its errors, because
  // there the post is already live. Here the reasoning inverts: if the guard
  // cannot be read we do not know what is already out, and publishing blind is
  // the one outcome that cannot be undone.
  // -------------------------------------------------------------------------
  console.log('\n  D. a guard that cannot be read blocks the publish');

  {
    const linkedin = countingProvider('linkedin', () => URN);
    const db = makeDb({ platforms: ['linkedin'], guardReadThrows: true });
    const threw = await runAttempt(db, { linkedin }, 0);

    ok(Boolean(threw), 'a publish_logs read failure fails the job');
    eq(linkedin.calls.length, 0,
      'NOTHING IS SENT WHEN THE GUARD CANNOT BE READ',
      'an unreadable guard must never degrade to an unguarded publish');
    ok(db.post.status !== 'published', 'and the post is not marked published');
  }

  // -------------------------------------------------------------------------
  // E. The guard as a function, and the database backstop behind it.
  //
  // Reported, never thrown: against pre-fix code publishedPlatforms does not
  // exist, and a crash here would truncate the red set that sections A-D
  // produce by actually running the worker.
  // -------------------------------------------------------------------------
  console.log('\n  E. the guard in isolation, and the unique index behind it');

  ok(typeof publishedPlatforms === 'function',
    'social/queue.js exports publishedPlatforms',
    'the checks in this section cannot run; sections A-D above are the behavioural evidence');

  if (typeof publishedPlatforms === 'function') {
    const db = makeDb({
      logs: [
        { post_id: POST_ID, platform: 'linkedin', status: 'published', provider_post_id: URN },
        { post_id: POST_ID, platform: 'instagram', status: 'failed', provider_post_id: null },
      ],
    });
    const seen = await publishedPlatforms(db, POST_ID);
    eq(seen instanceof Map, true, 'it returns a Map of platform -> provider post id');
    eq(seen.get('linkedin'), URN, 'the proven LinkedIn publish carries its URN');
    eq(seen.has('instagram'), false, 'the failed Instagram attempt is absent');

    const empty = await publishedPlatforms(db, null);
    eq(empty.size, 0, 'a missing post id yields an empty Map rather than throwing');
    const noDb = await publishedPlatforms(null, POST_ID);
    eq(noDb.size, 0, 'a missing db handle yields an empty Map rather than throwing');

    let propagated = false;
    try { await publishedPlatforms(makeDb({ guardReadThrows: true }), POST_ID); }
    catch { propagated = true; }
    eq(propagated, true,
      'a read failure propagates rather than being swallowed into an empty Map',
      'an empty Map means "nothing published yet", which is the unguarded answer');
  }

  {
    // The backstop, exercised as Postgres would apply it: with the unique index
    // enforced, a guard that failed to suppress would raise on the duplicate
    // INSERT. The fixed worker must never get there.
    const linkedin = countingProvider('linkedin', () => URN);
    const instagram = failingProvider('instagram token revoked');
    const db = makeDb({ platforms: ['linkedin', 'instagram'], enforceUniqueIndex: true });

    const errors = await runFullRetryCycle(db, { linkedin, instagram });
    const constraintHit = errors.some((e) => e && /uniq_publish_logs_published_platform/.test(e.message));

    eq(constraintHit, false,
      'the worker never reaches the unique index -- the read-back guard stops it first',
      'the index is a backstop; relying on it would mean the duplicate was already sent');
    eq(linkedin.calls.length, 1, 'and LinkedIn was still posted to exactly once');
  }

  const DB_SRC = fs.readFileSync(path.join(ROOT, 'social/db.js'), 'utf8');
  const INDEX_STMT = (/CREATE UNIQUE INDEX[^`]*publish_logs[^`]*/i.exec(DB_SRC) || [''])[0]
    .replace(/\s+/g, ' ');
  ok(INDEX_STMT.length > 40,
    'social/db.js creates a unique index on publish_logs',
    'the migration carries no database-level backstop at all');
  ok(/ON publish_logs\(post_id, platform\)/i.test(INDEX_STMT),
    'the index is unique per (post_id, platform)',
    'per-post alone would forbid multi-platform posts; per-platform alone would span posts');
  ok(/status = 'published'/.test(INDEX_STMT)
    && !/provider_post_id IS NOT NULL/.test(INDEX_STMT)
    && !/provider_post_id <> ''/.test(INDEX_STMT),
    'the index predicate matches the guard read exactly',
    'a backstop guarding a different set of rows than the guard reads is not a backstop; '
    + 'it was widened with the read when the id requirement was dropped');

  // -------------------------------------------------------------------------
  // F. THE MIRROR DEFECT. A broken platform must not hold a working one hostage.
  //
  // Same loop, same missing try/catch, opposite array order. Pre-fix, Instagram
  // throws first and LinkedIn is never reached on ANY of the five attempts --
  // so a post the author scheduled silently never goes out, and which platform
  // is punished depends on the order of a text[] column.
  // -------------------------------------------------------------------------
  console.log('\n  F. one failing platform no longer aborts the others');

  {
    const linkedin = countingProvider('linkedin', () => URN);
    const instagram = failingProvider('instagram token revoked');
    const db = makeDb({ platforms: ['instagram', 'linkedin'] });

    const threw = await runAttempt(db, { linkedin, instagram }, 0);

    eq(linkedin.calls.length, 1,
      'A PLATFORM LISTED AFTER A BROKEN ONE STILL PUBLISHES',
      'THE MIRROR DEFECT: the loop aborted on the first failure, so order decided who got published');
    ok(Boolean(threw), 'and the job still fails, so BullMQ still retries the platform that did not go out');
    ok(threw && /instagram/.test(threw.message),
      'the failure names the platform that failed', threw && threw.message);
  }

  {
    // Containment must not become silence. Two broken platforms, and the error
    // has to account for both rather than only whichever came first.
    const db = makeDb({ platforms: ['instagram', 'twitter'] });
    const threw = await runAttempt(db, {
      instagram: failingProvider('instagram token revoked'),
      twitter: failingProvider('twitter api removed'),
    }, 0);

    ok(Boolean(threw), 'a post where every platform fails still fails the job');
    ok(threw && /instagram/.test(threw.message) && /twitter/.test(threw.message),
      'the failure names EVERY platform that failed, not just the first',
      threw && threw.message);
    ok(threw && Array.isArray(threw.platformFailures) && threw.platformFailures.length === 2,
      'and carries them structured, for the failure handler to log');
  }

  {
    // A missing account is a per-platform failure like any other. Pre-fix it
    // threw straight out of the loop.
    const linkedin = countingProvider('linkedin', () => URN);
    const db = makeDb({ platforms: ['instagram', 'linkedin'], noAccountFor: ['instagram'] });
    const threw = await runAttempt(db, { linkedin, instagram: countingProvider('instagram') }, 0);

    eq(linkedin.calls.length, 1, 'a disconnected account on one platform does not block another');
    ok(Boolean(threw) && /No connected instagram account/.test(threw.message),
      'and the disconnected platform is still reported as a failure', threw && threw.message);
  }

  // -------------------------------------------------------------------------
  // G. The paths that were already correct must stay correct.
  // -------------------------------------------------------------------------
  console.log('\n  G. no regression to the ordinary paths');

  {
    const linkedin = countingProvider('linkedin', () => URN);
    const db = makeDb({ platforms: ['linkedin'] });
    const threw = await runAttempt(db, { linkedin }, 0);

    ok(!threw, 'a single-platform post publishes cleanly', threw && threw.message);
    eq(linkedin.calls.length, 1, 'exactly once');
    eq(db.post.status, 'published', 'and the post is marked published');
    eq(publishedRowsFor(db, 'linkedin').length, 1, 'with one proven row in publish_logs');
    // Read defensively: if the row above is absent this must report, not throw.
    // A harness that crashes here produces a non-zero exit with no red set,
    // which is indistinguishable from a suite that noticed nothing.
    const provenRow = publishedRowsFor(db, 'linkedin')[0];
    eq(provenRow && provenRow.provider_post_id, URN,
      'carrying the provider-issued id, which is what the guard reads back',
      'an INSERT that stopped recording provider_post_id would disarm the guard silently');
  }

  {
    const linkedin = countingProvider('linkedin', () => URN);
    const instagram = countingProvider('instagram');
    const db = makeDb({ platforms: ['linkedin', 'instagram'] });
    const threw = await runAttempt(db, { linkedin, instagram }, 0);

    ok(!threw, 'a two-platform post where both succeed publishes cleanly', threw && threw.message);
    eq(linkedin.calls.length, 1, 'LinkedIn once');
    eq(instagram.calls.length, 1, 'Instagram once');
    eq(db.post.status, 'published', 'and the post is marked published');
  }

  {
    // A post with no platforms at all must not be turned into a failure by the
    // aggregate throw.
    const db = makeDb({ platforms: [] });
    const threw = await runAttempt(db, {}, 0);
    ok(!threw, 'a post with no platforms completes rather than failing', threw && threw.message);
    eq(db.post.status, 'published', 'and is marked published');
  }

  // -------------------------------------------------------------------------
  // H. THE INTERACTION WITH PR #219.
  //
  // publishCrossPostedBlog makes a scheduled cross-post's blog row visible on
  // the FIRST successful platform. Skipping a platform must not skip that: if
  // an earlier attempt published LinkedIn but died before the blog row was
  // flipped, a guard that also skipped the write-back would strand the row
  // invisible forever -- the 2026-09-17 defect reintroduced by its own fix.
  // -------------------------------------------------------------------------
  console.log('\n  H. the cross-post write-backs still run on the skip path');

  {
    const linkedin = countingProvider('linkedin', () => URN);
    const db = makeDb({
      platforms: ['linkedin'],
      metadata: { blogPostId: BLOG_ID },
      blog: { id: BLOG_ID, published: false, linkedin_url: '' },
      // The evidence of a publish that happened before the process died.
      logs: [{ post_id: POST_ID, platform: 'linkedin', status: 'published', provider_post_id: URN }],
    });

    const threw = await runAttempt(db, { linkedin }, 0);

    ok(!threw, 'the attempt completes', threw && threw.message);
    eq(linkedin.calls.length, 0, 'precondition: the already-published leg was skipped');
    eq(db.blog.published, true,
      'A SKIPPED PLATFORM STILL MAKES ITS BLOG CROSS-POST VISIBLE',
      'otherwise a crash between the publish and the blog flip strands the row forever');
    eq(db.blog.linkedin_url, `https://www.linkedin.com/feed/update/${URN}`,
      'and the LinkedIn URL is still written back',
      'the URN is on record; the write-back is guarded and idempotent, so it must not be skipped');
  }

  {
    // The id is no longer the ADMISSION TICKET, but it is still the PAYLOAD, and
    // it has to survive in the row to be recoverable. Attempt 1 publishes and
    // loses the URL write-back; attempt 2 skips the publish and must repair the
    // link from publish_logs. This is the round trip that proves the INSERT
    // still carries provider_post_id and the read still hands it back.
    const linkedin = countingProvider('linkedin', () => URN);
    const db = makeDb({
      platforms: ['linkedin', 'instagram'],
      metadata: { blogPostId: BLOG_ID },
      blog: { id: BLOG_ID, published: false, linkedin_url: '' },
      blogUrlWriteFailsOnce: true,
    });
    const instagram = failingProvider('IG down');

    await runAttempt(db, { linkedin, instagram }, 0);
    eq(db.blog.linkedin_url, '', 'precondition: the first write-back was lost');

    await runAttempt(db, { linkedin, instagram }, 1);
    eq(linkedin.calls.length, 1, 'precondition: the retry skipped the publish');
    eq(db.blog.linkedin_url, `https://www.linkedin.com/feed/update/${URN}`,
      'THE SKIP PATH REPAIRS THE BLOG LINK FROM THE DURABLE ROW',
      'the provider id must still be written to publish_logs and read back, or a lost '
      + 'write-back can never be repaired -- the id stops being the ticket, not the payload');
  }

  {
    // The mirror: nothing published anywhere means nothing to make visible.
    const db = makeDb({
      platforms: ['linkedin'],
      metadata: { blogPostId: BLOG_ID },
      blog: { id: BLOG_ID, published: false, linkedin_url: '' },
    });
    const threw = await runAttempt(db, { linkedin: failingProvider('401 invalid token') }, 0);

    ok(Boolean(threw), 'precondition: the only platform failed');
    eq(db.blog.published, false,
      'a cross-post that published NOWHERE leaves its blog row invisible',
      'nothing is live and linking to it, so there is nothing to repair');
  }

  // -------------------------------------------------------------------------
  // I. The guard on the real statement, as source text.
  //
  // The fake above models this predicate. Pinning it is what stops the model
  // and the statement drifting apart.
  // -------------------------------------------------------------------------
  console.log('\n  I. the guard read on the real statement (social/queue.js)');

  const QUEUE_SRC = fs.readFileSync(path.join(ROOT, 'social/queue.js'), 'utf8');

  const SELECT_STMT = (/SELECT[^`]*FROM publish_logs[^`]*/i.exec(QUEUE_SRC) || [''])[0]
    .replace(/\s+/g, ' ');
  ok(SELECT_STMT.length > 40,
    'the publish_logs read was located in social/queue.js',
    'the worker never reads the table back -- the defect is unfixed');
  ok(/WHERE post_id = \$1/.test(SELECT_STMT),
    'the read is scoped to this post',
    'an unscoped read would suppress publishes for unrelated posts');
  ok(/status = 'published'/.test(SELECT_STMT),
    'the read only counts rows that claim success');
  ok(!/provider_post_id IS NOT NULL/.test(SELECT_STMT) && !/provider_post_id <> ''/.test(SELECT_STMT),
    'the read does NOT demand a provider-issued id',
    'LinkedIn can accept a post and issue no id, so requiring one discards our '
    + 'own success row and re-posts; the id proves WHICH post, not THAT one happened');
  ok(/provider_post_id/.test(SELECT_STMT),
    'but it still selects the provider id, as the payload for the blog write-back');

  // MEMBERSHIP, not truthiness, at the use site. This is the third layer of the
  // old id requirement and the one that actually decided: with `if (provenPostId)`
  // a null id re-published even after the SQL and the JS filter were relaxed.
  ok(/alreadyPublished\.has\(/.test(QUEUE_SRC),
    'the skip decision is made by Map membership',
    'testing the truthiness of the id reintroduces the id requirement at the use '
    + 'site, where neither the SQL nor the filter can save it');

  // The read must happen BEFORE anything is published, and before the loop --
  // a read inside the loop after a publish would be reading its own writes.
  const guardAt = QUEUE_SRC.indexOf('await publishedPlatforms(');
  const loopAt = QUEUE_SRC.indexOf('for (const platform of platforms)');
  ok(guardAt > -1, 'the worker calls publishedPlatforms',
    'the function exists but nothing invokes it -- the defect would be unfixed');
  ok(guardAt > -1 && loopAt > -1 && guardAt < loopAt,
    'the guard is read before the publish loop starts, not inside it');

  // ...and inside the loop, the guard must be consulted BEFORE the publish
  // call, not after it. Deliberately expressed against the loop body rather
  // than against file offsets: publishToPlatform is defined above startWorker,
  // so a whole-file position comparison would compare declaration order with
  // execution order and answer a question nobody asked.
  const LOOP_BODY = QUEUE_SRC.slice(loopAt, loopAt + 3000);
  const lookupInLoop = LOOP_BODY.indexOf('alreadyPublished.get(');
  const publishInLoop = LOOP_BODY.indexOf('publishToPlatform(');
  ok(lookupInLoop > -1,
    'the loop looks each platform up in the guard',
    'the guard is read and then ignored, which is a log line rather than a guard');
  ok(publishInLoop > -1,
    'the loop still publishes',
    'the assertion below would be vacuous');
  ok(lookupInLoop > -1 && publishInLoop > -1 && lookupInLoop < publishInLoop,
    'the guard is consulted before the platform is published to',
    'a guard consulted after the publish cannot prevent it');

  {
    await queueModule.close();
    const db = makeDb({ platforms: ['linkedin', 'instagram'] });
    currentDb = db;
    let active = true, finish;
    let entered;
    const publishing = new Promise(resolve => { entered = resolve; });
    const linkedin = { async publishPost() {
      entered();
      return new Promise(resolve => { finish = () => resolve({ platform: 'linkedin', postId: URN }); });
    } };
    const instagram = countingProvider('instagram');
    queueModule.setActivityGuard(() => active);
    startWorker({ linkedin, instagram });
    const inFlight = capturedProcessor({ data: { postId: POST_ID, userId: 'fixture' }, attemptsMade: 0 });
    const outcome = inFlight.then(() => null, error => error);
    await publishing;
    active = false;
    await queueModule.close();
    eq(db.post.metadata.moduleInterrupted, true, 'disable retains interrupted publication evidence');
    eq(db.post.metadata.lastError.effectState, 'UNKNOWN', 'in-flight publication is not falsely reported canceled or successful');
    active = true;
    let retryBlocked = false;
    try { queueModule.assertRetryable(POST_ID); } catch { retryBlocked = true; }
    eq(retryBlocked, true, 'explicit retry cannot race an unsettled prior provider call');
    startWorker({ linkedin, instagram });
    finish();
    const interrupted = await outcome;
    ok(Boolean(interrupted), 'a superseded worker does not complete as a new enabled worker');
    await capturedHandlers.failed({ data: { postId: POST_ID, userId: 'fixture' }, attemptsMade: 1, opts: { attempts: 5 } }, interrupted);
    eq(db.post.metadata.lastError.effectState, 'UNKNOWN', 'later worker diagnostics cannot overwrite retained UNKNOWN effect state');
    eq(instagram.calls.length, 0, 're-enable does not let the old worker start another platform');
    eq(db.logs.filter(log => log.status === 'published').length, 1, 'confirmed provider receipt survives interruption');
    const replay = await capturedProcessor({ data: { postId: POST_ID, userId: 'fixture' }, attemptsMade: 1 }).then(() => null, error => error);
    ok(Boolean(replay && /UNKNOWN/.test(replay.message)), 'automatic retry refuses interrupted UNKNOWN effects');
    queueModule.setActivityGuard(() => true);
    await queueModule.close();
  }

  {
    const { PGlite } = require('@electric-sql/pglite');
    const pg = new PGlite();
    try {
      await pg.exec(fs.readFileSync(path.join(ROOT, 'migrate', '015_frost_effects.sql'), 'utf8'));
      await pg.exec(fs.readFileSync(path.join(ROOT, 'migrate', '021_frost_effect_audit.sql'), 'utf8'));
      const db = { query: async (sql, params) => /^SELECT \* FROM social_accounts/i.test(sql.trim())
        ? { rows: [{ id: 'fixture', access_token: 'fixture', token_expires_at: null }] }
        : pg.query(sql, params) };
      let sends = 0;
      const provider = { async publishPost() {
        const row = (await pg.query('SELECT state, attempt_count FROM frost_effects')).rows[0];
        eq(row.state, 'attempting', 'social attempt is committed before provider I/O');
        eq(row.attempt_count, 1, 'social first attempt is claimed exactly once');
        sends++;
        throw new Error('receipt lost');
      } };
      const post = { media_urls: [] };
      const first = await queueModule.publishToPlatform(db, { instagram: provider }, post,
        'instagram', 'fixture-user', POST_ID, 1, () => {}).catch(error => error);
      ok(/receipt lost/.test(first.message), 'lost provider receipt is reported');
      const second = await queueModule.publishToPlatform(db, { instagram: provider }, post,
        'instagram', 'fixture-user', POST_ID, 2, () => {}).catch(error => error);
      eq(second.code, 'frost-effect-not-runnable', 'retry with a new queue attempt cannot claim the same effect');
      eq(sends, 1, 'unknown provider outcome is never republished');
      eq((await pg.query('SELECT state FROM frost_effects')).rows[0].state, 'unknown', 'unknown effect remains durable');
    } finally { await pg.close(); }
  }
  console.log('\n' + '\u2500'.repeat(58));
  if (fail > 0) {
    console.log('  red:');
    for (const name of redSet) console.log(`    - ${name}`);
  }
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\nsuite crashed:', err && err.stack);
  process.exit(1);
});
