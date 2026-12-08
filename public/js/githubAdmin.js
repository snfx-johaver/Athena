export async function mountGithubAdmin(root, { headers, initHelp }) {
  const field = name => root.querySelector('#github-' + name);
  const controls = ['save', 'test', 'reload', 'token', 'source', 'clear', 'repositories', 'default', 'widget-repository', 'excluded', 'discover'];
  let saved = null;
  let dirty = false;
  let discoveryInputs = [];
  let discovering = false;
  let discoveryGeneration = 0;
  let operationBusy = false;
  const status = (message, error = false) => {
    field('status').textContent = message;
    field('status').className = 'status-msg' + (error ? ' error' : '');
  };
  function tile(name, state, label, detail = '') {
    const element = field(name + '-state');
    element.dataset.state = state;
    element.querySelector('small').textContent = label;
    element.title = detail;
  }
  function busy(value) {
    operationBusy = value;
    controls.forEach(name => { field(name).disabled = value || !saved && name !== 'reload'; });
    field('test').disabled = value || !saved?.configured || dirty;
    field('discover').disabled = value || !saved?.configured || discovering;
    discoveryInputs.forEach(input => { input.disabled = value || !saved; });
    field('token').disabled ||= field('clear').checked;
    field('source').disabled ||= field('clear').checked;
  }
  function repositoryOptions() {
    const previous = field('default').value;
    const select = field('default');
    select.replaceChildren(new Option('No default', ''));
    field('repositories').value.split(/\r?\n/).forEach(line => {
      const match = /^(Private|Work)\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(line.trim());
      if (match && !Array.from(select.options).some(option => option.value === match[2])) {
        select.add(new Option(`${match[1]}: ${match[2]}`, match[2]));
      }
    });
    select.value = Array.from(select.options).some(option => option.value === previous) ? previous : '';
  }
  function render(data) {
    if (!data || typeof data.revision !== 'string' || typeof data.selected !== 'boolean'
        || typeof data.configured !== 'boolean' || !Array.isArray(data.candidates)
        || !Array.isArray(data.repositories) || typeof data.defaultRepository !== 'string'
        || typeof data.widgetRepository !== 'string') throw new Error('Invalid settings response.');
    saved = data;
    discoveryGeneration++;
    discovering = false;
    dirty = false;
    field('token').value = '';
    field('token').placeholder = data.configured ? '•••• (saved; leave blank to keep)' : 'Not configured';
    field('clear').checked = false;
    const source = field('source');
    source.replaceChildren(new Option(data.selected ? 'Keep current selection' : 'Choose explicitly, or paste a new token', ''));
    data.candidates.forEach(candidate => {
      const option = new Option(candidate.label + (candidate.state === 'available' ? '' : ' — unavailable'), candidate.id);
      option.disabled = candidate.state !== 'available';
      source.add(option);
    });
    field('repositories').value = data.repositories.map(entry => `${entry.domain} ${entry.repository}`).join('\n');
    repositoryOptions();
    field('default').value = data.defaultRepository;
    field('widget-repository').value = data.widgetRepository;
    field('excluded').value = (data.excludedRepositories || []).join('\n');
    field('discovered').replaceChildren();
    discoveryInputs = [];
    const labels = { saved: 'Encrypted · saved', cleared: 'Removed · fallbacks off',
      unavailable: 'Saved token unavailable', legacy: 'Selection needed', unset: 'Not configured' };
    tile('credential', data.configured ? 'unverified' : data.source === 'cleared' || data.source === 'unset' ? 'idle' : 'failed',
      labels[data.source] || 'Unknown', 'Configuration is not proof of GitHub permissions.');
    tile('access', 'idle', 'Not tested');
    field('selection-notice').textContent = data.conflict
      ? 'Different credentials found. Choose one to share; existing uses stay unchanged until you save a selection.'
      : !data.selected && data.candidates.length
        ? 'Reuse or replace a credential to share it across Athena. Existing uses stay unchanged until selected.'
        : data.source === 'unavailable' ? 'Replace the token or reuse an available credential. No fallback is used.'
          : '';
    busy(false);
  }
  async function request(path, options = {}) {
    let response, data;
    try {
      response = await fetch('/api/admin/github' + path, { ...options, headers: await headers(), cache: 'no-store' });
      data = await response.json();
    } catch { throw new Error('Request not confirmed.'); }
    if (!response.ok) throw new Error(data.error || 'GitHub settings unavailable.');
    return data;
  }
  async function load() {
    busy(true);
    status('Loading…');
    try {
      render(await request(''));
      status('');
      if (saved.configured) await discover();
    }
    catch {
      saved = null;
      tile('credential', 'failed', 'Unavailable');
      tile('access', 'idle', 'Not tested');
      field('token').value = '';
      status('Settings unavailable. Reload before saving.', true);
      busy(false);
    }
  }
  for (const name of ['token', 'source', 'clear', 'repositories', 'default', 'widget-repository', 'excluded']) {
    field(name).addEventListener('input', () => {
      dirty = true;
      if (name === 'repositories') repositoryOptions();
      if (name === 'excluded') {
        const excluded = new Set(field('excluded').value.split(/\r?\n/).map(name => name.trim().toLowerCase()));
        discoveryInputs.forEach(input => { input.checked = !excluded.has(input.value); });
      }
      if (name === 'clear' && field('clear').checked) {
        field('token').value = '';
        field('source').value = '';
      }
      tile('access', 'idle', 'Save changes to test');
      busy(false);
    });
  }
  field('save').addEventListener('click', async () => {
    if (!saved) return;
    let repositories;
    try {
      repositories = field('repositories').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
        const match = /^(Private|Work)\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(line);
        if (!match) throw new Error('Use Private owner/repo or Work org/repo, one per line.');
        return { domain: match[1], repository: match[2] };
      });
    } catch (error) { status(error.message, true); return; }
    const body = { revision: saved.revision, token: field('token').value.trim(), source: field('source').value,
      clear: field('clear').checked, repositories, defaultRepository: field('default').value,
      widgetRepository: field('widget-repository').value.trim(),
      excludedRepositories: field('excluded').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean) };
    if (body.clear && !window.confirm('Erase saved Athena GitHub tokens and disable environment fallbacks? Native and host credentials are unchanged.')) return;
    field('token').value = '';
    busy(true);
    status('Saving…');
    let loadRepositories = false;
    try {
      render(await request('', { method: 'PUT', body: JSON.stringify(body) }));
      status(saved.selected ? 'Saved' : 'Settings saved. Select a credential to finish sharing.');
      loadRepositories = saved.configured;
    } catch (error) {
      saved = null;
      tile('credential', 'failed', 'Save unconfirmed');
      tile('access', 'idle', 'Not tested');
      status(error.message + ' Reload before retrying.', true);
    } finally { busy(false); }
    if (loadRepositories) await discover();
  });
  async function discover({ refresh = false } = {}) {
    if (!saved?.configured) return;
    const snapshot = saved;
    const generation = ++discoveryGeneration;
    discovering = true;
    busy(operationBusy);
    status('Discovering owned repositories…');
    try {
      const data = await request('/repositories', { method: 'POST', body: JSON.stringify({ refresh }) });
      if (generation !== discoveryGeneration || saved !== snapshot) return;
      if (!Array.isArray(data.repositories) || data.repositories.some(entry => typeof entry?.repository !== 'string')) {
        throw new Error('Invalid repository discovery response.');
      }
      field('discovered').replaceChildren();
      discoveryInputs = [];
      const excluded = new Set(field('excluded').value.split(/\r?\n/).map(name => name.trim().toLowerCase()));
      data.repositories.forEach(entry => {
        const label = document.createElement('label');
        label.className = 'checkbox-label';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = entry.repository.toLowerCase();
        checkbox.checked = !excluded.has(entry.repository.toLowerCase());
        checkbox.addEventListener('change', () => {
          const excluded = new Set(field('excluded').value.split(/\r?\n/).map(name => name.trim().toLowerCase()));
          if (checkbox.checked) excluded.delete(entry.repository.toLowerCase());
          else excluded.add(entry.repository.toLowerCase());
          field('excluded').value = [...excluded].filter(Boolean).join('\n');
          dirty = true;
          tile('access', 'idle', 'Save changes to test');
          busy(false);
        });
        discoveryInputs.push(checkbox);
        label.append(checkbox, document.createTextNode(entry.repository));
        field('discovered').appendChild(label);
      });
      status(`${data.repositories.length} owned or explicitly approved repositories listed. Uncheck to exclude, then save. No action approvals changed.`);
    } catch (error) {
      if (generation === discoveryGeneration && saved === snapshot) status(error.message, true);
    } finally {
      if (generation === discoveryGeneration) {
        discovering = false;
        busy(operationBusy);
      }
    }
  }
  field('discover').addEventListener('click', () => discover({ refresh: true }));
  field('test').addEventListener('click', async () => {
    busy(true);
    tile('access', 'running', 'Checking…');
    status('');
    try {
      const result = await request('/test', { method: 'POST', body: '{}' });
      if (!['failed', 'unverified'].includes(result.state)
          || typeof result.label !== 'string' || typeof result.detail !== 'string') throw new Error('Invalid check response.');
      tile('access', result.state, result.label, result.detail);
      status(result.detail, result.state === 'failed');
    } catch {
      tile('access', 'failed', 'Check unavailable');
      status('Access check not confirmed. No GitHub writes were performed.', true);
    } finally { busy(false); }
  });
  field('reload').addEventListener('click', () => {
    if (!dirty || window.confirm('Discard unsaved GitHub changes and reload?')) return load();
  });
  initHelp(root);
  await load();
}
