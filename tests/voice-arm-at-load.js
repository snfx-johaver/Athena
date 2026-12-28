/**
 * The wake word could never hear anything, because nothing ever armed.
 *
 * The owner reported two symptoms and they are one bug:
 *
 *   "wake word doesnt work"
 *   "the frontpage widget still requires me to press the microphone twice"
 *
 * With no arming at page load, nothing holds the microphone while the panel is
 * closed. "Hey Frost" has no audio to be heard in, and the level meter has no
 * level to draw. Blocking and unblocking the mic was not a preference, it was
 * the only arming path that existed -- `app.js`'s unmute branch.
 *
 * WHAT THIS FILE ASSERTS, AND WHY IT EXECUTES RATHER THAN READS
 *
 * The load-bearing claims here are all about a DECISION taken at page load and
 * a DEVICE released on mute. "A function exists" and "a call appears in the
 * source" are exactly the assertions that would have passed while the wake
 * word did not work -- every one of the pieces was already present, wired to
 * nothing reachable. So the arming, mute and unmute regions are extracted from
 * the shipped Frost.js verbatim and EXECUTED against fakes, and the assertions
 * are on outcomes: was the device acquired, did the panel open, did the track
 * stop.
 *
 * THE BOUNDARY, NAMED
 *
 * The fake detector models the real class's suspend/resume contract -- resume()
 * refuses while suspended, resumeFromSuspend() is the only way back. That model
 * could drift from the real class, so it does not stand alone: the CONTROL arm
 * at the end re-reads WakeWordDetector.js and fails if the real guard is gone.
 * tests/voice-dismiss-teardown.js holds the rest of that contract.
 *
 * This does NOT exercise a real browser, a real getUserMedia, or a real ONNX
 * session. It cannot prove the microphone opened on the owner's machine; it
 * proves the decision to open it is reached, and the decision to close it
 * releases the claim.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const FROST_PATH = path.join(root, 'public/js/frost/Frost.js');
const WWD_PATH = path.join(root, 'public/js/frost/WakeWordDetector.js');
const APP_PATH = path.join(root, 'public/js/app.js');

const frostSource = fs.readFileSync(FROST_PATH, 'utf8');
const wwdSource = fs.readFileSync(WWD_PATH, 'utf8');
const appSource = fs.readFileSync(APP_PATH, 'utf8');
const controllerSource = fs.readFileSync(path.join(root, 'public/js/frost/VoiceController.js'), 'utf8');
const wakeProfiles = require('../public/js/frost/wakeProfiles');
const { resolveDefaults } = require('../lib/featureDefaults');

let passed = 0;
let failed = 0;

// Checks are QUEUED and awaited in order, not run inline.
//
// The obvious shape -- a synchronous check() with try/catch around fn() --
// silently passes every async body in this file: fn() returns a pending
// promise, the try block exits without throwing, and a failed assertion
// surfaces later as an unhandled rejection while the check has already
// printed "ok". Most arms here are async, so that would have reported a green
// suite that asserted nothing. Same family as the -1 comparison and the
// unasserted search: an absence read as a pass.
const queue = [];
let currentHarnesses = [];

function section(title) {
  queue.push({ title });
}

function check(name, fn) {
  queue.push({ name, fn });
}

// ---------------------------------------------------------------------------
// Extraction
//
// Brace-matched from an anchor, skipping strings, template literals and
// comments so that a `{` inside prose cannot end a function early. Throws on a
// missing anchor rather than returning '' -- an extractor that yields an empty
// string on a bad anchor produces a harness in which every behavioural arm
// fails for the wrong reason, or worse, a prohibition that passes because the
// code it forbids was never loaded.
// ---------------------------------------------------------------------------

function extractBlock(source, anchor) {
  const start = source.indexOf(anchor);
  if (start === -1) throw new Error(`anchor not found: ${anchor}`);
  let i = source.indexOf('{', start);
  if (i === -1) throw new Error(`no opening brace after anchor: ${anchor}`);

  let depth = 0;
  for (; i < source.length; i += 1) {
    const c = source[i];
    const next = source[i + 1];

    if (c === '/' && next === '/') {
      i = source.indexOf('\n', i);
      if (i === -1) break;
      continue;
    }
    if (c === '/' && next === '*') {
      i = source.indexOf('*/', i + 2) + 1;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      i += 1;
      for (; i < source.length; i += 1) {
        if (source[i] === '\\') { i += 1; continue; }
        if (source[i] === quote) break;
      }
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces from anchor: ${anchor}`);
}

// The mute-preference read is a statement region rather than a function, so it
// is bounded by its own first and last lines.
function extractRegion(source, firstLine, lastLine) {
  const a = source.indexOf(firstLine);
  if (a === -1) throw new Error(`region start not found: ${firstLine}`);
  const b = source.indexOf(lastLine, a);
  if (b === -1) throw new Error(`region end not found: ${lastLine}`);
  return source.slice(a, b + lastLine.length);
}

const ANCHORS = {
  startVoice: 'async function startVoice() {',
  armVoice: 'async function armVoice() {',
  armVoiceAtLoad: 'async function armVoiceAtLoad() {',
  syncVoiceArmed: 'function syncVoiceArmed() {',
  muteVoice: 'function muteVoice() {',
  openWakePanel: 'function openWakePanel(profileId) {',
  onWakeWord: 'onWakeWord: (verdict) => {',
};

const MUTE_READ_FIRST = "const FROST_MUTE_KEY = 'frost:muted';";
const MUTE_READ_LAST = 'voiceController.muted = startMuted;';
const LOAD_ARM_LINE = 'if (!startMuted) armVoiceAtLoad();';
const WAKE_HANDOFF_KEY = "const wakeHandoffKey = 'frost:wake-handoff';";

section('extraction: every region the harness runs was actually found');

check('the panel mute disables capture without changing the microphone preference', () => {
  const capture = {};
  const control = { attributes: {}, setAttribute(key, value) { this.attributes[key] = value; }, classList: { toggle() {} } };
  let muted = true;
  const microphone = { classList: { contains: () => muted }, setAttribute() {} };
  const sync = new Function('muteBtn', 'voiceMuteBtn', 'panel',
    'return (' + extractBlock(appSource, 'function syncVoiceMuteControl() {') + ');')(
    microphone, control,
    { querySelector: () => capture });
  sync();
  assert.equal(capture.disabled, true);
  assert.equal(control.innerHTML, microphone.innerHTML);
  assert.match(control.innerHTML, /^<svg viewBox="0 0 24 24"/);
  assert.match(control.innerHTML, /m3 3 18 18/);
  assert.equal(control.attributes['aria-pressed'], 'true');
  muted = false;
  sync();
  assert.equal(capture.disabled, false, 'Unmute must make manual input reachable again');
  assert.equal(control.innerHTML, microphone.innerHTML);
  assert.doesNotMatch(control.innerHTML, /m3 3 18 18/);
  assert.equal(control.attributes['aria-pressed'], 'false');
  assert.match(appSource, /class="frost-mute-btn frost-mic-mute frost-voice-mute muted"/);
});

check('CONTROL: all six source anchors resolve in Frost.js', () => {
  for (const [name, anchor] of Object.entries(ANCHORS)) {
    assert.notStrictEqual(frostSource.indexOf(anchor), -1, `${name} anchor missing`);
  }
});

check('CONTROL: the mute-preference read region resolves', () => {
  const region = extractRegion(frostSource, MUTE_READ_FIRST, MUTE_READ_LAST);
  assert.ok(region.includes('SNFXFrostMutePreference.resolve'),
    'the shared Admin/browser mute resolver is not in the extracted region');
});

check('CONTROL: the page-load arming line is present in Frost.js', () => {
  assert.notStrictEqual(frostSource.indexOf(LOAD_ARM_LINE), -1,
    'nothing arms at page load; every arm below would be testing a harness');
});

check('command-centre navigation preserves one pending wake greeting', () => {
  assert.match(appSource, /sessionStorage\.setItem\('frost:wake-handoff', 'pending'\);[\s\S]*?window\.location\.assign\('\/frost'\);/,
    'the homepage launcher must request a wake before navigating');
  assert.notStrictEqual(frostSource.indexOf(WAKE_HANDOFF_KEY), -1,
    'the wake handoff key is missing');
  assert.match(
    frostSource,
    /sessionStorage\.setItem\(wakeHandoffKey,\s*'pending'\);[\s\S]*window\.location\.assign\('\/frost'\);/,
    'the wake must be recorded before navigation can destroy the source page',
  );
  assert.match(
    frostSource,
    /window\.sessionStorage\.getItem\(wakeHandoffKey\) === 'pending';[\s\S]*window\.sessionStorage\.removeItem\(wakeHandoffKey\);/,
    'the standalone page must consume and clear the handoff before greeting',
  );
  const ready = frostSource.indexOf("console.log('[Frost] Voice integration ready')");
  const consume = frostSource.indexOf('let wakeHandoffPending = false;');
  assert.ok(ready !== -1 && consume > ready,
    'the standalone page must not consume the wake before voice setup is ready');
  const handoffBlock = frostSource.slice(consume);
  assert.strictEqual((handoffBlock.match(/openWakePanel\(wakeHandoffProfile\)/g) || []).length, 1,
    'one wake handoff must enter the shared wake path exactly once');
  const wakePanelBlock = extractBlock(frostSource, ANCHORS.openWakePanel);
  assert.strictEqual((wakePanelBlock.match(/voiceController\.greet\(/g) || []).length, 1,
    'the shared wake path must produce exactly one greeting');
  const greeting = extractBlock(controllerSource, 'async greet(resolveGreeting) {');
  assert.match(greeting, /this\.beginConversation\(\);[\s\S]*this\._pauseTriggerSources\(\);[\s\S]*await resolveGreeting\(\);[\s\S]*this\.speak\(/,
    'conversation mode must begin before the greeting is spoken');
});

// ---------------------------------------------------------------------------
// The harness
// ---------------------------------------------------------------------------

const AUDIO_CLAIM = 'wake-word-detector';

function makeDetector(env) {
  return {
    suspended: false,
    running: false,
    modelsLoaded: true,
    workletNode: {},

    pause() {
      this.running = false;
    },

    resume() {
      if (!this.modelsLoaded) return;
      if (this.suspended) return;
      this.running = true;
    },

    suspend() {
      this.suspended = true;
      this.running = false;
      this.workletNode = null;
      env.hubClaims.delete(AUDIO_CLAIM);
      if (env.hubClaims.size === 0) env.trackStopped = true;
    },

    async resumeFromSuspend() {
      this.suspended = false;
      this.workletNode = {};
      env.hubClaims.add(AUDIO_CLAIM);
      env.trackStopped = false;
      this.running = true;
      return this.running === true;
    },

    // "The wake word fires" means the worklet delivered audio and the model
    // crossed the gate. A detector that is not running never gets that far,
    // which is the entire failure being fixed.
    fire() {
      if (!this.running) return false;
      env.onWakeWord();
      return true;
    },
  };
}

function buildHarness(source, opts) {
  const options = opts || {};
  const permission = options.permission || 'granted';
  const stored = Object.prototype.hasOwnProperty.call(options, 'stored')
    ? options.stored
    : 'false';

  const env = {
    hubClaims: new Set(),
    trackStopped: true,
    gumCalls: 0,
    initializeCalls: 0,
    permissionQueries: 0,
    onWakeWord: () => {},
    wakeTasks: [],
    wakeErrors: [],
  };

  const panel = { classes: new Set(), classList: null };
  panel.classList = {
    add: (c) => panel.classes.add(c),
    remove: (c) => panel.classes.delete(c),
    contains: (c) => panel.classes.has(c),
  };
  const orb = { style: {} };

  const detector = makeDetector(env);

  const voiceController = {
    muted: true,
    wakeWordDetector: null,
    _state: {},

    async initialize() {
      env.initializeCalls += 1;
      env.gumCalls += 1;
      env.hubClaims.add(AUDIO_CLAIM);
      env.trackStopped = false;
      detector.suspended = false;
      detector.running = true;
      this.wakeWordDetector = detector;
    },

    async rearm() {
      if (!this.wakeWordDetector) return false;
      if (typeof this.wakeWordDetector.resumeFromSuspend !== 'function') return false;
      return await this.wakeWordDetector.resumeFromSuspend();
    },

    // Mirrors VoiceController.activeTrigger(). The fake only ever arms a wake
    // word detector, so the pre-listener arm is deliberately absent rather
    // than stubbed -- a stub here would let this harness pass while the real
    // speech-then-confirm path was broken, which is worse than not covering
    // it. tests/pre-listener-trigger.js covers that arm directly.
    activeTrigger() {
      return this.wakeWordDetector || null;
    },

    // Mirrors VoiceController._suspendTriggerSources(). Suspend, not pause:
    // this is the one path in the whole controller that closes the device,
    // and the control below mutates it to pause() to prove the distinction is
    // actually load-bearing here.
    _suspendTriggerSources() {
      const d = this.wakeWordDetector;
      if (d && typeof d.suspend === 'function') d.suspend();
    },

    _pauseTriggerSources() {
      const d = this.wakeWordDetector;
      if (d && typeof d.pause === 'function') d.pause();
    },
    stopCapture() {},

    async resumeListening() {
      if (this.muted) return;
      if (this.wakeWordDetector && this.wakeWordDetector.modelsLoaded) {
        this.wakeWordDetector.resume();
        this._setState('isListening', this.wakeWordDetector.running === true);
      } else {
        await this.initialize();
      }
    },

    _setState(k, v) { this._state[k] = v; },
    noteMicPermission() {},
    noteMicFailure() {},
    beginConversation() { env.conversationBegun = true; this.conversationActive = true; },
    _endConversation() { this.conversationActive = false; },
    _afterSpeaking() {},
    greet(resolveGreeting) {
      const greet = new Function('return ({' + extractBlock(controllerSource, 'async greet(resolveGreeting) {') + '}).greet;')();
      const task = greet.call(this, resolveGreeting);
      env.wakeTasks.push(task);
      return task;
    },
    async speak(text) { env.spoke = text; },
  };

  const storage = {
    getItem: () => (stored === null ? null : stored),
  };

  const fakeNavigator = {
    permissions: options.noPermissionsApi ? undefined : {
      query: async () => {
        env.permissionQueries += 1;
        return { state: permission };
      },
    },
    mediaDevices: {
      getUserMedia: async () => {
        env.gumCalls += 1;
        return { getTracks: () => [{ stop() {} }] };
      },
    },
  };

  const fakeWindow = {
    FrostWakeProfiles: wakeProfiles,
    FrostPersona: { userName: () => 'Reader' },
    async _frostStartWakeConversation(isCurrent) {
      if (options.wakeBridgeFailure) throw new Error('injected wake bridge failure');
      assert.strictEqual(isCurrent(), true);
      env.wakeConversations = (env.wakeConversations || 0) + 1;
      return () => true;
    },
    SNFXFrostMutePreference: new Function('return ({'
      + extractBlock(appSource, 'resolve(stored, micEnabledByDefault) {') + '});')(),
    FrostAudioHub: {
      sharedAudioHub: {
        acquire: async () => { env.gumCalls += 1; },
        release: () => {},
      },
    },
    dispatchEvent: () => {},
  };

  const body = [
    'let voiceArmed = false;',
    extractBlock(source, ANCHORS.startVoice),
    extractBlock(source, ANCHORS.armVoice),
    extractBlock(source, ANCHORS.armVoiceAtLoad),
    extractBlock(source, ANCHORS.syncVoiceArmed),
    extractBlock(source, ANCHORS.muteVoice),
    extractBlock(source, ANCHORS.openWakePanel),
    extractRegion(source, MUTE_READ_FIRST, MUTE_READ_LAST),
    // The page-load arming line, run verbatim. Located rather than retyped so
    // that deleting it from Frost.js removes it from the harness too -- which
    // is what makes the wiring control arm mean anything.
    `async function __runLoadArm() { ${
      source.indexOf(LOAD_ARM_LINE) === -1 ? '' : LOAD_ARM_LINE
    } await __drain(); }`,
    'return { startVoice, armVoice, armVoiceAtLoad, syncVoiceArmed, muteVoice, openWakePanel,'
      + ' __runLoadArm, startMuted, isArmed: () => voiceArmed };',
  ].join('\n\n');

  const factory = new Function(
    'voiceController', 'navigator', 'window', 'console', 'localStorage',
    'panel', 'orb', 'setStatus', '__drain', 'micEnabledByDefault', 'VOICE_CONFIG', 'sharedFetchWithDeadline',
    'appendMessageToChat', body,
  );

  const drain = async () => {
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
    const results = await Promise.allSettled(env.wakeTasks);
    const rejected = results.find(result => result.status === 'rejected');
    if (rejected) throw rejected.reason;
    if (env.wakeErrors.length) throw new Error(env.wakeErrors.join(' '));
  };

  const api = factory(
    voiceController, fakeNavigator, fakeWindow,
    { log() {}, warn: (...args) => env.wakeErrors.push(args.join(' ')),
      error: (...args) => env.wakeErrors.push(args.join(' ')) }, storage,
    panel, orb, () => {}, drain, options.defaultMicEnabled === true,
    { WAKE_PROFILES: wakeProfiles.defaults() },
    async (_fetch, url) => {
      if (url.startsWith('/api/instance/voice/greeting?')) {
        return { ok: true, data: { greeting: 'Hello, Reader.', items: [], warning: null } };
      }
      assert.strictEqual(url, '/api/instance/voice/communication-briefing');
      return { ok: true, data: { source: 'athena-wake-communication', items: [] } };
    },
    (_panel, _role, text) => { env.displayed = text; },
  );

  // The real onWakeWord body, so "the wake word fires" is asserted by the
  // panel actually opening rather than by a callback having been invoked.
  const wakeBody = extractBlock(source, ANCHORS.onWakeWord);
  const wakeInner = wakeBody.slice(wakeBody.indexOf('{') + 1, wakeBody.lastIndexOf('}'));
  // eslint-disable-next-line no-new-func
  env.onWakeWord = new Function(
    'panel', 'orb', 'voiceController', 'window', 'setStatus', 'openWakePanel', 'VOICE_CONFIG', 'verdict', wakeInner,
  ).bind(null, panel, orb, voiceController, fakeWindow, () => {}, api.openWakePanel, { WAKE_PROFILES: wakeProfiles.defaults() });

  const harness = { api, env, panel, detector, voiceController, drain };
  currentHarnesses.push(harness);
  return harness;
}

// ---------------------------------------------------------------------------
// Arm 1 -- the fix itself
// ---------------------------------------------------------------------------

section('arming at load: the decision, not the function');

check('unmuted + permission granted + panel closed -> the device is acquired', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'granted' });
  assert.strictEqual(h.api.startMuted, false, 'stored "false" must read as unmuted');
  await h.api.__runLoadArm();
  assert.strictEqual(h.env.initializeCalls, 1, 'the controller never initialised');
  assert.ok(h.env.hubClaims.has(AUDIO_CLAIM), 'no claim was held on the microphone');
  assert.strictEqual(h.env.trackStopped, false, 'the track never started');
  assert.ok(h.panel.classList.contains('open') === false,
    'arming must NOT open the panel -- that would be a third writer of the open class');
});

check('...and the wake word can then actually open the command centre', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'granted' });
  await h.api.__runLoadArm();
  assert.strictEqual(h.detector.fire(), true, 'the detector was not running');
  assert.ok(h.panel.classList.contains('open'),
    'onWakeWord did not reach panel.classList.add("open")');
  await h.drain();
  assert.strictEqual(h.env.wakeConversations, 1, 'wake must prepare one new conversation');
  assert.strictEqual(h.env.spoke, 'Hello, Reader.');
  assert.strictEqual(h.env.spoke, h.env.displayed, 'wake speaks the displayed briefing');
});

check('CONTROL: unexpected wake failures make the harness fail', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'granted', wakeBridgeFailure: true });
  await h.api.__runLoadArm();
  assert.strictEqual(h.detector.fire(), true);
  await assert.rejects(h.drain(), /injected wake bridge failure/);
  h.env.wakeTasks.length = 0;
  h.env.wakeErrors.length = 0;
});

check('Admin default off with no browser preference does NOT acquire', async () => {
  const h = buildHarness(frostSource, {
    stored: null,
    permission: 'granted',
    defaultMicEnabled: false,
  });
  assert.strictEqual(h.api.startMuted, true, 'an absent key must default to muted');
  await h.api.__runLoadArm();
  assert.strictEqual(h.env.initializeCalls, 0, 'a first-time visitor was armed');
  assert.strictEqual(h.env.gumCalls, 0, 'a first-time visitor reached the device');
});

check('Admin default on arms a first visit with no browser preference', async () => {
  const h = buildHarness(frostSource, {
    stored: null,
    permission: 'granted',
    defaultMicEnabled: true,
  });
  assert.strictEqual(h.api.startMuted, false, 'Admin default on must resolve to unmuted');
  await h.api.__runLoadArm();
  assert.strictEqual(h.env.initializeCalls, 1, 'the Admin default did not arm Frost');
});

check('repository default starts unmuted and arms only with existing permission', async () => {
  const defaults = resolveDefaults({});
  assert.strictEqual(defaults.frostMicEnabled, true);
  const clientDefaults = new Function('return ('
    + extractBlock(appSource, 'let featureDefaults =').replace('let featureDefaults =', '') + ');')();
  assert.strictEqual(clientDefaults.frostMicEnabled, defaults.frostMicEnabled);
  for (const permission of ['granted', 'prompt', 'denied']) {
    const h = buildHarness(frostSource, { stored: null, permission, defaultMicEnabled: defaults.frostMicEnabled });
    assert.strictEqual(h.api.startMuted, false);
    await h.api.__runLoadArm();
    assert.strictEqual(h.env.initializeCalls, permission === 'granted' ? 1 : 0);
    if (permission !== 'granted') assert.strictEqual(h.env.gumCalls, 0, 'login must not prompt for microphone access');
  }
});

check('an explicit Admin off setting survives the enabled repository default', () => {
  assert.strictEqual(resolveDefaults({ frostMicEnabled: false }).frostMicEnabled, false);
});

check('an explicit browser mute overrides the Admin default', async () => {
  const h = buildHarness(frostSource, {
    stored: 'true',
    permission: 'granted',
    defaultMicEnabled: true,
  });
  assert.strictEqual(h.api.startMuted, true);
  await h.api.__runLoadArm();
  assert.strictEqual(h.env.initializeCalls, 0, 'Admin default overrode an explicit mute');
});

check('an explicitly muted user does NOT acquire', async () => {
  const h = buildHarness(frostSource, { stored: 'true', permission: 'granted' });
  await h.api.__runLoadArm();
  assert.strictEqual(h.env.initializeCalls, 0, 'a muted user was armed');
  assert.strictEqual(h.env.gumCalls, 0, 'a muted user reached the device');
});

// ---------------------------------------------------------------------------
// Arm 2 -- consent
// ---------------------------------------------------------------------------

section('consent: a stored unmute is not consent to be asked');

check('permission "prompt" makes NO getUserMedia call at all', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'prompt' });
  await h.api.__runLoadArm();
  // "Not armed" is also satisfied by a dialog the user dismissed. The claim is
  // stronger than that: the device is never reached, so no dialog is raised.
  assert.strictEqual(h.env.gumCalls, 0, 'a permission prompt was raised at page load');
  assert.strictEqual(h.env.initializeCalls, 0, 'the controller initialised on "prompt"');
  assert.ok(h.env.permissionQueries > 0, 'the permission was never resolved at all');
});

check('permission "denied" makes NO getUserMedia call at all', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'denied' });
  await h.api.__runLoadArm();
  assert.strictEqual(h.env.gumCalls, 0, 'a denied device was reached anyway');
});

check('a browser with no Permissions API fails closed', async () => {
  const h = buildHarness(frostSource, { stored: 'false', noPermissionsApi: true });
  await h.api.__runLoadArm();
  // permState starts at 'prompt' and only a successful query can move it, so
  // an absent API must leave the load unarmed rather than falling through to
  // the device. Failing open here would raise a prompt on every page load in
  // exactly the browsers least able to describe why.
  assert.strictEqual(h.env.gumCalls, 0, 'an absent Permissions API reached the device');
  assert.strictEqual(h.env.initializeCalls, 0, 'an absent Permissions API armed anyway');
});

// ---------------------------------------------------------------------------
// Arm 3 -- mute is now the only teardown path
// ---------------------------------------------------------------------------

section('mute: the only remaining path that closes the device');

check('mute releases the hub claim and the track actually stops', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'granted' });
  await h.api.__runLoadArm();
  assert.strictEqual(h.env.trackStopped, false, 'precondition: the track is live');

  h.api.muteVoice();

  // Asserted on the device, not on the call. `pause()` would also "have been
  // called" while leaving the claim held and the track live.
  assert.strictEqual(h.env.hubClaims.size, 0, 'the microphone claim was not released');
  assert.strictEqual(h.env.trackStopped, true, 'the track never stopped');
  assert.strictEqual(h.api.isArmed(), false, 'the armed flag survived the mute');
});

check('mute -> unmute -> the wake word FIRES again', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'granted' });
  await h.api.__runLoadArm();
  h.api.muteVoice();
  assert.strictEqual(h.detector.fire(), false, 'precondition: a muted detector fires');

  // Exactly what app.js's unmute branch does.
  h.voiceController.muted = false;
  const ok = await h.api.armVoice();

  assert.strictEqual(ok, true, 'unmute reported failure');
  assert.strictEqual(h.detector.fire(), true, 'the detector never came back');
  assert.ok(h.panel.classList.contains('open'),
    'the wake word fired but the command centre did not open');
});

check('unmute after a muted load acquires ONCE, not twice', async () => {
  const h = buildHarness(frostSource, { stored: 'true', permission: 'granted' });
  await h.api.__runLoadArm();
  assert.strictEqual(h.env.initializeCalls, 0, 'precondition: a muted load is idle');

  h.voiceController.muted = false;
  await h.api.armVoice();
  assert.strictEqual(h.env.initializeCalls, 1, 'unmute did not acquire');

  // A second arm (panel open, say) must be a no-op rather than a second device.
  await h.api.armVoice();
  assert.strictEqual(h.env.initializeCalls, 1, 'the microphone was acquired twice');
});

check('failed initialization cannot latch the microphone as armed', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'granted' });
  const initialize = h.voiceController.initialize;
  h.voiceController.initialize = async () => {};
  assert.strictEqual(await h.api.armVoice(), false);
  assert.strictEqual(h.api.isArmed(), false);
  h.voiceController.initialize = initialize;
  assert.strictEqual(await h.api.armVoice(), true);
  assert.strictEqual(h.api.isArmed(), true);
});

check('resuming a failed trigger cannot report a live microphone', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'granted' });
  h.voiceController.wakeWordDetector = { running: false, suspended: false };
  h.voiceController.resumeListening = async () => {};
  assert.strictEqual(await h.api.startVoice(), false);
});

check('an explicit retry reacquires a previously unavailable wake microphone', async () => {
  const h = buildHarness(frostSource, { stored: 'false', permission: 'granted' });
  await h.api.armVoice();
  const trigger = h.voiceController.activeTrigger();
  trigger.running = false;
  trigger.state = 'unavailable';
  h.voiceController.resumeListening = async () => {
    throw new Error('Unavailable triggers need acquisition, not a paused-recorder resume');
  };
  assert.strictEqual(await h.api.startVoice(), true);
  assert.strictEqual(trigger.running, true);
});

// ---------------------------------------------------------------------------
// CONTROL ARMS
//
// Each mutates the shipped source and requires the suite to go red. A test
// that adds an arming path nobody calls would otherwise pass everything.
// Every mutation asserts it actually applied first -- a no-op replace would
// make the control pass by testing the unmodified code.
// ---------------------------------------------------------------------------

section('controls: each reverts one part of the fix and must go red');

function mutate(from, to) {
  assert.notStrictEqual(frostSource.indexOf(from), -1,
    `CONTROL MUTATION DID NOT APPLY, the control is vacuous: ${from}`);
  return frostSource.replace(from, to);
}

async function expectRed(source, run, what) {
  let threw = false;
  try {
    await run(source);
  } catch {
    threw = true;
  }
  assert.ok(threw, `${what} -- the suite stayed green with the fix reverted`);
}

check('CONTROL: removing the page-load arming line goes red', async () => {
  const mutated = mutate(LOAD_ARM_LINE, '/* arming removed */');
  await expectRed(mutated, async (src) => {
    const h = buildHarness(src, { stored: 'false', permission: 'granted' });
    await h.api.__runLoadArm();
    assert.strictEqual(h.env.initializeCalls, 1);
  }, 'arm-at-load was reverted');
});

check('CONTROL: mute using pause() instead of suspend() goes red', async () => {
  const mutated = mutate(
    "voiceController._suspendTriggerSources();",
    "voiceController._pauseTriggerSources();",
  );
  await expectRed(mutated, async (src) => {
    const h = buildHarness(src, { stored: 'false', permission: 'granted' });
    await h.api.__runLoadArm();
    h.api.muteVoice();
    assert.strictEqual(h.env.hubClaims.size, 0);
    assert.strictEqual(h.env.trackStopped, true);
  }, 'mute went back to pause()');
});

check('CONTROL: unmute routed through resume() instead of resumeFromSuspend() goes red', async () => {
  const mutated = mutate(
    'if (await voiceController.rearm()) return true;',
    'await voiceController.resumeListening(); return true;',
  );
  await expectRed(mutated, async (src) => {
    const h = buildHarness(src, { stored: 'false', permission: 'granted' });
    await h.api.__runLoadArm();
    h.api.muteVoice();
    h.voiceController.muted = false;
    await h.api.armVoice();
    assert.strictEqual(h.detector.fire(), true);
  }, 'unmute was routed through resume(), which refuses while suspended');
});

check('CONTROL: dropping the granted-only gate goes red', async () => {
  const mutated = mutate(
    "if (permState !== 'granted') {",
    'if (false) {',
  );
  await expectRed(mutated, async (src) => {
    const h = buildHarness(src, { stored: 'false', permission: 'prompt' });
    await h.api.__runLoadArm();
    assert.strictEqual(h.env.gumCalls, 0);
  }, 'the granted-only gate was removed and a page load raised a prompt');
});

// ---------------------------------------------------------------------------
// Cross-file: the contract the fake detector models must still be real
// ---------------------------------------------------------------------------

section('cross-file: the modelled contract still exists in the real classes');

check('CONTROL: the real detector still refuses resume() while suspended', () => {
  const at = wwdSource.indexOf('\n  resume() {');
  assert.notStrictEqual(at, -1, 'resume() was not found in WakeWordDetector.js');
  const body = wwdSource.slice(at, wwdSource.indexOf('\n  }', at));
  assert.ok(/if\s*\(\s*this\.suspended\s*\)\s*return;/.test(body),
    'the suspended guard is gone, so the fake models a contract that no longer holds');
});

check('CONTROL: suspend() still releases the hub claim in the real detector', () => {
  const at = wwdSource.indexOf('\n  suspend() {');
  assert.notStrictEqual(at, -1, 'suspend() was not found in WakeWordDetector.js');
  const body = wwdSource.slice(at, wwdSource.indexOf('\n  }', at));
  assert.ok(/release\(/.test(body), 'suspend() no longer releases anything');
});

check('app.js unmute goes through the converged arming path', () => {
  const at = appSource.indexOf("muteBtn.addEventListener('click'");
  assert.notStrictEqual(at, -1, 'the mute button handler was not found in app.js');
  const handler = appSource.slice(at, at + 2600);
  assert.ok(handler.includes('frost.armVoice'),
    'unmute does not reach armVoice(), so a suspended detector never comes back');
  assert.ok(handler.includes('frost.muteVoice'),
    'mute does not reach muteVoice(), so it cannot release the device');
  assert.ok(!/vc\.wakeWordDetector\.pause\(\);\s*\n\s*vc\._setState/.test(handler)
    || handler.includes('frost.muteVoice'),
    'mute still takes the pause() path unconditionally');
});

// ---------------------------------------------------------------------------

(async () => {
  for (const entry of queue) {
    if (entry.title) {
      console.log(`\n${entry.title}`);
      continue;
    }
    try {
      currentHarnesses = [];
      await entry.fn();
      for (const harness of currentHarnesses) await harness.drain();
      console.log(`  ok   ${entry.name}`);
      passed += 1;
    } catch (err) {
      console.log(`  FAIL ${entry.name}`);
      console.log(`       ${err.message}`);
      failed += 1;
    }
  }
  console.log(`\n${passed + failed} checks, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})();
