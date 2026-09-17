#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// Mutation control for tests/searxng-request-deadline.js.
//
// This harness has TWO targets, which the others do not: the bounded helper in
// lib/searxngSearch.js and the handler in server.js that has to actually call
// it. The split is the point. A perfect helper that nothing calls, and a
// perfect call site in front of a helper that does not bound anything, are
// both green if only one file is ever mutated -- and both ship the hang.
//
// Neither tracked file is touched. Copies live in os.tmpdir() and the suite is
// pointed at them through SEARXNG_DEADLINE_LIB_SRC and
// SEARXNG_DEADLINE_SERVER_SRC. Both md5s are checked before and after.
//
// A mutation whose anchor does not match is a SURVIVOR, never a pass.
// ---------------------------------------------------------------------------

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
// These writes land on COPIES under a temp dir, never on the tracked sources,
// so they use writeMutation (verify + retry, throw on failure) rather than
// restoreFile (verify + retry, then print `git checkout --` and exit).
const { writeMutation } = require('./helpers/restoreFile');

const SUITE = path.join(__dirname, 'searxng-request-deadline.js');
const LIB = path.join(__dirname, '..', 'lib', 'searxngSearch.js');
const SERVER = path.join(__dirname, '..', 'server.js');

let failures = 0;
function ok(cond, label, detail) {
  if (cond) { console.log('  \u2713 ' + label); return; }
  failures++;
  console.log('  \u2717 ' + label);
  if (detail) console.log('      ' + detail);
}

console.log('searxng-request-deadline.mutations');

const LIB_ORIGINAL = fs.readFileSync(LIB, 'utf8');
const SERVER_ORIGINAL = fs.readFileSync(SERVER, 'utf8');
const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
const LIB_BEFORE = md5(LIB);
const SERVER_BEFORE = md5(SERVER);

ok(!LIB_ORIGINAL.includes('\r\n') && !SERVER_ORIGINAL.includes('\r\n'),
  'both targets have LF line endings, so the multi-line anchors can match',
  'found CRLF -- check .gitattributes (* text=auto eol=lf) and re-checkout');

const MUTANTS = [
  {
    target: 'lib',
    name: 'THE SHIPPED BUG: no deadline on the upstream request at all',
    why: 'the socket, the upstream connection and the open Express response '
       + 'are held for as long as SearXNG holds them, with nobody waiting',
    from: '    timedOut = true;\n    controller.abort(searxngTimeoutError(url, timeoutMs));',
    to: '    timedOut = true;',
  },
  {
    target: 'lib',
    name: 'disarm the deadline when the HEADERS arrive',
    why: 'the narrower half of the same defect. An overloaded aggregator '
       + 'answers 200 quickly and produces results slowly, so this is the '
       + 'LIKELIER hang, and it survives a guard that stops at the status line',
    from: '    const data = await resp.json();\n    return { ok: true, results: normaliseResults(data) };',
    to: '    clearTimer(timer);\n    const data = await resp.json();\n    return { ok: true, results: normaliseResults(data) };',
  },
  {
    target: 'lib',
    name: 'send the request without a signal',
    why: 'without a signal the deadline can only stop WAITING for the reply. '
       + 'It cannot end the request, so the connection leaks for the full '
       + 'length of the hang and the "fix" is a stopwatch, not a guard',
    from: '    const resp = await doFetch(url, { signal: controller.signal });',
    to: '    const resp = await doFetch(url);',
  },
  {
    target: 'lib',
    name: 'report an expired deadline as an unreachable backend',
    why: 'A TIMEOUT IS NOT EVIDENCE OF FAILURE. A REFUSED CONNECTION IS. '
       + '"Cannot reach SearXNG" sends the owner to debug a dead backend',
    from: "    if (timedOut) return { ok: false, reason: 'timeout', timeoutMs };",
    to: "    if (timedOut) return { ok: false, reason: 'unreachable', timeoutMs };",
  },
  {
    target: 'lib',
    name: 'relabel every transport failure a timeout',
    why: 'the mirror-image lie: inventing a deadline expiry that never '
       + 'happened, which hides a genuinely dead SearXNG behind "it was slow"',
    from: '    if (timedOut) return',
    to: '    if (true) return',
  },
  {
    target: 'lib',
    name: 'tighten the deadline to 1ms',
    why: 'THE TRAP. Every hang is bounded and /api/ai/search becomes incapable '
       + 'of returning a result, while still answering promptly',
    from: 'const SEARXNG_TIMEOUT_MS = 8000;',
    to: 'const SEARXNG_TIMEOUT_MS = 1;',
  },
  {
    target: 'lib',
    name: 'drop the cap on the number of results forwarded',
    why: 'the client injects every forwarded result into chatHistory, so an '
       + 'uncapped result count is an uncapped context cost -- the per-search '
       + 'ceiling the bounding pass is measured against stops existing',
    from: '  return results.slice(0, MAX_RESULTS).map((r) => ({',
    to: '  return results.slice(0).map((r) => ({',
  },
  {
    target: 'lib',
    name: 'drop the cap on each result\'s content',
    why: 'same ceiling, the other dimension. A page with 40KB of body text '
       + 'becomes 40KB of permanently resent context',
    from: "    content: String((r && r.content) || '').slice(0, MAX_CONTENT_CHARS),",
    to: "    content: String((r && r.content) || ''),",
  },
  {
    target: 'server',
    name: 'bypass the bounded helper with a bare fetch in the handler',
    why: 'THE SPLIT THAT MATTERS. The helper stays perfect and unused; every '
       + 'assertion about the helper still passes and the endpoint still hangs',
    from: '  const outcome = await searchSearxng({ baseUrl: getSearxngBase(), query });',
    to: "  const r = await fetch(getSearxngBase() + '/search?q=' + encodeURIComponent(query));\n"
      + "  const outcome = r.ok ? { ok: true, results: (await r.json()).results.slice(0, 5) } : { ok: false, reason: 'http' };",
  },
  {
    target: 'server',
    name: 'collapse the timeout back onto the unreachable status',
    why: 'the distinction is only real if it survives the handler that maps it '
       + 'onto a status code',
    from: "    return res.status(504).json({ error: 'SearXNG timed out', timeoutMs: outcome.timeoutMs });",
    to: "    return res.status(502).json({ error: 'Cannot reach SearXNG' });",
  },
];

// ---------------------------------------------------------------------------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srd-mut-'));
const libCopy = path.join(tmpDir, 'searxngSearch.js');
const serverCopy = path.join(tmpDir, 'server.js');
let killed = 0;

function runSuite() {
  return spawnSync(process.execPath, [SUITE], {
    env: Object.assign({}, process.env, {
      SEARXNG_DEADLINE_LIB_SRC: libCopy,
      SEARXNG_DEADLINE_SERVER_SRC: serverCopy,
    }),
    encoding: 'utf8',
  });
}

for (const m of MUTANTS) {
  const original = m.target === 'lib' ? LIB_ORIGINAL : SERVER_ORIGINAL;
  const idx = original.indexOf(m.from);
  if (idx === -1) {
    ok(false, 'SURVIVOR (anchor did not match): ' + m.name,
      'the mutation was never applied, so the suite passing proves NOTHING. '
      + 'The anchor has drifted from ' + m.target + ' -- update it rather than '
      + 'deleting this mutant.');
    continue;
  }
  if (original.indexOf(m.from, idx + 1) !== -1) {
    ok(false, 'AMBIGUOUS anchor: ' + m.name,
      'matches more than once, so which site was mutated is not knowable');
    continue;
  }

  const mutated = original.slice(0, idx) + m.to + original.slice(idx + m.from.length);
  writeMutation(libCopy, m.target === 'lib' ? mutated : LIB_ORIGINAL);
  writeMutation(serverCopy, m.target === 'server' ? mutated : SERVER_ORIGINAL);

  const run = runSuite();
  const died = run.status !== 0;
  if (died) killed++;
  const deadChecks = String(run.stdout || '').split('\n')
    .filter((l) => l.includes('\u2717'))
    .map((l) => l.replace(/^\s*\u2717\s*/, '').trim());
  ok(died, 'killed [' + m.target + ']: ' + m.name,
    died ? undefined : 'the suite PASSED against this defect. ' + m.why);
  if (died) {
    for (const c of deadChecks) console.log('        \u2020 ' + c);
  }
}

ok(killed === MUTANTS.length,
  `all ${MUTANTS.length} mutants killed`,
  `${MUTANTS.length - killed} survived`);

{
  writeMutation(libCopy, LIB_ORIGINAL);
  writeMutation(serverCopy, SERVER_ORIGINAL);
  const run = runSuite();
  ok(run.status === 0,
    'control: the suite PASSES against the unmutated copies',
    'every kill above is meaningless if the suite is red on clean source:\n      '
    + String(run.stdout || '').split('\n').filter((l) => l.includes('\u2717')).join('\n      '));
}

fs.rmSync(tmpDir, { recursive: true, force: true });

ok(md5(LIB) === LIB_BEFORE,
  'lib/searxngSearch.js is byte-for-byte unchanged by this harness',
  `md5 ${LIB_BEFORE} -> ${md5(LIB)}`);
ok(md5(SERVER) === SERVER_BEFORE,
  'server.js is byte-for-byte unchanged by this harness',
  `md5 ${SERVER_BEFORE} -> ${md5(SERVER)}`);

console.log(`\nmutants ${killed}/${MUTANTS.length} killed   failed ${failures}`);
if (failures) process.exit(1);
console.log('searxng-request-deadline.mutations: all checks passed');
