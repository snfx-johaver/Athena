'use strict';
const fs = require('node:fs');
const path = require('node:path');
class Element {
  constructor(tag, doc) {
    this.tagName = tag;
    this.ownerDocument = doc;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.className = '';
    this.value = '';
    this.text = '';
    this.hidden = false;
    this.disabled = false;
    this.classList = {
      contains: name => this.className.split(' ').includes(name),
      add: name => { this.className = [...new Set([...this.className.split(' '), name])].join(' ').trim(); },
      remove: name => { this.className = this.className.split(' ').filter(value => value !== name).join(' '); },
      toggle: (name, value) => {
        const enabled = value ?? !this.classList.contains(name);
        this.classList[enabled ? 'add' : 'remove'](name);
        return enabled;
      },
    };
  }
  get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
  set textContent(value) { this.text = String(value); this.replaceChildren(); }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      this.children.push(node);
      node.parent = this;
      if (this.tagName === 'select' && this.children.length === 1) this.value = node.value;
    }
  }
  appendChild(node) { this.append(node); return node; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); this.parent = null; }
  replaceChildren(...nodes) { for (const node of this.children || []) node.parent = null; this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { delete this.attributes[key]; if (key === 'src') delete this.src; }
  addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  get isConnected() { return this === this.ownerDocument.body || !!this.parent?.isConnected; }
  matches(selector) {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    const attr = /^\[([^=]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (attr) return attr[2] === undefined ? this.getAttribute(attr[1]) !== null : this.getAttribute(attr[1]) === attr[2];
    return this.tagName === selector;
  }
  querySelectorAll(selector) {
    const matches = node => selector.split(',').some(value => node.matches(value.trim()));
    return this.children.flatMap(node => [...(matches(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) || null; }
  focus() { this.ownerDocument.activeElement = this; }
  fire(name, values = {}) {
    if (this.disabled) return;
    const event = { preventDefault() {}, target: this, currentTarget: this, ...values };
    for (const callback of this.listeners[name] || []) callback(event);
  }
}
function fixtureDom() {
  const document = { createElement: tag => new Element(tag, document), createElementNS: (_ns, tag) => new Element(tag, document) };
  document.body = new Element('body', document);
  const timers = new Map();
  let seq = 0;
  const globals = { document, window: { confirm: () => true },
    setTimeout: (callback, delay) => { timers.set(++seq, { callback, delay }); return seq; },
    clearTimeout: id => timers.delete(id) };
  const read = file => fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'frost', file), 'utf8');
  function load(file, names) {
    const source = (read('widgetIcons.js') + '\n' + read(file)).replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
    return new Function(...Object.keys(globals), source + '\nreturn {' + names.join(',') + '};')(...Object.values(globals));
  }
  return { document, globals, timers, load, button: (panel, label) => panel.querySelector(`[aria-label="${label}"]`) };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
module.exports = { fixtureDom, settle };
