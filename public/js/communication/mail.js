import { widgetIcon, widgetIconButton } from '../frost/widgetIcons.js?v=6';
import { enhanceFrostDialog } from '../frost/dialogWindow.js?v=1';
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
};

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
  const confirm = options.confirm || (text => window.confirm(text));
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
  const refreshButton = button('Refresh email', () => void run(current => loadMessages(false, current)), 'refresh');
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
  top.append(navigationButton, composeButton, refreshButton, searchForm, unreadLabel, sort);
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
  const listPane = node('section', 'communication-mail-list');
  listPane.setAttribute('aria-label', 'Messages');
  const folderTitle = node('h2', '', 'Inbox');
  const table = node('table'); table.setAttribute('aria-label', 'Messages');
  const head = node('thead'), headRow = node('tr');
  for (const title of ['From', 'Subject', 'Received']) headRow.append(node('th', '', title));
  head.append(headRow);
  const rows = node('tbody'); table.append(head, rows);
  const more = button('Load more messages', () => void run(current => loadMessages(true, current)), 'down');
  more.hidden = true;
  listPane.append(folderTitle, table, more);
  const reading = node('section', 'communication-mail-reading');
  reading.setAttribute('aria-label', 'Reading pane');
  reading.append(node('p', '', 'Select a message to read.'));
  const backdrop = button('Close mail overlay', () => closeOverlay());
  backdrop.classList.add('communication-mail-backdrop'); backdrop.hidden = true;
  content.append(sidebar, listPane, reading);
  const composer = node('dialog', 'communication-mail-compose');
  composer.setAttribute('role', 'dialog'); composer.setAttribute('aria-modal', 'true');
  composer.setAttribute('aria-label', 'Compose email'); composer.hidden = true;
  const composeBody = node('div');
  const composeWindow = enhanceFrostDialog(composer, { title: 'Compose email', content: composeBody,
    close: () => closeOverlay(), closeLabel: 'Close compose', document: doc });
  composer.addEventListener('cancel', event => { event.preventDefault(); closeOverlay(); });
  element.append(top, status, content, backdrop, composer);

  let active = false, busy = false, generation = 0;
  let accounts = [], account = null, folderId = '', messages = [], nextCursor = null;
  const knownFolders = new Map();
  let selected = null, draftState = null, uncertain = false;
  const controllers = new Set();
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
    element.setAttribute('aria-busy', String(busy));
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
  const accountRequest = input => request({ accountId: account.id, ...input });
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
  function closeOverlay() {
    if (busy) return;
    if (!composer.hidden && !confirm('Close this unsent draft? Save it first to keep it.')) return;
    if (composer.open) composer.close();
    composer.hidden = true; composeBody.replaceChildren(); draftState = null;
    element.classList.remove('is-composing');
    element.classList.remove('reading-open'); toggleFolders(false); lock();
  }
  element.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); closeOverlay(); }
    if (event.key === 'Tab' && !composer.hidden) {
      const inputs = [...composer.querySelectorAll('button,input,textarea,select')].filter(input => !input.disabled && !input.closest('[hidden]'));
      if (!inputs.length) { event.preventDefault(); return; }
      if (event.shiftKey && doc.activeElement === inputs[0]) { event.preventDefault(); inputs[inputs.length - 1].focus(); }
      else if (!event.shiftKey && doc.activeElement === inputs[inputs.length - 1]) { event.preventDefault(); inputs[0].focus(); }
    }
  });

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
      const open = button('', event => {
        event.preventDefault(); event.stopPropagation?.();
        void run(async check => {
          folderId = folder.id; folderTitle.textContent = folder.name; selected = null;
          search.value = ''; toggleFolders(false);
          reading.replaceChildren(node('p', '', 'Select a message to read.'));
          await loadMessages(false, check);
        });
      });
      const folderIcon = widgetIcon('circle', doc); folderIcon.querySelector('path').setAttribute('d', MAIL_ICONS.folder);
      open.prepend(folderIcon);
      open.append(node('span', 'communication-mail-folder-name', folder.name));
      open.setAttribute('aria-label', 'Open folder ' + folder.name);
      open.title = folder.name;
      const localChildren = result.folders.filter(item => item.parentId === folder.id);
      if (folder.childCount > 0 || localChildren.length) {
        const details = node('details'), summary = node('summary'), children = node('div', 'communication-mail-folder-children');
        summary.setAttribute('aria-label', 'Subfolders of ' + folder.name);
        summary.append(open); details.append(summary, children); group.append(details);
        let loaded = localChildren.length > 0;
        for (const child of localChildren) appendFolder(child, children, [...lineage, folder.id]);
        details.addEventListener('toggle', () => {
          if (!details.open || loaded || !active) return;
          if (busy) { details.open = false; return; }
          void run(async check => {
            try { await loadFolders(check, { folderId: folder.id }, children, [...lineage, folder.id]); loaded = check(); }
            catch (error) { details.open = false; throw error; }
          });
        });
      } else group.append(open);
      parent.append(group);
    };
    for (const folder of result.folders.filter(item => !item.parentId || !result.folders.some(parent => parent.id === item.parentId))) appendFolder(folder, target, ancestors);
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
    const result = await accountRequest({ operation: 'list', ...(folderId ? { folderId } : {}),
      query: search.value.trim(), unread: unread.checked === true, sort: search.value.trim() ? 'newest' : sort.value || 'newest',
      ...(append && nextCursor ? { cursor: nextCursor } : {}) });
    if (!current()) return;
    messages = append ? [...messages, ...result.messages.filter(row => !messages.some(item => item.id === row.id))] : result.messages;
    nextCursor = result.nextCursor; more.hidden = !nextCursor;
    renderRows();
    lock();
    notice(messages.length ? `${messages.length} messages loaded${nextCursor ? ' · more available' : ''}.` : 'No messages in this result.');
  }
  function renderRows() {
    rows.replaceChildren();
    for (const message of messages) {
      const row = node('tr', message.unread ? 'is-unread' : '');
      const sender = node('td', '', displayAddresses(message.from));
      sender.title = displayAddresses(message.from);
      const subject = node('td');
      const open = button(message.subject || '(No subject)', () => void run(async current => {
        const result = await accountRequest({ operation: 'read', messageId: message.id,
          ...(folderId ? { folderId } : {}), ...(message.draftId ? { draftId: message.draftId } : {}) });
        if (!current()) return;
        selected = result.message; renderMessage(); element.classList.add('reading-open'); backdrop.hidden = false;
      }));
      subject.append(open);
      open.title = message.subject || '(No subject)';
      const received = node('td', '', message.date ? new Date(message.date).toLocaleString() : '');
      received.title = received.textContent;
      row.append(sender, subject, received);
      rows.append(row);
    }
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
      if (account.provider !== 'apple' || [...knownFolders.values()].some(folder => folder.role === 'trash')) toolbar.append(button('Move to trash', () => {
        if (confirm('Move this message to Trash?')) void run(() => mutate('move', { destination: account.provider === 'microsoft' ? 'deleteditems' : 'TRASH' }));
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
    account = accounts.find(item => item.capabilities?.list) || null;
    if (!account) { notice(accounts.length ? 'Email identity could not be verified. Reconnect or check your provider.'
      : 'Connect a personal Microsoft, Gmail or opted-in iCloud Mail account in Communication settings.'); return; }
    accountPicker.value = account.id;
    accountBrand.replaceChildren(providerIcon(account.provider, doc)); accountBrand.title = account.provider;
    folderId = account.provider === 'google' ? 'INBOX' : account.provider === 'apple' ? 'INBOX' : 'inbox';
    await loadFolders(current); if (current()) await loadMessages(false, current);
  }
  accountPicker.addEventListener('change', () => void run(async current => {
    account = accounts.find(item => item.id === accountPicker.value) || null;
    folderId = account?.provider === 'microsoft' ? 'inbox' : 'INBOX'; knownFolders.clear();
    accountBrand.replaceChildren(providerIcon(account?.provider, doc)); accountBrand.title = account?.provider || '';
    selected = null; reading.replaceChildren(node('p', '', 'Select a message to read.')); search.value = ''; sort.value = 'newest';
    await loadFolders(current); if (current()) await loadMessages(false, current);
  }));
  searchForm.addEventListener('submit', event => { event.preventDefault(); void run(current => loadMessages(false, current)); });
  unread.addEventListener('change', () => void run(current => loadMessages(false, current)));
  sort.addEventListener('change', () => void run(current => loadMessages(false, current)));
  function clear() {
    active = false; generation++; busy = false;
    for (const controller of controllers) controller.abort();
    controllers.clear(); accounts = []; account = null; messages = []; selected = null; draftState = null;
    folderId = ''; knownFolders.clear(); nextCursor = null; rows.replaceChildren(); folderLinks.replaceChildren(); accountBrand.replaceChildren();
    accountPicker.replaceChildren(); reading.replaceChildren(); if (composer.open) composer.close(); composeBody.replaceChildren(); composer.hidden = true;
    more.hidden = true; backdrop.hidden = true; search.value = '';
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
