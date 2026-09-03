// FrostModes: the mode is derived, never assigned.
//
// The bug class this defends against is the interface getting stuck in the
// wrong mode -- full screen after a turn ended, or ambient while Frost is
// talking. That happens when several handlers each assign a `currentMode`
// variable and one of them misses a path. This codebase has already produced
// that shape twice: the six independent voice booleans FrostState.js replaced,
// and the audio level reported from two places that AudioHub.js turned up.
//
// So the tests below are mostly about the derivation being TOTAL: every
// combination of inputs has exactly one answer, and no sequence of setters can
// reach a state the derivation would not produce from scratch. The last group
// is the one that actually matters for shipping -- with the flag off there must
// be no combination of anything that yields a 5.0 mode.
//
// Run: node tests/frost-modes.js

const path = require('path');
const {
  FrostModes,
  MODES,
  ALL_MODES,
  ROOT_CLASS,
  MODE_CLASS,
  deriveMode,
} = require(path.join(__dirname, '..', 'public', 'js', 'frost', 'FrostModes.js'));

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

// A classList that behaves like the DOM's, so apply() can be tested without a
// browser. Backed by a Set because the real one de-duplicates too.
function fakeRoot() {
  const set = new Set();
  return {
    classList: {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
    },
    classes: () => Array.from(set).sort(),
  };
}

console.log('\nfrost modes\n' + '\u2500'.repeat(52));

// --- the flag dominates everything --------------------------------------

check('disabled derives ambient even with everything else set',
  deriveMode({
    enabled: false,
    commandCenterRequested: true,
    panelOpen: true,
    voiceState: 'speaking',
  }) === MODES.AMBIENT,
  'this single line is what makes shipping 5.0 disabled safe');

check('missing input derives ambient', deriveMode() === MODES.AMBIENT);
check('empty input derives ambient', deriveMode({}) === MODES.AMBIENT);

// Exhaustive: no combination of the other three inputs can escape ambient
// while the flag is off. 2 * 2 * every state.
{
  const states = ['idle', 'arming', 'listening', 'transcribing', 'thinking',
    'executing', 'speaking', 'interrupted', 'degraded', 'error', 'nonsense'];
  let escaped = null;
  [true, false].forEach((cc) => {
    [true, false].forEach((panel) => {
      states.forEach((voiceState) => {
        const got = deriveMode({
          enabled: false, commandCenterRequested: cc, panelOpen: panel, voiceState,
        });
        if (got !== MODES.AMBIENT) escaped = `${cc}/${panel}/${voiceState} -> ${got}`;
      });
    });
  });
  check('no input combination escapes ambient while disabled',
    escaped === null, escaped);
}

// --- derivation when enabled ---------------------------------------------

check('enabled and idle is ambient',
  deriveMode({ enabled: true, voiceState: 'idle' }) === MODES.AMBIENT);

check('an open panel is conversation',
  deriveMode({ enabled: true, panelOpen: true }) === MODES.CONVERSATION);

check('an explicit request beats an open panel',
  deriveMode({ enabled: true, panelOpen: true, commandCenterRequested: true })
    === MODES.COMMAND_CENTER,
  'a voice turn inside the command centre must not throw the user back to a panel');

check('a live voice turn is conversation without the panel being open',
  deriveMode({ enabled: true, voiceState: 'listening' }) === MODES.CONVERSATION,
  'the wake word firing is the user asking for attention');

['arming', 'listening', 'transcribing', 'thinking', 'executing', 'speaking', 'interrupted']
  .forEach((s) => {
    check(`${s} counts as engaged`,
      deriveMode({ enabled: true, voiceState: s }) === MODES.CONVERSATION);
  });

check('degraded does not take over the screen',
  deriveMode({ enabled: true, voiceState: 'degraded' }) === MODES.AMBIENT,
  'the user can still type; announcing a failure full-screen would be obnoxious');

check('error does not take over the screen',
  deriveMode({ enabled: true, voiceState: 'error' }) === MODES.AMBIENT);

check('an unknown voice state does not take over the screen',
  deriveMode({ enabled: true, voiceState: 'something-new' }) === MODES.AMBIENT,
  'a state added later should degrade to ambient, not to full screen');

// --- totality -------------------------------------------------------------

{
  const states = ['idle', 'arming', 'listening', 'transcribing', 'thinking',
    'executing', 'speaking', 'interrupted', 'degraded', 'error'];
  let bad = null;
  [true, false].forEach((cc) => {
    [true, false].forEach((panel) => {
      states.forEach((voiceState) => {
        const got = deriveMode({
          enabled: true, commandCenterRequested: cc, panelOpen: panel, voiceState,
        });
        if (!ALL_MODES.includes(got)) bad = `${cc}/${panel}/${voiceState} -> ${got}`;
      });
    });
  });
  check('every enabled combination derives a real mode', bad === null, bad);
}

// --- the controller agrees with the pure function -------------------------
//
// This is the assertion that would catch a `this.mode = ...` creeping in
// somewhere: drive the controller through setters, then check the result
// matches what derive() says about the same inputs from cold.

{
  const m = new FrostModes({ enabled: true });
  const seq = [
    () => m.setVoiceState('arming'),
    () => m.setPanelOpen(true),
    () => m.setCommandCenterRequested(true),
    () => m.setVoiceState('speaking'),
    () => m.setCommandCenterRequested(false),
    () => m.setPanelOpen(false),
    () => m.setVoiceState('idle'),
  ];
  let mismatch = null;
  seq.forEach((step, i) => {
    step();
    const expected = deriveMode(m.snapshot());
    if (m.mode !== expected) mismatch = `step ${i}: ${m.mode} != ${expected}`;
  });
  check('the controller never disagrees with the pure derivation',
    mismatch === null, mismatch);
  check('the sequence ends back at ambient', m.mode === MODES.AMBIENT,
    'this is the "stuck in the wrong mode" bug, caught');
}

// --- defaults -------------------------------------------------------------

check('a controller with no options is disabled',
  new FrostModes().enabled === false,
  'forgetting to pass the flag must yield old behaviour, not new');

check('a controller with no options starts ambient',
  new FrostModes().mode === MODES.AMBIENT);

check('enabled must be exactly true',
  new FrostModes({ enabled: 'yes' }).enabled === false,
  'a truthy string is not a flag; the server sends a real boolean');

// --- class application ----------------------------------------------------

{
  const root = fakeRoot();
  const m = new FrostModes({ enabled: true, root });
  m.apply();
  check('the root carries the active class when enabled',
    root.classList.contains(ROOT_CLASS));
  check('the root carries the ambient mode class',
    root.classList.contains(MODE_CLASS(MODES.AMBIENT)));

  m.setPanelOpen(true);
  check('the mode class follows the mode',
    root.classList.contains(MODE_CLASS(MODES.CONVERSATION)));
  check('the previous mode class is removed',
    !root.classList.contains(MODE_CLASS(MODES.AMBIENT)),
    'two mode classes at once would let both rule sets apply');

  check('exactly one mode class is present',
    root.classes().filter((c) => /frost-cc-mode-/.test(c)).length === 1);
}

{
  const root = fakeRoot();
  const m = new FrostModes({ enabled: false, root });
  m.apply();
  check('a disabled controller adds no active class',
    !root.classList.contains(ROOT_CLASS),
    'with no ancestor class every 5.0 rule fails to match, so the stylesheet '
    + 'can load unconditionally');
  check('a disabled controller adds no mode class',
    root.classes().filter((c) => /frost-cc-mode-/.test(c)).length === 0);
}

{
  // Repair: a root that somehow carries two mode classes must end up with one.
  const root = fakeRoot();
  root.classList.add(MODE_CLASS(MODES.AMBIENT));
  root.classList.add(MODE_CLASS(MODES.COMMAND_CENTER));
  const m = new FrostModes({ enabled: true, root });
  m.apply();
  check('a root with stale mode classes is repaired, not added to',
    root.classes().filter((c) => /frost-cc-mode-/.test(c)).length === 1);
}

check('apply survives a root with no classList',
  (() => {
    const m = new FrostModes({ enabled: true, root: {} });
    try { m.apply(); return true; } catch (_) { return false; }
  })(),
  'the panel may not exist yet on early calls');

check('apply survives no root at all',
  (() => {
    const m = new FrostModes({ enabled: true });
    try { m.apply(); return true; } catch (_) { return false; }
  })());

// --- change notification --------------------------------------------------

{
  const seen = [];
  const m = new FrostModes({ enabled: true, onChange: (to, from) => seen.push(`${from}->${to}`) });
  m.setVoiceState('listening');
  m.setVoiceState('thinking');   // still conversation: must not notify
  m.setVoiceState('speaking');   // still conversation: must not notify
  m.setVoiceState('idle');
  check('a change is reported once', seen.length === 2, JSON.stringify(seen));
  check('the transition names both ends',
    seen[0] === 'ambient->conversation' && seen[1] === 'conversation->ambient',
    JSON.stringify(seen));
}

{
  // The no-op guard is the thing that keeps the interface from flickering:
  // voice state changes several times per turn and most do not change the mode.
  const root = fakeRoot();
  let applies = 0;
  const m = new FrostModes({ enabled: true, root });
  const realApply = m.apply.bind(m);
  m.apply = (...args) => { applies++; return realApply(...args); };

  m.setVoiceState('arming');
  m.setVoiceState('listening');
  m.setVoiceState('transcribing');
  m.setVoiceState('thinking');
  m.setVoiceState('speaking');
  check('an unchanged mode does not rewrite classes', applies === 1,
    `applied ${applies} times across five same-mode states`);
}

{
  const m = new FrostModes({ enabled: true });
  m.onChange(() => { throw new Error('bad listener'); });
  let second = false;
  m.onChange(() => { second = true; });
  let threw = false;
  // The controller warns about the throwing listener, which is correct
  // behaviour and pure noise in a passing suite. Silence it for this block
  // only, so a real warning from anywhere else still shows up.
  const realWarn = console.warn;
  console.warn = () => {};
  try { m.setPanelOpen(true); } catch (_) { threw = true; } finally { console.warn = realWarn; }
  check('a throwing listener does not break the transition', threw === false);
  check('a throwing listener does not stop the next one', second === true);
  check('the mode still changed', m.mode === MODES.CONVERSATION);
}

// --- the kill switch must not leave residue -------------------------------

{
  const m = new FrostModes({ enabled: true });
  m.setCommandCenterRequested(true);
  check('the command centre is reachable when enabled', m.isCommandCenter());

  m.setEnabled(false);
  check('turning the flag off drops to ambient', m.mode === MODES.AMBIENT);
  check('the request flag is cleared, not just overridden',
    m.snapshot().commandCenterRequested === false,
    'otherwise re-enabling, or merely opening the panel, springs the user back '
    + 'into a full-screen interface that is supposed to be off');

  m.setPanelOpen(true);
  check('reopening the panel while disabled stays ambient',
    m.mode === MODES.AMBIENT);

  m.setEnabled(true);
  check('re-enabling honours the panel, not the stale request',
    m.mode === MODES.CONVERSATION);
}

// --- snapshot -------------------------------------------------------------

{
  const m = new FrostModes({ enabled: true });
  m.setVoiceState('thinking');
  const s = m.snapshot();
  check('snapshot reports the mode', s.mode === MODES.CONVERSATION);
  check('snapshot reports the flag', s.enabled === true);
  check('snapshot reports the voice state', s.voiceState === 'thinking');
  check('snapshot is a copy, not the controller',
    (() => { s.mode = 'tampered'; return m.mode === MODES.CONVERSATION; })());
}

console.log(`\n  ${pass} passed, ${fail} failed\n`);
if (fail > 0) process.exit(1);
