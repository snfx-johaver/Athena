'use strict';

/**
 * The three tiers that describe a voice state must agree, or say why not.
 *
 * WHY THIS SUITE EXISTS
 *
 * A peer measured the command centre's states by setting `data-state` by hand,
 * reported eleven distinct visual outcomes, and I put that number in the gap
 * doc as a correction to my own source-read. It was a measurement of the
 * STYLESHEET. Then they checked what can actually write the attribute:
 *
 *     writers of data-state, across all served frontend files:
 *       Frost.js:214   -> 'idle'   (construction)
 *       Frost.js:543   -> stateFromFlags(...)
 *       everything else: 0
 *
 * and `stateFromFlags` had five outcomes. So:
 *
 *     CSS styles                 12 states
 *     STATES declares            13 states   (`idle` is the neutral default)
 *     stateFromFlags produces     9 states
 *
 * Six styled states could not occur. `FrostState.js` also exports a full
 * TRANSITIONS table -- documented in its own header as "the specification of
 * the voice loop, the only place that knows the shape of a turn" -- and
 * nothing walks it. The state machine was written, tested, exported, and
 * bypassed.
 *
 * The cost was not only cosmetic:
 *
 *   - the 5.2.x triptych fix (frost-cc-tick / breathe / ring) split animations
 *     for `transcribing` and `executing`, neither of which could occur
 *   - a peer's "idle and confirming are visually identical" finding was correct:
 *     confirmation had a CSS rule but no producer, so the one moment needing
 *     attention could never reach the UI
 *   - a planned experiment to stop `ollama` in production to reach `degraded`
 *     would have caused an outage and produced `idle`, and the wrong cause
 *     would have been recorded
 *
 * WHAT THIS SUITE ENFORCES
 *
 * Not that the tiers are equal -- they legitimately are not yet. It enforces
 * that every divergence is DECLARED HERE, with a reason. A new styled state
 * that nothing can produce, or a new constant nothing renders, fails.
 *
 * That is the difference between a known gap and a silent one. The gap existed
 * for the whole release; what made it expensive was that nothing said so.
 *
 * WHY THE ALLOWLIST IS NOT A WAY TO PASS
 *
 * An allowlist that anyone can extend is a suppression file. Two properties
 * stop that here: it is asserted to be EXACTLY the set of unreachable states
 * (so removing a state from it without wiring the state up fails, and adding a
 * state that IS reachable also fails), and it is asserted to be SHRINKING --
 * `MAX_UNREACHABLE` is a ratchet. Wiring a state up requires editing this file
 * in the direction of fewer exceptions.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSS_PATH = path.join(ROOT, 'public', 'ui', 'styles', 'frost-command-center.css');
const STATE_PATH = path.join(ROOT, 'public', 'js', 'frost', 'FrostState.js');
const FROST_PATH = path.join(ROOT, 'public', 'js', 'frost', 'Frost.js');

const cssRaw = fs.readFileSync(CSS_PATH, 'utf8');
const stateRaw = fs.readFileSync(STATE_PATH, 'utf8');
const frostRaw = fs.readFileSync(FROST_PATH, 'utf8');

/**
 * States that are styled and/or declared but which nothing can currently
 * produce. Each needs a reason, and the reason has to be about the CODE, not
 * about intent.
 */
const UNREACHABLE = {
  executing: 'no tool-execution phase exists in the voice loop; wiring it would mean inventing product behaviour',
  interrupted: 'barge-in cuts playback but sets no flag; a transient state needs a timer, deferred deliberately',
  degraded: 'provider health is computed for the status rail (describeProbeFailure) but never reaches the voice state',
  error: 'errors call onError() and fall back to idle; no flag survives long enough to render',
};

// A ratchet, asserted EXACT rather than as an upper bound.
//
// `<= MAX` is defeated by editing one number upward, and a mutation proved it:
// raising this to 50 left the suite green. Exact equality means the only edit
// that passes is one that matches reality, so wiring a state up FORCES this
// number down and nothing can quietly widen it.
const EXPECTED_UNREACHABLE = 4;

let failed = 0;
let checks = 0;
function check(name, ok, detail) {
  checks += 1;
  if (ok) { console.log('  ok   ' + name); return; }
  failed += 1;
  console.error('  FAIL ' + name);
  if (detail) console.error('       ' + detail);
}

const uniq = (a) => Array.from(new Set(a)).sort();

// --- tier 1: what the stylesheet paints ---------------------------------
const styled = uniq(
  Array.from(cssRaw.matchAll(/\.frost-cc-state\[data-state="([a-z-]+)"\]/g)).map((m) => m[1])
);

// --- tier 2: what STATES declares ---------------------------------------
const declBlock = (() => {
  const s = stateRaw.indexOf('const STATES');
  if (s === -1) return '';
  const e = stateRaw.indexOf('};', s);
  return e === -1 ? '' : stateRaw.slice(s, e);
})();
const declared = uniq(
  Array.from(declBlock.matchAll(/^\s*[A-Z_]+:\s*'([a-z-]+)'/gm)).map((m) => m[1])
);

// --- tier 3: what stateFromFlags can actually return ---------------------
const producerBody = (() => {
  const s = stateRaw.indexOf('function stateFromFlags');
  if (s === -1) return '';
  const o = stateRaw.indexOf('{', s);
  let d = 0;
  for (let i = o; i < stateRaw.length; i += 1) {
    if (stateRaw[i] === '{') d += 1;
    else if (stateRaw[i] === '}') { d -= 1; if (d === 0) return stateRaw.slice(o, i + 1); }
  }
  return '';
})();
const producedKeys = uniq(
  Array.from(producerBody.matchAll(/STATES\.([A-Z_]+)/g)).map((m) => m[1])
);
const keyToValue = {};
Array.from(declBlock.matchAll(/^\s*([A-Z_]+):\s*'([a-z-]+)'/gm))
  .forEach((m) => { keyToValue[m[1]] = m[2]; });
const produced = uniq(producedKeys.map((k) => keyToValue[k]).filter(Boolean));

console.log('\nstate-tiers-agree\n');
console.log('  styled in CSS      : ' + styled.length + '  [' + styled.join(', ') + ']');
console.log('  declared in STATES : ' + declared.length + '  [' + declared.join(', ') + ']');
console.log('  stateFromFlags can : ' + produced.length + '  [' + produced.join(', ') + ']');
console.log('');

// ---------------------------------------------------------------------------
// Controls. Every one of these would hide a real failure if it silently
// returned an empty set -- the empty-slice hazard, three times over.
// ---------------------------------------------------------------------------

console.log('controls');

check('CONTROL: the stylesheet was parsed and yielded states', styled.length >= 5);
check('CONTROL: unrelated widget status states are excluded',
  cssRaw.includes('.frost-cc-ha-status[data-state="live"]')
    && !styled.includes('live'));
check('CONTROL: the STATES block was parsed', declared.length >= 5);
check('CONTROL: stateFromFlags was located and parsed', produced.length >= 3);

// If the producer extractor grabbed the whole file, `produced` would equal
// `declared` and the central assertion below would pass vacuously.
check('CONTROL: the producer body is a function, not the whole file',
  producerBody.length > 100 && producerBody.length < stateRaw.length / 4);

// The claim that started this: exactly two writers of the attribute.
const writers = (frostRaw.match(/setAttribute\(\s*'data-state'/g) || []).length;
check('CONTROL: data-state has exactly the two known writers in Frost.js',
  writers === 2, 'found ' + writers);

// And no other frontend module writes it, which is what makes stateFromFlags
// the single producer rather than merely one of several.
const OTHERS = ['VoiceController.js', 'FrostModes.js', 'FrostState.js', 'AudioHub.js', 'WakeWordDetector.js'];
const strayWriters = OTHERS.filter((f) => {
  const p = path.join(ROOT, 'public', 'js', 'frost', f);
  if (!fs.existsSync(p)) return false;
  return /setAttribute\(\s*'data-state'|dataset\.state\s*=/.test(fs.readFileSync(p, 'utf8'));
});
check('CONTROL: no other frost module writes data-state',
  strayWriters.length === 0, strayWriters.join(', '));

// ---------------------------------------------------------------------------
// The reconciliation itself.
// ---------------------------------------------------------------------------

console.log('\nreconciliation');

const unreachableNames = uniq(Object.keys(UNREACHABLE));
const actuallyUnreachable = uniq(
  uniq(styled.concat(declared)).filter((s) => !produced.includes(s))
);

// The central assertion. Not "the tiers are equal" -- they are not yet -- but
// "every state that cannot be produced is declared here, and nothing declared
// here is actually producible".
const undeclared = actuallyUnreachable.filter((s) => !unreachableNames.includes(s));
const staleExceptions = unreachableNames.filter((s) => produced.includes(s));

check('every unproducible state is declared in UNREACHABLE',
  undeclared.length === 0,
  undeclared.length ? 'undeclared: ' + undeclared.join(', ') +
    ' -- either wire it up, or add it with a reason' : '');

check('nothing in UNREACHABLE is actually reachable',
  staleExceptions.length === 0,
  staleExceptions.length ? 'stale: ' + staleExceptions.join(', ') +
    ' -- these ARE produced now; remove them from UNREACHABLE' : '');

// The ratchet.
check('the unreachable count is exactly ' + EXPECTED_UNREACHABLE,
  actuallyUnreachable.length === EXPECTED_UNREACHABLE,
  'currently ' + actuallyUnreachable.length + ': ' + actuallyUnreachable.join(', ') +
    ' -- if you wired one up, lower EXPECTED_UNREACHABLE; if you added one, do not');

// Every reason must be a real sentence about the code, not a placeholder. A
// one-word exception is a suppression wearing a comment.
const thin = Object.entries(UNREACHABLE).filter(([, why]) => !why || why.length < 30);
check('every exception carries a substantive reason',
  thin.length === 0, thin.map(([s]) => s).join(', '));

// ---------------------------------------------------------------------------
// Tier consistency that is NOT excused by the allowlist.
// ---------------------------------------------------------------------------

console.log('\ntier consistency');

// A produced state with no style renders as unthemed -- the reverse of the
// defect above, and not covered by UNREACHABLE.
//
// `idle` is exempt BY NAME and for a stated reason: it is the neutral default
// that every other rule overrides, so it is styled by the absence of a
// selector. The stylesheet says so itself at lines 533 and 542 ("fall through
// to the neutral idle dot", "the neutral default"). A blanket exemption would
// also have hidden a genuinely unstyled second state.
const DEFAULT_STATE = 'idle';
const producedButUnstyled = produced.filter((s) => !styled.includes(s) && s !== DEFAULT_STATE);
check('every producible state is styled (except the documented default)',
  producedButUnstyled.length === 0, producedButUnstyled.join(', '));

check('CONTROL: the default state really is unstyled, so the exemption is load-bearing',
  !styled.includes(DEFAULT_STATE),
  'idle now HAS a selector -- the exemption above is stale and should be removed');

// A produced state that is not a declared constant means stateFromFlags is
// returning a string literal, which is how the tiers drifted in the first place.
const producedButUndeclared = produced.filter((s) => !declared.includes(s));
check('every producible state is a declared constant',
  producedButUndeclared.length === 0, producedButUndeclared.join(', '));

// `confirming` is the sharpest single instance: painted, never declared.
const styledButUndeclared = styled.filter((s) => !declared.includes(s));
check('any styled-but-undeclared state is a known exception',
  styledButUndeclared.every((s) => unreachableNames.includes(s)),
  styledButUndeclared.join(', '));

// The transition table is the documented specification. If a state is declared
// but absent from it, the specification and the constants have drifted too.
//
// TRANSITIONS uses COMPUTED KEYS -- `[STATES.IDLE]`, not `'idle'`. My first
// version of this check grepped for the assembled value and all ten states
// failed, against a table that plainly contains them. That is a peer's own
// finding (grep the prefix, not the assembled name) reproduced inside the
// suite written to catch this exact family of defect.
//
// The control below it passed at the time, because it only proved a block was
// FOUND. Length is not parseability. The control now asserts the parse
// produced a plausible structure, which is the only version that could have
// caught it.
const transBlock = (() => {
  const s = stateRaw.indexOf('const TRANSITIONS');
  if (s === -1) return '';
  const e = stateRaw.indexOf('\n};', s);
  return e === -1 ? '' : stateRaw.slice(s, e);
})();

const transitionKeys = uniq(
  Array.from(transBlock.matchAll(/\[STATES\.([A-Z_]+)\]\s*:/g))
    .map((m) => keyToValue[m[1]])
    .filter(Boolean)
);

check('CONTROL: the TRANSITIONS table parsed into states, not just characters',
  transitionKeys.length >= 5,
  'found ' + transitionKeys.length + ' keys in ' + transBlock.length + ' chars');

const missingFromTransitions = declared.filter((s) => !transitionKeys.includes(s));
check('every declared state is a source in TRANSITIONS',
  missingFromTransitions.length === 0, missingFromTransitions.join(', '));

// A transition table that names a state no constant declares is the same drift
// in the opposite direction.
const transitionTargets = uniq(
  Array.from(transBlock.matchAll(/STATES\.([A-Z_]+)/g))
    .map((m) => keyToValue[m[1]])
    .filter(Boolean)
);
const phantomTargets = transitionTargets.filter((s) => !declared.includes(s));
check('TRANSITIONS names no state that STATES does not declare',
  phantomTargets.length === 0, phantomTargets.join(', '));

// ---------------------------------------------------------------------------
// The specific regression this release fixed: `transcribing` is now reachable.
// ---------------------------------------------------------------------------

console.log('\ntranscribing is wired');

check('stateFromFlags can return TRANSCRIBING',
  produced.includes('transcribing'));

check('the transcribing branch precedes the thinking branch',
  producerBody.indexOf('TRANSCRIBING') < producerBody.indexOf('THINKING'),
  'transcribing is the more specific claim and must win');

const vcRaw = fs.readFileSync(path.join(ROOT, 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');

check('the flag is broadcast by _setState, not merely assigned',
  /isTranscribing:\s*this\.isTranscribing/.test(vcRaw));

// Set in four-exit method; cleared in a finally so no path can leave it stuck.
check('the flag is cleared in a finally, not per exit path',
  /finally\s*\{[\s\S]{0,600}?_setState\('isTranscribing',\s*false\)/.test(vcRaw));

check('the flag is reset with the rest of the state',
  /_resetState\(\)\s*\{[\s\S]{0,400}?isTranscribing = false/.test(vcRaw));

check('streaming, synthesis and confirmation flags are broadcast',
  /isStreaming:\s*this\.isStreaming/.test(vcRaw)
    && /isSynthesizing:\s*this\.isSynthesizing/.test(vcRaw)
    && /isConfirming:\s*this\.isConfirming/.test(vcRaw));

// Either spelling counts. A flag may be written with a per-field
// `_setState('x', v)` or batched into a `_setStates({ x: v, ... })` that emits
// ONE snapshot for the whole transition instead of one per field. What this
// file guards is that the lifecycle WRITE EXISTS, not which method performs it;
// coupling it to the per-field spelling would turn a correct de-duplication of
// emissions into a test failure, which is how a guard starts arguing against
// the fix it was written to protect.
const writesFlag = (flag, value) => new RegExp(
  `_setState\\('${flag}',\\s*${value}\\)|_setStates\\(\\{[^}]*${flag}:\\s*${value}`,
).test(vcRaw);

check('streaming and synthesis flags have clear/reset lifecycle writes',
  writesFlag('isStreaming', 'true')
    && writesFlag('isStreaming', 'false')
    && writesFlag('isSynthesizing', 'true')
    && writesFlag('isSynthesizing', 'false')
    && /beginConfirmation\(\)/.test(vcRaw)
    && /resolveConfirmation\(\)/.test(vcRaw));

console.log('\n' + checks + ' checks, ' + failed + ' failed\n');
process.exit(failed ? 1 : 0);
