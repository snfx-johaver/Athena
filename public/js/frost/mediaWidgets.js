export function createMediaWidget(provider, options = {}) {
  const doc = options.document || document;
  const fetcher = options.fetch || ((url, init) => window.snfxCsrfFetch(url, init));
  const node = (tag, className = '', text = '') => {
    const element = doc.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const panel = node('section', 'frost-cc-panel frost-media-widget');
  panel.dataset.widgetDetachable = 'true';
  const title = node('h2', 'frost-cc-title', provider === 'spotify' ? 'Spotify' : 'Sonos');
  const content = node('div', 'frost-media-content');
  const message = node('p', 'frost-media-message', 'Open the widget to connect to native music controls.');
  message.setAttribute('role', 'status');
  const deviceLabel = node('label', 'frost-media-label', 'Playback device');
  const devices = node('select');
  devices.setAttribute('aria-label', provider + ' playback device');
  deviceLabel.appendChild(devices);
  const deviceHelp = node('p', 'frost-media-help', provider === 'spotify'
    ? 'Spotify Connect devices appear when Spotify is open. Configured Sonos speakers can play directly.'
    : 'Direct LAN control of your configured Sonos speakers.');
  const now = node('div', 'frost-media-now');
  const track = node('strong', '', 'No current reading');
  const artist = node('span');
  const state = node('span');
  now.append(track, artist, state);
  const transport = node('div', 'frost-media-transport');
  const button = (text, handler, parent = transport) => {
    const element = node('button', '', text);
    element.type = 'button';
    element.addEventListener('click', handler);
    parent.appendChild(element);
    return element;
  };
  button('Previous', () => void control('previous'));
  button('Play', () => void control('play'));
  button('Pause', () => void control('pause'));
  button('Next', () => void control('next'));
  const volumeRow = node('div', 'frost-media-volume');
  const volumeLabel = node('label', '', 'Volume');
  const volume = node('input');
  volume.type = 'range';
  volume.min = '0';
  volume.max = '100';
  volume.value = '0';
  volume.setAttribute('aria-label', provider + ' volume');
  const volumeValue = node('output', '', 'Unknown');
  volumeLabel.append(volume, volumeValue);
  volume.addEventListener('input', () => { volumeValue.textContent = volume.value + '%'; });
  volumeRow.append(volumeLabel);
  const applyVolume = button('Set volume', () => void control('volume', { value: Number(volume.value) }), volumeRow);
  let mute;
  let transfer;
  if (provider === 'sonos') mute = button('Mute', () => void control('mute', { value: !snapshot?.status.muted }), transport);
  else transfer = button('Transfer playback', () => void control('transfer'), transport);
  button('Refresh devices', () => void load(), content);
  content.append(deviceLabel, deviceHelp, now, transport, volumeRow, message);
  panel.append(title, content);

  let query;
  let type;
  let results;
  let more;
  let searchButton;
  let lastSearch = null;
  let nextOffset = null;
  if (provider === 'spotify') {
    const form = node('form', 'frost-media-search');
    const queryLabel = node('label', 'frost-media-label', 'Search Spotify');
    query = node('input');
    query.type = 'search';
    query.required = true;
    query.maxLength = 200;
    query.placeholder = 'Music, album, playlist or artist';
    queryLabel.appendChild(query);
    const typeLabel = node('label', 'frost-media-label', 'Search category');
    type = node('select');
    for (const [value, label] of [['track', 'Tracks'], ['album', 'Albums'], ['playlist', 'Playlists'],
      ['artist', 'Artists'], ['episode', 'Episodes'], ['show', 'Podcasts']]) {
      const option = node('option', '', label);
      option.value = value;
      type.appendChild(option);
    }
    typeLabel.appendChild(type);
    searchButton = button('Search', () => {}, form);
    searchButton.type = 'submit';
    form.prepend(queryLabel, typeLabel);
    results = node('div', 'frost-media-results');
    results.setAttribute('aria-label', 'Spotify search results');
    more = button('More results', () => void search(true), content);
    more.hidden = true;
    content.insertBefore(form, more);
    content.insertBefore(results, more);
    form.addEventListener('submit', event => { event.preventDefault(); void search(false); });
  }
  let active = false;
  let busy = false;
  let generation = 0;
  let requestController = null;
  let timer = null;
  let snapshot = null;
  function updateControls() {
    const target = snapshot?.devices.find(device => device.id === devices.value);
    const playable = !!target && !target.restricted;
    for (const element of content.querySelectorAll('button, input, select')) element.disabled = !active || busy;
    for (const element of transport.querySelectorAll('button')) element.disabled = !active || busy || !playable;
    volume.disabled = !active || busy || !playable || snapshot?.status.volume === null;
    applyVolume.disabled = volume.disabled;
    if (transfer) transfer.disabled = !active || busy || !playable || target.kind === 'sonos';
    if (mute) {
      mute.textContent = snapshot?.status.muted ? 'Unmute' : 'Mute';
      mute.setAttribute('aria-pressed', String(snapshot?.status.muted === true));
    }
    for (const element of results?.querySelectorAll('button') || []) element.disabled = !active || busy || !playable;
    panel.setAttribute('aria-busy', String(busy));
  }
  function render(data) {
    if (!data || !Array.isArray(data.devices) || !data.status) throw new Error('Invalid music snapshot');
    snapshot = data;
    devices.replaceChildren();
    if (!data.devices.length) {
      const option = node('option', '', 'No devices available');
      option.value = '';
      devices.appendChild(option);
    }
    for (const device of data.devices) {
      const option = node('option', '', device.name + (device.restricted ? ' (restricted)' : '')
        + (provider === 'spotify' && device.kind === 'sonos' ? ' - Sonos LAN' : ''));
      option.value = device.id;
      option.disabled = device.restricted;
      devices.appendChild(option);
    }
    devices.value = data.selectedDeviceId || '';
    track.textContent = data.status.title || 'No track reported';
    artist.textContent = data.status.artist || '';
    state.textContent = data.status.state;
    volume.value = String(data.status.volume ?? 0);
    volumeValue.textContent = data.status.volume === null ? 'Unknown' : data.status.volume + '%';
    message.textContent = 'Updated ' + new Date(data.checkedAt).toLocaleTimeString();
    updateControls();
  }
  async function request(operation, body) {
    const controller = new AbortController();
    requestController = controller;
    try {
      const response = await fetcher(`/api/frost/media/${provider}/${operation}`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(50000)]),
      });
      const data = await response.json();
      if (response.status === 401 || response.status === 403) {
        clear();
        message.textContent = 'Sign in again to use music controls.';
        throw new Error('Sign in again to use music controls.');
      }
      if (!response.ok) throw new Error(data.message || 'Music request failed. Refresh before retrying.');
      if (data.provider !== provider || data.operation !== operation) throw new Error('Music response did not match the request');
      return data;
    } finally { if (requestController === controller) requestController = null; }
  }
  async function run(operation, task) {
    if (!active || busy) return;
    clearTimeout(timer);
    busy = true;
    updateControls();
    const current = generation;
    message.textContent = operation === 'control' ? 'Sending control to the native music skill...' : 'Loading native music data...';
    try {
      await task(current);
    } catch (error) {
      if (current === generation) message.textContent = error.message || 'Music request failed.';
    } finally {
      if (current === generation) {
        busy = false;
        updateControls();
        if (active) timer = setTimeout(() => void load(), 15000);
      }
    }
  }
  function load() {
    return run('snapshot', async current => {
      const data = await request('snapshot', devices.value ? { deviceId: devices.value } : {});
      if (current === generation) render(data);
    });
  }
  function control(action, values = {}) {
    const deviceId = devices.value;
    if (!deviceId) { message.textContent = 'Choose an available playback device.'; return; }
    return run('control', async current => {
      const data = await request('control', { action, deviceId, ...values });
      if (data.accepted !== true) throw new Error('Music control was not confirmed. Refresh before retrying.');
      if (current === generation) render(data);
    });
  }
  function search(append) {
    const selected = append ? lastSearch : { query: query.value.trim(), type: type.value };
    if (!selected?.query || append && nextOffset === null) return;
    return run('search', async current => {
      const data = await request('search', { ...selected, offset: append ? nextOffset : 0 });
      if (current !== generation) return;
      if (!Array.isArray(data.items) || data.items.length > 10) throw new Error('Invalid Spotify search result');
      if (!append) results.replaceChildren();
      for (const item of data.items) {
        const row = node('div', 'frost-media-result');
        const label = node('div');
        label.append(node('strong', '', item.name), node('span', '', item.detail || item.type));
        button('Play', () => void control('play', { uri: item.uri }), row)
          .setAttribute('aria-label', 'Play ' + item.name + ' on selected device');
        row.prepend(label);
        results.appendChild(row);
      }
      lastSearch = selected;
      nextOffset = data.nextOffset;
      more.hidden = nextOffset === null;
      message.textContent = results.children.length ? 'Choose a result to play on the selected device.' : 'No matching results.';
      if (data.unavailableCount) message.textContent += ` Spotify returned ${data.unavailableCount} unavailable results on this page; these cannot be played.`;
    });
  }
  devices.addEventListener('change', () => void load());
  function stop() {
    active = false;
    generation++;
    busy = false;
    clearTimeout(timer);
    requestController?.abort();
    message.textContent = 'Music updates paused.';
    updateControls();
  }
  function clear() {
    stop();
    snapshot = null;
    devices.replaceChildren();
    results?.replaceChildren();
    lastSearch = null;
    nextOffset = null;
    if (more) more.hidden = true;
    track.textContent = 'No current reading';
    artist.textContent = '';
    state.textContent = '';
    if (query) query.value = '';
  }
  updateControls();
  return { element: panel, render, clear, stop, refresh: load,
    start() { if (active) return; active = true; generation++; void load(); } };
}
