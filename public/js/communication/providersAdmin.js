import { communicationAdminUi } from './adminUi.js?v=2';

export async function mountCommunicationProvidersAdmin(host, options = {}) {
  const doc = host.ownerDocument;
  const ui = communicationAdminUi(doc, options);
  const fetcher = options.fetch || globalThis.fetch.bind(globalThis);
  const win = options.window || globalThis.window;
  const node = (tag, text = '', parent) => {
    const item = doc.createElement(tag); item.textContent = text; parent?.append(item); return item;
  };
  const root = node('section'); root.className = 'communication-providers-admin';
  const title = ui.title(root, 'Calls & messaging', 'message', 'h3');
  ui.help(title, 'Native connections', 'Uses existing OpenClaw channels and Voice Call setup. This panel does not copy, rotate or reconnect provider credentials.');
  const grid = node('div', '', root); grid.className = 'communication-admin-grid';
  const { element: calls, heading: callsHeading } = ui.card(grid, 'Twilio', 'phone');
  const callsStatus = node('p', '', calls); callsStatus.setAttribute('role', 'status'); callsStatus.setAttribute('aria-live', 'polite');
  const number = node('p', '', calls);
  const checkDetails = ui.disclosure(calls, 'Setup checks');
  const checks = node('ul', '', checkDetails);
  const twilioConsole = node('a', 'Twilio console');
  twilioConsole.href = 'https://console.twilio.com/';
  ui.help(callsHeading, 'Twilio setup', 'Credentials, webhooks, allowed destinations and retention stay in the existing native configuration. Resolve failed checks there. This panel cannot change native calling configuration; refresh never places a call.',
    [twilioConsole]);
  const { heading: teamsHeading } = ui.card(grid, 'Teams personal', 'grid', 'Unsupported');
  ui.help(teamsHeading, 'Teams personal limits', 'Personal Microsoft accounts do not provide Graph call records, dialing, recording or Teams messaging here. Mail, Calendar, Contacts and To Do consent does not grant these capabilities.');
  const { element: messaging, heading: messagingHeading } = ui.card(grid, 'WhatsApp & Signal', 'message');
  ui.help(messagingHeading, 'Messaging permissions', 'Permissions do not establish channel connectivity or delivery. Signal reads cover authorized ingested transcripts, not an inbox. WhatsApp uses supported native reads. Personal-chat access extends enabled WhatsApp and Signal permissions to current and future operator-created direct chats under an explicitly granted personal root, not workers or groups. Signal source and recipient restrictions remain in force. Every send still requires native human approval of the exact recipient and message. Deletion remains blocked.');
  const messagingStatus = node('p', '', messaging); messagingStatus.setAttribute('role', 'status'); messagingStatus.setAttribute('aria-live', 'polite');
  const grantSummary = node('dl', '', messaging);
  const grantCounts = node('p', '', messaging); grantCounts.className = 'form-hint';
  const edit = ui.disclosure(messaging, 'Edit authorization');
  const editHeading = ui.title(edit, 'Replace grant', 'lock', 'span');
  ui.help(editHeading, 'Replace messaging grant', 'Replaces the entire grant and invalidates outstanding drafts. Existing bindings are not returned. Supply every intended binding using actual native session IDs and lifecycle revisions, never conversation UUIDs or guesses. Blank fields do not keep existing bindings. No message is sent.');
  const form = node('form', '', edit);
  const field = (label, type = 'text', multiline = false) => {
    const wrapper = node('label', label, form);
    wrapper.className = type === 'checkbox' ? 'communication-toggle' : 'form-group';
    const item = node(multiline ? 'textarea' : 'input', '', wrapper);
    if (!multiline) item.type = type;
    if (type !== 'checkbox') item.className = 'input';
    item.setAttribute('aria-label', label); item.autocomplete = 'off';
    if (multiline) { item.rows = 4; item.maxLength = 20000; } else item.maxLength = 80;
    return item;
  };
  const agent = field('Native agent ID'); agent.required = true;
  const callers = field('Personal caller bindings (JSON)', 'text', true);
  callers.required = true; callers.placeholder = '[]';
  const sources = field('Signal source bindings (JSON)', 'text', true);
  sources.value = '[]';
  const recipients = field('Signal recipients (one international number per line)', 'text', true);
  const flags = {};
  for (const [key, label] of [['signalRead', 'Signal reads'],
    ['whatsappRead', 'WhatsApp reads'], ['signalSend', 'Signal sends'],
    ['whatsappSend', 'WhatsApp sends'],
    ['personalChats', 'Messaging access across personal Frost chats']]) flags[key] = field(label, 'checkbox');
  let state = null, stopped = false, running = false, generation = 0, callsRead = 0, messagingRead = 0;
  const controllers = new Set();
  const buttons = [];
  function button(parent, label, action, icon = 'refresh', variant = '') {
    const item = node('button', label, parent); item.type = 'button'; item.setAttribute('aria-label', label);
    ui.action(item, label, icon, variant);
    item.addEventListener('click', () => void action()); buttons.push(item); return item;
  }
  const replace = button(form, 'Replace grant', async () => {
    await change(async () => {
      if (!state) throw new Error('Refresh native authorization status before making changes.');
      const grant = { agentId: agent.value.trim(), callers: JSON.parse(callers.value),
        signalSources: JSON.parse(sources.value || '[]'), signalRecipients: recipients.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) };
      for (const [key, input] of Object.entries(flags)) grant[key] = input.checked === true;
      return { expectedRevision: state.revision, grant, confirmation: 'REPLACE PRIVATE MESSAGING GRANT' };
    }, 'Replace the entire native private messaging grant with these exact bindings and permissions? Existing outstanding drafts will be invalidated. Channel accounts, provider credentials and runtime configuration are unchanged.');
  }, 'save', 'primary');
  form.addEventListener('submit', event => { event.preventDefault(); if (!running) replace.click?.(); });
  const revoke = button(edit, 'Revoke grant', async () => {
    await change(async () => {
      if (!state?.configured) throw new Error('No current native grant is configured.');
      return { expectedRevision: state.revision, grant: null, confirmation: 'REVOKE PRIVATE MESSAGING GRANT' };
    }, 'Revoke the current private messaging grant and invalidate outstanding drafts? This does not disconnect channels, delete messages or change provider credentials.');
  }, 'trash', 'danger');
  const refreshCalls = button(calls, 'Check setup', () => loadCalls());
  const refreshMessaging = button(messaging, 'Refresh permissions', () => loadMessaging());
  host.replaceChildren(root);
  function disable() {
    for (const item of buttons) item.disabled = stopped || running;
    replace.disabled ||= !state;
    revoke.disabled ||= !state?.configured;
  }
  async function api(endpoint, value) {
    const controller = new AbortController(); controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 95000);
    try {
      const response = await fetcher(endpoint, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { ...await options.headers?.(), 'Content-Type': 'application/json' },
        body: JSON.stringify(value), signal: controller.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || body.error || 'Native setup request was not confirmed.');
      return body;
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  function showMessaging(result) {
    if (result.source !== 'communications-settings') throw new Error('Unverified native authorization status.');
    state = result; grantSummary.replaceChildren();
    grantSummary.className = 'communication-permissions';
    for (const [label, value] of [
      ['Signal reads', result.signalRead ? 'Authorized' : 'Off'],
      ['WhatsApp reads', result.whatsappRead ? 'Authorized' : 'Off'],
      ['Personal Frost chats', result.personalChats ? 'Authorized' : 'Per-chat only'],
      ['Signal sends', result.signalSend ? 'Authorized' : 'Off'],
      ['WhatsApp sends', result.whatsappSend ? 'Authorized' : 'Off']]) {
      node('dt', label, grantSummary); node('dd', String(value), grantSummary);
    }
    messagingStatus.textContent = result.configured ? 'Grant configured; channel status not verified.' : 'Authorization required.';
    grantCounts.textContent = `${result.callerCount} callers · ${result.signalSourceCount} Signal sources · ${result.signalRecipientCount} recipients · ${result.draftCount} drafts`;
    disable();
  }
  async function loadCalls() {
    if (stopped || running) return;
    refreshCalls.disabled = true; const token = generation, read = ++callsRead;
    try {
      const result = await api(options.callsEndpoint || '/api/frost/calls', { operation: 'readiness' });
      if (stopped || token !== generation || read !== callsRead) return;
      if (result.source !== 'frost-calls' || !Array.isArray(result.checks)) throw new Error('Unverified native call setup status.');
      number.textContent = result.outboundNumber ? `Existing outbound number: ${result.outboundNumber} (masked)` : 'No verified outbound number is configured.';
      checks.replaceChildren();
      for (const check of result.checks) node('li', `${check.ok ? 'OK' : 'Needs setup'} · ${check.message}`, checks);
      callsStatus.textContent = result.ready ? 'Setup checks pass. Calling not tested.' : 'Setup needs attention.';
      checkDetails.open = !result.ready;
      if (result.note) node('li', result.note, checks);
    } catch (error) { if (!stopped && token === generation && read === callsRead) { callsStatus.textContent = error.message; number.textContent = ''; checks.replaceChildren(); } }
    finally { if (!stopped) refreshCalls.disabled = running; }
  }
  async function loadMessaging() {
    if (stopped || running) return;
    refreshMessaging.disabled = true; const token = generation, read = ++messagingRead;
    try {
      const result = await api((options.messagingEndpoint || '/api/admin/communication/messaging') + '/get', {});
      if (!stopped && token === generation && read === messagingRead) showMessaging(result);
    } catch (error) {
      if (!stopped && token === generation && read === messagingRead) { state = null; grantSummary.replaceChildren(); grantCounts.textContent = ''; messagingStatus.textContent = error.message; disable(); }
    } finally { if (!stopped) refreshMessaging.disabled = running; }
  }
  async function change(prepare, confirmation) {
    if (stopped || running) return;
    running = true; const token = ++generation; disable();
    for (const controller of controllers) controller.abort();
    try {
      const input = await prepare();
      if (!await (options.confirm || (text => win.confirm(text)))(confirmation) || stopped || token !== generation) return;
      const result = await api((options.messagingEndpoint || '/api/admin/communication/messaging') + '/update', input);
      if (!stopped && token === generation) {
        showMessaging(result); messagingStatus.textContent = 'Permissions saved. No message sent; channel connection not verified.';
      }
    } catch (error) {
      if (!stopped && token === generation) { state = null; grantSummary.replaceChildren(); grantCounts.textContent = ''; messagingStatus.textContent = error.message + ' Reload before retrying; no automatic retry was made.'; }
    } finally { running = false; disable(); }
  }
  await Promise.all([loadCalls(), loadMessaging()]);
  ui.enhance(root);
  return { element: root,
    refresh: async () => { if (!stopped && !running) await Promise.all([loadCalls(), loadMessaging()]); },
    stop() { stopped = true; generation++; for (const controller of controllers) controller.abort(); state = null; disable(); },
  };
}
