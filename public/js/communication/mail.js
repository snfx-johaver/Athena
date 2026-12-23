import { widgetIcon, widgetIconButton } from '../frost/widgetIcons.js?v=7';
import { enhanceFrostDialog } from '../frost/dialogWindow.js?v=4';
import { providerIcon } from './providerIcon.js?v=1';

const MAX_FILES = 2 * 1024 * 1024;
const decodedSize = value => value.length / 4 * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
const addresses = rows => (rows || []).map(row => row.address).filter(Boolean);
const displayAddresses = rows => (rows || []).map(row => row.name ? `${row.name} <${row.address}>` : row.address).join(', ');
const recipients = value => value.split(/[;,]/).map(row => row.trim()).filter(Boolean);
const MAIL_ICONS = {
  mail: 'M3 5h18v14H3Zm0 0 9 8 9-8',
  unread: 'M3 5h18v14H3Zm0 0 9 8 9-8M17 3h5v5',
  reply: 'm9 5-7 7 7 7M2 12h12a7 7 0 0 1 7 7',
  replyAll: 'm7 5-5 7 5 7m6-14-5 7 5 7M8 12h8a6 6 0 0 1 6 6',
  forward: 'm15 5 7 7-7 7M22 12H10a7 7 0 0 0-7 7',
  archive: 'M3 3h18v5H3Zm2 5v13h14V8M9 12h6',
  folder: 'M3 5h7l2 3h9v13H3Z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  attachment: 'm8 12 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9M6 14l8-8',
  flag: 'M5 22V3h14l-3 5 3 5H5',
  pin: 'm8 3 8 0-1 6 4 4v2h-6v7l-2-2v-5H5v-2l4-4Z',
  urgent: 'M12 3v12M12 20h.01',
  up: 'm6 15 6-6 6 6',
  columns: 'M3 4h18v16H3ZM9 4v16M15 4v16',
  color: 'M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 0-4h-1a2 2 0 0 1 0-4h3a5 5 0 0 0 0-10ZM7 9h.01M11 6h.01M16 7h.01',
};
const MAIL_COLUMNS = [
  { key: 'from', label: 'From', width: 135 }, { key: 'subject', label: 'Subject', width: 210 },
  { key: 'to', label: 'To', width: 135 }, { key: 'date', label: 'Received', width: 120 },
  { key: 'importance', label: 'Importance', width: 100 },
];

export function mailDateGroup(value, now = new Date()) {
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) return 'Undated';
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(day); yesterday.setDate(day.getDate() - 1);
  const week = new Date(day); week.setDate(day.getDate() - (day.getDay() + 6) % 7);
  const lastWeek = new Date(week); lastWeek.setDate(week.getDate() - 7);
  const month = new Date(day.getFullYear(), day.getMonth(), 1);
  const lastMonth = new Date(day.getFullYear(), day.getMonth() - 1, 1);
  if (date >= new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) return 'Future';
  if (date >= day) return 'Today';
  if (date >= yesterday) return 'Yesterday';
  if (date >= week) return 'This week';
  if (date >= lastWeek) return 'Last week';
  if (date >= month) return 'This month';
  if (date >= lastMonth) return 'Last month';
  return 'Older';
}

export function replyMailDraft(message, mode, self = '') {
  const omitSelf = rows => [...new Set(rows)].filter(value => value.toLowerCase() !== self.toLowerCase());
  const forward = mode === 'forward';
  return {
    mode, messageId: message.id,
    to: forward ? [] : omitSelf(addresses(message.replyTo?.length ? message.replyTo : message.from)
      .concat(mode === 'replyAll' ? addresses(message.to) : [])),
    cc: mode === 'replyAll' ? omitSelf(addresses(message.cc)) : [], bcc: [],
    subject: ((forward ? /^fwd?:/i : /^re:/i).test(message.subject) ? '' : forward ? 'Fwd: ' : 'Re: ') + (message.subject || ''),
    text: '\n\n' + (forward ? 'Forwarded message' : 'On ' + (message.date || '') + ', ' + displayAddresses(message.from) + ' wrote:')
      + '\n' + (message.text || '').slice(0, 60000).split('\n').map(line => '> ' + line).join('\n'),
    attachments: [],
    ...(!forward && /^<[^<>\s]+@[^<>\s]+>$/.test(message.internetMessageId || '') ? { inReplyTo: message.internetMessageId } : {}),
  };
}

export function createMailView(options = {}) {
  const doc = options.document || document;
  const fetcher = options.fetch || ((url, init) => window.snfxCsrfFetch(url, init));
  const endpoint = options.endpoint || '/api/communication/mail';
  let storage = options.storage;
  let storageError = false;
  if (!storage) {
    try { storage = doc.defaultView?.localStorage; }
    catch { storageError = true; }
  }
  const node = (tag, className = '', text = '') => {
    const element = doc.createElement(tag); element.className = className; element.textContent = text; return element;
  };
  const button = (label, action, icon) => {
    if (icon) {
      const control = widgetIconButton(label, icon, action, doc);
      if (MAIL_ICONS[icon]) control.querySelector('path').setAttribute('d', MAIL_ICONS[icon]);
      return control;
    }
    const element = node('button', '', label); element.type = 'button'; element.setAttribute('aria-label', label);
    element.addEventListener('click', action); return element;
  };
  const element = node('section', 'communication-mail');
  element.dataset.surface = options.surface === 'widget' ? 'widget' : 'page';
  element.setAttribute('aria-label', 'Email');
  const top = node('header', 'communication-mail-toolbar');
  const navigationButton = button('Accounts and folders', () => toggleFolders(!element.classList.contains('folders-open')), 'grid');
  navigationButton.setAttribute('aria-expanded', 'false');
  const composeButton = button('New mail', () => editDraft(), 'plus');
  const refreshButton = button('Refresh email', () => void run(async current => {
  knownFolders.clear(); await loadFolders(current); if (current()) await loadMessages(false, current);
  }), 'refresh');
  const searchForm = node('form', 'communication-mail-search');
  const search = node('input'); search.type = 'search'; search.placeholder = 'Search this folder'; search.maxLength = 500;
  search.setAttribute('aria-label', 'Search this folder');
  const searchButton = button('Search email', () => {}, 'search'); searchButton.type = 'submit';
  searchForm.append(search, searchButton);
  const unreadLabel = node('label', '', 'Unread only');
  const unread = node('input'); unread.type = 'checkbox'; unreadLabel.prepend(unread);
  const sort = node('select'); sort.setAttribute('aria-label', 'Sort email');
  for (const [value, label] of [['newest', 'Newest first'], ['oldest', 'Oldest first']]) {
    const option = node('option', '', label); option.value = value; sort.append(option);
  }
  const bulkDelete = button('Delete selected emails', () => bulkMove(trashFolder()), 'trash');
  const bulkArchive = button('Archive selected emails', () => bulkMove(archiveFolder()), 'archive');
  const bulkMoveButton = button('Move selected emails', () => chooseDestination('Move selected emails', destination => bulkMove(destination)), 'folder');
  const selectionCount = node('span', 'communication-mail-selection', '0 selected');
  const columnsButton = button('Mail list settings', () => showListSettings(), 'columns');
  top.append(navigationButton, composeButton, refreshButton, bulkDelete, bulkArchive, bulkMoveButton,
    selectionCount, searchForm, unreadLabel, sort, columnsButton);
  const status = node('p', 'communication-mail-status', 'Connect a personal email account in Communication settings.');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const content = node('div', 'communication-mail-layout');
  const sidebar = node('aside', 'communication-mail-folders');
  sidebar.setAttribute('aria-label', 'Accounts and folders');
  const closeFolders = button('Close folders', () => { toggleFolders(false); navigationButton.focus(); }, 'close');
  const accountPicker = node('select'); accountPicker.setAttribute('aria-label', 'Email account');
  const folderLinks = node('nav'); folderLinks.setAttribute('aria-label', 'Mail folders');
  const accountBrand = node('span', 'communication-mail-provider');
  sidebar.append(closeFolders, accountBrand, accountPicker, folderLinks);
  const newFolder = button('Create folder', () => folderEditor('folderCreate'), 'plus');
  newFolder.classList.add('communication-mail-new-folder');
  sidebar.append(newFolder);
  const listPane = node('section', 'communication-mail-list');
  listPane.setAttribute('aria-label', 'Messages');
  const folderTitle = node('h2', '', 'Inbox');
  const table = node('table'); table.setAttribute('aria-label', 'Messages');
  const head = node('thead'), headRow = node('tr');
  head.append(headRow);
  const colgroup = node('colgroup');
  const rows = node('tbody'); table.append(colgroup, head, rows);
  const more = button('Load more messages', () => void run(current => loadMessages(true, current)), 'down');
  more.hidden = true;
  listPane.append(folderTitle, table, more);
  const reading = node('section', 'communication-mail-reading');
  reading.setAttribute('aria-label', 'Reading pane');
  reading.append(node('p', '', 'Select a message to read.'));
  const backdrop = button('Close mail overlay', () => closeOverlay());
  backdrop.textContent = '';
  backdrop.classList.add('communication-mail-backdrop'); backdrop.hidden = true;
  content.append(sidebar, listPane, reading);
  const composer = node('dialog', 'communication-mail-compose');
  composer.setAttribute('role', 'dialog'); composer.setAttribute('aria-modal', 'true');
  composer.setAttribute('aria-label', 'Compose email'); composer.hidden = true;
  const composeBody = node('div');
  const composeWindow = enhanceFrostDialog(composer, { title: 'Compose email', content: composeBody,
    close: () => closeOverlay(), closeLabel: 'Close compose', document: doc });
  composer.addEventListener('cancel', event => { event.preventDefault(); closeOverlay(); });
  const popup = node('dialog', 'communication-mail-popup');
  popup.setAttribute('role', 'dialog'); popup.setAttribute('aria-modal', 'true'); popup.hidden = true;
  const popupBody = node('div');
  const popupWindow = enhanceFrostDialog(popup, { title: 'Mail settings', content: popupBody,
    close: closePopup, document: doc });
  popup.addEventListener('cancel', event => { event.preventDefault(); closePopup(); });
  const confirmation = node('dialog', 'communication-mail-confirm');
  confirmation.setAttribute('aria-label', 'Confirm mail action');
  const confirmationText = node('p');
  const confirmationActions = node('div', 'frost-dialog-actions');
  const cancelConfirmation = button('Cancel', () => finishConfirmation(false));
  const acceptConfirmation = button('Confirm', () => finishConfirmation(true));
  confirmationActions.append(cancelConfirmation, acceptConfirmation);
  confirmation.append(confirmationText, confirmationActions);
  element.append(top, status, content, backdrop, composer, popup, confirmation);

  let active = false, busy = false, generation = 0;
  let accounts = [], account = null, folderId = '', messages = [], nextCursor = null;
  const knownFolders = new Map();
  let selected = null, draftState = null, uncertain = false;
  let preferences = defaultPreferences(), sortKey = 'date', sortDirection = 'desc', popupAnchor = null;
  const checked = new Set(), collapsed = new Set();
  let lastChecked = null, resizeCleanup = null;
  const controllers = new Set();
  let resolveConfirmation = null;
  function finishConfirmation(accepted) {
    const resolve = resolveConfirmation;
    resolveConfirmation = null;
    if (confirmation.open) confirmation.close();
    resolve?.(accepted);
  }
  confirmation.addEventListener('cancel', event => { event.preventDefault(); finishConfirmation(false); });
  confirmation.addEventListener('close', () => finishConfirmation(false));
  async function confirmAction(text) {
    if (!active || resolveConfirmation) return false;
    const current = generation;
    let accepted;
    if (options.confirm) accepted = await options.confirm(text);
    else {
      confirmationText.textContent = text;
      accepted = await new Promise(resolve => {
        resolveConfirmation = resolve;
        confirmation.showModal();
        cancelConfirmation.focus();
      });
    }
    return accepted === true && active && current === generation && !busy;
  }
  const notice = (text, error = false) => { status.textContent = text; status.dataset.state = error ? 'error' : 'ready'; };
  const capabilities = () => account?.capabilities || {};
  function lock() {
    for (const input of element.querySelectorAll('button,input,textarea,select')) input.disabled = busy || !active;
    composeButton.disabled = busy || !active || !capabilities().send;
    accountPicker.disabled = busy || !active || !composer.hidden;
    search.disabled = busy || !active || !capabilities().search;
    searchButton.disabled = search.disabled;
    sort.hidden = !capabilities().sort;
    sort.disabled = busy || !active || Boolean(search.value.trim());
    unread.disabled = busy || !active || !account;
    bulkDelete.disabled = busy || !active || !checked.size || !capabilities().move || !trashFolder();
    bulkArchive.disabled = busy || !active || !checked.size || !capabilities().move || !archiveFolder();
    bulkMoveButton.disabled = busy || !active || !checked.size || !capabilities().move;
    newFolder.disabled = busy || !active || !capabilities().folderEdit;
    selectionCount.textContent = `${checked.size} selected`;
    element.setAttribute('aria-busy', String(busy));
  }
  function defaultPreferences() {
    return { columns: ['from', 'subject', 'date'], widths: {}, folders: {}, pins: [], groupDates: true, compact: true,
      readingPane: false, lastFolder: '', unread: false, sort: 'newest' };
  }
  function loadPreferences() {
    preferences = defaultPreferences();
    if (!storage) { if (storageError) notice('Browser storage is blocked; mail preferences apply for this view only.', true); return; }
    try {
      const saved = JSON.parse(storage.getItem('athena.mail.view.' + account.id) || 'null');
      if (saved && typeof saved === 'object') {
        preferences.columns = MAIL_COLUMNS.map(column => column.key).filter(key => key === 'subject' || saved.columns?.includes(key));
        for (const column of MAIL_COLUMNS) {
          const width = saved.widths?.[column.key];
          if (Number.isFinite(width)) preferences.widths[column.key] = Math.max(80, Math.min(800, width));
        }
        preferences.folders = saved.folders && typeof saved.folders === 'object' && !Array.isArray(saved.folders) ? saved.folders : {};
        preferences.pins = Array.isArray(saved.pins) ? saved.pins.filter(id => typeof id === 'string').slice(0, 1000) : [];
        preferences.groupDates = saved.groupDates !== false;
        preferences.compact = saved.compact !== false;
        preferences.readingPane = saved.readingPane === true;
        preferences.lastFolder = typeof saved.lastFolder === 'string' && saved.lastFolder.length <= 1024 ? saved.lastFolder : '';
        preferences.unread = saved.unread === true;
        preferences.sort = saved.sort === 'oldest' ? 'oldest' : 'newest';
      }
    } catch { notice('Saved mail preferences could not be read. Defaults are in use.', true); }
  }
  function savePreferences() {
    if (!storage) { notice('Mail preferences apply for this view only; browser storage is unavailable.', true); return; }
    try { storage.setItem('athena.mail.view.' + account.id, JSON.stringify(preferences)); }
    catch { notice('Mail preferences could not be saved in this browser.', true); }
  }
  function rememberAccount() {
    if (!storage) { notice('Mail account selection applies for this view only; browser storage is unavailable.', true); return; }
    try { storage.setItem('athena.mail.lastAccount', account.id); }
    catch { notice('Mail account selection could not be saved in this browser.', true); }
  }
  function restoreSelection() {
    folderId = preferences.lastFolder || (account.provider === 'microsoft' ? 'inbox' : 'INBOX');
    unread.checked = preferences.unread;
    sort.value = preferences.sort;
    sortKey = 'date'; sortDirection = sort.value === 'oldest' ? 'asc' : 'desc';
    folderTitle.textContent = preferences.lastFolder ? 'Selected folder' : 'Inbox';
  }
  function archiveFolder() {
    return account?.provider === 'microsoft' ? 'archive'
      : account?.provider !== 'apple' || [...knownFolders.values()].some(folder => folder.role === 'archive') ? 'ARCHIVE' : '';
  }
  function trashFolder() {
    return account?.provider === 'microsoft' ? 'deleteditems'
      : account?.provider !== 'apple' || [...knownFolders.values()].some(folder => folder.role === 'trash') ? 'TRASH' : '';
  }
  function closePopup() {
    if (popup.open) popup.close();
    popup.hidden = true; popupBody.replaceChildren(); element.classList.remove('has-mail-popup');
    backdrop.hidden = !element.classList.contains('reading-open') && composer.hidden;
    popupAnchor?.focus(); popupAnchor = null;
  }
  function showPopup(title, anchor, invitation = false) {
    popup.classList.toggle('communication-mail-invitation', invitation);
    popupAnchor = anchor || doc.activeElement;
    popupBody.replaceChildren();
    popup.setAttribute('aria-label', title); popup.hidden = false;
    popupWindow.setTitle(title);
    popupWindow.closeButton.setAttribute('aria-label', 'Close ' + title);
    popupWindow.closeButton.title = 'Close ' + title;
    element.classList.add('has-mail-popup'); backdrop.hidden = false;
    if (!popup.open) popupWindow.show();
    popupWindow.closeButton.focus();
  }
  function chooseDestination(title, action, exclude = '') {
    showPopup(title);
    const picker = node('select'); picker.setAttribute('aria-label', 'Destination folder');
    const empty = node('option', '', 'Choose destination folder'); empty.value = ''; picker.append(empty);
    for (const folder of knownFolders.values()) {
      if (folder.canMoveTo === false || folder.id === exclude || folder.id === folderId && !exclude) continue;
      const option = node('option', '', folder.name); option.value = folder.id; picker.append(option);
    }
    popupBody.append(picker, button('Move', () => {
      if (!picker.value) { notice('Choose a destination folder.', true); return; }
      const destination = picker.value; closePopup(); action(destination);
    }, 'folder'));
    popupBody.append(node('p', 'communication-mail-safety', 'Expand folders in the sidebar to load additional destinations.'));
    picker.focus();
  }
  function folderEditor(operation, folder) {
    showPopup(operation === 'folderCreate' ? 'Create folder' : 'Rename folder');
    const form = node('form'), name = node('input');
    name.setAttribute('aria-label', 'Folder name'); name.maxLength = 200;
    name.value = operation === 'folderRename' ? folder.name.split('/').at(-1) : '';
    const submit = button('Save folder', () => {}, 'check'); submit.type = 'submit';
    form.append(name, submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!name.value.trim()) { notice('Enter a folder name.', true); return; }
      const value = name.value.trim(); closePopup();
      void run(current => changeFolder({ operation, ...(folder ? { folderId: folder.id } : {}), name: value }, current));
    });
    popupBody.append(form); name.focus();
  }
  async function changeFolder(input, current) {
    const result = await accountRequest(input);
    if (!current()) return;
    if (folderId === input.folderId) {
      if (input.operation === 'folderDelete') {
        folderId = account.provider === 'microsoft' ? 'inbox' : 'INBOX'; folderTitle.textContent = 'Inbox';
      } else if (input.operation !== 'folderCreate') {
        folderId = result.folderId;
        if (input.name) folderTitle.textContent = input.name;
      }
      checked.clear(); selected = null; reading.replaceChildren(node('p', '', 'Select a message to read.'));
    }
    knownFolders.clear(); await loadFolders(current);
    if (current()) await loadMessages(false, current);
  }
  async function request(input) {
    const version = generation;
    const controller = new AbortController();
    controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      if (options.request) {
        const result = await options.request(input, { signal: controller.signal });
        if (!active || generation !== version) throw new Error('Email surface was closed.');
        if (result?.source !== 'communication-mail' || result.operation !== input.operation) throw new Error('Invalid email response.');
        return result;
      }
      const response = await fetcher(endpoint, { method: 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      const result = await response.json();
      if (!active || generation !== version) throw new Error('Email surface was closed.');
      if (!response.ok) throw Object.assign(new Error(result.message || 'Email request failed.'), { code: result.code });
      if (result.source !== 'communication-mail' || result.operation !== input.operation) throw new Error('Invalid email response.');
      return result;
    } finally { clearTimeout(timeout); controllers.delete(controller); }
  }
  const actionId = options.randomUUID || (() => {
    if (typeof globalThis.crypto?.randomUUID !== 'function') throw new Error('Secure action IDs are unavailable; refresh before retrying.');
    return globalThis.crypto.randomUUID();
  });
  const ledgerMutations = new Set(['saveDraft', 'mark', 'move', 'flag', 'folderCreate',
    'folderRename', 'folderMove', 'folderDelete', 'rsvp']);
  const accountRequest = input => request({ accountId: account.id, ...input,
    ...(ledgerMutations.has(input.operation) ? { actionId: input.actionId || actionId() } : {}) });
  async function run(work) {
    if (!active || busy) return;
    const version = generation;
    busy = true; lock();
    try { await work(() => active && generation === version); }
    catch (error) {
      if (active && generation === version) notice(error.message || 'Email operation unavailable.', true);
    } finally { if (generation === version) { busy = false; lock(); } }
  }
  function toggleFolders(open) {
    if (open) element.classList.remove('reading-open');
    element.classList.toggle('folders-open', open);
    navigationButton.setAttribute('aria-expanded', String(open));
    backdrop.hidden = !open && !element.classList.contains('reading-open') && composer.hidden;
  }
  async function closeOverlay() {
    if (busy) return;
    if (!popup.hidden) { closePopup(); return; }
    if (!composer.hidden && !await confirmAction('Close this unsent draft? Save it first to keep it.')) return;
    if (composer.open) composer.close();
    composer.hidden = true; composeBody.replaceChildren(); draftState = null;
    element.classList.remove('is-composing');
    element.classList.remove('reading-open'); toggleFolders(false); lock();
  }
  element.addEventListener('keydown', event => {
    if (confirmation.open) return;
    if (event.key === 'Escape') { event.preventDefault(); closeOverlay(); }
    if (event.key === 'Tab' && (!popup.hidden || !composer.hidden)) {
      const inputs = [...(popup.hidden ? composer : popup).querySelectorAll('button,input,textarea,select')].filter(input => !input.disabled && !input.closest('[hidden]'));
      if (!inputs.length) { event.preventDefault(); return; }
      if (event.shiftKey && doc.activeElement === inputs[0]) { event.preventDefault(); inputs[inputs.length - 1].focus(); }
      else if (!event.shiftKey && doc.activeElement === inputs[inputs.length - 1]) { event.preventDefault(); inputs[0].focus(); }
    }
  });

  function folderPreference(folder) {
    return Object.hasOwn(preferences.folders, folder.id) && preferences.folders[folder.id]
      && typeof preferences.folders[folder.id] === 'object' ? preferences.folders[folder.id] : {};
  }
  function styleFolder(folder, group, count) {
    const preference = folderPreference(folder);
    const colors = { blue: '#5c9ded', green: '#52b788', amber: '#dca23a', rose: '#df7997', violet: '#aa88df' };
    group.style.setProperty('--folder-color', colors[preference.color] || 'currentColor');
    group.classList.toggle('is-favorite', preference.favorite === true);
    const value = preference.count === 'total' ? folder.total : folder.unread;
    count.textContent = Number.isInteger(value) && value > 0 ? String(value) : '';
    count.title = preference.count === 'total' ? 'Total items' : 'Unread items';
  }
  function compareFolders(a, b) {
    const left = folderPreference(a), right = folderPreference(b);
    return Number(right.favorite === true) - Number(left.favorite === true)
      || (Number.isFinite(left.order) ? left.order : 10000) - (Number.isFinite(right.order) ? right.order : 10000);
  }
  function showFolderMenu(folder, group, count, anchor) {
    showPopup(folder.name, anchor);
    const counts = [];
    if (Number.isInteger(folder.total)) counts.push(`${folder.total} items`);
    if (Number.isInteger(folder.unread)) counts.push(`${folder.unread} unread`);
    if (counts.length) popupBody.append(node('p', 'communication-mail-safety', counts.join(' · ')));
    const actions = node('div', 'communication-mail-menu');
    const item = (label, icon, action) => {
      const control = button(label, action, icon); control.append(node('span', '', label)); actions.append(control);
    };
    if (capabilities().folderEdit) {
      item('Create subfolder', 'plus', () => folderEditor('folderCreate', folder));
      item('Rename folder', 'edit', () => folderEditor('folderRename', folder));
      if (capabilities().folderMove) item('Move folder', 'folder', () => chooseDestination('Move folder', destination => {
        void run(current => changeFolder({ operation: 'folderMove', folderId: folder.id, destination }, current));
      }, folder.id));
      item('Delete folder', 'trash', async () => {
        if (!await confirmAction(account.provider === 'google'
          ? `Delete label "${folder.name}"? Messages will remain in All mail.`
          : `Delete folder "${folder.name}" and its contents, including subfolders?`)) return;
        closePopup(); void run(current => changeFolder({ operation: 'folderDelete', folderId: folder.id }, current));
      });
    }
    if (capabilities().readState) item('Mark all as read', 'mail', async () => {
      if (!await confirmAction(`Mark all unread messages in "${folder.name}" as read?`)) return;
      closePopup(); void run(current => folderMessages(folder, 'mark', current));
    });
    if (capabilities().move && trashFolder() && folder.role !== 'trash' && !['TRASH', 'deleteditems'].includes(folder.id)) item('Empty folder to Trash', 'trash', async () => {
      if (!await confirmAction(`Move all messages in "${folder.name}" to Trash? This does not empty subfolders.`)) return;
      closePopup(); void run(current => folderMessages(folder, 'move', current));
    });
    const update = changes => {
      Object.defineProperty(preferences.folders, folder.id, { value: { ...folderPreference(folder), ...changes },
        enumerable: true, writable: true, configurable: true });
      savePreferences(); styleFolder(folder, group, count);
    };
    item(folderPreference(folder).favorite ? 'Remove from Favorites' : 'Add to Favorites', 'star', () => {
      update({ favorite: !folderPreference(folder).favorite }); closePopup();
      const parent = group.parentElement || group.parent;
      if (parent) {
        const siblings = [...parent.children].filter(child => child.classList.contains('communication-mail-folder'));
        siblings.sort((a, b) => compareFolders(knownFolders.get(a.dataset.folderId), knownFolders.get(b.dataset.folderId)));
        parent.replaceChildren(...siblings, ...[...parent.children].filter(child => !siblings.includes(child)));
      }
    });
    for (const [label, delta, icon] of [['Move up', -1, 'up'], ['Move down', 1, 'down']]) item(label, icon, () => {
      const parent = group.parentElement || group.parent;
      if (!parent) return;
      const siblings = [...parent.children].filter(child => child.classList.contains('communication-mail-folder'));
      const index = siblings.indexOf(group), next = index + delta;
      if (next < 0 || next >= siblings.length) { notice('This folder is already at the end of its group.'); return; }
      if (siblings[index].classList.contains('is-favorite') !== siblings[next].classList.contains('is-favorite')) {
        notice('Favorite folders stay above other folders. Change Favorites to move between groups.'); return;
      }
      [siblings[index], siblings[next]] = [siblings[next], siblings[index]];
      for (const [order, sibling] of siblings.entries()) {
        const id = sibling.dataset.folderId;
        Object.defineProperty(preferences.folders, id, { value: { ...folderPreference({ id }), order },
          enumerable: true, writable: true, configurable: true });
      }
      parent.replaceChildren(...siblings, ...[...parent.children].filter(child => !siblings.includes(child)));
      savePreferences(); closePopup();
    });
    popupBody.append(actions);
    const colorLabel = node('label', '', 'Folder color'), color = node('select');
    color.setAttribute('aria-label', 'Folder color');
    for (const value of ['default', 'blue', 'green', 'amber', 'rose', 'violet']) {
      const option = node('option', '', value); option.value = value; color.append(option);
    }
    color.value = folderPreference(folder).color || 'default';
    color.addEventListener('change', () => update({ color: color.value })); colorLabel.append(color);
    const countLabel = node('label', '', 'Folder count'), counter = node('select');
    counter.setAttribute('aria-label', 'Folder count');
    for (const [value, label] of [['unread', 'Unread items'], ['total', 'Total items']]) {
      const option = node('option', '', label); option.value = value; counter.append(option);
    }
    counter.value = folderPreference(folder).count || 'unread';
    counter.addEventListener('change', () => update({ count: counter.value })); countLabel.append(counter);
    popupBody.append(colorLabel, countLabel, node('p', 'communication-mail-safety', 'Colors, favorites and count display are saved in this browser. Counts appear when supplied by the provider.'));
  }
  async function folderMessages(folder, operation, current) {
    const found = [], seen = new Set();
    let cursor = null, pages = 0;
    do {
      if (++pages > 50) throw new Error('Folder exceeded the 50-page action limit. Use the provider application; no changes were made.');
      const result = await accountRequest({ operation: 'list', folderId: folder.id, query: '', unread: operation === 'mark', sort: 'newest',
        ...(cursor ? { cursor } : {}) });
      if (!current()) return;
      found.push(...result.messages);
      cursor = result.nextCursor;
      if (found.length > 500 || cursor && seen.has(cursor)) throw new Error('Folder exceeds the 500-message action limit or repeated a page. Use the provider application; no changes were made.');
      if (cursor) seen.add(cursor);
    } while (cursor);
    await changeMessages(found, operation, operation === 'mark' ? { unread: false } : { destination: trashFolder() }, current, folder.id);
    if (current()) { knownFolders.clear(); await loadFolders(current); await loadMessages(false, current); }
  }

  async function loadFolders(current = () => active, input = {}, target = folderLinks, ancestors = []) {
    if (ancestors.length > 20) throw new Error('Folder nesting exceeded the supported depth.');
    const result = await accountRequest({ operation: 'folders', ...input });
    if (!current()) return;
    if (!input.cursor) target.replaceChildren();
    const visited = new Set();
    const appendFolder = (folder, parent, lineage) => {
      if (lineage.length > 20 || lineage.includes(folder.id) || visited.has(folder.id)) throw new Error('Provider returned an invalid folder hierarchy.');
      visited.add(folder.id);
      knownFolders.set(folder.id, folder);
      const group = node('div', 'communication-mail-folder');
      group.dataset.folderId = folder.id;
      const open = button('', event => {
        event.preventDefault(); event.stopPropagation?.();
        void run(async check => {
          folderId = folder.id; folderTitle.textContent = folder.name; selected = null; checked.clear(); collapsed.clear();
          preferences.lastFolder = folder.id; savePreferences();
          search.value = ''; toggleFolders(false);
          reading.replaceChildren(node('p', '', 'Select a message to read.'));
          await loadMessages(false, check);
        });
      });
      const folderIcon = widgetIcon('circle', doc); folderIcon.querySelector('path').setAttribute('d', MAIL_ICONS.folder);
      open.prepend(folderIcon);
      open.append(node('span', 'communication-mail-folder-name', folder.name));
      const count = node('span', 'communication-mail-folder-count');
      open.append(count); styleFolder(folder, group, count);
      open.setAttribute('aria-label', 'Open folder ' + folder.name);
      open.title = folder.name;
      const menu = button('Folder options for ' + folder.name, event => {
        event.preventDefault(); event.stopPropagation?.(); showFolderMenu(folder, group, count, menu);
      }, 'more');
      menu.classList.add('communication-mail-folder-more');
      const line = node('div', 'communication-mail-folder-line'); line.append(open, menu);
      line.addEventListener('contextmenu', event => {
        event.preventDefault(); showFolderMenu(folder, group, count, menu);
      });
      const localChildren = result.folders.filter(item => item.parentId === folder.id);
      if (folder.childCount > 0 || localChildren.length) {
        const details = node('details'), summary = node('summary'), children = node('div', 'communication-mail-folder-children');
        summary.setAttribute('aria-label', 'Subfolders of ' + folder.name);
        summary.append(line); details.append(summary, children); group.append(details);
        let loaded = localChildren.length > 0;
        for (const child of localChildren.sort(compareFolders)) appendFolder(child, children, [...lineage, folder.id]);
        details.addEventListener('toggle', () => {
          if (!details.open || loaded || !active) return;
          if (busy) { details.open = false; return; }
          void run(async check => {
            try { await loadFolders(check, { folderId: folder.id }, children, [...lineage, folder.id]); loaded = check(); }
            catch (error) { details.open = false; throw error; }
          });
        });
      } else group.append(line);
      parent.append(group);
    };
    for (const folder of result.folders.filter(item => !item.parentId || !result.folders.some(parent => parent.id === item.parentId))
      .sort(compareFolders)) appendFolder(folder, target, ancestors);
    if (visited.size !== result.folders.length) throw new Error('Provider returned a circular folder hierarchy.');
    if (result.nextCursor) {
      const moreFolders = button('More folders', () => void run(async check => {
        await loadFolders(check, { ...input, cursor: result.nextCursor }, target, ancestors);
        if (check()) moreFolders.remove();
      }), 'down');
      target.append(moreFolders);
    }
  }
  async function loadMessages(append = false, current = () => active) {
    if (!account) return;
    const previousCursor = append ? nextCursor : null;
    const previousCount = append ? messages.length : 0;
    const result = await accountRequest({ operation: 'list', ...(folderId ? { folderId } : {}),
      query: search.value.trim(), unread: unread.checked === true, sort: search.value.trim() ? 'newest' : sort.value || 'newest',
      ...(append && nextCursor ? { cursor: nextCursor } : {}) });
    if (!current()) return;
    messages = append ? [...messages, ...result.messages.filter(row => !messages.some(item => item.id === row.id))] : result.messages;
    if (!append) { checked.clear(); lastChecked = null; listPane.scrollTop = 0; }
    nextCursor = result.nextCursor; more.hidden = !nextCursor;
    renderRows();
    lock();
    notice(messages.length ? `${messages.length} messages loaded${nextCursor ? ' · scroll for more' : ''}${sortKey !== 'date' ? ' · column sorting applies to loaded messages' : ''}.` : 'No messages in this result.');
    if (nextCursor && nextCursor !== previousCursor && messages.length > previousCount) {
      const cursor = nextCursor;
      setTimeout(() => {
        if (current() && !busy && nextCursor === cursor && listPane.clientHeight > 0
          && listPane.scrollHeight <= listPane.clientHeight + 1) {
          void run(check => loadMessages(true, check));
        }
      }, 0);
    }
  }
  listPane.addEventListener('scroll', () => {
    if (!busy && active && nextCursor && listPane.scrollTop + listPane.clientHeight >= listPane.scrollHeight - 160) {
      void run(current => loadMessages(true, current));
    }
  });
  function showListSettings() {
    showPopup('Mail list settings', columnsButton);
    for (const column of MAIL_COLUMNS) {
      const label = node('label', 'communication-mail-setting'), visible = node('input');
      visible.type = 'checkbox'; visible.checked = preferences.columns.includes(column.key);
      visible.setAttribute('aria-label', 'Show ' + column.label + ' column');
      const width = node('input'); width.type = 'number'; width.min = 80; width.max = 800; width.step = 10;
      width.value = String(preferences.widths[column.key] || column.width);
      width.setAttribute('aria-label', column.label + ' column width');
      visible.addEventListener('change', () => {
        if (column.key === 'subject') { visible.checked = true; notice('The Subject column is always visible.'); return; }
        preferences.columns = MAIL_COLUMNS.filter(item => item.key === column.key ? visible.checked : preferences.columns.includes(item.key)).map(item => item.key);
        savePreferences(); renderRows(); lock();
      });
      width.addEventListener('change', () => {
        const value = Number(width.value);
        if (!Number.isFinite(value) || value < 80 || value > 800) { notice('Column widths must be between 80 and 800 pixels.', true); return; }
        preferences.widths[column.key] = value; savePreferences(); renderRows(); lock();
      });
      label.append(visible, node('span', '', column.label), width); popupBody.append(label);
    }
    for (const [key, title] of [['groupDates', 'Group received dates'], ['compact', 'Compact rows'], ['readingPane', 'Show reading pane beside list']]) {
      const label = node('label', 'communication-mail-setting'), input = node('input'); input.type = 'checkbox';
      input.checked = preferences[key]; input.setAttribute('aria-label', title);
      input.addEventListener('change', () => { preferences[key] = input.checked; savePreferences(); renderRows(); lock(); });
      label.append(input, node('span', '', title)); popupBody.append(label);
    }
    popupBody.append(button('Reset mail list settings', () => {
      const { folders, pins } = preferences; preferences = { ...defaultPreferences(), folders, pins };
      savePreferences(); renderRows(); showListSettings(); lock();
    }, 'refresh'), node('p', 'communication-mail-safety',
      'Saved per account in this browser. Drag column dividers or focus one and use arrow keys. Sender, subject and importance sort loaded messages; Received uses provider order where supported. Pins are local to this browser.'));
  }
  function orderedMessages() {
    const value = (message, key) => key === 'from' || key === 'to' ? displayAddresses(message[key])
      : key === 'date' ? Date.parse(message.date) || 0 : key === 'importance' ? (message.importance === 'high' ? 2 : message.importance === 'low' ? 0 : 1)
        : message[key] || '';
    return [...messages].sort((a, b) => {
      const pins = Number(preferences.pins.includes(b.id)) - Number(preferences.pins.includes(a.id));
      if (pins) return pins;
      const left = value(a, sortKey), right = value(b, sortKey);
      return (typeof left === 'number' ? left - right : left.localeCompare(right, undefined, { sensitivity: 'base' }))
        * (sortDirection === 'asc' ? 1 : -1);
    });
  }
  function renderHeader(columns) {
    headRow.replaceChildren(); colgroup.replaceChildren();
    const column = width => { const col = node('col'); col.style.width = width + 'px'; colgroup.append(col); return col; };
    column(32);
    const selection = node('th'), all = node('input'); all.type = 'checkbox'; all.setAttribute('aria-label', 'Select all loaded emails');
    all.checked = messages.length > 0 && checked.size === messages.length; all.indeterminate = checked.size > 0 && checked.size < messages.length;
    all.addEventListener('change', () => { checked.clear(); if (all.checked) for (const message of messages) checked.add(message.id); renderRows(); lock(); });
    selection.append(all); headRow.append(selection);
    column(68); const statusHeader = node('th', '', 'Status'); statusHeader.setAttribute('scope', 'col'); headRow.append(statusHeader);
    for (const field of columns) {
      const col = column(preferences.widths[field.key] || field.width);
      const th = node('th'); th.setAttribute('scope', 'col');
      th.setAttribute('aria-sort', sortKey === field.key ? sortDirection === 'asc' ? 'ascending' : 'descending' : 'none');
      const order = button('Sort by ' + field.label, () => {
        sortDirection = sortKey === field.key ? sortDirection === 'asc' ? 'desc' : 'asc' : field.key === 'date' ? 'desc' : 'asc';
        sortKey = field.key;
        if (sortKey === 'date' && capabilities().sort && !search.value.trim()) {
          sort.value = sortDirection === 'asc' ? 'oldest' : 'newest';
          void run(current => loadMessages(false, current));
        } else {
          renderRows(); lock();
          notice(nextCursor ? 'Sorted loaded messages. Scroll to load more; this is not a whole-mailbox column sort.'
            : 'Messages sorted by ' + field.label + '.');
        }
      });
      order.textContent = '';
      order.append(node('span', '', field.label));
      if (sortKey === field.key) {
        const arrow = widgetIcon('down', doc);
        if (sortDirection === 'asc') arrow.querySelector('path').setAttribute('d', MAIL_ICONS.up);
        order.append(arrow);
      }
      const divider = node('span', 'communication-mail-column-divider'); divider.tabIndex = 0;
      divider.setAttribute('role', 'separator'); divider.setAttribute('aria-orientation', 'vertical');
      divider.setAttribute('aria-label', 'Resize ' + field.label + ' column'); divider.setAttribute('aria-valuemin', '80'); divider.setAttribute('aria-valuemax', '800');
      const width = () => preferences.widths[field.key] || field.width;
      divider.setAttribute('aria-valuenow', String(width()));
      const resize = value => {
        preferences.widths[field.key] = Math.round(Math.max(80, Math.min(800, value)));
        col.style.width = width() + 'px'; divider.setAttribute('aria-valuenow', String(width())); setTableWidth(columns);
      };
      divider.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault(); resize(width() + (event.key === 'ArrowRight' ? 10 : -10)); savePreferences();
      });
      divider.addEventListener('pointerdown', event => {
        if (event.button !== 0 || busy) return;
        event.preventDefault(); resizeCleanup?.();
        const start = event.clientX, original = width();
        divider.setPointerCapture?.(event.pointerId);
        const move = next => resize(original + next.clientX - start);
        const end = () => { resizeCleanup?.(); savePreferences(); };
        divider.addEventListener('pointermove', move); divider.addEventListener('pointerup', end); divider.addEventListener('pointercancel', end);
        resizeCleanup = () => {
          divider.removeEventListener('pointermove', move); divider.removeEventListener('pointerup', end); divider.removeEventListener('pointercancel', end);
          resizeCleanup = null;
        };
      });
      th.append(order, divider); headRow.append(th);
    }
    column(92); const actions = node('th', '', 'Actions'); actions.className = 'communication-mail-actions-header'; actions.setAttribute('scope', 'col'); headRow.append(actions);
    setTableWidth(columns);
  }
  function setTableWidth(columns) {
    table.style.width = (192 + columns.reduce((total, field) => total + (preferences.widths[field.key] || field.width), 0)) + 'px';
  }
  function renderRows() {
    const focused = doc.activeElement;
    const restoreLabel = rows.contains(focused) || headRow.contains(focused) ? focused.getAttribute('aria-label') : null;
    rows.replaceChildren();
    element.classList.toggle('mail-compact', preferences.compact);
    element.classList.toggle('mail-list-wide', !preferences.readingPane);
    const columns = MAIL_COLUMNS.filter(column => preferences.columns.includes(column.key));
    renderHeader(columns);
    const ordered = orderedMessages();
    let previousGroup = null;
    for (const message of ordered) {
      const pinned = preferences.pins.includes(message.id);
      const group = pinned ? 'Pinned' : sortKey === 'date' && preferences.groupDates ? mailDateGroup(message.date, options.now?.() || new Date()) : null;
      if (group && group !== previousGroup) {
        const section = node('tr', 'communication-mail-date-group'), cell = node('td');
        cell.colSpan = columns.length + 3;
        const toggle = button((collapsed.has(group) ? 'Expand ' : 'Collapse ') + group, () => {
          if (collapsed.has(group)) collapsed.delete(group); else collapsed.add(group);
          renderRows(); lock();
          rows.querySelector(`[aria-label="${collapsed.has(group) ? 'Expand ' : 'Collapse '}${group}"]`)?.focus();
        });
        toggle.textContent = '';
        toggle.setAttribute('aria-expanded', String(!collapsed.has(group)));
        toggle.append(widgetIcon(collapsed.has(group) ? 'next' : 'down', doc), node('span', '', group));
        cell.append(toggle); section.append(cell); rows.append(section);
      }
      previousGroup = group;
      if (group && collapsed.has(group)) continue;
      const row = node('tr', 'communication-mail-message' + (message.unread ? ' is-unread' : '') + (checked.has(message.id) ? ' is-checked' : ''));
      row.classList.toggle('is-current', selected?.id === message.id);
      const selection = node('td'), checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.checked = checked.has(message.id);
      checkbox.setAttribute('aria-label', 'Select email ' + message.id);
      checkbox.title = 'Select ' + (message.subject || '(No subject)');
      checkbox.addEventListener('click', event => {
        const start = ordered.findIndex(item => item.id === lastChecked), end = ordered.indexOf(message);
        const targets = event.shiftKey && start >= 0 ? ordered.slice(Math.min(start, end), Math.max(start, end) + 1) : [message];
        for (const target of targets) { if (checkbox.checked) checked.add(target.id); else checked.delete(target.id); }
        lastChecked = message.id; renderRows(); lock();
      });
      selection.append(checkbox);
      const flags = node('td', 'communication-mail-status-icons');
      const indicator = (label, icon, className = '') => {
        const badge = node('span', className); badge.title = label; badge.setAttribute('role', 'img'); badge.setAttribute('aria-label', label);
        const svg = widgetIcon(icon, doc); if (MAIL_ICONS[icon]) svg.querySelector('path').setAttribute('d', MAIL_ICONS[icon]);
        badge.append(svg); flags.append(badge);
      };
      if (message.unread) indicator('Unread', 'unread');
      if (message.importance === 'high') indicator('High importance', 'urgent', 'is-urgent');
      if (message.hasAttachments) indicator('Has attachments', 'attachment');
      if (message.replied) indicator('Replied', 'reply');
      if (message.forwarded) indicator('Forwarded', 'forward');
      if (['private', 'confidential'].includes(message.sensitivity)) indicator(message.sensitivity === 'private' ? 'Private' : 'Confidential', 'lock');
      if (message.draftId) indicator('Draft', 'edit');
      if (message.invitation) indicator('Meeting invitation', 'calendar');
      const open = button(message.subject || '(No subject)', () => void run(async current => {
        const result = await accountRequest({ operation: 'read', messageId: message.id,
          ...(folderId ? { folderId } : {}), ...(message.draftId ? { draftId: message.draftId } : {}) });
        if (!current()) return;
        selected = result.message; renderMessage(); renderRows(); element.classList.add('reading-open'); backdrop.hidden = false;
      }));
      open.title = message.subject || '(No subject)';
      row.append(selection, flags);
      for (const field of columns) {
        const cell = node('td');
        if (field.key === 'subject') {
          const subject = node('div', 'communication-mail-subject'); subject.append(open);
          if (message.invitation && capabilities().invitation) {
            const rsvp = button('RSVP ' + (message.subject || '(No subject)'), event => { void showInvitation(message, event.currentTarget); });
            rsvp.textContent = 'RSVP'; subject.append(rsvp);
          }
          cell.append(subject);
        } else cell.textContent = field.key === 'from' || field.key === 'to' ? displayAddresses(message[field.key])
          : field.key === 'date' ? message.date && Number.isFinite(Date.parse(message.date)) ? new Date(message.date).toLocaleString([], {
            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '' : message.importance || 'normal';
        cell.title = field.key === 'date' && message.date ? new Date(message.date).toLocaleString() : cell.textContent;
        row.append(cell);
      }
      const actions = node('td', 'communication-mail-row-actions');
      const pin = button((pinned ? 'Unpin ' : 'Pin ') + message.id, () => {
        if (pinned) preferences.pins = preferences.pins.filter(id => id !== message.id);
        else preferences.pins = [...preferences.pins, message.id].slice(-1000);
        savePreferences(); renderRows(); lock();
      }, 'pin');
      pin.setAttribute('aria-pressed', String(pinned)); pin.title = (pinned ? 'Unpin' : 'Pin') + ' in this browser';
      actions.append(pin);
      if (capabilities().flag) {
        const flag = button((message.flagged ? 'Unflag ' : 'Flag ') + message.id, () => void run(async current => {
          await changeMessages([message], 'flag', { flagged: !message.flagged }, current); if (current()) { renderRows(); lock(); }
        }), 'flag');
        flag.setAttribute('aria-pressed', String(message.flagged === true)); flag.title = message.flagged ? 'Remove flag / star' : 'Flag / star';
        actions.append(flag);
      }
      if (capabilities().move && trashFolder()) actions.append(button('Delete ' + message.id, async () => {
        if (!await confirmAction('Move this message to Trash?')) return;
        void run(async current => { await changeMessages([message], 'move', { destination: trashFolder() }, current); });
      }, 'trash'));
      row.append(actions);
      rows.append(row);
    }
    if (restoreLabel) [...element.querySelectorAll('button,input,span')].find(input => input.getAttribute('aria-label') === restoreLabel)?.focus();
  }
  async function changeMessages(targets, operation, extra, current, sourceFolder = folderId) {
    let completed = 0;
    for (const message of targets) {
      if (!current()) return;
      try {
        const receipt = await accountRequest({ operation, messageId: message.id, ...(sourceFolder ? { folderId: sourceFolder } : {}), ...extra });
        if (receipt.accepted !== true) throw new Error('Provider did not confirm the change.');
      } catch (error) {
        if (current()) { renderRows(); lock(); }
        throw new Error(`${completed} of ${targets.length} changes confirmed. The next change was not confirmed; check your provider before retrying. ${error.message}`);
      }
      if (!current()) return;
      completed++;
      checked.delete(message.id);
      if (operation === 'move') {
        messages = messages.filter(item => item.id !== message.id);
        if (selected?.id === message.id) { selected = null; reading.replaceChildren(node('p', '', 'Message moved.')); }
      } else {
        Object.assign(message, extra);
        if (selected?.id === message.id) { Object.assign(selected, extra); renderMessage(); }
      }
      notice(`${completed} of ${targets.length} changed.`);
    }
    if (current()) { renderRows(); lock(); notice(`${completed} ${completed === 1 ? 'message' : 'messages'} changed.`); }
  }
  async function bulkMove(destination) {
    if (!destination || !checked.size) return;
    const targets = messages.filter(message => checked.has(message.id));
    if (!await confirmAction(`Move ${targets.length} selected emails ${destination === trashFolder() ? 'to Trash' : destination === archiveFolder() ? 'to Archive' : 'to the selected folder'}?`)) return;
    void run(current => changeMessages(targets, 'move', { destination }, current));
  }
  async function showInvitation(message, anchor) {
    await run(async current => {
      const result = await accountRequest({ operation: 'invitation', messageId: message.id });
      if (!current()) return;
      const invitation = result.invitation;
      showPopup('RSVP · ' + invitation.subject, anchor, true);
      popupBody.append(node('p', '', new Date(invitation.start).toLocaleString() + ' – ' + new Date(invitation.end).toLocaleTimeString()),
        node('p', '', invitation.location), node('p', 'communication-mail-safety', 'Response: ' + invitation.response));
      const agenda = node('div', 'communication-mail-agenda');
      agenda.append(node('h4', '', 'Agenda · ' + new Date(invitation.start).toLocaleDateString()));
      const start = Date.parse(invitation.start), end = Date.parse(invitation.end);
      const dayStart = new Date(invitation.start); dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(dayStart); dayEnd.setDate(dayStart.getDate() + 1);
      const events = invitation.agenda.filter(event => Date.parse(event.start) < dayEnd.getTime() && Date.parse(event.end) > dayStart.getTime());
      for (const event of events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
        const overlap = event.id !== invitation.id && event.showAs !== 'free' && Date.parse(event.start) < end && Date.parse(event.end) > start;
        const item = node('div', 'communication-mail-agenda-event' + (overlap ? ' is-conflict' : '') + (event.id === invitation.id ? ' is-invitation' : ''));
        item.append(node('time', '', event.allDay ? 'All day' : new Date(event.start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          + ' – ' + new Date(event.end).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
        node('span', '', event.subject), node('small', '', overlap ? 'Overlaps this invitation' : ''));
        agenda.append(item);
      }
      if (!events.length) agenda.append(node('p', '', 'No events on your default calendar for this day.'));
      popupBody.append(agenda);
      if (invitation.canRespond && capabilities().rsvp) {
        const actions = node('div', 'communication-mail-actions');
        for (const [response, label, icon] of [['accept', 'Accept', 'check'], ['tentativelyAccept', 'Tentative', 'clock'], ['decline', 'Decline', 'close']]) {
          const control = button(label, async () => {
            if (!await confirmAction(`${label} "${invitation.subject}" and notify the organizer?`)) return;
            closePopup(); void run(async check => {
              await accountRequest({ operation: 'rsvp', messageId: message.id, response, revision: invitation.revision, confirmed: true,
                actionId: (options.randomUUID || (() => globalThis.crypto.randomUUID()))() });
              if (check()) notice('Meeting response accepted by the provider.');
            });
          }, icon);
          control.append(node('span', '', label)); actions.append(control);
        }
        popupBody.append(actions);
      }
      popupBody.append(node('p', 'communication-mail-safety', 'Default calendar only. Calendar access must be enabled for this account. Responses notify the organizer and are never retried automatically.'));
    });
  }
  async function mutate(operation, extra = {}) {
    if (!selected) return;
    const id = selected.id;
    await accountRequest({ operation, messageId: id, ...(folderId ? { folderId } : {}), ...extra });
    if (!active) return;
    if (operation === 'mark') { selected.unread = extra.unread; renderMessage(); }
    else { selected = null; reading.replaceChildren(node('p', '', 'Message moved.')); element.classList.remove('reading-open'); }
    await loadMessages();
  }
  async function download(file) {
    const result = await accountRequest({ operation: 'attachment', messageId: selected.id, attachmentId: file.id,
      ...(folderId ? { folderId } : {}) });
    if (!active) return;
    if (options.downloadAttachment) return options.downloadAttachment({ ...result.attachment, name: file.name });
    const bytes = Uint8Array.from(atob(result.attachment.content), character => character.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const link = node('a'); link.href = url; link.download = file.name.replace(/[\\/\u0000-\u001f]/g, '_');
    doc.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function renderMessage() {
    reading.replaceChildren();
    const toolbar = node('div', 'communication-mail-actions');
    toolbar.append(button('Close message', () => { element.classList.remove('reading-open'); backdrop.hidden = true; }, 'close'));
    if (capabilities().send) for (const [mode, label] of [['reply', 'Reply'], ['replyAll', 'Reply all'], ['forward', 'Forward']]) {
      toolbar.append(button(label, () => editDraft({ ...replyMailDraft(selected, mode, account.address || ''),
        ...(folderId ? { folderId } : {}) }), mode));
    }
    if (capabilities().readState) toolbar.append(button(selected.unread ? 'Mark read' : 'Mark unread', () => void run(() =>
      mutate('mark', { unread: !selected.unread })), selected.unread ? 'mail' : 'unread'));
    if (capabilities().move) {
      if (account.provider !== 'apple' || [...knownFolders.values()].some(folder => folder.role === 'archive')) {
        toolbar.append(button('Archive', () => void run(() => mutate('move', { destination: account.provider === 'microsoft' ? 'archive' : 'ARCHIVE' })), 'archive'));
      }
      if (account.provider !== 'apple' || [...knownFolders.values()].some(folder => folder.role === 'trash')) toolbar.append(button('Move to trash', async () => {
        const message = selected;
        if (await confirmAction('Move this message to Trash?') && selected === message) void run(() => mutate('move', { destination: account.provider === 'microsoft' ? 'deleteditems' : 'TRASH' }));
      }, 'trash'));
      const destination = node('select'); destination.setAttribute('aria-label', 'Destination folder');
      const empty = node('option', '', 'Choose destination folder'); empty.value = ''; destination.append(empty);
      for (const folder of knownFolders.values()) {
        if (folder.canMoveTo === false) continue;
        const option = node('option', '', folder.name); option.value = folder.id; destination.append(option);
      }
      const move = button('Move to folder', () => { if (destination.value) void run(() => mutate('move', { destination: destination.value })); }, 'compare');
      toolbar.append(destination, move);
    }
    reading.append(toolbar, node('h3', '', selected.subject || '(No subject)'),
      node('p', '', 'From: ' + displayAddresses(selected.from)), node('p', '', 'To: ' + displayAddresses(selected.to)));
    if (selected.cc?.length) reading.append(node('p', '', 'Cc: ' + displayAddresses(selected.cc)));
    if (selected.date) reading.append(node('p', '', 'Received: ' + new Date(selected.date).toLocaleString()));
    if (selected.invitation && capabilities().invitation) reading.append(button('RSVP ' + (selected.subject || '(No subject)'), event => {
      void showInvitation(selected, event.currentTarget);
    }));
    if (selected.invitation && !capabilities().invitation) reading.append(node('p', 'communication-mail-safety',
      'Enable Calendar access for this Microsoft account to preview your agenda and respond here.'));
    reading.append(node('p', 'communication-mail-safety', selected.html
      ? 'Formatted reading. Scripts, forms, external images and tracking content are blocked.'
      : 'Plain-text message. Scripts, forms, external images and tracking content are blocked.'));
    if (selected.html) {
      const frame = node('iframe', 'communication-mail-rich');
      frame.title = 'Formatted email message'; frame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.srcdoc = '<!doctype html><html><head><meta charset="utf-8">'
        + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'none\'; base-uri \'none\'; form-action \'none\'">'
        + '<style>body{font:16px/1.5 system-ui,sans-serif;color:#202124;background:#fff;margin:16px;overflow-wrap:anywhere}table{max-width:100%;border-collapse:collapse}td,th{padding:4px}pre{white-space:pre-wrap}a{color:#1558b0}</style></head><body>'
        + selected.html + '</body></html>';
      reading.append(frame);
    } else reading.append(node('pre', 'communication-mail-body', selected.text || '(No text content)'));
    for (const file of selected.attachments || []) {
      const item = node('div', 'communication-mail-attachment', `${file.name} · ${file.size || 0} bytes`);
      if (capabilities().attachments && file.downloadable) item.append(button('Download ' + file.name, () => void run(() => download(file)), 'download'));
      else item.append(node('span', '', 'Use provider to download this attachment.'));
      reading.append(item);
    }
    if (selected.draftId && capabilities().draft) reading.append(button('Edit saved draft', () => void run(async current => {
      const attachments = [];
      let total = 0;
      for (const file of selected.attachments || []) {
        total += file.size;
        if (!file.downloadable || total > MAX_FILES) throw new Error('This draft exceeds the attachment editing limit. Edit it in your provider.');
        const result = await accountRequest({ operation: 'attachment', messageId: selected.id, attachmentId: file.id,
          ...(folderId ? { folderId } : {}) });
        attachments.push({ name: file.name, contentType: file.contentType, content: result.attachment.content });
      }
      if (current()) editDraft({ mode: 'new', to: addresses(selected.to), cc: addresses(selected.cc),
        bcc: addresses(selected.bcc), subject: selected.subject, text: selected.text, attachments,
        ...(/^<[^<>\s]+@[^<>\s]+>$/.test(selected.inReplyTo || '') ? { inReplyTo: selected.inReplyTo } : {}),
        draftId: selected.draftId, ...(folderId ? { folderId } : {}) });
    }), 'edit'));
  }
  function editDraft(value) {
    if (!account || !active) return;
    draftState = value || { mode: 'new', to: [], cc: [], bcc: [], subject: '', text: '', attachments: [] };
    uncertain = false; composer.hidden = false; backdrop.hidden = false; composeBody.replaceChildren();
    if (!composer.open) composeWindow.show();
    element.classList.add('is-composing');
    const heading = node('h2', '', 'Compose · ' + account.label);
    const form = node('form'), controls = {};
    if (draftState.mode === 'forward') composeBody.append(node('p', '', 'Attachments are not forwarded automatically. Add any files explicitly before review.'));
    for (const [key, title] of [['to', 'To'], ['cc', 'Cc'], ['bcc', 'Bcc'], ['subject', 'Subject'], ['text', 'Message']]) {
      const label = node('label', '', title), input = node(key === 'text' ? 'textarea' : 'input');
      input.setAttribute('aria-label', title); input.maxLength = key === 'text' ? 262144 : key === 'subject' ? 998 : 16000;
      input.value = Array.isArray(draftState[key]) ? draftState[key].join(', ') : draftState[key];
      label.append(input); form.append(label); controls[key] = input;
    }
    const fileLabel = node('label', '', 'Attachments · 2 MiB total, maximum 5 files');
    const files = node('input'); files.type = 'file'; files.multiple = true; files.setAttribute('aria-label', 'Add attachments');
    fileLabel.append(files); fileLabel.hidden = !capabilities().attachments;
    const fileList = node('div');
    function renderFiles() {
      fileList.replaceChildren();
      for (const file of draftState.attachments) fileList.append(button('Remove attachment ' + file.name, () => {
        draftState.attachments = draftState.attachments.filter(item => item !== file); renderFiles();
      }, 'trash'));
    }
    files.addEventListener('change', () => void run(async current => {
      const selectedFiles = [...files.files];
      if (selectedFiles.length + draftState.attachments.length > 5
          || selectedFiles.reduce((sum, file) => sum + file.size, 0)
            + draftState.attachments.reduce((sum, file) => sum + decodedSize(file.content), 0) > MAX_FILES) {
        throw new Error('Attachments exceed the 2 MiB total or five-file limit.');
      }
      const added = [];
      for (const file of selectedFiles) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        added.push({ name: file.name, contentType: file.type || 'application/octet-stream', content: btoa(binary) });
      }
      if (current()) { draftState.attachments.push(...added); files.value = ''; renderFiles(); }
    }));
    function collect() {
      for (const key of ['to', 'cc', 'bcc']) draftState[key] = recipients(controls[key].value);
      draftState.subject = controls.subject.value; draftState.text = controls.text.value;
      return draftState;
    }
    const actions = node('div', 'communication-mail-actions');
    if (capabilities().draft && (account.provider !== 'apple' || [...knownFolders.values()].some(folder => folder.role === 'drafts'))) actions.append(button('Save draft', () => void run(async current => {
      if (uncertain) throw new Error('Previous write was unconfirmed. Check the provider before another attempt.');
      let result;
      try { result = await accountRequest({ operation: 'saveDraft', draft: collect() }); }
      catch (error) { uncertain = true; throw error; }
      if (!current()) return;
      draftState.draftId = result.draftId;
      if (result.folderId) draftState.folderId = result.folderId;
      notice('Draft saved to your provider.');
    }), 'save'));
    const review = button('Review before sending', () => void run(async current => {
      if (uncertain) throw new Error('Previous write was unconfirmed. Check the provider before another attempt.');
      const result = await accountRequest({ operation: 'review', draft: collect() });
      if (current()) showReview(result);
    }), 'eye');
    actions.append(review);
    form.addEventListener('submit', event => event.preventDefault());
    form.append(fileLabel, fileList, actions); composeBody.append(heading, form); renderFiles(); lock(); controls.to.focus();
  }
  function showReview(result) {
    composeBody.replaceChildren(node('h2', '', 'Review exact email'));
    composeBody.append(node('p', '', 'Account: ' + account.label), node('p', '', 'From: ' + result.from));
    const draft = result.draft;
    for (const [key, title] of [['to', 'To'], ['cc', 'Cc'], ['bcc', 'Bcc']]) composeBody.append(node('p', '', title + ': ' + draft[key].join(', ')));
    composeBody.append(node('h3', '', draft.subject || '(No subject)'), node('pre', 'communication-mail-body', draft.text));
    for (const file of draft.attachments) composeBody.append(node('p', '', `Attachment: ${file.name} · ${file.contentType} · ${decodedSize(file.content)} bytes`));
    composeBody.append(node('p', '', 'This approval expires in five minutes and can be used once. Sending is never retried automatically.'));
    let consumed = false;
    const send = button('Send this exact email', () => void run(async current => {
      if (consumed) throw new Error('This send approval is already used. Check the provider; do not resend.');
      consumed = true; send.disabled = true;
      try {
        const receipt = await accountRequest({ operation: 'send', reviewId: result.reviewId });
        if (!current()) return;
        draftState = null; composer.close(); composer.hidden = true; composeBody.replaceChildren(); backdrop.hidden = true;
        element.classList.remove('is-composing');
        await loadMessages();
        notice(receipt.note || 'Provider accepted the email. Delivery is not guaranteed.');
      } catch {
        if (!current()) return;
        composeBody.replaceChildren(node('h2', '', 'Send not confirmed'),
          node('p', '', 'Do not resend. Check Sent and Drafts in your provider before creating another email.'),
          button('Close', closeOverlay));
        uncertain = true;
        throw new Error('Email dispatch was not confirmed. No automatic retry was made.');
      }
    }));
    composeBody.append(send, button('Back to editing', () => editDraft(draftState)));
  }
  async function initialize(current) {
    const result = await request({ operation: 'accounts' });
    if (!current()) return;
    accounts = result.accounts; accountPicker.replaceChildren();
    for (const item of accounts) {
      const option = node('option', '', item.label); option.value = item.id; accountPicker.append(option);
    }
    let lastAccount = '';
    try { lastAccount = storage?.getItem('athena.mail.lastAccount') || ''; }
    catch { notice('Saved mail account could not be read.', true); }
    account = accounts.find(item => item.id === lastAccount && item.capabilities?.list)
      || accounts.find(item => item.capabilities?.list) || null;
    if (!account) { notice(accounts.length ? 'Email identity could not be verified. Reconnect or check your provider.'
      : 'Connect a personal Microsoft, Gmail or opted-in iCloud Mail account in Communication settings.'); return; }
    accountPicker.value = account.id;
    loadPreferences();
    accountBrand.replaceChildren(providerIcon(account.provider, doc)); accountBrand.title = account.provider;
    restoreSelection();
    await loadFolders(current);
    if (current()) {
      folderTitle.textContent = knownFolders.get(folderId)?.name || folderTitle.textContent;
      await loadMessages(false, current);
    }
  }
  accountPicker.addEventListener('change', () => void run(async current => {
    account = accounts.find(item => item.id === accountPicker.value) || null;
    if (!account) throw new Error('Select an available email account.');
    loadPreferences(); checked.clear(); collapsed.clear(); sortKey = 'date'; sortDirection = 'desc';
    restoreSelection(); knownFolders.clear(); rememberAccount();
    accountBrand.replaceChildren(providerIcon(account?.provider, doc)); accountBrand.title = account?.provider || '';
    selected = null; reading.replaceChildren(node('p', '', 'Select a message to read.')); search.value = '';
    await loadFolders(current);
    if (current()) {
      folderTitle.textContent = knownFolders.get(folderId)?.name || folderTitle.textContent;
      await loadMessages(false, current);
    }
  }));
  searchForm.addEventListener('submit', event => { event.preventDefault(); void run(current => loadMessages(false, current)); });
  unread.addEventListener('change', () => {
    preferences.unread = unread.checked; savePreferences();
    void run(current => loadMessages(false, current));
  });
  sort.addEventListener('change', () => {
    sortKey = 'date'; sortDirection = sort.value === 'oldest' ? 'asc' : 'desc';
    preferences.sort = sort.value; savePreferences();
    collapsed.clear(); void run(current => loadMessages(false, current));
  });
  function clear() {
    active = false; generation++; busy = false;
    finishConfirmation(false);
    for (const controller of controllers) controller.abort();
    controllers.clear(); accounts = []; account = null; messages = []; selected = null; draftState = null;
    checked.clear(); collapsed.clear(); lastChecked = null; resizeCleanup?.();
    if (popup.open) popup.close();
    popupBody.replaceChildren(); popup.hidden = true; popupAnchor = null; element.classList.remove('has-mail-popup');
    preferences = defaultPreferences(); sortKey = 'date'; sortDirection = 'desc';
    folderId = ''; knownFolders.clear(); nextCursor = null; rows.replaceChildren(); folderLinks.replaceChildren(); accountBrand.replaceChildren();
    accountPicker.replaceChildren(); reading.replaceChildren(); if (composer.open) composer.close(); composeBody.replaceChildren(); composer.hidden = true;
    more.hidden = true; backdrop.hidden = true; search.value = ''; sort.value = 'newest'; unread.checked = false;
    folderTitle.textContent = 'Inbox';
    notice('');
    element.classList.remove('reading-open'); element.classList.remove('is-composing'); toggleFolders(false); lock();
  }
  lock();
  return { element,
    start() { if (active) return; active = true; void run(initialize); },
    stop() { active = false; clear(); },
    clear,
  };
}
