(function () {
  'use strict';
  const storage = window.SNFXReaderOffline;
  const status = document.getElementById('status'), list = document.getElementById('items');
  const content = document.getElementById('content');
  const downloads = document.getElementById('downloads'), player = document.getElementById('player');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let scope, items = [], selected = '', audioUrl = '', playing = null, bookFlow = null, bookUrls = [], renderId = 0;
  function releaseBook() {
    renderId++;
    bookFlow?.destroy();
    bookFlow = null;
    for (const url of bookUrls) URL.revokeObjectURL(url);
    bookUrls = [];
    window.SNFXReaderBookContent?.clearHighlights();
  }
  function releaseAudio() {
    player.pause();
    player.removeAttribute('src');
    player.load();
    player.hidden = true;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = ''; playing = null;
  }
  function lock() {
    releaseBook();
    releaseAudio();
    scope = null; items = []; selected = '';
    list.replaceChildren(); content.replaceChildren(); downloads.replaceChildren();
    status.textContent = 'Offline access is locked. Sign in to Athena and enable it for this account.';
    document.getElementById('clear').disabled = true;
  }
  storage.onScopeChange(() => {
    void storage.active().then(value => {
      if (scope && value !== scope) lock();
      else if (scope) return refresh();
    })
      .catch(() => lock());
  });
  async function refresh() {
    const currentScope = scope;
    if (!currentScope) return;
    const nextItems = await storage.list(currentScope);
    const pending = await storage.list(currentScope, 'pending');
    const media = await storage.listMedia(currentScope);
    if (scope !== currentScope) return;
    items = nextItems;
    status.textContent = `${pending.length} change${pending.length === 1 ? '' : 's'} waiting to sync.`;
    list.innerHTML = items.length ? items.map(item =>
      `<button type="button" data-item="${escape(item.key)}">${item.kind === 'book' ? 'Book' : 'Story'}: ${escape(item.data.title)}</button>`).join('')
      : '<p>No copies saved. Save a story or book from Athena while online.</p>';
    const playable = media.filter(item => item.kind === 'audio' || item.kind === 'speech');
    if (playing && !playable.some(item => item.id === playing.id && item.kind === playing.kind)) releaseAudio();
    downloads.innerHTML = playable.length ? playable.map(item =>
      `<button type="button" data-play="${escape(item.id)}" data-kind="${escape(item.kind)}">Play ${escape(item.title || (item.kind === 'speech' ? 'narration' : 'downloaded audio'))}</button>`).join('')
      : '<p>No downloaded audio or narration.</p>';
    render();
  }
  downloads.addEventListener('click', event => {
    const button = event.target.closest('[data-play]');
    if (!button) return;
    void perform(async () => {
      const currentScope = scope;
      const record = await storage.getMedia(currentScope, button.dataset.kind, button.dataset.play);
      if (!record) throw new Error('This download is no longer available.');
      if (scope !== currentScope || await storage.active() !== currentScope) throw new Error('Offline account is locked.');
      releaseAudio();
      audioUrl = URL.createObjectURL(record.blob);
      playing = { id: record.id, kind: record.kind };
      player.src = audioUrl;
      player.hidden = false;
      await player.play();
    });
  });
  window.addEventListener('pagehide', () => { releaseAudio(); releaseBook(); });
  function render() {
    releaseBook();
    const item = items.find(row => row.key === selected);
    if (!item) { content.innerHTML = '<p>Choose an offline story or book.</p>'; return; }
    const data = item.data;
    if (item.kind === 'story') {
      content.innerHTML = `<h2>${escape(data.title)}</h2><p>${escape(data.feed_title)}</p>
        <button type="button" data-remove-copy>Remove offline copy</button>
        <div class="copy">${escape(data.content)}</div>
        <label><input type="checkbox" data-saved${data.is_saved ? ' checked' : ''}> Save for later</label>
        <label>Reading progress <input type="range" min="0" max="100" step="1" data-progress value="${Math.round(data.progress * 100)}"></label>`;
      return;
    }
    const chapter = data.chapters[data.chapter];
    const toc = data.toc?.length ? data.toc : data.chapters.map((entry, index) => ({ chapter: index, label: entry.title }));
    content.innerHTML = `<h2>${escape(data.title)}</h2><button type="button" data-remove-copy>Remove offline copy</button><div class="actions">
      <button type="button" data-chapter="-1"${data.chapter === 0 ? ' disabled' : ''}>Previous chapter</button>
      <span>${data.chapter + 1} / ${data.chapters.length}</span>
      <button type="button" data-chapter="1"${data.chapter >= data.chapters.length - 1 ? ' disabled' : ''}>Next chapter</button></div>
      <details><summary>Contents</summary>${toc.map((entry, index) => Number.isInteger(entry.chapter)
        ? `<button type="button" data-toc="${index}">${escape(entry.label)}</button>` : `<p>${escape(entry.label)}</p>`).join('')}</details>
      <h3>${escape(chapter.title)}</h3>
      <div class="flow-controls"><button type="button" data-page="-1">Previous page</button>
        <span data-flow-label></span><button type="button" data-page="1">Next page</button></div>
      <div data-flow-remaining></div><div class="book-viewport" data-flow-viewport data-mode="pages">
        <div class="book-content" data-flow-content data-chapter-text></div></div>
      <p data-asset-status role="status"></p>
      <label>Chapter progress <input type="range" min="0" max="100" step="1" data-progress value="${Math.round(data.progress * 100)}"></label>
      <div class="actions"><button type="button" data-note="bookmark">Bookmark</button>
        <button type="button" data-note="highlight">Highlight selected text</button></div>
      <h3>Bookmarks and highlights</h3>${data.notes.map(note =>
        `<div class="note"><button type="button" data-note-open="${escape(note.id)}">Chapter ${note.chapter + 1}${note.quote ? ': ' + escape(note.quote) : ' · Bookmark'}</button>
        ${note.body ? `<p>${escape(note.body)}</p>` : ''}
        <button type="button" data-note-edit="${escape(note.id)}">Edit note</button>
        <button type="button" data-note-delete="${escape(note.id)}">Delete note</button></div>`).join('')}`;
    const generation = renderId, currentScope = scope;
    void (async () => {
      const urls = new Map(), allocated = [];
      try {
        for (const asset of data.assets || []) {
          const record = await storage.getMedia(currentScope, 'book-asset', `${data.id}:${asset.id}`);
          if (record) {
            const url = URL.createObjectURL(record.blob);
            urls.set(asset.id, url); allocated.push(url);
          }
        }
        if (generation !== renderId || scope !== currentScope) return;
        const container = content.querySelector('[data-chapter-text]');
        window.SNFXReaderBookContent.render(container, chapter, data, { resolveAsset: id => urls.get(id) || null });
        bookUrls = allocated.splice(0);
        const unavailable = container.querySelectorAll('[data-offline-unavailable]').length;
        content.querySelector('[data-asset-status]').textContent = unavailable ? `${unavailable} book image(s) unavailable offline.` : '';
        window.SNFXReaderBookContent.showHighlights(container, data);
        const initial = data.position && data.position.content_revision === chapter.reading_content.revision
          ? { paragraph: data.position.paragraph_id, offset: data.position.offset } : { fraction: data.progress };
        bookFlow = window.SNFXReaderFlow.create(content.querySelector('[data-flow-viewport]'), initial, change => {
          const position = change.anchor ? { paragraph_id: change.anchor.paragraph, offset: change.anchor.offset,
            content_revision: chapter.reading_content.revision } : undefined;
          void perform(() => storage.update(currentScope, 'book', data.id,
            { chapter: data.chapter, progress: change.fraction, ...(position ? { position } : {}) }));
        });
      } catch (error) {
        if (generation === renderId) status.textContent = error.message || 'Book content is unavailable.';
      } finally { for (const url of allocated) URL.revokeObjectURL(url); }
    })();
  }
  async function perform(work) {
    try { await work(); await refresh(); }
    catch (error) { if (scope) status.textContent = error.message || 'Offline operation failed.'; }
  }
  list.addEventListener('click', event => {
    const target = event.target.closest('[data-item]');
    if (target) { selected = target.dataset.item; render(); }
  });
  content.addEventListener('change', event => {
    const item = items.find(row => row.key === selected);
    if (!item || !event.target.matches('[data-progress], [data-saved]')) return;
    const progress = event.target.matches('[data-progress]') ? Number(event.target.value) / 100 : item.data.progress;
    const changes = item.kind === 'book' ? { chapter: item.data.chapter, progress }
      : { saved: event.target.matches('[data-saved]') ? event.target.checked : item.data.is_saved, progress };
    void perform(() => storage.update(scope, item.kind, item.id, changes));
  });
  content.addEventListener('click', event => {
    const item = items.find(row => row.key === selected);
    if (item && event.target.closest('[data-remove-copy]')) {
      if (window.confirm('Remove this offline copy and its unsynced changes? The server copy will not be removed.')) {
        void perform(async () => { await storage.remove(scope, item.kind, item.id); selected = ''; });
      }
      return;
    }
    if (!item || item.kind !== 'book') return;
    const chapterButton = event.target.closest('[data-chapter]');
    const pageButton = event.target.closest('[data-page]');
    const tocButton = event.target.closest('[data-toc]');
    const internalLink = event.target.closest('[data-epub-chapter]');
    const noteButton = event.target.closest('[data-note]');
    const openNote = event.target.closest('[data-note-open]');
    const editNote = event.target.closest('[data-note-edit]');
    const deleteNote = event.target.closest('[data-note-delete]');
    if (chapterButton) void perform(() => storage.update(scope, 'book', item.id,
      { chapter: item.data.chapter + Number(chapterButton.dataset.chapter), progress: 0 }));
    if (pageButton) bookFlow?.turn(Number(pageButton.dataset.page));
    if (tocButton || internalLink) void perform(() => {
      const toc = item.data.toc?.length ? item.data.toc : item.data.chapters.map((chapter, index) =>
        ({ chapter: index, label: chapter.title }));
      const target = tocButton ? toc[Number(tocButton.dataset.toc)]
        : { chapter: Number(internalLink.dataset.epubChapter), fragment: internalLink.dataset.epubFragment };
      const chapter = item.data.chapters[target?.chapter];
      if (!chapter) throw new Error('This chapter is unavailable offline.');
      let position;
      if (target.fragment) {
        const probe = document.createElement('div');
        window.SNFXReaderBookContent.render(probe, chapter, item.data, { resolveAsset: () => null });
        position = window.SNFXReaderBookContent.fragmentPosition(probe, target.fragment, chapter.reading_content);
        if (!position) throw new Error('This chapter location is unavailable offline.');
      }
      return storage.update(scope, 'book', item.id, { chapter: target.chapter, progress: 0,
        ...(position ? { position } : {}) });
    });
    if (openNote) {
      const note = item.data.notes.find(row => row.id === openNote.dataset.noteOpen);
      if (note) void perform(() => storage.update(scope, 'book', item.id, { chapter: note.chapter, progress: note.progress }));
    }
    if (editNote) {
      const note = item.data.notes.find(row => row.id === editNote.dataset.noteEdit);
      if (note) {
        const body = window.prompt('Edit note', note.body || '');
        if (body !== null) void perform(() => storage.mutateNote(scope, item.id, note.id, 'edit', body));
      }
    }
    if (deleteNote && window.confirm('Delete this annotation?')) {
      void perform(() => storage.mutateNote(scope, item.id, deleteNote.dataset.noteDelete, 'delete'));
    }
    if (noteButton) {
      void perform(() => {
        const selectedText = noteButton.dataset.note === 'highlight'
          ? window.SNFXReaderBookContent.selection(content.querySelector('[data-chapter-text]'),
            item.data.chapters[item.data.chapter].reading_content) : { quote: '' };
        return storage.addNote(scope, item.id, { id: crypto.randomUUID(), chapter: item.data.chapter,
          progress: item.data.progress, kind: noteButton.dataset.note, ...selectedText });
      });
    }
  });
  document.getElementById('clear').addEventListener('click', () => {
    if (!window.confirm('Remove offline copies and all unsynced changes for this account?')) return;
    void storage.clear(scope).then(lock).catch(error => { status.textContent = error.message || 'Offline removal failed.'; });
  });
  storage.active().then(value => {
    scope = value;
    if (!scope) {
      lock();
      return;
    }
    return refresh();
  }).catch(error => { status.textContent = error.message || 'Offline storage is unavailable.'; });
})();
