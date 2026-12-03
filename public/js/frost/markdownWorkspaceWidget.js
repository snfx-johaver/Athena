export function createMarkdownWorkspaceWidget(options = {}) {
  const doc = options.document || document;
  const win = options.window || window;
  const fetcher = options.fetch || ((url, init) => win.snfxCsrfFetch(url, init));
  const confirm = options.confirm || (message => win.confirm(message));
  const node = (tag, className, text) => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };
  const panel = node('section', 'frost-cc-panel frost-markdown-widget');
  const title = node('h2', 'frost-cc-title', 'OpenClaw Markdown');
  const toolbar = node('div', 'frost-markdown-toolbar');
  const agents = node('select');
  agents.setAttribute('aria-label', 'Agent workspace');
  const status = node('p', 'frost-cc-empty-state', 'Browse Markdown files in agent workspaces.');
  status.setAttribute('role', 'status');
  const pathLabel = node('p', 'frost-markdown-path', '/');
  const list = node('div', 'frost-markdown-files');
  list.setAttribute('aria-label', 'Workspace folders and Markdown files');
  const button = (text, handler, parent) => {
    const element = node('button', '', text);
    element.type = 'button';
    const iconName = { Refresh: 'refresh', Up: 'up', Save: 'save', Reload: 'refresh', Close: 'close' }[text];
    if (iconName) {
      element.setAttribute('data-widget-icon', iconName);
      element.textContent = '';
      element.title = text;
      element.setAttribute('aria-label', text);
    }
    element.addEventListener('click', handler);
    parent.appendChild(element);
    return element;
  };
  const refresh = button('Refresh', () => void loadAgents(), toolbar);
  const up = button('Up', () => void browse(directory.split('/').slice(0, -1).join('/')), toolbar);
  toolbar.prepend(agents);
  panel.append(title, toolbar, pathLabel, status, list);

  const editor = node('section', 'frost-native-browser frost-markdown-editor frost-popup-surface');
  editor.hidden = true;
  editor.setAttribute('role', 'dialog');
  editor.setAttribute('aria-modal', 'false');
  editor.setAttribute('aria-label', 'Markdown file editor');
  const header = node('div', 'frost-native-browser-header frost-dialog-heading');
  header.tabIndex = 0;
  header.setAttribute('aria-label', 'Move editor with arrow keys; resize with Shift and arrow keys');
  const fileTitle = node('h2', '', 'Markdown editor');
  header.appendChild(fileTitle);
  const editorStatus = node('p', 'frost-markdown-status');
  editorStatus.setAttribute('role', 'status');
  const controls = node('div', 'frost-markdown-toolbar');
  const textarea = node('textarea', 'frost-markdown-text');
  textarea.setAttribute('aria-label', 'Markdown source');
  textarea.spellcheck = false;
  const save = button('Save', () => void saveFile(), controls);
  const reload = button('Reload', () => { if (active) void openFile(active.agentId, active.path); }, controls);
  const close = button('Close', () => closeEditor(), header);
  const editorBody = node('div', 'frost-dialog-body frost-markdown-editor-body');
  editorBody.append(controls, editorStatus, textarea);
  editor.append(header, editorBody);
  doc.body.appendChild(editor);

  let directory = '';
  let active = null;
  let listGeneration = 0;
  let fileGeneration = 0;
  let saving = false;
  let authenticated = true;
  let returnFocus = null;
  const requests = new Set();
  const dirty = () => active && textarea.value !== active.content;
  function updateSaveState() {
    save.disabled = !active || saving || !dirty();
    reload.disabled = !active || saving;
    close.disabled = saving;
    textarea.disabled = !active;
    editor.setAttribute('aria-busy', saving ? 'true' : 'false');
  }
  async function request(operation, body) {
    if (!authenticated) throw new Error('Sign in to browse agent documents.');
    const controller = new AbortController();
    requests.add(controller);
    try {
      const response = await fetcher('/api/frost/markdown-workspace/' + operation, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'OpenClaw file request failed.');
      return result;
    } finally { requests.delete(controller); }
  }
  function discard() {
    return !dirty() || confirm('Discard your unsaved Markdown edits?');
  }
  async function browse(path) {
    const generation = ++listGeneration;
    const agentId = agents.value;
    if (!agentId) return;
    directory = path;
    pathLabel.textContent = '/' + path;
    up.disabled = !path;
    status.textContent = 'Loading workspace...';
    list.replaceChildren();
    try {
      let offset = 0;
      const entries = [];
      do {
        const result = await request('list', { agentId, path, offset });
        if (generation !== listGeneration) return;
        if (result.agentId !== agentId || result.path !== path || !Array.isArray(result.entries)
            || result.entries.some(entry => !entry || typeof entry.path !== 'string'
              || typeof entry.name !== 'string' || !['directory', 'file'].includes(entry.kind))
            || result.nextOffset !== null && (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset)) {
          throw new Error('OpenClaw returned an invalid directory.');
        }
        entries.push(...result.entries);
        if (entries.length > 5000) throw new Error('This directory is too large. Use a smaller workspace folder.');
        if (result.nextOffset === null) break;
        offset = result.nextOffset;
      } while (true);
      for (const entry of entries) {
        const row = button((entry.kind === 'directory' ? '[Folder] ' : '') + entry.name, () => {
          if (entry.kind === 'directory') void browse(entry.path);
        }, list);
        row.title = entry.kind === 'directory' ? 'Open folder' : 'Double-click or press Enter to edit';
        if (entry.kind === 'file') {
          row.addEventListener('dblclick', () => void openFile(agentId, entry.path));
          row.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); void openFile(agentId, entry.path); }
          });
        }
      }
      status.textContent = entries.length ? 'Double-click a Markdown file to edit. Keyboard: Enter.'
        : 'No Markdown files or folders in this directory.';
    } catch (error) {
      if (generation === listGeneration) status.textContent = error.message;
    }
  }
  async function loadAgents() {
    const generation = ++listGeneration;
    refresh.disabled = true;
    status.textContent = 'Loading agents...';
    try {
      const result = await request('agents', {});
      if (generation !== listGeneration) return;
      if (!Array.isArray(result.agents) || !result.agents.length
          || result.agents.some(agent => typeof agent.id !== 'string' || typeof agent.name !== 'string')) {
        throw new Error('No configured OpenClaw agent workspaces are available.');
      }
      const previous = agents.value;
      agents.replaceChildren(...result.agents.map(agent => {
        const option = node('option', '', agent.name);
        option.value = agent.id;
        return option;
      }));
      agents.value = result.agents.some(agent => agent.id === previous) ? previous
        : result.agents.some(agent => agent.id === 'main') ? 'main' : result.agents[0].id;
      await browse(agents.value === previous ? directory : '');
    } catch (error) {
      if (generation === listGeneration) status.textContent = error.message;
    } finally { if (authenticated) refresh.disabled = false; }
  }
  function validFile(result, agentId, path) {
    if (result.agentId !== agentId || result.path !== path || typeof result.content !== 'string'
        || !/^[a-f0-9]{64}$/i.test(result.hash || '')) throw new Error('OpenClaw returned an invalid Markdown revision.');
  }
  async function openFile(agentId, path) {
    if (saving || !discard()) return;
    const generation = ++fileGeneration;
    const previous = active;
    const previousText = textarea.value;
    status.textContent = 'Opening ' + path + '...';
    try {
      const result = await request('read', { agentId, path });
      if (generation !== fileGeneration) return;
      validFile(result, agentId, path);
      if (active !== previous || textarea.value !== previousText) {
        throw new Error('New edits were made while loading. They are retained; open the file again when ready.');
      }
      returnFocus = doc.activeElement;
      active = result;
      textarea.value = result.content;
      fileTitle.textContent = agentId + ' / ' + path;
      editorStatus.textContent = 'Loaded from OpenClaw. Changes affect the agent workspace.';
      editor.hidden = false;
      updateSaveState();
      keepVisible();
      textarea.focus();
      status.textContent = 'Opened ' + path;
    } catch (error) {
      if (generation === fileGeneration) {
        status.textContent = error.message;
        if (!editor.hidden) editorStatus.textContent = error.message;
      }
    }
  }
  async function saveFile() {
    if (!active || saving || !dirty()) return;
    const generation = ++fileGeneration;
    const target = active;
    const content = textarea.value;
    saving = true;
    updateSaveState();
    editorStatus.textContent = 'Saving to OpenClaw...';
    try {
      const result = await request('save', { agentId: target.agentId, path: target.path, hash: target.hash, content });
      if (generation !== fileGeneration) return;
      validFile(result, target.agentId, target.path);
      if (result.content !== content) throw new Error('Save was not confirmed. Reload before retrying.');
      active = result;
      editorStatus.textContent = dirty() ? 'Saved. Newer edits are still unsaved.' : 'Saved to OpenClaw.';
    } catch (error) {
      if (generation === fileGeneration) editorStatus.textContent = error.message;
    } finally {
      if (generation === fileGeneration) { saving = false; updateSaveState(); }
    }
  }
  function closeEditor(force = false) {
    if (!force && (saving || !discard())) return false;
    fileGeneration++;
    active = null;
    saving = false;
    textarea.value = '';
    editor.hidden = true;
    updateSaveState();
    if (!force && returnFocus?.isConnected) returnFocus.focus();
    return true;
  }
  textarea.addEventListener('input', () => {
    updateSaveState();
    if (!saving) editorStatus.textContent = dirty() ? 'Unsaved changes.' : 'No unsaved changes.';
  });
  editor.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); closeEditor(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void saveFile();
    }
  });
  agents.addEventListener('change', () => void browse(''));
  const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));
  function position(left, top) {
    const rect = editor.getBoundingClientRect();
    editor.style.left = clamp(left, 0, win.innerWidth - rect.width) + 'px';
    editor.style.top = clamp(top, 0, win.innerHeight - rect.height) + 'px';
    editor.style.right = 'auto';
    editor.style.bottom = 'auto';
  }
  function keepVisible() {
    if (!editor.hidden) {
      const rect = editor.getBoundingClientRect();
      position(rect.left, rect.top);
    }
  }
  let pointer;
  header.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target !== header && event.target !== fileTitle) return;
    const rect = editor.getBoundingClientRect();
    pointer = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
    header.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  header.addEventListener('pointermove', event => {
    if (pointer?.id === event.pointerId) position(event.clientX - pointer.x, event.clientY - pointer.y);
  });
  for (const type of ['pointerup', 'pointercancel']) header.addEventListener(type, () => { pointer = null; });
  header.addEventListener('keydown', event => {
    if (event.target !== header || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const rect = editor.getBoundingClientRect();
    const dx = event.key === 'ArrowLeft' ? -20 : event.key === 'ArrowRight' ? 20 : 0;
    const dy = event.key === 'ArrowUp' ? -20 : event.key === 'ArrowDown' ? 20 : 0;
    if (event.shiftKey) {
      editor.style.width = clamp(rect.width + dx, Math.min(320, win.innerWidth), win.innerWidth - rect.left) + 'px';
      editor.style.height = clamp(rect.height + dy, Math.min(240, win.innerHeight), win.innerHeight - rect.top) + 'px';
    } else position(rect.left + dx, rect.top + dy);
    event.preventDefault();
  });
  const observer = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(keepVisible) : null;
  observer?.observe(editor);
  win.addEventListener('resize', keepVisible);
  function beforeUnload(event) {
    if (dirty() || saving) { event.preventDefault(); event.returnValue = ''; }
  }
  win.addEventListener('beforeunload', beforeUnload);
  function authChanged(event) {
    listGeneration++;
    for (const controller of requests) controller.abort();
    closeEditor(true);
    list.replaceChildren();
    agents.replaceChildren();
    authenticated = !!event.detail?.authenticated;
    refresh.disabled = !authenticated;
    status.textContent = authenticated ? 'Refresh to browse agent workspaces.' : 'Sign in to browse agent workspaces.';
  }
  doc.addEventListener('snfx-auth', authChanged);
  const visibility = typeof win.IntersectionObserver === 'function' ? new win.IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      visibility.disconnect();
      if (authenticated) void loadAgents();
    }
  }) : null;
  visibility?.observe(panel);
  updateSaveState();
  return {
    element: panel, refresh: loadAgents,
    close: closeEditor,
    destroy() {
      for (const controller of requests) controller.abort();
      listGeneration++;
      closeEditor(true);
      observer?.disconnect();
      visibility?.disconnect();
      win.removeEventListener('resize', keepVisible);
      win.removeEventListener('beforeunload', beforeUnload);
      doc.removeEventListener('snfx-auth', authChanged);
      editor.remove();
      panel.remove();
    },
  };
}
