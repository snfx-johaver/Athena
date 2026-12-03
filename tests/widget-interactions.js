'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('popup window moves, resizes and minimizes without changing widget docking', () => {
  const dom = fixtureDom();
  dom.globals.window.innerWidth = 1000; dom.globals.window.innerHeight = 800;
  let viewportResize;
  dom.globals.window.addEventListener = (name, listener) => { if (name === 'resize') viewportResize = listener; };
  const { enhanceFrostDialog } = dom.load('dockedResize.js', ['enhanceFrostDialog']);
  const dialog = dom.document.createElement('dialog'), body = dom.document.createElement('div'),
    footer = dom.document.createElement('footer');
  dialog.getBoundingClientRect = () => ({ left: parseFloat(dialog.style.left) || 100, top: parseFloat(dialog.style.top) || 100,
    width: parseFloat(dialog.style.width) || 500, height: parseFloat(dialog.style.height) || 300 });
  let closed = false;
  const window = enhanceFrostDialog(dialog, { title: 'Fixture', content: body, footer, close: () => { closed = true; }, document: dom.document });
  window.show();
  const heading = dialog.querySelector('.frost-dialog-heading'), resize = dialog.querySelector('.frost-dialog-resize');
  const event = { preventDefault() {}, stopPropagation() {} };
  heading.fire('keydown', { ...event, key: 'ArrowRight', altKey: true });
  assert.equal(dialog.style.left, '120px');
  const measuredGeometry = dialog.getBoundingClientRect;
  dialog.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 300 });
  viewportResize();
  assert.equal(dialog.style.left, '120px', 'A delayed viewport event cannot replace the moved position with transient layout coordinates');
  dialog.getBoundingClientRect = measuredGeometry;
  resize.fire('keydown', { ...event, key: 'ArrowDown' });
  assert.equal(dialog.style.height, '320px');
  const minimize = dialog.querySelector('[aria-label="Minimize window"]');
  minimize.fire('click'); assert.equal(body.hidden, true); assert.equal(footer.hidden, true);
  assert.equal(minimize.getAttribute('aria-label'), 'Restore window');
  minimize.fire('click'); assert.equal(body.hidden, false); assert.equal(footer.hidden, false);
  window.setTitle('Updated fixture');
  assert.equal(dialog.querySelector('h2').textContent, 'Updated fixture');
  assert.equal(dialog.getAttribute('aria-labelledby'), dialog.querySelector('h2').id);
  heading.fire('keydown', { ...event, key: 'ArrowDown', altKey: true });
  dom.globals.window.innerWidth = 360; dom.globals.window.innerHeight = 400;
  resize.fire('keydown', { ...event, key: 'ArrowRight' });
  assert(Number.parseFloat(dialog.style.left) + Number.parseFloat(dialog.style.width) <= 360);
  assert(Number.parseFloat(dialog.style.top) + Number.parseFloat(dialog.style.height) <= 400,
    'Resizing into a smaller viewport keeps the full window reachable');
  assert.equal(dialog.querySelector('[data-widget-action="detach"]'), null);
  window.closeButton.fire('click'); assert.equal(closed, true);
});

test('docked dragging snaps to available columns, resizes height, persists once and cancels without changing saved geometry', () => {
  const dom = fixtureDom();
  const surface = dom.document.createElement('div');
  const panel = dom.document.createElement('section');
  panel.className = 'frost-cc-widget';
  const handle = dom.document.createElement('button');
  handle.setAttribute('data-widget-action', 'resize');
  const captures = new Set();
  handle.setPointerCapture = id => captures.add(id);
  handle.hasPointerCapture = id => captures.has(id);
  handle.releasePointerCapture = id => captures.delete(id);
  panel.append(handle); surface.append(panel);
  let saved = { span: 1 }, writes = 0;
  const { createDockedResize } = dom.load('dockedResize.js', ['createDockedResize']);
  createDockedResize({ surface, window: dom.globals.window, enabled: () => true,
    geometry: () => ({ width: 288, height: saved.height || 200, columnWidth: 300, gap: 12,
      columns: 4, scale: 0.8, span: saved.span, saved: { ...saved } }),
    resize: (_panel, value) => { saved = { ...value }; }, persist: () => writes++ });
  const event = (type, extra = {}) => surface.fire(type, {
    target: handle, button: 0, pointerId: 1, clientX: 0, clientY: 0, type, ...extra,
  });
  event('pointerdown');
  event('pointerup');
  assert.equal(writes, 0, 'A click is not a resize');
  event('pointerdown');
  event('pointermove', { clientX: 480, clientY: 80 });
  assert.deepEqual(saved, { span: 3, height: 300 });
  assert.equal(writes, 0, 'Pointer moves must not flood account writes');
  event('pointerup');
  assert.equal(writes, 1);
  event('pointerdown');
  event('pointermove', { clientX: 5000, clientY: 5000 });
  assert.deepEqual(saved, { span: 4, height: 1200 });
  event('pointercancel');
  assert.deepEqual(saved, { span: 3, height: 300 });
  assert.equal(writes, 1);
  assert.equal(captures.size, 0);
  event('keydown', { key: 'ArrowLeft' });
  assert.deepEqual(saved, { span: 2, height: 300 });
  assert.equal(writes, 2);
  handle.style = {};
  panel.scrollLeft = 0;
  panel.scrollTop = 80;
  surface.fire('scroll', { target: panel });
  assert.equal(handle.style.transform, 'translate(0px, 80px)');
});

test('docked dimensions round-trip through server and client validators without accepting invalid values', async () => {
  const { validateWidgetLayout } = require('../lib/widgetLayout');
  const source = read('public/js/frost/widgetLayoutStore.js').replace(/^import .*;\r?\n/gm, '');
  const { validWidgetLayout } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const layout = { columns: { left: 4, right: 1 },
    widgets: { clock: { rail: 'left', column: 0, order: 0, removed: false, minimized: false, span: 3, height: 340 } } };
  assert.deepEqual(validateWidgetLayout(layout), layout);
  assert.equal(validWidgetLayout(layout), true);
  for (const [key, value] of [['span', 7], ['height', 119], ['height', 1201], ['height', '340']]) {
    const invalid = structuredClone(layout); invalid.widgets.clock[key] = value;
    assert.throws(() => validateWidgetLayout(invalid));
    assert.equal(validWidgetLayout(invalid), false);
  }
});

test('theme dial supports touch dragging and tapping, commits only the final theme and rolls back cancelled rotation', async () => {
  const dom = fixtureDom();
  const create = dom.document.createElement;
  dom.document.createElement = tag => {
    const element = create(tag);
    element.style = { setProperty() {} };
    return element;
  };
  let selected = 'first', writes = 0;
  Object.assign(dom.globals, { localStorage: { getItem: () => null }, setVisualMode() {},
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } } });
  dom.globals.window.dispatchEvent = () => {};
  dom.globals.window.snfxCsrfToken = () => 'fixture';
  const { createThemeSelectorWidget } = dom.load('themeSelectorWidget.js', ['createThemeSelectorWidget']);
  const themes = ['first', 'second', 'third', 'fourth', 'geocities'].map(id => ({ id, name: id }));
  const widget = createThemeSelectorWidget({ document: dom.document, fetch: async (url, options) => {
    if (url === '/api/instance/admin/design') { selected = JSON.parse(options.body).themeId; writes++; }
    return { ok: true, json: async () => url === '/api/instance/themes' ? themes : { design: { themeId: selected } } };
  } });
  await settle();
  const dial = widget.element.querySelector('.frost-theme-dial');
  assert.equal(dial.getAttribute('aria-valuemax'), '4');
  assert.equal(dial.querySelectorAll('.frost-theme-choice').length, 5);
  dial.getBoundingClientRect = () => ({ top: 0, left: 0, width: 200, height: 200 });
  const captures = new Set();
  dial.setPointerCapture = id => captures.add(id);
  dial.hasPointerCapture = id => captures.has(id);
  dial.releasePointerCapture = id => captures.delete(id);
  const event = (type, extra) => dial.fire(type, { type, pointerType: 'touch', pointerId: 1, button: 0, ...extra });
  const choice = dial.querySelector('.frost-theme-choice');
  event('pointerdown', { clientX: 100, clientY: 0 });
  assert.equal(captures.size, 0, 'An ordinary choice click must not be retargeted to the dial');
  event('pointerup', { clientX: 100, clientY: 0 });
  assert.equal(dial.querySelector('.frost-theme-choice'), choice, 'An ordinary click keeps its target alive');
  event('pointerdown', { clientX: 100, clientY: 0 });
  event('pointermove', { clientX: 0, clientY: 100 });
  assert.equal(dial.classList.contains('is-rotating'), true);
  event('lostpointercapture', { target: choice });
  assert.equal(dial.classList.contains('is-rotating'), true, 'Transferring implicit touch capture from a choice must not cancel the dial drag');
  assert.equal(captures.size, 1);
  assert.equal(writes, 0);
  event('pointerup', { clientX: 0, clientY: 100 });
  await settle();
  assert.equal(selected, 'second');
  assert.equal(writes, 1);
  assert.equal(dial.getAttribute('aria-valuetext'), 'second');
  event('pointerdown', { clientX: 100, clientY: 0 });
  event('pointermove', { clientX: 0, clientY: 100 });
  event('pointercancel', {});
  await settle();
  assert.equal(selected, 'second');
  assert.equal(writes, 1);
  assert.equal(dial.classList.contains('is-rotating'), false);
  event('keydown', { key: 'End' });
  await settle();
  assert.equal(selected, 'geocities');
  assert.equal(writes, 2);
  const firstChoice = dial.querySelector('[aria-label="Use first theme"]');
  event('pointerdown', { clientX: 100, clientY: 0, target: firstChoice });
  event('pointerup', { clientX: 100, clientY: 0, target: firstChoice });
  firstChoice.fire('click');
  await settle();
  assert.equal(selected, 'first', 'A touch tap still selects its button after a cancelled rotation');
  assert.equal(writes, 3);
});

test('homepage theme popover lazily mounts one shared widget and refreshes it when reopened', () => {
  const dom = fixtureDom();
  dom.document.getElementById = () => null;
  const { mountHomeThemeSelector } = dom.load('homeThemeSelector.js', ['mountHomeThemeSelector']);
  const button = dom.document.createElement('button');
  const popover = dom.document.createElement('div');
  const positions = {};
  popover.style = { setProperty(key, value) { positions[key] = value; } };
  dom.globals.window.innerHeight = 812;
  button.getBoundingClientRect = () => ({ top: 600 });
  const content = dom.document.createElement('div');
  const dial = dom.document.createElement('div');
  dial.className = 'frost-theme-dial';
  let created = 0, refreshed = 0;
  mountHomeThemeSelector({ button, popover, content, createWidget() {
    created++;
    return { element: dial, load() { refreshed++; } };
  } });
  assert.equal(created, 0);
  popover.fire('beforetoggle', { newState: 'open' });
  popover.fire('toggle', { newState: 'open' });
  assert.equal(created, 1);
  assert.equal(positions['--home-theme-bottom'], '224px', 'The mobile popover stays above its toggle controls');
  assert.equal(positions['--home-theme-max-height'], '576px');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(dom.document.activeElement, dial);
  popover.fire('beforetoggle', { newState: 'closed' });
  popover.fire('toggle', { newState: 'closed' });
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(refreshed, 0);
  popover.fire('beforetoggle', { newState: 'open' });
  assert.equal(created, 1);
  assert.equal(refreshed, 1);
  assert.equal(content.children.length, 1, 'Closing/reopening must not duplicate widget listeners');
  const html = read('public/ui/animations.js');
  assert.match(html, /id="themeSelectorToggle"[^>]+popovertarget="homeThemeSelector"/);
  const toggleMarkup = html.match(/<button id="themeSelectorToggle"[^>]*>/)[0];
  assert.doesNotMatch(toggleMarkup, /\bhidden\b/);
  assert.match(html, /id="homeThemeSelector"[^>]+popover/);
  assert.ok(html.indexOf('id="themeSelectorToggle"') < html.indexOf('id="jellyToggle"'));
});

test('homepage theme popover is available before authentication is known and for signed-out visitors', () => {
  const dom = fixtureDom();
  dom.document.getElementById = () => null;
  const { mountHomeThemeSelector } = dom.load('homeThemeSelector.js', ['mountHomeThemeSelector']);
  const button = dom.document.createElement('button');
  button.getBoundingClientRect = () => ({ top: 600 });
  dom.globals.window.innerHeight = 812;
  const popover = dom.document.createElement('div');
  popover.style = { setProperty() {} };
  let created = 0;
  mountHomeThemeSelector({ button, popover, content: dom.document.createElement('div'),
    createWidget() { created++; return { element: dom.document.createElement('section'), load() {} }; } });
  assert.notEqual(button.hidden, true);
  let prevented = false;
  popover.fire('beforetoggle', { newState: 'open', preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(created, 1);
});

test('shared theme widgets save exact font percentages, synchronize, enforce bounds and report rejected writes', async () => {
  const dom = fixtureDom();
  const create = dom.document.createElement;
  dom.document.createElement = tag => {
    const element = create(tag);
    element.style = { setProperty() {} };
    return element;
  };
  const listeners = new Map();
  dom.globals.window.addEventListener = (name, callback) => {
    const group = listeners.get(name) || [];
    group.push(callback);
    listeners.set(name, group);
  };
  dom.globals.window.dispatchEvent = event => {
    for (const callback of listeners.get(event.type) || []) callback(event);
  };
  dom.globals.window.snfxCsrfToken = () => 'fixture';
  Object.assign(dom.globals, { localStorage: { getItem: () => null },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } } });
  const themes = require('../lib/instanceThemes').listThemes();
  let design = { themeId: 'frost', fontSizePercent: 100 }, denied = false;
  const writes = [];
  const { createThemeSelectorWidget } = dom.load('themeSelectorWidget.js', ['createThemeSelectorWidget']);
  const options = { document: dom.document, fetch: async (url, request) => {
    if (request?.method === 'PUT') {
      assert.equal(request.headers['X-CSRF-Token'], 'fixture');
      writes.push(JSON.parse(request.body));
      if (denied) return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
      design = { ...design, ...JSON.parse(request.body) };
    }
    return { ok: true, json: async () => url.endsWith('/themes') ? themes : { design } };
  } };
  const home = createThemeSelectorWidget(options);
  const frost = createThemeSelectorWidget(options);
  const label = widget => widget.element.querySelector('.frost-theme-font-label').textContent;
  const increase = widget => dom.button(widget.element, 'Increase font size by 1 percent');
  const decrease = widget => dom.button(widget.element, 'Decrease font size by 1 percent');
  assert.equal(increase(home).disabled, true, 'Do not write a default before presentation loads');
  await settle();
  increase(home).fire('click');
  assert.equal(increase(home).disabled, true, 'Serialize writes while awaiting confirmation');
  await settle();
  assert.deepEqual(writes[0], { fontSizePercent: 101 }, 'Do not overwrite theme/profile fields');
  assert.equal(label(home), 'Font size 101%');
  assert.equal(label(frost), 'Font size 101%');
  decrease(frost).fire('click');
  await settle();
  assert.equal(label(home), 'Font size 100%');
  design.fontSizePercent = 75;
  await home.load();
  decrease(home).fire('click');
  assert.equal(writes.length, 2);
  assert.equal(decrease(home).disabled, true);
  design.fontSizePercent = 150;
  await home.load();
  increase(home).fire('click');
  assert.equal(writes.length, 2);
  assert.equal(increase(home).disabled, true);
  denied = true;
  decrease(home).fire('click');
  await settle();
  assert.equal(label(home), 'Font size 150%', 'Never display a refused size as saved');
  assert.match(home.element.querySelector('.frost-theme-status').textContent, /Sign in/);
  assert.equal(decrease(home).disabled, false);
});

test('shared theme dials follow confirmed presentation changes and reject failed fifth-theme writes', async () => {
  const dom = fixtureDom();
  const create = dom.document.createElement;
  dom.document.createElement = tag => {
    const element = create(tag);
    element.style = { setProperty() {} };
    return element;
  };
  const listeners = new Map();
  dom.globals.window.addEventListener = (name, callback) => {
    const group = listeners.get(name) || [];
    group.push(callback);
    listeners.set(name, group);
  };
  dom.globals.window.dispatchEvent = event => {
    for (const callback of listeners.get(event.type) || []) callback(event);
  };
  dom.globals.window.snfxCsrfToken = () => 'fixture';
  Object.assign(dom.globals, { localStorage: { getItem: () => null },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } } });
  const themes = require('../lib/instanceThemes').listThemes();
  let selected = 'frost', denied = false;
  const { createThemeSelectorWidget } = dom.load('themeSelectorWidget.js', ['createThemeSelectorWidget']);
  const options = { document: dom.document, fetch: async (url, request) => {
    if (request?.method === 'PUT') {
      if (denied) return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
      selected = JSON.parse(request.body).themeId;
    }
    return { ok: true, json: async () => url.endsWith('/themes') ? themes : { design: { themeId: selected } } };
  } };
  const home = createThemeSelectorWidget(options);
  const frost = createThemeSelectorWidget(options);
  await settle();
  const homeDial = home.element.querySelector('.frost-theme-dial');
  const frostDial = frost.element.querySelector('.frost-theme-dial');
  assert.equal(homeDial.querySelectorAll('.frost-theme-choice').length, 5);
  homeDial.fire('keydown', { key: 'End' });
  await settle();
  assert.equal(selected, 'geocities');
  assert.equal(frostDial.getAttribute('aria-valuetext'), 'GeoCities');
  frostDial.fire('keydown', { key: 'Home' });
  await settle();
  assert.equal(homeDial.getAttribute('aria-valuetext'), 'Frost');
  denied = true;
  homeDial.fire('keydown', { key: 'End' });
  await settle();
  assert.equal(selected, 'frost');
  assert.equal(homeDial.getAttribute('aria-valuetext'), 'Frost');
  assert.match(home.element.querySelector('.frost-theme-status').textContent, /Sign in/);
});

test('freshness labels use evidence confirmation and do not confirm unavailable reports', () => {
  const dom = fixtureDom();
  const { freshnessLabel } = dom.load('controlWidgets.js', ['freshnessLabel']);
  const now = Date.parse('2026-11-14T12:00:00Z');
  assert.equal(freshnessLabel({ state: 'current', observedAt: new Date(now).toISOString() }, now), 'Confirmed \u00b7 under 1 min ago');
  assert.equal(freshnessLabel({ state: 'stale', observedAt: new Date(now - 3600000).toISOString() }, now), 'Stale \u00b7 60 min ago');
  assert.equal(freshnessLabel({ state: 'unavailable', observedAt: new Date(now).toISOString() }, now), 'No confirmed reading');
});

test('usage polling retains its refresh deadline through repeated visible geometry notifications', async () => {
  const dom = fixtureDom();
  let now = 100000, reads = 0, intersection;
  class Clock extends Date { static now() { return now; } }
  dom.document.addEventListener = () => {};
  dom.document.removeEventListener = () => {};
  Object.assign(dom.globals, {
    Date: Clock, localStorage: { getItem: () => null },
    AbortController, IntersectionObserver: class {
      constructor(callback) { intersection = callback; }
      observe() {} disconnect() {}
    },
    sceneNodes: () => [], mountControlScene: () => ({ quality() {}, pause() {}, update() {}, destroy() {} }),
    fetch: async () => {
      reads++;
      return { ok: true, json: async () => ({ id: 'ai-cost-usage', settings: { period: 'today' },
        data: { period: 'today', totals: { cost: reads, tokens: reads },
          dataFreshness: { state: 'current', observedAt: new Clock(now).toISOString() } } }) };
    },
  });
  const { mountControlWidget } = dom.load('controlWidgets.js', ['mountControlWidget']);
  const host = dom.document.createElement('div');
  const widget = await mountControlWidget(host, null, 'ai-cost-usage');
  assert.equal(reads, 1);
  now += 30000;
  intersection([{ isIntersecting: true }]);
  assert.equal([...dom.timers.values()][0].delay, 30000, 'Reflow retains the original polling deadline');
  now += 20000;
  intersection([{ isIntersecting: true }]);
  assert.equal([...dom.timers.values()][0].delay, 10000);
  now += 10000;
  const timer = [...dom.timers.values()][0];
  timer.callback();
  await settle();
  assert.equal(reads, 2);
  assert.match(host.textContent, /\$2/);
  widget.destroy();
  assert.equal(dom.timers.size, 0);
});

test('theme icons follow site theme icons; gesture ticks respect mute and do not play on load or programmatic input', async () => {
    const dom = fixtureDom();
    let muted = false, created = 0, tones = 0, closed = 0;
    const parameter = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
    dom.globals.window.AudioContext = class {
      constructor() { created++; this.currentTime = 0; this.destination = {}; }
      async resume() {}
      async close() { closed++; }
      createGain() { return { gain: parameter, connect() {} }; }
      createOscillator() {
        return { frequency: parameter, connect() {}, start() { tones++; }, stop() { this.onended(); } };
      }
    };
    dom.globals.window.dispatchEvent = () => {};
    dom.globals.window.snfxCsrfToken = () => 'fixture';
    Object.assign(dom.globals, { localStorage: { getItem: key => key === 'frost:audio-muted' && muted ? 'true' : null },
      CustomEvent: class {}, Date: class extends Date { static now() { return 1000 + tones * 100; } } });
    const create = dom.document.createElement;
    dom.document.createElement = tag => { const element = create(tag); element.style = { setProperty() {} }; return element; };
    const themes = ['fox', 'star', 'leaf', 'cpu', 'monitor'].map(icon => ({ id: icon, name: icon, icons: { site: icon } }));
    let selected = 'fox';
    const { createThemeSelectorWidget } = dom.load('themeSelectorWidget.js', ['createThemeSelectorWidget']);
    const widget = createThemeSelectorWidget({ document: dom.document, fetch: async (url, options) => {
      if (options?.method === 'PUT') selected = JSON.parse(options.body).themeId;
      return { ok: true, json: async () => url.endsWith('/themes') ? themes : { design: { themeId: selected } } };
    } });
    await settle();
    assert.equal(created, 0);
    const paths = widget.element.querySelectorAll('.frost-theme-choice').map(choice => choice.querySelector('path').getAttribute('d'));
    assert.equal(new Set(paths).size, 5, 'Installed themes do not all get the same sparkle');
    const dial = widget.element.querySelector('.frost-theme-dial');
    dial.fire('keydown', { key: 'ArrowRight' });
    await settle();
    assert.equal(created, 0, 'Programmatic events cannot start sound');
    muted = true;
    dial.fire('keydown', { key: 'ArrowRight', isTrusted: true });
    await settle();
    assert.equal(created, 0);
    muted = false;
    dial.fire('keydown', { key: 'ArrowRight', isTrusted: true });
    await settle();
    assert.equal(tones, 1);
    assert.equal(closed, 1, 'Tick audio releases its context');
  });
