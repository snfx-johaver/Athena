'use strict';

// The MCP tools toggle arms a control surface, so it must never lie about
// whether it is on -- and it has one failure the search toggle does not.
//
// WHAT IS BEHIND THIS SWITCH
//
// Search fetches a page. MCP calls tools on the owner's hub: on the measured
// hub that is 34 WhatsApp tools and 8 Signal tools that send messages as him,
// 61 that reconfigure his network, 29 that act on his home, and 18 cameras.
// "Did I leave that on?" has to be answerable from the screen, every time.
//
// THE FAILURE THAT IS SPECIFIC TO THIS CONTROL
//
// The grant is PER PROVIDER. The admin panel can grant MCP to Local and not to
// OpenAI, and the chat has a provider picker. So the control has a fifth cue
// the search toggle does not have -- whether it is on screen at all -- and a
// state the search toggle cannot reach: armed, for a provider that no longer
// has the grant.
//
// Hiding it on a provider switch is NOT enough. If the flag stays true while
// the button is hidden, every later turn keeps asking for tools on a provider
// the server will refuse. The user sees nothing, cannot turn it off, and the
// request says one thing while the screen says another. That is a worse
// version of the defect the search toggle was fixed for, because there is no
// visible control to correct it with.
//
// So the assertion that carries this file is that the SINGLE WRITER owns the
// flag, not just the pixels: losing the grant sets isMcpEnabled back to false.
//
// Run: node tests/frost-mcp-toggle-state.js

const fs = require('fs');
const path = require('path');

const APP_JS_PATH = process.env.MCP_TOGGLE_SRC
  || path.join(__dirname, '..', 'public', 'js', 'app.js');
const CSS_PATH = process.env.MCP_TOGGLE_CSS
  || path.join(__dirname, '..', 'public', 'css', 'style.css');

const APP_JS = fs.readFileSync(APP_JS_PATH, 'utf8');
const CSS = fs.readFileSync(CSS_PATH, 'utf8');
const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin', 'index.html'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
const MCP_PREFERENCE = require('../public/js/mcp-preference.js');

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

console.log('frost-mcp-toggle-state');

// ---------------------------------------------------------------------------
// Lift the pieces out of the shipped source, and refuse to judge an empty one
// ---------------------------------------------------------------------------
const BUTTON_MATCH = /'<button class="frost-mcp-toggle"[^]*?'<\/button>'/.exec(APP_JS);
ok(BUTTON_MATCH !== null, 'found the MCP toggle markup in app.js',
  'the anchor has drifted -- every assertion below would be vacuous');
const BUTTON = BUTTON_MATCH ? BUTTON_MATCH[0] : '';

const RENDER_MATCH = /^      function renderMcpToggle\(\) \{[^]*?^      \}$/m.exec(APP_JS);
ok(RENDER_MATCH !== null, 'found renderMcpToggle() in app.js',
  'the single writer for every cue is gone or was renamed');
const RENDER = RENDER_MATCH ? RENDER_MATCH[0] : '';

const HANDLER_MATCH = /mcpToggle\.addEventListener\('click', function\(\) \{[^]*?\n      \}\);/.exec(APP_JS);
ok(HANDLER_MATCH !== null, 'found the MCP toggle click handler in app.js');
const HANDLER = HANDLER_MATCH ? HANDLER_MATCH[0] : '';

// ---------------------------------------------------------------------------
// 1. THE DISARM. The assertion this file exists for.
// ---------------------------------------------------------------------------
{
  ok(/mcpProviderGrants\[currentProvider\] === true/.test(RENDER),
    'the renderer derives the grant from the server map, keyed by the CURRENT provider',
    'reading a stale local copy, or the admin default instead of the picked\n      '
    + 'provider, would arm tools against the wrong backend');

  ok(/if \(!granted\) isMcpEnabled = false;/.test(RENDER),
    'LOSING THE GRANT TURNS THE FLAG OFF, NOT JUST THE PIXELS',
    'this is the whole point of the file. Hiding the button while leaving\n      '
    + 'isMcpEnabled true keeps sending mcp:true on every later turn for a\n      '
    + 'provider that has no grant -- invisible, uncorrectable, and saying the\n      '
    + 'opposite of what the screen shows. The server refuses it, so nothing\n      '
    + 'breaks loudly; it just quietly means the control is not the control.');

  // ...and the disarm must be reachable when the provider actually changes.
  ok(/frostSyncMcpToggle\(\);/.test(APP_JS.slice(APP_JS.indexOf('frostWriteStoredProvider(currentProvider);'))),
    'the provider picker re-resolves preference/default state',
    'without this the disarm exists but is never invoked on the one event\n      '
    + 'that can invalidate the grant');
}

// ---------------------------------------------------------------------------
// 2. THE AGREEMENT: shipped markup vs shipped flag, read independently
// ---------------------------------------------------------------------------
{
  const flag = /var isMcpEnabled = (true|false);/.exec(APP_JS);
  ok(flag !== null, 'isMcpEnabled has a literal initial value',
    'if it is computed, the shipped default cannot be read here and this\n      '
    + 'agreement check silently stops covering anything');

  const flagOn = flag ? flag[1] === 'true' : null;

  eq(flagOn, false, 'THE SHIPPED DEFAULT IS OFF',
    'unlike the search toggle this is not merely a preference. A default-on\n      '
    + 'tool switch would let the first message of a fresh session reach\n      '
    + 'WhatsApp, Signal, the network and the cameras without anyone asking\n      '
    + 'for it. Changing this is a decision that has to be made deliberately,\n      '
    + 'which is what this assertion forces.');

  const aria = /aria-checked="(true|false)"/.exec(BUTTON);
  ok(aria !== null, 'the initial markup carries an explicit aria-checked');
  if (aria) {
    eq(aria[1] === 'true', flagOn,
      'the shipped aria-checked agrees with the shipped isMcpEnabled',
      'both are parsed out of app.js independently, so flipping either alone\n      '
      + 'turns this red rather than shipping a switch that lies to the users\n      '
      + 'who cannot see the colour');
  }

  const word = /<span class="frost-mcp-state">(On|Off)<\/span>/.exec(BUTTON);
  ok(word !== null, 'the initial markup spells the state out in words');
  if (word) eq(word[1] === 'On', flagOn, 'the initial On/Off word agrees too');

  const title = /title="MCP tools are (on|off)"/.exec(BUTTON);
  ok(title !== null, 'the initial title states the state, not just the name');
  if (title) eq(title[1] === 'on', flagOn, 'the initial title agrees too');

  ok(/style="display:none"/.test(BUTTON),
    'THE CONTROL SHIPS HIDDEN',
    'visibility is a server fact -- it appears only once /api/ai/config says\n      '
    + 'this provider was granted MCP. A toggle that is visible before the\n      '
    + 'grant is known can be switched on by a user who then believes tools\n      '
    + 'are running when nothing was ever granted');
}

// ---------------------------------------------------------------------------
// 3. The cues exist and are independent
// ---------------------------------------------------------------------------
{
  ok(/role="switch"/.test(BUTTON), 'the control is a switch, not an unlabelled button');
  ok(/aria-label="MCP tools"/.test(BUTTON), 'the switch has an accessible name');
  ok(/type="button"/.test(BUTTON), 'the button is type="button"');
  ok(/class="frost-mcp-switch"/.test(BUTTON) && /class="frost-mcp-knob"/.test(BUTTON),
    'the markup carries a physical switch with a knob',
    'the cue that survives colour blindness and a glance too short to read');
  ok(/aria-hidden="true"/.test(BUTTON), 'the decorative icon and switch are hidden from assistive tech');
}

// ---------------------------------------------------------------------------
// 4. ONE writer
// ---------------------------------------------------------------------------
{
  ok(/style\.display = granted \? '' : 'none'/.test(RENDER), 'the renderer writes visibility');
  ok(/classList\.toggle\('active', isMcpEnabled\)/.test(RENDER), 'the renderer writes the colour cue');
  ok(/setAttribute\('aria-checked'/.test(RENDER), 'the renderer writes aria-checked, not just the class');
  ok(/\.frost-mcp-state/.test(RENDER) && /textContent/.test(RENDER), 'the renderer writes the On/Off word');
  ok(/\.title = /.test(RENDER), 'the renderer writes the title');

  ok(/renderMcpToggle\(\)/.test(HANDLER), 'the click handler delegates to the single renderer');
  ok(!/setAttribute|classList|textContent|style\.display/.test(HANDLER),
    'the click handler does NOT write any cue directly',
    'a second writer only has to forget one cue once, and with five cues the\n      '
    + 'odds of that are worse than with four');

  // Every write to the element must come from inside the renderer. Counting
  // mcpToggle.<write> occurrences outside it catches a second writer added
  // anywhere in the file, which is how the cues drift apart.
  const outside = APP_JS.replace(RENDER, '');
  ok(!/mcpToggle\.(classList|setAttribute|title|style)/.test(outside),
    'NOTHING OUTSIDE THE RENDERER TOUCHES THE ELEMENT',
    'found a write to mcpToggle outside renderMcpToggle()');

  const renderCalls = (APP_JS.match(/renderMcpToggle\(\)/g) || []).length;
  ok(renderCalls >= 3, 'renderMcpToggle is defined and called from more than one place',
    'found ' + renderCalls + ' occurrences; it must run on load, on click, and\n      '
    + 'on provider change, and the config fetch may resolve on either side of\n      '
    + 'panel construction');

  ok(/mcpDefaultEnabled !== false/.test(APP_JS)
    && /mcpProviderGrants\[currentProvider\] === true/.test(APP_JS),
  'the Admin default arms MCP only when the selected provider has a live grant');
  ok(/SNFXMcpPreference\.selected\(mcpPreferences, currentProvider\)/.test(APP_JS),
    'a stored per-provider user preference wins over the Admin default');
  ok(/mcpDefaultEnabled:\s*true/.test(SERVER)
    && /mcpDefaultEnabled:\s*int\.mcpDefaultEnabled !== false/.test(SERVER),
  'the server defaults MCP sessions on and publishes the saved Admin choice');
  ok(/id="int-mcp-default"/.test(ADMIN_HTML)
    && /mcpDefaultEnabled:\s*document\.getElementById\('int-mcp-default'\)\.checked/.test(ADMIN_JS)
    && /int-mcp-default'\)\.checked = data\.mcpDefaultEnabled !== false/.test(ADMIN_JS),
  'the Admin MCP default is visible and round-trips');
  ok(/mcp-preference\.js\?v=1/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')),
    'the executable preference resolver is loaded before app.js');
}

// ---------------------------------------------------------------------------
// 5. Executable preference/default precedence and account isolation
// ---------------------------------------------------------------------------
{
  const scopeA = 'a'.repeat(64);
  const scopeB = 'b'.repeat(64);
  const values = new Map();
  const storage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, value),
  };

  eq(MCP_PREFERENCE.resolve({
    direct: true, available: true, defaultEnabled: true, preference: null,
  }), true, 'Local defaults ON when Admin default and runtime availability are both on');
  eq(MCP_PREFERENCE.resolve({
    direct: true, available: true, defaultEnabled: true, preference: false,
  }), false, 'an explicit user-off preference wins over the Admin default');
  eq(MCP_PREFERENCE.resolve({
    direct: true, available: false, defaultEnabled: true, preference: true,
  }), false, 'an unavailable provider can never remain silently on');
  eq(MCP_PREFERENCE.resolve({
    direct: false, available: true, defaultEnabled: true, preference: true,
  }), false, 'Agent mode cannot inherit the Direct MCP state');

  ok(MCP_PREFERENCE.write(storage, scopeA, { local: false, openai: true }),
    'a valid authenticated account can persist per-provider choices');
  eq(MCP_PREFERENCE.selected(MCP_PREFERENCE.read(storage, scopeA), 'local'), false,
    'Local explicit off survives reload');
  eq(MCP_PREFERENCE.selected(MCP_PREFERENCE.read(storage, scopeA), 'openai'), true,
    'OpenAI keeps an independent explicit preference');
  eq(MCP_PREFERENCE.selected(MCP_PREFERENCE.read(storage, scopeA), 'hermes'), null,
    'a provider without a preference falls back to the Admin default');
  eq(MCP_PREFERENCE.selected(MCP_PREFERENCE.read(storage, scopeB), 'local'), null,
    'another authenticated account cannot inherit the first account preference');
}

// ---------------------------------------------------------------------------
// 5. The request asks for what the toggle says
// ---------------------------------------------------------------------------
{
  const body = /fetch\('\/api\/ai\/chat'[\s\S]*?body:\s*JSON\.stringify\(\{([\s\S]*?)\}\),\s*\n\s*\}\)/.exec(APP_JS);
  ok(body !== null, 'found the chat request body');
  const BODY = body ? body[1] : '';
  ok(/mcp: requestMcpEnabled/.test(BODY)
      && /var requestMcpEnabled = routedMcpTurn && routedMcpTurn\.route === 'conversation'\s*\? false : !!\(routedMcpTurn \|\| isHomeControlRequest\) \|\| isMcpEnabled/.test(APP_JS),
    'the chat request sends the effective per-turn MCP state, not a constant',
    'ordinary turns must still follow the visible toggle; only a validated\n      '
    + 'live-catalogue MCP route or Home Assistant control route may arm MCP for that explicit command');
  ok(/capabilityProfiles:\s*turnCapabilityProfiles/.test(BODY)
      && /if \(requestMcpEnabled && directCapabilityDefaults\.length\)/.test(APP_JS),
    'the selected bounded capability profile is sent only with enabled tools');
}

// ---------------------------------------------------------------------------
// 6. Its classes are its own
// ---------------------------------------------------------------------------
{
  // The two toggles are deliberately NOT sharing a class. If they did,
  // panel.querySelector('.frost-search-toggle') would resolve by DOM order and
  // silently return whichever button happened to be written first.
  ok(!/class="frost-search-toggle frost-mcp|class="frost-mcp-toggle frost-search/.test(APP_JS),
    'the MCP toggle does not share the search toggle\'s class',
    'sharing it makes querySelector() for either control depend on the order\n      '
    + 'of two string concatenations, which nothing in the file states');
}

// ---------------------------------------------------------------------------
// 7. The CSS: on and off differ by more than colour
// ---------------------------------------------------------------------------
function rule(selector) {
  const i = CSS.indexOf(selector + ' {');
  if (i === -1) return null;
  return CSS.slice(i, CSS.indexOf('}', i));
}

{
  const knobOn = rule('.frost-mcp-toggle.active .frost-mcp-knob');
  ok(knobOn !== null, 'the ON state has its own knob rule');
  const travel = knobOn && /transform:\s*translateX\((\d+(?:\.\d+)?)px\)/.exec(knobOn);
  ok(travel !== null && Number(travel[1]) > 0,
    'the knob physically moves between off and on',
    'the cue that does not depend on colour at all');

  const knobOff = rule('.frost-mcp-knob');
  ok(knobOff !== null && !/translateX/.test(knobOff),
    'the OFF state leaves the knob at its resting position',
    'if both states carry a transform, the offset above proves nothing');

  const iHover = CSS.indexOf('.frost-mcp-toggle:hover {');
  const iActive = CSS.indexOf('.frost-mcp-toggle.active {');
  ok(CSS.indexOf('.frost-mcp-toggle.active:hover {') !== -1,
    'the ON state has its own hover rule',
    'without it a hovered-off toggle outranks an unhovered-on one and the\n      '
    + 'emphasis ordering inverts -- the exact defect fixed on the search toggle');
  ok(iHover !== -1 && iActive !== -1 && iHover < iActive,
    '.active is declared after :hover, so it wins the specificity tie',
    'both are (0,2,0); source order is the only tiebreak');
  ok(rule('.frost-mcp-toggle:focus-visible') !== null, 'the switch has a visible focus ring');

  const hoverRule = rule('.frost-mcp-toggle:hover') || '';
  ok(!/translateX/.test(hoverRule), 'hover never borrows the ON knob position');

  // Light theme is where an unported control goes unreadable rather than
  // merely off-palette, and it is the theme least likely to be checked.
  ok(CSS.indexOf('[data-theme="light"] .frost-mcp-toggle {') !== -1,
    'the toggle is ported to the light theme');
  ok(CSS.indexOf('[data-theme="light"] .frost-mcp-toggle.active {') !== -1,
    'the ON state is ported to the light theme too',
    'porting only the off state makes "on" indistinguishable in light mode');
}

console.log('\n' + checks + ' checks, ' + failed + ' failed');
if (failed) {
  console.log('frost-mcp-toggle-state: FAILED');
  process.exit(1);
}
console.log('frost-mcp-toggle-state: all checks passed');
