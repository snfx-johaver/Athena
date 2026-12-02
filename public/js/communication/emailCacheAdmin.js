export async function mountEmailCacheAdmin(host, options = {}) {
  const doc = host.ownerDocument;
  const request = options.fetch || globalThis.fetch.bind(globalThis);
  const section = doc.createElement('section');
  section.className = 'communication-admin-card';
  const heading = doc.createElement('h3');
  heading.textContent = 'Email cache';
  const note = doc.createElement('p');
  note.textContent = 'Choose the historical acquisition window and local retention for each email source. Forever is the default. Changing this setting does not resume a paused source or immediately download the mailbox.';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const rows = doc.createElement('div');
  const refresh = doc.createElement('button');
  refresh.type = 'button';
  refresh.textContent = 'Refresh email sources';
  section.append(heading, note, status, rows, refresh);
  host.replaceChildren(section);

  async function api(body) {
    const response = await request('/api/admin/communication/corpus', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { ...await options.headers?.(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Email cache settings unavailable.');
    return result;
  }
  async function load() {
    const result = await api({ operation: 'sources' });
    rows.replaceChildren();
    const sources = result.sources.filter(source => source.type === 'email');
    if (!sources.length) {
      rows.textContent = 'Connect an email account to configure its cache.';
      return;
    }
    for (const source of sources) {
      const form = doc.createElement('form');
      const label = doc.createElement('label');
      label.textContent = source.label + ' cache period';
      const select = doc.createElement('select');
      select.className = 'input';
      for (const [value, text] of [['6months', '6 months'], ['1year', '1 year'], ['2years', '2 years'],
        ['3years', '3 years'], ['forever', 'Forever']]) {
        const option = doc.createElement('option');
        option.value = value; option.textContent = text; select.append(option);
      }
      if (!['6months', '1year', '2years', '3years', 'forever'].includes(source.config.emailCachePeriod)) {
        const custom = doc.createElement('option');
        custom.value = 'custom'; custom.textContent = 'Custom (previous setting)'; custom.disabled = true;
        select.append(custom);
      }
      select.value = source.config.emailCachePeriod || 'custom';
      label.append(select);
      const save = doc.createElement('button');
      save.type = 'submit'; save.textContent = 'Save email cache period';
      const state = doc.createElement('p');
      state.textContent = source.enabled ? 'Synchronization enabled.' : 'Synchronization paused.';
      form.append(label, save, state);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (select.value === 'custom') { status.textContent = 'Choose an email cache period before saving.'; return; }
        save.disabled = true;
        try {
          await api({ operation: 'configure', sourceId: source.id, config: { emailCachePeriod: select.value } });
          status.textContent = 'Email cache period saved. Coverage remains partial while bounded synchronization progresses.';
        } catch (error) { status.textContent = error.message; }
        finally { save.disabled = false; }
      });
      rows.append(form);
    }
  }
  refresh.addEventListener('click', async () => {
    refresh.disabled = true;
    try { await load(); status.textContent = ''; }
    catch (error) { status.textContent = error.message; }
    finally { refresh.disabled = false; }
  });
  try { await load(); } catch (error) { status.textContent = error.message; }
}
