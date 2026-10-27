/**
 * AudioHub wiring
 *
 * audio-hub.js proves the hub behaves correctly. This proves it is actually
 * used -- that no path has quietly gone back to calling getUserMedia itself,
 * and that nobody stops the tracks of a stream they are only borrowing.
 *
 * That second point is the dangerous one. Sharing a stream turns a previously
 * harmless line, `stream.getTracks().forEach(t => t.stop())`, into a bug that
 * deafens the wake word detector without any error: the detector keeps running
 * against dead tracks and simply never hears anything again. There is no
 * microphone here to catch that, so it is caught structurally instead.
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

// Comments describe the old behaviour, so matching raw source would find
// phrases like "each called getUserMedia" and report a false failure.
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const hubSrc = read('public/js/frost/AudioHub.js');
const detector = stripComments(read('public/js/frost/WakeWordDetector.js'));
const voice = stripComments(read('public/js/frost/VoiceController.js'));
const frost = stripComments(read('public/js/frost/Frost.js'));
const indexHtml = read('public/index.html');

// --- the hub is the only thing that opens the microphone -----------------

check(
  'the wake word detector no longer opens its own stream',
  !detector.includes('getUserMedia'),
  'a second stream is what left the recording indicator lit'
);

check(
  'the recorder no longer opens its own stream',
  !/mediaStream\s*=\s*await navigator\.mediaDevices\.getUserMedia/.test(voice)
);

check(
  'the realtime path no longer opens its own stream',
  !/realtimeStream\s*=\s*await navigator\.mediaDevices\.getUserMedia/.test(voice)
);

check(
  'the wake word detector acquires from the hub',
  /hub\.acquire\(AUDIO_CONSUMER_ID\)/.test(detector)
);

check(
  'the recorder acquires from the hub',
  /hub\.acquire\(RECORDER_CONSUMER_ID\)/.test(voice)
);

check(
  'the realtime path acquires from the hub at 24kHz',
  /hub\.acquire\(REALTIME_CONSUMER_ID,\s*\{\s*sampleRate:\s*24000\s*\}\)/.test(voice)
);

// --- everything that acquires also releases ------------------------------

check(
  'the wake word detector releases on stop',
  /release\(AUDIO_CONSUMER_ID\)/.test(detector)
);

check(
  'the recorder releases on cleanup',
  /release\(RECORDER_CONSUMER_ID\)/.test(voice)
);

check(
  'the realtime path releases on cleanup',
  /release\(REALTIME_CONSUMER_ID\)/.test(voice)
);

// --- nobody stops tracks they are only borrowing -------------------------

check(
  'the wake word detector does not stop the shared tracks',
  !/getTracks\(\)\.forEach/.test(detector),
  'stopping a borrowed stream silently deafens every other consumer'
);

check(
  'the recorder does not stop the shared tracks',
  !/mediaStream\.getTracks\(\)\.forEach/.test(voice)
);

check(
  'the realtime path does not stop the shared tracks',
  !/realtimeStream\.getTracks\(\)\.forEach/.test(voice)
);

// --- nor close a context the hub owns ------------------------------------

check(
  'the wake word detector does not close the shared context',
  !/audioContext\.close\(\)/.test(detector)
);

check(
  'the recorder does not close the shared context',
  !/this\.audioContext\.close\(\)/.test(voice)
);

check(
  'a playback-only context is still closed by whoever made it',
  voice.includes('_ownsRealtimeCtx'),
  'that context is not the hub\'s, so releasing a claim would not close it'
);

check(
  'the ownership flag is set where the context is created',
  /this\.realtimeAudioCtx = new AudioContext[\s\S]{0,200}_ownsRealtimeCtx = true/.test(voice)
);

check(
  'the ownership flag is checked before closing',
  /_ownsRealtimeCtx\s*&&[\s\S]{0,120}\.close\(\)/.test(voice)
);

check(
  'the ownership flag is cleared after cleanup',
  /_ownsRealtimeCtx = false/.test(voice)
);

// --- the permission probe does not churn the device ----------------------

check(
  'the permission probe goes through the hub',
  /acquire\('permission-probe'\)/.test(frost)
);

check(
  'the probe holds its claim until the controller has one',
  /acquire\('permission-probe'\)[\s\S]{0,300}voiceController\.initialize\(\)[\s\S]{0,200}release\('permission-probe'\)/.test(frost),
  'releasing first stops the device and immediately reopens it'
);

check(
  'the probe releases even if initialize throws',
  /finally\s*\{[\s\S]{0,120}release\('permission-probe'\)/.test(frost),
  'a failed initialize would otherwise hold the microphone forever'
);

check(
  'the probe still works if the hub is missing',
  /if \(hub\)[\s\S]{0,600}else[\s\S]{0,300}getUserMedia/.test(frost),
  'no hub should mean the old behaviour, not no microphone'
);

// --- consumer ids are constants, not repeated string literals ------------

check(
  'the detector names its consumer id once',
  /const AUDIO_CONSUMER_ID = 'wake-word'/.test(detector)
);

check(
  'the controller names its consumer ids once',
  /const RECORDER_CONSUMER_ID = 'recorder'/.test(voice)
    && /const REALTIME_CONSUMER_ID = 'realtime'/.test(voice),
  'releasing under a different name than you acquired under leaks the mic'
);

// --- the level meter fires once per chunk --------------------------------

const levelCalls = (detector.match(/this\.onAudioLevel\(/g) || []).length;
check(
  'the audio level is reported once per chunk',
  levelCalls === 1,
  `found ${levelCalls} call sites; two made the visualiser jitter`
);

check(
  'the surviving call is before the modelsLoaded guard',
  detector.indexOf('this.onAudioLevel(') < detector.indexOf('if (!this.modelsLoaded) return;'),
  'otherwise the level meter dies whenever ONNX fails to load'
);

// --- the dead recording timer is gone ------------------------------------

check(
  'the never-assigned recording timer is gone',
  !voice.includes('_recordingStartTime'),
  'it was read but never written, so the duration was Date.now() minus zero'
);

const durationGuard = voice.match(/if \((Date\.now\(\) - recordingStartTime - speechStartOffsetMs < 500)\)/);
check('the too-short check measures speech after its actual onset', Boolean(durationGuard));
if (durationGuard) {
  const tooShort = new Function('Date', 'recordingStartTime', 'speechStartOffsetMs',
    `return ${durationGuard[1]};`);
  const clock = { now: () => 10000 };
  check('a long recording with only 499ms of speech is still too short',
    tooShort(clock, 1000, 8501) === true);
  check('exactly 500ms of speech is accepted', tooShort(clock, 1000, 8500) === false);
  check('ordinary recording duration still uses the real start time',
    tooShort(clock, 9501, 0) === true && tooShort(clock, 9500, 0) === false);
}

check(
  'the recorder hands its analyser back to the hub',
  /trackNode\(RECORDER_CONSUMER_ID, analyser\)/.test(voice),
  'the shared context outlives the recording, so nothing else disconnects it'
);

check(
  'the realtime path hands its processor back to the hub',
  /trackNode\(REALTIME_CONSUMER_ID, processor\)/.test(voice)
);

check(
  'the hub disconnects tracked nodes on release',
  /_sources\.delete\(consumerId\)/.test(hubSrc)
    && /node\.disconnect\(\)/.test(hubSrc)
);

// --- the hub is loaded, and before the module that uses it ---------------

check(
  'AudioHub is loaded in the page',
  indexHtml.includes('/js/frost/AudioHub.js')
);

const hubTag = indexHtml.indexOf('/js/frost/AudioHub.js');
const frostTag = indexHtml.indexOf('/js/frost/Frost.js');
check(
  'AudioHub is loaded before the Frost module',
  hubTag !== -1 && frostTag !== -1 && hubTag < frostTag,
  'classic scripts run during parsing, modules are deferred, but order still matters for clarity'
);

check(
  'AudioHub is loaded as a classic script, not a module',
  /<script src="\/js\/frost\/AudioHub\.js\?v=\d+"><\/script>/.test(indexHtml),
  'a module tag would be deferred and the window global would not exist in time'
);

check(
  'AudioHub is versioned like every other static asset',
  /AudioHub\.js\?v=\d+/.test(indexHtml),
  'static files are served immutable for a week'
);

// --- the hub itself exposes what the consumers expect --------------------

check('the hub exports a shared instance', hubSrc.includes('sharedAudioHub'));
check('the hub exports the class for testing', hubSrc.includes('AudioHub,'));
check('the hub attaches to window under a namespaced name',
  hubSrc.includes('root.FrostAudioHub = api'));
check('the hub supports CommonJS so Node can test it',
  hubSrc.includes('module.exports = api'));

check(
  'both consumers resolve the hub lazily rather than at import time',
  detector.includes('function getAudioHub()') && voice.includes('function getAudioHub()'),
  'resolving at import time makes script order load-bearing'
);

check(
  'a missing hub fails loudly rather than silently doing nothing',
  /throw new Error\([^)]*FrostAudioHub is not loaded/.test(detector)
    && /throw new Error\([^)]*FrostAudioHub is not loaded/.test(voice)
);

// ------------------------------------------------------------------------

if (failures.length > 0) {
  console.error('audio-hub-wiring FAILED');
  failures.forEach((f) => console.error(`  - ${f}`));
  console.error(`\npassed ${passed}   failed ${failures.length}`);
  process.exit(1);
}

console.log(`audio-hub-wiring: all ${passed} checks passed`);
