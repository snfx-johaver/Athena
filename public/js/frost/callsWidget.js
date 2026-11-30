import { assistantText } from './identity.js?v=4';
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
  const refreshButton = widgetIconButton('Refresh calls', 'refresh', () => void refresh(), doc);
  readiness.append(readyText, refreshButton);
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
  form.append(input, ask);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!input.value.trim()) return;
    if (!options.propose) return tell(assistantText('The Frost composer is unavailable.'), true);
    options.propose(`Prepare a telephone call in the Calls widget. Do not dial yet. ${input.value.trim()}`);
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
  body.append(hero, readiness, notice, checks, form, examples, manual, editor, current, node('h3', '', 'Recent calls'), history);
  panel.append(body);
  let active = false, generation = 0, pending = false, busy = false, timer = null, clockTimer = null;
  let ready = null, calls = [], selectedId = '', signature = '', editorDraft = null;
  let boundConversation = '';
  let durationNode = null, durationBase = null;
  let transcriptOpen = false;
  let transcript = null;
  const controllers = new Set();
  function tell(text, error = false) { notice.textContent = text; notice.dataset.state = error ? 'error' : 'ready'; }
  function disable() {
    panel.setAttribute('aria-busy', String(busy || pending));
    for (const item of body.querySelectorAll('button')) item.disabled = busy || pending
      && item.getAttribute('aria-label') !== 'End call';
    ask.disabled = busy || !conversation().id;
    manual.disabled = busy || !conversation().id;
    const start = current.querySelector('[data-call-start]');
    if (start) start.disabled = busy || pending || !ready?.ready;
  }
  async function request(operation, extra = {}) {
    const controller = new AbortController(); controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), 95000);
    try {
      const response = await fetcher('/api/frost/calls', { method: 'POST', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, ...(operation === 'readiness' ? {} : { conversationId: conversation().id }), ...extra }),
        signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'The call request could not be confirmed.');
      if (data.source !== 'frost-calls') throw new Error('Invalid native call response.');
      return data;
    } finally { clearTimeout(deadline); controllers.delete(controller); }
  }
  async function mutate(operation, extra) {
    if (busy || !active) return;
    busy = true; clearTimeout(timer); disable();
    const currentGeneration = generation;
    if (operation === 'end') { orb.dataset.state = 'ending'; tell(LABELS.ending); }
    try {
      const data = await request(operation, extra);
      if (currentGeneration !== generation) return;
      if (operation === 'prepare') { selectedId = data.id; editor.hidden = true; editorDraft = null; }
      tell(operation === 'start' ? data.state === 'unknown' ? 'Initiation remains unconfirmed. Do not redial.'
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
  function brief(call) {
    const details = node('details', 'frost-calls-brief');
    details.append(node('summary', '', 'Call brief & permissions'));
    const request = call.request;
    const facts = [
      ['Purpose', request.objective], ['Destination', `${request.destinationName} · ${request.telephoneNumber}`],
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
    const call = calls.find(row => row.id === selectedId);
    const nextSignature = JSON.stringify([call && { ...call, durationSeconds: undefined }, transcript, transcriptOpen]);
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
    const state = node('p', 'frost-calls-state', LABELS[call.state] || call.state);
    state.setAttribute('role', 'status');
    durationNode = node('time', 'frost-calls-duration');
    card.append(state, durationNode);
    durationBase = { seconds: call.durationSeconds, at: Date.now(), live: !!call.startedAt && !call.terminal && call.state !== 'unknown' };
    updateDuration();
    orb.dataset.state = call.state;
    waves.dataset.state = call.state;
    const details = brief(call);
    details.open = Boolean(briefOpen);
    if (call.phase === 'prepared') {
      details.open = true;
      card.append(node('p', '', call.request.objective), details);
      const controls = node('div', 'frost-native-toolbar');
      controls.append(button('Edit brief', () => edit(call.request)));
      const start = button('Start call', () => void mutate('start', { id: call.id, revision: call.revision }), 'is-primary');
      start.setAttribute('data-call-start', 'true');
      controls.append(start); card.append(controls);
      card.append(node('small', '', 'Start authorizes this external telephone call and its normal provider charges.'));
    } else {
      if (call.error) card.append(node('p', 'frost-calls-error', call.error));
      if (call.phase === 'dispatching') {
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
          : 'Call ended. Waiting for the stock call report; no reservation is assumed confirmed.'));
      }
      card.append(details);
      if (!call.terminal && call.callId && call.state !== 'unknown') {
        const preview = node('div', 'frost-calls-live-transcript');
        preview.setAttribute('aria-label', 'Latest call transcript');
        for (const line of (call.transcript || []).slice(-4)) preview.append(node('p', '', line));
        if (!preview.children.length) preview.append(node('small', '', 'Waiting for delivered speech...'));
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
      if (call.terminal || call.phase === 'reconciled') card.append(button('Prepare follow-up call', () => edit(call.request)));
    }
    current.append(card); disable();
  }
  async function loadTranscript(id) {
    const currentGeneration = generation;
    try {
      const data = await request('detail', { id });
      if (!active || generation !== currentGeneration || selectedId !== id) return;
      transcript = data;
      calls = calls.map(row => row.id === id ? data : row);
      renderCurrent();
    } catch (error) { if (generation === currentGeneration) tell(error.message, true); }
  }
  function renderHistory() {
    const nextSignature = JSON.stringify(calls.map(call => [call.id, call.state, call.report, call.durationSeconds]));
    if (history.dataset.signature === nextSignature) return;
    history.dataset.signature = nextSignature; history.replaceChildren();
    if (!calls.length) history.append(node('p', 'frost-native-message', assistantText('No calls in this Frost conversation.')));
    for (const call of calls) {
      const row = button(call.request.destinationName, () => {
        selectedId = call.id; transcript = null; signature = ''; renderCurrent();
      }, 'frost-calls-history-row');
      row.append(node('small', '', call.request.objective),
        node('span', '', call.report?.outcome.replace(/-/g, ' ') || LABELS[call.state] || call.state),
        node('time', '', new Date(call.createdAt).toLocaleString()));
      if (call.durationSeconds !== null) row.append(node('small', '', `${call.durationSeconds}s`));
      history.append(row);
    }
  }
  function updateDuration() {
    if (!durationNode || durationBase?.seconds === null) return;
    const seconds = durationBase.seconds + (durationBase.live ? Math.max(0, Math.floor((Date.now() - durationBase.at) / 1000)) : 0);
    durationNode.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }
  function clock() { updateDuration(); if (active) clockTimer = setTimeout(clock, 1000); }
  function edit(request = {}) {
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
    const id = conversation().id;
    if (boundConversation !== id) reset(id);
    pending = true; disable(); clearTimeout(timer);
    const currentGeneration = generation;
    try {
      ready = await request('readiness');
      if (!active || currentGeneration !== generation) return;
      readyText.textContent = ready.ready ? `Ready · ${ready.outboundNumber}` : 'Configuration needs attention';
      readiness.dataset.state = ready.ready ? 'ready' : 'blocked';
      checkList.replaceChildren();
      for (const row of ready.checks || []) checkList.append(node('p', row.ok ? '' : 'frost-calls-error',
        `${row.ok ? 'OK' : 'Needs setup'} · ${row.message}`));
      checkNote.textContent = ready.note || '';
      if (id) {
        const data = await request('snapshot');
        if (!active || currentGeneration !== generation) return;
        calls = data.calls || [];
        if (!selectedId || !calls.some(call => call.id === selectedId)) selectedId = calls[0]?.id || '';
        renderCurrent(); renderHistory();
        if (transcriptOpen && selectedId) await loadTranscript(selectedId);
      } else tell(assistantText('Select and start a native Frost Agent conversation to prepare calls.'));
    } catch (error) {
      if (active && currentGeneration === generation) {
        ready = null; readyText.textContent = 'Call connection unavailable';
        readiness.dataset.state = 'blocked'; tell(error.message, true);
      }
    } finally {
      pending = false; disable();
      if (active) timer = setTimeout(() => void refresh(), currentGeneration === generation ? 5000 : 0);
    }
  }
  function reset(id = '') {
    generation++; boundConversation = id; calls = []; selectedId = ''; signature = '';
    transcript = null; transcriptOpen = false; current.replaceChildren(); history.replaceChildren();
    editor.hidden = true; editorDraft = null; orb.dataset.state = 'idle'; waves.dataset.state = 'idle';
    history.dataset.signature = ''; durationNode = null; durationBase = null;
  }
  return { element: panel,
    start() { if (active) return; active = true; void refresh(); clock(); },
    stop() {
      if (!active) return; active = false; generation++; clearTimeout(timer); clearTimeout(clockTimer);
      for (const controller of controllers) controller.abort();
      pending = false;
    },
    clear() { this.stop(); reset(); input.value = ''; tell('Call history remains in the native runtime.'); },
    conversationChanged() { reset(conversation().id); if (active) void refresh(); },
  };
}
import { widgetIconButton } from './widgetIcons.js?v=4';

