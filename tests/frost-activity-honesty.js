'use strict';

/**
 * The activity rail, and the removal of the fake audio level.
 *
 * These two things are tested together because they are the same commitment
 * pointing in opposite directions: the rail ADDS a readout and has to prove
 * every value in it was measured, and the orb amplitude REMOVES a readout that
 * never was.
 *
 * Written to pin PROPERTIES, not sites. The XSS work earlier in this release
 * found three innerHTML sinks by searching for the two that were already known,
 * and the lesson was that a test naming line numbers passes forever while the
 * defect moves. So:
 *
 *   - "no Math.random() reaches the orb's level setter" is checked against
 *     every call in the file, not against the two that were there in 5.1.4.
 *   - "the rail renders with textContent" is checked by asserting the absence
 *     of innerHTML in the activity builder, not by inspecting known lines.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..', 'public', 'js', 'app.js');
const FROST = path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js');

const appSrc = fs.readFileSync(APP, 'utf8');
const frostSrc = fs.readFileSync(FROST, 'utf8');

let checks = 0;
function check(label, fn) {
  fn();
  checks++;
  console.log('  ok  ' + label);
}

/**
 * Strip comments before searching for code.
 *
 * Every one of these files documents the thing it removed, by name, in prose --
 * the comment above the streaming pulse literally contains the text
 * "Math.random()" twice while the code contains it zero times. A grep over raw
 * source would therefore report the defect as present precisely BECAUSE it was
 * fixed carefully, which is the most annoying possible false positive.
 *
 * This is the same control the error-honesty suite needed and it caught a real
 * failure there, so it is not hypothetical.
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

const appCode = stripComments(appSrc);
const frostCode = stripComments(frostSrc);

console.log('\nfrost-activity-honesty');
console.log('  --- control: comment stripping actually works ---');

check('stripComments removes a block comment mentioning Math.random', function () {
  const sample = '/* uses Math.random() */\nvar x = 1;';
  assert.ok(
    !/Math\.random/.test(stripComments(sample)),
    'the stripper does not remove block comments, so every assertion below is ' +
    'searching prose as well as code and is worthless'
  );
});

check('stripComments keeps real code', function () {
  const sample = '/* comment */\nvar x = Math.random();';
  assert.ok(
    /Math\.random/.test(stripComments(sample)),
    'the stripper removes code as well as comments, so the assertions below ' +
    'would pass against an empty string'
  );
});

check('stripComments does not eat a URL', function () {
  assert.ok(
    /example\.com/.test(stripComments("var u = 'https://example.com/x';")),
    'the // rule is eating protocol-relative content inside strings'
  );
});

console.log('  --- the orb amplitude is measured or absent, never random ---');

/**
 * Find every call to the orb's level setter and return its argument text.
 *
 * Deliberately not a line-number lookup. If someone adds a third pulse in a
 * year this finds it too, which is the entire point.
 */
function audioLevelArgs(src) {
  const out = [];
  const re = /_frostSetAudioLevel\s*\(/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    let i = re.lastIndex;
    let depth = 1;
    let arg = '';
    while (i < src.length && depth > 0) {
      const c = src[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      if (depth > 0) arg += c;
      i++;
    }
    out.push(arg.trim());
  }
  return out;
}

const levelArgs = audioLevelArgs(appCode);

check('the orb level setter is actually called somewhere', function () {
  assert.ok(
    levelArgs.length >= 3,
    'found ' + levelArgs.length + ' calls to _frostSetAudioLevel. Expected at ' +
    'least 3 (the definition site plus the pulses). A near-zero count means ' +
    'the extractor is broken and every assertion below is passing on an empty ' +
    'list -- a null wearing a pass.'
  );
});

check('no call to the orb level setter is fed by Math.random', function () {
  const random = levelArgs.filter(function (a) { return /Math\.random/.test(a); });
  assert.deepStrictEqual(
    random, [],
    'These calls drive the orb from a random number:\n  ' +
    random.join('\n  ') +
    '\nThe orb is Frost\'s state indicator. Driving it from noise makes it ' +
    'read as reacting to audio while nothing is being heard or spoken, which ' +
    'is what addendum 352 forbids. Drive it from token arrival rate while ' +
    'streaming, or from a deterministic cadence while waiting.'
  );
});

check('the streaming pulse is driven by observed token deltas', function () {
  assert.ok(
    /tokensSinceTick\s*\+\+/.test(appCode),
    'nothing increments a token counter, so the streaming amplitude cannot be ' +
    'measuring anything'
  );
  assert.ok(
    /tokensSinceTick\s*\/\s*\d+/.test(appCode),
    'the token counter is incremented but never used to compute a level'
  );
});

check('the waiting cadence is deterministic, not random', function () {
  // Scoped to showTyping rather than searched across the file.
  //
  // The first version of this assertion tested `/Math\.sin\(/` against all of
  // app.js and a mutation that deleted the cadence outright still passed --
  // because the file has dozens of particle systems using Math.sin for snow and
  // bubbles. The instrument worked perfectly and was answering a different
  // question: "does this file contain a sine anywhere" rather than "is the
  // typing pulse a cadence". Caught by mutation testing, not by reading it.
  const start = appCode.indexOf('function showTyping');
  assert.ok(start > -1, 'showTyping not found; extractor is broken');
  const end = appCode.indexOf('function hideTyping', start);
  assert.ok(end > start, 'could not bound showTyping; extractor is broken');

  const body = appCode.slice(start, end);

  assert.ok(
    /_frostSetAudioLevel/.test(body),
    'control: showTyping no longer drives the orb at all, so the assertion ' +
    'below is not measuring the thing it names'
  );
  assert.ok(
    /Math\.sin\(/.test(body),
    'the typing pulse should be a deterministic cadence. A cadence says ' +
    '"waiting"; jitter says "reacting to sound that is not there". Nothing is ' +
    'measurable before the first token arrives, so the honest answer is to ' +
    'stop claiming to be a level meter -- not to pick a better fake.'
  );
});

console.log('  --- the rail reports only what was measured ---');

check('activity events carry a rounded duration or null, never a guess', function () {
  assert.ok(
    /ms:\s*typeof ms === 'number' && isFinite\(ms\)\s*\?\s*Math\.round\(ms\)\s*:\s*null/.test(appCode),
    'recordActivity must pass through a real number or null. Substituting 0 ' +
    'for "not measured" makes an unmeasured field indistinguishable from a ' +
    'measured zero -- the exact defect the header meters were built to avoid.'
  );
});

check('durations come from performance.now() around the real request', function () {
  assert.ok(
    /var searchStarted = performance\.now\(\)/.test(appCode),
    'the search duration is not taken from a clock reading before the fetch'
  );
  assert.ok(
    /var chatStarted = performance\.now\(\)/.test(appCode),
    'the chat duration is not taken from a clock reading before the fetch'
  );
});

check('a failed call is recorded as failed, not omitted', function () {
  const failing = appCode.match(/recordActivity\([^;]*?,\s*false\s*\)/g) || [];
  assert.ok(
    failing.length >= 2,
    'found ' + failing.length + ' failure records. Both the search and the ' +
    'chat path must record their failures: a rail that only logs successes ' +
    'reports a broken pipeline as an idle one.'
  );
});

check('the failure record keeps the status that caused it', function () {
  assert.ok(
    /'failed, HTTP ' \+ err\.status/.test(appCode),
    'the chat failure record collapses every cause into one word. That is the ' +
    'defect fixed in 5.1.4 -- an error branch must not erase what happened.'
  );
});

console.log('  --- the rail is absent until something real happens ---');

check('the activity panel is not attached at build time', function () {
  const buildRegion = frostCode.slice(
    frostCode.indexOf('function buildCommandCenterSurface'),
    frostCode.indexOf('const surfaceEls')
  );
  assert.ok(buildRegion.length > 500, 'failed to locate the builder; extractor is broken');

  assert.ok(
    /if \(!nativeActivityEnabled && !actPanel\.isConnected\)/.test(buildRegion),
    'the activity panel must attach itself on first real event. A heading over ' +
    'an empty box reads as broken; an absent rail reads as absent.'
  );

  // The panel is appended to the rail ONLY from inside addActivity.
  const appends = buildRegion.match(/railRight\.appendChild\(/g) || [];
  assert.strictEqual(
    appends.length, 1,
    'expected exactly one railRight.appendChild, inside addActivity. Found ' +
    appends.length + '. A second one at build time would attach the panel ' +
    'before any activity existed.'
  );
});

check('the with-right class is added only alongside real content', function () {
  const eager = /if \(railRight\.childElementCount > 0\) surface\.classList\.add\('frost-cc-with-right'\)/.test(frostCode);
  assert.ok(
    !eager,
    'the right rail still reserves a grid column from a build-time child count. ' +
    'It is empty at build time by design now, so this either does nothing or ' +
    'reserves a column for content that has not arrived.'
  );
});

console.log('  --- the rail does not become a fourth injection site ---');

check('the activity builder uses textContent, never innerHTML', function () {
  const start = frostCode.indexOf('function addActivity');
  assert.ok(start > -1, 'addActivity not found; extractor is broken');
  const end = frostCode.indexOf('window.addEventListener(\'frost:activity\'', start);
  assert.ok(end > start, 'could not bound addActivity; extractor is broken');

  const body = frostCode.slice(start, end);

  assert.ok(
    /textContent/.test(body),
    'control: addActivity does not set textContent anywhere, so the negative ' +
    'assertion below is not measuring a renderer'
  );
  assert.ok(
    !/innerHTML/.test(body),
    'addActivity writes innerHTML. A search query is the owner\'s own typing, ' +
    'but the result count and model name pass through here too, and this ' +
    'release has already found three innerHTML sinks in the chat region. Do ' +
    'not add a fourth.'
  );
});

console.log('\n  ' + checks + ' checks passed\n');
