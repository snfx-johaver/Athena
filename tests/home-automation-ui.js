'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../public/js/frost/homeAutomationConfig');
const { securityModel } = require('../public/js/frost/homeSecurityModel');
const { validateWidgetLayout } = require('../lib/widgetLayout');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', name), 'utf8');
globalThis.FrostHomeAutomationConfig = config;
globalThis.FrostHomeSecurity = require('../public/js/frost/homeSecurityModel');

test('car map configuration requests no conversation or journey and surfaces prerequisites', async () => {
  const dom = fixtureDom();
  const requests = [];
  dom.globals.window._frostNavigatorConversation = () => { throw Error('conversation tripwire'); };
  dom.globals.window.snfxCsrfFetch = async (url, options) => {
    requests.push({ url, options });
    return Response.json({ provider: 'google', configured: true, browserKey: 'fixture' });
  };
  const { homeAutomationMapConfiguration } = dom.load('homeAutomationRuntime.js', ['homeAutomationMapConfiguration']);
  const result = await homeAutomationMapConfiguration();
  assert.equal(result.provider, 'google');
  assert.equal(requests[0].url, '/api/frost/navigator/map-configuration');
  assert.equal(requests[0].options.body, '{}');
  dom.globals.window.snfxCsrfFetch = async () => Response.json({ message: 'Update and activate the plugin.' }, { status: 503 });
  await assert.rejects(homeAutomationMapConfiguration(), /Update and activate/);
});

test('Home lifecycle registers one presentation listener before opening a domain and removes it on stop', async () => {
  const { document } = fixtureDom();
  const listeners = new Set();
  let requests = 0, resets = 0;
  const widget = () => ({ element: document.createElement('section'), sections: () => [], fields: () => [],
    cameraChoices: () => [], config: () => ({}), configure() {}, start() {}, stop() {}, clear() {} });
  const store = { dirty: false, load: async () => ({ layout: { widgets: {} } }), reset() { resets++; } };
  const dependencies = {
    document, localStorage: {}, window: {
      addEventListener(name, listener) { assert.equal(name, 'snfx:home-automation-config'); listeners.add(listener); },
      removeEventListener(name, listener) { assert.equal(name, 'snfx:home-automation-config'); listeners.delete(listener); },
    },
    fetch: async () => { requests++; return Response.json({ catalog: [], enabled: ['home-assistant'] }); },
    createHomeAutomationSource: () => ({}),
    createHomeAutomationDomainWidget: widget, createHomeSecurityWidget: widget, createUnifiCameraWidget: widget,
    createWidgetLayoutStore: () => store, attachHomeAutomationEditor: () => ({ close() {} }),
  };
  const create = new Function(...Object.keys(dependencies),
    read('homeAutomationHeart.js').replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '')
      + '\nreturn createHomeAutomationHeart;')(...Object.values(dependencies));
  const heart = create({ homeWidget: widget() });
  assert.doesNotThrow(() => heart.start(), 'A successful login must not fail in the Home initializer');
  await settle();
  heart.start();
  assert.equal(listeners.size, 1);
  assert.equal(requests, 1);
  const listener = [...listeners][0];
  listener({ detail: { source: 'widget' } });
  await settle();
  assert.equal(requests, 2, 'External presentation changes refresh the current Home layout');
  listener({ detail: { source: 'home' } });
  store.dirty = true;
  listener({ detail: { source: 'widget' } });
  await settle();
  assert.equal(requests, 2, 'Own events and unsaved edits must not be overwritten');
  assert.match(heart.element.textContent, /Finish saving/);
  heart.stop();
  assert.equal(listeners.size, 0);
  assert.equal(resets, 1);
  listener({ detail: { source: 'widget' } });
  await settle();
  assert.equal(requests, 2, 'A retired Home view cannot start another load');
});

test('presentation round-trips with legacy placement, labels, hidden items and extra domain options', () => {
  const homeAutomation = config.normalizePresentation('cameras', {
    density: 'compact', layout: 'grid', cameraItems: [{ id: 'opaque-camera', label: 'Garden', visible: false }],
    sections: [{ id: 'privacy', label: 'Viewing privacy', visible: true }, { id: 'viewer', label: 'Live', visible: false }],
  });
  const input = { columns: { left: 3, right: 2 }, widgets: {
    'unifi-cameras': { rail: 'right', column: 1, order: 4, minimized: true, removed: false, homeAutomation },
  } };
  assert.deepEqual(validateWidgetLayout(input), input);
  for (const id of ['home-assistant', 'lights', 'energy', 'audi', 'system-security', 'unifi-cameras']) {
    const layout = validateWidgetLayout({ columns: input.columns, widgets: {
      [id]: { ...input.widgets['unifi-cameras'], homeAutomation: { density: 'compact', sections: [] } },
    } });
    assert.equal(layout.widgets[id].homeAutomation.density, 'compact', id);
    assert.deepEqual(layout.widgets[id].homeAutomation.sections, [], id);
  }
  assert.throws(() => config.validatePresentation({ density: 'tiny' }), /density/);
  assert.throws(() => config.validatePresentation(JSON.parse('{"__proto__":{"bad":true}}')), /field/);
  assert.throws(() => config.validatePresentation({ sections: [
    { id: 'same', visible: true, label: '' }, { id: 'same', visible: true, label: '' },
  ] }), /section/);
  const missing = config.normalizePresentation('home', { sections: [{ id: 'temporarily-missing', label: 'Retained badge', visible: false }] }, []);
  assert.deepEqual(missing.sections, [{ id: 'temporarily-missing', label: 'Retained badge', visible: false }]);
  assert(config.normalizePresentation('security', { sections: [] }).sections.every(item => !item.visible));
  assert.throws(() => validateWidgetLayout({ columns: input.columns, widgets: {
    audi: { ...input.widgets['unifi-cameras'], homeAutomation: { mapZoom: 100 } },
  } }), /zoom/i);
});

test('security never equates disarmed with secure or missing coverage with zero openings', () => {
  const snapshot = { groups: { security: ['alarm', 'door', 'motion'] }, capabilities: [
    { id: 'alarm', kind: 'security.alarm', state: 'disarmed', available: true },
    { id: 'door', kind: 'security.opening', state: 'off', available: true, attributes: {
      coverage: { configured: 3, available: 2, total: 3 },
    } },
    { id: 'motion', kind: 'security.motion', state: 'unavailable', available: false },
  ] };
  const model = securityModel(snapshot);
  assert.equal(model.headline, 'Partial security coverage');
  assert.match(model.alarmText, /disarmed/);
  assert.match(model.openingsText, /coverage incomplete/);
  assert.doesNotMatch(model.headline, /\bsecure\b/);
  assert.equal(securityModel().openingsText, 'Openings not mapped');
  const stale = securityModel({ ...snapshot, stale: true });
  assert.equal(stale.sections.alarm.available.length, 0);
});

test('shared editor previews without saving; applies section order, labels and item visibility', async () => {
  const dom = fixtureDom();
  const { attachHomeAutomationEditor } = dom.load('homeAutomationEditor.js', ['attachHomeAutomationEditor']);
  const panel = dom.document.createElement('section');
  const heading = dom.document.createElement('h2');
  heading.textContent = 'Cameras';
  panel.append(heading);
  dom.document.body.append(panel);
  let saved;
  let previews = 0;
  attachHomeAutomationEditor({ element: panel, kind: 'cameras', getConfig: () => ({}),
    fields: [{ key: 'cameraItems', label: 'Cameras', type: 'items', options: [{ value: 'one', label: 'Entry' }] }],
    onPreview: (target, value) => { previews++; target.textContent = value.sections[0].label; },
    onSave: value => { saved = value; } });
  panel.querySelector('button').fire('click');
  const dialog = dom.document.body.querySelector('dialog');
  assert(dialog.open);
  assert(dialog.classList.contains('frost-dialog'));
  const body = dialog.querySelector('.frost-dialog-body');
  const footer = dialog.querySelector('.frost-dialog-footer');
  assert(body.contains(dialog.querySelector('form')));
  assert(!body.contains(footer), 'Apply and Cancel must remain outside scrolling content');
  assert.equal(footer.querySelectorAll('button').find(button => button.textContent === 'Apply').getAttribute('form'),
    dialog.querySelector('form').id, 'The fixed Apply action still submits the editor form');
  dialog.querySelector('[aria-label="Minimize window"]').fire('click');
  assert(body.hidden && footer.hidden);
  dialog.querySelector('[aria-label="Restore window"]').fire('click');
  assert(!body.hidden && !footer.hidden);
  const sectionRows = dialog.querySelectorAll('.frost-ha-section-editor');
  sectionRows[0].querySelector('input').checked = false;
  sectionRows[0].querySelector('input').fire('change');
  const moveDown = sectionRows[0].querySelectorAll('button')[1];
  moveDown.fire('click');
  const previewButton = dialog.querySelectorAll('button').find(button => button.textContent === 'Preview');
  previewButton.fire('click');
  assert.equal(previews, 1);
  assert.equal(saved, undefined);
  dialog.querySelector('form').fire('submit');
  await settle();
  assert.equal(saved.sections[0].id, 'privacy');
  assert.equal(saved.sections[1].visible, false);
  assert.equal(dialog.open, false);
});

test('native security DOM scopes coverage to mapped readings and never invents controls', () => {
  const dom = fixtureDom();
  let listener;
  const { createHomeSecurityWidget } = dom.load('homeAutomationRuntime.js', ['createHomeSecurityWidget']);
  const widget = createHomeSecurityWidget({ document: dom.document, source: {
    subscribe(callback) { listener = callback; return () => {}; },
  } });
  widget.start();
  listener({ groups: { security: ['a'] }, capabilities: [{ id: 'a', label: 'Alarm', kind: 'security.alarm',
    available: true, state: 'disarmed' }] }, '');
  assert.doesNotMatch(widget.element.textContent, /Partial security coverage/);
  assert.match(widget.element.textContent, /Disarmed does not mean/);
  assert.equal(widget.element.querySelectorAll('button').length, 0,
    'No placeholder alarm buttons masquerading as exposed controls');
  assert(widget.element.querySelectorAll('.frost-ha-opening-chip').every(chip => chip.textContent.endsWith(': Unknown')),
    'Unknown door/window coverage is never shown as zero');
  widget.clear();
  assert.doesNotMatch(widget.element.textContent, /Alarmdisarmed/);
});
test('mapped smoke and water readings are recognized without requiring every optional security category', () => {
  const snapshot = { groups: { security: ['smoke', 'water'] }, capabilities: [
    { id: 'smoke', kind: 'security.smoke', state: 'off', available: true },
    { id: 'water', kind: 'security.water', state: 'off', available: true },
  ] };
  assert.equal(securityModel(snapshot).partial, false);
  assert.equal(securityModel(snapshot).headline, 'No alerts in mapped readings');
  assert.equal(securityModel(snapshot).openingsText, 'Openings not mapped');
  snapshot.capabilities[0].state = 'on';
  assert.equal(securityModel(snapshot).headline, 'Mapped devices need attention');
  snapshot.capabilities[0].available = false;
  assert.equal(securityModel(snapshot).partial, true);
  snapshot.capabilities[0].available = true;
  snapshot.capabilities[0].state = 'off';
  snapshot.capabilities[0].attributes = { coverage: { configured: true, total: 1, available: 1, complete: false } };
  assert.equal(securityModel(snapshot).partial, true, 'Explicit recursive coverage failures cannot be overridden by matching counts');
});
test('security controls send only exposed revision-bound plugin actions and show rejection', async () => {
  const dom = fixtureDom();
  let listener, finish;
  const calls = [];
  const { createHomeSecurityWidget } = dom.load('homeAutomationRuntime.js', ['createHomeSecurityWidget']);
  const widget = createHomeSecurityWidget({ document: dom.document, source: {
    subscribe(callback) { listener = callback; return () => {}; },
    action(input) { calls.push(input); return new Promise(resolve => { finish = resolve; }); },
  } });
  dom.document.body.append(widget.element);
  widget.start();
  const snapshot = { revision: 'current', groups: { security: ['lock', 'privacy'] }, capabilities: [
    { id: 'lock', kind: 'security.lock', label: 'Front door', state: 'locked', available: true,
      controls: [{ action: 'unlock', parameters: {} }] },
    { id: 'privacy', kind: 'security.camera_privacy', label: 'Camera privacy', state: 'off', available: false,
      controls: [{ action: 'turn_on', parameters: {} }] },
  ] };
  listener(snapshot, '');
  const buttons = widget.element.querySelectorAll('button');
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].disabled, false);
  assert.equal(buttons[1].disabled, true);
  buttons[0].fire('click');
  buttons[0].fire('click');
  assert.deepEqual(calls, [{ capabilityId: 'lock', action: 'unlock', parameters: {}, expectedRevision: 'current' }]);
  assert(widget.element.querySelectorAll('button').every(button => button.disabled));
  finish({ success: false });
  await settle();
  assert.match(widget.element.textContent, /Device action was not accepted/);
  assert.equal(widget.element.querySelectorAll('button')[0].disabled, false);
  widget.element.querySelectorAll('button')[0].fire('click');
  widget.stop();
  finish({ success: true });
  await settle();
  assert.match(widget.element.textContent, /Security updates are paused/);
  assert.doesNotMatch(widget.element.textContent, /Device action accepted/);
});

test('security preserves the HA entity icon and labels source state-change time rather than poll time', () => {
  const { projectSnapshot } = require('../lib/homeAutomationCompanion');
  const dom = fixtureDom();
  let listener;
  const { createHomeSecurityWidget } = dom.load('homeAutomationRuntime.js', ['createHomeSecurityWidget']);
  const widget = createHomeSecurityWidget({ document: dom.document, source: {
    subscribe(callback) { listener = callback; return () => {}; },
  } });
  const now = Date.now();
  const snapshot = projectSnapshot({
    version: 1, companionVersion: 'fixture', generatedAt: new Date(now).toISOString(), revision: 'icons',
    groups: { home: [], lights: [], energy: [], vehicles: [], security: ['alarm', 'lock'], environment: [] },
    capabilities: [{ id: 'alarm', kind: 'security.alarm', label: 'Alarm', available: true, state: 'disarmed',
      observedAt: new Date(now - 28 * 3600000).toISOString(), unit: null,
      controls: ['arm_home', 'arm_away', 'arm_night', 'arm_vacation', 'disarm']
        .map(action => ({ action, parameters: {}, iconPath: 'untrusted-input' })),
      attributes: { icon: 'mdi:shield-home', iconPath: 'untrusted-input' } },
    { id: 'lock', kind: 'security.lock', label: 'Door', available: true, state: 'locked', unit: null,
      observedAt: new Date(now).toISOString(), attributes: {},
      controls: ['lock', 'unlock'].map(action => ({ action, parameters: {} })) }],
  }, now);
  assert.equal(snapshot.capabilities[0].attributes.iconPath, require('@mdi/js').mdiShieldHome);
  widget.start();
  listener(snapshot, '');
  const icon = widget.element.querySelector('.frost-ha-security-icon').querySelector('path');
  assert.equal(icon.getAttribute('d'), require('@mdi/js').mdiShieldHome);
  assert.deepEqual(widget.element.querySelectorAll('button').map(button => button.querySelector('path').getAttribute('d')),
    ['mdiShieldHome', 'mdiShieldLock', 'mdiShieldMoon', 'mdiShieldAirplane', 'mdiShieldOff', 'mdiLock', 'mdiLockOpenVariant']
      .map(key => require('@mdi/js')[key]));
  assert.match(widget.element.textContent, /Changed 28h ago/);
  assert.doesNotMatch(widget.element.textContent, /Updated/);
});

test('security counters map Companion door/window classes and accept boolean coverage without hiding missing sources', () => {
  const { projectSnapshot } = require('../lib/homeAutomationCompanion');
  const dom = fixtureDom();
  let listener;
  const { createHomeSecurityWidget } = dom.load('homeAutomationRuntime.js', ['createHomeSecurityWidget']);
  const widget = createHomeSecurityWidget({ document: dom.document, source: {
    subscribe(callback) { listener = callback; return () => {}; },
  } });
  const now = Date.now();
  const capability = (id, kind, state, deviceClass) => ({
    id, kind, state, label: id, available: true, observedAt: new Date(now).toISOString(),
    unit: null, controls: [], attributes: { deviceClass, coverage: { configured: true, total: 1, available: 1 } },
  });
  const data = {
    version: 1, companionVersion: '0.0.2', generatedAt: new Date(now).toISOString(), revision: 'security1',
    capabilities: [
      capability('door', 'security.opening', 'on', 'door'),
      capability('gate', 'security.opening', 'off', 'gate'),
      capability('garage', 'security.opening', 'on', 'garage_door'),
      capability('window', 'security.opening', 'off', 'window'),
      capability('motion', 'security.motion', 'on', 'motion'),
      capability('vehicle-door', 'vehicle.opening', 'on', 'door'),
    ],
    groups: { home: [], lights: [], energy: [], vehicles: ['vehicle-door'],
      security: ['door', 'gate', 'garage', 'window', 'motion'], environment: [] },
  };
  widget.start();
  const update = () => listener(projectSnapshot(data, now), '');
  const counts = () => widget.element.querySelectorAll('.frost-ha-opening-chip').map(chip => chip.textContent);
  update();
  assert.deepEqual(counts(), ['Doors: 2', 'Windows: 0'], 'Only exposed security openings count, separated by device class');
  assert.equal(securityModel(projectSnapshot(data, now)).openingsText, '2 open among 4 mapped readings');
  const aggregate = capability('door-group', 'security.opening', 'on', 'door');
  aggregate.attributes.memberIds = ['door', 'gate', 'garage'];
  aggregate.attributes.coverage = { configured: true, total: 3, available: 3 };
  data.capabilities.push(aggregate);
  data.groups.security.push(aggregate.id);
  update();
  assert.deepEqual(counts(), ['Doors: 2', 'Windows: 0'], 'Groups must not double-count their exposed physical openings');
  assert.equal(securityModel(projectSnapshot(data, now)).openingsText, '2 open among 4 mapped readings');
  data.capabilities[3].available = false;
  data.capabilities[3].attributes.coverage.available = 0;
  update();
  assert.deepEqual(counts(), ['Doors: 2', 'Windows: Unknown']);
  data.capabilities[0].attributes.coverage = { configured: true, total: 2, available: 1 };
  update();
  assert.deepEqual(counts(), ['Doors: 2+', 'Windows: Unknown'], 'Boolean configured does not imply complete member availability');
  listener({ ...projectSnapshot(data, now), stale: true }, '');
  assert.deepEqual(counts(), ['Doors: Unknown', 'Windows: Unknown']);
});

test('security motion and camera privacy start collapsed and retain independent disclosure state on refresh', () => {
  const dom = fixtureDom();
  let listener;
  const { createHomeSecurityWidget } = dom.load('homeAutomationRuntime.js', ['createHomeSecurityWidget']);
  const widget = createHomeSecurityWidget({ document: dom.document, source: {
    subscribe(callback) { listener = callback; return () => {}; },
  } });
  const data = { groups: { security: ['motion', 'privacy'] }, capabilities: [
    { id: 'motion', label: 'Indoor motion', kind: 'security.motion', available: true, state: 'off' },
    { id: 'privacy', label: 'Camera privacy', kind: 'security.camera_privacy', available: true, state: 'on' },
  ] };
  widget.start();
  listener(data, '');
  const disclosure = id => widget.element.querySelector(`[data-section="${id}"]`).querySelector('details');
  assert.equal(disclosure('motion').open, false);
  assert.equal(disclosure('camera-privacy').open, false);
  assert.equal(disclosure('motion').querySelector('summary').textContent, 'Motion');
  assert.match(disclosure('motion').textContent, /Indoor motionClear/);
  assert.match(disclosure('camera-privacy').textContent, /Privacy enabled/);
  disclosure('motion').open = true;
  data.capabilities[0].state = 'on';
  listener(data, '');
  assert.equal(disclosure('motion').open, true);
  assert.match(disclosure('motion').textContent, /Motion detected/);
  assert.equal(disclosure('camera-privacy').open, false);
  disclosure('motion').open = false;
  disclosure('camera-privacy').open = true;
  listener(data, '');
  assert.equal(disclosure('motion').open, false);
  assert.equal(disclosure('camera-privacy').open, true);
});

test('camera presentation filters and orders inventory without changing direct viewer transport', async () => {
  const dom = fixtureDom();
  const { createUnifiCameraWidget } = dom.load('unifiCameraWidget.js', ['createUnifiCameraWidget']);
  const requests = [];
  const started = [];
  const widget = createUnifiCameraWidget({ document: dom.document,
    createPlayer: () => ({ async start(id) { started.push(id); }, stop() {} }),
    fetch: async (url, init) => {
      requests.push(url);
      return new Response(JSON.stringify({ source: 'unifi-protect-widget', operation: JSON.parse(init.body).operation,
        state: { mode: 'grid', revision: 'one', privacy: false, expiresAt: Date.now() + 60000 },
        cameras: [{ id: 'one', name: 'Entry', connected: true, adopted: true },
          { id: 'two', name: 'Garden', connected: true, adopted: true }] }));
    },
  });
  widget.configure({ layout: 'grid', density: 'compact', cameraItems: [
    { id: 'two', label: 'Back garden', visible: true }, { id: 'one', label: 'Entry', visible: false },
  ] });
  widget.start();
  await settle();
  assert.equal(widget.element.querySelectorAll('option').length, 1);
  assert.equal(widget.element.querySelector('option').value, 'two');
  assert.deepEqual(started, ['two']);
  assert(requests.every(url => url === '/api/frost/cameras'));
  assert.match(widget.element.textContent, /does not necessarily stop recording/);
  widget.configure({ sections: [{ id: 'viewer', visible: false }] });
  assert.equal(widget.element.dataset.privacy, 'true');
  widget.stop();
});

test('Home badge visibility, order, labels and native detail navigation preserve the HA launch', () => {
  const dom = fixtureDom();
  const create = dom.document.createElement;
  dom.document.createElement = tag => {
    const node = create(tag);
    node.insertBefore = (child, reference) => {
      child.remove();
      const index = reference ? node.children.indexOf(reference) : -1;
      if (index < 0) node.append(child);
      else { node.children.splice(index, 0, child); child.parent = node; }
    };
    return node;
  };
  const { createHomeAssistantWidget } = dom.load('homeAssistantWidget.js', ['createHomeAssistantWidget']);
  const opened = [];
  const widget = createHomeAssistantWidget({ onNavigate: id => opened.push(id) });
  widget.configure({ sections: [{ id: 'energy', visible: true, label: 'House power' },
    { id: 'hidden', visible: false, label: 'Hidden' }, { id: 'lights', visible: true, label: 'Lighting' }] });
  widget.render({ connected: true, checkedAt: new Date().toISOString(), url: 'https://home.example.test/',
    badges: [{ id: 'lights', kind: 'light.area', name: 'Lights', values: [{ text: 'On' }] },
      { id: 'energy', kind: 'energy.home', name: 'Energy', values: [{ text: '100 W' }] },
      { id: 'hidden', name: 'Missing optional', unavailable: true }] });
  const badges = widget.element.querySelectorAll('.frost-cc-ha-badge');
  assert.equal(badges.length, 2);
  assert.equal(badges[0].querySelector('.frost-cc-ha-badge-name').textContent, 'House power');
  badges[0].fire('click');
  assert.deepEqual(opened, ['energy']);
  assert.equal(widget.element.querySelector('.frost-cc-widget-link').href, 'https://home.example.test/');
  const preview = dom.document.createElement('div');
  widget.preview(preview, { sections: [{ id: 'energy', visible: false, label: 'Energy' }] });
  assert.equal(preview.querySelectorAll('.frost-cc-ha-badge').length, 2);
  assert(!preview.querySelectorAll('.frost-cc-ha-badge').some(node => node.dataset.entity === 'energy'));
});

test('shared Companion source aborts hidden views and fences a late response from the previous lifecycle', async () => {
  const dom = fixtureDom();
  let resolveRead;
  let aborted = false;
  dom.globals.fetch = (_url, input) => {
    input.signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(resolve => { resolveRead = resolve; });
  };
  const { createHomeAutomationSource } = dom.load('homeAutomationRuntime.js', ['createHomeAutomationSource']);
  const source = createHomeAutomationSource();
  const seen = [];
  const stop = source.subscribe(snapshot => seen.push(snapshot));
  stop();
  assert(aborted);
  resolveRead(new Response(JSON.stringify({ version: 1, capabilities: [], groups: {} })));
  await settle();
  assert.deepEqual(seen, [null]);
  assert.equal(source.snapshot(), null);
});

test('accepted action queues one post-action read behind an in-flight poll without retrying the action', async () => {
  const dom = fixtureDom();
  const reads = [];
  let posts = 0;
  dom.globals.fetch = () => new Promise(resolve => reads.push(resolve));
  dom.globals.window.snfxCsrfFetch = async () => {
    posts++;
    return new Response(JSON.stringify({ version: 1, success: true }));
  };
  const { createHomeAutomationSource } = dom.load('homeAutomationRuntime.js', ['createHomeAutomationSource']);
  const source = createHomeAutomationSource();
  const stop = source.subscribe(() => {});
  let accepted = false;
  const action = source.action({ capabilityId: 'lamp', action: 'turn_on', parameters: {} })
    .then(result => { accepted = true; return result; });
  await settle();
  const queued = source.refresh({ afterCurrent: true });
  assert.equal(reads.length, 1);
  assert.equal(accepted, false);
  reads[0](new Response(JSON.stringify({ version: 1, revision: 'before', capabilities: [], groups: {} })));
  await settle();
  assert.equal(reads.length, 2);
  assert.equal(accepted, false);
  reads[1](new Response(JSON.stringify({ version: 1, revision: 'after', capabilities: [], groups: {} })));
  await queued;
  assert.equal((await action).success, true);
  assert.equal(source.snapshot().revision, 'after');
  assert.equal(posts, 1);
  stop();
});

test('live Car polls reuse the map binding, while configuration and stop fully clean up', async t => {
  const dom = fixtureDom();
  const previous = globalThis.FrostHomeAutomationWidgets;
  t.after(() => { globalThis.FrostHomeAutomationWidgets = previous; });
  let listener;
  let binds = 0;
  let cleanups = 0;
  let updates = 0;
  let controls;
  globalThis.FrostHomeAutomationWidgets = {
    renderCar: () => '<p>Vehicle reading</p>',
    sectionsFor: () => [],
    normalizeConfig: (_kind, value) => value,
    bind(_root, callbacks) {
      binds++;
      controls = callbacks;
      const cleanup = () => { cleanups++; };
      cleanup.render = () => { updates++; };
      return cleanup;
    },
  };
  const { createHomeAutomationDomainWidget } = dom.load('homeAutomationRuntime.js', ['createHomeAutomationDomainWidget']);
  const widget = createHomeAutomationDomainWidget('car', { source: {
    subscribe(callback) { listener = callback; return () => {}; },
    action: async () => ({ success: true }),
  } });
  widget.start();
  const snapshot = { capabilities: [], groups: { vehicles: ['vehicle'] } };
  listener(snapshot);
  listener(snapshot);
  assert.equal(binds, 1);
  assert.equal(updates, 1);
  assert.equal(cleanups, 0);
  await controls.onAction({});
  assert.match(widget.element.textContent, /accepted.*Waiting for confirmed device state/);
  assert.doesNotMatch(widget.element.textContent, /Device action confirmed/);
  widget.configure({});
  assert.equal(cleanups, 1);
  assert.equal(binds, 2);
  widget.stop();
  assert.equal(cleanups, 2);
});

test('live Lights polls retain the disclosure binding until the widget stops', t => {
  const dom = fixtureDom();
  const previous = globalThis.FrostHomeAutomationWidgets;
  t.after(() => { globalThis.FrostHomeAutomationWidgets = previous; });
  let listener, binds = 0, updates = 0, cleanups = 0;
  globalThis.FrostHomeAutomationWidgets = {
    renderLights: () => '<p>Light reading</p>',
    sectionsFor: () => [],
    normalizeConfig: (_kind, value) => value,
    bind() {
      binds++;
      const cleanup = () => { cleanups++; };
      cleanup.render = () => { updates++; };
      return cleanup;
    },
  };
  const { createHomeAutomationDomainWidget } = dom.load('homeAutomationRuntime.js', ['createHomeAutomationDomainWidget']);
  const widget = createHomeAutomationDomainWidget('lights', { source: {
    subscribe(callback) { listener = callback; return () => {}; },
  } });
  widget.start();
  const snapshot = { capabilities: [], groups: { lights: ['light'] } };
  listener(snapshot);
  listener(snapshot);
  assert.equal(binds, 1);
  assert.equal(updates, 1);
  assert.equal(cleanups, 0);
  widget.stop();
  assert.equal(cleanups, 1);
});
