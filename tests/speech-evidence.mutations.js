/**
 * Mutation harness for the Whisper decoder-loop rule.
 *
 * WHY THIS FILE EXISTS
 *
 * The defect it guards was found in PRODUCTION on 5.24.7, at 2026-09-16 19:32,
 * with the owner watching. A silent room produced thirteen segments of one
 * invented sentence -- "I will show you how to make a very simple and easy
 * dessert." -- the hallucination gate accepted every one of them as real
 * speech, and the model answered a dessert tutorial he had not asked for.
 *
 * Both existing rules were CORRECT to miss it, which is what makes this worth
 * grading rather than patching. isProbablySilence needs avg_logprob < -1.0 and
 * Whisper was confident at -0.27. isLexicalFiller matches short pleasantries
 * and this was thirteen sentences. Nothing anywhere looked at repetition, and
 * in the same session four other captures dropped correctly as
 * `filler-weak-speech` -- so the filter was not broken, it had a hole with a
 * specific shape.
 *
 * WHAT THIS MEASURES THAT THE SUITE CANNOT
 *
 * tests/speech-evidence.js asserts the rule works. It cannot assert that its
 * own checks are load-bearing, and this file's whole subject -- a threshold
 * chosen from ONE observation -- is exactly the kind of number a suite can
 * appear to pin while pinning nothing. The specific fears, each a mutant below:
 *
 *   * the rule quietly stops existing (M1)
 *   * the floor drifts up until the observed capture survives again (M2)
 *   * the rule degenerates into "long text is suspicious" (M3), which would
 *     lose the owner's real speech silently and with no error he can see --
 *     strictly worse than the bug being fixed
 *   * the new reason collapses back into an old one (M4), so a dropped
 *     hallucination and a quiet room stop being distinguishable on his screen
 *   * normalisation is dropped (M5), leaving a byte-exact comparison that the
 *     real artefact's leading spaces and casing walk straight past
 *   * the comparison goes off by one (M6)
 *
 * SINCE 5.25.2 the rule has a second condition, and it gets the same treatment:
 *
 *   * the distinct-segment discriminator quietly stops existing (M7), which
 *     reopens the measured hole exactly -- a two-phrase loop up to ten segments
 *     and a three-phrase loop up to seventeen, accepted as the owner's speech
 *   * the mean-cycle ceiling drifts up until small-vocabulary loops survive
 *     again (M8)
 *   * the ceiling comparison goes off by one (M9)
 *   * the distinct count is replaced by the total (M10), which makes the rule
 *     fire on ANY transcript of six or more segments -- strictly worse than the
 *     hole, and invisible to any check that only asserts a drop
 *
 * M3 AND M4 ARE THE ONES THAT MATTER. Neither restores the old bug; both
 * replace it with a different one that a `keep === false` assertion cannot
 * see. That is why every check in the graded suite asserts the REASON CODE.
 *
 * HOW IT DIFFERS FROM THE OTHER HARNESSES HERE
 *
 * It reports WHICH checks died, by name, not just that something did. The
 * graded suite fails fast on the first `assert` to throw, so a plain run
 * attributes every mutant to whichever check happens to sit earliest in the
 * file -- a kill count that looks like evidence and is not. So the suite is
 * read from disk and its check() helper rewritten into a non-fatal form in a
 * generated copy, which runs from the OS temp directory and never enters the
 * repo. If that helper is ever reshaped, the anchor misses and this exits
 * rather than silently grading a driver it did not build.
 *
 * Excluded from CI, like the other harnesses: it writes defects into tracked
 * source and reverts them, which must not happen on every push.
 *
 *     npm run test:speech-evidence-mutations
 *
 * An anchor that does not match EXACTLY ONCE is reported as a SURVIVOR, never
 * as a pass. A mutation that silently fails to apply is a test that silently
 * passes.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const LIB = path.join(__dirname, '..', 'lib', 'speechEvidence.js');
const SUITE = path.join(__dirname, 'speech-evidence.js');
const DRIVER = path.join(os.tmpdir(), 'speech-evidence.driver.' + process.pid + '.js');

// The shape of the graded suite's check() helper. Anchored on the whole
// function rather than a fragment: a partial match would produce a driver that
// is not the suite, and grading that is worse than not grading at all.
const CHECK_HELPER =
  'function check(label, fn) {\n  fn();\n  checks++;\n  console.log(\'  ok  \' + label);\n}';

const MUTANTS = [
  {
    name: 'M1 the rule removed entirely -- the bug exactly as it shipped',
    from: "    if (maxSegmentRepetition(data.segments) >= REPETITION_SEGMENT_FLOOR\n"
        + "        || isSmallVocabularyLoop(data.segments)) {\n"
        + "      return { text: '', keep: false, reason: 'repetition-loop', evidence };\n"
        + "    }\n",
    to: '',
  },
  {
    name: 'M2 floor loosened to 14, so the observed capture survives again',
    from: 'const REPETITION_SEGMENT_FLOOR = 6;',
    to: 'const REPETITION_SEGMENT_FLOOR = 14;',
  },
  {
    name: 'STRICTLY WORSE: M3 fires on any long text, regardless of repetition',
    from: 'if (maxSegmentRepetition(data.segments) >= REPETITION_SEGMENT_FLOOR\n'
        + '        || isSmallVocabularyLoop(data.segments)) {',
    to: 'if (text.length > 200) {',
  },
  {
    name: 'STRICTLY WORSE: M4 the new reason collapses into filler-weak-speech',
    from: "      return { text: '', keep: false, reason: 'repetition-loop', evidence };",
    to: "      return { text: '', keep: false, reason: 'filler-weak-speech', evidence };",
  },
  {
    // Anchored on three lines, not one: since 5.25.2 normaliseText is called
    // from countDistinctSegments as well, and a one-line anchor would match
    // twice and be reported as a survivor rather than silently mutating the
    // wrong function.
    name: 'M5 normalisation dropped, leaving a byte-exact segment comparison',
    from: '    const key = normaliseText(seg.text);\n'
        + '    if (!key) continue;\n'
        + '    const n = (counts.get(key) || 0) + 1;',
    to: "    const key = typeof seg.text === 'string' ? seg.text : '';\n"
        + '    if (!key) continue;\n'
        + '    const n = (counts.get(key) || 0) + 1;',
  },
  {
    name: 'M6 the floor comparison goes off by one (>= becomes >)',
    from: 'if (maxSegmentRepetition(data.segments) >= REPETITION_SEGMENT_FLOOR\n'
        + '        || isSmallVocabularyLoop(data.segments)) {',
    to: 'if (maxSegmentRepetition(data.segments) > REPETITION_SEGMENT_FLOOR\n'
        + '        || isSmallVocabularyLoop(data.segments)) {',
  },
  {
    name: 'M7 the distinct-segment discriminator removed -- the measured hole, reopened',
    from: '\n        || isSmallVocabularyLoop(data.segments)',
    to: '',
  },
  {
    name: 'M8 mean-cycle ceiling loosened to 7, so small-vocabulary loops survive again',
    from: 'const REPETITION_MEAN_CYCLE_FLOOR = 2;',
    to: 'const REPETITION_MEAN_CYCLE_FLOOR = 7;',
  },
  {
    name: 'M9 the ceiling comparison goes off by one (<= becomes <)',
    from: '  return distinct * REPETITION_MEAN_CYCLE_FLOOR <= total;',
    to: '  return distinct * REPETITION_MEAN_CYCLE_FLOOR < total;',
  },
  {
    name: 'STRICTLY WORSE: M10 distinct replaced by total, so the rule eats every long turn',
    from: '  const distinct = countDistinctSegments(segments);',
    to: '  const distinct = countTextBearingSegments(segments);',
  },
];

// ---------------------------------------------------------------------------
// Build the non-fatal driver FROM the committed suite, so it can never drift
// from the checks actually being graded.
// ---------------------------------------------------------------------------
function buildDriver() {
  const src = fs.readFileSync(SUITE, 'utf8');
  const eol = src.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
  const helper = CHECK_HELPER.split('\n').join(eol);

  if (src.split(helper).length - 1 !== 1) {
    console.log('\nDRIVER ANCHOR MISSED: check() in ' + path.basename(SUITE)
      + ' no longer has the expected shape, so every result below would be '
      + 'about a driver this file did not build. Fix CHECK_HELPER.\n');
    process.exit(2);
  }

  const patched = [
    'function check(label, fn) {',
    '  try { fn(); checks++; } catch (e) { console.log(\'FAIL \' + label); }',
    '}',
  ].join(eol);

  writeMutation(DRIVER, src
    .split(helper).join(patched)
    // The copy runs from the temp directory, so every path the suite resolves
    // against its own location has to be re-pointed at the real tests/ dir --
    // both __dirname and the relative requires, which Node resolves from the
    // file's own directory and would otherwise miss with MODULE_NOT_FOUND.
    .split('__dirname').join(JSON.stringify(__dirname))
    .split("require('../").join("require('" + escapePath(path.join(__dirname, '..') + path.sep))
    .split("require('./").join("require('" + escapePath(__dirname + path.sep)));

  const leftover = fs.readFileSync(DRIVER, 'utf8').match(/require\('\.[^']*'\)/g);
  if (leftover) {
    console.log('\nDRIVER HAS UNRESOLVED RELATIVE REQUIRES: ' + leftover.join(', ')
      + '\nThey would fail from the temp directory and be reported as a dead '
      + 'baseline rather than as this file\'s own bug.\n');
    process.exit(2);
  }
}

// Windows paths are full of backslashes, which are escapes inside the string
// literal being written. Reuse JSON's escaping rather than hand-rolling it.
function escapePath(p) {
  const quoted = JSON.stringify(p);
  return quoted.slice(1, quoted.length - 1);
}

function runDriver() {
  try {
    return execFileSync(process.execPath, [DRIVER], { encoding: 'utf8' });
  } catch (e) {
    return (e.stdout || '') + (e.stderr || '') + '\nDRIVER CRASHED (exit ' + e.status + ')';
  }
}

function failedChecks(out) {
  return out.split(/\r?\n/).filter((l) => l.startsWith('FAIL ')).map((l) => l.slice(5));
}

console.log('\nMutation harness — Whisper decoder-loop rule\n');

const original = fs.readFileSync(LIB, 'utf8');

// A mixed file makes every multi-line anchor silently unmatchable, and the
// mutants then report NO-OP at once for what looks like stale anchors.
// .gitattributes already decided (`* text=auto eol=lf`), so mixed means an
// editor wrote the wrong ending -- refuse rather than guess.
const nCrlf = (original.match(/\r\n/g) || []).length;
const nLf = (original.match(/\n/g) || []).length - nCrlf;
if (nCrlf > 0 && nLf > 0) {
  console.log('MIXED LINE ENDINGS in ' + LIB + ' (' + nCrlf + ' CRLF, ' + nLf + ' LF).');
  process.exit(1);
}
const eol = nCrlf > 0 ? '\r\n' : '\n';

buildDriver();

console.log('baseline ...');
const baseOut = runDriver();
const baseFails = failedChecks(baseOut);
if (baseFails.length || !/checks passed/.test(baseOut)) {
  console.log('  failing checks: ' + (baseFails.join(', ') || '(driver produced no result)'));
  console.log('\nBASELINE IS NOT GREEN — nothing below would mean anything.\n');
  fs.unlinkSync(DRIVER);
  process.exit(1);
}
// A run reporting zero dead checks has to be distinguishable from a run whose
// FAIL detection does not work. The driver is proved able to see a failure
// before any clean result from it is believed.
const planted = runDriverWithPlantedFailure();
if (planted.length === 0) {
  console.log('\nPOSITIVE CONTROL FAILED: a deliberately broken check was not '
    + 'reported, so a clean run below would be a meaningless zero.\n');
  fs.unlinkSync(DRIVER);
  process.exit(1);
}
console.log('  exit 0 — suite green, and the FAIL detector sees a planted '
  + 'failure (' + planted.length + ' check(s))');

function runDriverWithPlantedFailure() {
  const before = fs.readFileSync(DRIVER, 'utf8');
  writeMutation(DRIVER, before + eol
    + 'check(\'PLANTED CONTROL\', function () { throw new Error(\'planted\'); });' + eol);
  const out = runDriver();
  writeMutation(DRIVER, before);
  return failedChecks(out);
}

let survivors = 0;

for (const m of MUTANTS) {
  const from = m.from.split('\n').join(eol);
  const to = m.to.split('\n').join(eol);

  // Exactly once. A prose comment quoting the code would otherwise be mutated
  // instead of the code, and the harness would then report a real guard as
  // missing a defect it was never shown.
  const hits = original.split(from).length - 1;
  if (hits !== 1) {
    console.log('\n  SURVIVOR (NO-OP, anchor matched ' + hits + ' times, not 1) ' + m.name);
    survivors++;
    continue;
  }

  writeMutation(LIB, original.replace(from, to), { restoreTo: original });
  const out = runDriver();
  // Retried and read back: LIB is tracked source, and a restore write that
  // throws on a transient OneDrive lock would strand the mutant on disk.
  restoreFile(LIB, original);

  const dead = failedChecks(out);
  console.log('\n  ' + m.name);
  if (/DRIVER CRASHED/.test(out)) {
    console.log('    KILLED (CRASH — weaker evidence than a failure)');
  } else if (dead.length === 0) {
    console.log('    SURVIVOR — no check noticed');
    survivors++;
  } else {
    console.log('    KILLED by ' + dead.length + ' check(s):');
    dead.forEach((d) => console.log('      - ' + d));
  }
}

// Restoration is part of the measurement.
const restored = fs.readFileSync(LIB, 'utf8') === original;
if (!restored) restoreFile(LIB, original);
fs.unlinkSync(DRIVER);

console.log('\nsource restored byte-for-byte: ' + restored);
console.log(survivors === 0
  ? 'all ' + MUTANTS.length + ' mutants killed\n'
  : survivors + ' of ' + MUTANTS.length + ' SURVIVED\n');
process.exit(survivors === 0 && restored ? 0 : 1);
