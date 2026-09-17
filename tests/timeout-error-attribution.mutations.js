/**
 * Mutation harness for tests/timeout-error-attribution.js.
 *
 * A suite that passed 44/44 the first time it was run is not evidence of
 * anything. Each mutant below either restores the pre-5.4.10 behaviour or
 * breaks one of the two independent mechanisms, and the suite must reject
 * every one.
 *
 * Excluded from CI for the same reason as the other harnesses: it writes
 * defects into tracked source and reverts them, which CI must not do on every
 * push. Run it by hand when errors.js or the classifier changes:
 *
 *     npm run test:timeout-mutations
 *
 * Two mutants exist specifically because the design has REDUNDANT mechanisms,
 * and redundancy is what makes a test suite lie: `abort(reason)` and the
 * `timedOut` flag both produce a FrostTimeoutError, so breaking either one
 * alone leaves the observable behaviour intact. Mutants 5 and 6 break them
 * individually. Without the identity check in the modern arm ("the rejection
 * IS the object handed to abort()") mutant 5 would survive, and the
 * `abort(reason)` half would be shipped untested while looking covered.
 *
 * Lesson 60 is enforced structurally, not remembered: patterns are written
 * with plain \n and converted to the target file's line endings once, at apply
 * time. A pattern that matches nothing is reported as a SURVIVOR and never as
 * a pass.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ERRORS = path.join(__dirname, '..', 'public', 'js', 'frost', 'errors.js');
const VC = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const SUITE = path.join(__dirname, 'timeout-error-attribution.js');

const MUTANTS = [
  {
    name: 'name the timeout AbortError, restoring the collision (the whole point)',
    from: "this.name = 'FrostTimeoutError';",
    to: "this.name = 'AbortError';",
  },
  {
    name: 'blame the user again, as the browser default did',
    from: 'super(`Timed out after ${timeoutMs}ms: ${url}`);',
    to: "super('The user aborted a request.');",
  },
  {
    name: 'drop the endpoint from the message, blinding whoever debugs it',
    from: 'super(`Timed out after ${timeoutMs}ms: ${url}`);',
    to: 'super(`Timed out after ${timeoutMs}ms`);',
  },
  {
    name: 'translate EVERY AbortError, whether our deadline fired or not',
    from: 'if (timedOut && err && err.name === \'AbortError\') {',
    to: 'if (err && err.name === \'AbortError\') {',
  },
  {
    name: 'translate every error once the deadline fired, including network TypeErrors',
    from: 'if (timedOut && err && err.name === \'AbortError\') {',
    to: 'if (timedOut) {',
  },
  {
    name: 'MECHANISM 1 ONLY: abort with no reason, leaving the flag to cover it',
    from: 'controller.abort(new FrostTimeoutError(url, timeoutMs));',
    to: 'controller.abort();',
  },
  {
    name: 'MECHANISM 2 ONLY: never set the flag, leaving abort(reason) to cover it',
    from: '    timedOut = true;\n',
    to: '',
  },
  {
    name: 'remove the translation entirely, so a legacy engine leaks AbortError',
    edits: [
      { from: '      if (timedOut && err && err.name === \'AbortError\') {\n', to: '      if (false) {\n' },
    ],
  },
  {
    name: 'leak the timer instead of clearing it',
    from: '.finally(() => clearTimeout(timer));',
    to: ';',
  },
  {
    name: 'drop the no-AbortController fallback',
    from: '  if (typeof AbortController === \'undefined\') {\n    return fetchImpl(url, options);\n  }\n',
    to: '',
  },
  {
    name: 'never hand the signal to fetch, so the deadline cannot cancel anything',
    from: 'return fetchImpl(url, { ...options, signal: controller.signal })',
    to: 'return fetchImpl(url, { ...options })',
  },
  {
    name: 'VoiceController builds its own AbortController again',
    file: VC,
    from: '    return fetchWithDeadline(fetch, url, options, timeoutMs);',
    to: '    const controller = new AbortController();\n'
      + '    const timer = setTimeout(() => controller.abort(), timeoutMs);\n'
      + '    return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));',
  },
];

function runSuite() {
  try {
    const out = execFileSync(process.execPath, [SUITE], { encoding: 'utf8' });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status === undefined ? 'CRASH' : e.status, out: (e.stdout || '') + (e.stderr || '') };
  }
}

function failedCount(out) {
  const m = /(\d+) checks, (\d+) failed/.exec(out || '');
  return m ? Number(m[2]) : null;
}

console.log('\nMutation harness — timeout-error-attribution\n');
console.log('baseline ...');
const base = runSuite();
console.log('  exit ' + base.code + ' - ' + (/(\d+ checks, \d+ failed)/.exec(base.out) || ['(no summary)'])[0]);
if (base.code !== 0) {
  console.log('\nBASELINE IS NOT GREEN — nothing below would mean anything.\n');
  process.exit(1);
}

let survivors = 0;
const backups = new Map();

for (const m of MUTANTS) {
  const target = m.file || ERRORS;
  if (!backups.has(target)) backups.set(target, fs.readFileSync(target, 'utf8'));
  const before = fs.readFileSync(target, 'utf8');
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const edits = m.edits || [{ from: m.from, to: m.to }];

  let after = before;
  const unapplied = [];
  for (let i = 0; i < edits.length; i++) {
    const from = edits[i].from.split('\n').join(eol);
    const to = edits[i].to.split('\n').join(eol);
    const next = after.replace(from, to);
    if (next === after) unapplied.push(i);
    after = next;
  }

  if (unapplied.length || after === before) {
    console.log('  SURVIVOR (NO-OP, edit ' + unapplied.join(',') + ' never matched) ' + m.name);
    survivors++;
    continue;
  }

  writeMutation(target, after, { restoreTo: before });
  const res = runSuite();
  // Retried and read back: a restore write that throws on a transient
  // OneDrive lock would leave this mutant in the working tree.
  restoreFile(target, before);

  if (res.code === 0) {
    console.log('  SURVIVOR ' + m.name);
    survivors++;
  } else if (res.code === 'CRASH') {
    console.log('  KILLED (CRASH — weaker evidence than a failure) ' + m.name);
  } else {
    const n = failedCount(res.out);
    console.log('  KILLED   ' + m.name + '  [' + (n === null ? 'no summary' : n + ' failed') + ']');
  }
}

// Restoration is part of the measurement.
let restored = true;
for (const [file, content] of backups) {
  const now = fs.readFileSync(file, 'utf8');
  if (now !== content) { restored = false; restoreFile(file, content); }
}
console.log('\nsource restored byte-for-byte: ' + restored);
console.log(survivors === 0
  ? 'all ' + MUTANTS.length + ' mutants killed\n'
  : survivors + ' of ' + MUTANTS.length + ' SURVIVED\n');
process.exit(survivors === 0 && restored ? 0 : 1);
