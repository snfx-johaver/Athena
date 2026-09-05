'use strict';

/**
 * Every path that opens the microphone must ask for the same audio processing.
 *
 * The owner reported a Google Home about three metres away being recorded as
 * his own speech. Automatic gain control is a documented mechanism for exactly
 * that: it raises input gain until something reaches its target level, and in a
 * quiet room the only candidate is the distant speaker. It was never specified,
 * so it took the browser default, which is on.
 *
 * Turning it off is not claimed to fix the case. What this suite defends is
 * narrower and checkable:
 *
 *   1. autoGainControl is stated explicitly rather than left to the browser.
 *      An unstated constraint is not a decision, it is whatever Chrome shipped.
 *   2. EVERY live recording path uses the same set. There were two, and they
 *      disagreed -- the shared hub had tuned constraints and the legacy Whisper
 *      fallback asked for a bare `{ audio: true }`. A fix verified on one path
 *      and reported as shipped is the exact failure this release keeps finding.
 *   3. The legacy path resolves the hub at CALL time. app.js is loaded before
 *      AudioHub.js, so a module-level `const c = window.FrostAudioHub...` would
 *      be undefined at parse time and would silently hand every user the
 *      fallback object instead. That would still pass a naive "does it mention
 *      the constraints" check, so it is asserted directly.
 *
 * Point 3 is the one with teeth. It is a bug that would produce correct-looking
 * source, correct-looking behaviour on any machine where the fallback happens
 * to match, and no error anywhere.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
  }
}

const hubSource = read('public/js/frost/AudioHub.js');
const appSource = read('public/js/app.js');
const hub = require(path.join(root, 'public/js/frost/AudioHub.js'));

// Strip comments before asserting anything about CODE.
//
// This is not tidiness. The first version of this suite searched raw source for
// `window.FrostAudioHub`, and the reference it found was the one inside the
// comment explaining why the reference has to be there. Replacing the real
// lookup with `var hub = null` left the check passing: the prose satisfied the
// assertion that exists to enforce the code. A mutation caught it; reading the
// suite would not have.
function stripComments(source) {
  // Blank out comment bodies but keep every newline, so byte offsets and line
  // numbers still line up with the original.
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

const appCode = stripComments(appSource);
const hubCode = stripComments(hubSource);

console.log('microphone constraints');

// ---------------------------------------------------------------------------
// 1. The constraint set itself
// ---------------------------------------------------------------------------

check('the hub exports its constraint set so other paths can share it', () => {
  assert.ok(hub.DEFAULT_CONSTRAINTS, 'DEFAULT_CONSTRAINTS is not exported');
  assert.strictEqual(typeof hub.DEFAULT_CONSTRAINTS, 'object');
});

check('autoGainControl is stated explicitly, not left to the browser default', () => {
  assert.ok(
    Object.prototype.hasOwnProperty.call(hub.DEFAULT_CONSTRAINTS, 'autoGainControl'),
    'autoGainControl is absent, so the browser decides. Chrome decides "on", '
    + 'which is the mechanism that lifts a distant source to near-field level.'
  );
});

check('autoGainControl is explicitly requested', () => {
  assert.strictEqual(
    hub.DEFAULT_CONSTRAINTS.autoGainControl, true,
    'the shared hub must explicitly request the configured browser audio pipeline'
  );
});

check('the constraints that were already correct are still there', () => {
  assert.strictEqual(hub.DEFAULT_CONSTRAINTS.channelCount, 1);
  assert.strictEqual(hub.DEFAULT_CONSTRAINTS.echoCancellation, true);
  assert.strictEqual(hub.DEFAULT_CONSTRAINTS.noiseSuppression, true);
});

check('the comment stripper actually removes comments', () => {
  // Without this the whole suite is worthless in a specific, silent way: a
  // stripComments that returned its input unchanged would make every check
  // below pass exactly as they did when they were matching prose. The control
  // has to be one that MUST fail if the stripper is a no-op.
  const sample = 'var a = 1; // window.FrostAudioHub\n/* window.FrostAudioHub */ var b = 2;';
  const out = stripComments(sample);
  assert.ok(!/window\.FrostAudioHub/.test(out), 'stripper left comment text behind');
  assert.ok(/var a = 1;/.test(out) && /var b = 2;/.test(out), 'stripper ate real code');
  assert.strictEqual(
    out.split('\n').length, sample.split('\n').length,
    'stripper changed the line count, so offsets no longer match the original'
  );
  // And it must be doing something to the real files, not just the sample.
  assert.ok(
    appCode.length === appSource.length && appCode !== appSource,
    'stripper made no change to app.js, or changed its length'
  );
});

check('the value is not left unexplained', () => {
  // This asserts an explanation EXISTS. It cannot judge whether the
  // explanation is any good -- a mutation that degraded the wording survived
  // it, correctly, and the check is named for what it can actually do.
  const idx = hubSource.indexOf('const DEFAULT_CONSTRAINTS');
  assert.ok(idx > 0, 'DEFAULT_CONSTRAINTS declaration not found');
  const preamble = hubSource.slice(Math.max(0, idx - 2200), idx);
  const commentOnly = preamble.length - stripComments(preamble).replace(/ /g, '').length;
  assert.ok(
    /autoGainControl/.test(preamble),
    'the constraint is set with no explanation above it; the next person will '
    + 'read the explicit audio-processing decision as arbitrary and delete it'
  );
  assert.ok(
    hubSource.includes('Joris') && hubSource.includes('real-device verification'),
    'the rationale must explain both the barge-in purpose and the limit of '
    + 'what a browser constraint can prove'
  );
});

// ---------------------------------------------------------------------------
// 2. Every recording path uses it
// ---------------------------------------------------------------------------

// Find every getUserMedia call and pull out its argument text, so the assertion
// is about what is REQUESTED rather than about what happens to be nearby.
function getUserMediaArgs(source) {
  const out = [];
  const re = /getUserMedia\s*\(/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let end = -1;
    for (let i = open; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end > open) {
      out.push({ index: m.index, arg: source.slice(open + 1, end).trim() });
    }
  }
  return out;
}

check('the argument extractor finds the calls it is supposed to find', () => {
  // A control on the instrument. If this returns nothing, every assertion
  // below it passes vacuously -- which is how a suite reports success while
  // measuring an empty set.
  const inApp = getUserMediaArgs(appCode);
  const inHub = getUserMediaArgs(hubCode);
  assert.ok(inApp.length > 0, 'no getUserMedia calls found in app.js');
  assert.ok(inHub.length > 0, 'no getUserMedia calls found in AudioHub.js');
});

check('no recording path asks for a bare `{ audio: true }`', () => {
  const bare = getUserMediaArgs(appCode)
    .filter((c) => /\baudio\s*:\s*true\b/.test(c.arg));
  assert.strictEqual(
    bare.length, 0,
    `${bare.length} call(s) in app.js still request unconstrained audio: `
    + bare.map((c) => c.arg).join(' | ')
  );
});

check('the legacy Whisper fallback records with the shared constraint set', () => {
  const idx = appCode.indexOf('function startWhisperRecording');
  assert.ok(idx > 0, 'startWhisperRecording not found');
  // Bound the region at the getUserMedia call itself rather than by a
  // character count, so a nearby-but-unrelated mention cannot satisfy this.
  const calls = getUserMediaArgs(appCode).filter((c) => c.index > idx);
  assert.ok(calls.length > 0, 'startWhisperRecording no longer opens a microphone');
  const body = appCode.slice(idx, calls[0].index);
  assert.ok(
    /FrostAudioHub/.test(body) && /DEFAULT_CONSTRAINTS/.test(body),
    'the fallback recorder does not source its constraints from the hub'
  );
  assert.ok(
    /autoGainControl\s*:\s*true/.test(body),
    'the fallback object used when the hub is unavailable must request the same '
    + 'audio-processing constraints'
  );
});

check('the permission probe is exempt, and only because it records nothing', () => {
  // Frost.js opens a stream purely to trigger the permission prompt and stops
  // it immediately. Constraints there are irrelevant -- but that has to be
  // true, not assumed.
  const frostSource = stripComments(read('public/js/frost/Frost.js'));
  const calls = getUserMediaArgs(frostSource).filter((c) => /\baudio\s*:\s*true\b/.test(c.arg));
  for (const call of calls) {
    const after = frostSource.slice(call.index, call.index + 400);
    assert.ok(
      /getTracks\(\)\.forEach\(\s*t\s*=>\s*t\.stop\(\)\s*\)/.test(after)
      || /stopStream/.test(after),
      'an unconstrained getUserMedia in Frost.js does not immediately stop its '
      + 'tracks, so it is a recording path and must use the shared constraints'
    );
  }
});

// ---------------------------------------------------------------------------
// 3. The call-time resolution
// ---------------------------------------------------------------------------

check('app.js is loaded before AudioHub.js, so the ordering hazard is real', () => {
  // If this ever stops being true the hazard disappears and the check below
  // becomes theatre. Better to find that out here than to keep asserting
  // against a problem that no longer exists.
  const html = read('public/index.html');
  const appAt = html.indexOf('/js/app.js');
  const hubAt = html.indexOf('/js/frost/AudioHub.js');
  assert.ok(appAt > 0 && hubAt > 0, 'one of the two scripts is not in index.html');
  assert.ok(
    appAt < hubAt,
    'AudioHub now loads first. The call-time requirement below is no longer '
    + 'load-bearing -- re-read it before trusting it.'
  );
});

check('the hub reference is resolved inside the function, not at module level', () => {
  const idx = appCode.indexOf('function startWhisperRecording');
  const uses = [];
  const re = /window\.FrostAudioHub/g;
  let m;
  while ((m = re.exec(appCode)) !== null) uses.push(m.index);
  assert.ok(uses.length > 0, 'app.js never references the hub');
  for (const at of uses) {
    assert.ok(
      at > idx,
      'window.FrostAudioHub is referenced before startWhisperRecording. If that '
      + 'is at module scope it evaluates to undefined, because app.js is parsed '
      + 'before AudioHub.js has run -- and every user silently gets the fallback.'
    );
  }
});

check('both files still parse', () => {
  /* eslint-disable no-new-func */
  assert.doesNotThrow(() => new Function(appSource), 'app.js does not parse');
  assert.doesNotThrow(() => new Function(hubSource), 'AudioHub.js does not parse');
});

console.log('');
console.log(`passed ${passed}   failed ${failed}`);
if (failed > 0) process.exit(1);
