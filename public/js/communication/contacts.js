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
    thenSort: '', thenDirection: 1, page: 1, pageSize: 20 };
  const controls = doc.createElement('div'), status = doc.createElement('p'), content = doc.createElement('div');
  const pagination = doc.createElement('nav');
  pagination.className = 'communication-contacts__pagination';
  pagination.setAttribute('aria-label', 'Contacts pages');
  pagination.hidden = true;
  controls.className = 'communication-contacts__toolbar';
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  element.append(controls, status, content, pagination);
  const node = (tag, text, parent) => {
    const result = doc.createElement(tag); if (text !== undefined) result.textContent = text;
    parent?.append(result); return result;
  };
  function button(label, parent, click) {
    const result = node('button', label, parent); result.type = 'button';
    result.addEventListener('click', click); return result;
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
  const previous = button('Previous', pagination, () => { state.page--; render(); });
  const pageStatus = node('span', '', pagination);
  pageStatus.setAttribute('role', 'status');
  pageStatus.setAttribute('aria-live', 'polite');
  const next = button('Next', pagination, () => { state.page++; render(); });
  previous.disabled = true; next.disabled = true;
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
    const overlay = node('div', undefined, element); overlay.className = 'communication-contacts__overlay';
    const panel = node('section', undefined, overlay); panel.className = 'communication-contacts__dialog';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', title);
    node('h2', title, panel);
    const close = button('Close', panel, closeDialog); close.setAttribute('aria-label', 'Close contact dialog');
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closeDialog(); }
      if (event.key === 'Tab') {
        const focusable = [...panel.querySelectorAll('button,input,select,textarea,a')].filter(item => !item.disabled && !item.closest('[hidden]'));
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    });
    dialog = overlay; close.focus();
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
    const pages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
    state.page = Math.max(1, Math.min(state.page, pages));
    const start = (state.page - 1) * state.pageSize, end = Math.min(start + state.pageSize, filtered.length);
    node('p', `Showing ${filtered.length ? start + 1 : 0}-${end} of ${filtered.length} matching contacts (${rows.length} loaded)`, content);
    if (!element.contains(pagination)) element.append(pagination);
    pagination.hidden = false;
    previous.disabled = state.page === 1; next.disabled = state.page === pages;
    pageStatus.textContent = `Page ${state.page} of ${pages}`;
    for (const key of ['sort', 'direction', 'thenSort', 'thenDirection']) {
      if (search[key]) search[key].value = String(state[key]);
    }
    const scroll = node('div', undefined, content); scroll.className = 'communication-contacts__table-scroll';
    const table = node('table', undefined, scroll), head = node('tr', undefined, node('thead', undefined, table));
    table.className = 'communication-contacts__table';
    for (const [key, title] of [['name', 'Name'], ['emails', 'Email'], ['phones', 'Phone'], ['company', 'Company'], ['jobTitle', 'Job title'], ['account', 'Account'], ['provider', 'Provider']]) {
      const cell = node('th', undefined, head); cell.scope = 'col';
      cell.setAttribute('aria-sort', state.sort === key ? state.direction === 1 ? 'ascending' : 'descending' : 'none');
      button(title, cell, () => {
        state.direction = state.sort === key ? -state.direction : 1; state.sort = key; state.page = 1; render();
      });
    }
    node('th', 'Actions', head).scope = 'col';
    const tbody = node('tbody', undefined, table);
    for (const row of filtered.slice(start, end)) {
      const tr = node('tr', undefined, tbody), data = row.contact.data;
      const currentWritable = !row.account.capabilities.requiresStrongEtag || !row.contact.revision.startsWith('W/');
      for (const text of [contactName(row.contact), data.emails?.map(item => item.value).join(', ') || '',
        data.phones?.map(item => item.value).join(', ') || '', data.company || '', data.jobTitle || '', row.account.label, row.account.provider]) node('td', text, tr);
      const actions = node('td', undefined, tr);
      button(row.account.capabilities.update && currentWritable ? 'Edit' : 'View', actions, () => openContact(row));
      if (row.account.capabilities.delete && currentWritable) button('Delete', actions, () => deleteContact(row));
      if (row.account.capabilities.moveSource && currentWritable && accounts.some(account => account.id !== row.account.id && account.capabilities.create)) {
        button('Move…', actions, () => transfer(row));
      }
    }
    if (!filtered.length) node('p', 'No contacts match the current filters.', content);
  }
  function toolbar() {
    controls.replaceChildren();
    const query = node('input'); query.type = 'search'; query.value = state.query;
    query.placeholder = 'Words, "phrase", -exclude, company:example';
    labelled('Search contacts', query, controls);
    query.addEventListener('input', () => { state.query = query.value; state.page = 1; render(); });
    search.field = select('Search field', [['', 'All fields'], ...Object.entries(CONTACT_FIELDS)
      .filter(([key]) => accounts.some(account => account.capabilities.fields.includes(key))).map(([key, value]) => [key, value[0]])],
      controls, () => { state.field = search.field.value; state.page = 1; render(); });
    search.provider = select('Provider', [['', 'All providers'], ...[...new Set(accounts.map(account => account.provider))].map(provider => [provider, provider])],
      controls, () => { state.provider = search.provider.value; state.page = 1; render(); });
    search.account = select('Account', [['', 'All accounts'], ...accounts.map(account => [account.id, account.label])],
      controls, () => { state.accountId = search.account.value; state.page = 1; render(); });
    search.field.value = state.field; search.provider.value = state.provider; search.account.value = state.accountId;
    search.pageSize = select('Items per page', [20, 50, 100, 150, 200].map(size => [String(size), String(size)]),
      controls, () => { state.pageSize = Number(search.pageSize.value); state.page = 1; render(); });
    search.pageSize.value = String(state.pageSize);
    const sorting = node('details', undefined, controls); sorting.className = 'communication-contacts__sorting';
    node('summary', 'Advanced sorting', sorting);
    const sortControls = node('div', undefined, sorting); sortControls.className = 'communication-contacts__sort-fields';
    const sortFields = [['name', 'Name'], ...Object.entries(CONTACT_FIELDS)
      .filter(([key]) => key !== 'displayName' && accounts.some(account => account.capabilities.fields.includes(key)))
      .map(([key, value]) => [key, value[0]]), ['account', 'Account'], ['provider', 'Provider']];
    const directions = [['1', 'Ascending (A-Z, 0-9)'], ['-1', 'Descending (Z-A, 9-0)']];
    search.sort = select('Sort by', sortFields, sortControls, () => {
      state.sort = search.sort.value; state.page = 1; render();
    });
    search.direction = select('Sort direction', directions, sortControls, () => {
      state.direction = Number(search.direction.value); state.page = 1; render();
    });
    search.thenSort = select('Then by', [['', 'None'], ...sortFields], sortControls, () => {
      state.thenSort = search.thenSort.value; state.page = 1; render();
    });
    search.thenDirection = select('Then direction', directions, sortControls, () => {
      state.thenDirection = Number(search.thenDirection.value); state.page = 1; render();
    });
    node('p', 'Missing values sort last. Use Then by to order contacts with the same primary value.', sorting);
    button('Refresh', controls, load);
    if (accounts.some(account => account.capabilities.create)) button('New contact', controls, () => newContact());
    if (typeof options.openAccounts === 'function') button('Manage connections', controls, options.openAccounts);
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
    } catch (error) { if (running && current === generation) status.textContent = error.message; }
  }
  function newContact() {
    const available = accounts.filter(account => account.capabilities.create);
    const panel = modal('New contact — choose account');
    const account = select('Destination account', available.map(item => [item.id, item.label]), panel);
    button('Continue', panel, () => editor(accounts.find(item => item.id === account.value), null));
  }
  async function openContact(row) {
    const panel = modal('Loading contact'), message = node('p', 'Reading current revision…', panel), opened = dialog;
    try {
      const result = await request({ operation: 'get', accountId: row.account.id, contactId: row.contact.id });
      if (!running || dialog !== opened) return;
      editor(row.account, result.contact);
    } catch (error) { if (dialog === opened) message.textContent = error.message; }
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
            if (caps.update || !contact) button('Remove', row, () => { items.splice(index, 1); renderSection(); });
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
    const save = button('Save', footer, async () => {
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
  function transfer(row) {
    const panel = modal('Move contact — destination'), opened = dialog;
    node('p', 'Move creates and verifies the destination before a fresh source check and source deletion. Google requires an additional explicit non-atomic deletion review.', panel);
    const dest = select('Destination', accounts.filter(account => account.id !== row.account.id && account.capabilities.create)
      .map(account => [account.id, account.label]), panel);
    const message = node('p', '', panel);
    const next = button('Review fields', panel, async () => {
      next.disabled = true;
      try {
        const plan = await request({ operation: 'transfer-plan', accountId: row.account.id, contactId: row.contact.id,
          expectedRevision: row.contact.revision, destinationId: dest.value });
        if (!running || dialog !== opened) return;
        transferReview(plan);
      } catch (error) { if (dialog === opened) { message.textContent = error.message; next.disabled = false; } }
    });
  }
  function transferReview(plan) {
    const panel = modal('Move contact — field mapping and confirmation'), opened = dialog, decisions = {};
    node('p', 'Every incompatible field must be mapped or explicitly discarded. The source remains if destination verification fails. Expired plans cannot be submitted.', panel);
    for (const issue of plan.issues) {
      const group = node('fieldset', undefined, panel); node('legend', issue.field, group);
      node('p', issue.reason, group);
      if (issue.value !== undefined) node('pre', typeof issue.value === 'string' ? issue.value : JSON.stringify(issue.value, null, 2), group);
      const choices = [['', 'Choose explicitly…'], ...(!issue.lossOnly ? plan.capabilities.fields
        .filter(field => !REPEATED.includes(field) && field !== 'birthday').map(field => [field, 'Map to ' + CONTACT_FIELDS[field][0]]) : []),
      ['discard', 'Discard this field — I acknowledge its loss']];
      const target = select('Action for ' + issue.field, choices, group);
      target.addEventListener('change', () => { decisions[issue.field] = target.value; });
    }
    let nonAtomicConsent;
    if (plan.nonAtomicSourceDeletion) {
      node('h3', 'Google source deletion is non-atomic', panel);
      node('p', plan.sourceDeletionWarning, panel);
      nonAtomicConsent = node('input'); nonAtomicConsent.type = 'checkbox';
      labelled('I have stopped concurrent edits and explicitly accept the remaining Google comparison-to-deletion race. Destination verification and source 404 cannot prove that no intervening edit was lost.', nonAtomicConsent, panel);
    }
    const consent = node('input'); consent.type = 'checkbox';
    labelled('I confirm moving this contact and deleting its source only after destination verification.', consent, panel);
    const message = node('p', '', panel); message.setAttribute('role', 'status');
    const commit = button('Move contact', panel, async () => {
      if (!consent.checked || plan.issues.some(issue => !decisions[issue.field])) {
        message.textContent = 'Choose an action for every field and confirm the move.'; return;
      }
      if (plan.nonAtomicSourceDeletion && !nonAtomicConsent.checked) {
        message.textContent = 'Review and explicitly acknowledge Google’s non-atomic source deletion before continuing.'; return;
      }
      commit.disabled = true;
      try {
        const result = await request({ operation: 'transfer-commit', planId: plan.planId, decisions,
          ...(plan.nonAtomicSourceDeletion ? { acknowledgeNonAtomicSourceDeletion: true } : {}) });
        if (!running) return;
        if (dialog === opened) receiptMessage(result, message);
        if (result.confirmed) {
          closeDialog(); await load();
          if (result.sourceDeletionWarning) status.textContent = 'Move destination and source absence were verified. ' + result.sourceDeletionWarning;
        }
      } catch (error) {
        const warning = `Move not confirmed. Do not repeat it. Request: ${plan.planId}. ${error.message}`;
        if (dialog === opened) message.textContent = warning;
        status.textContent = warning;
      }
    });
  }
  return {
    element,
    async start() { if (running) return; running = true; controller = new AbortController(); await load(); },
    stop() { running = false; generation++; controller?.abort(); closeDialog(); },
    clear() {
      running = false; generation++; controller?.abort(); rows = []; accounts = []; state.page = 1;
      closeDialog(); controls.replaceChildren(); content.replaceChildren(); pagination.remove(); status.textContent = '';
    },
  };
}
