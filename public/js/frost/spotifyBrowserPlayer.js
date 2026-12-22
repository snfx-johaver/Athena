let sdkPromise;
function loadSDK() {
  if (window.Spotify?.Player) return Promise.resolve(window.Spotify);
  if (!sdkPromise) {
    sdkPromise = new Promise((resolve, reject) => {
      const previous = window.onSpotifyWebPlaybackSDKReady;
      const script = document.createElement('script');
      const finish = error => {
        clearTimeout(timeout);
        window.onSpotifyWebPlaybackSDKReady = previous;
        if (error) { script.remove(); reject(error); }
        else resolve(window.Spotify);
      };
      const timeout = setTimeout(() => finish(new Error('Spotify player loading timed out. Connect again.')), 15000);
      window.onSpotifyWebPlaybackSDKReady = () => finish();
      script.src = 'https://sdk.scdn.co/spotify-player.js';
      script.referrerPolicy = 'no-referrer';
      script.onerror = () => finish(new Error('Spotify player could not load. Check browser content blocking.'));
      document.head.appendChild(script);
    }).catch(error => { sdkPromise = null; throw error; });
  }
  return sdkPromise;
}
export function createSpotifyBrowserPlayer(options = {}) {
  const fetcher = options.fetch || ((url, init) => window.snfxCsrfFetch(url, init));
  const subscribers = new Set();
  const navigator = options.navigator || window.navigator;
  const volumeSupported = !/iPad|iPhone|iPod/.test(navigator?.userAgent || '')
    && !(navigator?.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let player = null;
  let deviceId = '';
  let epoch = 0;
  let connecting = null;
  let errorMessage = '';
  let previousVolume = 0.5;
  let cancelReady;
  const emit = () => { for (const listener of subscribers) listener(); };
  function reset(reason = '') {
    epoch++;
    cancelReady?.(new Error(reason || 'Spotify connection was closed.'));
    cancelReady = null;
    player?.disconnect();
    player = null;
    deviceId = '';
    connecting = null;
    errorMessage = reason;
    emit();
  }
  async function request(operation, body = {}, method = 'POST') {
    const current = epoch;
    const response = await fetcher('/api/frost/media/spotify/browser/' + operation, {
      method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20000),
      ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (current !== epoch) throw new Error('Spotify connection changed. Refresh this device.');
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) reset();
      throw new Error(data.message || 'Spotify browser playback is unavailable.');
    }
    return data;
  }
  function connect() {
    if (deviceId) return Promise.resolve(true);
    if (connecting) return connecting;
    const current = epoch;
    const pending = (async () => {
      const authorization = await request('status', {}, 'GET');
      if (!authorization.authorized) {
        const location = options.location || window.location;
        const returnPage = new URL(location.href);
        returnPage.searchParams.set('musicDevice', 'browser');
        const result = await request('authorize', { returnTo: returnPage.pathname + returnPage.search + returnPage.hash });
        const target = new URL(result.url);
        if (target.origin !== 'https://accounts.spotify.com' || target.pathname !== '/authorize') {
          throw new Error('Spotify returned an invalid authorization address.');
        }
        location.assign(target.href);
        return false;
      }
      const SDK = await (options.loadSDK || loadSDK)();
      if (current !== epoch) throw new Error('Spotify connection was closed.');
      errorMessage = '';
      player = new SDK.Player({ name: 'Athena - this device', volume: 0.5, enableMediaSession: true,
        getOAuthToken: callback => {
          void request('token').then(data => {
            if (typeof data.accessToken !== 'string' || !data.accessToken || data.accessToken.length > 8192) {
              throw new Error('Spotify did not return valid browser authorization.');
            }
            if (current === epoch) callback(data.accessToken);
          }).catch(error => { if (current === epoch) reset(error.message); });
        },
      });
      const instance = player;
      const ready = new Promise((resolve, reject) => {
        cancelReady = reject;
        instance.addListener('ready', value => {
          if (current !== epoch) return;
          if (!/^[a-zA-Z0-9_-]{1,128}$/.test(value?.device_id || '')) {
            reject(new Error('Spotify did not return a valid browser device.'));
            return;
          }
          deviceId = value.device_id;
          errorMessage = '';
          resolve();
          emit();
        });
        for (const [event, message] of [
          ['initialization_error', 'This browser cannot initialize Spotify protected audio. Check DRM and HTTPS.'],
          ['authentication_error', 'Spotify browser authorization expired. Disconnect and connect this device again.'],
          ['account_error', 'Spotify Premium is required to play on this device.'],
          ['playback_error', 'Spotify could not play this selection on this browser.'],
          ['autoplay_failed', 'The browser blocked audio. Press Play again on this device.'],
        ]) instance.addListener(event, () => {
          if (current !== epoch) return;
          errorMessage = message;
          reject(new Error(message));
          if (['initialization_error', 'authentication_error', 'account_error'].includes(event)) {
            reset(message);
          }
          emit();
        });
      });
      // Register rejection handling before connect can synchronously emit an error.
      const connected = Promise.all([ready, instance.connect().then(value => {
        if (!value) throw new Error('Spotify did not connect this browser.');
      })]);
      instance.addListener('not_ready', () => {
        if (current === epoch) { deviceId = ''; errorMessage = 'This Spotify browser device went offline. Connect again.'; emit(); }
      });
      instance.addListener('player_state_changed', () => { if (current === epoch) emit(); });
      let timeout;
      try {
        await Promise.race([connected, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Spotify browser connection timed out. Connect again.')), 20000);
        })]);
      } catch (error) {
        if (current === epoch) { reset(); errorMessage = error.message; emit(); }
        throw error;
      } finally { clearTimeout(timeout); cancelReady = null; }
      if (current !== epoch) throw new Error('Spotify connection was closed.');
      emit();
      return true;
    })();
    connecting = pending;
    pending.finally(() => { if (connecting === pending) connecting = null; }).catch(() => {});
    return pending;
  }
  async function snapshot() {
    const current = epoch;
    const instance = player;
    const state = instance && deviceId ? await instance.getCurrentState() : null;
    const volume = instance && deviceId && volumeSupported ? await instance.getVolume() : null;
    if (current !== epoch) throw new Error('Spotify connection changed. Refresh this device.');
    if (state !== null && typeof state?.paused !== 'boolean') throw new Error('Spotify did not return a valid browser playback state.');
    const item = state?.track_window?.current_track;
    const level = Number.isFinite(volume) ? Math.round(volume * 100) : null;
    return { connected: !!deviceId, error: errorMessage, status: {
      playing: state ? !state.paused && !state.loading : false,
      state: errorMessage || (state ? state.loading ? 'Buffering' : state.paused ? 'Paused' : 'Playing'
        : deviceId ? 'Connected. Choose music or resume Spotify playback.' : 'Connect this device to play here.'),
      title: item?.name || '', artist: item?.artists?.map(value => value.name).join(', ') || '',
      album: item?.album?.name || '', source: 'Spotify on this device', volume: level,
      uri: item?.uri || '', artwork: item?.album?.images?.[0]?.url || '',
      muted: level === null ? null : level === 0,
    } };
  }
  async function control(action, values = {}) {
    if (!player || !deviceId) throw new Error('Connect this device first.');
    const current = epoch;
    const instance = player;
    errorMessage = '';
    // Must run in the click's call stack, before any token or API awaits.
    const activation = action === 'play' ? instance.activateElement() : null;
    await activation;
    if (current !== epoch) throw new Error('Spotify connection was closed.');
    if (action === 'play') {
      if (values.uri) await request('play', { deviceId, uri: values.uri });
      else {
        const state = await instance.getCurrentState();
        if (current !== epoch) throw new Error('Spotify connection was closed.');
        if (state) await instance.resume();
        else await request('play', { deviceId });
      }
    } else if (action === 'pause') await instance.pause();
    else if (action === 'previous') await instance.previousTrack();
    else if (action === 'next') await instance.nextTrack();
    else if (action === 'volume' || action === 'mute') {
      if (!volumeSupported) throw new Error('Use this device\'s physical volume controls.');
      if (action === 'volume' && (!Number.isInteger(values.value) || values.value < 0 || values.value > 100)
          || action === 'mute' && typeof values.value !== 'boolean') throw new Error('Invalid browser volume.');
      const before = await instance.getVolume();
      if (current !== epoch) throw new Error('Spotify connection was closed.');
      if (before > 0) previousVolume = before;
      await instance.setVolume(action === 'volume' ? values.value / 100 : values.value ? 0 : previousVolume);
    } else throw new Error('This action is not supported on the browser player.');
    if (current !== epoch) throw new Error('Spotify connection was closed.');
    return snapshot();
  }
  return { connect, snapshot, control, request, reset,
    async disconnect() { reset(); await request('disconnect'); },
    subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener); },
  };
}
let shared;
export function getSpotifyBrowserPlayer() {
  if (!shared) {
    shared = createSpotifyBrowserPlayer();
    let accountScope = window.SNFXAccountScope;
    document.addEventListener('snfx-auth', event => {
      if (!event.detail.authenticated || event.detail.accountScope !== accountScope) shared.reset();
      accountScope = event.detail.accountScope;
    });
    window.addEventListener('pagehide', () => shared.reset());
  }
  return shared;
}
