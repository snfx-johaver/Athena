// Kometa log statistics, asserted against REAL log output.
//
// This file exists because the first version of lib/kometaLog.js was tested
// entirely against fixtures I invented, and the fixtures encoded exactly the
// same misunderstanding as the code. Both assumed a line looked like:
//
//   [2024-05-01 05:00:01] |  ERROR   | Could not connect
//
// Kometa actually writes:
//
//   [2026-08-31 05:00:56,929] [overlays.py:531]   [ERROR]    | Plex Error: ... |
//
// Two differences, both load-bearing. The timestamp carries comma-milliseconds,
// so a pattern requiring ']' immediately after the seconds matches nothing. And
// the level is its own bracketed column BEFORE the pipe, so every rule looking
// for the level INSIDE the pipes matches nothing either.
//
// The result passed 185 assertions while being wrong about every number it
// reported. Measured against the real 6,117-line meta.log: 18 errors reported
// against 2 real, 0 warnings against 60 real, an empty "last activity" card,
// and 293 collections against 7. A green suite that confirms the code against
// its own assumptions is not evidence -- both the working and the broken
// hypothesis predicted those 185 ticks.
//
// So the fixtures here are not invented. They are byte-identical excerpts of
// real NAS output, copied into tests/fixtures/ rather than retyped into JS
// string literals, because the banner contains ASCII art full of backslashes
// and a mistyped '\ ' escape would silently corrupt the evidence.
//
// Two excerpts, deliberately:
//
//   - kometa-fullrun-excerpt.log   a scheduled 05:00 run that builds collections
//   - kometa-meta-excerpt.log      an overlays-only run that builds NONE
//
// The second one matters more than it looks. A collection rule that is entirely
// broken and a collection rule that is working correctly both report zero on an
// overlays-only run. Reviewing this module against that log alone produced a
// confident and wrong diagnosis. Only the pair can tell the two apart, so every
// collection assertion below is made twice: an exact set on the full run, and an
// exact zero on the overlays-only run.
//
// Every stat is pinned to an exact expected value rather than a plausible range.
// The assertion this replaces was `collections >= 2`, which passed both before
// and after the bug was fixed and therefore never said anything at all.
//
// Run: node tests/kometa-log.js

const fs = require('fs');
const path = require('path');

const log = require('../lib/kometaLog');

let pass = 0, fail = 0;

function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? '\n      ' + detail : ''}`); }
}

function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`); }
}

function same(actual, expected, name) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${b}\n      actual   ${a}`); }
}

const FIXTURE_DIR = path.join(__dirname, 'fixtures');

function loadFixture(name) {
  const text = fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');
  return text.split(/\r?\n/).filter((l) => l.length > 0);
}

function kindCounts(kinds) {
  const counts = { s: 0, e: 0, w: 0, o: 0, i: 0 };
  for (const k of kinds) counts[k]++;
  return counts;
}

function collectionNames(lines) {
  const acc = log.createStats();
  for (const line of lines) log.accumulateLine(acc, line);
  return [...acc.collections];
}

console.log('\nkometa log statistics, against real Kometa output\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Layer 1 -- the fixtures really are the shape this module claims to parse.
//
// If someone regenerates these files from a different Kometa version and the
// shape moves, every number below becomes meaningless. Assert the shape first,
// so that failure is reported as "the fixture changed" and not as twenty
// confusing arithmetic failures.
// ---------------------------------------------------------------------------

const FULL = loadFixture('kometa-fullrun-excerpt.log');
const OVERLAYS = loadFixture('kometa-meta-excerpt.log');

eq(FULL.length, 39, 'the full-run excerpt is the expected length');
eq(OVERLAYS.length, 36, 'the overlays-only excerpt is the expected length');

const REAL_LINE_RE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}\] \[[^\]]+\]\s+\[[A-Z]+\]\s+\|/;
ok(FULL.every((l) => REAL_LINE_RE.test(l)),
  'every full-run line has the real five-column shape: [ts,ms] [src] [LEVEL] |',
  'the fixture is not real Kometa output, so nothing below is evidence');
ok(OVERLAYS.every((l) => REAL_LINE_RE.test(l)),
  'every overlays-only line has the real five-column shape');

ok(FULL.some((l) => /\d{2}:\d{2}:\d{2},\d{3}\]/.test(l)),
  'the timestamps really do carry comma-milliseconds',
  'without the milliseconds this fixture cannot catch the timestamp bug');
ok(!FULL.some((l) => /\|\s*(ERROR|WARNING)\s*\|/.test(l)),
  'the level is NEVER found between two pipes in real output',
  'the original rules looked for it there, which is why they matched nothing');

// ---------------------------------------------------------------------------
// Layer 2 -- errors and warnings come from the bracketed level column.
//
// Ground truth, counted by hand from the excerpts. The old rules reported 18
// errors and 0 warnings on the full meta.log; the real figures were 2 and 60.
// The single cause is a WARNING line whose message reads "Plex Error: No Items
// found in Plex" -- the old loose clause counted any line containing "error"
// as an error, so warnings were both under-counted and re-counted as errors.
// ---------------------------------------------------------------------------

const full = log.analyze(FULL);
const overlays = log.analyze(OVERLAYS);

eq(full.stats.errors, 3, 'the full run reports exactly its three [ERROR] lines');
eq(full.stats.warnings, 3, 'the full run reports exactly its three [WARNING] lines');
eq(overlays.stats.errors, 2, 'the overlays run reports exactly its two [ERROR] lines');
eq(overlays.stats.warnings, 4, 'the overlays run reports exactly its four [WARNING] lines');

// The specific line that broke the original. It is a WARNING whose message
// contains the word "Error"; it must be counted once, as a warning.
const PLEX = OVERLAYS.find((l) => /\[WARNING\]/.test(l) && /Plex Error/.test(l));
ok(PLEX, 'the fixture contains a WARNING line whose message says "Plex Error"',
  'without this line the regression cannot be detected at all');
eq(log.classifyLine(PLEX), 'warning',
  'a WARNING line reading "Plex Error: ..." is a warning, not an error');

const REAL_ERROR = FULL.find((l) => /\[ERROR\]/.test(l));
eq(log.classifyLine(REAL_ERROR), 'error', 'an [ERROR] line is an error');

// Cross-check the totals against the fixture itself rather than against my
// arithmetic, so a re-generated fixture stays self-consistent.
eq(full.stats.errors, FULL.filter((l) => /\[(ERROR|CRITICAL)\]/.test(l)).length,
  'the error count equals the number of [ERROR]/[CRITICAL] lines in the file');
eq(full.stats.warnings, FULL.filter((l) => /\[WARNING\]/.test(l)).length,
  'the warning count equals the number of [WARNING] lines in the file');
eq(overlays.stats.warnings, OVERLAYS.filter((l) => /\[WARNING\]/.test(l)).length,
  'the same identity holds on the overlays-only run');

// ---------------------------------------------------------------------------
// Layer 3 -- last activity, the card that rendered empty.
// ---------------------------------------------------------------------------

eq(overlays.stats.lastActivity, '2026-08-31 11:28:50',
  'last activity is read from a real comma-millisecond timestamp');
eq(full.stats.lastActivity, '2026-08-31 05:02:29',
  'last activity on the full run is its final timestamp');
ok(overlays.stats.lastActivity !== '', 'last activity is never blank on a real log',
  'the ported pattern required "]" straight after the seconds and matched 0 of 6117 lines');

// The final line of the full run is a banner rule with a timestamp prefix; the
// value must come from that prefix and not from the "Start Time: 05:00:33" text
// earlier in the run, which is a different clock reading in a different order.
ok(!/05:00:33/.test(full.stats.lastActivity),
  'last activity is the LAST timestamp, not the first one encountered');

// ---------------------------------------------------------------------------
// Layer 4 -- collections. Asserted on both run types, because zero is the
// correct answer on one of them and the broken answer on the other.
// ---------------------------------------------------------------------------

// "MovieCustom-Separators" is deliberately ABSENT from this list, and that is a
// fix rather than a regression. The fixture line announcing it is
//
//   [kometa.py:1163] | Running MovieCustom-Separators Collection File |
//
// which Kometa emits for a collection FILE -- a YAML document that DEFINES
// collections -- not for a collection. The old rule's non-greedy `(.+?)`
// swallowed "Collection File" as though it were "Collection", so a file was
// counted and drawn beside the collections it defines. A file holds no items
// and is not a thing Kometa builds, so it inflated this count by one and put a
// constellation in the galaxy for something that cannot have a size.
//
// Both real collection-file lines and real collection lines are present in the
// fixture, so this list is a positive control for the fix in both directions:
// it proves the five real collections still parse AND that the file no longer
// does.
same(collectionNames(FULL), [
  'Audio Language Collections',
  'Resolution Collections',
  'Special Collections',
  'Franchise Collections',
  'Favourite Actor Collections',
], 'the full run yields exactly the collections Kometa announced, in order');

eq(full.stats.collections, 5, 'the full run counts five distinct collections');

// The negative half, stated explicitly rather than left implied by absence
// above -- an assertion that something is missing from a list passes just as
// happily when the parser returns nothing at all.
ok(!collectionNames(FULL).includes('MovieCustom-Separators'),
  'a "Collection File" announcement is NOT counted as a collection');
ok(FULL.some((l) => /Running MovieCustom-Separators Collection File/.test(l)),
  'POSITIVE CONTROL: the fixture really does contain that Collection File line, ' +
  'so the assertion above is judging a line that exists');

same(collectionNames(OVERLAYS), [],
  'an overlays-only run yields NO collections, because it builds none');
eq(overlays.stats.collections, 0,
  'zero on an overlays-only run is the correct answer, not a broken rule');

// The garbage the deleted fallback used to produce. Each of these is a real
// line from the startup banner that was being counted as a collection.
for (const junk of ['Version: 2.4.8 (Docker: master)', 'Total Memory: 62 GB', 'Starting 05:00 Run']) {
  ok(!collectionNames(FULL).some((c) => c.includes(junk.split(':')[0])),
    `banner text "${junk}" is not counted as a collection`,
    'the centred-banner fallback produced 643 of these on a single run');
}

// A collection announced but never finished still counts: an interrupted run
// is precisely when the card is worth reading.
same(collectionNames(['[2026-08-31 05:00:42,621] [kometa.py:1271] [INFO] |==== Running Favourite Actor Collections Collection ====|']),
  ['Favourite Actor Collections'],
  'a collection that started but never finished is still counted');

// ---------------------------------------------------------------------------
// Layer 5 -- section banners. The ported rule was anchored at start-of-line
// and matched 0 real lines, so banner colouring was dead code that no
// assertion noticed.
// ---------------------------------------------------------------------------

const fullKinds = kindCounts(full.kinds);
const overlayKinds = kindCounts(overlays.kinds);

eq(fullKinds.s, 7, 'the full run finds its seven banner rules');
eq(overlayKinds.s, 4, 'the overlays run finds its four banner rules');
ok(fullKinds.s > 0 && overlayKinds.s > 0,
  'the section rule fires on real output at all',
  'anchored at ^ it matched nothing, because every line starts with a timestamp');

const BANNER = FULL.find((l) => /\|=+\|?$/.test(l));
eq(log.classifyLine(BANNER), 'section', 'a real banner rule classifies as a section');

// A banner that is ALSO a collection announcement is both: coloured as a
// section, and counted as a collection.
const RUNNING_BANNER = FULL.find((l) => /=== Running .* Collection ===/.test(l));
ok(RUNNING_BANNER, 'the fixture contains a "===  Running X Collection  ===" banner');
eq(log.classifyLine(RUNNING_BANNER), 'section', 'a running-collection banner is coloured as a section');
ok(collectionNames([RUNNING_BANNER]).length === 1,
  'and is still counted as a collection despite being a banner');

// Tightened from the original's `=+` so an ordinary message cannot be mistaken
// for a rule.
eq(log.classifyLine('[2026-08-31 05:00:42,505] [kometa.py:1163] [INFO] | a = b |'), 'info',
  'a single "=" in a message is not a banner rule');

// ---------------------------------------------------------------------------
// Layer 6 -- run status, over whole real files.
// ---------------------------------------------------------------------------

eq(full.stats.status, 'Finished (errors)',
  'a real run that finished WITH errors reports the third state');
eq(overlays.stats.status, 'Finished (errors)',
  'the overlays run also finished with errors');

const cleanFull = FULL.filter((l) => !/\[(ERROR|CRITICAL)\]/.test(l));
eq(log.analyze(cleanFull).stats.status, 'Finished',
  'the same run with its error lines removed reports plain Finished');
ok(log.analyze(cleanFull).stats.errors === 0,
  'and reports no errors, so the status is not merely cosmetic');

const startedOnly = FULL.filter((l) => !/Finished/.test(l));
eq(log.analyze(startedOnly).stats.status, 'Running',
  'a run with a start banner and no finish reports Running');

eq(log.analyze([]).stats.status, 'Unknown',
  'an empty log reports Unknown rather than a false Finished');
same(log.analyze([]).lines, [], 'an empty log yields an empty tail');

// "Start Time: 05:00:33 2026-08-31   Finished: 05:02:29 ...   Run Time: 0:01:55"
// is a summary row, not a run boundary. It says "Finished:" with a colon, so it
// must not be mistaken for the "Finished 05:00 Run" line.
const SUMMARY = FULL.find((l) => /Start Time:/.test(l));
ok(SUMMARY, 'the fixture contains the run-summary row');
eq(log.analyze([SUMMARY]).stats.status, 'Unknown',
  'the "Finished:" summary row alone does not mark a run as finished');

// ---------------------------------------------------------------------------
// Layer 7 -- classification of the older pipe-delimited shape.
//
// Kept as a fallback for lines with no level column. These assertions moved
// here from tests/kometa-people.js unchanged; they still hold.
// ---------------------------------------------------------------------------

eq(log.classifyLine('[2024-05-01 05:00:01] |  ERROR   | Could not connect'), 'error',
  'a level between pipes still classifies as an error when there is no level column');
eq(log.classifyLine('[2024-05-01 05:00:01] | CRITICAL | Plex unreachable'), 'error',
  'CRITICAL between pipes still classifies as an error');
eq(log.classifyLine('[2024-05-01 05:00:01] | WARNING  | No items found'), 'warning',
  'WARNING between pipes still classifies as a warning');
eq(log.classifyLine('[2024-05-01 05:00:02] |  INFO    | Connection Successful'), 'ok',
  'a table row reporting success classifies as ok');
eq(log.classifyLine('  File "kometa.py", line 22, in error_handler'), 'info',
  'a traceback line containing "error" but no table column is NOT an error');
eq(log.classifyLine('Errors are handled downstream'), 'info',
  'prose containing "error" without a table column is not an error');
eq(log.classifyLine('[2024-05-01 05:00:01] |  INFO    | Loading config'), 'info',
  'an ordinary info row is info');

// The clause that caused the over-count, asserted as absent. A line that merely
// mentions "error" in its message, with a pipe present, is NOT an error.
eq(log.classifyLine('[2026-08-31 05:00:34,078] [util.py:567] [INFO] | Retrying after error |'), 'info',
  'an INFO line whose message mentions "error" is not counted as an error');
eq(log.classifyLine('[2026-08-31 05:00:34,078] [util.py:567] [WARNING] | Plex Error: none |'), 'warning',
  'a WARNING line whose message mentions "Error" is counted once, as a warning');

// ---------------------------------------------------------------------------
// Layer 8 -- the tail, and the parallel kinds array.
// ---------------------------------------------------------------------------

eq(full.stats.totalLines, FULL.length, 'statistics cover every line, not just the tail');
eq(full.lines.length, FULL.length, 'a short log is returned whole');
eq(full.kinds.length, full.lines.length, 'the kinds array is exactly parallel to the lines array');

const errIdx = full.lines.findIndex((l) => /\[ERROR\]/.test(l));
eq(full.kinds[errIdx], 'e', 'the kind code lines up with the line it describes');

const BIG = Array.from({ length: 5000 }, (_, i) =>
  `[2026-08-31 05:00:00,000] [kometa.py:1] [INFO]     | line ${i} |`);
const tailed = log.analyze(BIG, 100);
eq(tailed.lines.length, 100, 'only the requested tail is returned');
eq(tailed.lines[99], BIG[4999], 'the tail ends at the END of the file');
eq(tailed.lines[0], BIG[4900], 'the tail starts exactly `tail` lines from the end');
eq(tailed.stats.totalLines, 5000, 'the statistics still cover the whole file, not just the tail');
eq(log.analyze(BIG, 1e9).lines.length, Math.min(5000, log.MAX_TAIL_LINES),
  'an enormous tail request cannot force the whole file into memory');

// ---------------------------------------------------------------------------
// Layer 9 -- the log filename allowlist. Moved verbatim from
// tests/kometa-people.js, which is where it originally landed.
// ---------------------------------------------------------------------------

eq(log.isValidLogName('meta.log'), true, 'meta.log is served');
eq(log.isValidLogName('meta-1.log'), true, 'a rotated meta-1.log is served');
eq(log.isValidLogName('meta-9.log'), true, 'a rotated meta-9.log is served');

// --- SECURITY: an allowlist on the INPUT, not a prefix check on the output of
// path.join. Everything below must be refused before a path is ever built. ---
for (const bad of [
  '../server.js', '../../etc/passwd', 'meta.log/../../server.js', './meta.log',
  '/etc/passwd', 'C:\\Windows\\win.ini', '\\\\server\\share\\meta.log',
  'meta.log\u0000.png', 'meta.log ', ' meta.log', 'META.LOG', 'meta.LOG',
  'meta.log.bak', 'metaxlog', 'meta-.log', 'meta-a.log', 'other.log', '',
  'meta.log\n', 'meta%2e%2e.log', '..%2fmeta.log', 'meta-1.log.gz',
]) {
  eq(log.isValidLogName(bad), false, `a log name is refused: ${JSON.stringify(bad)}`);
}
eq(log.isValidLogName(null), false, 'a null log name is refused');
eq(log.isValidLogName(undefined), false, 'an undefined log name is refused');
eq(log.isValidLogName(['meta.log']), false, 'an array log name is refused -- Express gives arrays for repeated params');

eq(log.clampTail(50), 50, 'a small tail request is honoured');
eq(log.clampTail(1e9), log.MAX_TAIL_LINES, 'an enormous tail request is clamped to the cap');
eq(log.clampTail(0), log.DEFAULT_TAIL_LINES, 'a zero tail falls back to the default');
eq(log.clampTail(-5), log.DEFAULT_TAIL_LINES, 'a negative tail falls back to the default');
eq(log.clampTail('abc'), log.DEFAULT_TAIL_LINES, 'a non-numeric tail falls back to the default');

for (const filter of ['all', 'error', 'warning', 'issues', 'collections']) {
  const view = log.createLogView(800, filter);
  for (const line of FULL) view.push(line);
  const result = view.finish();
  same(result.stats, full.stats, filter + ' keeps full-file statistics');
  eq(result.filter, filter, filter + ' reports the applied filter');
  eq(result.lines.length, result.kinds.length, filter + ' keeps line classifications aligned');
  eq(result.lines.length, result.lineNumbers.length, filter + ' keeps original line numbers');
  if (filter === 'error') eq(result.matchedLines, full.stats.errors, 'Errors matches the exact error stat');
  if (filter === 'warning') {
    eq(result.matchedLines, full.stats.warnings, 'Warnings matches the exact warning stat');
    ok(result.lines.every(line => log.classifyLine(line) === 'warning'), 'Warning text mentioning Error does not leak into Errors');
  }
  if (filter === 'issues') eq(result.matchedLines, full.stats.errors + full.stats.warnings,
    'Finished (errors) shows errors and warnings together');
  if (filter === 'collections') {
    ok(result.lines.every(line => /(?:Running|Finished) .+ Collection\b(?! File)/.test(line)),
      'Collections selects collection activity, not collection-file headings');
  }
}
const oldError = log.createLogView(2, 'error');
oldError.push(REAL_ERROR);
for (let index = 0; index < 2100; index++) oldError.push('[INFO] | Recent ordinary activity |');
eq(oldError.finish().matchedLines, 1, 'Filtering searches the entire log, beyond the unfiltered tail');
same(oldError.finish().lineNumbers, [1], 'A matching line retains its original line number');
const bounded = log.createLogView(2, 'warning');
for (let index = 0; index < 5; index++) bounded.push(PLEX);
eq(bounded.finish().lines.length, 2, 'Filtered output remains bounded');
eq(bounded.finish().matchedLines, 5, 'Filtered truncation is explicit');
same(bounded.finish().lineNumbers, [4, 5], 'Filtered output stays chronological');
for (const invalid of ['', 'ERROR', 'all,error', ['error'], null]) {
  eq(log.isLogFilter(invalid), false, 'Invalid filter is refused: ' + JSON.stringify(invalid));
}

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
