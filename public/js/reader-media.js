(function (root) {
  'use strict';
  const MAX_MEDIA_BYTES = 256 * 1024 * 1024;
  const MAX_ARTWORK_BYTES = 2 * 1024 * 1024;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const audioGraphs = new WeakMap();
  const audioConfigurations = new WeakMap();
  const actions = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto'];
  let mediaSessionRegistration = null;
  const offline = () => {
    if (!root.SNFXReaderOffline) throw new Error('Reader offline storage is unavailable.');
    return root.SNFXReaderOffline;
  };
  const boundedNumber = (value, min, max, name) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`Invalid ${name}.`);
    }
    return value;
  };

  function capabilities(navigator = root.navigator) {
    const connection = navigator?.connection || navigator?.mozConnection || navigator?.webkitConnection || null;
    const type = typeof connection?.type === 'string' ? connection.type.toLowerCase() : 'unknown';
    const effectiveType = typeof connection?.effectiveType === 'string' ? connection.effectiveType.toLowerCase() : 'unknown';
    return {
      online: navigator?.onLine !== false,
      connectionType: type,
      effectiveType,
      wifi: type === 'wifi',
      metered: connection?.saveData === true || type === 'cellular'
        || effectiveType === '2g' || effectiveType === 'slow-2g',
      connectionInformationAvailable: Boolean(connection),
      mediaSession: Boolean(navigator?.mediaSession && typeof navigator.mediaSession.setActionHandler === 'function'),
      webAudio: Boolean(root.AudioContext || root.webkitAudioContext),
      indexedDb: Boolean(root.indexedDB),
    };
  }

  function shouldAutoDownload({ enabled, keepDownloads = 'latest2', limit = 3, downloaded = 0, network = capabilities() } = {}) {
    if (enabled !== true) return false;
    if (!['none', 'latest2', 'queue'].includes(keepDownloads)) throw new Error('Invalid show download policy.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 3
        || !Number.isInteger(downloaded) || downloaded < 0) throw new Error('Invalid automatic download limit.');
    return keepDownloads !== 'none' && network.online === true && network.wifi === true
      && network.metered !== true && downloaded < limit;
  }

  async function storageEstimate() {
    const estimate = root.navigator?.storage?.estimate;
    if (typeof estimate !== 'function') return { available: false, reason: 'Browser storage estimates are unavailable.' };
    const result = await estimate.call(root.navigator.storage);
    if (!Number.isFinite(result?.usage) || !Number.isFinite(result?.quota)) {
      return { available: false, reason: 'Browser storage estimate was incomplete.' };
    }
    return { available: true, usage: result.usage, quota: result.quota };
  }

  function newEpisodes(episodes, now = Date.now()) {
    if (!Array.isArray(episodes) || !Number.isFinite(now)) {
      throw new Error('Invalid episode sweep.');
    }
    const cutoff = now - 14 * 24 * 60 * 60 * 1000;
    return episodes.filter(episode => {
      const arrived = Date.parse(episode?.arrived_at || episode?.created_at || episode?.published_at || episode?.published || '');
      return Number.isFinite(arrived) && arrived >= cutoff && arrived <= now
        && (episode?.media_state === undefined || episode.media_state === 'new');
    }).map(episode => ({ ...episode, isPlayed: episode.is_played === true || Boolean(episode.played_at) }))
      .sort((a, b) => Date.parse(b.arrived_at || b.created_at || b.published_at || b.published)
        - Date.parse(a.arrived_at || a.created_at || a.published_at || a.published));
  }

  function readerMediaUrl(raw, id, resource, label) {
    if (typeof raw !== 'string' || !root.location?.origin) throw new Error(`Invalid ${label} request.`);
    let url;
    try { url = new URL(raw, root.location.href); }
    catch { throw new Error(`Invalid ${label} URL.`); }
    if (url.origin !== root.location.origin
        || !url.pathname.endsWith(`/social/api/reader/entries/${id}/${resource}`)) {
      throw new Error(`${label} must use the account-scoped Reader route.`);
    }
    return url.href;
  }

  function podcastAudioUrl(raw, episodeId) {
    if (!uuid.test(episodeId || '')) throw new Error('Invalid podcast download request.');
    return readerMediaUrl(raw, episodeId, 'audio', 'Podcast download');
  }

  function artworkUrl(raw, entryId) {
    if (!uuid.test(entryId || '')) throw new Error('Invalid Reader artwork request.');
    return readerMediaUrl(raw, entryId, 'image', 'Reader artwork');
  }

  async function readMediaBody(response, { signal, onProgress, maxBytes, label, mimePattern }) {
    if (!response.ok || response.status !== 200) throw new Error(`${label} download failed with HTTP ${response.status}.`);
    const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!mimePattern.test(mimeType)) throw new Error(`${label} server did not identify a supported file.`);
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
      throw new Error(`${label} download exceeds the selected size limit.`);
    }
    if (!response.body?.getReader) throw new Error(`Streaming ${label.toLowerCase()} downloads are unavailable in this browser.`);
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        if (signal?.aborted) throw new DOMException(`${label} download was cancelled.`, 'AbortError');
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) throw new Error(`${label} download exceeds the selected size limit.`);
        chunks.push(value);
        if (typeof onProgress === 'function') onProgress({ bytes, total: declared ? Number(declared) : null });
      }
    } catch (error) {
      await reader.cancel(error).catch(() => {});
      throw error;
    }
    if (!bytes) throw new Error(`${label} download returned an empty file.`);
    const blob = new Blob(chunks, { type: mimeType });
    if (blob.size !== bytes) throw new Error(`${label} download size could not be verified.`);
    return { blob, bytes };
  }

  async function downloadEpisode({ scope, episodeId, url, metadata, maxBytes = MAX_MEDIA_BYTES, signal, onProgress,
    automatic = false, settings = {}, fetchImpl = root.fetch } = {}) {
    if (automatic && !shouldAutoDownload({
      enabled: settings.auto_downloads_enabled === true,
      keepDownloads: settings.keep_downloads || 'latest2',
      limit: settings.auto_download_limit ?? 3,
      downloaded: settings.downloaded ?? 0,
    })) throw new Error('Automatic download is unavailable without an opted-in Wi-Fi connection and remaining download slots.');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_MEDIA_BYTES) {
      throw new Error('Invalid podcast download limit.');
    }
    const target = podcastAudioUrl(url, episodeId);
    if (typeof fetchImpl !== 'function') throw new Error('Podcast download is unavailable in this browser.');
    if (signal?.aborted) throw new DOMException('Podcast download was cancelled.', 'AbortError');
    const response = await fetchImpl(target, {
      method: 'GET', credentials: 'same-origin', headers: { Accept: 'audio/*' }, ...(signal ? { signal } : {}),
    });
    const media = await readMediaBody(response, {
      signal, onProgress, maxBytes, label: 'Podcast', mimePattern: /^audio\/[a-z0-9.+-]+$/,
    });
    if (signal?.aborted) throw new DOMException('Podcast download was cancelled.', 'AbortError');
    if (automatic && !shouldAutoDownload({
      enabled: settings.auto_downloads_enabled === true, keepDownloads: settings.keep_downloads || 'latest2',
      limit: settings.auto_download_limit ?? 3, downloaded: settings.downloaded ?? 0,
    })) throw new Error('Automatic download stopped because Wi-Fi or the download limit is unavailable.');
    return offline().saveMedia(scope, 'audio', episodeId, media.blob, metadata || {});
  }

  async function downloadArtwork({ scope, entryId, url, signal, onProgress, fetchImpl = root.fetch } = {}) {
    const target = artworkUrl(url, entryId);
    if (typeof fetchImpl !== 'function') throw new Error('Reader artwork download is unavailable in this browser.');
    if (signal?.aborted) throw new DOMException('Reader artwork download was cancelled.', 'AbortError');
    const response = await fetchImpl(target, {
      method: 'GET', credentials: 'same-origin',
      headers: { Accept: 'image/png, image/jpeg, image/webp, image/gif' }, ...(signal ? { signal } : {}),
    });
    const media = await readMediaBody(response, {
      signal, onProgress, maxBytes: MAX_ARTWORK_BYTES, label: 'Reader artwork',
      mimePattern: /^image\/(?:png|jpeg|webp|gif)$/,
    });
    return offline().saveMedia(scope, 'image', entryId, media.blob);
  }

  async function offlineUrl(scope, kind, id) {
    const record = await offline().getMedia(scope, kind, id);
    if (!record) throw new Error('Offline media is not downloaded.');
    if (!root.URL?.createObjectURL || !root.URL?.revokeObjectURL) throw new Error('Offline playback is unavailable in this browser.');
    const url = root.URL.createObjectURL(record.blob);
    return { url, record, release: () => root.URL.revokeObjectURL(url) };
  }

  function audioGraph(audio, AudioContextCtor) {
    let graph = audioGraphs.get(audio);
    if (!graph) {
      const context = new AudioContextCtor();
      const source = context.createMediaElementSource(audio);
      const gain = context.createGain();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(gain);
      gain.connect(analyser);
      analyser.connect(context.destination);
      graph = { context, source, gain, analyser };
      audioGraphs.set(audio, graph);
    }
    return graph;
  }

  async function configureAudio(audio, { playbackRate = 1, skipIntroSeconds = 0, skipOutroSeconds = 0,
    volumeBoost = 1, silenceSkip = false, silenceThreshold = 0.012, silenceDurationMs = 1200, skipSeconds = 1 } = {}) {
    if (!audio || typeof audio.addEventListener !== 'function') throw new Error('Podcast audio element is unavailable.');
    boundedNumber(playbackRate, 0.5, 3, 'playback speed');
    boundedNumber(skipIntroSeconds, 0, 600, 'intro skip');
    boundedNumber(skipOutroSeconds, 0, 600, 'outro skip');
    boundedNumber(volumeBoost, 1, 4, 'volume boost');
    boundedNumber(silenceThreshold, 0.001, 0.1, 'silence threshold');
    boundedNumber(silenceDurationMs, 300, 10000, 'silence duration');
    boundedNumber(skipSeconds, 0.25, 30, 'silence skip interval');
    const needsGraph = volumeBoost !== 1 || silenceSkip;
    const AudioContextCtor = root.AudioContext || root.webkitAudioContext;
    const existingGraph = audioGraphs.get(audio);
    if (needsGraph && !existingGraph && !AudioContextCtor) throw new Error('Web Audio effects are unavailable in this browser.');
    if (silenceSkip && typeof root.requestAnimationFrame !== 'function') {
      throw new Error('Silence skipping is unavailable in this browser.');
    }
    audioConfigurations.get(audio)?.destroy();
    const graph = existingGraph || (needsGraph ? audioGraph(audio, AudioContextCtor) : null);
    let active = true, silentSince = null, frame = null, introApplied = false, outroApplied = false;
    const applyIntro = () => {
      if (introApplied || !Number.isFinite(audio.duration) || audio.currentTime > 0) return;
      audio.currentTime = Math.min(skipIntroSeconds, audio.duration);
      introApplied = true;
    };
    const applyOutro = () => {
      if (outroApplied || skipOutroSeconds === 0 || !Number.isFinite(audio.duration)
          || audio.duration - audio.currentTime > skipOutroSeconds) return;
      outroApplied = true;
      audio.currentTime = audio.duration;
    };
    const configuration = {
      destroy() {
        if (!active) return;
        active = false;
        if (frame !== null) root.cancelAnimationFrame?.(frame);
        audio.removeEventListener?.('loadedmetadata', applyIntro);
        audio.removeEventListener?.('timeupdate', applyOutro);
        if (graph) graph.gain.gain.value = 1;
        if (audioConfigurations.get(audio) === configuration) audioConfigurations.delete(audio);
      },
    };
    audioConfigurations.set(audio, configuration);
    try {
      if (graph && graph.context.state === 'suspended') await graph.context.resume();
      if (!active) throw new Error('Podcast audio configuration was superseded.');
    } catch (error) {
      configuration.destroy();
      throw error;
    }
    audio.playbackRate = playbackRate;
    if (graph) graph.gain.gain.value = volumeBoost;
    audio.addEventListener('loadedmetadata', applyIntro);
    audio.addEventListener('timeupdate', applyOutro);
    if (audio.readyState >= 1) applyIntro();
    const values = graph ? new Float32Array(graph.analyser.fftSize) : null;
    const inspect = timestamp => {
      if (!active) return;
      if (!audio.paused && !audio.seeking && !audio.ended) {
        graph.analyser.getFloatTimeDomainData(values);
        let energy = 0;
        for (const value of values) energy += value * value;
        const rms = Math.sqrt(energy / values.length);
        if (rms <= silenceThreshold) {
          if (silentSince === null) silentSince = timestamp;
          else if (timestamp - silentSince >= silenceDurationMs) {
            audio.currentTime = Math.min(Number.isFinite(audio.duration) ? audio.duration : Infinity,
              audio.currentTime + skipSeconds);
            silentSince = null;
          }
        } else silentSince = null;
      } else silentSince = null;
      frame = root.requestAnimationFrame(inspect);
    };
    if (silenceSkip) frame = root.requestAnimationFrame(inspect);
    const setPlaybackRate = value => {
      if (!active) throw new Error('Podcast audio configuration is no longer active.');
      boundedNumber(value, 0.5, 3, 'playback speed');
      audio.playbackRate = value;
    };
    const setVolumeBoost = value => {
      if (!active) throw new Error('Podcast audio configuration is no longer active.');
      boundedNumber(value, 1, 4, 'volume boost');
      if (!graph) throw new Error('Web Audio effects were not enabled for this audio element.');
      graph.gain.gain.value = value;
    };
    return { setPlaybackRate, setVolumeBoost, destroy: configuration.destroy };
  }

  function setMediaSession({ title, artist = '', album = '', artwork = [], handlers = {} } = {}) {
    const session = root.navigator?.mediaSession;
    if (!session || typeof session.setActionHandler !== 'function' || typeof root.MediaMetadata !== 'function') {
      return { available: false, unsupportedActions: actions };
    }
    if (typeof title !== 'string' || !title.trim() || title.length > 500) throw new Error('Invalid media session title.');
    const metadata = new root.MediaMetadata({
      title: title.slice(0, 500), artist: String(artist).slice(0, 200), album: String(album).slice(0, 200),
      artwork: Array.isArray(artwork) ? artwork.slice(0, 8) : [],
    });
    const registration = { session, metadata };
    session.metadata = metadata;
    mediaSessionRegistration = registration;
    const unsupportedActions = [];
    for (const action of actions) {
      const handler = typeof handlers[action] === 'function' ? handlers[action] : null;
      try { session.setActionHandler(action, handler); }
      catch { if (handler) unsupportedActions.push(action); }
    }
    return {
      available: true,
      unsupportedActions,
      clear: () => releaseMediaSession(registration),
    };
  }

  function releaseMediaSession(registration) {
    if (!registration || registration !== mediaSessionRegistration) return false;
    mediaSessionRegistration = null;
    const { session, metadata } = registration;
    if (session !== root.navigator?.mediaSession || session.metadata !== metadata) return false;
    session.metadata = null;
    for (const action of actions) {
      try { session.setActionHandler(action, null); }
      catch {}
    }
    return true;
  }

  function clearMediaSession(handle) {
    if (!handle || typeof handle.clear !== 'function') return false;
    return handle.clear();
  }

  function createSleepTimer(audio, timer) {
    if (!audio || typeof audio.pause !== 'function') throw new Error('Podcast audio element is unavailable.');
    if (timer === 'episode') {
      let armed = true;
      const cancel = () => { armed = false; };
      cancel.consumeEpisodeEnd = () => {
        if (!armed) return false;
        armed = false;
        audio.pause();
        return true;
      };
      return cancel;
    }
    if (timer && typeof timer === 'object' && timer.mode === 'chapter') {
      boundedNumber(timer.nextChapterTime, 0, 604800, 'next chapter time');
      if (timer.nextChapterTime <= audio.currentTime) throw new Error('Next chapter time must be after the current position.');
      const onTimeUpdate = () => {
        if (audio.currentTime >= timer.nextChapterTime) audio.pause();
      };
      audio.addEventListener('timeupdate', onTimeUpdate);
      return () => audio.removeEventListener('timeupdate', onTimeUpdate);
    }
    boundedNumber(timer, 1, 1440, 'sleep timer');
    const timerId = root.setTimeout(() => audio.pause(), timer * 60 * 1000);
    return () => root.clearTimeout(timerId);
  }

  root.SNFXReaderMedia = {
    capabilities, shouldAutoDownload, storageEstimate, newEpisodes, downloadEpisode, downloadArtwork, offlineUrl,
    configureAudio, setMediaSession, clearMediaSession, createSleepTimer,
  };
})(window);
