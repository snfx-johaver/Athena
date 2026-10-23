'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mount } = require('../public/js/frost/nativeComposer');
const policy = require('../public/js/frost/nativeAttachments');

class Element extends EventTarget {
  constructor(tag, ownerDocument) {
    super();
    Object.assign(this, { tag, ownerDocument, children: [], attributes: {}, className: '', textContent: '' });
  }
  get nextSibling() {
    const siblings = this.parentNode?.children || [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { delete this.attributes[key]; }
  toggleAttribute(key, on) { if (on) this.setAttribute(key, ''); else this.removeAttribute(key); }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(node => node !== this);
    this.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const node of [...this.children]) node.remove();
    this.append(...nodes);
  }
  insertBefore(node, next) {
    assert(!next || next.parentNode === this, 'Restoration must use a current sibling');
    node.remove();
    node.parentNode = this;
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node);
  }
  querySelector(selector) {
    return this.children.find(node => selector.startsWith('.') ? node.className === selector.slice(1) : node.tag === selector)
      || this.children.map(node => node.querySelector(selector)).find(Boolean) || null;
  }
  click() { this.dispatchEvent(new Event('click')); }
}

async function main() {
  const readers = [];
  const win = { SNFXNativeAttachments: policy, FileReader: class {
    readAsDataURL(file) { this.file = file; readers.push(this); }
  } };
  const doc = { createElement: tag => new Element(tag, doc) };
  const node = (tag, cls) => Object.assign(doc.createElement(tag), { className: cls });
  const panel = node('section', 'frost-panel');
  const row = node('div', 'frost-input-row');
  const mic = node('div', 'frost-mic-row');
  const mute = node('button', 'frost-voice-mute');
  const record = node('button', 'frost-mic-btn');
  const stop = node('button', 'frost-stop-response');
  const box = node('div', 'frost-input-box');
  const input = node('textarea', 'frost-input');
  input.placeholder = 'Ask Frost';
  const send = node('button', 'frost-send-btn');
  send.textContent = 'Send';
  const models = node('div', 'frost-model-row');
  const select = node('select', 'frost-model-select');
  models.append(select);
  mic.append(mute, record, stop);
  box.append(input, send);
  row.append(mic, box);
  panel.append(row, models);
  let microphoneClicks = 0;
  record.addEventListener('click', () => microphoneClicks++);
  const composer = mount(panel, win);
  composer.setNative(true);
  const toolbar = panel.querySelector('.frost-composer-toolbar');
  assert.equal(toolbar.parentNode, box);
  assert.equal(models.parentNode, toolbar);
  assert.equal(mic.parentNode, toolbar);
  assert.equal(send.parentNode, toolbar);
  assert.equal(stop.parentNode, toolbar);
  record.click();
  assert.equal(microphoneClicks, 1, 'Reparenting preserves existing microphone listeners');
  composer.setBusy(true);
  assert.equal(send.hidden, true);
  composer.setBusy(false);
  assert.equal(send.hidden, false);
  const picker = box.children.find(child => child.type === 'file');
  const status = panel.querySelector('.frost-composer-status');
  const chips = panel.querySelector('.frost-attachments');
  async function choose(name, text = 'fixture', error = false) {
    picker.files = [{ name, type: 'text/plain', size: Buffer.byteLength(text) }];
    picker.dispatchEvent(new Event('change'));
    const reader = readers.at(-1);
    assert.equal(status.textContent, 'Reading attachments...');
    assert.throws(() => composer.prepare(), /still being read/);
    if (error) reader.onerror();
    else {
      reader.result = 'data:text/plain;base64,' + Buffer.from(text).toString('base64');
      reader.onload();
    }
    await new Promise(resolve => setImmediate(resolve));
  }
  await choose('brief.txt');
  const first = composer.prepare();
  assert.equal(first[0].fileName, 'brief.txt');
  assert.equal(first[0].content, Buffer.from('fixture').toString('base64'));
  assert.equal(composer.prepare().length, 1, 'Draft files remain until durable task acceptance');
  await choose('second.txt');
  composer.commit(first);
  assert.deepEqual(composer.prepare().map(file => file.fileName), ['second.txt'],
    'A file selected while a turn is admitting is not discarded with the sent snapshot');
  chips.children[0].children[1].click();
  assert.equal(composer.prepare().length, 0);
  await choose('<img onerror=bad>.txt', 'local filename');
  assert.equal(chips.children[0].children[0].textContent, '<img onerror=bad>.txt',
    'Filenames are text, never HTML');
  await choose('unreadable.txt', 'fixture', true);
  assert.match(status.textContent, /Could not read unreadable.txt/);
  assert.equal(composer.prepare().length, 1, 'Read failures do not discard earlier valid files');
  picker.files = [{ name: 'late.txt', type: 'text/plain', size: 7 }];
  picker.dispatchEvent(new Event('change'));
  const late = readers.at(-1);
  composer.reset();
  late.result = 'data:text/plain;base64,' + Buffer.from('fixture').toString('base64');
  late.onload();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(composer.prepare().length, 0, 'Late reads cannot attach to a newly opened conversation');
  composer.setNative(false);
  assert.equal(models.parentNode, panel);
  assert.equal(mic.parentNode, row);
  assert.equal(stop.parentNode, mic);
  assert.equal(send.parentNode, box);
  assert.equal(send.textContent, 'Send');
  assert.equal(input.placeholder, 'Ask Frost');

  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  for (const file of ['public/index.html', 'public/frost/index.html']) {
    const html = read(file);
    assert(html.indexOf('/js/frost/nativeAttachments.js') < html.indexOf('/js/frost/nativeComposer.js'));
    assert(html.indexOf('/js/frost/nativeComposer.js') < html.indexOf('/js/app.js'));
    assert.match(html, /native-composer\.css\?v=/);
  }
  const app = read('public/js/app.js');
  assert.match(app, /nativeComposer\.commit\(nativeInput\.attachments\)/);
  assert.match(app, /inputEl\.value === nativeInput\.draftText/);
  assert.match(app, /attachments: nativeInput\.attachments/);
  const fresh = app.slice(app.indexOf("      newConversationBtn.addEventListener('click'"),
    app.indexOf('      function clearAllConversations()'));
  assert.equal((fresh.match(/nativeComposer\.reset\(\)/g) || []).length, 1);
  const clear = app.slice(app.indexOf('      function clearAllConversations()'),
    app.indexOf('      function clearAllConversations()') + 4500);
  assert.match(clear, /nativeComposer\.reset\(\)/, 'Successful history erasure also clears file drafts');
  console.log('Native composer: shared controls, file drafts, admission, errors and stale-read controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
