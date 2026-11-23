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
  const rows = new Map();
  let revision = null, busy = false, lookupConfigured = false;
  function cancelLookup(entry) {
    entry.sequence++;
    clearTimeout(entry.timer);
    entry.controller?.abort();
    entry.timer = null; entry.controller = null;
  }
  function addLocation(name = '', address = '', resolution = null, existing = false) {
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
    const results = root.ownerDocument.createElement('div');
    results.className = 'navigator-location-results';
    results.setAttribute('role', 'group'); results.setAttribute('aria-label', 'Location lookup results');
    const feedback = root.ownerDocument.createElement('p');
    feedback.className = 'form-hint navigator-location-feedback'; feedback.setAttribute('role', 'status');
    feedback.textContent = resolution ? 'Pinned coordinates saved - Google Maps.'
      : existing ? 'Address only. Search and choose a result to pin coordinates.' : 'Type at least 3 characters, then choose a Google Maps result.';
    const entry = { label, location, resolution, resolvedAddress: address, requiresSelection: !existing,
      sequence: 0, controller: null, timer: null };
    rows.set(row, entry);
    async function lookup() {
      cancelLookup(entry); results.replaceChildren();
      const query = location.value.trim(), token = entry.sequence, baseRevision = revision;
      if (busy || !row.isConnected) return;
      if (!lookupConfigured) { feedback.textContent = 'Save the Google Maps server key before searching.'; return; }
      if (query.length < 3) { feedback.textContent = 'Type at least 3 characters to search.'; return; }
      const controller = new AbortController(); entry.controller = controller;
      const timeout = setTimeout(() => controller.abort(), 20000);
      const current = () => row.isConnected && form.isConnected && entry.sequence === token
        && revision === baseRevision && location.value.trim() === query;
      search.disabled = true; feedback.textContent = 'Searching Google Maps...';
      try {
        const requestHeaders = await headers();
        if (!current()) return;
        const response = await fetch('/api/admin/frost/navigator/lookup', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: requestHeaders,
          body: JSON.stringify({ expectedRevision: baseRevision, query }), signal: controller.signal,
        });
        const result = await response.json();
        if (!current()) return;
        if (!response.ok) throw new Error(result.message || 'Location lookup failed. Search again.');
        if (result.source !== 'navigator-place-lookup' || result.revision !== baseRevision || result.query !== query
            || !Array.isArray(result.places) || result.places.length > 5
            || result.places.some(place => !place || typeof place.name !== 'string' || typeof place.address !== 'string'
              || typeof place.placeId !== 'string' || !place.placeId
              || !Number.isFinite(place.coordinates?.latitude) || Math.abs(place.coordinates.latitude) > 90
              || !Number.isFinite(place.coordinates?.longitude) || Math.abs(place.coordinates.longitude) > 180)) {
          throw new Error('Invalid location lookup receipt. Search again.');
        }
        feedback.textContent = result.places.length ? 'Choose the exact result - Google Maps.' : 'No locations found. Refine the address and search again.';
        for (const place of result.places) {
          const choice = root.ownerDocument.createElement('button');
          choice.type = 'button'; choice.className = 'btn';
          choice.textContent = `${place.name} - ${place.address}`;
          choice.addEventListener('click', () => {
            if (busy || !current()) return;
            const selectedAddress = place.address.trim();
            if (!selectedAddress || selectedAddress.length > 250) {
              feedback.textContent = 'This address is too long to save. Refine the search and choose another result.'; return;
            }
            location.value = selectedAddress;
            entry.resolution = { placeId: place.placeId, coordinates: place.coordinates };
            entry.resolvedAddress = selectedAddress; entry.requiresSelection = false;
            results.replaceChildren(); feedback.textContent = 'Coordinates selected - Google Maps. Save Navigator setup to keep this location.';
          });
          results.append(choice);
        }
      } catch (error) {
        if (current()) feedback.textContent = error.name === 'AbortError' ? 'Location lookup timed out. Search again.' : error.message;
      } finally {
        clearTimeout(timeout);
        if (entry.sequence === token) { entry.controller = null; search.disabled = busy; }
      }
    }
    const search = widgetIconButton('Look up saved location', 'search', () => void lookup(), root.ownerDocument);
    const remove = widgetIconButton('Remove saved location', 'trash', () => {
      if (!busy) { cancelLookup(entry); rows.delete(row); row.remove(); }
    }, root.ownerDocument);
    search.classList.add('btn-icon');
    remove.classList.add('btn-icon');
    const actions = root.ownerDocument.createElement('div'); actions.className = 'navigator-location-actions';
    actions.append(search, remove);
    location.addEventListener('input', () => {
      cancelLookup(entry); results.replaceChildren();
      entry.resolution = null; entry.requiresSelection = true;
      feedback.textContent = 'Choose a new lookup result before saving this edited address.';
      search.disabled = busy;
      if (location.value.trim().length >= 3) entry.timer = setTimeout(() => void lookup(), 400);
    });
    row.append(label, location, actions, results, feedback); places.append(row);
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
            const entry = rows.get(row), address = entry.location.value.trim();
            if (entry.requiresSelection && !entry.resolution || entry.resolution && address !== entry.resolvedAddress) {
              throw new Error('Choose a lookup result for each new or edited address before saving.');
            }
            return { name: entry.label.value.trim(), address, ...(entry.resolution || {}) };
          }) } : {}) },
        clearKeys: clear.checked };
      for (const [row, entry] of rows) {
        const pending = entry.controller || entry.timer;
        cancelLookup(entry);
        row.querySelector('.navigator-location-results').replaceChildren();
        if (pending) row.querySelector('.navigator-location-feedback').textContent = 'Lookup cancelled while setup is refreshed or saved. Search again.';
      }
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
      lookupConfigured = result.serverKeyConfigured === true;
      if (places) {
        places.replaceChildren(); rows.clear();
        busy = false;
        for (const place of result.savedPlaces || []) addLocation(place.name, place.address,
          place.coordinates ? { placeId: place.placeId, coordinates: place.coordinates } : null, true);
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
      if (addPlace) {
        addPlace.disabled = !lookupConfigured;
        addPlace.title = lookupConfigured ? 'Add a saved location' : 'Save the Google Maps server key before adding locations';
      }
    }
  }
  controls.append(widgetIconButton('Load Navigator setup', 'refresh', () => void request('get'), root.ownerDocument),
    widgetIconButton('Save Navigator setup', 'save', () => void request('update'), root.ownerDocument));
  for (const button of controls.querySelectorAll('button')) button.classList.add('btn-icon');
  void request('get');
}
