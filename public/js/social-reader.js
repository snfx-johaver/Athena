(function (root) {
  'use strict';
  let mounted;
  const PAGE_SIZE = 3;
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
    let view = 'today', page = 0, search = '', watchLater = false, aiResult = null, relatedResult = null, speech = null;
    let music = null, musicLoading = null;
    let visibleEntries = [], position = { kind: 'page', index: 0, count: 0 };
    const failedImages = new Set();
    let playing = null, audioSave = Promise.resolve(), lastAudioSave = 0, ignoredPauses = 0;
    host.innerHTML = `<div class="reader-frame">
      <aside class="reader-pane"><details class="reader-menu" data-reader-menu><summary>Reader menu &amp; feeds</summary>
        <div class="reader-brand">Reader <span>your quiet corner</span></div>
        <nav class="reader-nav" aria-label="Reader views">
          <button type="button" data-view="today">Today</button><button type="button" data-view="all">All stories</button>
          <button type="button" data-view="saved">Read later</button><button type="button" data-view="listen">Listen</button>
          <button type="button" data-view="watch">Watch</button><button type="button" data-view="books">Books</button></nav>
        <div class="reader-pane-label">YOUR FEEDS</div><p data-refresh-status role="status"></p><div data-feeds></div>
        <form data-add><label for="reader-url">Add a feed</label><input id="reader-url" type="url" placeholder="Feed URL" required>
          <label for="reader-folder">Folder (optional)</label><input id="reader-folder" maxlength="80">
          <button type="submit">Add feed</button></form>
        <div class="reader-import"><label for="reader-opml">Import OPML</label>
          <input id="reader-opml" type="file" accept=".opml,.xml,text/xml,application/xml">
          <a href="/social/api/reader/opml">Export OPML</a></div>
        <div class="reader-import"><button type="button" data-offline-enable>Enable offline reading</button>
          <button type="button" data-offline-sync>Sync offline changes</button>
          <a href="/reader-offline/index.html">Open offline reader</a>
          <p>Saved copies are accessible to anyone using this browser profile.</p></div></details></aside>
      <div class="reader-stage"><header class="reader-bar"><div><span class="reader-eyebrow">YOUR READING</span>
        <h3 data-heading>Today</h3></div><div class="reader-actions" data-reading-actions><button type="button" data-digest>AI digest</button>
          <button type="button" data-edition-refresh>Refresh today</button>
          <button type="button" data-refresh>Refresh feeds</button></div>
          <button type="button" data-listen-refresh hidden>Refresh listening</button>
          <button type="button" data-speech-stop hidden>Stop reading aloud</button></header>
        <form class="reader-search" data-search><label for="reader-search">Search stories</label>
          <input id="reader-search" type="search" maxlength="200"><button type="submit">Search</button></form>
        <form class="reader-search" data-youtube hidden><label>YouTube channel ID
          <input type="text" data-channel placeholder="UC…" maxlength="24" required></label><button type="submit">Subscribe</button></form>
        <button type="button" data-watch-later hidden>Show watch later</button>
        <p data-status role="status" aria-live="polite"></p><div class="reader-layout" data-reading>
        <div class="reader-list" data-entries></div><article class="reader-story" data-story hidden></article></div>
        <section data-listen hidden><div class="reader-music" data-music></div><h4>Reader feed episode queue</h4>
          <p>Audio from your subscribed feeds plays in this browser. This is separate from your Spotify queue. Playback position is saved while listening.</p>
          <audio controls preload="none" data-podcast-player></audio><div data-podcast-queue></div>
          <p>Spotify downloads are not available here.</p></section>
        <section data-books hidden><p>Import an unencrypted EPUB up to 3 MiB. Text is extracted for safe reading; original layout and DRM are not supported.</p>
          <label>Upload EPUB <input type="file" data-book-upload accept=".epub,application/epub+zip"></label>
          <div class="reader-books-layout"><div data-book-list></div><article data-book></article></div></section>
        <nav class="reader-position" data-position hidden aria-label="Reader position">
          <button type="button" data-position-step="-1" aria-label="Previous page">&lsaquo;</button>
          <span class="reader-position-label" data-position-label aria-live="polite" aria-atomic="true"></span>
          <div class="reader-position-track" data-position-track></div>
          <button type="button" data-position-step="1" aria-label="Next page">&rsaquo;</button>
        </nav></div></div>`;
    const el = selector => host.querySelector(selector);
    const mobile = root.matchMedia?.('(max-width: 760px)');
    let pageSize = mobile?.matches ? 1 : PAGE_SIZE;
    const syncMenu = () => {
      el('[data-reader-menu]').open = !mobile?.matches;
      const size = mobile?.matches ? 1 : PAGE_SIZE;
      if (size === pageSize) return;
      page = Math.floor(page * pageSize / size);
      pageSize = size;
      render();
      el('[data-reading]').scrollTop = 0;
    };
    syncMenu();
    mobile?.addEventListener('change', syncMenu, { signal: listeners.signal });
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
      const registration = await root.navigator.serviceWorker.register('/reader-offline/sw.js?v=1', { scope: '/reader-offline/' });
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
    async function ensureMusic() {
      if (!music && !musicLoading) musicLoading = (async () => {
        const { createMediaWidget } = await import('/js/frost/mediaWidgets.js?v=10');
        if (listeners.signal.aborted) return;
        music = createMediaWidget('spotify', { reader: true });
        el('[data-music]').replaceChildren(music.element);
      })();
      try {
        await musicLoading;
        if (!listeners.signal.aborted && view === 'listen') music?.start();
      } finally { musicLoading = null; }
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
    function artwork(entry, lead = false) {
      if (!entry.has_image) return '';
      if (failedImages.has(entry.id)) return '<span class="reader-artwork"><span class="reader-image-error">Image unavailable</span></span>';
      return `<span class="reader-artwork"><img src="/social/api/reader/entries/${encodeURIComponent(entry.id)}/image"
        data-artwork="${escape(entry.id)}" alt="" loading="${lead ? 'eager' : 'lazy'}" decoding="async" draggable="false">
        <span class="reader-image-error" hidden>Image unavailable</span></span>`;
    }
    function renderPosition(items, kind, index) {
      const focusedIndex = document.activeElement?.dataset.positionIndex;
      position = { kind, index, count: items.length };
      el('[data-position]').hidden = !items.length;
      el('[data-position-label]').textContent = `${kind === 'chapter' ? 'Chapter' : kind === 'story' ? 'Story' : 'Page'} ${index + 1} of ${items.length}`;
      el('[data-position-track]').innerHTML = items.map((item, i) =>
        `<button type="button" class="reader-position-stop" data-position-index="${i}"
          aria-label="${escape(`${kind} ${i + 1}: ${item}`)}"${i === index ? ' aria-current="step"' : ''}>
          <span class="reader-position-line" aria-hidden="true"></span><span>${escape(item)}</span></button>`).join('');
      for (const step of host.querySelectorAll('[data-position-step]')) {
        const previous = Number(step.dataset.positionStep) < 0;
        step.disabled = previous ? index <= 0 : index >= items.length - 1;
        step.setAttribute('aria-label', `${previous ? 'Previous' : 'Next'} ${kind}`);
      }
      const track = el('[data-position-track]'), current = track.children[index];
      if (current) track.scrollLeft = Math.max(0, current.offsetLeft - track.offsetLeft - track.clientWidth / 2 + current.clientWidth / 2);
      if (focusedIndex !== undefined) track.children[index]?.focus({ preventScroll: true });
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
      visibleEntries = shown;
      const pages = Math.max(1, Math.ceil(shown.length / pageSize));
      page = Math.max(0, Math.min(page, pages - 1));
      el('[data-heading]').textContent = view === 'today' ? 'Today' : view === 'saved' ? 'Read later'
        : view === 'listen' ? 'Listen' : view === 'watch' ? 'Watch' : view === 'books' ? 'Books' : 'All stories';
      const listening = view === 'listen', readingBooks = view === 'books';
      el('[data-reading]').hidden = listening || readingBooks;
      el('[data-search]').hidden = listening || readingBooks;
      el('[data-reading-actions]').hidden = listening || readingBooks;
      el('[data-listen]').hidden = !listening;
      el('[data-listen-refresh]').hidden = !listening;
      el('[data-books]').hidden = !readingBooks;
      el('[data-youtube]').hidden = view !== 'watch';
      el('[data-watch-later]').hidden = view !== 'watch';
      el('[data-watch-later]').textContent = watchLater ? 'Show all videos' : 'Show watch later';
      el('[data-watch-later]').setAttribute('aria-pressed', String(watchLater));
      el('[data-podcast-queue]').innerHTML = episodes.length ? episodes.map(item =>
        `<div class="reader-spotify-item"><div><strong>${escape(item.title)}</strong><p>${escape(item.feed_title)}</p></div>
          <button type="button" data-podcast-play="${escape(item.id)}">Play</button>
          <button type="button" data-podcast-remove="${escape(item.id)}">Remove</button></div>`).join('')
        : '<p class="reader-muted">No podcast episodes queued.</p>';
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
      const story = [...entries, ...edition].find(entry => entry.id === selected);
      el('[data-entries]').innerHTML = story ? '' : shown.length ? shown.slice(page * pageSize, page * pageSize + pageSize).map((entry, index) =>
        `<button type="button" class="reader-entry reader-headline${index === 0 && page === 0 ? ' reader-cover' : ''}${entry.id === selected ? ' is-selected' : ''}" data-entry="${escape(entry.id)}">
          ${artwork(entry, index === 0)}<span class="reader-headline-copy"><span class="reader-eyebrow">${escape(entry.feed_title)}${entry.is_read ? '' : ' · New'}</span>
          <strong>${escape(entry.title)}</strong><span class="reader-excerpt">${escape(entry.content.slice(0, 180))}${entry.content.length > 180 ? '...' : ''}</span></span></button>`).join('')
        : '<div class="reader-empty"><strong>A little room to read.</strong><p>No stories in this view. Add a feed or refresh today’s edition.</p></div>';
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
      el('[data-story]').innerHTML = story ? `<button type="button" data-back-headlines>Back to headlines</button>
        ${artwork(story, true)}<span class="reader-eyebrow">${escape(story.feed_title)}</span>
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
      el('[data-story]').hidden = !story && !ai;
      el('[data-entries]').hidden = Boolean(story);
      el('[data-reading]').classList.toggle('has-story', Boolean(story));
      if (listening || (readingBooks && !book)) renderPosition([], 'page', 0);
      else if (readingBooks) renderPosition(book.chapters.map(chapter => chapter.title), 'chapter', book.chapter);
      else if (story) {
        const index = shown.findIndex(entry => entry.id === selected);
        renderPosition(index < 0 ? [] : shown.map(entry => entry.folder || entry.feed_title), 'story', index);
      } else {
        renderPosition(shown.length ? Array.from({ length: pages }, (_, i) =>
          i === 0 ? 'Headlines' : [...new Set(shown.slice(i * pageSize, (i + 1) * pageSize)
            .map(entry => entry.folder || entry.feed_title))].join(' / ')) : [], 'page', page);
      }
    }
    async function openEntry(id) {
      stopSpeech();
      selected = id;
      aiResult = null;
      relatedResult = null;
      if (![...entries, ...edition].some(row => row.id === id)) {
        search = '';
        el('#reader-search').value = '';
        entries = (await request('/entries')).entries;
      }
      const index = visibleEntries.findIndex(entry => entry.id === id);
      if (index >= 0) page = Math.floor(index / pageSize);
      render();
      el('[data-reading]').scrollTop = 0;
      const result = await request('/entries/' + encodeURIComponent(id) + '/read', 'POST', { read: true });
      updateEntry(id, { is_read: true, revision: result.revision });
    }
    function navigate(index) {
      if (!Number.isInteger(index) || index < 0 || index >= position.count || index === position.index) return;
      if (busy) { el('[data-status]').textContent = 'Another Reader operation is still in progress.'; return; }
      stopSpeech();
      if (position.kind === 'chapter') void act(() => saveBookProgress(index, 0));
      else if (position.kind === 'story') void act(() => openEntry(visibleEntries[index].id));
      else { page = index; render(); el('[data-reading]').scrollTop = 0; }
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
      const chapterChanged = chapter !== book.chapter;
      const result = await request('/books/' + encodeURIComponent(book.id) + '/progress', 'POST',
        { chapter, progress, revision: book.revision });
      Object.assign(book, result);
      books = (await request('/books')).books;
      render();
      if (chapterChanged) el('[data-books]').scrollTop = 0;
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
    host.addEventListener('error', event => {
      const image = event.target;
      if (!image.matches?.('[data-artwork]')) return;
      failedImages.add(image.dataset.artwork);
      image.hidden = true;
      image.parentElement.querySelector('.reader-image-error').hidden = false;
    }, { capture: true, signal: listeners.signal });
    let gesture = null, suppressClickUntil = 0;
    host.addEventListener('pointerdown', event => {
      gesture = null;
      suppressClickUntil = 0;
      if (!event.isPrimary || !['touch', 'pen'].includes(event.pointerType) || busy) return;
      const zone = event.target.closest('[data-entries], [data-story], [data-book-chapter]');
      if (!zone || event.target.closest('a, input, select, textarea, audio, video, iframe, [contenteditable="true"], button:not([data-entry])')) return;
      if (root.getSelection()?.toString()) return;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now(), zone };
    }, { passive: true, signal: listeners.signal });
    host.addEventListener('pointermove', event => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const dx = Math.abs(event.clientX - gesture.x), dy = Math.abs(event.clientY - gesture.y);
      if (dy > 20 && dy > dx) gesture = null;
    }, { passive: true, signal: listeners.signal });
    host.addEventListener('pointercancel', () => { gesture = null; }, { passive: true, signal: listeners.signal });
    host.addEventListener('pointerup', event => {
      const start = gesture;
      gesture = null;
      if (!start || event.pointerId !== start.id || !start.zone.contains(event.target) || root.getSelection()?.toString()) return;
      const dx = event.clientX - start.x, dy = Math.abs(event.clientY - start.y);
      if (performance.now() - start.at > 800 || Math.abs(dx) < 70 || Math.abs(dx) < dy * 1.5) return;
      suppressClickUntil = performance.now() + 400;
      navigate(position.index + (dx < 0 ? 1 : -1));
    }, { passive: true, signal: listeners.signal });
    host.addEventListener('click', event => {
      if (performance.now() >= suppressClickUntil || event.detail === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { capture: true, signal: listeners.signal });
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
      if (!event.target.matches('[data-youtube]')) return;
      event.preventDefault();
      void act(async () => {
        const channel = el('[data-channel]').value.trim();
        if (!/^UC[A-Za-z0-9_-]{22}$/.test(channel)) throw new Error('Enter a valid YouTube channel ID starting with UC.');
        await request('/feeds', 'POST', { youtubeChannel: channel, folder: 'YouTube' });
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
      if (viewButton) {
        view = viewButton.dataset.view; page = 0; selected = null; aiResult = null; render();
        el('[data-reading]').scrollTop = 0;
        if (mobile?.matches) el('[data-reader-menu]').open = false;
        if (view === 'listen') void ensureMusic().catch(error => {
          if (!listeners.signal.aborted) el('[data-status]').textContent = 'Music controls unavailable: ' + error.message;
        });
        else music?.stop();
      }
      if (event.target.closest('[data-listen-refresh]')) void act(async () => {
        await load();
        await ensureMusic();
        await music?.refresh();
      });
      if (event.target.closest('[data-watch-later]')) { watchLater = !watchLater; page = 0; render(); }
      const positionStep = event.target.closest('[data-position-step]');
      const positionIndex = event.target.closest('[data-position-index]');
      if (positionStep) navigate(position.index + Number(positionStep.dataset.positionStep));
      if (positionIndex) navigate(Number(positionIndex.dataset.positionIndex));
      if (event.target.closest('[data-back-headlines]')) {
        stopSpeech(); selected = null; aiResult = null; render(); el('[data-reading]').scrollTop = 0;
      }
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
      if (item) void act(() => openEntry(item.dataset.entry));
      if (event.target.closest('[data-digest]')) void act(async () => {
        const result = await request('/edition/digest', 'POST');
        selected = null;
        aiResult = { ...result, id: 'edition', label: `digest of ${result.stories} stories` };
        render();
      });
      if (event.target.closest('[data-edition-refresh]')) void act(async () => {
        edition = (await request('/edition/refresh', 'POST')).entries;
        failedImages.clear();
        view = 'today'; page = 0;
        render();
      });
      if (event.target.closest('[data-refresh]')) void act(async () => {
        const failures = [];
        for (const feed of feeds) {
          try { await request('/feeds', 'POST', { url: feed.url }); }
          catch (error) { failures.push(`${feed.title}: ${error.message}`); }
        }
        failedImages.clear();
        await load();
        if (failures.length) throw new Error(`${failures.length} feed refreshes failed: ${failures.slice(0, 3).join('; ')}`);
      });
    }, { signal: listeners.signal });
    document.addEventListener('snfx-auth', event => {
      if (!event.detail.authenticated || event.detail.accountScope !== accountScope) {
        music?.clear();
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
    mounted = { host, stop() { stopSpeech(); music?.stop(); player.pause(); listeners.abort(); host.replaceChildren(); } };
    void act(load);
  }
  root.SNFXSocialReader = { mount, stop() { mounted?.stop(); mounted = null; } };
})(window);
