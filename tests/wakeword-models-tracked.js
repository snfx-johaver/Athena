// The wake word models must exist in the repository, not just on the NAS.
//
// Until 5.0 `.gitignore` carried `public/models/wakeword/*.onnx`, so the three
// graphs the detector loads were never committed. The only copies in existence
// sat in the bind-mounted directory on the NAS, hand-placed in May. They
// survived every deploy since purely because `tar -x` does not delete files it
// was not given -- nothing was maintaining them, they were just never removed.
//
// The failure that produced is unusually quiet. A fresh clone builds a
// container with an empty models directory. The page loads. The fox renders.
// Frost answers typed questions. Only the wake word is dead, and the console
// says nothing an operator would connect to a missing file, because the
// detector treats a failed load as "no wake word available" and carries on.
// You would conclude the model was bad and go retrain it.
//
// So the assertion is deliberately about *tracking*, not about the files being
// present on disk. Checking existsSync alone would have passed on the machine
// where the problem was invisible -- the developer's checkout that had been
// rsynced from the NAS at some point -- and failed only in CI, which is
// backwards. `git ls-files` is the question actually worth asking.
//
// Run: node tests/wakeword-models-tracked.js

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}

const ROOT = path.join(__dirname, '..');
const MODEL_DIR = path.join(ROOT, 'public', 'models', 'wakeword');

// The detector loads exactly these. Two are openWakeWord's feature front end,
// one is the classifier we trained. frost.onnx carries external weights, hence
// the companion .data file -- the pair is useless split up.
const REQUIRED = [
  'melspectrogram.onnx',
  'embedding_model.onnx',
  'frost.onnx',
  'frost.onnx.data',
];

console.log('\nwakeword models tracked\n' + '\u2500'.repeat(52));

let tracked = new Set();
let gitWorked = false;
try {
  const out = execFileSync('git', ['ls-files', 'public/models/wakeword'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  tracked = new Set(
    out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => path.posix.basename(l))
  );
  gitWorked = true;
} catch (err) {
  // Not a git checkout, or git is unavailable. Say so rather than passing
  // vacuously -- a green tick here would mean the exact opposite of what it
  // appears to mean.
  check('git ls-files can be run', false, String(err.message).split('\n')[0]);
}

if (gitWorked) {
  check(
    'git reports tracked files under public/models/wakeword',
    tracked.size > 0,
    'nothing is tracked there at all, which is the original bug'
  );

  REQUIRED.forEach((name) => {
    check(`${name} is tracked in git`, tracked.has(name),
      'present on the NAS is not the same as present in the repository');
  });
}

// Existence and non-emptiness, once tracking is established. A zero-byte or
// truncated model would load as a corrupt graph, which fails differently and
// even more confusingly than a missing one.
REQUIRED.forEach((name) => {
  const p = path.join(MODEL_DIR, name);
  const exists = fs.existsSync(p);
  check(`${name} exists on disk`, exists);
  if (exists) {
    check(`${name} is not empty`, fs.statSync(p).size > 1024,
      `size is ${fs.statSync(p).size} bytes`);
  }
});

// The ignore rule must stay gone. Re-adding it would not break anything for
// anyone who already has the files, so it could easily come back during a
// tidy-up and not be noticed for months.
const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
const active = gitignore
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));
check(
  '.gitignore does not exclude the wake word models again',
  !active.some((l) => /public\/models\/wakeword\/.*\.onnx|public\/models\/wakeword\/?$/.test(l)),
  'an ignore rule here silently un-ships the wake word for every fresh clone'
);

// Attribution. Two of the three graphs are someone else's Apache-2.0 work and
// are now redistributed in this repository, which is precisely when the notice
// starts being required rather than merely polite.
const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
check('openWakeWord is credited in THIRD_PARTY_NOTICES.md',
  /openWakeWord/i.test(notices));
check('the notice names the Apache-2.0 licence',
  /Apache License,? Version 2\.0|Apache-2\.0/i.test(notices));
check('the notice points at the upstream project',
  /github\.com\/dscripka\/openWakeWord/i.test(notices));
check('the notice names the files it covers',
  /melspectrogram\.onnx/.test(notices) && /embedding_model\.onnx/.test(notices));

// The detector must actually load from where the files are tracked. If the
// path constant drifted, everything above would still pass while the runtime
// looked somewhere empty.
const detector = fs.readFileSync(
  path.join(ROOT, 'public', 'js', 'frost', 'WakeWordDetector.js'), 'utf8'
);
const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
check(
  'the detector resolves models from /models/wakeword',
  /\/models\/wakeword/.test(detector),
  'the tracked location and the loaded location have to agree'
);
check(
  'onnxruntime loads only when wake-word initialization needs it',
  !indexHtml.includes('onnxruntime-web@1.20.0/dist/ort.min.js')
    && detector.includes('function loadOnnxRuntime()')
    && detector.includes('ort = await loadOnnxRuntime()'),
  'the public page must not eagerly download the inference runtime',
);

console.log(`\n  ${pass} passed, ${fail} failed\n`);
if (fail > 0) process.exit(1);
