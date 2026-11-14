import { widgetIconButton } from './widgetIcons.js?v=2';

export function mountNavigatorAdmin(root, headers) {
  const form = root.querySelector('[data-navigator-admin]');
  if (!form || form.dataset.mounted) return;
  form.dataset.mounted = 'true';
  const status = form.querySelector('[role="status"]');
  const server = form.querySelector('[name="serverKey"]');
  const browser = form.querySelector('[name="browserKey"]');
  const mapId = form.querySelector('[name="vectorMapId"]');
  const clear = form.querySelector('[name="clearKeys"]');
  const controls = form.querySelector('[data-navigator-admin-controls]');
  let revision = null, busy = false;
  async function request(action) {
    if (busy) return;
    if (action !== 'get' && !revision) {
      status.textContent = 'Load current native setup before saving.'; return;
    }
    busy = true;
    for (const button of controls.querySelectorAll('button')) button.disabled = true;
    status.textContent = 'Contacting existing OpenClaw runtime...';
    try {
      const input = action === 'get' ? {} : { expectedRevision: revision,
        values: { serverKey: server.value.trim(), browserKey: browser.value.trim(), vectorMapId: mapId.value.trim() },
        clearKeys: clear.checked };
      const response = await fetch('/api/admin/frost/navigator/' + action, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: await headers(),
        body: JSON.stringify(input), signal: AbortSignal.timeout(20000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Navigator setup failed.');
      if (!/^[a-f0-9]{64}$/.test(result.revision || '') || typeof result.vectorMapId !== 'string') {
        throw new Error('Invalid native setup receipt. Reload status before retrying.');
      }
      if (!form.isConnected) return;
      revision = result.revision;
      server.value = browser.value = ''; clear.checked = false; mapId.value = result.vectorMapId;
      server.placeholder = result.serverKeyConfigured ? 'Configured; blank keeps existing key' : 'Not configured';
      browser.placeholder = result.browserKeyConfigured ? 'Configured; blank keeps existing key' : 'Not configured';
      status.textContent = result.configured
        ? 'Google keys configured in private native storage. ' + (result.vectorMapId
          ? 'Vector map ID configured; live rendering still requires qualification.'
          : 'Standard map available; add a vector map ID for cinematic visuals.')
        : 'Google mapping is not configured. Save two authorized API keys; no API account or billing is created here.';
    } catch (error) { if (form.isConnected) status.textContent = error.message; }
    finally {
      busy = false;
      for (const button of controls.querySelectorAll('button')) button.disabled = false;
    }
  }
  controls.append(widgetIconButton('Load Navigator setup', 'refresh', () => void request('get'), root.ownerDocument),
    widgetIconButton('Save Navigator setup', 'save', () => void request('update'), root.ownerDocument));
  void request('get');
}
