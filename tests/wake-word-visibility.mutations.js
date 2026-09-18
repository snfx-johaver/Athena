/**
 * Mutation harness for tests/wake-word-visibility.js.
 *
 * A suite that passed 60/60 the first time it ran is not evidence. It is
 * especially not evidence HERE, because the bug this suite exists to prevent is
 * a bug of ABSENCE -- a meter that says nothing, in a panel where saying
 * nothing looks fine. Absence is exactly what a green suite also looks like.
 *
 * The two mutants that matter most are 1 and 2. Both restore the shipped 5.4.9
 * behaviour: a wake word that has died reads the same as one that is working.
 * Every other mutant breaks a single distinction. If mutant 1 ever survives,
 * this whole file is decoration.
 *
 * Excluded from CI for the same reason as the other harnesses: it writes
 * defects into tracked source and reverts them, which CI must not do on every
 * push. Run it by hand when the meter or the detector's flags change:
 *
 *     npm run test:wake-visibility-mutations
 *
 * Lesson 60 is enforced structurally, not remembered: patterns are written with
 * plain \n and converted to the target file's line endings once, at apply time.
 * That conversion USED to name the files it applied to -- "VoiceController and
 * WakeWordDetector are CRLF here" -- and the naming went stale the moment an
 * editor rewrote one of them. .gitattributes says `* text=auto eol=lf`, so the
 * only correct ending is LF and anything else is an accident; the guard below
 * asserts that rather than describing it. A
 * pattern that matches nothing is reported as a SURVIVOR and never as a pass --
 * a mutation that silently fails to apply is a test that silently passes, which
 * is the same success-shaped null this release keeps finding in other costumes.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const VC = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const F = path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js');
const WWD = path.join(__dirname, '..', 'public', 'js', 'frost', 'WakeWordDetector.js');
const SUITE = path.join(__dirname, 'wake-word-visibility.js');

const MUTANTS = [
  // --- the two that restore the actual shipped bug --------------------------
  {
    name: 'THE BUG: report a dead wake word as listening, exactly as 5.4.9 did',
    file: VC,
    from: "    if (this.wakeWordSetupFailed) return 'unavailable';",
    to: "    if (this.wakeWordSetupFailed) return 'listening';",
  },
  {
    name: 'THE BUG, quieter: render every verdict as the empty string',
    file: F,
    from: "    if (!v) return '';",
    to: "    return '';\n    if (!v) return '';",
  },
  // --- collapse individual distinctions -------------------------------------
  {
    name: 'muted collides with a real failure',
    file: VC,
    from: "    if (this.muted) return 'muted';",
    to: "    if (this.muted) return 'unavailable';",
  },
  {
    name: 'muted collides with health',
    file: VC,
    from: "    if (this.muted) return 'muted';",
    to: "    if (this.muted) return 'listening';",
  },
  {
    name: 'an insecure context is reported as merely paused',
    file: VC,
    from: "    if ((det && det.unsupported) || this.wakeWordUnsupported) return 'unsupported';",
    to: "    if (det && det.unsupported) return 'paused';",
  },
  {
    name: 'a permanently failed download is reported as still loading',
    file: VC,
    from: "    if (d.modelsFailed) return 'no model';",
    to: "    if (d.modelsFailed) return 'loading';",
  },
  {
    name: 'a detector mid-download is accused of having failed',
    file: VC,
    from: "    if (!d.modelsLoaded) return 'loading';",
    to: "    if (!d.modelsLoaded) return 'no model';",
  },
  {
    name: 'ORDERING: check the detector before mute, hiding mute on a first visit',
    file: VC,
    edits: [
      { from: "    if (this.muted) return 'muted';\n", to: '' },
      { from: "    if (!d) return null;", to: "    if (!d) return null;\n    if (this.muted) return 'muted';" },
    ],
  },
  {
    name: 'ORDERING: check running before unsupported, so HTTP claims to listen',
    file: VC,
    edits: [
      { from: "    if ((det && det.unsupported) || this.wakeWordUnsupported) return 'unsupported';\n", to: '' },
      { from: "    if (d.running === true) return 'listening';", to: "    if (d.running === true) return 'listening';\n    if (d.unsupported) return 'unsupported';" },
    ],
  },
  // The root cause must outrank the symptom it produces. On Chromium an
  // insecure context makes hub.acquire throw, which sets wakeWordSetupFailed --
  // so demoting `unsupported` below it masks the only actionable answer behind
  // its own effect. This is the shipped 5.4.13 behaviour, restored as a mutant.
  {
    name: 'ORDERING: let the setup failure mask the insecure context that caused it',
    file: VC,
    edits: [
      { from: "    if ((det && det.unsupported) || this.wakeWordUnsupported) return 'unsupported';\n", to: '' },
      { from: "    if (!d) return null;\n", to: "    if (!d) return null;\n    if (d.unsupported) return 'unsupported';\n" },
    ],
  },
  // The detector must survive its own setup failure. `_wakeWordStatus()`
  // short-circuits on `det &&`, so nulling it here makes an insecure origin
  // fall through to `wakeWordSetupFailed` and render `unavailable` again --
  // silently undoing 5.4.14. This is the mutant for the false comment a peer
  // caught: the prose said the detector WAS torn down here, which is an
  // invitation to write exactly this line. Killed by section 13.
  {
    name: 'null the detector in its own failure handler, reverting `needs https`',
    file: VC,
    from: "      this.wakeWordSetupFailed = true;\n",
    to: "      this.wakeWordSetupFailed = true;\n      this.wakeWordDetector = null;\n",
  },
  // CAVEAT on the mutant above and the no-return mutant below, from the peer
  // who measured both: neither is detectable from a Chromium browser arm.
  // On Chromium `mediaDevices` is undefined in an insecure context, so the
  // analyser fallback dies at hub.acquire either way and the meter reads
  // `needs https` in both worlds. A green browser row is NOT evidence for the
  // property these two guard -- only these mutants are. Do not retire them
  // because production "looks fine".
  {
    name: 'return early from the insecure recorder, killing the fallback elsewhere',
    file: WWD,
    from: "      this.unsupported = 'insecure-context';\n",
    to: "      this.unsupported = 'insecure-context';\n      return;\n",
  },  // The muted default must PAINT. Deriving 'muted' correctly is not enough --
  // on a muted page the callback that paints never runs at all.
  {
    name: 'stop painting the muted default, so a quiet Frost looks like a broken one',
    file: F,
    from: "    if (surfaceEls) surfaceEls.wakeMeter.set('muted');",
    to: '',
  },
  // --- the absence-is-not-a-value rule --------------------------------------
  {
    name: 'default the unmeasured case to a live value, destroying the discriminator',
    file: F,
    from: "    if (!v) return '';",
    to: "    if (!v) return 'idle';",
  },
  {
    name: 'render the symptom instead of the actionable cause',
    file: F,
    from: "    if (v === 'unsupported') return 'needs https';",
    to: "    if (v === 'unsupported') return 'unsupported';",
  },
  // --- the wiring: a correct verdict that never reaches the surface ----------
  {
    name: 'drop wakeWord from the _setState broadcast (isTranscribing, again)',
    file: VC,
    // Was anchored on the field plus the closing `});` of the broadcast.
    // `preListenerState` has since been added below it, so the pair no longer
    // touches and the edit silently stopped applying -- reported as a NO-OP
    // SURVIVOR, which is the honest answer and still grades nothing. Anchored
    // on the field's own line alone, which is unique (the _resetState copy is
    // inline on one line and does not match).
    from: '      wakeWord: this._wakeWordStatus(),\n',
    to: '',
  },
  {
    name: 'drop wakeWord from the _resetState broadcast, so it is right until a turn ends',
    file: VC,
    from: ", micPermission: this.micPermission, wakeWord: this._wakeWordStatus() });",
    to: ", micPermission: this.micPermission });",
  },
  {
    name: 'stop writing the meter, keeping every verdict correct and invisible',
    file: F,
    from: '      surfaceEls.wakeMeter.set(wakeMeterValue(state));\n',
    to: '',
  },
  {
    name: 'gate the meter on the state machine, as the Mic meter once was',
    file: F,
    edits: [
      { from: '      surfaceEls.wakeMeter.set(wakeMeterValue(state));\n', to: '' },
      { from: "        surfaceEls.state.setAttribute('data-state', name);", to: "        surfaceEls.state.setAttribute('data-state', name);\n        surfaceEls.wakeMeter.set(wakeMeterValue(state));" },
    ],
  },
  // --- the live over-HTTP lie -----------------------------------------------
  {
    name: 'restore the unconditional isListening=true after initialize()',
    file: VC,
    // `this._startWakeWordReporting()` was inserted between the _setState call
    // and the console.log this used to anchor on, so the edit stopped applying
    // and was reported as a NO-OP SURVIVOR. The bare _setState line cannot be
    // the anchor on its own -- it occurs TWICE (here and in resumeListening)
    // and a plain replace would take the wrong one, which is exactly how the
    // sibling secure-context harness mis-aimed a mutant. The reporting call
    // disambiguates it to this site and matches exactly once.
    from: "      this._setState('isListening', this.wakeWordDetector.running === true);\n      this._startWakeWordReporting();",
    to: "      this._setState('isListening', true);\n      this._startWakeWordReporting();",
  },
  // --- the facts the detector alone can record ------------------------------
  {
    name: 'stop recording the insecure context, leaving it silent again',
    file: WWD,
    from: "      this.unsupported = 'insecure-context';\n",
    to: '',
  },
  {
    name: 'stop recording a failed model download',
    file: WWD,
    from: '        this.modelsFailed = true;\n',
    to: '',
  },
  {
    name: 'stop recording a missing onnxruntime, so a blocked CDN loads forever',
    file: WWD,
    from: '      this.modelsFailed = true;\n',
    to: '',
  },
  {
    name: 'leave the new fields uninitialised, so they read undefined not false',
    file: WWD,
    from: '    this.unsupported = null;',
    to: '    // this.unsupported = null;',
  },
  // --- the widening we must never do again ----------------------------------
  {
    name: 'widen the Mic meter to cover the wake word, which is how this bug was made',
    file: F,
    from: "    if (s.micPermission === 'denied') return 'denied';",
    to: "    if (s.wakeWord === 'unavailable') return 'unavailable';\n    if (s.micPermission === 'denied') return 'denied';",
  },
  // --- 14. lifetime: the verdict must outlive the detector -------------------
  //
  // Peer-measured on 5.4.16: stop() nulls the detector, wakeWordSetupFailed
  // survives, and an insecure origin degraded 'needs https' -> 'unavailable'
  // while health degraded honestly to blank. Only the actionable answer was
  // destroyed, and into something that still looks like a reading.
  {
    name: 'drop the controller copy, restoring the measured post-stop defect',
    file: VC,
    from: "    if ((det && det.unsupported) || this.wakeWordUnsupported) return 'unsupported';",
    to: "    if (det && det.unsupported) return 'unsupported';",
  },
  {
    name: 'let stop() clear the copy, so it dies with the detector after all',
    file: VC,
    from: '      this.wakeWordDetector = null;\n    }',
    to: '      this.wakeWordDetector = null;\n      this.wakeWordUnsupported = null;\n    }',
  },
  {
    name: 'stop copying the verdict while the detector is still there to ask',
    file: VC,
    from: '      this.wakeWordUnsupported =\n        this.wakeWordDetector ? this.wakeWordDetector.unsupported : null;\n',
    to: '',
  },
  {
    name: 'keep the copy across a retry, so a fixed origin still reads needs https',
    file: VC,
    from: '    // it must not also outlive the attempt that produced it.\n    this.wakeWordUnsupported = null;',
    to: '    // it must not also outlive the attempt that produced it.',
  },];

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

console.log('\nMutation harness — wake-word-visibility\n');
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
  const target = m.file;
  if (!backups.has(target)) backups.set(target, fs.readFileSync(target, 'utf8'));
  const before = fs.readFileSync(target, 'utf8');
  // A MIXED FILE MAKES EVERY MULTI-LINE ANCHOR SILENTLY UNMATCHABLE.
  //
  // This picked '\r\n' from a file with 36 CRLFs and 1,795 bare LFs, converted
  // every anchor to CRLF, and matched none of them. Eight mutants reported
  // NO-OP at once and the cause looked like eight stale anchors. Refuse the
  // ambiguous input instead of guessing which ending the file "really" uses --
  // .gitattributes already decided (`* text=auto eol=lf`), so mixed means an
  // editor wrote the wrong ending, not that there is a convention to detect.
  const nCrlf = (before.match(/\r\n/g) || []).length;
  const nLf = (before.match(/\n/g) || []).length - nCrlf;
  if (nCrlf > 0 && nLf > 0) {
    console.log(`\nMIXED LINE ENDINGS in ${target} (${nCrlf} CRLF, ${nLf} LF).`);
    console.log('Every multi-line anchor would NO-OP. Normalise the file first.\n');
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
