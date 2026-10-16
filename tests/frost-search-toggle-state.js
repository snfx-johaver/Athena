'use strict';

// The web-search toggle must never be able to lie about whether it is on.
//
// THE DEFECT
//
// The control was a 32px round icon button:
//
//     <button class="frost-search-toggle" title="Web search">🔍</button>
//     <span class="frost-search-label">web search</span>
//
// and its only "on" signal was a colour change on `.active`. Two consequences,
// and the second one is the worse:
//
//   1. COLOUR WAS LOAD-BEARING AND ALONE. Nothing moved, nothing was spelled
//      out, and the caption underneath said "web search" in both states. On
//      dark glass a colour shift reads as a hover state, not as a mode, so the
//      question "will my next message be searched?" had no answer on screen.
//      There was also no `aria-checked`, no `aria-pressed` and no `role` --
//      to assistive tech this was a button with no state at all.
//
//   2. THE EMPHASIS ORDERING INVERTED. `.frost-search-toggle:hover` brightened
//      the text from rgba(255,255,255,0.35) to 0.7, and there was NO
//      `.frost-search-toggle.active:hover` rule, so the ON state did not
//      respond to the pointer at all. A hovered-OFF toggle was therefore more
//      emphasised than an unhovered-ON one. That is not merely ambiguous, it
//      is backwards, and it is the part of the report that survived checking:
//      hover does not literally look like on -- the hue differs -- but it
//      outranks it, which is enough to make the control unreadable.
//
// THE FIX, AND WHAT THIS SUITE IS FOR
//
// Four independent cues -- knob position, colour, an On/Off word, and
// aria-checked -- so no single one has to be sufficient. But redundancy is
// only a property while the cues AGREE. The moment a later edit updates the
// class and forgets the word, the control is worse than the one it replaced,
// because it now states something false instead of stating nothing.
//
// So the load-bearing assertion here is not "the markup has a role". It is
// that the INITIAL aria-checked and the INITIAL isSearchEnabled are parsed out
// of the shipped source INDEPENDENTLY and required to agree. Flipping either
// one alone turns this red. A default that changes -- and it has been proposed
// -- can then only land by changing both, which is exactly the review moment
// that decision deserves.
//
// Run: node tests/frost-search-toggle-state.js

const fs = require('fs');
const path = require('path');

const APP_JS_PATH = process.env.SEARCH_TOGGLE_SRC
  || path.join(__dirname, '..', 'public', 'js', 'app.js');
const CSS_PATH = process.env.SEARCH_TOGGLE_CSS
  || path.join(__dirname, '..', 'public', 'css', 'style.css');

const APP_JS = fs.readFileSync(APP_JS_PATH, 'utf8');
const CSS = fs.readFileSync(CSS_PATH, 'utf8');
const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin', 'index.html'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');

let checks = 0;
let failed = 0;
function ok(cond, what, why) {
  checks++;
  if (cond) { console.log('  \u2713 ' + what); return; }
  failed++;
  console.log('  \u2717 ' + what);
  if (why) console.log('      ' + why);
}
function eq(actual, expected, what, why) {
  ok(actual === expected, what,
    (why ? why + '\n      ' : '') + 'expected ' + JSON.stringify(expected) +
    ', got ' + JSON.stringify(actual));
}

console.log('frost-search-toggle-state');

// ---------------------------------------------------------------------------
// Lift the pieces out of the shipped source
// ---------------------------------------------------------------------------
// Non-emptiness first, and before anything is judged about content. If the
// markup line or the render function cannot be found, every assertion below
// would be vacuously true against an empty string -- a green run that means
// nothing, which is the same silent success this control had.

const BUTTON_LINE = /'<button class="frost-search-toggle"[^]*?'<\/button>'/.exec(APP_JS);
ok(BUTTON_LINE !== null, 'found the toggle markup in app.js',
  'the anchor has drifted -- this suite would otherwise assert against nothing');
const BUTTON = BUTTON_LINE ? BUTTON_LINE[0] : '';

const RENDER = /^      function renderSearchToggle\(\) \{[^]*?^      \}$/m.exec(APP_JS);
ok(RENDER !== null, 'found renderSearchToggle() in app.js',
  'the single writer for all four cues is gone or was renamed');
const RENDER_SRC = RENDER ? RENDER[0] : '';

const HANDLER = /searchToggle\.addEventListener\('click', function\(\) \{[^]*?\n      \}\);/.exec(APP_JS);
ok(HANDLER !== null, 'found the toggle click handler in app.js');
const HANDLER_SRC = HANDLER ? HANDLER[0] : '';

// ---------------------------------------------------------------------------
// 1. THE AGREEMENT. The whole point of this file.
// ---------------------------------------------------------------------------
{
  const flag = /var isSearchEnabled = (true|false);/.exec(APP_JS);
  ok(flag !== null, 'isSearchEnabled has a literal initial value',
    'if it is computed, the shipped default cannot be read here and this\n      '
    + 'agreement check silently stops covering anything');

  const aria = /aria-checked="(true|false)"/.exec(BUTTON);
  ok(aria !== null, 'the initial markup carries an explicit aria-checked',
    'omitting it makes the switch read as "mixed"/unknown to assistive tech');

  const flagOn = flag ? flag[1] === 'true' : null;
  const ariaOn = aria ? aria[1] === 'true' : null;

  eq(ariaOn, flagOn,
    'THE SHIPPED aria-checked AGREES WITH THE SHIPPED isSearchEnabled',
    'THIS IS THE ASSERTION THE REST OF THE FILE EXISTS TO SUPPORT. The two\n      '
    + 'are read independently out of app.js, so flipping either one alone is\n      '
    + 'caught here. A control whose accessible state disagrees with the flag\n      '
    + 'that drives behaviour is worse than one with no state at all: it is\n      '
    + 'confidently wrong, and it is wrong only for the users who cannot see\n      '
    + 'the colour');

  // The visible word is a third statement of the same fact, and it is written
  // into static markup, so it can drift from the other two independently.
  const word = /<span class="frost-search-state">(Always|Auto)<\/span>/.exec(BUTTON);
  ok(word !== null, 'the initial markup spells the state out in words');
  if (word) {
    eq(word[1] === 'Always', flagOn,
      'the initial Always/Auto word agrees with isSearchEnabled too',
      'three statements of one fact, and all three are shipped literals');
  }

  const title = /title="Web search is (always on|automatic)"/.exec(BUTTON);
  ok(title !== null, 'the initial title states the state, not just the name',
    'title="Web search" names the control and says nothing about its mode');
  if (title) {
    eq(title[1] === 'always on', flagOn, 'the initial title agrees with isSearchEnabled');
  }
}

// ---------------------------------------------------------------------------
// 2. The cues exist, and are genuinely independent
// ---------------------------------------------------------------------------
{
  ok(/role="switch"/.test(BUTTON),
    'the control is a switch, not an unlabelled button',
    'role=switch is what makes aria-checked meaningful; without it the state\n      '
    + 'attribute is ignored');

  ok(/aria-label="Always use web search"/.test(BUTTON),
    'the switch has an accessible name');

  ok(/type="button"/.test(BUTTON),
    'the button is type="button"',
    'a default-type button inside a form submits it');

  ok(/class="frost-search-switch"/.test(BUTTON) && /class="frost-search-knob"/.test(BUTTON),
    'the markup carries a physical switch with a knob',
    'the knob is the cue that survives colour blindness, a monochrome\n      '
    + 'display, and a glance too short to read a word');

  ok(/aria-hidden="true"/.test(BUTTON),
    'the decorative icon and switch are hidden from assistive tech',
    'they restate what role=switch + aria-checked already say');
}

// ---------------------------------------------------------------------------
// 3. ONE writer. Cues that cannot drift apart.
// ---------------------------------------------------------------------------
{
  ok(/classList\.toggle\('active', isSearchEnabled\)/.test(RENDER_SRC),
    'the renderer writes the colour cue');
  ok(/setAttribute\('aria-checked'/.test(RENDER_SRC),
    'THE RENDERER WRITES aria-checked, NOT JUST THE CLASS',
    'the original wrote only the class. A fix that adds a role and an initial\n      '
    + 'aria-checked but never updates it ships a switch that is permanently\n      '
    + '"off" to a screen reader while visibly on -- strictly worse than before');
  ok(/\.frost-search-state/.test(RENDER_SRC) && /textContent/.test(RENDER_SRC),
    'the renderer writes the On/Off word');
  ok(/\.title = /.test(RENDER_SRC),
    'the renderer writes the title');

  // And nothing else writes them. Two writers is how they drift.
  ok(/renderSearchToggle\(\)/.test(HANDLER_SRC),
    'the click handler delegates to the single renderer');
  ok(!/setAttribute|classList|textContent/.test(HANDLER_SRC),
    'the click handler does NOT write any cue directly',
    'a second writer only has to forget one cue once, and the control then\n      '
    + 'states something false rather than something unclear');

  const renderCalls = (APP_JS.match(/renderSearchToggle\(\)/g) || []).length;
  ok(renderCalls >= 2,
    'renderSearchToggle is defined and called',
    'found ' + renderCalls + ' occurrences; a renderer that is never invoked\n      '
    + 'leaves the cues frozen at their initial values');

  ok(/webSearchDefaultEnabled === true/.test(APP_JS),
    'the initial session state follows the Admin web-search default');
  ok(/searchPreferenceTouched/.test(APP_JS),
    'a user click wins over a late Admin-config response');
  ok(/webSearchDefaultEnabled:\s*false/.test(SERVER)
    && /webSearchDefaultEnabled:\s*int\.webSearchDefaultEnabled === true/.test(SERVER),
  'the server defaults web-search sessions to automatic and publishes an explicit always-on choice');
  ok(/webSearchAutoDefaultMigrated:\s*true/.test(SERVER)
    && /webSearchAutoDefaultMigrated !== true[^]*?webSearchDefaultEnabled = false[^]*?webSearchAutoDefaultMigrated = true/.test(SERVER),
  'existing persisted always-search defaults migrate once to automatic/off before Admin reads them');
  ok(/id="int-web-search-default"/.test(ADMIN_HTML)
    && /webSearchDefaultEnabled:\s*document\.getElementById\('int-web-search-default'\)\.checked/.test(ADMIN_JS)
    && /int-web-search-default'\)\.checked = data\.webSearchDefaultEnabled === true/.test(ADMIN_JS),
  'the Admin web-search default is visible and round-trips');

  const classifier = /function shouldUseWebSearch\(text\) \{[^]*?^      \}/m.exec(APP_JS);
  ok(classifier !== null, 'the automatic web-search classifier is present');
  if (classifier) {
    const context = { window: { FrostSourcePolicy: require('../public/js/frost/sourcePolicy') } };
    require('vm').runInNewContext(classifier[0] + '\nthis.classify = shouldUseWebSearch;', context);
    eq(context.classify('Explain dependency injection'), false,
      'ordinary timeless questions do not invoke SearXNG');
    eq(context.classify('What is the latest Node release?'), true,
      'fresh-information questions invoke SearXNG automatically');
    eq(context.classify('Search the web for SNFX'), true,
      'explicit web-search requests invoke SearXNG automatically');
    eq(context.classify('Use the Home Assistant tool to get the current living room temperature'), false,
      'fresh private-tool requests stay on the local MCP route');
    eq(context.classify('What is the current Plex server version?'), false,
      'named private services are not replaced by public web search');
    eq(context.classify('Give me the latest status of my Heart agent.'), false,
      'named private agent status is not replaced by public web search');
    eq(context.classify('Give me a status update on all my agents.'), false,
      'all-agent status stays on the private agent route');
    eq(context.classify('Search online for HEARTH agent documentation.'), true,
      'an explicit online agent research request still invokes SearXNG');
  }
}

// ---------------------------------------------------------------------------
// 4. The CSS: on and off differ by more than colour
// ---------------------------------------------------------------------------
function rule(selector) {
  const i = CSS.indexOf(selector + ' {');
  if (i === -1) return null;
  return CSS.slice(i, CSS.indexOf('}', i));
}

{
  const knobOn = rule('.frost-search-toggle.active .frost-search-knob');
  ok(knobOn !== null, 'the ON state has its own knob rule');

  const travel = knobOn && /transform:\s*translateX\((\d+(?:\.\d+)?)px\)/.exec(knobOn);
  ok(travel !== null && Number(travel[1]) > 0,
    'THE KNOB PHYSICALLY MOVES BETWEEN OFF AND ON',
    'this is the cue that does not depend on colour at all. Without a\n      '
    + 'non-zero offset the "switch" is a decoration and the control is back\n      '
    + 'to signalling with colour alone');

  const knobOff = rule('.frost-search-knob');
  ok(knobOff !== null && !/translateX/.test(knobOff),
    'the OFF state leaves the knob at its resting position',
    'if both states carry a transform, the offset above proves nothing about\n      '
    + 'the difference between them');

  const stateOn = rule('.frost-search-toggle.active .frost-search-state');
  ok(stateOn !== null, 'the ON state also changes the word\'s emphasis');
}

// ---------------------------------------------------------------------------
// 5. Hover can never outrank, or resemble, ON
// ---------------------------------------------------------------------------
{
  const iHover = CSS.indexOf('.frost-search-toggle:hover {');
  const iActive = CSS.indexOf('.frost-search-toggle.active {');
  const iActiveHover = CSS.indexOf('.frost-search-toggle.active:hover {');

  ok(iActiveHover !== -1,
    'THE ON STATE HAS ITS OWN HOVER RULE',
    'its absence is the original defect: hover brightened only OFF, so a\n      '
    + 'hovered-off toggle was more emphasised than an unhovered-on one and\n      '
    + 'the ordering inverted');

  ok(iHover !== -1 && iActive !== -1 && iHover < iActive,
    '.active is declared after :hover, so it wins the specificity tie',
    'both are (0,2,0). Source order is the only tiebreak, and if :hover came\n      '
    + 'last it would repaint the ON state as though it were off-hovered');

  const hoverRule = rule('.frost-search-toggle:hover') || '';
  ok(!/translateX/.test(hoverRule) && !/#38bdf8/.test(hoverRule),
    'hover never borrows the ON cues',
    'hover may change tint and border. The moment it moves the knob or uses\n      '
    + 'the ON colour, hovering an off control looks like an on one -- which\n      '
    + 'is the confusion this whole change exists to remove');

  ok(rule('.frost-search-toggle:focus-visible') !== null,
    'the switch has a visible focus ring',
    'it is keyboard-reachable and now announces itself as a switch, so it\n      '
    + 'has to be visible to the keyboard user who lands on it');
}

// ---------------------------------------------------------------------------
// 6. The replaced element is gone from BOTH files
// ---------------------------------------------------------------------------
{
  ok(!/frost-search-label/.test(APP_JS),
    'no markup still emits the removed .frost-search-label');
  ok(!/frost-search-label/.test(CSS),
    'no CSS still styles the removed .frost-search-label',
    'a rule with no element is indistinguishable from a rule whose element\n      '
    + 'stopped matching, which is how dead CSS outlives the markup by years');
}

console.log('\n' + checks + ' checks, ' + failed + ' failed');
if (failed) {
  console.log('frost-search-toggle-state: FAILED');
  process.exit(1);
}
console.log('frost-search-toggle-state: all checks passed');
