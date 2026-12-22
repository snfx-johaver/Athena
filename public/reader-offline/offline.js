(function () {
  'use strict';
  const storage = window.SNFXReaderOffline;
  const status = document.getElementById('status'), list = document.getElementById('items');
  const content = document.getElementById('content');
  const downloads = document.getElementById('downloads'), player = document.getElementById('player');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let scope, items = [], selected = '', audioUrl = '', playing = null;
  function releaseAudio() {
    player.pause();
    player.removeAttribute('src');
    player.load();
    player.hidden = true;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = ''; playing = null;
  }
  function lock() {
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
  window.addEventListener('pagehide', releaseAudio);
  function render() {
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
    content.innerHTML = `<h2>${escape(data.title)}</h2><button type="button" data-remove-copy>Remove offline copy</button><div class="actions">
      <button type="button" data-chapter="-1"${data.chapter === 0 ? ' disabled' : ''}>Previous chapter</button>
      <span>${data.chapter + 1} / ${data.chapters.length}</span>
      <button type="button" data-chapter="1"${data.chapter >= data.chapters.length - 1 ? ' disabled' : ''}>Next chapter</button></div>
      <h3>${escape(chapter.title)}</h3><div class="copy" data-chapter-text>${escape(chapter.text)}</div>
      <label>Chapter progress <input type="range" min="0" max="100" step="1" data-progress value="${Math.round(data.progress * 100)}"></label>
      <div class="actions"><button type="button" data-note="bookmark">Bookmark</button>
        <button type="button" data-note="highlight">Highlight selected text</button></div>
      <h3>Bookmarks and highlights</h3>${data.notes.map(note =>
        `<button class="note" type="button" data-note-open="${escape(note.id)}">Chapter ${note.chapter + 1}${note.quote ? ': ' + escape(note.quote) : ' · Bookmark'}</button>`).join('')}`;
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
    const noteButton = event.target.closest('[data-note]');
    const openNote = event.target.closest('[data-note-open]');
    if (chapterButton) void perform(() => storage.update(scope, 'book', item.id,
      { chapter: item.data.chapter + Number(chapterButton.dataset.chapter), progress: 0 }));
    if (openNote) {
      const note = item.data.notes.find(row => row.id === openNote.dataset.noteOpen);
      if (note) void perform(() => storage.update(scope, 'book', item.id, { chapter: note.chapter, progress: note.progress }));
    }
    if (noteButton) {
      const selection = window.getSelection(), chapter = content.querySelector('[data-chapter-text]');
      const quote = noteButton.dataset.note === 'highlight' && selection && chapter.contains(selection.anchorNode)
        && chapter.contains(selection.focusNode) ? selection.toString().trim() : '';
      void perform(() => {
        if (noteButton.dataset.note === 'highlight' && !quote) throw new Error('Select text in this chapter first.');
        return storage.addNote(scope, item.id, { id: crypto.randomUUID(), chapter: item.data.chapter,
          progress: item.data.progress, quote });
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
