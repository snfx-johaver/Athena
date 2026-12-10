(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.SNFXSitePermissions = api;
    if (root.document) api.start(root);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const NAMES = Object.freeze(['geolocation', 'microphone', 'camera']);
  const DISMISS_KEY = 'snfx-enable-frost-dismissed';

  async function queryStates(win) {
    const permissions = win.navigator?.permissions;
    const states = {};
    for (const name of NAMES) {
      try { states[name] = permissions ? (await permissions.query({ name })).state : 'unknown'; }
      catch { states[name] = 'unknown'; }
    }
    return states;
  }

  function stopTracks(stream) {
    for (const track of stream?.getTracks?.() || []) track.stop();
  }

  async function requestMedia(win, wantMic, wantCamera) {
    const devices = win.navigator?.mediaDevices;
    if (!devices?.getUserMedia || (!wantMic && !wantCamera)) return;
    const attempts = [{ audio: wantMic, video: wantCamera }];
    if (wantMic && wantCamera) attempts.push({ audio: true, video: false });
    for (const constraints of attempts) {
      try { stopTracks(await devices.getUserMedia(constraints)); return; }
      catch (error) { if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return; }
    }
  }

  let locationPromise = null;
  function requestLocation(win) {
    if (!win.navigator?.geolocation) return Promise.resolve(null);
    locationPromise = new Promise(resolve => {
      win.navigator.geolocation.getCurrentPosition(
        position => resolve(position),
        () => resolve(null),
        { maximumAge: 600000, timeout: 15000 });
    });
    return locationPromise;
  }

  // Asks only for permissions whose state is "prompt"; granted and denied are never re-asked.
  async function requestPrompted(win, states) {
    const wantLocation = states.geolocation === 'prompt';
    await Promise.all([
      requestMedia(win, states.microphone === 'prompt', states.camera === 'prompt'),
      wantLocation ? requestLocation(win) : Promise.resolve(),
    ]);
    return queryStates(win);
  }

  function showBanner(win, states, onDone) {
    const doc = win.document;
    if (doc.getElementById('snfx-enable-frost')) return;
    const banner = doc.createElement('div');
    banner.id = 'snfx-enable-frost';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Enable Frost');
    banner.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:10000;'
      + 'display:flex;align-items:center;gap:8px;padding:6px 8px 6px 12px;border-radius:20px;'
      + 'background:rgba(18,18,28,.92);color:#fff;font:600 13px system-ui,sans-serif;'
      + 'border:1px solid rgba(108,99,255,.5);box-shadow:0 2px 16px rgba(0,0,0,.4)';
    const enable = doc.createElement('button');
    enable.type = 'button';
    enable.textContent = 'Enable Frost';
    enable.title = 'Allow location, microphone and camera in one step';
    enable.style.cssText = 'min-height:36px;padding:4px 14px;border-radius:16px;border:0;cursor:pointer;'
      + 'background:#6c63ff;color:#fff;font:inherit';
    const dismiss = doc.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = '\u00d7';
    dismiss.setAttribute('aria-label', 'Dismiss Enable Frost');
    dismiss.style.cssText = 'min-width:36px;min-height:36px;border:0;background:transparent;color:inherit;'
      + 'font-size:18px;cursor:pointer';
    banner.append(enable, dismiss);
    doc.body.appendChild(banner);
    const close = () => banner.remove();
    enable.addEventListener('click', () => {
      enable.disabled = true;
      void requestPrompted(win, states).then(next => { close(); onDone(next); });
    });
    dismiss.addEventListener('click', () => {
      try { win.sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* storage unavailable */ }
      close();
    });
  }

  async function start(win) {
    try {
      const states = await queryStates(win);
      const finish = next => {
        win.dispatchEvent(new win.CustomEvent('snfx:site-permissions', { detail: next }));
      };
      if (!NAMES.some(name => states[name] === 'prompt')) { finish(states); return; }
      const next = await requestPrompted(win, states);
      const remaining = NAMES.some(name => next[name] === 'prompt');
      let dismissed = false;
      try { dismissed = win.sessionStorage.getItem(DISMISS_KEY) === '1'; } catch { /* ignore */ }
      if (remaining && !dismissed) showBanner(win, next, finish);
      else finish(next);
    } catch { /* permissions are optional; the site and widgets must not depend on them */ }
  }

  return { NAMES, queryStates, requestPrompted, requestMedia, start,
    getLocation: () => locationPromise || Promise.resolve(null) };
}));
