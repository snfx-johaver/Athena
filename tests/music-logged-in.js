// Regression probe for the logged-in music setting (`defaults.musicLoggedIn`).
//
// Three things about this feature fail silently, which is why it gets its own
// file rather than a couple of assertions bolted onto an existing one.
//
//   1. THE SANITISER DROPS UNNAMED KEYS. PUT /api/admin/settings rebuilds
//      `updated.defaults` as a whole-object literal. A key that is not named in
//      that literal is discarded on every save -- the admin UI appears to work,
//      the value vanishes, and nothing errors. Nothing in the repo covered that
//      literal before this file. The assertions below round-trip ALL of its keys
//      together rather than the new one alone: the failure shape is losing
//      whichever key was added last, so a test that checks only `musicLoggedIn`
//      would pass while `music` silently disappeared -- reproducing the blind
//      spot it exists to close.
//
//   2. `snfx-auth` IS NOT A LOGIN EVENT. showAuthState() dispatches it on every
//      auth refresh, and queueAuthRefresh() runs on initial load and again on
//      every `snfx-content-ready`. So `authenticated: true` arrives repeatedly
//      during one logged-in session. A listener that paused on every such event
//      would re-pause music the user had deliberately started, on every content
//      re-render, and the player would look broken. Only the transition may act.
//
//   3. THE UNLOCK LISTENERS RETRY PLAYBACK. _registerMusicUnlock() attaches
//      click/keydown/touchstart/scroll handlers that call bgMusic.play() again.
//      Pausing on login without teaching those handlers about the suppression
//      would mean the next click resurrects the music behind the setting's back.
//      That is asserted here by running the shipped closure, not assumed.
//
// Like tests/kometa-sort.js, these assertions execute the SHIPPED source --
// lifted out of server.js / animations.js / instance-admin.js by pattern and evaluated in a vm
// sandbox -- rather than a re-implementation, which would pass forever while the
// real code was broken.
//
// Run: node tests/music-logged-in.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}

console.log('\nlogged-in music setting\n' + '\u2500'.repeat(52));

const SERVER_JS = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const NAVIGATION_JS = fs.readFileSync(path.join(ROOT, 'public/ui/animations.js'), 'utf8')
  .replace(/^  /gm, '');
const INSTANCE_ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/instance-admin.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

// ---------------------------------------------------------------------------
// A. The settings sanitiser -- the whole-object literal that silently drops keys
// ---------------------------------------------------------------------------
console.log('\n  the defaults sanitiser (server.js)');

// The sanitiser used to be an inline object literal in the settings PUT handler.
// It now lives in lib/featureDefaults.js so that the read and write paths share
// one declaration; the assertions below are unchanged, only their source moved.
const SANITISER_SRC = require('../lib/featureDefaults');

// Anti-vacuous: without this, a failed require would leave every assertion below
// exercising undefined and the suite would report success while the sanitiser
// went unchecked.
ok(SANITISER_SRC && typeof SANITISER_SRC.sanitizeDefaults === 'function',
  'the defaults sanitiser was loaded from lib/featureDefaults',
  'the module was renamed or stopped exporting sanitizeDefaults -- assertions below would be vacuous');

// The server must actually call it, or this suite would be testing a module the
// running code has quietly stopped using.
ok(/sanitizeDefaults\s*\(/.test(SERVER_JS) && /require\(['"]\.\/lib\/featureDefaults['"]\)/.test(SERVER_JS),
  'server.js routes its settings writes through that sanitiser',
  'the module is exercised here but no longer wired into the PUT handler');

// Runs the shipped sanitiser against a request body and returns what it produced.
function sanitise(bodyDefaults) {
  return SANITISER_SRC.sanitizeDefaults(bodyDefaults).value;
}

if (SANITISER_SRC) {
  // The round trip that matters: every key the admin panel sends must come back.
  const sent = {
    jellyfish: true,
    bubbles: true,
    snowflakes: true,
    theme: 'light',
    music: 'random',
    musicLoggedIn: true,
  };
  const got = sanitise(sent);

  ok(got && typeof got === 'object', 'the sanitiser produced a defaults object');

  // Generalised deliberately. Asserting only `musicLoggedIn` would pass while
  // any other key was dropped, which is the exact failure being guarded against.
  for (const key of Object.keys(sent)) {
    ok(Object.prototype.hasOwnProperty.call(got || {}, key),
      `${key} survives a save round-trip`,
      `the sanitiser rebuilt defaults without ${key} -- it is silently discarded on every save`);
  }

  ok(got && got.musicLoggedIn === true,
    'musicLoggedIn round-trips as true when enabled',
    `expected true, got ${JSON.stringify(got && got.musicLoggedIn)}`);
  ok(got && got.music === 'random',
    'the pre-existing music setting is unchanged by the addition',
    `expected 'random', got ${JSON.stringify(got && got.music)}`);

  // Default-off: absent or falsy must read false, never inherit or go undefined.
  const absent = sanitise({ music: 'off', theme: 'dark' });
  ok(absent && absent.musicLoggedIn === false,
    'an absent musicLoggedIn is coerced to false (default off)',
    `expected false, got ${JSON.stringify(absent && absent.musicLoggedIn)}`);

  // Booleanised like its siblings, so a stray string cannot become truthy state
  // that the client then compares with === true and silently ignores.
  const stringy = sanitise({ musicLoggedIn: 'off', music: 'off' });
  ok(stringy && typeof stringy.musicLoggedIn === 'boolean',
    'musicLoggedIn is coerced to a boolean',
    `expected boolean, got ${typeof (stringy && stringy.musicLoggedIn)}`);
}

// The public endpoint used to carry a *second* copy of this shape as an inline
// fallback, and a key present in the sanitiser but missing there read as
// undefined for every visitor until an admin saved settings once. That is the
// bug this file was written for. Both paths now resolve through one declaration,
// so the assertion is no longer "the two copies agree" but "there is one copy".
const { resolveDefaults, FEATURE_DEFAULTS } = SANITISER_SRC;
ok(typeof resolveDefaults === 'function' && FEATURE_DEFAULTS && typeof FEATURE_DEFAULTS === 'object',
  'the public-settings fallback resolves through the shared declaration');
ok(!/settings\.defaults\s*\|\|\s*\{/.test(SERVER_JS),
  'no inline fallback literal survives in server.js',
  'a second copy of the defaults shape is back -- it will drift out of step again');
ok(resolveDefaults({}).musicLoggedIn === false,
  'the public-settings fallback defaults musicLoggedIn to false',
  'a fresh install would serve undefined instead of the documented default');
// The original symptom, asserted directly: stored settings saved before a key
// existed must not hide that key from the response.
ok(resolveDefaults({ theme: 'dark' }).musicLoggedIn === false,
  'musicLoggedIn is still served when stored settings predate it',
  'stored defaults replaced the declaration wholesale -- the new key vanishes');

// ---------------------------------------------------------------------------
// B. The login decision -- the repeated-event trap
// ---------------------------------------------------------------------------
console.log('\n  the snfx-auth decision (animations.js)');

// Declared at four spaces inside the music block of the page closure.
function extractFn(src, name) {
  const re = new RegExp('^ {4}function ' + name + '\\([^]*?^ {4}\\}$', 'm');
  const hit = re.exec(src);
  return hit ? hit[0] : null;
}

const DECISION_SRC = extractFn(NAVIGATION_JS, 'musicAuthDecision');
ok(typeof DECISION_SRC === 'string' && DECISION_SRC.length > 40,
  'musicAuthDecision was lifted out of animations.js',
  'the function was renamed, reindented or removed -- the table below would be vacuous');

let decide = null;
if (DECISION_SRC) {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(DECISION_SRC + '\nthis.decide = musicAuthDecision;', sandbox);
  decide = sandbox.decide;
}

if (decide) {
  // prev, next, loggedInEnabled -> expected action
  const TABLE = [
    // Setting OFF (default): suppress on the transition into authenticated only.
    [false, true,  false, 'suppress', 'logging in suppresses music'],
    [true,  true,  false, 'none',     'a repeated authenticated=true event does NOT re-suppress'],
    [true,  false, false, 'release',  'logging out releases the suppression'],
    [false, false, false, 'none',     'a repeated authenticated=false event does nothing'],
    // Setting ON: a pure suppressor must behave as if it did not exist. Every
    // row is 'none' -- the table proves the property rather than a comment
    // asserting it.
    [false, true,  true,  'none',     'setting on: logging in does not touch the music'],
    [true,  true,  true,  'none',     'setting on: a repeat event does not touch the music'],
    [true,  false, true,  'none',     'setting on: logging out does not touch the music'],
    [false, false, true,  'none',     'setting on: anonymous refresh does not touch the music'],
  ];

  for (const [prev, next, enabled, expected, label] of TABLE) {
    const got = decide(prev, next, enabled);
    ok(got === expected, label,
      `decide(prev=${prev}, next=${next}, loggedInEnabled=${enabled}) returned '${got}', expected '${expected}'`);
  }

  // Stated as its own assertion so the failure message names the property that
  // broke rather than one arbitrary row of the table.
  const everyRowNone = [[false, false], [false, true], [true, false], [true, true]]
    .every(([p, n]) => decide(p, n, true) === 'none');
  ok(everyRowNone,
    'with the setting on, no combination of login states acts (pure suppressor)',
    'the control is specified to be inert when on -- it must not alter existing music behaviour');

  // The regression the brief called for, stated in its own terms.
  ok(decide(true, true, false) === 'none',
    'REGRESSION: a logged-in user who pressed Play is not re-paused by a later snfx-auth',
    'showAuthState re-dispatches on every content refresh; acting on non-transitions kills deliberate playback');
}

// The listener must record the previous state synchronously. If the update sat
// inside the defaultsReady .then(), two events arriving before the settings
// fetch resolved would both read the same stale value and both suppress.
const LISTENER_SRC = (/document\.addEventListener\('snfx-auth'[^]*?^ {4}\}\);$/m.exec(NAVIGATION_JS) || [null])[0];
ok(typeof LISTENER_SRC === 'string' && LISTENER_SRC.includes('musicAuthDecision'),
  'the snfx-auth listener was located and calls musicAuthDecision');
if (LISTENER_SRC) {
  const assignAt = LISTENER_SRC.indexOf('musicPrevAuthed = authed');
  const thenAt = LISTENER_SRC.indexOf('defaultsReady.then');
  ok(assignAt > -1 && thenAt > -1 && assignAt < thenAt,
    'the previous auth state is recorded before the async settings wait',
    'recording it inside the .then() would let two rapid events both read a stale value');
  ok(/defaultsReady\.then/.test(LISTENER_SRC),
    'the listener waits for /api/settings/public before deciding',
    'snfx-auth can fire before the settings arrive, which would read the pre-fetch default');
}

// ---------------------------------------------------------------------------
// C. The configured default starts music without bypassing auth suppression
// ---------------------------------------------------------------------------
console.log('\n  configured default music startup (animations.js)');

const START_SRC = extractFn(NAVIGATION_JS, 'startMusic');
const UNLOCK_SRC = extractFn(NAVIGATION_JS, 'registerMusicUnlock');
ok(typeof START_SRC === 'string' && START_SRC.length > 40, 'startMusic was lifted out of animations.js');
ok(typeof UNLOCK_SRC === 'string' && UNLOCK_SRC.length > 40,
  'the browser autoplay fallback was lifted out of animations.js');
ok(/startMusic\('default'\)/.test(NAVIGATION_JS),
  'the configured default is attempted after the song source is ready');
ok(/<audio id="bgMusic" preload="none"><\/audio>/.test(NAVIGATION_JS),
  'the page carries no implicit background.mp3 source and does not preload audio');

// A sandbox carrying the collaborators startMusic touches. `plays`
// counts calls to bgMusic.play(), which is the observable that matters.
function musicSandbox(state) {
  const sandbox = Object.assign({
    plays: 0,
    pauses: 0,
    musicDefaultEnabled: true,
    musicAuthSuppressed: false,
    songSourceReady: true,
  }, state || {});
  sandbox.bgMusic = {
    paused: true,
    play() { sandbox.plays++; sandbox.bgMusic.paused = false; return Promise.resolve(); },
    pause() { sandbox.pauses++; sandbox.bgMusic.paused = true; },
  };
  sandbox.musicToggle = { classList: { add() {}, remove() {} } };
  sandbox.registerMusicUnlock = function () {};
  vm.createContext(sandbox);
  return sandbox;
}

if (START_SRC) {
  const configured = musicSandbox();
  vm.runInContext(START_SRC + "\nstartMusic('default');", configured);
  ok(configured.plays === 1,
    'the configured music default starts playback',
    `expected 1 play, got ${configured.plays}`);

  const disabled = musicSandbox({ musicDefaultEnabled: false });
  vm.runInContext(START_SRC + "\nstartMusic('default');", disabled);
  ok(disabled.plays === 0,
    'the off setting prevents default playback',
    `called play() ${disabled.plays} time(s)`);

  const suppressed = musicSandbox({ musicAuthSuppressed: true });
  vm.runInContext(START_SRC + "\nstartMusic('default');", suppressed);
  ok(suppressed.plays === 0,
    'login suppression prevents default playback',
    `called play() ${suppressed.plays} time(s)`);

  const explicit = musicSandbox({ musicAuthSuppressed: true });
  vm.runInContext(START_SRC + "\nstartMusic('toggle');", explicit);
  ok(explicit.plays === 1,
    'the music toggle still starts playback (positive control)',
    `expected 1 play, got ${explicit.plays}`);

  for (const origin of [undefined, 'load', 'scroll', 'click', 'keydown']) {
    const passive = musicSandbox();
    const arg = origin === undefined ? '' : JSON.stringify(origin);
    vm.runInContext(START_SRC + `\nstartMusic(${arg});`, passive);
    ok(passive.plays === 0,
      `${origin || 'missing'} cannot masquerade as a configured or player origin`,
      `called play() ${passive.plays} time(s)`);
  }
}

ok(/if \(!musicDefaultEnabled \|\| musicAuthSuppressed \|\| !songSourceReady\) return;/.test(UNLOCK_SRC || ''),
  'the autoplay unlock cannot resurrect disabled or auth-suppressed music');

// ---------------------------------------------------------------------------
// C2. The listener itself, EXECUTED end to end
//
// Sections B and C between them read the listener's *source* and exercise the
// player closures with the suppression flag set by hand. Neither actually runs
// the listener body, and a mutation run proved the consequence: deleting the
// `bgMusic.pause()` call, and flipping `musicAuthSuppressed = true` to `false`,
// both left the suite green. The single most important behaviour in this whole
// change -- "pause the music when a user logs in" -- was uncovered by a suite
// that reported 48 passing assertions.
//
// So this section runs the real listener against stubs and drives the full
// sequence, rather than asserting on its text.
// ---------------------------------------------------------------------------
console.log('\n  the snfx-auth listener, executed (animations.js)');

if (LISTENER_SRC && DECISION_SRC) {
  // `defaultsReady` is a synchronous thenable so the body runs inline and this
  // file can stay synchronous like every other test in the repo. Section B
  // separately asserts that the shipped code really does wrap the decision in
  // defaultsReady, which is the part this stub cannot prove.
  const buildListener = (loggedInEnabled) => {
    const ctx = {
      pauses: 0,
      removed: 0,
      handlers: {},
      musicPrevAuthed: false,
      musicLoggedInEnabled: loggedInEnabled,
      musicAuthSuppressed: false,
      defaultsReady: { then(fn) { fn(); return this; } },
      bgMusic: { paused: false, pause() { this.paused = true; ctx.pauses++; } },
      musicToggle: { classList: { remove() { ctx.removed++; } } },
      document: { addEventListener(name, fn) { ctx.handlers[name] = fn; } }
    };
    vm.createContext(ctx);
    vm.runInContext(DECISION_SRC + '\n' + LISTENER_SRC, ctx);
    ctx.fire = (authenticated) =>
      ctx.handlers['snfx-auth']({ detail: { authenticated } });
    return ctx;
  };

  const live = buildListener(false);
  ok(typeof live.handlers['snfx-auth'] === 'function',
    'the listener registered itself for snfx-auth (positive control)');

  if (typeof live.handlers['snfx-auth'] === 'function') {
    live.fire(true);
    ok(live.pauses === 1,
      'logging in actually pauses the audio when the logged-in setting is off',
      `expected exactly 1 pause, got ${live.pauses}`);
    ok(live.musicAuthSuppressed === true,
      'logging in records suppression while passive interaction paths remain inert');

    // THE TRAP, driven end to end this time rather than as a table lookup.
    live.fire(true);
    live.fire(true);
    ok(live.pauses === 1,
      'REGRESSION: repeated snfx-auth authenticated=true events do not pause again',
      `expected 1 pause in total, got ${live.pauses}`);

    // A logged-in user presses Play. Nothing about the toggle is assumed here:
    // what is asserted is that no later auth event takes the music away again.
    live.bgMusic.paused = false;
    live.fire(true);
    ok(live.pauses === 1 && live.bgMusic.paused === false,
      'REGRESSION: music a logged-in user started is still playing after a later snfx-auth');

    live.fire(false);
    ok(live.musicAuthSuppressed === false,
      'logging out releases the suppression so anonymous behaviour returns');

    const on = buildListener(true);
    on.fire(true);
    on.fire(false);
    on.fire(true);
    ok(on.pauses === 0 && on.musicAuthSuppressed === false,
      'with the setting on the listener never pauses or suppresses (pure suppressor)',
      `pauses=${on.pauses} suppressed=${on.musicAuthSuppressed}`);
  }
}

// ---------------------------------------------------------------------------
// D. The admin panel -- both directions, because one alone is a half-failure
// ---------------------------------------------------------------------------
console.log('\n  the canonical admin control (instance-admin.js / admin HTML)');

ok(/id="instance-music-logged-in"/.test(ADMIN_HTML),
  'the admin page has the logged-in music control');
ok(/<label\b[^>]*>\s*<input\b[^>]*id="instance-music-logged-in"/.test(ADMIN_HTML),
  'the control has a label bound to it');

const songGroupAt = ADMIN_HTML.indexOf('id="instance-music-track"');
const newControlAt = ADMIN_HTML.indexOf('id="instance-music-logged-in"');
ok(songGroupAt > -1 && newControlAt > songGroupAt,
  'the logged-in control follows the canonical song picker');

// SAVE direction: run the shipped payload builder with stubbed inputs.
const SAVE_SRC = (/^ {4}const mode = byId\('instance-music-mode'\)[^]*?^ {4}\};$/m.exec(INSTANCE_ADMIN_JS) || [null])[0];
ok(typeof SAVE_SRC === 'string' && SAVE_SRC.includes('playWhenLoggedIn'),
  'the canonical save payload builder was lifted out of instance-admin.js');

function buildPayload(values) {
  const sandbox = {
    byId: id => ({ value: values[id], checked: values[id] }),
  };
  vm.createContext(sandbox);
  vm.runInContext(SAVE_SRC + '\nglobalThis.out = payload;', sandbox);
  return sandbox.out;
}

if (SAVE_SRC) {
  const on = buildPayload({
    'instance-music-mode': 'random', 'instance-music-track': '',
    'instance-music-logged-in': true,
  });
  ok(on.playWhenLoggedIn === true,
    'saving with the control on sends playWhenLoggedIn: true');

  const off = buildPayload({
    'instance-music-mode': 'random', 'instance-music-track': '',
    'instance-music-logged-in': false,
  });
  ok(off.playWhenLoggedIn === false,
    'saving with the control off sends playWhenLoggedIn: false');

  ok(off.mode === 'random', 'the music mode is saved alongside logged-in playback');
  const { applyPresentationToLegacySettings } = require('../lib/instancePresentation');
  const selected = buildPayload({
    'instance-music-mode': 'specific', 'instance-music-track': 'instance:track.mp3',
    'instance-music-logged-in': true,
  });
  const projected = applyPresentationToLegacySettings({ defaults: { frostMicEnabled: false, jellyfish: true } }, 'music', selected);
  ok(selected.defaultTrackId === 'instance:track.mp3'
    && projected.defaults.defaultMusicSong === 'instance-track.mp3'
    && projected.defaults.music === 'specific' && projected.defaults.musicLoggedIn === true
    && projected.defaults.frostMicEnabled === false && projected.defaults.jellyfish === true,
  'canonical playback saves retain track identity and project legacy defaults without overwriting microphone or visuals');
}

// LOAD direction: run the shipped assignment with a stubbed settings object.
const LOAD_SRC = (/byId\('instance-music-logged-in'\)\.checked =[^;]*;/.exec(INSTANCE_ADMIN_JS) || [null])[0];
ok(typeof LOAD_SRC === 'string' && LOAD_SRC.length > 20,
  'the admin load assignment for the new control was located',
  'the control would render blank on every page load -- a silent half-failure');

function loadValue(music) {
  const el = { checked: null };
  const sandbox = { data: { music: require('../lib/instancePresentation').normalizeMusic(music) }, byId: () => el };
  vm.createContext(sandbox);
  vm.runInContext(LOAD_SRC, sandbox);
  return el.checked;
}

if (LOAD_SRC) {
  ok(loadValue({ playWhenLoggedIn: true }) === true,
    'a stored true renders the control as On');
  ok(loadValue({ playWhenLoggedIn: false }) === false,
    'a stored false renders the control as Off');
  ok(loadValue({}) === false,
    'a missing value renders the control as Off (the documented default)',
    'an absent key must not render as On, or the default would be wrong on fresh installs');
}

// ---------------------------------------------------------------------------
// E. Asset versioning -- the client changed, so the cache-buster must move
// ---------------------------------------------------------------------------
console.log('\n  cache busting');

const appRef = /app\.js\?v=(\d+)/.exec(INDEX_HTML);
const adminRef = /admin\.js\?v=(\d+)/.exec(ADMIN_HTML);
ok(appRef && Number(appRef[1]) >= 22,
  `index.html requests app.js at v>=22 (found ${appRef ? appRef[1] : 'none'})`,
  'app.js changed; returning visitors would run the cached copy without the new listener');
ok(adminRef && Number(adminRef[1]) >= 29,
  `admin/index.html requests admin.js at v>=29 (found ${adminRef ? adminRef[1] : 'none'})`,
  'admin.js changed; admins would run the cached copy and the new control would not save');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
