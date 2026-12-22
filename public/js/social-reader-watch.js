(function (root) {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const origin = 'https://www.youtube-nocookie.com';
  const videoId = /^[A-Za-z0-9_-]{11}$/;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const categories = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic', 'filler'];
  function resultVideoId(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) return '';
      const id = ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) && url.pathname === '/watch'
        ? url.searchParams.get('v') : url.hostname === 'youtu.be' && /^\/[^/]+$/.test(url.pathname) ? url.pathname.slice(1) : '';
      return videoId.test(id || '') ? id : '';
    } catch { return ''; }
  }

  function mount(host, { request, onPreferences = () => {} }) {
    if (!host || typeof request !== 'function') throw new TypeError('Watch requires a host and Reader request.');
    const lifetime = new AbortController();
    const signal = lifetime.signal;
    let active = true, visible = false, view = 'new', rows = [], channels = [], selected = null, frame = null;
    let offset = 0, nextOffset = null, searchQuery = '';
    const knownVideos = new Map();
    let classifyGeneration = 0, playerGeneration = 0, saveChain = Promise.resolve(), lastSave = 0;
    let currentTime = 0, duration = 0, lastSavedPosition = 0, segments = [], skipped = new Set(), undo = null, poll = null;
    let floats = false, playerError = false, playerSubscribed = false;
    let tvHls = null, tvGeneration = 0, tvChannels = [], tvProgrammes = {}, tvPlayerLoad = null, tvStartTimer = null;
    host.classList.add('reader-watch');
    host.innerHTML = `<section data-watch-browser hidden>
      <header class="reader-watch-heading"><div><p class="reader-watch-kicker">YOUR CHANNELS</p><h3>Watch</h3></div>
        <button type="button" data-watch-refresh>Refresh</button></header>
      <p class="reader-watch-intro">Videos from the channels and playlists you follow, gathered in one quiet place.</p>
      <nav class="reader-watch-tabs" aria-label="Watch views">
        <button type="button" data-watch-view="new">New</button><button type="button" data-watch-view="later">Watch later</button>
        <button type="button" data-watch-view="history">History</button><button type="button" data-watch-view="all">All videos</button></nav>
      <details class="reader-watch-add"><summary>Follow a channel or playlist</summary>
        <form data-watch-follow><label>Channel or playlist URL <input name="url" type="url" required maxlength="2048"></label>
          <button type="submit">Find feed</button></form><div data-watch-discovery></div></details>
      <details class="reader-watch-add"><summary>Channels and Shorts</summary><div data-watch-channels></div></details>
      <details class="reader-watch-add" data-tv-panel><summary>Live TV and guide</summary>
        <p>Optional public M3U and XMLTV sources. Live TV is off until you enable it.</p>
        <form data-tv-settings>
          <label><input type="checkbox" name="enabled"> Enable live TV</label>
          <label>Public M3U lineup URL <input name="lineup_url" type="url" maxlength="2048"></label>
          <label>Public XMLTV guide URL (optional) <input name="guide_url" type="url" maxlength="2048"></label>
          <button type="submit">Save TV settings</button>
        </form>
        <button type="button" data-tv-load>Load TV lineup</button>
        <p data-tv-status role="status" aria-live="polite"></p>
        <div data-tv-channels></div>
        <div data-tv-player hidden><h4 data-tv-title></h4>
          <video data-tv-video controls playsinline></video><button type="button" data-tv-stop>Stop TV</button>
        </div>
      </details>
      <form class="reader-watch-search" data-watch-search>
        <label>Search YouTube <input type="search" name="search_query" maxlength="200" required></label>
        <button type="submit">Search</button></form>
      <p data-watch-status role="status" aria-live="polite"></p><div data-watch-list></div>
      <nav class="reader-watch-tabs" data-watch-pages aria-label="Watch pages">
        <button type="button" data-watch-previous>Previous</button><span data-watch-page></span>
        <button type="button" data-watch-next>Next</button></nav>
    </section>
    <section class="reader-watch-player" data-watch-player hidden aria-label="Video player">
      <header><div><p class="reader-watch-kicker">NOW WATCHING</p><h3 data-watch-title></h3></div>
        <div><button type="button" data-watch-float>Float</button><button type="button" data-watch-close>Close</button></div></header>
      <div class="reader-watch-screen" data-watch-frame></div>
      <div class="reader-watch-controls"><button type="button" data-watch-play>Play</button>
        <button type="button" data-watch-pause>Pause</button>
        <label>Position <input type="range" min="0" max="0" step="1" value="0" data-watch-seek></label>
        <span data-watch-time>0:00 / 0:00</span><label>Speed <select data-watch-speed>
          <option value="0.5">0.5×</option><option value="0.75">0.75×</option><option value="1" selected>1×</option>
          <option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option>
        </select></label><button type="button" data-watch-captions>Captions</button></div>
      <div class="reader-watch-options"><details><summary>Skip segments</summary><p>Segments are supplied by SponsorBlock.</p>
        ${categories.map(name => `<label><input type="checkbox" value="${name}" data-watch-category${name === 'sponsor' ? ' checked' : ''}> ${name.replace('_', ' ')}</label>`).join('')}
        <button type="button" data-watch-load-segments>Load segments</button></details>
        <button type="button" data-watch-undo hidden>Undo skip</button>
        <button type="button" data-watch-calm>Calm title</button><button type="button" data-watch-info>Video details</button>
        <button type="button" data-watch-download>Download with TinyTubeQR</button></div>
      <p data-watch-player-status role="status" aria-live="polite"></p><div data-watch-details></div>
    </section>`;
    const el = selector => host.querySelector(selector);
    const status = text => { if (active) el('[data-watch-status]').textContent = text; };
    const playerStatus = text => { if (active) el('[data-watch-player-status]').textContent = text; };
    const tvStatus = text => { if (active) el('[data-tv-status]').textContent = text; };
    function stopTv() {
      tvGeneration++;
      if (tvStartTimer) root.clearTimeout(tvStartTimer);
      tvStartTimer = null;
      tvHls?.destroy(); tvHls = null;
      const video = el('[data-tv-video]');
      video.pause(); video.removeAttribute('src'); video.load();
      el('[data-tv-player]').hidden = true;
    }
    async function readTvSettings() {
      const result = await request('/preferences');
      if (!active) return;
      const settings = result.preferences.watch_tv;
      const form = el('[data-tv-settings]');
      form.elements.enabled.checked = settings.enabled;
      form.elements.lineup_url.value = settings.lineup_url;
      form.elements.guide_url.value = settings.guide_url;
    }
    function renderTv() {
      el('[data-tv-channels]').innerHTML = tvChannels.map((channel, index) => {
        const now = Date.now(), programmes = Object.hasOwn(tvProgrammes, channel.guideId) ? tvProgrammes[channel.guideId] : [];
        const current = programmes.find(item => item.start <= now && item.end > now);
        const next = programmes.find(item => item.start > now);
        const schedule = [current && `Now: ${current.title}`, next && `Next: ${next.title}`].filter(Boolean).join(' · ')
          || 'Guide unavailable';
        return `<p><button type="button" data-tv-channel="${index}">${escape(channel.name)}</button> <small>${escape(schedule)}</small></p>`;
      }).join('') || '<p>No live TV channels are available.</p>';
    }
    async function loadTv() {
      stopTv(); tvChannels = []; tvProgrammes = {}; el('[data-tv-channels]').replaceChildren();
      const generation = tvGeneration;
      tvStatus('Loading TV lineup…');
      const result = await request('/media/tv/lineup');
      if (!active || generation !== tvGeneration) return;
      tvChannels = result.channels; renderTv(); tvStatus('Lineup loaded. Loading guide…');
      try {
        const guide = await request('/media/tv/guide');
        if (!active || generation !== tvGeneration) return;
        tvProgrammes = guide.programmes; renderTv(); tvStatus('Lineup and guide loaded.');
      } catch (error) {
        if (active && generation === tvGeneration && error.name !== 'AbortError') tvStatus(`Lineup loaded; guide unavailable: ${error.message}`);
      }
    }
    function loadTvPlayer() {
      if (root.Hls) return Promise.resolve(root.Hls);
      if (!tvPlayerLoad) tvPlayerLoad = new Promise((resolve, reject) => {
        const script = root.document.createElement('script');
        script.src = '/social/api/reader/media/tv/player.js';
        script.onload = () => root.Hls ? resolve(root.Hls) : reject(new Error('TV player did not load.'));
        script.onerror = () => reject(new Error('TV player could not load.'));
        root.document.head.appendChild(script);
      }).catch(error => { tvPlayerLoad = null; throw error; });
      return tvPlayerLoad;
    }
    async function playTv(index) {
      const channel = tvChannels[index];
      if (!channel || !/^\/social\/api\/reader\/media\/tv\/stream\/[a-f0-9]{36}\/[a-f0-9]{36}$/.test(channel.stream)) {
        throw new Error('TV channel is unavailable.');
      }
      closePlayer(); stopTv();
      const generation = tvGeneration, video = el('[data-tv-video]');
      el('[data-tv-title]').textContent = channel.name;
      el('[data-tv-player]').hidden = false;
      tvStatus('Connecting to live TV…');
      tvStartTimer = root.setTimeout(() => {
        if (active && generation === tvGeneration) {
          stopTv(); tvStatus('Live TV could not start; the provider or codec may be unavailable.');
        }
      }, 15000);
      try {
        const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
        const Hls = await loadTvPlayer();
        if (!active || generation !== tvGeneration) return;
        if (Hls.isSupported()) {
          tvHls = new Hls({ enableWorker: false });
          tvHls.on(Hls.Events.ERROR, (_event, data) => {
            if (generation === tvGeneration && data.fatal) {
              stopTv(); tvStatus('Live TV stream failed or this codec is unsupported.');
            }
          });
          tvHls.loadSource(channel.stream);
          tvHls.attachMedia(video);
          await video.play();
        } else if (nativeHls) {
          video.src = channel.stream;
          await video.play();
        } else throw new Error('This browser does not support HLS live TV.');
        if (active && generation === tvGeneration) {
          root.clearTimeout(tvStartTimer); tvStartTimer = null;
          tvStatus('Live TV connected.');
        }
      } catch (error) {
        if (active && generation === tvGeneration) {
          stopTv();
          tvStatus(error.message || 'Live TV could not start.');
        }
      }
    }
    el('[data-tv-video]').addEventListener('error', () => {
      if (!el('[data-tv-player]').hidden) { stopTv(); tvStatus('Live TV could not be decoded or the provider failed.'); }
    }, { signal });
    el('[data-tv-panel]').addEventListener('toggle', event => {
      if (event.target.open) void readTvSettings().catch(error => { if (active) tvStatus(error.message); });
      else stopTv();
    }, { signal });
    const send = (func, args = []) => {
      if (frame?.contentWindow && selected) frame.contentWindow.postMessage(JSON.stringify({
        event: 'command', func, args, id: selected.video_id, channel: 'widget',
      }), origin);
    };
    const timeLabel = seconds => {
      const value = Math.max(0, Math.floor(Number(seconds) || 0));
      return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
    };
    async function tube(path, method = 'GET', body) {
      const headers = {};
      if (method !== 'GET') {
        headers['Content-Type'] = 'application/json';
        headers['X-CSRF-Token'] = await root.snfxRefreshCsrfToken?.() || root.snfxCsrfToken?.() || '';
      }
      const response = await root.fetch('/tubeqr/api/video' + path, { method, headers, signal,
        credentials: 'same-origin', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(`TinyTubeQR request failed (HTTP ${response.status}).`);
      return data;
    }
    function render() {
      if (!active) return;
      host.querySelectorAll('[data-watch-view]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.watchView === view));
      });
      el('[data-watch-channels]').innerHTML = channels.map(channel =>
        `<p>${escape(channel.title)} <button type="button" data-watch-shorts="${escape(channel.id)}">${channel.allow_shorts ? 'Exclude Shorts' : 'Allow Shorts'}</button></p>`).join('')
        || '<p>No followed channels or playlists.</p>';
      const list = el('[data-watch-list]');
      el('[data-watch-pages]').hidden = view === 'search';
      el('[data-watch-previous]').disabled = offset === 0;
      el('[data-watch-next]').disabled = nextOffset === null;
      el('[data-watch-page]').textContent = `Page ${Math.floor(offset / 20) + 1}`;
      list.innerHTML = rows.length ? rows.map(row => `<article class="reader-watch-card" data-watch-card="${escape(row.id)}">
        <div class="reader-watch-card-art" aria-hidden="true">${row.has_image
    ? `<img loading="lazy" src="/social/api/reader/entries/${escape(row.id)}/image" alt="">` : '▶'}</div><div><p>${escape(row.feed_title)}</p>
        <h4>${escape(row.title)}</h4><small>${escape(row.published_at ? new Date(row.published_at).toLocaleDateString() : '')}</small>
        <p data-watch-classification="${escape(row.id)}">Checking video availability…</p>
        <div class="reader-watch-card-actions"><button type="button" data-watch-open="${escape(row.id)}" disabled>Watch</button>
        <button type="button" data-watch-save="${escape(row.id)}">${row.saved ? 'Remove from Watch later' : 'Watch later'}</button></div>
        </div></article>`).join('') : '<p class="reader-watch-empty">No videos in this view yet.</p>';
    }
    async function classify(row, generation) {
      try {
        const path = row.ephemeral ? `/media/watch/lookup/${encodeURIComponent(row.video_id)}`
          : `/media/watch/videos/${encodeURIComponent(row.id)}`;
        const result = await request(path + '/classification');
        if (!active || generation !== classifyGeneration) return;
        row.classification = result;
        row.manual = false;
        const target = el(`[data-watch-classification="${row.id}"]`), button = el(`[data-watch-open="${row.id}"]`);
        if (!target || !button) return;
        if (result.broadcast === 'live' || result.broadcast === 'upcoming') {
          target.textContent = 'Live or upcoming — held until the normal video is available.';
        } else if (result.short === true && !row.allow_shorts) {
          target.textContent = 'Short — excluded by default.';
          el(`[data-watch-card="${row.id}"]`).hidden = true;
        } else if (result.broadcast === 'normal' && (result.short === false || result.short === true && row.allow_shorts)) {
          target.textContent = '';
          button.disabled = false;
        } else {
          target.textContent = 'Video type could not be verified. Open manually only if it is not live or a Short.';
          button.textContent = 'Open manually';
          button.disabled = false;
          row.manual = true;
        }
      } catch (error) {
        if (!active || generation !== classifyGeneration || error.name === 'AbortError') return;
        const target = el(`[data-watch-classification="${row.id}"]`), button = el(`[data-watch-open="${row.id}"]`);
        if (target && button) {
          target.textContent = 'Video type could not be checked. Open manually only if it is not live or a Short.';
          button.textContent = 'Open manually'; button.disabled = false; row.manual = true;
        }
      }
    }
    async function load() {
      const generation = ++classifyGeneration;
      status('Loading videos…');
      try {
        const [result, channelResult] = await Promise.all([
          request('/media/watch/videos?view=' + encodeURIComponent(view) + '&offset=' + offset), request('/media/watch/channels'),
        ]);
        if (!active || generation !== classifyGeneration) return;
        channels = channelResult.channels;
        nextOffset = result.nextOffset;
        rows = result.videos.filter(row => uuid.test(row.id) && videoId.test(row.video_id)).map(row => {
          const known = knownVideos.get(row.id);
          if (!known) { knownVideos.set(row.id, row); return row; }
          if (known.revision > row.revision) {
            const { saved, position_seconds, duration_seconds, watched_at, revision } = known;
            Object.assign(known, row, { saved, position_seconds, duration_seconds, watched_at, revision });
          } else Object.assign(known, row);
          return known;
        });
        render();
        status('Live videos and Shorts are held. Unverified videos require manual review.');
        for (let index = 0; index < rows.length; index += 4) {
          if (!active || generation !== classifyGeneration) break;
          await Promise.all(rows.slice(index, index + 4).map(row => classify(row, generation)));
        }
      } catch (error) {
        if (active && generation === classifyGeneration && error.name !== 'AbortError') status(error.message);
      }
    }
    async function searchYouTube(query) {
      const generation = ++classifyGeneration;
      status('Searching YouTube…');
      try {
        const token = await root.snfxRefreshCsrfToken?.() || root.snfxCsrfToken?.() || '';
        const response = await root.fetch('/api/ai/search', { method: 'POST', credentials: 'same-origin', signal,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify({ query: `site:youtube.com/watch ${query}` }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `Search failed (HTTP ${response.status}).`);
        if (!Array.isArray(result.results)) throw new Error('Search returned an invalid response.');
        if (!active || generation !== classifyGeneration) return;
        const seen = new Set();
        rows = result.results.slice(0, 5).flatMap(item => {
          const id = resultVideoId(item?.url);
          if (!id || seen.has(id)) return [];
          seen.add(id);
          return [{ id, video_id: id, title: typeof item.title === 'string' ? item.title.slice(0, 500) : 'YouTube video',
            feed_title: 'YouTube search', url: `https://www.youtube.com/watch?v=${id}`, ephemeral: true, allow_shorts: false }];
        });
        view = 'search';
        render();
        status('Search results use the configured web search service. Opening or saving a result adds it to Watch.');
        await Promise.all(rows.map(row => classify(row, generation)));
      } catch (error) {
        if (active && generation === classifyGeneration && error.name !== 'AbortError') {
          status(error.message);
          await Promise.all(rows.map(row => classify(row, generation)));
        }
      }
    }
    function save(row, changes) {
      saveChain = saveChain.catch(() => {}).then(async () => {
        if (!active) return;
        const result = await request(`/media/watch/videos/${encodeURIComponent(row.id)}/state`, 'PATCH',
          { revision: row.revision, ...changes });
        if (active) Object.assign(row, result.state);
      }).catch(error => {
        if (active && error.name !== 'AbortError') { playerStatus(error.message); status(error.message); }
        throw error;
      });
      return saveChain;
    }
    async function persist(row) {
      if (!row.ephemeral) return;
      const oldId = row.id;
      const result = await request('/media/watch/items', 'POST', { video_id: row.video_id, title: row.title });
      if (!uuid.test(result.video?.id || '') || result.video.video_id !== row.video_id) {
        throw new Error('Watch returned an invalid saved video.');
      }
      if (!active) return;
      Object.assign(row, result.video, { ephemeral: false });
      knownVideos.set(row.id, row);
      const card = el(`[data-watch-card="${oldId}"]`);
      if (card) {
        card.dataset.watchCard = row.id;
        card.querySelector('[data-watch-open]').dataset.watchOpen = row.id;
        card.querySelector('[data-watch-save]').dataset.watchSave = row.id;
        card.querySelector('[data-watch-save]').textContent = row.saved ? 'Remove from Watch later' : 'Watch later';
        card.querySelector('[data-watch-classification]').dataset.watchClassification = row.id;
      }
    }
    function closePlayer() {
      if (active && selected?.watched_at && currentTime > 0 && Math.abs(currentTime - lastSavedPosition) >= 1) {
        lastSavedPosition = currentTime;
        void save(selected, { position_seconds: currentTime, duration_seconds: duration }).catch(() => {});
      }
      playerGeneration++;
      if (poll) root.clearTimeout(poll);
      poll = null;
      frame?.remove(); frame = null; selected = null; segments = []; undo = null;
      playerError = false; playerSubscribed = false;
      el('[data-watch-player]').hidden = true;
      el('[data-watch-details]').replaceChildren();
    }
    async function open(row) {
      stopTv();
      if (row.manual && !root.confirm('YouTube did not verify this video. Open it manually?')) return;
      if (!row.manual && (row.classification?.broadcast !== 'normal'
          || row.classification?.short !== false && !(row.classification?.short === true && row.allow_shorts))) return;
      const generation = ++playerGeneration;
      try { await persist(row); } catch (error) {
        if (active && generation === playerGeneration) throw error;
        return;
      }
      if (!active || generation !== playerGeneration) return;
      closePlayer();
      selected = row; currentTime = Number(row.position_seconds) || 0; duration = Number(row.duration_seconds) || 0;
      el('[data-watch-calm]').disabled = false;
      lastSavedPosition = currentTime;
      skipped = new Set(); lastSave = 0;
      el('[data-watch-title]').textContent = row.title;
      el('[data-watch-player]').hidden = false;
      el('[data-watch-player]').classList.toggle('is-floating', floats);
      playerStatus('Loading YouTube player…');
      frame = root.document.createElement('iframe');
      const url = new URL(`${origin}/embed/${row.video_id}`);
      url.searchParams.set('enablejsapi', '1');
      url.searchParams.set('origin', root.location.origin);
      url.searchParams.set('playsinline', '1');
      if (currentTime > 0) url.searchParams.set('start', String(Math.floor(currentTime)));
      frame.src = url.href; frame.title = row.title;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
      frame.setAttribute('allow', 'encrypted-media; picture-in-picture');
      frame.allowFullscreen = true;
      frame.addEventListener('load', () => {
        frame?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: row.video_id, channel: 'widget' }), origin);
      }, { signal });
      el('[data-watch-frame]').replaceChildren(frame);
    }
    function updatePosition() {
      el('[data-watch-seek]').max = String(Math.floor(duration));
      el('[data-watch-seek]').value = String(Math.floor(currentTime));
      el('[data-watch-time]').textContent = `${timeLabel(currentTime)} / ${timeLabel(duration)}`;
    }
    root.addEventListener('message', event => {
      if (!active || !selected || event.origin !== origin || event.source !== frame?.contentWindow) return;
      let data;
      try { data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
      if (!data || typeof data !== 'object') return;
      if ((data.event === 'initialDelivery' || data.event === 'onReady') && !playerSubscribed) {
        playerSubscribed = true;
        send('addEventListener', ['onError']);
        send('addEventListener', ['onStateChange']);
      }
      if (data.event === 'onError') {
        playerError = true;
        const messages = {
          2: 'YouTube rejected the video request.',
          5: 'YouTube could not play this video in the HTML player.',
          100: 'This YouTube video is unavailable or private.',
          101: 'The video owner does not allow embedded playback.',
          150: 'The video owner does not allow embedded playback.',
          153: 'YouTube could not identify this player. Check the embed referrer policy.',
        };
        playerStatus(typeof data.info === 'number' && Object.hasOwn(messages, data.info)
          ? messages[data.info] : 'YouTube could not play this video.');
        return;
      }
      if (data.event === 'onReady' && !playerError) playerStatus('Player ready.');
      if ((data.event === 'onStateChange' && data.info === 1
          || data.event === 'infoDelivery' && data.info?.playerState === 1)) {
        if (playerError) { playerError = false; playerStatus('Playing.'); }
        if (!selected.ephemeral && !selected.watched_at && !selected.startPending) {
          const row = selected;
          row.startPending = true;
          void save(row, { started: true }).finally(() => { row.startPending = false; }).catch(() => {});
        }
      }
      if (data.event !== 'infoDelivery' || !data.info || typeof data.info !== 'object') return;
      if (typeof data.info.currentTime === 'number' && Number.isFinite(data.info.currentTime)
          && data.info.currentTime >= 0 && data.info.currentTime <= 604800) currentTime = data.info.currentTime;
      if (typeof data.info.duration === 'number' && Number.isFinite(data.info.duration)
          && data.info.duration >= 0 && data.info.duration <= 604800) duration = data.info.duration;
      updatePosition();
      const segment = segments.find(item => duration > 0 && item.end <= duration && !skipped.has(item.id)
        && currentTime >= item.start && currentTime < item.end);
      if (segment) {
        undo = { time: currentTime, id: segment.id };
        skipped.add(segment.id);
        send('seekTo', [segment.end, true]);
        el('[data-watch-undo]').hidden = false;
        playerStatus(`Skipped ${segment.category}.`);
      }
      if (selected.watched_at && currentTime > 0 && Date.now() - lastSave >= 10000) {
        lastSave = Date.now();
        lastSavedPosition = currentTime;
        void save(selected, { position_seconds: currentTime, duration_seconds: duration }).catch(() => {});
      }
    }, { signal });
    host.addEventListener('submit', event => {
      if (event.target.matches('[data-tv-settings]')) {
        event.preventDefault();
        const form = event.target;
        void (async () => {
          const current = await request('/preferences');
          const saved = await request('/preferences', 'PATCH', { revision: current.revision, changes: { watch_tv: {
            enabled: form.elements.enabled.checked, lineup_url: form.elements.lineup_url.value.trim(),
            guide_url: form.elements.guide_url.value.trim(),
          } } });
          if (!active) return;
          onPreferences(saved);
          stopTv(); tvChannels = []; tvProgrammes = {}; el('[data-tv-channels]').replaceChildren();
          tvStatus(form.elements.enabled.checked ? 'TV settings saved. Load the lineup to watch.' : 'Live TV is off.');
        })().catch(error => { if (active && error.name !== 'AbortError') tvStatus(error.message); });
        return;
      }
      if (event.target.matches('[data-watch-search]')) {
        event.preventDefault();
        searchQuery = String(new FormData(event.target).get('search_query') || '').trim().slice(0, 200);
        if (searchQuery) void searchYouTube(searchQuery);
        return;
      }
      if (!event.target.matches('[data-watch-follow]')) return;
      event.preventDefault();
      void (async () => {
        const url = new FormData(event.target).get('url');
        const result = await request('/discover', 'POST', { url });
        if (!active) return;
        el('[data-watch-discovery]').innerHTML = result.feeds.filter(feed => feed.kind === 'youtube').map(feed =>
          `<button type="button" data-watch-subscribe="${escape(feed.url)}">Follow ${escape(feed.title)}</button>`).join('')
          || 'No YouTube channel or playlist feed was found.';
      })().catch(error => { if (active && error.name !== 'AbortError') status(error.message); });
    }, { signal });
    host.addEventListener('change', event => {
      if (event.target.matches('[data-watch-seek]')) send('seekTo', [Number(event.target.value), true]);
      if (event.target.matches('[data-watch-speed]')) send('setPlaybackRate', [Number(event.target.value)]);
    }, { signal });
    host.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      const run = fn => { void Promise.resolve().then(fn).catch(error => {
        if (active && error.name !== 'AbortError') { playerStatus(error.message); status(error.message); }
      }); };
      if (button.dataset.watchView) { view = button.dataset.watchView; offset = 0; void load(); }
      else if (button.hasAttribute('data-tv-load')) void loadTv().catch(error => {
        if (active && error.name !== 'AbortError') tvStatus(error.message);
      });
      else if (button.hasAttribute('data-tv-stop')) { stopTv(); tvStatus('Live TV stopped.'); }
      else if (button.hasAttribute('data-tv-channel')) void playTv(Number(button.dataset.tvChannel)).catch(error => {
        if (active && error.name !== 'AbortError') tvStatus(error.message);
      });
      else if (button.hasAttribute('data-watch-refresh')) {
        if (view === 'search') void searchYouTube(searchQuery);
        else void load();
      }
      else if (button.hasAttribute('data-watch-previous')) { offset = Math.max(0, offset - 20); void load(); }
      else if (button.hasAttribute('data-watch-next') && nextOffset !== null) { offset = nextOffset; void load(); }
      else if (button.dataset.watchSubscribe) run(async () => {
        await request('/feeds', 'POST', { url: button.dataset.watchSubscribe, folder: 'YouTube' });
        view = 'new'; offset = 0;
        status('Channel or playlist followed.'); await load();
      });
      else if (button.dataset.watchOpen) {
        const row = rows.find(item => item.id === button.dataset.watchOpen);
        if (row) run(() => open(row));
      } else if (button.dataset.watchSave) run(async () => {
        const row = rows.find(item => item.id === button.dataset.watchSave);
        if (!row) return;
        await persist(row);
        if (!active) return;
        await save(row, { saved: !row.saved });
        if (view === 'search') button.textContent = row.saved ? 'Remove from Watch later' : 'Watch later';
        else await load();
      });
      else if (button.dataset.watchShorts) run(async () => {
        const channel = channels.find(item => item.id === button.dataset.watchShorts);
        if (!channel) return;
        await request(`/media/shows/${encodeURIComponent(channel.id)}/settings`, 'PUT', { allow_shorts: !channel.allow_shorts });
        if (view === 'search') await searchYouTube(searchQuery);
        else await load();
      });
      else if (button.hasAttribute('data-watch-close')) closePlayer();
      else if (button.hasAttribute('data-watch-float')) {
        floats = !floats; el('[data-watch-player]').classList.toggle('is-floating', floats);
        button.textContent = floats ? 'Dock' : 'Float';
      } else if (button.hasAttribute('data-watch-play')) send('playVideo');
      else if (button.hasAttribute('data-watch-pause')) send('pauseVideo');
      else if (button.hasAttribute('data-watch-captions')) send('loadModule', ['captions']);
      else if (button.hasAttribute('data-watch-undo') && undo) {
        send('seekTo', [undo.time, true]); undo = null; button.hidden = true; playerStatus('Skip undone.');
      } else if (button.hasAttribute('data-watch-load-segments') && selected) run(async () => {
        const row = selected, generation = playerGeneration;
        const values = [...host.querySelectorAll('[data-watch-category]:checked')].map(node => node.value);
        if (!values.length) { segments = []; playerStatus('Segment skipping is off.'); return; }
        const path = row.ephemeral ? `/media/watch/lookup/${encodeURIComponent(row.video_id)}`
          : `/media/watch/videos/${encodeURIComponent(row.id)}`;
        const result = await request(`${path}/segments?categories=${encodeURIComponent(values.join(','))}`);
        if (!active || selected !== row || generation !== playerGeneration) return;
        segments = result.segments; skipped = new Set(); playerStatus(`${segments.length} segments available.`);
      });
      else if (button.hasAttribute('data-watch-calm') && selected) run(async () => {
        const row = selected, generation = playerGeneration;
        const result = await request(`/media/watch/videos/${encodeURIComponent(row.id)}/calm-title`, 'POST', {});
        if (!active || selected !== row || generation !== playerGeneration) return;
        el('[data-watch-title]').textContent = result.title;
        playerStatus('Calm title generated by AI; the original title is unchanged.');
      });
      else if (button.hasAttribute('data-watch-info') && selected) run(async () => {
        const row = selected, generation = playerGeneration;
        const info = await tube('/info', 'POST', { url: row.url });
        if (!active || selected !== row || generation !== playerGeneration) return;
        el('[data-watch-details]').innerHTML = `<h4>Description</h4><p>${escape(info.descriptionAvailable ? info.description : info.descriptionUnavailableReason)}</p>
          <h4>Chapters</h4>${info.chaptersAvailable ? info.chapters.map(chapter =>
    `<button type="button" data-watch-chapter="${Number(chapter.startTime)}">${escape(chapter.title)}</button>`).join('')
    : `<p>${escape(info.chaptersUnavailableReason)}</p>`}<p>Comments are not provided by the configured video service.</p>`;
      });
      else if (button.dataset.watchChapter && Number.isFinite(Number(button.dataset.watchChapter))) send('seekTo', [Number(button.dataset.watchChapter), true]);
      else if (button.hasAttribute('data-watch-download') && selected) run(async () => {
        const row = selected, generation = playerGeneration;
        const readiness = await request('/media/watch/download-readiness');
        if (!readiness.videoDownload.available) throw new Error(readiness.videoDownload.reason);
        const job = await tube('/download/start', 'POST', { url: row.url, type: 'video', quality: 'best', title: row.title });
        if (!uuid.test(job.jobId || '')) throw new Error('TinyTubeQR returned an invalid download job.');
        const check = async () => {
          if (!active || generation !== playerGeneration) return;
          try {
            const state = await tube('/download/status/' + encodeURIComponent(job.jobId));
            if (!active || generation !== playerGeneration) return;
            if (state.status === 'error') throw new Error('TinyTubeQR download failed.');
            playerStatus(`Download ${state.status}: ${Math.round(state.progress || 0)}%.`);
            if (state.status === 'done') {
              const link = root.document.createElement('a');
              link.href = '/tubeqr/api/video/download/file/' + encodeURIComponent(job.jobId);
              link.textContent = 'Save completed video'; el('[data-watch-details]').replaceChildren(link);
            } else poll = root.setTimeout(check, 1000);
          } catch (error) { if (active && error.name !== 'AbortError') playerStatus(error.message); }
        };
        await check();
      });
    }, { signal });
    root.document.addEventListener('snfx-auth', event => {
      if (event.detail?.authenticated === false) destroy();
    }, { signal });
    function show(value) {
      value = Boolean(value);
      if (visible === value) return;
      visible = value;
      if (!visible) stopTv();
      host.classList.toggle('watch-active', visible);
      el('[data-watch-browser]').hidden = !visible;
      el('[data-watch-player]').hidden = !selected || (!visible && !floats);
      if (!visible && !floats) send('pauseVideo');
      if (visible && view !== 'search') void load();
    }
    function destroy() {
      if (!active) return;
      stopTv(); active = false; classifyGeneration++; closePlayer(); lifetime.abort();
      host.replaceChildren();
    }
    return { show, stopPlayer() { stopTv(); closePlayer(); }, destroy };
  }
  root.SNFXReaderWatch = { mount };
})(window);
