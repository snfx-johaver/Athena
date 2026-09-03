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
const css = read('public/ui/styles/frost-command-center.css');
const html = read('public/index.html');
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
  'the builder is idempotent',
  /querySelector\(['"]\.frost-cc-surface['"]\)\)\s*return null/.test(frost),
  'setupVoice can run again on a later auth event'
);

check(
  'the rail is created empty',
  /rail\.className = ['"]frost-cc-rail['"];?\s*\n\s*(?!.*appendChild\(.*rail\.)/.test(frost)
    || !/rail\.appendChild/.test(frost),
  'no activity source exists yet; inventing content would be worse than absence'
);

check(
  'the surface starts hidden from assistive technology',
  /setAttribute\(['"]aria-hidden['"],\s*['"]true['"]\)/.test(frost)
);

check(
  'aria-hidden follows the mode',
  /aria-hidden['"],\s*mode === ['"]command-center['"]/.test(frost)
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
  // Selectors only: strip comments, at-rule blocks are kept but their inner
  // selectors are still checked because they are what actually match.
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = withoutComments
    .split('}')
    .map((chunk) => chunk.split('{')[0].trim())
    .filter(Boolean)
    .flatMap((s) => s.split(',').map((x) => x.trim()))
    .filter(Boolean)
    // @media / @keyframes openers and keyframe stops are not page selectors.
    .filter((s) => !s.startsWith('@'))
    .filter((s) => !/^\d+%$/.test(s) && s !== 'from' && s !== 'to')
    .filter((s) => !/^(0%|100%)(,\s*(0%|100%))*$/.test(s));

  // A selector is safe if it is scoped under the active class, or if it only
  // defines the appearance of an element that exists solely inside the
  // surface -- those elements are never created with the flag off.
  const SURFACE_OWNED = /^\.frost-cc-/;
  const unscoped = selectors.filter(
    (s) => !s.includes('.frost-cc-active') && !SURFACE_OWNED.test(s)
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

console.log(`\n  ${pass} passed, ${fail} failed\n`);
if (fail > 0) process.exit(1);
