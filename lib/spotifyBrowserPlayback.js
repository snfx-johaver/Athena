'use strict';
const crypto = require('node:crypto');
const { projectQueue, projectSearch } = require('../integrations/openclaw/snfx-media/client.cjs');
const CALLBACK = '/api/frost/media/spotify/browser/callback';
const SCOPES = ['streaming', 'user-read-private', 'user-read-email', 'user-read-playback-state', 'user-modify-playback-state',
  'playlist-read-private', 'playlist-read-collaborative', 'user-library-read'];
function spotifyBrowserSettingsPatch(body) {
  if (!Object.hasOwn(body, 'spotifyBrowserClientId')) return {};
  const value = typeof body.spotifyBrowserClientId === 'string' ? body.spotifyBrowserClientId.trim() : null;
  if (value === null || value && !/^[a-f0-9]{32}$/i.test(value)) throw new Error('Invalid Spotify browser client ID');
  return { spotifyBrowserClientId: value };
}
function createSpotifyBrowserRouter({ getClientId, getOrigin, encrypt, decrypt, onError, fetchImpl = fetch, now = Date.now }) {
  const router = require('express').Router();
  const refreshes = new Map();
  const failure = (message, status = 502) => Object.assign(new Error(message), { status });
  const save = req => new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
  const reload = req => new Promise((resolve, reject) => req.session.reload(error => error ? reject(error) : resolve()));
  function config() {
    const clientId = getClientId();
    const origin = new URL(getOrigin());
    if (typeof clientId !== 'string' || !/^[a-f0-9]{32}$/i.test(clientId) || origin.href !== origin.origin + '/'
        || origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(origin.hostname))) {
      throw failure('Configure a Spotify browser client ID and canonical HTTPS origin in Admin before connecting this device.', 503);
    }
    return { clientId, redirectUri: origin.origin + CALLBACK, origin: origin.origin };
  }
  function auth(req, selected) {
    if (!req.session.spotifyBrowserAuth) return null;
    const value = JSON.parse(decrypt(req.session.spotifyBrowserAuth));
    return value.owner === req.session.userId && value.clientId === selected.clientId ? value : null;
  }
  async function jsonResponse(response) {
    if (response.status === 204) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 256 * 1024) throw failure('Spotify returned too much data.');
        chunks.push(Buffer.from(value));
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } finally { await reader.cancel(); }
  }
  async function tokenExchange(selected, fields, previous = {}) {
    const response = await fetchImpl('https://accounts.spotify.com/api/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: selected.clientId, ...fields }).toString(),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const rejected = [400, 401, 403].includes(response.status);
      throw failure(rejected ? 'Spotify browser authorization was not confirmed. Reconnect this device.'
        : 'Spotify authorization is temporarily unavailable. Try again later.', rejected ? 401 : 502);
    }
    const value = await jsonResponse(response);
    const scope = typeof value?.scope === 'string' ? value.scope.split(' ') : previous.scope;
    if (typeof value?.access_token !== 'string' || value.access_token.length > 8192
        || !value.access_token || !Number.isInteger(value.expires_in) || value.expires_in < 1
        || value.token_type?.toLowerCase() !== 'bearer' || !Array.isArray(scope)
        || !SCOPES.every(item => scope.includes(item))) {
      throw failure('Spotify did not grant the required browser playback permissions.', 401);
    }
    const refreshToken = value.refresh_token || previous.refreshToken;
    if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 8192) {
      throw failure('Spotify did not provide renewable browser authorization.', 401);
    }
    return { clientId: selected.clientId, accessToken: value.access_token, refreshToken, scope,
      expiresAt: now() + Math.min(value.expires_in, 3600) * 1000 };
  }
  async function access(req) {
    const selected = config();
    const current = auth(req, selected);
    if (!current) throw failure('Connect this device to Spotify first.', 401);
    if (current.expiresAt > now() + 60000) return current.accessToken;
    const source = req.session.spotifyBrowserAuth;
    const key = req.sessionID + ':' + source;
    if (!refreshes.has(key)) {
      const updating = (async () => {
        const renewed = { ...await tokenExchange(selected, {
          grant_type: 'refresh_token', refresh_token: current.refreshToken,
        }, current), owner: req.session.userId };
        await reload(req);
        if (req.session.spotifyBrowserAuth !== source || req.session.userId !== renewed.owner
            || getClientId() !== selected.clientId) throw failure('Spotify authorization changed. Connect this device again.', 409);
        req.session.spotifyBrowserAuth = encrypt(JSON.stringify(renewed));
        await save(req);
        return renewed.accessToken;
      })();
      refreshes.set(key, updating);
      updating.finally(() => refreshes.delete(key)).catch(() => {});
    }
    return refreshes.get(key);
  }
  async function api(req, endpoint, body) {
    const token = await access(req);
    const response = await fetchImpl('https://api.spotify.com/v1' + endpoint, {
      method: body === undefined ? 'GET' : 'PUT', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw failure(response.status === 403
        ? 'Spotify denied this request. Check Premium, application access and browser playback permissions.'
        : 'Spotify did not confirm browser playback. Refresh before retrying.', response.status === 401 ? 401 : 502);
    }
    return jsonResponse(response);
  }
  const handle = callback => async (req, res) => {
    const source = req.session.spotifyBrowserAuth;
    try { await callback(req, res); }
    catch (error) {
      if (error.status === 401 && source) {
        try {
          await reload(req);
          if (req.session.spotifyBrowserAuth === source) { delete req.session.spotifyBrowserAuth; await save(req); }
        } catch {
          onError({ operation: req.path, status: 502, stage: 'authorization-cleanup' });
          return res.status(502).json({ message: 'Spotify authorization could not be cleared. Disconnect this device before reconnecting.' });
        }
      }
      onError({ operation: req.path, status: error.status || 502 });
      res.status(error.status || 502).json({ message: error.status ? error.message : 'Spotify browser playback is unavailable.' });
    }
  };
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', 'Referrer-Policy': 'no-referrer' });
    res.vary('Cookie');
    if (typeof req.session?.userId !== 'string' || !req.session.userId) {
      return res.status(401).json({ message: 'A personal Athena session is required.' });
    }
    next();
  });
  router.get('/status', handle(async (req, res) => {
    const selected = config();
    res.json({ configured: true, authorized: !!auth(req, selected), redirectUri: selected.redirectUri });
  }));
  router.post('/authorize', handle(async (req, res) => {
    const selected = config();
    const returnTo = req.body?.returnTo || '/';
    const target = new URL(returnTo, selected.origin);
    if (typeof returnTo !== 'string' || returnTo.length > 2048 || target.origin !== selected.origin
        || !['/', '/frost/', '/frost/index.html'].includes(target.pathname)) throw failure('Invalid playback return page.', 400);
    const verifier = crypto.randomBytes(32).toString('base64url');
    const state = crypto.randomBytes(32).toString('base64url');
    req.session.spotifyBrowserGeneration = crypto.randomBytes(16).toString('hex');
    req.session.spotifyBrowserPending = { verifier, state, returnTo: target.pathname + target.search + target.hash,
      owner: req.session.userId, clientId: selected.clientId, createdAt: now(), generation: req.session.spotifyBrowserGeneration };
    await save(req);
    const url = new URL('https://accounts.spotify.com/authorize');
    url.search = new URLSearchParams({ response_type: 'code', client_id: selected.clientId,
      redirect_uri: selected.redirectUri, scope: SCOPES.join(' '), state,
      code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url') }).toString();
    res.json({ url: url.href });
  }));
  router.get('/callback', handle(async (req, res) => {
    const pending = req.session.spotifyBrowserPending;
    delete req.session.spotifyBrowserPending;
    await save(req);
    const selected = config();
    if (!pending || pending.owner !== req.session.userId || pending.clientId !== selected.clientId
        || now() - pending.createdAt > 600000 || now() < pending.createdAt
        || typeof req.query.state !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(req.query.state)
        || !crypto.timingSafeEqual(Buffer.from(pending.state), Buffer.from(req.query.state))
        || typeof req.query.code !== 'string' || req.query.code.length > 4096 || !req.query.code) {
      throw failure('Spotify authorization expired, was cancelled, or did not match this session. Connect this device again.', 400);
    }
    const renewed = { ...await tokenExchange(selected, { grant_type: 'authorization_code', code: req.query.code,
      code_verifier: pending.verifier, redirect_uri: selected.redirectUri }), owner: req.session.userId };
    await reload(req);
    if (req.session.userId !== pending.owner || req.session.spotifyBrowserGeneration !== pending.generation
        || getClientId() !== selected.clientId) throw failure('Spotify authorization changed. Connect this device again.', 409);
    req.session.spotifyBrowserAuth = encrypt(JSON.stringify(renewed));
    await save(req);
    res.redirect(303, pending.returnTo);
  }));
  router.post('/token', handle(async (req, res) => res.json({ accessToken: await access(req) })));
  router.post('/disconnect', handle(async (req, res) => {
    delete req.session.spotifyBrowserAuth;
    delete req.session.spotifyBrowserPending;
    delete req.session.spotifyBrowserGeneration;
    await save(req);
    res.json({ disconnected: true });
  }));
  router.post('/play', handle(async (req, res) => {
    const { deviceId, uri } = req.body || {};
    if (typeof deviceId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(deviceId) || uri !== undefined
        && (typeof uri !== 'string' || !/^spotify:(track|album|artist|playlist|episode|show):[a-zA-Z0-9]{22}$/.test(uri))) {
      throw failure('Invalid browser playback target or Spotify item.', 400);
    }
    const body = uri ? /^spotify:(track|episode):/.test(uri) ? { uris: [uri] } : { context_uri: uri } : {};
    await api(req, '/me/player/play?device_id=' + encodeURIComponent(deviceId), body);
    res.json({ requested: true });
  }));
  router.post('/queue', handle(async (req, res) => {
    const raw = await api(req, '/me/player/queue');
    if (raw === null) return res.json({ provider: 'spotify', operation: 'queue', availability: 'inactive',
      currentlyPlaying: null, items: null, checkedAt: new Date(now()).toISOString() });
    const item = value => value == null ? null : { ...value, show: value.show?.name,
      artists: value.artists?.map(artist => artist.name) };
    res.json({ provider: 'spotify', operation: 'queue', ...projectQueue({
      queue: Array.isArray(raw?.queue) ? raw.queue.map(item) : raw?.queue,
      currently_playing: item(raw?.currently_playing),
    }) });
  }));
  for (const operation of ['library', 'search']) router.post('/' + operation, handle(async (req, res) => {
    const { type, query, offset = 0 } = req.body || {};
    if (!Number.isInteger(offset) || offset < 0 || offset > 1000
        || !(operation === 'library' ? ['playlist', 'album'] : ['track', 'album', 'artist', 'playlist', 'episode', 'show']).includes(type)
        || operation === 'search' && (typeof query !== 'string' || !query.trim() || query.length > 200 || /[\u0000-\u001f]/.test(query))) {
      throw failure('Invalid Spotify browser search or library request.', 400);
    }
    const page = new URLSearchParams({ limit: '10', offset: String(offset) });
    let raw;
    if (operation === 'search') {
      page.set('q', query); page.set('type', type);
      const response = await api(req, '/search?' + page);
      raw = response?.[type === 'show' ? 'shows' : type + 's'];
    } else raw = await api(req, '/me/' + (type === 'album' ? 'albums' : 'playlists') + '?' + page);
    if (!Array.isArray(raw?.items) || raw.offset !== offset) throw failure('Invalid Spotify browser collection.');
    const items = raw.items.map(entry => {
      const item = operation === 'library' && type === 'album' ? entry?.album : entry;
      return item ? { ...item, artists: item.artists?.map(artist => artist.name), owner: item.owner?.display_name }
        : { id: '', uri: '', name: '', type };
    });
    res.json({ provider: 'spotify', operation, ...projectSearch({ ...raw, type, items }, { type, offset }) });
  }));
  return router;
}
module.exports = { createSpotifyBrowserRouter, spotifyBrowserSettingsPatch, CALLBACK, SCOPES };
