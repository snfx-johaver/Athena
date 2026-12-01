'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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
  const standaloneCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'frost', 'page.css'), 'utf8');
  function checkStandaloneMute(css) {
    assert.match(css, /body\[data-frost-standalone="true"\] \.frost-mute-btn:not\(\.frost-voice-mute\):not\(\.frost-voice-speaker-mute\)\s*\{/,
      'Standalone avatar hiding must exclude the shared composer microphone control');
    assert.doesNotMatch(css, /\.frost-mute-btn\s*\{[^}]*display:\s*none/,
      'Standalone page must not hide all shared microphone controls');
  }
  checkStandaloneMute(standaloneCss);
  assert.throws(() => checkStandaloneMute(standaloneCss.replace(':not(.frost-voice-mute)', '')),
    assert.AssertionError, 'Hiding the composer microphone with the standalone avatar must fail');
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  function checkFloatingControlAlignment(source, css) {
    for (const button of ['speakerBtn', 'muteBtn']) {
      assert.equal((source.match(new RegExp(button + "\\.style\\.display = 'flex'", 'g')) || []).length, 2,
        button + ' must use flex both initially and when the orb returns');
    }
    const rule = css.match(/\.frost-mute-btn\s*\{([^}]+)\}/);
    assert(rule, 'Shared circular control rule must exist');
    assert.match(rule[1], /align-items:\s*center/);
    assert.match(rule[1], /justify-content:\s*center/);
  }
  const alignmentCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  checkFloatingControlAlignment(app, alignmentCss);
  assert.throws(() => checkFloatingControlAlignment(app.replace("speakerBtn.style.display = 'flex'", "speakerBtn.style.display = 'block'"), alignmentCss),
    assert.AssertionError, 'A non-centered floating control must fail');
  const panelSource = app.slice(app.indexOf("panel.className = 'frost-panel frost-widget-avatar';"));
  const assignment = panelSource.match(/panel\.innerHTML\s*=\s*([\s\S]*?);\s*\n/);
  assert(assignment, 'Actual Frost panel markup must be found');
  const markup = vm.runInNewContext(assignment[1], {
    frostAvatarMarkup: '',
    wakePhraseMarkup: 'Hey Frost',
    escapeHtml: value => String(value).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]),
    window: { FrostPersona: require('../public/js/frost/persona') },
  }, { timeout: 1000 });
  function checkAvatarMute(html) {
    const avatar = html.match(/<div class="frost-panel-orb frost-avatar">([\s\S]*?)<\/div>/);
    assert(avatar && avatar[1].includes('frost-voice-mute'), 'Mute button belongs beside the top avatar');
    assert(!html.slice(html.indexOf('<div class="frost-mic-row">')).includes('frost-voice-mute'),
      'Composer must not contain the avatar mute button');
  }
  checkAvatarMute(markup);
  assert.throws(() => checkAvatarMute(markup.replace('frost-panel-orb frost-avatar', 'removed')),
    assert.AssertionError, 'Moving mute away from the avatar must fail');
  const style = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  const orbRule = style.match(/\.frost-orb\s*\{([^}]+)\}/)[1];
  const labelRule = style.match(/\.frost-orb-label\s*\{([^}]+)\}/)[1];
  assert.match(style.match(/\.frost-mute-btn\s*\{([^}]+)\}/)[1], /top:\s*calc\(50% - 16px\)/, 'Homepage mute must stay vertically centred on the avatar');
  assert.match(orbRule, /width:\s*96px/, 'Orb geometry must not depend on the wake label width');
  assert.match(orbRule, /left:\s*max\(8px,\s*calc\(28px - 1cm\)\)/,
    'The leftward move must stop at a safe viewport margin');
  assert.match(orbRule, /bottom:\s*max\(8px,\s*calc\(28px - 0\.5cm\)\)/,
    'The downward move must stop at a safe viewport margin');
  const orbAvatarRule = style.match(/\.frost-orb \.frost-avatar\s*\{([^}]+)\}/)[1];
  assert.match(orbAvatarRule,
    /--frost-avatar-size:\s*76\.8px/, 'The homepage avatar must be reduced by exactly 20%');
  const speakerRule = style.match(/\.frost-orb \.frost-mute-btn\s*\{([^}]+)\}/)[1];
  assert.match(speakerRule,
    /left:\s*calc\(100% \+ 52%\)/, 'The speaker control must track the resized avatar');
  const microphoneRule = style.match(/\.frost-orb \.frost-mute-btn\.frost-mic-mute\s*\{([^}]+)\}/)[1];
  assert.match(microphoneRule,
    /left:\s*calc\(100% \+ 92%\)/, 'The microphone control must track the resized avatar');
  const avatarSize = Number(orbAvatarRule.match(/--frost-avatar-size:\s*([\d.]+)px/)[1]);
  const microphoneOffset = Number(microphoneRule.match(/left:\s*calc\(100% \+\s*([\d.]+)%\)/)[1]);
  const buttonSize = Number(style.match(/\.frost-mute-btn\s*\{[^}]*width:\s*(\d+)px/)[1]);
  const safeInset = Number(orbRule.match(/left:\s*max\((\d+)px/)[1]);
  const rightEdge = safeInset + avatarSize * (1 + microphoneOffset / 100) + buttonSize;
  for (const viewportWidth of [200, 320, 375, 1920]) {
    assert(rightEdge <= viewportWidth,
      `The microphone control must remain in a ${viewportWidth}px-wide viewport`);
  }
  assert.match(labelRule, /position:\s*absolute/, 'Wake label must not participate in avatar layout');
  function controlAttributes(html, className) {
    const matches = html.match(new RegExp('<(?:button|textarea)\\b[^>]*class="' + className + '"[^>]*>', 'g')) || [];
    assert.equal(matches.length, 1, 'Exactly one ' + className + ' control');
    return Object.fromEntries([...matches[0].matchAll(/([\w-]+)="([^"]*)"/g)]
      .map(match => [match[1], match[2]]));
  }
  const contracts = [
    ['frost-input', 'Message to Frost'],
    ['frost-mic-btn', 'Start a new voice chat'],
    ['frost-send-btn', 'Send message'],
  ];
  function checkControl(html, className, label) {
    const attributes = controlAttributes(html, className);
    assert.equal(attributes['aria-label'], label);
    if (className !== 'frost-input') assert.equal(attributes.type, 'button');
  }
  for (const [className, label] of contracts) {
    checkControl(markup, className, label);
    assert.throws(() => checkControl(markup.replace('aria-label="' + label + '"', ''), className, label),
      assert.AssertionError, 'Missing explicit label must fail for ' + className);
    if (className !== 'frost-input') {
      const tag = markup.match(new RegExp('<button\\b[^>]*class="' + className + '"[^>]*>'))[0];
      assert.throws(() => checkControl(markup.replace(tag, tag.replace('type="button"', 'type="submit"')), className, label),
        assert.AssertionError, 'Implicit form submission must fail for ' + className);
    }
  }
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
  for (const [control, className] of [[input, 'frost-input'], [record, 'frost-mic-btn'], [send, 'frost-send-btn']]) {
    for (const [key, value] of Object.entries(controlAttributes(markup, className))) control.setAttribute(key, value);
  }
  const models = node('div', 'frost-model-row');
  const select = node('select', 'frost-model-select');
  models.append(select);
  mic.append(mute, record, stop);
  box.append(input, send);
  row.append(mic, box);
  panel.append(row, models);
  let microphoneClicks = 0;
  record.addEventListener('click', () => microphoneClicks++);
  let thinkingChange;
  const composer = mount(panel, win, { onThinkingChange: value => { thinkingChange = value; } });
  composer.setNative(true);
  assert.equal(input.getAttribute('aria-label'), 'Message to Frost');
  assert.equal(record.getAttribute('aria-label'), 'Start a new voice chat');
  assert.equal(send.getAttribute('aria-label'), 'Send message');
  const toolbar = panel.querySelector('.frost-composer-toolbar');
  assert.equal(toolbar.parentNode, box);
  assert.equal(models.parentNode, toolbar);
  assert.equal(mic.parentNode, toolbar);
  assert.equal(send.parentNode, toolbar);
  assert.equal(stop.parentNode, toolbar);
  const thinking = panel.querySelector('.frost-thinking-select');
  assert.equal(thinking.getAttribute('aria-label'), 'Conversation thinking');
  composer.setThinking({ levels: [
    { id: 'off', label: 'off' }, { id: 'low', label: 'on' }, { id: 'ultra', label: 'ultra' },
  ], defaultLevel: 'off' });
  assert.deepEqual(thinking.children.map(option => [option.value, option.textContent]), [
    ['', 'Thinking: Default (Off)'], ['off', 'Thinking: Off'], ['low', 'Thinking: On'],
  ], 'Binary thinking must not pretend to have multiple effort levels');
  thinking.value = 'low';
  thinking.dispatchEvent(new Event('change'));
  assert.equal(thinkingChange, 'low');
  record.click();
  assert.equal(microphoneClicks, 1, 'Reparenting preserves existing microphone listeners');
  composer.setBusy(true);
  assert.equal(send.hidden, true);
  assert.equal(thinking.disabled, true);
  composer.setBusy(false);
  assert.equal(send.hidden, false);
  assert.equal(thinking.disabled, false);
  composer.setThinking({ levels: [] });
  assert.equal(thinking.disabled, true, 'Models without native thinking options cannot expose a fake toggle');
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
  assert.equal(input.getAttribute('aria-label'), 'Message to Frost');
  assert.equal(record.getAttribute('aria-label'), 'Start a new voice chat');
  assert.equal(send.getAttribute('aria-label'), 'Send message');

  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  for (const file of ['public/index.html', 'public/frost/index.html']) {
    const html = read(file);
    assert(html.indexOf('/js/frost/nativeAttachments.js') < html.indexOf('/js/frost/nativeComposer.js'));
    assert(html.indexOf('/js/frost/nativeComposer.js') < html.indexOf('/js/app.js'));
    assert.match(html, /native-composer\.css\?v=/);
  }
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
