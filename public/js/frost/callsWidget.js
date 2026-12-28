import { assistantText } from './identity.js?v=4';
import { normalisePhone } from '../communication/contactsQuality.js?v=1';
const EXAMPLES = [
  'Call a restaurant in Hilversum and reserve a table for four tomorrow at 19:00.',
  'Call the garage and ask for the earliest appointment next week.',
  'Call the store and check whether this item is in stock.',
];
const LABELS = {
  prepared: 'Ready for your review', initiated: 'Connecting', ringing: 'Ringing', answered: 'Connected',
  active: 'Waiting', speaking: 'Speaking', listening: 'Listening',
  get consulting() { return assistantText('Frost is checking your preferences...'); },
  unknown: 'Connection status unknown', reconciled: 'Initiation reconciled by operator', completed: 'Call ended', 'hangup-bot': 'Call ended',
  'hangup-user': 'Call ended', timeout: 'Call timed out', error: 'Connection error', failed: 'Call failed',
  'no-answer': 'No answer', busy: 'Destination busy', voicemail: 'Voicemail', ending: 'Ending call...',
};
export function callSummary(call) {
  const report = call.report;
  return [call.request.destinationName, call.request.objective, report?.summary,
    report?.confirmedDate && `Date: ${report.confirmedDate}`, report?.confirmedTime && `Time: ${report.confirmedTime}`,
    report?.partySize && `Party: ${report.partySize}`, report?.confirmationNumber && `Reference: ${report.confirmationNumber}`,
    report?.address, report?.practicalDetails, report?.price && `Price: ${report.price}`,
    report?.deposit && `Deposit: ${report.deposit}`, report?.cancellationPolicy && `Cancellation: ${report.cancellationPolicy}`]
    .filter(Boolean).join('\n');
}
export function calendarFile(call) {
  const report = call.report;
  const validInstant = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
  if (report?.outcome !== 'completed' || !validInstant(report.calendarStart) || !validInstant(report.calendarEnd)
      || Date.parse(report.calendarEnd) <= Date.parse(report.calendarStart)) return null;
  const stamp = value => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const escape = value => String(value || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ATHENA//Frost Calls//EN', 'BEGIN:VEVENT',
    `UID:${call.id}@athena`, `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(report.calendarStart)}`, `DTEND:${stamp(report.calendarEnd)}`,
    `SUMMARY:${escape(call.request.destinationName)}`, `LOCATION:${escape(report.address)}`,
    `DESCRIPTION:${escape(callSummary(call))}`, 'END:VEVENT', 'END:VCALENDAR', ''];
  const encoder = new TextEncoder();
  return lines.flatMap(line => {
    const parts = []; let part = '', bytes = 0;
    for (const character of line) {
      const length = encoder.encode(character).length;
      if (bytes + length > 75) { parts.push(part); part = ' '; bytes = 1; }
      part += character; bytes += length;
    }
    parts.push(part); return parts;
  }).join('\r\n');
}
export function callStatistics(calls) {
  const outcomes = {}, days = {};
  let seconds = 0, timedCalls = 0;
  for (const call of calls) {
    const outcome = call.report?.outcome || (call.terminal ? call.fallbackOutcome || 'outcome pending' : call.state);
    outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    if (Number.isFinite(call.createdAt)) {
      const day = new Date(call.createdAt).toISOString().slice(0, 10);
      days[day] = (days[day] || 0) + 1;
    }
    if (Number.isFinite(call.durationSeconds) && call.durationSeconds >= 0) { seconds += call.durationSeconds; timedCalls++; }
  }
  return { count: calls.length, outcomes, days, seconds, timedCalls };
}
export function removableCall(call) {
  return call.state !== 'unknown' && !['attempting', 'unknown'].includes(call.ledger?.state)
    && (call.phase === 'prepared' && !call.callId && !call.ledger
      || call.phase === 'started' && call.terminal);
}
export function createCallsWidget(options = {}) {
  const doc = options.document || document;
  const win = options.window || window;
  const fetcher = options.fetch || ((url, init) => win.snfxCsrfFetch(url, init));
  const conversation = options.conversation || (() => ({ id: '' }));
  const node = (tag, cls = '', text = '') => {
    const item = doc.createElement(tag); item.className = cls; item.textContent = text; return item;
  };
  const button = (label, action, cls = '') => {
    const item = node('button', cls, label); item.type = 'button'; item.setAttribute('aria-label', label);
    item.addEventListener('click', action); return item;
  };
  const panel = node('section', 'frost-cc-panel frost-native-widget frost-calls-widget');
  const page = options.surface === 'page';
  if (page) { panel.classList.add('communication-dashboard'); panel.classList.add('communication-calls'); }
  panel.dataset.surface = page ? 'page' : 'widget';
  panel.append(node('h2', 'frost-cc-title', 'Calls'));
  const body = node('div', 'frost-calls-body');
  const hero = node('div', 'frost-calls-hero');
  const orb = node('div', 'frost-calls-orb');
  orb.setAttribute('aria-hidden', 'true');
  const handset = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  handset.setAttribute('viewBox', '0 0 24 24'); handset.setAttribute('fill', 'none');
  handset.setAttribute('stroke', 'currentColor'); handset.setAttribute('stroke-width', '1.5');
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M7 3H4a1 1 0 0 0-1 1c0 9.4 7.6 17 17 17a1 1 0 0 0 1-1v-3l-5-2-2 2a14 14 0 0 1-7-7l2-2-2-5Z');
  handset.append(path); orb.append(handset);
  const waves = node('div', 'frost-calls-waves');
  for (let i = 0; i < 9; i++) { const bar = node('i'); bar.style.setProperty('--bar', String(i)); waves.append(bar); }
  hero.append(orb, waves, node('strong', '', assistantText('Ask Frost to make a call')));
  const readiness = node('div', 'frost-calls-readiness');
  const readyText = node('span', '', 'Checking call connection...');
  const ownerTest = button('Prepare owner test call to ***049', () => void mutate('prepare-owner-test', {}));
  ownerTest.hidden = true;
  const refreshButton = widgetIconButton('Refresh calls', 'refresh', () => void refresh(), doc);
  readiness.append(readyText, ownerTest, refreshButton);
  const notice = node('p', 'frost-native-message');
  notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite');
  const checks = node('details', 'frost-calls-checks');
  checks.append(node('summary', '', 'Connection details'));
  const checkList = node('div'); const checkNote = node('small'); checks.append(checkList, checkNote);
  const form = node('form', 'frost-calls-ask');
  const input = node('textarea');
  input.rows = 2; input.maxLength = 2000; input.placeholder = assistantText('Who should Frost call, and what should it achieve?');
  input.setAttribute('aria-label', 'Call request');
  const ask = node('button', 'is-primary', assistantText('Ask Frost')); ask.type = 'submit';
  const contacts = node('details', 'frost-calls-contacts');
  contacts.append(node('summary', '', 'Choose from contacts'));
  const contactStatus = node('p', 'frost-native-message');
  contactStatus.setAttribute('role', 'status'); contactStatus.setAttribute('aria-live', 'polite');
  const contactSearch = node('input'); contactSearch.type = 'search'; contactSearch.placeholder = 'Search loaded contacts';
  contactSearch.setAttribute('aria-label', 'Search contacts for a call');
  const contactSelect = node('select'); contactSelect.setAttribute('aria-label', 'Contact phone number');
  const contactRefresh = button('Refresh contacts', () => void loadContacts());
  contacts.append(contactSearch, contactSelect, contactRefresh, contactStatus);
  let contactRows = [], selectedContact = null, contactsLoading = false, contactsLoaded = false, contactGeneration = 0;
  function renderContacts() {
    contactSelect.replaceChildren();
    const placeholder = node('option', '', 'Choose a contact and phone number'); placeholder.value = ''; contactSelect.append(placeholder);
    const needle = contactSearch.value.trim().toLocaleLowerCase();
    for (const [index, row] of contactRows.entries()) {
      if (needle && row !== selectedContact && !row.label.toLocaleLowerCase().includes(needle)) continue;
      const option = node('option', '', row.label); option.value = String(index); contactSelect.append(option);
    }
    contactSelect.value = selectedContact ? String(contactRows.indexOf(selectedContact)) : '';
    contactSelect.disabled = contactsLoading || !contactRows.length;
  }
  contactSearch.addEventListener('input', renderContacts);
  contactSelect.addEventListener('change', () => {
    selectedContact = contactSelect.value === '' ? null : contactRows[Number(contactSelect.value)] || null;
    if (selectedContact && editorDraft) {
      editorDraft.destinationName.value = selectedContact.name;
      editorDraft.telephoneNumber.value = selectedContact.number;
    }
  });
  contacts.addEventListener('toggle', () => { if (contacts.open && !contactsLoaded) void loadContacts(); });
  form.append(input, ask);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!input.value.trim()) return;
    if (!options.propose) return tell(assistantText('The Frost composer is unavailable.'), true);
    options.propose(`Prepare a telephone call in the Calls widget. Do not dial yet. `
      + (selectedContact ? `Selected contact: ${JSON.stringify({ destinationName: selectedContact.name, telephoneNumber: selectedContact.number })}. ` : '')
      + input.value.trim());
    tell(assistantText('Request drafted in Frost. Send it to resolve the destination and prepare the call brief.'));
  });
  const examples = node('details', 'frost-calls-examples');
  examples.append(node('summary', '', 'Try a request'));
  for (const example of EXAMPLES) examples.append(button(example, () => { input.value = example; input.focus(); }));
  const manual = button('Create call brief', () => edit());
  const current = node('div', 'frost-calls-current');
  const editor = node('form', 'frost-calls-editor');
  editor.hidden = true;
  const history = node('div', 'frost-calls-history');
  const reports = node('section', 'communication-reports');
  const search = node('input'); search.type = 'search'; search.placeholder = 'Search calls and reports';
  search.setAttribute('aria-label', 'Search calls and reports');
  const outcome = node('select'); outcome.setAttribute('aria-label', 'Filter call outcome');
  for (const value of ['', 'completed', 'unavailable', 'follow-up-needed', 'failed', 'cancelled', 'active', 'unknown', 'prepared']) {
    const option = node('option', '', value ? value.replace(/-/g, ' ') : 'All outcomes'); option.value = value; outcome.append(option);
  }
  const filters = node('div', 'communication-toolbar');
  const removeAll = button('Clear eligible local records', () => void removeRecords(calls.filter(eligible)));
  filters.append(search, outcome, removeAll);
  search.addEventListener('input', () => { if (!administratorHistory()) { history.dataset.signature = ''; renderHistory(); } });
  outcome.addEventListener('change', () => { if (!administratorHistory()) { history.dataset.signature = ''; renderHistory(); } });
  const scopeSelect = node('select'); scopeSelect.setAttribute('aria-label', 'Call history scope');
  for (const [value, label] of [['conversation', 'Selected conversation · latest 20'],
    ...(page && options.historyEndpoint ? [['deployment', 'Administrator · retained deployment history']] : [])]) {
    const option = node('option', '', label); option.value = value; scopeSelect.append(option);
  }
  const adminFilters = node('div', 'communication-toolbar'); adminFilters.hidden = true;
  const after = node('input'); after.type = 'date'; after.setAttribute('aria-label', 'Calls created on or after (UTC)');
  const before = node('input'); before.type = 'date'; before.setAttribute('aria-label', 'Calls created before (UTC, exclusive)');
  const stateFilter = node('select'); stateFilter.setAttribute('aria-label', 'Retained call transport state');
  for (const value of ['', 'prepared', 'unknown', 'reconciled', 'completed', 'hangup-user', 'hangup-bot', 'timeout', 'error', 'failed', 'no-answer', 'busy', 'voicemail']) {
    const option = node('option', '', value ? `State: ${value}` : 'All retained transport states'); option.value = value; stateFilter.append(option);
  }
  const pageSize = node('select'); pageSize.setAttribute('aria-label', 'Retained calls per page');
  for (const value of [25, 10, 50]) { const option = node('option', '', `${value} per page`); option.value = String(value); pageSize.append(option); }
  adminFilters.append(after, before, stateFilter, pageSize, button('Apply retained history filters', () => {
    historyFilters = collectHistoryFilters(); historyCursors = []; historyCursor = null; void refresh();
  }));
  const pagination = node('div', 'communication-toolbar'); pagination.hidden = true;
  const previous = button('Previous retained calls page', () => {
    historyCursor = historyCursors.pop() ?? null; void refresh();
  });
  const next = button('Next retained calls page', () => {
    if (!historyPage?.nextCursor) return;
    historyCursors.push(historyCursor); historyCursor = historyPage.nextCursor; void refresh();
  });
  const pageInfo = node('span', 'communication-coverage');
  pagination.append(previous, pageInfo, next);
  const scopeNote = node('p', 'communication-coverage',
    'Latest 20 retained calls in the selected native conversation only. Charts cover loaded records, not account-wide carrier history.');
  scopeSelect.addEventListener('change', () => {
    reset(conversation().id); historyCursor = null; historyCursors = []; historyPage = null;
    search.value = ''; outcome.value = ''; historyFilters = collectHistoryFilters(); updateScope();
    if (active) void refresh();
  });
  body.append(hero, readiness, notice, checks, contacts, form, examples, manual, editor, current, node('h3', '', 'Recent calls'), history);
  if (page) {
    hero.replaceChildren(orb, node('strong', '', 'Calls & outcomes'));
    reports.append(node('h3', '', 'Reports from loaded records'));
    body.insertBefore(reports, current);
    body.insertBefore(scopeSelect, history);
    body.insertBefore(filters, history);
    body.insertBefore(adminFilters, history);
    body.append(pagination);
  }
  body.append(scopeNote);
  panel.append(body);
  let active = false, generation = 0, pending = false, busy = false, timer = null, clockTimer = null;
  let ready = null, calls = [], selectedId = '', signature = '', editorDraft = null;
  let boundConversation = '', ownerUnavailable = false, refreshError = false;
  let durationNode = null, durationBase = null;
  let transcriptOpen = false;
  let transcript = null;
  let providerEvidence = null, providerEvidenceError = '';
  let historyPage = null, historyCursor = null, historyCursors = [], historyFilters = {};
  const controllers = new Set();
  async function loadContacts() {
    if (!active || contactsLoading) return;
    const current = ++contactGeneration;
    contactsLoading = true; contactRefresh.disabled = true; contactSelect.disabled = true;
    contactRows = []; selectedContact = null; renderContacts();
    contactStatus.textContent = 'Loading contacts...';
    const controller = new AbortController(); controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), 95000);
    const read = async body => {
      const response = await fetcher(options.contactsEndpoint || '/api/communication/contacts', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: controller.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Contacts could not be loaded.');
      return result;
    };
    const rows = [], failures = [];
    try {
      const result = await read({ operation: 'accounts' });
      if (!active || current !== contactGeneration) return;
      if (!Array.isArray(result.accounts)) throw new Error('Invalid contacts accounts response.');
      for (const account of result.accounts) {
        let continuation = '', pages = 0; const seen = new Set();
        try {
          do {
            const page = await read({ operation: 'list', accountId: account.id, ...(continuation ? { continuation } : {}) });
            if (!active || current !== contactGeneration) return;
            if (!Array.isArray(page.contacts)) throw new Error('Invalid contacts response.');
            for (const contact of page.contacts) {
              const data = contact.data;
              const name = data?.displayName || [data?.givenName, data?.familyName].filter(Boolean).join(' ') || data?.company || '(Unnamed contact)';
              for (const phone of data?.phones || []) {
                const number = normalisePhone(phone.value, '');
                if (!number) continue;
                rows.push({ name, number, label: `${name} · ${phone.label || 'Phone'} · ${number} · ${account.label}` });
              }
            }
            continuation = page.continuation || '';
            if (continuation && (seen.has(continuation) || ++pages >= 100)) throw new Error('Contact pagination is incomplete.');
            if (continuation) seen.add(continuation);
          } while (continuation);
        } catch (error) {
          controller.signal.throwIfAborted();
          failures.push(`${account.label}: ${error.message}`);
        }
      }
      if (!active || current !== contactGeneration) return;
      contactRows = rows.sort((a, b) => a.label.localeCompare(b.label));
      contactsLoaded = true;
      contactStatus.textContent = (failures.length ? `Incomplete contacts. ${failures.join(' ')} ` : '')
        + `${rows.length} international phone numbers loaded. Numbers without an international country code are not selectable. Selecting a contact does not dial or approve it.`;
    } catch (error) {
      if (active && current === contactGeneration) contactStatus.textContent = error.message;
    } finally {
      clearTimeout(deadline); controllers.delete(controller);
      if (current === contactGeneration) { contactsLoading = false; contactRefresh.disabled = false; renderContacts(); }
    }
  }
  function administratorHistory() { return page && Boolean(options.historyEndpoint) && scopeSelect.value === 'deployment'; }
  function eligible(call) { return removableCall(call) && (!administratorHistory() || call.phase === 'started' && call.terminal); }
  function collectHistoryFilters() {
    return { limit: Number(pageSize.value || 25),
      ...(search.value.trim() ? { search: search.value.trim() } : {}),
      ...(outcome.value && !['active', 'unknown', 'prepared'].includes(outcome.value) ? { outcome: outcome.value } : {}),
      ...(stateFilter.value ? { state: stateFilter.value } : {}),
      ...(after.value ? { after: `${after.value}T00:00:00.000Z` } : {}),
      ...(before.value ? { before: `${before.value}T00:00:00.000Z` } : {}) };
  }
  function updateScope() {
    const admin = administratorHistory();
    form.hidden = admin; examples.hidden = admin; manual.hidden = admin; checks.hidden = admin; contacts.hidden = admin;
    adminFilters.hidden = !admin; pagination.hidden = !admin;
    for (const option of outcome.children) option.hidden = admin && ['active', 'unknown', 'prepared'].includes(option.value);
    scopeNote.textContent = admin
      ? 'Administrator scope: local retained records across the configured call owner’s conversations; for NEXUS, Frost and legacy Frost-mind origins are included read-only. List states/outcomes are cached, not a live-call inventory. Charts cover this returned page only. Bulk removal is limited to 20 confirmed-terminal owner records per confirmation. Provider-wide Twilio logs are unavailable; carrier records and native transcripts are never deleted.'
      : 'Latest 20 retained calls in the selected native conversation only. Charts cover loaded records, not account-wide carrier history. Local removal never deletes carrier records or native transcripts. Active and uncertain calls are retained. Apple/iCloud and personal Teams have no supported call-history lane here.';
  }
  updateScope();
  function tell(text, error = false) { notice.textContent = text; notice.dataset.state = error ? 'error' : 'ready'; }
  function disable() {
    panel.setAttribute('aria-busy', String(busy || pending));
    for (const item of body.querySelectorAll('button')) item.disabled = busy || pending
      && item.getAttribute('aria-label') !== 'End call';
    ask.disabled = busy || !conversation().id || ownerUnavailable;
    manual.disabled = busy || !conversation().id || ownerUnavailable;
    ownerTest.disabled = busy || pending || !ready?.ready || !conversation().id || ownerUnavailable;
    const start = current.querySelector('[data-call-start]');
    if (start) start.disabled = busy || pending || !ready?.ready || !conversation().id || ownerUnavailable;
    removeAll.disabled = busy || pending || !calls.some(eligible);
    scopeSelect.disabled = busy || pending;
    previous.disabled = busy || pending || !historyCursors.length;
    next.disabled = busy || pending || !historyPage?.nextCursor;
    contactRefresh.disabled = contactsLoading || busy || pending;
  }
  async function request(operation, extra = {}, retained = false) {
    const controller = new AbortController(); controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), 95000);
    try {
      const response = await fetcher(retained ? options.historyEndpoint : options.endpoint || '/api/frost/calls', { method: 'POST', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, ...(retained || operation === 'readiness' ? {} : { conversationId: conversation().id }), ...extra }),
        signal: controller.signal });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const error = new Error(data?.message || `Calls request failed (HTTP ${response.status}). Check the Gateway connection.`);
        error.code = data?.code;
        throw error;
      }
      if (!data) throw new Error('The Calls service returned an unreadable response.');
      if (data.source !== (retained ? operation === 'provider-evidence' ? 'frost-calls-provider-evidence'
        : 'frost-calls-history' : 'frost-calls')) throw new Error('Invalid native call response.');
      return data;
    } finally { clearTimeout(deadline); controllers.delete(controller); }
  }
  async function mutate(operation, extra) {
    if (busy || !active) return;
    if (administratorHistory() && operation !== 'remove-local') return tell('Administrator history cannot authorize live call actions. Select the exact current conversation.', true);
    busy = true; clearTimeout(timer); disable();
    const currentGeneration = generation;
    if (operation === 'end') { orb.dataset.state = 'ending'; tell(LABELS.ending); }
    try {
      const data = await request(operation, extra, administratorHistory());
      if (currentGeneration !== generation) return;
      if (operation === 'prepare') { selectedId = data.id; editor.hidden = true; editorDraft = null; }
      if (operation === 'prepare-owner-test') selectedId = data.id;
      if (operation === 'remove-local' && administratorHistory()) { historyCursor = null; historyCursors = []; }
      tell(operation === 'remove-local' ? `${data.removed.length} local Athena record(s) removed. Provider records and native transcripts are unchanged.`
        : operation === 'prepare-owner-test' ? 'Owner-test brief prepared for ***049. Review it below; no call has been placed.'
        : operation === 'start' ? data.state === 'unknown' ? 'Initiation remains unconfirmed. Do not redial.'
        : 'Call initiated through OpenClaw.' : operation === 'steer' ? 'Guidance delivered to the call.' : 'Call updated.',
      data.state === 'unknown');
    } catch (error) {
      if (currentGeneration === generation) tell(error.message + (operation === 'start'
        ? ' No automatic redial will occur.' : ''), true);
    } finally {
      busy = false; disable();
      if (active) await refresh();
    }
  }
  async function removeRecords(records) {
    records = records.filter(eligible).slice(0, 20);
    if (!records.length || busy || pending || !active) return;
    const id = conversation().id;
    const approved = await (options.confirm || (text => win.confirm(text)))(
      `Remove ${records.length} local Athena call record(s) from ${administratorHistory() ? 'the administrator retained history page' : 'this conversation'}?\n\n`
      + records.map(row => `${row.request.destinationName} · ${new Date(row.createdAt).toLocaleString()}`).join('\n')
      + '\n\nThis cannot be undone. Carrier records and native transcripts will NOT be deleted. Active or uncertain records are never removed.');
    if (!approved || !active || conversation().id !== id) return;
    await mutate('remove-local', { records: records.map(({ id, revision }) => ({ id, revision })), confirmLocalRemoval: true });
  }
  function brief(call) {
    const details = node('details', 'frost-calls-brief');
    details.append(node('summary', '', 'Call brief & permissions'));
    const request = call.request;
    const facts = [
      ['Purpose', request.objective], ['Destination', `${request.destinationName} · ${call.ownerTest ? '***049' : request.telephoneNumber}`],
      ['Date & time', [request.preferredDate, request.preferredTime].filter(Boolean).join(' ')],
      ['Negotiation', request.acceptableTimeRange
        ? `${request.acceptableTimeRange.earliest}–${request.acceptableTimeRange.latest} on the stated date`
        : request.negotiationLimits || 'No changes outside the supplied request'],
      ['Party / name', [request.partySize && `${request.partySize} people`, request.reservationName].filter(Boolean).join(' · ')],
      ['Approved callback', request.callbackNumber],
      ['Special requests', [...(request.specialRequests || []), ...(request.dietaryRequirements || []),
        ...(request.accessibilityRequirements || [])].join('; ')],
      ['May disclose', [...(request.factsMayDisclose || []), request.representedPerson && `On behalf of ${request.representedPerson}`]
        .filter(Boolean).join('; ') || 'Only the approved booking identity and task facts'],
      ['Must not disclose', (request.factsMustNotDisclose || []).join('; ') || 'Other personal or sensitive information'],
      ['Autonomy', 'Ordinary no-cost arrangements within your stated constraints'],
      ['Approval required', `${call.approvalBoundaries} ${(request.approvalRequirements || []).join('; ')}`],
      ['Commitment limits', request.commitmentLimits], ['Preparation', request.preparationNotes],
    ];
    for (const [label, value] of facts) {
      if (!value) continue;
      const row = node('p'); row.append(node('strong', '', label), node('span', '', value)); details.append(row);
    }
    return details;
  }
  function renderCurrent() {
    const admin = administratorHistory();
    const call = admin && transcript?.id === selectedId ? transcript : calls.find(row => row.id === selectedId);
    const nextSignature = JSON.stringify([call && { ...call, durationSeconds: undefined }, transcript, transcriptOpen, providerEvidence, providerEvidenceError]);
    if (signature === nextSignature) return;
    const previousId = current.dataset.callId;
    const retain = previousId === call?.id;
    const oldGuidance = current.querySelector('[aria-label="Guidance for this call"]');
    const guidanceValue = retain ? oldGuidance?.value || '' : '';
    const guidanceFocused = retain && doc.activeElement === oldGuidance;
    const selection = guidanceFocused ? [oldGuidance.selectionStart, oldGuidance.selectionEnd] : null;
    const briefOpen = retain && current.querySelector('.frost-calls-brief')?.open;
    signature = nextSignature; current.replaceChildren(); durationNode = null;
    current.dataset.callId = call?.id || '';
    if (!call) { orb.dataset.state = 'idle'; return; }
    const card = node('section', 'frost-calls-card');
    card.dataset.state = call.report?.outcome || call.state;
    card.append(node('h3', '', call.request.destinationName), node('p', 'frost-calls-number', call.request.telephoneNumber));
    if (admin) {
      card.append(node('small', 'communication-coverage', `Administrator historical record · ${call.origin?.agentId || ''} · ${call.origin?.sessionKey || ''}`),
        node('p', 'communication-coverage', 'Read-only historical detail. Starting, ending, steering or reconciling requires the separately selected exact current conversation.'));
    }
    const state = node('p', 'frost-calls-state', LABELS[call.state] || call.state);
    state.setAttribute('role', 'status');
    durationNode = node('time', 'frost-calls-duration');
    card.append(state, durationNode);
    if (call.ledger) {
      card.append(node('small', 'communication-coverage', `Ledger action ID · ${call.ledger.actionId}`),
        node('small', 'communication-coverage', `Ledger idempotency key · ${call.ledger.idempotencyKey}`),
        node('small', 'communication-coverage', `Ledger state · ${call.ledger.state}`));
      if (call.ledger.manualResolution) {
        card.append(node('small', 'communication-coverage', `Owner resolution · ${call.ledger.manualResolution}`));
      }
      if (call.ledger.externalRef) {
        card.append(node('small', 'communication-coverage', `Twilio Call SID · ${call.ledger.externalRef}`));
      }
    }
    if (admin && call.callId && call.ledger?.externalRef) {
      card.append(button('Check Twilio evidence', () => void loadProviderEvidence(call.id)));
      if (providerEvidence?.id === call.id) {
        card.append(node('p', 'communication-coverage', `Twilio REST · ${providerEvidence.sid} · ${providerEvidence.status} · `
          + (providerEvidence.durationSeconds === null ? 'duration unavailable' : `${providerEvidence.durationSeconds}s`)
          + '. Provider status does not establish conversation or booking success.'));
      }
      if (providerEvidenceError) card.append(node('p', 'frost-calls-error', providerEvidenceError));
    }
    if (call.error) card.append(node('p', 'frost-calls-error', call.error));
    durationBase = { seconds: call.durationSeconds, at: Date.now(), live: !admin && !!call.startedAt && !call.terminal && call.state !== 'unknown' };
    updateDuration();
    orb.dataset.state = call.state;
    waves.dataset.state = call.state;
    const details = brief(call);
    details.open = Boolean(briefOpen);
    if (call.ownerTest) card.append(node('p', 'communication-coverage',
      call.reportReason || 'Stock report and live transcript delivery are not run for this owner-test call.'));
    if (call.phase === 'prepared') {
      details.open = true;
      card.append(node('p', '', call.request.objective), details);
      if (!admin) {
        const canStart = !call.ledger || call.ledger.state === 'intended';
        if (canStart) {
          const controls = node('div', 'frost-native-toolbar');
          if (!call.ledger && !call.ownerTest) controls.append(button('Edit brief', () => edit(call.request)));
          const start = button('Start call', () => void mutate('start', { id: call.id, revision: call.revision }), 'is-primary');
          start.setAttribute('data-call-start', 'true');
          start.disabled = busy || pending || !ready?.ready || !conversation().id || ownerUnavailable;
          controls.append(start); card.append(controls);
        } else if (!call.error) {
          card.append(node('p', 'frost-calls-error', 'This call action is already recorded in the ledger. Do not retry; prepare a new brief instead.'));
        }
      }
    } else {
      if (call.phase === 'dispatching' && !admin) {
        card.append(node('p', 'frost-calls-error', 'Initiation was not confirmed. Do not retry. Inspect and end any call in OpenClaw and Twilio first.'));
        const verified = node('input'); verified.type = 'checkbox';
        const label = node('label', 'frost-native-field', 'I verified in Twilio that no carrier call remains.');
        label.append(verified); card.append(label);
        card.append(button('Release verified initiation', () => {
          if (verified.checked) void mutate('reconcile', { id: call.id, revision: call.revision, carrierVerifiedEnded: true });
          else tell('Verify the carrier call state in Twilio before releasing this initiation.', true);
        }));
      }
      if (call.report) {
        const report = call.report;
        card.append(node('strong', 'frost-calls-result', report.outcome.replace(/-/g, ' ')),
          node('p', '', report.summary));
        const keyFacts = node('div', 'frost-calls-confirmation');
        for (const [label, value] of [['Date', report.confirmedDate], ['Time', report.confirmedTime],
          ['Guests', report.partySize], ['Confirmation', report.confirmationNumber], ['Address', report.address],
          ['Details', report.practicalDetails], ['Price', report.price], ['Deposit', report.deposit],
          ['Cancellation', report.cancellationPolicy]]) {
          if (value) { const item = node('div'); item.append(node('small', '', label), node('strong', '', String(value))); keyFacts.append(item); }
        }
        card.append(keyFacts);
        card.append(button('Copy call summary', async () => {
          try { await win.navigator.clipboard.writeText(callSummary(call)); tell('Call summary copied.'); }
          catch { tell('Clipboard unavailable. Select the summary text to copy it.', true); }
        }));
        if (calendarFile(call)) card.append(button('Add to calendar', () => {
          const url = URL.createObjectURL(new Blob([calendarFile(call)], { type: 'text/calendar;charset=utf-8' }));
          const anchor = node('a'); anchor.href = url; anchor.download = 'frost-reservation.ics';
          doc.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        }));
      } else if (call.terminal) {
        card.append(node('strong', 'frost-calls-result', (call.fallbackOutcome || 'follow-up-needed').replace(/-/g, ' ')));
        card.append(node('p', '', call.reportStatus === 'processing'
        ? assistantText('Frost is preparing the call outcome. If interrupted, inspect the native report.')
        : call.reportStatus === 'unavailable' ? 'Structured outcome unavailable. Review the native transcript; no booking is assumed.'
          : call.reportStatus === 'not-run' ? call.reportReason || 'The stock call report was not run.'
          : 'Call ended. Waiting for the stock call report; no reservation is assumed confirmed.'));
      }
      card.append(details);
      if (!admin && !call.terminal && call.callId && call.state !== 'unknown') {
        const preview = node('div', 'frost-calls-live-transcript');
        preview.setAttribute('aria-label', 'Latest call transcript');
        for (const line of (call.transcript || []).slice(-4)) preview.append(node('p', '', line));
        if (!preview.children.length) preview.append(node('small', '', call.reportStatus === 'not-run'
          ? call.reportReason || 'Live transcript delivery is not run for this owner-test call.'
          : 'Waiting for delivered speech...'));
        card.append(preview);
        const controls = node('div', 'frost-native-toolbar');
        controls.append(button('End call', () => void mutate('end', { id: call.id }), 'is-danger'));
        card.append(controls);
        if (ready?.capabilities?.steer) {
          const guidance = node('input'); guidance.maxLength = 500;
          guidance.value = guidanceValue;
          guidance.setAttribute('aria-label', 'Guidance for this call'); guidance.placeholder = assistantText('Give Frost a concise instruction');
          card.append(guidance, button('Send guidance', () => {
            if (guidance.value.trim()) void mutate('steer', { id: call.id, message: guidance.value.trim() });
          }));
          if (guidanceFocused) {
            queueMicrotask(() => {
              guidance.focus();
              if (selection && typeof guidance.setSelectionRange === 'function') guidance.setSelectionRange(...selection);
            });
          }
        }
      }
      const transcriptDetails = node('details', 'frost-calls-transcript');
      transcriptDetails.open = transcriptOpen;
      transcriptDetails.append(node('summary', '', 'Call transcript'));
      transcriptDetails.addEventListener('toggle', () => {
        transcriptOpen = transcriptDetails.open;
        if (transcriptOpen && !transcript) void loadTranscript(call.id);
      });
      transcriptDetails.append(node('small', '', transcript?.transcriptNotice || 'Final speech arrives in native batches.'));
      if (transcript?.id === call.id) {
        for (const line of transcript.transcript || []) transcriptDetails.append(node('p', '', line));
        if (!transcript.transcriptComplete) transcriptDetails.append(node('p', 'frost-calls-error', 'Transcript coverage is incomplete.'));
        if (!transcript.transcript?.length) transcriptDetails.append(node('p', '', 'No delivered transcript lines yet.'));
      }
      card.append(transcriptDetails);
      if (!admin && !call.ownerTest && !['attempting', 'unknown'].includes(call.ledger?.state)
          && (call.terminal || call.phase === 'reconciled')) card.append(button('Prepare follow-up call', () => edit(call.request)));
    }
    current.append(card); disable();
  }
  async function loadTranscript(id) {
    const currentGeneration = generation;
    try {
      const retained = administratorHistory();
      const receipt = await request('detail', { id }, retained);
      const data = retained ? receipt.call : receipt;
      if (!active || generation !== currentGeneration || selectedId !== id) return;
      transcript = data;
      if (!retained) calls = calls.map(row => row.id === id ? data : row);
      renderCurrent();
    } catch (error) { if (generation === currentGeneration) tell(error.message, true); }
  }
  async function loadProviderEvidence(id) {
    if (!active || !administratorHistory() || busy || pending) return;
    const currentGeneration = generation;
    busy = true; clearTimeout(timer); providerEvidence = null; providerEvidenceError = ''; disable();
    try {
      const evidence = await request('provider-evidence', { id }, true);
      if (!active || generation !== currentGeneration || !administratorHistory() || selectedId !== id) return;
      providerEvidence = evidence;
    } catch {
      if (active && generation === currentGeneration && administratorHistory() && selectedId === id) {
        providerEvidenceError = 'Twilio evidence could not be verified. No call was placed.';
      }
    } finally {
      busy = false; signature = '';
      if (active) { renderCurrent(); disable(); timer = setTimeout(() => void refresh(), 5000); }
    }
  }
  function renderHistory() {
    const nextSignature = JSON.stringify(calls.map(call => [call.id, call.state, call.report, call.durationSeconds,
      call.ledger?.state, call.ledger?.externalRef]));
    if (history.dataset.signature === nextSignature) return;
    history.dataset.signature = nextSignature; history.replaceChildren();
    if (!calls.length) history.append(node('p', 'frost-native-message', administratorHistory()
      ? 'No retained local calls on this filtered page. This is not an empty carrier-history claim.'
      : assistantText('No calls in this Frost conversation.')));
    const needle = search.value?.trim().toLowerCase() || '';
    const filtered = administratorHistory() ? calls : calls.filter(call => (!needle || callSummary(call).toLowerCase().includes(needle))
      && (!outcome.value || (call.report?.outcome || call.state) === outcome.value
        || outcome.value === 'active' && !call.terminal && call.phase === 'started' && call.state !== 'unknown'));
    if (calls.length && !filtered.length) history.append(node('p', '', 'No loaded calls match these filters.'));
    for (const call of filtered) {
      const row = button(call.request.destinationName, () => {
        selectedId = call.id; transcript = null; providerEvidence = null; providerEvidenceError = ''; signature = ''; renderCurrent();
      }, 'frost-calls-history-row');
      row.append(node('small', '', call.request.objective),
        node('span', '', call.report?.outcome.replace(/-/g, ' ') || LABELS[call.state] || call.state),
        node('time', '', new Date(call.createdAt).toLocaleString()));
      if (call.durationSeconds !== null) row.append(node('small', '', `${call.durationSeconds}s`));
      const item = node('div', 'communication-history-item'); item.append(row);
      if (page && eligible(call)) item.append(button('Remove local record', () => void removeRecords([call]), 'communication-remove'));
      history.append(item);
    }
    if (page) renderReports();
  }
  function renderReports() {
    const stats = callStatistics(calls);
    reports.replaceChildren(node('h3', '', administratorHistory() ? 'Reports from this retained page only' : 'Reports from loaded records'));
    reports.append(node('p', '', `${stats.count} loaded records · ${stats.seconds}s observed across ${stats.timedCalls} timed calls`));
    for (const [title, values] of [['Recorded outcomes / states', stats.outcomes], ['Calls by date (UTC)', stats.days]]) {
      const chart = node('figure', 'communication-chart'); chart.append(node('figcaption', '', title));
      const max = Math.max(1, ...Object.values(values));
      for (const [label, count] of Object.entries(values).sort(([a], [b]) => a.localeCompare(b))) {
        const row = node('div', 'communication-chart-row');
        const bar = node('meter'); bar.min = 0; bar.max = max; bar.value = count;
        bar.setAttribute('aria-label', `${label}: ${count}`);
        row.append(node('span', '', label.replace(/-/g, ' ')), bar, node('strong', '', String(count))); chart.append(row);
      }
      if (!stats.count) chart.append(node('p', '', 'No loaded call records.'));
      reports.append(chart);
    }
    removeAll.disabled = busy || pending || !calls.some(eligible);
  }
  function updateDuration() {
    if (!durationNode || durationBase?.seconds === null) return;
    const seconds = durationBase.seconds + (durationBase.live ? Math.max(0, Math.floor((Date.now() - durationBase.at) / 1000)) : 0);
    durationNode.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }
  function clock() { updateDuration(); if (active) clockTimer = setTimeout(clock, 1000); }
  function edit(request = {}) {
    if (!Object.keys(request).length && selectedContact) request = {
      destinationName: selectedContact.name, telephoneNumber: selectedContact.number,
    };
    editor.replaceChildren(); editor.hidden = false; editorDraft = {};
    editor.append(node('h3', '', 'Call brief'));
    const fields = [
      ['destinationName', 'Destination', 'text'], ['telephoneNumber', 'Telephone number (international)', 'tel'],
      ['objective', 'Purpose', 'textarea'], ['openingMessage', 'First spoken line (identify Frost and the purpose; native call identity)', 'textarea'],
      ['representedPerson', assistantText('Authorized person Frost represents'), 'text'], ['preferredDate', 'Preferred local date', 'date'],
      ['preferredTime', 'Preferred local time', 'time'], ['earliest', 'Earliest acceptable time', 'time'],
      ['latest', 'Latest acceptable time', 'time'], ['partySize', 'Party size', 'number'],
      ['reservationName', 'Approved reservation name', 'text'], ['callbackNumber', 'Approved callback number', 'tel'],
      ['languagePreference', 'Language', 'text'], ['negotiationLimits', 'Negotiation limits', 'textarea'],
      ['commitmentLimits', 'Spending / commitment limits (approval still required)', 'textarea'],
      ['specialRequests', 'Special requests (one per line)', 'textarea'],
      ['dietaryRequirements', 'Dietary requirements (one per line)', 'textarea'],
      ['accessibilityRequirements', 'Accessibility requirements (one per line)', 'textarea'],
      ['factsMayDisclose', assistantText('Facts Frost may disclose (one per line)'), 'textarea'],
      ['factsMustNotDisclose', assistantText('Facts Frost must not disclose (one per line)'), 'textarea'],
      ['approvalRequirements', 'Additional approval requirements (one per line)', 'textarea'],
      ['preparationNotes', 'Preparation notes', 'textarea'],
    ];
    const category = node('select'); category.setAttribute('aria-label', 'Call category');
    for (const value of ['reservation', 'appointment', 'availability', 'other']) {
      const item = node('option', '', value); item.value = value; category.append(item);
    }
    category.value = request.category || 'other'; editorDraft.category = category;
    const label = node('label', 'frost-native-field', 'Call category'); label.append(category); editor.append(label);
    for (const [key, title, type] of fields) {
      const field = node(type === 'textarea' ? 'textarea' : 'input');
      if (type !== 'textarea') field.type = type;
      field.maxLength = type === 'textarea' ? 1500 : 500;
      field.setAttribute('aria-label', title);
      field.value = ['earliest', 'latest'].includes(key) ? request.acceptableTimeRange?.[key] || ''
        : Array.isArray(request[key]) ? request[key].join('\n') : request[key] === undefined ? '' : String(request[key]);
      const wrapper = node('label', 'frost-native-field', title); wrapper.append(field); editor.append(wrapper);
      editorDraft[key] = field;
    }
    const save = node('button', 'is-primary', 'Review call'); save.type = 'submit';
    editor.append(save, button('Cancel edits', () => { editor.hidden = true; editorDraft = null; manual.focus(); }));
    editorDraft.destinationName.focus();
  }
  editor.addEventListener('submit', event => {
    event.preventDefault();
    if (!editorDraft || busy) return;
    const value = {};
    const arrays = ['specialRequests', 'dietaryRequirements', 'accessibilityRequirements',
      'factsMayDisclose', 'factsMustNotDisclose', 'approvalRequirements'];
    for (const [key, field] of Object.entries(editorDraft)) {
      if (!field.value.trim() || ['earliest', 'latest'].includes(key)) continue;
      value[key] = arrays.includes(key) ? field.value.split('\n').map(line => line.trim()).filter(Boolean)
        : key === 'partySize' ? Number(field.value) : field.value.trim();
    }
    if (editorDraft.earliest.value || editorDraft.latest.value) value.acceptableTimeRange = {
      earliest: editorDraft.earliest.value, latest: editorDraft.latest.value,
    };
    void mutate('prepare', { request: value });
  });
  async function refresh() {
    if (!active || pending || busy) return;
    if (administratorHistory()) { await refreshRetainedHistory(); return; }
    const id = conversation().id;
    if (boundConversation !== id) reset(id);
    pending = true; disable(); clearTimeout(timer);
    const currentGeneration = generation;
    try {
      ready = await request('readiness');
      if (!active || currentGeneration !== generation) return;
      readyText.textContent = ready.ready ? `Ready · ${ready.outboundNumber}` : 'Configuration needs attention';
      ownerTest.hidden = page || ready.ownerTestTarget !== '***049' || administratorHistory();
      readiness.dataset.state = ready.ready ? 'ready' : 'blocked';
      checkList.replaceChildren();
      for (const row of ready.checks || []) checkList.append(node('p', row.ok ? '' : 'frost-calls-error',
        `${row.ok ? 'OK' : 'Needs setup'} · ${row.message}`));
      checkNote.textContent = ready.note || '';
      if (id) {
        const data = await request('snapshot');
        if (!active || currentGeneration !== generation) return;
        ownerUnavailable = false;
        if (refreshError) tell('');
        refreshError = false;
        calls = data.calls || [];
        if (!selectedId || !calls.some(call => call.id === selectedId)) selectedId = calls[0]?.id || '';
        renderCurrent(); renderHistory();
        if (transcriptOpen && selectedId) await loadTranscript(selectedId);
      } else tell(assistantText('Select and start a native Frost Agent conversation to prepare calls.'));
    } catch (error) {
      if (active && currentGeneration === generation) {
        ownerUnavailable = error.code === 'call-owner-unavailable';
        refreshError = true;
        calls = []; selectedId = ''; signature = ''; transcript = null; transcriptOpen = false;
        current.replaceChildren(); history.replaceChildren();
        ready = null; readyText.textContent = 'Call connection unavailable';
        readiness.dataset.state = 'blocked'; tell(error.message, true);
      }
    } finally {
      pending = false; disable();
      if (active) timer = setTimeout(() => void refresh(), currentGeneration === generation ? 5000 : 0);
    }
  }
  async function refreshRetainedHistory() {
    pending = true; clearTimeout(timer); disable();
    const currentGeneration = generation;
    try {
      const data = await request('list', { ...historyFilters, ...(historyCursor ? { cursor: historyCursor } : {}) }, true);
      if (!active || generation !== currentGeneration || !administratorHistory()) return;
      calls = data.calls; historyPage = data.page;
      readyText.textContent = 'Administrator · retained local history';
      readiness.dataset.state = 'ready';
      pageInfo.textContent = `${data.page.returned} returned on this page · ${data.page.matching} matching retained records · charts cover this page only`;
      if (!selectedId || !calls.some(call => call.id === selectedId)) {
        selectedId = calls[0]?.id || ''; transcript = null; providerEvidence = null; providerEvidenceError = '';
      }
      signature = ''; history.dataset.signature = ''; renderCurrent(); renderHistory();
      tell(data.provider.reason);
    } catch (error) {
      if (active && generation === currentGeneration) {
        calls = []; historyPage = null; transcript = null; providerEvidence = null; providerEvidenceError = ''; selectedId = ''; signature = '';
        current.replaceChildren(); history.replaceChildren(); renderReports();
        pageInfo.textContent = ''; readyText.textContent = 'Administrator history unavailable';
        readiness.dataset.state = 'blocked'; tell(error.message, true);
      }
    } finally { if (generation === currentGeneration) { pending = false; disable(); } }
  }
  function reset(id = '') {
    generation++; boundConversation = id; calls = []; selectedId = ''; signature = '';
    ownerUnavailable = false; refreshError = false; tell('');
    transcript = null; transcriptOpen = false; current.replaceChildren(); history.replaceChildren();
    providerEvidence = null; providerEvidenceError = '';
    editor.hidden = true; editorDraft = null; orb.dataset.state = 'idle'; waves.dataset.state = 'idle';
    history.dataset.signature = ''; durationNode = null; durationBase = null;
    historyPage = null; pageInfo.textContent = '';
    if (page) renderReports();
  }
  return { element: panel,
    start() { if (active) return; active = true; void refresh(); clock(); if (contacts.open && !contactsLoaded) void loadContacts(); },
    stop() {
      if (!active) return; active = false; generation++; clearTimeout(timer); clearTimeout(clockTimer);
      contactGeneration++; contactsLoading = false; contactsLoaded = false;
      contactRows = []; selectedContact = null; renderContacts(); contactStatus.textContent = '';
      for (const controller of controllers) controller.abort();
      pending = false;
    },
    clear() { this.stop(); reset(); input.value = ''; tell('Call history remains in the native runtime.'); },
    conversationChanged() { reset(conversation().id); if (active) void refresh(); },
  };
}
import { widgetIconButton } from './widgetIcons.js?v=7';

