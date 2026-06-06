/**
 * Frost Wake Word — Audio Sample Collector
 *
 * Records microphone audio clips via Node.js for training data.
 * Requires SoX installed: https://sox.sourceforge.net/
 *   Windows: choco install sox.portable   (or download from SourceForge)
 *   macOS:   brew install sox
 *   Linux:   sudo apt install sox
 *
 * Usage:
 *   node frost-collect.js --type positive        # Record "Frost" utterances
 *   node frost-collect.js --type negative         # Record background/noise
 *   node frost-collect.js --type negative --duration 5  # 5-second clips
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import readline from 'readline';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Parse CLI args
const args = process.argv.slice(2);
const typeIdx = args.indexOf('--type');
const durIdx = args.indexOf('--duration');
const clipType = typeIdx >= 0 ? args[typeIdx + 1] : 'positive';
const clipDuration = durIdx >= 0 ? parseFloat(args[durIdx + 1]) : (clipType === 'positive' ? 2.0 : 5.0);

const OUTPUT_DIR = path.join(__dirname, 'data', clipType);
const SAMPLE_RATE = 16000;
const CHANNELS = 1;

// Ensure output dir
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

// Count existing files
const existing = fs.readdirSync(OUTPUT_DIR).filter(f => f.endsWith('.wav')).length;
let clipIndex = existing;

console.log(`\n🎙️  Frost Wake Word — Audio Collector`);
console.log(`   Type:       ${clipType}`);
console.log(`   Duration:   ${clipDuration}s per clip`);
console.log(`   Output:     ${OUTPUT_DIR}`);
console.log(`   Existing:   ${existing} clips\n`);

if (clipType === 'positive') {
  console.log('   Say "Frost" clearly after pressing Enter.');
  console.log('   Record at least 50 clips with varied tone/speed/distance.\n');
} else {
  console.log('   Record background noise, other speech, silence, etc.');
  console.log('   Aim for 100+ clips of varied environments.\n');
}
console.log('   Press ENTER to record, "q" to quit.\n');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function prompt() {
  rl.question(`  [${clipIndex}] Press Enter to record (q=quit): `, async (answer) => {
    if (answer.trim().toLowerCase() === 'q') {
      console.log(`\n✅ Done. Recorded ${clipIndex - existing} new clips. Total: ${clipIndex}`);
      rl.close();
      process.exit(0);
    }

    await recordClip();
    prompt();
  });
}

async function recordClip() {
  const outFile = path.join(OUTPUT_DIR, `${clipType}_${String(clipIndex).padStart(4, '0')}.wav`);

  console.log(`  ⏺️  Recording ${clipDuration}s...`);

  // Use SoX (rec command) to record directly to WAV
  const { execSync } = await import('child_process');

  // Find SoX executable
  const SOX_PATH = process.platform === 'win32'
    ? (process.env.SOX_PATH || 'C:\\Users\\johave\\AppData\\Local\\Microsoft\\WinGet\\Packages\\ChrisBagwell.SoX_Microsoft.Winget.Source_8wekyb3d8bbwe\\sox-14.4.2\\sox.exe')
    : 'sox';

  try {
    // SoX rec command: record to WAV, 16kHz mono 16-bit
    const soxCmd = process.platform === 'win32'
      ? `"${SOX_PATH}" -t waveaudio default -r ${SAMPLE_RATE} -c ${CHANNELS} -b 16 "${outFile}" trim 0 ${clipDuration}`
      : `rec -r ${SAMPLE_RATE} -c ${CHANNELS} -b 16 "${outFile}" trim 0 ${clipDuration}`;

    execSync(soxCmd, { stdio: 'pipe', timeout: (clipDuration + 3) * 1000 });

    const stat = fs.statSync(outFile);
    console.log(`  ✅ Saved: ${path.basename(outFile)} (${(stat.size / 1024).toFixed(1)} KB)`);
    clipIndex++;
  } catch (err) {
    console.error(`  ❌ Recording failed: ${err.message}`);
    console.error('     Make sure SoX is installed: choco install sox.portable');

    // Try alternative: PowerShell approach on Windows
    if (process.platform === 'win32') {
      console.log('  ℹ️  Trying alternative recorder...');
      try {
        await recordWithPowerShell(outFile);
      } catch (e) {
        console.error(`  ❌ Alternative also failed: ${e.message}`);
      }
    }
  }
}

async function recordWithPowerShell(outFile) {
  // Fallback: use node-record-lpcm16 if available
  try {
    const { default: recorder } = await import('node-record-lpcm16');
    const { default: wav } = await import('wav');

    return new Promise((resolve, reject) => {
      const fileWriter = new wav.FileWriter(outFile, {
        channels: CHANNELS,
        sampleRate: SAMPLE_RATE,
        bitDepth: 16,
      });

      const recording = recorder.record({
        sampleRate: SAMPLE_RATE,
        channels: CHANNELS,
        audioType: 'wav',
        recorder: 'sox',
        recorderPath: process.platform === 'win32' ? 'C:\\Users\\johave\\AppData\\Local\\Microsoft\\WinGet\\Packages\\ChrisBagwell.SoX_Microsoft.Winget.Source_8wekyb3d8bbwe\\sox-14.4.2\\sox.exe' : undefined,
      });

      recording.stream().pipe(fileWriter);

      setTimeout(() => {
        recording.stop();
        fileWriter.end();
        const stat = fs.statSync(outFile);
        console.log(`  ✅ Saved: ${path.basename(outFile)} (${(stat.size / 1024).toFixed(1)} KB)`);
        clipIndex++;
        resolve();
      }, clipDuration * 1000);

      recording.stream().on('error', reject);
    });
  } catch (e) {
    throw new Error('node-record-lpcm16 not installed. Run: cd wakeword && npm install');
  }
}

prompt();
