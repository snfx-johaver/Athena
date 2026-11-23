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
  const places = form.querySelector('[data-navigator-saved-places]');
  const addPlace = form.querySelector('[data-navigator-add-place]');
  let revision = null, busy = false;
  function addLocation(name = '', address = '') {
    if (!places) return;
    if (busy || places.children.length >= 20) {
      status.textContent = busy ? 'Wait for Navigator setup to finish loading.' : 'Use at most 20 named locations.';
      return;
    }
    const row = root.ownerDocument.createElement('div');
    row.className = 'navigator-saved-place form-row';
    const label = root.ownerDocument.createElement('input');
    label.className = 'input'; label.maxLength = 40; label.value = name;
    label.placeholder = 'Home, Work, ...'; label.setAttribute('aria-label', 'Saved location name');
    const location = root.ownerDocument.createElement('input');
    location.className = 'input'; location.maxLength = 250; location.value = address;
    location.placeholder = 'Complete address'; location.setAttribute('aria-label', 'Saved location address');
    const remove = widgetIconButton('Remove saved location', 'trash', () => { if (!busy) row.remove(); }, root.ownerDocument);
    remove.classList.add('btn-icon');
    row.append(label, location, remove); places.append(row);
  }
  addPlace?.addEventListener('click', () => addLocation());
  async function request(action) {
    if (busy) return;
    if (action !== 'get' && !revision) {
      status.textContent = 'Load current native setup before saving.'; return;
    }
    busy = true;
    for (const field of form.querySelectorAll('button,input')) field.disabled = true;
    status.textContent = 'Contacting existing OpenClaw runtime...';
    try {
      const input = action === 'get' ? {} : { expectedRevision: revision,
        values: { serverKey: server.value.trim(), browserKey: browser.value.trim(), vectorMapId: mapId.value.trim(),
          ...(places ? { savedPlaces: [...places.children].map(row => {
            const fields = row.querySelectorAll('input');
            return { name: fields[0].value.trim(), address: fields[1].value.trim() };
          }) } : {}) },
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
      if (places) {
        places.replaceChildren();
        busy = false;
        for (const place of result.savedPlaces || []) addLocation(place.name, place.address);
        busy = true;
      }
      server.value = browser.value = ''; clear.checked = false; mapId.value = result.vectorMapId;
      server.placeholder = result.serverKeyConfigured ? 'Configured; blank keeps existing key' : 'Not configured';
      browser.placeholder = result.browserKeyConfigured ? 'Configured; blank keeps existing key' : 'Not configured';
      const mappingStatus = result.configured
        ? 'Google keys configured in private native storage. ' + (result.vectorMapId
          ? 'Vector map ID configured; live rendering still requires qualification.'
          : 'Standard map available; add a vector map ID for cinematic visuals.')
        : 'Google mapping is not configured. Save two authorized API keys; no API account or billing is created here.';
      status.textContent = (action === 'update' ? 'Navigator setup saved and verified. ' : '') + mappingStatus;
    } catch (error) { if (form.isConnected) status.textContent = error.message; }
    finally {
      busy = false;
      for (const field of form.querySelectorAll('button,input')) field.disabled = false;
    }
  }
  controls.append(widgetIconButton('Load Navigator setup', 'refresh', () => void request('get'), root.ownerDocument),
    widgetIconButton('Save Navigator setup', 'save', () => void request('update'), root.ownerDocument));
  for (const button of controls.querySelectorAll('button')) button.classList.add('btn-icon');
  void request('get');
}
