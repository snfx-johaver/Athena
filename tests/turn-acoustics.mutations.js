/**
 * Mutation harness for the turn-acoustics record.
 *
 * WHY THIS FILE EXISTS
 *
 * The defect it guards was found in PRODUCTION, not in review, and it was
 * invisible to a green suite for the usual reason: the broken behaviour was an
 * ABSENCE. Seven real turns were captured the first time anyone spoke to Frost.
 * Six were Whisper silence fabrications -- "Thank you.", "Thank you for
 * watching.", the YouTube-subtitle residue Whisper emits on quiet audio -- and
 * the hallucination gate dropped all six. Good. But every one of those six
 * logged `client: null`.
 *
 * `peak` is accumulated OUTSIDE the `maxAmplitude > 25` guard, uniquely among
 * the acoustic fields, precisely so it survives a silent turn. The payload
 * assignment then nulled the entire object when no frame crossed that
 * threshold, so the one field engineered to survive silence was destroyed by
 * silence. The six rows that most needed a room measurement are the six that
 * have none, and it is not recoverable -- we cannot now say whether they were
 * digital silence, a quiet room, or a television.
 *
 * TWO PROPERTIES, AND THE SECOND IS WORSE
 *
 * 1. A measured zero was transmitted as an absence. `client: null` meant both
 *    "I watched the whole turn and nothing crossed threshold" -- a positive
 *    finding -- and "I did not measure". One value for a result and for its
 *    absence.
 *
 * 2. The instrument went blind at its own design boundary. A threshold of 25 on
 *    a 0..127 range is ~20% of full scale. A smart speaker across the room is
 *    real speech, transcribed happily, that may never cross it. A loud near
 *    source always reported; a quiet far source reported nothing. Sensitivity
 *    fell to zero as distance rose, and distance is the only question this
 *    measurement exists to answer.
 *
 * THE MUTANT THAT MATTERS is 1. If it survives, this file is decoration.
 * Mutants 5 and 6 are close behind: they do not restore the old bug, they make
 * a STRICTLY WORSE one, and they are the mutants the source-level checks were
 * initially blind to. The fix is gated on a counter, so deleting the counter's
 * increment -- or letting it drift inside the loudness guard -- nulls every
 * payload while the guard, the peak and the count all still read correctly at
 * their own sites. That gap was found by running this harness, which is the
 * entire argument for having it.
 *
 * Excluded from CI, like the other harnesses: it writes defects into tracked
 * source and reverts them, which must not happen on every push.
 *
 *     node tests/turn-acoustics.mutations.js
 *
 * A pattern that matches nothing is reported as a SURVIVOR, never as a pass.
 * A mutation that silently fails to apply is a test that silently passes.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const VC = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const LIB = path.join(__dirname, '..', 'lib', 'turnAcoustics.js');
const SUITES = [
  path.join(__dirname, 'voice-far-field-instrumentation.js'),
  path.join(__dirname, 'turn-acoustics.js'),
];

const MUTANTS = [
  // --- 1. the defect exactly as it shipped ----------------------------------
  {
    name: 'THE BUG: gate the payload on loud frames, discarding peak on silence',
    file: VC,
    from: 'this._turnAcoustics = acoustics.polls > 0 ? {',
    to: 'this._turnAcoustics = acoustics.frames > 0 ? {',
  },
  // --- 2-4. erode the fields that must be unconditional ---------------------
  {
    name: 'make peak conditional, so it vanishes on the turns that need it most',
    file: VC,
    from: '          peak: acoustics.peak,\n',
    to: '          peak: acoustics.frames > 0 ? acoustics.peak : null,\n',
  },
  {
    name: 'make the loud-frame count conditional, so a measured zero reads as absent',
    file: VC,
    from: '          loudFrames: acoustics.frames,\n',
    to: '          loudFrames: acoustics.frames > 0 ? acoustics.frames : null,\n',
  },
  {
    name: 'drop meanLevel\'s zero-guard, putting NaN in the corpus as a reading',
    file: VC,
    from: '          meanLevel: acoustics.frames > 0\n            ? Math.round(acoustics.sumLevel / acoustics.frames)\n            : null,\n',
    to: '          meanLevel: Math.round(acoustics.sumLevel / acoustics.frames),\n',
  },
  // --- 5-6. break the counter the whole fix now hangs on --------------------
  //
  // Neither restores the old bug. Both make a strictly worse one -- the payload
  // becomes null on EVERY turn, silent or not -- while the guard, the peak and
  // the count all still read correctly at their own sites. The source checks
  // were blind to both until this harness ran.
  {
    name: 'STRICTLY WORSE: stop incrementing polls, nulling every payload forever',
    file: VC,
    from: '        acoustics.polls += 1;\n',
    to: '',
  },
  {
    name: 'STRICTLY WORSE: move the poll counter inside the loudness guard',
    file: VC,
    edits: [
      { from: '        acoustics.polls += 1;\n', to: '' },
      { from: '          acoustics.frames += 1;\n', to: '          acoustics.frames += 1;\n          acoustics.polls += 1;\n' },
    ],
  },
  // --- 7-8. the durable corpus is the server's, not the browser's -----------
  {
    name: 'drop loudFrames at the sanitiser, so it never reaches the durable log',
    file: LIB,
    from: '    loudFrames: coerceCount(raw.loudFrames),\n',
    to: '',
  },
  {
    name: 'drop polls at the sanitiser, hiding the zero/absent distinction again',
    file: LIB,
    from: '    polls: coerceCount(raw.polls),\n',
    to: '',
  },
  // --- 9-11. the coercions that decide whether zero is a value --------------
  {
    name: 'treat a zero count as missing, restoring the defect one layer down',
    file: LIB,
    from: '  if (value < 0 || value > MAX_POLLS) return null;',
    to: '  if (value <= 0 || value > MAX_POLLS) return null;',
  },
  {
    name: 'treat a falsy level as missing, so digital silence reads as no measurement',
    file: LIB,
    from: '  if (typeof value !== \'number\' || !Number.isFinite(value)) return null;\n  if (value < 0 || value > max) return null;',
    to: '  if (!value || typeof value !== \'number\' || !Number.isFinite(value)) return null;\n  if (value < 0 || value > max) return null;',
  },
  {
    name: 'round a fractional count instead of rejecting it',
    file: LIB,
    from: '  if (typeof value !== \'number\' || !Number.isInteger(value)) return null;',
    to: '  if (typeof value !== \'number\' || !Number.isFinite(value)) return null;\n  value = Math.round(value);',
  },
  // --- 12. the server-side shape of the same bug ---------------------------
  {
    name: 'discard the record when nothing was loud, re-creating the bug at the sanitiser',
    file: LIB,
    from: '  if (out.peak === null && out.meanLevel === null && out.tilt === null) return null;',
    to: '  if (out.loudFrames === 0) return null;\n  if (out.peak === null && out.meanLevel === null && out.tilt === null) return null;',
  },
];

function runSuites() {
  const outs = [];
  for (const suite of SUITES) {
    try {
      outs.push(execFileSync(process.execPath, [suite], { encoding: 'utf8' }));
    } catch (e) {
      return { code: e.status === undefined ? 'CRASH' : e.status, out: outs.join('') + (e.stdout || '') + (e.stderr || '') };
    }
  }
  return { code: 0, out: outs.join('') };
}

console.log('\nMutation harness — turn acoustics\n');
console.log('baseline ...');
const base = runSuites();
if (base.code !== 0) {
  console.log('  exit ' + base.code);
  console.log('\nBASELINE IS NOT GREEN — nothing below would mean anything.\n');
  process.exit(1);
}
console.log('  exit 0 — both suites green');

let survivors = 0;
const backups = new Map();

for (const m of MUTANTS) {
  const target = m.file;
  if (!backups.has(target)) backups.set(target, fs.readFileSync(target, 'utf8'));
  const before = fs.readFileSync(target, 'utf8');

  // A mixed file makes every multi-line anchor silently unmatchable, and eight
  // mutants then report NO-OP at once for what looks like eight stale anchors.
  // .gitattributes already decided (`* text=auto eol=lf`), so mixed means an
  // editor wrote the wrong ending -- refuse rather than guess.
  const nCrlf = (before.match(/\r\n/g) || []).length;
  const nLf = (before.match(/\n/g) || []).length - nCrlf;
  if (nCrlf > 0 && nLf > 0) {
    console.log(`\nMIXED LINE ENDINGS in ${target} (${nCrlf} CRLF, ${nLf} LF).`);
    process.exit(1);
  }
  const eol = nCrlf > 0 ? '\r\n' : '\n';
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
  const res = runSuites();
  // Retried and read back: a restore write that throws on a transient
  // OneDrive lock would leave this mutant in the working tree.
  restoreFile(target, before);

  if (res.code === 0) {
    console.log('  SURVIVOR ' + m.name);
    survivors++;
  } else if (res.code === 'CRASH') {
    console.log('  KILLED (CRASH — weaker evidence than a failure) ' + m.name);
  } else {
    console.log('  KILLED   ' + m.name);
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
