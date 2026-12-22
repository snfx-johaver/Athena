(function (root) {
  'use strict';
  let mounted;
  const PAGE_SIZE = 3;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function publicLink(value) {
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''; }
    catch { return ''; }
  }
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
    let feeds = [], entries = [], edition = [], books = [], episodes = [], newEpisodes = null, queueRevision = null, book = null, selected = null, busy = false;
    let view = 'today', page = 0, search = '', watchLater = false, aiResult = null, relatedResult = null, speech = null;
    let discovery = [], savedViews = [], resultTotal = 0, resultOffset = 0, sourceDetails = null, savedViewId = null, viewLayouts = {};
    let matchingSources = [], matchingBooks = [], moreBooks = false, bookSearchError = '';
    const selectedEntries = new Set();
    let filters = { feed_id: '', folder: '', kind: '', read: '', saved: '' };
    const currentLayoutKey = () => view === 'saved' ? 'saved' : savedViewId ? 'view:' + savedViewId
      : filters.feed_id ? 'feed:' + filters.feed_id : filters.folder ? 'folder:' + (filters.folder === 'u:' ? '' : filters.folder.slice(2)) : 'all';
    const resultLimit = 60;
    let music = null, musicLoading = null;
    let visibleEntries = [], position = { kind: 'page', index: 0, count: 0 };
    let editionLayout = root.SNFXReaderEdition.layout([], 0), editionWidth = 0, editionHeight = 0, editionMetadata = null, undoRead = null, undoBulk = null;
    let todayPreferences = null, pendingEditionAnchor = null;
    let aiPreferences = null, awaySince = null, awayDigest = null, aiVisitDone = false;
    let flow = null, flowKey = '', flowAnchor = null, bookMatches = [], bookDictionary = null, bookPace = null, bookLightSettings = null;
    let dictionaryGeneration = 0, activeDictionary = null;
    let storyNotes = [], storyNotesNext = null, commonplace = [], commonplaceNext = null;
    let commonplaceQuery = { search: '', source: '', kind: '' }, furtherPosition = null;
    const reading = { columns: 'auto', font: 'serif', size: 18, line: 1.7, eink: false, theme: 'site', pageColor: 'default', mode: 'pages' };
    let preferenceRevision = null, preferencesAvailable = null;
    const pendingFlowSaves = new Map();
    const failedImages = new Set();
    let playing = null, audioSave = Promise.resolve(), lastAudioSave = 0, ignoredPauses = 0;
    let listenPreferences = null, showSettings = null, settingsFeed = null, detailsEpisode = null, chapters = [], lastSweep = null, sweepAvailable = false;
    let audioConfiguration = null, activeShowSettings = null, mediaSession = null, sleepTimer = null, offlinePlayback = null, downloadController = null, podcastGeneration = 0;
    let autoTask = null, autoController = null, autoPending = false, manualDownloads = 0;
    host.innerHTML = `<div class="reader-frame">
      <aside class="reader-pane"><details class="reader-menu" data-reader-menu><summary>Reader menu &amp; feeds</summary>
        <div class="reader-brand">Reader <span>your quiet corner</span></div>
        <nav class="reader-nav" aria-label="Reader views">
          <button type="button" data-view="today">Today</button><button type="button" data-view="all">All stories</button>
          <button type="button" data-view="saved">Read later</button><button type="button" data-view="listen">Listen</button>
          <button type="button" data-view="watch">Watch</button><button type="button" data-view="books">Books</button>
          <button type="button" data-view="commonplace">Commonplace</button></nav>
        <div class="reader-pane-label">YOUR FEEDS</div><p data-refresh-status role="status"></p><div data-feeds></div>
        <section data-source-details></section>
        <div class="reader-pane-label">SAVED SEARCHES</div><div data-saved-views></div>
        <form data-add><label for="reader-url">Discover a source</label><input id="reader-url" type="url" placeholder="Website, feed, subreddit or YouTube URL" required>
          <label for="reader-folder">Folder (optional)</label><input id="reader-folder" maxlength="80">
          <button type="submit">Preview sources</button></form>
        <p class="reader-muted">RSS, Atom, JSON Feed, podcasts, subreddits and supported YouTube channels or advertised playlist feeds. Not all playlists offer feeds.</p>
        <div data-discovery aria-live="polite"></div>
        <button type="button" data-save-url>Save a story URL</button>
        <div data-ai-preferences></div>
        <div class="reader-import"><label for="reader-opml">Import OPML</label>
          <input id="reader-opml" type="file" accept=".opml,.xml,text/xml,application/xml">
          <a href="/social/api/reader/opml">Export OPML</a></div>
        <div class="reader-import"><button type="button" data-offline-enable>Enable offline reading</button>
          <button type="button" data-offline-edition>Save current edition offline</button>
          <button type="button" data-offline-sync>Sync offline changes</button>
          <a href="/reader-offline/index.html">Open offline reader</a>
          <p>Saved copies are accessible to anyone using this browser profile.</p></div></details></aside>
      <div class="reader-stage"><header class="reader-bar"><div><span class="reader-eyebrow">YOUR READING</span>
        <h3 data-heading>Today</h3><span data-edition-meta></span></div><div class="reader-actions" data-reading-actions><button type="button" data-digest>AI digest</button>
          <div data-today-controls></div>
          <button type="button" data-legacy-edition-refresh hidden>Refresh today</button>
          <button type="button" data-refresh>Refresh feeds</button></div>
          <button type="button" data-listen-refresh hidden>Refresh listening</button>
          <button type="button" data-speech-stop hidden>Stop reading aloud</button>
          <div class="reader-edition-bar" data-edition-bar hidden>
            <details class="reader-edition-picker"><summary data-edition-current>Cover</summary><div data-edition-choices></div></details>
            <button type="button" data-position-step="-1" aria-label="Previous page">&lsaquo;</button>
            <span data-edition-count></span>
            <button type="button" data-position-step="1" aria-label="Next page">&rsaquo;</button>
          </div></header>
        <div data-ai-panel></div>
        <form class="reader-search" data-search><label for="reader-search">Search stories</label>
          <input id="reader-search" type="search" maxlength="200" placeholder="Terms, feed:, folder:, kind:, is:, after:, before:">
          <button type="submit">Search</button><button type="button" data-save-view>Save search</button>
          <small>Terms are combined; quotes group filter values, not phrases.</small></form>
        <div class="reader-search reader-results" data-results hidden><span data-result-count></span>
          <button type="button" data-result-prev>Previous results</button><button type="button" data-result-next>Next results</button></div>
        <details class="reader-list-tools" data-list-tools hidden><summary>Filters, layout and selection</summary>
        <form class="reader-search reader-filters" data-filters hidden>
          <label>Source <select name="feed_id" data-filter-feed></select></label>
          <label>Folder <select name="folder" data-filter-folder></select></label>
          <label>Kind <select name="kind"><option value="">All kinds</option><option value="article">Articles</option><option value="podcast">Podcasts</option><option value="youtube">YouTube</option></select></label>
          <label>Reading <select name="read"><option value="">All</option><option value="false">Unread</option><option value="true">Read</option></select></label>
          <label>Saved <select name="saved"><option value="">All</option><option value="true">Saved</option><option value="false">Not saved</option></select></label>
          <button type="submit">Apply filters</button></form>
        <form class="reader-search" data-display-options hidden><label>Stories <select name="list">
          <option value="cards">Cards</option><option value="list">List</option></select></label>
          <label>Reader <select name="reader"><option value="paged">Paged</option><option value="beside">Beside list</option>
          <option value="full">Full scroll</option></select></label><button type="submit">Save layout</button></form>
        <div class="reader-search reader-bulk" data-bulk hidden>
          <span data-selection-count></span><button type="button" data-bulk-read="true">Mark selected read</button>
          <button type="button" data-bulk-read="false">Mark selected unread</button>
          <button type="button" data-bulk-action="saved">Save selected for later</button>
          <button type="button" data-bulk-action="listen">Add selected audio to queue</button>
          <button type="button" data-bulk-undo hidden>Undo mark read</button>
          <button type="button" data-bulk-other-undo hidden>Undo save or queue</button>
          <small>Bulk actions require an online connection.</small></div></details>
        <form class="reader-search" data-youtube hidden><label>YouTube channel ID
          <input type="text" data-channel placeholder="UC…" maxlength="24" required></label><button type="submit">Subscribe</button></form>
        <button type="button" data-watch-later hidden>Show watch later</button>
        <p data-status role="status" aria-live="polite"></p><div class="reader-layout" data-reading tabindex="0" aria-label="Reader content">
        <section class="reader-search-extras" data-search-extras hidden></section>
        <div class="reader-list" data-entries></div><article class="reader-story" data-story hidden></article></div>
        <section data-listen hidden><div class="reader-music" data-music></div><h4>Reader feed episode queue</h4>
          <p>Audio from your subscribed feeds plays in this browser. This is separate from your Spotify queue. Playback position is saved while listening.</p>
          <audio controls preload="none" data-podcast-player></audio>
          <div class="reader-listen-controls">
            <div data-listen-preferences></div>
            <p class="reader-muted">Downloaded audio can be played from the queue while Reader is open; downloads remain until deleted.</p>
            <label>Sleep timer <select data-sleep><option value="">Off</option><option value="15">15 minutes</option>
              <option value="30">30 minutes</option><option value="60">60 minutes</option>
              <option value="chapter">End of chapter</option><option value="episode">End of episode</option></select></label>
            <button type="button" data-media-usage>Offline storage usage</button><div data-media-list></div>
            <p data-listen-status role="status"></p>
            <details><summary>Subscribed shows and settings</summary><div data-listen-shows></div></details>
            <div data-show-settings-panel></div><div data-podcast-detail-panel></div>
          </div><h4>New episodes</h4><div data-podcast-sweep></div><div data-podcast-new></div><h4>Up next</h4><div data-podcast-queue></div>
          <p>Spotify downloads are not available here.</p></section>
        <section data-books hidden><div data-book-library></div><article data-book hidden></article></section>
        <section class="reader-commonplace" data-commonplace hidden></section>
        <div data-watch-module></div>
        <nav class="reader-position" data-position hidden aria-label="Reader position">
          <button type="button" data-position-step="-1" aria-label="Previous page">&lsaquo;</button>
          <span class="reader-position-label" data-position-label aria-live="polite" aria-atomic="true"></span>
          <div class="reader-position-track" data-position-track></div>
          <button type="button" data-position-step="1" aria-label="Next page">&rsaquo;</button>
        </nav>
        <nav class="reader-mobile-tabs" aria-label="Reader views">
          <button type="button" data-view="today">Today</button><button type="button" data-view="all">Feeds</button>
          <button type="button" data-view="listen">Listen</button><button type="button" data-view="watch">Watch</button>
          <button type="button" data-view="books">Books</button>
        </nav><div class="reader-headline reader-edition-measure" data-edition-measure aria-hidden="true"></div>
        <dialog class="reader-edition-sheet" data-edition-sheet aria-labelledby="reader-sheet-title">
          <div class="reader-edition-sheet-header"><h4 id="reader-sheet-title">Edition sections</h4>
            <button type="button" data-close-edition-sheet aria-label="Close section picker">Close</button></div>
          <div data-edition-sheet-choices></div></dialog></div></div>`;
    const frame = host.querySelector('.reader-frame');
    const mobileHost = root.matchMedia?.('(max-width: 760px)');
    function syncMobileHostOffset() {
      if ((mobileHost && !mobileHost.matches) || !document.body.classList.contains('reader-mobile-visible') || !frame.offsetHeight) return;
      const bounds = frame.getBoundingClientRect();
      const scale = bounds.height / frame.offsetHeight;
      if (!scale) return;
      const viewportBottom = root.visualViewport
        ? root.visualViewport.offsetTop + root.visualViewport.height : root.innerHeight;
      const belowViewport = Math.max(0, Math.min(bounds.height, bounds.bottom - viewportBottom));
      const dockTop = ['.frost-orb', '.frost-orb-label', '#nav .nav-controls']
        .map(selector => document.querySelector(selector)?.getBoundingClientRect())
        .filter(rect => rect && rect.height > 0).reduce((top, rect) => Math.min(top, rect.top), viewportBottom);
      host.style.setProperty('--reader-viewport-offset', `${belowViewport / scale}px`);
      host.style.setProperty('--reader-dock-clearance', `${Math.max(0, viewportBottom - dockTop + 8) / scale}px`);
    }
    const mobileHostObserver = root.IntersectionObserver && new root.IntersectionObserver(entries => {
      document.body.classList.toggle('reader-mobile-visible', entries[0].isIntersecting);
      syncMobileHostOffset();
    });
    mobileHostObserver?.observe(frame);
    const mobileDockObserver = root.ResizeObserver ? new root.ResizeObserver(syncMobileHostOffset) : null;
    for (const selector of ['.frost-orb', '.frost-orb-label', '#nav .nav-controls']) {
      const control = document.querySelector(selector);
      if (control) mobileDockObserver?.observe(control);
    }
    root.addEventListener?.('scroll', syncMobileHostOffset, { passive: true, signal: listeners.signal });
    root.addEventListener?.('resize', syncMobileHostOffset, { passive: true, signal: listeners.signal });
    root.visualViewport?.addEventListener('resize', syncMobileHostOffset, { passive: true, signal: listeners.signal });
    root.visualViewport?.addEventListener('scroll', syncMobileHostOffset, { passive: true, signal: listeners.signal });
    const el = selector => host.querySelector(selector);
    function invalidateDictionary() {
      dictionaryGeneration++;
      bookDictionary = null;
      if (activeDictionary !== null) {
        activeDictionary = null;
        if (el('[data-status]')?.textContent === 'Working…') el('[data-status]').textContent = '';
      }
    }
    let placeStorage = null;
    try { placeStorage = root.localStorage; }
    catch (error) { el('[data-status]').textContent = 'Edition places cannot be saved on this device: ' + error.message; }
    function renderTodayTools() {
      const target = el('[data-today-controls]');
      const open = view === 'today' && !selected && target.querySelector('[data-today-menu]')?.open;
      const groups = new Set([...target.querySelectorAll('[data-today-group][open]')].map(group => group.dataset.todayGroup));
      const selectedStory = target.querySelector('[data-today-story]')?.value;
      const scroll = target.querySelector('.reader-today-panel')?.scrollTop || 0;
      target.hidden = view !== 'today' || Boolean(selected);
      target.innerHTML = today.markup(feeds);
      if (open && target.querySelector('[data-today-menu]')) target.querySelector('[data-today-menu]').open = true;
      if (open) for (const group of target.querySelectorAll('[data-today-group]')) group.open = groups.has(group.dataset.todayGroup);
      const select = target.querySelector('[data-today-story]');
      if (select?.options && [...select.options].some(option => option.value === selectedStory)) select.value = selectedStory;
      if (target.querySelector('.reader-today-panel')) target.querySelector('.reader-today-panel').scrollTop = scroll;
    }
    const today = root.SNFXReaderToday.create({
      accountScope, storage: placeStorage,
      active: () => !listeners.signal.aborted && root.SNFXAccountScope === accountScope,
      online: () => root.navigator.onLine !== false,
      storageError: error => { el('[data-status]').textContent = 'Edition places cannot be saved on this device: ' + error.message; },
      request,
      anchor: () => root.SNFXReaderEdition.anchor(editionLayout.pages[page]),
      preferences: () => ({ revision: preferenceRevision, preferences: { today: todayPreferences } }),
      setPreferences: result => { preferenceRevision = result.revision; todayPreferences = result.preferences.today; },
      aiChanged: updated => {
        if (editionMetadata?.id === updated.id) {
          editionMetadata.ai_note = updated.ai_note;
          renderAiControls({ updatePreferences: false });
        }
      },
      apply: (result, anchor, switchView) => {
        edition = result.entries; editionMetadata = result.edition;
        if (switchView) { invalidateDictionary(); view = 'today'; selected = null; undoRead = null; search = ''; el('#reader-search').value = ''; }
        if (anchor) pendingEditionAnchor = anchor;
        else if (switchView) page = 0;
        failedImages.clear();
        render();
      },
      changed: renderTodayTools,
    });
    const bookLibrary = root.SNFXReaderLibrary.create(el('[data-book-library]'), {
      request,
      openBook(id) { void act(async () => {
        stopSpeech(); bookMatches = []; invalidateDictionary();
        book = await request('/books/' + encodeURIComponent(id));
        render();
      }); },
      onPreferences(result) {
        preferenceRevision = result.revision;
        todayPreferences = result.preferences.today || todayPreferences;
      },
    });
    const mobile = root.matchMedia?.('(max-width: 760px)');
    let pageSize = mobile?.matches ? 1 : PAGE_SIZE;
    const syncMenu = () => {
      el('[data-reader-menu]').open = !mobile?.matches;
      if (mobile?.matches) el('[data-list-tools]').open = false;
      const size = mobile?.matches ? 1 : PAGE_SIZE;
      if (size === pageSize) return;
      if (!['today', 'all', 'saved'].includes(view)) page = Math.floor(page * pageSize / size);
      pageSize = size;
      render();
      el('[data-reading]').scrollTop = 0;
    };
    syncMenu();
    mobile?.addEventListener('change', syncMenu, { signal: listeners.signal });
    async function request(path, method = 'GET', body, signal = listeners.signal, operation) {
      const headers = {};
      if (method !== 'GET') {
        headers['Content-Type'] = 'application/json';
        headers['X-CSRF-Token'] = await root.snfxRefreshCsrfToken?.() || root.snfxCsrfToken?.() || '';
        if (operation) headers['X-Reader-Operation'] = operation;
      }
      const response = await fetch('/social/api/reader' + path, { method, headers,
        ...(body ? { body: JSON.stringify(body) } : {}), signal, cache: 'no-store' });
      let result;
      try { result = await response.json(); }
      catch (error) {
        if (!response.ok) throw Object.assign(new Error(`Reader request failed (${response.status}).`), { status: response.status });
        throw error;
      }
      if (!response.ok) throw Object.assign(new Error(result.error || 'Reader request failed.'), { status: response.status });
      return result;
    }
    const watch = root.SNFXReaderWatch?.mount(el('[data-watch-module]'), {
      request, onPreferences: result => { preferenceRevision = result.revision; },
    });
    async function enableOffline() {
      if (!root.SNFXReaderOffline || !root.navigator.serviceWorker || !root.indexedDB) {
        throw new Error('Offline reading is not available in this browser.');
      }
      if (!accountScope || accountScope !== root.SNFXAccountScope) throw new Error('The active account changed.');
      const registration = await root.navigator.serviceWorker.register('/reader-offline/sw.js?v=8', { scope: '/reader-offline/' });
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
    async function saveOfflineBook() {
      await requireOffline();
      if (!book) throw new Error('Choose a book first.');
      await root.SNFXReaderOffline.saveBook(accountScope, book);
      return 'Book and owned images saved for offline reading.';
    }
    async function saveOfflineStory(story) {
      const annotations = [];
      let offset = 0;
      do {
        const result = await request('/entries/' + encodeURIComponent(story.id) + '/annotations?offset=' + offset);
        annotations.push(...result.annotations);
        offset = result.next_offset;
      } while (offset !== null && offset !== undefined);
      await requireOffline();
      await root.SNFXReaderOffline.saveStory(accountScope, { ...story, annotations });
    }
    async function saveOfflineEdition() {
      await requireOffline();
      const snapshot = await request('/edition');
      if (!snapshot.edition?.bound_at) throw new Error('The current edition has no known bind time and cannot be saved as a bound edition.');
      for (const story of snapshot.entries) await saveOfflineStory(story);
      const current = await request('/edition');
      if (current.edition?.id !== snapshot.edition.id || current.edition.revision !== snapshot.edition.revision) {
        throw new Error('The current edition changed while saving. Save it again.');
      }
      await requireOffline();
      const result = await root.SNFXReaderOffline.saveEdition(accountScope, snapshot);
      return `Edition saved with ${result.stories} stories${result.unavailable ? `; ${result.unavailable} images unavailable` : ''}.`;
    }
    async function syncOffline() {
      await requireOffline();
      const pending = await root.SNFXReaderOffline.list(accountScope, 'pending');
      const priority = { note: 0, 'note-edit': 1, 'note-delete': 2,
        'story-note': 0, 'story-note-edit': 1, 'story-note-delete': 2 };
      pending.sort((a, b) => (priority[a.kind] ?? 3) - (priority[b.kind] ?? 3)
        || (a.body.revision ?? 0) - (b.body.revision ?? 0));
      const failures = [], blockedNotes = new Set(), blockedStories = new Set(), blockedBooks = new Set(), blockedAudio = new Set();
      let completed = 0, skipped = 0;
      for (let index = 0; index < pending.length; index++) {
        const change = pending[index];
        if (listeners.signal.aborted || accountScope !== root.SNFXAccountScope) throw new Error('The active account changed; sync stopped.');
        const storyNote = ['story-note', 'story-note-edit', 'story-note-delete'].includes(change.kind);
        const storyState = ['story', 'story-read'].includes(change.kind);
        const noteChange = storyNote || ['note', 'note-edit', 'note-delete'].includes(change.kind);
        const noteKey = noteChange ? `${change.id}:${change.noteId || change.body.id}` : null;
        if (noteKey && blockedNotes.has(noteKey) || storyState && blockedStories.has(change.id)
            || change.kind === 'book' && blockedBooks.has(change.id)
            || change.kind === 'audio-progress' && blockedAudio.has(change.id)) {
          await root.SNFXReaderOffline.recordFailure(accountScope, change, 'An earlier change must be resolved first.');
          skipped++; continue;
        }
        const path = change.kind === 'audio-progress' ? '/entries/' + encodeURIComponent(change.id) + '/audio-progress'
          : storyNote ? '/entries/' + encodeURIComponent(change.id) + '/annotations'
          + (change.noteId ? '/' + encodeURIComponent(change.noteId) : '')
          : storyState ? '/entries/' + encodeURIComponent(change.id) + (change.kind === 'story-read' ? '/read' : '/state')
          : '/books/' + encodeURIComponent(change.id) + (noteChange ? '/notes' : '/progress')
            + (change.noteId ? '/' + encodeURIComponent(change.noteId) : '');
        const method = noteChange && change.kind.endsWith('-edit') ? 'PATCH'
          : noteChange && change.kind.endsWith('-delete') ? 'DELETE' : 'POST';
        try {
          const result = await request(path, method, change.body, listeners.signal, change.token);
          if (listeners.signal.aborted || accountScope !== root.SNFXAccountScope) throw new Error('The active account changed; sync stopped.');
          const revision = change.kind === 'audio-progress' ? result.audio_revision : result.revision;
          if (noteChange && method === 'POST' && result.id !== change.body.id
              || noteChange && method === 'PATCH' && result.revision !== change.body.revision + 1
              || noteChange && method === 'DELETE' && result.id !== change.noteId
              || !noteChange && revision !== change.body.revision + 1) throw new Error('Invalid offline change receipt.');
          await root.SNFXReaderOffline.acknowledge(accountScope, change, revision);
          completed++;
        } catch (error) {
          if (listeners.signal.aborted) throw error;
          failures.push(error.message);
          await root.SNFXReaderOffline.recordFailure(accountScope, change, error.message || 'The sync request failed.', error.status);
          if (noteKey) blockedNotes.add(noteKey);
          if (storyState) blockedStories.add(change.id);
          if (change.kind === 'book') blockedBooks.add(change.id);
          if (change.kind === 'audio-progress') blockedAudio.add(change.id);
          if (!error.status || [401, 403, 429].includes(error.status)) {
            skipped += pending.length - index - 1;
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
    async function refreshPodcastQueue() {
      const result = await request('/podcasts/queue');
      episodes = result.episodes;
      queueRevision = result.revision;
      if (view === 'listen') scheduleAutoDownloads();
    }
    async function refreshNewEpisodes() {
      newEpisodes = (await request('/podcasts/new')).episodes;
    }
    function reportAudioError(error) {
      if (!listeners.signal.aborted) el('[data-status]').textContent = error.message || 'Podcast playback failed.';
    }
    function releasePodcastResources() {
      podcastGeneration++;
      autoController?.abort();
      downloadController?.abort();
      audioConfiguration?.destroy(); audioConfiguration = null;
      activeShowSettings = null;
      mediaSession?.clear?.(); mediaSession = null;
      sleepTimer?.(); sleepTimer = null;
      el('[data-sleep]').value = '';
      offlinePlayback?.release(); offlinePlayback = null;
    }
    async function configurePodcast(settings) {
      const current = playing;
      const inherit = (value, key) => value === 'on' || value === '' && listenPreferences?.[key] === true;
      const config = await root.SNFXReaderMedia.configureAudio(el('[data-podcast-player]'), {
        playbackRate: settings.speed, skipIntroSeconds: settings.skip_intro, skipOutroSeconds: settings.skip_outro,
        silenceSkip: inherit(settings.trim_silence, 'trim_silence'),
        volumeBoost: inherit(settings.voice_boost, 'voice_boost') ? 2 : 1,
      });
      if (listeners.signal.aborted || playing !== current) { config.destroy(); return; }
      audioConfiguration = config;
      activeShowSettings = settings;
    }
    function claimPodcastSession(item) {
      const player = el('[data-podcast-player]');
      mediaSession?.clear?.();
      mediaSession = root.SNFXReaderMedia.setMediaSession({ title: item.title, artist: item.feed_title, handlers: {
        play: () => { void player.play().catch(reportAudioError); }, pause: () => player.pause(),
        seekbackward: event => { player.currentTime = Math.max(0, player.currentTime - (event.seekOffset || 10)); },
        seekforward: event => { player.currentTime = Math.min(player.duration || Infinity, player.currentTime + (event.seekOffset || 10)); },
        seekto: event => { if (Number.isFinite(event.seekTime)) player.currentTime = event.seekTime; },
        previoustrack: () => {
          const index = episodes.findIndex(row => row.id === item.id);
          if (index > 0) void act(() => playPodcast(episodes[index - 1]));
          else player.currentTime = 0;
        },
        nexttrack: () => {
          const index = episodes.findIndex(row => row.id === item.id);
          if (index >= 0 && episodes[index + 1]) void act(() => playPodcast(episodes[index + 1]));
        },
      } });
      if (!mediaSession.available || mediaSession.unsupportedActions.length) {
        el('[data-listen-status]').textContent += ' Some lock-screen media controls are unavailable in this browser.';
      }
    }
    async function playPodcast(item, useOffline = false) {
      if (!item) throw new Error('Podcast episode is unavailable.');
      stopSpeech();
      const player = el('[data-podcast-player]'), previous = playing, position = player.currentTime;
      playing = null;
      if (!player.paused) { ignoredPauses++; player.pause(); }
      if (previous) {
        try { await saveAudioPosition(previous, position); }
        catch (error) { playing = previous; throw error; }
      }
      if (listeners.signal.aborted) return;
      releasePodcastResources();
      playing = item;
      lastAudioSave = Date.now();
      if (useOffline) {
        try {
          await requireOffline();
          const downloaded = await root.SNFXReaderMedia.offlineUrl(accountScope, 'audio', item.id);
          if (listeners.signal.aborted || playing !== item || root.SNFXAccountScope !== accountScope) {
            downloaded.release(); return;
          }
          offlinePlayback = downloaded;
        } catch (error) {
          if (playing === item) { playing = null; player.removeAttribute('src'); player.load(); }
          throw error;
        }
      }
      player.src = offlinePlayback?.url || '/social/api/reader/entries/' + encodeURIComponent(item.id) + '/audio';
      player.addEventListener('loadedmetadata', () => {
        if (playing !== item || !Number.isFinite(player.duration)) return;
        if (item.audio_position > 0 && item.audio_position < player.duration) player.currentTime = item.audio_position;
      }, { once: true });
      if (item.feed_id) {
        try {
          const settings = (await request('/media/shows/' + encodeURIComponent(item.feed_id) + '/settings')).settings;
          if (playing !== item || listeners.signal.aborted) return;
          await configurePodcast(settings);
        } catch (error) {
          if (listeners.signal.aborted) return;
          el('[data-listen-status]').textContent = 'Show playback settings unavailable: ' + error.message;
        }
      } else el('[data-listen-status]').textContent = 'Show playback settings unavailable: the queue did not supply a feed ID.';
      if (playing !== item || listeners.signal.aborted) return;
      claimPodcastSession(item);
      await player.play();
      if (view === 'listen') scheduleAutoDownloads();
    }
    function renderListenPreferences() {
      const target = el('[data-listen-preferences]');
      if (!listenPreferences) {
        target.innerHTML = '<p class="reader-muted">Global listening preferences are unavailable on this server.</p>';
        return;
      }
      target.innerHTML = `<form data-listen-preferences-form><h4>Listening defaults</h4>
        <label><input type="checkbox" name="trim_silence"${listenPreferences.trim_silence ? ' checked' : ''}> Trim silence</label>
        <label><input type="checkbox" name="voice_boost"${listenPreferences.voice_boost ? ' checked' : ''}> Voice boost</label>
        <label><input type="checkbox" name="auto_downloads_enabled"${listenPreferences.auto_downloads_enabled ? ' checked' : ''}> Automatically download episodes on unmetered Wi-Fi</label>
        <label>Download limit <input type="number" name="auto_download_limit" min="1" max="3" value="${escape(listenPreferences.auto_download_limit)}" required></label>
        <label><input type="checkbox" name="continue_new"${listenPreferences.continue_new ? ' checked' : ''}> Continue with new episodes after the queue</label>
        <p class="reader-muted">Show settings select the latest two episodes or queued episodes. Existing downloads count toward the limit and are never deleted automatically.</p>
        <button type="submit">Save listening defaults</button></form>`;
    }
    function scheduleAutoDownloads() {
      autoPending = true;
      autoController?.abort();
      if (autoTask) return;
      autoTask = (async () => {
        while (autoPending && !listeners.signal.aborted) {
          autoPending = false;
          const controller = new AbortController();
          autoController = controller;
          try {
            if (listenPreferences?.auto_downloads_enabled && !root.navigator.locks?.request) {
              throw new Error('Automatic downloads require browser download locking.');
            }
            if (listenPreferences?.auto_downloads_enabled) {
              await root.navigator.locks.request('reader-media:' + accountScope,
                { signal: AbortSignal.any([listeners.signal, controller.signal]) }, () => autoDownloadCandidates(controller));
            }
          }
          catch (error) {
            if (error.name !== 'AbortError' && !listeners.signal.aborted) {
              el('[data-listen-status]').textContent = 'Automatic download failed: ' + error.message;
            }
          } finally { if (autoController === controller) autoController = null; }
        }
      })().finally(() => {
        autoTask = null;
        if (autoPending && !listeners.signal.aborted) scheduleAutoDownloads();
      });
    }
    async function autoDownloadCandidates(controller) {
      if (!listenPreferences?.auto_downloads_enabled || manualDownloads) return;
      const generation = podcastGeneration;
      const media = root.SNFXReaderMedia, network = media.capabilities();
      if (!network.online || !network.wifi || network.metered) {
        el('[data-listen-status]').textContent = 'Automatic downloads require a positively identified unmetered Wi-Fi connection.';
        return;
      }
      await requireOffline();
      const saved = await root.SNFXReaderOffline.listMedia(accountScope);
      let downloaded = saved.filter(item => item.kind === 'audio').length;
      const audioIds = new Set(saved.filter(item => item.kind === 'audio').map(item => item.id));
      if (!media.shouldAutoDownload({ enabled: true, limit: listenPreferences.auto_download_limit, downloaded, network })) return;
      const candidates = (await request('/media/download-candidates', 'GET', undefined,
        AbortSignal.any([listeners.signal, controller.signal]))).episodes;
      for (const item of candidates) {
        if (manualDownloads || controller.signal.aborted || listeners.signal.aborted || accountScope !== root.SNFXAccountScope || generation !== podcastGeneration) return;
        if (audioIds.has(item.id)) continue;
        if (!media.shouldAutoDownload({ enabled: listenPreferences?.auto_downloads_enabled, keepDownloads: item.keep_downloads,
          limit: listenPreferences?.auto_download_limit, downloaded, network: media.capabilities() })) return;
        if (downloadController) return;
        downloadController = controller;
        try {
          const metadata = await request('/entries/' + encodeURIComponent(item.id) + '/audio-progress', 'GET', undefined,
            AbortSignal.any([listeners.signal, controller.signal]));
          const receipt = await media.downloadEpisode({ scope: accountScope, episodeId: item.id, metadata,
            url: '/social/api/reader/entries/' + encodeURIComponent(item.id) + '/audio',
            signal: AbortSignal.any([listeners.signal, controller.signal]), automatic: true,
            settings: { ...listenPreferences, keep_downloads: item.keep_downloads, downloaded } });
          downloaded++; audioIds.add(item.id);
          el('[data-listen-status]').textContent = `Automatically downloaded ${receipt.bytes} bytes.`;
        } finally { if (downloadController === controller) downloadController = null; }
      }
    }
    function notesWithTimestamps(value) {
      const text = String(value), pattern = /(?<![\d:])(?:\d{1,2}:[0-5]\d:[0-5]\d|[0-5]?\d:[0-5]\d)(?![\d:])/g;
      let html = '', offset = 0;
      for (const match of text.matchAll(pattern)) {
        const parts = match[0].split(':').map(Number);
        const seconds = parts.reduce((total, part) => total * 60 + part, 0);
        if (seconds > 604800) continue;
        html += escape(text.slice(offset, match.index)) + `<button type="button" data-note-seek data-podcast-seek="${seconds}">${escape(match[0])}</button>`;
        offset = match.index + match[0].length;
      }
      return html + escape(text.slice(offset));
    }
    function renderShowSettings() {
      const target = el('[data-show-settings-panel]');
      if (!settingsFeed || !showSettings) { target.innerHTML = ''; return; }
      const settings = showSettings;
      const choice = (value, current, label) => `<option value="${value}"${value === current ? ' selected' : ''}>${label}</option>`;
      target.innerHTML = `<form data-show-settings><h4>Show settings: ${escape(settingsFeed.title)}</h4>
        <label>New episode arrival <select name="arrival">${choice('new', settings.arrival, 'New')}${choice('up_next', settings.arrival, 'Up next')}${choice('library', settings.arrival, 'Library')}</select></label>
        <label>Play order <select name="play_order">${choice('newest', settings.play_order, 'Newest first')}${choice('oldest', settings.play_order, 'Oldest first')}</select></label>
        <label>Speed <input name="speed" type="number" min=".5" max="3" step="any" value="${escape(settings.speed)}" required></label>
        <label>Skip intro seconds <input name="skip_intro" type="number" min="0" max="600" value="${settings.skip_intro}" required></label>
        <label>Skip outro seconds <input name="skip_outro" type="number" min="0" max="600" value="${settings.skip_outro}" required></label>
        <label>Trim silence <select name="trim_silence">${choice('', settings.trim_silence, 'Use default')}${choice('on', settings.trim_silence, 'On')}${choice('off', settings.trim_silence, 'Off')}</select></label>
        <label>Voice boost <select name="voice_boost">${choice('', settings.voice_boost, 'Use default')}${choice('on', settings.voice_boost, 'On')}${choice('off', settings.voice_boost, 'Off')}</select></label>
        <label>Keep downloads <select name="keep_downloads">${choice('none', settings.keep_downloads, 'None')}${choice('latest2', settings.keep_downloads, 'Latest two')}${choice('queue', settings.keep_downloads, 'Queue')}</select></label>
        <button type="submit">Save show settings</button></form>`;
    }
    async function selectShow(feed) {
      if (!feed?.id) throw new Error('Show settings unavailable: the feed ID is missing.');
      settingsFeed = feed; showSettings = null; renderShowSettings();
      const settings = (await request('/media/shows/' + encodeURIComponent(feed.id) + '/settings')).settings;
      if (settingsFeed !== feed || listeners.signal.aborted) return;
      showSettings = settings; renderShowSettings();
    }
    function renderPodcastDetails() {
      const target = el('[data-podcast-detail-panel]');
      if (!detailsEpisode) { target.innerHTML = ''; return; }
      target.innerHTML = `<h4>${escape(detailsEpisode.title)}</h4><p>${escape(detailsEpisode.feed_title)}</p>
        <details><summary>Show notes</summary><p class="reader-show-notes">${notesWithTimestamps(detailsEpisode.full_content || detailsEpisode.content || 'Show notes are unavailable in the queue response.')}</p></details>
        <div class="reader-actions"><button type="button" data-load-chapters>Chapters</button>
          <button type="button" data-load-transcript>Transcript</button></div><div data-episode-metadata></div>`;
    }
    function artwork(entry, lead = false, frozen = false) {
      const base = '/social/api/reader/entries/' + encodeURIComponent(entry.id) + '/image';
      const image = frozen && entry.card ? entry.card.image_url : entry.has_image ? base : null;
      if (!image || (frozen && entry.card
        ? !image.startsWith(base + '?edition=') || !/^[a-f0-9-]+$/i.test(image.slice((base + '?edition=').length))
        : image !== base)) return '';
      if (failedImages.has(entry.id)) return '<span class="reader-artwork"><span class="reader-image-error">Image unavailable</span></span>';
      return `<span class="reader-artwork"><img src="${escape(image)}"
        data-artwork="${escape(entry.id)}" alt="" loading="${lead ? 'eager' : 'lazy'}" decoding="async" draggable="false">
        <span class="reader-image-error" hidden>Image unavailable</span></span>`;
    }
    function renderPosition(items, kind, index) {
      const focusedIndex = document.activeElement?.dataset.positionIndex;
      position = { kind, index, count: items.length };
      el('[data-position]').removeAttribute('data-edition-active');
      el('[data-position-track]').removeAttribute('aria-hidden');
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
    function renderEditionPosition() {
      const current = editionLayout.pages[page];
      const segmentIndex = editionLayout.segments.findIndex(segment => page >= segment.start && page < segment.start + segment.count);
      const segment = editionLayout.segments[segmentIndex];
      const unreadEntries = visibleEntries.filter(entry => !entry.is_read), unread = unreadEntries.length;
      position = { kind: 'edition', index: page, count: editionLayout.pages.length };
      el('[data-position]').setAttribute('data-edition-active', '');
      el('[data-position]').hidden = false;
      el('[data-position-label]').textContent = `${segment.name} · page ${page + 1} of ${position.count}`;
      const track = el('[data-position-track]');
      if (mobile?.matches) track.setAttribute('aria-hidden', 'true');
      else track.removeAttribute('aria-hidden');
      track.innerHTML = editionLayout.segments.map((item, index) => {
        const tag = mobile?.matches ? 'span' : 'button';
        return `<${tag} ${mobile?.matches ? '' : `type="button" data-position-index="${item.start}" aria-label="${escape(item.name)}"`}
          class="reader-position-stop ${index < segmentIndex ? 'is-past' : 'is-future'}"
          style="flex-grow:${item.count}" ${index === segmentIndex ? 'aria-current="step"' : ''}>
          <span class="reader-position-line"></span><span>${escape(item.name)}</span></${tag}>`;
      }).join('');
      el('[data-edition-current]').textContent = current.kind === 'section'
        ? `${segment.name} ${page - segment.start + 1}/${segment.count}` : segment.name;
      el('[data-edition-count]').textContent = `${page + 1} / ${position.count}`;
      el('[data-edition-choices]').innerHTML = editionLayout.segments.map(item =>
        `<button type="button" data-position-index="${item.start}">${escape(item.name)}${item.count > 1 ? ` · ${item.count} pages` : ''}</button>`).join('');
      const minutes = estimateMinutes(unreadEntries);
      el('[data-position]').dataset.remaining = unread ? `${unread} unread${minutes ? ` · about ${minutes} min from available text` : ''}` : 'All read';
      for (const step of host.querySelectorAll('[data-position-step]')) {
        step.disabled = Number(step.dataset.positionStep) < 0 ? page === 0 : page === position.count - 1;
      }
    }
    function estimateMinutes(items) {
      if (!items.length || items.some(item => item.card ? !Number.isFinite(item.card.minutes) || item.card.minutes < 1
        : !(item.full_content || item.content || '').trim())) return 0;
      const frozenMinutes = items.reduce((total, item) => total + (item.card ? item.card.minutes : 0), 0);
      const words = items.reduce((total, item) => total + (item.card ? 0 : (item.full_content || item.content).trim().split(/\s+/).length), 0);
      return frozenMinutes + Math.ceil(words / 200);
    }
    function editionExcerpt(entry) {
      const text = entry.card ? String(entry.card.excerpt ?? '') : entry.content || '';
      return text.slice(0, 180) + (text.length > 180 ? '...' : '');
    }
    function editionCard(entry, index, cover = false) {
      return `<button type="button" class="reader-entry reader-headline${cover ? ' reader-cover' : ''}" data-entry="${escape(entry.id)}">
        ${artwork(entry, cover, true)}<span class="reader-headline-copy">${cover ? '' : `<span class="reader-card-number">${index + 1}</span>`}
        <span class="reader-eyebrow">${escape(entry.feed_title)}${entry.is_read ? '' : ' · New'}</span>
        <strong>${escape(entry.title)}</strong><span class="reader-excerpt">${escape(editionExcerpt(entry))}</span></span></button>`;
    }
    function measureEditionCard(entry, width, template) {
      const probe = el('[data-edition-measure]');
      probe.className = `reader-edition-measure reader-section--${template}`;
      probe.style.width = `${Math.max(1, width)}px`;
      probe.innerHTML = `<div class="reader-headline"><span class="reader-headline-copy"><span class="reader-card-number">99</span>
        <span class="reader-eyebrow">${escape(entry.feed_title)} · New</span><strong>${escape(entry.title)}</strong>
        <span class="reader-excerpt" hidden>${escape(editionExcerpt(entry))}</span></span></div>`;
      return probe.offsetHeight;
    }
    function measureEditionHeader(section) {
      const probe = el('[data-edition-measure]');
      probe.className = 'reader-edition-measure';
      probe.style.width = `${Math.max(1, editionWidth)}px`;
      probe.innerHTML = `<div class="reader-section reader-edition-measure-section"><header>
        <span class="reader-eyebrow">Section 99 of 99</span><h2>${escape(section.name)}</h2>
        <p>999 stories · 999 sources · about 999 min from available text</p></header></div>`;
      return probe.offsetHeight;
    }
    function readingFlow(text, content, bookChapter = false, appearanceOpen = false, modeOverride = null) {
      const paragraphs = content?.paragraphs || String(text).split(/\n{2,}/).filter(Boolean).map((value, index) => ({ id: String(index), text: value }));
      const flowMode = modeOverride || reading.mode;
      return `<details class="${bookChapter ? 'book-appearance' : 'reader-appearance'}"${appearanceOpen ? ' open' : ''}><summary>Reading appearance</summary><div class="reader-flow-settings"><label>Theme <select data-flow-theme>
        ${['site', 'light', 'dark', 'eink'].map(value => `<option value="${value}"${reading.theme === value ? ' selected' : ''}>${value === 'site' ? 'Site' : value === 'eink' ? 'E-ink' : value[0].toUpperCase() + value.slice(1)}</option>`).join('')}</select></label>
        ${modeOverride ? '' : `<label>Layout <select data-flow-mode><option value="pages"${reading.mode === 'pages' ? ' selected' : ''}>Pages</option>
        <option value="scroll"${reading.mode === 'scroll' ? ' selected' : ''}>Scroll</option></select></label>`}
        <label>Columns <select data-flow-columns>
        <option value="auto"${reading.columns === 'auto' ? ' selected' : ''}>Auto</option>
        <option value="one"${reading.columns === 'one' ? ' selected' : ''}>One</option>
        <option value="two"${reading.columns === 'two' ? ' selected' : ''}>Two</option></select></label>
        <label>Typeface <select data-flow-font><option value="serif"${reading.font === 'serif' ? ' selected' : ''}>Serif</option>
        <option value="classic"${reading.font === 'classic' ? ' selected' : ''}>Classic</option>
        <option value="sans"${reading.font === 'sans' ? ' selected' : ''}>Sans</option>
        <option value="original"${reading.font === 'original' ? ' selected' : ''}>Site</option></select></label>
        <label>Page <select data-flow-color>${['default', 'paper', 'sepia', 'sage', 'dusk', 'slate', 'black'].map(value =>
          `<option value="${value}"${reading.pageColor === value ? ' selected' : ''}>${value[0].toUpperCase() + value.slice(1)}</option>`).join('')}</select></label>
        <label>Size <input type="range" min="12" max="36" value="${reading.size}" data-flow-size></label>
        <label>Line height <input type="range" min="1" max="3" step=".1" value="${reading.line}" data-flow-line></label></div></details>
        <div class="reader-flow-viewport" data-flow-viewport tabindex="0" aria-label="Reading text" data-mode="${flowMode}" data-columns="${reading.columns}" data-font="${reading.font}"
          data-color="${reading.pageColor}" style="--flow-size:${reading.size}px;--flow-line:${reading.line}"><div class="reader-flow-content" data-flow-content>
          ${bookChapter ? '' : content?.html && paragraphs.length === 1 && paragraphs[0].id === 'rich:0'
            ? `<div data-paragraph="rich:0">${content.html}</div>`
            : paragraphs.map(paragraph => `<p data-paragraph="${escape(paragraph.id)}">${escape(paragraph.text)}</p>`).join('')}</div></div>
        <div class="reader-flow-footer"><button type="button" data-flow-turn="-1" aria-label="Previous page">&lsaquo;</button>
        <span class="reader-flow-meta"><span data-flow-label aria-live="polite"></span><span data-flow-remaining></span></span>
        <button type="button" data-flow-turn="1" aria-label="Next page">&rsaquo;</button></div>`;
    }
    function commonplaceParams(offset = 0) {
      const params = new URLSearchParams({ limit: '50', offset: String(offset) });
      for (const [key, value] of Object.entries(commonplaceQuery)) if (value) params.set(key, value);
      return params.toString();
    }
    async function loadCommonplace(more = false) {
      const result = await request('/commonplace?' + commonplaceParams(more ? commonplaceNext : 0));
      commonplace = more ? [...commonplace, ...result.items] : result.items;
      commonplaceNext = result.next_offset;
    }
    function renderCommonplace() {
      const options = (values, selected) => values.map(([value, label]) =>
        `<option value="${value}"${selected === value ? ' selected' : ''}>${label}</option>`).join('');
      el('[data-commonplace]').innerHTML = `<h2>Commonplace</h2><p>Your bookmarks, highlights, and notes.</p>
        <form data-commonplace-filter><label>Search <input name="search" type="search" maxlength="200" value="${escape(commonplaceQuery.search)}"></label>
          <label>Source <select name="source">${options([['', 'All sources'], ['story', 'Stories'], ['book', 'Books']], commonplaceQuery.source)}</select></label>
          <label>Kind <select name="kind">${options([['', 'All kinds'], ['bookmark', 'Bookmarks'], ['highlight', 'Highlights'], ['note', 'Notes']], commonplaceQuery.kind)}</select></label>
          <button type="submit">Apply</button></form>
        <div class="reader-actions"><a href="/social/api/reader/commonplace/export?format=markdown&amp;${escape(commonplaceParams())}">Export Markdown</a>
          <a href="/social/api/reader/commonplace/export?format=json&amp;${escape(commonplaceParams())}">Export JSON</a></div>
        ${commonplace.length ? commonplace.map(item => `<div class="reader-annotation"><strong>${escape(item.title)}</strong>
          <span> · ${escape(item.source)} · ${escape(item.kind)}${item.chapter === null ? '' : ` · chapter ${item.chapter + 1}`}</span>
          ${item.quote ? `<blockquote>${escape(item.quote)}</blockquote>` : ''}${item.body ? `<p>${escape(item.body)}</p>` : ''}
          ${item.anchor_stale ? '<p role="status">Original passage changed; its anchor is stale.</p>' : ''}
          <button type="button" data-commonplace-open="${escape(item.id)}" data-source="${escape(item.source)}">Open</button></div>`).join('')
          : '<p>No matching annotations.</p>'}
        ${commonplaceNext !== null ? '<button type="button" data-commonplace-more>Load more</button>' : ''}`;
    }
    function bookWords(chapter) {
      const paragraphs = chapter.reading_content?.paragraphs || [];
      const rootParagraph = paragraphs.find(item => item.id === 'epub:0');
      return (rootParagraph ? rootParagraph.text : paragraphs.map(item => item.text).join(' '))
        .trim().split(/\s+/).filter(Boolean).length;
    }
    function updateBookPace(target, chapter, fraction) {
      const now = root.performance.now();
      if (!bookPace || bookPace.id !== target.id || bookPace.chapter !== chapter) {
        bookPace = { id: target.id, chapter, fraction, at: now, words: 0, seconds: 0 };
        return;
      }
      const seconds = (now - bookPace.at) / 1000;
      if (fraction > bookPace.fraction && seconds > 0 && seconds <= 900) {
        bookPace.words += bookWords(target.chapters[chapter]) * (fraction - bookPace.fraction);
        bookPace.seconds += seconds;
      }
      bookPace.fraction = fraction;
      bookPace.at = now;
      const output = el('[data-book-pace]');
      if (!output || bookPace.seconds < 30 || bookPace.words < 20) return;
      const rate = bookPace.words * 60 / bookPace.seconds;
      const chapterLeft = bookWords(target.chapters[chapter]) * (1 - fraction);
      const bookLeft = chapterLeft + target.chapters.slice(chapter + 1).reduce((sum, item) => sum + bookWords(item), 0);
      output.textContent = `At your current pace: about ${Math.max(1, Math.ceil(chapterLeft / rate))} min left in this chapter · ${Math.max(1, Math.ceil(bookLeft / rate))} min in this book`;
    }
    function renderEdition(at = page) {
      const current = editionLayout.pages[at];
      if (current.kind === 'end') {
        const unread = visibleEntries.filter(entry => !entry.is_read).length;
        return `<div class="reader-edition-end"><span class="reader-eyebrow">Today's edition</span><h2>The end</h2>
          <p>${unread ? `${unread} ${unread === 1 ? 'story remains' : 'stories remain'} unread.` : 'All read.'}</p>
          ${unread && editionMetadata ? `<button type="button" data-mark-remaining>Mark the other ${unread} read</button>` : ''}
          ${undoRead ? '<button type="button" data-undo-remaining>Undo mark read</button>' : ''}
          <button type="button" data-position-index="0">${unread ? 'Leave remaining and return to cover' : 'Back to cover'}</button></div>`;
      }
      if (current.kind === 'cover') {
        if (!visibleEntries.length) return '<div class="reader-empty"><strong>A little room to read.</strong><p>No stories in this edition. Add a feed or refresh today.</p></div>';
        const cover = visibleEntries.find(entry => entry.id === editionMetadata?.cover_entry_id) || visibleEntries[0];
        return `<div class="reader-edition-cover">${editionCard(cover, 0, true)}
          <aside class="reader-edition-contents"><strong>In today's edition</strong>
          ${editionLayout.sections.map(section => `<section><button type="button" data-position-index="${section.start}">${escape(section.name)} · ${section.entries.length}</button>
            ${section.entries.slice(0, 3).map(entry => `<button type="button" data-entry="${escape(entry.id)}">${escape(entry.title)}</button>`).join('')}</section>`).join('')}
          ${books.some(row => row.chapter > 0 || row.progress > 0) ? `<section><strong>Continue reading</strong>
            ${books.filter(row => row.chapter > 0 || row.progress > 0).slice(0, 3).map(row =>
              `<button type="button" data-continue-book="${escape(row.id)}">${escape(row.title)} · chapter ${row.chapter + 1}</button>`).join('')}</section>` : ''}
          </aside></div>`;
      }
      const sectionIndex = editionLayout.sections.indexOf(current.section);
      const sourceKeys = current.section.entries.map(entry => entry.feed_id || entry.feed_url);
      const sources = sourceKeys.every(Boolean) ? new Set(sourceKeys).size : null;
      const minutes = estimateMinutes(current.section.entries);
      return `<div class="reader-section reader-section--${current.template}"><header><span class="reader-eyebrow">Section ${sectionIndex + 1} of ${editionLayout.sections.length}</span>
        <h2>${escape(current.section.name)}</h2><p>${current.section.entries.length} stories${sources === null ? '' : ` · ${sources} ${sources === 1 ? 'source' : 'sources'}`}${minutes ? ` · about ${minutes} min from available text` : ''}</p></header>
        <div class="reader-section-cards">${current.entries.map((entry, index) => editionCard(entry, current.offset + index)).join('')}</div></div>`;
    }
    function syncBulkAvailability() {
      for (const button of host.querySelectorAll('[data-bulk-read], [data-bulk-action], [data-bulk-undo], [data-bulk-other-undo]')) {
        button.disabled = root.navigator.onLine === false;
      }
    }
    root.addEventListener('online', syncBulkAvailability, { signal: listeners.signal });
    root.addEventListener('offline', syncBulkAvailability, { signal: listeners.signal });
    function renderAiControls({ updatePreferences = true } = {}) {
      const aiPanelOpen = Boolean(el('[data-ai-panel] details')?.open);
      const aiPrefsOpen = Boolean(el('[data-ai-preferences] details')?.open);
      const hiddenAi = aiPreferences?.hidden || [];
      if (updatePreferences) el('[data-ai-preferences]').innerHTML = aiPreferences ? `<details${aiPrefsOpen ? ' open' : ''}><summary>AI text preferences</summary>
        <form data-ai-preferences-form>${[['summary', 'Story summaries'], ['today', 'Today’s editor’s note'], ['digest', 'Away digest']]
    .map(([kind, label]) => `<label><input type="checkbox" name="${kind}"${hiddenAi.includes(kind) ? ' checked' : ''}> Hide ${label}</label>`).join('')}
        <button type="submit">Save AI preferences</button></form></details>` : '';
      const note = editionMetadata?.ai_note;
      el('[data-ai-panel]').innerHTML = view === 'today' && !selected && aiPreferences
        ? `<details${aiPanelOpen ? ' open' : ''}><summary>AI reading insights</summary>
          ${hiddenAi.includes('today') ? '' : note ? `<section class="reader-ai"><strong>AI-generated editor’s note</strong>
            <p>Model: ${escape(note.model)}</p>${note.lines.map(line => `<p>${escape(line.text)} ${line.ids.map(id =>
    `<button type="button" data-entry="${escape(id)}">Open cited story</button>`).join(' ')}</p>`).join('')}</section>`
    : editionMetadata ? '<button type="button" data-generate-note>Write editor’s note</button>' : ''}
          ${!hiddenAi.includes('digest') && awaySince ? '<button type="button" data-away-digest>While you were away</button> <button type="button" data-away-dismiss>Dismiss away digest</button>' : ''}
          ${!hiddenAi.includes('digest') && awayDigest ? `<section class="reader-ai"><strong>AI-generated away digest</strong>
            ${awayDigest.lines.length ? awayDigest.lines.map(line => `<p>${escape(line.text)} ${line.ids.map(id =>
    `<button type="button" data-entry="${escape(id)}">Open cited story</button>`).join(' ')}</p>`).join('') : '<p>Fewer than three stories arrived while you were away.</p>'}</section>` : ''}
          <button type="button" data-group-stories>Update related story groups</button></details>` : '';
    }
    function render() {
      const storyAppearanceOpen = Boolean(el('[data-story] .reader-appearance')?.open);
      const storyAnnotationsOpen = Boolean(el('[data-story] .reader-annotations')?.open);
      const hiddenAi = aiPreferences?.hidden || [];
      renderAiControls();
      if (flow) { flowAnchor = flow.destroy(); flow = null; }
      el('.reader-frame').classList.toggle('reader-eink', reading.eink);
      el('.reader-frame').dataset.readingTheme = reading.theme;
      el('[data-discovery]').innerHTML = discovery.map((source, index) => {
        const duplicate = feeds.some(feed => feed.url === source.url);
        return `<div class="reader-discovery-result"><strong>${escape(source.title)}</strong>
          <small>${escape(source.kind)} · ${escape(source.url)}</small>
          <button type="button" data-subscribe="${index}"${duplicate ? ' disabled' : ''}>${duplicate ? 'Already subscribed' : 'Subscribe'}</button></div>`;
      }).join('');
      el('[data-saved-views]').innerHTML = savedViews.map(item =>
        `<div class="reader-saved-view"><button type="button" data-open-view="${escape(item.id)}">${escape(item.name)}</button>
          <button type="button" data-rename-view="${escape(item.id)}" aria-label="Rename ${escape(item.name)}">Rename</button>
          <button type="button" data-delete-view="${escape(item.id)}" aria-label="Delete ${escape(item.name)}">Delete</button></div>`).join('')
        || '<p class="reader-muted">No saved searches.</p>';
      el('[data-filter-feed]').innerHTML = '<option value="">All sources</option>'
        + (filters.feed_id && !feeds.some(feed => feed.id === filters.feed_id)
          ? `<option value="${escape(filters.feed_id)}" selected>Source unavailable</option>` : '') + feeds.map(feed =>
        `<option value="${escape(feed.id)}"${filters.feed_id === feed.id ? ' selected' : ''}>${escape(feed.title)}</option>`).join('');
      const folders = [...new Set(feeds.map(feed => feed.folder).filter(Boolean))];
      el('[data-filter-folder]').innerHTML = '<option value="">All folders</option>'
        + `<option value="u:"${filters.folder === 'u:' ? ' selected' : ''}>Ungrouped</option>`
        + (filters.folder.startsWith('g:') && !folders.includes(filters.folder.slice(2))
          ? `<option value="${escape(filters.folder)}" selected>${escape(filters.folder.slice(2))} (unavailable)</option>` : '') + folders.map(folder =>
          `<option value="${escape('g:' + folder)}"${filters.folder === 'g:' + folder ? ' selected' : ''}>${escape(folder)}</option>`).join('');
      for (const key of ['kind', 'read', 'saved']) el(`[data-filters] [name="${key}"]`).value = filters[key];
      const feedRow = feed =>
        `<div class="reader-feed"${/^#[0-9a-f]{6}$/i.test(feed.source_color || '') ? ` style="--source-color:${escape(feed.source_color)}"` : ''}><button type="button" class="reader-feed-name" data-scope-feed="${escape(feed.id)}">${escape(feed.title)}</button>
          <button type="button" data-source-details-open="${escape(feed.id)}" aria-label="Settings for ${escape(feed.title)}">Settings</button>
          <button type="button" data-auto="${escape(feed.id)}" aria-label="${feed.auto_refresh ? 'Disable' : 'Enable'} automatic refresh for ${escape(feed.title)}" title="${feed.auto_refresh ? 'Automatic refresh on' : 'Automatic refresh off'}">${feed.auto_refresh ? '⟳' : '○'}</button>
          <button type="button" data-folder="${escape(feed.id)}" aria-label="Move ${escape(feed.title)} to a folder">✎</button>
          <button type="button" data-remove="${escape(feed.id)}" aria-label="Remove ${escape(feed.title)}">×</button>
          ${feed.last_error ? `<small role="status">${escape(feed.last_error)}</small>` : ''}</div>`;
      el('[data-feeds]').innerHTML = feeds.length ? [...new Set(feeds.map(feed => feed.folder || ''))].map(folder =>
        `<div class="reader-folder"><div class="reader-folder-heading">
          <button type="button" data-scope-folder="${escape(folder ? 'g:' + folder : 'u:')}">${escape(folder || 'Ungrouped')}</button>
          ${folder ? `<button type="button" data-rename-folder="${escape(folder)}" aria-label="Rename or ungroup ${escape(folder)}">Edit</button>` : ''}</div>
          ${feeds.filter(feed => (feed.folder || '') === folder).map(feedRow).join('')}</div>`).join('')
        : '<p class="reader-muted">No feeds yet.</p>';
      el('[data-source-details]').innerHTML = sourceDetails ? `<div class="reader-source-details">
        <h4>${escape(sourceDetails.title)}</h4><button type="button" data-source-details-close>Close</button>
        <p>Last attempted: ${sourceDetails.last_attempt_at ? escape(new Date(sourceDetails.last_attempt_at).toLocaleString()) : 'Never'}</p>
        <p>${sourceDetails.last_error ? escape(sourceDetails.last_error) : 'No recorded refresh error.'}</p>
        <p>Last refresh classified ${sourceDetails.rules_blocked} blocked and ${sourceDetails.rules_muted} muted stories.</p>
        <button type="button" data-source-retry>Retry refresh</button>
        ${feeds.find(feed => feed.id === sourceDetails.id)?.fulltext_policy ? `<form data-source-policy>
          <label>Publisher text <select name="policy">
            ${[['rss_only', 'Feed text only'], ['on_demand', 'Fetch on demand'], ['always', 'Fetch on refresh']].map(([value, label]) =>
              `<option value="${value}"${feeds.find(feed => feed.id === sourceDetails.id).fulltext_policy === value ? ' selected' : ''}>${label}</option>`).join('')}
          </select></label><button type="submit">Save text policy</button></form>` : ''}
        <form data-source-settings><label>Display name (empty uses publisher name)
          <input name="title" maxlength="200" value="${escape(sourceDetails.title_override || '')}"></label>
          <label>Color (optional #RRGGBB)<input name="color" maxlength="7" value="${escape(sourceDetails.source_color)}"></label>
          <label>Rules, one per line: keep:words, block:words or mute:words
            <textarea name="rules" rows="5">${escape(sourceDetails.source_rules.map(rule => `${rule.action}:${rule.term}`).join('\n'))}</textarea></label>
          <p>Literal case-insensitive matches on the first 20,000 characters. Keep wins over block, then mute.
            Rules apply when the feed next refreshes; no stories are deleted.</p>
          <button type="submit">Save source settings</button></form></div>` : '';
      let shown = view === 'today' ? edition : entries;
      if (view === 'saved') shown = shown.filter(entry => entry.is_saved);
      if (view === 'watch') shown = shown.filter(entry => {
        try { const feed = new URL(entry.feed_url); return feed.hostname === 'www.youtube.com' && feed.pathname === '/feeds/videos.xml'; }
        catch { return false; }
      });
      if (view === 'watch' && watchLater) shown = shown.filter(entry => entry.is_saved);
      visibleEntries = shown;
      const currentPageSize = view === 'all' || view === 'saved' ? 10 : pageSize;
      const pages = Math.max(1, Math.ceil(shown.length / currentPageSize));
      if (view === 'today') {
        const oldAnchor = root.SNFXReaderEdition.anchor(editionLayout.pages[page]);
        const nextWidth = el('[data-reading]').clientWidth || editionWidth || 780;
        const nextHeight = el('[data-reading]').clientHeight || editionHeight || 600;
        const changed = editionWidth && (editionWidth !== nextWidth || editionHeight !== nextHeight);
        editionWidth = nextWidth;
        editionHeight = nextHeight;
        const options = { height: nextHeight };
        if (document.createElement) Object.assign(options, { measureCard: measureEditionCard, measureHeader: measureEditionHeader });
        editionLayout = root.SNFXReaderEdition.layout(shown, nextWidth, editionMetadata, options);
        if (pendingEditionAnchor) {
          page = root.SNFXReaderEdition.restore(editionLayout, pendingEditionAnchor);
          pendingEditionAnchor = null;
        } else if (changed) page = root.SNFXReaderEdition.restore(editionLayout, oldAnchor);
        page = Math.max(0, Math.min(page, editionLayout.pages.length - 1));
      } else page = Math.max(0, Math.min(page, pages - 1));
      el('[data-heading]').textContent = view === 'today' ? 'Today' : view === 'saved' ? 'Read later'
        : view === 'listen' ? 'Listen' : view === 'watch' ? 'Watch' : view === 'books' ? 'Books'
          : view === 'commonplace' ? 'Commonplace' : 'All stories';
      const bound = editionMetadata?.bound_at ? new Date(editionMetadata.bound_at) : null;
      el('[data-edition-meta]').textContent = view === 'today' && editionMetadata
        ? [editionMetadata.date, bound && !Number.isNaN(bound.getTime()) ? `bound ${bound.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''].filter(Boolean).join(' · ')
        : '';
      const listening = view === 'listen', readingBooks = view === 'books', watching = view === 'watch', readingCommonplace = view === 'commonplace';
      el('[data-edition-bar]').hidden = view !== 'today' || Boolean(selected);
      el('[data-legacy-edition-refresh]').hidden = view !== 'today' || Boolean(selected) || Boolean(editionMetadata);
      el('[data-legacy-edition-refresh]').disabled = root.navigator.onLine === false;
      renderTodayTools();
      el('[data-reading]').hidden = listening || readingBooks || watching || readingCommonplace;
      el('[data-search]').hidden = listening || readingBooks || watching || readingCommonplace || Boolean(selected);
      const listView = view === 'all' || view === 'saved';
      const layoutKey = currentLayoutKey();
      const display = viewLayouts[layoutKey] || { list: 'cards', reader: 'paged' };
      const filteredList = listView && !selected;
      el('[data-search-extras]').hidden = !filteredList || !search || (!matchingSources.length && !matchingBooks.length && !bookSearchError);
      el('[data-search-extras]').innerHTML = `${matchingSources.length ? `<div><h4>Matching sources</h4>
        ${matchingSources.map(feed => `<button type="button" data-scope-feed="${escape(feed.id)}">${escape(feed.title)}</button>`).join('')}</div>` : ''}
        ${matchingBooks.length ? `<div><h4>Matching books</h4>
        ${matchingBooks.map(item => `<button type="button" data-search-book="${escape(item.id)}">${escape(item.title)}</button>`).join('')}
        ${moreBooks ? '<button type="button" data-view="books">Open Books library</button>' : ''}</div>` : ''}
        ${bookSearchError ? `<p role="status">Book search unavailable: ${escape(bookSearchError)}</p>` : ''}
        <p>Source titles and book metadata use text matching; story filters apply to stories.</p>`;
      el('[data-list-tools]').hidden = !listView;
      el('[data-display-options]').hidden = !listView;
      el('[data-display-options] [name="list"]').value = display.list;
      el('[data-display-options] [name="reader"]').value = display.reader;
      el('[data-filters]').hidden = !filteredList;
      el('[data-results]').hidden = !filteredList;
      el('[data-bulk]').hidden = !filteredList;
      el('[data-selection-count]').textContent = `${selectedEntries.size} selected`;
      el('[data-bulk-undo]').hidden = !undoRead;
      el('[data-bulk-other-undo]').hidden = !undoBulk;
      syncBulkAvailability();
      el('[data-filters] [name="saved"]').disabled = view === 'saved';
      el('[data-result-count]').textContent = entries.length
        ? `${resultOffset + 1}–${resultOffset + entries.length} of ${resultTotal} results`
        : resultTotal ? `No results on this page · ${resultTotal} total` : 'No results';
      el('[data-result-prev]').disabled = resultOffset === 0;
      el('[data-result-next]').disabled = resultOffset + entries.length >= resultTotal;
      el('[data-reading-actions]').hidden = listening || readingBooks || watching || readingCommonplace || Boolean(selected);
      el('[data-listen]').hidden = !listening;
      el('[data-listen-refresh]').hidden = !listening;
      el('[data-books]').hidden = !readingBooks;
      el('[data-commonplace]').hidden = !readingCommonplace;
      if (readingCommonplace) renderCommonplace();
      el('[data-youtube]').hidden = true;
      el('[data-watch-later]').hidden = true;
      if (reading.eink) watch?.stopPlayer();
      watch?.show(watching && !reading.eink);
      if (watching && reading.eink) el('[data-status]').textContent = 'Watch is unavailable in e-ink mode.';
      else if (watching && !watch) el('[data-status]').textContent = 'Watch is unavailable because its module did not load.';
      el('[data-watch-later]').textContent = watchLater ? 'Show all videos' : 'Show watch later';
      el('[data-watch-later]').setAttribute('aria-pressed', String(watchLater));
      el('[data-podcast-queue]').innerHTML = episodes.length ? episodes.map(item =>
        `<div class="reader-spotify-item"><div><strong>${escape(item.title)}</strong><p>${escape(item.feed_title)}</p></div>
          ${item.has_audio === false ? '<span>Audio unavailable</span>' : `
          <button type="button" data-podcast-play="${escape(item.id)}">Play</button>
          <button type="button" data-podcast-offline-play="${escape(item.id)}">Play offline</button>
          <button type="button" data-podcast-details="${escape(item.id)}">Details</button>
          <button type="button" data-podcast-download="${escape(item.id)}">Download audio</button>`}
          ${item.has_image ? `<button type="button" data-artwork-download="${escape(item.id)}">Download artwork</button>` : ''}
          <button type="button" data-podcast-delete-download="${escape(item.id)}">Delete audio download</button>
          <button type="button" data-artwork-delete-download="${escape(item.id)}">Delete artwork download</button>
          <button type="button" data-queue-move="-1" data-id="${escape(item.id)}" aria-label="Move ${escape(item.title)} up">Move up</button>
          <button type="button" data-queue-move="1" data-id="${escape(item.id)}" aria-label="Move ${escape(item.title)} down">Move down</button>
          <button type="button" data-episode-state="played" data-id="${escape(item.id)}">Mark played</button>
          <button type="button" data-episode-state="skipped" data-id="${escape(item.id)}">Skip</button>
          <button type="button" data-podcast-remove="${escape(item.id)}">Remove</button></div>`).join('')
        : '<p class="reader-muted">No podcast episodes queued.</p>';
      el('[data-listen-shows]').innerHTML = feeds.filter(feed => feed.kind !== 'youtube').map(feed =>
        `<button type="button" data-listen-show="${escape(feed.id)}">${escape(feed.title)}</button>`).join('')
        || '<p class="reader-muted">No subscribed shows.</p>';
      el('[data-podcast-new]').innerHTML = newEpisodes === null ? '<p class="reader-muted">New episodes are unavailable on this server.</p>'
        : newEpisodes.length ? newEpisodes.map(item =>
        `<div class="reader-spotify-item"><div><strong>${escape(item.title)}</strong><p>${escape(item.feed_title)}</p></div>
          <button type="button" data-podcast-enqueue="${escape(item.id)}">Add to queue</button>
          <button type="button" data-episode-state="library" data-id="${escape(item.id)}">Dismiss</button>
          <button type="button" data-episode-state="played" data-id="${escape(item.id)}">Mark played</button>
          <button type="button" data-episode-state="skipped" data-id="${escape(item.id)}">Skip</button></div>`).join('')
        : '<p class="reader-muted">No new episodes.</p>';
      el('[data-podcast-sweep]').innerHTML = newEpisodes === null ? '' : !sweepAvailable ? '<p class="reader-muted">New episode sweep is unavailable on this server.</p>' : `<button type="button" data-new-sweep>Move expired new episodes to library</button>
        ${lastSweep ? `<p>Last sweep moved ${escape(lastSweep.swept)} episodes${lastSweep.swept_at ? ` · ${escape(lastSweep.swept_at)}` : ''}.</p>
        ${lastSweep.undo ? `<button type="button" data-new-sweep-undo>Undo last sweep (until ${escape(lastSweep.undo.expires_at)})</button>` : ''}` : ''}`;
      el('[data-book-library]').hidden = Boolean(book);
      el('[data-book]').hidden = !book;
      el('[data-book]').innerHTML = book ? `<button type="button" data-books-back>Back to library</button><h4>${escape(book.title)}</h4><div class="reader-actions">
        <button type="button" data-book-prev${book.chapter === 0 ? ' disabled' : ''}>Previous chapter</button>
        <span>${book.chapter + 1} / ${book.chapters.length}</span>
        <button type="button" data-book-next${book.chapter >= book.chapters.length - 1 ? ' disabled' : ''}>Next chapter</button></div>
        ${root.SNFXReaderBookTools.render(book, bookLibrary.collections(), bookMatches, bookDictionary, bookLibrary.settings())}
        <h5>${escape(book.chapters[book.chapter].title)}</h5>
        <div data-book-chapter>${book.position_stale ? '<p class="reader-muted">The saved position belongs to an older version of this text; using chapter progress.</p>' : ''}
        ${readingFlow(book.chapters[book.chapter].text, book.chapters[book.chapter].reading_content, true)}</div>
        <label class="reader-progress">Chapter progress <input type="range" min="0" max="100" step="1"
          value="${Math.round(book.progress * 100)}" data-book-progress></label>
        <p class="reader-muted">Book progress: <span data-book-whole-progress>${Math.round((book.whole_progress || 0) * 100)}%</span> · <span data-book-pace>Reading pace needs more time.</span></p>` : '';
      for (const button of host.querySelectorAll('[data-view]')) {
        button.setAttribute('aria-current', button.dataset.view === view ? 'page' : 'false');
      }
      const story = [...entries, ...edition].find(entry => entry.id === selected);
      const beside = listView && story && display.reader === 'beside';
      const pageEntries = shown.slice(page * currentPageSize, page * currentPageSize + currentPageSize);
      const dateLabel = entry => {
        const date = new Date(entry.published_at || entry.created_at || '');
        return Number.isNaN(date.getTime()) ? 'Undated' : date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
      };
      el('[data-entries]').dataset.listLayout = listView ? display.list : '';
      el('[data-entries]').innerHTML = story && !beside ? '' : view === 'today' ? renderEdition() : shown.length ? pageEntries.map((entry, index) =>
        `${listView && (index === 0 || dateLabel(pageEntries[index - 1]) !== dateLabel(entry)) ? `<h4 class="reader-date-group">${escape(dateLabel(entry))}</h4>` : ''}
        ${listView ? `<div class="reader-list-item">${filteredList ? `<label class="reader-select"><input type="checkbox" data-select-entry="${escape(entry.id)}"${selectedEntries.has(entry.id) ? ' checked' : ''}><span class="reader-visually-hidden">Select ${escape(entry.title)}</span></label>` : ''}` : ''}
        <button type="button" class="reader-entry reader-headline${!listView && index === 0 && page === 0 ? ' reader-cover' : ''}${entry.id === selected ? ' is-selected' : ''}" data-entry="${escape(entry.id)}">
          ${artwork(entry, index === 0)}<span class="reader-headline-copy"><span class="reader-eyebrow">${escape(entry.feed_title)}${entry.is_read ? '' : ' · New'}</span>
          <strong>${escape(entry.title)}</strong><span class="reader-excerpt">${escape(entry.content.slice(0, 180))}${entry.content.length > 180 ? '...' : ''}</span></span></button>${listView ? '</div>' : ''}`).join('')
        : '<div class="reader-empty"><strong>A little room to read.</strong><p>No stories in this view. Add a feed or refresh today’s edition.</p></div>';
      const ai = aiResult && !(aiResult.label === 'summary' && hiddenAi.includes('summary')) && (aiResult.id === selected || aiResult.id === 'edition')
        ? `<section class="reader-ai"><strong>AI-generated ${escape(aiResult.label)}</strong>
          <p>Model: ${escape(aiResult.model)}${aiResult.truncated ? ' · Input was shortened' : ''}</p>
          <div class="reader-copy">${escape(aiResult.text)}</div></section>` : '';
      const related = relatedResult?.id === selected ? `<section class="reader-ai"><strong>Related story suggestions</strong>
        <p>Closest among up to ten recent stories, using ${escape(relatedResult.model)}. Suggestions may be unrelated.</p>
        ${relatedResult.stories.length ? relatedResult.stories.map(item =>
          `<button type="button" class="reader-entry" data-entry="${escape(item.id)}"><span>${escape(item.feed_title)}</span><strong>${escape(item.title)}</strong></button>`).join('')
          : '<p>No other recent stories.</p>'}</section>` : '';
      const also = story?.also?.length ? `<section><strong>Other reports of this story</strong>
        ${story.also.map(item => `<button type="button" class="reader-entry" data-entry="${escape(item.id)}"><span>${escape(item.feed_title)}</span><strong>${escape(item.title)}</strong></button>`).join('')}</section>` : '';
      const video = story ? youtubeId(story.url) : '';
      const author = story && publicLink(story.author_url);
      const discussion = story && publicLink(story.discussion_url);
      const original = story && publicLink(story.url);
      el('[data-story]').innerHTML = story ? `<button type="button" data-back-headlines>Back to headlines</button>
        ${artwork(story, true)}<span class="reader-eyebrow">${escape(story.feed_title)}</span>
        <h4>${escape(story.title)}</h4><details class="reader-story-actions"><summary>Story actions</summary><div class="reader-actions">
          <button type="button" data-save="${escape(story.id)}">${story.is_saved ? (video ? 'Remove from watch later' : 'Remove from read later') : (video ? 'Save for watch later' : 'Save for later')}</button>
          <button type="button" data-offline-story>Save offline</button>
          <button type="button" data-speak-story>Read aloud</button>
          <button type="button" data-share-story>Share</button>
          ${story.audio_url ? `<button type="button" data-podcast-enqueue="${escape(story.id)}">Add podcast to queue</button>` : ''}
          <button type="button" data-related>Find related stories</button>
          ${story.url ? '<button type="button" data-full-text>Fetch publisher text</button>' : ''}
          ${hiddenAi.includes('summary') ? '' : '<button type="button" data-ai="summarize">Summarize</button>'}
          <label>Translate to <select data-language><option value="en">English</option><option value="nl">Dutch</option>
            <option value="fr">French</option><option value="de">German</option><option value="es">Spanish</option></select></label>
          <button type="button" data-ai="translate">Translate</button>
        </div></details>${video ? `<button type="button" data-watch-play="${video}">Load YouTube player</button><div data-video></div>` : ''}
        ${ai}${also}${related}${story.full_content ? '<p class="reader-muted">Text fetched from the publisher.</p>' : ''}
        <p>${story.author_name ? `By ${author ? `<a href="${escape(author)}" target="_blank" rel="noopener noreferrer">${escape(story.author_name)}</a>` : escape(story.author_name)}` : ''}
          ${discussion ? ` · <a href="${escape(discussion)}" target="_blank" rel="noopener noreferrer">Discussion</a>` : ''}</p>
        ${story.position_stale ? '<p class="reader-muted">The saved position belongs to an older version of this text; using reading progress.</p>' : ''}
        ${furtherPosition ? '<p role="status">A further position is available from another session. <button type="button" data-use-further>Continue there</button></p>' : ''}
        ${readingFlow(story.full_content || story.content || 'This feed does not include article text.', story.reading_content, false,
          storyAppearanceOpen, listView ? (display.reader === 'paged' ? 'pages' : 'scroll') : null)}
        <details class="reader-annotations"${storyAnnotationsOpen ? ' open' : ''}><summary>Highlights and notes</summary><div class="reader-actions">
          <button type="button" data-story-note="highlight">Highlight selection</button>
          <button type="button" data-story-note="note">Note selection</button>
          <button type="button" data-story-note="bookmark">Bookmark position</button>
          <label>Color <select data-story-color>${['yellow', 'green', 'blue', 'pink', 'purple', 'orange'].map(color => `<option>${color}</option>`).join('')}</select></label></div>
          ${storyNotes.length ? storyNotes.map(note => `<div class="reader-annotation">${note.quote ? `<blockquote>${escape(note.quote)}</blockquote>` : '<strong>Bookmark</strong>'}
            ${note.body ? `<p>${escape(note.body)}</p>` : ''}${note.anchor_stale ? '<p role="status">Original passage changed; anchor is stale.</p>' : ''}
            <button type="button" data-story-jump="${escape(note.id)}"${note.anchor_stale ? ' disabled' : ''}>Jump</button>
            <button type="button" data-story-edit="${escape(note.id)}">Edit</button>
            <button type="button" data-story-delete="${escape(note.id)}">Delete</button></div>`).join('') : '<p>No annotations yet.</p>'}
          ${storyNotesNext !== null ? '<button type="button" data-story-notes-more>Load more annotations</button>' : ''}</details>
        <label class="reader-progress">${video ? 'Video progress (set manually)' : 'Reading progress'} <input type="range" min="0" max="100" step="1"
          value="${Math.round((story.progress || 0) * 100)}" data-progress="${escape(story.id)}"></label>
        ${original ? `<a href="${escape(original)}" target="_blank" rel="noopener noreferrer">Read the original ↗</a>` : ''}`
        : ai || '<p>Choose a story to start reading.</p>';
      for (const link of el('[data-story]').querySelectorAll('a[data-reader-href]')) {
        const href = publicLink(link.dataset.readerHref);
        if (href) {
          link.href = href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
        }
      }
      el('[data-story]').hidden = !story && !ai;
      el('[data-entries]').hidden = Boolean(story) && !beside;
      el('[data-reading]').classList.toggle('has-story', Boolean(story));
      el('[data-reading]').classList.toggle('reader-beside', Boolean(beside));
      if (watching || listening || readingCommonplace || (readingBooks && !book)) renderPosition([], 'page', 0);
      else if (readingBooks) renderPosition(book.chapters.map(chapter => chapter.title), 'chapter', book.chapter);
      else if (story) {
        const index = shown.findIndex(entry => entry.id === selected);
        renderPosition(index < 0 ? [] : shown.map(entry => entry.folder || entry.feed_title), 'story', index);
      } else if (view === 'today') renderEditionPosition();
      else {
        renderPosition(shown.length ? Array.from({ length: pages }, (_, i) =>
          i === 0 ? 'Headlines' : [...new Set(shown.slice(i * currentPageSize, (i + 1) * currentPageSize)
            .map(entry => entry.folder || entry.feed_title))].join(' / ')) : [], 'page', page);
      }
      const nextFlowKey = readingBooks && book ? `book:${book.id}:${book.chapter}` : story ? `story:${story.id}` : '';
      if (nextFlowKey !== flowKey) { flowAnchor = null; flowKey = nextFlowKey; }
      let bookContentValid = true;
      if (readingBooks && book) {
        try {
          root.SNFXReaderBookContent.render(el('[data-book-chapter] [data-flow-content]'), book.chapters[book.chapter], book);
          root.SNFXReaderBookContent.showHighlights(el('[data-book-chapter] [data-flow-content]'), book);
        } catch (error) {
          bookContentValid = false;
          root.SNFXReaderBookContent.clearHighlights();
          el('[data-status]').textContent = error.message;
        }
      } else root.SNFXReaderBookContent.clearHighlights();
      const viewport = readingBooks ? el('[data-book-chapter] [data-flow-viewport]') : el('[data-story] [data-flow-viewport]');
      if (story && viewport && !readingBooks && !readingCommonplace) root.SNFXReaderStory?.show(viewport, story.reading_content, storyNotes);
      else root.SNFXReaderStory?.clear();
      if (nextFlowKey && viewport && bookContentValid && root.ResizeObserver && root.requestAnimationFrame && root.SNFXReaderFlow) {
        const content = readingBooks ? book.chapters[book.chapter].reading_content : story.reading_content;
        const stored = readingBooks ? book.position : story.position;
        const storedAnchor = stored && stored.content_revision === content?.revision
          ? { paragraph: stored.paragraph_id, offset: stored.offset } : null;
        const initial = flowAnchor || storedAnchor || { fraction: readingBooks ? book.progress : story.progress || 0 };
        const targetBook = readingBooks ? book : null, targetChapter = targetBook?.chapter;
        if (targetBook && (!bookPace || bookPace.id !== targetBook.id || bookPace.chapter !== targetChapter)) {
          updateBookPace(targetBook, targetChapter, targetBook.progress);
        }
        flow = root.SNFXReaderFlow.create(viewport, initial, ({ fraction, anchor }) => {
          if (stored && !content) { el('[data-status]').textContent = 'Exact saved position is unavailable; progress was not overwritten.'; return; }
          if (content?.revision && !anchor && content.paragraphs.some(paragraph => paragraph.text.length)) { el('[data-status]').textContent = 'Reading position could not be located; progress was not overwritten.'; return; }
          const position = anchor && content?.revision
            ? { paragraph_id: anchor.paragraph, offset: anchor.offset, content_revision: content.revision } : undefined;
          if (targetBook) updateBookPace(targetBook, targetChapter, fraction);
          if (targetBook) queueFlowSave(`book:${targetBook.id}:${targetChapter}`, async () => {
            if (targetBook.chapter !== targetChapter) throw new Error('Chapter changed before reading progress could be saved.');
            const result = await request('/books/' + encodeURIComponent(targetBook.id) + '/progress', 'POST',
              { chapter: targetChapter, progress: fraction, revision: targetBook.revision, ...(position ? { position } : {}) });
            Object.assign(targetBook, result);
            const listed = books.find(row => row.id === targetBook.id);
            if (listed) Object.assign(listed, { chapter: targetBook.chapter, progress: targetBook.progress, revision: targetBook.revision });
            if (book === targetBook) {
              el('[data-book-progress]').value = String(Math.round(fraction * 100));
              el('[data-book-whole-progress]').textContent = `${Math.round(result.whole_progress * 100)}%`;
            }
          });
          else if (story) queueFlowSave(`story:${story.id}`, async () => {
            const result = await request('/entries/' + encodeURIComponent(story.id) + '/state', 'POST',
              { progress: fraction, revision: story.revision, ...(position ? { position } : {}) });
            updateEntry(story.id, result);
            if (selected === story.id) el('[data-progress]').value = String(Math.round(fraction * 100));
          });
        });
      }
    }
    async function openEntry(id) {
      stopSpeech();
      selected = id;
      aiResult = null;
      relatedResult = null;
      furtherPosition = null;
      if (![...entries, ...edition].some(row => row.id === id)) {
        search = '';
        el('#reader-search').value = '';
        entries = (await request('/entries')).entries;
      }
      const index = visibleEntries.findIndex(entry => entry.id === id);
      if (index >= 0 && view !== 'today') page = Math.floor(index / (view === 'all' || view === 'saved' ? 10 : pageSize));
      const [detail, notes] = await Promise.all([
        request('/entries/' + encodeURIComponent(id)), request('/entries/' + encodeURIComponent(id) + '/annotations'),
      ]);
      if (![...edition, ...entries].some(row => row.id === id)) entries.unshift(detail);
      updateEntry(id, detail);
      storyNotes = notes.annotations;
      storyNotesNext = notes.next_offset;
      const entry = [...edition, ...entries].find(row => row.id === id);
      render();
      el('[data-reading]').scrollTop = 0;
      if (!entry.is_read) {
        const result = await request('/entries/' + encodeURIComponent(id) + '/read', 'POST', { read: true, revision: entry.revision });
        updateEntry(id, { is_read: true, revision: result.revision });
      }
    }
    async function checkFurtherPosition() {
      if (!selected || !flow || busy || listeners.signal.aborted) return;
      const id = selected;
      const latest = await request('/entries/' + encodeURIComponent(id));
      if (selected !== id || !flow) return;
      if (!latest.position_stale && latest.position && latest.progress > flow.progress() + 0.01) {
        furtherPosition = latest;
        if (!el('[data-use-further]')) {
          const offer = document.createElement('p');
          offer.setAttribute('role', 'status');
          offer.append('A further position is available from another session. ');
          const button = document.createElement('button');
          button.type = 'button'; button.dataset.useFurther = '';
          button.textContent = 'Continue there'; offer.append(button);
          el('[data-story]').prepend(offer);
        }
      }
    }
    function navigate(index) {
      if (!Number.isInteger(index) || index < 0 || index >= position.count || index === position.index) return;
      if (busy) { el('[data-status]').textContent = 'Another Reader operation is still in progress.'; return; }
      stopSpeech();
      if (position.kind === 'chapter') void act(() => saveBookProgress(index, 0));
      else if (position.kind === 'story') void act(() => openEntry(visibleEntries[index].id));
      else { page = index; render(); if (position.kind === 'edition') today.remember(); el('[data-reading]').scrollTop = 0; }
    }
    async function load() {
      const listView = view === 'all' || view === 'saved';
      const params = new URLSearchParams();
      if (search && view !== 'today') params.set('search', search);
      if (listView) {
        for (const [key, value] of Object.entries(filters)) {
          if (key === 'folder' && value) params.set(key, value === 'u:' ? '' : value.slice(2));
          else if (value) params.set(key, value);
        }
        if (view === 'saved' && !filters.saved) params.set('saved', 'true');
        params.set('limit', String(resultLimit));
        params.set('offset', String(resultOffset));
      }
      const includeNames = listView && view !== 'saved' && search && !/[:"]/.test(search);
      const [feedResult, entryResult, editionResult, bookResult, podcastResult, newResult, sweepResult, viewResult, bookSearch] = await Promise.all([
        request('/feeds'), request('/entries' + (params.size ? '?' + params : '')),
        request('/edition' + (editionMetadata?.id ? '?issue=' + encodeURIComponent(editionMetadata.id) : '')), request('/books'), request('/podcasts/queue'),
        request('/podcasts/new').catch(error => { if (error.status === 404) return null; throw error; }),
        request('/podcasts/new/sweep').catch(error => { if (error.status === 404) return null; throw error; }), request('/views'),
        includeNames ? request('/books?' + new URLSearchParams({ search, limit: '5' }))
          .catch(error => ({ error: error.message })) : null]);
      feeds = feedResult.feeds; entries = entryResult.entries; books = bookResult.books;
      matchingSources = includeNames ? feeds.filter(feed => feed.title.toLowerCase().includes(search.toLowerCase())).slice(0, 5) : [];
      matchingBooks = bookSearch?.books || []; moreBooks = Boolean(bookSearch?.next_offset); bookSearchError = bookSearch?.error || '';
      savedViews = viewResult.views; resultTotal = entryResult.total ?? entries.length;
      if (preferencesAvailable === null) {
        try {
          const result = await request('/preferences');
          const prefs = result.preferences.reading;
          viewLayouts = result.preferences.view_layouts || {};
          Object.assign(reading, { columns: prefs.columns, font: prefs.font, size: prefs.fontSize,
            line: prefs.lineHeight, theme: prefs.theme, eink: prefs.theme === 'eink', pageColor: prefs.pageColor, mode: prefs.mode });
          preferenceRevision = result.revision;
          todayPreferences = result.preferences.today || null;
          listenPreferences = result.preferences.listen || null;
          aiPreferences = result.preferences.ai || { hidden: [] };
          preferencesAvailable = true;
        } catch (error) {
          if (error.status !== 404) throw error;
          preferencesAvailable = false;
        }
      }
      if (!aiVisitDone && aiPreferences) {
        aiVisitDone = true;
        void request('/ai/visit', 'POST').then(visit => {
          if (!listeners.signal.aborted) { awaySince = visit.since; renderAiControls({ updatePreferences: false }); }
        }).catch(error => {
          if (!listeners.signal.aborted) {
            aiVisitDone = false;
            el('[data-status]').textContent = 'Away digest is unavailable: ' + error.message;
          }
        });
      }
      episodes = podcastResult.episodes;
      queueRevision = podcastResult.revision;
      newEpisodes = newResult?.episodes || null;
      lastSweep = sweepResult?.last_sweep || null;
      sweepAvailable = sweepResult !== null;
      renderListenPreferences();
      el('[data-refresh-status]').textContent = feedResult.refresh?.available ? ''
        : feedResult.refresh?.error || 'Automatic refresh is unavailable.';
      if (!editionResult.edition) {
        if (today.snapshot) throw new Error('The server did not return the open edition.');
        edition = editionResult.entries; editionMetadata = null; render();
      } else if (today.snapshot) today.receive(editionResult);
      else today.initial(editionResult);
      if (view === 'listen') scheduleAutoDownloads();
    }
    async function refreshList() {
      entries = [];
      resultTotal = 0;
      matchingSources = []; matchingBooks = []; moreBooks = false; bookSearchError = '';
      selectedEntries.clear();
      render();
      await load();
    }
    async function saveBookProgress(chapter, progress, position) {
      const chapterChanged = chapter !== book.chapter;
      const previousChapter = book.chapter;
      if (flow) { flow.destroy(); flow = null; }
      pendingFlowSaves.delete(`book:${book.id}:${previousChapter}`);
      flowAnchor = null;
      bookPace = null;
      const result = await request('/books/' + encodeURIComponent(book.id) + '/progress', 'POST',
        { chapter, progress, revision: book.revision, ...(position ? { position } : {}) });
      Object.assign(book, result);
      if (!position) {
        book.position = null; book.position_stale = false;
      }
      books = (await request('/books')).books;
      render();
      if (chapterChanged) el('[data-books]').scrollTop = 0;
    }
    async function jumpBook(chapter, position, fragment, progress) {
      if (!Number.isInteger(chapter) || chapter < 0 || chapter >= book.chapters.length) throw new Error('Chapter is unavailable.');
      const content = book.chapters[chapter].reading_content;
      if (fragment) {
        const probe = document.createElement('div');
        root.SNFXReaderBookContent.render(probe, book.chapters[chapter], book);
        position = root.SNFXReaderBookContent.fragmentPosition(probe, fragment, content);
        if (!position) throw new Error('This chapter fragment is unavailable.');
      }
      if (position && position.content_revision !== content.revision) throw new Error('This position is stale. Reload the book.');
      if (position && progress === undefined) {
        const all = content.paragraphs;
        const rootParagraph = all.find(paragraph => paragraph.id === 'epub:0');
        const paragraphs = rootParagraph ? [rootParagraph] : all;
        const index = paragraphs.findIndex(paragraph => paragraph.id === position.paragraph_id);
        const total = paragraphs.reduce((sum, paragraph) => sum + paragraph.text.length, 0);
        if (index >= 0 && total) {
          progress = (paragraphs.slice(0, index).reduce((sum, paragraph) => sum + paragraph.text.length, 0) + position.offset) / total;
        }
      }
      await saveBookProgress(chapter, Math.max(0, Math.min(1, progress ?? 0)), position || undefined);
    }
    function updateEntry(id, changes) {
      for (const entry of [...entries, ...edition]) if (entry.id === id) Object.assign(entry, changes);
    }
    function queueFlowSave(key, work) {
      pendingFlowSaves.set(key, work);
      Promise.resolve().then(flushFlowSaves);
    }
    function flushFlowSaves() {
      if (busy || !pendingFlowSaves.size || listeners.signal.aborted) return;
      const [key, work] = pendingFlowSaves.entries().next().value;
      pendingFlowSaves.delete(key);
      void act(work);
    }
    async function act(work, isCurrent = () => true) {
      if (busy) { el('[data-status]').textContent = 'Another Reader operation is still in progress.'; return; }
      busy = true;
      el('[data-status]').textContent = 'Working…';
      try {
        const message = await work();
        if (!listeners.signal.aborted && isCurrent()) el('[data-status]').textContent = message || '';
      }
      catch (error) { if (!listeners.signal.aborted && isCurrent()) el('[data-status]').textContent = error.message; }
      finally { busy = false; flushFlowSaves(); }
    }
    host.addEventListener('error', event => {
      const image = event.target;
      if (!image.matches?.('[data-artwork]')) return;
      failedImages.add(image.dataset.artwork);
      image.hidden = true;
      image.parentElement.querySelector('.reader-image-error').hidden = false;
    }, { capture: true, signal: listeners.signal });
    let gesture = null, pullTouch = null, suppressClickUntil = 0, preview = null, settleTimer = 0, wheelTimer = 0, wheelDistance = 0, wheelBlockedUntil = 0;
    function clearPreview() {
      root.clearTimeout(settleTimer);
      preview?.remove(); preview = null;
      flow?.cancelPreview();
      const entriesNode = el('[data-entries]');
      entriesNode.style.transform = '';
      entriesNode.style.transition = '';
    }
    function dragPreview(dx) {
      if (reading.eink || root.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      if (flow && (selected || view === 'books')) { flow.preview(dx); return; }
      if (view !== 'today' || selected || position.kind !== 'edition') return;
      const entriesNode = el('[data-entries]'), width = entriesNode.getBoundingClientRect().width;
      if (!width) return;
      const adjacent = page + (dx < 0 ? 1 : -1), valid = adjacent >= 0 && adjacent < position.count;
      const scale = entriesNode.clientWidth / width;
      const movement = (valid ? dx : dx * .2) * scale, logicalWidth = entriesNode.clientWidth + (mobile?.matches ? 12 : 20);
      if (!preview) {
        preview = document.createElement('div');
        preview.className = 'reader-drag-preview';
        preview.setAttribute('aria-hidden', 'true');
        el('[data-reading]').appendChild(preview);
      }
      if (preview.dataset.page !== String(adjacent)) {
        preview.dataset.page = String(adjacent);
        preview.innerHTML = valid ? renderEdition(adjacent) : '';
      }
      entriesNode.style.transform = `translateX(${movement}px)`;
      preview.style.transform = `translateX(${movement + (dx < 0 ? logicalWidth : -logicalWidth)}px)`;
    }
    function settleDrag(dx, commit) {
      if (flow && (selected || view === 'books')) {
        if (commit && dx < 0 && selected && flow.atEnd()) {
          flow.cancelPreview();
          navigate(position.index + 1);
          return;
        }
        flow.settle(dx, commit, !reading.eink && !root.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
        return;
      }
      if (!preview) {
        if (commit) {
          const direction = dx < 0 ? 1 : -1;
          navigate(position.index + direction);
        }
        return;
      }
      const entriesNode = el('[data-entries]'), width = entriesNode.clientWidth + (mobile?.matches ? 12 : 20);
      const direction = dx < 0 ? 1 : -1;
      const valid = page + direction >= 0 && page + direction < position.count;
      commit = commit && valid;
      entriesNode.style.transition = preview.style.transition = 'transform 220ms ease';
      entriesNode.style.transform = `translateX(${commit ? -direction * width : 0}px)`;
      preview.style.transform = `translateX(${commit ? 0 : direction * width}px)`;
      settleTimer = root.setTimeout(() => {
        clearPreview();
        if (commit) navigate(position.index + direction);
      }, 220);
    }
    host.addEventListener('pointerdown', event => {
      gesture = null;
      suppressClickUntil = 0;
      clearPreview();
      if (!event.isPrimary || !['touch', 'pen'].includes(event.pointerType) || busy) return;
      const zone = event.target.closest('[data-entries], [data-story], [data-book-chapter]');
      if (!zone || event.target.closest('a, input, select, textarea, audio, video, iframe, [contenteditable="true"], button:not([data-entry])')) return;
      if (root.getSelection()?.toString()) return;
      const listGesture = mobile?.matches && (view === 'all' || view === 'saved') && !selected && zone === el('[data-entries]');
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now(), zone, axis: '',
        row: listGesture ? event.target.closest('[data-entry]')?.dataset.entry : null,
        pull: listGesture && event.pointerType === 'pen' && el('[data-reading]').scrollTop <= 0 };
    }, { passive: true, signal: listeners.signal });
    host.addEventListener('pointermove', event => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (!gesture.axis && Math.hypot(dx, dy) >= 8) gesture.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (gesture.axis === 'y' && !gesture.pull) { gesture = null; clearPreview(); }
      else if (gesture.axis === 'x' && !gesture.row) dragPreview(dx);
    }, { passive: true, signal: listeners.signal });
    host.addEventListener('pointercancel', () => { gesture = null; clearPreview(); }, { passive: true, signal: listeners.signal });
    host.addEventListener('touchstart', event => {
      pullTouch = null;
      if (event.touches.length !== 1 || busy || !mobile?.matches || selected
          || !['all', 'saved'].includes(view) || el('[data-reading]').scrollTop > 0
          || !event.target.closest('[data-entries]')
          || event.target.closest('a, input, select, textarea, audio, video, iframe, [contenteditable="true"], button:not([data-entry])')
          || root.getSelection()?.toString()) return;
      const touch = event.touches[0];
      pullTouch = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
    }, { passive: true, signal: listeners.signal });
    host.addEventListener('touchcancel', () => { pullTouch = null; }, { passive: true, signal: listeners.signal });
    host.addEventListener('touchend', event => {
      const start = pullTouch;
      pullTouch = null;
      if (!start || event.touches.length || busy || root.getSelection()?.toString()) return;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === start.id);
      if (!touch) return;
      const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
      if (dy > 100 && dy > Math.abs(dx) * 1.2) {
        suppressClickUntil = performance.now() + 400;
        void act(refreshFeeds);
      }
    }, { passive: true, signal: listeners.signal });
    host.addEventListener('pointerup', event => {
      const start = gesture;
      gesture = null;
      if (!start || event.pointerId !== start.id || !start.zone.contains(event.target) || root.getSelection()?.toString()) return;
      const dx = event.clientX - start.x, vertical = event.clientY - start.y, dy = Math.abs(vertical);
      if (start.pull && vertical > 100 && vertical > Math.abs(dx) * 1.2) {
        suppressClickUntil = performance.now() + 400;
        void act(refreshFeeds);
        return;
      }
      if (Math.abs(dx) < 8 || Math.abs(dx) <= dy * 1.2) { clearPreview(); return; }
      suppressClickUntil = performance.now() + 400;
      const elapsed = Math.max(1, performance.now() - start.at);
      if (start.row) {
        if (Math.abs(dx) > 96 || (Math.abs(dx) > 60 && Math.abs(dx) / elapsed > .5)) void act(async () => {
          if (root.navigator.onLine === false) throw new Error('Swipe actions are unavailable offline.');
          const entry = entries.find(item => item.id === start.row);
          if (!entry) throw new Error('Story is unavailable.');
          if (dx > 0) {
            if (entry.is_read) return 'Story is already read.';
            await request('/entries/' + encodeURIComponent(entry.id) + '/read', 'POST', { read: true, revision: entry.revision });
          } else {
            if (entry.is_saved) return 'Story is already saved.';
            await request('/entries/' + encodeURIComponent(entry.id) + '/state', 'POST', { saved: true, revision: entry.revision });
          }
          await refreshList();
          return dx > 0 ? 'Story marked read.' : 'Story saved for later.';
        });
        return;
      }
      settleDrag(dx, Math.abs(dx) > 96 || (Math.abs(dx) > 60 && Math.abs(dx) / elapsed > .5));
    }, { passive: true, signal: listeners.signal });
    host.addEventListener('wheel', event => {
      const inEdition = view === 'today' && !selected && position.kind === 'edition' && event.target.closest('[data-entries]');
      const inFlow = flow && (selected || view === 'books') && event.target.closest('[data-flow-viewport]');
      if ((!inEdition && !inFlow) || busy || event.ctrlKey ||
          event.target.closest('a, button:not([data-entry]), input, select, textarea, audio, video, iframe, [contenteditable]') ||
          root.getSelection()?.toString() || Math.abs(event.deltaX) <= 2 || Math.abs(event.deltaX) <= Math.abs(event.deltaY) * .8) return;
      event.preventDefault();
      root.clearTimeout(wheelTimer);
      if (performance.now() < wheelBlockedUntil) return;
      wheelDistance -= event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el('[data-reading]').clientWidth : 1);
      dragPreview(wheelDistance);
      wheelTimer = root.setTimeout(() => {
        const distance = wheelDistance;
        wheelDistance = 0;
        const commit = Math.abs(distance) > (reading.eink ? 150 : 96);
        if (commit) wheelBlockedUntil = performance.now() + 350;
        settleDrag(distance, commit);
      }, 120);
    }, { passive: false, signal: listeners.signal });
    host.addEventListener('click', event => {
      if (performance.now() >= suppressClickUntil || event.detail === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { capture: true, signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-ai-preferences-form]')) return;
      event.preventDefault();
      const form = event.target;
      void act(async () => {
        const hidden = ['summary', 'today', 'digest'].filter(kind => form.elements[kind].checked);
        const result = await request('/preferences', 'PATCH', { revision: preferenceRevision, changes: { ai: { hidden } } });
        preferenceRevision = result.revision;
        aiPreferences = result.preferences.ai;
        if (hidden.includes('digest')) awayDigest = null;
        await load();
        return 'AI preferences saved.';
      });
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-today-options]')) return;
      event.preventDefault();
      const form = event.target;
      const checked = name => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map(input => input.value);
      const available = name => new Set([...form.querySelectorAll(`input[name="${name}"]`)].map(input => input.value));
      const folders = available('folder'), feedIds = available('feed');
      const changes = {
        evening: form.querySelector('[name="evening"]').checked,
        weekend: form.querySelector('[name="weekend"]').checked,
        excluded_folders: [...todayPreferences.excluded_folders.filter(folder => !folders.has(folder)), ...checked('folder')],
        excluded_feed_ids: [...todayPreferences.excluded_feed_ids.filter(id => !feedIds.has(id)), ...checked('feed')],
      };
      void act(async () => { await today.savePreferences(changes); return 'Edition options saved.'; });
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-add]')) return;
      event.preventDefault();
      void act(async () => {
        discovery = [];
        render();
        const result = await request('/discover', 'POST', { url: el('#reader-url').value.trim() });
        discovery = result.feeds;
        render();
        return `${discovery.length} source${discovery.length === 1 ? '' : 's'} found. Choose one to subscribe.`;
      });
    }, { signal: listeners.signal });
    host.addEventListener('input', event => {
      if (event.target.matches('#reader-url') && discovery.length) {
        discovery = [];
        render();
      }
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-search]')) return;
      event.preventDefault();
      search = el('#reader-search').value.trim();
      savedViewId = null; view = 'all'; selected = null; resultOffset = 0; page = 0;
      void act(refreshList);
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-display-options]')) return;
      event.preventDefault();
      const form = event.target;
      void act(async () => {
        if (preferenceRevision === null) throw new Error('Reader preferences are unavailable.');
        const key = currentLayoutKey();
        const result = await request('/view-layout', 'PATCH', {
          revision: preferenceRevision, key, list: form.elements.list.value, reader: form.elements.reader.value,
        });
        preferenceRevision = result.revision;
        viewLayouts = result.layouts;
        render();
        return 'View layout saved.';
      });
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-filters]')) return;
      event.preventDefault();
      for (const key of Object.keys(filters)) filters[key] = el(`[data-filters] [name="${key}"]`).value;
      resultOffset = 0; page = 0;
      void act(refreshList);
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-source-settings]')) return;
      event.preventDefault();
      const form = event.target;
      void act(async () => {
        if (!sourceDetails) throw new Error('Open source settings first.');
        const rules = form.elements.rules.value.split(/\r?\n/).filter(line => line.trim()).map(line => {
          const separator = line.indexOf(':');
          if (separator < 0) throw new Error('Each rule needs an action and a colon.');
          return { action: line.slice(0, separator).trim().toLowerCase(), term: line.slice(separator + 1).trim() };
        });
        sourceDetails = await request('/source-settings/' + encodeURIComponent(sourceDetails.id), 'PATCH', {
          revision: sourceDetails.source_revision, title: form.elements.title.value.trim() || null,
          color: form.elements.color.value.trim(), rules,
        });
        try {
          feeds = (await request('/feeds')).feeds;
          render();
          await load();
        } catch (error) {
          throw new Error(`Source settings were saved, but the list could not be refreshed: ${error.message}`);
        }
        return 'Source settings saved; rules apply on the next refresh.';
      });
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-source-policy]')) return;
      event.preventDefault();
      const policy = event.target.elements.policy.value;
      void act(async () => {
        if (!sourceDetails) throw new Error('Open source settings first.');
        await request('/feeds/' + encodeURIComponent(sourceDetails.id), 'PATCH', { fulltextPolicy: policy });
        await load();
        return 'Publisher text policy saved.';
      });
    }, { signal: listeners.signal });
    host.addEventListener('submit', event => {
      if (!event.target.matches('[data-commonplace-filter]')) return;
      event.preventDefault();
      const form = event.target;
      commonplaceQuery = { search: form.elements.search.value.trim(), source: form.elements.source.value, kind: form.elements.kind.value };
      void act(async () => { await loadCommonplace(); render(); });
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
    host.addEventListener('submit', event => {
      if (!book) return;
      if (event.target.matches('[data-book-search]')) {
        event.preventDefault();
        const query = String(new FormData(event.target).get('query')).trim();
        if (query) void act(async () => {
          bookMatches = (await request('/books/' + encodeURIComponent(book.id) + '/search?q=' + encodeURIComponent(query))).matches;
          render();
          el('[data-book-search]').closest('details').open = true;
          return bookMatches.length ? `${bookMatches.length} matches found.` : 'No matches found.';
        });
      } else if (event.target.matches('[data-book-dictionary]')) {
        event.preventDefault();
        const word = String(new FormData(event.target).get('word')).trim();
        const targetBook = book, generation = ++dictionaryGeneration;
        const isCurrent = () => !listeners.signal.aborted && view === 'books'
          && book === targetBook && dictionaryGeneration === generation;
        bookDictionary = null;
        event.target.closest('.book-popover').querySelector('[data-book-panel]').replaceChildren();
        void act(async () => {
          activeDictionary = generation;
          try {
            const result = await request('/books/provider/dictionary', 'POST', { word });
            if (!isCurrent()) return;
            bookDictionary = result;
            render();
            el('[data-book-dictionary]').closest('details').open = true;
          } finally {
            if (activeDictionary === generation) activeDictionary = null;
          }
        }, isCurrent);
      } else if (event.target.matches('[data-book-metadata]')) {
        event.preventDefault();
        const data = new FormData(event.target);
        const lines = key => String(data.get(key)).split('\n').map(value => value.trim()).filter(Boolean);
        const name = String(data.get('series')).trim();
        void act(async () => {
          const result = await request('/books/' + encodeURIComponent(book.id), 'PATCH', {
            revision: book.revision, title: String(data.get('title')).trim(),
            authors: lines('authors'), creators: lines('creators'),
            series: name ? { name, position: String(data.get('seriesPosition')).trim() } : null,
          });
          Object.assign(book, result);
          render();
          return 'Book details saved.';
        });
      }
    }, { signal: listeners.signal });
    host.addEventListener('change', event => {
      if (event.target.matches('[data-select-entry]')) {
        if (event.target.checked) selectedEntries.add(event.target.dataset.selectEntry);
        else selectedEntries.delete(event.target.dataset.selectEntry);
        el('[data-selection-count]').textContent = `${selectedEntries.size} selected`;
      }
      if (event.target.matches('[data-book-collection]') && book) {
        const id = event.target.dataset.bookCollection, checked = event.target.checked;
        void act(async () => {
          const base = '/books/collections/' + encodeURIComponent(id) + '/books';
          await request(checked ? base : base + '/' + encodeURIComponent(book.id),
            checked ? 'POST' : 'DELETE', checked ? { book_id: book.id } : undefined);
          invalidateDictionary(); book = await request('/books/' + encodeURIComponent(book.id));
          await bookLibrary.refresh();
          render();
        });
      }
      if (event.target.matches('[data-sleep]')) {
        sleepTimer?.(); sleepTimer = null;
        try {
          if (event.target.value && !playing) throw new Error('Play an episode before setting a sleep timer.');
          if (event.target.value === 'chapter') {
            const next = chapters.find(chapter => chapter.startTime > el('[data-podcast-player]').currentTime);
            if (!next || detailsEpisode?.id !== playing?.id) throw new Error('Load chapters for the playing episode first.');
            sleepTimer = root.SNFXReaderMedia.createSleepTimer(el('[data-podcast-player]'), { mode: 'chapter', nextChapterTime: next.startTime });
          } else if (event.target.value) {
            sleepTimer = root.SNFXReaderMedia.createSleepTimer(el('[data-podcast-player]'),
              event.target.value === 'episode' ? 'episode' : Number(event.target.value));
          }
        } catch (error) { event.target.value = ''; reportAudioError(error); }
      }
      if (event.target.matches('[data-flow-columns], [data-flow-font], [data-flow-size], [data-flow-line], [data-flow-theme], [data-flow-color], [data-flow-mode]')) {
        if (event.target.matches('[data-flow-columns]')) reading.columns = event.target.value;
        if (event.target.matches('[data-flow-font]')) reading.font = event.target.value;
        if (event.target.matches('[data-flow-size]')) reading.size = Number(event.target.value);
        if (event.target.matches('[data-flow-line]')) reading.line = Number(event.target.value);
        if (event.target.matches('[data-flow-theme]')) { reading.theme = event.target.value; reading.eink = reading.theme === 'eink'; }
        if (event.target.matches('[data-flow-color]')) reading.pageColor = event.target.value;
        if (event.target.matches('[data-flow-mode]')) reading.mode = event.target.value;
        render();
        if (preferenceRevision !== null) void act(async () => {
          const result = await request('/preferences', 'PATCH', { revision: preferenceRevision, changes: { reading: {
            columns: reading.columns, font: reading.font, fontSize: reading.size, lineHeight: reading.line,
            theme: reading.theme, pageColor: reading.pageColor, mode: reading.mode } } });
          preferenceRevision = result.revision;
        });
      }
      if (event.target.matches('[data-progress]')) {
        const id = event.target.dataset.progress;
        const progress = Number(event.target.value) / 100;
        void act(async () => {
          const story = [...entries, ...edition].find(entry => entry.id === id);
          if (!story) throw new Error('The selected story is unavailable.');
          const result = await request('/entries/' + encodeURIComponent(id) + '/state', 'POST', { progress, revision: story.revision });
          flow?.destroy(); flow = null; flowAnchor = null;
          updateEntry(id, { progress, revision: result.revision, position: null, position_stale: false });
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
          invalidateDictionary(); book = await request('/books/' + encodeURIComponent(added.id));
          bookMatches = [];
          void bookLibrary.refresh();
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
    host.addEventListener('submit', event => {
      if (event.target.matches('[data-show-settings]')) {
        event.preventDefault();
        const form = event.target, feed = settingsFeed;
        void act(async () => {
          if (!feed?.id) throw new Error('Show settings are unavailable.');
          const settings = { arrival: form.elements.arrival.value, play_order: form.elements.play_order.value,
            speed: Number(form.elements.speed.value), skip_intro: Number(form.elements.skip_intro.value),
            skip_outro: Number(form.elements.skip_outro.value), trim_silence: form.elements.trim_silence.value,
            voice_boost: form.elements.voice_boost.value, keep_downloads: form.elements.keep_downloads.value };
          showSettings = (await request('/media/shows/' + encodeURIComponent(feed.id) + '/settings', 'PUT', settings)).settings;
          if (playing?.feed_id === feed.id) await configurePodcast(showSettings);
          renderShowSettings();
          scheduleAutoDownloads();
          return 'Show settings saved.';
        });
      }
      if (event.target.matches('[data-listen-preferences-form]')) {
        event.preventDefault();
        const form = event.target;
        void act(async () => {
          if (preferenceRevision === null || !listenPreferences) throw new Error('Global listening preferences are unavailable.');
          const listen = { trim_silence: form.elements.trim_silence.checked, voice_boost: form.elements.voice_boost.checked,
            auto_downloads_enabled: form.elements.auto_downloads_enabled.checked,
            auto_download_limit: Number(form.elements.auto_download_limit.value), continue_new: form.elements.continue_new.checked };
          const result = await request('/preferences', 'PATCH', { revision: preferenceRevision, changes: { listen } });
          if (!result.preferences?.listen) throw new Error('The server did not confirm listening preferences.');
          preferenceRevision = result.revision;
          listenPreferences = result.preferences.listen;
          if (playing && activeShowSettings) await configurePodcast(activeShowSettings);
          renderListenPreferences();
          scheduleAutoDownloads();
          return 'Listening defaults saved.';
        });
      }
    }, { signal: listeners.signal });
    host.addEventListener('click', event => {
      const articleLink = event.target.closest('[data-reader-href]');
      if (articleLink && el('[data-story]').contains(articleLink)) {
        return;
      }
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
      const queueMove = event.target.closest('[data-queue-move]');
      const episodeState = event.target.closest('[data-episode-state]');
      const offlinePlay = event.target.closest('[data-podcast-offline-play]');
      const podcastDetails = event.target.closest('[data-podcast-details]');
      const listenShow = event.target.closest('[data-listen-show]');
      const downloadAudio = event.target.closest('[data-podcast-download]');
      const downloadImage = event.target.closest('[data-artwork-download]');
      const deleteAudio = event.target.closest('[data-podcast-delete-download]');
      const deleteImage = event.target.closest('[data-artwork-delete-download]');
      const continueBook = event.target.closest('[data-continue-book]');
      const subscribe = event.target.closest('[data-subscribe]');
      const openView = event.target.closest('[data-open-view]');
      const renameView = event.target.closest('[data-rename-view]');
      const deleteView = event.target.closest('[data-delete-view]');
      const scopeFeed = event.target.closest('[data-scope-feed]');
      const scopeFolder = event.target.closest('[data-scope-folder]');
      const renameFolder = event.target.closest('[data-rename-folder]');
      const sourceOpen = event.target.closest('[data-source-details-open]');
      const searchBook = event.target.closest('[data-search-book]');
      if (searchBook) void act(async () => {
        stopSpeech();
        book = await request('/books/' + encodeURIComponent(searchBook.dataset.searchBook));
        bookMatches = []; view = 'books'; selected = null; savedViewId = null;
        render();
      });
      if (sourceOpen) void act(async () => {
        sourceDetails = await request('/source-settings/' + encodeURIComponent(sourceOpen.dataset.sourceDetailsOpen));
        render();
      });
      if (event.target.closest('[data-source-details-close]')) { sourceDetails = null; render(); }
      if (event.target.closest('[data-source-retry]')) void act(async () => {
        const feed = feeds.find(row => row.id === sourceDetails?.id);
        if (!feed) throw new Error('Source is unavailable.');
        await request('/feeds', 'POST', { url: feed.url });
        sourceDetails = await request('/source-settings/' + encodeURIComponent(feed.id));
        await load();
        return 'Source refreshed.';
      });
      const bulkRead = event.target.closest('[data-bulk-read]');
      const bulkAction = event.target.closest('[data-bulk-action]');
      if (bulkRead) void act(async () => {
        if (root.navigator.onLine === false) throw new Error('Bulk actions are unavailable offline.');
        const chosen = entries.filter(entry => selectedEntries.has(entry.id));
        if (!chosen.length) throw new Error('Select at least one story.');
        const read = bulkRead.dataset.bulkRead === 'true';
        const result = await request('/entries/read-batch', 'POST',
          { entries: chosen.map(entry => ({ id: entry.id, revision: entry.revision })), read });
        undoRead = result.undo;
        await refreshList();
        return `${result.entries.length} stories marked ${read ? 'read' : 'unread'}.`;
      });
      if (event.target.closest('[data-bulk-undo]') && undoRead) void act(async () => {
        if (root.navigator.onLine === false) throw new Error('Undo is unavailable offline.');
        await request('/entries/read-batch/undo', 'POST', { token: undoRead.token });
        undoRead = null;
        await refreshList();
        return 'Mark read undone.';
      });
      if (bulkAction) void act(async () => {
        if (root.navigator.onLine === false) throw new Error('Bulk actions are unavailable offline.');
        const chosen = entries.filter(entry => selectedEntries.has(entry.id));
        if (!chosen.length) throw new Error('Select at least one story.');
        const kind = bulkAction.dataset.bulkAction;
        const result = await request('/bulk/' + encodeURIComponent(kind), 'POST',
          { entries: chosen.map(entry => ({ id: entry.id, revision: entry.revision })),
            ...(kind === 'listen' ? { queueRevision } : {}) });
        undoBulk = result.undo;
        await refreshList();
        return kind === 'listen' ? `${result.changed} episodes added to the Reader queue.`
          : `${result.changed} stories saved for later.`;
      });
      if (event.target.closest('[data-bulk-other-undo]') && undoBulk) void act(async () => {
        if (root.navigator.onLine === false) throw new Error('Undo is unavailable offline.');
        await request('/bulk-undo', 'POST', { token: undoBulk.token });
        undoBulk = null;
        await refreshList();
        return 'Bulk action undone.';
      });
      if (scopeFeed || scopeFolder) void act(async () => {
        filters = { feed_id: scopeFeed?.dataset.scopeFeed || '', folder: scopeFolder?.dataset.scopeFolder || '',
          kind: '', read: '', saved: '' };
        savedViewId = null;
        search = ''; el('#reader-search').value = '';
        view = 'all'; selected = null; resultOffset = 0; page = 0;
        await refreshList();
        if (mobile?.matches) el('[data-reader-menu]').open = false;
      });
      if (renameFolder) void act(async () => {
        const from = renameFolder.dataset.renameFolder;
        const to = root.prompt('Rename folder (leave empty to ungroup its sources):', from);
        if (to === null) return;
        await request('/folders', 'PATCH', { from, to: to.trim() });
        if (filters.folder === 'g:' + from) filters.folder = to.trim() ? 'g:' + to.trim() : 'u:';
        preferencesAvailable = null;
        await refreshList();
        return to.trim() ? 'Folder renamed.' : 'Sources ungrouped.';
      });
      if (event.target.closest('[data-save-view]')) void act(async () => {
        const query = search;
        const scope = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
        if (view === 'saved' && !scope.saved) scope.saved = 'true';
        if (!query.trim() && !Object.keys(scope).length) throw new Error('Apply a search or filter to save.');
        const name = root.prompt('Name this search:');
        if (name === null) return;
        await request('/views', 'POST', { name, query, filters: scope });
        savedViews = (await request('/views')).views;
        render();
        return 'Search saved.';
      });
      if (openView) void act(async () => {
        const item = savedViews.find(row => row.id === openView.dataset.openView);
        if (!item) throw new Error('Saved search is unavailable.');
        filters = { feed_id: '', folder: '', kind: '', read: '', saved: '', ...item.filters };
        savedViewId = item.id; search = item.query; el('#reader-search').value = search;
        view = 'all'; selected = null; resultOffset = 0; page = 0;
        await refreshList();
      });
      if (renameView) void act(async () => {
        const item = savedViews.find(row => row.id === renameView.dataset.renameView);
        if (!item) throw new Error('Saved search is unavailable.');
        const name = root.prompt('Rename search:', item.name);
        if (name === null) return;
        await request('/views/' + encodeURIComponent(item.id), 'PATCH', { name, revision: item.revision });
        savedViews = (await request('/views')).views;
        render();
      });
      if (deleteView) void act(async () => {
        const item = savedViews.find(row => row.id === deleteView.dataset.deleteView);
        if (!item) throw new Error('Saved search is unavailable.');
        if (!root.confirm(`Delete saved search "${item.name}"?`)) return;
        await request('/views/' + encodeURIComponent(item.id), 'DELETE', { revision: item.revision });
        savedViews = (await request('/views')).views;
        render();
      });
      if (event.target.closest('[data-result-prev]') && resultOffset > 0) void act(async () => {
        resultOffset = Math.max(0, resultOffset - resultLimit); page = 0; await refreshList();
      });
      if (event.target.closest('[data-result-next]') && resultOffset + entries.length < resultTotal) void act(async () => {
        resultOffset += resultLimit; page = 0; await refreshList();
      });
      if (subscribe) void act(async () => {
        const source = discovery[Number(subscribe.dataset.subscribe)];
        if (!source) throw new Error('Preview the source again before subscribing.');
        if (feeds.some(feed => feed.url === source.url)) throw new Error('This source is already subscribed.');
        await request('/feeds', 'POST', { url: source.url, folder: el('#reader-folder').value });
        await load();
        return `Subscribed to ${source.title}.`;
      });
      const earlier = event.target.closest('[data-today-issue]');
      const unhold = event.target.closest('[data-today-unhold]');
      if (event.target.closest('[data-today-history]')) void act(() => today.loadHistory());
      if (earlier) void act(() => today.open(earlier.dataset.todayIssue));
      if (event.target.closest('[data-today-current]')) void act(() => today.current());
      if (event.target.closest('[data-today-refresh]')) void act(() => today.refresh());
      if (event.target.closest('[data-today-add]')) void act(() => today.add());
      if (unhold) void act(() => today.unhold(unhold.dataset.todayUnhold));
      if (event.target.closest('[data-today-lead], [data-today-hold], [data-today-less]')) void act(async () => {
        const story = edition.find(entry => entry.id === el('[data-today-story]')?.value);
        if (!story) throw new Error('The selected edition story is unavailable.');
        if (event.target.closest('[data-today-lead]')) await today.lead(story.id);
        else if (event.target.closest('[data-today-hold]')) await today.hold(story.id);
        else await today.less(story.feed_id);
      });
      if (event.target.closest('[data-today-undo-less]')) void act(() => today.undoLess());
      if (event.target.closest('[data-legacy-edition-refresh]')) void act(async () => {
        if (root.navigator.onLine === false) throw new Error('This edition action is unavailable offline.');
        const result = await request('/edition/refresh', 'POST');
        if (result.edition) today.initial(result);
        else { edition = result.entries; page = 0; failedImages.clear(); render(); }
      });
      if (mobile?.matches && event.target.closest('[data-edition-current]')) {
        event.preventDefault();
        el('[data-edition-sheet-choices]').innerHTML = el('[data-edition-choices]').innerHTML;
        el('[data-edition-sheet]').showModal();
      }
      if (event.target.closest('[data-close-edition-sheet]')) el('[data-edition-sheet]').close();
      if (continueBook) void act(async () => {
        invalidateDictionary();
        book = await request('/books/' + encodeURIComponent(continueBook.dataset.continueBook));
        bookMatches = [];
        void bookLibrary.refresh();
        view = 'books'; selected = null; page = 0; render();
      });
      if (event.target.closest('[data-mark-remaining]')) void act(async () => {
        const remaining = visibleEntries.filter(entry => !entry.is_read);
        if (!remaining.length) return 'All stories are already read.';
        const result = await request('/entries/read-batch', 'POST',
          { entries: remaining.map(entry => ({ id: entry.id, revision: entry.revision })), read: true,
            ...(editionMetadata?.id ? { edition_id: editionMetadata.id } : {}) });
        for (const row of result.entries) updateEntry(row.id, { is_read: row.is_read, revision: row.revision });
        undoRead = result.undo;
        render();
        return `${result.entries.length} stories marked read.`;
      });
      if (event.target.closest('[data-undo-remaining]') && undoRead) void act(async () => {
        const result = await request('/entries/read-batch/undo', 'POST', { token: undoRead.token });
        for (const row of result.entries) updateEntry(row.id, { is_read: row.is_read, revision: row.revision });
        undoRead = null;
        render();
        return 'Mark read undone.';
      });
      const flowTurn = event.target.closest('[data-flow-turn]');
      if (flowTurn && flow && !busy) {
        const direction = Number(flowTurn.dataset.flowTurn);
        if (!flow.turn(direction) && direction > 0 && selected && flow.atEnd()) navigate(position.index + 1);
      }
      if (enqueue) void act(async () => {
        await request('/podcasts/queue', 'POST', { id: enqueue.dataset.podcastEnqueue });
        await Promise.all([refreshPodcastQueue(), refreshNewEpisodes()]);
        render();
        return 'Podcast added to the queue.';
      });
      if (event.target.closest('[data-new-sweep]')) void act(async () => {
        const result = await request('/podcasts/new/sweep', 'POST', {});
        lastSweep = (await request('/podcasts/new/sweep')).last_sweep;
        await refreshNewEpisodes();
        render();
        return `${result.swept} expired new episodes moved to library.`;
      });
      if (event.target.closest('[data-new-sweep-undo]')) void act(async () => {
        if (!lastSweep?.undo?.token) throw new Error('The sweep undo receipt is unavailable.');
        const result = await request('/podcasts/new/sweep/undo', 'POST', { token: lastSweep.undo.token });
        lastSweep = (await request('/podcasts/new/sweep')).last_sweep;
        await refreshNewEpisodes();
        render();
        return `${result.restored} episodes restored to New.`;
      });
      if (queueMove) void act(async () => {
        if (!Number.isInteger(queueRevision)) throw new Error('Queue reordering is unavailable on this server.');
        const from = episodes.findIndex(row => row.id === queueMove.dataset.id);
        const to = from + Number(queueMove.dataset.queueMove);
        if (from < 0 || to < 0 || to >= episodes.length) return;
        const ids = episodes.map(row => row.id);
        [ids[from], ids[to]] = [ids[to], ids[from]];
        await request('/podcasts/queue', 'PUT', { revision: queueRevision, ids });
        await refreshPodcastQueue();
        render();
        return 'Queue order saved.';
      });
      if (episodeState) void act(async () => {
        const id = episodeState.dataset.id, state = episodeState.dataset.episodeState;
        if (playing?.id === id && (state === 'played' || state === 'skipped')) {
          const current = playing, player = el('[data-podcast-player]');
          playing = null;
          if (!player.paused) { ignoredPauses++; player.pause(); }
          try { await saveAudioPosition(current, player.currentTime); }
          catch (error) { playing = current; throw error; }
          releasePodcastResources();
          player.removeAttribute('src'); player.load();
        }
        const result = await request('/podcasts/episodes/' + encodeURIComponent(id) + '/state', 'PUT', { state });
        if (state === 'played') updateEntry(id, result);
        await Promise.all([refreshPodcastQueue(), refreshNewEpisodes()]);
        render();
        return `Episode marked ${state}.`;
      });
      if (podcastPlay) void act(() => playPodcast(episodes.find(row => row.id === podcastPlay.dataset.podcastPlay)));
      if (offlinePlay) void act(() => playPodcast(episodes.find(row => row.id === offlinePlay.dataset.podcastOfflinePlay), true));
      if (listenShow) void act(() => selectShow(feeds.find(feed => feed.id === listenShow.dataset.listenShow)));
      if (podcastDetails) void act(async () => {
        detailsEpisode = episodes.find(row => row.id === podcastDetails.dataset.podcastDetails);
        chapters = [];
        renderPodcastDetails();
        if (!detailsEpisode?.feed_id) throw new Error('Show settings unavailable: the queue did not supply a feed ID.');
        await selectShow({ id: detailsEpisode.feed_id, title: detailsEpisode.feed_title });
      });
      if (event.target.closest('[data-load-chapters], [data-load-transcript]')) void act(async () => {
        if (!detailsEpisode) throw new Error('Select an episode first.');
        const isChapter = Boolean(event.target.closest('[data-load-chapters]'));
        const data = await request('/media/episodes/' + encodeURIComponent(detailsEpisode.id) + (isChapter ? '/chapters' : '/transcript'));
        if (isChapter) chapters = data.chapters;
        const rows = isChapter ? data.chapters.map(row => ({ time: row.startTime, text: row.title }))
          : data.segments.map(row => ({ time: row.t, text: row.text }));
        el('[data-episode-metadata]').innerHTML = !data.available ? `<p>${escape(data.reason)}</p>`
          : rows.map(row => row.time >= 0
            ? `<button type="button" data-podcast-seek="${row.time}">${escape(row.text)}</button>`
            : `<p>${escape(row.text)}</p>`).join('');
      });
      const seek = event.target.closest('[data-podcast-seek]');
      if (seek) {
        if (!playing || detailsEpisode?.id !== playing.id) reportAudioError(new Error('Play this episode before seeking.'));
        else el('[data-podcast-player]').currentTime = Number(seek.dataset.podcastSeek);
      }
      if (event.target.closest('[data-media-usage]')) void act(async () => {
        await requireOffline();
        const [usage, quota, estimate, records] = await Promise.all([root.SNFXReaderOffline.mediaUsage(accountScope),
          root.SNFXReaderOffline.mediaQuota(accountScope), root.SNFXReaderMedia.storageEstimate(),
          root.SNFXReaderOffline.listMedia(accountScope)]);
        el('[data-media-list]').innerHTML = records.length ? records.map(record => `<p>${escape(record.kind)} · ${escape(record.id)} · ${record.bytes} bytes
          ${record.kind === 'audio' ? `<button type="button" data-podcast-delete-download="${escape(record.id)}">Delete audio</button>`
            : record.kind === 'image' ? `<button type="button" data-artwork-delete-download="${escape(record.id)}">Delete artwork</button>` : ''}</p>`).join('')
          : '<p>No offline media.</p>';
        return `${usage.items} offline media items, ${usage.bytes} bytes used of ${quota.bytes} bytes Reader quota. ${
          estimate.available ? `Browser storage: ${estimate.usage} of ${estimate.quota} bytes.` : estimate.reason}`;
      });
      if (downloadAudio || downloadImage) void (async () => {
        manualDownloads++;
        autoPending = false;
        autoController?.abort();
        try {
          await autoTask;
          const generation = podcastGeneration;
          await requireOffline();
          if (listeners.signal.aborted || generation !== podcastGeneration) return;
          const kind = downloadAudio ? 'audio' : 'image';
          const id = downloadAudio?.dataset.podcastDownload || downloadImage.dataset.artworkDownload;
          downloadController?.abort();
          const controller = new AbortController(); downloadController = controller;
          const signal = AbortSignal.any([listeners.signal, controller.signal]);
          el('[data-listen-status]').textContent = `Downloading ${kind}…`;
          const url = '/social/api/reader/entries/' + encodeURIComponent(id) + '/' + kind;
          try {
            const download = async () => kind === 'audio'
              ? root.SNFXReaderMedia.downloadEpisode({ scope: accountScope, episodeId: id, url, signal,
                metadata: await request('/entries/' + encodeURIComponent(id) + '/audio-progress', 'GET', undefined, signal) })
              : root.SNFXReaderMedia.downloadArtwork({ scope: accountScope, entryId: id, url, signal });
            const receipt = root.navigator.locks?.request
              ? await root.navigator.locks.request('reader-media:' + accountScope, { signal }, download) : await download();
            if (!listeners.signal.aborted) el('[data-listen-status]').textContent =
              `${kind === 'audio' ? 'Episode' : 'Artwork'} downloaded: ${receipt.bytes} bytes.`;
          } finally { if (downloadController === controller) downloadController = null; }
        } finally {
          manualDownloads--;
          if (view === 'listen' && !listeners.signal.aborted) scheduleAutoDownloads();
        }
      })().catch(error => { if (!listeners.signal.aborted) el('[data-listen-status]').textContent = error.message; });
      if (deleteAudio || deleteImage) void act(async () => {
        await requireOffline();
        const kind = deleteAudio ? 'audio' : 'image';
        const id = deleteAudio?.dataset.podcastDeleteDownload || deleteImage.dataset.artworkDeleteDownload;
        const receipt = await root.SNFXReaderOffline.removeMedia(accountScope, kind, id);
        el('[data-media-list]').innerHTML = '';
        if (view === 'listen') scheduleAutoDownloads();
        return `Deleted ${receipt.bytes} bytes of offline ${kind}.`;
      });
      if (podcastRemove) void act(async () => {
        const id = podcastRemove.dataset.podcastRemove;
        if (playing?.id === id) {
          const player = el('[data-podcast-player]'), previous = playing;
          playing = null;
          if (!player.paused) { ignoredPauses++; player.pause(); }
          try { await saveAudioPosition(previous, player.currentTime); }
          catch (error) { playing = previous; throw error; }
          releasePodcastResources();
          player.removeAttribute('src'); player.load();
        }
        await request('/podcasts/queue/' + encodeURIComponent(id), 'DELETE');
        await refreshPodcastQueue();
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
        if (view === 'listen') scheduleAutoDownloads();
        try { return `Offline reading enabled. ${await saveOfflineEdition()}`; }
        catch (error) { return `Offline reading enabled, but the edition was not saved: ${error.message}`; }
      });
      if (event.target.closest('[data-offline-sync]')) void act(syncOffline);
      if (event.target.closest('[data-offline-edition]')) void act(saveOfflineEdition);
      if (event.target.closest('[data-offline-story]')) void act(async () => {
        await requireOffline();
        const story = [...entries, ...edition].find(row => row.id === selected);
        if (!story) throw new Error('Choose a story first.');
        const snapshot = await request('/entries/' + encodeURIComponent(story.id));
        await saveOfflineStory(snapshot);
        return 'Story and owned images saved for offline reading.';
      });
      if (event.target.closest('[data-offline-book]')) void act(saveOfflineBook);
      if (viewButton) {
        if (viewButton.dataset.view !== view) invalidateDictionary();
        view = viewButton.dataset.view; page = 0; selected = null; aiResult = null;
        savedViewId = null;
        resultOffset = 0;
        if (view === 'saved') filters.saved = 'true';
        else if (filters.saved === 'true') filters.saved = '';
        render();
        if (view === 'all' || view === 'saved') void act(refreshList);
        if (view === 'commonplace') void act(async () => { await loadCommonplace(); render(); });
        if (view === 'books') void bookLibrary.refresh();
        el('[data-reading]').scrollTop = 0;
        if (mobile?.matches) el('[data-reader-menu]').open = false;
        if (view === 'listen') {
          scheduleAutoDownloads();
          void ensureMusic().catch(error => {
            if (!listeners.signal.aborted) el('[data-status]').textContent = 'Music controls unavailable: ' + error.message;
          });
        }
        else music?.stop();
      }
      if (event.target.closest('[data-save-url]')) void act(async () => {
        const url = root.prompt('Story URL to save for later:');
        if (url === null) return;
        const result = await request('/entries/save-url', 'POST', { url });
        if (result.state !== 'extracted') throw new Error(result.entry.fulltext_error || 'The article could not be extracted.');
        view = 'saved'; await load(); await openEntry(result.entry.id);
        return 'Story saved for later.';
      });
      if (event.target.closest('[data-share-story]') && selected) void act(async () => {
        const story = [...entries, ...edition].find(row => row.id === selected);
        const url = publicLink(story?.url);
        if (!url) throw new Error('This story has no shareable publisher URL.');
        if (root.navigator.share) await root.navigator.share({ title: story.title, url });
        else if (root.navigator.clipboard?.writeText) await root.navigator.clipboard.writeText(url);
        else throw new Error('Sharing is unavailable in this browser.');
        return 'Story shared or link copied.';
      });
      if (event.target.closest('[data-use-further]') && furtherPosition) {
        const latest = furtherPosition;
        furtherPosition = null;
        flow?.destroy(); flow = null; flowKey = `story:${latest.id}`;
        flowAnchor = { paragraph: latest.position.paragraph_id, offset: latest.position.offset };
        updateEntry(latest.id, latest); render();
      }
      const storyNote = event.target.closest('[data-story-note]');
      if (storyNote && selected) {
        const story = [...entries, ...edition].find(row => row.id === selected);
        let selection;
        try {
          if (storyNote.dataset.storyNote === 'bookmark') {
            const point = flow?.anchor();
            if (!point) throw new Error('A reading position is not available yet.');
            selection = { quote: '', anchor: { paragraph_id: point.paragraph, start: point.offset, end: point.offset,
              content_revision: story.reading_content.revision } };
          } else {
            if (!root.SNFXReaderBookContent?.selection) throw new Error('Text selection is unavailable in this Reader version.');
            selection = root.SNFXReaderBookContent.selection(el('[data-story]'), story.reading_content);
          }
        } catch (error) {
          el('[data-status]').textContent = error.message.replace(/chapter/gi, 'story');
        }
        if (selection) void act(async () => {
          const kind = storyNote.dataset.storyNote;
          const body = kind === 'note' ? root.prompt('Note:') : '';
          if (body === null) return;
          const result = await request('/entries/' + encodeURIComponent(story.id) + '/annotations', 'POST',
            { id: root.crypto.randomUUID(), kind, body, quote: selection.quote, anchor: selection.anchor, color: el('[data-story-color]').value });
          storyNotes.unshift(result); render();
          return 'Annotation saved.';
        });
      }
      const storyJump = event.target.closest('[data-story-jump]');
      if (storyJump) {
        const note = storyNotes.find(item => item.id === storyJump.dataset.storyJump);
        if (note?.anchor && !note.anchor_stale) {
          flow?.destroy(); flow = null; flowKey = `story:${selected}`;
          flowAnchor = { paragraph: note.anchor.paragraph_id, offset: note.anchor.start };
          render();
        }
      }
      const storyEdit = event.target.closest('[data-story-edit]');
      if (storyEdit) void act(async () => {
        const note = storyNotes.find(item => item.id === storyEdit.dataset.storyEdit);
        const body = root.prompt('Edit note:', note.body);
        if (body === null) return;
        const color = el('[data-story-color]').value;
        const result = await request(`/entries/${encodeURIComponent(selected)}/annotations/${encodeURIComponent(note.id)}`,
          'PATCH', { revision: note.revision, body, color });
        storyNotes = storyNotes.map(item => item.id === result.id ? result : item); render();
        return 'Annotation updated.';
      });
      const storyDelete = event.target.closest('[data-story-delete]');
      if (storyDelete) void act(async () => {
        const note = storyNotes.find(item => item.id === storyDelete.dataset.storyDelete);
        await request(`/entries/${encodeURIComponent(selected)}/annotations/${encodeURIComponent(note.id)}`, 'DELETE', { revision: note.revision });
        storyNotes = storyNotes.filter(item => item.id !== note.id); render();
        return 'Annotation deleted.';
      });
      if (event.target.closest('[data-story-notes-more]')) void act(async () => {
        const result = await request(`/entries/${encodeURIComponent(selected)}/annotations?offset=${storyNotesNext}`);
        storyNotes.push(...result.annotations); storyNotesNext = result.next_offset; render();
      });
      if (event.target.closest('[data-commonplace-more]')) void act(async () => { await loadCommonplace(true); render(); });
      const commonOpen = event.target.closest('[data-commonplace-open]');
      if (commonOpen) void act(async () => {
        const note = commonplace.find(item => item.id === commonOpen.dataset.commonplaceOpen && item.source === commonOpen.dataset.source);
        if (!note) throw new Error('Annotation is unavailable.');
        if (note.source === 'story') {
          view = 'all'; await openEntry(note.source_id);
          if (note.anchor && !note.anchor_stale) {
            flow?.destroy(); flow = null; flowKey = `story:${note.source_id}`;
            flowAnchor = { paragraph: note.anchor.paragraph_id, offset: note.anchor.start }; render();
          }
        } else {
          invalidateDictionary(); book = await request('/books/' + encodeURIComponent(note.source_id));
          view = 'books'; selected = null; book.chapter = note.chapter;
          flow?.destroy(); flow = null; flowKey = `book:${book.id}:${book.chapter}`;
          flowAnchor = note.anchor && !note.anchor_stale ? { paragraph: note.anchor.paragraph_id, offset: note.anchor.start } : null;
          render();
        }
        if (note.anchor_stale) return 'The original passage changed; its saved anchor is stale.';
      });
      if (event.target.closest('[data-listen-refresh]')) void act(async () => {
        await load();
        await ensureMusic();
        await music?.refresh();
      });
      if (event.target.closest('[data-watch-later]')) { watchLater = !watchLater; page = 0; render(); }
      const positionStep = event.target.closest('[data-position-step]');
      const positionIndex = event.target.closest('[data-position-index]');
      if (positionStep) navigate(position.index + Number(positionStep.dataset.positionStep));
      if (positionIndex) {
        if (el('[data-edition-sheet]').open) el('[data-edition-sheet]').close();
        navigate(Number(positionIndex.dataset.positionIndex));
        el('.reader-edition-picker').open = false;
      }
      if (event.target.closest('[data-back-headlines]')) {
        stopSpeech(); selected = null; aiResult = null; render(); el('[data-reading]').scrollTop = 0;
      }
      if (openBook) void act(async () => {
        invalidateDictionary();
        book = await request('/books/' + encodeURIComponent(openBook.dataset.openBook));
        render();
      });
      if (event.target.closest('[data-books-back]')) {
        stopSpeech(); invalidateDictionary(); book = null; bookMatches = []; render(); el('[data-books]').scrollTop = 0; void bookLibrary.refresh();
      }
      if (event.target.closest('[data-book-dictionary-selection]')) {
        const input = el('[data-book-dictionary] input');
        input.value = root.getSelection()?.toString().trim() || '';
        input.focus();
      }
      if (event.target.closest('[data-book-lights]') && book) {
        if (bookLightSettings) {
          Object.assign(reading, bookLightSettings); bookLightSettings = null;
        } else {
          bookLightSettings = { theme: reading.theme, pageColor: reading.pageColor, eink: reading.eink };
          Object.assign(reading, { theme: 'dark', pageColor: 'black', eink: false });
        }
        render();
        if (preferenceRevision !== null) void act(async () => {
          const result = await request('/preferences', 'PATCH', { revision: preferenceRevision,
            changes: { reading: { theme: reading.theme, pageColor: reading.pageColor } } });
          preferenceRevision = result.revision;
        });
      }
      const tocButton = event.target.closest('[data-book-toc]');
      const matchButton = event.target.closest('[data-book-match]');
      const link = event.target.closest('[data-epub-chapter]');
      if (book && tocButton) void act(async () => {
        const toc = book.toc?.length ? book.toc : book.chapters.map((chapter, index) => ({ chapter: index, label: chapter.title }));
        const item = toc[Number(tocButton.dataset.bookToc)];
        if (item) await jumpBook(item.chapter, null, item.fragment);
      });
      if (book && matchButton) void act(async () => {
        const match = bookMatches[Number(matchButton.dataset.bookMatch)];
        if (match) await jumpBook(match.chapter, { paragraph_id: match.paragraph_id, offset: match.offset, content_revision: match.content_revision });
      });
      if (book && link && el('[data-book-chapter]').contains(link)) {
        event.preventDefault();
        void act(() => jumpBook(Number(link.dataset.epubChapter), null, link.dataset.epubFragment));
      }
      if (event.target.closest('[data-book-prev]') && book?.chapter > 0) void act(() => saveBookProgress(book.chapter - 1, 0));
      if (event.target.closest('[data-book-next]') && book && book.chapter < book.chapters.length - 1) {
        void act(() => saveBookProgress(book.chapter + 1, 0));
      }
      if (event.target.closest('[data-book-delete]') && book) void act(async () => {
        if (!root.confirm('Remove this book and its bookmarks and highlights?')) return;
        await request('/books/' + encodeURIComponent(book.id), 'DELETE');
        invalidateDictionary(); book = null;
        books = (await request('/books')).books;
        void bookLibrary.refresh();
        render();
      });
      if (bookNote && book) {
        const noteProgress = book.progress;
        void act(async () => {
          const kind = bookNote.dataset.bookNote;
          let selected = {};
          if (kind === 'highlight' || kind === 'note' && root.getSelection()?.toString()) {
            selected = root.SNFXReaderBookContent.selection(el('[data-book-chapter] [data-flow-content]'), book.chapters[book.chapter].reading_content);
          }
          const body = kind === 'note' ? root.prompt('Note') : '';
          if (body === null) return;
          const note = await request('/books/' + encodeURIComponent(book.id) + '/notes', 'POST',
            { chapter: book.chapter, progress: noteProgress, kind, body, ...selected });
          book.notes.push(note);
          render();
        });
      }
      if (openNote && book) void act(async () => {
        const note = book.notes.find(item => item.id === openNote.dataset.openNote);
        if (note?.anchor_stale) throw new Error('This annotation position is stale. Reload before navigating.');
        if (note?.anchor) await jumpBook(note.chapter, { paragraph_id: note.anchor.paragraph_id,
          offset: note.anchor.start, content_revision: note.anchor.content_revision }, null, note.progress);
        else if (note) await saveBookProgress(note.chapter, note.progress);
      });
      const editNote = event.target.closest('[data-edit-note]');
      if (editNote && book) void act(async () => {
        const note = book.notes.find(item => item.id === editNote.dataset.editNote);
        if (!note) return;
        if (note.anchor_stale) throw new Error('This annotation position is stale. Reload before editing.');
        const body = root.prompt('Edit note', note.body);
        if (body === null) return;
        const result = await request('/books/' + encodeURIComponent(book.id) + '/notes/' + encodeURIComponent(note.id),
          'PATCH', { revision: note.revision, body });
        Object.assign(note, result);
        render();
      });
      if (deleteNote && book) void act(async () => {
        const note = book.notes.find(item => item.id === deleteNote.dataset.deleteNote);
        if (!note) return;
        await request('/books/' + encodeURIComponent(book.id) + '/notes/' + encodeURIComponent(note.id), 'DELETE', { revision: note.revision });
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
        const result = await request('/entries/' + encodeURIComponent(story.id) + '/state', 'POST', { saved, revision: story.revision });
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
      if (event.target.closest('[data-generate-note]')) void act(async () => {
        await request('/ai/edition-note', 'POST', { issue_id: editionMetadata.id });
        await load();
      });
      if (event.target.closest('[data-away-digest]')) void act(async () => {
        awayDigest = await request('/ai/away-digest', 'POST', { since: awaySince });
        render();
      });
      if (event.target.closest('[data-away-dismiss]')) void act(async () => {
        await request('/ai/visit/dismiss', 'POST');
        awaySince = null;
        awayDigest = null;
        render();
      });
      if (event.target.closest('[data-group-stories]')) void act(async () => {
        const result = await request('/ai/clusters', 'POST');
        return `Updated ${result.groups} related story groups.`;
      });
      if (event.target.closest('[data-full-text]')) void act(async () => {
        const id = selected;
        await request('/entries/' + encodeURIComponent(id) + '/full-text', 'POST');
        flow?.destroy(); flow = null; flowAnchor = null;
        await load();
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
      if (event.target.closest('[data-refresh]')) void act(refreshFeeds);
      if (view === 'today' && !selected && event.detail && !root.getSelection()?.toString() &&
          (event.target === el('[data-reading]') || event.target === el('[data-entries]'))) {
        const bounds = el('[data-reading]').getBoundingClientRect();
        const ratio = (event.clientX - bounds.left) / bounds.width;
        if (ratio < .2) navigate(page - 1);
        else if (ratio > .8) navigate(page + 1);
      }
    }, { signal: listeners.signal });
    async function refreshFeeds() {
      if (root.navigator.onLine === false) throw new Error('Feed refresh is unavailable offline.');
      const failures = [];
      for (const feed of feeds) {
        try { await request('/feeds', 'POST', { url: feed.url }); }
        catch (error) { failures.push(`${feed.title}: ${error.message}`); }
      }
      failedImages.clear();
      await load();
      if (failures.length) throw new Error(`${failures.length} feed refreshes failed: ${failures.slice(0, 3).join('; ')}`);
      return 'Feeds refreshed.';
    }
    el('[data-edition-sheet]').addEventListener('close', () => {
      el('[data-edition-sheet-choices]').innerHTML = '';
    }, { signal: listeners.signal });
    function visibleMenu(menu) {
      const style = root.getComputedStyle(menu);
      if (style.visibility !== 'visible' || menu.checkVisibility?.({ contentVisibilityAuto: true }) === false) return false;
      let rects = [...menu.getClientRects()].map(rect => ({
        left: Math.max(rect.left, 0), top: Math.max(rect.top, 0),
        right: Math.min(rect.right, root.innerWidth), bottom: Math.min(rect.bottom, root.innerHeight),
      })).filter(rect => rect.left < rect.right && rect.top < rect.bottom);
      // Positioned descendants escape overflow clips until their containing block.
      let escaping = ['fixed', 'absolute'].includes(style.position) ? style.position : null;
      for (let element = menu; element && rects.length; element = element.parentElement) {
        const computed = element === menu ? style : root.getComputedStyle(element);
        if (Number(computed.opacity) === 0) return false;
        if (element === menu) continue;
        const containingBlock = computed.transform !== 'none' || computed.perspective !== 'none' ||
          computed.filter !== 'none' || /\b(layout|paint|strict|content)\b/.test(computed.contain) ||
          /\b(transform|perspective|filter)\b/.test(computed.willChange);
        if (escaping && (containingBlock || (escaping === 'absolute' && computed.position !== 'static'))) escaping = null;
        if (!escaping) {
          const clipX = /^(auto|scroll|hidden|clip)$/.test(computed.overflowX);
          const clipY = /^(auto|scroll|hidden|clip)$/.test(computed.overflowY);
          if (clipX || clipY) {
            const bounds = element.getBoundingClientRect();
            const left = bounds.left + element.clientLeft, top = bounds.top + element.clientTop;
            rects = rects.map(rect => ({
              left: clipX ? Math.max(rect.left, left) : rect.left,
              right: clipX ? Math.min(rect.right, left + element.clientWidth) : rect.right,
              top: clipY ? Math.max(rect.top, top) : rect.top,
              bottom: clipY ? Math.min(rect.bottom, top + element.clientHeight) : rect.bottom,
            })).filter(rect => rect.left < rect.right && rect.top < rect.bottom);
          }
        }
        if (!escaping && ['fixed', 'absolute'].includes(computed.position)) escaping = computed.position;
      }
      if (!rects.length) return false;
      for (let parent = menu.parentElement; parent;) {
        const closed = parent.closest('details:not([open])');
        if (!closed) break;
        const summary = [...closed.children].find(child => child.localName === 'summary');
        if (!summary?.contains(menu)) return false;
        parent = closed.parentElement;
      }
      return true;
    }
    document.addEventListener('keydown', event => {
      if (busy || !host.contains(event.target) || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
          event.target.closest?.('input, textarea, select, button, a, audio, video, [contenteditable], [role="dialog"]') ||
          [...document.querySelectorAll('dialog[open], [role="menu"]:not([hidden]), details[open]:not([data-reader-menu])')]
            .some(visibleMenu) ||
          (mobile?.matches && el('[data-reader-menu]').open)) return;
      if ((view === 'all' || view === 'saved') && !event.shiftKey) {
        if (event.key === '/' && !selected) { event.preventDefault(); el('#reader-search').focus(); return; }
        if (event.key === 'j' || event.key === 'k') {
          const index = visibleEntries.findIndex(entry => entry.id === selected);
          const next = index < 0 ? 0 : index + (event.key === 'j' ? 1 : -1);
          if (visibleEntries[next]) { event.preventDefault(); void act(() => openEntry(visibleEntries[next].id)); }
          return;
        }
        if ((event.key === 'r' || event.key === 's') && selected) {
          event.preventDefault();
          void act(async () => {
            if (root.navigator.onLine === false) throw new Error('Story actions are unavailable offline.');
            const entry = entries.find(row => row.id === selected);
            if (!entry) throw new Error('Story is unavailable.');
            if (event.key === 'r') {
              const read = !entry.is_read;
              const result = await request('/entries/' + encodeURIComponent(entry.id) + '/read', 'POST', { read, revision: entry.revision });
              updateEntry(entry.id, { is_read: read, revision: result.revision });
            } else {
              const saved = !entry.is_saved;
              const result = await request('/entries/' + encodeURIComponent(entry.id) + '/state', 'POST', { saved, revision: entry.revision });
              updateEntry(entry.id, { is_saved: saved, revision: result.revision });
            }
            render();
          });
          return;
        }
      }
      if (flow && (selected || view === 'books')) {
        const direction = event.key === 'ArrowRight' || event.key === 'PageDown' || (event.key === ' ' && !event.shiftKey) ? 1
          : event.key === 'ArrowLeft' || event.key === 'PageUp' || (event.key === ' ' && event.shiftKey) ? -1 : 0;
        if (direction) {
          event.preventDefault();
          if (!flow.turn(direction) && direction > 0 && selected && flow.atEnd()) navigate(position.index + 1);
        }
        return;
      }
      if (view !== 'today' || selected || position.kind !== 'edition') return;
      let next;
      if (event.key === 'ArrowRight' || (event.key === ' ' && !event.shiftKey)) next = page + 1;
      else if (event.key === 'ArrowLeft' || (event.key === ' ' && event.shiftKey)) next = page - 1;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = position.count - 1;
      else if (event.key === '[' || event.key === ']') {
        const segments = editionLayout.segments;
        const current = segments.findIndex(item => page >= item.start && page < item.start + item.count);
        const target = segments[current + (event.key === ']' ? 1 : -1)];
        next = target?.start;
      } else if (/^[1-9]$/.test(event.key)) {
        const current = editionLayout.pages[page];
        const item = current.kind === 'section' ? current.entries[Number(event.key) - 1] : null;
        if (item) { event.preventDefault(); void act(() => openEntry(item.id)); }
        return;
      } else return;
      if (next !== undefined) { event.preventDefault(); navigate(next); }
    }, { signal: listeners.signal });
    root.addEventListener?.('focus', () => {
      void checkFurtherPosition().catch(error => {
        if (!listeners.signal.aborted) el('[data-status]').textContent = `Unable to check another session's position: ${error.message}`;
      });
    }, { signal: listeners.signal });
    const resizeObserver = root.ResizeObserver ? new root.ResizeObserver(() => {
      if (view === 'today' && !selected && (editionWidth !== el('[data-reading]').clientWidth ||
          editionHeight !== el('[data-reading]').clientHeight)) render();
    }) : null;
    resizeObserver?.observe(el('[data-reading]'));
    const pollToday = () => {
      if (!today.snapshot || busy || view !== 'today' || !root.navigator.onLine || el('[data-today-menu]')?.open) return;
      void today.observe().catch(error => {
        if (!listeners.signal.aborted) el('[data-status]').textContent = error.message;
      });
    };
    const todayTimer = root.setInterval?.(pollToday, 60000);
    root.addEventListener?.('focus', pollToday, { signal: listeners.signal });
    const renderConnectivity = () => {
      el('[data-legacy-edition-refresh]').disabled = root.navigator.onLine === false;
      renderTodayTools();
    };
    root.addEventListener?.('online', renderConnectivity, { signal: listeners.signal });
    root.addEventListener?.('offline', renderConnectivity, { signal: listeners.signal });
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
      const stopAfterEpisode = sleepTimer?.consumeEpisodeEnd?.() === true;
      if (stopAfterEpisode) { sleepTimer = null; el('[data-sleep]').value = ''; }
      void (async () => {
        await saveAudioPosition(finished, player.currentTime);
        if (playing !== finished) return;
        const completed = await request('/podcasts/episodes/' + encodeURIComponent(finished.id) + '/state', 'PUT', { state: 'played' });
        updateEntry(finished.id, completed);
        await Promise.all([refreshPodcastQueue(), refreshNewEpisodes()]);
        if (playing !== finished) return;
        playing = null;
        releasePodcastResources();
        const generation = podcastGeneration;
        render();
        if (view === 'listen') scheduleAutoDownloads();
        if (!stopAfterEpisode && !episodes.length && listenPreferences?.continue_new && newEpisodes.length) {
          await request('/podcasts/queue', 'POST', { id: newEpisodes[0].id });
          await Promise.all([refreshPodcastQueue(), refreshNewEpisodes()]);
          render();
        }
        if (!stopAfterEpisode && generation === podcastGeneration && !playing && episodes[0]) await playPodcast(episodes[0]);
      })().catch(reportAudioError);
    }, { signal: listeners.signal });
    player.addEventListener('error', () => {
      if (playing && !listeners.signal.aborted) el('[data-status]').textContent = 'Podcast playback failed.';
    }, { signal: listeners.signal });
    mounted = { host, stop() { invalidateDictionary(); if (view === 'today' && today.snapshot) today.remember(); today.stop(); watch?.destroy(); stopSpeech(); music?.stop(); player.pause(); releasePodcastResources(); flow?.destroy(); root.SNFXReaderStory?.clear(); root.SNFXReaderBookContent.clearHighlights(); bookLibrary.destroy(); resizeObserver?.disconnect(); mobileHostObserver?.disconnect(); mobileDockObserver?.disconnect(); document.body.classList.remove('reader-mobile-visible'); host.style.removeProperty('--reader-viewport-offset'); host.style.removeProperty('--reader-dock-clearance'); clearPreview(); root.clearTimeout(wheelTimer); root.clearInterval?.(todayTimer); listeners.abort(); host.replaceChildren(); } };
    void act(load);
  }
  root.SNFXSocialReader = { mount, stop() { mounted?.stop(); mounted = null; } };
})(window);
