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
  panel.dataset.provider = provider;
  panel.dataset.widgetDetachable = 'true';
  const reader = provider === 'spotify' && options.reader === true;
  const browserDeviceId = 'browser:local';
  let browserPlayer = options.browserPlayer || null;
  let browserData = null;
  let unsubscribeBrowser = null;
  function addBrowserDevice() {
    if (provider !== 'spotify') return;
    const option = node('option', '', 'This device - Spotify browser player');
    option.value = browserDeviceId;
    devices.appendChild(option);
  }
  const title = node(reader ? 'h4' : 'h2', 'frost-cc-title', reader ? 'Spotify & Sonos' : provider === 'spotify' ? 'Spotify' : 'Sonos');
  const content = node('div', 'frost-media-content');
  const message = node('p', 'frost-media-message', 'Open the widget to connect to native music controls.');
  message.setAttribute('role', 'status');
  const deviceLabel = node('label', 'frost-media-label', 'Playback device');
  const devices = node('select');
  addBrowserDevice();
  devices.value = '';
  if (new URLSearchParams(window.location?.search || '').get('musicDevice') === 'browser') devices.value = browserDeviceId;
  devices.setAttribute('aria-label', provider + ' playback device');
  deviceLabel.appendChild(devices);
  const helpText = 'Sonos plays directly through OpenClaw. Spotify Connect lists devices available to your account. '
    + 'For Google Home, start Spotify casting from the Spotify app, then refresh devices. '
    + 'Transfer between Sonos and Connect moves the current Spotify track, not the queue; TV/line-in cannot be moved.';
  const now = node('div', 'frost-media-now');
  const paths = {
    previous: 'M6 5v14M19 5 8 12l11 7Z',
    play: 'm8 5 11 7-11 7Z',
    pause: 'M8 5v14M16 5v14',
    next: 'M18 5v14M5 5l11 7-11 7Z',
    volume: 'M11 5 6 9H3v6h3l5 4ZM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14',
    mute: 'M11 5 6 9H3v6h3l5 4ZM16 9l5 6M21 9l-5 6',
    transfer: 'M3 8V5h18v14h-7M3 12a7 7 0 0 1 7 7M3 16a3 3 0 0 1 3 3M3 20h.01',
    refresh: 'M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 6M18 17a7 7 0 0 1-12 1l-2-6',
    search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
    more: 'm6 9 6 6 6-6',
    music: 'M9 18V5l11-2v13M9 8l11-2M9 18a3 3 0 1 1-3-3h3M20 16a3 3 0 1 1-3-3h3',
    device: 'M3 4h18v13H3ZM8 21h8M12 17v4',
    power: 'M12 3v9M6 6a9 9 0 1 0 12 0',
    info: 'M12 11v6M12 7h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
    minimize: 'M5 12h14',
    expand: 'M5 12h14M12 5v14',
    playlist: 'M3 5h14M3 10h14M3 15h7M16 15v6M13 18h6',
    album: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  };
  function icon(name) {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', paths[name]);
    svg.appendChild(path);
    return svg;
  }
  const cover = node('div', 'frost-media-cover');
  const coverImage = node('img', 'frost-media-artwork');
  coverImage.alt = '';
  coverImage.hidden = true;
  coverImage.decoding = 'async';
  coverImage.referrerPolicy = 'no-referrer';
  const placeholder = node('div', 'frost-media-cover-placeholder');
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.appendChild(icon('music'));
  cover.append(placeholder, coverImage);
  const details = node('div', 'frost-media-track');
  const track = node('strong', 'frost-media-track-title', 'No current reading');
  const artist = node('span', 'frost-media-artist');
  const album = node('span', 'frost-media-album');
  const spotifyLink = node('a', 'frost-media-help', 'Open in Spotify');
  spotifyLink.target = '_blank';
  spotifyLink.rel = 'noopener noreferrer';
  spotifyLink.hidden = true;
  const stateRow = node('div', 'frost-media-state');
  const equalizer = node('span', 'frost-media-equalizer');
  equalizer.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 4; i++) equalizer.appendChild(node('i'));
  const state = node('span');
  stateRow.append(equalizer, state);
  details.append(track, artist, album, stateRow, spotifyLink);
  now.append(cover, details);
  const artworkMessage = node('p', 'frost-media-help');
  artworkMessage.hidden = true;
  coverImage.addEventListener('error', () => {
    coverImage.hidden = true;
    placeholder.hidden = false;
    artworkMessage.hidden = false;
    artworkMessage.textContent = 'Album artwork could not be displayed.';
  });
  const transport = node('div', 'frost-media-transport');
  const button = (text, iconName, handler, parent = transport) => {
    const element = node('button', 'frost-media-icon-button');
    element.type = 'button';
    element.title = text;
    element.setAttribute('aria-label', text);
    element.appendChild(icon(iconName));
    element.addEventListener('click', handler);
    parent.appendChild(element);
    return element;
  };
  button('Previous', 'previous', () => void control('previous'));
  const play = button('Play', 'play', () => void control('play'));
  play.className += ' frost-media-primary';
  button('Pause', 'pause', () => void control('pause'));
  button('Next', 'next', () => void control('next'));
  const volumeRow = node('div', 'frost-media-volume');
  const volumeLabel = node('label');
  const volumeHeading = node('span', 'frost-media-volume-heading');
  const volumeText = node('span', '', 'Volume');
  const volume = node('input');
  volume.type = 'range';
  volume.min = '0';
  volume.max = '100';
  volume.value = '0';
  volume.setAttribute('aria-label', provider + ' volume');
  const volumeValue = node('output', '', 'Unknown');
  volumeHeading.append(volumeText, volumeValue);
  volumeLabel.append(volumeHeading, volume);
  volume.addEventListener('input', () => { volumeValue.textContent = volume.value + '%'; });
  volume.addEventListener('change', () => void control('volume', { value: Number(volume.value) }));
  volumeRow.append(volumeLabel);
  const mute = button('Mute Sonos speaker', 'mute', () => void control('mute', { value: !snapshot?.status.muted }), volumeRow);
  let transfer;
  if (provider === 'spotify') transfer = button('Transfer playback', 'transfer', () => void control('transfer',
    transferSourceId ? { sourceDeviceId: transferSourceId } : {}), transport);
  const deviceRow = node('div', 'frost-media-device-row');
  deviceRow.appendChild(deviceLabel);
  let browserConnect;
  let browserDisconnect;
  if (provider === 'spotify') {
    browserConnect = button('Connect Spotify on this device', 'device', () => void run('connect', async current => {
      devices.value = browserDeviceId;
      const local = await getBrowserPlayer();
      if (current !== generation) return;
      await local.connect();
      if (current !== generation) return;
      await renderBrowser();
      libraryLoaded = false;
      results.replaceChildren();
      if (reader) await loadQueue(current);
      await loadInitialLibrary(current);
    }), deviceRow);
    browserDisconnect = button('Disconnect Spotify on this device', 'power', () => void run('disconnect', async current => {
      if (browserPlayer) await browserPlayer.disconnect();
      if (current === generation) { await renderBrowser(); results.replaceChildren(); libraryLoaded = false; }
    }), deviceRow);
  }
  button(reader ? 'Refresh playback, devices and Spotify queue' : 'Refresh devices', 'refresh', () => void load(), deviceRow);
  button(helpText, 'info', () => {}, deviceRow);
  content.append(now, artworkMessage, transport, volumeRow, deviceRow, message);
  panel.append(title, content);

  let queueItems;
  let queueMessage;
  if (reader) {
    const queue = node('section', 'frost-media-queue');
    const heading = node('h5', '', 'Spotify up next');
    const help = node('p', 'frost-media-help', 'Your Spotify account queue, separate from Reader feed episodes and Sonos queues. '
      + 'Moving the current item to Sonos does not move this queue.');
    queueMessage = node('p', 'frost-media-help', 'Spotify queue has not been refreshed.');
    queueMessage.setAttribute('role', 'status');
    queueItems = node('ol', 'frost-media-results');
    queueItems.setAttribute('aria-label', 'Spotify up next');
    queue.append(heading, help, queueMessage, queueItems);
    content.appendChild(queue);
  }
  let query;
  let type;
  let results;
  let more;
  let searchButton;
  let lastSearch = null;
  let nextOffset = null;
  let libraryLoaded = false;
  let browseType = 'playlist';
  let resultMode = 'library';
  let resultTitle;
  const libraryButtons = [];
  if (provider === 'spotify') {
    const libraryTabs = node('div', 'frost-media-library-tabs');
    const libraryBody = node('div', 'frost-media-library-body');
    let minimized = !reader;
    libraryBody.hidden = minimized;
    const minimize = button(reader ? 'Minimize music library' : 'Expand music library', reader ? 'minimize' : 'expand', () => {
      minimized = !minimized;
      libraryBody.hidden = minimized;
      const label = minimized ? 'Expand music library' : 'Minimize music library';
      minimize.title = label;
      minimize.setAttribute('aria-label', label);
      minimize.setAttribute('aria-expanded', String(!minimized));
      minimize.replaceChildren(icon(minimized ? 'expand' : 'minimize'));
    });
    minimize.setAttribute('aria-expanded', String(!minimized));
    for (const [value, label] of [['playlist', 'My playlists'], ['album', 'Saved albums']]) {
      const tab = button(label, value, () => void library(value, false), libraryTabs);
      tab.dataset.libraryType = value;
      tab.setAttribute('aria-pressed', String(value === browseType));
      libraryButtons.push(tab);
    }
    resultTitle = node('h3', 'frost-media-results-title', 'My playlists');
    libraryTabs.appendChild(minimize);
    content.append(libraryTabs, libraryBody);
    libraryBody.appendChild(resultTitle);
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
    if (reader) type.value = 'episode';
    typeLabel.appendChild(type);
    searchButton = button('Search', 'search', () => {}, form);
    searchButton.type = 'submit';
    form.prepend(queryLabel, typeLabel);
    results = node('div', 'frost-media-results');
    results.setAttribute('aria-label', 'My playlists');
    more = button('More results', 'more', () => void (resultMode === 'library' ? library(browseType, true) : search(true)), libraryBody);
    more.hidden = true;
    libraryBody.insertBefore(form, more);
    libraryBody.insertBefore(results, more);
    form.addEventListener('submit', event => { event.preventDefault(); void search(false); });
  }
  let active = false;
  let busy = false;
  let generation = 0;
  let requestController = null;
  let timer = null;
  let snapshot = null;
  let transferSourceId = '';
  async function getBrowserPlayer() {
    if (!browserPlayer) {
      const module = await import('./spotifyBrowserPlayer.js?v=1');
      browserPlayer = module.getSpotifyBrowserPlayer();
    }
    if (!unsubscribeBrowser) unsubscribeBrowser = browserPlayer.subscribe(() => {
      if (active && !busy && devices.value === browserDeviceId) void load();
    });
    return browserPlayer;
  }
  async function renderBrowser() {
    const current = generation;
    const reading = browserPlayer ? await browserPlayer.snapshot() : {
      connected: false, status: { playing: false, state: 'Connect Spotify on this device to play here.',
        title: '', artist: '', album: '', volume: null, muted: null },
    };
    if (current !== generation) return;
    browserData = reading;
    render({ devices: snapshot?.devices || [], selectedDeviceId: browserDeviceId,
      status: reading.status, checkedAt: new Date().toISOString() });
    if (reading.error) { message.hidden = false; message.textContent = reading.error; }
  }
  function updateControls() {
    const local = devices.value === browserDeviceId;
    const target = local ? { kind: 'browser', restricted: !browserData?.connected }
      : snapshot?.devices.find(device => device.id === devices.value);
    const playable = !!target && !target.restricted;
    for (const element of content.querySelectorAll('button, input, select')) element.disabled = !active || busy;
    for (const element of transport.querySelectorAll('button')) element.disabled = !active || busy || !playable;
    volume.disabled = !active || busy || !playable || snapshot?.status.volume === null;
    if (transfer) {
      transfer.disabled = !active || busy || !playable || local;
      transfer.title = local ? 'Choose music and press Play to listen here; Sonos queues are not transferred.'
        : target?.kind === 'sonos' ? 'Move the current Spotify track to this Sonos speaker' : 'Transfer playback to this device';
    }
    if (mute) {
      const label = snapshot?.status.muted ? 'Unmute' : 'Mute';
      mute.title = label;
      mute.setAttribute('aria-label', label);
      mute.replaceChildren(icon(snapshot?.status.muted ? 'volume' : 'mute'));
      mute.setAttribute('aria-pressed', String(snapshot?.status.muted === true));
      mute.disabled = !active || busy || !playable || !['sonos', 'cast', 'browser'].includes(target?.kind) || typeof snapshot?.status.muted !== 'boolean';
      if (!['sonos', 'cast', 'browser'].includes(target?.kind)) mute.title = 'Sonos or Google Cast mute; use volume for Spotify Connect';
    }
    if (browserConnect) {
      browserConnect.disabled = !active || busy || local && browserData?.connected === true;
      browserDisconnect.disabled = !active || busy || !browserPlayer;
    }
    volume.title = local && snapshot?.status.volume === null ? 'Use physical device volume controls when browser volume is unavailable (including iOS).' : '';
    for (const element of results?.querySelectorAll('button') || []) element.disabled = !active || busy || !playable;
    panel.setAttribute('aria-busy', String(busy));
    panel.dataset.animating = String(active && snapshot?.status.playing === true);
  }
  function render(data) {
    if (!data || !Array.isArray(data.devices) || !data.status) throw new Error('Invalid music snapshot');
    snapshot = data;
    devices.replaceChildren();
    addBrowserDevice();
    if (!data.devices.length && provider !== 'spotify') {
      const option = node('option', '', 'No devices available');
      option.value = '';
      devices.appendChild(option);
    }
    for (const device of data.devices) {
      const option = node('option', '', device.name + (device.restricted ? ' (restricted)' : '')
        + (provider === 'spotify' && device.kind === 'sonos' ? ' - Sonos LAN'
          : device.kind === 'cast' ? ' - Google Cast' : ''));
      option.value = device.id;
      option.disabled = device.restricted;
      devices.appendChild(option);
    }
    devices.value = data.selectedDeviceId || '';
    track.textContent = data.status.title || data.status.source || 'Track metadata unavailable';
    track.title = data.status.title || data.status.source || '';
    artist.textContent = data.status.artist || (data.status.title ? data.status.source || '' : '');
    artist.title = artist.textContent;
    album.textContent = data.status.album || '';
    album.title = album.textContent;
    const artwork = data.status.artwork;
    const safeArtwork = typeof artwork === 'string' && (artwork.length <= 262176
      && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(artwork)
      || devices.value === browserDeviceId && /^https:\/\/i\.scdn\.co\/image\/[a-f0-9]{40,64}$/.test(artwork));
    const spotifyItem = /^spotify:(track|episode):([A-Za-z0-9]{22})$/.exec(data.status.uri || '');
    spotifyLink.hidden = !spotifyItem;
    if (spotifyItem) spotifyLink.href = 'https://open.spotify.com/' + spotifyItem[1] + '/' + spotifyItem[2];
    else spotifyLink.removeAttribute('href');
    if (safeArtwork) {
      if (coverImage.getAttribute('src') !== artwork) {
        coverImage.setAttribute('src', artwork);
      }
      coverImage.alt = 'Album cover for ' + (data.status.album || data.status.title || 'current music');
    } else coverImage.removeAttribute('src');
    coverImage.hidden = !safeArtwork;
    placeholder.hidden = safeArtwork;
    artworkMessage.textContent = data.status.artworkMessage || (artwork && !safeArtwork ? 'Invalid album artwork.' : '');
    artworkMessage.hidden = !artworkMessage.textContent;
    panel.dataset.playing = String(data.status.playing === true);
    state.textContent = data.status.state;
    volume.value = String(data.status.volume ?? 0);
    volumeValue.textContent = data.status.volume === null ? 'Unknown' : data.status.volume + '%';
    message.textContent = '';
    message.hidden = true;
    now.title = 'Updated ' + window.SNFXTime.time(data.checkedAt);
    updateControls();
  }
  async function request(operation, body) {
    if (provider === 'spotify' && devices.value === browserDeviceId && ['queue', 'search', 'library'].includes(operation)) {
      if (!browserPlayer || !browserData?.connected) throw new Error('Connect Spotify on this device first.');
      return browserPlayer.request(operation, body);
    }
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
    message.hidden = false;
    message.textContent = operation === 'control' ? 'Updating...' : 'Loading...';
    try {
      await task(current);
    } catch (error) {
      if (current === generation) {
        message.hidden = false;
        message.textContent = error.message || 'Music request failed.';
      }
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
      let playbackError;
      try {
        if (devices.value === browserDeviceId) await renderBrowser();
        else {
          const data = await request('snapshot', devices.value ? { deviceId: devices.value } : {});
          if (current !== generation) return;
          render(data);
        }
      } catch (error) { playbackError = error; }
      if (current !== generation) return;
      if (reader) await loadQueue(current);
      if (current !== generation) return;
      if (playbackError) throw playbackError;
      if (devices.value === browserDeviceId && !browserData?.connected) return;
      await loadInitialLibrary(current);
    });
  }
  async function loadInitialLibrary(current) {
    if (provider !== 'spotify' || libraryLoaded || devices.value === browserDeviceId && !browserData?.connected) return;
    const collection = await request('library', { type: browseType, offset: 0 });
    if (current !== generation) return;
    renderResults(collection, false);
    libraryLoaded = true;
  }
  async function loadQueue(current) {
    queueMessage.textContent = 'Refreshing Spotify queue...';
    try {
      const data = await request('queue', {});
      if (current !== generation) return;
      if (data.availability === 'inactive') {
        if (data.items !== null || data.currentlyPlaying !== null) throw new Error('Invalid inactive Spotify queue');
        queueItems.replaceChildren();
        queueMessage.textContent = 'Spotify reports no active playback session. Your queue is unavailable, not empty. '
          + 'Refresh after Spotify has an active session on the device holding your queue. '
          + 'Saved episodes and Sonos queues are separate from Spotify up next.';
        return;
      }
      if (data.availability !== undefined && data.availability !== 'available') throw new Error('Invalid Spotify queue availability');
      if (!Array.isArray(data.items) || data.items.length > 100) throw new Error('Invalid Spotify queue');
      queueItems.replaceChildren();
      for (const item of data.items) {
        const row = node('li', 'frost-media-result');
        const label = node('div');
        label.append(node('strong', '', item.name), node('span', '', item.detail || item.type));
        row.appendChild(label);
        queueItems.appendChild(row);
      }
      queueMessage.textContent = (data.currentlyPlaying ? 'Currently playing on Spotify: ' + data.currentlyPlaying.name + '. ' : '')
        + (data.items.length ? `${data.items.length} upcoming items.` : 'No upcoming items in the Spotify queue.');
    } catch (error) {
      if (current !== generation) return;
      queueItems.replaceChildren();
      queueMessage.textContent = 'Spotify queue unavailable: ' + error.message;
    }
  }
  function control(action, values = {}) {
    const deviceId = devices.value;
    if (!deviceId) { message.textContent = 'Choose an available playback device.'; return; }
    return run('control', async current => {
      if (deviceId === browserDeviceId) {
        await browserPlayer.control(action, values);
        if (current === generation) { await renderBrowser(); if (reader) await loadQueue(current); }
        return;
      }
      const data = await request('control', { action, deviceId, ...values });
      if (data.accepted !== true) throw new Error('Music control was not confirmed. Refresh before retrying.');
      if (current === generation) {
        render(data);
        if (action === 'transfer') transferSourceId = '';
        if (reader) await loadQueue(current);
      }
    });
  }
  function renderResults(data, append) {
    if (!Array.isArray(data.items) || data.items.length > 10) throw new Error('Invalid Spotify results');
    if (!append) results.replaceChildren();
    for (const item of data.items) {
      const row = node('div', 'frost-media-result');
      const label = node('div');
      const name = node('strong', '', item.name);
      name.title = item.name;
      const detail = node('span', '', item.detail || item.type);
      detail.title = detail.textContent;
      label.append(name, detail);
      button('Play', 'play', () => void control('play', { uri: item.uri }), row)
        .setAttribute('aria-label', 'Play ' + item.name + ' on selected device');
      row.prepend(label);
      results.appendChild(row);
    }
    nextOffset = data.nextOffset;
    more.hidden = nextOffset === null;
    message.textContent = results.children.length ? '' : 'No items found.';
    if (data.unavailableCount) message.textContent += ` ${data.unavailableCount} unavailable Spotify items skipped.`;
    message.hidden = !message.textContent;
  }
  function setResultMode(mode, collection = browseType) {
    resultMode = mode;
    browseType = collection;
    for (const tab of libraryButtons) tab.setAttribute('aria-pressed', String(mode === 'library' && tab.dataset.libraryType === collection));
    resultTitle.textContent = mode === 'search' ? 'Search results' : collection === 'playlist' ? 'My playlists' : 'Saved albums';
    results.setAttribute('aria-label', resultTitle.textContent);
  }
  function library(collection, append) {
    if (append && nextOffset === null) return;
    return run('library', async current => {
      const data = await request('library', { type: collection, offset: append ? nextOffset : 0 });
      if (current !== generation) return;
      setResultMode('library', collection);
      renderResults(data, append);
      libraryLoaded = true;
    });
  }
  function search(append) {
    const selected = append ? lastSearch : { query: query.value.trim(), type: type.value };
    if (!selected?.query || append && nextOffset === null) return;
    return run('search', async current => {
      const data = await request('search', { ...selected, offset: append ? nextOffset : 0 });
      if (current !== generation) return;
      setResultMode('search');
      renderResults(data, append);
      lastSearch = selected;
    });
  }
  devices.addEventListener('change', () => {
    if (provider === 'spotify') {
      libraryLoaded = false;
      results.replaceChildren();
      lastSearch = null;
      nextOffset = null;
      more.hidden = true;
    }
    if (snapshot?.selectedDeviceId && snapshot.selectedDeviceId !== devices.value) transferSourceId = snapshot.selectedDeviceId;
    void load();
  });
  function stop() {
    active = false;
    generation++;
    busy = false;
    clearTimeout(timer);
    requestController?.abort();
    unsubscribeBrowser?.();
    unsubscribeBrowser = null;
    message.textContent = 'Music updates paused.';
    updateControls();
  }
  function clear() {
    stop();
    browserPlayer?.reset();
    browserData = null;
    snapshot = null;
    devices.replaceChildren();
    results?.replaceChildren();
    queueItems?.replaceChildren();
    if (queueMessage) queueMessage.textContent = 'Spotify queue has not been refreshed.';
    lastSearch = null;
    nextOffset = null;
    libraryLoaded = false;
    transferSourceId = '';
    if (provider === 'spotify') setResultMode('library', 'playlist');
    if (more) more.hidden = true;
    track.textContent = 'No current reading';
    artist.textContent = '';
    album.textContent = '';
    spotifyLink.hidden = true;
    spotifyLink.removeAttribute('href');
    coverImage.removeAttribute('src');
    coverImage.alt = '';
    coverImage.hidden = true;
    placeholder.hidden = false;
    artworkMessage.textContent = '';
    artworkMessage.hidden = true;
    panel.dataset.playing = 'false';
    state.textContent = '';
    if (query) query.value = '';
  }
  updateControls();
  return { element: panel, render, clear, stop, refresh: load,
    start() { if (active) return; active = true; generation++;
      if (!devices.children.length) { addBrowserDevice(); devices.value = ''; }
      if (browserPlayer) void getBrowserPlayer();
      void load(); } };
}
