'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const client = read('public/js/authSession.js');
const app = read('public/js/app.js');
const reply = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function boundary(fetch) {
  const window = { location: { protocol: 'https:' } };
  vm.runInNewContext(client, { window, fetch, URL, Promise, Error });
  return window.snfxAuthSession;
}

async function probes() {
  for (const response of [reply({ error: 'Limited' }, 429), reply({}, 503),
    reply({}), reply({ authenticated: 'false' }), { ok: true, json: async () => { throw new Error('Invalid JSON'); } }]) {
    const api = boundary(async () => response);
    await assert.rejects(api.check(), /verification is unavailable/);
  }
  await assert.rejects(boundary(async () => { throw new Error('Offline'); }).check(), /verification is unavailable.*Offline/);
  assert.equal((await boundary(async () => reply({ authenticated: false })).check()).authenticated, false);
  assert.equal((await boundary(async () => reply({ error: 'Credentials changed' }, 401)).check()).authenticated, false);

  for (const failure of [reply({}, 429), reply({}, 503), reply({}), new Error('Offline')]) {
    let posts = 0;
    const api = boundary(async url => {
      if (url === '/api/csrf') return reply({ token: 'fixture' });
      if (url === '/api/login') { posts++; return reply({ success: true }); }
      if (failure instanceof Error) throw failure;
      return failure;
    });
    await assert.rejects(api.signIn('/api/login', { username: 'fixture' }), /verification is unavailable/);
    assert.equal(posts, 1, 'An unavailable confirmation never replays accepted credentials');
  }

  for (const oldResponse of [reply({ authenticated: false }), reply({}, 503)]) {
    const old = deferred();
    let checks = 0, authenticated = false;
    const api = boundary(async url => {
      if (url === '/api/csrf') return reply({ token: 'fixture' });
      if (url === '/api/login') { authenticated = true; return reply({ success: true }); }
      if (++checks === 1) return old.promise;
      return reply({ authenticated });
    });
    const first = api.check();
    assert.strictEqual(api.check(), first, 'Concurrent probes share the same request');
    await api.signIn('/api/login', {});
    old.resolve(oldResponse);
    assert.equal((await first).authenticated, true, 'An old anonymous/error response cannot overwrite sign-in');
  }

  const old = deferred();
  let checks = 0;
  const api = boundary(async url => {
    if (url === '/api/logout') return reply({ success: true });
    return ++checks === 1 ? old.promise : reply({ authenticated: false });
  });
  const pending = api.check();
  await api.signOut();
  old.resolve(reply({ authenticated: true }));
  assert.equal((await pending).authenticated, false, 'An old successful probe cannot resurrect a signed-out session');
  await assert.rejects(boundary(async () => reply({ error: 'Unavailable' }, 503)).signOut(), /Unavailable/);
}

function events() {
  const handlers = new Map();
  return {
    addEventListener(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    dispatchEvent(event) { for (const fn of handlers.get(event.type) || []) fn(event); },
    async fire(type) {
      await Promise.all((handlers.get(type) || []).map(fn => fn({ type, preventDefault() {}, stopPropagation() {} })));
    },
  };
}
function element() {
  const classes = new Set();
  return Object.assign(events(), {
    style: {}, value: '', textContent: '', isConnected: true,
    classList: {
      add: value => classes.add(value), remove: value => classes.delete(value),
      contains: value => classes.has(value),
    },
    remove() { this.isConnected = false; },
    querySelector() { return null; },
  });
}

async function presentation() {
  const ids = ['loginModal', 'loginModalBackdrop', 'loginModalClose', 'navLogoBtn', 'mainLoginForm',
    'loginModalError', 'loginModalLoggedIn', 'mainLogoutBtn', 'loginModalDismiss', 'loginUser',
    'loginPass', 'loginFactor', 'navFox', 'loginCountdown', 'loginCountdownNum'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  nodes.loginModal.querySelector = () => element();
  const document = Object.assign(events(), {
    body: { children: [], style: {} }, visibilityState: 'visible',
    getElementById: id => nodes[id] || null,
    querySelector: () => null,
  });
  let result = { authenticated: true, accountScope: 'fixture-scope' };
  let warningCount = 0, resetCount = 0, authRequests = 0;
  const intervals = [];
  const window = Object.assign(events(), {
    location: { assign() {} },
    snfxRefreshCsrfToken: async () => 'fixture',
    snfxModalFocus: { create: () => ({ open() {}, close() {}, handleKeydown() {} }) },
    loadCommunication: async () => {},
    resetCommunication() { resetCount++; },
  });
  const context = {
    window, document, URL, Promise, Error,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    fetch: async url => {
      if (url === '/api/auth/check') {
        authRequests++;
        if (result instanceof Error) throw result;
        return reply(result);
      }
      return reply([]);
    },
    console: { warn() { warningCount++; }, error: console.error },
    renderedAuthState: true,
    reloadSections: async () => true,
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval() {},
  };
  vm.createContext(context);
  vm.runInContext(client, context);
  const start = app.indexOf('  (function initAuth() {');
  const end = app.indexOf('  // ---- SOCIAL SCHEDULER SECTION ----', start);
  assert(start > 0 && end > start);
  vm.runInContext(app.slice(start, end), context);
  await flush();
  assert.equal(window.SNFXAuthenticated, true);
  assert.equal(nodes.navFox.classList.contains('hidden'), false);

  const published = [];
  document.addEventListener('snfx-auth', event => published.push(event.detail.authenticated));
  result = new Error('Planted offline auth probe');
  await window.fire('focus');
  await flush();
  assert.equal(window.SNFXAuthenticated, true, 'Transient probe failure preserves the last verified presentation');
  assert.deepEqual(published, [], 'Transient failure does not emit a signed-out event');
  assert.equal(warningCount, 1, 'Verification failure is reported rather than silently hidden');

  result = { authenticated: false };
  const periodic = intervals.find(timer => timer.ms === 30000);
  assert(periodic, 'Visible authenticated pages must have a bounded expiry recheck');
  periodic.fn();
  await flush();
  assert.equal(window.SNFXAuthenticated, false);
  assert.equal(nodes.navFox.classList.contains('hidden'), true);
  assert.deepEqual(published, [false]);
  assert(resetCount > 0, 'Confirmed expiry clears private content without waiting for a content request');
  assert.equal(nodes.mainLoginForm.style.display, '');

  const before = authRequests;
  document.visibilityState = 'hidden';
  await window.fire('focus');
  assert.equal(authRequests, before, 'Hidden tabs do not poll a session');
  document.visibilityState = 'visible';
  result = { authenticated: true, accountScope: 'fixture-scope' };
  await window.fire('pageshow');
  await flush();
  assert.equal(window.SNFXAuthenticated, true, 'Restoring a page reconciles its session');

  window.snfxAuthSession.signOut = async () => { throw new Error('Logout unavailable'); };
  await nodes.mainLogoutBtn.fire('click');
  assert.equal(window.SNFXAuthenticated, true, 'Rejected sign-out is not presented as confirmed logout');
  assert.equal(nodes.loginModalError.textContent, 'Logout unavailable');
}

function closeAndTeardown() {
  const closeBtn = events(), panel = element(), orb = element();
  const navigations = [];
  const context = {
    closeBtn, panel, orb, speakerBtn: element(), muteBtn: element(),
    frostStandalonePage: true, setHistoryDrawer() {},
    window: { location: { assign: url => navigations.push(url) } },
  };
  const start = app.indexOf("      closeBtn.addEventListener('click', function() {");
  const end = app.indexOf('\n      if (frostStandalonePage) {', start + 1);
  assert(start > 0 && end > start);
  vm.runInNewContext(app.slice(start, end), context);
  closeBtn.dispatchEvent({ type: 'click' });
  assert.deepEqual(navigations, ['/'], 'Closing standalone Frost only navigates to the site');
  context.frostStandalonePage = false;
  panel.classList.add('open');
  closeBtn.dispatchEvent({ type: 'click' });
  assert.equal(panel.classList.contains('open'), false);
  assert.equal(orb.style.visibility, 'visible', 'Closing inline Frost keeps the authenticated launcher');

  let dismissed = 0, stopped = 0;
  const voice = { dismiss() { dismissed++; }, stop() { stopped++; } };
  const node = element();
  const teardown = app.match(/^    function teardownFrostWidget\(\) \{[^]*?^    \}/m);
  assert(teardown);
  const state = {
    frostBuildGeneration: 1, frostNodes: [node], authChecked: true, disposeNativeBrowser: null,
    window: { Frost: { voiceController: voice } }, document: { querySelectorAll: () => [node] },
  };
  vm.runInNewContext(teardown[0] + '\nteardownFrostWidget();', state);
  assert.equal(voice.muted, true, 'Logout must not leave the always-listening trigger armed');
  assert.equal(dismissed, 1);
  assert.equal(stopped, 1);
  assert.equal(node.isConnected, false);
  assert.equal(state.window.Frost, null);
  node.isConnected = true;
  state.frostNodes = [node];
  state.window.Frost = { voiceController: {
    dismiss() { throw new Error('Planted audio teardown failure'); }, stop() { stopped++; },
  } };
  assert.throws(() => vm.runInNewContext(teardown[0] + '\nteardownFrostWidget();', state), /Planted audio/);
  assert.equal(stopped, 2, 'Full stop still runs if dismissal fails');
  assert.equal(node.isConnected, false, 'A hardware failure cannot leave private chat in the document');
  assert.equal(state.window.Frost, null);
}

function staleSections() {
  const render = app.match(/^  function renderSections\(content\) \{[^]*?^  \}/m);
  assert(render);
  const context = {
    window: { SNFXAuthenticated: false, resetCommunication() { throw new Error('Rendering started'); } },
  };
  vm.createContext(context);
  vm.runInContext(render[0], context);
  assert.equal(context.renderSections({ authenticated: true }), false,
    'Late private content is rejected before it can repopulate the signed-out document');
  assert.throws(() => context.renderSections({ authenticated: false }), /Rendering started/,
    'The stale-response fence must still admit content matching the current session');
}

async function voiceStartupRace() {
  const frost = read('public/js/frost/Frost.js');
  const start = frost.indexOf('(function initFrostVoice() {');
  const end = frost.indexOf('\n})();', start);
  assert(start > 0 && end > start);
  const document = events(), window = { SNFXAuthenticated: true };
  const firstSetup = deferred();
  let setups = 0;
  vm.runInNewContext(frost.slice(start, end + 6), {
    window, document, console,
    loadVoiceConfig: async () => {},
    setupVoice: async () => {
      if (++setups === 1) return firstSetup.promise;
      window.Frost = { ready: true };
    },
  });
  await flush();
  window.SNFXAuthenticated = false;
  document.dispatchEvent({ type: 'snfx-auth' });
  window.SNFXAuthenticated = true;
  document.dispatchEvent({ type: 'snfx-auth' });
  firstSetup.resolve();
  await flush();
  assert.equal(setups, 2, 'Login during a cancelled pending setup must start a fresh voice integration');
  assert.equal(window.Frost.ready, true);
}

(async () => {
  await probes();
  await presentation();
  closeAndTeardown();
  staleSections();
  await voiceStartupRace();
  console.log('Auth session consistency: probe failures, sign-in/out races, expiry, restoration and Frost close/teardown passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
