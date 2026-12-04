(function () {
  'use strict';
  const root = document.getElementById('board-framework-config');
  if (!root) return;
  const status = document.getElementById('board-framework-status');
  const roleSelect = document.getElementById('board-role-select');
  const boardSelect = document.getElementById('board-config-select');
  const roleForm = document.getElementById('board-role-form');
  const boardForm = document.getElementById('board-config-form');
  const settingsForm = document.getElementById('board-settings-form');
  const queueStatus = document.getElementById('envoy-queue-reader-status');
  const queueEnable = document.getElementById('envoy-queue-reader-enable');
  const queueDisable = document.getElementById('envoy-queue-reader-disable');
  const queuePath = '/api/admin/frost/draft-queue-reader';
  let config = { roles: [], boards: [] };

  async function request(path, method, body) {
    const response = await fetch(path.startsWith('/api/') ? path : '/api/boards' + path, {
      method: method || 'GET', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.snfxAdminCsrfToken || '' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Board configuration request failed');
    return data;
  }
  function field(form, key, label, value, type, choices) {
    const wrapper = document.createElement('label');
    wrapper.className = 'form-group';
    wrapper.append(document.createTextNode(label + ' '));
    const input = document.createElement(choices ? 'select' : 'input');
    input.className = 'input';
    input.name = key;
    if (choices) choices.forEach(choice => input.add(new Option(choice, choice)));
    else input.type = type || 'text';
    if (type === 'checkbox') input.checked = !!value;
    else input.value = value ?? '';
    if (type === 'number') { input.min = key === 'history_limit' ? '1' : '-9999'; input.max = key === 'history_limit' ? '100' : '9999'; }
    wrapper.append(input);
    form.append(wrapper);
    return input;
  }
  function button(form, text) {
    const node = document.createElement('button');
    node.type = 'submit';
    node.className = 'btn btn-primary btn-sm';
    node.textContent = text;
    form.append(node);
  }
  function renderRole() {
    roleForm.replaceChildren();
    const role = config.roles.find(row => row.key === roleSelect.value);
    if (!role) field(roleForm, 'id', 'Stable role ID', '', 'text').required = true;
    field(roleForm, 'name', 'Display name', role?.name || '').required = true;
    field(roleForm, 'tagline', 'Description', role?.tagline || '');
    field(roleForm, 'image_url', 'Avatar asset path', role?.image_url || '');
    field(roleForm, 'accent_color', 'Accent color', role?.accent_color || '#6c63ff', 'color');
    field(roleForm, 'sort_order', 'Display order', role?.sort_order || 0, 'number');
    field(roleForm, 'visible', 'Visible in navigation (not an access grant)', role?.visible ?? true, 'checkbox');
    button(roleForm, role ? 'Save role presentation' : 'Register role');
  }
  function renderBoard() {
    boardForm.replaceChildren();
    const board = config.boards.find(row => row.slug === boardSelect.value);
    if (!board) return;
    const source = document.createElement('p');
    const publisher = board.metadata?.publisher;
    const name = typeof publisher === 'object' ? publisher?.name : publisher;
    source.textContent = 'Publisher (declared): ' + (name || board.metadata?.producer || 'Unknown') +
      ' | Source: ' + (board.source_path || 'Unknown') +
      ' | Published: ' + (board.published_at || 'Unknown') +
      ' | Last received: ' + (board.last_received_at || 'Not recorded before migration');
    boardForm.append(source);
    field(boardForm, 'title', 'Display title', board.title);
    field(boardForm, 'summary', 'Display summary', board.summary);
    field(boardForm, 'category', 'Category', board.category);
    field(boardForm, 'sort_order', 'Display order', board.sort_order, 'number');
    field(boardForm, 'pinned', 'Pinned', board.pinned, 'checkbox');
    field(boardForm, 'visibility', 'Visibility', board.visibility, '', ['private', 'authenticated', 'public']);
    field(boardForm, 'status', 'Presentation status (not freshness or execution)', board.status || '', '', ['', 'active', 'attention', 'archived']);
    field(boardForm, 'history_limit', 'Retained publication snapshots (1-100)', board.history_limit, 'number');
    button(boardForm, 'Save Board presentation');
  }
  async function load() {
    try {
      const selectedRole = roleSelect.value;
      const selectedBoard = boardSelect.value;
      config = await request('/admin/config');
      settingsForm.elements.role_label.value = config.settings.role_label;
      roleSelect.replaceChildren(new Option('Register a new role', ''));
      config.roles.forEach(role => roleSelect.add(new Option(role.name + ' (' + role.key + ')', role.key)));
      boardSelect.replaceChildren();
      config.boards.forEach(board => boardSelect.add(new Option(board.title || board.slug, board.slug)));
      if (config.roles.some(role => role.key === selectedRole)) roleSelect.value = selectedRole;
      if (config.boards.some(board => board.slug === selectedBoard)) boardSelect.value = selectedBoard;
      renderRole();
      renderBoard();
      await loadQueueReader();
    } catch (error) { status.textContent = error.message; }
  }
  async function loadQueueReader() {
    try {
      const state = await request(queuePath);
      queueStatus.textContent = !state.enabled ? 'Reader disabled; no empty queue is inferred.'
        : state.boundToMe ? 'Reading only your saved private ENVOY drafts.'
          : 'Another account is bound. Use my drafts to replace that binding with your account.';
      queueDisable.disabled = !state.boundToMe || !state.enabled;
    } catch (error) { queueStatus.textContent = error.message; }
  }
  for (const [control, enabled] of [[queueEnable, true], [queueDisable, false]]) {
    control.addEventListener('click', async () => {
      queueEnable.disabled = queueDisable.disabled = true;
      try {
        await request(queuePath, 'PUT', { enabled });
        await loadQueueReader();
      } catch (error) { queueStatus.textContent = error.message; }
      finally { queueEnable.disabled = false; }
    });
  }
  async function save(event, operation) {
    event.preventDefault();
    const submit = event.target.querySelector('button[type="submit"]');
    submit.disabled = true;
    status.textContent = 'Saving...';
    try {
      const result = await operation();
      if (result === false) { status.textContent = 'No changes saved.'; return; }
      status.textContent = result?.warning || 'Saved. Publisher refreshes will preserve this presentation.';
      await load();
      document.getElementById('command-refresh-btn').click();
    } catch (error) { status.textContent = error.message; }
    finally { submit.disabled = false; }
  }
  roleForm.addEventListener('submit', event => save(event, async () => {
    const fields = roleForm.elements;
    const values = {
      name: fields.name.value, tagline: fields.tagline.value, image_url: fields.image_url.value,
      accent_color: fields.accent_color.value, sort_order: Number(fields.sort_order.value), visible: fields.visible.checked,
    };
    if (roleSelect.value) return request('/admin/roles/' + encodeURIComponent(roleSelect.value), 'PUT', values);
    return request('/admin/roles', 'POST', {
      id: fields.id.value, name: values.name, description: values.tagline, avatar: values.image_url,
      color: values.accent_color, order: values.sort_order, visible: values.visible,
    });
  }));
  settingsForm.addEventListener('submit', event => save(event, () =>
    request('/admin/settings', 'PUT', { role_label: settingsForm.elements.role_label.value })));
  boardForm.addEventListener('submit', event => save(event, async () => {
    const fields = boardForm.elements;
    if (fields.visibility.value === 'public' && !confirm('Make this report public? Historical snapshots remain session-protected.')) return false;
    return request('/admin/boards/' + encodeURIComponent(boardSelect.value), 'PUT', {
      history_limit: Number(fields.history_limit.value),
      presentation: {
        title: fields.title.value, summary: fields.summary.value, category: fields.category.value,
        sort_order: Number(fields.sort_order.value), pinned: fields.pinned.checked,
        visibility: fields.visibility.value, status: fields.status.value,
      },
    });
  }));
  root.addEventListener('toggle', () => { if (root.open) load(); });
  roleSelect.addEventListener('change', renderRole);
  boardSelect.addEventListener('change', renderBoard);
})();
