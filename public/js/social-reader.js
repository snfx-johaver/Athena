(function (root) {
  'use strict';
  let mounted;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function youtubeId(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:') return '';
      const id = ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) && url.pathname === '/watch'
        ? url.searchParams.get('v') : url.hostname === 'youtu.be' ? url.pathname.slice(1) : '';
      return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : '';
    } catch { return ''; }
  }

  function mount(host) {
    if (mounted?.host === host) return;
    mounted?.stop();
    const listeners = new AbortController();
    const accountScope = root.SNFXAccountScope;
    let feeds = [], entries = [], edition = [], books = [], episodes = [], book = null, selected = null, busy = false;
    let view = 'today', page = 0, search = '', watchLater = false, aiResult = null, relatedResult = null, spotifyItems = [], spotifyDevices = [], speech = null;
    let playing = null, audioSave = Promise.resolve(), lastAudioSave = 0, ignoredPauses = 0;
    host.innerHTML = `<div class="reader-frame">
      <aside class="reader-pane"><div class="reader-brand">Reader <span>your quiet corner</span></div>
        <nav class="reader-nav" aria-label="Reader views">
          <button type="button" data-view="today">Today</button><button type="button" data-view="all">All stories</button>
          <button type="button" data-view="saved">Read later</button><button type="button" data-view="listen">Listen</button>
          <button type="button" data-view="watch">Watch</button><button type="button" data-view="books">Books</button></nav>
        <div class="reader-pane-label">YOUR FEEDS</div><p data-refresh-status role="status"></p><div data-feeds></div>
        <form data-add><label for="reader-url">Add a feed</label><input id="reader-url" type="url" placeholder="https://example.com/feed.xml" required>
          <label for="reader-folder">Folder (optional)</label><input id="reader-folder" maxlength="80">
          <button type="submit">Add feed</button></form>
        <div class="reader-import"><label for="reader-opml">Import OPML</label>
          <input id="reader-opml" type="file" accept=".opml,.xml,text/xml,application/xml">
          <a href="/social/api/reader/opml">Export OPML</a></div>
        <div class="reader-import"><button type="button" data-offline-enable>Enable offline reading</button>
          <button type="button" data-offline-sync>Sync offline changes</button>
          <a href="/reader-offline/index.html">Open offline reader</a>
          <p>Saved copies are accessible to anyone using this browser profile.</p></div></aside>
      <div class="reader-stage"><header class="reader-bar"><div><span class="reader-eyebrow">YOUR READING</span>
        <h3 data-heading>Today</h3></div><div class="reader-actions" data-reading-actions><button type="button" data-digest>AI digest</button>
          <button type="button" data-edition-refresh>Refresh today</button>
          <button type="button" data-refresh>Refresh feeds</button></div>
          <button type="button" data-speech-stop hidden>Stop reading aloud</button></header>
        <form class="reader-search" data-search><label for="reader-search">Search stories</label>
          <input id="reader-search" type="search" maxlength="200"><button type="submit">Search</button></form>
        <form class="reader-search" data-youtube hidden><label>YouTube channel ID
          <input type="text" data-channel placeholder="UC…" maxlength="24" required></label><button type="submit">Subscribe</button></form>
        <button type="button" data-watch-later hidden>Show watch later</button>
        <p data-status role="status" aria-live="polite"></p><div class="reader-layout" data-reading>
        <div><div class="reader-list" data-entries></div><div class="reader-pages">
          <button type="button" data-previous>Previous</button><span data-page></span><button type="button" data-next>Next</button>
        </div></div><article class="reader-story" data-story><p>Choose a story to start reading.</p></article></div>
        <section data-listen hidden><h4>Podcast queue</h4>
          <p>Queue audio episodes from your subscribed feeds. Playback position is saved while listening.</p>
          <audio controls preload="none" data-podcast-player></audio><div data-podcast-queue></div>
          <h4>Spotify</h4><p>Search your existing Spotify connection. Playback uses a selected Spotify-compatible device; Spotify downloads are not available here.</p>
          <form data-spotify-search><label>Search podcasts <input type="search" data-spotify-query maxlength="200" required></label>
            <label>Type <select data-spotify-type><option value="show">Shows</option><option value="episode">Episodes</option></select></label>
            <button type="submit">Search Spotify</button></form>
          <div class="reader-actions"><button type="button" data-devices>Load playback devices</button>
            <label>Playback device <select data-device><option value="">Choose a device</option></select></label></div>
          <div data-spotify-results></div></section>
        <section data-books hidden><p>Import an unencrypted EPUB up to 3 MiB. Text is extracted for safe reading; original layout and DRM are not supported.</p>
          <label>Upload EPUB <input type="file" data-book-upload accept=".epub,application/epub+zip"></label>
          <div class="reader-books-layout"><div data-book-list></div><article data-book></article></div></section></div></div>`;
    const el = selector => host.querySelector(selector);
    async function request(path, method = 'GET', body) {
      const headers = {};
      if (method !== 'GET') {
        headers['Content-Type'] = 'application/json';
        headers['X-CSRF-Token'] = await root.snfxRefreshCsrfToken?.() || root.snfxCsrfToken?.() || '';
      }
      const response = await fetch('/social/api/reader' + path, { method, headers,
        ...(body ? { body: JSON.stringify(body) } : {}), signal: listeners.signal, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw Object.assign(new Error(result.error || 'Reader request failed.'), { status: response.status });
      return result;
    }
    async function enableOffline() {
      if (!root.SNFXReaderOffline || !root.navigator.serviceWorker || !root.indexedDB) {
        throw new Error('Offline reading is not available in this browser.');
      }
      if (!accountScope || accountScope !== root.SNFXAccountScope) throw new Error('The active account changed.');
      const registration = await root.navigator.serviceWorker.register('/reader-offline/sw.js', { scope: '/reader-offline/' });
      const worker = registration.installing || registration.waiting || registration.active;
      if (!worker) throw new Error('The offline reader could not be installed.');
      if (worker.state !== 'activated') await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('The offline reader installation timed out.')), 20000);
        worker.addEventListener('statechange', () => {
          if (worker.state === 'activated') { clearTimeout(timer); resolve(); }
          else if (worker.state === 'redundant') { clearTimeout(timer); reject(new Error('The offline reader installation failed.')); }
        });
      });
      if (listeners.signal.aborted || accountScope !== root.SNFXAccountScope) throw new Error('The active account changed.');
      await root.SNFXReaderOffline.setActive(accountScope);
      if (listeners.signal.aborted || accountScope !== root.SNFXAccountScope) {
        await root.SNFXReaderOffline.clearActiveUnless(root.SNFXAccountScope);
        throw new Error('The active account changed.');
      }
    }
    async function requireOffline() {
      if (!root.SNFXReaderOffline || await root.SNFXReaderOffline.active() !== accountScope
          || accountScope !== root.SNFXAccountScope) throw new Error('Enable offline reading for this account first.');
    }
    async function syncOffline() {
      await requireOffline();
      const pending = await root.SNFXReaderOffline.list(accountScope, 'pending');
      const failures = [];
      let completed = 0, skipped = 0;
      for (let index = 0; index < pending.length; index++) {
        const change = pending[index];
        if (listeners.signal.aborted || accountScope !== root.SNFXAccountScope) throw new Error('The active account changed; sync stopped.');
        const path = change.kind === 'story' ? '/entries/' + encodeURIComponent(change.id) + '/state'
          : '/books/' + encodeURIComponent(change.id) + (change.kind === 'note' ? '/notes' : '/progress');
        try {
          const result = await request(path, 'POST', change.body);
          if (listeners.signal.aborted || accountScope !== root.SNFXAccountScope) throw new Error('The active account changed; sync stopped.');
          await root.SNFXReaderOffline.acknowledge(accountScope, change, result.revision);
          completed++;
        } catch (error) {
          if (listeners.signal.aborted) throw error;
          failures.push(error.message);
          if (!error.status || [401, 403, 429].includes(error.status)) {
            skipped = pending.length - index - 1;
            break;
          }
        }
      }
      if (failures.length) {
        return `${completed} synced; ${failures.length + skipped} retained offline: ${failures.slice(0, 3).join('; ')}`;
      }
      await load();
      return completed ? `${completed} offline changes synced.` : 'No offline changes to sync.';
    }
    async function spotifyRequest(operation, body) {
      const response = await fetch('/api/frost/media/spotify/' + operation, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: listeners.signal,
        headers: { 'Content-Type': 'application/json',
          'X-CSRF-Token': await root.snfxRefreshCsrfToken?.() || root.snfxCsrfToken?.() || '' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Spotify request failed.');
      if (result.provider !== 'spotify' || result.operation !== operation) throw new Error('Invalid Spotify response.');
      return result;
    }
    function stopSpeech() {
      if (!speech) return;
      speech.controller.abort();
      speech.audio?.pause();
      speech = null;
      el('[data-speech-stop]').hidden = true;
    }
    async function readAloud(text) {
      stopSpeech();
      el('[data-podcast-player]').pause();
      if (!root.FrostSpeechChunker || !root.FrostSpeechText) throw new Error('Speech support is unavailable.');
      const clean = root.FrostSpeechText.sanitizeForSpeech(text || '').trim();
      if (!clean) throw new Error('There is no text to read.');
      const chunker = root.FrostSpeechChunker.createSpeechChunker(), chunks = [];
      for (let offset = 0; offset < clean.length; offset += 5000) chunks.push(...chunker.push(clean.slice(offset, offset + 5000)));
      chunks.push(...chunker.flush());
      const session = { controller: new AbortController(), audio: null };
      speech = session;
      el('[data-speech-stop]').hidden = false;
      let provider = '';
      try {
        for (const chunk of chunks) {
          if (session.controller.signal.aborted) return;
          el('[data-status]').textContent = 'Reading aloud…';
          const response = await fetch('/api/ai/tts', {
            method: 'POST', signal: AbortSignal.any([session.controller.signal, AbortSignal.timeout(120000)]), cache: 'no-store',
            headers: { 'Content-Type': 'application/json',
              'X-CSRF-Token': await root.snfxRefreshCsrfToken?.() || root.snfxCsrfToken?.() || '' },
            body: JSON.stringify({ input: chunk, redactInput: true, ...(provider ? { providerPin: provider } : {}) }),
          });
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw new Error(body.error || `Speech failed (${response.status}).`);
          }
          if (!(response.headers.get('content-type') || '').startsWith('audio/')) throw new Error('Speech returned an invalid audio response.');
          if (response.headers.get('X-TTS-Fallback')) el('[data-status]').textContent = 'The configured voice is unavailable; a fallback voice is being used.';
          provider = response.headers.get('X-TTS-Provider') || provider;
          const blob = await response.blob();
          if (session.controller.signal.aborted) return;
          const url = root.URL.createObjectURL(blob);
          try {
            const audio = new root.Audio(url);
            session.audio = audio;
            await new Promise((resolve, reject) => {
              const finish = () => { session.controller.signal.removeEventListener('abort', finish); resolve(); };
              session.controller.signal.addEventListener('abort', finish, { once: true });
              audio.addEventListener('ended', finish, { once: true });
              audio.addEventListener('error', () => reject(new Error('Audio playback failed.')), { once: true });
              audio.play().catch(reject);
            });
          } finally { session.audio = null; root.URL.revokeObjectURL(url); }
        }
        if (!session.controller.signal.aborted) el('[data-status]').textContent = 'Finished reading aloud.';
      } finally {
        if (speech === session) { speech = null; el('[data-speech-stop]').hidden = true; }
      }
    }
    async function saveAudioPosition(item, position) {
      if (!item || item.progressConflict || !Number.isFinite(position) || position < 0) return;
      const save = async () => {
        if (item.progressConflict) return;
        try {
          const result = await request('/entries/' + encodeURIComponent(item.id) + '/audio-progress', 'POST',
            { position: Math.min(position, 604800), revision: item.audio_revision });
          Object.assign(item, result);
          updateEntry(item.id, result);
        } catch (error) {
          if (error.status === 409) item.progressConflict = true;
          throw error;
        }
      };
      const next = audioSave.then(save, save);
      audioSave = next;
      await next;
    }
    function reportAudioError(error) {
      if (!listeners.signal.aborted) el('[data-status]').textContent = error.message || 'Podcast playback failed.';
    }
    async function playPodcast(item) {
      if (!item) throw new Error('Podcast episode is unavailable.');
      stopSpeech();
      const player = el('[data-podcast-player]'), previous = playing, position = player.currentTime;
      playing = null;
      if (!player.paused) { ignoredPauses++; player.pause(); }
      if (previous) await saveAudioPosition(previous, position);
      if (listeners.signal.aborted) return;
      playing = item;
      lastAudioSave = Date.now();
      player.src = '/social/api/reader/entries/' + encodeURIComponent(item.id) + '/audio';
      player.addEventListener('loadedmetadata', () => {
        if (playing !== item || !Number.isFinite(player.duration)) return;
        if (item.audio_position > 0 && item.audio_position < player.duration) player.currentTime = item.audio_position;
      }, { once: true });
      await player.play();
    }
    function render() {
      el('[data-feeds]').innerHTML = feeds.length ? feeds.map(feed =>
        `<div class="reader-feed"><span>${feed.folder ? `<small>${escape(feed.folder)} / </small>` : ''}${escape(feed.title)}</span>
          <button type="button" data-auto="${escape(feed.id)}" aria-label="${feed.auto_refresh ? 'Disable' : 'Enable'} automatic refresh for ${escape(feed.title)}" title="${feed.auto_refresh ? 'Automatic refresh on' : 'Automatic refresh off'}">${feed.auto_refresh ? '⟳' : '○'}</button>
          <button type="button" data-folder="${escape(feed.id)}" aria-label="Move ${escape(feed.title)} to a folder">✎</button>
          <button type="button" data-remove="${escape(feed.id)}" aria-label="Remove ${escape(feed.title)}">×</button>
          ${feed.last_error ? `<small role="status">${escape(feed.last_error)}</small>` : ''}</div>`).join('')
        : '<p class="reader-muted">No feeds yet.</p>';
      let shown = view === 'today' ? edition : entries;
      if (view === 'saved') shown = shown.filter(entry => entry.is_saved);
      if (view === 'watch') shown = shown.filter(entry => {
        try { const feed = new URL(entry.feed_url); return feed.hostname === 'www.youtube.com' && feed.pathname === '/feeds/videos.xml'; }
        catch { return false; }
      });
      if (view === 'watch' && watchLater) shown = shown.filter(entry => entry.is_saved);
      if (view === 'today' && search) {
        const query = search.toLocaleLowerCase();
        shown = shown.filter(entry => (entry.title + ' ' + entry.content).toLocaleLowerCase().includes(query));
      }
      const pages = Math.max(1, Math.ceil(shown.length / 10));
      page = Math.min(page, pages - 1);
      el('[data-heading]').textContent = view === 'today' ? 'Today' : view === 'saved' ? 'Read later'
        : view === 'listen' ? 'Listen' : view === 'watch' ? 'Watch' : view === 'books' ? 'Books' : 'All stories';
      const listening = view === 'listen', readingBooks = view === 'books';
      el('[data-reading]').hidden = listening || readingBooks;
      el('[data-search]').hidden = listening || readingBooks;
      el('[data-reading-actions]').hidden = listening || readingBooks;
      el('[data-listen]').hidden = !listening;
      el('[data-books]').hidden = !readingBooks;
      el('[data-youtube]').hidden = view !== 'watch';
      el('[data-watch-later]').hidden = view !== 'watch';
      el('[data-watch-later]').textContent = watchLater ? 'Show all videos' : 'Show watch later';
      el('[data-watch-later]').setAttribute('aria-pressed', String(watchLater));
      el('[data-spotify-results]').innerHTML = spotifyItems.map(item =>
        `<div class="reader-spotify-item"><div><strong>${escape(item.name)}</strong><p>${escape(item.detail || item.type)}</p></div>
          <button type="button" data-spotify-play="${escape(item.uri)}">Play on device</button></div>`).join('');
      el('[data-podcast-queue]').innerHTML = episodes.length ? episodes.map(item =>
        `<div class="reader-spotify-item"><div><strong>${escape(item.title)}</strong><p>${escape(item.feed_title)}</p></div>
          <button type="button" data-podcast-play="${escape(item.id)}">Play</button>
          <button type="button" data-podcast-remove="${escape(item.id)}">Remove</button></div>`).join('')
        : '<p class="reader-muted">No podcast episodes queued.</p>';
      const device = el('[data-device]');
      const chosenDevice = device.value;
      device.innerHTML = '<option value="">Choose a device</option>' + spotifyDevices.map(item =>
        `<option value="${escape(item.id)}"${item.restricted ? ' disabled' : ''}>${escape(item.name)}</option>`).join('');
      if (spotifyDevices.some(item => item.id === chosenDevice && !item.restricted)) device.value = chosenDevice;
      el('[data-book-list]').innerHTML = books.length ? books.map(row =>
        `<button type="button" class="reader-entry${book?.id === row.id ? ' is-selected' : ''}" data-open-book="${escape(row.id)}">
          <strong>${escape(row.title)}</strong><span>Chapter ${row.chapter + 1}</span></button>`).join('')
        : '<p class="reader-muted">No books yet.</p>';
      el('[data-book]').innerHTML = book ? `<h4>${escape(book.title)}</h4><div class="reader-actions">
        <button type="button" data-book-prev${book.chapter === 0 ? ' disabled' : ''}>Previous chapter</button>
        <span>${book.chapter + 1} / ${book.chapters.length}</span>
        <button type="button" data-book-next${book.chapter >= book.chapters.length - 1 ? ' disabled' : ''}>Next chapter</button>
        <button type="button" data-offline-book>Save offline</button>
        <button type="button" data-speak-book>Read chapter aloud</button>
        <button type="button" data-book-delete>Remove book</button></div>
        <h5>${escape(book.chapters[book.chapter].title)}</h5>
        <div class="reader-copy" data-book-chapter>${escape(book.chapters[book.chapter].text)}</div>
        <label class="reader-progress">Chapter progress <input type="range" min="0" max="100" step="1"
          value="${Math.round(book.progress * 100)}" data-book-progress></label>
        <div class="reader-actions"><button type="button" data-book-note="bookmark">Bookmark</button>
          <button type="button" data-book-note="highlight">Highlight selected text</button></div>
        <h5>Bookmarks and highlights</h5><div data-book-notes>${book.notes.map(note =>
          `<div class="reader-book-note"><button type="button" data-open-note="${escape(note.id)}">Chapter ${note.chapter + 1}${note.quote ? ': ' + escape(note.quote) : ' · Bookmark'}</button>
            <button type="button" data-delete-note="${escape(note.id)}" aria-label="Remove bookmark or highlight">×</button></div>`).join('')}</div>`
        : '<p class="reader-muted">Choose a book to read.</p>';
      for (const button of host.querySelectorAll('[data-view]')) {
        button.setAttribute('aria-current', button.dataset.view === view ? 'page' : 'false');
      }
      el('[data-entries]').innerHTML = shown.length ? shown.slice(page * 10, page * 10 + 10).map(entry =>
        `<button type="button" class="reader-entry${entry.id === selected ? ' is-selected' : ''}" data-entry="${escape(entry.id)}">
          <span>${escape(entry.feed_title)}${entry.is_read ? '' : ' · New'}</span><strong>${escape(entry.title)}</strong></button>`).join('')
        : '<div class="reader-empty"><strong>A little room to read.</strong><p>No stories in this view. Add a feed or refresh today’s edition.</p></div>';
      el('[data-page]').textContent = `Page ${page + 1} of ${pages}`;
      el('[data-previous]').disabled = page === 0;
      el('[data-next]').disabled = page >= pages - 1;
      const story = [...entries, ...edition].find(entry => entry.id === selected);
      const ai = aiResult && (aiResult.id === selected || aiResult.id === 'edition')
        ? `<section class="reader-ai"><strong>AI-generated ${escape(aiResult.label)}</strong>
          <p>Model: ${escape(aiResult.model)}${aiResult.truncated ? ' · Input was shortened' : ''}</p>
          <div class="reader-copy">${escape(aiResult.text)}</div></section>` : '';
      const related = relatedResult?.id === selected ? `<section class="reader-ai"><strong>Related story suggestions</strong>
        <p>Closest among up to ten recent stories, using ${escape(relatedResult.model)}. Suggestions may be unrelated.</p>
        ${relatedResult.stories.length ? relatedResult.stories.map(item =>
          `<button type="button" class="reader-entry" data-entry="${escape(item.id)}"><span>${escape(item.feed_title)}</span><strong>${escape(item.title)}</strong></button>`).join('')
          : '<p>No other recent stories.</p>'}</section>` : '';
      const video = story ? youtubeId(story.url) : '';
      el('[data-story]').innerHTML = story ? `<span class="reader-eyebrow">${escape(story.feed_title)}</span>
        <h4>${escape(story.title)}</h4><div class="reader-actions">
          <button type="button" data-save="${escape(story.id)}">${story.is_saved ? (video ? 'Remove from watch later' : 'Remove from read later') : (video ? 'Save for watch later' : 'Save for later')}</button>
          <button type="button" data-offline-story>Save offline</button>
          <button type="button" data-speak-story>Read aloud</button>
          ${story.audio_url ? `<button type="button" data-podcast-enqueue="${escape(story.id)}">Add podcast to queue</button>` : ''}
          <button type="button" data-related>Find related stories</button>
          ${story.url ? '<button type="button" data-full-text>Fetch publisher text</button>' : ''}
          <button type="button" data-ai="summarize">Summarize</button>
          <label>Translate to <select data-language><option value="en">English</option><option value="nl">Dutch</option>
            <option value="fr">French</option><option value="de">German</option><option value="es">Spanish</option></select></label>
          <button type="button" data-ai="translate">Translate</button>
        </div>${video ? `<button type="button" data-watch-play="${video}">Load YouTube player</button><div data-video></div>` : ''}
        ${ai}${related}${story.full_content ? '<p class="reader-muted">Text fetched from the publisher.</p>' : ''}
        <div class="reader-copy">${escape(story.full_content || story.content || 'This feed does not include article text.')}</div>
        <label class="reader-progress">${video ? 'Video progress (set manually)' : 'Reading progress'} <input type="range" min="0" max="100" step="1"
          value="${Math.round((story.progress || 0) * 100)}" data-progress="${escape(story.id)}"></label>
        ${story.url ? `<a href="${escape(story.url)}" target="_blank" rel="noopener noreferrer">Read the original ↗</a>` : ''}`
        : ai || '<p>Choose a story to start reading.</p>';
    }
    async function load() {
      const [feedResult, entryResult, editionResult, bookResult, podcastResult] = await Promise.all([
        request('/feeds'), request('/entries' + (search ? '?search=' + encodeURIComponent(search) : '')),
        request('/edition'), request('/books'), request('/podcasts/queue')]);
      feeds = feedResult.feeds; entries = entryResult.entries; edition = editionResult.entries; books = bookResult.books;
      episodes = podcastResult.episodes;
      el('[data-refresh-status]').textContent = feedResult.refresh?.available ? ''
        : feedResult.refresh?.error || 'Automatic refresh is unavailable.';
      render();
    }
    async function saveBookProgress(chapter, progress) {
      const result = await request('/books/' + encodeURIComponent(book.id) + '/progress', 'POST',
        { chapter, progress, revision: book.revision });
      Object.assign(book, result);
      books = (await request('/books')).books;
      render();
    }
    function updateEntry(id, changes) {
      for (const entry of [...entries, ...edition]) if (entry.id === id) Object.assign(entry, changes);
    }
    async function act(work) {
      if (busy) { el('[data-status]').textContent = 'Another Reader operation is still in progress.'; return; }
      busy = true;
      el('[data-status]').textContent = 'Working…';
      try { el('[data-status]').textContent = await work() || ''; }
      catch (error) { if (!listeners.signal.aborted) el('[data-status]').textContent = error.message; }
      finally { busy = false; }
    }
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-add]')) return;
      event.preventDefault();
      void act(async () => {
        await request('/feeds', 'POST', { url: el('#reader-url').value, folder: el('#reader-folder').value });
        el('#reader-url').value = '';
        await load();
      });
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-search]')) return;
      event.preventDefault();
      search = el('#reader-search').value.trim();
      page = 0;
      void act(load);
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-spotify-search]')) return;
      event.preventDefault();
      void act(async () => {
        const type = el('[data-spotify-type]').value;
        const query = el('[data-spotify-query]').value.trim();
        const result = await spotifyRequest('search', { type, query, offset: 0 });
        if (!Array.isArray(result.items)) throw new Error('Invalid Spotify results.');
        spotifyItems = result.items;
        render();
        return result.unavailableCount ? `${result.unavailableCount} unavailable results skipped.` : '';
      });
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-youtube]')) return;
      event.preventDefault();
      void act(async () => {
        const channel = el('[data-channel]').value.trim();
        if (!/^UC[A-Za-z0-9_-]{22}$/.test(channel)) throw new Error('Enter a valid YouTube channel ID starting with UC.');
        await request('/feeds', 'POST', { url: 'https://www.youtube.com/feeds/videos.xml?channel_id=' + channel, folder: 'YouTube' });
        el('[data-channel]').value = '';
        await load();
      });
    }, { signal: listeners.signal });
    host.addEventListener('change', event => {
      if (event.target.matches('[data-progress]')) {
        const id = event.target.dataset.progress;
        const progress = Number(event.target.value) / 100;
        void act(async () => {
          const result = await request('/entries/' + encodeURIComponent(id) + '/state', 'POST', { progress });
          updateEntry(id, { progress, revision: result.revision });
          render();
        });
      }
      if (event.target.matches('[data-book-progress]') && book) {
        const progress = Number(event.target.value) / 100;
        void act(() => saveBookProgress(book.chapter, progress));
      }
      if (event.target.matches('[data-book-upload]') && event.target.files?.[0]) {
        const file = event.target.files[0];
        void act(async () => {
          if (file.size > 3 * 1024 * 1024) throw new Error('EPUB file is larger than 3 MiB.');
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = '';
          for (let offset = 0; offset < bytes.length; offset += 32768) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
          }
          const added = await request('/books', 'POST', { epub: root.btoa(binary) });
          event.target.value = '';
          books = (await request('/books')).books;
          book = await request('/books/' + encodeURIComponent(added.id));
          render();
        });
      }
      if (event.target.matches('#reader-opml') && event.target.files?.[0]) {
        const file = event.target.files[0];
        void act(async () => {
          if (file.size > 256 * 1024) throw new Error('OPML file is too large.');
          const parsed = await request('/opml/parse', 'POST', { opml: await file.text() });
          const failures = [];
          for (const feed of parsed.feeds) {
            try { await request('/feeds', 'POST', feed); }
            catch (error) { failures.push(`${feed.url}: ${error.message}`); }
          }
          event.target.value = '';
          await load();
          if (failures.length) throw new Error(`${parsed.feeds.length - failures.length} imported; ${failures.length} failed: ${failures.slice(0, 3).join('; ')}`);
          return `${parsed.feeds.length} feeds imported.`;
        });
      }
    }, { signal: listeners.signal });
    host.addEventListener('click', event => {
      const remove = event.target.closest('[data-remove]');
      const item = event.target.closest('[data-entry]');
      const folder = event.target.closest('[data-folder]');
      const auto = event.target.closest('[data-auto]');
      const save = event.target.closest('[data-save]');
      const viewButton = event.target.closest('[data-view]');
      const aiButton = event.target.closest('[data-ai]');
      const play = event.target.closest('[data-spotify-play]');
      const videoButton = event.target.closest('[data-watch-play]');
      const openBook = event.target.closest('[data-open-book]');
      const openNote = event.target.closest('[data-open-note]');
      const deleteNote = event.target.closest('[data-delete-note]');
      const bookNote = event.target.closest('[data-book-note]');
      const enqueue = event.target.closest('[data-podcast-enqueue]');
      const podcastPlay = event.target.closest('[data-podcast-play]');
      const podcastRemove = event.target.closest('[data-podcast-remove]');
      if (enqueue) void act(async () => {
        await request('/podcasts/queue', 'POST', { id: enqueue.dataset.podcastEnqueue });
        episodes = (await request('/podcasts/queue')).episodes;
        render();
        return 'Podcast added to the queue.';
      });
      if (podcastPlay) void act(() => playPodcast(episodes.find(row => row.id === podcastPlay.dataset.podcastPlay)));
      if (podcastRemove) void act(async () => {
        const id = podcastRemove.dataset.podcastRemove;
        if (playing?.id === id) {
          const player = el('[data-podcast-player]'), previous = playing;
          playing = null;
          if (!player.paused) { ignoredPauses++; player.pause(); }
          await saveAudioPosition(previous, player.currentTime);
          player.removeAttribute('src'); player.load();
        }
        await request('/podcasts/queue/' + encodeURIComponent(id), 'DELETE');
        episodes = (await request('/podcasts/queue')).episodes;
        render();
      });
      if (event.target.closest('[data-speech-stop]')) { stopSpeech(); el('[data-status]').textContent = 'Stopped reading aloud.'; }
      if (event.target.closest('[data-speak-story], [data-speak-book]')) {
        const story = [...entries, ...edition].find(row => row.id === selected);
        const text = event.target.closest('[data-speak-book]') ? book?.chapters[book.chapter]?.text : story?.full_content || story?.content;
        void readAloud(text).catch(error => {
          if (error.name !== 'AbortError' && !listeners.signal.aborted) {
            el('[data-status]').textContent = error.name === 'TimeoutError' ? 'Speech timed out; it was not retried.' : error.message;
          }
        });
      }
      if (viewButton || item || openBook || event.target.closest('[data-book-prev], [data-book-next], [data-book-delete]')) stopSpeech();
      if (event.target.closest('[data-offline-enable]')) void act(async () => {
        if (!root.confirm('Offline copies are stored on this browser and can be read by anyone using this profile. Continue?')) return;
        await enableOffline();
        return 'Offline reading enabled. Save individual stories or books to use it.';
      });
      if (event.target.closest('[data-offline-sync]')) void act(syncOffline);
      if (event.target.closest('[data-offline-story]')) void act(async () => {
        await requireOffline();
        const story = [...entries, ...edition].find(row => row.id === selected);
        if (!story) throw new Error('Choose a story first.');
        await root.SNFXReaderOffline.save(accountScope, 'story', { ...story, content: story.full_content || story.content });
        return 'Story saved for offline reading.';
      });
      if (event.target.closest('[data-offline-book]')) void act(async () => {
        await requireOffline();
        if (!book) throw new Error('Choose a book first.');
        await root.SNFXReaderOffline.save(accountScope, 'book', book);
        return 'Book saved for offline reading.';
      });
      if (viewButton) { view = viewButton.dataset.view; page = 0; render(); }
      if (event.target.closest('[data-watch-later]')) { watchLater = !watchLater; page = 0; render(); }
      if (event.target.closest('[data-previous]')) { page--; render(); }
      if (event.target.closest('[data-next]')) { page++; render(); }
      if (openBook) void act(async () => {
        book = await request('/books/' + encodeURIComponent(openBook.dataset.openBook));
        render();
      });
      if (event.target.closest('[data-book-prev]') && book?.chapter > 0) void act(() => saveBookProgress(book.chapter - 1, 0));
      if (event.target.closest('[data-book-next]') && book && book.chapter < book.chapters.length - 1) {
        void act(() => saveBookProgress(book.chapter + 1, 0));
      }
      if (event.target.closest('[data-book-delete]') && book) void act(async () => {
        if (!root.confirm('Remove this book and its bookmarks and highlights?')) return;
        await request('/books/' + encodeURIComponent(book.id), 'DELETE');
        book = null;
        books = (await request('/books')).books;
        render();
      });
      if (bookNote && book) {
        const selection = root.getSelection();
        const chapter = el('[data-book-chapter]');
        const quote = bookNote.dataset.bookNote === 'highlight' && selection
          && chapter.contains(selection.anchorNode) && chapter.contains(selection.focusNode) ? selection.toString().trim() : '';
        void act(async () => {
          if (bookNote.dataset.bookNote === 'highlight' && !quote) throw new Error('Select text in this chapter first.');
          const note = await request('/books/' + encodeURIComponent(book.id) + '/notes', 'POST',
            { chapter: book.chapter, progress: book.progress, quote });
          book.notes.push(note);
          render();
        });
      }
      if (openNote && book) void act(async () => {
        const note = book.notes.find(item => item.id === openNote.dataset.openNote);
        if (note) await saveBookProgress(note.chapter, note.progress);
      });
      if (deleteNote && book) void act(async () => {
        await request('/books/' + encodeURIComponent(book.id) + '/notes/' + encodeURIComponent(deleteNote.dataset.deleteNote), 'DELETE');
        book.notes = book.notes.filter(item => item.id !== deleteNote.dataset.deleteNote);
        render();
      });
      if (event.target.closest('[data-devices]')) void act(async () => {
        const result = await spotifyRequest('snapshot', {});
        if (!Array.isArray(result.devices)) throw new Error('Invalid Spotify device list.');
        spotifyDevices = result.devices;
        render();
        if (result.selectedDeviceId) el('[data-device]').value = result.selectedDeviceId;
        if (!spotifyDevices.length) return 'No playback devices are available.';
      });
      if (play) void act(async () => {
        const deviceId = el('[data-device]').value;
        if (!deviceId) throw new Error('Choose a playback device first.');
        const result = await spotifyRequest('control', { action: 'play', deviceId, uri: play.dataset.spotifyPlay });
        if (result.accepted !== true) throw new Error('Spotify did not confirm the playback request.');
        return 'Playback requested on the selected device.';
      });
      if (videoButton) {
        const id = videoButton.dataset.watchPlay;
        if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return;
        const frame = document.createElement('iframe');
        frame.src = 'https://www.youtube-nocookie.com/embed/' + id;
        frame.title = 'YouTube video';
        frame.referrerPolicy = 'no-referrer';
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
        frame.setAttribute('allow', 'encrypted-media; picture-in-picture');
        frame.allowFullscreen = true;
        el('[data-video]').replaceChildren(frame);
        videoButton.hidden = true;
      }
      if (folder) void act(async () => {
        const feed = feeds.find(row => row.id === folder.dataset.folder);
        const next = root.prompt('Folder name (leave empty for no folder):', feed?.folder || '');
        if (next === null) return;
        await request('/feeds/' + encodeURIComponent(folder.dataset.folder), 'PATCH', { folder: next });
        await load();
      });
      if (auto) void act(async () => {
        const feed = feeds.find(row => row.id === auto.dataset.auto);
        await request('/feeds/' + encodeURIComponent(feed.id), 'PATCH', { autoRefresh: !feed.auto_refresh });
        await load();
      });
      if (save) void act(async () => {
        const story = [...entries, ...edition].find(row => row.id === save.dataset.save);
        const saved = !story.is_saved;
        const result = await request('/entries/' + encodeURIComponent(story.id) + '/state', 'POST', { saved });
        updateEntry(story.id, { is_saved: saved, revision: result.revision });
        render();
      });
      if (aiButton) void act(async () => {
        const action = aiButton.dataset.ai;
        const result = await request('/entries/' + encodeURIComponent(selected) + '/ai', 'POST',
          { action, ...(action === 'translate' ? { language: el('[data-language]').value } : {}) });
        aiResult = { ...result, id: selected, label: action === 'summarize' ? 'summary' : 'translation' };
        render();
      });
      if (event.target.closest('[data-related]')) void act(async () => {
        const id = selected;
        const result = await request('/entries/' + encodeURIComponent(id) + '/related', 'POST');
        relatedResult = { ...result, id };
        render();
      });
      if (event.target.closest('[data-full-text]')) void act(async () => {
        const id = selected;
        const result = await request('/entries/' + encodeURIComponent(id) + '/full-text', 'POST');
        updateEntry(id, { full_content: result.content });
        render();
        return 'Publisher text fetched.';
      });
      if (remove) void act(async () => {
        if (!root.confirm('Remove this feed and its saved stories?')) return;
        await request('/feeds/' + encodeURIComponent(remove.dataset.remove), 'DELETE');
        selected = null;
        await load();
      });
      if (item) void act(async () => {
        selected = item.dataset.entry;
        aiResult = null;
        relatedResult = null;
        if (![...entries, ...edition].some(row => row.id === selected)) {
          search = '';
          el('#reader-search').value = '';
          entries = (await request('/entries')).entries;
        }
        render();
        const result = await request('/entries/' + encodeURIComponent(selected) + '/read', 'POST', { read: true });
        updateEntry(selected, { is_read: true, revision: result.revision });
        render();
      });
      if (event.target.closest('[data-digest]')) void act(async () => {
        const result = await request('/edition/digest', 'POST');
        selected = null;
        aiResult = { ...result, id: 'edition', label: `digest of ${result.stories} stories` };
        render();
      });
      if (event.target.closest('[data-edition-refresh]')) void act(async () => {
        edition = (await request('/edition/refresh', 'POST')).entries;
        view = 'today'; page = 0;
        render();
      });
      if (event.target.closest('[data-refresh]')) void act(async () => {
        const failures = [];
        for (const feed of feeds) {
          try { await request('/feeds', 'POST', { url: feed.url }); }
          catch (error) { failures.push(`${feed.title}: ${error.message}`); }
        }
        await load();
        if (failures.length) throw new Error(`${failures.length} feed refreshes failed: ${failures.slice(0, 3).join('; ')}`);
      });
    }, { signal: listeners.signal });
    document.addEventListener('snfx-auth', event => {
      if (!event.detail.authenticated || event.detail.accountScope !== accountScope) {
        mounted?.stop(); mounted = null;
      }
    }, { signal: listeners.signal });
    const player = el('[data-podcast-player]');
    player.addEventListener('timeupdate', () => {
      if (playing && Date.now() - lastAudioSave >= 15000) {
        lastAudioSave = Date.now();
        void saveAudioPosition(playing, player.currentTime).catch(reportAudioError);
      }
    }, { signal: listeners.signal });
    player.addEventListener('pause', () => {
      if (ignoredPauses) { ignoredPauses--; return; }
      if (playing && !player.ended) void saveAudioPosition(playing, player.currentTime).catch(reportAudioError);
    }, { signal: listeners.signal });
    player.addEventListener('ended', () => {
      const finished = playing;
      if (!finished) return;
      void (async () => {
        await saveAudioPosition(finished, player.currentTime);
        if (playing !== finished) return;
        await request('/podcasts/queue/' + encodeURIComponent(finished.id), 'DELETE');
        episodes = (await request('/podcasts/queue')).episodes;
        if (playing !== finished) return;
        playing = null;
        render();
        if (episodes[0]) await playPodcast(episodes[0]);
      })().catch(reportAudioError);
    }, { signal: listeners.signal });
    player.addEventListener('error', () => {
      if (playing && !listeners.signal.aborted) el('[data-status]').textContent = 'Podcast playback failed.';
    }, { signal: listeners.signal });
    mounted = { host, stop() { stopSpeech(); player.pause(); listeners.abort(); host.replaceChildren(); } };
    void act(load);
  }
  root.SNFXSocialReader = { mount, stop() { mounted?.stop(); mounted = null; } };
})(window);
