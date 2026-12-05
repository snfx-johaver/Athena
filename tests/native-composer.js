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
  get options() { return this.children.filter(node => node.tag === 'option'); }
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
  querySelectorAll(selector) {
    return this.children.flatMap(node => [
      ...(node.tag === selector ? [node] : []), ...node.querySelectorAll(selector),
    ]);
  }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  focus() { this.ownerDocument.activeElement = this; }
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
    ['frost-mic-btn', 'Start voice chat'],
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
  const win = { SNFXNativeAttachments: policy, Event, FileReader: class {
    readAsDataURL(file) { this.file = file; readers.push(this); }
  } };
  const doc = Object.assign(new EventTarget(), { createElement: tag => new Element(tag, doc) });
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
  const mediaControls = node('div', 'frost-media-controls');
  mediaControls.append(node('button', ''), node('button', ''));
  win.SNFXMediaCapture = { mount: () => ({ element: mediaControls, stopAll() {}, snapshots: () => [] }) };
  const composer = mount(panel, win, { onThinkingChange: value => { thinkingChange = value; } });
  composer.setNative(true);
  assert.equal(input.getAttribute('aria-label'), 'Message to Frost');
  assert.equal(record.getAttribute('aria-label'), 'Start voice chat');
  assert.equal(send.getAttribute('aria-label'), 'Send message');
  const toolbar = panel.querySelector('.frost-composer-toolbar');
  assert.equal(toolbar.parentNode, box);
  const message = panel.querySelector('.frost-composer-message');
  assert.equal(message.parentNode, box);
  assert.equal(input.parentNode, message);
  assert.equal(models.parentNode, toolbar);
  const actionsRow = panel.querySelector('.frost-composer-actions');
  assert.equal(mic.parentNode, actionsRow);
  assert.equal(send.parentNode, actionsRow);
  assert.equal(stop.parentNode, actionsRow);
  const thinking = panel.querySelector('.frost-thinking-select');
  const thinkingPicker = panel.querySelector('.frost-thinking-picker');
  const thinkingTrigger = panel.querySelector('.frost-thinking-trigger');
  assert.equal(thinking.getAttribute('aria-label'), 'Conversation reasoning');
  assert.equal(thinking.hidden, true, 'Reasoning stays hidden until native capabilities are known');
  composer.setThinking({ levels: [
    { id: 'off', label: 'off' }, { id: 'low', label: 'on' }, { id: 'ultra', label: 'ultra' },
  ], defaultLevel: 'off' });
  assert.deepEqual(thinking.children.map(option => [option.value, option.textContent]), [
    ['', 'Reasoning: Default (Off)'], ['off', 'Reasoning: Off'], ['low', 'Reasoning: On'],
  ], 'Binary thinking must not pretend to have multiple effort levels');
  assert.equal(thinkingPicker.hidden, false);
  thinkingTrigger.click();
  assert.equal(thinking.hidden, false, 'Reason opens the same in-place list as Manual');
  assert.equal(thinkingTrigger.getAttribute('aria-expanded'), 'true');
  thinking.value = 'low';
  thinking.dispatchEvent(new Event('change'));
  assert.equal(thinkingChange, 'low');
  assert.equal(thinkingTrigger.getAttribute('aria-label'), 'Reasoning: On');
  assert.equal(thinking.hidden, true);
  assert.equal(doc.activeElement, thinkingTrigger);
  thinkingTrigger.click();
  const thinkingEscape = new Event('keydown', { cancelable: true });
  Object.defineProperty(thinkingEscape, 'key', { value: 'Escape' });
  thinking.dispatchEvent(thinkingEscape);
  assert.equal(thinking.hidden, true);
  assert.equal(doc.activeElement, thinkingTrigger);
  record.click();
  assert.equal(microphoneClicks, 1, 'Reparenting preserves existing microphone listeners');
  composer.setBusy(true);
  assert.equal(send.hidden, true);
  assert.equal(thinking.disabled, true);
  thinkingTrigger.click();
  assert.equal(thinking.hidden, true, 'Busy conversations cannot open their reasoning picker');
  composer.setBusy(false);
  assert.equal(send.hidden, false);
  assert.equal(thinking.disabled, false);
  composer.setThinking({ levels: [] });
  assert.equal(thinking.disabled, true, 'Models without native thinking options cannot expose a fake toggle');
  assert.equal(thinking.hidden, true);
  assert.equal(thinkingPicker.hidden, true);
  composer.setThinking({ levels: [{ id: 'medium', label: 'medium' }], defaultLevel: 'medium' });
  assert.equal(thinking.hidden, true, 'A fixed reasoning level is not a dropdown choice');
  assert.equal(thinkingPicker.hidden, true);
  const modelOptions = [
    ['', 'Auto'], ['vllm/first', 'Local first'], ['github-copilot/frontier', 'Frontier'],
    ['vllm/second', 'Local second'],
  ].map(([value, name]) => Object.assign(node('option', ''), { value, textContent: name, title: value }));
  select.append(...modelOptions);
  select.value = '';
  composer.syncModels({ experience: 'chat', models: [], accountScope: 'first' });
  const [auto, manual] = panel.querySelector('.frost-model-switch').children;
  const modelPicker = panel.querySelector('.frost-model-picker');
  const indicator = panel.querySelector('.frost-model-indicator');
  assert.equal(indicator.parentNode, message, 'Model location shares the message row');
  const modelChanges = [];
  select.addEventListener('change', () => modelChanges.push(select.value));
  assert.equal(auto.getAttribute('aria-pressed'), 'true');
  assert.equal(modelPicker.hidden, true);
  assert.equal(indicator.textContent, 'Pending', 'Selection policy is not a model location');
  assert.equal(indicator.getAttribute('aria-live'), 'polite');
  assert.equal(indicator.getAttribute('aria-atomic'), 'true');
  composer.setEffectiveModel('github-copilot/frontier');
  assert.equal(indicator.textContent, 'Frontier');
  manual.click();
  assert.equal(select.value, 'vllm/first');
  assert.equal(indicator.textContent, 'Local');
  assert.equal(modelPicker.hidden, false);
  const modelTrigger = panel.querySelector('.frost-model-trigger');
  assert.equal(modelTrigger.textContent, 'Local first');
  assert.equal(modelTrigger.getAttribute('aria-expanded'), 'true');
  assert.equal(select.hidden, false, 'Manual opens the in-place list');
  select.value = 'github-copilot/frontier';
  select.dispatchEvent(new Event('change'));
  assert.equal(modelTrigger.textContent, 'Frontier');
  assert.equal(modelTrigger.getAttribute('aria-expanded'), 'false');
  assert.equal(select.hidden, true);
  assert.equal(doc.activeElement, modelTrigger);
  modelTrigger.click();
  assert.equal(select.hidden, false);
  const escape = new Event('keydown', { cancelable: true });
  Object.defineProperty(escape, 'key', { value: 'Escape' });
  select.dispatchEvent(escape);
  assert.equal(select.hidden, true);
  assert.equal(doc.activeElement, modelTrigger);
  select.value = 'vllm/second';
  composer.syncModels();
  auto.click();
  assert.equal(select.value, '');
  assert.equal(modelPicker.hidden, true);
  manual.click();
  assert.equal(select.value, 'vllm/second', 'Manual restores the last available model in this experience');
  select.value = '';
  composer.syncModels({ experience: 'code', autoModel: 'github-copilot/frontier' });
  composer.setEffectiveModel('');
  assert.equal(indicator.textContent, 'Frontier', 'Auto Code reports its backend-selected model without becoming Manual');
  manual.click();
  assert.equal(select.value, 'vllm/first', 'Chat manual history cannot override the Code catalogue selection');
  select.replaceChildren(modelOptions[0], modelOptions[2]);
  select.value = 'github-copilot/frontier';
  composer.syncModels();
  assert.equal(modelPicker.hidden, false, 'Manual keeps its model selector in the switch');
  assert.equal(panel.querySelector('.frost-single-model').hidden, true);
  composer.setBusy(true);
  assert.equal(manual.disabled, true);
  assert.equal(auto.disabled, true);
  composer.setBusy(false);
  assert.deepEqual(modelChanges, ['vllm/first', 'github-copilot/frontier', '', 'vllm/second', 'vllm/first'],
    'Auto/Manual routes through the existing canonical model change event');
  select.replaceChildren(modelOptions[0]);
  select.value = '';
  composer.syncModels({ experience: 'chat', autoModel: '' });
  assert.equal(manual.disabled, true, 'Missing model inventory cannot select a fabricated manual model');
  const unavailable = Object.assign(node('option', ''), {
    value: 'github-copilot/retired', textContent: 'Retired (unavailable)', disabled: true,
  });
  select.append(modelOptions[1], unavailable);
  select.value = unavailable.value;
  composer.syncModels();
  assert.equal(modelPicker.hidden, false, 'An unavailable override stays visible even with one usable alternative');
  manual.click();
  assert.equal(select.value, unavailable.value, 'Rendering Manual must not silently replace an unavailable override');
  modelOptions[1].disabled = true;
  composer.syncModels({ error: 'Catalogue unavailable' });
  assert.equal(manual.disabled, true);
  assert.equal(select.title, 'Catalogue unavailable');
  select.disabled = true;
  composer.syncModels();
  auto.click();
  assert.equal(select.value, unavailable.value, 'A disabled native runtime cannot accept model-switch events');
  select.disabled = false;
  modelOptions[1].disabled = false;
  select.replaceChildren(...modelOptions);
  select.value = '';
  composer.setEffectiveModel('vllm/second');
  composer.syncModels({ accountScope: 'second', error: '' });
  assert.equal(indicator.textContent, 'Pending', 'A different account cannot inherit the last runtime model indicator');
  manual.click();
  assert.equal(select.value, 'vllm/first', 'A different account cannot inherit remembered manual selections');
  select.replaceChildren(modelOptions[0]);
  select.value = '';
  composer.syncModels({ error: '' });
  select.value = 'vllm/first';
  composer.syncModels({ models: [{ id: 'private/local', name: 'Private model', dataBoundary: 'local' }] });
  composer.setEffectiveModel('vllm/second');
  composer.setBusy(true);
  assert.equal(indicator.textContent, 'Routing...', 'A new request cannot inherit a previously reported model');
  const routing = (model, sequence, overrides = {}) => composer.applyRuntimeProgress({
    code: 'native_model_selected', purpose: 'interactive_chat', callerComponent: 'openclawConversation',
    runtimeRunId: 'current-run', correlationId: 'current-run', modelSequence: sequence, model, ...overrides,
  }, 'current-run');
  routing('vllm/first', 0);
  assert.equal(indicator.textContent, 'Local', 'The running request updates before any final reply');
  assert.equal(indicator.getAttribute('data-location'), 'local');
  composer.setBusy(true);
  assert.equal(indicator.textContent, 'Local', 'Repeated busy updates do not erase the current receipt');
  routing('github-copilot/frontier', 1);
  assert.equal(indicator.textContent, 'Frontier', 'Actual runtime routing overrides a local manual selection');
  assert.equal(indicator.getAttribute('data-location'), 'frontier');
  assert.match(indicator.title, /Runtime model: github-copilot\/frontier.*outside local/);
  for (const overrides of [
    { runtimeRunId: 'foreign-run' }, { correlationId: 'foreign-run' },
    { purpose: 'background' }, { callerComponent: 'untrusted' }, { code: 'tool_started' },
    { model: 'not-qualified' }, { model: 'vllm/bad\nmodel' }, { modelSequence: 0 },
    { modelSequence: 1 }, { modelSequence: -1 }, { modelSequence: undefined },
  ]) {
    routing('vllm/first', 2, overrides);
    assert.equal(indicator.textContent, 'Frontier', 'Foreign, malformed and stale updates cannot claim local execution');
  }
  composer.setEffectiveModel('vllm/first');
  assert.equal(indicator.textContent, 'Frontier', 'Conversation metadata cannot overwrite live runtime routing');
  routing('private/local', 2);
  assert.equal(indicator.textContent, 'Local', 'Explicit local catalogue boundaries remain supported');
  composer.setBusy(false);
  routing('github-copilot/frontier', 3);
  assert.equal(indicator.textContent, 'Local', 'Late progress cannot change a finished request');
  select.value = 'github-copilot/frontier';
  composer.syncModels();
  assert.equal(indicator.textContent, 'Frontier', 'Changing the manual model clears the old runtime receipt');
  composer.setBusy(true);
  assert.equal(indicator.textContent, 'Routing...');
  routing('github-copilot/frontier', 0);
  assert.equal(indicator.textContent, 'Frontier', 'Each new request accepts its own first routing receipt');
  composer.setBusy(false);
  composer.reset();
  select.value = '';
  composer.syncModels({ models: [] });
  assert.equal(indicator.textContent, 'Pending', 'Conversation reset clears effective and runtime model receipts');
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
  assert.equal(input.parentNode, box);
  assert.deepEqual(box.children, [input, send], 'Disabling the composer restores the original message box');
  assert.equal(send.textContent, 'Send');
  assert.equal(input.placeholder, 'Ask Frost');
  assert.equal(input.getAttribute('aria-label'), 'Message to Frost');
  assert.equal(record.getAttribute('aria-label'), 'Start voice chat');
  assert.equal(send.getAttribute('aria-label'), 'Send message');

  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const pickerCss = read('public/ui/styles/native-composer.css').match(
    /body \.frost-panel\[data-native-composer\] \.frost-model-picker \.frost-model-select,\s*\.frost-thinking-picker \.frost-thinking-select\s*\{([^}]+)\}/
  );
  assert(pickerCss, 'Model and reasoning lists must share their in-place layout');
  assert.match(pickerCss[1], /inset-inline-start:\s*2px/);
  assert.match(pickerCss[1], /box-sizing:\s*border-box/);
  assert.match(pickerCss[1], /width:\s*calc\(100% - 4px\)/,
    'The expanded list must fit the manual segment rather than overflow narrow screens');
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

  composer.setNative(true);
  const trigger = panel.querySelector('.frost-attach-btn');
  const menu = panel.querySelector('.frost-attach-menu');
  const actions = menu.querySelectorAll('button');
  const key = (element, value) => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperty(event, 'key', { value });
    element.dispatchEvent(event);
    return event;
  };
  assert.equal(actions.length, 3);
  assert.equal(actions[0].querySelector('.frost-control-label').textContent, 'Attach file(s)');
  assert.equal(mediaControls.parentNode, menu, 'Capture controls belong inside the menu, not beside it');
  assert.equal(trigger.getAttribute('aria-controls'), menu.id);
  assert.equal(menu.hidden, true);
  trigger.click();
  assert.equal(menu.hidden, false);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, actions[0]);
  key(menu, 'ArrowUp');
  assert.equal(doc.activeElement, actions[2]);
  key(menu, 'Home');
  assert.equal(doc.activeElement, actions[0]);
  key(menu, 'End');
  assert.equal(doc.activeElement, actions[2]);
  assert.equal(key(menu, 'Escape').defaultPrevented, true);
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, trigger);
  key(trigger, 'ArrowUp');
  assert.equal(doc.activeElement, actions[2]);
  assert.equal(key(menu, 'Tab').defaultPrevented, false, 'Tab can leave the menu normally');
  assert.equal(menu.hidden, true);
  trigger.click();
  trigger.click();
  assert.equal(menu.hidden, true);
  trigger.click();
  doc.dispatchEvent(new Event('click'));
  assert.equal(menu.hidden, true);
  trigger.click();
  composer.setBusy(true);
  assert.equal(menu.hidden, true);
  trigger.click();
  assert(!actions[0].disabled, 'File drafts remain available while a turn is busy');
  assert(actions.slice(1).every(action => action.disabled));
  key(menu, 'End');
  assert.equal(doc.activeElement, actions[0], 'Keyboard navigation skips unavailable capture actions');
  composer.reset();
  assert.equal(menu.hidden, true);
  composer.setBusy(false);
  trigger.click();
  composer.setNative(false);
  assert.equal(menu.hidden, true);
  composer.setNative(true);
  trigger.click();
  assert.equal(menu.hidden, false, 'Remounting must not duplicate menu toggle listeners');
  composer.setNative(false);
  console.log('Native composer: shared controls, file drafts, admission, errors and stale-read controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
