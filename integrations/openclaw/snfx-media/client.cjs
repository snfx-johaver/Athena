'use strict';
const { execFile } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const TYPES = ['track', 'album', 'artist', 'playlist', 'episode', 'show'];
const ACTIONS = ['play', 'pause', 'next', 'previous', 'volume', 'mute', 'transfer'];
const SEARCH_LIMIT = 10;
const QUEUE_LIMIT = 100;
const MAX_ARTWORK_BYTES = 192 * 1024;
function validArtwork(value) {
  if (typeof value !== 'string' || value.length > MAX_ARTWORK_BYTES * 4 / 3 + 32) return false;
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return false;
  const bytes = Buffer.from(match[2], 'base64');
  return bytes.length <= MAX_ARTWORK_BYTES && bytes.toString('base64') === match[2]
    && (match[1] === 'jpeg' ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      : match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP');
}
async function readArtworkResponse(response, maxBytes, subject = 'Album artwork') {
  if (!response.ok) fail(subject + ' service returned an error');
  if (Number(response.headers.get('content-length')) > maxBytes) fail(subject + ' is too large');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) fail(subject + ' is too large');
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally { await reader.cancel(); }
}
function artworkUrl(value, configured) {
  const url = new URL(value);
  const spotify = url.protocol === 'https:' && ['i.scdn.co', 'mosaic.scdn.co',
    'image-cdn-ak.spotifycdn.com', 'image-cdn-fa.spotifycdn.com'].includes(url.hostname)
    && !url.port;
  const sonos = url.protocol === 'http:' && url.port === '1400' && url.pathname === '/getaa'
    && configured.some(speaker => speaker.ip === url.hostname);
  if ((!spotify && !sonos) || url.username || url.password || url.hash) fail('Album artwork source is not allowed');
  return url.href;
}
const fail = message => { throw new Error(message); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function validateRequest(input) {
  if (!object(input) || !['sonos', 'spotify'].includes(input.provider)
      || !['snapshot', 'search', 'library', 'queue', 'control'].includes(input.operation)) fail('Invalid music request');
  const keys = input.operation === 'search' ? ['provider', 'operation', 'type', 'query', 'offset']
    : input.operation === 'library' ? ['provider', 'operation', 'type', 'offset']
    : input.operation === 'control' ? ['provider', 'operation', 'action', 'deviceId', 'sourceDeviceId', 'uri', 'value']
      : input.operation === 'queue' ? ['provider', 'operation']
      : ['provider', 'operation', 'deviceId'];
  if (Object.keys(input).some(key => !keys.includes(key))) fail('Invalid music request');
  if (input.operation === 'queue' && input.provider !== 'spotify') fail('Invalid Spotify queue request');
  for (const id of [input.deviceId, input.sourceDeviceId]) {
    if (id !== undefined && (typeof id !== 'string'
        || !/^(?:(?:sonos|cast):)?[a-zA-Z0-9_-]{1,128}$/.test(id))) fail('Invalid music device');
  }
  if (input.operation === 'library' && (input.provider !== 'spotify' || !['playlist', 'album'].includes(input.type)
      || !Number.isInteger(input.offset ?? 0) || (input.offset ?? 0) < 0 || (input.offset ?? 0) > 1000)) {
    fail('Invalid music library request');
  }
  if (input.operation === 'search') {
    if (input.provider !== 'spotify' || !TYPES.includes(input.type)
        || typeof input.query !== 'string' || !input.query.trim() || input.query.length > 200
        || /[\x00-\x1f\x7f]/.test(input.query) || input.query.trim().startsWith('-')
        || !Number.isInteger(input.offset ?? 0) || (input.offset ?? 0) < 0 || (input.offset ?? 0) > 1000) {
      fail('Invalid music search');
    }
  }
  if (input.operation === 'control') {
    if (!ACTIONS.includes(input.action) || !input.deviceId) fail('Choose a music device');
    if (input.action === 'volume' && (!Number.isInteger(input.value) || input.value < 0 || input.value > 100)) {
      fail('Volume must be between 0 and 100');
    }
    if (input.action === 'mute' && typeof input.value !== 'boolean') fail('Invalid mute request');
    if (input.action === 'transfer' && input.provider !== 'spotify') fail('Invalid transfer request');
    if (input.sourceDeviceId !== undefined && input.action !== 'transfer') fail('Unexpected transfer source');
    if (input.value !== undefined && !['volume', 'mute'].includes(input.action)) fail('Unexpected control value');
    if (input.uri !== undefined && (input.action !== 'play'
        || !/^spotify:(track|album|artist|playlist|episode|show):[a-zA-Z0-9]{22}$/.test(input.uri))) fail('Invalid Spotify item');
  } else if (input.uri !== undefined || input.value !== undefined) fail('Invalid music request');
  return input;
}
function validateSpeakers(value = []) {
  if (!Array.isArray(value) || value.length > 32) fail('Invalid Sonos speaker configuration');
  const ids = new Set();
  return value.map(item => {
    const octets = typeof item?.ip === 'string' ? item.ip.split('.').map(Number) : [];
    const privateIp = net.isIP(item?.ip || '') === 4 && (octets[0] === 10
      || octets[0] === 192 && octets[1] === 168 || octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31);
    if (!object(item) || Object.keys(item).some(key => !['id', 'name', 'ip'].includes(key))
        || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id || '') || ids.has(item.id) || !privateIp
        || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 100) fail('Invalid Sonos speaker configuration');
    ids.add(item.id);
    return { id: item.id, name: item.name, ip: item.ip };
  });
}
function validateCastDevices(value = []) {
  if (!Array.isArray(value) || value.length > 32) fail('Invalid Cast device configuration');
  const devices = validateSpeakers(value.map(item => ({ id: item?.id, name: item?.name, ip: item?.ip })));
  return devices.map((item, index) => {
    const source = value[index];
    if (Object.keys(source).some(key => !['id', 'name', 'ip', 'model'].includes(key))
        || !/^[a-f0-9]{32}$/.test(item.id) || typeof source.model !== 'string'
        || !source.model.trim() || source.model.length > 100) fail('Invalid Cast device configuration');
    return { ...item, model: source.model };
  });
}
const text = value => typeof value === 'string' ? value.slice(0, 300) : '';
function spotifyDevices(raw) {
  if (!Array.isArray(raw) || raw.length > 100 || raw.some(item => !object(item)
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(item.id || '') || typeof item.name !== 'string'
      || typeof item.is_restricted !== 'boolean' || typeof item.is_active !== 'boolean')) fail('Invalid Spotify devices response');
  return raw.map(item => ({ id: item.id, name: text(item.name), active: item.is_active,
    restricted: item.is_restricted, volume: Number.isInteger(item.volume_percent) ? item.volume_percent : null }));
}
function projectSearch(raw, input) {
  const unavailable = item => object(item) && item.id === '' && item.uri === '' && item.name === '' && item.type === input.type;
  if (!object(raw) || raw.type !== input.type || raw.offset !== (input.offset ?? 0)
      || !Array.isArray(raw.items) || raw.items.length > SEARCH_LIMIT || !Number.isInteger(raw.total)
      || raw.total < raw.items.length || raw.items.some(item => !object(item)
        || typeof item.name !== 'string' || !unavailable(item)
          && !new RegExp(`^spotify:${input.type}:[a-zA-Z0-9]{22}$`).test(item.uri))) {
    fail('Invalid Spotify search response');
  }
  const next = (input.offset ?? 0) + raw.items.length;
  if (next < raw.total && !raw.items.length) fail('Spotify search pagination made no progress');
  const available = raw.items.filter(item => !unavailable(item));
  return { unavailableCount: raw.items.length - available.length,
    items: available.map(item => ({ uri: item.uri, name: text(item.name), type: input.type,
    detail: Array.isArray(item.artists) ? item.artists.map(text).join(', ').slice(0, 300)
      : text(item.owner || item.publisher) })),
    nextOffset: next < raw.total && next <= 1000 ? next : null };
}
function projectQueue(raw) {
  // spogo also emits null for unavailable playback; it cannot prove an empty queue.
  if (!object(raw) || !Array.isArray(raw.queue) || raw.queue.length > QUEUE_LIMIT) {
    fail('Invalid Spotify queue response');
  }
  const item = value => {
    const match = /^spotify:(track|episode):[a-zA-Z0-9]{22}$/.exec(value?.uri || '');
    if (!object(value) || !match || typeof value.name !== 'string' || !value.name.trim()) {
      fail('Invalid Spotify queue item');
    }
    return { type: match[1], uri: value.uri, name: text(value.name),
      detail: text(value.show || value.publisher || (Array.isArray(value.artists)
        ? value.artists.filter(artist => typeof artist === 'string').join(', ') : '')) };
  };
  return { availability: 'available', currentlyPlaying: raw.currently_playing == null ? null : item(raw.currently_playing),
    items: raw.queue.map(item), checkedAt: new Date().toISOString() };
}
function projectStatus(provider, raw, deviceId) {
  if (!object(raw)) fail('Invalid music status response');
  if (provider === 'spotify') {
    if (typeof raw.is_playing !== 'boolean' || !object(raw.device)) fail('Invalid Spotify status response');
    const item = raw.item || raw.track || {};
    return { playing: raw.is_playing, state: raw.device.id ? (raw.is_playing ? 'Playing' : 'Paused') : 'No active playback device',
      deviceId: text(raw.device.id), title: text(item.name || item.title), artist: Array.isArray(item.artists)
        ? item.artists.map(artist => typeof artist === 'string' ? text(artist) : text(artist.name)).join(', ') : '',
      album: text(typeof item.album === 'string' ? item.album : item.album?.name),
      volume: Number.isInteger(raw.device.volume_percent) ? raw.device.volume_percent : null, muted: null };
  }
  if (!object(raw.transport) || typeof raw.transport.State !== 'string' || !Number.isInteger(raw.volume)
      || raw.volume < 0 || raw.volume > 100 || typeof raw.mute !== 'boolean') fail('Invalid Sonos status response');
  const uri = text(raw.position?.TrackURI);
  const source = /^x-sonos-htastream:/i.test(uri) ? 'TV audio'
    : /^x-rincon-stream:/i.test(uri) ? 'Line-in'
      : /^(?:spotify:|x-sonos-spotify:)/i.test(uri) ? 'Spotify on Sonos'
        : /^x-sonosapi-(?:stream|radio|hls):/i.test(uri) ? 'Sonos radio'
          : /^x-rincon-queue:/i.test(uri) ? 'Sonos queue'
            : /^https?:/i.test(uri) ? 'Sonos network stream' : '';
  return { playing: raw.transport.State === 'PLAYING', state: text(raw.transport.State), deviceId,
    title: text(raw.nowPlaying?.title), artist: text(raw.nowPlaying?.artist), album: text(raw.nowPlaying?.album),
    source, volume: raw.volume, muted: raw.mute };
}
function runCli(binary, args, { signal, env }) {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { signal, env, timeout: 25000, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
      if (error) return reject(new Error(signal?.aborted ? 'Music request cancelled'
        : 'Native music command failed. Check account authorization, device availability and native logs.'));
      resolve(stdout);
    });
  });
}
function currentSpotifyUri(raw) {
  const value = raw.item?.uri || raw.track?.uri || raw.position?.TrackURI || '';
  let decoded;
  try { decoded = decodeURIComponent(value); } catch { fail('Current track URI is invalid'); }
  return /spotify:(?:track|episode):[a-zA-Z0-9]{22}(?=$|[?&#])/.exec(decoded)?.[0] || '';
}
function createMediaClient({ speakers = () => [], castDevices = () => [], defaultSpeakerId = () => '', run = runCli, fetchImpl = fetch,
  wait = () => new Promise(resolve => setTimeout(resolve, 500)), stateDir = process.env.OPENCLAW_STATE_DIR
  || path.join(os.homedir(), '.openclaw') } = {}) {
  const busy = new Set();
  const artworkCache = new Map();
  const castConnections = new Map();
  async function cover(raw, speaker, configured, signal, assertCurrent) {
    const item = raw.item || raw.track;
    const source = speaker ? raw.albumArtURL : item?.uri;
    if (!source) return { artwork: null, artworkMessage: '' };
    const key = JSON.stringify([source, configured.map(device => device.ip)]);
    const cached = artworkCache.get(key);
    if (cached && Date.now() - cached.at < 300000) return { artwork: cached.artwork, artworkMessage: '' };
    const currentSignal = AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]);
    const get = url => fetchImpl(url, { signal: currentSignal, redirect: 'error', credentials: 'omit' });
    try {
      assertCurrent();
      let url;
      if (speaker) url = artworkUrl(source, configured);
      else {
        const match = /^spotify:(track|episode):([a-zA-Z0-9]{22})$/.exec(source);
        if (!match) fail('Album artwork item is not supported');
        const endpoint = new URL('https://open.spotify.com/oembed');
        endpoint.searchParams.set('url', `https://open.spotify.com/${match[1]}/${match[2]}`);
        const metadata = JSON.parse((await readArtworkResponse(await get(endpoint.href), 65536)).toString('utf8'));
        url = artworkUrl(metadata.thumbnail_url, configured);
      }
      const response = await get(url);
      const mime = response.headers.get('content-type')?.split(';')[0].trim();
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) fail('Unsupported album artwork format');
      const bytes = await readArtworkResponse(response, MAX_ARTWORK_BYTES);
      currentSignal.throwIfAborted();
      assertCurrent();
      const artwork = `data:${mime};base64,${bytes.toString('base64')}`;
      if (!validArtwork(artwork)) fail('Invalid album artwork image');
      if (artworkCache.size >= 8) artworkCache.delete(artworkCache.keys().next().value);
      artworkCache.set(key, { at: Date.now(), artwork });
      return { artwork, artworkMessage: '' };
    } catch (error) {
      signal?.throwIfAborted();
      assertCurrent();
      return { artwork: null, artworkMessage: 'Album artwork unavailable: ' + (currentSignal.aborted
        ? 'request timed out.' : 'source could not be loaded safely.') };
    }
  }
  async function execute(input, signal, assertCurrent = () => {}, includeArtwork = true) {
    validateRequest(input);
    if (busy.has(input.provider)) fail('Music request already in progress; refresh before retrying');
    busy.add(input.provider);
    try {
      assertCurrent();
      signal?.throwIfAborted();
      const isSpotify = input.provider === 'spotify';
      const configured = validateSpeakers(speakers());
      const casts = isSpotify ? validateCastDevices(castDevices()) : [];
      const env = { ...process.env, XDG_CONFIG_HOME: path.join(stateDir, 'tool-config') };
      async function castCommand(target, action, value) {
        assertCurrent();
        signal?.throwIfAborted();
        const output = await run(path.join(stateDir, 'tool-venvs', 'frost-cast-probe', 'bin', 'python'),
          [path.join(__dirname, 'cast.py'), JSON.stringify({ target, action, ...(value !== undefined ? { value } : {}) })],
          { signal, env });
        assertCurrent();
        signal?.throwIfAborted();
        let result;
        try { result = JSON.parse(output); } catch { fail('Invalid native Cast receipt'); }
        if (!object(result) || !/^[a-zA-Z0-9_-]{0,128}$/.test(result.spotifyDeviceId || '')
            || !Number.isInteger(result.volume) || result.volume < 0 || result.volume > 100
            || typeof result.muted !== 'boolean') fail('Invalid native Cast receipt');
        if (result.spotifyDeviceId) castConnections.set(target.id, result.spotifyDeviceId);
        return result;
      }
      async function command(args, json = true, targetSpeaker = null) {
        assertCurrent();
        signal?.throwIfAborted();
        const output = await run(targetSpeaker ? 'sonos' : 'spogo',
          targetSpeaker ? [...args, '--ip', targetSpeaker.ip, '--format', 'json', '--timeout', '10s']
            : ['--engine', 'web', '--auth', 'oauth', '--no-input', ...(json ? ['--json'] : []), ...args], { signal, env });
        assertCurrent();
        signal?.throwIfAborted();
        if (!json) return null;
        try { return JSON.parse(output); } catch { fail('Native music returned invalid JSON'); }
      }
      if (input.operation === 'search') return { provider: input.provider, operation: input.operation,
        ...projectSearch(await command(['search', input.type, input.query.trim(), '--limit', String(SEARCH_LIMIT),
          '--offset', String(input.offset ?? 0)]), input) };
      if (input.operation === 'library') {
        const raw = await command(['library', input.type + 's', 'list', '--limit', String(SEARCH_LIMIT),
          '--offset', String(input.offset ?? 0)]);
        if (!object(raw)) fail('Invalid Spotify library response');
        return { provider: input.provider, operation: input.operation,
          ...projectSearch({ ...raw, type: input.type, offset: input.offset ?? 0 }, input) };
      }
      if (input.operation === 'queue') {
        const raw = await command(['queue', 'show']);
        if (object(raw) && raw.queue === null && raw.currently_playing == null) {
          const playback = await command(['status']);
          if (object(playback) && playback.is_playing === false && object(playback.device)
              && playback.device.id === '' && playback.item == null && playback.track == null) {
            return { provider: input.provider, operation: input.operation, availability: 'inactive',
              currentlyPlaying: null, items: null, checkedAt: new Date().toISOString() };
          }
        }
        return { provider: input.provider, operation: input.operation, ...projectQueue(raw) };
      }
      const preferred = defaultSpeakerId();
      if (preferred && !configured.some(item => item.id === preferred)) fail('Default Sonos speaker is not configured');
      const selectedId = input.deviceId || (isSpotify && preferred ? 'sonos:' + preferred
        : isSpotify ? '' : preferred || configured[0]?.id);
      const speaker = configured.find(item => item.id === (isSpotify ? selectedId.replace(/^sonos:/, '') : selectedId)
        && (!isSpotify || selectedId.startsWith('sonos:')));
      const cast = casts.find(item => 'cast:' + item.id === selectedId);
      if (!isSpotify && !speaker) fail('Sonos speaker is not configured in native media settings');
      let devices = [
        ...(isSpotify ? spotifyDevices(await command(['device', 'list'])).map(item => ({ ...item, kind: 'spotify' })) : []),
        ...configured.map(({ id, name }) => ({ id: isSpotify ? 'sonos:' + id : id, name,
          kind: 'sonos', active: id === speaker?.id, restricted: false, volume: null })),
        ...casts.map(({ id, name }) => ({ id: 'cast:' + id, name, kind: 'cast',
          active: false, restricted: false, volume: null })),
      ];
      let castStatus = cast ? await castCommand(cast, input.operation === 'control'
        && ['play', 'transfer', 'next', 'previous'].includes(input.action) ? 'ensure'
          : ['volume', 'mute'].includes(input.action) ? input.action : 'status', input.value) : null;
      const commandDeviceId = cast ? castStatus.spotifyDeviceId : input.deviceId;
      if (cast && input.operation === 'control' && !['volume', 'mute'].includes(input.action)
          && !commandDeviceId) fail('Start Spotify playback on this Cast receiver before controlling it');
      if (castStatus?.spotifyDeviceId) {
        devices.find(item => item.id === selectedId).volume = castStatus.volume;
      }
      const knownCastConnections = new Set(casts.map(device => castConnections.get(device.id)).filter(Boolean));
      devices = devices.filter(item => item.kind !== 'spotify' || !knownCastConnections.has(item.id));
      let transferUri = '';
      let transferSource = null;
      let sourceSpeaker = null;
      let sourceCast = null;
      let sourceCommandId = '';
      if (input.operation === 'control') {
        const device = devices.find(item => item.id === input.deviceId && !item.restricted);
        if (!device) fail('Selected device is unavailable or restricted; refresh devices');
        let args = [input.action === 'previous' ? 'prev' : input.action];
        if (input.action === 'volume') args = speaker ? ['volume', 'set', String(input.value)] : ['volume', String(input.value)];
        if (input.action === 'mute') args = ['mute', input.value ? 'on' : 'off'];
        if (input.action === 'mute' && !speaker && !cast) fail('Mute is available on Sonos and Cast targets; use volume for Spotify Connect');
        if (input.action === 'transfer') {
          if (input.sourceDeviceId === input.deviceId) fail('Select a different device to transfer playback');
          if (input.sourceDeviceId) {
            transferSource = devices.find(item => item.id === input.sourceDeviceId && !item.restricted);
            if (!transferSource) fail('Transfer source is unavailable; refresh devices');
            sourceSpeaker = configured.find(item => 'sonos:' + item.id === transferSource.id);
            sourceCast = casts.find(item => 'cast:' + item.id === transferSource.id);
            if (sourceCast) {
              sourceCommandId = (await castCommand(sourceCast, 'status')).spotifyDeviceId;
              if (!sourceCommandId) fail('No Spotify playback on the Cast transfer source');
            }
          }
          const source = await command(['status'], true, sourceSpeaker);
          if (speaker && sourceSpeaker) {
            const target = await command(['status'], true, speaker);
            const sourceUdn = source.device?.udn;
            const targetUdn = target.device?.udn;
            if (![sourceUdn, targetUdn].every(id => /^RINCON_[A-Z0-9]{8,64}$/.test(id || ''))) {
              fail('Cannot verify Sonos transfer group identities');
            }
            const response = await fetchImpl(`http://${speaker.ip}:1400/ZoneGroupTopology/Control`, {
              method: 'POST', signal: AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]),
              redirect: 'error', credentials: 'omit',
              headers: { 'Content-Type': 'text/xml; charset="utf-8"',
                SOAPAction: '"urn:schemas-upnp-org:service:ZoneGroupTopology:1#GetZoneGroupState"' },
              body: '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
                + 's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
                + '<u:GetZoneGroupState xmlns:u="urn:schemas-upnp-org:service:ZoneGroupTopology:1"/>'
                + '</s:Body></s:Envelope>',
            });
            const xml = (await readArtworkResponse(response, 65536, 'Sonos topology')).toString('utf8')
              .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
            const groups = [...xml.matchAll(/<ZoneGroup\b[^>]*>([\s\S]*?)<\/ZoneGroup>/g)]
              .map(match => [...match[1].matchAll(/\bUUID="(RINCON_[A-Z0-9]{8,64})"/g)].map(member => member[1]));
            if (![sourceUdn, targetUdn].every(id => groups.some(group => group.includes(id)))) {
              fail('Cannot verify Sonos transfer groups');
            }
            if (groups.some(group => group.includes(sourceUdn) && group.includes(targetUdn))) {
              fail('These Sonos rooms already share a playback group; choose an independent target');
            }
            assertCurrent();
            signal?.throwIfAborted();
          }
          if (sourceCast && source.device?.id !== sourceCommandId) fail('Cast transfer source is not the active Spotify device');
          transferSource ||= devices.find(item => item.id === source.device?.id && !item.restricted);
          if (transferSource?.id === input.deviceId) fail('Playback is already on the selected device');
          transferUri = currentSpotifyUri(source);
          if ((speaker || sourceSpeaker) && !transferUri) fail('No Spotify track to transfer; TV, line-in and non-Spotify streams cannot be moved');
          if (!sourceSpeaker && transferSource && source.device?.id !== (sourceCommandId || transferSource.id)) {
            fail('Transfer source is not the active Spotify device; refresh before retrying');
          }
          if (speaker) args = ['open', transferUri];
          else if (sourceSpeaker) args = ['play', transferUri, '--device', commandDeviceId];
          else {
            await command(['device', 'set', commandDeviceId], false);
            args = ['play', '--device', commandDeviceId];
          }
        }
        else if (speaker && input.uri) args = ['open', input.uri];
        else if (!speaker) args.push(...(input.uri ? [input.uri] : []), '--device', commandDeviceId);
        if (!(cast && ['volume', 'mute'].includes(input.action))) await command(args, false, speaker);
      }
      if (isSpotify && selectedId && !devices.some(device => device.id === selectedId)) fail('Selected Spotify device is unavailable; refresh devices');
      let raw;
      let status;
      const readbackAttempts = ['play', 'transfer'].includes(input.action) ? 16 : 4;
      for (let attempt = 0; attempt < readbackAttempts; attempt++) {
        raw = await command(['status'], true, speaker);
        status = projectStatus(speaker ? 'sonos' : 'spotify', raw, selectedId);
        if (cast && raw.device?.id === castStatus.spotifyDeviceId) status.deviceId = selectedId;
        if (!speaker && selectedId && status.deviceId !== selectedId) {
          devices = [...spotifyDevices(await command(['device', 'list'])).map(item => ({ ...item, kind: 'spotify' })),
            ...devices.filter(item => item.kind !== 'spotify')]
            .filter(item => item.kind !== 'spotify' || !knownCastConnections.has(item.id));
          const selected = devices.find(item => item.id === selectedId);
          if (!selected) fail('Selected Spotify device is unavailable; refresh devices');
          status = { playing: false, state: 'Ready', deviceId: selectedId, title: '', artist: '', album: '',
            volume: selected.volume, muted: null };
        }
        if (cast) {
          status.volume = castStatus.volume;
          status.muted = castStatus.muted;
          if (!status.playing) status.state = 'Ready';
        }
        const confirmed = input.operation !== 'control'
          || (input.action === 'volume' ? status.volume === input.value
            : input.action === 'mute' ? status.muted === input.value
              : input.action === 'play' ? status.playing && status.deviceId === selectedId
                : input.action === 'pause' ? !status.playing
              : input.action === 'transfer' ? status.playing && status.deviceId === selectedId
                && (!(speaker || sourceSpeaker) || currentSpotifyUri(raw) === transferUri) : true);
        if (confirmed) break;
        if (attempt === readbackAttempts - 1) fail('The device did not confirm the requested change; refresh before retrying');
        await wait();
        assertCurrent();
        signal?.throwIfAborted();
      }
      if (input.action === 'transfer' && (speaker || sourceSpeaker) && transferSource) {
        await command(sourceSpeaker ? ['pause'] : ['pause', '--device', sourceCommandId || transferSource.id], false, sourceSpeaker);
        for (let attempt = 0; attempt < 4; attempt++) {
          const source = await command(['status'], true, sourceSpeaker);
          const reading = projectStatus(sourceSpeaker ? 'sonos' : 'spotify', source, transferSource.id);
          if (!reading.playing || !sourceSpeaker && reading.deviceId !== (sourceCommandId || transferSource.id)) break;
          if (attempt === 3) fail('Target playback started, but the source did not confirm it stopped');
          await wait();
        }
      }
      Object.assign(status, status.title && includeArtwork ? await cover(raw, speaker, configured, signal, assertCurrent)
        : { artwork: null, artworkMessage: '' });
      assertCurrent();
      signal?.throwIfAborted();
      return { provider: input.provider, operation: input.operation, devices, status,
        selectedDeviceId: selectedId || status.deviceId || devices.find(device => device.active)?.id || '',
        checkedAt: new Date().toISOString(), ...(input.operation === 'control' ? { accepted: true } : {}) };
    } finally { busy.delete(input.provider); }
  }
  return { execute };
}
module.exports = { createMediaClient, validateRequest, validateSpeakers, validateCastDevices, spotifyDevices, projectSearch, projectQueue, projectStatus, SEARCH_LIMIT,
  validArtwork, artworkUrl, MAX_ARTWORK_BYTES, currentSpotifyUri, QUEUE_LIMIT };
