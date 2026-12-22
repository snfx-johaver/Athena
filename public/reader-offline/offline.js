(function () {
  'use strict';
  const storage = window.SNFXReaderOffline;
  const status = document.getElementById('status'), list = document.getElementById('items');
  const content = document.getElementById('content');
  const downloads = document.getElementById('downloads'), player = document.getElementById('player');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let scope, items = [], selected = '', audioUrl = '', playing = null, bookFlow = null, bookUrls = [], renderId = 0;
  let audioReady = false, lastAudioPosition = null, audioWrites = Promise.resolve();
  let editionPage = 0, editionModel = null;
  function releaseBook() {
    renderId++;
    bookFlow?.destroy();
    bookFlow = null;
    for (const url of bookUrls) URL.revokeObjectURL(url);
    bookUrls = [];
    window.SNFXReaderBookContent?.clearHighlights();
  }
  function releaseAudio() {
    saveAudioPosition(true);
    player.pause();
    player.removeAttribute('src');
    player.load();
    player.hidden = true;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = ''; playing = null; audioReady = false; lastAudioPosition = null;
    document.getElementById('audio-status').textContent = '';
  }
  function lock() {
    releaseBook();
    releaseAudio();
    scope = null; items = []; selected = '';
    list.replaceChildren(); content.replaceChildren(); downloads.replaceChildren();
    document.getElementById('sync-problems').replaceChildren();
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
    const problems = pending.filter(change => change.failure);
    document.getElementById('sync-problems').innerHTML = problems.length
      ? `<p>Some changes need attention. Reconnect and sync again; for a conflict, review the server copy before removing the offline copy or download and its unsynced changes.</p>
        <ul>${problems.map(change => `<li>${escape(change.kind)}: ${escape(change.failure.message)}</li>`).join('')}</ul>` : '';
    list.innerHTML = items.length ? items.map(item =>
      `<button type="button" data-item="${escape(item.key)}">${item.kind === 'book' ? 'Book' : item.kind === 'edition' ? 'Edition' : 'Story'}: ${escape(item.data.title)}</button>`).join('')
      : '<p>No copies saved. Save a story or book from Athena while online.</p>';
    const playable = media.filter(item => item.kind === 'audio' || item.kind === 'speech');
    if (playing && !playable.some(item => item.id === playing.id && item.kind === playing.kind)) releaseAudio();
    downloads.innerHTML = playable.length ? playable.map(item =>
      `<div><button type="button" data-play="${escape(item.id)}" data-kind="${escape(item.kind)}">Play ${escape(item.title || (item.kind === 'speech' ? 'narration' : 'downloaded audio'))}</button>
      <button type="button" data-remove-media="${escape(item.id)}" data-kind="${escape(item.kind)}">Remove ${item.kind === 'speech' ? 'narration' : 'download'}</button></div>`).join('')
      : '<p>No downloaded audio or narration.</p>';
    render();
  }
  downloads.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-media]');
    if (remove) {
      if (window.confirm('Remove this download and discard any unsynced podcast position?')) void perform(async () => {
        const owner = scope;
        if (playing?.id === remove.dataset.removeMedia && playing.kind === remove.dataset.kind) releaseAudio();
        await audioWrites;
        if (remove.dataset.kind === 'audio') await storage.removeAudioAndChanges(owner, remove.dataset.removeMedia);
        else await storage.removeMedia(owner, remove.dataset.kind, remove.dataset.removeMedia);
      });
      return;
    }
    const button = event.target.closest('[data-play]');
    if (!button) return;
    void perform(async () => {
      const currentScope = scope;
      const record = await storage.getMedia(currentScope, button.dataset.kind, button.dataset.play);
      if (!record) throw new Error('This download is no longer available.');
      if (scope !== currentScope || await storage.active() !== currentScope) throw new Error('Offline account is locked.');
      releaseAudio();
      audioUrl = URL.createObjectURL(record.blob);
      playing = { id: record.id, kind: record.kind, scope: currentScope, syncable: Number.isInteger(record.audio_revision) };
      player.src = audioUrl;
      player.hidden = false;
      audioReady = false;
      lastAudioPosition = Number.isFinite(record.audio_position) ? record.audio_position : 0;
      document.getElementById('audio-status').textContent = record.kind === 'speech'
        ? 'Narration position is not synced.' : playing.syncable ? 'Podcast position will sync after reconnecting.'
          : 'Podcast position cannot sync. Download this episode again online.';
      player.addEventListener('loadedmetadata', () => {
        if (!playing || playing.id !== record.id) return;
        if (lastAudioPosition > 0 && lastAudioPosition < player.duration) {
          player.addEventListener('seeked', () => { audioReady = true; }, { once: true });
          player.currentTime = lastAudioPosition;
        } else audioReady = true;
      }, { once: true });
      await player.play();
    });
  });
  function saveAudioPosition(force) {
    if (!playing || playing.kind !== 'audio' || !playing.syncable || !audioReady || !Number.isFinite(player.currentTime)) return;
    const position = Math.min(604800, player.currentTime);
    if (lastAudioPosition !== null && Math.abs(position - lastAudioPosition) < (force ? 0.1 : 10)) return;
    lastAudioPosition = position;
    const { scope: owner, id } = playing;
    audioWrites = audioWrites.then(() => storage.queueAudioProgress(owner, id, position)).catch(error => {
      if (playing?.id === id && lastAudioPosition === position) lastAudioPosition = null;
      if (scope === owner) document.getElementById('audio-status').textContent = error.message || 'Podcast position could not be saved.';
    });
  }
  player.addEventListener('timeupdate', () => saveAudioPosition(false));
  player.addEventListener('pause', () => saveAudioPosition(true));
  player.addEventListener('seeked', () => saveAudioPosition(true));
  window.addEventListener('pagehide', () => { releaseAudio(); releaseBook(); });
  function render() {
    releaseBook();
    const item = items.find(row => row.key === selected);
    if (!item) { content.innerHTML = '<p>Choose an offline story or book.</p>'; return; }
    const data = item.data;
    if (item.kind === 'edition') {
      try {
        content.innerHTML = `<h2>${escape(data.title)}</h2><p>Bound edition saved on this device.</p>
          <button type="button" data-remove-copy>Remove offline edition</button>
          <p>Lead, hold, weights, arrivals, new editions and history require an online connection.</p>
          <div class="edition-controls"><button type="button" disabled>Change lead</button>
            <button type="button" disabled>Hold story</button><button type="button" disabled>Change weights</button>
            <button type="button" disabled>Add arrivals</button><button type="button" disabled>New edition</button>
            <button type="button" disabled>Edition history</button></div>
          <div class="edition-controls"><button type="button" data-edition-page="-1">Previous page</button>
            <span data-edition-count></span><button type="button" data-edition-page="1">Next page</button></div>
          <nav data-edition-contents aria-label="Edition contents"></nav><div class="edition-page" data-edition-page-content></div>`;
        const viewport = content.querySelector('[data-edition-page-content]');
        const probe = document.createElement('div');
        probe.className = 'edition-measure'; document.body.append(probe);
        try {
          editionModel = window.SNFXReaderEdition.layout(data.entries, viewport.clientWidth || 700, data.edition, {
            height: viewport.clientHeight || 520,
            measureCard(entry, width) {
              probe.style.width = `${Math.max(1, width - 24)}px`;
              probe.textContent = `${entry.feed_title} ${entry.title} ${entry.card.excerpt || ''}`;
              return probe.getBoundingClientRect().height + 40;
            },
            measureHeader: () => 64,
          });
        } finally { probe.remove(); }
        editionPage = Math.max(0, Math.min(editionPage, editionModel.pages.length - 1));
        content.querySelector('[data-edition-count]').textContent = `${editionPage + 1} / ${editionModel.pages.length}`;
        content.querySelector('[data-edition-page="-1"]').disabled = editionPage === 0;
        content.querySelector('[data-edition-page="1"]').disabled = editionPage === editionModel.pages.length - 1;
        content.querySelector('[data-edition-contents]').innerHTML = editionModel.segments.map(segment =>
          `<button type="button" data-edition-section="${segment.start}">${escape(segment.name)}</button>`).join('');
        const page = editionModel.pages[editionPage];
        const visible = page.kind === 'cover'
          ? [data.entries.find(entry => entry.id === data.edition.cover_entry_id) || data.entries[0]].filter(Boolean)
          : page.kind === 'section' ? page.entries : [];
        viewport.innerHTML = page.kind === 'end' ? '<h3>The end</h3>' :
          `<h3>${escape(page.kind === 'cover' ? 'Cover' : page.section.name)}</h3><div class="edition-cards">
          ${visible.map(entry => `<div class="edition-card"><div data-edition-image="${escape(entry.id)}"></div>
            <p>${escape(entry.feed_title)}</p><button type="button" data-edition-story="${escape(entry.id)}"
              ${items.some(row => row.kind === 'story' && row.id === entry.id) ? '' : 'disabled'}>
              ${escape(entry.title)}</button><p>${escape(entry.card.excerpt || '')}</p>
            ${items.some(row => row.kind === 'story' && row.id === entry.id) ? '' : '<p>Story unavailable offline.</p>'}</div>`).join('')}</div>`;
        const generation = renderId, currentScope = scope;
        void (async () => {
          const allocated = [];
          try {
            for (const entry of visible.filter(row => row.has_image)) {
              const record = await storage.getMedia(currentScope, 'edition-asset', `${data.id}:${entry.id}`);
              if (generation !== renderId || scope !== currentScope) return;
              const target = viewport.querySelector(`[data-edition-image="${entry.id}"]`);
              if (!record) { target.textContent = 'Image unavailable offline.'; continue; }
              const url = URL.createObjectURL(record.blob), image = document.createElement('img');
              allocated.push(url); image.alt = ''; image.src = url; target.replaceChildren(image);
            }
            if (generation === renderId && scope === currentScope) bookUrls = allocated.splice(0);
          } catch (error) {
            if (generation === renderId) status.textContent = error.message || 'Edition images are unavailable.';
          } finally { for (const url of allocated) URL.revokeObjectURL(url); }
        })();
      } catch (error) { content.textContent = error.message || 'This edition is unavailable offline.'; }
      return;
    }
    if (item.kind === 'story') {
      if (!data.reading_content) {
        content.innerHTML = `<h2>${escape(data.title)}</h2><p>${escape(data.feed_title)}</p>
          <button type="button" data-remove-copy>Remove offline copy</button>
          <p>Legacy copy: save it again online for anchored reading.</p><div class="copy">${escape(data.content)}</div>
          <label><input type="checkbox" data-read${data.is_read ? ' checked' : ''}> Mark as read</label>
          <label><input type="checkbox" data-saved${data.is_saved ? ' checked' : ''}> Save for later</label>
          <label>Reading progress <input type="range" min="0" max="100" step="1" data-progress value="${Math.round(data.progress * 100)}"></label>`;
        return;
      }
      content.innerHTML = `<h2>${escape(data.title)}</h2><p>${escape(data.feed_title)}</p>
        <button type="button" data-remove-copy>Remove offline copy</button>
        <div class="flow-controls"><button type="button" data-page="-1">Previous page</button>
          <span data-flow-label></span><button type="button" data-page="1">Next page</button></div>
        <div data-flow-remaining></div><div class="book-viewport" data-flow-viewport data-mode="pages">
          <div class="book-content" data-flow-content></div></div><p data-asset-status role="status"></p>
        <label><input type="checkbox" data-read${data.is_read ? ' checked' : ''}> Mark as read</label>
        <label><input type="checkbox" data-saved${data.is_saved ? ' checked' : ''}> Save for later</label>
        <label>Reading progress <input type="range" min="0" max="100" step="1" data-progress value="${Math.round(data.progress * 100)}"></label>
        <div class="actions"><button type="button" data-story-note="bookmark">Bookmark</button>
          <button type="button" data-story-note="highlight">Highlight selected text</button>
          <button type="button" data-story-note="note">Note on selected text</button></div>
        <h3>Story annotations</h3>${(data.annotations || []).map(note =>
          `<div class="note"><button type="button" data-story-note-open="${escape(note.id)}"${note.anchor_stale ? ' disabled' : ''}>${escape(note.quote || 'Bookmark')}${note.anchor_stale ? ' · Location unavailable' : ''}</button>
          ${note.body ? `<p>${escape(note.body)}</p>` : ''}
          <button type="button" data-story-note-edit="${escape(note.id)}">Edit note</button>
          <button type="button" data-story-note-delete="${escape(note.id)}">Delete note</button></div>`).join('')}`;
      const generation = renderId, currentScope = scope;
      void (async () => {
        const allocated = [];
        try {
          const reading = data.reading_content;
          if (!reading || !Array.isArray(reading.paragraphs)) throw new Error('Story content is unavailable offline.');
          const container = content.querySelector('[data-flow-content]');
          if (typeof reading.html === 'string') {
            const template = document.createElement('template');
            template.innerHTML = reading.html;
            const tags = new Set(['DIV', 'P', 'SPAN', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL',
              'LI', 'BLOCKQUOTE', 'PRE', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'SUP', 'SUB', 'A', 'IMG']);
            for (const node of template.content.querySelectorAll('*')) {
              const allowed = node.tagName === 'IMG' ? ['data-reader-asset', 'alt', 'src']
                : node.tagName === 'A' ? ['data-reader-href'] : [];
              if (!tags.has(node.tagName) || [...node.attributes].some(attribute => !allowed.includes(attribute.name))) {
                throw new Error('Story content contains unsupported markup.');
              }
            }
            let missing = 0;
            for (const image of template.content.querySelectorAll('img')) {
              const id = image.getAttribute('data-reader-asset'), src = image.getAttribute('src');
              image.removeAttribute('src');
              if (!/^[0-9a-f]{64}$/.test(id || '') || src !== `/social/api/reader/entries/${data.id}/assets/${id}`) {
                missing++; continue;
              }
              const record = await storage.getMedia(currentScope, 'story-asset', `${data.id}:${id}`);
              if (!record) { missing++; continue; }
              const url = URL.createObjectURL(record.blob);
              allocated.push(url); image.src = url;
            }
            const wrapper = document.createElement('div');
            wrapper.dataset.paragraph = 'rich:0'; wrapper.append(template.content);
            if (reading.paragraphs.length !== 1 || reading.paragraphs[0].id !== 'rich:0'
                || wrapper.textContent !== reading.paragraphs[0].text) throw new Error('Story text does not match its saved anchors.');
            if (generation !== renderId || scope !== currentScope) return;
            container.replaceChildren(wrapper);
            content.querySelector('[data-asset-status]').textContent = missing ? `${missing} story image(s) unavailable offline.` : '';
          } else {
            for (const paragraph of reading.paragraphs) {
              const node = document.createElement('p');
              node.dataset.paragraph = paragraph.id; node.textContent = paragraph.text; container.append(node);
            }
          }
          if (generation !== renderId || scope !== currentScope) return;
          bookUrls = allocated.splice(0);
          window.SNFXReaderBookContent.showHighlights(container, { chapter: 0,
            chapters: [{ reading_content: reading }],
            notes: (data.annotations || []).map(note => ({ ...note, chapter: 0 })) });
          const initial = data.position && data.position.content_revision === reading.revision
            ? { paragraph: data.position.paragraph_id, offset: data.position.offset } : { fraction: data.progress };
          bookFlow = window.SNFXReaderFlow.create(content.querySelector('[data-flow-viewport]'), initial, change => {
            const position = change.anchor ? { paragraph_id: change.anchor.paragraph, offset: change.anchor.offset,
              content_revision: reading.revision } : undefined;
            void perform(() => storage.update(currentScope, 'story', data.id,
              { progress: change.fraction, ...(position ? { position } : {}) }));
          });
        } catch (error) {
          if (generation === renderId) status.textContent = error.message || 'Story content is unavailable.';
        } finally { for (const url of allocated) URL.revokeObjectURL(url); }
      })();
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
        `<div class="note"><button type="button" data-note-open="${escape(note.id)}"${note.anchor_stale ? ' disabled' : ''}>Chapter ${note.chapter + 1}${note.quote ? ': ' + escape(note.quote) : ' · Bookmark'}${note.anchor_stale ? ' · Location unavailable' : ''}</button>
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
    if (target) { selected = target.dataset.item; editionPage = 0; render(); }
  });
  content.addEventListener('change', event => {
    const item = items.find(row => row.key === selected);
    if (item?.kind === 'story' && event.target.matches('[data-read]')) {
      void perform(() => storage.markStoryRead(scope, item.id, event.target.checked));
      return;
    }
    if (!item || !event.target.matches('[data-progress], [data-saved]')) return;
    const progress = event.target.matches('[data-progress]') ? Number(event.target.value) / 100 : item.data.progress;
    const changes = item.kind === 'book' ? { chapter: item.data.chapter, progress }
      : event.target.matches('[data-saved]') ? { saved: event.target.checked } : { progress };
    void perform(() => storage.update(scope, item.kind, item.id, changes));
  });
  content.addEventListener('click', event => {
    const item = items.find(row => row.key === selected);
    if (item && event.target.closest('[data-remove-copy]')) {
      if (window.confirm(item.kind === 'edition' ? 'Remove this offline edition? Saved stories are kept.'
        : 'Remove this offline copy and its unsynced changes? The server copy will not be removed.')) {
        void perform(async () => { await storage.remove(scope, item.kind, item.id); selected = ''; });
      }
      return;
    }
    if (item?.kind === 'edition') {
      const step = event.target.closest('[data-edition-page]'), section = event.target.closest('[data-edition-section]');
      const story = event.target.closest('[data-edition-story]');
      if (step) { editionPage += Number(step.dataset.editionPage); render(); }
      if (section) { editionPage = Number(section.dataset.editionSection); render(); }
      if (story) {
        const saved = items.find(row => row.kind === 'story' && row.id === story.dataset.editionStory);
        if (saved) { selected = saved.key; render(); }
      }
      return;
    }
    const pageButton = event.target.closest('[data-page]');
    if (item && pageButton) { bookFlow?.turn(Number(pageButton.dataset.page)); return; }
    if (item?.kind === 'story') {
      const create = event.target.closest('[data-story-note]');
      const edit = event.target.closest('[data-story-note-edit]');
      const remove = event.target.closest('[data-story-note-delete]');
      const open = event.target.closest('[data-story-note-open]');
      if (create) void perform(() => {
        const kind = create.dataset.storyNote, reading = item.data.reading_content;
        if (!reading) throw new Error('Save this story online again to add annotations.');
        let selection;
        if (kind === 'bookmark') {
          const position = item.data.position?.content_revision === reading.revision ? item.data.position
            : { paragraph_id: reading.paragraphs[0]?.id, offset: 0, content_revision: reading.revision };
          selection = { quote: '', anchor: { paragraph_id: position.paragraph_id, start: position.offset,
            end: position.offset, content_revision: position.content_revision } };
        } else {
          selection = window.SNFXReaderBookContent.selection(content.querySelector('[data-flow-content]'), reading);
        }
        const body = kind === 'note' ? window.prompt('Note on selected text', '') : '';
        if (body === null) return;
        return storage.addStoryNote(scope, item.id, { id: crypto.randomUUID(), kind, body, color: 'yellow', ...selection });
      });
      if (edit) {
        const note = item.data.annotations?.find(row => row.id === edit.dataset.storyNoteEdit);
        if (note) {
          const body = window.prompt('Edit note', note.body || '');
          if (body !== null) void perform(() => storage.mutateStoryNote(scope, item.id, note.id, 'edit', body));
        }
      }
      if (remove && window.confirm('Delete this annotation?')) {
        void perform(() => storage.mutateStoryNote(scope, item.id, remove.dataset.storyNoteDelete, 'delete'));
      }
      if (open) {
        const note = item.data.annotations?.find(row => row.id === open.dataset.storyNoteOpen);
        if (note && !note.anchor_stale) void perform(() => storage.update(scope, 'story', item.id,
          { position: {
            paragraph_id: note.anchor.paragraph_id, offset: note.anchor.start, content_revision: note.anchor.content_revision,
          } }));
      }
      return;
    }
    if (!item || item.kind !== 'book') return;
    const chapterButton = event.target.closest('[data-chapter]');
    const tocButton = event.target.closest('[data-toc]');
    const internalLink = event.target.closest('[data-epub-chapter]');
    const noteButton = event.target.closest('[data-note]');
    const openNote = event.target.closest('[data-note-open]');
    const editNote = event.target.closest('[data-note-edit]');
    const deleteNote = event.target.closest('[data-note-delete]');
    if (chapterButton) void perform(() => storage.update(scope, 'book', item.id,
      { chapter: item.data.chapter + Number(chapterButton.dataset.chapter), progress: 0 }));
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
      if (note && !note.anchor_stale) void perform(() => storage.update(scope, 'book', item.id,
        { chapter: note.chapter, progress: note.progress, ...(note.anchor ? { position: {
          paragraph_id: note.anchor.paragraph_id, offset: note.anchor.start, content_revision: note.anchor.content_revision,
        } } : {}) }));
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
        const reading = item.data.chapters[item.data.chapter].reading_content;
        const point = bookFlow?.anchor();
        if (noteButton.dataset.note === 'bookmark' && !point) throw new Error('The current reading position is unavailable.');
        const selectedText = noteButton.dataset.note === 'highlight'
          ? window.SNFXReaderBookContent.selection(content.querySelector('[data-chapter-text]'), reading)
          : { quote: '', anchor: { paragraph_id: point.paragraph, start: point.offset, end: point.offset,
            content_revision: reading.revision } };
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
