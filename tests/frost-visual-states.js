'use strict';

// Deliverable 13: visual evidence for every state the Command Center can show.
//
// The spec asks for "repository-native screenshots or visual tests". There is
// no browser in this environment -- no renderer, no microphone, no way to hear
// TTS -- so screenshots would either be fabricated or absent. This file takes
// the other branch honestly: for each named view it asserts that the thing
// which produces the visual actually exists, is reachable from real code, and
// is scoped so it cannot leak when the flag is off.
//
// What this proves: every state is producible, every state is styled, every
// style is scoped, and the mobile and legacy views exist.
// What it does NOT prove: that any of it looks right. Nobody has seen it.
// That distinction is stated plainly in the release notes rather than papered
// over, because a passing test here is not a substitute for a human looking at
// the screen once.

const fs = require('fs');
const path = require('path');
const { splitCssSelectors } = require('./helpers/splitCssSelectors');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } else {
    failed += 1;
    console.log(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const cssPath = path.join(root, 'public', 'ui', 'styles', 'frost-command-center.css');
const css = fs.readFileSync(cssPath, 'utf8');

const FrostState = require(path.join(root, 'public', 'js', 'frost', 'FrostState.js'));
const FrostModes = require(path.join(root, 'public', 'js', 'frost', 'FrostModes.js'));

// Strip comments before any selector analysis. A comment mentioning a class is
// not a rule, and treating it as one has already produced one false pass in
// this release.
const cssNoComments = css.replace(/\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\//g, '');

console.log('\nfrost visual states');

// ---------------------------------------------------------------------------
// Every state the machine can emit must have somewhere to be shown.
// ---------------------------------------------------------------------------

const VISUAL_STATES = [
  'listening',
  'transcribing',
  'thinking',
  'streaming',
  'synthesizing',
  'executing',
  'confirming',
  'speaking',
  'interrupted',
  'degraded',
];

for (const state of VISUAL_STATES) {
  check(`${state}: is a real state, not a name I invented`,
    FrostState.ALL_STATES.includes(state),
    `not in ALL_STATES: ${FrostState.ALL_STATES.join(', ')}`);

  check(`${state}: has a visual treatment in the stylesheet`,
    new RegExp(`\\[data-state="${state}"\\]`).test(cssNoComments),
    'the state is reachable but renders identically to idle');
}

// Interrupted must not be styled as an error. The user cutting Frost off is a
// deliberate, successful act; colouring it like a fault teaches the wrong
// thing about the system.
const interruptedRule = (cssNoComments.match(
  /\.frost-cc-state\[data-state="interrupted"\]::before\s*\{[^}]*\}/,
) || [''])[0];
check('interrupted is not painted as an error',
  interruptedRule && !/--danger/.test(interruptedRule),
  'barge-in is normal use, not a fault');
check('interrupted is distinguishable from idle',
  interruptedRule.trim().length > 0,
  'otherwise a barge-in looks like nothing happened');

check('confirming has a warning treatment distinct from busy accent',
  (() => {
    const rule = (cssNoComments.match(
      /\.frost-cc-state\[data-state="confirming"\]::before\s*\{[^}]*\}/,
    ) || [''])[0];
    return rule.includes('var(--warn') && !rule.includes('var(--accent');
  })(),
  'confirmation must ask for attention rather than look like background work');

check('streaming and synthesizing use distinct motion identities',
  /data-state="streaming"[\s\S]*?frost-cc-stream/.test(cssNoComments)
    && /data-state="synthesizing"[\s\S]*?frost-cc-synthesize/.test(cssNoComments),
  'model output and audio preparation must not collapse into one busy state');

// ---------------------------------------------------------------------------
// Ambient is the flag-off view, so it is defined by absence: no surface, no
// scrim, no root class. It is the one "screenshot" that already exists in
// production, and it was verified against the live HTML.
// ---------------------------------------------------------------------------

check('ambient: is the mode the deriver returns with the flag off',
  FrostModes.deriveMode({ enabled: false, voiceState: 'listening', commandCenterRequested: true })
    === FrostModes.MODES.AMBIENT,
  'flag-off must be ambient regardless of voice activity or request');

check('ambient: has a mode class of its own',
  /\.frost-cc-mode-ambient/.test(cssNoComments));

// ---------------------------------------------------------------------------
// Conversation and command-center modes.
// ---------------------------------------------------------------------------

check('conversation: reachable from an engaged voice state',
  FrostModes.deriveMode({ enabled: true, voiceState: 'listening' }) === FrostModes.MODES.CONVERSATION);
check('conversation: has a mode class',
  /\.frost-cc-mode-conversation/.test(cssNoComments));

check('command-center: reachable when explicitly requested',
  FrostModes.deriveMode({ enabled: true, voiceState: 'idle', commandCenterRequested: true })
    === FrostModes.MODES.COMMAND_CENTER);
check('command-center: has a mode class',
  /\.frost-cc-mode-command-center/.test(cssNoComments));

// ---------------------------------------------------------------------------
// Mobile layout.
// ---------------------------------------------------------------------------

const mobileQuery = /@media\s*\(max-width:\s*1120px\)\s*\{/.test(cssNoComments);
check('mobile: a narrow-viewport breakpoint exists', mobileQuery);

if (mobileQuery) {
  const start = cssNoComments.indexOf('@media (max-width: 1120px)');
  // Walk braces to find the true end of the block rather than guessing.
  let depth = 0;
  let end = start;
  for (let i = cssNoComments.indexOf('{', start); i < cssNoComments.length; i += 1) {
    if (cssNoComments[i] === '{') depth += 1;
    if (cssNoComments[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  const mobileBlock = cssNoComments.slice(start, end + 1);
  check('mobile: the breakpoint actually restyles the surface',
    /frost-cc-(surface|rail|panel|main)/.test(mobileBlock),
    'an empty media query is not a mobile layout');
  check('mobile: its rules are still scoped to the active class',
    (mobileBlock.match(/\.frost-cc-/g) || []).length > 0
      && !/^\s*(body|html|main|section)\s*\{/m.test(mobileBlock),
    'a mobile rule that escapes the namespace changes the legacy site');
}

// ---------------------------------------------------------------------------
// Legacy feature-off interface. This is the one that matters most: with the
// flag off the stylesheet still loads, so every rule in it must be inert.
//
// The protection is the namespace, not an ancestor. Every selector requires at
// least one frost-cc-* class, and no element in the 4.24 site carries one --
// so the rules match nothing. That is a stronger and simpler guarantee than
// requiring a .frost-cc-active ancestor on every rule, and it is what the
// stylesheet actually implements. The design tokens are declared on
// .frost-cc-active rather than :root for the same reason: a :root block would
// leak variables into the legacy page even with the feature off.
// ---------------------------------------------------------------------------

const selectors = cssNoComments
  .replace(/@media[^{]*\{/g, '')
  .split('}')
  .map((chunk) => chunk.split('{')[0].trim())
  .filter(Boolean)
  .flatMap(splitCssSelectors)
  .filter((s) => s && !s.startsWith('@') && !/^\d+%$/.test(s) && !/^(from|to)$/.test(s));

check('legacy: the stylesheet has rules to check at all',
  selectors.length > 10, `only found ${selectors.length}`);

// Every compound selector must name a frost-cc-* class somewhere, otherwise it
// can match an element that predates this release.
const escapes = selectors.filter((s) => !s.includes('.frost-cc-'));
check('legacy: no selector can match a non-Command-Center element',
  escapes.length === 0,
  escapes.slice(0, 5).join(' | '));

check('legacy: design tokens are not declared on :root',
  !/(^|\})\s*:root\s*\{/.test(cssNoComments),
  ':root leaks variables into the legacy page with the feature off');

check('legacy: the tokens live on the scoping class instead',
  /\.frost-cc-active\s*\{[^}]*--frost-cc-/.test(cssNoComments));

check('legacy: the stylesheet never styles a bare element',
  !selectors.some((s) => /^(body|html|main|h1|h2|p|a|button)\b/.test(s)),
  'that would repaint the 4.24 site with the flag off');

// The surface is not merely hidden with the flag off -- it is never built.
// Hiding it would still put it in the DOM, where it can be focused, read by a
// screen reader, and found by a selector.
const frostSrc = fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'Frost.js'), 'utf8');
const builderStart = frostSrc.indexOf('function buildCommandCenterSurface');
check('legacy: the surface is not built at all when the flag is off',
  builderStart !== -1
    && /return\s+null\s*;/.test(frostSrc.slice(builderStart, builderStart + 400)),
  'hidden is not the same as absent');

console.log(`\npassed ${passed}   failed ${failed}`);
process.exit(failed ? 1 : 0);
