'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
let checks = 0;
function check(label, fn) { fn(); console.log('  ok  ' + label); checks++; }

class Element extends EventTarget {
  constructor(tag, doc) {
    super();
    Object.assign(this, { tag, ownerDocument: doc, children: [], dataset: {}, attributes: {},
      className: '', hidden: false, disabled: false, style: { setProperty() {} }, bursts: [] });
    const classes = new Set();
    this.classList = { add: value => classes.add(value), remove: value => classes.delete(value),
      contains: value => classes.has(value) };
  }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name]; }
  appendChild(child) {
    if (child.parentNode) child.parentNode.children = child.parentNode.children.filter(item => item !== child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  get firstChild() { return this.children[0] || null; }
  insertBefore(child, before) {
    if (child.parentNode) child.parentNode.children = child.parentNode.children.filter(item => item !== child);
    child.parentNode = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
  }
  remove() { this.parentNode.children = this.parentNode.children.filter(child => child !== this); }
  querySelector(selector) {
    return this.children.find(child => child.className.split(' ').includes(selector.slice(1)))
      || this.children.map(child => child.querySelector(selector)).find(Boolean) || null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  animate() {
    const animation = { cancelled: false, cancel() { this.cancelled = true; } };
    this.bursts.push(animation);
    return animation;
  }
}

async function main() {
  const source = read('public/js/frost/chatModeBar.js');
  const identityUrl = 'data:text/javascript;base64,' + Buffer.from(read('public/js/frost/identity.js')).toString('base64');
  const executable = source.replace(/from '\.\/identity\.js\?v=\d+'/g, `from '${identityUrl}'`);
  const { mountChatModeBar } = await import('data:text/javascript;base64,' + Buffer.from(executable).toString('base64'));
  const media = Object.assign(new EventTarget(), { matches: false });
  const win = Object.assign(new EventTarget(), { Event, matchMedia: () => media,
    SNFXNativeAgentModeEnabled: false });
  let observed;
  win.MutationObserver = class {
    constructor(callback) { observed = callback; }
    observe() {}
    disconnect() {}
  };
  const doc = { defaultView: win, createElement: tag => new Element(tag, doc) };
  const panel = new Element('section', doc);
  const close = new Element('button', doc);
  close.className = 'frost-close-btn';
  const history = new Element('button', doc);
  history.className = 'frost-history-toggle';
  const historyBackdrop = new Element('div', doc);
  historyBackdrop.className = 'frost-history-backdrop';
  const select = new Element('select', doc);
  select.className = 'frost-mode-select';
  select.options = [{ value: 'direct' }, { value: 'agent' }];
  select.value = 'direct';
  panel.append(close, history, historyBackdrop, select);
  let changes = 0;
  select.addEventListener('change', () => { changes++; win.dispatchEvent(new Event('snfx-frost-route')); });
  const control = mountChatModeBar(panel);
  const toolbar = panel.firstChild;
  const toolbarStart = toolbar.querySelector('.frost-chat-toolbar-start');
  const bar = toolbar.querySelector('.frost-chat-modes');
  const buttons = bar.children.filter(child => child.tag === 'button');
  const particles = bar.children.find(child => child.className === 'frost-chat-mode-particles').children;
  const key = (button, value) => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperty(event, 'key', { value });
    button.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  };

  check('one top control replaces the visible native selector without deleting it', () => {
    assert.equal(toolbar.className, 'frost-chat-toolbar');
    assert.equal(toolbar.getAttribute('role'), 'toolbar');
    assert.equal(bar.className, 'frost-chat-modes');
    assert.equal(toolbarStart.children[0], history);
    assert.equal(toolbar.children[2], close);
    assert.equal(select.hidden, true);
    assert.equal(panel.children.includes(select), true);
    assert.equal(mountChatModeBar(panel), control);
    assert.equal(bar.getAttribute('role'), 'radiogroup');
    assert.deepEqual(buttons.map(button => button.children[1].textContent), ['Chat', 'Agent']);
    assert.deepEqual(buttons.map(button => button.tabIndex), [0, -1]);
  });
  check('click delegates exactly once to the existing routing change handler', () => {
    buttons[1].dispatchEvent(new Event('click'));
    assert.equal(select.value, 'agent');
    assert.equal(changes, 1);
    assert.equal(buttons[1].getAttribute('aria-checked'), 'true');
    buttons[1].dispatchEvent(new Event('click'));
    assert.equal(changes, 1);
    assert.ok(particles.every(particle => particle.bursts.length === 1));
  });
  check('arrow navigation switches and focuses modes, cancelling old effects', () => {
    key(buttons[1], 'ArrowRight');
    assert.equal(select.value, 'direct');
    assert.equal(doc.activeElement, buttons[0]);
    assert.equal(changes, 2);
    assert.ok(particles.every(particle => particle.bursts[0].cancelled));
    key(buttons[0], 'End');
    assert.equal(select.value, 'agent');
    key(buttons[1], 'Home');
    assert.equal(select.value, 'direct');
  });
  check('conversation restore synchronizes the top control without writing another mode', () => {
    const before = changes;
    select.value = 'agent';
    win.dispatchEvent(new Event('snfx-frost-route'));
    assert.equal(bar.dataset.mode, 'agent');
    assert.equal(buttons[1].tabIndex, 0);
    assert.equal(changes, before);
  });
  check('disabled selectors and options cannot be bypassed by the new controls', () => {
    select.disabled = true;
    observed();
    const before = changes;
    buttons[0].dispatchEvent(new Event('click'));
    assert.equal(changes, before);
    select.disabled = false;
    select.options[0].disabled = true;
    observed();
    key(buttons[1], 'Home');
    assert.equal(select.value, 'agent');
    select.options[0].disabled = false;
    observed();
  });
  check('reduced motion cancels current particles and prevents new bursts', () => {
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    const count = particles[0].bursts.length;
    buttons[0].dispatchEvent(new Event('click'));
    assert.equal(particles[0].bursts.length, count);
    assert.ok(particles[0].bursts.every(animation => animation.cancelled));
    assert.equal(select.value, 'direct');
  });
  check('native mode hides and disables the obsolete route switch while keeping history and close', () => {
    win.SNFXNativeAgentModeEnabled = true;
    win.dispatchEvent(new Event('snfx-frost-route'));
    assert.equal(bar.hidden, true);
    assert.ok(buttons.every(button => button.disabled));
    const before = changes;
    buttons[1].dispatchEvent(new Event('click'));
    assert.equal(changes, before);
    assert.equal(toolbarStart.children[0], history);
    assert.equal(toolbar.children[2], close);
    win.SNFXNativeAgentModeEnabled = false;
    win.dispatchEvent(new Event('snfx-frost-route'));
    assert.equal(bar.hidden, false);
    assert.ok(buttons.every(button => !button.disabled));
  });
  check('unknown runtime mode does not briefly expose a legacy route switch', () => {
    delete win.SNFXNativeAgentModeEnabled;
    win.dispatchEvent(new Event('snfx-frost-route'));
    assert.equal(bar.hidden, true);
    assert.ok(buttons.every(button => button.disabled));
    win.SNFXNativeAgentModeEnabled = false;
    win.dispatchEvent(new Event('snfx-frost-route'));
  });
  check('destroy restores the existing selector and removes route listeners', () => {
    control.destroy();
    assert.equal(select.hidden, false);
    assert.equal(panel.children.includes(toolbar), false);
    assert.equal(panel.children.includes(close), true);
    assert.equal(panel.children.includes(history), true);
    assert.equal(panel.children.includes(select), true);
    assert.equal(panel.classList.contains('frost-has-mode-bar'), false);
    select.value = 'agent';
    win.dispatchEvent(new Event('snfx-frost-route'));
    assert.equal(bar.dataset.mode, 'direct');
  });
  check('styling supports 44px targets, focus, light theme and reduced motion', () => {
    const css = read('public/ui/styles/chat-mode-bar.css');
    assert.match(css, /--frost-toolbar-height: 39px/);
    assert.match(css, /@media \(max-width: 760px\)[\s\S]*--frost-toolbar-height: 52px/);
    assert.match(css, /@container \(min-width: 601px\) and \(max-width: 760px\)/);
    assert.match(css, /\.frost-chat-toolbar:has\(\.frost-talk-route:not\(\[hidden\]\)\)\s*\{[^}]*minmax\(150px, 0\.9fr\)[^}]*minmax\(180px, 1\.1fr\)/);
    assert.match(css, /@container \(max-width: 600px\)/);
    assert.match(css, /grid-template-columns: minmax\(0, 1fr\) minmax\(220px, 264px\) minmax\(0, 1fr\)/);
    assert.match(css, /\.frost-chat-toolbar \.frost-history-toggle,[\s\S]*\.frost-chat-toolbar \.frost-cc-catalog-button,[\s\S]*\.frost-chat-toolbar > \.frost-close-btn[\s\S]*height: var\(--frost-toolbar-height\)/);
    assert.match(css, /@media \(max-width: 760px\)[\s\S]*grid-row: 2/);
    assert.match(css, /:focus-visible/);
    assert.match(css, /\[data-theme="light"\]/);
    assert.match(css, /prefers-reduced-motion: reduce/);
    assert.match(css, /transition: none !important/);
    assert.doesNotMatch(css, /transition:\s*all/);
  });
  console.log(`\n${checks} chat mode bar checks passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
