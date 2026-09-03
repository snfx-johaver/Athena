/**
 * Wake word training pipeline integrity
 *
 * The training pipeline had three defects that made its own accuracy numbers
 * meaningless, and none of them were visible from the outside: the model
 * reported near-perfect validation while missing the wake word in the room.
 *
 *   - the train/val split was over sliding windows, and consecutive windows
 *     share 15 of their 16 embeddings, so validation was largely a copy of
 *     training
 *   - every window of a positive clip was labelled "wake word", including the
 *     silence before it and the room tone after it
 *   - the class weight was BCELoss(weight=...), a per-element weight that
 *     scaled every term equally and rebalanced nothing
 *
 * The Python has its own tests (wakeword/training/test_pipeline.py) but those
 * need numpy, so they do not run here. This file guards the fixes structurally
 * and, more importantly, checks that the evaluation constants still match the
 * browser they claim to be simulating -- if those drift apart the evaluation
 * silently starts describing a runtime that does not exist.
 */

const fs = require('fs');
const path = require('path');

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const trainPy = read('wakeword/training/train.py');
const preprocessPy = read('wakeword/training/preprocess.py');
const evaluatePy = read('wakeword/training/evaluate.py');
const detectorJs = read('public/js/frost/WakeWordDetector.js');

// --- the split holds out whole clips ------------------------------------

check(
  'train.py splits by group',
  trainPy.includes('GroupShuffleSplit'),
  'a random window split reports an accuracy that is not real'
);

check(
  'train.py no longer uses a plain random split',
  !/\btrain_test_split\s*\(/.test(trainPy),
  'train_test_split over overlapping windows leaks validation into training'
);

check(
  'train.py passes groups to the splitter',
  /\.split\([^)]*groups\s*=\s*groups/.test(trainPy)
);

check(
  'train.py fails loudly if a clip lands in both splits',
  trainPy.includes('appear in both splits')
);

check(
  'train.py refuses features that predate group tracking',
  trainPy.includes('groups.npy') && /raise FileNotFoundError/.test(trainPy),
  'silently falling back to a random split would hide the defect again'
);

check(
  'train.py refuses a validation split with no positives',
  trainPy.includes('no positive windows')
);

// --- labels describe windows, not whole clips ---------------------------

check(
  'preprocess.py labels windows individually',
  preprocessPy.includes('def window_labels(')
);

check(
  'preprocess.py no longer labels every window from the clip label',
  !preprocessPy.includes('np.full(len(X), label'),
  'that taught the model that silence was the wake word'
);

check(
  'preprocess.py drops ambiguous windows rather than guessing',
  /window_label\s*<\s*0/.test(preprocessPy)
);

check(
  'preprocess.py records the source clip of every window',
  preprocessPy.includes('all_groups.append(clip_index)')
);

check(
  'preprocess.py saves groups alongside features',
  preprocessPy.includes('"groups.npy"')
);

check(
  'preprocess.py keeps positive and negative clip ids distinct',
  preprocessPy.includes('g_neg = g_neg +'),
  'colliding ids would let one clip appear on both sides of the split'
);

// --- the class weight actually weights the class ------------------------

check(
  'train.py uses BCEWithLogitsLoss',
  trainPy.includes('BCEWithLogitsLoss'),
  'only BCEWithLogitsLoss has a real pos_weight'
);

check(
  'train.py no longer uses BCELoss',
  !/nn\.BCELoss\s*\(/.test(trainPy)
);

check(
  'train.py passes pos_weight, not weight',
  /BCEWithLogitsLoss\(pos_weight\s*=/.test(trainPy)
);

check(
  'train.py trains on logits',
  trainPy.includes('model.forward_logits(batch_X)'),
  'BCEWithLogitsLoss applied to probabilities would sigmoid them twice'
);

check(
  'train.py validates on logits too',
  trainPy.includes('model.forward_logits(X_val_t'),
  'train and val loss must be computed the same way to be comparable'
);

// --- the exported model still emits a probability -----------------------
//
// This is the part that could break production silently. The browser compares
// the ONNX output against a probability threshold, so forward() -- which is
// what torch.onnx.export traces -- must keep the sigmoid even though training
// bypasses it.

check(
  'the model still has a forward() that sigmoids',
  /def forward\(self, x\):[\s\S]{0,120}torch\.sigmoid/.test(trainPy),
  'exporting logits would make the 0.85 threshold meaningless'
);

check(
  'forward_logits is separate from forward',
  trainPy.includes('def forward_logits(self, x):')
);

check(
  'the ONNX export traces forward, not forward_logits',
  /torch\.onnx\.export\(\s*model,/.test(trainPy)
);

// --- evaluation reports something a user can feel -----------------------

check(
  'evaluate.py exists',
  evaluatePy.length > 0
);

check(
  'evaluate.py takes the corpus path as an argument',
  evaluatePy.includes('--positive') && evaluatePy.includes('--negative'),
  'the corpus is voice recordings and is not in the repo'
);

check(
  'evaluate.py refuses to produce numbers without a corpus',
  evaluatePy.includes('Nothing is') && /return 2/.test(evaluatePy)
);

check(
  'evaluate.py reports per-clip recall',
  evaluatePy.includes('clips_detected')
);

check(
  'evaluate.py reports false accepts per hour',
  evaluatePy.includes('false_accepts_per_hour')
);

check(
  'evaluate.py warns when there is too little negative audio to extrapolate',
  evaluatePy.includes('not trustworthy')
);

check(
  'evaluate.py replays the runtime smoothing rather than scoring raw windows',
  evaluatePy.includes('def simulate_runtime(')
);

// --- the simulation matches the runtime it simulates --------------------

function pyConst(source, name) {
  const m = source.match(new RegExp(`^${name}\\s*=\\s*([0-9.]+)`, 'm'));
  return m ? Number(m[1]) : null;
}

function jsDefault(source, name) {
  // Read the constructor's destructured defaults, not the JSDoc above it. The
  // JSDoc said 0.5 while the code said 0.85 -- which is exactly the kind of
  // drift this file is here to catch, and exactly why matching a comment would
  // have made the check useless.
  const ctor = source.match(/constructor\(\{([\s\S]*?)\}\s*=\s*\{\}\s*\)/);
  if (!ctor) return null;
  const m = ctor[1].match(new RegExp(`${name}\\s*=\\s*([0-9.]+)`));
  return m ? Number(m[1]) : null;
}

const jsThreshold = jsDefault(detectorJs, 'threshold');
const jsConsecutive = jsDefault(detectorJs, 'consecutiveRequired');
const jsCooldown = jsDefault(detectorJs, 'cooldownMs');

check('the detector has a default threshold', jsThreshold !== null);
check('the detector has a consecutive requirement', jsConsecutive !== null);
check('the detector has a cooldown', jsCooldown !== null);

check(
  'evaluate.py threshold matches the detector',
  pyConst(evaluatePy, 'DEFAULT_THRESHOLD') === jsThreshold,
  `python ${pyConst(evaluatePy, 'DEFAULT_THRESHOLD')} vs js ${jsThreshold}`
);

check(
  'evaluate.py consecutive requirement matches the detector',
  pyConst(evaluatePy, 'DEFAULT_CONSECUTIVE_REQUIRED') === jsConsecutive,
  `python ${pyConst(evaluatePy, 'DEFAULT_CONSECUTIVE_REQUIRED')} vs js ${jsConsecutive}`
);

check(
  'evaluate.py cooldown matches the detector',
  pyConst(evaluatePy, 'DEFAULT_COOLDOWN_MS') === jsCooldown,
  `python ${pyConst(evaluatePy, 'DEFAULT_COOLDOWN_MS')} vs js ${jsCooldown}`
);

check(
  'the threshold sweep includes the shipped threshold',
  evaluatePy.includes(String(jsThreshold)),
  'sweeping around a value nobody ships is not useful'
);

// --- no fabricated numbers ----------------------------------------------
//
// Spec: do not report accuracy figures that were not measured. Guard against a
// future edit that hardcodes a reassuring number into the docs or the harness.

const accuracyClaim = /\b(accuracy|recall|precision)\b[^\n]{0,40}\b(9[0-9]|100)(\.\d+)?\s*%/i;

check(
  'evaluate.py contains no hardcoded accuracy claim',
  !accuracyClaim.test(evaluatePy)
);

check(
  'train.py contains no hardcoded accuracy claim',
  !accuracyClaim.test(trainPy)
);

// --- the Python tests exist and are runnable without the training stack --

const testPy = read('wakeword/training/test_pipeline.py');

check(
  'the pipeline logic has Python tests',
  testPy.includes('def test_window_labels(') && testPy.includes('def test_simulate_runtime(')
);

check(
  'those tests stub the heavy imports so they can actually be run',
  testPy.includes('sys.modules["librosa"]'),
  'requiring torch and librosa would mean they are never run'
);

check(
  'those tests exit non-zero on failure',
  testPy.includes('sys.exit(main())')
);

// ------------------------------------------------------------------------

if (failures.length > 0) {
  console.error('wakeword-training-integrity FAILED');
  failures.forEach((f) => console.error(`  - ${f}`));
  console.error(`\npassed ${passed}   failed ${failures.length}`);
  process.exit(1);
}

console.log(`wakeword-training-integrity: all ${passed} checks passed`);
