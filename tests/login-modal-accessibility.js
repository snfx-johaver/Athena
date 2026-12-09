'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const modalFocus = require('../public/utils/modalFocus');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const adminHtml = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8');
const loginCss = fs.readFileSync(path.join(root, 'public', 'css', 'auth-login.css'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${name}`);
}

function element(name) {
  return {
    name,
    hidden: false,
    inert: false,
    isConnected: true,
    attrs: {},
    focused: 0,
    getAttribute(key) { return this.attrs[key] ?? null; },
    setAttribute(key, value) { this.attrs[key] = String(value); },
    closest() { return null; },
    getClientRects() { return [{}]; },
    focus() { this.focused += 1; },
  };
}

console.log('\nlogin modal accessibility');

check('markup exposes one labelled modal dialog and named close control', () => {
  assert.match(html, /id="loginModal" class="login-modal" aria-hidden="true"/);
  assert.match(html, /class="login-modal-panel" role="dialog" aria-modal="true" aria-labelledby="loginModalTitle" aria-describedby="loginModalDescription"/);
  assert.match(html, /id="loginModalClose" aria-label="Close sign in dialog"/);
  assert.match(html, /id="loginModalTitle">Sign In<\/h2>/);
  assert.match(html, /id="loginModalDescription">Access admin area<\/p>/);
});

check('main and admin sign-in share the layout and full-width controls', () => {
  assert.match(html, /href="\/css\/auth-login\.css\?v=\d+"/);
  assert.match(adminHtml, /href="\/css\/auth-login\.css\?v=\d+"/);
  assert.match(adminHtml, /<div id="login-screen">[\s\S]*?<div class="login-modal-panel">/);
  assert.match(adminHtml, /<button type="submit" class="login-modal-btn">/);
  assert.match(adminHtml, /<button type="button" class="login-modal-btn" id="login-passkey-btn">/);
  assert.match(loginCss, /\.login-modal-btn\s*\{[^}]*width:\s*100%/s);
  assert.match(loginCss, /\.login-modal-ms-btn\s*\{[^}]*width:\s*100%/s);
});

check('CSS-hidden controls are excluded from the focus trap', () => {
  const shown = element('shown');
  const hidden = element('hidden');
  hidden.getClientRects = () => [];
  const dialog = { querySelectorAll: () => [hidden, shown] };
  assert.deepStrictEqual(modalFocus.visibleFocusable(dialog), [shown]);
});

check('app wires the shared focus manager to the login dialog', () => {
  assert.match(app, /window\.snfxModalFocus\.create\(\{/);
  assert.match(app, /background:\s*Array\.from\(document\.body\.children\)/);
  assert.match(app, /modalFocus\.open\(opener \|\| document\.activeElement\)/);
  assert.match(app, /modalFocus\.close\(restoreFocus\)/);
});

check('opening focuses the first field and makes the background inert', () => {
  const modal = element('modal');
  const background = element('background');
  const input = element('username');
  const dialog = { querySelectorAll: () => [input] };
  const manager = modalFocus.create({ modal, dialog, initialFocus: input, background: [background, modal] });
  manager.open(element('opener'));
  assert.strictEqual(modal.attrs['aria-hidden'], 'false');
  assert.strictEqual(background.inert, true);
  assert.strictEqual(input.focused, 1);
});

check('Tab and Shift+Tab stay inside the dialog', () => {
  const modal = element('modal');
  const first = element('first');
  const last = element('last');
  const dialog = { querySelectorAll: () => [first, last] };
  const manager = modalFocus.create({ modal, dialog, initialFocus: first, background: [] });
  let prevented = 0;
  manager.handleKeydown({
    key: 'Tab', shiftKey: false, activeElement: last, preventDefault() { prevented += 1; },
  });
  assert.strictEqual(first.focused, 1);
  manager.handleKeydown({
    key: 'Tab', shiftKey: true, activeElement: first, preventDefault() { prevented += 1; },
  });
  assert.strictEqual(last.focused, 1);
  assert.strictEqual(prevented, 2);
});

check('Escape requests close and close restores background and opener focus', () => {
  const modal = element('modal');
  const background = element('background');
  const input = element('username');
  const opener = element('opener');
  const dialog = { querySelectorAll: () => [input] };
  const manager = modalFocus.create({ modal, dialog, initialFocus: input, background: [background] });
  manager.open(opener);
  assert.strictEqual(manager.handleKeydown({ key: 'Escape' }), 'close');
  manager.close();
  assert.strictEqual(modal.attrs['aria-hidden'], 'true');
  assert.strictEqual(background.inert, false);
  assert.strictEqual(opener.focused, 1);
});

console.log(`\n${checks} checks passed`);
