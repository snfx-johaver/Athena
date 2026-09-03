/**
 * WakeWordDetector._attachWorklet — the non-secure-context branch.
 *
 * This branch has been carried as UNMEASURED since 5.0 and it is where the
 * original fabricated accuracy claim lived, so "it looks right" is exactly the
 * evidence that failed here before. These checks EXECUTE the branch out of the
 * shipped file rather than grepping it.
 *
 * The invariant under test is stated in the source at WWD:476-481: the insecure
 * path returns WITHOUT setting `running`, because a flag claiming the detector
 * is listening while no worklet is attached to deliver it audio is the exact
 * failure this release keeps rediscovering. `running` is a boolean anyone can
 * set; the truth is whether the audio graph exists.
 *
 * Every assertion about the insecure branch is paired with the same assertion
 * on the secure branch, so a harness that silently reaches neither cannot
 * report success (lesson 57: every absence assertion needs a presence
 * assertion on the same subject).
 */
const fs = require('fs');
const path = require('path');

const WWD_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'WakeWordDetector.js');
const src = fs.readFileSync(WWD_PATH, 'utf8');

let checks = 0;
let failed = 0;
function check(name, ok) {
  checks++;
  if (!ok) failed++;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + name);
}

/** Extract a method body by brace matching, anchored so a contained name cannot shadow it. */
function methodBody(source, anchor) {
  const at = source.indexOf(anchor);
  if (at < 0) return null;
  const open = source.indexOf('{', at + anchor.length - 1);
  if (open < 0) return null;
  let depth = 0, i = open, inStr = null, inLine = false, inBlock = false;
  for (; i < source.length; i++) {
    const c = source[i], n = source[i + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return source.slice(open + 1, i); }
  }
  return null;
}

const ANCHOR = 'async _attachWorklet(claim)';
const body = methodBody(src, ANCHOR);

console.log('\nWakeWordDetector._attachWorklet — secure-context branch\n');

// --- controls on the extraction itself ------------------------------------
check('CONTROL: the _attachWorklet body was located', body !== null && body.length > 200);
check('CONTROL: the body contains both branches (the guard and the worklet)',
  !!body && body.includes('isSecureContext') && body.includes('audioWorklet.addModule'));
check('CONTROL: brace matcher returns null for a method that does not exist',
  methodBody(src, 'async _thisMethodDoesNotExist(x)') === null);

if (!body) {
  console.log('\n' + checks + ' checks, ' + ++failed + ' failed (could not extract — treat as FAILED)\n');
  process.exit(1);
}

// --- harness ---------------------------------------------------------------
function makeHarness(secure) {
  const calls = { addModule: 0, connect: [], warn: [], workletNodes: 0 };

  const fakeWindow = { isSecureContext: secure };
  class FakeAudioWorkletNode {
    constructor() {
      calls.workletNodes++;
      this.port = { onmessage: null, postMessage() {} };
    }
  }
  const fakeConsole = {
    log() {},
    warn(...a) { calls.warn.push(a.join(' ')); },
    error() {},
  };

  const analyserObj = { __kind: 'analyser' };
  const source = { connect(target) { calls.connect.push(target); } };
  const audioContext = {
    sampleRate: 48000,
    createAnalyser() { return analyserObj; },
    audioWorklet: {
      addModule(url) { calls.addModule++; calls.addModuleUrl = url; return Promise.resolve(); },
    },
  };
  const claim = { source, context: audioContext };

  const detector = {
    audioContext,
    running: false,
    modelsLoaded: true,
    onAudioLevel: null,
    _resetState() { calls.resetState = (calls.resetState || 0) + 1; },
  };

  const factory = new Function('window', 'AudioWorkletNode', 'console',
    'return async function _attachWorklet(claim) {' + body + '\n};');
  const attach = factory(fakeWindow, FakeAudioWorkletNode, fakeConsole);

  return { detector, claim, calls, analyserObj, run: () => attach.call(detector, claim) };
}

(async () => {
  // ---------------------------------------------------------------------
  // Insecure context — the branch that has never been measured
  // ---------------------------------------------------------------------
  let threw = null;
  const insecure = makeHarness(false);
  try { await insecure.run(); } catch (e) { threw = e; }

  check('insecure: the branch runs to completion without throwing',
    threw === null);

  check('insecure: running is NOT set — no worklet, so no claim of listening',
    insecure.detector.running !== true);

  check('insecure: no AudioWorklet module is requested',
    insecure.calls.addModule === 0);

  check('insecure: no AudioWorkletNode is constructed',
    insecure.calls.workletNodes === 0);

  check('insecure: an analyser IS created, so mic level still works',
    insecure.detector.analyser === insecure.analyserObj);

  check('insecure: the source is connected to that analyser',
    insecure.calls.connect.length === 1 &&
    insecure.calls.connect[0] === insecure.analyserObj);

  check('insecure: the operator is warned',
    insecure.calls.warn.length === 1 && /HTTPS/i.test(insecure.calls.warn[0]));

  check('insecure: listeningSince is not stamped, so uptime cannot lie',
    insecure.detector.listeningSince === undefined);

  // ---------------------------------------------------------------------
  // Secure context — the PAIRED control. Without this, every assertion
  // above would also pass against a harness that reached no branch at all.
  // ---------------------------------------------------------------------
  let threwSecure = null;
  const secure = makeHarness(true);
  try { await secure.run(); } catch (e) { threwSecure = e; }

  check('CONTROL secure: the branch runs to completion without throwing',
    threwSecure === null);

  check('CONTROL secure: an AudioWorklet module IS requested',
    secure.calls.addModule === 1);

  check('CONTROL secure: the module URL is versioned (immutable caching)',
    typeof secure.calls.addModuleUrl === 'string' &&
    /wake-word-processor\.js\?v=\d+/.test(secure.calls.addModuleUrl));

  check('CONTROL secure: an AudioWorkletNode IS constructed',
    secure.calls.workletNodes === 1);

  check('CONTROL secure: running IS set once the graph exists',
    secure.detector.running === true);

  check('CONTROL secure: no analyser fallback is used',
    secure.detector.analyser === undefined);

  check('CONTROL secure: listeningSince IS stamped',
    typeof secure.detector.listeningSince === 'number');

  // ---------------------------------------------------------------------
  // The invariant, stated as the difference between the two runs
  // ---------------------------------------------------------------------
  check('the two branches disagree about running, which is the whole point',
    insecure.detector.running !== secure.detector.running);

  check('a worklet is constructed in exactly one of the two branches',
    (insecure.calls.workletNodes === 0) && (secure.calls.workletNodes === 1));

  console.log('\n' + checks + ' checks, ' + failed + ' failed\n');
  process.exit(failed === 0 ? 0 : 1);
})();
