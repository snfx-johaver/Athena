/**
 * Frost Wake Word — Model Export & Deployment
 *
 * Copies the trained frost.onnx and the required shared models
 * (melspectrogram.onnx, embedding_model.onnx) to the public directory
 * so the browser can load them for real-time wake word detection.
 *
 * Usage:
 *   node frost-export.js
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.join(__dirname, 'models');
const PUBLIC_MODELS = path.join(__dirname, '..', 'public', 'models', 'wakeword');

console.log('╔══════════════════════════════════════════════╗');
console.log('║   Frost Wake Word — Export & Deploy           ║');
console.log('╚══════════════════════════════════════════════╝\n');

// Ensure output directory
fs.mkdirSync(PUBLIC_MODELS, { recursive: true });

// 1. Copy frost.onnx
const frostModel = path.join(MODELS_DIR, 'frost.onnx');
if (fs.existsSync(frostModel)) {
  fs.copyFileSync(frostModel, path.join(PUBLIC_MODELS, 'frost.onnx'));
  const size = (fs.statSync(frostModel).size / 1024).toFixed(1);
  console.log(`✅ frost.onnx → public/models/wakeword/ (${size} KB)`);
} else {
  console.error('❌ frost.onnx not found. Run: node frost-train.js');
  process.exit(1);
}

// 2. Find and copy shared openWakeWord models
const sharedModels = ['melspectrogram.onnx', 'embedding_model.onnx'];
let owwModelsDir = null;

// Try to find them from the openwakeword Python package
const python = findPython();
if (python) {
  try {
    const result = spawnSync(python, ['-c',
      'import openwakeword, os; print(os.path.join(os.path.dirname(openwakeword.__file__), "resources", "models"))'
    ], { encoding: 'utf8', timeout: 10000 });
    if (result.status === 0) {
      owwModelsDir = result.stdout.trim();
    }
  } catch {}
}

// Also check local models dir
const localFallback = MODELS_DIR;

for (const model of sharedModels) {
  const dest = path.join(PUBLIC_MODELS, model);

  if (fs.existsSync(dest)) {
    console.log(`✅ ${model} already in public/models/wakeword/`);
    continue;
  }

  // Try openWakeWord package directory
  if (owwModelsDir) {
    const src = path.join(owwModelsDir, model);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
      const size = (fs.statSync(src).size / 1024).toFixed(1);
      console.log(`✅ ${model} → public/models/wakeword/ (${size} KB) [from openwakeword]`);
      continue;
    }
  }

  // Try local models dir
  const localSrc = path.join(localFallback, model);
  if (fs.existsSync(localSrc)) {
    fs.copyFileSync(localSrc, dest);
    console.log(`✅ ${model} → public/models/wakeword/ [from local]`);
    continue;
  }

  console.warn(`⚠️  ${model} not found. You need to obtain it manually.`);
  console.warn(`   Option A: pip install openwakeword (then re-run this script)`);
  console.warn(`   Option B: Download from https://github.com/dscripka/openWakeWord`);
  console.warn(`             Place in: ${PUBLIC_MODELS}\n`);
}

// 3. Verify all files present
console.log('\n── Deployment Status ──');
const allFiles = ['frost.onnx', ...sharedModels];
let allPresent = true;

for (const f of allFiles) {
  const fp = path.join(PUBLIC_MODELS, f);
  if (fs.existsSync(fp)) {
    const size = (fs.statSync(fp).size / 1024).toFixed(1);
    console.log(`  ✅ ${f} (${size} KB)`);
  } else {
    console.log(`  ❌ ${f} — MISSING`);
    allPresent = false;
  }
}

if (allPresent) {
  console.log('\n🎉 All models deployed! Restart your server and test.\n');
} else {
  console.log('\n⚠️  Some models missing. Wake word detection will not work until all are present.\n');
}

function findPython() {
  for (const cmd of ['python3', 'python', 'py']) {
    try {
      const result = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 5000 });
      if (result.status === 0 && result.stdout.includes('3.')) return cmd;
    } catch {}
  }
  return null;
}
