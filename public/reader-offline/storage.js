(function (root) {
  'use strict';
  const DB = 'athena-reader-offline-v1';
  const DB_VERSION = 2;
  const DEFAULT_MEDIA_QUOTA = 512 * 1024 * 1024;
  const MAX_MEDIA_QUOTA = 2 * 1024 * 1024 * 1024;
  const MAX_MEDIA_ITEM = 256 * 1024 * 1024;
  const MAX_BOOK_ASSET = 2 * 1024 * 1024;
  const MAX_BOOK_ASSETS = 12 * 1024 * 1024;
  const MEDIA_KINDS = ['audio', 'video', 'image', 'speech'];
  const channel = root.BroadcastChannel ? new root.BroadcastChannel('athena-reader-account') : null;
  const notify = () => {
    if (channel) channel.postMessage('changed');
    else {
      try { root.localStorage.setItem('athena-reader-account-event', root.crypto.randomUUID()); }
      catch { console.error('[Reader] Offline account notification failed.'); }
    }
  };
  const validScope = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const validId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const validBookAssetId = value => typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{64}$/i.test(value);
  const validEditionAssetId = value => typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const key = (scope, kind, id) => `${scope}:${kind}:${id}`;
  function assertKey(scope, kind, id) {
    if (!validScope(scope) || !['story', 'book', 'edition'].includes(kind) || !validId(id)) throw new Error('Invalid offline account or item.');
  }
  function assertMediaKey(scope, kind, id) {
    if (!validScope(scope) || !(MEDIA_KINDS.includes(kind) && validId(id)
        || ['book-asset', 'story-asset'].includes(kind) && validBookAssetId(id)
        || kind === 'edition-asset' && validEditionAssetId(id))) throw new Error('Invalid offline media account or item.');
  }
  function validOffset(text, offset) {
    if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return false;
    const before = text.charCodeAt(offset - 1), after = text.charCodeAt(offset);
    return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
  }
  function paragraphFor(content, position) {
    if (!content || !Array.isArray(content.paragraphs) || !position
        || position.content_revision !== content.revision || typeof position.paragraph_id !== 'string') return null;
    return content.paragraphs.find(paragraph => paragraph.id === position.paragraph_id
      && typeof paragraph.text === 'string') || null;
  }
  function quotaKey(scope) { return `media-quota:${scope}`; }
  function open() {
    return new Promise((resolve, reject) => {
      const request = root.indexedDB.open(DB, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
        for (const name of ['items', 'pending', 'media']) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'key' }).createIndex('scope', 'scope');
        }
      };
      request.onerror = () => reject(new Error('Offline storage is unavailable.'));
      request.onblocked = () => reject(new Error('Offline storage is blocked by another tab.'));
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
  }
  async function run(stores, mode, callback) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      let output;
      transaction.oncomplete = () => { db.close(); resolve(output); };
      transaction.onabort = transaction.onerror = () => { db.close(); reject(transaction.error || new Error('Offline storage operation failed.')); };
      try { callback(transaction, value => { output = value; }); }
      catch (error) { transaction.abort(); db.close(); reject(error); }
    });
  }
  async function runScoped(scope, stores, mode, callback) {
    let locked = false;
    return run([...new Set([...stores, 'meta'])], mode, (tx, set) => {
      const request = tx.objectStore('meta').get('active');
      request.onsuccess = () => {
        if (request.result?.scope !== scope) { locked = true; tx.abort(); return; }
        callback(tx, set);
      };
    }).catch(error => {
      if (locked) throw new Error('Offline account is locked.');
      throw error;
    });
  }
  async function setActive(scope) {
    if (!validScope(scope)) throw new Error('Sign in before enabling offline reading.');
    await run(['meta'], 'readwrite', tx => tx.objectStore('meta').put({ key: 'active', scope }));
    notify();
  }
  async function active() {
    return run(['meta'], 'readonly', (tx, set) => {
      const request = tx.objectStore('meta').get('active');
      request.onsuccess = () => set(request.result?.scope || null);
    });
  }
  async function clearActiveUnless(scope) {
    await run(['meta'], 'readwrite', tx => {
      const store = tx.objectStore('meta');
      const request = store.get('active');
      request.onsuccess = () => { if (request.result && request.result.scope !== scope) store.delete('active'); };
    });
    notify();
  }
  async function save(scope, kind, data) {
    assertKey(scope, kind, data?.id);
    const record = { key: key(scope, kind, data.id), scope, kind, id: data.id, data };
    let conflict = false;
    await runScoped(scope, ['items', 'pending'], 'readwrite', tx => {
      const request = tx.objectStore('pending').index('scope').openCursor(scope);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          if (cursor.value.id === data.id && (cursor.value.kind === kind || kind === 'book' && cursor.value.kind.startsWith('note')
              || kind === 'story' && cursor.value.kind.startsWith('story-'))) {
            conflict = true;
            return;
          }
          cursor.continue();
          return;
        }
        tx.objectStore('items').put(record);
      };
    });
    if (conflict) throw new Error('Sync or resolve offline changes before replacing this copy.');
    notify();
  }
  async function saveBook(scope, book, fetchImpl = root.fetch) {
    assertKey(scope, 'book', book?.id);
    if (!Array.isArray(book.chapters) || !Array.isArray(book.assets) || book.assets.length > 1000
        || typeof fetchImpl !== 'function') throw new Error('Invalid offline book snapshot.');
    return saveWithAssets(scope, 'book', book, book.assets, fetchImpl);
  }
  async function saveStory(scope, story, fetchImpl = root.fetch) {
    assertKey(scope, 'story', story?.id);
    if (!story.reading_content || !Array.isArray(story.reading_content.paragraphs) || !Array.isArray(story.annotations)
        || typeof fetchImpl !== 'function') throw new Error('Invalid offline story snapshot.');
    const assets = [];
    if (typeof story.reading_content.html === 'string') {
      const template = root.document.createElement('template');
      template.innerHTML = story.reading_content.html;
      for (const image of template.content.querySelectorAll('img[src]')) {
        const id = image.getAttribute('data-reader-asset'), url = image.getAttribute('src');
        if (!assets.some(asset => asset.id === id)) assets.push({ id, url });
      }
    }
    return saveWithAssets(scope, 'story', story, assets, fetchImpl);
  }
  async function saveEdition(scope, snapshot, fetchImpl = root.fetch) {
    const issue = snapshot?.edition, entries = snapshot?.entries;
    assertKey(scope, 'edition', issue?.id);
    if (!Array.isArray(entries) || entries.length > 200 || typeof fetchImpl !== 'function'
        || !Array.isArray(issue.sections) || !Number.isInteger(issue.revision)) throw new Error('Invalid offline edition.');
    const ids = new Set(), records = [], cards = [];
    let total = 0, unavailable = 0;
    for (const entry of entries) {
      if (!validId(entry.id) || ids.has(entry.id) || typeof entry.title !== 'string'
          || !entry.card || typeof entry.card !== 'object') throw new Error('Invalid offline edition card.');
      ids.add(entry.id);
      const card = { id: entry.id, title: entry.title, feed_title: entry.feed_title || '',
        folder: entry.folder || '', has_image: !!entry.has_image, card: entry.card };
      cards.push(card);
      if (!entry.has_image) continue;
      const url = `/social/api/reader/entries/${entry.id}/image?edition=${issue.id}`;
      if (entry.card.image_url !== url) throw new Error('Invalid offline edition artwork.');
      const response = await fetchImpl(url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
      if ([404, 502].includes(response.status)) { unavailable++; continue; }
      const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (response.status !== 200 || !/^image\/(?:png|jpeg|gif|webp)$/.test(type)
          || !response.body?.getReader) throw new Error('An edition image is unavailable for offline reading.');
      const declared = response.headers.get('content-length');
      if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BOOK_ASSET)) {
        throw new Error('An edition image exceeds the offline size limit.');
      }
      const reader = response.body.getReader(), chunks = [];
      let bytes = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > MAX_BOOK_ASSET || total + bytes > MAX_BOOK_ASSETS) throw new Error('Edition images exceed the offline size limit.');
          chunks.push(part.value);
        }
      } catch (error) { await reader.cancel(error).catch(() => {}); throw error; }
      if (!bytes) throw new Error('An edition image is empty.');
      total += bytes;
      const id = `${issue.id}:${entry.id}`;
      records.push({ key: key(scope, 'edition-asset', id), scope, kind: 'edition-asset', id,
        blob: new root.Blob(chunks, { type }), bytes, mimeType: type, title: entry.title,
        savedAt: new Date().toISOString() });
    }
    const ordered = issue.sections.flatMap(section => Array.isArray(section.entry_ids) ? section.entry_ids : [null]);
    if (ordered.length !== ids.size || new Set(ordered).size !== ids.size || ordered.some(id => !ids.has(id))) {
      throw new Error('Edition sections do not match their stories.');
    }
    let quotaExceeded = false, missing = false;
    await runScoped(scope, ['items', 'media'], 'readwrite', tx => {
      const items = tx.objectStore('items'), media = tx.objectStore('media');
      const itemsRequest = items.index('scope').getAll(scope), mediaRequest = media.index('scope').getAll(scope);
      const quotaRequest = tx.objectStore('meta').get(quotaKey(scope));
      let savedItems, allMedia, quota, count = 0;
      function finish() {
        if (++count !== 3) return;
        if (cards.some(card => !savedItems.some(item => item.kind === 'story' && item.id === card.id))) {
          missing = true; tx.abort(); return;
        }
        const old = allMedia.filter(record => record.kind === 'edition-asset');
        const used = allMedia.reduce((sum, record) => sum + record.bytes, 0)
          - old.reduce((sum, record) => sum + record.bytes, 0);
        if (used + total > (quota?.bytes ?? DEFAULT_MEDIA_QUOTA)) { quotaExceeded = true; tx.abort(); return; }
        for (const record of old) media.delete(record.key);
        for (const item of savedItems) if (item.kind === 'edition') items.delete(item.key);
        for (const record of records) media.put(record);
        items.put({ key: key(scope, 'edition', issue.id), scope, kind: 'edition', id: issue.id,
          data: { id: issue.id, title: `Edition ${issue.date}`, edition: issue, entries: cards } });
      }
      itemsRequest.onsuccess = () => { savedItems = itemsRequest.result; finish(); };
      mediaRequest.onsuccess = () => { allMedia = mediaRequest.result; finish(); };
      quotaRequest.onsuccess = () => { quota = quotaRequest.result; finish(); };
    }).catch(error => {
      if (missing) throw new Error('Save all edition stories before saving the edition.');
      if (quotaExceeded) throw new Error('Offline media quota exceeded; remove downloads or increase the quota.');
      throw error;
    });
    notify();
    return { stories: cards.length, assets: records.length, unavailable };
  }
  async function saveWithAssets(scope, kind, data, assets, fetchImpl) {
    const records = [], ids = new Set();
    const assetKind = `${kind}-asset`, route = kind === 'book' ? 'books' : 'entries';
    let total = 0;
    for (const asset of assets) {
      if (!/^[0-9a-f]{64}$/.test(asset?.id || '') || ids.has(asset.id)
          || kind === 'book' && !/^image\/(?:png|jpeg|gif|webp)$/.test(asset.type || '')
          || asset.url !== `/social/api/reader/${route}/${data.id}/assets/${asset.id}`) {
        throw new Error(`Invalid offline ${kind} asset.`);
      }
      ids.add(asset.id);
      const response = await fetchImpl(asset.url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
      const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (response.status !== 200 || !/^image\/(?:png|jpeg|gif|webp)$/.test(type)
          || kind === 'book' && type !== asset.type
          || !response.body?.getReader) throw new Error(`A ${kind} image is unavailable for offline reading.`);
      const declared = response.headers.get('content-length');
      if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BOOK_ASSET)) {
        throw new Error(`A ${kind} image exceeds the offline size limit.`);
      }
      const reader = response.body.getReader(), chunks = [];
      let bytes = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > MAX_BOOK_ASSET || total + bytes > MAX_BOOK_ASSETS) throw new Error(`${kind} images exceed the offline size limit.`);
          chunks.push(part.value);
        }
      } catch (error) {
        await reader.cancel(error).catch(() => {});
        throw error;
      }
      if (!bytes) throw new Error(`A ${kind} image is empty.`);
      total += bytes;
      const id = `${data.id}:${asset.id}`, blob = new root.Blob(chunks, { type });
      records.push({ key: key(scope, assetKind, id), scope, kind: assetKind, id, blob, bytes,
        mimeType: type, title: data.title || '', savedAt: new Date().toISOString() });
    }
    let conflict = false, quotaExceeded = false;
    await runScoped(scope, ['items', 'pending', 'media'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending'), media = tx.objectStore('media');
      const changesRequest = pending.index('scope').getAll(scope), mediaRequest = media.index('scope').getAll(scope);
      const quotaRequest = tx.objectStore('meta').get(quotaKey(scope));
      let changes, all, quota, count = 0;
      function finish() {
        if (++count !== 3) return;
        if (changes.some(change => change.id === data.id && (change.kind === kind
            || kind === 'book' && change.kind.startsWith('note')
            || kind === 'story' && change.kind.startsWith('story-')))) {
          conflict = true; tx.abort(); return;
        }
        const old = all.filter(record => record.kind === assetKind && record.id.startsWith(`${data.id}:`));
        const used = all.reduce((sum, record) => sum + record.bytes, 0)
          - old.reduce((sum, record) => sum + record.bytes, 0);
        if (used + total > (quota?.bytes ?? DEFAULT_MEDIA_QUOTA)) { quotaExceeded = true; tx.abort(); return; }
        for (const record of old) media.delete(record.key);
        for (const record of records) media.put(record);
        items.put({ key: key(scope, kind, data.id), scope, kind, id: data.id, data });
      }
      changesRequest.onsuccess = () => { changes = changesRequest.result; finish(); };
      mediaRequest.onsuccess = () => { all = mediaRequest.result; finish(); };
      quotaRequest.onsuccess = () => { quota = quotaRequest.result; finish(); };
    }).catch(error => {
      if (conflict) throw new Error('Sync or resolve offline changes before replacing this copy.');
      if (quotaExceeded) throw new Error('Offline media quota exceeded; remove downloads or increase the quota.');
      throw error;
    });
    notify();
    return { assets: records.length, bytes: total };
  }
  async function list(scope, storeName = 'items') {
    if (!validScope(scope) || !['items', 'pending'].includes(storeName)) throw new Error('Invalid offline account.');
    return runScoped(scope, [storeName], 'readonly', (tx, set) => {
      const request = tx.objectStore(storeName).index('scope').getAll(scope);
      request.onsuccess = () => set(request.result);
    });
  }
  async function update(scope, kind, id, changes) {
    assertKey(scope, kind, id);
    if (kind === 'edition') throw new Error('Edition changes require an online connection.');
    if (!changes || typeof changes !== 'object') throw new Error('Invalid offline change.');
    if (kind === 'story') return queueStoryChange(scope, id, 'story', changes);
    const itemKey = key(scope, kind, id);
    let missing = false, invalidPosition = false;
    await runScoped(scope, ['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const itemRequest = items.get(itemKey), pendingRequest = pending.index('scope').getAll(scope);
      let item, changesPending, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (!item) { missing = true; return; }
        const data = item.data;
        if (!Number.isInteger(changes.chapter) || changes.chapter < 0 || changes.chapter >= data.chapters.length
            || typeof changes.progress !== 'number' || !Number.isFinite(changes.progress) || changes.progress < 0 || changes.progress > 1) {
          tx.abort(); return;
        }
        if (changes.position !== undefined) {
          const paragraph = paragraphFor(data.chapters[changes.chapter].reading_content, changes.position);
          if (!paragraph || !validOffset(paragraph.text, changes.position.offset)) {
            invalidPosition = true; tx.abort(); return;
          }
        }
        data.chapter = changes.chapter; data.progress = changes.progress;
        data.position = changes.position ?? null;
        const revision = changesPending.reduce((latest, row) =>
          row.kind === 'book' && row.id === id ? Math.max(latest, row.body.revision + 1) : latest, data.revision);
        if (!Number.isInteger(revision) || revision < 0 || revision >= 2147483647) {
          tx.abort(); return;
        }
        const body = { chapter: data.chapter, progress: data.progress, revision,
          ...(data.position ? { position: data.position } : {}) };
        const token = root.crypto.randomUUID();
        items.put(item);
        pending.put({ key: key(scope, kind, token), scope, kind, id, body, token });
      }
      itemRequest.onsuccess = () => { item = itemRequest.result; finish(); };
      pendingRequest.onsuccess = () => { changesPending = pendingRequest.result; finish(); };
    }).catch(error => {
      if (invalidPosition) throw new Error('Reading position does not match the saved text.');
      throw error;
    });
    if (missing) throw new Error('Offline copy not found.');
    notify();
  }
  async function queueStoryChange(scope, id, kind, changes) {
    assertKey(scope, 'story', id);
    if (kind === 'story-read' ? typeof changes?.read !== 'boolean'
      : !changes || changes.saved === undefined && changes.progress === undefined && changes.position === undefined
        || changes.saved !== undefined && typeof changes.saved !== 'boolean'
        || changes.progress !== undefined && (typeof changes.progress !== 'number'
          || !Number.isFinite(changes.progress) || changes.progress < 0 || changes.progress > 1)) {
      throw new Error('Invalid offline story change.');
    }
    let problem = '';
    await runScoped(scope, ['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const itemRequest = items.get(key(scope, 'story', id)), pendingRequest = pending.index('scope').getAll(scope);
      let item, changesPending, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (!item) { problem = 'Offline copy not found.'; tx.abort(); return; }
        const data = item.data;
        if (!Number.isInteger(data.revision) || data.revision < 0) {
          problem = 'Offline story revision is unavailable.'; tx.abort(); return;
        }
        if (kind === 'story' && changes.position !== undefined) {
          const paragraph = paragraphFor(data.reading_content, changes.position);
          if (!paragraph || !validOffset(paragraph.text, changes.position.offset)) {
            problem = 'Reading position does not match the saved text.'; tx.abort(); return;
          }
        }
        const revision = changesPending.reduce((latest, row) =>
          row.id === id && ['story', 'story-read'].includes(row.kind)
            ? Math.max(latest, row.body.revision + 1) : latest, data.revision);
        if (!Number.isInteger(revision) || revision >= 2147483647) {
          problem = 'Offline story revision is unavailable.'; tx.abort(); return;
        }
        const token = root.crypto.randomUUID();
        let body;
        if (kind === 'story-read') {
          data.is_read = changes.read;
          body = { read: changes.read, revision };
        } else {
          if (changes.saved !== undefined) data.is_saved = changes.saved;
          if (changes.progress !== undefined) data.progress = changes.progress;
          if (changes.position !== undefined) data.position = changes.position;
          else if (changes.progress !== undefined) data.position = null;
          body = { revision, ...(changes.saved !== undefined ? { saved: changes.saved } : {}),
            ...(changes.progress !== undefined ? { progress: changes.progress } : {}),
            ...(changes.position !== undefined ? { position: changes.position } : {}) };
        }
        items.put(item);
        pending.put({ key: key(scope, kind, token), scope, kind, id, body, token });
      }
      itemRequest.onsuccess = () => { item = itemRequest.result; finish(); };
      pendingRequest.onsuccess = () => { changesPending = pendingRequest.result; finish(); };
    }).catch(error => { if (problem) throw new Error(problem); throw error; });
    notify();
  }
  async function markStoryRead(scope, id, read) {
    return queueStoryChange(scope, id, 'story-read', { read });
  }
  async function acknowledge(scope, change, revision) {
    const bookNote = ['note', 'note-edit', 'note-delete'].includes(change.kind);
    const storyNote = ['story-note', 'story-note-edit', 'story-note-delete'].includes(change.kind);
    const noteChange = bookNote || storyNote;
    const storyState = ['story', 'story-read'].includes(change.kind);
    const audio = change.kind === 'audio-progress';
    if (audio) assertMediaKey(scope, 'audio', change.id);
    else assertKey(scope, bookNote ? 'book' : storyNote || storyState ? 'story' : change.kind, change.id);
    if (!noteChange && (!Number.isInteger(revision) || revision < 0)) throw new Error('Invalid sync receipt.');
    await runScoped(scope, ['items', 'pending', 'media'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const itemRequest = audio ? tx.objectStore('media').get(key(scope, 'audio', change.id))
        : items.get(key(scope, storyState ? 'story' : bookNote ? 'book' : storyNote ? 'story' : change.kind, change.id));
      const pendingRequest = pending.get(change.key);
      let item, current, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (!current || current.scope !== scope) return;
        if (!noteChange && item) {
          if (audio) {
            item.audio_revision = Math.max(item.audio_revision, revision);
            tx.objectStore('media').put(item);
          } else { item.data.revision = Math.max(item.data.revision, revision); items.put(item); }
        }
        if (current.token === change.token) pending.delete(change.key);
      }
      itemRequest.onsuccess = () => { item = itemRequest.result; finish(); };
      pendingRequest.onsuccess = () => { current = pendingRequest.result; finish(); };
    });
    notify();
  }
  async function recordFailure(scope, change, message, status = null) {
    if (!validScope(scope) || typeof change?.key !== 'string' || typeof change.token !== 'string'
        || typeof message !== 'string' || !message.trim()) throw new Error('Invalid offline sync failure.');
    await runScoped(scope, ['pending'], 'readwrite', tx => {
      const store = tx.objectStore('pending'), request = store.get(change.key);
      request.onsuccess = () => {
        const current = request.result;
        if (current?.scope === scope && current.token === change.token) {
          current.failure = { message: message.slice(0, 500), status: Number.isInteger(status) ? status : null };
          store.put(current);
        }
      };
    });
    notify();
  }
  async function addNote(scope, bookId, note) {
    assertKey(scope, 'book', bookId);
    if (!validId(note?.id) || !Number.isInteger(note.chapter) || note.chapter < 0
        || typeof note.progress !== 'number' || !Number.isFinite(note.progress) || note.progress < 0 || note.progress > 1
        || typeof note.quote !== 'string' || note.quote.length > 1000) throw new Error('Invalid offline note.');
    let missing = false, invalid = false;
    await runScoped(scope, ['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const request = items.get(key(scope, 'book', bookId));
      request.onsuccess = () => {
        const item = request.result;
        if (!item) { missing = true; return; }
        const chapter = item.data.chapters[note.chapter];
        if (!chapter || item.data.notes.some(existing => existing.id === note.id)) { invalid = true; return; }
        if (note.anchor !== undefined) {
          const paragraph = paragraphFor(chapter.reading_content, note.anchor);
          if (!paragraph || !validOffset(paragraph.text, note.anchor.start) || !validOffset(paragraph.text, note.anchor.end)
              || note.anchor.end < note.anchor.start
              || paragraph.text.slice(note.anchor.start, note.anchor.end) !== note.quote) { invalid = true; return; }
        } else if (note.quote && !chapter.text.includes(note.quote)) { invalid = true; return; }
        item.data.notes.push({ ...note, revision: 0, created_at: new Date().toISOString() });
        items.put(item);
        pending.put({ key: key(scope, 'note', note.id), scope, kind: 'note', id: bookId, body: note, token: root.crypto.randomUUID() });
      };
    });
    if (missing) throw new Error('Offline book not found.');
    if (invalid) throw new Error('The highlight is not in this chapter.');
    notify();
  }
  async function mutateNote(scope, bookId, noteId, action, body) {
    assertKey(scope, 'book', bookId);
    if (!validId(noteId) || !['edit', 'delete'].includes(action)
        || action === 'edit' && (typeof body !== 'string' || body.length > 5000)) {
      throw new Error('Invalid offline annotation change.');
    }
    let missing = false, invalid = false;
    await runScoped(scope, ['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const request = items.get(key(scope, 'book', bookId));
      request.onsuccess = () => {
        const item = request.result, note = item?.data.notes.find(entry => entry.id === noteId);
        if (!note) { missing = true; return; }
        if (!Number.isInteger(note.revision) || note.revision < 0) { invalid = true; return; }
        const token = root.crypto.randomUUID(), revision = note.revision;
        if (action === 'edit') { note.body = body; note.revision++; }
        else item.data.notes = item.data.notes.filter(entry => entry.id !== noteId);
        items.put(item);
        pending.put({ key: key(scope, `note-${action}`, token), scope, kind: `note-${action}`, id: bookId, noteId,
          body: action === 'edit' ? { revision, body } : { revision }, token });
      };
    });
    if (missing) throw new Error('Offline annotation not found.');
    if (invalid) throw new Error('Offline annotation revision is unavailable.');
    notify();
  }
  async function addStoryNote(scope, storyId, note) {
    assertKey(scope, 'story', storyId);
    if (!validId(note?.id) || !['bookmark', 'highlight', 'note'].includes(note.kind)
        || typeof note.body !== 'string' || note.body.length > 5000
        || typeof note.quote !== 'string' || note.quote.length > 10000
        || !['yellow', 'green', 'blue', 'pink', 'purple', 'orange'].includes(note.color)) {
      throw new Error('Invalid offline story annotation.');
    }
    let invalid = false;
    await runScoped(scope, ['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const request = items.get(key(scope, 'story', storyId));
      request.onsuccess = () => {
        const item = request.result, anchor = note.anchor;
        const paragraph = paragraphFor(item?.data.reading_content, anchor);
        if (!item || !Array.isArray(item.data.annotations) || item.data.annotations.some(row => row.id === note.id)
            || !paragraph || !validOffset(paragraph.text, anchor.start) || !validOffset(paragraph.text, anchor.end)
            || anchor.end < anchor.start || paragraph.text.slice(anchor.start, anchor.end) !== note.quote
            || (note.kind === 'bookmark' ? note.quote !== '' : note.quote === '')) { invalid = true; return; }
        item.data.annotations.push({ ...note, revision: 0, anchor_stale: false });
        items.put(item);
        pending.put({ key: key(scope, 'story-note', note.id), scope, kind: 'story-note',
          id: storyId, body: note, token: root.crypto.randomUUID() });
      };
    });
    if (invalid) throw new Error('Story annotation does not match the saved text.');
    notify();
  }
  async function mutateStoryNote(scope, storyId, noteId, action, body) {
    assertKey(scope, 'story', storyId);
    if (!validId(noteId) || !['edit', 'delete'].includes(action)
        || action === 'edit' && (typeof body !== 'string' || body.length > 5000)) {
      throw new Error('Invalid offline story annotation change.');
    }
    let missing = false;
    await runScoped(scope, ['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const request = items.get(key(scope, 'story', storyId));
      request.onsuccess = () => {
        const item = request.result, note = item?.data.annotations?.find(row => row.id === noteId);
        if (!note || !Number.isInteger(note.revision) || note.revision < 0) { missing = true; return; }
        const token = root.crypto.randomUUID(), revision = note.revision;
        if (action === 'edit') { note.body = body; note.revision++; }
        else item.data.annotations = item.data.annotations.filter(row => row.id !== noteId);
        items.put(item);
        pending.put({ key: key(scope, `story-note-${action}`, token), scope, kind: `story-note-${action}`,
          id: storyId, noteId, body: action === 'edit' ? { revision, body } : { revision }, token });
      };
    });
    if (missing) throw new Error('Offline story annotation or revision not found.');
    notify();
  }
  async function clear(scope) {
    if (!validScope(scope)) throw new Error('Invalid offline account.');
    await runScoped(scope, ['items', 'pending', 'media'], 'readwrite', tx => {
      for (const name of ['items', 'pending', 'media']) {
        const request = tx.objectStore(name).index('scope').openKeyCursor(scope);
        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) { tx.objectStore(name).delete(cursor.primaryKey); cursor.continue(); }
        };
      }
      const meta = tx.objectStore('meta'), current = meta.get('active');
      current.onsuccess = () => { if (current.result?.scope === scope) meta.delete('active'); };
      meta.delete(quotaKey(scope));
    });
    notify();
  }
  async function remove(scope, kind, id) {
    assertKey(scope, kind, id);
    await runScoped(scope, ['items', 'pending', 'media'], 'readwrite', tx => {
      tx.objectStore('items').delete(key(scope, kind, id));
      const store = tx.objectStore('pending'), request = store.index('scope').openCursor(scope);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (cursor.value.id === id && (cursor.value.kind === kind || kind === 'book' && cursor.value.kind.startsWith('note')
            || kind === 'story' && cursor.value.kind.startsWith('story-'))) cursor.delete();
        cursor.continue();
      };
      if (kind === 'book' || kind === 'story' || kind === 'edition') {
        const media = tx.objectStore('media'), assets = media.index('scope').openCursor(scope);
        assets.onsuccess = () => {
          const cursor = assets.result;
          if (!cursor) return;
          if (cursor.value.kind === `${kind}-asset` && cursor.value.id.startsWith(`${id}:`)) cursor.delete();
          cursor.continue();
        };
      }
    });
    notify();
  }
  async function saveMedia(scope, kind, id, blob, details = {}) {
    assertMediaKey(scope, kind, id);
    if (!(root.Blob && blob instanceof root.Blob) || !Number.isSafeInteger(blob.size) || blob.size < 1
        || blob.size > MAX_MEDIA_ITEM || !/^(audio|video|image)\/[a-z0-9.+-]+$/i.test(blob.type)) {
      throw new Error('Offline media must be a supported, bounded media file.');
    }
    if (!details || typeof details !== 'object' || Array.isArray(details)
        || details.title !== undefined && (typeof details.title !== 'string' || details.title.length > 500)
        || (details.audio_position !== undefined || details.audio_revision !== undefined)
          && (kind !== 'audio' || typeof details.audio_position !== 'number' || !Number.isFinite(details.audio_position)
            || details.audio_position < 0 || details.audio_position > 604800
            || !Number.isInteger(details.audio_revision) || details.audio_revision < 0 || details.audio_revision >= 2147483647)) {
      throw new Error('Invalid offline media details.');
    }
    const itemKey = key(scope, kind, id);
    const record = {
      key: itemKey, scope, kind, id, blob, bytes: blob.size,
      mimeType: blob.type.toLowerCase(), title: details.title || '',
      ...(details.audio_revision !== undefined ? { audio_position: details.audio_position, audio_revision: details.audio_revision } : {}),
      savedAt: new Date().toISOString(),
    };
    let quotaExceeded = false, accountLocked = false, pendingConflict = false;
    await run(['media', 'meta', 'pending'], 'readwrite', tx => {
      const media = tx.objectStore('media'), meta = tx.objectStore('meta');
      const allRequest = media.index('scope').getAll(scope);
      const activeRequest = meta.get('active'), quotaRequest = meta.get(quotaKey(scope));
      const pendingRequest = tx.objectStore('pending').index('scope').getAll(scope);
      let all, activeScope, quota, pending, count = 0;
      function finish() {
        if (++count !== 4) return;
        if (activeScope !== scope) { accountLocked = true; tx.abort(); return; }
        if (kind === 'audio' && pending.some(change => change.kind === 'audio-progress' && change.id === id)) {
          pendingConflict = true; tx.abort(); return;
        }
        const used = all.reduce((sum, item) => sum + item.bytes, 0)
          - (all.find(item => item.key === itemKey)?.bytes || 0);
        const limit = quota?.bytes ?? DEFAULT_MEDIA_QUOTA;
        if (used + record.bytes > limit) { quotaExceeded = true; tx.abort(); return; }
        media.put(record);
      }
      allRequest.onsuccess = () => { all = allRequest.result; finish(); };
      activeRequest.onsuccess = () => { activeScope = activeRequest.result?.scope || null; finish(); };
      quotaRequest.onsuccess = () => { quota = quotaRequest.result; finish(); };
      pendingRequest.onsuccess = () => { pending = pendingRequest.result; finish(); };
    }).catch(error => {
      if (accountLocked) throw new Error('Offline account is locked.');
      if (quotaExceeded) throw new Error('Offline media quota exceeded; remove downloads or increase the quota.');
      if (pendingConflict) throw new Error('Sync or resolve podcast progress before replacing this download.');
      throw error;
    });
    notify();
    return { id, kind, bytes: record.bytes, mimeType: record.mimeType, savedAt: record.savedAt };
  }
  async function queueAudioProgress(scope, id, position) {
    assertMediaKey(scope, 'audio', id);
    if (typeof position !== 'number' || !Number.isFinite(position) || position < 0 || position > 604800) {
      throw new Error('Invalid offline podcast position.');
    }
    let problem = '';
    await runScoped(scope, ['media', 'pending'], 'readwrite', tx => {
      const media = tx.objectStore('media'), pending = tx.objectStore('pending');
      const mediaRequest = media.get(key(scope, 'audio', id)), pendingRequest = pending.index('scope').getAll(scope);
      let item, changes, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (!item || !Number.isInteger(item.audio_revision) || item.audio_revision < 0) {
          problem = 'This download has no syncable podcast position. Download it again online.'; tx.abort(); return;
        }
        const revision = changes.reduce((latest, row) => row.kind === 'audio-progress' && row.id === id
          ? Math.max(latest, row.body.revision + 1) : latest, item.audio_revision);
        if (!Number.isInteger(revision) || revision >= 2147483647) {
          problem = 'Offline podcast revision is unavailable.'; tx.abort(); return;
        }
        const token = root.crypto.randomUUID();
        item.audio_position = position;
        media.put(item);
        pending.put({ key: key(scope, 'audio-progress', token), scope, kind: 'audio-progress', id, token,
          body: { position, revision } });
      }
      mediaRequest.onsuccess = () => { item = mediaRequest.result; finish(); };
      pendingRequest.onsuccess = () => { changes = pendingRequest.result; finish(); };
    }).catch(error => { if (problem) throw new Error(problem); throw error; });
    notify();
  }
  async function removeAudioAndChanges(scope, id) {
    assertMediaKey(scope, 'audio', id);
    await runScoped(scope, ['media', 'pending'], 'readwrite', tx => {
      tx.objectStore('media').delete(key(scope, 'audio', id));
      const request = tx.objectStore('pending').index('scope').openCursor(scope);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (cursor.value.kind === 'audio-progress' && cursor.value.id === id) cursor.delete();
        cursor.continue();
      };
    });
    notify();
  }
  async function listMedia(scope) {
    if (!validScope(scope)) throw new Error('Invalid offline account.');
    let accountLocked = false, records;
    await run(['media', 'meta'], 'readonly', tx => {
      const request = tx.objectStore('media').index('scope').getAll(scope);
      const activeRequest = tx.objectStore('meta').get('active');
      let activeScope, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (activeScope !== scope) { accountLocked = true; return; }
        records = request.result;
      }
      request.onsuccess = finish;
      activeRequest.onsuccess = () => { activeScope = activeRequest.result?.scope || null; finish(); };
    });
    if (accountLocked) throw new Error('Offline account is locked.');
    return records;
  }
  async function getMedia(scope, kind, id) {
    assertMediaKey(scope, kind, id);
    let accountLocked = false, record = null;
    await run(['media', 'meta'], 'readonly', tx => {
      const request = tx.objectStore('media').get(key(scope, kind, id));
      const activeRequest = tx.objectStore('meta').get('active');
      let activeScope, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (activeScope !== scope) { accountLocked = true; return; }
        record = request.result || null;
      }
      request.onsuccess = finish;
      activeRequest.onsuccess = () => { activeScope = activeRequest.result?.scope || null; finish(); };
    });
    if (accountLocked) throw new Error('Offline account is locked.');
    return record;
  }
  async function mediaUsage(scope) {
    const records = await listMedia(scope);
    return { items: records.length, bytes: records.reduce((sum, record) => sum + record.bytes, 0) };
  }
  async function mediaQuota(scope) {
    if (!validScope(scope)) throw new Error('Invalid offline account.');
    let accountLocked = false, record;
    await run(['meta'], 'readonly', tx => {
      const meta = tx.objectStore('meta');
      const activeRequest = meta.get('active'), quotaRequest = meta.get(quotaKey(scope));
      let activeScope, quota, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (activeScope !== scope) { accountLocked = true; return; }
        record = quota;
      }
      activeRequest.onsuccess = () => { activeScope = activeRequest.result?.scope || null; finish(); };
      quotaRequest.onsuccess = () => { quota = quotaRequest.result; finish(); };
    });
    if (accountLocked) throw new Error('Offline account is locked.');
    return { bytes: record?.bytes ?? DEFAULT_MEDIA_QUOTA, isDefault: !record };
  }
  async function setMediaQuota(scope, bytes) {
    if (!validScope(scope) || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_MEDIA_QUOTA) {
      throw new Error('Invalid offline media quota.');
    }
    let accountLocked = false;
    await run(['meta'], 'readwrite', tx => {
      const meta = tx.objectStore('meta'), request = meta.get('active');
      request.onsuccess = () => {
        if (request.result?.scope !== scope) { accountLocked = true; tx.abort(); return; }
        if (bytes === DEFAULT_MEDIA_QUOTA) meta.delete(quotaKey(scope));
        else meta.put({ key: quotaKey(scope), scope, bytes });
      };
    }).catch(error => {
      if (accountLocked) throw new Error('Offline account is locked.');
      throw error;
    });
    notify();
    return mediaQuota(scope);
  }
  async function removeMedia(scope, kind, id) {
    assertMediaKey(scope, kind, id);
    let accountLocked = false, missing = false, pendingConflict = false, bytes = 0;
    await run(['media', 'meta', 'pending'], 'readwrite', tx => {
      const meta = tx.objectStore('meta'), media = tx.objectStore('media');
      const activeRequest = meta.get('active'), mediaRequest = media.get(key(scope, kind, id));
      const pendingRequest = tx.objectStore('pending').index('scope').getAll(scope);
      let activeScope, record, changes, count = 0;
      function finish() {
        if (++count !== 3) return;
        if (activeScope !== scope) { accountLocked = true; tx.abort(); return; }
        if (kind === 'audio' && changes.some(change => change.kind === 'audio-progress' && change.id === id)) {
          pendingConflict = true; tx.abort(); return;
        }
        if (!record) { missing = true; return; }
        bytes = record.bytes;
        media.delete(key(scope, kind, id));
      }
      activeRequest.onsuccess = () => { activeScope = activeRequest.result?.scope || null; finish(); };
      mediaRequest.onsuccess = () => { record = mediaRequest.result; finish(); };
      pendingRequest.onsuccess = () => { changes = pendingRequest.result; finish(); };
    }).catch(error => {
      if (accountLocked) throw new Error('Offline account is locked.');
      if (pendingConflict) throw new Error('Sync podcast progress, or remove the download and its unsynced changes in the offline reader.');
      throw error;
    });
    if (missing) throw new Error('Offline media not found.');
    notify();
    return { removed: true, id, kind, bytes };
  }
  function onScopeChange(callback) {
    if (channel) channel.addEventListener('message', callback);
    else root.addEventListener('storage', event => { if (event.key === 'athena-reader-account-event') callback(); });
  }
  root.SNFXReaderOffline = {
    setActive, active, clearActiveUnless, save, saveBook, saveStory, saveEdition, list, update, addNote, mutateNote,
    addStoryNote, mutateStoryNote, markStoryRead, acknowledge, recordFailure, clear, remove, onScopeChange,
    saveMedia, getMedia, listMedia, mediaUsage, mediaQuota, setMediaQuota, removeMedia, queueAudioProgress, removeAudioAndChanges,
  };
  if (root.document) root.document.addEventListener('snfx-auth', event => {
    const scope = event.detail?.authenticated ? event.detail.accountScope : null;
    void clearActiveUnless(scope).catch(() => console.error('[Reader] Offline account lock failed.'));
  });
})(window);
