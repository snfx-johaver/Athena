// Mutation harness for tests/social-no-double-post.js.
//
// A suite that has never been seen to fail is decoration. This writes deliberate
// defects into social/queue.js and social/db.js, runs the graded suite against
// each one, and records WHICH checks died -- by name, not by count. A mutant
// that nothing kills names a guarantee the suite only appears to hold.
//
// WHY IT REPORTS NAMES RATHER THAN A SCORE. A kill count answers "did something
// go red", which is the question a mutation harness is least useful for. The
// graded suite prints its own red set on failure, so this parses that set and
// attributes each mutant to the checks that actually caught it. Two mutants
// killed by the same single check is a finding; a score of 11/11 hides it.
//
// EVERY ANCHOR ASSERTS IT MATCHES EXACTLY ONCE BEFORE IT IS APPLIED. A
// scripted edit that matches zero times produces a perfect, meaningless green:
// the suite passes because the file was never touched, and the mutant is
// recorded as MISSED against a guard that was never tested. That has happened
// in this repo before -- an anchor built with CRLF against an LF file. Both
// files here are LF (.gitattributes: * text=auto eol=lf).
//
// EVERY RESTORE IS VERIFIED BY SHA-256, not by length and not by "we wrote the
// original string back". This process edits tracked source; leaving a mutant
// behind would be considerably worse than the defect it is testing for. If a
// restore ever fails to match, the harness stops immediately rather than
// carrying on and mutating an already-mutated file.
//
// A CRASH IS NOT A KILL. If the graded suite dies without printing a red set,
// a non-zero exit is indistinguishable from a guard that noticed nothing, so
// that outcome is reported as CRASH and named separately.
//
// Excluded from test:unit: it writes defects into tracked source, which CI must
// not do on every push. Run it by hand when the guard changes:
//   npm run test:no-double-post-mutations

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const QUEUE = path.join(ROOT, 'social/queue.js');
const DB = path.join(ROOT, 'social/db.js');
const SUITE = path.join(__dirname, 'social-no-double-post.js');

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const ORIGINAL = {
  [QUEUE]: { text: fs.readFileSync(QUEUE, 'utf8'), hash: sha(QUEUE) },
  [DB]: { text: fs.readFileSync(DB, 'utf8'), hash: sha(DB) },
};

// ---------------------------------------------------------------------------
// The mutants. Each is a single, plausible weakening -- the kind of edit a
// later change could make by accident -- not a syntax error.
// ---------------------------------------------------------------------------
const MUTANTS = [
  {
    id: 'M1',
    file: QUEUE,
    why: 'The original defect, restored exactly: the worker stops consulting publish_logs.',
    find: 'const alreadyPublished = await publishedPlatforms(db, postId);',
    replace: 'const alreadyPublished = new Map();',
  },
  {
    id: 'M2',
    file: QUEUE,
    why: 'The skip is computed and then ignored -- the guard becomes a log line.',
    find: '      if (alreadyPublished.has(platform)) {\n',
    replace: '      if (false && alreadyPublished.has(platform)) {\n',
  },
  {
    id: 'M3',
    file: QUEUE,
    why: 'THE REGRESSION THIS CORRECTION FIXES, re-applied at the SQL layer: the read '
      + 'demands a provider-issued id again. LinkedIn can accept a post and return no '
      + 'id, so our own success row stops being evidence and the retry re-posts.',
    find: "     WHERE post_id = $1 AND status = 'published'`,",
    replace: "     WHERE post_id = $1 AND status = 'published'\n"
      + "       AND provider_post_id IS NOT NULL AND provider_post_id <> ''`,",
  },
  {
    id: 'M4',
    file: QUEUE,
    why: "The read stops filtering on status, so a FAILED attempt suppresses the retry.",
    find: "WHERE post_id = $1 AND status = 'published'",
    replace: 'WHERE post_id = $1',
  },
  {
    id: 'M5',
    file: QUEUE,
    why: 'The read is no longer scoped to this post: one post\'s success suppresses another\'s.',
    find: 'WHERE post_id = $1 AND',
    replace: 'WHERE ($1 IS NOT NULL) AND',
  },
  {
    id: 'M6',
    file: QUEUE,
    why: 'An unreadable guard degrades to an unguarded publish -- the failure mode the '
      + '"do not catch" decision exists to forbid.',
    find: '  const result = await db.query(\n    `SELECT platform, provider_post_id FROM publish_logs',
    replace: '  let result = { rows: [] };\n  try {\n  result = await db.query(\n    `SELECT platform, provider_post_id FROM publish_logs',
    also: {
      find: '    [postId]\n  );\n\n  for (const row of (result && result.rows) || []) {',
      replace: '    [postId]\n  );\n  } catch { result = { rows: [] }; }\n\n  for (const row of (result && result.rows) || []) {',
    },
  },
  {
    id: 'M7',
    file: QUEUE,
    why: 'Per-platform containment removed: the first failing platform aborts the loop again.',
    find: '          failures.push({ platform, error: err });',
    replace: '          throw err;',
  },
  {
    id: 'M8',
    file: QUEUE,
    why: 'The success INSERT stops recording the provider id, so the evidence the guard '
      + 'reads back is never written. Disarms the guard without touching it.',
    find: "     VALUES ($1, $2, 'published', $3, $4)`",
    replace: "     VALUES ($1, $2, 'published', NULL, $4)`",
  },
  {
    id: 'M9',
    file: QUEUE,
    why: 'The skip path skips the cross-post write-backs too, stranding a blog row '
      + 'invisible forever when an attempt died between the publish and the flip.',
    find: '        result = { platform, postId: provenPostId, alreadyPublished: true };',
    replace: '        results.push({ platform, postId: provenPostId, alreadyPublished: true });\n        continue;',
  },
  {
    id: 'M10',
    file: QUEUE,
    why: 'The aggregate failure reports only the first broken platform, so a second '
      + 'failure is invisible in the logs and in social_posts.metadata.lastError.',
    find: "const detail = failures.map((f) => `${f.platform}: ${f.error.message}`).join('; ');",
    replace: 'const detail = `${failures[0].platform}: ${failures[0].error.message}`;',
  },
  {
    id: 'M13',
    file: QUEUE,
    why: 'The same regression at the JS-filter layer: publishedPlatforms drops rows whose '
      + 'provider id is absent, so an id-less success is forgotten between attempts.',
    find: '    if (row && row.platform) {',
    replace: '    if (row && row.platform && row.provider_post_id) {',
  },
  {
    id: 'M14',
    file: QUEUE,
    why: 'The same regression at the USE SITE -- truthiness of the id instead of Map '
      + 'membership. This is the layer that actually decided it: in the shipped-and-'
      + 'corrected version, relaxing the SQL and the filter while leaving this in place '
      + 'still re-posted. Each of M3/M13/M14 now kills on its own, which is the point: '
      + 'the three layers used to mask each other, and no longer do.',
    find: '      if (alreadyPublished.has(platform)) {',
    replace: '      if (provenPostId) {',
  },
  {
    id: 'M11',
    file: DB,
    why: 'The database backstop is gone: nothing but the worker prevents a second '
      + '"proof" row for the same leg.',
    find: '      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_publish_logs_published_platform',
    replace: '      `CREATE INDEX IF NOT EXISTS uniq_publish_logs_published_platform',
  },
  {
    id: 'M12',
    file: DB,
    why: 'The backstop guards a different set of rows than the guard reads, so it '
      + 'constrains legitimate retry bookkeeping instead of duplicate proofs.',
    find: "       WHERE status = 'published'`",
    replace: '       WHERE attempt_number IS NOT NULL`',
  },
];

// ---------------------------------------------------------------------------
function runSuite() {
  try {
    const out = execFileSync(process.execPath, [SUITE], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000,
    });
    return { code: 0, out };
  } catch (err) {
    return {
      code: typeof err.status === 'number' ? err.status : -1,
      out: `${err.stdout || ''}${err.stderr || ''}`,
    };
  }
}

// The graded suite prints its red set as "  red:" followed by "    - <name>".
function redSetFrom(out) {
  const lines = String(out).split('\n');
  const start = lines.findIndex((l) => /^\s*red:\s*$/.test(l));
  if (start === -1) return null;
  const names = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^\s{4}- (.+?)\s*$/.exec(lines[i]);
    if (!m) break;
    names.push(m[1]);
  }
  return names;
}

function apply(file, find, replace) {
  const text = fs.readFileSync(file, 'utf8');
  const count = text.split(find).length - 1;
  if (count !== 1) {
    throw new Error(`anchor matched ${count} times (expected exactly 1) in ${path.basename(file)}:\n    ${JSON.stringify(find.slice(0, 90))}`);
  }
  writeMutation(file, text.replace(find, replace), { restoreTo: text });
}

function restoreAll() {
  for (const [file, { text, hash }] of Object.entries(ORIGINAL)) {
    // Retried and read back inside restoreFile; a restore that cannot land
    // prints the `git checkout --` for this exact file and exits non-zero
    // rather than throwing a second exception out of a cleanup path.
    restoreFile(file, text);
    const now = sha(file);
    if (now !== hash) {
      throw new Error(`RESTORE FAILED for ${file}\n  expected ${hash}\n  got      ${now}`);
    }
  }
}

function main() {
  console.log('\nmutation harness: social-no-double-post\n' + '\u2500'.repeat(58));
  console.log(`  graded suite : tests/social-no-double-post.js`);
  console.log(`  queue.js     : ${ORIGINAL[QUEUE].hash}`);
  console.log(`  db.js        : ${ORIGINAL[DB].hash}\n`);

  // Anti-vacuous: the suite must be GREEN before anything is mutated. Grading
  // against an already-red suite would attribute pre-existing failures to every
  // mutant and report a flawless score.
  const clean = runSuite();
  if (clean.code !== 0) {
    console.error('  the graded suite is RED before any mutation was applied.');
    console.error('  Every result below would be meaningless. Fix that first.\n');
    console.error(clean.out.split('\n').slice(-25).join('\n'));
    process.exit(1);
  }
  console.log('  baseline: the graded suite is green before mutation\n');

  const results = [];
  for (const m of MUTANTS) {
    try {
      const edits = m.edits || [{ find: m.find, replace: m.replace }, ...(m.also ? [m.also] : [])];
      for (const e of edits) apply(m.file, e.find, e.replace);
    } catch (err) {
      restoreAll();
      console.error(`  ${m.id}  ANCHOR FAILED  ${err.message}`);
      results.push({ ...m, verdict: 'ANCHOR FAILED', red: [] });
      continue;
    }

    const run = runSuite();
    const red = redSetFrom(run.out);
    restoreAll();

    let verdict;
    if (run.code === 0) verdict = 'MISSED';
    else if (red === null || red.length === 0) verdict = 'CRASH';
    else verdict = 'KILLED';

    results.push({ ...m, verdict, red: red || [], code: run.code });

    const mark = verdict === 'KILLED' ? '\u2713' : '\u2717';
    console.log(`  ${mark} ${m.id}  ${verdict}  (${(red || []).length} checks red)`);
    console.log(`      ${m.why}`);
    for (const name of (red || []).slice(0, 6)) console.log(`        - ${name}`);
    if ((red || []).length > 6) console.log(`        ...and ${red.length - 6} more`);
    console.log('');
  }

  // Final restore + proof, even though each iteration restores already.
  restoreAll();
  console.log('\u2500'.repeat(58));
  console.log(`  restored queue.js : ${sha(QUEUE)}`);
  console.log(`  restored db.js    : ${sha(DB)}`);
  console.log(`  byte-for-byte match: ${sha(QUEUE) === ORIGINAL[QUEUE].hash && sha(DB) === ORIGINAL[DB].hash}`);

  const killed = results.filter((r) => r.verdict === 'KILLED');
  const notKilled = results.filter((r) => r.verdict !== 'KILLED');

  // Which single check is doing the most work? A guard carried by one assertion
  // is one refactor away from carrying nothing.
  const byCheck = new Map();
  for (const r of killed) for (const name of r.red) byCheck.set(name, (byCheck.get(name) || 0) + 1);
  const ranked = [...byCheck.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);

  console.log(`\n  killed ${killed.length}/${results.length}`);
  if (notKilled.length) {
    console.log('  NOT KILLED:');
    for (const r of notKilled) console.log(`    ${r.id}  ${r.verdict}  -- ${r.why}`);
  }
  console.log('\n  checks that killed the most mutants:');
  for (const [name, n] of ranked) console.log(`    ${n}x  ${name}`);

  // Mutants killed by exactly one check: the thin ice.
  const solo = killed.filter((r) => r.red.length === 1);
  if (solo.length) {
    console.log('\n  mutants killed by exactly ONE check (fragile):');
    for (const r of solo) console.log(`    ${r.id}  -> ${r.red[0]}`);
  }

  console.log('');
  process.exit(notKilled.length === 0 ? 0 : 1);
}

try {
  main();
} catch (err) {
  console.error('\nharness failed:', err && err.message);
  try { restoreAll(); console.error('source restored.'); }
  catch (e) { console.error('!!! SOURCE NOT RESTORED:', e.message); }
  process.exit(1);
}
