import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=7';

export function sortTodoTasks(tasks, sort) {
  return [...tasks].sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title)
    : sort === 'important' ? Number(b.important) - Number(a.important)
      : sort === 'due' ? (a.due?.dateTime || '9999').localeCompare(b.due?.dateTime || '9999') : 0);
}
export function createMicrosoftTodoWidget(options = {}) {
  const doc = options.document || document;
  const fetcher = options.fetch || ((url, init) => window.snfxCsrfFetch(url, init));
  const actionId = options.randomUUID || (() => {
    const crypto = doc.defaultView?.crypto || globalThis.crypto;
    if (typeof crypto?.randomUUID !== 'function') throw new Error('Secure action IDs are unavailable; refresh before retrying.');
    return crypto.randomUUID();
  });
  const pageSurface = options.surface === 'page';
  let accountId = options.accountId || options.config?.accountId || '';
  const endpoint = () => options.endpoint || (pageSurface ? '/api/communication/todo'
    : accountId ? options.accountEndpoint || '/api/frost/communication/todo' : '/api/frost/todo');
  const transport = pageSurface ? 'Athena' : 'OpenClaw';
  const connectMessage = pageSurface || accountId ? 'Connect a personal Microsoft account in Communication settings.'
    : 'Connect To Do in Admin > Widgets.';
  const node = (tag, className = '', text = '') => {
    const element = doc.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const panel = node('section', 'frost-cc-panel frost-native-widget frost-todo-widget');
  panel.dataset.surface = options.surface === 'page' ? 'page' : 'widget';
  panel.setAttribute('aria-label', 'To Do');
  const title = node('h2', 'frost-cc-title', 'To Do');
  const body = node('div', 'frost-todo-content');
  const sidebar = node('aside', 'frost-todo-sidebar');
  sidebar.setAttribute('aria-label', 'Lists and options');
  const sidebarHeader = node('div', 'frost-native-toolbar');
  const accountNavigation = node('label', 'frost-todo-accounts', 'Account');
  const accountPicker = node('select');
  accountPicker.setAttribute('aria-label', 'To Do account');
  accountNavigation.appendChild(accountPicker);
  accountNavigation.hidden = true;
  const accountStatus = node('p', 'frost-native-message');
  accountStatus.setAttribute('role', 'status');
  const storageStatus = node('p', 'frost-native-message');
  storageStatus.setAttribute('role', 'status');
  const menu = node('button', 'frost-todo-menu', '☰');
  menu.type = 'button';
  menu.setAttribute('aria-label', 'Lists and options');
  menu.setAttribute('aria-expanded', 'false');
  function showNavigation(open) {
    panel.classList.toggle('is-navigation-open', open);
    menu.setAttribute('aria-expanded', String(open));
  }
  menu.addEventListener('click', () => showNavigation(!panel.classList.contains('is-navigation-open')));
  const closeNavigation = widgetIconButton('Close lists and options', 'close', () => {
    showNavigation(false);
    menu.focus();
  }, doc);
  closeNavigation.classList.add('frost-todo-navigation-close');
  sidebarHeader.append(node('strong', '', 'Lists'), closeNavigation);
  const listLinks = node('nav', 'frost-todo-list-links');
  listLinks.setAttribute('aria-label', 'Task lists');
  const tasksPane = node('div', 'frost-todo-tasks-pane');
  const heading = node('div', 'frost-todo-heading');
  const mark = node('span', 'frost-todo-mark');
  mark.appendChild(widgetIcon('todo', doc));
  const listTitle = node('strong', '', 'Your tasks');
  heading.append(menu, mark, listTitle);
  const navigation = node('label', 'frost-todo-lists', 'List');
  const listPicker = node('select');
  listPicker.setAttribute('aria-label', 'Microsoft To Do list');
  navigation.appendChild(listPicker);
  navigation.hidden = true;
  const toolbar = node('div', 'frost-native-toolbar');
  const sortLabel = node('label', '', 'Sort tasks');
  const sort = node('select');
  sort.setAttribute('aria-label', 'Sort tasks');
  for (const [value, label] of [['order', 'List order'], ['due', 'Due date'], ['important', 'Importance'], ['title', 'Alphabetical']]) {
    const option = node('option', '', label);
    option.value = value;
    sort.appendChild(option);
  }
  sortLabel.appendChild(sort);
  const refreshButton = widgetIconButton('Refresh tasks', 'refresh', () => void refresh(true), doc);
  const addButton = widgetIconButton('Add task', 'plus', () => input.focus(), doc);
  addButton.classList.add('is-primary');
  toolbar.append(sortLabel, refreshButton, addButton);
  const message = node('p', 'frost-native-message', connectMessage);
  message.setAttribute('role', 'status');
  message.setAttribute('aria-live', 'polite');
  const scroll = node('div', 'frost-todo-scroll');
  const activeList = node('div');
  const completed = node('details', 'frost-todo-completed');
  const completedSummary = node('summary', '', 'Completed (0)');
  const completedList = node('div');
  completed.append(completedSummary, completedList);
  scroll.append(activeList, completed);
  const editor = node('section', 'frost-todo-editor');
  editor.setAttribute('aria-label', 'Task editor');
  editor.hidden = true;
  const detailEmpty = node('p', 'frost-todo-detail-empty', 'Select a task to see its details and subtasks.');
  const detailPane = node('div', 'frost-todo-detail-pane');
  detailPane.append(detailEmpty, editor);
  const addForm = node('form', 'frost-todo-add');
  const input = node('input');
  input.placeholder = 'Add task';
  input.maxLength = 500;
  input.setAttribute('aria-label', 'New task title');
  const submit = widgetIconButton('Create task', 'plus', () => {}, doc);
  submit.type = 'submit';
  submit.classList.add('is-primary');
  addForm.append(input, submit);
  const updated = node('time', 'frost-cc-data-checked');
  const confirmation = node('dialog', 'frost-todo-confirm');
  confirmation.setAttribute('aria-label', 'Confirm task action');
  const confirmationText = node('p');
  const confirmationActions = node('div', 'frost-dialog-actions');
  const cancelConfirmation = node('button', '', 'Cancel');
  cancelConfirmation.type = 'button';
  cancelConfirmation.addEventListener('click', () => confirmation.close());
  const acceptConfirmation = node('button', '', 'Confirm');
  acceptConfirmation.type = 'button';
  confirmationActions.append(cancelConfirmation, acceptConfirmation);
  confirmation.append(confirmationText, confirmationActions);
  sidebar.append(sidebarHeader, accountNavigation, accountStatus, storageStatus, navigation, listLinks, toolbar);
  tasksPane.append(heading, message, scroll, addForm, updated);
  body.append(sidebar, tasksPane, detailPane);
  panel.append(title, body, confirmation);
  let active = false;
  let generation = 0;
  let timer = null;
  let readPending = false;
  let busy = false;
  let stale = true;
  let listId = '';
  let snapshot = null;
  let draft = null;
  let pendingTaskDraft = null;
  let accounts = [];
  let accountDiscovery = 0;
  let retryAt = 0;
  let storage = options.storage;
  if (pageSurface && !storage) {
    try { storage = (doc.defaultView || window).localStorage; }
    catch { storageStatus.textContent = 'Task view settings cannot be saved in this browser.'; }
  }
  function restoreView() {
    listId = '';
    sort.value = 'order';
    if (!pageSurface || !accountId || !storage) return;
    try {
      const saved = JSON.parse(storage.getItem('athena.todo.view.' + accountId) || 'null');
      if (typeof saved?.listId === 'string' && saved.listId.length <= 1024) listId = saved.listId;
      if (['order', 'due', 'important', 'title'].includes(saved?.sort)) sort.value = saved.sort;
    } catch { storageStatus.textContent = 'Saved task view settings could not be read.'; }
  }
  function saveView() {
    if (!pageSurface || !accountId) return;
    if (!storage) { storageStatus.textContent = 'Task view settings apply for this view only; browser storage is unavailable.'; return; }
    try {
      storage.setItem('athena.todo.view.' + accountId, JSON.stringify({ listId, sort: sort.value }));
      storageStatus.textContent = '';
    } catch { storageStatus.textContent = 'Task view settings could not be saved in this browser.'; }
  }
  restoreView();
  const refreshInterval = 300000;
  const expanded = new Set();
  const controllers = new Set();
  let confirmedAction = null;
  confirmation.addEventListener('close', () => { confirmedAction = null; });
  acceptConfirmation.addEventListener('click', () => {
    const action = confirmedAction;
    confirmation.close();
    action?.();
  });
  function confirmAction(text, action) {
    if (confirmation.open) return;
    const current = generation;
    confirmationText.textContent = text;
    confirmedAction = () => { if (active && !busy && current === generation) action(); };
    confirmation.showModal();
  }
  function scheduleRefresh() {
    if (active) timer = setTimeout(() => void refresh(), Math.min(2147483647, Math.max(refreshInterval, retryAt - Date.now())));
  }
  function notice(text, error = false) {
    message.textContent = text;
    message.dataset.state = error ? 'error' : 'ready';
  }
  function disabled() {
    for (const element of body.querySelectorAll('button, input, textarea, select')) {
      if (element === menu || element === closeNavigation) continue;
      element.disabled = busy || readPending && element !== sort
        || stale && element !== refreshButton && element !== sort && !navigation.contains(element) && !listLinks.contains(element)
          && element.getAttribute('aria-label') !== 'Close task editor' && element.getAttribute('aria-label') !== 'Cancel task edits';
    }
    listPicker.disabled = busy || readPending || !active || !listPicker.children.length;
    accountPicker.disabled = busy || readPending || !active;
    refreshButton.disabled = busy || readPending || !active;
    panel.setAttribute('aria-busy', String(busy || readPending));
  }
  async function request(operation) {
    const controller = new AbortController();
    controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), 50000);
    try {
      const response = await fetcher(endpoint(), { method: 'POST', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...operation, ...(accountId ? { accountId } : {}) }),
        signal: controller.signal });
      const result = await response.json();
      const retryAfter = response.headers?.get('Retry-After') || result.retryAfter;
      if (response.status === 429 || retryAfter) {
        const delay = Number(retryAfter);
        retryAt = Date.now() + (Number.isFinite(delay) && delay > 0 ? delay * 1000 : refreshInterval);
      }
      if (!response.ok) throw new Error(result.message || 'Microsoft To Do request failed.');
      if (result.source !== 'microsoft-todo' || result.operation !== operation.operation) throw new Error('Invalid Microsoft To Do response.');
      if (result.accountId !== undefined && result.accountId !== accountId) throw new Error('Microsoft To Do account changed. Refresh before retrying.');
      return result;
    } finally { clearTimeout(deadline); controllers.delete(controller); }
  }
  function renderAccounts() {
    accountPicker.replaceChildren();
    const legacy = node('option', '', pageSurface ? 'Choose account' : 'Existing OpenClaw connection');
    legacy.value = '';
    accountPicker.appendChild(legacy);
    for (const account of accounts) {
      const option = node('option', '', account.label);
      option.value = account.id;
      accountPicker.appendChild(option);
    }
    if (accountId && !accounts.some(account => account.id === accountId)) {
      const unavailable = node('option', '', 'Selected account unavailable');
      unavailable.value = accountId;
      unavailable.disabled = true;
      accountPicker.appendChild(unavailable);
    }
    accountPicker.value = accountId;
    accountNavigation.hidden = !pageSurface && !accountId && !accounts.length;
    disabled();
  }
  async function discoverAccounts() {
    const current = ++accountDiscovery;
    const controller = new AbortController();
    controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetcher(options.accountsEndpoint || '/api/communication/accounts',
        { method: 'GET', cache: 'no-store', signal: controller.signal });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.accounts) || result.accounts.length > 100) throw new Error('Invalid account list.');
      if (!active || current !== accountDiscovery) return;
      accounts = result.accounts.filter(account => account?.provider === 'microsoft'
        && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(account.id || '')
        && typeof account.label === 'string' && account.label.length <= 150
        && Array.isArray(account.capabilities) && account.capabilities.includes('todo'))
        .map(({ id, label }) => ({ id, label }));
      accounts = accounts.filter((account, index) => accounts.findIndex(item => item.id === account.id) === index);
      accountStatus.textContent = '';
      renderAccounts();
    } catch {
      if (active && current === accountDiscovery) {
        accountStatus.textContent = 'Shared account choices are unavailable. The existing connection is unchanged.';
        renderAccounts();
      }
    } finally { clearTimeout(deadline); controllers.delete(controller); }
  }
  function taskRequest(task, operation, changes, step) {
    return { operation, listId, taskId: task.id, expectedRevision: task.revision,
      ...(changes ? { changes } : {}), ...(step ? { checklistId: step.id } : {}) };
  }
  function plainDescription(task) {
    if (task.descriptionFormat !== 'html') return task.description;
    const parsed = new DOMParser().parseFromString(task.description, 'text/html');
    for (const element of parsed.querySelectorAll('br')) element.replaceWith('\n');
    for (const element of parsed.querySelectorAll('p, div')) element.append('\n');
    return parsed.body.textContent.trimEnd();
  }
  function closeEditor() {
    const focus = draft?.focus;
    draft = null;
    editor.hidden = true;
    panel.classList.remove('is-detail-open');
    editor.replaceChildren();
    for (const copy of scroll.querySelectorAll('.frost-todo-task-copy')) copy.removeAttribute('aria-current');
    if (focus?.isConnected) focus.focus();
  }
  async function mutate(operation, after) {
    if (busy || readPending || stale || !active || Date.now() < retryAt) return;
    busy = true;
    clearTimeout(timer);
    const current = generation;
    disabled();
    notice(`Saving through ${transport}...`);
    let accepted = false;
    try {
      const result = await request({ ...operation, requestId: operation.requestId || actionId() });
      if (!active || current !== generation) return;
      if (result.accepted !== true) throw new Error('Microsoft To Do did not confirm the change.');
      accepted = true;
      after?.();
      await load(current);
      if (!active || current !== generation) return;
      if (draft && operation.taskId === draft.task.id) {
        const fresh = snapshot.tasks.find(task => task.id === draft.task.id);
        if (fresh) { draft.task = fresh; renderEditorSteps(); }
      }
      notice(`Saved to Microsoft To Do through ${transport}.`);
    } catch (error) {
      if (active && current === generation) {
        stale = true;
        notice(accepted ? 'Change was sent, but refresh failed. Refresh before making another change; do not add it again.'
          : error.message + ' Refresh before retrying.', true);
      }
    } finally {
      if (current === generation) {
        busy = false;
        disabled();
        scheduleRefresh();
      }
    }
  }
  function renderTask(task, parent) {
    const row = node('div', 'frost-todo-row');
    row.dataset.taskId = task.id;
    const toggle = widgetIconButton(task.completed ? 'Reopen task' : 'Complete task', task.completed ? 'check' : 'circle',
      () => void mutate(taskRequest(task, 'update', { completed: !task.completed })), doc);
    toggle.setAttribute('aria-pressed', String(task.completed));
    const copy = node('button', 'frost-todo-task-copy');
    copy.type = 'button';
    copy.title = task.title || '(Untitled task)';
    const name = node('span', 'frost-todo-task-title', task.title || '(Untitled task)');
    copy.appendChild(name);
    if (task.checklist.length) copy.appendChild(node('small', '', `${task.checklist.filter(step => step.completed).length} of ${task.checklist.length}`));
    if (task.due) {
      const due = dueInput(task);
      copy.appendChild(node('small', '', `Due ${due.includes('T')
        ? window.SNFXTime.dateTime(dueInstant(task)) : window.SNFXTime.date(due)}`));
    }
    copy.addEventListener('click', () => openEditor(task, copy));
    if (draft?.task.id === task.id) copy.setAttribute('aria-current', 'true');
    const controls = node('div', 'frost-todo-row-actions');
    if (task.checklist.length) {
      const expand = widgetIconButton('Show subtasks', 'down', () => {
        if (expanded.has(task.id)) expanded.delete(task.id); else expanded.add(task.id);
        renderTasks();
      }, doc);
      expand.setAttribute('aria-expanded', String(expanded.has(task.id)));
      controls.appendChild(expand);
    }
    controls.appendChild(widgetIconButton('Edit task', 'edit', event => openEditor(task, event.currentTarget), doc));
    const star = widgetIconButton(task.important ? 'Remove importance' : 'Mark important', 'star',
      () => void mutate(taskRequest(task, 'update', { important: !task.important })), doc);
    star.setAttribute('aria-pressed', String(task.important));
    star.classList.toggle('is-primary', task.important);
    controls.appendChild(star);
    row.append(toggle, copy, controls);
    parent.appendChild(row);
    if (expanded.has(task.id)) {
      const steps = node('div', 'frost-todo-steps');
      for (const step of task.checklist) {
        const stepRow = node('div', 'frost-todo-step');
        const button = widgetIconButton(step.completed ? 'Reopen subtask' : 'Complete subtask', step.completed ? 'check' : 'circle',
          () => void mutate(taskRequest(task, 'checklist-update', { completed: !step.completed }, step)), doc);
        button.setAttribute('aria-pressed', String(step.completed));
        stepRow.append(button, node('span', '', step.title));
        steps.appendChild(stepRow);
      }
      parent.appendChild(steps);
    }
  }
  function renderTasks() {
    activeList.replaceChildren();
    completedList.replaceChildren();
    const tasks = sortTodoTasks(snapshot?.tasks || [], sort.value);
    for (const task of tasks) renderTask(task, task.completed ? completedList : activeList);
    if (!tasks.some(task => !task.completed)) activeList.appendChild(node('p', 'frost-native-message', 'No active tasks in this list.'));
    completedSummary.textContent = `Completed (${tasks.filter(task => task.completed).length})`;
    if (!tasks.some(task => task.completed)) completedList.appendChild(node('p', 'frost-native-message', 'No completed tasks.'));
    disabled();
  }
  function field(label, type, value) {
    const wrapper = node('label', 'frost-native-field', label);
    const input = node(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type;
    input.value = value;
    input.setAttribute('aria-label', label);
    wrapper.appendChild(input);
    return { wrapper, input };
  }
  function dueInput(task) {
    if (!task.due) return '';
    const value = task.due.dateTime;
    if (/T00:00:00(?:\.0+)?$/.test(value)) return value.slice(0, 10);
    const date = dueInstant(task);
    return window.SNFXTime.dateInput(date) + 'T' + window.SNFXTime.timeInput(date);
  }
  function dueInstant(task) {
    const value = task.due.dateTime;
    if (task.due.timeZone === 'UTC') return new Date(value.replace(/Z$/, '') + 'Z');
    return window.SNFXTime.fromWallTime(value.slice(0, 10), value.slice(11, 19), task.due.timeZone);
  }
  function hasDraftChanges() {
    return !!draft && (draft.creating || draft.title.value !== draft.originalTitle
      || draft.description.value !== draft.originalDescription
      || draft.due.value !== draft.originalDue
      || draft.includeTime.checked !== draft.originalIncludeTime
      || draft.includeTime.checked && draft.dueTime.value !== draft.originalDueTime);
  }
  function openEditor(task, focus, creating = false, confirmed = false) {
    if (busy || stale) return false;
    if (!confirmed && hasDraftChanges()) {
      confirmAction('Discard unsaved task edits? Already saved subtask changes will remain.',
        () => openEditor(task, focus, creating, true));
      return false;
    }
    editor.replaceChildren();
    const header = node('div', 'frost-native-toolbar');
    header.append(node('strong', '', creating ? 'New task — review before saving' : 'Edit task'),
      widgetIconButton('Close task editor', 'close', closeEditor, doc));
    const title = field('Task title', 'text', task.title);
    title.input.maxLength = 500;
    const description = field('Description', 'textarea', plainDescription(task));
    description.input.maxLength = 32000;
    const due = field('Due date', 'date', dueInput(task).slice(0, 10));
    const time = field('Include time', 'checkbox', '');
    time.input.checked = dueInput(task).includes('T');
    const dueTime = field(`Due time (${window.SNFXTime.preferences.siteTimeZone})`,
      window.SNFXTime.preferences.siteTimeFormat === '12' ? 'text' : 'time',
      window.SNFXTime.clockInput(time.input.checked ? dueInput(task).slice(11) : '09:00'));
    dueTime.wrapper.hidden = !time.input.checked;
    due.input.addEventListener('input', () => { draft.dueChanged = true; });
    dueTime.input.addEventListener('input', () => { draft.dueChanged = true; });
    time.input.addEventListener('change', () => {
      dueTime.wrapper.hidden = !time.input.checked;
      draft.dueChanged = true;
    });
    const steps = node('div', 'frost-todo-editor-steps');
    const footer = node('div', 'frost-native-toolbar');
    const save = widgetIconButton('Save task', 'save', () => {
      if (!title.input.value.trim()) { title.input.focus(); return; }
      const changes = {};
      if (draft.creating || title.input.value !== draft.originalTitle) changes.title = title.input.value;
      if (draft.creating || description.input.value !== draft.originalDescription) changes.description = description.input.value;
      if (draft.dueChanged) {
        const value = due.input.value;
        if (time.input.checked && value) {
          try {
            changes.dueInstant = window.SNFXTime.fromWallTime(value,
              window.SNFXTime.parseClockInput(dueTime.input.value)).toISOString();
          }
          catch (error) { notice(error.message, true); return; }
        }
        else changes.dueDate = value || null;
      }
      if (!Object.keys(changes).length) { closeEditor(); return; }
      void mutate(draft.creating ? { operation: 'create', listId, changes }
        : taskRequest(draft.task, 'update', changes), closeEditor);
    }, doc);
    save.classList.add('is-primary');
    const cancel = widgetIconButton('Cancel task edits', 'close', closeEditor, doc);
    const remove = widgetIconButton('Delete task', 'trash', () => {
      confirmAction('Permanently delete this task and its subtasks from Microsoft To Do?',
        () => void mutate(taskRequest(draft.task, 'delete'), closeEditor));
    }, doc);
    remove.classList.add('is-danger');
    footer.append(save, cancel);
    if (!creating) footer.appendChild(remove);
    draft = { task, focus, creating, title: title.input, description: description.input, steps,
      due: due.input, includeTime: time.input, dueTime: dueTime.input,
      originalTitle: task.title, originalDescription: description.input.value,
      originalDue: due.input.value, originalIncludeTime: time.input.checked, originalDueTime: dueTime.input.value,
      dueChanged: false };
    editor.append(header, title.wrapper, description.wrapper, due.wrapper, time.wrapper, dueTime.wrapper, steps, footer);
    renderEditorSteps();
    editor.hidden = false;
    panel.classList.add('is-detail-open');
    showNavigation(false);
    for (const row of scroll.querySelectorAll('.frost-todo-row')) {
      const copy = row.querySelector('.frost-todo-task-copy');
      if (row.dataset.taskId === task.id) copy.setAttribute('aria-current', 'true');
      else copy.removeAttribute('aria-current');
    }
    title.input.focus();
    disabled();
    return true;
  }
  function renderEditorSteps() {
    if (!draft) return;
    if (draft.creating) {
      draft.steps.replaceChildren(node('small', '', 'Save this task before adding subtasks.'));
      return;
    }
    draft.steps.replaceChildren(node('strong', '', 'Subtasks'));
    for (const step of draft.task.checklist) {
      const row = node('div', 'frost-todo-step');
      const toggle = widgetIconButton(step.completed ? 'Reopen subtask' : 'Complete subtask', step.completed ? 'check' : 'circle',
        () => void mutate(taskRequest(draft.task, 'checklist-update', { completed: !step.completed }, step)), doc);
      const name = node('input');
      name.value = step.title;
      name.maxLength = 500;
      name.setAttribute('aria-label', 'Subtask title');
      const rename = () => {
        if (name.value.trim()) void mutate(taskRequest(draft.task, 'checklist-update', { title: name.value }, step));
      };
      name.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); rename(); } });
      const remove = widgetIconButton('Delete subtask', 'trash', () => {
        confirmAction('Permanently delete this subtask?',
          () => void mutate(taskRequest(draft.task, 'checklist-delete', null, step)));
      }, doc);
      row.append(toggle, name, widgetIconButton('Save subtask name', 'save', rename, doc), remove);
      draft.steps.appendChild(row);
    }
    const row = node('form', 'frost-todo-step');
    const name = node('input');
    name.placeholder = 'Add subtask';
    name.setAttribute('aria-label', 'New subtask title');
    name.maxLength = 500;
    const add = widgetIconButton('Create subtask', 'plus', () => {}, doc);
    add.type = 'submit';
    row.addEventListener('submit', event => {
      event.preventDefault();
      if (name.value.trim()) void mutate(taskRequest(draft.task, 'checklist-create', { title: name.value }));
    });
    row.append(name, add);
    draft.steps.append(row, node('small', '', 'Subtask changes save immediately; Cancel only discards parent edits.'));
  }
  async function load(current) {
    const result = await request({ operation: 'snapshot', ...(listId ? { listId } : {}) });
    if (!active || current !== generation) return;
    if (!Array.isArray(result.lists) || !Array.isArray(result.tasks) || typeof result.listId !== 'string') {
      throw new Error('Invalid task snapshot.');
    }
    if (listId !== result.listId) expanded.clear();
    listId = result.listId;
    saveView();
    snapshot = result;
    listPicker.replaceChildren();
    listLinks.replaceChildren();
    for (const list of result.lists) {
      const option = node('option', '', list.title);
      option.value = list.id;
      listPicker.appendChild(option);
      const link = node('button', 'frost-todo-list-link', list.title);
      link.type = 'button';
      link.setAttribute('aria-current', list.id === listId ? 'page' : 'false');
      link.addEventListener('click', () => switchList(list.id));
      listLinks.appendChild(link);
    }
    listPicker.value = listId;
    navigation.hidden = !result.lists.length;
    listTitle.textContent = result.lists.find(list => list.id === listId)?.title || 'No Microsoft To Do lists';
    updated.textContent = `Updated ${window.SNFXTime.time(result.checkedAt)}`;
    updated.dateTime = result.checkedAt;
    stale = !listId;
    renderTasks();
    showPreparedTaskDraft();
    disabled();
  }
  function showPreparedTaskDraft() {
    if (!pendingTaskDraft || !active || busy || stale || !listId || draft) return;
    const task = { title: pendingTaskDraft.title, description: pendingTaskDraft.description,
      descriptionFormat: 'text', due: null, checklist: [] };
    if (openEditor(task, input, true)) {
      pendingTaskDraft = null;
      notice(`Task draft ready in “${listTitle.textContent}”. Review it, then choose Save task. Nothing has been created.`);
    }
  }
  function prepareTaskDraft(value) {
    if (busy) return { ok: false, error: 'A task change is in progress. Wait for its result before preparing another draft.' };
    if (draft || pendingTaskDraft || input.value.trim()) {
      return { ok: false, error: 'An unsaved task draft already exists. Save or cancel it before adding another.' };
    }
    let source = '';
    try {
      if (!value || typeof value !== 'object' || Array.isArray(value)
          || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 500
          || value.body !== undefined && typeof value.body !== 'string') throw new Error();
      if (value.source !== undefined && value.source !== null) {
        if (typeof value.source !== 'string' && (typeof value.source !== 'object' || Array.isArray(value.source))) throw new Error();
        source = typeof value.source === 'string' ? value.source : JSON.stringify(value.source);
        if (source.length > 2000) throw new Error();
      }
      const description = (value.body || '') + (source ? `\n\nSource: ${source}` : '');
      if (description.length > 32000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value.title + description)) throw new Error();
      pendingTaskDraft = { title: value.title, description };
    } catch { return { ok: false, error: 'The task draft needs a title of at most 500 characters and notes of at most 32000 characters.' }; }
    showPreparedTaskDraft();
    if (pendingTaskDraft) {
      notice('Task draft retained. Choose a connected account and task list, or refresh, to review it. Nothing has been created.');
      showNavigation(true);
      if (pageSurface && !accountId) accountPicker.focus();
      else listPicker.focus();
    }
    return { ok: true };
  }
  async function refresh(manual = false) {
    if (!active || busy || readPending) return;
    if (Date.now() < retryAt) { clearTimeout(timer); scheduleRefresh(); return; }
    if (manual) void discoverAccounts();
    if (pageSurface && !accountId) {
      notice('Choose a connected personal Microsoft account.');
      return;
    }
    clearTimeout(timer);
    readPending = true;
    const current = generation;
    disabled();
    if (manual || !snapshot) notice('Refreshing Microsoft To Do...');
    try {
      await load(current);
      if (active && current === generation) {
        const fresh = draft && snapshot.tasks.find(task => task.id === draft.task.id);
        if (manual && fresh && fresh.revision !== draft.task.revision) {
          const currentDraft = draft;
          confirmAction('This task changed elsewhere. Keep your draft and apply only your edited fields to the latest version?', () => {
            if (draft !== currentDraft) return;
            draft.task = fresh;
            renderEditorSteps();
          });
        }
        notice(listId ? `Auto-refresh every 5 minutes. Edits use ${transport}.` : 'Create a list in Microsoft To Do, then refresh.');
      }
    } catch (error) {
      if (active && current === generation) { stale = true; notice(error.message, true); }
    } finally {
      if (current === generation) {
        readPending = false;
        disabled();
        scheduleRefresh();
      }
    }
  }
  addForm.addEventListener('submit', event => {
    event.preventDefault();
    if (input.value.trim()) void mutate({ operation: 'create', listId, changes: { title: input.value } }, () => { input.value = ''; input.focus(); });
  });
  sort.addEventListener('change', () => { saveView(); renderTasks(); });
  function switchList(nextListId, confirmed = false) {
    if (!active || busy || readPending
        || !Array.from(listPicker.children).some(option => option.value === nextListId)) {
      listPicker.value = listId;
      return;
    }
    if (!confirmed && nextListId !== listId && hasDraftChanges()) {
      listPicker.value = listId;
      confirmAction('Discard unsaved task edits and switch lists?', () => switchList(nextListId, true));
      return;
    }
    showNavigation(false);
    if (nextListId === listId) return;
    closeEditor();
    generation++;
    for (const controller of controllers) controller.abort();
    listId = nextListId;
    expanded.clear();
    snapshot = null;
    stale = true;
    renderTasks();
    void refresh(true);
  }
  listPicker.addEventListener('change', () => switchList(listPicker.value));
  function switchAccount(next, fromPicker = false, confirmed = false) {
    if (typeof next !== 'string' || next && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(next)) return false;
    if (next === accountId) return true;
    if (busy || fromPicker && (!active || readPending || next && !accounts.some(account => account.id === next))) {
      accountPicker.value = accountId;
      return false;
    }
    if (!confirmed && (hasDraftChanges() || input.value.trim())) {
      accountPicker.value = accountId;
      if (fromPicker) confirmAction('Discard unsaved task edits and switch accounts? Already saved changes will remain.',
        () => switchAccount(next, true, true));
      return false;
    }
    closeEditor();
    generation++;
    accountDiscovery++;
    clearTimeout(timer);
    for (const controller of controllers) controller.abort();
    readPending = false;
    accountId = next;
    retryAt = 0;
    restoreView();
    snapshot = null;
    stale = true;
    expanded.clear();
    input.value = '';
    updated.textContent = '';
    listPicker.replaceChildren();
    listLinks.replaceChildren();
    navigation.hidden = true;
    listTitle.textContent = 'Your tasks';
    completed.open = false;
    renderTasks();
    renderAccounts();
    showNavigation(false);
    if (fromPicker) options.onConfig?.({ accountId });
    if (active) {
      if (pageSurface && !accountId) notice('Choose a connected personal Microsoft account.');
      else void refresh(true);
    }
    return true;
  }
  accountPicker.addEventListener('change', () => switchAccount(accountPicker.value, true));
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (panel.classList.contains('is-navigation-open')) {
      showNavigation(false);
      menu.focus();
    } else if (draft && !busy) closeEditor();
  });
  disabled();
  return {
    element: panel,
    prepareTaskDraft,
    getConfig() { return { accountId }; },
    configure(config = {}) {
      if (!config || typeof config !== 'object' || Array.isArray(config)
          || Object.keys(config).some(key => key !== 'accountId')) return false;
      return switchAccount(config.accountId ?? '');
    },
    start() {
      if (active) return;
      active = true;
      generation++;
      renderAccounts();
      void discoverAccounts();
      if (pageSurface && !accountId) notice('Choose a connected personal Microsoft account.');
      else void refresh();
    },
    stop() {
      active = false;
      if (confirmation.open) confirmation.close();
      generation++;
      accountDiscovery++;
      clearTimeout(timer);
      for (const controller of controllers) controller.abort();
      busy = false;
      readPending = false;
      stale = true;
      disabled();
    },
    clear() {
      this.stop();
      snapshot = null;
      listId = '';
      expanded.clear();
      input.value = '';
      pendingTaskDraft = null;
      closeEditor();
      listPicker.replaceChildren();
      listLinks.replaceChildren();
      accounts = [];
      accountPicker.replaceChildren();
      accountNavigation.hidden = true;
      accountStatus.textContent = '';
      showNavigation(false);
      listPicker.value = '';
      listPicker.disabled = true;
      navigation.hidden = true;
      listTitle.textContent = 'Your tasks';
      updated.textContent = '';
      activeList.replaceChildren();
      completedList.replaceChildren();
      completed.open = false;
      completedSummary.textContent = 'Completed (0)';
      notice('Sign in to load Microsoft To Do.');
    },
  };
}
