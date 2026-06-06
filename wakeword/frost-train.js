/**
 * Frost Wake Word — Training Orchestrator
 *
 * Runs the full training pipeline:
 *   1. Augment positive clips
 *   2. Generate synthetic clips (if too few positive samples)
 *   3. Preprocess into embeddings
 *   4. Train the classifier
 *   5. Export to ONNX
 *
 * Prerequisites:
 *   - Python 3.9+ with: pip install -r training/requirements.txt
 *   - At least 20 positive clips in data/positive/
 *   - At least 50 negative clips in data/negative/
 *   - openWakeWord installed: pip install openwakeword
 *
 * Usage:
 *   node frost-train.js
 *   node frost-train.js --skip-augment
 *   node frost-train.js --epochs 200
 */

import { execSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRAINING_DIR = path.join(__dirname, 'training');
const DATA_DIR = path.join(__dirname, 'data');
const MODELS_DIR = path.join(__dirname, 'models');

const args = process.argv.slice(2);
const skipAugment = args.includes('--skip-augment');
const epochsIdx = args.indexOf('--epochs');
const epochs = epochsIdx >= 0 ? args[epochsIdx + 1] : '150';

// Find Python
function findPython() {
  // Prefer local venv first
  const venvPython = process.platform === 'win32'
    ? path.join(__dirname, '.venv', 'Scripts', 'python.exe')
    : path.join(__dirname, '.venv', 'bin', 'python');
  try {
    const result = spawnSync(venvPython, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (result.status === 0) return venvPython;
  } catch {}

  for (const cmd of ['python3.14', 'python3', 'python', 'py']) {
    try {
      const result = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 5000 });
      if (result.status === 0 && (result.stdout.includes('3.') || result.stderr.includes('3.'))) {
        return cmd;
      }
    } catch {}
  }
  return null;
}

function runPython(script, extraArgs = []) {
  const python = findPython();
  if (!python) {
    console.error('❌ Python 3 not found. Install Python 3.9+ and try again.');
    process.exit(1);
  }

  const cmdArgs = [path.join(TRAINING_DIR, script), ...extraArgs];
  console.log(`\n  $ ${python} ${cmdArgs.join(' ')}\n`);

  const result = spawnSync(python, cmdArgs, {
    stdio: 'inherit',
    cwd: TRAINING_DIR,
    timeout: 600_000, // 10 min max
  });

  if (result.status !== 0) {
    console.error(`\n❌ ${script} failed with exit code ${result.status}`);
    if (result.error) console.error(result.error.message);
    process.exit(1);
  }
}

function countWavs(dir) {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter(f => f.endsWith('.wav')).length;
}

// ── Main ──

console.log('╔══════════════════════════════════════════════╗');
console.log('║   Frost Wake Word — Training Pipeline        ║');
console.log('╚══════════════════════════════════════════════╝\n');

// Check data
const posCount = countWavs(path.join(DATA_DIR, 'positive'));
const negCount = countWavs(path.join(DATA_DIR, 'negative'));
console.log(`📁 Positive clips: ${posCount}`);
console.log(`📁 Negative clips: ${negCount}`);

if (posCount < 5) {
  console.error('\n❌ Need at least 5 positive clips to train.');
  console.error('   Record some: node frost-collect.js --type positive');

  console.log('\n💡 Or generate synthetic clips:');
  runPython('generate_synthetic.py', [
    '--positive-dir', path.join(DATA_DIR, 'positive'),
    '--negative-dir', path.join(DATA_DIR, 'negative'),
  ]);
}

if (negCount < 10) {
  console.log('\n⚠️  Few negative clips. Generating synthetic negatives...');
  runPython('generate_synthetic.py', [
    '--positive-dir', path.join(DATA_DIR, 'positive'),
    '--negative-dir', path.join(DATA_DIR, 'negative'),
    '--positive-count', '0',
    '--negative-count', '200',
  ]);
}

// Step 1: Augment positive clips
if (!skipAugment) {
  console.log('\n\n📢 Step 1/3 — Augmenting positive clips...');
  const augDir = path.join(DATA_DIR, 'positive_augmented');
  runPython('augment.py', [
    '--input', path.join(DATA_DIR, 'positive'),
    '--output', augDir,
    '--copies', '5',
  ]);
} else {
  console.log('\n\n⏭️  Step 1/3 — Skipping augmentation');
}

// Step 2: Preprocess into embeddings
console.log('\n\n📢 Step 2/3 — Extracting speech embeddings...');
const augExists = fs.existsSync(path.join(DATA_DIR, 'positive_augmented'));
runPython('preprocess.py', [
  '--positive', augExists ? path.join(DATA_DIR, 'positive_augmented') : path.join(DATA_DIR, 'positive'),
  '--negative', path.join(DATA_DIR, 'negative'),
  '--output', path.join(DATA_DIR, 'features'),
]);

// Step 3: Train
console.log('\n\n📢 Step 3/3 — Training classifier...');
fs.mkdirSync(MODELS_DIR, { recursive: true });
runPython('train.py', [
  '--features', path.join(DATA_DIR, 'features'),
  '--output', MODELS_DIR,
  '--epochs', epochs,
]);

// Done — show next steps
const modelPath = path.join(MODELS_DIR, 'frost.onnx');
if (fs.existsSync(modelPath)) {
  const size = (fs.statSync(modelPath).size / 1024).toFixed(1);
  console.log(`\n\n✅ Training complete! Model: ${modelPath} (${size} KB)`);
  console.log('\nNext steps:');
  console.log('  1. Run: node frost-export.js');
  console.log('  2. Restart your server');
  console.log('  3. Test wake word in the browser\n');
} else {
  console.error('\n❌ Model file not found after training. Check errors above.');
}
