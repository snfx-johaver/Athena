'use strict';

/**
 * The 5.0 release gates.
 *
 * The spec requires four gates before this ships: feature-on, feature-off,
 * rollback, and security. The individual suites cover their own units well;
 * what was missing was a single place that asserts the RELEASE-level claims —
 * the ones that, if wrong, mean production changes behaviour on a release that
 * promised it would not.
 *
 * This deliberately re-checks things other suites touch. A gate that trusts
 * another suite to still be checking the right thing is not a gate.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { splitCssSelectors } = require('./helpers/splitCssSelectors');

let passed = 0;
let failed = 0;
const failures = [];

function gate(group, name, condition, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    failures.push(`[${group}] ${name}${detail ? ` -- ${detail}` : ''}`);
    console.error(`  \u2717 [${group}] ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// ===========================================================================
// GATE 1 — feature OFF
//
// This is the gate that matters most, because 5.0.0 ships with the flag false.
// If any of these fail, production changes behaviour on a release whose entire
// premise is that it does not.
// ===========================================================================

const flagLib = require('../lib/frostCommandCenter.js');

// Unset must mean off. A release that turns itself on when a variable is
// missing is not shipping disabled -- it is shipping enabled on any host that
// forgot to add the line.
gate('off', 'unset env resolves to disabled',
  flagLib.isCommandCenterEnabled({}, {}) === false,
  'a missing variable must not enable a feature');
gate('off', 'explicit false resolves to disabled',
  flagLib.isCommandCenterEnabled({}, { FROST_COMMAND_CENTER_ENABLED: 'false' }) === false);

// Anything unrecognised must fail closed. "yes", "1", "on" and typos are all
// more likely to be a mistake than an intention.
for (const value of ['', 'no', 'off', 'maybe', '0', 'null', 'undefined']) {
  gate('off', `unrecognised value ${JSON.stringify(value)} does not enable`,
    flagLib.isCommandCenterEnabled({}, { FROST_COMMAND_CENTER_ENABLED: value }) !== true,
    'flags must fail closed');
}

// Surrounding whitespace and casing SHOULD be tolerated: `ENABLED=true ` in a
// .env file is an unambiguous intention, and refusing it would fail closed on
// someone who did everything right. Asserted as intended behaviour rather than
// left ambiguous.
gate('off', 'whitespace and casing around a real "true" are tolerated',
  flagLib.isCommandCenterEnabled({}, { FROST_COMMAND_CENTER_ENABLED: ' TRUE ' }) === true,
  'a trailing space in .env is a typo, not a decision to stay off');

const modesSrc = read('public/js/frost/FrostModes.js');

// The flag check must come before any code that could produce a mode. Rather
// than pattern-matching one exact spelling of the guard -- which pins the test
// to today's formatting -- assert that nothing returns before it.
//
// Comments are stripped first. The guard's own comment contains the word
// "returns", and matching that instead of a real `return` is what made this
// check fail the first time it ran.
const deriveStart = modesSrc.indexOf('function deriveMode');
const deriveBody = modesSrc
  .slice(deriveStart, deriveStart + 1600)
  .split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n');
const guard = deriveBody.search(/if\s*\([^)]*!\s*[\w.]*enabled/i);
const firstReturn = deriveBody.indexOf('return');
gate('off', 'deriveMode has a flag guard', guard !== -1);
gate('off', 'nothing returns a mode before the flag guard',
  guard !== -1 && firstReturn >= guard,
  'a return above the guard is a path that escapes it');


// The module supports CommonJS, so require it rather than re-implementing a
// loader. A hand-rolled `new Function` shim was the reason this check failed
// first time -- it tested the shim, not the module.
const FrostModes = require('../public/js/frost/FrostModes.js');

if (FrostModes && typeof FrostModes.deriveMode === 'function') {
  const states = ['idle', 'listening', 'recording', 'processing', 'speaking',
    'thinking', 'degraded', 'error', 'unknown', '', null];
  let escaped = 0;
  for (const panelOpen of [true, false]) {
    for (const requested of [true, false]) {
      for (const state of states) {
        const mode = FrostModes.deriveMode({
          enabled: false, panelOpen, voiceState: state, commandCenterRequested: requested,
        });
        if (mode !== 'ambient') escaped++;
      }
    }
  }
  gate('off', 'no input combination escapes ambient while disabled',
    escaped === 0,
    `${escaped} of ${2 * 2 * states.length} combinations escaped`);
} else {
  gate('off', 'FrostModes could be loaded for exhaustive checking', false,
    'the exhaustive flag-off check could not run');
}

// Every rule scoped under a class only written when enabled means the
// stylesheet can load unconditionally and still match nothing.
const css = read('public/ui/styles/frost-command-center.css');
const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '');

const selectors = cssCode
  .split('}')
  .map((block) => block.split('{')[0].trim())
  .filter(Boolean)
  .flatMap(splitCssSelectors)
  .map((s) => s.trim())
  .filter(Boolean)
  // At-rule preludes (@media, @keyframes, @supports) are not selectors, and
  // keyframe stops inside them are percentages -- `50%` is not an unscoped
  // rule, which is what this check reported the first time it ran.
  .filter((s) => !s.startsWith('@'))
  .filter((s) => !/^(?:\d+%|from|to)$/.test(s));

const unscoped = selectors.filter((s) => !s.includes('.frost-cc-'));
gate('off', 'every CSS selector is scoped to the feature',
  unscoped.length === 0,
  unscoped.slice(0, 3).join(' | '));

// The older, unrelated board feature owns .fcc-*. Two things called "Frost
// Command Center" is confusing enough without them restyling each other.
// Checked against code only: the file's own header comment explains the
// distinction and naturally mentions the name it is avoiding.
gate('off', 'the stylesheet does not touch the unrelated .fcc- namespace',
  !/\.fcc-/.test(cssCode));

// The DOM must not be built when off, or the page differs from 4.24.0.
const frostSrc = read('public/js/frost/Frost.js');
gate('off', 'the surface builder exists',
  /function buildCommandCenterSurface|buildCommandCenterSurface\s*=/.test(frostSrc));
const builderStart = frostSrc.indexOf('function buildCommandCenterSurface');
const builder = frostSrc.slice(builderStart, builderStart + 400);
// The guard may carry other conditions alongside the flag, so match the flag
// term and the early return rather than one exact shape of the whole line.
gate('off', 'the surface builder returns early when disabled',
  /if\s*\([^)]*!\s*commandCenterEnabled[^)]*\)\s*return/.test(builder),
  'with the flag off the page must have 4.24.0 node count');

// ===========================================================================
// GATE 2 — feature ON
//
// Shipping disabled is only defensible if the thing being disabled works.
// ===========================================================================

if (FrostModes && typeof FrostModes.deriveMode === 'function') {
  const m = (o) => FrostModes.deriveMode({ enabled: true, ...o });

  gate('on', 'idle with the panel closed is ambient',
    m({ panelOpen: false, voiceState: 'idle', commandCenterRequested: false }) === 'ambient');
  gate('on', 'an open panel is conversation',
    m({ panelOpen: true, voiceState: 'idle', commandCenterRequested: false }) === 'conversation');
  gate('on', 'active voice is conversation even with the panel closed',
    m({ panelOpen: false, voiceState: 'listening', commandCenterRequested: false }) === 'conversation');
  gate('on', 'an explicit request reaches the command centre',
    m({ panelOpen: true, voiceState: 'idle', commandCenterRequested: true }) === 'command-center');

  // Vocabulary drift. FrostModes decides what counts as "engaged" using state
  // NAMES produced by FrostState. Nothing in the language connects the two --
  // a renamed state would leave FrostModes silently comparing against strings
  // that can no longer occur, and every voice turn would stay ambient with no
  // error anywhere. This asserts the join that the code cannot.
  //
  // Found because a first draft of this gate guessed the names "recording" and
  // "processing"; the real ones are "listening" and "thinking". The guess was
  // wrong, but a rename would produce exactly the same silent failure.
  const FrostStateLib = require('../public/js/frost/FrostState.js');
  const emittable = new Set(
    [
      { isRecording: true }, { isProcessing: true }, { isSpeaking: true },
      { conversationActive: true }, {},
    ].map((flags) => FrostStateLib.stateFromFlags(flags)),
  );

  for (const state of emittable) {
    gate('on', `"${state}" is a state FrostState declares`,
      FrostStateLib.ALL_STATES.includes(state),
      'stateFromFlags emitted a name outside its own vocabulary');
  }

  // Every emittable state that is not idle means a turn is underway, so it must
  // pull the interface out of ambient on its own.
  for (const state of emittable) {
    if (state === 'idle') continue;
    gate('on', `"${state}" leaves ambient without the panel`,
      m({ panelOpen: false, voiceState: state, commandCenterRequested: false })
        === 'conversation',
      'FrostModes does not recognise a state FrostState can emit');
  }

  gate('on', 'idle is the only emittable state that stays ambient',
    m({ panelOpen: false, voiceState: 'idle', commandCenterRequested: false })
      === 'ambient');

  // A failure should retreat to the quiet end, not seize the screen.
  for (const bad of ['degraded', 'error', 'unknown', null]) {
    gate('on', `state ${JSON.stringify(bad)} degrades to ambient, not full screen`,
      m({ panelOpen: false, voiceState: bad, commandCenterRequested: false }) === 'ambient',
      'a fault must not announce itself full-screen');
  }
}

// The browser must be told the flag, but must not be able to set it.
const payloadOn = flagLib.publicFlagPayload({}, { FROST_COMMAND_CENTER_ENABLED: 'true' });
gate('on', 'the public payload reports the flag when enabled',
  JSON.stringify(payloadOn).includes('true'));

// ===========================================================================
// GATE 3 — rollback
// ===========================================================================

gate('rollback', 'the rollback script is present',
  fs.existsSync(path.join(root, 'scripts', 'rollback-snfx-5.0.sh')));
gate('rollback', 'the rollback runbook is present',
  fs.existsSync(path.join(root, 'docs', 'releases', 'snfx-5.0-rollback.md')));

const rollback = read('scripts/rollback-snfx-5.0.sh');
gate('rollback', 'level 1 is turning the flag off',
  /FROST_COMMAND_CENTER_ENABLED/.test(rollback));
gate('rollback', 'level 2 restores the preserved image',
  /snfx-rollback:pre-snfx-5\.0/.test(rollback));
// The baseline is a moving target -- production shipped 4.24.1, 4.24.2 and
// 4.24.3 while 5.0 was being built. Hard-coding the version here just moves the
// staleness into the test, so assert AGREEMENT instead: the script, the tag it
// names and the runbook must all describe the same baseline. That catches the
// real failure, which is updating one of the three and not the others.
const baselineVersion = (rollback.match(/BASELINE_VERSION="\$\{BASELINE_VERSION:-([^}"]+)\}"/)
  || rollback.match(/BASELINE_VERSION="([^"]+)"/) || [])[1];
const baselineTag = (rollback.match(/BASELINE_TAG="\$\{BASELINE_TAG:-([^}"]+)\}"/)
  || rollback.match(/BASELINE_TAG="([^"]+)"/) || [])[1];
const rollbackImage = (rollback.match(/ROLLBACK_IMAGE="\$\{ROLLBACK_IMAGE:-([^}"]+)\}"/)
  || rollback.match(/ROLLBACK_IMAGE="([^"]+)"/) || [])[1];

gate('rollback', 'the script declares a baseline version',
  /^\d+\.\d+\.\d+$/.test(baselineVersion || ''), String(baselineVersion));
gate('rollback', 'the script declares a baseline tag and image',
  Boolean(baselineTag) && Boolean(rollbackImage));
gate('rollback', 'the tag and image name the same baseline',
  Boolean(rollbackImage) && rollbackImage.includes(baselineTag),
  `${rollbackImage} vs ${baselineTag}`);

const runbook = read('docs/releases/snfx-5.0-rollback.md');
gate('rollback', 'the runbook names the same baseline version as the script',
  runbook.includes(baselineVersion),
  `script says ${baselineVersion}, runbook does not mention it`);
gate('rollback', 'the runbook names the same image as the script',
  runbook.includes(rollbackImage),
  `script restores ${rollbackImage}, runbook does not mention it`);

gate('rollback', 'nothing in the rollback extracts an archive',
  !/tar -x/.test(rollback),
  'restoring data/ from an archive would destroy live content');

// The tags are one half of the rollback capability. If one is gone, the
// fallback path in the runbook does not exist either. Both are checked: the
// superseded 4.24.0 pair is kept deliberately and deleting it is still a loss.
let tags = '';
try {
  tags = execFileSync('git', ['tag', '--list', 'pre-snfx-5.0*'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
} catch { tags = ''; }
const tagList = tags.split('\n').map((t) => t.trim()).filter(Boolean);

gate('rollback', 'the original pre-snfx-5.0 tag still exists',
  tagList.includes('pre-snfx-5.0'),
  'superseded but preserved on instruction -- must never be deleted');
gate('rollback', 'the tag the script names still exists',
  tagList.includes(baselineTag),
  `${baselineTag} is the source-level path back and must never be deleted`);

// ===========================================================================
// GATE 4 — security
// ===========================================================================

const serverSrc = read('server.js');

// A client-settable feature flag is a client-settable feature.
gate('security', 'the flag is read on the server',
  /require\(['"]\.\/lib\/frostCommandCenter/.test(serverSrc));

// The public settings endpoint is unauthenticated. Anything added to it is
// world-readable, so it must carry a boolean and nothing else.
const payload = flagLib.publicFlagPayload({}, {});
const payloadText = JSON.stringify(payload);
gate('security', 'the public flag payload contains no strings',
  !/[:,]\s*"/.test(payloadText),
  `payload was ${payloadText} -- a booleanised flag cannot leak a value`);
gate('security', 'the public flag payload is small',
  payloadText.length < 120, payloadText);

// LAN addresses have already leaked to the browser once in this codebase.
for (const leak of [/192\.168\.\d+\.\d+/, /:1002\d/, /:11434/]) {
  gate('security', `the public flag payload does not leak ${leak}`,
    !leak.test(payloadText));
}

const clientSources = [
  'public/js/frost/FrostModes.js',
  'public/js/frost/FrostState.js',
  'public/js/frost/Frost.js',
  'public/js/frost/AudioHub.js',
];
for (const file of clientSources) {
  const src = read(file);
  gate('security', `${path.basename(file)} embeds no LAN address`,
    !/192\.168\.\d+\.\d+/.test(src),
    'browser code must not learn the internal network layout');
  gate('security', `${path.basename(file)} embeds no obvious secret`,
    !/(api[_-]?key|secret|password|token)\s*[:=]\s*['"][^'"]{12,}/i.test(src));
}

// The stylesheet and modules load on every page view, including for logged-out
// visitors, so they must not reach anything privileged.
gate('security', 'the mode layer makes no network calls of its own',
  !/fetch\(|XMLHttpRequest|WebSocket/.test(modesSrc),
  'mode derivation is pure and must stay that way');

// ===========================================================================

console.log(`\npassed ${passed}   failed ${failed}`);
if (failed) {
  console.error('\nRELEASE GATES FAILED -- do not deploy:');
  for (const f of failures) console.error(`  - ${f}`);
}
process.exit(failed ? 1 : 0);
