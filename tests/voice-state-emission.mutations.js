'use strict';

/**
 * Mutation harness for tests/voice-state-emission.js.
 *
 * A suite that passes proves nothing until it has been shown to FAIL on the
 * defect it was written for. Every assertion in that suite is either a
 * "found zero" (no adjacent runs) or a "count equals one" (one emission per
 * transition), and both are the easy kind to satisfy by accident: a detector
 * with a typo finds zero for ever, and a driver that silently produced one
 * emission would satisfy the other.
 *
 * Each mutant below reintroduces ONE of the nine conversions into the REAL
 * shipped source -- that is, restores the pre-fix `_setState` pair -- and
 * requires the suite to exit non-zero. This is the proof demanded of the
 * change: that the new suite fails against the CURRENT unguarded shape.
 *
 * TWO HALVES, PROVEN INDEPENDENTLY. The suite is structural (no adjacent pairs
 * anywhere) and behavioural (one emission per transition, first snapshot
 * complete). A reverted conversion trips the structural check every time, so a
 * naive harness would report KILLED for all nine while the behavioural half sat
 * decorative and unexercised. For the four sites the driver can actually reach,
 * this harness therefore requires a BEHAVIOURAL check to have failed by name --
 * not merely the structural one.
 *
 * RESTORATION IS PART OF THE MEASUREMENT. The original is held in memory and
 * written back after every mutant -- never `git checkout`, which in this repo
 * has destroyed uncommitted work -- and the final state is compared by SHA-256,
 * not by length and not by line count. A harness that cannot prove it put the
 * tree back is a harness that has corrupted the next suite to run.
 *
 * Run: node tests/voice-state-emission.mutations.js
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const root = path.resolve(__dirname, '..');
const SUITE = path.join(__dirname, 'voice-state-emission.js');
const VC = path.join(root, 'public', 'js', 'frost', 'VoiceController.js');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// `drivable: true` means tests/voice-state-emission.js reaches this site with a
// real driver, so reverting it must break a BEHAVIOURAL check and not only the
// structural sweep.
const MUTANTS = [
  {
    name: 'ws.onclose teardown writes its fields separately, and conversationActive after the emissions',
    drivable: false,
    from: `          this._setStates({
            isRecording: false,
            isSpeaking: false,
            conversationActive: false,
          });`,
    to: `          this._setState('isRecording', false);
          this._setState('isSpeaking', false);
          this.conversationActive = false;`,
  },
  {
    name: 'speech_started writes isRecording then isSpeaking',
    drivable: true,
    from: `        this._setStates({ isRecording: true, isSpeaking: false });`,
    to: `        this._setState('isRecording', true);
        this._setState('isSpeaking', false);`,
  },
  {
    name: 'response.audio.delta writes isSpeaking then isProcessing',
    drivable: true,
    from: `            this._setStates({ isSpeaking: true, isProcessing: false });`,
    to: `            this._setState('isSpeaking', true);
            this._setState('isProcessing', false);`,
  },
  {
    name: 'endRealtimeSession writes its fields separately, and conversationActive after the emissions',
    drivable: true,
    from: `    this._setStates({
      isRecording: false,
      isSpeaking: false,
      conversationActive: false,
    });`,
    to: `    this._setState('isRecording', false);
    this._setState('isSpeaking', false);
    this.conversationActive = false;`,
  },
  {
    name: '_endConversation writes isRecording then isProcessing',
    drivable: true,
    from: `    this._setStates({ isRecording: false, isProcessing: false });`,
    to: `    this._setState('isRecording', false);
    this._setState('isProcessing', false);`,
  },
  {
    name: 'the wake-word record path writes isListening then isRecording',
    drivable: false,
    from: `      this._setStates({ isListening: false, isRecording: true });`,
    to: `      this._setState('isListening', false);
      this._setState('isRecording', true);`,
  },
  {
    name: 'the transcribe path writes isTranscribing then isProcessing (the shape that stuck the pill)',
    drivable: false,
    from: `      this._setStates({ isTranscribing: true, isProcessing: true });`,
    to: `      this._setState('isTranscribing', true);
      this._setState('isProcessing', true);`,
  },
  {
    name: '_doChat entry writes isProcessing then isStreaming',
    drivable: false,
    from: `      this._setStates({ isProcessing: true, isStreaming: true });`,
    to: `      this._setState('isProcessing', true);
      this._setState('isStreaming', true);`,
  },
  {
    name: '_doChat catch writes FOUR fields separately -- three stale snapshots, not two',
    drivable: false,
    from: `      this._setStates({
        isProcessing: false,
        isStreaming: false,
        isSynthesizing: false,
        isSpeaking: false,
      });`,
    to: `      this._setState('isProcessing', false);
      this._setState('isStreaming', false);
      this._setState('isSynthesizing', false);
      this._setState('isSpeaking', false);`,
  },
];

function runSuite() {
  try {
    const out = execFileSync(process.execPath, [SUITE], {
      encoding: 'utf8', cwd: root, timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (e) {
    return {
      code: e.status === null || e.status === undefined ? 'KILLED-BY-SIGNAL' : e.status,
      out: (e.stdout || '') + (e.stderr || ''),
    };
  }
}

console.log('\nMutation harness -- the VoiceController stale-snapshot class\n');

// ---------------------------------------------------------------------------
// Hold the original, and refuse to run on a tree that is already mixed.
// ---------------------------------------------------------------------------
const ORIGINAL = fs.readFileSync(VC, 'utf8');
const ORIGINAL_SHA = sha(fs.readFileSync(VC));
const nCrlf = (ORIGINAL.match(/\r\n/g) || []).length;
const nLf = (ORIGINAL.match(/\n/g) || []).length - nCrlf;
if (nCrlf > 0 && nLf > 0) {
  console.log(`MIXED LINE ENDINGS in ${VC} (${nCrlf} CRLF, ${nLf} LF). Every `
    + 'multi-line anchor below would be silently unmatchable and every mutant '
    + 'would report NO-OP.');
  process.exit(1);
}
const EOL = nCrlf > 0 ? '\r\n' : '\n';
console.log(`  source sha256 ${ORIGINAL_SHA}`);

// Retried and read back, then exits non-zero naming the repair command if the
// original still is not on disk. A single writeFileSync here can throw on a
// transient OneDrive lock and strand the mutant in the working tree.
const restore = () => restoreFile(VC, ORIGINAL);

// ---------------------------------------------------------------------------
// Baseline, then a planted failure. A clean run means nothing until the runner
// has been shown able to SEE a failure.
// ---------------------------------------------------------------------------
console.log('\nbaseline ...');
const base = runSuite();
if (base.code !== 0) {
  console.log(base.out);
  console.log('\nBASELINE IS NOT GREEN -- nothing below would mean anything.\n');
  process.exit(1);
}
console.log('  exit 0 -- suite green');

console.log('positive control (a deliberately broken source) ...');
writeMutation(VC, ORIGINAL.replace(
  `  _setStates(patch) {${EOL}    Object.assign(this, patch);${EOL}    this._emitState();${EOL}  }`,
  `  _setStates(patch) {${EOL}    for (const k of Object.keys(patch)) { this[k] = patch[k]; this._emitState(); }${EOL}  }`),
  { restoreTo: ORIGINAL });
const planted = runSuite();
restore();
if (planted.code === 0) {
  console.log('\nPOSITIVE CONTROL FAILED: a _setStates that emits once per field '
    + 'still produced exit 0, so every KILLED below would be meaningless.\n');
  process.exit(1);
}
console.log(`  exit ${planted.code} -- the runner can see a failure`);
console.log('    (and note WHAT it saw: this mutant leaves every call site '
  + 'converted, so the structural sweep stays green and only the behavioural '
  + 'half can catch it)');
const plantedBehavioural = planted.out.split(/\r?\n/)
  .filter((l) => l.includes('\u2717'))
  .some((l) => /emits exactly one snapshot|already reports every field/.test(l));
if (!plantedBehavioural) {
  console.log('\nPOSITIVE CONTROL FAILED: the behavioural half did not fire on a '
    + 'per-field _setStates, so it is decorative.\n');
  process.exit(1);
}
console.log('    behavioural half confirmed discriminating on its own');

// ---------------------------------------------------------------------------
let survivors = 0;
let weak = 0;

for (const m of MUTANTS) {
  const from = m.from.split('\n').join(EOL);
  const to = m.to.split('\n').join(EOL);

  // Exactly once. A prose comment quoting the code would otherwise be mutated
  // instead of the code, and the harness would report a real guard as missing a
  // defect it was never actually shown.
  const hits = ORIGINAL.split(from).length - 1;
  console.log('\n  ' + m.name);
  if (hits !== 1) {
    console.log(`    SURVIVOR (NO-OP, anchor matched ${hits} times, not 1)`);
    survivors++;
    continue;
  }

  writeMutation(VC, ORIGINAL.replace(from, to), { restoreTo: ORIGINAL });
  const r = runSuite();
  restore();

  if (r.code === 0) {
    console.log('    SURVIVOR -- the suite did not notice');
    survivors++;
    continue;
  }

  const failedLines = r.out.split(/\r?\n/).filter((l) => l.includes('\u2717'));
  console.log(`    KILLED (exit ${r.code}) by ${failedLines.length} check(s)`);
  failedLines.slice(0, 3).forEach((l) => console.log('      ' + l.trim()));

  if (m.drivable) {
    const behavioural = failedLines.some((l) => /emits exactly one snapshot|already reports every field/.test(l));
    if (!behavioural) {
      console.log('    WEAK KILL -- only the structural sweep fired; the driver '
        + 'reaches this site and should have seen the extra emission too');
      weak++;
    } else {
      console.log('    ...including a BEHAVIOURAL check, so the kill is not '
        + 'merely the structural sweep');
    }
  }
}

// ---------------------------------------------------------------------------
// Restoration, verified by HASH rather than by length or line count.
// ---------------------------------------------------------------------------
const finalSha = sha(fs.readFileSync(VC));
const restored = finalSha === ORIGINAL_SHA;
if (!restored) restore();

console.log(`\nsource sha256 after   ${finalSha}`);
console.log(`source restored byte-for-byte (sha256): ${restored}`);
console.log(survivors === 0
  ? `all ${MUTANTS.length} mutants killed`
  : `${survivors} of ${MUTANTS.length} SURVIVED`);
if (weak > 0) console.log(`${weak} weak kill(s) -- structural-only on a drivable site`);
console.log('');
process.exit(survivors === 0 && weak === 0 && restored ? 0 : 1);
