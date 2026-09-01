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
// lifted out of server.js / app.js / admin.js by pattern and evaluated in a vm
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
const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');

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
console.log('\n  the snfx-auth decision (app.js)');

// Declared at four spaces inside the music block of the page closure.
function extractFn(src, name) {
  const re = new RegExp('^ {4}function ' + name + '\\([^]*?^ {4}\\}$', 'm');
  const hit = re.exec(src);
  return hit ? hit[0] : null;
}

const DECISION_SRC = extractFn(APP_JS, 'musicAuthDecision');
ok(typeof DECISION_SRC === 'string' && DECISION_SRC.length > 40,
  'musicAuthDecision was lifted out of app.js',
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
const LISTENER_SRC = (/document\.addEventListener\('snfx-auth'[^]*?^ {4}\}\);$/m.exec(APP_JS) || [null])[0];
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
// C. Suppression actually stops the playback paths
// ---------------------------------------------------------------------------
console.log('\n  suppression vs the autoplay paths (app.js)');

const START_SRC = extractFn(APP_JS, 'startMusic');
const UNLOCK_SRC = extractFn(APP_JS, '_registerMusicUnlock');
ok(typeof START_SRC === 'string' && START_SRC.length > 40, 'startMusic was lifted out of app.js');
ok(typeof UNLOCK_SRC === 'string' && UNLOCK_SRC.length > 40, '_registerMusicUnlock was lifted out of app.js');

// A sandbox carrying the collaborators these two functions touch. `plays`
// counts calls to bgMusic.play(), which is the observable that matters.
function musicSandbox(state) {
  const sandbox = Object.assign({
    plays: 0,
    pauses: 0,
    userStarted: false,
    musicDefaultEnabled: true,
    musicAuthSuppressed: false,
    songSourceReady: true,
    _musicUnlockRegistered: false,
    handlers: {},
  }, state || {});
  sandbox.bgMusic = {
    paused: true,
    play() { sandbox.plays++; sandbox.bgMusic.paused = false; return Promise.resolve(); },
    pause() { sandbox.pauses++; sandbox.bgMusic.paused = true; },
  };
  sandbox.musicToggle = { classList: { add() {}, remove() {} } };
  sandbox.document = {
    addEventListener(type, fn) { sandbox.handlers[type] = fn; },
    removeEventListener() {},
  };
  vm.createContext(sandbox);
  return sandbox;
}

if (START_SRC) {
  const allowed = musicSandbox({ musicAuthSuppressed: false });
  vm.runInContext(START_SRC + '\nstartMusic();', allowed);
  ok(allowed.plays === 1,
    'startMusic plays when nothing suppresses it (positive control)',
    `expected 1 play, got ${allowed.plays} -- if this is 0 the negative case below proves nothing`);

  const blocked = musicSandbox({ musicAuthSuppressed: true });
  vm.runInContext(START_SRC + '\nstartMusic();', blocked);
  ok(blocked.plays === 0,
    'startMusic does not play while a logged-in session suppresses music',
    `autoplay ignored the suppression and called play() ${blocked.plays} time(s)`);
}

if (UNLOCK_SRC) {
  // The question the brief asked: can the unlock listeners resurrect music the
  // login pause just stopped? Register them, then fire the click handler.
  const resurrect = musicSandbox({ musicAuthSuppressed: true });
  vm.runInContext(UNLOCK_SRC + '\n_registerMusicUnlock();', resurrect);
  ok(typeof resurrect.handlers.click === 'function',
    'the unlock listeners were registered (positive control)',
    'no click handler was attached -- the assertion below would pass for the wrong reason');
  if (typeof resurrect.handlers.click === 'function') {
    resurrect.handlers.click();
    ok(resurrect.plays === 0,
      'a click does NOT resurrect music while the logged-in setting suppresses it',
      `the unlock handler called play() ${resurrect.plays} time(s) behind the setting's back`);
  }

  // Positive control on the same closure: with suppression off it still works,
  // so the assertion above is about the suppression and not a broken harness.
  const normal = musicSandbox({ musicAuthSuppressed: false });
  vm.runInContext(UNLOCK_SRC + '\n_registerMusicUnlock();', normal);
  if (typeof normal.handlers.click === 'function') {
    normal.handlers.click();
    ok(normal.plays === 1,
      'a click still unlocks music for an anonymous visitor (positive control)',
      `expected 1 play, got ${normal.plays}`);
  }
}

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
console.log('\n  the snfx-auth listener, executed (app.js)');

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
      'logging in actually sets the suppression flag, so the unlock listeners stay inert');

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
console.log('\n  the admin control (admin.js / admin HTML)');

ok(/id="set-default-music-loggedin"/.test(ADMIN_HTML),
  'the admin page has the logged-in music control');
ok(/<label for="set-default-music-loggedin">/.test(ADMIN_HTML),
  'the control has a label bound to it');

// Placement: after the song sub-group, which belongs to the existing Music
// setting. Between them it would read as though the song picker were part of
// the new toggle.
const songGroupAt = ADMIN_HTML.indexOf('id="music-song-group"');
const newControlAt = ADMIN_HTML.indexOf('id="set-default-music-loggedin"');
ok(songGroupAt > -1 && newControlAt > songGroupAt,
  'the new control sits after the existing song sub-group, not between it and its select');

// SAVE direction: run the shipped payload builder with stubbed inputs.
const SAVE_SRC = (/^ {4}const musicSel = [^]*?^ {4}\};$/m.exec(ADMIN_JS) || [null])[0];
ok(typeof SAVE_SRC === 'string' && SAVE_SRC.includes('musicLoggedIn'),
  'the admin save payload builder was lifted out of admin.js',
  'either the block moved or musicLoggedIn is not being sent at all');

function buildPayload(values) {
  const sandbox = {
    document: { getElementById: (id) => ({ value: values[id] }) },
  };
  vm.createContext(sandbox);
  vm.runInContext(SAVE_SRC + '\nthis.out = data;', sandbox);
  return sandbox.out;
}

if (SAVE_SRC) {
  const on = buildPayload({
    'set-default-music': 'random', 'set-default-music-song': '',
    'set-default-jellyfish': 'on', 'set-default-bubbles': 'off',
    'set-default-snowflakes': 'off', 'set-default-theme': 'dark',
    'set-default-music-loggedin': 'on',
  });
  ok(on && on.defaults && on.defaults.musicLoggedIn === true,
    'saving with the control on sends musicLoggedIn: true',
    `payload was ${JSON.stringify(on && on.defaults)}`);

  const off = buildPayload({
    'set-default-music': 'random', 'set-default-music-song': '',
    'set-default-jellyfish': 'on', 'set-default-bubbles': 'off',
    'set-default-snowflakes': 'off', 'set-default-theme': 'dark',
    'set-default-music-loggedin': 'off',
  });
  ok(off && off.defaults && off.defaults.musicLoggedIn === false,
    'saving with the control off sends musicLoggedIn: false',
    `payload was ${JSON.stringify(off && off.defaults)}`);

  // The existing setting must still be carried by the same payload.
  ok(off && off.defaults && off.defaults.music === 'random',
    'the existing music setting is still sent alongside the new one');
}

// LOAD direction: run the shipped assignment with a stubbed settings object.
const LOAD_SRC = (/document\.getElementById\('set-default-music-loggedin'\)\.value =[^;]*;/.exec(ADMIN_JS) || [null])[0];
ok(typeof LOAD_SRC === 'string' && LOAD_SRC.length > 20,
  'the admin load assignment for the new control was located',
  'the control would render blank on every page load -- a silent half-failure');

function loadValue(defaults) {
  const el = { value: null };
  const sandbox = { defaults, document: { getElementById: () => el } };
  vm.createContext(sandbox);
  vm.runInContext(LOAD_SRC, sandbox);
  return el.value;
}

if (LOAD_SRC) {
  ok(loadValue({ musicLoggedIn: true }) === 'on',
    'a stored true renders the control as On');
  ok(loadValue({ musicLoggedIn: false }) === 'off',
    'a stored false renders the control as Off');
  ok(loadValue({}) === 'off',
    'a missing value renders the control as Off (the documented default)',
    'an absent key must not render as On, or the default would be wrong on fresh installs');
}

// ---------------------------------------------------------------------------
// E. Asset versioning -- the client changed, so the cache-buster must move
// ---------------------------------------------------------------------------
console.log('\n  cache busting');

const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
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
