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

  async function start(win) {
    try {
      const states = await queryStates(win);
      win.dispatchEvent(new win.CustomEvent('snfx:site-permissions', { detail: states }));
    } catch { /* permissions are optional; the site and widgets must not depend on them */ }
  }

  return { NAMES, queryStates, requestPrompted, requestMedia, start,
    getLocation: () => locationPromise || Promise.resolve(null) };
}));
