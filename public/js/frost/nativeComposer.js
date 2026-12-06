(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXNativeComposer = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  let menuSequence = 0;
  function mount(panel, win = window, { onThinkingChange, ensureVisionModel,
    registerCameraWidget, requestCameraAtLoad = false } = {}) {
    const doc = panel.ownerDocument;
    const assistantText = text => win.FrostPersona?.displayText(text) ?? text;
    const box = panel.querySelector('.frost-input-box');
    const input = panel.querySelector('.frost-input');
    const modelRow = panel.querySelector('.frost-model-row');
    const modelSelect = panel.querySelector('.frost-model-select');
    const micRow = panel.querySelector('.frost-mic-row');
    const voice = panel.querySelector('.frost-mic-btn');
    const send = panel.querySelector('.frost-send-btn');
    const stop = panel.querySelector('.frost-stop-response');
    const original = { placeholder: input.placeholder, sendText: send.textContent,
      sendLabel: send.getAttribute('aria-label'), sendHtml: send.innerHTML,
      stopText: stop.textContent, stopHtml: stop.innerHTML,
      modelHidden: modelSelect.hidden, modelSize: modelSelect.getAttribute('size') };
    const policy = win.SNFXNativeAttachments;
    const positions = [input, modelSelect, modelRow, micRow, send, stop].map(node => ({
      node, parent: node.parentNode, next: node.nextSibling,
    }));
    const toolbar = doc.createElement('div');
    toolbar.className = 'frost-composer-toolbar';
    const attach = doc.createElement('button');
    attach.type = 'button';
    attach.className = 'frost-attach-btn';
    attach.textContent = '+';
    attach.setAttribute('aria-label', 'Attachments and sharing');
    attach.title = 'Attachments and sharing';
    attach.setAttribute('aria-haspopup', 'menu');
    attach.setAttribute('aria-expanded', 'false');
    const attachWrap = doc.createElement('div');
    attachWrap.className = 'frost-attach-wrap';
    const menu = doc.createElement('div');
    menu.className = 'frost-attach-menu';
    menu.id = 'frost-attach-menu-' + ++menuSequence;
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Attachments and sharing');
    attach.setAttribute('aria-controls', menu.id);
    const fileAction = doc.createElement('button');
    fileAction.type = 'button';
    fileAction.tabIndex = -1;
    fileAction.setAttribute('role', 'menuitem');
    fileAction.title = 'Attach file(s) (3 MB total per message)';
    fileAction.innerHTML = '<svg class="frost-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m21 11-8.5 8.5a6 6 0 0 1-8.5-8.5L13 2a4 4 0 0 1 5.7 5.7l-8.9 8.9a2 2 0 0 1-2.8-2.8L15 6"></path></svg>';
    const fileLabel = doc.createElement('span');
    fileLabel.className = 'frost-control-label';
    fileLabel.textContent = 'Attach file(s)';
    fileAction.append(fileLabel);
    menu.append(fileAction);
    attachWrap.append(attach, menu);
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
    const message = doc.createElement('div');
    message.className = 'frost-composer-message';
    const indicator = doc.createElement('span');
    indicator.className = 'frost-model-indicator';
    indicator.setAttribute('role', 'status');
    indicator.setAttribute('aria-live', 'polite');
    indicator.setAttribute('aria-atomic', 'true');
    const modelSwitch = doc.createElement('div');
    modelSwitch.className = 'frost-model-switch';
    modelSwitch.setAttribute('role', 'group');
    modelSwitch.setAttribute('aria-label', 'Model selection');
    const auto = doc.createElement('button');
    auto.type = 'button';
    auto.textContent = 'Auto';
    auto.title = 'Let the runtime choose the model for this experience';
    const manual = doc.createElement('button');
    manual.type = 'button';
    manual.textContent = 'Manual';
    manual.title = 'Choose a model for this conversation';
    const modelPicker = doc.createElement('div');
    modelPicker.className = 'frost-model-picker';
    const modelTrigger = doc.createElement('button');
    modelTrigger.type = 'button';
    modelTrigger.className = 'frost-model-trigger';
    modelTrigger.setAttribute('aria-label', 'Conversation model');
    modelTrigger.setAttribute('aria-haspopup', 'listbox');
    modelTrigger.setAttribute('aria-expanded', 'false');
    modelSelect.id ||= 'frost-model-list-' + ++menuSequence;
    modelTrigger.setAttribute('aria-controls', modelSelect.id);
    modelPicker.append(modelTrigger);
    modelSwitch.append(auto, manual, modelPicker);
    const singleModel = doc.createElement('span');
    singleModel.className = 'frost-single-model';
    const actions = doc.createElement('div');
    actions.className = 'frost-composer-actions';
    const thinking = doc.createElement('select');
    thinking.className = 'frost-thinking-select';
    thinking.setAttribute('aria-label', 'Conversation reasoning');
    thinking.title = 'Reasoning applies to this conversation, including voice. Tools remain available.';
    thinking.disabled = true;
    thinking.hidden = true;
    const thinkingPicker = doc.createElement('div');
    thinkingPicker.className = 'frost-thinking-picker';
    thinkingPicker.hidden = true;
    const thinkingTrigger = doc.createElement('button');
    thinkingTrigger.type = 'button';
    thinkingTrigger.className = 'frost-thinking-trigger';
    thinkingTrigger.textContent = 'Reason';
    thinkingTrigger.setAttribute('aria-haspopup', 'listbox');
    thinkingTrigger.setAttribute('aria-expanded', 'false');
    thinking.id = 'frost-thinking-list-' + ++menuSequence;
    thinkingTrigger.setAttribute('aria-controls', thinking.id);
    thinkingPicker.append(thinkingTrigger, thinking);
    thinking.addEventListener('change', () => {
      syncThinking();
      if (onThinkingChange) onThinkingChange(thinking.value);
    });
    toolbar.append(attachWrap, modelSwitch, singleModel);
    let enabled = false;
    let generation = 0;
    let pending = 0;
    let files = [];
    let busy = false;
    let thinkingDisabled = true;
    let modelContext = { experience: 'chat', models: [], autoModel: '' };
    let effectiveModel = '';
    let runtimeModel = '';
    let runtimeModelSequence = -1;
    let previousSelection = modelSelect.value;
    const manualModels = Object.create(null);
    function report(message) { status.textContent = message; }
    const media = win.SNFXMediaCapture?.mount(panel, {
      win, report, ensureVisionModel, registerWidget: registerCameraWidget,
    });
    if (media) menu.append(media.element);
    const dictation = win.SNFXDictation?.mount(panel, { win, report });
    const actionButtons = [dictation?.element, voice, send, stop].filter(Boolean);
    function decorateActions() {
      send.innerHTML = '<svg class="frost-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m22 2-7 20-6-7-7-6 20-7ZM22 2 9 15M9 15l6 7"></path></svg>';
      stop.innerHTML = '<svg class="frost-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>';
      for (const button of actionButtons) {
        if (button.querySelector('.frost-action-ring')) continue;
        const ring = doc.createElement('span');
        ring.className = 'frost-action-ring';
        ring.setAttribute('aria-hidden', 'true');
        ring.innerHTML = '<svg viewBox="0 0 44 44" focusable="false"><circle cx="22" cy="22" r="20"></circle></svg>';
        button.append(ring);
      }
    }
    function syncModels(context) {
      if (modelSelect.value !== previousSelection) {
        runtimeModel = '';
        runtimeModelSequence = -1;
        previousSelection = modelSelect.value;
      }
      if (context) {
        if (context.accountScope !== undefined && context.accountScope !== modelContext.accountScope) {
          for (const experience of Object.keys(manualModels)) delete manualModels[experience];
          effectiveModel = '';
          runtimeModel = '';
          runtimeModelSequence = -1;
        }
        modelContext = { ...modelContext, ...context };
      }
      const options = Array.from(modelSelect.options || []);
      const available = options.filter(option => option.value && !option.disabled);
      const selected = options.find(option => option.value === modelSelect.value && option.value);
      const isManual = Boolean(modelSelect.value);
      const codeModel = modelContext.experience === 'code';
      if (isManual && selected && !selected.disabled) manualModels[modelContext.experience] = modelSelect.value;
      auto.setAttribute('aria-pressed', String(!isManual));
      manual.setAttribute('aria-pressed', String(isManual));
      modelSwitch.setAttribute('data-selection', isManual ? 'manual' : 'auto');
      auto.disabled = busy || modelSelect.disabled;
      manual.disabled = busy || modelSelect.disabled || !available.length;
      modelTrigger.disabled = busy || modelSelect.disabled || !available.length;
      modelTrigger.textContent = selected?.textContent || 'Choose a model';
      modelTrigger.title = modelContext.error || selected?.title || 'Choose a model for this conversation';
      if (modelTrigger.disabled || !isManual && !codeModel) closeModelPicker();
      for (const option of options) if (!option.value) option.hidden = enabled && !codeModel;
      modelPicker.hidden = codeModel || !isManual;
      auto.hidden = codeModel;
      manual.hidden = codeModel || isManual;
      if (codeModel && !selected) modelTrigger.textContent = 'Runtime default';
      singleModel.hidden = true;
      singleModel.textContent = selected?.textContent || '';
      singleModel.title = selected?.title || '';
      const id = runtimeModel || (busy ? '' : modelSelect.value || effectiveModel || modelContext.autoModel);
      const entry = modelContext.models.find(model => model.id === id);
      const local = entry?.dataBoundary === 'local' || /^(ollama|vllm)\//.test(id);
      indicator.textContent = id ? local ? 'Local' : 'Frontier' : busy ? 'Routing...' : 'Pending';
      indicator.setAttribute('data-location', id ? local ? 'local' : 'frontier' : 'pending');
      indicator.title = id ? (runtimeModel ? 'Runtime model: ' : isManual ? 'Selected model: ' : 'Runtime model: ')
        + (entry?.name || id) + (local ? '' : ' - outside local execution')
        : 'The runtime has not reported the model for this request yet';
      modelSelect.title = modelContext.error || (selected?.title
        ? 'Model for this conversation: ' + selected.title : 'Choose a model for this conversation');
    }
    function selectModel(value) {
      modelSelect.value = value;
      syncModels();
      modelSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    }
    function mountPicker(select, trigger, beforeOpen) {
      const picker = {
        close(restoreFocus = false) {
          select.hidden = true;
          trigger.setAttribute('aria-expanded', 'false');
          if (restoreFocus) trigger.focus({ preventScroll: true });
        },
        open() {
          if (!enabled || trigger.disabled) return;
          beforeOpen();
          select.size = Math.min(8, Math.max(2, Array.from(select.options || []).filter(option => !option.hidden).length));
          select.hidden = false;
          trigger.setAttribute('aria-expanded', 'true');
          select.focus({ preventScroll: true });
        },
      };
      trigger.addEventListener('click', () => {
        if (select.hidden) picker.open();
        else picker.close();
      });
      select.addEventListener('change', () => {
        if (enabled && !select.hidden) picker.close(true);
      });
      select.addEventListener('keydown', event => {
        if (enabled && event.key === 'Escape' && !select.hidden) {
          event.preventDefault();
          event.stopPropagation();
          picker.close(true);
        } else if (enabled && event.key === 'Tab') picker.close();
      });
      return picker;
    }
    const modelList = mountPicker(modelSelect, modelTrigger, () => thinkingList.close());
    const thinkingList = mountPicker(thinking, thinkingTrigger, () => modelList.close());
    function closeModelPicker(restoreFocus = false) { modelList.close(restoreFocus); }
    function openModelPicker() { modelList.open(); }
    function syncThinking() {
      thinkingTrigger.disabled = thinking.disabled;
      const selected = Array.from(thinking.options || []).find(option => option.value === thinking.value);
      thinkingTrigger.title = selected?.textContent || thinking.title;
      thinkingTrigger.setAttribute('aria-label', thinkingTrigger.title);
      if (thinking.disabled || thinkingPicker.hidden) thinkingList.close();
    }
    modelSelect.addEventListener('change', () => {
      if (enabled) {
        const wasOpen = !modelSelect.hidden;
        syncModels();
        if (wasOpen) closeModelPicker(true);
      }
    });
    auto.addEventListener('click', () => { if (!auto.disabled && modelSelect.value) selectModel(''); });
    manual.addEventListener('click', () => {
      if (manual.disabled || modelSelect.value) return;
      const available = Array.from(modelSelect.options || []).filter(option => option.value && !option.disabled);
      const remembered = available.find(option => option.value === manualModels[modelContext.experience]);
      if (available.length) {
        selectModel((remembered || available[0]).value);
        openModelPicker();
      }
    });
    function menuItems() { return Array.from(menu.querySelectorAll('button')).filter(button => !button.disabled); }
    function closeMenu(restoreFocus = false) {
      const focusedInside = menu.contains(doc.activeElement);
      menu.hidden = true;
      attach.setAttribute('aria-expanded', 'false');
      if (restoreFocus || focusedInside) attach.focus({ preventScroll: true });
    }
    function openMenu(last = false) {
      if (!enabled) return;
      menu.hidden = false;
      attach.setAttribute('aria-expanded', 'true');
      const items = menuItems();
      items[last ? items.length - 1 : 0]?.focus({ preventScroll: true });
    }
    function outsideClick(event) {
      if (!attachWrap.contains(event.target)) closeMenu();
      if (!modelPicker.contains(event.target)) closeModelPicker();
      if (!thinkingPicker.contains(event.target)) thinkingList.close();
    }
    attach.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      openMenu(event.key === 'ArrowUp');
    });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        closeMenu(true);
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = menuItems(), index = items.indexOf(doc.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
    });
    menu.addEventListener('click', () => closeMenu(true), true);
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
    attach.addEventListener('click', () => {
      if (menu.hidden) openMenu();
      else closeMenu();
    });
    fileAction.addEventListener('click', () => picker.click());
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
          box.insertBefore(message, input);
          message.append(input, indicator);
          box.append(chips, status, picker, toolbar);
          modelPicker.append(modelSelect);
          modelSelect.hidden = true;
          toolbar.append(modelRow, thinkingPicker, actions);
          actions.append(micRow, send, stop);
          doc.addEventListener('click', outsideClick, true);
          if (dictation) actions.insertBefore(dictation.element, micRow);
          decorateActions();
          syncModels();
          render();
          send.setAttribute('aria-label', 'Send message');
          send.hidden = busy;
          if ((typeof requestCameraAtLoad === 'function' ? requestCameraAtLoad() : requestCameraAtLoad)
              && media) void media.requestPermissions();
        } else {
          closeMenu();
          closeModelPicker();
          thinkingList.close();
          doc.removeEventListener('click', outsideClick, true);
          for (const { node, parent, next } of [...positions].reverse()) {
            parent.insertBefore(node, next);
          }
          toolbar.remove();
          chips.remove();
          status.remove();
          picker.remove();
          indicator.remove();
          message.remove();
          for (const button of actionButtons) button.querySelector('.frost-action-ring')?.remove();
          for (const option of Array.from(modelSelect.options || [])) if (!option.value) option.hidden = false;
          modelSelect.hidden = original.modelHidden;
          if (original.modelSize === null) modelSelect.removeAttribute('size');
          else modelSelect.setAttribute('size', original.modelSize);
          this.reset();
          send.hidden = false;
          send.textContent = original.sendText;
          if (original.sendHtml) send.innerHTML = original.sendHtml;
          stop.textContent = original.stopText;
          if (original.stopHtml) stop.innerHTML = original.stopHtml;
          input.placeholder = original.placeholder;
          if (original.sendLabel === null) send.removeAttribute('aria-label');
          else send.setAttribute('aria-label', original.sendLabel);
        }
      },
      setBusy(value) {
        if (value && !busy) {
          runtimeModel = '';
          runtimeModelSequence = -1;
        }
        busy = value;
        if (busy) closeMenu();
        send.hidden = enabled && busy;
        thinking.disabled = busy || thinkingDisabled;
        syncThinking();
        if (media) for (const button of media.element.querySelectorAll('button')) button.disabled = busy;
        if (dictation) dictation.element.disabled = busy;
        syncModels();
      },
      syncModels,
      applyRuntimeProgress(metadata, runId) {
        if (!busy || !runId || metadata?.code !== 'native_model_selected'
            || metadata.purpose !== 'interactive_chat' || metadata.callerComponent !== 'openclawConversation'
            || metadata.runtimeRunId !== runId || metadata.correlationId !== runId
            || !Number.isSafeInteger(metadata.modelSequence) || metadata.modelSequence <= runtimeModelSequence
            || typeof metadata.model !== 'string' || metadata.model.length > 641
            || !/^[a-zA-Z0-9_.-]{1,128}\/[^\u0000-\u001f\u007f]+$/.test(metadata.model)) return;
        runtimeModelSequence = metadata.modelSequence;
        runtimeModel = metadata.model;
        syncModels();
      },
      setEffectiveModel(value) { effectiveModel = value; syncModels(); },
      setThinking({ value = '', levels = [], defaultLevel = '', disabled = false } = {}) {
        thinkingList.close();
        thinking.replaceChildren();
        const binary = levels.some(level => level.label === 'on') && levels.some(level => level.id === 'off');
        const available = binary ? levels.filter(level => level.id === 'off' || level.label === 'on'
          || level.id === value) : levels;
        const labelFor = level => level.label === 'on' ? 'On'
          : level.id === 'off' ? 'Off' : level.label;
        const defaultOption = doc.createElement('option');
        defaultOption.value = '';
        const selectedDefault = levels.find(level => level.id === defaultLevel);
        defaultOption.textContent = 'Reasoning' + (selectedDefault ? ': Default (' + labelFor(selectedDefault) + ')' : ': Default');
        thinking.append(defaultOption);
        for (const level of available) {
          const option = doc.createElement('option');
          option.value = level.id;
          option.textContent = 'Reasoning: ' + labelFor(level);
          thinking.append(option);
        }
        thinking.value = value;
        thinkingDisabled = disabled || !available.some(level => level.id !== 'off');
        thinking.disabled = busy || thinkingDisabled;
        thinkingPicker.hidden = available.length < 2;
        syncThinking();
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
      reset() {
        closeMenu(); thinkingList.close(); generation++; pending = 0; files = [];
        effectiveModel = ''; runtimeModel = ''; runtimeModelSequence = -1;
        media?.stopAll(); dictation?.cancel(); report(''); render(); syncModels();
      },
      hasCapture: () => media?.active() === true,
      stopCapture: () => media?.stopAll(),
      cancelDictation: options => dictation?.cancel(options),
      requestCameraPermissions: () => { if (enabled && media) void media.requestPermissions(); },
      report,
    };
  }
  return { mount };
}));
