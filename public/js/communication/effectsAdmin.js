export function mountEffectsAdmin(host, options) {
  const doc = host.ownerDocument;
  const root = doc.createElement('details');
  root.className = 'integration-details';
  const summary = doc.createElement('summary');
  summary.textContent = 'Effect ledger and scoped credentials';
  const explanation = doc.createElement('p');
  explanation.textContent = 'Locked effects may still be running. Verify provider state and that execution has stopped before resolving. A manual decision is logged and never resends an effect. Use separate private credentials for calls, messaging and the legacy To Do plugin; the widget bridge key cannot write this ledger.';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  const list = doc.createElement('div');
  const refresh = doc.createElement('button');
  refresh.type = 'button'; refresh.className = 'btn btn-sm'; refresh.textContent = 'Refresh locked effects';
  const previous = doc.createElement('button');
  previous.type = 'button'; previous.className = 'btn btn-sm'; previous.textContent = 'Previous page';
  const next = doc.createElement('button');
  next.type = 'button'; next.className = 'btn btn-sm'; next.textContent = 'Next page';
  let page = 0;
  async function request(url, body) {
    const response = await (options.fetch || fetch)(url, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
      headers: { ...await options.headers(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Effect operation was not confirmed.');
    return data;
  }
  for (const scope of ['calls', 'messaging', 'todo']) {
    const form = doc.createElement('form');
    const label = doc.createElement('label');
    const confirmation = doc.createElement('input');
    label.textContent = `Type ROTATE ${scope.toUpperCase()} EFFECTS BRIDGE to create the ${scope} credential`;
    confirmation.className = 'input'; confirmation.required = true; confirmation.autocomplete = 'off';
    label.append(confirmation);
    const submit = doc.createElement('button');
    submit.type = 'submit'; submit.className = 'btn btn-sm'; submit.textContent = `Rotate ${scope} credential`;
    const result = doc.createElement('textarea');
    result.className = 'input'; result.readOnly = true; result.hidden = true; result.autocomplete = 'off';
    result.setAttribute('aria-label', `${scope} private plugin configuration shown once`);
    const state = doc.createElement('p'); state.setAttribute('role', 'status');
    form.append(label, submit, result, state); root.append(form);
    form.addEventListener('submit', async event => {
      event.preventDefault(); submit.disabled = true; result.value = ''; result.hidden = true;
      try {
        const data = await request(`/api/admin/communication/bridge/effects/${scope}/rotate`, {
          confirmation: confirmation.value,
        });
        result.value = JSON.stringify({ effectsBaseUrl: window.location.origin, effectsBearer: data.token }, null, 2);
        result.hidden = false; confirmation.value = ''; state.textContent = data.warning;
      } catch (error) { state.textContent = error.message + ' Do not retry until the credential state is checked.'; }
      finally { submit.disabled = false; }
    });
    request(`/api/admin/communication/bridge/effects/${scope}`).then(data => {
      state.textContent = data.configured ? 'Credential configured; plugin connection not verified.' : 'Credential not configured.';
    }).catch(error => { state.textContent = error.message; });
  }
  async function load() {
    refresh.disabled = true; previous.disabled = true; next.disabled = true;
    try {
      const { effects, hasMore } = await request(`/api/admin/communication/effects?offset=${page * 100}`);
      list.replaceChildren();
      status.textContent = effects.length ? `${effects.length} locked effects on page ${page + 1}.` : 'No locked effects on this page.';
      previous.disabled = page === 0;
      next.disabled = !hasMore;
      for (const effect of effects) {
        const form = doc.createElement('form');
        const heading = doc.createElement('p');
        heading.textContent = `${effect.tool} — ${effect.state} — ${effect.action_id}`
          + (effect.task_id ? ` — task: ${effect.task_id}` : '')
          + (effect.external_ref ? ` — external ID: ${effect.external_ref}` : '');
        const noteLabel = doc.createElement('label');
        noteLabel.textContent = 'Evidence and reason for this decision (required)';
        const note = doc.createElement('textarea');
        note.required = true; note.maxLength = 1000; note.className = 'input';
        noteLabel.append(note);
        const decisionLabel = doc.createElement('label');
        decisionLabel.textContent = 'Decision';
        const decision = doc.createElement('select'); decision.className = 'input';
        for (const [value, text] of [['', 'Choose a decision'], ['succeeded', 'Mark done'], ['failed', 'Mark failed']]) {
          const option = doc.createElement('option'); option.value = value; option.textContent = text; decision.append(option);
        }
        decision.required = true; decisionLabel.append(decision);
        const checkLabel = doc.createElement('label');
        const check = doc.createElement('input'); check.type = 'checkbox'; check.required = true;
        const checkText = doc.createElement('span');
        checkText.textContent = ' I verified this effect is not running and understand this decision does not resend it.';
        checkLabel.append(check, checkText);
        const submit = doc.createElement('button'); submit.type = 'submit'; submit.className = 'btn btn-danger btn-sm';
        submit.textContent = 'Resolve effect';
        const result = doc.createElement('p'); result.setAttribute('role', 'status');
        form.append(heading, noteLabel, decisionLabel, checkLabel, submit, result);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (!check.checked || !decision.value || !note.value.trim()) return;
          submit.disabled = true;
          try {
            await request(`/api/admin/communication/effects/${encodeURIComponent(effect.action_id)}/resolve`, {
              state: effect.state, version: effect.version, decision: decision.value, note: note.value,
              confirmation: 'I VERIFIED THIS EFFECT IS NOT RUNNING',
            });
            result.textContent = 'Decision recorded. No effect was resent.';
            await load();
          } catch (error) {
            result.textContent = error.message + ' Refresh and inspect the effect before any further decision.';
          }
        });
        list.append(form);
      }
    } catch (error) { list.replaceChildren(); status.textContent = error.message; previous.disabled = true; next.disabled = true; }
    finally { refresh.disabled = false; }
  }
  refresh.addEventListener('click', load);
  previous.addEventListener('click', () => { if (page > 0) { page--; load(); } });
  next.addEventListener('click', () => { page++; load(); });
  root.prepend(summary, explanation);
  root.append(refresh, previous, next, status, list);
  host.replaceChildren(root);
  load();
}
