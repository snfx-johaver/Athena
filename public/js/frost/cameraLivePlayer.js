let playerModule;
function loadPlayer(doc) {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (!playerModule) {
    playerModule = new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.src = '/api/frost/cameras/player.js?v=1';
      script.onload = () => window.Hls ? resolve(window.Hls) : reject(new Error('Live camera player did not load'));
      script.onerror = () => reject(new Error('Live camera player could not load'));
      doc.head.appendChild(script);
    }).catch(error => { playerModule = null; throw error; });
  }
  return playerModule;
}
export function createCameraLivePlayer({ video, fetcher, document: doc, onError, onPlaying, load = loadPlayer }) {
  let generation = 0, id = null, hls = null, currentRevision = null, starting = false, controller = null;
  const stopSession = streamId => fetcher(`/api/frost/cameras/live/${streamId}/stop`, {
    method: 'POST', cache: 'no-store', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{}',
  }).then(response => { if (!response.ok) throw new Error('Live camera shutdown was not confirmed'); });
  function stop() {
    generation++;
    controller?.abort();
    controller = null;
    starting = false;
    currentRevision = null;
    const previous = id;
    id = null;
    hls?.destroy();
    hls = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.hidden = true;
    if (previous) {
      const stoppedGeneration = generation;
      void stopSession(previous).catch(error => {
        if (stoppedGeneration === generation && !id && !starting) onError(error);
        else console.warn('[Frost] Previous camera stream shutdown failed:', error.message);
      });
    }
  }
  async function start(cameraId, revision) {
    if (currentRevision === revision && (id || starting)) return;
    stop();
    const current = generation;
    currentRevision = revision;
    starting = true;
    const request = new AbortController();
    controller = request;
    const timeout = setTimeout(() => request.abort(), 30000);
    try {
      const response = await fetcher('/api/frost/cameras/live', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraId, expectedRevision: revision }), signal: request.signal,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Live camera stream unavailable');
      if (!/^[a-f0-9]{48}$/.test(result.id || '')
          || result.url !== `/api/frost/cameras/live/${result.id}/live.m3u8`) throw new Error('Invalid live camera response');
      if (current !== generation) { await stopSession(result.id); return; }
      id = result.id;
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.controls = false;
      video.hidden = false;
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
      let Hls;
      if (window.MediaSource || window.ManagedMediaSource || !nativeHls) {
        Hls = await load(doc);
        if (current !== generation) return;
      }
      if (Hls?.isSupported()) {
        hls = new Hls({ enableWorker: false, lowLatencyMode: true,
          backBufferLength: 0, maxBufferLength: 6, liveSyncDurationCount: 2 });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          const terminal = Hls.ErrorTypes?.NETWORK_ERROR && data.type === Hls.ErrorTypes.NETWORK_ERROR
            && [401, 403, 404, 410].includes(data.response?.code);
          if (current === generation && (data.fatal || terminal)) {
            stop();
            onError(new Error(terminal ? 'Camera viewing session ended or permission changed. Refresh the viewer to review its state.'
              : 'Camera stream interrupted. Refresh to reconnect.'));
          }
        });
        hls.loadSource(result.url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (current !== generation) return;
          void video.play().catch(error => { if (current === generation) { stop(); onError(error); } });
        });
      } else if (nativeHls) {
        video.src = result.url;
        await video.play();
      } else {
        throw new Error('This browser does not support live camera playback');
      }
    } catch (error) {
      if (current === generation) { stop(); onError(error); }
    } finally {
      clearTimeout(timeout);
      if (controller === request) controller = null;
      if (current === generation) starting = false;
    }
  }
  video.addEventListener('playing', () => { if (id) onPlaying(); });
  video.addEventListener('error', () => {
    if (id) { stop(); onError(new Error('Live video could not be decoded. Refresh to reconnect.')); }
  });
  return { start, stop };
}
