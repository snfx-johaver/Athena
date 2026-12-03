import { widgetIconButton } from '../frost/widgetIcons.js?v=6';
import { enhanceFrostDialog } from '../frost/dialogWindow.js?v=3';
import { providerIcon } from './providerIcon.js?v=1';
import './contactsConfig.js?v=1';

const CONTACT_FIELDS = {
  displayName: ['Display name', 'Contact info'], givenName: ['First name', 'Contact info'],
  middleName: ['Middle name', 'Contact info'], familyName: ['Last name', 'Contact info'],
  prefix: ['Title', 'Contact info'], suffix: ['Suffix', 'Contact info'], nickname: ['Nickname', 'Contact info'],
  emails: ['Email addresses', 'Contact info'], phones: ['Phone numbers', 'Contact info'],
  company: ['Company', 'Work'], department: ['Department', 'Work'], jobTitle: ['Job title', 'Work'], office: ['Office', 'Work'],
  addresses: ['Addresses', 'Address'], birthday: ['Birthday (1604 for no year)', 'Other'], websites: ['Websites', 'Other'], notes: ['Notes', 'Notes'],
};
const REPEATED = ['emails', 'phones', 'addresses', 'websites'];
const meaningful = value => Array.isArray(value) ? value.length > 0 : Boolean(value);
const flatten = value => typeof value === 'string' ? value : Array.isArray(value)
  ? value.map(flatten).join(' ') : value ? Object.values(value).map(flatten).join(' ') : '';
const contactName = contact => contact.data.displayName
  || [contact.data.givenName, contact.data.familyName].filter(Boolean).join(' ')
  || contact.data.company || contact.data.emails?.[0]?.value || '(Unnamed contact)';

export function filterContacts(rows, { query = '', field = '', provider = '', accountId = '', sort = 'name', direction = 1,
  thenSort = '', thenDirection = 1 } = {}) {
  const terms = (query.match(/"[^"]*"|\S+/g) || []).map(term => term.replace(/^"|"$/g, '').toLocaleLowerCase());
  const filtered = rows.filter(row => (!provider || row.account.provider === provider) && (!accountId || row.account.id === accountId)
    && terms.every(term => {
      const negative = term.startsWith('-'), token = negative ? term.slice(1) : term;
      const colon = token.indexOf(':'), namedKey = colon > 0 ? Object.keys(CONTACT_FIELDS).find(key => key.toLowerCase() === token.slice(0, colon)) : '';
      const named = namedKey || field;
      const needle = named && colon > 0 ? token.slice(colon + 1) : token;
      const haystack = flatten(named ? row.contact.data[named] : row.contact.data).toLocaleLowerCase();
      const found = haystack.includes(needle);
      return negative ? !found : found;
    }));
  const value = (row, key) => (key === 'name' ? contactName(row.contact) : key === 'account' ? row.account.label
    : key === 'provider' ? row.account.provider : flatten(row.contact.data[key])).trim();
  const compare = (a, b, key, order) => {
    if (!key) return 0;
    const left = value(a, key), right = value(b, key);
    if (!left || !right) return left ? -1 : right ? 1 : 0;
    return order * left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
  };
  return filtered.sort((a, b) => compare(a, b, sort, direction) || compare(a, b, thenSort, thenDirection)
    || a.account.id.localeCompare(b.account.id) || a.contact.id.localeCompare(b.contact.id));
}

export function createContactsView(options = {}) {
  const doc = options.document || document, element = doc.createElement('section');
  element.className = 'communication-contacts';
  element.setAttribute('aria-label', 'Contacts');
  let running = false, generation = 0, controller, accounts = [], rows = [], dialog = null, returnFocus = null;
  const search = {}, state = { query: '', field: '', provider: '', accountId: '', sort: 'name', direction: 1,
    thenSort: '', thenDirection: 1 };
  const selected = new Set();
  const rowKey = row => JSON.stringify([row.account.id, row.contact.id]);
  const writable = row => !row.account.capabilities.requiresStrongEtag || !row.contact.revision.startsWith('W/');
  const { columns: columnCatalog, defaultColumns, validateContactsConfig } = globalThis.CommunicationContactsConfig;
  let config = { columns: defaultColumns(), savedLayouts: [], defaultLayoutId: '' }, savingLayout = false;
  const controls = doc.createElement('div'), status = doc.createElement('p'), content = doc.createElement('div');
  controls.className = 'communication-contacts__toolbar';
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  element.append(controls, status, content);
  const node = (tag, text, parent) => {
    const result = doc.createElement(tag); if (text !== undefined) result.textContent = text;
    parent?.append(result); return result;
  };
  function button(label, parent, click) {
    const result = node('button', label, parent); result.type = 'button';
    result.addEventListener('click', click); return result;
  }
  function iconButton(label, icon, parent, click) {
    const result = widgetIconButton(label, icon, click, doc);
    result.classList.add('communication-contacts__icon');
    parent?.append(result); return result;
  }
  function labelled(label, control, parent) {
    const wrapper = node('label', undefined, parent); node('span', label, wrapper); wrapper.append(control);
    return control;
  }
  function select(label, entries, parent, change) {
    const result = doc.createElement('select');
    for (const [value, title] of entries) { const opt = node('option', title); opt.value = value; result.append(opt); }
    labelled(label, result, parent);
    if (change) result.addEventListener('change', change);
    return result;
  }
  let bulkDelete, bulkMove, selectionStatus;
  function selectedRows() { return rows.filter(row => selected.has(rowKey(row))); }
  function updateSelection() {
    const chosen = selectedRows();
    if (!selectionStatus) return;
    selectionStatus.textContent = `${chosen.length} selected`;
    bulkDelete.disabled = !chosen.length || chosen.some(row => !row.account.capabilities.delete || !writable(row));
    bulkMove.disabled = !chosen.length || chosen.some(row => !row.account.capabilities.moveSource || !writable(row))
      || !accounts.some(account => account.capabilities.create && chosen.every(row => row.account.id !== account.id));
  }
  async function request(body) {
    if (options.request) return options.request(body, { signal: controller?.signal });
    const transport = options.fetch || window.snfxCsrfFetch;
    if (typeof transport !== 'function') throw new Error('Authenticated Contacts transport is unavailable.');
    const response = await transport(options.endpoint || '/api/communication/contacts', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: controller?.signal,
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.message || 'Contacts request was not confirmed.'), { code: result.code });
    return result;
  }
  function closeDialog() {
    dialog?.remove(); dialog = null;
    returnFocus?.focus(); returnFocus = null;
  }
  function modal(title) {
    closeDialog();
    returnFocus = doc.activeElement;
    const overlay = node('dialog', undefined, element); overlay.className = 'communication-contacts__overlay';
    const panel = node('section'); panel.className = 'communication-contacts__dialog';
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', title);
    const window = enhanceFrostDialog(overlay, { title, content: panel, close: closeDialog,
      closeLabel: 'Close contact dialog', document: doc });
    overlay.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closeDialog(); }
      if (event.key === 'Tab') {
        const focusable = [...overlay.querySelectorAll('button,input,select,textarea,a')].filter(item => !item.disabled && !item.closest('[hidden]'));
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    });
    dialog = overlay; window.show(); window.closeButton.focus();
    return panel;
  }
  function receiptMessage(result, target) {
    target.textContent = result.confirmed ? 'Verified with provider.' + (result.sourceDeletionWarning ? ' ' + result.sourceDeletionWarning : '')
      : `Not completed (${result.status}). Do not repeat this write. Source deletion is not confirmed. Request: ${result.requestId}`;
    if (!result.confirmed && result.sourceDeletionWarning) target.textContent += ' ' + result.sourceDeletionWarning;
    if (!result.confirmed) {
      status.textContent = target.textContent;
      button('Check existing request', target.parent || target.parentElement || element, async event => {
        const control = event.currentTarget; control.disabled = true;
        try {
          const current = await request({ operation: 'receipt', requestId: result.requestId });
          target.textContent = `${current.status}. Request: ${result.requestId}. No write was retried.${current.sourceDeletionWarning ? ' ' + current.sourceDeletionWarning : ''}`;
        } catch (error) { target.textContent = error.message; }
        finally { control.disabled = false; }
      });
    }
  }
  function render() {
    content.replaceChildren();
    const filtered = filterContacts(rows, state);
    node('p', `${filtered.length} matching contacts (${rows.length} loaded)`, content);
    for (const key of ['sort', 'direction', 'thenSort', 'thenDirection']) {
      if (search[key]) search[key].value = String(state[key]);
    }
    const scroll = node('div', undefined, content); scroll.className = 'communication-contacts__table-scroll';
    scroll.tabIndex = 0; scroll.setAttribute('aria-label', 'Contacts list');
    const letter = node('span', '', scroll); letter.className = 'communication-contacts__letter';
    letter.setAttribute('aria-hidden', 'true');
    const table = node('table', undefined, scroll), colgroup = node('colgroup', undefined, table);
    const total = config.columns.reduce((sum, item) => sum + item.width, 152);
    table.style.width = `max(100%, ${total}px)`;
    const head = node('tr', undefined, node('thead', undefined, table));
    table.className = 'communication-contacts__table';
    node('col', undefined, colgroup).style.width = '40px';
    const selectHead = node('th', undefined, head), selectAll = node('input', undefined, selectHead);
    selectAll.type = 'checkbox'; selectAll.setAttribute('aria-label', 'Select all matching contacts');
    selectAll.checked = filtered.length > 0 && filtered.every(row => selected.has(rowKey(row)));
    selectAll.addEventListener('change', () => {
      for (const row of filtered) selectAll.checked ? selected.add(rowKey(row)) : selected.delete(rowKey(row));
      for (const box of tbody.querySelectorAll('input')) box.checked = selected.has(box.dataset.key);
      updateSelection();
    });
    for (const column of config.columns) {
      const { key, width } = column, title = columnCatalog[key][0], col = node('col', undefined, colgroup);
      col.style.width = `${width}px`;
      const cell = node('th', undefined, head); cell.scope = 'col';
      cell.setAttribute('aria-sort', state.sort === key ? state.direction === 1 ? 'ascending' : 'descending' : 'none');
      button(title, cell, () => {
        state.direction = state.sort === key ? -state.direction : 1; state.sort = key; render();
      });
      const resize = node('span', undefined, cell); resize.className = 'communication-contacts__resize';
      resize.tabIndex = 0; resize.setAttribute('role', 'separator'); resize.setAttribute('aria-orientation', 'vertical');
      resize.setAttribute('aria-label', 'Resize ' + title); resize.setAttribute('aria-valuemin', '48');
      resize.setAttribute('aria-valuemax', '800'); resize.setAttribute('aria-valuenow', String(width));
      const setWidth = value => {
        column.width = Math.max(48, Math.min(800, Math.round(value)));
        col.style.width = `${column.width}px`;
        table.style.width = `max(100%, ${config.columns.reduce((sum, item) => sum + item.width, 152)}px)`;
        resize.setAttribute('aria-valuenow', String(column.width));
      };
      resize.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault(); setWidth(column.width + (event.key === 'ArrowRight' ? 16 : -16));
      });
      resize.addEventListener('pointerdown', event => {
        event.preventDefault(); resize.setPointerCapture(event.pointerId);
        const start = event.clientX, original = column.width;
        const move = next => setWidth(original + next.clientX - start);
        const end = () => {
          resize.removeEventListener('pointermove', move);
          resize.removeEventListener('pointerup', end); resize.removeEventListener('pointercancel', end);
        };
        resize.addEventListener('pointermove', move);
        resize.addEventListener('pointerup', end); resize.addEventListener('pointercancel', end);
      });
    }
    node('col', undefined, colgroup).style.width = '112px';
    node('th', 'Actions', head).scope = 'col';
    const tbody = node('tbody', undefined, table);
    let rendered = 0;
    function appendBatch() {
    for (const row of filtered.slice(rendered, rendered + 50)) {
      const tr = node('tr', undefined, tbody), data = row.contact.data;
      const currentWritable = writable(row);
      tr.dataset.letter = (contactName(row.contact).trim().charAt(0).toLocaleUpperCase() || '#');
      const checkbox = node('input', undefined, node('td', undefined, tr));
      checkbox.type = 'checkbox'; checkbox.dataset.key = rowKey(row); checkbox.checked = selected.has(rowKey(row));
      checkbox.setAttribute('aria-label', 'Select ' + contactName(row.contact) + ' from ' + row.account.label);
      checkbox.addEventListener('change', () => {
        checkbox.checked ? selected.add(rowKey(row)) : selected.delete(rowKey(row));
        selectAll.checked = filtered.length > 0 && filtered.every(item => selected.has(rowKey(item)));
        updateSelection();
      });
      for (const { key } of config.columns) {
        const text = key === 'name' ? contactName(row.contact) : key === 'account' ? row.account.label
          : key === 'provider' ? row.account.provider : ['emails', 'phones', 'websites'].includes(key)
            ? (data[key] || []).map(item => item.value).join(', ') : flatten(data[key]);
        const cell = node('td', undefined, tr); cell.title = text;
        const open = button('', cell, () => openContact(row, true));
        open.className = 'communication-contacts__cell';
        open.setAttribute('aria-label', `Open ${contactName(row.contact)}: ${columnCatalog[key][0]}${text ? ' ' + text : ''}`);
        if (key === 'provider') open.append(providerIcon(text, doc));
        else node('span', text, open);
      }
      const actions = node('td', undefined, tr);
      const group = node('div', undefined, actions); group.className = 'communication-contacts__actions';
      const editable = row.account.capabilities.update && currentWritable;
      iconButton(editable ? 'Edit' : 'View', editable ? 'edit' : 'eye', group, () => openContact(row));
      if (row.account.capabilities.delete && currentWritable) iconButton('Delete', 'trash', group, () => deleteContact(row));
      if (row.account.capabilities.moveSource && currentWritable && accounts.some(account => account.id !== row.account.id && account.capabilities.create)) {
        iconButton('Move…', 'compare', group, () => transfer(row));
      }
    }
    rendered = Math.min(rendered + 50, filtered.length);
    }
    appendBatch();
    letter.textContent = filtered.length ? (contactName(filtered[0].contact).trim().charAt(0).toLocaleUpperCase() || '#') : '';
    scroll.addEventListener('scroll', () => {
      if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 160 && rendered < filtered.length) appendBatch();
      const top = scroll.getBoundingClientRect().top;
      const visible = [...tbody.children].find(tr => tr.getBoundingClientRect().bottom > top + 32);
      if (visible) letter.textContent = visible.dataset.letter;
    });
    updateSelection();
    if (!filtered.length) node('p', 'No contacts match the current filters.', content);
  }
  function toolbar() {
    controls.replaceChildren();
    const query = node('input'); query.type = 'search'; query.value = state.query;
    query.placeholder = 'Words, "phrase", -exclude, company:example';
    labelled('Search contacts', query, controls);
    query.addEventListener('input', () => { state.query = query.value; render(); });
    search.field = select('Search field', [['', 'All fields'], ...Object.entries(CONTACT_FIELDS)
      .filter(([key]) => accounts.some(account => account.capabilities.fields.includes(key))).map(([key, value]) => [key, value[0]])],
      controls, () => { state.field = search.field.value; render(); });
    search.provider = select('Provider', [['', 'All providers'], ...[...new Set(accounts.map(account => account.provider))].map(provider => [provider, provider])],
      controls, () => { state.provider = search.provider.value; render(); });
    search.account = select('Account', [['', 'All accounts'], ...accounts.map(account => [account.id, account.label])],
      controls, () => { state.accountId = search.account.value; render(); });
    search.field.value = state.field; search.provider.value = state.provider; search.account.value = state.accountId;
    const sorting = node('details', undefined, controls); sorting.className = 'communication-contacts__sorting';
    node('summary', 'Advanced sorting', sorting);
    const sortControls = node('div', undefined, sorting); sortControls.className = 'communication-contacts__sort-fields';
    const sortFields = [['name', 'Name'], ...Object.entries(CONTACT_FIELDS)
      .filter(([key]) => key !== 'displayName' && accounts.some(account => account.capabilities.fields.includes(key)))
      .map(([key, value]) => [key, value[0]]), ['account', 'Account'], ['provider', 'Provider']];
    const directions = [['1', 'Ascending (A-Z, 0-9)'], ['-1', 'Descending (Z-A, 9-0)']];
    search.sort = select('Sort by', sortFields, sortControls, () => {
      state.sort = search.sort.value; render();
    });
    search.direction = select('Sort direction', directions, sortControls, () => {
      state.direction = Number(search.direction.value); render();
    });
    search.thenSort = select('Then by', [['', 'None'], ...sortFields], sortControls, () => {
      state.thenSort = search.thenSort.value; render();
    });
    search.thenDirection = select('Then direction', directions, sortControls, () => {
      state.thenDirection = Number(search.thenDirection.value); render();
    });
    node('p', 'Missing values sort last. Use Then by to order contacts with the same primary value.', sorting);
    iconButton('Refresh', 'refresh', controls, load);
    bulkDelete = iconButton('Delete selected contacts', 'trash', controls, () => deleteSelected());
    bulkMove = iconButton('Move selected contacts', 'compare', controls, () => transfer(selectedRows()));
    selectionStatus = node('span', '', controls);
    updateSelection();
    if (accounts.some(account => account.capabilities.create)) iconButton('New contact', 'plus', controls, () => newContact());
    iconButton('Columns and layouts', 'grid', controls, layoutEditor);
    if (typeof options.openAccounts === 'function') iconButton('Manage connections', 'connect', controls, options.openAccounts);
  }
  function layoutEditor() {
    const panel = modal('Contacts columns and layouts'), draft = structuredClone(config), opened = dialog;
    node('p', 'Drag a header edge or use its arrow keys to resize. Choose visible columns, their order and widths here. Save a named layout or make these columns your default.', panel);
    const choices = node('div', undefined, panel), message = node('p', '', panel);
    message.setAttribute('role', 'status');
    const renderChoices = () => {
      choices.replaceChildren();
      const ordered = [...draft.columns.map(item => item.key), ...Object.keys(columnCatalog).filter(key => !draft.columns.some(item => item.key === key))];
      ordered.forEach(key => {
        const row = node('div', undefined, choices); row.className = 'communication-contacts__column-choice';
        const enabled = node('input'); enabled.type = 'checkbox'; enabled.checked = draft.columns.some(item => item.key === key);
        enabled.disabled = key === 'name'; labelled(columnCatalog[key][0], enabled, row);
        enabled.addEventListener('change', () => {
          draft.columns = enabled.checked ? [...draft.columns, { key, width: columnCatalog[key][1] }] : draft.columns.filter(item => item.key !== key);
          renderChoices();
        });
        if (!enabled.checked) return;
        const index = draft.columns.findIndex(item => item.key === key), column = draft.columns[index];
        const width = node('input'); width.type = 'number'; width.min = '48'; width.max = '800'; width.value = String(column.width);
        width.setAttribute('aria-label', columnCatalog[key][0] + ' width in pixels'); row.append(width);
        width.addEventListener('input', () => { column.width = Number(width.value); });
        for (const [step, label, icon] of [[-1, 'earlier', 'previous'], [1, 'later', 'next']]) {
          const move = iconButton(`Move ${columnCatalog[key][0]} ${label}`, icon, row, () => {
            [draft.columns[index], draft.columns[index + step]] = [draft.columns[index + step], draft.columns[index]]; renderChoices();
          });
          move.disabled = index + step < 0 || index + step >= draft.columns.length;
        }
      });
    };
    renderChoices();
    const name = node('input'); name.maxLength = 48; labelled('Layout name', name, panel);
    const saved = select('Saved layouts', [['', 'Choose layout'], ...draft.savedLayouts.map(item => [item.id, item.name])], panel);
    iconButton('Apply saved layout', 'check', panel, () => {
      const chosen = draft.savedLayouts.find(item => item.id === saved.value);
      if (!chosen) { message.textContent = 'Choose a saved layout.'; return; }
      draft.columns = structuredClone(chosen.columns); renderChoices();
    });
    iconButton('Delete saved layout', 'trash', panel, () => {
      if (!saved.value) { message.textContent = 'Choose a saved layout.'; return; }
      draft.savedLayouts = draft.savedLayouts.filter(item => item.id !== saved.value);
      if (draft.defaultLayoutId === saved.value) draft.defaultLayoutId = '';
      saved.querySelectorAll('option').forEach(item => { if (item.value === saved.value) item.remove(); });
      saved.value = '';
    });
    const save = async mode => {
      if (savingLayout) return;
      try {
        if (mode === 'named') {
          if (!name.value.trim()) throw new Error('Enter a layout name.');
          const existing = draft.savedLayouts.find(item => item.name === name.value.trim());
          if (existing) existing.columns = structuredClone(draft.columns);
          else draft.savedLayouts.push({ id: 'contacts-' + (options.randomUUID || (() => globalThis.crypto.randomUUID()))(), name: name.value.trim(), columns: structuredClone(draft.columns) });
        }
        if (mode === 'default') draft.defaultLayoutId = '';
        const next = validateContactsConfig(draft);
        if (mode === 'apply') { config = next; render(); closeDialog(); return; }
        if (!options.onConfig) throw new Error('Account layout saving is unavailable on this surface.');
        savingLayout = true; message.textContent = 'Saving layout to your account…';
        if (await options.onConfig(next) !== true) throw new Error('Layout was not saved. Check the account settings notice, then reload before saving again.');
        if (!running || dialog !== opened) return;
        config = next; render(); closeDialog(); status.textContent = 'Contacts layout saved to your account.';
      } catch (error) { if (dialog === opened) message.textContent = error.message; }
      finally { savingLayout = false; }
    };
    const footer = node('div', undefined, panel); footer.className = 'communication-contacts__footer';
    button('Apply columns', footer, () => void save('apply'));
    iconButton('Save named layout', 'save', footer, () => void save('named'));
    button('Save as default', footer, () => void save('default'));
    button('Use selected layout by default', footer, () => {
      const chosen = draft.savedLayouts.find(item => item.id === saved.value);
      if (!chosen) { message.textContent = 'Choose a saved layout.'; return; }
      draft.columns = structuredClone(chosen.columns); draft.defaultLayoutId = chosen.id; void save('selected');
    });
  }
  async function load() {
    const current = ++generation;
    status.textContent = 'Loading contacts…';
    try {
      const result = await request({ operation: 'accounts' });
      if (!running || current !== generation) return;
      const nextAccounts = result.accounts, nextRows = [], failures = [];
      for (const account of nextAccounts) {
        let continuation = '', pages = 0; const seenTokens = new Set();
        try {
          do {
            const page = await request({ operation: 'list', accountId: account.id, ...(continuation ? { continuation } : {}) });
            if (!running || current !== generation) return;
            if (!Array.isArray(page.contacts)) throw new Error('Invalid contacts response.');
            nextRows.push(...page.contacts.map(contact => ({ account, contact })));
            continuation = page.continuation || '';
            if (continuation && (seenTokens.has(continuation) || ++pages > 100)) throw new Error('Contact list exceeded the bounded page limit; results are incomplete.');
            if (continuation) seenTokens.add(continuation);
          } while (continuation);
        } catch (error) {
          if (!running || current !== generation) return;
          failures.push(`${account.label}: ${error.message}`);
        }
      }
      accounts = nextAccounts; rows = nextRows;
      toolbar(); render();
      status.textContent = failures.length ? `Incomplete results. ${failures.join(' ')}` : `${rows.length} contacts loaded from ${accounts.length} connected accounts.`;
      return !failures.length;
    } catch (error) {
      if (running && current === generation) status.textContent = error.message;
      return false;
    }
  }
  function newContact() {
    const available = accounts.filter(account => account.capabilities.create);
    const panel = modal('New contact — choose account');
    const account = select('Destination account', available.map(item => [item.id, item.label]), panel);
    button('Continue', panel, () => editor(accounts.find(item => item.id === account.value), null));
  }
  async function openContact(row, viewOnly = false) {
    const panel = modal('Loading contact'), message = node('p', 'Reading current revision…', panel), opened = dialog;
    try {
      const result = await request({ operation: 'get', accountId: row.account.id, contactId: row.contact.id });
      if (!running || dialog !== opened) return;
      if (viewOnly) contactViewer(row.account, result.contact);
      else editor(row.account, result.contact);
    } catch (error) { if (dialog === opened) message.textContent = error.message; }
  }
  function contactViewer(account, contact) {
    const panel = modal('Contact — ' + contactName(contact));
    node('p', `${account.label} · ${account.provider}`, panel);
    const fields = node('dl', undefined, panel); fields.className = 'communication-contacts__viewer';
    for (const [key, value] of Object.entries(contact.data)) {
      if (!meaningful(value)) continue;
      node('dt', CONTACT_FIELDS[key]?.[0] || key, fields);
      const description = node('dd', undefined, fields);
      if (Array.isArray(value)) {
        for (const item of value) node('div', typeof item === 'object'
          ? Object.entries(item).filter(([, part]) => part).map(([name, part]) => `${name}: ${part}`).join(' · ')
          : String(item), description);
      } else description.textContent = typeof value === 'object' ? flatten(value) : String(value);
    }
    if (contact.extra?.length) node('p', 'Additional provider data (preserved but not exposed): ' + contact.extra.join(', '), panel);
    if (account.capabilities.update && (!account.capabilities.requiresStrongEtag || !contact.revision.startsWith('W/'))) {
      button('Edit contact', panel, () => editor(account, contact));
    }
  }
  function editor(account, contact) {
    const panel = modal((contact ? 'Contact — ' : 'New contact — ') + account.label), opened = dialog;
    const caps = { ...account.capabilities };
    if (contact && caps.requiresStrongEtag && contact.revision.startsWith('W/')) caps.update = false;
    const draft = JSON.parse(JSON.stringify(contact?.data || {})), original = JSON.parse(JSON.stringify(draft));
    node('p', `Provider: ${account.provider}. Only supported writable fields are shown.`, panel);
    if (contact?.extra?.length) node('p', `Additional provider data is preserved when untouched: ${contact.extra.join(', ')}`, panel);
    const nav = node('nav', undefined, panel), body = node('div', undefined, panel), footer = node('div', undefined, panel);
    nav.setAttribute('aria-label', 'Contact sections'); nav.className = 'communication-contacts__tabs';
    body.className = 'communication-contacts__fields'; footer.className = 'communication-contacts__footer';
    const message = node('p', '', footer); message.setAttribute('role', 'status');
    const sections = [...new Set(caps.fields.map(key => CONTACT_FIELDS[key]?.[1]).filter(Boolean))];
    let active = sections[0];
    function renderSection() {
      body.replaceChildren();
      for (const tab of nav.querySelectorAll('button')) tab.setAttribute('aria-pressed', String(tab.textContent === active));
      for (const key of caps.fields.filter(field => CONTACT_FIELDS[field]?.[1] === active)) {
        if (REPEATED.includes(key)) {
          const group = node('fieldset', undefined, body); node('legend', CONTACT_FIELDS[key][0], group);
          const items = draft[key] ||= [];
          items.forEach((item, index) => {
            const row = node('div', undefined, group); row.className = 'communication-contacts__repeated';
            const labelControl = caps.labels ? select('Type', caps.labels[key].map(label => [label, label || 'Email']), row)
              : node('input');
            if (!caps.labels) labelled('Label (home, work, etc.)', labelControl, row);
            labelControl.value = item.label || ''; labelControl.disabled = !caps.update && !!contact;
            labelControl.addEventListener('input', () => { item.label = labelControl.value; });
            labelControl.addEventListener('change', () => { item.label = labelControl.value; });
            for (const name of key === 'addresses' ? ['street', 'city', 'region', 'postalCode', 'country'] : ['value']) {
              const input = node('input'); input.value = item[name] || ''; input.disabled = !caps.update && !!contact;
              if (key === 'emails') input.type = 'email';
              if (key === 'phones') input.type = 'tel';
              labelled(name === 'value' ? 'Value' : name, input, row);
              input.addEventListener('input', () => { item[name] = input.value; });
            }
            if (caps.update || !contact) iconButton('Remove', 'trash', row, () => { items.splice(index, 1); renderSection(); });
          });
          if ((caps.update || !contact) && items.length < caps.limits[key]) button('Add ' + CONTACT_FIELDS[key][0].toLowerCase(), group, () => {
            items.push(key === 'addresses' ? { label: caps.labels?.[key]?.[0] || '', street: '', city: '', region: '', postalCode: '', country: '' }
              : { label: caps.labels?.[key]?.[0] || '', value: '' });
            renderSection();
          });
        } else {
          const input = node(key === 'notes' ? 'textarea' : 'input');
          input.value = draft[key] || ''; input.disabled = !caps.update && !!contact;
          if (key === 'birthday') input.type = 'date';
          if (key === 'notes') input.rows = 10;
          input.maxLength = key === 'notes' ? 32000 : 2000;
          labelled(CONTACT_FIELDS[key][0], input, body);
          input.addEventListener('input', () => { draft[key] = input.value; });
        }
      }
    }
    for (const section of sections) button(section, nav, () => { active = section; renderSection(); });
    renderSection();
    if (!contact && !caps.create || contact && !caps.update) return;
    let attempted = false;
    const save = iconButton('Save', 'save', footer, async () => {
      if (attempted) return;
      const data = Object.fromEntries(caps.fields.filter(key => contact
        ? JSON.stringify(draft[key] ?? (REPEATED.includes(key) ? [] : '')) !== JSON.stringify(original[key] ?? (REPEATED.includes(key) ? [] : ''))
        : meaningful(draft[key])).map(key => [key, draft[key]]));
      if (!Object.keys(data).length) { message.textContent = 'No changes to save.'; return; }
      attempted = true; save.disabled = true;
      const requestId = (options.randomUUID || (() => globalThis.crypto.randomUUID()))();
      message.textContent = `Sending once. Request: ${requestId}`;
      try {
        const result = await request({ operation: contact ? 'update' : 'create', accountId: account.id,
          requestId, data, ...(contact ? { contactId: contact.id, expectedRevision: contact.revision } : {}) });
        if (!running) return;
        if (dialog === opened) receiptMessage(result, message);
        else status.textContent = result.confirmed ? 'Contact saved and verified.' : `Contact write not completed. Request: ${requestId}. Do not repeat it.`;
        if (result.confirmed) { closeDialog(); await load(); }
      } catch (error) {
        if (!running) return;
        const warning = error.code === 'contacts-conflict'
          ? 'The contact changed. Draft retained; copy your edits before reloading the current contact.'
          : `Not confirmed. Do not retry. Check request ${requestId} and provider state. ${error.message}`;
        if (dialog === opened) {
          message.textContent = warning;
          if (error.code === 'contacts-conflict') button('Reload current contact', footer, () => openContact({ account, contact }));
        }
        status.textContent = warning;
      }
    });
  }
  function deleteContact(row) {
    const panel = modal('Delete contact'), opened = dialog;
    node('p', `Delete ${contactName(row.contact)} from ${row.account.label}? This cannot be undone.`, panel);
    const message = node('p', '', panel);
    const confirm = button('Delete permanently', panel, async () => {
      confirm.disabled = true;
      const requestId = (options.randomUUID || (() => globalThis.crypto.randomUUID()))();
      try {
        const result = await request({ operation: 'delete', accountId: row.account.id, contactId: row.contact.id,
          expectedRevision: row.contact.revision, requestId });
        if (!running) return;
        if (dialog === opened) receiptMessage(result, message);
        if (result.confirmed) { closeDialog(); await load(); }
      } catch (error) { if (dialog === opened) message.textContent = `Not confirmed. Do not retry. Request: ${requestId}. ${error.message}`; }
    });
  }
  function deleteSelected() {
    const chosen = selectedRows();
    if (!chosen.length || chosen.some(row => !row.account.capabilities.delete || !writable(row))) return;
    const panel = modal('Delete selected contacts'), opened = dialog;
    node('p', `Permanently delete ${chosen.length} selected contacts from their respective providers? This cannot be undone.`, panel);
    const message = node('p', '', panel); message.setAttribute('role', 'status');
    const confirm = button('Delete selected permanently', panel, async () => {
      confirm.disabled = true;
      let completed = 0;
      for (const row of chosen) {
        if (!running || dialog !== opened) break;
        const requestId = (options.randomUUID || (() => globalThis.crypto.randomUUID()))();
        try {
          const result = await request({ operation: 'delete', accountId: row.account.id, contactId: row.contact.id,
            expectedRevision: row.contact.revision, requestId });
          selected.delete(rowKey(row));
          if (!result.confirmed) {
            message.textContent = `${completed} deleted. ${contactName(row.contact)} was not confirmed. Do not retry; check request ${requestId}. Remaining contacts were not attempted.`;
            status.textContent = message.textContent; render(); return;
          }
          completed++;
          rows = rows.filter(item => rowKey(item) !== rowKey(row));
        } catch (error) {
          selected.delete(rowKey(row));
          message.textContent = `${completed} deleted. ${contactName(row.contact)} was not confirmed. Do not retry; check request ${requestId}. Remaining contacts were not attempted. ${error.message}`;
          status.textContent = message.textContent; render(); return;
        }
      }
      render();
      let refreshWarning = '';
      if (completed === chosen.length && running && dialog === opened) {
        closeDialog();
        if (!await load()) refreshWarning = ' Refresh: ' + status.textContent;
      }
      if (running) status.textContent = `${completed} of ${chosen.length} selected contacts deleted and verified.${refreshWarning}`;
    });
  }
  function transfer(input) {
    const chosen = Array.isArray(input) ? input : [input];
    if (!chosen.length) return;
    const panel = modal('Move contact — destination'), opened = dialog;
    node('p', 'Move creates and verifies the destination before a fresh source check and source deletion. Google requires an additional explicit non-atomic deletion review.', panel);
    if (chosen.length > 1) node('p', `${chosen.length} contacts selected. Each contact will be checked and moved separately.`, panel);
    const dest = select('Destination', accounts.filter(account => chosen.every(row => account.id !== row.account.id) && account.capabilities.create)
      .map(account => [account.id, account.label]), panel);
    const message = node('p', '', panel);
    const next = button('Review fields', panel, async () => {
      next.disabled = true;
      try {
        const plans = [];
        for (const row of chosen) {
          const plan = await request({ operation: 'transfer-plan', accountId: row.account.id, contactId: row.contact.id,
            expectedRevision: row.contact.revision, destinationId: dest.value });
          if (!running || dialog !== opened) return;
          plans.push({ row, plan });
        }
        transferReview(plans);
      } catch (error) { if (dialog === opened) { message.textContent = error.message; next.disabled = false; } }
    });
  }
  function transferReview(plans) {
    const panel = modal('Move contact — field mapping and confirmation'), opened = dialog;
    node('p', 'Every incompatible field must be mapped or explicitly discarded. The source remains if destination verification fails. Expired plans cannot be submitted.', panel);
    const decisions = plans.map(() => ({}));
    for (const [index, { row, plan }] of plans.entries()) {
    const card = node('section', undefined, panel); card.className = 'communication-contacts__mapping-card';
    node('h3', `${contactName(row.contact)} · ${row.account.label}`, card);
    if (!plan.issues.length) node('p', 'All supported fields map directly to the destination.', card);
    for (const issue of plan.issues) {
      const group = node('fieldset', undefined, card); group.className = 'communication-contacts__mapping';
      node('legend', CONTACT_FIELDS[issue.field]?.[0] || issue.field, group);
      node('p', issue.reason, group);
      if (issue.value !== undefined) node('pre', typeof issue.value === 'string' ? issue.value : JSON.stringify(issue.value, null, 2), group);
      const choices = [['', 'Choose explicitly…'], ...(!issue.lossOnly ? plan.capabilities.fields
        .filter(field => !REPEATED.includes(field) && field !== 'birthday').map(field => [field, 'Map to ' + CONTACT_FIELDS[field][0]]) : []),
      ['discard', 'Discard this field — I acknowledge its loss']];
      const target = select('Action for ' + issue.field, choices, group);
      target.addEventListener('change', () => { decisions[index][issue.field] = target.value; });
    }
    }
    let nonAtomicConsent;
    if (plans.some(({ plan }) => plan.nonAtomicSourceDeletion)) {
      node('h3', 'Google source deletion is non-atomic', panel);
      node('p', plans.find(({ plan }) => plan.nonAtomicSourceDeletion).plan.sourceDeletionWarning, panel);
      nonAtomicConsent = node('input'); nonAtomicConsent.type = 'checkbox';
      labelled('I have stopped concurrent edits and explicitly accept the remaining Google comparison-to-deletion race. Destination verification and source 404 cannot prove that no intervening edit was lost.', nonAtomicConsent, panel);
    }
    const consent = node('input'); consent.type = 'checkbox';
    labelled('I confirm moving the selected contact(s) and deleting each source only after destination verification.', consent, panel);
    const message = node('p', '', panel); message.setAttribute('role', 'status');
    const commit = button('Move contact', panel, async () => {
      if (!consent.checked || plans.some(({ plan }, index) => plan.issues.some(issue => !decisions[index][issue.field]))) {
        message.textContent = 'Choose an action for every field and confirm the move.'; return;
      }
      if (nonAtomicConsent && !nonAtomicConsent.checked) {
        message.textContent = 'Review and explicitly acknowledge Google’s non-atomic source deletion before continuing.'; return;
      }
      commit.disabled = true;
      let completed = 0, warning = '';
      for (const [index, { row, plan }] of plans.entries()) {
        if (!running || dialog !== opened) break;
        try {
          const result = await request({ operation: 'transfer-commit', planId: plan.planId, decisions: decisions[index],
            ...(plan.nonAtomicSourceDeletion ? { acknowledgeNonAtomicSourceDeletion: true } : {}) });
          if (!running) return;
          selected.delete(rowKey(row));
          if (!result.confirmed) {
            if (dialog === opened) receiptMessage(result, message);
            status.textContent = `${completed} moved. ${contactName(row.contact)} was not confirmed; remaining contacts were not attempted. Request: ${plan.planId}. Do not retry.`;
            render(); return;
          }
          completed++; warning = result.sourceDeletionWarning || warning;
          rows = rows.filter(item => rowKey(item) !== rowKey(row));
        } catch (error) {
          selected.delete(rowKey(row));
          const failure = `${completed} moved. Move not confirmed for ${contactName(row.contact)}. Do not repeat it. Request: ${plan.planId}. Remaining contacts were not attempted. ${error.message}`;
          if (dialog === opened) message.textContent = failure;
          status.textContent = failure; render(); return;
        }
      }
      render();
      let refreshWarning = '';
      if (completed === plans.length && running && dialog === opened) {
        closeDialog();
        if (!await load()) refreshWarning = ' Refresh: ' + status.textContent;
      }
      if (running) status.textContent = `${completed} of ${plans.length} contacts moved and verified.${warning ? ' ' + warning : ''}${refreshWarning}`;
    });
  }
  return {
    element,
    configure(value) {
      if (savingLayout || dialog) return false;
      config = value ? validateContactsConfig(value) : { columns: defaultColumns(), savedLayouts: [], defaultLayoutId: '' };
      const chosen = config.savedLayouts.find(item => item.id === config.defaultLayoutId);
      if (chosen) config.columns = structuredClone(chosen.columns);
      if (running) render();
      return true;
    },
    async start() { if (running) return; running = true; controller = new AbortController(); await load(); },
    stop() { running = false; generation++; controller?.abort(); closeDialog(); },
    clear() {
      running = false; generation++; controller?.abort(); rows = []; accounts = []; selected.clear();
      closeDialog(); controls.replaceChildren(); content.replaceChildren(); status.textContent = '';
    },
  };
}
