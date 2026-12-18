// The command centre stays wired, and stays OFF.
//
// FrostModes.js and FrostState.js are unit-tested in isolation, which proves
// the logic and proves nothing about whether anything calls it. This file
// checks the seams: that Frost.js reads the flag from the server rather than
// inventing it, that a failure to read resolves to false, that the DOM is only
// built when enabled, and that the stylesheet cannot style anything without
// the scoping class.
//
// Structural rather than behavioural, because there is no browser here. That
// is a real limitation and worth stating plainly: these assertions prove the
// code says what it should, not that a browser does what it should. The
// flag-off guarantee in particular is the one the release depends on, so it is
// asserted from several independent directions rather than once.
//
// Run: node tests/frost-command-center-modes-wiring.js

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { splitCssSelectors } = require('./helpers/splitCssSelectors');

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

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Comments explain intent and must never satisfy an assertion about code. This
// has produced three false passes in this release already.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const frost = stripComments(read('public/js/frost/Frost.js'));
const modes = stripComments(read('public/js/frost/FrostModes.js'));
// Read raw, not stripped. The assertions against this file are about strings
// in generated markup, and a comment that happened to contain the fabricated
// health claim should fail this suite rather than be quietly excused.
const app = read('public/js/app.js');
const css = read('public/ui/styles/frost-command-center.css');
const html = read('public/index.html');
const frostPage = read('public/frost/index.html');
const frostPageCss = read('public/frost/page.css');
const avatarCss = read('public/css/style.css');
const server = read('server.js');

console.log('\nfrost command center: modes wiring\n' + '\u2500'.repeat(52));

// --- the flag comes from the server --------------------------------------

check(
  'Frost.js reads the flag from the public settings endpoint',
  /fetch\(\s*['"]\/api\/settings\/public['"]/.test(frost),
  'the flag must be a server decision, not a client guess'
);

check(
  'the flag is read from the frostCommandCenter payload',
  /frostCommandCenter\s*&&\s*[\w.]*\.?frostCommandCenter\.enabled|frostCommandCenter\.enabled/.test(frost)
);

// server.js is read RAW, deliberately. The comment stripper above is naive --
// it cannot tell a real /* from one inside a string or a regex literal -- and
// server.js is three thousand lines with plenty of both, so stripping it
// silently deleted the region this assertion looks at. That is exactly the
// vacuous-pass shape these tests are supposed to catch, so the assertion
// requires a real code line rather than trusting the stripper.
check(
  'the server publishes the flag on that endpoint',
  server.split(/\r?\n/).some(
    (l) => !l.trim().startsWith('//') && /frostCommandCenter:\s*publicFlagPayload\(/.test(l)
  )
);

check(
  'a failed read resolves to false',
  /catch\s*\([^)]*\)\s*\{\s*return false;?\s*\}/.test(frost),
  '"I could not find out" must mean the behaviour the owner already runs'
);

check(
  'a non-ok response resolves to false',
  /if\s*\(!res\.ok\)\s*return false/.test(frost),
  'a 500 from the settings endpoint must not enable an unreviewed interface'
);

check(
  'there is no query-parameter bypass anywhere in the client',
  !/searchParams\.get\(\s*['"]frost/i.test(frost)
    && !/[?&]frostCommandCenter=/.test(frost),
  'a URL escape hatch makes the flag unable to answer "what are visitors seeing?"'
);

// --- the DOM is only built when enabled ----------------------------------

check(
  'the surface builder exists',
  /function buildCommandCenterSurface\(\)/.test(frost)
);

check(
  'the builder returns immediately when the flag is off',
  /function buildCommandCenterSurface\(\)\s*\{[\s\S]{0,160}?if\s*\(!commandCenterEnabled/.test(frost),
  'with the flag off the page must have the node count 4.24.0 had'
);

check(
  'the command centre surface is built only on the standalone Frost page',
  /if\s*\(!commandCenterEnabled\s*\|\|\s*document\.body\?\.dataset\.frostStandalone\s*!==\s*['"]true['"]\)\s*return null/.test(frost)
);

const launcherMatch = app.match(/orb\.addEventListener\('click', function\(\) \{([\s\S]*?)\n\s*\}\);/);
function launcherNavigatesCorrectly(body) {
  function run(standalone, enabled, storageFails = false) {
    const destinations = [];
    let panelOpens = 0;
    const storage = {
      removeItem() { if (storageFails) throw new Error('storage unavailable'); },
      setItem() {},
    };
    const handler = new Function('frostStandalonePage', 'window', 'openFrostPanel', 'console', body);
    handler(standalone, {
      SNFXFrostCommandCenterEnabled: enabled,
      sessionStorage: storage,
      location: { assign: (destination) => destinations.push(destination) },
    }, () => { panelOpens++; }, { warn() {} });
    return { destinations, panelOpens };
  }
  const navigates = (result) => result.destinations.length === 1
    && result.destinations[0] === '/frost' && result.panelOpens === 0;
  const opens = (result) => result.destinations.length === 0 && result.panelOpens === 1;
  return navigates(run(false, true)) && navigates(run(false, true, true))
    && opens(run(false, false)) && opens(run(true, true));
}

check(
  'the homepage launcher navigates to the standalone Frost route',
  Boolean(launcherMatch) && launcherNavigatesCorrectly(launcherMatch[1])
);
if (launcherMatch) {
  const body = launcherMatch[1];
  const wrongRoute = body.replace("window.location.assign('/frost')", "window.location.assign('/')");
  const missingGuard = body.replace('!frostStandalonePage && window.SNFXFrostCommandCenterEnabled', 'true');
  const missingReturn = body.replace(/\breturn;/, '');
  check(
    'CONTROL: launcher rejects a wrong route, missing guard, or missing return',
    wrongRoute !== body && missingGuard !== body && missingReturn !== body
      && !launcherNavigatesCorrectly(wrongRoute)
      && !launcherNavigatesCorrectly(missingGuard)
      && !launcherNavigatesCorrectly(missingReturn)
  );
}

check(
  'the standalone Frost page opens the chat immediately and closes back to SNFX',
  /if\s*\(frostStandalonePage\)\s*\{[\s\S]{0,180}?openFrostPanel\(\)/.test(app)
    && /if\s*\(frostStandalonePage\)\s*\{\s*window\.location\.assign\(['"]\/['"]\)/.test(app)
);

check(
  'the standalone route is authenticated and served without indexing',
  /app\.get\(['"]\/frost['"],\s*requireAuthOrRedirect,[\s\S]{0,180}?sendNoIndexHtml/.test(server)
);

check(
  'the standalone page excludes homepage chrome but loads widget visualization dependencies',
  /data-frost-standalone=['"]true['"]/.test(frostPage)
    && !/\bid=['"]nav['"]/.test(frostPage)
    && !/scene\.js/.test(frostPage)
    && /type=["']importmap["'][\s\S]*?["']three["']/.test(frostPage)
    && /\/apps\/architecture\/universe\.js\?v=[1-9]\d*["']/.test(frostPage)
    && /\/apps\/architecture\/architecture\.js\?v=[1-9]\d*["']/.test(frostPage)
);

check(
  'the standalone page loads the Frost application and hides launcher chrome',
  /\/js\/app\.js\?v=[1-9]\d*/.test(frostPage)
    && /\/js\/frost\/Frost\.js\?v=[1-9]\d*/.test(frostPage)
    && /\/frost\/page\.css\?v=7/.test(frostPage)
    && /data-frost-standalone=['"]true['"][\s\S]*\.frost-orb/.test(frostPageCss)
    && /\.frost-mute-btn[\s\S]{0,80}?display:\s*none\s*!important/.test(frostPageCss)
    && /cursor:\s*default/.test(frostPageCss)
);

check(
  'standalone chat uses the shared avatar without separate size overrides',
  /\.frost-avatar\s*\{[^}]*--frost-avatar-size:\s*96px;/.test(avatarCss)
    && !/\.frost-panel-(?:orb|canvas|icon)\s*\{/.test(frostPageCss)
    && /frost-panel\.frost-widget-avatar \.frost-panel-top\s*\{[^}]*height:\s*156px;/.test(avatarCss)
);

check(
  'the microphone sits immediately left of the text box inside the input row',
  app.indexOf('<div class="frost-input-row">') >= 0
    && app.indexOf('<div class="frost-search-wrap">') > app.indexOf('<div class="frost-input-row">')
    && app.indexOf('<div class="frost-mic-row">') > app.indexOf('<div class="frost-search-wrap">')
    && app.indexOf('<div class="frost-input-box">') > app.indexOf('<div class="frost-mic-row">')
    && /\.frost-mic-row\s*\{[^}]*flex:\s*0 0 auto;/.test(frostPageCss)
);

check(
  'mobile keeps compact chat controls on one row above the smaller snowflake',
  /@media \(max-width:\s*760px\)[^]*?\.frost-chat-toolbar\s*\{[^}]*grid-template-columns:\s*max-content minmax\(0,\s*1fr\) var\(--frost-toolbar-height\)/.test(frostPageCss)
    && /@media \(max-width:\s*760px\)[^]*?\.frost-chat-modes\s*\{[^}]*grid-column:\s*auto;[^}]*grid-row:\s*auto;/.test(frostPageCss)
    && /@media \(max-width:\s*760px\)[^]*?\.frost-panel-top\s*\{[^}]*height:\s*52px;/.test(frostPageCss)
);

check(
  'the builder is idempotent',
  /querySelector\(['"]\.frost-cc-surface['"]\)\)\s*return null/.test(frost),
  'setupVoice can run again on a later auth event'
);

// The 5.0 form of this check was `!/railRight\.appendChild/` -- the rail was
// created empty and NOTHING was allowed to fill it, because no real activity
// source existed. That encoded the reason rather than the principle, and the
// reason expired: addendum 439 asks for real tool activity, and the AI pipeline
// is real tool activity that was already being performed. `/api/ai/search`
// sends a query and gets results; `/api/ai/chat` runs a model to completion.
// Both are now timed where they happen and reported here.
//
// The principle the old check was really protecting is unchanged and is what
// this one asserts: the rail must not exist until something true has happened.
// So the panel may be attached, but only from inside `addActivity`, and only on
// a real event -- never at build time.
check(
  'the right rail is empty at build time and filled only by a real event',
  (() => {
    const appends = frost.match(/railRight\.appendChild\(/g) || [];
    if (appends.length !== 1) return false;
    // The single append must live inside addActivity, behind the
    // not-yet-connected guard, rather than in the builder's straight-line body.
    const start = frost.indexOf('function addActivity');
    if (start < 0) return false;
    const end = frost.indexOf("window.addEventListener('frost:activity'", start);
    if (end <= start) return false;
    const body = frost.slice(start, end);
    return /if \(!nativeActivityEnabled && !actPanel\.isConnected\)/.test(body)
      && /railRight\.appendChild\(/.test(body);
  })(),
  'the rail may only appear once a real tool call has happened. An empty panel '
  + 'with a heading reads as broken; an absent one reads as absent (spec 266, 280)'
);

check(
  'the right rail reserves no grid column before it has content',
  !/if \(railRight\.childElementCount > 0\) surface\.classList\.add/.test(frost),
  'the rail is empty at build time by design, so a build-time child count can '
  + 'only ever be false -- and if it somehow were not, it would reserve a '
  + 'column for content that has not arrived'
);

check(
  'the left rail is filled, because real status data exists',
  /railLeft\.appendChild\(/.test(frost),
  'spec 260-262 asks for service status from existing health mechanisms. '
  + '"No fake content" does not license no content when real content exists'
);

check(
  'the surface starts hidden from assistive technology',
  /setAttribute\(['"]aria-hidden['"],\s*['"]true['"]\)/.test(frost)
);

check(
  'aria-hidden follows the mode',
  (() => {
    const at = frost.indexOf('modes.onChange(');
    if (at < 0) return false;
    const body = frost.slice(at, at + 700);
    return /['"]aria-hidden['"]/.test(body) && /['"]command-center['"]/.test(body);
  })(),
  // This assertion used to be /aria-hidden['"],\s*mode === ['"]command-center['"]/
  // and it failed the moment the comparison was hoisted into a named variable,
  // which changed no behaviour whatsoever. A test that breaks on a rename is
  // testing the spelling of the implementation, not the seam. Asserting on the
  // handler body keeps the seam and drops the spelling.
  'the handler must set aria-hidden from the mode'
);

check(
  'the live region is polite, not assertive',
  /aria-live['"],\s*['"]polite['"]/.test(frost),
  'assertive would interrupt a screen reader several times per turn'
);

// --- the mode controller is actually driven -------------------------------

check(
  'the voice state is reported to the mode controller',
  /modes\.setVoiceState\(/.test(frost)
);

check(
  'the voice state is reported before the statusEl guard',
  (() => {
    const handler = frost.indexOf('onStateChange:');
    const report = frost.indexOf('reportVoiceState(state)', handler);
    const guard = frost.indexOf('if (!statusEl) return', handler);
    return handler !== -1 && report !== -1 && guard !== -1 && report < guard;
  })(),
  'a missing status element must not silently disable the whole 5.0 surface'
);

check(
  'the boolean flags are mapped through FrostState, not re-derived',
  /stateFromFlags/.test(frost),
  'a second mapping would drift from the first'
);

check(
  'the panel is observed rather than reported',
  /MutationObserver/.test(frost) && /attributeFilter:\s*\[['"]class['"]\]/.test(frost),
  'app.js toggles .open too, and threading a callback through 4,700 lines of '
  + 'legacy is riskier than observing the result'
);

check(
  'closing the panel clears the command-centre request',
  /modes\.setCommandCenterRequested\(false\)/.test(frost),
  'otherwise the next wake word reopens a view the user just dismissed'
);

check(
  'a missing FrostModes global degrades to a no-op, not a crash',
  /setVoiceState\(\)\s*\{\}/.test(frost),
  'the classic script could fail to load; voice must still work'
);

// --- the module itself ----------------------------------------------------

check('FrostModes defaults to disabled',
  /this\.enabled = opts\.enabled === true/.test(modes),
  'a truthy-check would let any stray value enable the feature');

check('the flag short-circuits derivation first',
  (() => {
    const fn = modes.indexOf('function deriveMode');
    const flagCheck = modes.indexOf('if (!state.enabled) return', fn);
    const other = modes.indexOf('commandCenterRequested', fn);
    return fn !== -1 && flagCheck !== -1 && flagCheck < other;
  })(),
  'nothing after this line can produce 5.0 behaviour in production');

check('disabling clears the request flag',
  /if \(!this\.enabled\) this\._commandCenterRequested = false/.test(modes),
  'a kill switch that leaves residue is worse than none');

check('the namespace is frost-cc, not fcc',
  /CLASS_PREFIX = ['"]frost-cc['"]/.test(modes),
  '.fcc-* belongs to the unrelated frost_agents admin feature');

// --- the stylesheet cannot escape the scope ------------------------------
//
// This is the CSS half of shipping disabled. Every rule that changes the
// page's appearance has to sit under the scoping class, or the feature is not
// really off.

{
  assert.deepEqual(splitCssSelectors('.frost-cc-active :is(dt, dd), .frost-cc-owned'), [
    '.frost-cc-active :is(dt, dd)', '.frost-cc-owned',
  ]);
  assert.deepEqual(splitCssSelectors('.frost-cc-active :is([data-x="a,b"], :not(.a, .b)), body'), [
    '.frost-cc-active :is([data-x="a,b"], :not(.a, .b))', 'body',
  ]);
  assert.deepEqual(splitCssSelectors('.escaped\\,comma, .other'), ['.escaped\\,comma', '.other']);
  assert.throws(() => splitCssSelectors('.frost-cc-active :is(dt, dd'), /Unterminated/);
  // Selectors only: strip comments, at-rule blocks are kept but their inner
  // selectors are still checked because they are what actually match.
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = withoutComments
    .split('}')
    .map((chunk) => chunk.split('{')[0].trim())
    .filter(Boolean)
    .flatMap(splitCssSelectors)
    .filter(Boolean)
    // @media / @keyframes openers and keyframe stops are not page selectors.
    .filter((s) => !s.startsWith('@'))
    .filter((s) => !/^\d+%$/.test(s) && s !== 'from' && s !== 'to')
    .filter((s) => !/^(0%|100%)(,\s*(0%|100%))*$/.test(s));

  // A selector is safe if it is scoped under the active class, or if it only
  // defines the appearance of an element that exists solely inside the
  // surface -- those elements are never created with the flag off.
  const SURFACE_OWNED = /^\.frost-cc-/;
  const scoped = s => s.includes('.frost-cc-active') || SURFACE_OWNED.test(s);
  const unscoped = selectors.filter(s => !scoped(s));
  check('CONTROL: bare request-widget and page selectors remain outside the namespace',
    ['.frost-request-flow-facts', '.frost-request-flow-json:disabled', 'body'].every(s => !scoped(s))
  );
  check('shared request widgets declare their own component scope without requiring an active host',
    /root\.className = 'frost-request-flow frost-cc-request-flow'/.test(read('public/js/frost/requestFlowWidget.js'))
      && selectors.includes('.frost-cc-request-flow .frost-request-flow-facts')
      && selectors.includes('.frost-cc-request-flow .frost-request-flow-json')
  );

  check('no stylesheet rule escapes the frost-cc namespace',
    unscoped.length === 0, unscoped.join(', '));

  check('the selector scan found a realistic number of rules',
    selectors.length >= 15,
    `only ${selectors.length} selectors parsed -- an empty scan would pass vacuously`);

  check('the surface is hidden by default, not shown by default',
    /\.frost-cc-surface\s*\{[^}]*visibility:\s*hidden/.test(withoutComments),
    'default-visible plus a hiding rule fails open if the mode class is missing');

  check('the empty rail is hidden',
    /\.frost-cc-rail:empty\s*\{[^}]*display:\s*none/.test(withoutComments));

  check('reduced motion is honoured',
    /@media \(prefers-reduced-motion: reduce\)/.test(withoutComments),
    'scene.js already honours it; a full-screen interface that ignores it undoes that');

  check('reduced motion shortens transitions rather than removing them',
    /prefers-reduced-motion[\s\S]*?transition-duration:\s*1ms/.test(withoutComments),
    'removing them entirely would stop any transitionend handler firing');

  check('colours come from tokens, not hard-coded hex',
    !/:\s*#[0-9a-fA-F]{3,8}\s*;/.test(withoutComments),
    'hard-coded colour would need a second copy of every rule for light mode');

  const tokens = read('public/ui/styles/tokens.css');
  check('CONTROL: an existing typography token is discoverable',
    /--font-(?:body|sans)\s*:/.test(tokens),
    'the token scan must be able to find a real definition');
  check('the command centre defines the mono token it uses',
    /\.frost-cc-active\s*\{[\s\S]*--font-mono\s*:/.test(css),
    '--font-mono must not rely on an undefined custom property');
}

// --- load order -----------------------------------------------------------

{
  const idx = (needle) => html.indexOf(needle);
  check('FrostModes.js is loaded as a classic script',
    /<script src="\/js\/frost\/FrostModes\.js\?v=\d+"><\/script>/.test(html));
  check('FrostState.js is loaded as a classic script',
    /<script src="\/js\/frost\/FrostState\.js\?v=\d+"><\/script>/.test(html));
  // Anchor on the Frost.js module tag specifically. `type="module"` alone
  // first matches scene.js, which sits ABOVE these scripts -- so the naive
  // form failed while the load order was perfectly correct.
  const frostModuleTag = html.search(/<script type="module" src="\/js\/frost\/Frost\.js/);
  check('the Frost.js module tag was found', frostModuleTag !== -1);
  check('both load before the Frost.js module',
    idx('FrostModes.js') < frostModuleTag
      && idx('FrostState.js') < frostModuleTag,
    'the module reads them off window, so they must be evaluated first');
  check('the stylesheet is linked',
    /<link rel="stylesheet" href="\/ui\/styles\/frost-command-center\.css\?v=\d+"/.test(html));
}

// --- section C: the surface has to contain something ----------------------
//
// 5.0.0 through 5.0.9 shipped this surface as a frame. It had a scrim, a
// grid, a state pill and an empty rail, every assertion above passed, and it
// was unreachable: nothing anywhere called setCommandCenterRequested(true).
// Enabling the flag produced no interface, and 31 structural tests agreed
// that it should.
//
// These checks pin the parts whose loss would be silent again. They are
// still structural -- there is no browser here and that limitation has not
// changed -- so they cannot tell you the interface is usable. What they can
// do is fail if a specific thing that was wrong once becomes wrong again.

check(
  'something requests command-center mode',
  /setCommandCenterRequested\(true\)/.test(frost),
  'THE 5.0 DEFECT: the dismissal at close was written and the entry never '
  + 'was, so the mode could only be reached from a browser console'
);

check(
  'and the dismissal still exists alongside it',
  /setCommandCenterRequested\(false\)/.test(frost),
  // Positive control for the check above: if the grep can find `false` it is
  // capable of finding `true`, so the assertion passing means the call is
  // there rather than the pattern being wrong.
  'control: proves the pattern above can match a call that does exist'
);

check(
  'the real chat panel is hosted, not reimplemented',
  /main\.appendChild\(panel\)/.test(frost),
  'spec 276 says reuse the same chat, voice and state components. A second '
  + 'chat UI would regress streaming, TTS, wake word and model selection'
);

check(
  'the neutralisation does not delete the panel open animation',
  !/frost-cc-main\s*>\s*\.frost-panel\s*\{[^}]*transform:\s*none/.test(css),
  'the panel opens scale(1.05) -> scale(1) over 0.5s and this block outranks '
  + 'both rules, so `transform: none` here removes the animation rather than '
  + 'softening it -- and the transform is also the containing block its '
  + 'descendants have always been laid out against'
);

check(
  'the surface takes the panel\u2019s own stacking position',
  /\.frost-cc-surface\s*\{[^}]*z-index:\s*9001/.test(css),
  'the panel it now hosts was 9001. At the original 100 the orb (9000) and '
  + 'the mute button (9001) would float over the command centre'
);

check(
  'LocalAI health is read from the AI endpoint, not the 3D model list',
  /['"]\/api\/ai\/models['"]/.test(frost) && !/['"]\/api\/models['"]/.test(frost),
  'GET /api/models returns .glb meshes and answers 200 with a JSON array of '
  + 'names, so it would report healthy models while LocalAI was dead'
);

// This check asserted a SPELLING, not the property it cares about: it required
// the tokens `AbortController` and `signal: ctl.signal` to appear in Frost.js
// itself. In 5.4.10 the deadline moved to errors.js so that its expiry carries
// our own name rather than `AbortError` -- the guarantee was strengthened and
// the check went red, which is the signature of a test coupled to where code
// lives rather than to what it does.
//
// The fix is not to relax it. It now follows the guarantee across the file
// boundary and is strictly stronger than before: Frost must delegate to the
// shared helper, AND the helper it delegates to must genuinely arm a deadline
// and hand the signal to fetch. The old form would have passed on a Frost.js
// that merely mentioned AbortController somewhere.
const errorsModule = stripComments(read('public/js/frost/errors.js'));

check(
  'every status fetch has a deadline',
  /import\s*\{[^}]*fetchWithDeadline[^}]*\}\s*from\s*'\.\/errors\.js\?v=\d+'/.test(frost)
  && /fetchWithDeadline\(/.test(frost)
  && /new AbortController\(\)/.test(errorsModule)
  && /signal:\s*controller\.signal/.test(errorsModule)
  && /setTimeout\(/.test(errorsModule),
  'the server-side LocalAI proxy has no timeout, so a hung backend would '
  + 'leave the rail showing its last value with a request still in flight'
);

check(
  'the deadline reports itself, rather than blaming the user',
  /class FrostTimeoutError extends Error/.test(errorsModule)
  && /this\.name = 'FrostTimeoutError'/.test(errorsModule),
  'an untagged controller.abort() rejects with "The user aborted a request." '
  + '-- a false statement about causation in every timeout ever logged, and a '
  + 'name shared with getUserMedia and audioWorklet.addModule'
);

check(
  'meters render nothing until something is measured',
  /el\.hidden = true;/.test(frost),
  'spec 271 wants measured latency. A field showing "--" or "0 ms" before '
  + 'the first turn is indistinguishable from one reporting a real zero'
);

// Bound to the CLAIM, not to one spelling of it. The first version of this
// check tested for the literal `Online — LocalAI` and passed while
// `statusEl.textContent = 'Online'` sat in the mic handler asserting exactly
// the same untrue thing in five fewer characters. A check pinned to a string
// exonerates every variant of the string.
check(
  'no health claim is ever assigned to the status element',
  !/statusEl\.textContent\s*=\s*['"][^'"]*Online/.test(stripComments(frost))
  && !/frost-header-status">[^<]*Online/.test(app),
  'spec 279 forbids fabricating system health and 309 names fake telemetry. '
  + 'Four sites asserted it: an idle reset, a mic-stop reset, app.js markup, '
  + 'and an error handler that showed the real failure for 5s and was then '
  + 'scheduled to overwrite it with a claim the service was up'
);

// This control used to assert the literal string `LocalAI`, with the rationale
// "because it is true". It was not true. The peer session proved the endpoint at
// The local provider endpoint is operator-configured; health and catalogue answer in
// Llama's formats and /readyz, which LocalAI serves, 404s. The label was never
// derived from configuration; it was a hardcoded vendor name that happened to
// look like a configuration fact, and it was wrong.
//
// The control's real job is to prove the health-claim check above found the
// element it thinks it found, rather than passing because the markup vanished.
// That property needs a label to be PRESENT; it never needed the label to name a
// vendor. So it now asserts presence and non-healthiness, and 5.1.5 replaces the
// vendor name with a functional one that cannot go stale when the backend
// changes -- same reasoning as describeProbeFailure: a name that cannot be wrong
// beats a name that happens to be right.
const headerLabel = (app.match(/frost-header-status">([^<]+)</) || [])[1];
const idleLabel = (frost.match(/IDLE_STATUS_TEXT\s*=\s*'([^']+)'/) || [])[1];
const HEALTH_WORDS = /\b(online|offline|healthy|up|down|reachable|unreachable)\b/i;
check(
  'the status element still carries a label, and it is not a health claim',
  !!headerLabel && !!idleLabel
  && !HEALTH_WORDS.test(headerLabel) && !HEALTH_WORDS.test(idleLabel),
  'control: proves the check above is finding the element it thinks it is, '
  + 'and did not pass merely because the markup vanished. '
  + `saw header=${JSON.stringify(headerLabel)} idle=${JSON.stringify(idleLabel)}`
);

check(
  'the idle label and the header label agree',
  headerLabel === idleLabel,
  'two sources for one string drift. The header would keep saying one thing '
  + 'while the module reset it to another on the first idle transition'
);

check(
  'the rails collapse before the phone breakpoint, then get out of the way',
  /@media \(max-width: 1120px\)/.test(css) && /@media \(max-width: 560px\)/.test(css),
  'spec 277-278: collapse secondary panels, keep mobile focused on '
  + 'conversation -- two instructions, two breakpoints'
);

console.log(`\n  ${pass} passed, ${fail} failed\n`);
if (fail > 0) process.exit(1);
