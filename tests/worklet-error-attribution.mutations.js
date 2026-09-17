/**
 * Mutation harness for tests/worklet-error-attribution.js.
 *
 * A suite that has never failed is not evidence. Each mutant below restores a
 * plausible version of the defect a peer measured in production, or a plausible
 * over-correction, and the suite must reject every one.
 *
 * Excluded from CI for the same reason as the other harnesses: it writes
 * defects into tracked source and reverts them, which CI must not do on every
 * push. Run it by hand when _attachWorklet or the classifier changes:
 *
 *     npm run test:attribution-mutations
 *
 * Lesson 60 is enforced structurally here, not remembered: the working tree is
 * CRLF, so `\n` in a pattern silently matches nothing and the mutant becomes a
 * no-op. A no-op is reported as a SURVIVOR and never as a pass, because a
 * mutation that was never applied and a suite that is blind produce the same
 * verdict and only the byte comparison can separate them.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const WWD = path.join(__dirname, '..', 'public', 'js', 'frost', 'WakeWordDetector.js');
const SUITE = path.join(__dirname, 'worklet-error-attribution.js');

const original = fs.readFileSync(WWD, 'utf8');

// Patterns below are written with plain \n and converted to the target file's
// line endings at APPLY time, once. They must not be pre-converted here as
// well: a string already containing \r\n, split on \n and rejoined with \r\n,
// grows a second CR and matches nothing. That happened, and the per-edit no-op
// detector below is the only reason it was visible -- the whole-file byte
// comparison saw the mutant's other edit land and called it applied.

const MUTANTS = [
  {
    name: 'rethrow the raw error, losing attribution (the original defect)',
    from: 'throw new WakeWordSetupError(err);',
    to: 'throw err;',
  },
  {
    name: 'swallow the failure instead of rethrowing',
    from: 'throw new WakeWordSetupError(err);',
    to: 'console.warn(String(err));',
  },
  {
    name: 'give the wrapper a name inside the getUserMedia family',
    from: "this.name = 'WakeWordSetupError';",
    to: "this.name = 'AbortError';",
  },
  {
    name: 'drop the cause, blinding whoever has to debug it',
    from: 'this.cause = cause;',
    to: 'this.cause = undefined;',
  },
  {
    name: 'blur the wrapper message to a fixed literal, losing the cause detail',
    from: 'super(cause && cause.message ? cause.message : String(cause));',
    to: "super('wake word setup failed');",
  },
  {
    name: 'stringify the cause, prepending its name to the message',
    from: 'super(cause && cause.message ? cause.message : String(cause));',
    to: 'super(String(cause));',
  },
  {
    name: 'scope the catch to addModule only, leaving the rest unattributed',
    edits: [
      { from: 'throw new WakeWordSetupError(err);', to: 'throw err;' },
      {
        from: "addModule('/js/frost/wake-word-processor.js?v=1');",
        to: "addModule('/js/frost/wake-word-processor.js?v=1').catch(e => { throw new WakeWordSetupError(e); });",
      },
    ],
  },
  {
    name: 'set running before the graph is built, so a failure still claims listening',
    from: '    try {\n      await this.audioContext.audioWorklet.addModule',
    to: '    try {\n      this.running = true;\n      await this.audioContext.audioWorklet.addModule',
  },
  {
    name: 'classify the wrapper as a device error after all',
    file: path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'),
    from: "if (err.name === 'NotAllowedError' || err.name === 'SecurityError') return 'denied';",
    to: "if (err.name === 'WakeWordSetupError') return 'unavailable';\n  if (err.name === 'NotAllowedError' || err.name === 'SecurityError') return 'denied';",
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

console.log('\nMutation harness — worklet-error-attribution\n');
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
  const target = m.file || WWD;
  if (!backups.has(target)) backups.set(target, fs.readFileSync(target, 'utf8'));
  const before = fs.readFileSync(target, 'utf8');
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const edits = m.edits || [{ from: m.from, to: m.to }];

  let after = before;
  let unapplied = [];
  for (let i = 0; i < edits.length; i++) {
    const from = edits[i].from.split('\n').join(eol);
    const to = edits[i].to.split('\n').join(eol);
    const next = after.replace(from, to);
    // Lesson 60, per edit rather than per mutant: a multi-edit mutant where one
    // pattern silently missed still changes the file, so a whole-file byte
    // comparison would call it applied. The partial mutant is then a different
    // defect from the one named, and the verdict is about something nobody chose.
    if (next === after) unapplied.push(i);
    after = next;
  }

  if (unapplied.length) {
    console.log('  SURVIVOR (NO-OP, edit ' + unapplied.join(',') + ' never matched) ' + m.name);
    survivors++;
    continue;
  }

  // Lesson 60: a mutation that did not apply is not a pass.
  if (after === before) {
    console.log('  SURVIVOR (NO-OP, pattern never matched) ' + m.name);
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
