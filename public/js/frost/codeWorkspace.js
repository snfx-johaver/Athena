(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXCodeWorkspace = api;
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';
  var UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  function safePath(path) {
    return typeof path === 'string' && path.length > 0 && path.length <= 1024
      && !/^[\\/]|[\\:\x00-\x1f]/.test(path)
      && path.split('/').every(function(part) { return part && part !== '.' && part !== '..'; });
  }
  function createExperienceStore(storage, scope) {
    var key = scope ? 'frost:experiences:v1:' + scope : '';
    var state = { sessions: {}, models: {} };
    try {
      var saved = key && JSON.parse(storage.getItem(key));
      if (saved && typeof saved === 'object') {
        ['chat', 'agent', 'code'].forEach(function(name) {
          if (UUID.test(saved.sessions && saved.sessions[name] || '')) state.sessions[name] = saved.sessions[name];
        });
        ['chat', 'code'].forEach(function(name) {
          if (typeof (saved.models && saved.models[name]) === 'string') state.models[name] = saved.models[name].slice(0, 256);
        });
      }
    } catch (_) { /* Browser storage can be unavailable. Keep the session in memory. */ }
    function persist() {
      try { if (key) storage.setItem(key, JSON.stringify(state)); } catch (_) {}
    }
    return {
      session: function(name) { return state.sessions[name] || ''; },
      setSession: function(name, id) {
        if (UUID.test(id || '')) state.sessions[name] = id;
        else delete state.sessions[name];
        persist();
      },
      model: function(name) { return state.models[name === 'code' ? 'code' : 'chat'] || ''; },
      setModel: function(name, value) {
        state.models[name === 'code' ? 'code' : 'chat'] = String(value || '').slice(0, 256);
        persist();
      },
    };
  }
  function previewDocument(content) {
    var text = String(content || '');
    if (text.length > 4 * 1024 * 1024 || new TextEncoder().encode(text).byteLength > 4 * 1024 * 1024) {
      throw new Error('Preview exceeds the 4 MiB limit. No partial preview was loaded.');
    }
    // Opaque sandbox origin plus a restrictive document policy: project HTML is not application code.
    return '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
      + 'script-src \'unsafe-inline\' data:; style-src \'unsafe-inline\' data:; img-src data: blob:; font-src data:; '
      + 'connect-src \'none\'; frame-src \'none\'; worker-src \'none\'; form-action \'none\'; base-uri \'none\'">'
      + text;
  }
  function mount(panel, options) {
    var doc = options.document || document;
    var assistantText = text => doc.defaultView?.FrostPersona?.displayText(text) ?? text;
    if (typeof options.registerWidget !== 'function') throw new Error(assistantText('The Frost widget surface is unavailable.'));
    var workspace = doc.createElement('section');
    workspace.className = 'frost-cc-panel frost-code-workspace';
    workspace.hidden = true;
    workspace.setAttribute('aria-label', 'Code project workspace');
    var title = doc.createElement('h2');
    title.className = 'frost-cc-title';
    title.textContent = 'Code project';
    var refresh = doc.createElement('button');
    refresh.type = 'button';
    refresh.textContent = 'Refresh';
    var tabs = doc.createElement('div');
    tabs.className = 'frost-code-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Project views');
    var status = doc.createElement('p');
    status.className = 'frost-code-status';
    status.setAttribute('role', 'status');
    var views = {};
    var buttons = {};
    ['Files', 'Preview', 'Changes', 'Output'].forEach(function(label) {
      var name = label.toLowerCase();
      var button = doc.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('role', 'tab');
      button.id = 'frost-code-tab-' + name;
      button.setAttribute('aria-controls', 'frost-code-view-' + name);
      var view = doc.createElement('div');
      view.className = 'frost-code-view frost-code-' + name;
      view.id = 'frost-code-view-' + name;
      view.setAttribute('role', 'tabpanel');
      view.setAttribute('aria-labelledby', button.id);
      view.hidden = name !== 'files';
      button.addEventListener('click', function() { selectTab(name); });
      button.addEventListener('keydown', function(event) {
        var names = Object.keys(buttons);
        var index = names.indexOf(name);
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        var next = event.key === 'Home' ? 0 : event.key === 'End' ? names.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + names.length) % names.length;
        selectTab(names[next]);
        buttons[names[next]].focus();
      });
      buttons[name] = button;
      views[name] = view;
      tabs.appendChild(button);
    });
    var fileList = doc.createElement('div');
    fileList.className = 'frost-code-file-list';
    fileList.setAttribute('aria-label', 'Project files');
    var editorWrap = doc.createElement('div');
    editorWrap.className = 'frost-code-editor-wrap';
    var fileTitle = doc.createElement('span');
    fileTitle.textContent = 'Select a file';
    var save = doc.createElement('button');
    save.type = 'button';
    save.textContent = 'Save';
    save.disabled = true;
    var editorHeader = doc.createElement('div');
    editorHeader.className = 'frost-code-editor-heading';
    editorHeader.append(fileTitle, save);
    var textarea = doc.createElement('textarea');
    textarea.className = 'frost-code-editor-fallback';
    textarea.setAttribute('aria-label', 'File content');
    textarea.spellcheck = false;
    textarea.disabled = true;
    var editorHost = doc.createElement('div');
    editorHost.className = 'frost-code-editor';
    editorHost.hidden = true;
    editorWrap.append(editorHeader, textarea, editorHost);
    views.files.append(fileList, editorWrap);
    var preview = doc.createElement('iframe');
    preview.setAttribute('title', 'Untrusted project preview');
    preview.setAttribute('sandbox', 'allow-scripts');
    preview.setAttribute('referrerpolicy', 'no-referrer');
    preview.hidden = true;
    views.preview.appendChild(preview);
    tabs.appendChild(refresh);
    workspace.append(title, tabs, status);
    Object.keys(views).forEach(function(name) { workspace.appendChild(views[name]); });
    var widget = options.registerWidget(workspace);
    var resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(function() { if (editor) editor.resize(); }) : null;
    if (resizeObserver) resizeObserver.observe(workspace);
    var projectId = '';
    var selectedFile = '';
    var hash = '';
    var content = '';
    var dirty = false;
    var editor = null;
    var initializingEditor = null;
    var tab = 'files';
    var generation = 0;
    var requestRevision = 0;
    var fileRevision = 0;
    var selectedRevision = 0;
    var saving = false;
    var replacing = false;
    var drafts = new Map();
    function value() { return editor ? editor.getValue() : textarea.value; }
    function changed() {
      if (replacing) return;
      dirty = value() !== content;
      save.disabled = !selectedFile || !dirty || saving;
      fileTitle.textContent = selectedFile + (dirty ? ' · unsaved' : '');
    }
    textarea.addEventListener('input', changed);
    function setValue(text) {
      replacing = true;
      textarea.value = text;
      if (editor) editor.setValue(text, -1);
      replacing = false;
      changed();
    }
    function initializeEditor() {
      if (initializingEditor) return initializingEditor;
      initializingEditor = new Promise(function(resolve) {
        if (window.ace) return resolve(window.ace);
        var script = doc.createElement('script');
        script.src = '/vendor/ace/ace.js';
        script.onload = function() { resolve(window.ace); };
        script.onerror = function() { resolve(null); };
        doc.head.appendChild(script);
      }).then(function(ace) {
        if (!ace) {
          status.textContent = 'Ace is unavailable. The plain-text editor remains available.';
          return;
        }
        ace.config.set('basePath', '/vendor/ace');
        editor = ace.edit(editorHost);
        editor.setOptions({ fontSize: '13px', showPrintMargin: false, useWorker: false });
        const syncEditorTheme = () => editor.setTheme(
          doc.documentElement?.dataset.theme === 'light' ? 'ace/theme/tomorrow' : 'ace/theme/tomorrow_night');
        syncEditorTheme();
        if (typeof MutationObserver === 'function') {
          const themeObserver = new MutationObserver(syncEditorTheme);
          themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        }
        editor.session.on('change', changed);
        setValue(textarea.value);
        editor.setReadOnly(!selectedFile);
        textarea.hidden = true;
        editorHost.hidden = false;
        editor.resize();
      });
      return initializingEditor;
    }
    async function request(operation, fields) {
      if (!UUID.test(projectId)) throw new Error('Send a Code instruction to create this project first.');
      var response = await options.fetch('/api/frost/code/' + operation, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ conversationId: projectId }, fields || {})),
      });
      var data = await response.json();
      if (!response.ok) throw new Error(data.message || data.error || 'Project request failed (HTTP ' + response.status + ').');
      return data;
    }
    function stashDraft() {
      if (projectId && selectedFile) {
        if (dirty) drafts.set(projectId + ':' + selectedFile, { value: value(), content: content, hash: hash });
        else drafts.delete(projectId + ':' + selectedFile);
      }
    }
    async function readFile(path) {
      if (!safePath(path)) return;
      stashDraft();
      var current = generation;
      var revision = ++fileRevision;
      try {
        var data = await request('read', { path: path });
        if (current !== generation || revision !== fileRevision) return;
        if (data.path !== path || typeof data.content !== 'string' || typeof data.hash !== 'string') {
          throw new Error('Invalid project file response.');
        }
        selectedFile = path;
        selectedRevision += 1;
        var draft = drafts.get(projectId + ':' + path);
        content = draft ? draft.content : data.content;
        hash = draft ? draft.hash : data.hash;
        setValue(draft ? draft.value : content);
        textarea.disabled = false;
        if (editor) {
          editor.setReadOnly(false);
          window.ace.config.loadModule('ace/ext/modelist', function(mode) {
            if (mode && selectedFile === path) editor.session.setMode(mode.getModeForPath(path).mode);
          });
        }
        status.textContent = draft ? 'Unsaved draft restored. Save checks the original file version.'
          : assistantText('File loaded. Build and test by asking Frost in the composer.');
      } catch (error) {
        if (current === generation && revision === fileRevision) status.textContent = error.message;
      }
    }
    async function list(path, offset, append) {
      var current = generation;
      var revision = ++requestRevision;
      try {
        var data = await request('list', { path: path || undefined, offset: offset || 0 });
        if (current !== generation || revision !== requestRevision) return;
        if (!Array.isArray(data.entries)) throw new Error('Invalid project file list.');
        if (!append) fileList.replaceChildren();
        if (path && !append) {
          var back = doc.createElement('button');
          back.type = 'button';
          back.textContent = '↑ Parent folder';
          back.addEventListener('click', function() { list(path.split('/').slice(0, -1).join('/')); });
          fileList.appendChild(back);
        }
        data.entries.forEach(function(entry) {
          if (!safePath(entry.path) || !['file', 'directory'].includes(entry.kind)) return;
          var button = doc.createElement('button');
          button.type = 'button';
          button.textContent = (entry.kind === 'directory' ? '▸ ' : '') + String(entry.name || entry.path);
          button.title = entry.path;
          button.addEventListener('click', function() {
            if (entry.kind === 'directory') list(entry.path);
            else readFile(entry.path);
          });
          fileList.appendChild(button);
        });
        if (Number.isSafeInteger(data.nextOffset) && data.nextOffset > (offset || 0)) {
          var more = doc.createElement('button');
          more.type = 'button';
          more.textContent = 'More files';
          more.addEventListener('click', function() { more.remove(); list(path, data.nextOffset, true); });
          fileList.appendChild(more);
        }
        status.textContent = data.entries.length ? 'Project files · native workspace'
          : assistantText('No files yet. Ask Frost to create or build your project.');
      } catch (error) {
        if (current === generation && revision === requestRevision) status.textContent = error.message;
      }
    }
    async function loadView(name) {
      if (name === 'files') return list();
      var current = generation;
      if (name === 'preview') {
        preview.hidden = true;
        preview.removeAttribute('srcdoc');
      }
      try {
        var data = await request(name);
        if (current !== generation || tab !== name) return;
        if (data.unsupported || data.available === false) {
          status.textContent = data.message || 'This view is not supported by the native workspace.';
          return;
        }
        if (name === 'preview') {
          if (typeof data.content !== 'string') throw new Error(assistantText('No native HTML preview is available. Ask Frost to build or inspect the project.'));
          preview.srcdoc = previewDocument(data.content);
          preview.hidden = false;
          status.textContent = 'Isolated preview · local scripts only; no application access, forms or network requests.';
        } else {
          var pre = doc.createElement('pre');
          var record = typeof data.content === 'string' ? data.content : JSON.stringify(data, null, 2);
          pre.textContent = record.slice(0, 131072);
          views[name].replaceChildren(pre);
          status.textContent = 'Native project ' + name + (data.truncated || record.length > 131072 ? ' · partial record' : '');
        }
      } catch (error) {
        if (current === generation && tab === name) status.textContent = error.message;
      }
    }
    function selectTab(name) {
      tab = name;
      Object.keys(views).forEach(function(key) {
        views[key].hidden = key !== name;
        buttons[key].setAttribute('aria-selected', String(key === name));
        buttons[key].tabIndex = key === name ? 0 : -1;
      });
      if (projectId) loadView(name);
      if (editor) editor.resize();
    }
    save.addEventListener('click', async function() {
      if (!selectedFile || !dirty || saving) return;
      var current = generation;
      var revision = selectedRevision;
      var path = selectedFile;
      var text = value();
      saving = true;
      save.disabled = true;
      try {
        var data = await request('save', { path: path, content: text, hash: hash });
        if (current !== generation || revision !== selectedRevision) return;
        if (data.path !== path || typeof data.content !== 'string' || typeof data.hash !== 'string') {
          throw new Error('Invalid save response.');
        }
        content = data.content;
        hash = data.hash;
        drafts.delete(projectId + ':' + path);
        status.textContent = assistantText('Saved. Ask Frost to build or test the updated project.');
      } catch (error) {
        if (current === generation && revision === selectedRevision) status.textContent = error.message;
      } finally {
        saving = false;
        changed();
      }
    });
    refresh.addEventListener('click', function() { loadView(tab); });
    selectTab('files');
    return {
      show: function(id) {
        workspace.hidden = false;
        if (!widget.show()) {
          workspace.hidden = true;
          throw new Error('Enable Code project in the site widget catalogue to open this workspace.');
        }
        initializeEditor();
        if (id !== projectId) {
          stashDraft();
          generation += 1;
          projectId = UUID.test(id || '') ? id : '';
          selectedFile = '';
          content = '';
          hash = '';
          setValue('');
          textarea.disabled = true;
          if (editor) editor.setReadOnly(true);
          fileList.replaceChildren();
          views.changes.replaceChildren();
          views.output.replaceChildren();
          preview.removeAttribute('srcdoc');
          preview.hidden = true;
        }
        workspace.dataset.projectId = projectId;
        title.title = projectId ? 'Code project · ' + projectId : 'Code project';
        if (projectId) loadView(tab);
        else status.textContent = 'Describe your project in the composer. Follow-ups use the same native project.';
      },
      hide: function() { stashDraft(); workspace.hidden = true; widget.hide(); generation += 1; },
      clear: function() {
        generation += 1;
        drafts.clear();
        projectId = '';
        selectedFile = '';
        content = '';
        hash = '';
        setValue('');
        workspace.hidden = true;
        widget.hide();
        fileList.replaceChildren();
        views.changes.replaceChildren();
        views.output.replaceChildren();
        preview.removeAttribute('srcdoc');
        preview.hidden = true;
      },
      refresh: function(id) {
        if (id === projectId && !workspace.hidden && workspace.isConnected) {
          loadView(tab);
          if (selectedFile && !dirty) readFile(selectedFile);
        }
      },
      selectedFile: function() { return selectedFile; },
    };
  }
  return { safePath: safePath, createExperienceStore: createExperienceStore, previewDocument: previewDocument, mount: mount };
}));
