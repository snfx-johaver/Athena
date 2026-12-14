'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fixtures = require('./fixtures/frost-route-records.json');

class Element {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.events = {};
    this.style = { setProperty() {} };
  }
  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, handler) { this.events[name] = handler; }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
  }
  get childElementCount() { return this.children.length; }
  get text() { return [this.textContent || '', ...this.children.map(child => child.text)].join(' '); }
}
const all = (node, predicate) => [
  ...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate)),
];
const byClass = (node, name) => all(node, item => (item.className || '').split(' ').includes(name));
const body = new Element('body');
const handlers = new Map(), intervals = new Map();
const copies = [], requests = [], warnings = [];
let response = { source: 'telemetry', records: fixtures }, httpOk = true;
let goldenResponse = { source: 'telemetry', summary: null }, goldenHttpOk = true, goldenDeferred = null;
const context = vm.createContext({
  document: {
    body, createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
    createTextNode: text => Object.assign(new Element('#text'), { textContent: text }),
  },
  window: {
    addEventListener: (name, handler) => handlers.set(name, handler),
    removeEventListener: name => handlers.delete(name),
  },
  navigator: { clipboard: { writeText: async text => { copies.push(text); } } },
  fetch: async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/golden')) {
      return { ok: goldenHttpOk, status: goldenHttpOk ? 200 : 503,
        json: async () => goldenDeferred ? goldenDeferred : goldenResponse };
    }
    return { ok: httpOk, status: httpOk ? 200 : 503, json: async () => response };
  },
  console: { warn: (...args) => warnings.push(args) },
  URLSearchParams, AbortController, setTimeout, clearTimeout,
  setInterval: handler => { const id = intervals.size + 1; intervals.set(id, handler); return id; },
  clearInterval: id => intervals.delete(id),
});
const source = name => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', name), 'utf8')
  .replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
vm.runInContext(source('widgetIcons.js'), context);
vm.runInContext(source('routeActivityWidget.js'), context);
const { routePresentation, mountRouteActivityWidget } = context;
const sample = id => fixtures.find(record => record.turnId === 'sample-' + id);
let checks = 0;
async function check(name, run) {
  await run();
  checks++;
  console.log('  ok ' + name);
}

(async () => {
  console.log('\nfrost-route-widget');
  await check('a delivered wrong route remains amber and names its wrong steps', () => {
    const view = routePresentation(sample('mismatch'));
    assert.equal(view.tone, 'mismatch');
    assert.ok(view.wrongSteps.has('main'));
    assert.ok(view.wrongSteps.has('weather'));
    assert.ok(view.missingSearch);
  });
  await check('unexpected background is detected even if the producer reports ok', () => {
    const view = routePresentation({ ...sample('background'), status: 'ok', reason: '' });
    assert.equal(view.tone, 'mismatch');
    assert.equal(view.reason, 'Unexpected background routing');
    assert.equal(routePresentation(sample('explicit-background')).tone, 'ok');
  });
  await check('unfinished output is live, not a delivered success', () => {
    assert.equal(routePresentation(sample('live')).tone, 'live');
    assert.equal(routePresentation(sample('failed')).tone, 'failed');
    assert.equal(routePresentation(sample('device')).tone, 'ok');
    assert.equal(routePresentation({ ...sample('general'), deviceChanges: 1 }).tone, 'mismatch');
  });
  const host = new Element('div');
  const widget = mountRouteActivityWidget(host, undefined, { autoRefresh: false, sample: true });
  const root = widget.element;
  await check('all eight records render without manufacturing a golden result', () => {
    widget.setRecords(fixtures, 'sample');
    assert.equal(root.dataset.source, 'sample');
    assert.equal(byClass(root, 'frost-route-row').length, 10);
    assert.equal(byClass(root, 'frost-route-live-bar').length, 1);
    assert.equal(byClass(root, 'frost-route-gauge')[0].textContent, '\u2014');
  });
  await check('selecting a mismatch updates all six strip groups and highlights the wrong route', () => {
    byClass(root, 'frost-route-row').find(node => node.dataset.turnId === 'sample-mismatch').events.click();
    assert.equal(root.dataset.turnId, 'sample-mismatch');
    assert.equal(root.dataset.tone, 'mismatch');
    assert.equal(byClass(root, 'frost-route-step').length, 6);
    assert.ok(byClass(root, 'frost-route-tile').filter(tile => tile.dataset.wrong === 'true').length >= 3);
  });
  await check('copy trace copies the selected record, not another turn', async () => {
    const copy = byClass(root, 'frost-route-toolbar')[0].children[1];
    await copy.events.click();
    assert.deepEqual(JSON.parse(copies[0]), sample('mismatch'));
  });
  await check('category filters retain selection and include the short failure reason', () => {
    byClass(root, 'frost-route-filters')[0].children.find(node => node.dataset.category === 'energy').events.click();
    assert.equal(byClass(root, 'frost-route-row').length, 2);
    assert.equal(byClass(root, 'frost-route-reason')[0].textContent, 'Energy unavailable');
    assert.equal(root.dataset.turnId, 'sample-mismatch');
  });
  await check('device effects are shown only when observed and null timing stays unknown', () => {
    widget.setRecords([sample('device')], 'sample');
    assert.equal(byClass(root, 'frost-route-changes')[0].text.trim(), '1');
    widget.setRecords([sample('live')], 'sample');
    assert.equal(byClass(root, 'frost-route-changes').length, 0);
    assert.equal(byClass(root, 'frost-route-duration')[0].textContent, '\u2014');
    assert.equal(root.dataset.live, 'true');
  });
  await check('HTML in a transcript stays text, and sample mode rejects telemetry', () => {
    widget.setRecords([{ ...sample('general'), transcript: '<img src=x onerror=alert(1)>' }], 'sample');
    const question = byClass(root, 'frost-route-question')[0];
    assert.equal(question.textContent, '<img src=x onerror=alert(1)>');
    assert.equal(question.children.length, 0);
    assert.throws(() => widget.setRecords(fixtures, 'telemetry'), /source/);
    assert.throws(() => widget.setRecords([{}], 'sample'), /Invalid/);
  });
  const telemetryHost = new Element('div');
  const telemetry = mountRouteActivityWidget(telemetryHost, undefined, { autoRefresh: false, sessionId: 'session one' });
  await check('real API reads use no-store and never silently fall back to samples', async () => {
    await telemetry.refresh();
    assert.match(requests.find(request => !request.url.endsWith('/golden')).url, /sessionId=session\+one/);
    assert.ok(requests.every(request => request.options.cache === 'no-store'));
    response = { source: 'sample', records: fixtures };
    await telemetry.refresh();
    assert.equal(telemetry.element.dataset.stale, 'true');
    assert.equal(byClass(telemetry.element, 'frost-route-notice')[0].textContent, 'Route evidence unavailable');
    assert.ok(warnings.length > 0);
    response = { source: 'telemetry', records: [] };
    await telemetry.refresh();
    assert.equal(telemetry.element.dataset.stale, 'false');
    assert.equal(byClass(telemetry.element, 'frost-route-row').length, 0);
    assert.equal(telemetry.element.dataset.turnId, undefined);
  });
  await check('live route events update only the requested session and do not claim delivery', () => {
    handlers.get('frost:route-record')({ detail: sample('live') });
    assert.equal(byClass(telemetry.element, 'frost-route-live-bar').length, 0);
    handlers.get('frost:route-record')({ detail: { ...sample('live'), sessionId: 'session one' } });
    assert.equal(byClass(telemetry.element, 'frost-route-live-bar').length, 1);
    assert.equal(telemetry.element.dataset.tone, 'live');
    assert.match(byClass(telemetry.element, 'frost-route-glyphs')[0].children[0].dataset.routeTip, /not confirmed/);
  });
  await check('no-speech repeats collapse into one muted counter without adding turns', () => {
    for (let i = 0; i < 3; i++) handlers.get('frost:activity')({ detail: { detail: 'no speech detected' } });
    assert.equal(byClass(telemetry.element, 'frost-route-quiet')[0].text.trim(), '3');
    assert.equal(byClass(telemetry.element, 'frost-route-live-bar').length, 1);
  });
  await check('only a measured complete golden run can populate the ring', () => {
    const golden = { source: 'golden-runner', runId: 'real-run', sessionId: 'session one',
      passed: 19, total: 20, recordCount: 20, unintendedDeviceChanges: 0, checkedAt: '2026-12-14T10:00:00Z' };
    handlers.get('frost:golden-result')({ detail: golden });
    const gauge = byClass(telemetry.element, 'frost-route-gauge')[0];
    assert.equal(gauge.textContent, '19/20');
    handlers.get('frost:golden-result')({ detail: { ...golden, passed: 21 } });
    assert.equal(gauge.textContent, '\u2014');
    handlers.get('frost:golden-result')({ detail: { ...golden, recordCount: 19 } });
    assert.equal(gauge.textContent, '\u2014');
  });
  const golden = { source: 'golden-runner', runId: 'durable-run', sessionId: 'session one',
    passed: 18, total: 20, recordCount: 20, unintendedDeviceChanges: 0, checkedAt: '2026-12-14T10:00:00Z' };
  await check('a validated durable golden summary restores the ring after mounting', async () => {
    goldenResponse = { source: 'telemetry', summary: golden };
    await telemetry.refresh();
    assert.equal(byClass(telemetry.element, 'frost-route-gauge')[0].textContent, '18/20');
  });
  await check('failed or malformed golden refresh retains but marks the last real score stale', async () => {
    goldenHttpOk = false;
    await telemetry.refresh();
    const gauge = byClass(telemetry.element, 'frost-route-gauge')[0];
    assert.equal(gauge.textContent, '18/20');
    assert.equal(gauge.dataset.stale, 'true');
    goldenHttpOk = true;
    goldenResponse = { source: 'telemetry', summary: { ...golden, total: 21 } };
    await telemetry.refresh();
    assert.equal(gauge.textContent, '18/20');
    assert.equal(gauge.dataset.stale, 'true');
  });
  await check('an older durable score cannot replace a newer event, and explicit absence clears it', async () => {
    handlers.get('frost:golden-result')({ detail: { ...golden, passed: 20, checkedAt: '2026-12-14T10:10:00Z' } });
    goldenResponse = { source: 'telemetry', summary: golden };
    await telemetry.refresh();
    const gauge = byClass(telemetry.element, 'frost-route-gauge')[0];
    assert.equal(gauge.textContent, '20/20');
    goldenResponse = { source: 'telemetry', summary: null };
    await telemetry.refresh();
    assert.equal(gauge.textContent, '\u2014');
  });
  await check('a null response already in flight cannot erase a newly observed golden run', async () => {
    let resolve;
    goldenDeferred = new Promise(done => { resolve = done; });
    const refresh = telemetry.refresh();
    handlers.get('frost:golden-result')({ detail: golden });
    resolve({ source: 'telemetry', summary: null });
    await refresh;
    goldenDeferred = null;
    assert.equal(byClass(telemetry.element, 'frost-route-gauge')[0].textContent, '18/20');
  });
  await check('sign-out clears records, silence, score and ignores delayed events', () => {
    telemetry.reset();
    handlers.get('frost:route-record')({ detail: { ...sample('general'), sessionId: 'session one' } });
    assert.equal(byClass(telemetry.element, 'frost-route-row').length, 0);
    assert.equal(byClass(telemetry.element, 'frost-route-gauge')[0].textContent, '\u2014');
    assert.equal(byClass(telemetry.element, 'frost-route-quiet')[0].hidden, true);
  });
  widget.destroy();
  telemetry.destroy();
  assert.equal(handlers.size, 0);
  assert.equal(body.childElementCount, 0);
  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
