const receiptUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const receiptHash = /^[0-9a-f]{64}$/;

function receiptJson(value) {
  return JSON.stringify(value, null, 2).replace(/[\u007f-\uffff]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function createApprovalReceiptView(host, { accountScope, fetch: fetcher = fetch } = {}) {
  const doc = host.ownerDocument;
  const heading = doc.createElement('h3');
  heading.textContent = 'App effect approvals';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  const refreshButton = doc.createElement('button');
  refreshButton.type = 'button';
  refreshButton.textContent = 'Refresh approvals';
  const list = doc.createElement('div');
  host.append(heading, status, refreshButton, list);
  host.hidden = true;
  let generation = 0, viewToken = 0, scope = null, loading = false, busy = false, locked = false, signature = null;

  function clear() {
    generation++;
    viewToken++;
    scope = null;
    loading = false;
    busy = false;
    locked = false;
    signature = null;
    list.replaceChildren();
    status.textContent = '';
    host.hidden = true;
    refreshButton.disabled = false;
  }

  function valid(intent) {
    return intent && receiptUuid.test(intent.id || '') && receiptHash.test(intent.briefHash || '')
      && ['messaging.send', 'twilio.call'].includes(intent.tool)
      && intent.action && typeof intent.action === 'object' && !Array.isArray(intent.action)
      && intent.origin && typeof intent.origin === 'object' && !Array.isArray(intent.origin)
      && intent.owner && typeof intent.owner === 'object' && !Array.isArray(intent.owner)
      && typeof intent.canApprove === 'boolean' && Number.isFinite(Date.parse(intent.expiresAt));
  }

  function field(card, label, value) {
    const title = doc.createElement('strong');
    title.textContent = label;
    const text = doc.createElement('pre');
    text.className = 'frost-cc-receipt-brief';
    text.textContent = value;
    card.append(title, text);
  }

  function render(intents) {
    viewToken++;
    const token = viewToken;
    list.replaceChildren();
    host.hidden = !intents.length;
    for (const intent of intents) {
      const card = doc.createElement('section');
      card.className = 'frost-cc-task-approval';
      field(card, 'Tool', intent.tool);
      field(card, 'Complete action', receiptJson(intent.action));
      field(card, 'Authenticated owner', receiptJson(intent.owner));
      field(card, 'Origin', receiptJson(intent.origin));
      field(card, 'Brief hash', intent.briefHash);
      field(card, 'Expires', intent.expiresAt);
      const note = doc.createElement('p');
      note.textContent = intent.canApprove ? 'Review the complete action before deciding.'
        : 'Approval unavailable: the action origin or session generation is not verified.';
      const actions = doc.createElement('div');
      actions.className = 'frost-cc-task-actions';
      const approve = doc.createElement('button');
      approve.type = 'button';
      approve.textContent = 'Approve';
      approve.disabled = !intent.canApprove;
      const deny = doc.createElement('button');
      deny.type = 'button';
      deny.textContent = 'Deny';
      const decide = async decision => {
        if (busy || locked || token !== viewToken || scope !== accountScope()) return;
        if (decision === 'approve' && !intent.canApprove) return;
        if (Date.parse(intent.expiresAt) <= Date.now()) {
          locked = true;
          approve.disabled = deny.disabled = true;
          status.textContent = 'This intent has expired. Refresh approvals before deciding.';
          return;
        }
        busy = true;
        generation++;
        loading = false;
        refreshButton.disabled = true;
        for (const button of list.querySelectorAll('button')) button.disabled = true;
        const requestScope = scope;
        const requestGeneration = generation;
        try {
          const csrf = window.snfxRefreshCsrfToken
            ? await window.snfxRefreshCsrfToken() : window.snfxCsrfToken?.();
          if (requestGeneration !== generation || requestScope !== accountScope()) return;
          if (!csrf) throw new Error('CSRF token unavailable');
          const response = await fetcher(`/api/frost/approval-receipts/${encodeURIComponent(intent.id)}/decision`, {
            method: 'POST', cache: 'no-store',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify({ briefHash: intent.briefHash, decision }),
          });
          const result = await response.json();
          if (!response.ok || result.id !== intent.id || result.decision !== decision) {
            throw new Error('Decision was not confirmed');
          }
          if (requestGeneration !== generation || requestScope !== accountScope()) return;
          status.textContent = 'Decision recorded. This does not confirm that an effect was sent or executed.';
          signature = null;
        } catch (_error) {
          if (requestGeneration !== generation || requestScope !== accountScope()) return;
          locked = true;
          status.textContent = 'Decision not confirmed. No automatic retry was made; refresh approvals before deciding again.';
        } finally {
          if (requestGeneration === generation && requestScope === accountScope()) {
            busy = false;
            refreshButton.disabled = false;
          }
        }
      };
      approve.addEventListener('click', () => { void decide('approve'); });
      deny.addEventListener('click', () => { void decide('deny'); });
      actions.append(approve, deny);
      card.append(note, actions);
      list.append(card);
    }
  }

  async function refresh({ manual = false } = {}) {
    const currentScope = accountScope();
    if (scope !== currentScope) {
      clear();
      scope = currentScope;
    }
    if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope) || loading || busy || locked && !manual) return;
    loading = true;
    const requestScope = scope, requestGeneration = ++generation;
    try {
      const response = await fetcher('/api/frost/approval-receipts', { cache: 'no-store' });
      if (requestGeneration !== generation || requestScope !== accountScope()) return;
      if (response.status === 403) {
        viewToken++;
        list.replaceChildren();
        host.hidden = true;
        signature = null;
        locked = false;
        return;
      }
      if (!response.ok) throw new Error('Approval review unavailable');
      const payload = await response.json();
      if (requestGeneration !== generation || requestScope !== accountScope()) return;
      if (!Array.isArray(payload.intents) || !payload.intents.every(valid)) throw new Error('Invalid approval data');
      const next = JSON.stringify(payload.intents);
      if (signature !== next || locked) render(payload.intents);
      signature = next;
      locked = false;
      status.textContent = '';
    } catch (_error) {
      if (requestGeneration !== generation || requestScope !== accountScope()) return;
      viewToken++;
      list.replaceChildren();
      signature = null;
      host.hidden = false;
      status.textContent = locked
        ? 'Decision not confirmed and approval review is unavailable. No automatic retry was made; refresh to check again.'
        : 'Approval review unavailable. Refresh to check again.';
    } finally {
      if (requestGeneration === generation) loading = false;
    }
  }
  refreshButton.addEventListener('click', () => { void refresh({ manual: true }); });
  return { refresh, clear };
}
