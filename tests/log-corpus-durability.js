'use strict';

/**
 * The voice corpus must survive the routine operations that clean up logs.
 *
 * WHY THIS FILE EXISTS
 *
 * SPEECH_LEVEL_THRESHOLD was chosen from 20 measured turns. Those 20 rows lived
 * only in the container's log buffer, so the next `docker compose up --build`
 * destroyed them, and the constant was left with a justification that cannot be
 * re-derived. The fix was to write each turn through the logger into the `logs`
 * table, which survives a container recreate because Postgres is a separate
 * container on its own mount.
 *
 * That fix was reviewed by asking the question the fix's own lesson asks --
 * *what routine operation erases that place?* -- and it had two answers:
 *
 *   1. `cleanup()` ran `DELETE FROM logs WHERE created_at < NOW() - INTERVAL
 *      '30 days'` every six hours, with no category exemption. The store was
 *      chosen BECAUSE it already had a retention policy, and that policy is
 *      what made it the wrong home.
 *
 *   2. The admin "Clear All" button posts no body, so the endpoint built an
 *      empty WHERE and ran `DELETE FROM logs RETURNING id`. Routine log hygiene
 *      also destroyed the evidence base for the speech gate.
 *
 * THE FAILURE THIS PREVENTS IS QUIET, AND THAT IS THE POINT. A container
 * rebuild wiping the corpus is discrete and noticeable -- it happened, and it
 * was found. A 30-day rolling window ALWAYS RETURNS ROWS AND NEVER REPORTS THAT
 * IT IS TRUNCATED. The next person to tune the threshold queries `logs`, gets
 * data, and has no signal that they are seeing one month instead of the whole
 * history. Trading a loud failure for a quiet one is worse than not fixing it.
 *
 * HOW THIS IS TESTED. `cleanupPlan` and `clearPlan` are pure functions of their
 * inputs that return the EXACT query strings sent to Postgres. The checks run
 * those strings, not a paraphrase of them, and not a grep of the source. That
 * matters here specifically: the defect these guard against was found by
 * reading, and a source-substring oracle is the artefact class this release has
 * removed twice already.
 *
 * WHAT THESE CHECKS CANNOT COVER, AND HOW IT WAS COVERED SEPARATELY. Asserting
 * on a query string proves the clause is present; only Postgres proves the
 * clause MEANS what it says. `category <> ALL($1)` against a `varchar` column
 * with a `text[]` parameter is exactly the kind of thing that parses, runs, and
 * matches nothing. Verified once by hand against the live table (2026-09-06,
 * 373 rows, 9 days old), read-only, with `security` standing in as the durable
 * universe because the corpus itself had no rows yet:
 *
 *   rows in the delete set, INTERVAL '0 days', no sparing clause      373
 *   same, AND category <> ALL(ARRAY['security'])                       89
 *      -> the clause removes exactly the 284 security rows
 *   operational population + durable population = 89 + 284 = 373       exact
 *      -> the two universes partition the table; no row in both or neither
 *   rows with a NULL category                                           0
 *      -> column is NOT NULL, so `<> ALL` cannot go three-valued
 *
 * The `INTERVAL '0 days'` in that first pair is the whole point and is not a
 * simplification. The real predicate is 30 days, and at 9 days of history BOTH
 * numbers are zero: sparing and not-sparing agree perfectly, and the check
 * passes while demonstrating nothing. Six of the seven instrument failures in
 * this release were a zero read as an absence, and this one would have been the
 * eighth. Widening the window until the unfiltered count is non-zero is what
 * turns the comparison into evidence.
 * * Deliberately NOT via `logger.init()`: init drains and then unlinks
 * data/logs-fallback.jsonl, a real file under the live-content bind mount. A
 * test must not be able to delete the owner's data to check a WHERE clause.
 */

const assert = require('assert');
const logger = require('../lib/logger.js');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}`);
    console.log(`      ${err.message}`);
  }
}

const {
  DURABLE_CATEGORIES,
  MAX_DURABLE_ROWS,
  MAX_ROWS,
  cleanupPlan,
  clearPlan,
} = logger;

console.log('\nlog corpus durability\n');

// ---------------------------------------------------------------------------
// 0. The universes these checks quantify over.
//
// Every check below asks "does this query spare the durable categories". If
// DURABLE_CATEGORIES were empty, `category <> ALL('{}')` is true for every row,
// so every such check would PASS while the corpus was being deleted. The
// invariant would be green because it constrains nothing. Same for the plan
// being empty: a plan with no operations trivially contains no query that
// deletes voice rows.
// ---------------------------------------------------------------------------
check('the durable set is non-empty, so the exemption checks are not vacuous', () => {
  assert.ok(Array.isArray(DURABLE_CATEGORIES), 'DURABLE_CATEGORIES is not an array');
  assert.ok(
    DURABLE_CATEGORIES.length > 0,
    'DURABLE_CATEGORIES is empty -- every "spares the corpus" check below passes ' +
      'trivially, because `category <> ALL(\'{}\')` matches every row. The invariant ' +
      'cannot fire.'
  );
});

check('the durable set names the voice corpus specifically', () => {
  assert.ok(
    DURABLE_CATEGORIES.includes('voice'),
    `DURABLE_CATEGORIES is ${JSON.stringify(DURABLE_CATEGORIES)} and does not include ` +
      '"voice". server.js logs the turn corpus under category "voice"; if the two ' +
      'ever disagree the exemption covers a category nothing writes to, and the ' +
      'corpus is deleted on a timer with every check here still green.'
  );
});

check('the durable list is frozen, so a caller cannot empty it at runtime', () => {
  assert.ok(Object.isFrozen(DURABLE_CATEGORIES), 'DURABLE_CATEGORIES is not frozen');
});

// ---------------------------------------------------------------------------
// 1. Age-based retention.
// ---------------------------------------------------------------------------
check('the plan always includes a retention step', () => {
  const ops = cleanupPlan();
  assert.ok(ops.length >= 1, 'plan is empty -- nothing is ever evicted');
  assert.strictEqual(ops[0].name, 'retention', `first op is ${ops[0].name}, not retention`);
});

check('retention deletes by age', () => {
  const [retention] = cleanupPlan();
  assert.match(retention.sql, /DELETE FROM logs/i);
  assert.match(retention.sql, /created_at\s*<\s*NOW\(\)\s*-\s*INTERVAL/i);
});

check('retention EXCLUDES the durable categories', () => {
  const [retention] = cleanupPlan();
  assert.match(
    retention.sql,
    /category\s*<>\s*ALL\(\$1\)/i,
    'the age-based DELETE has no durable-category exclusion. This is the defect: ' +
      'the corpus expires 30 days after it is written, and the table still returns ' +
      'rows so nothing reports the truncation.'
  );
  assert.deepStrictEqual(retention.params, [DURABLE_CATEGORIES]);
});

check('retention is parameterised, not interpolated, for the category list', () => {
  const [retention] = cleanupPlan();
  for (const cat of DURABLE_CATEGORIES) {
    assert.ok(
      !retention.sql.includes(`'${cat}'`),
      `the durable category ${cat} is inlined into the SQL string rather than bound`
    );
  }
});

// ---------------------------------------------------------------------------
// 2. Row caps. Exempt from age is not exempt from bounds.
// ---------------------------------------------------------------------------
check('no cap runs while both populations are within their limits', () => {
  const ops = cleanupPlan({ operationalCount: MAX_ROWS, durableCount: MAX_DURABLE_ROWS });
  assert.strictEqual(ops.length, 1, `expected retention only, got ${ops.map((o) => o.name).join(', ')}`);
});

check('the operational cap fires one row over its limit, and only for operational rows', () => {
  const ops = cleanupPlan({ operationalCount: MAX_ROWS + 1, durableCount: 0 });
  const cap = ops.find((o) => o.name === 'operational-cap');
  assert.ok(cap, 'operational cap did not fire at MAX_ROWS + 1');
  assert.strictEqual(cap.params[0], 1, 'excess should be exactly 1');
  assert.match(
    cap.sql,
    /category\s*<>\s*ALL\(\$2\)/i,
    'the operational cap evicts oldest-first across the WHOLE table, so a full ' +
      'log table deletes the corpus even though the corpus is within its own limit'
  );
});

check('the operational cap counts and deletes from the SAME population', () => {
  // A cap that counts one set and deletes from another is a bound on one
  // population enforced against a different one: a large corpus would drive the
  // eviction of operational rows that are inside their own limit.
  const [, cap] = cleanupPlan({ operationalCount: MAX_ROWS + 5, durableCount: 0 });
  const filters = cap.sql.match(/category\s*<>\s*ALL\(\$2\)/gi) || [];
  assert.strictEqual(filters.length, 1, 'the population filter is missing from the subquery');
});

check('the durable cap fires one row over its own limit', () => {
  const ops = cleanupPlan({ operationalCount: 0, durableCount: MAX_DURABLE_ROWS + 1 });
  const cap = ops.find((o) => o.name === 'durable-cap');
  assert.ok(cap, 'durable rows are unbounded -- "keep forever" is a disk-space incident');
  assert.strictEqual(cap.params[0], 1);
  assert.match(cap.sql, /category\s*=\s*ANY\(\$2\)/i, 'the durable cap does not scope to durable rows');
  assert.match(cap.sql, /ORDER BY created_at ASC/i, 'the durable cap must evict oldest-first');
});

check('the durable cap is far above the corpus that justified the constant', () => {
  // 20 turns produced the original evidence. A cap that could evict inside a
  // single tuning round would reintroduce the defect with extra steps.
  assert.ok(MAX_DURABLE_ROWS >= 1000, `MAX_DURABLE_ROWS is ${MAX_DURABLE_ROWS}`);
});

check('both caps can fire in the same pass', () => {
  const ops = cleanupPlan({ operationalCount: MAX_ROWS + 1, durableCount: MAX_DURABLE_ROWS + 1 });
  assert.deepStrictEqual(ops.map((o) => o.name), ['retention', 'operational-cap', 'durable-cap']);
});

// ---------------------------------------------------------------------------
// 3. THE INVARIANT. Across every reachable plan, exactly one query may touch a
//    durable row, and it is the durable cap.
// ---------------------------------------------------------------------------
check('no eviction except the durable cap can reach a durable row', () => {
  const populations = [
    { operationalCount: 0, durableCount: 0 },
    { operationalCount: MAX_ROWS + 1, durableCount: 0 },
    { operationalCount: 0, durableCount: MAX_DURABLE_ROWS + 1 },
    { operationalCount: MAX_ROWS + 99, durableCount: MAX_DURABLE_ROWS + 99 },
  ];
  let inspected = 0;
  for (const pop of populations) {
    for (const op of cleanupPlan(pop)) {
      inspected++;
      if (op.name === 'durable-cap') continue;
      assert.match(
        op.sql,
        /category\s*<>\s*ALL\(\$\d\)/i,
        `op "${op.name}" deletes without excluding durable categories`
      );
    }
  }
  assert.ok(inspected >= 8, `only ${inspected} ops inspected -- the plan builder returned ` +
    'almost nothing, so this invariant is green because it examined nothing');
});

// ---------------------------------------------------------------------------
// 4. The admin clear.
// ---------------------------------------------------------------------------
check('an UNFILTERED clear spares the corpus and says so', () => {
  const plan = clearPlan({});
  assert.match(
    plan.sql,
    /category\s*<>\s*ALL\(\$1\)/i,
    'a bodyless clear is still `DELETE FROM logs` -- the Clear All button destroys ' +
      'the measured evidence behind SPEECH_LEVEL_THRESHOLD'
  );
  assert.deepStrictEqual(plan.params, [DURABLE_CATEGORIES]);
  assert.deepStrictEqual(plan.kept, DURABLE_CATEGORIES, 'kept must report what survived');
});

check('a clear with no argument at all behaves the same as an empty body', () => {
  // The route reads `req.body || {}`; express with no JSON body yields {}.
  assert.strictEqual(clearPlan().sql, clearPlan({}).sql);
});

check('naming the durable category explicitly still deletes it', () => {
  // A footgun guard, not a permission boundary. An admin who selects "voice"
  // and clears meant it, and a control that cannot be overridden becomes a
  // permanently-undeletable table.
  const plan = clearPlan({ category: 'voice' });
  assert.ok(
    !/<>\s*ALL/i.test(plan.sql),
    'an explicit category=voice clear is still being spared -- the corpus can never be deleted'
  );
  assert.deepStrictEqual(plan.params, ['voice']);
  assert.deepStrictEqual(plan.kept, [], 'nothing was kept, so kept must be empty');
});

check('naming a NON-durable category does not accidentally spare the corpus', () => {
  const plan = clearPlan({ category: 'security' });
  assert.match(plan.sql, /category\s*=\s*\$1/i);
  assert.deepStrictEqual(plan.params, ['security']);
  assert.deepStrictEqual(plan.kept, []);
});

check('a `before` filter still spares the corpus', () => {
  // This is the shape closest to the retention defect: an operator clearing
  // everything older than a date would otherwise take the corpus with it.
  const plan = clearPlan({ before: '2026-01-01' });
  assert.match(plan.sql, /created_at\s*<\s*\$1/i);
  assert.match(plan.sql, /category\s*<>\s*ALL\(\$2\)/i);
  assert.deepStrictEqual(plan.params, ['2026-01-01', DURABLE_CATEGORIES]);
});

check('placeholders are sequential and match the parameter count', () => {
  // An off-by-one in $n numbering binds the wrong value to the wrong clause,
  // and the query still runs.
  for (const args of [{}, { before: 'x' }, { category: 'voice' }, { before: 'x', category: 'security' }]) {
    const plan = clearPlan(args);
    const used = (plan.sql.match(/\$(\d+)/g) || []).map((s) => parseInt(s.slice(1)));
    assert.deepStrictEqual(
      used.slice().sort((a, b) => a - b),
      plan.params.map((_, i) => i + 1),
      `placeholder numbering does not match params for ${JSON.stringify(args)}: ` +
        `sql uses ${JSON.stringify(used)}, ${plan.params.length} params bound`
    );
  }
});

check('the clear always returns rows so the caller can report a count', () => {
  assert.match(clearPlan({}).sql, /RETURNING id/i);
});

// ---------------------------------------------------------------------------
// 5. MUST-FAIL CONTROLS.
//
// Everything above asserts that a durable-sparing clause is PRESENT. A builder
// that emitted that clause unconditionally -- including where it must not --
// would satisfy all of it. These are the checks that fail if the guard becomes
// unconditional, and the "explicit category still deletes" check above is the
// must-pass half.
// ---------------------------------------------------------------------------
check('CONTROL: the sparing clause is absent exactly when a category is named', () => {
  const spared = clearPlan({}).sql.includes('<> ALL');
  const notSpared = clearPlan({ category: 'voice' }).sql.includes('<> ALL');
  assert.ok(spared, 'unfiltered clear is not spared');
  assert.ok(!notSpared, 'the clause is unconditional, so every check above passes for free');
  assert.notStrictEqual(spared, notSpared, 'the builder does not discriminate on category at all');
});

check('CONTROL: retention and the durable cap use OPPOSITE category predicates', () => {
  // If both used `<> ALL`, the durable cap would never delete a durable row and
  // the corpus would be unbounded while every other check stayed green. If both
  // used `= ANY`, retention would delete ONLY the corpus.
  const ops = cleanupPlan({ operationalCount: 0, durableCount: MAX_DURABLE_ROWS + 1 });
  const retention = ops.find((o) => o.name === 'retention');
  const durableCap = ops.find((o) => o.name === 'durable-cap');
  assert.ok(/<>\s*ALL/i.test(retention.sql), 'retention does not exclude durable rows');
  assert.ok(/=\s*ANY/i.test(durableCap.sql), 'the durable cap does not select durable rows');
  assert.ok(!/=\s*ANY/i.test(retention.sql), 'retention selects durable rows -- inverted predicate');
  assert.ok(!/<>\s*ALL/i.test(durableCap.sql), 'the durable cap excludes the rows it is meant to evict');
});

console.log(`\npassed ${passed}   failed ${failed}\n`);
if (failed > 0) process.exit(1);

(async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  async function captureLog(metadata, { category = 'app', fileOnly = false, statError, appendError } = {}) {
    const module = { exports: {} };
    const errors = [];
    const entries = [];
    let appendCalls = 0;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'logger.js'), 'utf8'), {
      module, Buffer, __dirname: path.join(__dirname, '..', 'lib'),
      require(name) {
        if (name === 'path') return path;
        if (name === 'fs') return {
          existsSync: () => false,
          statSync() {
            throw Object.assign(new Error('synthetic-private-error-canary'), { code: statError || 'ENOENT' });
          },
          appendFileSync(_file, line) {
            appendCalls++;
            if (appendError) throw Object.assign(new Error('synthetic-private-error-canary'), { code: appendError });
            entries.push(JSON.parse(line));
          },
        };
        throw new Error(`Unexpected logger dependency ${name}`);
      },
      console: { log() {}, warn() {}, error(...args) { errors.push(args.join(' ')); } },
      setInterval: () => 1, clearInterval() {}, setTimeout: () => 1,
    });
    const isolated = module.exports;
    await isolated.init(fileOnly ? null : {
      async query(sql, params) {
        if (sql.startsWith('INSERT INTO logs')) entries.push({ metadata: JSON.parse(params[3]) });
        return { rows: [] };
      },
    });
    isolated.info(category, 'synthetic log', metadata);
    await isolated.shutdown();
    return { entries, errors, appendCalls };
  }
  const oversized = {
    nested: { values: Array(3000).fill('large nested value') },
    detail: '界'.repeat(4000), status: 'retained', count: 42,
  };
  const bounded = (await captureLog(oversized)).entries[0].metadata;
  assert.equal(bounded._truncated, true);
  assert.equal(bounded.status, 'retained');
  assert.equal(bounded.count, 42);
  assert.equal(bounded.nested, undefined);
  assert(Buffer.byteLength(JSON.stringify(bounded), 'utf8') <= 8192);
  assert.equal(oversized.detail.length, 4000, 'Logging must not mutate caller metadata');
  const unicode = (await captureLog({ detail: '界'.repeat(3000) })).entries[0].metadata;
  assert.equal(unicode._truncated, true, 'The metadata limit is UTF-8 bytes, not UTF-16 length');
  const exact = { detail: 'x'.repeat(8192 - Buffer.byteLength(JSON.stringify({ detail: '' }))) };
  assert.deepEqual((await captureLog(exact)).entries[0].metadata, exact, 'Metadata exactly at the byte limit is preserved');
  const circular = {};
  circular.self = circular;
  for (const invalid of [circular, () => undefined]) {
    const result = await captureLog(invalid);
    assert.deepEqual(result.entries[0].metadata, { _serialization_error: true });
    assert.equal(result.errors.length, 1, 'Serialization failure must be visible without recursive logging');
  }
  for (const options of [{ appendError: 'ENOSPC' }, { statError: 'EACCES' }]) {
    const result = await captureLog({ text: 'private-transcript-canary', acoustic: 12 },
      { ...options, category: 'voice', fileOnly: true });
    assert.equal(result.entries.length, 0);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /Fallback write failed; log entry lost:/);
    assert(result.errors[0].includes(options.appendError || options.statError));
    assert(!result.errors[0].includes('canary'), 'Fallback errors must not disclose entry data or raw error text');
    assert.equal(result.appendCalls, options.appendError ? 1 : 0);
  }
  const fallback = await captureLog({ text: 'private-transcript-canary', acoustic: 12 },
    { category: 'voice', fileOnly: true });
  assert.deepEqual(fallback.entries[0].metadata, { acoustic: 12 });
  assert.equal(fallback.errors.length, 0);
  console.log('Logging failures: bounded valid metadata, UTF-8 limits and non-recursive private fallback diagnostics passed');
  for (const invalid of [0, -1, 1.5, '90', null, NaN, Infinity, 3651]) {
    assert.throws(() => logger.voiceTextRetentionPlan(invalid), RangeError);
  }
  const db = new PGlite();
  try {
    await db.waitReady;
    await db.exec(`CREATE TABLE logs (
      id integer, level text, category text, message text, metadata jsonb,
      ip text, created_at timestamptz);
      INSERT INTO logs VALUES
        (1, 'info', 'voice', 'whisper-turn', '{"text":"old","client":{"level":12}}', NULL, NOW() - INTERVAL '91 days'),
        (2, 'info', 'voice', 'whisper-turn', '{"text":"recent","client":{"level":13}}', NULL, NOW() - INTERVAL '89 days'),
        (3, 'info', 'app', 'unrelated', '{"text":"other"}', NULL, NOW() - INTERVAL '91 days');`);
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf("app.get('/api/admin/logs',");
    const end = source.indexOf("app.delete('/api/admin/logs',", start);
    assert.ok(start >= 0 && end > start, 'Admin logs handler must be found');
    let handler;
    vm.runInNewContext(source.slice(start, end), {
      app: { get(_route, _auth, callback) { handler = callback; } },
      requireAuth() {},
      dal: { getPool: () => ({ query: (...args) => db.query(...args) }) },
      logger: { isReady: true, voiceTextRetentionDays: 90 },
    });
    let response;
    await handler({ query: { category: 'voice', search: 'whisper', limit: '100', offset: '0' } },
      { json(value) { response = value; } });
    assert.equal(response.available, true, response.error);
    assert.equal(response.total, 2);
    assert.equal(response.entries.find(row => row.id === 1).metadata.text, undefined,
      'Admin reads must hide expired text before periodic cleanup');
    assert.equal(response.entries.find(row => row.id === 2).metadata.text, 'recent');

    const defaultPlan = logger.voiceTextRetentionPlan();
    assert.deepEqual(defaultPlan.params, [90]);
    const expired = await db.query(defaultPlan.sql, defaultPlan.params);
    assert.equal(expired.affectedRows, 1, 'Only the expired voice excerpt is removed');
    let rows = (await db.query('SELECT * FROM logs ORDER BY id')).rows;
    assert.deepEqual(rows[0].metadata, { client: { level: 12 } });
    assert.equal(rows[1].metadata.text, 'recent');
    assert.equal(rows[2].metadata.text, 'other');
    const shorter = logger.voiceTextRetentionPlan(30);
    await db.query(shorter.sql, shorter.params);
    rows = (await db.query('SELECT * FROM logs ORDER BY id')).rows;
    assert.equal(rows.length, 3, 'Text expiry must preserve all acoustic rows');
    assert.deepEqual(rows[1].metadata, { client: { level: 13 } });

    const metadata = { text: 'private', client: { level: 12 }, chars: 7 };
    assert.deepEqual(logger.withoutVoiceText(metadata), { client: { level: 12 }, chars: 7 });
    assert.equal(metadata.text, 'private', 'Console/fallback redaction must not mutate the DB entry');

    const module = { exports: {} };
    const queries = [];
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'logger.js'), 'utf8'), {
      module, __dirname: path.join(__dirname, '..', 'lib'),
      require(name) {
        if (name === 'fs') return { existsSync: () => false };
        if (name === 'path') return path;
        throw new Error(`Unexpected logger dependency ${name}`);
      },
      console, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1,
    });
    const isolated = module.exports;
    await isolated.init({ query: async (sql, params) => { queries.push({ sql, params }); return { rows: [] }; } });
    assert.equal(queries.at(-1).params[0], 90, 'Startup must expire existing text immediately');
    let saved;
    let statusCode = 200;
    const auth = () => {};
    const csrf = () => {};
    let saveHandler;
    const saveStart = source.indexOf("app.put('/api/admin/settings',");
    const saveEnd = source.indexOf('// --- SECURITY: Only allow known content fields', saveStart);
    assert.ok(saveStart >= 0 && saveEnd > saveStart);
    vm.runInNewContext(source.slice(saveStart, saveEnd), {
      app: { put(_route, authGuard, csrfGuard, callback) {
        assert.equal(authGuard, auth);
        assert.equal(csrfGuard, csrf);
        saveHandler = callback;
      } },
      requireAuth: auth, verifyCsrf: csrf, FROST_CC_SETTING: 'frostCommandCenter',
      readJSON: () => ({ siteName: 'Test', unrelated: 'preserved' }),
      normalizeSettingsStore: settings => ({ settings }),
      persistSettingsForRequest: async (_req, _res, settings) => { saved = settings; return true; },
      logger: isolated, dal: { audit: { log() {} } }, console,
    });
    const res = { status(code) { statusCode = code; return this; }, json(value) { response = value; } };
    await saveHandler({ body: { voiceTextRetentionDays: 0 } }, res);
    assert.equal(statusCode, 400);
    assert.equal(saved, undefined, 'Rejected settings must not be persisted');
    statusCode = 200;
    await saveHandler({ body: { voiceTextRetentionDays: 180 }, session: { username: 'test' }, ip: '127.0.0.1' }, res);
    assert.equal(statusCode, 200);
    assert.equal(response.success, true);
    assert.equal(saved.voiceTextRetentionDays, 180);
    assert.equal(saved.unrelated, 'preserved');
    assert.equal(queries.at(-1).params[0], 180, 'Saving must apply the new policy immediately');
    console.log('Voice text retention: expiry, Admin reads, configurable period and rejecting controls passed');
  } finally {
    await db.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
