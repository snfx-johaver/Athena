import { widgetIcon, widgetIconButton } from './widgetIcons.js?v=4';

export function sortTodoTasks(tasks, sort) {
  return [...tasks].sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title)
    : sort === 'important' ? Number(b.important) - Number(a.important)
      : sort === 'due' ? (a.due?.dateTime || '9999').localeCompare(b.due?.dateTime || '9999') : 0);
}
export function createMicrosoftTodoWidget(options = {}) {
  const doc = options.document || document;
  const fetcher = options.fetch || ((url, init) => window.snfxCsrfFetch(url, init));
  const node = (tag, className = '', text = '') => {
    const element = doc.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const panel = node('section', 'frost-cc-panel frost-native-widget frost-todo-widget');
  const title = node('h2', 'frost-cc-title', 'Microsoft To Do');
  const body = node('div', 'frost-todo-content');
  const heading = node('div', 'frost-todo-heading');
  const mark = node('span', 'frost-todo-mark');
  mark.appendChild(widgetIcon('todo', doc));
  const listTitle = node('strong', '', 'Your tasks');
  heading.append(mark, listTitle);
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
  const message = node('p', 'frost-native-message', 'Connect Microsoft To Do in Admin > Widgets.');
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
  body.append(heading, navigation, toolbar, message, scroll, editor, addForm, updated);
  panel.append(title, body);
  let active = false;
  let generation = 0;
  let timer = null;
  let readPending = false;
  let busy = false;
  let stale = true;
  let listId = '';
  let snapshot = null;
  let draft = null;
  const expanded = new Set();
  const controllers = new Set();
  function notice(text, error = false) {
    message.textContent = text;
    message.dataset.state = error ? 'error' : 'ready';
  }
  function disabled() {
    for (const element of body.querySelectorAll('button, input, textarea, select')) {
      element.disabled = busy || readPending && element !== sort
        || stale && element !== refreshButton && element !== sort && !navigation.contains(element)
          && element.getAttribute('aria-label') !== 'Close task editor' && element.getAttribute('aria-label') !== 'Cancel task edits';
    }
    listPicker.disabled = busy || readPending || !active || !listPicker.children.length;
    refreshButton.disabled = busy || readPending || !active;
    panel.setAttribute('aria-busy', String(busy || readPending));
  }
  async function request(operation) {
    const controller = new AbortController();
    controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), 50000);
    try {
      const response = await fetcher('/api/frost/todo', { method: 'POST', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(operation), signal: controller.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Microsoft To Do request failed.');
      if (result.source !== 'microsoft-todo' || result.operation !== operation.operation) throw new Error('Invalid Microsoft To Do response.');
      return result;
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
    editor.replaceChildren();
    if (focus?.isConnected) focus.focus();
  }
  async function mutate(operation, after) {
    if (busy || readPending || stale || !active) return;
    busy = true;
    clearTimeout(timer);
    const current = generation;
    disabled();
    notice('Saving through OpenClaw...');
    let accepted = false;
    try {
      const result = await request(operation);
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
      notice('Saved to Microsoft To Do through OpenClaw.');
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
        if (active) timer = setTimeout(() => void refresh(), 30000);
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
  function openEditor(task, focus) {
    if (busy || stale) return;
    if (draft && !window.confirm('Discard unsaved task edits? Already saved subtask changes will remain.')) return;
    editor.replaceChildren();
    const header = node('div', 'frost-native-toolbar');
    header.append(node('strong', '', 'Edit task'), widgetIconButton('Close task editor', 'close', closeEditor, doc));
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
      if (title.input.value !== draft.originalTitle) changes.title = title.input.value;
      if (description.input.value !== draft.originalDescription) changes.description = description.input.value;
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
      void mutate(taskRequest(draft.task, 'update', changes), closeEditor);
    }, doc);
    save.classList.add('is-primary');
    const cancel = widgetIconButton('Cancel task edits', 'close', closeEditor, doc);
    const remove = widgetIconButton('Delete task', 'trash', () => {
      if (window.confirm('Permanently delete this task and its subtasks from Microsoft To Do?')) {
        void mutate(taskRequest(draft.task, 'delete'), closeEditor);
      }
    }, doc);
    remove.classList.add('is-danger');
    footer.append(save, cancel, remove);
    draft = { task, focus, title: title.input, description: description.input, steps,
      originalTitle: task.title, originalDescription: description.input.value, dueChanged: false };
    editor.append(header, title.wrapper, description.wrapper, due.wrapper, time.wrapper, dueTime.wrapper, steps, footer);
    renderEditorSteps();
    editor.hidden = false;
    title.input.focus();
    disabled();
  }
  function renderEditorSteps() {
    if (!draft) return;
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
        if (window.confirm('Permanently delete this subtask?')) void mutate(taskRequest(draft.task, 'checklist-delete', null, step));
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
    snapshot = result;
    listPicker.replaceChildren();
    for (const list of result.lists) {
      const option = node('option', '', list.title);
      option.value = list.id;
      listPicker.appendChild(option);
    }
    listPicker.value = listId;
    navigation.hidden = !result.lists.length;
    listTitle.textContent = result.lists.find(list => list.id === listId)?.title || 'No Microsoft To Do lists';
    updated.textContent = `Updated ${window.SNFXTime.time(result.checkedAt)}`;
    updated.dateTime = result.checkedAt;
    stale = !listId;
    renderTasks();
    disabled();
  }
  async function refresh(manual = false) {
    if (!active || busy || readPending) return;
    clearTimeout(timer);
    readPending = true;
    const current = generation;
    disabled();
    if (manual || !snapshot) notice('Refreshing Microsoft To Do...');
    try {
      await load(current);
      if (active && current === generation) {
        const fresh = draft && snapshot.tasks.find(task => task.id === draft.task.id);
        if (manual && fresh && fresh.revision !== draft.task.revision
            && window.confirm('This task changed elsewhere. Keep your draft and apply only your edited fields to the latest version?')) {
          draft.task = fresh;
          renderEditorSteps();
        }
        notice(listId ? 'Auto-refresh every 30 seconds. Edits use OpenClaw.' : 'Create a list in Microsoft To Do, then refresh.');
      }
    } catch (error) {
      if (active && current === generation) { stale = true; notice(error.message, true); }
    } finally {
      if (current === generation) {
        readPending = false;
        disabled();
        if (active) timer = setTimeout(() => void refresh(), 30000);
      }
    }
  }
  addForm.addEventListener('submit', event => {
    event.preventDefault();
    if (input.value.trim()) void mutate({ operation: 'create', listId, changes: { title: input.value } }, () => { input.value = ''; input.focus(); });
  });
  sort.addEventListener('change', renderTasks);
  listPicker.addEventListener('change', () => {
    const nextListId = listPicker.value;
    if (!active || busy || readPending || nextListId === listId
        || !Array.from(listPicker.children).some(option => option.value === nextListId)
        || draft && !window.confirm('Discard unsaved task edits and switch lists?')) {
      listPicker.value = listId;
      return;
    }
    closeEditor();
    generation++;
    for (const controller of controllers) controller.abort();
    listId = nextListId;
    expanded.clear();
    snapshot = null;
    stale = true;
    renderTasks();
    void refresh(true);
  });
  disabled();
  return {
    element: panel,
    start() { if (active) return; active = true; generation++; void refresh(); },
    stop() {
      active = false;
      generation++;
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
      closeEditor();
      listPicker.replaceChildren();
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
