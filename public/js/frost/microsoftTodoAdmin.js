export function mountMicrosoftTodoAdmin(root, headers) {
  const form = root.querySelector('[data-todo-admin]');
  if (!form) return;
  const status = form.querySelector('[role="status"]');
  const client = form.querySelector('[name="clientId"]');
  const tenant = form.querySelector('[name="tenant"]');
  const list = form.querySelector('[name="defaultListId"]');
  const signIn = form.querySelector('[data-todo-signin]');
  const code = form.querySelector('[data-todo-code]');
  let revision = null;
  let running = false;
  let timer = null;
  let generation = 0;
  async function request(action, body) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch('/api/admin/frost/todo/' + action, {
        method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: await headers(attempt > 0),
        body: JSON.stringify(body), signal: AbortSignal.timeout(50000),
      });
      const result = await response.json();
      // This rejection occurs before the native operation; no uncertain write is retried.
      if (attempt === 0 && response.status === 403 && result.error === 'Invalid CSRF token') continue;
      if (!response.ok) throw new Error(result.message || result.error || 'Microsoft To Do setup failed.');
      return result;
    }
  }
  function show(result, populate = true) {
    revision = result.revision;
    if (populate) {
      client.value = result.values.clientId;
      tenant.value = result.values.tenant;
      list.value = result.values.defaultListId;
    }
    status.textContent = result.connected ? 'Microsoft account connected. Tasks and edits are owned by OpenClaw.'
      : result.configured ? 'Settings saved. Connect your Microsoft account to finish setup.' : 'Save your Microsoft app details, then connect.';
  }
  async function poll(current) {
    if (current !== generation || !form.isConnected) return;
    try {
      const result = await request('poll', { expectedRevision: revision });
      if (current !== generation || !form.isConnected) return;
      if (result.pending) timer = setTimeout(() => void poll(current), result.interval);
      else { show(result, false); signIn.hidden = true; }
    } catch (error) {
      if (current === generation && form.isConnected) status.textContent = error.message + ' Start sign-in again if the code expired.';
    }
  }
  form.addEventListener('click', async event => {
    const button = event.target.closest('[data-todo-action]');
    if (!button || running) return;
    event.preventDefault();
    running = true;
    generation++;
    const current = generation;
    clearTimeout(timer);
    signIn.hidden = true;
    for (const control of form.querySelectorAll('button')) control.disabled = true;
    status.textContent = 'Contacting native OpenClaw...';
    const action = button.dataset.todoAction;
    try {
      if (action !== 'get' && !revision) throw new Error('Load connection status before changing settings.');
      const body = action === 'get' ? {} : action === 'update' || action === 'disconnect'
        ? { expectedRevision: revision, values: { clientId: client.value.trim(), tenant: tenant.value.trim(),
          defaultListId: list.value.trim() }, ...(action === 'disconnect' ? { disconnect: true } : {}) }
        : { expectedRevision: revision };
      const result = await request(action === 'disconnect' ? 'update' : action, body);
      if (!form.isConnected || current !== generation) return;
      show(result, action !== 'connect');
      if (action === 'connect') {
        const link = form.querySelector('[data-todo-link]');
        link.href = result.verificationUri;
        code.textContent = result.userCode;
        signIn.hidden = false;
        status.textContent = 'Open Microsoft sign-in and enter this code. Waiting for your consent...';
        timer = setTimeout(() => void poll(current), result.interval);
      }
    } catch (error) { if (form.isConnected) status.textContent = error.message; }
    finally {
      running = false;
      for (const control of form.querySelectorAll('button')) control.disabled = false;
    }
  });
  form.querySelector('[data-todo-action="get"]').click();
}
