export async function mountCommunicationProvidersAdmin(host, options = {}) {
  const doc = host.ownerDocument;
  const fetcher = options.fetch || globalThis.fetch.bind(globalThis);
  const win = options.window || globalThis.window;
  const node = (tag, text = '', parent) => {
    const item = doc.createElement(tag); item.textContent = text; parent?.append(item); return item;
  };
  const root = node('section'); root.className = 'communication-providers-admin';
  node('h3', 'Calls and private messaging', root);
  node('p', 'These integrations retain their existing OpenClaw channel accounts and official Voice Call lifecycle. No credentials are copied to Athena, imported, rotated or reconnected by this panel.', root);
  const calls = node('details', '', root); calls.open = true;
  node('summary', 'Twilio · existing native Voice Call setup', calls);
  const callsStatus = node('p', '', calls); callsStatus.setAttribute('role', 'status'); callsStatus.setAttribute('aria-live', 'polite');
  const number = node('p', '', calls), checks = node('ul', '', calls);
  node('p', 'Twilio Account SID, auth token/SecretRefs, webhook configuration, destination restrictions and retention remain in the existing native configuration. Secrets are never read or prefilled here, so saved credentials are preserved. This panel has no native configuration-write endpoint; resolve the returned setup checks with the existing runtime owner.', calls);
  const consoleLink = node('a', 'Open Twilio console', calls);
  consoleLink.href = 'https://console.twilio.com/'; consoleLink.target = '_blank'; consoleLink.rel = 'noopener noreferrer';
  const teams = node('details', '', root);
  node('summary', 'Microsoft personal Teams · capability limits', teams);
  node('p', 'Personal Microsoft accounts do not provide the organizational Microsoft Graph call-record API. This integration does not expose Teams personal call logs, dialing, recording or messaging controls. Connecting a personal Microsoft account for supported Mail, Calendar, Contacts or To Do services does not grant those Teams capabilities. No Teams credentials or fake Connect/Save controls are requested here.', teams);
  const messaging = node('details', '', root); messaging.open = true;
  node('summary', 'WhatsApp and Signal · existing native authorization', messaging);
  node('p', 'This changes private-message authorization only, never provider/channel login or runtime configuration. Signal reads cover explicitly authorized ingested personal transcripts, not an account inbox. WhatsApp history remains source-specific native reads. Every send still requires subsequent native human approval of the exact target and text.', messaging);
  const messagingStatus = node('p', '', messaging); messagingStatus.setAttribute('role', 'status'); messagingStatus.setAttribute('aria-live', 'polite');
  const grantSummary = node('dl', '', messaging);
  const edit = node('details', '', messaging);
  node('summary', 'Authorize or replace exact personal-session bindings', edit);
  node('p', 'Existing bindings are deliberately not returned by the native status API. Supply the complete intended replacement; blank binding fields never mean “keep existing.” Use current native session IDs and lifecycle revisions, not conversation UUIDs or guessed values. Replacement invalidates outstanding drafts and never sends a message.', edit);
  const form = node('form', '', edit);
  const field = (label, type = 'text', multiline = false) => {
    const wrapper = node('label', label, form);
    const item = node(multiline ? 'textarea' : 'input', '', wrapper);
    if (!multiline) item.type = type;
    item.setAttribute('aria-label', label); item.autocomplete = 'off';
    if (multiline) { item.rows = 4; item.maxLength = 20000; } else item.maxLength = 80;
    return item;
  };
  const agent = field('Owning native agent ID'); agent.required = true;
  const callers = field('Personal caller bindings (JSON array: sessionKey, sessionId, lifecycleRevision)', 'text', true);
  callers.required = true; callers.placeholder = '[]';
  const sources = field('Authorized ingested Signal source bindings (JSON array)', 'text', true);
  sources.value = '[]';
  const recipients = field('Approved Signal recipients (one exact international telephone number per line)', 'text', true);
  const flags = {};
  for (const [key, label] of [['signalRead', 'Authorize bounded Signal transcript reads'],
    ['whatsappRead', 'Authorize supported native WhatsApp reads'], ['signalSend', 'Authorize exact-draft Signal sends'],
    ['whatsappSend', 'Authorize exact-draft WhatsApp sends']]) flags[key] = field(label, 'checkbox');
  let state = null, stopped = false, running = false, generation = 0, callsRead = 0, messagingRead = 0;
  const controllers = new Set();
  const buttons = [];
  function button(parent, label, action) {
    const item = node('button', label, parent); item.type = 'button'; item.setAttribute('aria-label', label);
    item.addEventListener('click', () => void action()); buttons.push(item); return item;
  }
  const replace = button(form, 'Confirm and replace private messaging grant', async () => {
    await change(async () => {
      if (!state) throw new Error('Refresh native authorization status before making changes.');
      const grant = { agentId: agent.value.trim(), callers: JSON.parse(callers.value),
        signalSources: JSON.parse(sources.value || '[]'), signalRecipients: recipients.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) };
      for (const [key, input] of Object.entries(flags)) grant[key] = input.checked === true;
      return { expectedRevision: state.revision, grant, confirmation: 'REPLACE PRIVATE MESSAGING GRANT' };
    }, 'Replace the entire native private messaging grant with these exact bindings and permissions? Existing outstanding drafts will be invalidated. Channel accounts, provider credentials and runtime configuration are unchanged.');
  });
  form.addEventListener('submit', event => { event.preventDefault(); if (!running) replace.click?.(); });
  const revoke = button(messaging, 'Revoke private messaging authorization', async () => {
    await change(async () => {
      if (!state?.configured) throw new Error('No current native grant is configured.');
      return { expectedRevision: state.revision, grant: null, confirmation: 'REVOKE PRIVATE MESSAGING GRANT' };
    }, 'Revoke the current private messaging grant and invalidate outstanding drafts? This does not disconnect channels, delete messages or change provider credentials.');
  });
  const refreshCalls = button(calls, 'Refresh Twilio setup checks (no call)', () => loadCalls());
  const refreshMessaging = button(messaging, 'Refresh private messaging authorization', () => loadMessaging());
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
    for (const [label, value] of [['Grant configured', result.configured ? 'Yes' : 'No'],
      ['Signal transcript read permission', result.signalRead ? 'Authorized' : 'Not authorized'],
      ['WhatsApp native read permission', result.whatsappRead ? 'Authorized' : 'Not authorized'],
      ['Signal exact-draft send permission', result.signalSend ? 'Authorized' : 'Not authorized'],
      ['WhatsApp exact-draft send permission', result.whatsappSend ? 'Authorized' : 'Not authorized'],
      ['Authorized personal callers', result.callerCount], ['Ingested Signal sources', result.signalSourceCount],
      ['Approved Signal recipients', result.signalRecipientCount], ['Retained native draft ledger entries', result.draftCount]]) {
      node('dt', label, grantSummary); node('dd', String(value), grantSummary);
    }
    messagingStatus.textContent = 'Current native grant status loaded. Permission flags are not provider connection or delivery evidence.';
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
      callsStatus.textContent = (result.ready ? 'Configuration checks pass; carrier reachability is not verified. ' : 'Native call setup needs attention. ') + (result.note || '');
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
      if (!stopped && token === generation && read === messagingRead) { state = null; grantSummary.replaceChildren(); messagingStatus.textContent = error.message; disable(); }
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
        showMessaging(result); messagingStatus.textContent = 'Native authorization change verified. Existing channel credentials and runtime configuration are unchanged; no message was sent.';
      }
    } catch (error) {
      if (!stopped && token === generation) { state = null; grantSummary.replaceChildren(); messagingStatus.textContent = error.message + ' Reload before retrying; no automatic retry was made.'; }
    } finally { running = false; disable(); }
  }
  await Promise.all([loadCalls(), loadMessaging()]);
  return { element: root,
    refresh: async () => { if (!stopped && !running) await Promise.all([loadCalls(), loadMessaging()]); },
    stop() { stopped = true; generation++; for (const controller of controllers) controller.abort(); state = null; disable(); },
  };
}
