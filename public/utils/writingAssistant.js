(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.snfxWritingAssistant = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var MODEL = 'configured writing model';
  var CONTEXT_LIMIT = 1500;
  var presets = {
    improve: 'Improve the writing for clarity, flow, and impact while preserving the meaning.',
    shorten: 'Make this more concise without losing important information.',
    expand: 'Expand this with useful detail while preserving the meaning and tone.',
    grammar: 'Fix grammar, spelling, punctuation, and awkward phrasing.',
    professional: 'Rewrite in a polished, professional tone.',
    friendly: 'Rewrite in a warm, friendly tone.',
  };

  function dispatchInput(element) {
    if (!element || typeof element.dispatchEvent !== 'function' || typeof Event === 'undefined') return;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function selectionPayload(text, start, end) {
    var source = String(text || '');
    var safeStart = Math.max(0, Math.min(Number(start) || 0, source.length));
    var safeEnd = Math.max(safeStart, Math.min(Number(end) || 0, source.length));
    var selected = safeEnd > safeStart;
    return {
      source: selected ? source.slice(safeStart, safeEnd) : source,
      contextBefore: selected ? source.slice(Math.max(0, safeStart - CONTEXT_LIMIT), safeStart) : '',
      contextAfter: selected ? source.slice(safeEnd, safeEnd + CONTEXT_LIMIT) : '',
      scope: selected ? 'selection' : 'whole',
      start: selected ? safeStart : 0,
      end: selected ? safeEnd : source.length,
    };
  }

  function replaceTextValue(value, replacement, start, end) {
    var source = String(value || '');
    return source.slice(0, start) + String(replacement || '') + source.slice(end);
  }

  function textControlAdapter(element) {
    var undoState = null;
    return {
      element: element,
      snapshot: function () {
        var payload = selectionPayload(element.value, element.selectionStart, element.selectionEnd);
        payload.originalValue = element.value;
        payload.originalStart = element.selectionStart || 0;
        payload.originalEnd = element.selectionEnd || 0;
        return payload;
      },
      replace: function (snapshot, text) {
        undoState = snapshot;
        if (typeof element.setRangeText === 'function') {
          element.setRangeText(text, snapshot.start, snapshot.end, 'select');
        } else {
          element.value = replaceTextValue(element.value, text, snapshot.start, snapshot.end);
          element.setSelectionRange(snapshot.start, snapshot.start + text.length);
        }
        dispatchInput(element);
        element.focus();
      },
      insert: function (snapshot, text) {
        undoState = snapshot;
        var at = snapshot.scope === 'selection' ? snapshot.end : element.value.length;
        if (typeof element.setRangeText === 'function') {
          element.setRangeText(text, at, at, 'select');
        } else {
          element.value = replaceTextValue(element.value, text, at, at);
          element.setSelectionRange(at, at + text.length);
        }
        dispatchInput(element);
        element.focus();
      },
      undo: function () {
        if (!undoState) return false;
        element.value = undoState.originalValue;
        dispatchInput(element);
        element.focus();
        if (typeof element.setSelectionRange === 'function') {
          element.setSelectionRange(undoState.originalStart, undoState.originalEnd);
        }
        undoState = null;
        return true;
      },
    };
  }

  function rangeOffsets(rootElement, range) {
    var before = range.cloneRange();
    before.selectNodeContents(rootElement);
    before.setEnd(range.startContainer, range.startOffset);
    var selected = range.toString();
    var start = before.toString().length;
    return { start: start, end: start + selected.length };
  }

  function contentEditableAdapter(element) {
    var undoState = null;
    var savedRange = null;
    return {
      element: element,
      snapshot: function () {
        var text = element.innerText || element.textContent || '';
        var selection = root.getSelection && root.getSelection();
        var start = 0;
        var end = 0;
        savedRange = null;
        if (selection && selection.rangeCount) {
          var range = selection.getRangeAt(0);
          if (element.contains(range.commonAncestorContainer)) {
            var offsets = rangeOffsets(element, range);
            start = offsets.start;
            end = offsets.end;
            savedRange = range.cloneRange();
          }
        }
        var payload = selectionPayload(text, start, end);
        payload.originalHtml = element.innerHTML;
        return payload;
      },
      replace: function (snapshot, text) {
        undoState = snapshot;
        element.focus();
        if (snapshot.scope === 'selection' && savedRange) {
          savedRange.deleteContents();
          var node = element.ownerDocument.createTextNode(text);
          savedRange.insertNode(node);
          savedRange.setStartAfter(node);
          savedRange.collapse(true);
          var selection = root.getSelection && root.getSelection();
          if (selection) {
            selection.removeAllRanges();
            selection.addRange(savedRange);
          }
        } else {
          element.textContent = text;
          var wholeSelection = root.getSelection && root.getSelection();
          if (wholeSelection && element.ownerDocument.createRange) {
            var endRange = element.ownerDocument.createRange();
            endRange.selectNodeContents(element);
            endRange.collapse(false);
            wholeSelection.removeAllRanges();
            wholeSelection.addRange(endRange);
          }
        }
        dispatchInput(element);
      },
      insert: function (snapshot, text) {
        undoState = snapshot;
        element.focus();
        var range = savedRange;
        if (!range && element.ownerDocument.createRange) {
          range = element.ownerDocument.createRange();
          range.selectNodeContents(element);
          range.collapse(false);
        } else if (range) {
          range.collapse(false);
        }
        if (range) {
          var node = element.ownerDocument.createTextNode(text);
          range.insertNode(node);
          range.setStartAfter(node);
          range.collapse(true);
          var selection = root.getSelection && root.getSelection();
          if (selection) {
            selection.removeAllRanges();
            selection.addRange(range);
          }
        }
        dispatchInput(element);
      },
      undo: function () {
        if (!undoState) return false;
        element.innerHTML = undoState.originalHtml;
        dispatchInput(element);
        element.focus();
        undoState = null;
        return true;
      },
    };
  }

  function quillAdapter(quill) {
    var undoState = null;
    return {
      element: quill.root,
      snapshot: function () {
        var text = quill.getText().replace(/\n$/, '');
        var range = quill.getSelection();
        var start = range ? range.index : 0;
        var end = range ? range.index + range.length : 0;
        var payload = selectionPayload(text, start, end);
        payload.originalContents = quill.getContents();
        return payload;
      },
      replace: function (snapshot, text) {
        undoState = snapshot;
        quill.deleteText(snapshot.start, snapshot.end - snapshot.start, 'user');
        quill.insertText(snapshot.start, text, 'user');
        quill.setSelection(snapshot.start, text.length, 'silent');
        quill.focus();
      },
      insert: function (snapshot, text) {
        undoState = snapshot;
        var at = snapshot.scope === 'selection' ? snapshot.end : quill.getLength() - 1;
        quill.insertText(at, text, 'user');
        quill.setSelection(at, text.length, 'silent');
        quill.focus();
      },
      undo: function () {
        if (!undoState) return false;
        quill.setContents(undoState.originalContents, 'user');
        quill.focus();
        undoState = null;
        return true;
      },
    };
  }

  function csrfHeaders() {
    var headers = { 'Content-Type': 'application/json' };
    var token = root.snfxCsrfToken ? root.snfxCsrfToken() : (root.snfxAdminCsrfToken || '');
    if (token) headers['X-CSRF-Token'] = token;
    return headers;
  }

  function attach(adapter, options) {
    options = options || {};
    var element = adapter && adapter.element;
    if (!element || element.dataset.writingAssistantAttached === 'true') return null;
    element.dataset.writingAssistantAttached = 'true';

    var documentNode = element.ownerDocument || document;
    var host = documentNode.createElement('div');
    host.className = 'writing-assistant';
    host.dataset.writingAssistantFor = options.label || element.id || 'editor';

    var button = documentNode.createElement('button');
    button.type = 'button';
    button.className = 'writing-assistant-trigger';
    button.textContent = '\u2728 Write';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', 'Open AI writing assistant for ' + (options.label || 'this field'));

    var panel = documentNode.createElement('dialog');
    panel.className = 'writing-assistant-panel frost-dialog';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'AI writing assistant');
    panel.setAttribute('closedby', 'any');
    var heading = documentNode.createElement('header');
    heading.className = 'frost-dialog-heading';
    var title = documentNode.createElement('h2');
    title.textContent = 'AI writing assistant';
    var close = documentNode.createElement('button');
    close.type = 'button';
    close.textContent = '\u00d7';
    close.setAttribute('aria-label', 'Close writing assistant');
    var controls = documentNode.createElement('div');
    controls.className = 'frost-dialog-controls';
    controls.appendChild(close);
    heading.appendChild(title);
    heading.appendChild(controls);
    var body = documentNode.createElement('div');
    body.className = 'frost-dialog-body';

    var scope = documentNode.createElement('div');
    scope.className = 'writing-assistant-scope';
    scope.setAttribute('aria-live', 'polite');
    scope.textContent = 'Whole field \u00b7 ' + MODEL;

    var preset = documentNode.createElement('select');
    preset.className = 'writing-assistant-preset';
    preset.setAttribute('aria-label', 'Writing action');
    [
      ['improve', 'Improve writing'],
      ['shorten', 'Shorten'],
      ['expand', 'Expand'],
      ['grammar', 'Fix grammar'],
      ['professional', 'Professional tone'],
      ['friendly', 'Friendly tone'],
    ].forEach(function (entry) {
      var option = documentNode.createElement('option');
      option.value = entry[0];
      option.textContent = entry[1];
      preset.appendChild(option);
    });

    var instruction = documentNode.createElement('textarea');
    instruction.className = 'writing-assistant-instruction';
    instruction.rows = 2;
    instruction.maxLength = 1000;
    instruction.placeholder = 'Or describe the change you want\u2026';
    instruction.setAttribute('aria-label', 'Custom writing instruction');

    var actions = documentNode.createElement('div');
    actions.className = 'writing-assistant-actions frost-dialog-footer frost-dialog-actions';
    var apply = documentNode.createElement('button');
    apply.type = 'button';
    apply.className = 'writing-assistant-apply';
    apply.textContent = 'Replace';
    var insert = documentNode.createElement('button');
    insert.type = 'button';
    insert.className = 'writing-assistant-insert';
    insert.textContent = 'Insert after';
    var undo = documentNode.createElement('button');
    undo.type = 'button';
    undo.className = 'writing-assistant-undo';
    undo.textContent = 'Undo';
    undo.disabled = true;
    var cancel = documentNode.createElement('button');
    cancel.type = 'button';
    cancel.className = 'writing-assistant-cancel';
    cancel.textContent = 'Cancel';
    actions.appendChild(apply);
    actions.appendChild(insert);
    actions.appendChild(undo);
    actions.appendChild(cancel);

    var status = documentNode.createElement('div');
    status.className = 'writing-assistant-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    body.appendChild(scope);
    body.appendChild(preset);
    body.appendChild(instruction);
    body.appendChild(status);
    panel.appendChild(heading);
    panel.appendChild(body);
    panel.appendChild(actions);
    host.appendChild(button);
    host.appendChild(panel);

    var mount = options.mount || element.parentElement;
    if (mount && options.prepend) mount.insertBefore(host, mount.firstChild);
    else if (mount) mount.insertBefore(host, element);
    else return null;

    var controller = null;
    var currentSnapshot = null;

    function refreshScope(snapshot) {
      currentSnapshot = snapshot || adapter.snapshot();
      scope.textContent = (currentSnapshot.scope === 'selection' ? 'Selection' : 'Whole field') + ' \u00b7 ' + MODEL;
      apply.textContent = currentSnapshot.scope === 'selection' ? 'Replace selection' : 'Replace field';
    }

    button.addEventListener('mousedown', function () {
      currentSnapshot = adapter.snapshot();
    });

    button.addEventListener('click', function () {
      if (panel.open) panel.close();
      else {
        refreshScope(currentSnapshot);
        panel.showModal();
        button.setAttribute('aria-expanded', 'true');
        instruction.focus();
      }
    });

    panel.addEventListener('close', function () {
      if (controller) controller.abort();
      button.setAttribute('aria-expanded', 'false');
    });
    close.addEventListener('click', function () { panel.close(); });
    cancel.addEventListener('click', function () {
      panel.close();
      element.focus();
    });

    undo.addEventListener('click', function () {
      if (adapter.undo()) {
        undo.disabled = true;
        status.textContent = 'Previous draft restored. Nothing was saved.';
      }
    });

    function run(mode) {
      if (!currentSnapshot) refreshScope();
      var custom = instruction.value.trim();
      var requestInstruction = custom || presets[preset.value] || presets.improve;
      if (!currentSnapshot.source.trim()) {
        status.textContent = 'There is no text to transform.';
        return;
      }
      controller = new AbortController();
      apply.disabled = true;
      insert.disabled = true;
      cancel.textContent = 'Stop';
      status.textContent = 'Writing with ' + MODEL + '\u2026';
      Promise.resolve().then(function () { return root.fetch('/api/admin/writing/transform', {
        method: 'POST',
        headers: csrfHeaders(),
        signal: controller.signal,
        body: JSON.stringify({
          instruction: requestInstruction,
          source: currentSnapshot.source,
          contextBefore: currentSnapshot.contextBefore,
          contextAfter: currentSnapshot.contextAfter,
          scope: currentSnapshot.scope,
        }),
      }); }).then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          if (!response.ok) throw new Error(data.error || 'Writing assistant failed');
          return data;
        });
      }).then(function (data) {
        if (mode === 'insert') adapter.insert(currentSnapshot, String(data.text || ''));
        else adapter.replace(currentSnapshot, String(data.text || ''));
        undo.disabled = false;
        status.textContent = 'Draft ' + (mode === 'insert' ? 'inserted' : 'replaced')
          + ' with ' + String(data.model || MODEL) + '. Review it, then save normally.';
      }).catch(function (error) {
        status.textContent = error && error.name === 'AbortError'
          ? 'Writing request cancelled.'
          : (error.message || 'Writing assistant failed');
      }).finally(function () {
        controller = null;
        apply.disabled = false;
        insert.disabled = false;
        cancel.textContent = 'Cancel';
      });
    }

    apply.addEventListener('click', function () { run('replace'); });
    insert.addEventListener('click', function () { run('insert'); });

    return { host: host, refreshScope: refreshScope };
  }

  function attachTextControl(element, options) {
    return attach(textControlAdapter(element), options);
  }

  function attachContentEditable(element, options) {
    return attach(contentEditableAdapter(element), options);
  }

  function attachQuill(quill, options) {
    return attach(quillAdapter(quill), options);
  }

  function attachMatching(rootNode, selectors) {
    var base = rootNode && rootNode.querySelectorAll ? rootNode : document;
    Object.keys(selectors || {}).forEach(function (selector) {
      base.querySelectorAll(selector).forEach(function (element) {
        attachTextControl(element, { label: selectors[selector] });
      });
    });
  }

  return {
    MODEL: MODEL,
    presets: presets,
    selectionPayload: selectionPayload,
    replaceTextValue: replaceTextValue,
    textControlAdapter: textControlAdapter,
    contentEditableAdapter: contentEditableAdapter,
    quillAdapter: quillAdapter,
    attach: attach,
    attachTextControl: attachTextControl,
    attachContentEditable: attachContentEditable,
    attachQuill: attachQuill,
    attachMatching: attachMatching,
  };
});
