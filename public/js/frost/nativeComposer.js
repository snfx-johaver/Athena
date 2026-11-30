(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXNativeComposer = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  function mount(panel, win = window, { onThinkingChange, ensureVisionModel,
    registerCameraWidget, requestCameraAtLoad = false } = {}) {
    const doc = panel.ownerDocument;
    const assistantText = text => win.FrostPersona?.displayText(text) ?? text;
    const box = panel.querySelector('.frost-input-box');
    const input = panel.querySelector('.frost-input');
    const modelRow = panel.querySelector('.frost-model-row');
    const micRow = panel.querySelector('.frost-mic-row');
    const send = panel.querySelector('.frost-send-btn');
    const stop = panel.querySelector('.frost-stop-response');
    const original = { placeholder: input.placeholder, sendText: send.textContent,
      sendLabel: send.getAttribute('aria-label') };
    const policy = win.SNFXNativeAttachments;
    const positions = [modelRow, micRow, send, stop].map(node => ({
      node, parent: node.parentNode, next: node.nextSibling,
    }));
    const toolbar = doc.createElement('div');
    toolbar.className = 'frost-composer-toolbar';
    const attach = doc.createElement('button');
    attach.type = 'button';
    attach.className = 'frost-attach-btn';
    attach.textContent = '+';
    attach.setAttribute('aria-label', 'Attach files');
    attach.title = 'Attach files (3 MB total per message)';
    const picker = doc.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.hidden = true;
    const chips = doc.createElement('div');
    chips.className = 'frost-attachments';
    chips.setAttribute('aria-label', 'Attached files');
    const status = doc.createElement('div');
    status.className = 'frost-composer-status';
    status.setAttribute('role', 'status');
    const nativeLabel = doc.createElement('span');
    nativeLabel.className = 'frost-composer-runtime';
    nativeLabel.textContent = 'OpenClaw';
    nativeLabel.title = 'Native main owns tools, workers and approvals';
    const thinking = doc.createElement('select');
    thinking.className = 'frost-thinking-select';
    thinking.setAttribute('aria-label', 'Conversation thinking');
    thinking.title = 'Thinking applies to this conversation, including voice. Tools remain available.';
    thinking.disabled = true;
    thinking.addEventListener('change', () => {
      if (onThinkingChange) onThinkingChange(thinking.value);
    });
    toolbar.append(attach, nativeLabel);
    let enabled = false;
    let generation = 0;
    let pending = 0;
    let files = [];
    let busy = false;
    let thinkingDisabled = true;
    function report(message) { status.textContent = message; }
    const media = win.SNFXMediaCapture?.mount(panel, {
      win, report, ensureVisionModel, registerWidget: registerCameraWidget,
    });
    const dictation = win.SNFXDictation?.mount(panel, { win, report });
    function render() {
      chips.replaceChildren();
      for (const file of files) {
        const chip = doc.createElement('span');
        chip.className = 'frost-attachment';
        const name = doc.createElement('span');
        name.textContent = file.fileName;
        name.title = file.fileName + ' (' + Math.ceil(file.sizeBytes / 1024) + ' KB)';
        const remove = doc.createElement('button');
        remove.type = 'button';
        remove.textContent = '\u00d7';
        remove.setAttribute('aria-label', 'Remove ' + file.fileName);
        remove.addEventListener('click', () => { files = files.filter(item => item !== file); render(); });
        chip.append(name, remove);
        chips.append(chip);
      }
      chips.hidden = !files.length;
    }
    async function addFiles(selected) {
      if (!enabled || !selected.length) return;
      const version = generation;
      pending++;
      report('Reading attachments...');
      try {
        const additions = [];
        let bytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
        for (const file of selected) {
          bytes += file.size;
          if (!file.size) throw new Error('Empty files cannot be attached: ' + file.name);
          if (bytes > policy.MAX_TOTAL_BYTES) throw new Error('Attachments exceed the 3 MB total message upload limit');
          const content = await new Promise((resolve, reject) => {
            const reader = new win.FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(new Error('Could not read ' + file.name));
            reader.onabort = () => reject(new Error('Reading was cancelled: ' + file.name));
            reader.readAsDataURL(file);
          });
          additions.push({ type: file.type.startsWith('image/') ? 'image' : 'file',
            origin: 'file', fileName: file.name, mimeType: file.type || 'application/octet-stream',
            content, sizeBytes: file.size });
        }
        if (version !== generation) return;
        const normalized = policy.normalize(additions);
        policy.normalize([...files, ...normalized]);
        files = [...files, ...normalized];
        report('');
        render();
      } catch (error) {
        if (version === generation) report(error.message);
      } finally {
        if (version === generation) pending--;
      }
    }
    attach.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
      void addFiles(Array.from(picker.files || []));
      picker.value = '';
    });
    box.addEventListener('dragover', event => {
      if (enabled && Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
    });
    box.addEventListener('drop', event => {
      if (!enabled || !event.dataTransfer?.files?.length) return;
      event.preventDefault();
      void addFiles(Array.from(event.dataTransfer.files));
    });
    input.addEventListener('paste', event => {
      if (!enabled || !event.clipboardData?.files?.length) return;
      event.preventDefault();
      void addFiles(Array.from(event.clipboardData.files));
    });
    return {
      setNative(value) {
        if (enabled === value) return;
        enabled = value;
        panel.toggleAttribute('data-native-composer', enabled);
        if (enabled) {
          input.placeholder = assistantText('Message Frost');
          panel.querySelector('.frost-model-select').setAttribute('aria-label', 'Conversation model');
          box.append(chips, status, picker, toolbar);
          toolbar.append(modelRow, thinking, micRow, send, stop);
          if (media) toolbar.insertBefore(media.element, micRow);
          if (dictation) toolbar.insertBefore(dictation.element, micRow);
          send.textContent = '\u2191';
          send.setAttribute('aria-label', 'Send message');
          send.hidden = busy;
          if ((typeof requestCameraAtLoad === 'function' ? requestCameraAtLoad() : requestCameraAtLoad)
              && media) void media.requestPermissions();
        } else {
          for (const { node, parent, next } of [...positions].reverse()) {
            parent.insertBefore(node, next);
          }
          toolbar.remove();
          chips.remove();
          status.remove();
          picker.remove();
          this.reset();
          send.hidden = false;
          send.textContent = original.sendText;
          input.placeholder = original.placeholder;
          if (original.sendLabel === null) send.removeAttribute('aria-label');
          else send.setAttribute('aria-label', original.sendLabel);
        }
      },
      setBusy(value) {
        busy = value;
        send.hidden = enabled && busy;
        thinking.disabled = busy || thinkingDisabled;
        if (media) for (const button of media.element.querySelectorAll('button')) button.disabled = busy;
        if (dictation) dictation.element.disabled = busy;
      },
      setThinking({ value = '', levels = [], defaultLevel = '', disabled = false } = {}) {
        thinking.replaceChildren();
        const binary = levels.some(level => level.label === 'on') && levels.some(level => level.id === 'off');
        const available = binary ? levels.filter(level => level.id === 'off' || level.label === 'on'
          || level.id === value) : levels;
        const labelFor = level => level.label === 'on' ? 'On'
          : level.id === 'off' ? 'Off' : level.label;
        const defaultOption = doc.createElement('option');
        defaultOption.value = '';
        const selectedDefault = levels.find(level => level.id === defaultLevel);
        defaultOption.textContent = 'Thinking: Default' + (selectedDefault ? ' (' + labelFor(selectedDefault) + ')' : '');
        thinking.append(defaultOption);
        for (const level of available) {
          const option = doc.createElement('option');
          option.value = level.id;
          option.textContent = 'Thinking: ' + labelFor(level);
          thinking.append(option);
        }
        thinking.value = value;
        thinkingDisabled = disabled || !available.some(level => level.id !== 'off');
        thinking.disabled = busy || thinkingDisabled;
      },
      prepare() {
        if (dictation?.busy()) throw new Error('Finish dictation before sending your draft.');
        if (pending) throw new Error('Attachments are still being read. Wait before sending.');
        const result = [...files, ...(media ? media.snapshots() : [])];
        policy.normalize(result);
        return result;
      },
      commit(sent) {
        files = files.filter(file => !sent.includes(file));
        report('');
        render();
      },
      reset() { generation++; pending = 0; files = []; media?.stopAll(); dictation?.cancel(); report(''); render(); },
      hasCapture: () => media?.active() === true,
      stopCapture: () => media?.stopAll(),
      cancelDictation: options => dictation?.cancel(options),
      requestCameraPermissions: () => { if (enabled && media) void media.requestPermissions(); },
      report,
    };
  }
  return { mount };
}));
