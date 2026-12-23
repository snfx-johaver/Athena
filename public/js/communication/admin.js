import { communicationAdminUi } from './adminUi.js?v=3';

export async function mountCommunicationAdmin(host, options) {
  const doc = host.ownerDocument;
  const ui = communicationAdminUi(doc, options);
  host.classList.add('communication-admin');
  const accounts = doc.createElement('div');
  const emailCache = doc.createElement('div');
  const providers = doc.createElement('div');
  const effects = doc.createElement('div');
  const legacyTodo = doc.createElement('details');
  const legacyTodoSummary = doc.createElement('summary');
  legacyTodo.className = 'integration-details';
  legacyTodoSummary.textContent = 'Legacy To Do';
  const legacyTodoNote = doc.createElement('p');
  legacyTodoNote.textContent = 'Used when no shared account is selected. Existing native credentials stay unchanged.';
  legacyTodo.append(legacyTodoSummary, legacyTodoNote);
  const legacyTodoTemplate = doc.getElementById('widget-microsoft-todo-settings-template');
  if (legacyTodoTemplate) legacyTodo.append(legacyTodoTemplate.content.cloneNode(true));
  const native = doc.createElement('details');
  const nativeSummary = doc.createElement('summary');
  native.className = 'integration-details';
  nativeSummary.textContent = assistantText('Frost widget bridge');
  const nativeNote = doc.createElement('p');
  nativeNote.textContent = assistantText('Connect Frost widgets to the same accounts. Rotation revokes the previous bridge credential.');
  const nativeState = doc.createElement('p');
  nativeState.setAttribute('role', 'status');
  const nativeForm = doc.createElement('form');
  const nativeLabel = doc.createElement('label');
  nativeLabel.textContent = 'Type ROTATE NATIVE COMMUNICATION BRIDGE to generate a private bridge credential';
  const nativeConfirmation = doc.createElement('input');
  nativeLabel.className = 'form-group'; nativeConfirmation.className = 'input';
  nativeConfirmation.autocomplete = 'off'; nativeConfirmation.required = true;
  nativeLabel.append(nativeConfirmation);
  const rotate = doc.createElement('button');
  rotate.type = 'submit'; ui.action(rotate, 'Rotate bridge key', 'refresh');
  const privateConfig = doc.createElement('textarea');
  privateConfig.readOnly = true; privateConfig.hidden = true; privateConfig.rows = 7;
  privateConfig.className = 'input';
  privateConfig.autocomplete = 'off'; privateConfig.setAttribute('aria-label', 'Private OpenClaw plugin configuration, shown once');
  nativeForm.append(nativeLabel, rotate, privateConfig);
  native.append(nativeSummary, nativeNote, nativeState, nativeForm);
  ui.help(native, 'Widget bridge', assistantText('Pages use Athena directly; Frost widgets use the snfx-communication OpenClaw plugin. Save the generated private configuration in the existing native plugin. This is a local bridge credential, not a provider API key. Enable communication_read only for the authorized personal agent; writes still require human review.'));
  async function bridge(path = '', value) {
    const response = await fetch('/api/admin/communication/bridge' + path, {
      method: value ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
      headers: { ...await options.headers(), ...(value ? { 'Content-Type': 'application/json' } : {}) },
      ...(value ? { body: JSON.stringify(value) } : {}),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Bridge operation was not confirmed.');
    return body;
  }
  nativeForm.addEventListener('submit', async event => {
    event.preventDefault(); rotate.disabled = true; privateConfig.value = ''; privateConfig.hidden = true;
    try {
      const result = await bridge('/rotate', { confirmation: nativeConfirmation.value });
      privateConfig.value = JSON.stringify({ origin: window.location.origin, token: result.token }, null, 2);
      privateConfig.hidden = false; nativeConfirmation.value = '';
      nativeState.textContent = result.warning + assistantText(' Enable communication_read only for the existing authorized personal Frost agent. Sending or changing records requires explicit review in the shared widget; an AI-supplied confirmation does not authorize it.');
    } catch (error) { nativeState.textContent = error.message; }
    finally { rotate.disabled = false; }
  });
  bridge().then(result => {
    nativeState.textContent = result.configured ? 'Bridge key saved. Native connection not verified.'
      : 'Bridge setup required. Existing connections are unchanged.';
  }).catch(error => { nativeState.textContent = error.message; });
  const maintenance = doc.createElement('details');
  maintenance.className = 'integration-details';
  const summary = doc.createElement('summary');
  summary.textContent = 'Retire old Nexus reports permanently';
  const explanation = doc.createElement('p');
  explanation.textContent = 'Deletes retired Nexus reports, publication/action history and indexed source documents from the active database. The two personal boards are preserved byte-for-byte. External backups and upstream systems are not modified. Pending actions must be resolved first.';
  const form = doc.createElement('form');
  const label = doc.createElement('label');
  label.textContent = 'Type PERMANENTLY REMOVE NEXUS WORK HISTORY to confirm';
  const confirmation = doc.createElement('input');
  label.className = 'form-group'; confirmation.className = 'input';
  confirmation.required = true;
  confirmation.autocomplete = 'off';
  label.append(confirmation);
  const submit = doc.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-danger';
  submit.textContent = 'Permanently remove retired history';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  form.append(label, submit, status);
  maintenance.append(summary, explanation, form);
  host.replaceChildren(accounts, emailCache, providers, effects, legacyTodo, native, maintenance);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const response = await fetch('/api/admin/communication/retire-nexus-history', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { ...await options.headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: confirmation.value }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Removal was not confirmed.');
      status.textContent = `Removed ${data.result.boards} reports, ${data.result.publications} publications, ${data.result.knowledgeDocuments} indexed documents and ${data.result.embeddings} search chunks. Personal boards preserved.`;
      confirmation.value = '';
    } catch (error) {
      status.textContent = error.message + ' No automatic retry has been made.';
    } finally { submit.disabled = false; }
  });
  try {
    const { mountAccountsAdmin } = await import('./accountsAdmin.js?v=5');
    await mountAccountsAdmin(accounts, options);
  } catch (error) { accounts.textContent = 'Account setup could not be loaded: ' + error.message; }
  try {
    const { mountEmailCacheAdmin } = await import('./emailCacheAdmin.js?v=1');
    await mountEmailCacheAdmin(emailCache, options);
  } catch (error) { emailCache.textContent = 'Email cache settings could not be loaded: ' + error.message; }
  try {
    const { mountCommunicationProvidersAdmin } = await import('./providersAdmin.js?v=5');
    await mountCommunicationProvidersAdmin(providers, options);
  } catch (error) { providers.textContent = 'Native provider setup could not be loaded: ' + error.message; }
  try {
    const { mountEffectsAdmin } = await import('./effectsAdmin.js?v=2');
    mountEffectsAdmin(effects, options);
  } catch (error) { effects.textContent = 'Effect review could not be loaded: ' + error.message; }
  if (legacyTodoTemplate) {
    try {
      const { mountMicrosoftTodoAdmin } = await import('../frost/microsoftTodoAdmin.js?v=2');
      mountMicrosoftTodoAdmin(legacyTodo, options.headers);
    } catch (error) { legacyTodoNote.textContent = 'Existing native To Do setup could not be loaded: ' + error.message; }
  }
  ui.enhance(host);
}
import { assistantText } from '../frost/identity.js?v=4';

