'use strict';
const { execFile } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const TYPES = ['track', 'album', 'artist', 'playlist', 'episode', 'show'];
const ACTIONS = ['play', 'pause', 'next', 'previous', 'volume', 'mute', 'transfer'];
const SEARCH_LIMIT = 10;
const fail = message => { throw new Error(message); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function validateRequest(input) {
  if (!object(input) || !['sonos', 'spotify'].includes(input.provider)
      || !['snapshot', 'search', 'control'].includes(input.operation)) fail('Invalid music request');
  const keys = input.operation === 'search' ? ['provider', 'operation', 'type', 'query', 'offset']
    : input.operation === 'control' ? ['provider', 'operation', 'action', 'deviceId', 'uri', 'value']
      : ['provider', 'operation', 'deviceId'];
  if (Object.keys(input).some(key => !keys.includes(key))) fail('Invalid music request');
  if (input.deviceId !== undefined && (typeof input.deviceId !== 'string'
      || !/^(?:sonos:)?[a-zA-Z0-9_-]{1,128}$/.test(input.deviceId))) fail('Invalid music device');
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
    if (input.action === 'mute' && (input.provider !== 'sonos' || typeof input.value !== 'boolean')) fail('Invalid mute request');
    if (input.action === 'transfer' && input.provider !== 'spotify') fail('Invalid transfer request');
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
function projectStatus(provider, raw, deviceId) {
  if (!object(raw)) fail('Invalid music status response');
  if (provider === 'spotify') {
    if (typeof raw.is_playing !== 'boolean' || !object(raw.device)) fail('Invalid Spotify status response');
    const item = raw.item || raw.track || {};
    return { playing: raw.is_playing, state: raw.device.id ? (raw.is_playing ? 'Playing' : 'Paused') : 'No active playback device',
      deviceId: text(raw.device.id), title: text(item.name || item.title), artist: Array.isArray(item.artists)
        ? item.artists.map(artist => typeof artist === 'string' ? text(artist) : text(artist.name)).join(', ') : '',
      volume: Number.isInteger(raw.device.volume_percent) ? raw.device.volume_percent : null, muted: null };
  }
  if (!object(raw.transport) || typeof raw.transport.State !== 'string' || !Number.isInteger(raw.volume)
      || raw.volume < 0 || raw.volume > 100 || typeof raw.mute !== 'boolean') fail('Invalid Sonos status response');
  return { playing: raw.transport.State === 'PLAYING', state: text(raw.transport.State), deviceId,
    title: text(raw.nowPlaying?.title), artist: text(raw.nowPlaying?.artist), volume: raw.volume, muted: raw.mute };
}
function runCli(binary, args, { signal, env }) {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { signal, env, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
      if (error) return reject(new Error(signal?.aborted ? 'Music request cancelled'
        : 'Native music command failed. Check account authorization, device availability and native logs.'));
      resolve(stdout);
    });
  });
}
function createMediaClient({ speakers = () => [], defaultSpeakerId = () => '', run = runCli, stateDir = process.env.OPENCLAW_STATE_DIR
  || path.join(os.homedir(), '.openclaw') } = {}) {
  const busy = new Set();
  async function execute(input, signal, assertCurrent = () => {}) {
    validateRequest(input);
    if (busy.has(input.provider)) fail('Music request already in progress; refresh before retrying');
    busy.add(input.provider);
    try {
      assertCurrent();
      signal?.throwIfAborted();
      const isSpotify = input.provider === 'spotify';
      const configured = validateSpeakers(speakers());
      const env = { ...process.env, XDG_CONFIG_HOME: path.join(stateDir, 'tool-config') };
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
      const preferred = defaultSpeakerId();
      if (preferred && !configured.some(item => item.id === preferred)) fail('Default Sonos speaker is not configured');
      const selectedId = input.deviceId || (isSpotify && preferred ? 'sonos:' + preferred
        : isSpotify ? '' : preferred || configured[0]?.id);
      const speaker = configured.find(item => item.id === (isSpotify ? selectedId.replace(/^sonos:/, '') : selectedId)
        && (!isSpotify || selectedId.startsWith('sonos:')));
      if (!isSpotify && !speaker) fail('Sonos speaker is not configured in native media settings');
      const devices = [
        ...(isSpotify ? spotifyDevices(await command(['device', 'list'])).map(item => ({ ...item, kind: 'spotify' })) : []),
        ...configured.map(({ id, name }) => ({ id: isSpotify ? 'sonos:' + id : id, name,
          kind: 'sonos', active: id === speaker?.id, restricted: false, volume: null })),
      ];
      if (input.operation === 'control') {
        const device = devices.find(item => item.id === input.deviceId && !item.restricted);
        if (!device) fail('Selected device is unavailable or restricted; refresh devices');
        let args = [input.action === 'previous' ? 'prev' : input.action];
        if (input.action === 'volume') args = speaker ? ['volume', 'set', String(input.value)] : ['volume', String(input.value)];
        if (input.action === 'mute') args = ['mute', input.value ? 'on' : 'off'];
        if (input.action === 'transfer' && speaker) fail('Choose music and press Play to start it on a Sonos speaker; active-session transfer requires a Spotify Connect device');
        if (input.action === 'transfer') args = ['device', 'set', input.deviceId];
        else if (speaker && input.uri) args = ['open', input.uri];
        else if (!speaker) args.push(...(input.uri ? [input.uri] : []), '--device', input.deviceId);
        await command(args, false, speaker);
      }
      if (isSpotify && selectedId && !devices.some(device => device.id === selectedId)) fail('Selected Spotify device is unavailable; refresh devices');
      const status = projectStatus(speaker ? 'sonos' : 'spotify', await command(['status'], true, speaker), selectedId);
      return { provider: input.provider, operation: input.operation, devices, status,
        selectedDeviceId: selectedId || status.deviceId || devices.find(device => device.active)?.id || '',
        checkedAt: new Date().toISOString(), ...(input.operation === 'control' ? { accepted: true } : {}) };
    } finally { busy.delete(input.provider); }
  }
  return { execute };
}
module.exports = { createMediaClient, validateRequest, validateSpeakers, spotifyDevices, projectSearch, projectStatus, SEARCH_LIMIT };
