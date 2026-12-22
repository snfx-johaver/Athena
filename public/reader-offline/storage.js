(function (root) {
  'use strict';
  const DB = 'athena-reader-offline-v1';
  const DB_VERSION = 2;
  const DEFAULT_MEDIA_QUOTA = 512 * 1024 * 1024;
  const MAX_MEDIA_QUOTA = 2 * 1024 * 1024 * 1024;
  const MAX_MEDIA_ITEM = 256 * 1024 * 1024;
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
  const key = (scope, kind, id) => `${scope}:${kind}:${id}`;
  function assertKey(scope, kind, id) {
    if (!validScope(scope) || !['story', 'book'].includes(kind) || !validId(id)) throw new Error('Invalid offline account or item.');
  }
  function assertMediaKey(scope, kind, id) {
    if (!validScope(scope) || !MEDIA_KINDS.includes(kind) || !validId(id)) throw new Error('Invalid offline media account or item.');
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
    await run(['items', 'pending'], 'readwrite', tx => {
      const request = tx.objectStore('pending').index('scope').openCursor(scope);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          if (cursor.value.id === data.id && (cursor.value.kind === kind || kind === 'book' && cursor.value.kind === 'note')) {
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
  }
  async function list(scope, storeName = 'items') {
    if (!validScope(scope) || !['items', 'pending'].includes(storeName)) throw new Error('Invalid offline account.');
    return run([storeName], 'readonly', (tx, set) => {
      const request = tx.objectStore(storeName).index('scope').getAll(scope);
      request.onsuccess = () => set(request.result);
    });
  }
  async function update(scope, kind, id, changes) {
    assertKey(scope, kind, id);
    if (!changes || typeof changes !== 'object') throw new Error('Invalid offline change.');
    const itemKey = key(scope, kind, id);
    let missing = false;
    await run(['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const itemRequest = items.get(itemKey), pendingRequest = pending.get(itemKey);
      let item, previous, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (!item) { missing = true; return; }
        const data = item.data;
        if (kind === 'book') {
          if (!Number.isInteger(changes.chapter) || changes.chapter < 0 || changes.chapter >= data.chapters.length
              || typeof changes.progress !== 'number' || !Number.isFinite(changes.progress) || changes.progress < 0 || changes.progress > 1) {
            tx.abort(); return;
          }
          data.chapter = changes.chapter; data.progress = changes.progress;
        } else {
          if (typeof changes.saved !== 'boolean' || typeof changes.progress !== 'number'
              || !Number.isFinite(changes.progress) || changes.progress < 0 || changes.progress > 1) {
            tx.abort(); return;
          }
          data.is_saved = changes.saved; data.progress = changes.progress;
        }
        const revision = previous?.body.revision ?? data.revision;
        const body = kind === 'book' ? { chapter: data.chapter, progress: data.progress, revision }
          : { saved: data.is_saved, progress: data.progress, revision };
        items.put(item);
        pending.put({ key: itemKey, scope, kind, id, body, token: root.crypto.randomUUID() });
      }
      itemRequest.onsuccess = () => { item = itemRequest.result; finish(); };
      pendingRequest.onsuccess = () => { previous = pendingRequest.result; finish(); };
    });
    if (missing) throw new Error('Offline copy not found.');
  }
  async function acknowledge(scope, change, revision) {
    assertKey(scope, change.kind === 'note' ? 'book' : change.kind, change.id);
    if (change.kind !== 'note' && (!Number.isInteger(revision) || revision < 0)) throw new Error('Invalid sync receipt.');
    await run(['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const itemRequest = items.get(change.key), pendingRequest = pending.get(change.key);
      let item, current, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (!current || current.scope !== scope) return;
        if (change.kind !== 'note' && item) { item.data.revision = revision; items.put(item); }
        if (current.token === change.token) pending.delete(change.key);
        else if (change.kind !== 'note') { current.body.revision = revision; pending.put(current); }
      }
      itemRequest.onsuccess = () => { item = itemRequest.result; finish(); };
      pendingRequest.onsuccess = () => { current = pendingRequest.result; finish(); };
    });
  }
  async function addNote(scope, bookId, note) {
    assertKey(scope, 'book', bookId);
    if (!validId(note?.id) || !Number.isInteger(note.chapter) || note.chapter < 0
        || typeof note.progress !== 'number' || !Number.isFinite(note.progress) || note.progress < 0 || note.progress > 1
        || typeof note.quote !== 'string' || note.quote.length > 1000) throw new Error('Invalid offline note.');
    let missing = false, invalid = false;
    await run(['items', 'pending'], 'readwrite', tx => {
      const items = tx.objectStore('items'), pending = tx.objectStore('pending');
      const request = items.get(key(scope, 'book', bookId));
      request.onsuccess = () => {
        const item = request.result;
        if (!item) { missing = true; return; }
        const chapter = item.data.chapters[note.chapter];
        if (!chapter || note.quote && !chapter.text.includes(note.quote)) { invalid = true; return; }
        item.data.notes.push({ ...note, created_at: new Date().toISOString() });
        items.put(item);
        pending.put({ key: key(scope, 'note', note.id), scope, kind: 'note', id: bookId, body: note, token: root.crypto.randomUUID() });
      };
    });
    if (missing) throw new Error('Offline book not found.');
    if (invalid) throw new Error('The highlight is not in this chapter.');
  }
  async function clear(scope) {
    if (!validScope(scope)) throw new Error('Invalid offline account.');
    await run(['items', 'pending', 'media', 'meta'], 'readwrite', tx => {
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
    await run(['items', 'pending'], 'readwrite', tx => {
      tx.objectStore('items').delete(key(scope, kind, id));
      const store = tx.objectStore('pending'), request = store.index('scope').openCursor(scope);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (cursor.value.id === id && (cursor.value.kind === kind || kind === 'book' && cursor.value.kind === 'note')) cursor.delete();
        cursor.continue();
      };
    });
  }
  async function saveMedia(scope, kind, id, blob, details = {}) {
    assertMediaKey(scope, kind, id);
    if (!(root.Blob && blob instanceof root.Blob) || !Number.isSafeInteger(blob.size) || blob.size < 1
        || blob.size > MAX_MEDIA_ITEM || !/^(audio|video|image)\/[a-z0-9.+-]+$/i.test(blob.type)) {
      throw new Error('Offline media must be a supported, bounded media file.');
    }
    if (!details || typeof details !== 'object' || Array.isArray(details)
        || details.title !== undefined && (typeof details.title !== 'string' || details.title.length > 500)) {
      throw new Error('Invalid offline media details.');
    }
    const itemKey = key(scope, kind, id);
    const record = {
      key: itemKey, scope, kind, id, blob, bytes: blob.size,
      mimeType: blob.type.toLowerCase(), title: details.title || '',
      savedAt: new Date().toISOString(),
    };
    let quotaExceeded = false, accountLocked = false;
    await run(['media', 'meta'], 'readwrite', tx => {
      const media = tx.objectStore('media'), meta = tx.objectStore('meta');
      const allRequest = media.index('scope').getAll(scope);
      const activeRequest = meta.get('active'), quotaRequest = meta.get(quotaKey(scope));
      let all, activeScope, quota, count = 0;
      function finish() {
        if (++count !== 3) return;
        if (activeScope !== scope) { accountLocked = true; tx.abort(); return; }
        const used = all.reduce((sum, item) => sum + item.bytes, 0)
          - (all.find(item => item.key === itemKey)?.bytes || 0);
        const limit = quota?.bytes ?? DEFAULT_MEDIA_QUOTA;
        if (used + record.bytes > limit) { quotaExceeded = true; tx.abort(); return; }
        media.put(record);
      }
      allRequest.onsuccess = () => { all = allRequest.result; finish(); };
      activeRequest.onsuccess = () => { activeScope = activeRequest.result?.scope || null; finish(); };
      quotaRequest.onsuccess = () => { quota = quotaRequest.result; finish(); };
    }).catch(error => {
      if (accountLocked) throw new Error('Offline account is locked.');
      if (quotaExceeded) throw new Error('Offline media quota exceeded; remove downloads or increase the quota.');
      throw error;
    });
    notify();
    return { id, kind, bytes: record.bytes, mimeType: record.mimeType, savedAt: record.savedAt };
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
    let accountLocked = false, missing = false, bytes = 0;
    await run(['media', 'meta'], 'readwrite', tx => {
      const meta = tx.objectStore('meta'), media = tx.objectStore('media');
      const activeRequest = meta.get('active'), mediaRequest = media.get(key(scope, kind, id));
      let activeScope, record, count = 0;
      function finish() {
        if (++count !== 2) return;
        if (activeScope !== scope) { accountLocked = true; tx.abort(); return; }
        if (!record) { missing = true; return; }
        bytes = record.bytes;
        media.delete(key(scope, kind, id));
      }
      activeRequest.onsuccess = () => { activeScope = activeRequest.result?.scope || null; finish(); };
      mediaRequest.onsuccess = () => { record = mediaRequest.result; finish(); };
    }).catch(error => {
      if (accountLocked) throw new Error('Offline account is locked.');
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
    setActive, active, clearActiveUnless, save, list, update, addNote, acknowledge, clear, remove, onScopeChange,
    saveMedia, getMedia, listMedia, mediaUsage, mediaQuota, setMediaQuota, removeMedia,
  };
  if (root.document) root.document.addEventListener('snfx-auth', event => {
    const scope = event.detail?.authenticated ? event.detail.accountScope : null;
    void clearActiveUnless(scope).catch(() => console.error('[Reader] Offline account lock failed.'));
  });
})(window);
