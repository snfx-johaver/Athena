/**
 * The orb was a VU meter wearing a presence layer's clothes.
 *
 * `initFrostParticles` had exactly one input: `frostAudioLevel`. That scalar is
 * MICROPHONE AMPLITUDE -- it visualises Joris speaking, not Frost's state. So
 * `idle`, `thinking` and `executing` were pixel-identical, because all three sit
 * at level 0 and the only thing the renderer could see was level.
 *
 * The structural fault underneath: one wire carried three incompatible meanings
 * -- real mic amplitude, a deterministic "waiting" cadence during typing, and a
 * literal zero for idle. By the time the signal reached the renderer the
 * distinction between "waiting for the model" and "listening to a silent room"
 * had already been erased, so no amount of cleverness downstream could recover
 * it.
 *
 *   LEVEL AND STATE ARE DIFFERENT SIGNALS AND MUST NOT SHARE A WIRE.
 *
 * Level still drives size and motion. State now drives hue and a ring. The ring
 * is the load-bearing part and its alpha is deliberately independent of level,
 * because the states that were indistinguishable are exactly the ones at level
 * 0. Anything that faded with amplitude would rebuild the blindness.
 *
 * HONESTY ABOUT COVERAGE -- the point these checks defend hardest:
 * ten states are MAPPED, six are REACHABLE. `stateFromFlags` collapses
 * VoiceController's booleans and can only emit idle / arming / listening /
 * transcribing / thinking / speaking. `executing`, `interrupted`, `degraded` and
 * `error` have a transition table, CSS rules and passing tests, and NO PRODUCER
 * anywhere at runtime. A mapping is not a producer. These checks assert the
 * mapping exists AND assert the four are still unreachable, so that the day one
 * acquires a producer this test fails and forces the claim to be updated rather
 * than letting "ten states" quietly become folklore.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const frostJs = fs.readFileSync(path.join(root, 'public/js/frost/Frost.js'), 'utf8');
const stateJs = fs.readFileSync(path.join(root, 'public/js/frost/FrostState.js'), 'utf8');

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

console.log('\nfrost orb state channel\n');

// ---- the channel exists and is separate from level ------------------------

check('the orb has a state channel distinct from the level channel', () => {
  assert.ok(/window\._frostSetVisualState = function/.test(appJs),
    'no state setter -- the orb would still have level as its only input');
  assert.ok(/window\._frostSetAudioLevel = function/.test(appJs),
    'the level channel disappeared; these are meant to coexist, not replace');
});

check('the state setter does not write the level, and vice versa', () => {
  // The failure that would silently undo the whole change: routing state back
  // through the amplitude scalar, which re-merges the two signals.
  const setter = appJs.match(/window\._frostSetVisualState = function[\s\S]*?\n {6}\};/);
  assert.ok(setter, 'could not extract the state setter');
  assert.ok(!/frostAudioLevel/.test(setter[0]),
    'the state setter touches frostAudioLevel -- the two signals are merged again');
  const lvl = appJs.match(/window\._frostSetAudioLevel = function[^\n]*\n/);
  assert.ok(lvl && !/frostVisualState/.test(lvl[0]),
    'the level setter writes the visual state');
});

check('chat and corner share markup, renderer and backing canvas size', () => {
  assert.match(appJs, /initWidgetParticles\(orb\.querySelector\('\.frost-avatar-canvas'\), false\)/);
  assert.match(appJs, /initWidgetParticles\(panel\.querySelector\('\.frost-avatar-canvas'\), true\)/);
  assert.match(appJs, /class="frost-avatar-canvas" width="312" height="312"/);
  assert.equal((appJs.match(/frostAvatarMarkup \+/g) || []).length, 2);
  assert.match(appJs, /panel\.className = 'frost-panel frost-widget-avatar'/);
  assert.doesNotMatch(appJs, /initPanelParticles|drawPanelParticles/);
  assert.doesNotMatch(frostJs, /mountFrostHologram/);
});

check('hidden Frost canvases do not render their particle fields', () => {
  assert.match(
    appJs,
    /if \(document\.hidden \|\| panel\.classList\.contains\('open'\) !== inPanel\) \{\s*requestAnimationFrame\(drawParticles\);\s*return;/,
    'the shared renderer must draw only the visible widget or header',
  );
  assert.match(appJs, /if \(!canvas\.isConnected\) return/);
});

check('actual shared renderer switches canvases, preserves measured audio and stops hidden drawing', () => {
  const start = appJs.indexOf('      function initWidgetParticles(');
  const end = appJs.indexOf('      var messagesEl', start);
  assert.ok(start > 0 && end > start);
  const colors = appJs.match(/var FROST_STATE_HUE = \{[\s\S]*?\n {6}\};/)[0];
  let open = false, hidden = false, level = 0;
  function canvas() {
    const result = { width: 312, height: 312, clears: 0, radii: [], isConnected: true };
    result.getContext = () => ({
      clearRect() { result.clears++; },
      createRadialGradient() { return { addColorStop() {} }; },
      beginPath() {}, fill() {}, stroke() {},
      arc(x, y, radius) { result.radii.push(radius); },
    });
    return result;
  }
  const frames = [];
  const context = vm.createContext({
    window: { _frostReadVisualAudio: () => ({ level }) },
    document: { get hidden() { return hidden; } },
    panel: { classList: { contains: () => open } },
    frostAudioLevel: 1, frostVisualState: 'idle', console,
    requestAnimationFrame: callback => frames.push(callback),
  });
  vm.runInContext(colors + appJs.slice(start, end) + '\nglobalThis.mount = initWidgetParticles;', context);
  const corner = canvas(), chat = canvas();
  context.mount(corner, false);
  context.mount(chat, true);
  function frame() {
    frames.splice(0).forEach(callback => callback(1000));
  }
  frame();
  assert.equal(corner.clears, 1);
  assert.equal(chat.clears, 0);
  assert.equal(corner.radii[0], 56, 'measured silence must override stale legacy amplitude');
  open = true;
  level = .5;
  frame();
  assert.equal(corner.clears, 1);
  assert.equal(chat.clears, 1);
  assert.equal(chat.radii[0], 62);
  hidden = true;
  frame();
  assert.equal(chat.clears, 1);
  assert.equal(corner.clears, 1);
  open = false;
  hidden = false;
  frame();
  assert.equal(corner.clears, 2, 'closing chat resumes the corner without a timer or click assumption');
  corner.isConnected = false;
  chat.isConnected = false;
  frame();
  assert.equal(frames.length, 0, 'detached avatars stop scheduling work');
});

check('one stylesheet scales the same avatar to 96px in chat and 64px in the corner', () => {
  const css = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
  const pageCss = fs.readFileSync(path.join(root, 'public/frost/page.css'), 'utf8');
  assert.match(css, /\.frost-avatar\s*\{[^}]*--frost-avatar-size: 96px/);
  assert.match(css, /\.frost-orb \.frost-avatar\s*\{[^}]*--frost-avatar-size: 64px/);
  assert.match(css, /\.frost-avatar-canvas\s*\{[^}]*width: 162\.5%;[^}]*height: 162\.5%/);
  assert.match(css, /\.frost-avatar-icon\s*\{[^}]*font-size: calc\(var\(--frost-avatar-size\) \* \.375\)/);
  assert.doesNotMatch(pageCss, /\.frost-panel-(?:orb|canvas|icon)\s*\{/);
});

check('an unknown state name is ignored, not silently rendered as idle', () => {
  // Falling back to `idle` would make a state-machine fault look exactly like
  // rest, which is the conflation this change exists to remove.
  const setter = appJs.match(/window\._frostSetVisualState = function[\s\S]*?\n {6}\};/)[0];
  assert.ok(/FROST_STATE_HUE\[name\] !== undefined/.test(setter),
    'unknown names are not screened against the known map');
  assert.ok(!/= *'idle'/.test(setter.replace(/\/\/[^\n]*/g, '')),
    'the setter falls back to idle for an unknown name');
});

// ---- the renderer actually consumes it ------------------------------------

const drawFn = (() => {
  const m = appJs.match(/function drawParticles\(time\) \{[\s\S]*?\n {8}\}/);
  assert.ok(m, 'could not extract drawParticles -- the test cannot run');
  return m[0];
})();

check('the renderer reads the state, not only the level', () => {
  assert.ok(/frostVisualState/.test(drawFn),
    'drawParticles never reads frostVisualState, so the channel is inert');
});

check('the state ring is drawn at a level-INDEPENDENT alpha', () => {
  // The single most important property here. idle/thinking/executing all sit at
  // level 0; a ring whose alpha scaled with `lvl` would vanish in exactly the
  // cases it exists to separate.
  const ring = drawFn.match(/ctx\.strokeStyle = [^\n]*\n/);
  assert.ok(ring, 'no ring stroke is drawn');
  assert.ok(!/lvl|frostAudioLevel/.test(ring[0]),
    'the ring alpha depends on level, so state is invisible at silence -- ' +
    'which is precisely the case that was broken');
});

check('the ring radius does not scale with level either', () => {
  const arcs = drawFn.match(/ctx\.arc\(cx, cy, 50[^)]*\)/g) || [];
  assert.ok(arcs.length >= 1, 'the ring arc is missing');
  arcs.forEach(a => assert.ok(!/lvl/.test(a),
    `ring arc scales with level: ${a}`));
});

check('busy states get a second, non-colour signal', () => {
  // Colour alone is not a signal for a reader with a colour deficiency. Same
  // reasoning as the dotted underline on a stale board.
  assert.ok(/var busy = frostVisualState ===/.test(drawFn),
    'no busy-state distinction beyond hue');
  // A mutation survivor: asserting `sweep` merely EXISTS passes against
  // `var sweep = 0`, which is a stationary arc -- i.e. no second signal at
  // all, only a shorter ring. The claim is that it MOVES, so the assertion
  // has to be that it derives from the frame clock.
  const sweep = drawFn.match(/var sweep = [^\n]*/);
  assert.ok(sweep, 'the busy arc has no sweep');
  assert.ok(/\btime\b/.test(sweep[0]),
    `the busy arc does not advance with time, so it is static and conveys ` +
    `nothing beyond colour: ${sweep[0]}`);
  assert.ok(/ctx\.arc\(cx, cy, 50, sweep, sweep \+/.test(drawFn),
    'the sweep is computed but not used to draw the arc');
});

check('hue is eased, and eases the short way around the wheel', () => {
  assert.ok(/hueNow/.test(drawFn), 'hue is not eased at all');
  assert.ok(/\+ 540\) % 360\) - 180/.test(drawFn),
    'hue interpolation does not take the shortest path, so 350 -> 10 sweeps ' +
    'backwards through the whole spectrum');
});

check('the hue TARGET is derived from the state, not a constant', () => {
  // A genuine mutation survivor caught this: replacing
  // FROST_STATE_HUE[frostVisualState] with a literal left every other check
  // green, because `frostVisualState` still appeared elsewhere in the function
  // (the busy test) and `hueNow` still existed. Easing a constant is still a
  // constant. The claim is about where the target COMES FROM, so that is what
  // has to be asserted -- presence of the name somewhere in the function is
  // the same mistake as presence of a class name proving a branch is live.
  const target = drawFn.match(/var hueTarget = [^\n]*/);
  assert.ok(target, 'no hue target is computed');
  assert.ok(/FROST_STATE_HUE\[\s*frostVisualState\s*\]/.test(target[0]),
    'the hue target does not read frostVisualState, so the orb eases toward a ' +
    `fixed colour and shows no state: ${target[0]}`);
  // And the eased value must actually be the one that reaches the canvas.
  assert.ok(/dh = \(\(hueTarget - hueNow/.test(drawFn),
    'the eased hue is not driven by the target');
  assert.ok(/hsla\('\s*\+ hueNow/.test(drawFn.replace(/\s*\+\s*/g, ' + ')),
    'hueNow never reaches a fill or stroke colour');
});

// ---- the producer ----------------------------------------------------------

check('the orb is fed from the SAME derived name as the other consumers', () => {
  // Three parallel derivations could drift; one broadcast cannot.
  const block = frostJs.match(/if \(name\) \{[\s\S]*?\n {6}\}/);
  assert.ok(block, 'could not find the name broadcast block in Frost.js');
  assert.ok(/_frostSetVisualState\(name\)/.test(block[0]),
    'the orb is not fed from the derived state name');
  assert.ok(/modes\.setVoiceState\(name\)/.test(block[0]),
    'the block no longer feeds the mode classes -- consumers have diverged');
});

check('the orb call is guarded, so a missing avatar breaks nothing else', () => {
  const block = frostJs.match(/if \(name\) \{[\s\S]*?\n {6}\}/)[0];
  assert.ok(/window\._frostSetVisualState &&|if \(typeof window[^\n]*_frostSetVisualState\)/.test(block)
    || /window\._frostSetVisualState\) \{/.test(block),
    'the orb call is unguarded; on a layout without the orb it would throw and ' +
    'take mode switching and latency recording down with it');
});

check('MUST-FAIL CONTROL: removing the broadcast is detected', () => {
  const mutated = frostJs.replace('window._frostSetVisualState(name);', '');
  assert.notStrictEqual(mutated, frostJs, 'the mutation did not apply');
  const block = mutated.match(/if \(name\) \{[\s\S]*?\n {6}\}/)[0];
  assert.ok(!/_frostSetVisualState\(name\)/.test(block),
    'the producer check cannot detect its own removal');
});

// ---- honesty about coverage ------------------------------------------------

const REACHABLE = ['idle', 'arming', 'listening', 'transcribing', 'thinking', 'speaking'];
const UNREACHABLE = ['executing', 'interrupted', 'degraded', 'error'];

check('every state stateFromFlags can emit has a hue', () => {
  // Both halves are asserted: that the six are genuinely PRODUCED (read from
  // FrostState.js, not assumed), and that each has a mapping. A produced state
  // with no hue would be screened out by the setter -- a state that exists and
  // cannot be seen.
  const fn = stateJs.match(/function stateFromFlags\(flags\) \{[\s\S]*?\n\}/)[0];
  REACHABLE.forEach(s => {
    assert.ok(new RegExp(`return STATES\\.${s.toUpperCase()}\\b`).test(fn),
      `${s} is listed as reachable but stateFromFlags never returns it -- the ` +
      'reachable set in this file is out of date');
    assert.ok(new RegExp(`\\b${s}: \\d+`).test(appJs),
      `${s} is produced by stateFromFlags but has no hue`);
  });
});

check('all ten states are mapped, so a new producer needs no avatar change', () => {
  UNREACHABLE.forEach(s => {
    assert.ok(new RegExp(`\\b${s}: \\d+`).test(appJs), `${s} has no hue mapping`);
  });
});

check('THE HONESTY CHECK: the four unreachable states still have no producer', () => {
  // This is the check that must fail loudly the day someone wires one up, so
  // the "ten states" claim gets corrected rather than becoming folklore.
  //
  // FIRST VERSION OF THIS CHECK WAS VACUOUS. It searched for `return 'executing'`
  // -- a string literal -- but stateFromFlags returns `STATES.EXECUTING`, a
  // constant. It could never have matched, so it passed for the wrong reason and
  // would have kept passing after someone added the producer. Its must-fail
  // control is the only thing that caught it, which is the entire argument for
  // pairing every claim with a mutation that should break it.
  const fn = stateJs.match(/function stateFromFlags\(flags\) \{[\s\S]*?\n\}/);
  assert.ok(fn, 'could not extract stateFromFlags');
  UNREACHABLE.forEach(s => {
    const constName = s.toUpperCase();
    assert.ok(!new RegExp(`return STATES\\.${constName}\\b`).test(fn[0]),
      `stateFromFlags now returns STATES.${constName} -- '${s}' is REACHABLE. ` +
      'Update the coverage claim in this file, in app.js and in any report ' +
      'that says six.');
  });
  // Guard against the inverse rot: if the function stops using the STATES
  // constants, the pattern above silently stops being able to match.
  assert.ok(/return STATES\.[A-Z]+/.test(fn[0]),
    'stateFromFlags no longer returns STATES.* constants, so this check can no ' +
    'longer detect anything');
});

check('MUST-FAIL CONTROL: the honesty check can see a new producer', () => {
  const fn = stateJs.match(/function stateFromFlags\(flags\) \{[\s\S]*?\n\}/)[0];
  const mutated = fn.replace('return STATES.IDLE', 'return STATES.EXECUTING');
  assert.notStrictEqual(mutated, fn, 'the mutation did not apply');
  assert.ok(/return STATES\.EXECUTING\b/.test(mutated),
    'the honesty check would not notice a state acquiring a producer');
});

check('the hue map has exactly ten entries -- no more, no fewer', () => {
  const m = appJs.match(/var FROST_STATE_HUE = \{[\s\S]*?\n {6}\};/);
  assert.ok(m, 'could not extract FROST_STATE_HUE');
  const keys = (m[0].match(/^\s{8}[a-z]+:/gm) || []).length;
  assert.strictEqual(keys, 10,
    `the map has ${keys} states; the presence layer is specified as ten`);
});

console.log(`\n  passed ${passed}  failed ${failed}\n`);
if (failed) process.exit(1);
