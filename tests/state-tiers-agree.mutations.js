'use strict';

/**
 * Mutation harness for tests/state-tiers-agree.js.
 *
 * Each mutation is a defect a reasonable person could introduce. If the suite
 * still passes, the suite does not defend that property and says so.
 *
 * The `applied` check is not ceremony. An anchor that does not match produces
 * NO mutation, the suite passes on unmodified source, and the harness reports
 * SURVIVED -- a false defect report from the instrument itself. That happened
 * on a previous run of a sibling harness because two files in this repo have
 * different line endings. Every mutation here asserts its own application.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const P = (...p) => path.join(ROOT, ...p);

const STATE = P('public', 'js', 'frost', 'FrostState.js');
const VC = P('public', 'js', 'frost', 'VoiceController.js');
const CSS = P('public', 'ui', 'styles', 'frost-command-center.css');
const SUITE = P('tests', 'state-tiers-agree.js');

const MUTATIONS = [
  {
    id: 'M1',
    why: 'the transcribing branch is deleted -- the exact state this release wired up',
    file: STATE,
    from: "  if (f.isTranscribing || f.preListenerState === 'transcribing') return STATES.TRANSCRIBING;\n",
    to: '',
  },
  {
    id: 'M2',
    why: 'transcribing is checked AFTER thinking, so it can never win and never renders',
    file: STATE,
    // Anchored across the WHOLE ladder between the two lines, not on the pair.
    // When this was written the two checks were adjacent; isConfirming,
    // isSynthesizing, isStreaming and isSpeaking have since been added between
    // them, so the old two-line anchor matched nothing and the mutation was
    // reported BROKEN. That report was correct and is why this was caught --
    // but a BROKEN mutant grades nothing, so the anchor is repaired rather
    // than left honest-and-useless. If the ladder changes again this goes
    // BROKEN again, which is the intended failure: loud, and never a pass.
    from: "  if (f.isTranscribing || f.preListenerState === 'transcribing') return STATES.TRANSCRIBING;\n"
        + '  if (f.isConfirming) return STATES.CONFIRMING;\n'
        + '  if (f.isSynthesizing) return STATES.SYNTHESIZING;\n'
        + '  if (f.isStreaming) return STATES.STREAMING;\n'
        + '  if (f.isSpeaking) return STATES.SPEAKING;\n'
        + '  if (f.isProcessing) return STATES.THINKING;',
    to: '  if (f.isConfirming) return STATES.CONFIRMING;\n'
        + '  if (f.isSynthesizing) return STATES.SYNTHESIZING;\n'
        + '  if (f.isStreaming) return STATES.STREAMING;\n'
        + '  if (f.isSpeaking) return STATES.SPEAKING;\n'
        + '  if (f.isProcessing) return STATES.THINKING;\n'
        + "  if (f.isTranscribing || f.preListenerState === 'transcribing') return STATES.TRANSCRIBING;",
  },
  {
    id: 'M3',
    why: 'the flag is assigned but never broadcast -- correct and invisible',
    file: VC,
    from: '      isTranscribing: this.isTranscribing,\n',
    to: '',
  },
  {
    id: 'M4',
    why: 'the finally is replaced by a single-exit clear, leaving the error path stuck',
    file: VC,
    from: "    } finally {\n      // A finally, not a line on each exit path.",
    to: "    }\n    if (false) {\n      // A finally, not a line on each exit path.",
  },
  {
    id: 'M5',
    why: '_resetState forgets the new flag, so stop() leaves a stale transcribing',
    file: VC,
    from: '  _resetState() {\n    this.isListening = false;\n    this.isRecording = false;\n    this.isProcessing = false;\n    this.isTranscribing = false;\n',
    to: '  _resetState() {\n    this.isListening = false;\n    this.isRecording = false;\n    this.isProcessing = false;\n',
  },
  {
    id: 'M6',
    why: 'a new styled state is added that nothing can produce -- the original defect, recurring',
    file: CSS,
    from: '[data-state="thinking"]',
    to: '[data-state="pondering"]',
  },
  {
    id: 'M7',
    why: 'a state is quietly removed from UNREACHABLE without being wired up',
    file: SUITE,
    from: "  executing: 'no tool-execution phase exists in the voice loop; wiring it would mean inventing product behaviour',\n",
    to: '',
  },
  {
    id: 'M8',
    why: 'a REACHABLE state is added to UNREACHABLE, so the allowlist starts lying',
    file: SUITE,
    from: 'const UNREACHABLE = {\n',
    to: "const UNREACHABLE = {\n  thinking: 'placeholder reason that is definitely long enough to pass the length check',\n",
  },
  {
    id: 'M9',
    why: 'an exception is added with a token reason -- a suppression wearing a comment',
    file: SUITE,
    from: 'const UNREACHABLE = {\n',
    to: "const UNREACHABLE = {\n  pondering: 'todo',\n",
  },
  {
    id: 'M10',
    why: 'a second module starts writing data-state, so stateFromFlags is no longer the only producer',
    file: VC,
    from: '  _setState(key, value) {',
    to: "  _setState(key, value) {\n    if (this.el) this.el.setAttribute('data-state', 'thinking');",
  },
  {
    id: 'M11',
    why: 'a declared constant is dropped from the transition table',
    file: STATE,
    from: '  [STATES.EXECUTING]: [STATES.SPEAKING, STATES.IDLE, STATES.ERROR],\n',
    to: '',
  },
  {
    id: 'M12',
    why: 'the ratchet is loosened, which is how an allowlist becomes a suppression file',
    file: SUITE,
    from: 'const EXPECTED_UNREACHABLE = 3;',
    to: 'const EXPECTED_UNREACHABLE = 50;',
  },
  {
    id: 'M13',
    why: 'the ratchet is tightened without wiring anything up -- the number must track reality both ways',
    file: SUITE,
    from: 'const EXPECTED_UNREACHABLE = 3;',
    to: 'const EXPECTED_UNREACHABLE = 2;',
  },
];

function runSuite() {
  try {
    execFileSync(process.execPath, [SUITE], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Anchors are written with '\n'. Files in this repo do not agree on line
 * endings -- VoiceController.js and Frost.js are LF, WakeWordDetector.js and
 * the test files are CRLF -- and a previous run of this harness reported three
 * anchors as BROKEN purely because of that.
 *
 * That was the harness being honest (BROKEN, not SURVIVED) but still wrong.
 * Matching the file's own ending is the fix; reporting it as a suite weakness
 * would have been the bug.
 */
function toFileEol(text, fileContent) {
  return fileContent.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text;
}

console.log('\nmutation harness: state-tiers-agree\n');

if (!runSuite()) {
  console.error('BASELINE FAILS -- the suite must pass on unmodified source. Aborting.');
  process.exit(1);
}
console.log('  baseline: suite passes on clean source\n');

let killed = 0;
let survived = 0;
let broken = 0;

for (const m of MUTATIONS) {
  const original = fs.readFileSync(m.file, 'utf8');
  const from = toFileEol(m.from, original);
  const to = toFileEol(m.to, original);

  if (!original.includes(from)) {
    // NOT a survivor. The harness failed to place the mutation, which is a
    // different thing and must never be reported as a suite weakness.
    console.error('  BROKEN  ' + m.id + '  anchor not found in ' + path.basename(m.file));
    console.error('          ' + m.why);
    broken += 1;
    continue;
  }

  const mutated = original.replace(from, to);
  if (mutated === original) {
    console.error('  BROKEN  ' + m.id + '  replacement was a no-op');
    broken += 1;
    continue;
  }

  writeMutation(m.file, mutated, { restoreTo: original });
  let passed;
  try {
    passed = runSuite();
  } finally {
    // `finally` only guarantees the restore is ATTEMPTED. restoreFile retries
    // the write, reads it back, and exits non-zero with the repair command if
    // the original still is not on disk.
    restoreFile(m.file, original);
  }

  if (passed) {
    console.error('  SURVIVED ' + m.id + '  ' + m.why);
    survived += 1;
  } else {
    console.log('  killed  ' + m.id + '  ' + m.why);
    killed += 1;
  }
}

// Restoration control. A harness that leaves the tree dirty has corrupted the
// thing it was measuring, and the next run measures the corruption.
const clean = runSuite();
console.log('\n  restoration control: suite ' + (clean ? 'passes' : 'FAILS') + ' after all mutations reverted');

console.log('\n  ' + killed + ' killed, ' + survived + ' survived, ' + broken + ' broken (of ' + MUTATIONS.length + ')\n');
process.exit(survived || broken || !clean ? 1 : 0);
