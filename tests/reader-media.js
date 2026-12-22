'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const {
  createReaderMediaRouter, normalizeShowSettings, extractEpisodeMetadata, parseChapterIndex, parseTranscript, tubeQrReadiness,
} = require('../social/readerMedia');
assert.deepEqual(tubeQrReadiness(() => false, () => { throw new Error('disabled module initialized'); }),
  { available: false, reason: 'TinyTubeQR is disabled.' });
assert.deepEqual(tubeQrReadiness(() => true, () => ({ readiness: () => ({ status: 'degraded', missing: ['/private/path'] }) })),
  { available: false, reason: 'TinyTubeQR is not ready.' });
assert.deepEqual(tubeQrReadiness(() => true, () => ({ readiness: () => ({ status: 'ready' }) })), { available: true });

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const ALICE_FEED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ALICE_ENTRY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BOB_FEED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const BOB_ENTRY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SCOPE_ALICE = 'a'.repeat(64);
const SCOPE_BOB = 'b'.repeat(64);

function assertThrows(fn, message) {
  assert.throws(fn, error => {
    assert.match(error.message, message);
    return true;
  });
}

function createFakeIndexedDB() {
  const databases = new Map();
  class Transaction {
    constructor(db, names, mode) {
      this.db = db;
      this.names = names;
      this.mode = mode;
      this.pending = 0;
      this.aborted = false;
      this.finished = false;
    }
    objectStore(name) {
      if (!this.names.includes(name)) throw new Error('Store is outside this transaction.');
      return new Store(this, this.db.stores.get(name));
    }
    request(operation) {
      const request = {};
      this.pending++;
      queueMicrotask(() => {
        if (this.aborted) { this.pending--; return; }
        try {
          request.result = operation();
          request.onsuccess?.({ target: request });
        } catch (error) {
          this.error = error;
          this.abort();
        }
        this.pending--;
        this.completeIfIdle();
      });
      return request;
    }
    completeIfIdle() {
      if (this.pending || this.aborted || this.finished) return;
      this.finished = true;
      queueMicrotask(() => this.oncomplete?.());
    }
    abort() {
      if (this.aborted || this.finished) return;
      this.aborted = true;
      queueMicrotask(() => this.onabort?.());
    }
  }
  class Index {
    constructor(transaction, store, field) {
      this.transaction = transaction;
      this.store = store;
      this.field = field;
    }
    getAll(value) {
      return this.transaction.request(() => [...this.store.values()]
        .filter(record => record[this.field] === value));
    }
    openKeyCursor(value) {
      const request = {};
      const keys = [...this.store.values()].filter(record => record[this.field] === value)
        .map(record => record.key);
      let index = 0;
      const step = () => {
        const scheduled = this.transaction.request(() => {
          if (index >= keys.length) return null;
          const primaryKey = keys[index++];
          return {
            primaryKey,
            delete: () => this.transaction.request(() => this.store.delete(primaryKey)),
            continue: step,
          };
        });
        scheduled.onsuccess = event => {
          request.result = event.target.result;
          request.onsuccess?.({ target: request });
        };
        return scheduled;
      };
      step();
      return request;
    }
    openCursor(value) {
      const request = {};
      const keys = [...this.store.values()].filter(record => record[this.field] === value)
        .map(record => record.key);
      let index = 0;
      const step = () => {
        const scheduled = this.transaction.request(() => {
          if (index >= keys.length) return null;
          const primaryKey = keys[index++];
          return {
            primaryKey, value: this.store.get(primaryKey),
            delete: () => this.transaction.request(() => this.store.delete(primaryKey)),
            continue: step,
          };
        });
        scheduled.onsuccess = event => {
          request.result = event.target.result;
          request.onsuccess?.({ target: request });
        };
      };
      step();
      return request;
    }
  }
  class Store {
    constructor(transaction, store) {
      this.transaction = transaction;
      this.store = store;
    }
    createIndex() { return this; }
    index(name) {
      if (name !== 'scope') throw new Error('Unexpected index.');
      return new Index(this.transaction, this.store, 'scope');
    }
    get(key) { return this.transaction.request(() => this.store.get(key)); }
    getAll() { return this.transaction.request(() => [...this.store.values()]); }
    put(value) {
      return this.transaction.request(() => {
        this.store.set(value.key, value);
        return value.key;
      });
    }
    delete(key) { return this.transaction.request(() => this.store.delete(key)); }
  }
  class Database {
    constructor() {
      this.version = 0;
      this.stores = new Map();
      this.objectStoreNames = { contains: name => this.stores.has(name) };
    }
    createObjectStore(name) {
      const store = new Map();
      this.stores.set(name, store);
      return new Store(new Transaction(this, [name], 'versionchange'), store);
    }
    transaction(names, mode) { return new Transaction(this, names, mode); }
    close() {}
  }
  return {
    open(name, version) {
      const request = {};
      queueMicrotask(() => {
        let db = databases.get(name);
        const oldVersion = db?.version || 0;
        if (!db) { db = new Database(); databases.set(name, db); }
        request.result = db;
        if (version > oldVersion) {
          db.version = version;
          request.onupgradeneeded?.({ oldVersion, newVersion: version, target: request });
        }
        queueMicrotask(() => request.onsuccess?.({ target: request }));
      });
      return request;
    },
  };
}

async function browserCases() {
  const audioId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const networkUnknown = { online: true, wifi: false, metered: false };
  assert.equal(normalizeShowSettings({}).arrival, 'new');
  assert.equal(normalizeShowSettings({ speed: 1.5 }, { partial: true }).speed, 1.5);
  assertThrows(() => normalizeShowSettings({ speed: 4 }, { partial: true }), /Invalid show setting/);
  assertThrows(() => parseChapterIndex('{"chapters":[{"startTime":0,"title":"Intro"},{"startTime":0,"title":"Duplicate"}]}'), /invalid chapter/);
  assert.deepEqual(parseChapterIndex('{"chapters":[{"startTime":0,"title":"<b>Intro</b>"},{"startTime":2,"title":"Second"}]}'),
    [{ startTime: 0, title: 'Intro' }, { startTime: 2, title: 'Second' }]);
  assert.deepEqual(parseTranscript('WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello <b>there</b>\n'),
    [{ t: 0, end: 1.5, text: 'Hello there' }]);
  assert.deepEqual(parseTranscript('{"segments":[{"t":1,"end":2,"text":"Hello"}]}'),
    [{ t: 1, end: 2, text: 'Hello' }]);
  assertThrows(() => parseTranscript('WEBVTT\n\nbroken cue\n'), /no readable timed segments/);
  const parsed = extractEpisodeMetadata(
    '<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><item><guid>ep-key</guid><enclosure url="https://media.example/episode.mp3" type="audio/mpeg"/><podcast:chapters url="https://media.example/chapters.json" type="application/json+chapters"/><podcast:transcript url="https://media.example/transcript.vtt" type="text/vtt"/></item></channel></rss>',
    'https://podcast.example/feed.xml',
    { entry_key: 'ep-key', audio_url: 'https://media.example/episode.mp3' });
  assert.deepEqual(parsed, {
    chaptersUrl: 'https://media.example/chapters.json',
    transcriptUrl: 'https://media.example/transcript.vtt',
  });
  assert.deepEqual(extractEpisodeMetadata(
    '<rss><channel><item><guid>ep-key</guid><enclosure url="https://media.example/episode.mp3"/></item></channel></rss>',
    'https://podcast.example/feed.xml',
    { entry_key: 'ep-key', audio_url: 'https://media.example/episode.mp3' }),
  { chaptersUrl: '', transcriptUrl: '' });

  const database = createFakeIndexedDB();
  const window = {
    indexedDB: database,
    Blob,
    crypto: webcrypto,
    localStorage: { setItem() {} },
    document: { addEventListener() {} },
    addEventListener() {},
    location: { origin: 'https://athena.example', href: 'https://athena.example/social/reader' },
    navigator: { onLine: true },
    URL,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/reader-offline/storage.js'), 'utf8'), { window, Blob });
  const store = window.SNFXReaderOffline;
  await store.setActive(SCOPE_ALICE);
  assert.equal((await store.mediaQuota(SCOPE_ALICE)).isDefault, true);
  await store.setMediaQuota(SCOPE_ALICE, 5);
  const first = await store.saveMedia(SCOPE_ALICE, 'audio', audioId, new Blob(['1234'], { type: 'audio/mpeg' }), { title: 'Episode' });
  assert.equal(first.bytes, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(await store.mediaUsage(SCOPE_ALICE))), { items: 1, bytes: 4 });
  assert.equal(await (await store.getMedia(SCOPE_ALICE, 'audio', audioId)).blob.text(), '1234');
  assert.equal((await store.removeMedia(SCOPE_ALICE, 'audio', 'ffffffff-ffff-4fff-8fff-ffffffffffff').catch(error => error.message)),
    'Offline media not found.');
  await assert.rejects(store.saveMedia(SCOPE_ALICE, 'video', 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    new Blob(['123'], { type: 'video/mp4' })), /quota exceeded/);
  assert.deepEqual(JSON.parse(JSON.stringify(await store.mediaUsage(SCOPE_ALICE))), { items: 1, bytes: 4 }, 'quota failures preserve existing media');
  await assert.rejects(store.getMedia(SCOPE_BOB, 'audio', audioId), /account is locked/);
  await assert.rejects(store.listMedia(SCOPE_BOB), /account is locked/);
  await store.clearActiveUnless(null);
  assert.equal(await store.active(), null);
  await assert.rejects(store.getMedia(SCOPE_ALICE, 'audio', audioId), /account is locked/);
  await store.setActive(SCOPE_ALICE);
  assert.equal(await (await store.getMedia(SCOPE_ALICE, 'audio', audioId)).blob.text(), '1234',
    'auth lock retains scoped cache data');
  assert.deepEqual(JSON.parse(JSON.stringify(await store.removeMedia(SCOPE_ALICE, 'audio', audioId))), {
    removed: true, id: audioId, kind: 'audio', bytes: 4,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await store.mediaUsage(SCOPE_ALICE))), { items: 0, bytes: 0 });

  await store.setMediaQuota(SCOPE_ALICE, 100);
  const assetBookId = '66666666-6666-4666-8666-666666666666';
  const assetId = 'a'.repeat(64), assetPath = `/social/api/reader/books/${assetBookId}/assets/${assetId}`;
  const assetBook = { id: assetBookId, title: 'Illustrated', chapters: [], notes: [],
    assets: [{ id: assetId, type: 'image/png', url: assetPath }] };
  const imageFetch = async url => {
    assert.equal(url, assetPath);
    return new Response('png bytes', { headers: { 'content-type': 'image/png' } });
  };
  assert.equal((await store.saveBook(SCOPE_ALICE, assetBook, imageFetch)).assets, 1);
  assert.equal(await (await store.getMedia(SCOPE_ALICE, 'book-asset', `${assetBookId}:${assetId}`)).blob.text(), 'png bytes');
  await assert.rejects(store.saveBook(SCOPE_ALICE, { ...assetBook,
    assets: [{ ...assetBook.assets[0], url: 'https://publisher.example/image.png' }] }, imageFetch), /Invalid offline book asset/);
  await store.setMediaQuota(SCOPE_ALICE, 1);
  await assert.rejects(store.saveBook(SCOPE_ALICE, assetBook, imageFetch), /quota exceeded/);
  assert.equal(await (await store.getMedia(SCOPE_ALICE, 'book-asset', `${assetBookId}:${assetId}`)).blob.text(), 'png bytes',
    'a failed replacement retains the previous image');
  await store.remove(SCOPE_ALICE, 'book', assetBookId);
  assert.equal(await store.getMedia(SCOPE_ALICE, 'book-asset', `${assetBookId}:${assetId}`), null);

  const storyId = '55555555-5555-4555-8555-555555555555';
  const storyAssetPath = `/social/api/reader/entries/${storyId}/assets/${assetId}`;
  const storyReading = { revision: 'story-content', paragraphs: [{ id: 'rich:0', text: 'Hello 😀' }],
    html: '<p>Hello 😀</p>' };
  window.document.createElement = () => ({ content: { querySelectorAll: () =>
    [{ getAttribute: name => name === 'src' ? storyAssetPath : assetId }] } });
  const story = { id: storyId, title: 'Story', revision: 3, is_saved: false, progress: 0,
    reading_content: storyReading, annotations: [] };
  await store.setMediaQuota(SCOPE_ALICE, 100);
  await store.saveStory(SCOPE_ALICE, story, async url => {
    assert.equal(url, storyAssetPath);
    return new Response('story image', { headers: { 'content-type': 'image/png' } });
  });
  assert.equal(await (await store.getMedia(SCOPE_ALICE, 'story-asset', `${storyId}:${assetId}`)).blob.text(), 'story image');
  const issueId = '22222222-2222-4222-8222-222222222222';
  const cardPath = `/social/api/reader/entries/${storyId}/image?edition=${issueId}`;
  const editionSnapshot = { edition: { id: issueId, date: '2026-01-01', revision: 1,
    sections: [{ id: 'top', title: 'Top stories', entry_ids: [storyId] }] },
  entries: [{ id: storyId, title: 'Frozen title', feed_title: 'Feed', has_image: true,
    card: { excerpt: 'Frozen excerpt', image_url: cardPath } }] };
  await store.saveEdition(SCOPE_ALICE, editionSnapshot, async url => {
    assert.equal(url, cardPath);
    return new Response('card image', { headers: { 'content-type': 'image/png' } });
  });
  assert.equal(await (await store.getMedia(SCOPE_ALICE, 'edition-asset', `${issueId}:${storyId}`)).blob.text(), 'card image');
  await assert.rejects(store.saveEdition(SCOPE_ALICE, { ...editionSnapshot, entries: [{ ...editionSnapshot.entries[0],
    card: { image_url: 'https://publisher.example/card.png' } }] }, async () => { throw new Error('Unexpected request'); }),
  /Invalid offline edition artwork/);
  await store.remove(SCOPE_ALICE, 'edition', issueId);
  assert.equal(await store.getMedia(SCOPE_ALICE, 'edition-asset', `${issueId}:${storyId}`), null);
  const storyPosition = { paragraph_id: 'rich:0', offset: 6, content_revision: storyReading.revision };
  await store.update(SCOPE_ALICE, 'story', storyId, { saved: true, progress: 0.3, position: storyPosition });
  await assert.rejects(store.update(SCOPE_ALICE, 'story', storyId,
    { saved: true, progress: 0.4, position: { ...storyPosition, offset: 7 } }), /position does not match/);
  const storyChange = (await store.list(SCOPE_ALICE, 'pending')).find(row => row.kind === 'story');
  assert.deepEqual(JSON.parse(JSON.stringify(storyChange.body.position)), storyPosition);
  const storyNoteId = '44444444-4444-4444-8444-444444444444';
  const storyAnchor = { paragraph_id: 'rich:0', start: 0, end: 5, content_revision: storyReading.revision };
  await store.addStoryNote(SCOPE_ALICE, storyId, { id: storyNoteId, kind: 'highlight',
    body: '', color: 'yellow', quote: 'Hello', anchor: storyAnchor });
  await assert.rejects(store.addStoryNote(SCOPE_ALICE, storyId, { id: '33333333-3333-4333-8333-333333333333',
    kind: 'highlight', body: '', color: 'yellow', quote: 'Wrong', anchor: storyAnchor }), /saved text/);
  await store.mutateStoryNote(SCOPE_ALICE, storyId, storyNoteId, 'edit', 'A note');
  await store.mutateStoryNote(SCOPE_ALICE, storyId, storyNoteId, 'delete');
  assert.deepEqual(Array.from((await store.list(SCOPE_ALICE, 'pending')).filter(row => row.kind.startsWith('story-note')),
    row => row.kind).sort(), ['story-note', 'story-note-delete', 'story-note-edit']);
  await store.markStoryRead(SCOPE_ALICE, storyId, true);
  await store.update(SCOPE_ALICE, 'story', storyId, { saved: true, progress: 0.8, position: storyPosition });
  const beforeAck = await store.list(SCOPE_ALICE, 'pending');
  assert.equal(beforeAck.find(row => row.kind === 'story-read').body.revision, 4);
  assert.equal(beforeAck.find(row => row.kind === 'story' && row.token !== storyChange.token).body.revision, 5);
  assert.deepEqual(JSON.parse(JSON.stringify(beforeAck.find(row => row.token === storyChange.token).body)),
    JSON.parse(JSON.stringify(storyChange.body)), 'an in-flight request remains immutable');
  await store.acknowledge(SCOPE_ALICE, storyChange, 4);
  const newerStory = (await store.list(SCOPE_ALICE, 'pending')).find(row => row.kind === 'story');
  assert.equal(newerStory.body.progress, 0.8);
  assert.equal(newerStory.body.revision, 5);
  await assert.rejects(store.saveStory(SCOPE_ALICE, story, async () =>
    new Response('image', { headers: { 'content-type': 'image/png' } })), /Sync or resolve/);
  await store.remove(SCOPE_ALICE, 'story', storyId);
  assert.equal(await store.getMedia(SCOPE_ALICE, 'story-asset', `${storyId}:${assetId}`), null);

  const bookId = '77777777-7777-4777-8777-777777777777';
  const noteId = '88888888-8888-4888-8888-888888888888';
  const reading = { revision: 'content-revision', paragraphs: [{ id: 'epub:0', text: 'redblue 😀' }] };
  await store.save(SCOPE_ALICE, 'book', {
    id: bookId, title: 'Rich book', revision: 3, chapter: 0, progress: 0,
    chapters: [{ text: 'red\nblue 😀', reading_content: reading }], notes: [],
  });
  const position = { paragraph_id: 'epub:0', offset: 8, content_revision: reading.revision };
  await store.update(SCOPE_ALICE, 'book', bookId, { chapter: 0, progress: 0.5, position });
  await assert.rejects(store.update(SCOPE_ALICE, 'book', bookId,
    { chapter: 0, progress: 0.7, position: { ...position, offset: 9 } }), /position does not match/);
  const original = (await store.list(SCOPE_ALICE, 'pending'))[0];
  assert.deepEqual(JSON.parse(JSON.stringify(original.body.position)), position);
  const anchor = { paragraph_id: 'epub:0', start: 0, end: 7, content_revision: reading.revision };
  await store.addNote(SCOPE_ALICE, bookId, { id: noteId, kind: 'highlight', chapter: 0, progress: 0.5,
    quote: 'redblue', anchor });
  await assert.rejects(store.addNote(SCOPE_ALICE, bookId, { id: '99999999-9999-4999-8999-999999999999',
    chapter: 0, progress: 0.5, quote: '', anchor: { ...anchor, start: 9, end: 9 } }), /highlight/);
  await assert.rejects(store.addNote(SCOPE_ALICE, bookId, { id: '99999999-9999-4999-8999-999999999999',
    chapter: 0, progress: 0.5, quote: 'redblue', anchor: { ...anchor, content_revision: 'stale' } }), /highlight/);
  await store.update(SCOPE_ALICE, 'book', bookId, { chapter: 0, progress: 0.8, position });
  const beforeBookAck = (await store.list(SCOPE_ALICE, 'pending')).filter(row => row.kind === 'book');
  assert.equal(beforeBookAck.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(beforeBookAck.find(row => row.token === original.token).body)),
    JSON.parse(JSON.stringify(original.body)), 'a newer book change must not mutate an unacknowledged request');
  await store.acknowledge(SCOPE_ALICE, original, 4);
  const retained = (await store.list(SCOPE_ALICE, 'pending')).find(row => row.kind === 'book');
  assert.equal(retained.body.progress, 0.8, 'an acknowledgement must not erase a newer edit');
  assert.equal(retained.body.revision, 4, 'the newer edit must use the acknowledged base revision');
  await store.setActive(SCOPE_BOB);
  await assert.rejects(store.list(SCOPE_ALICE), /account is locked/);
  await assert.rejects(store.update(SCOPE_ALICE, 'book', bookId, { chapter: 0, progress: 0.2 }), /account is locked/);
  await assert.rejects(store.acknowledge(SCOPE_ALICE, retained, 5), /account is locked/);
  await store.setActive(SCOPE_ALICE);
  assert.equal((await store.list(SCOPE_ALICE, 'pending')).find(row => row.kind === 'book').body.progress, 0.8);
  await store.saveMedia(SCOPE_ALICE, 'audio', audioId, new Blob(['audio'], { type: 'audio/mpeg' }),
    { title: 'Episode', audio_position: 2, audio_revision: 3 });
  await store.queueAudioProgress(SCOPE_ALICE, audioId, 4);
  const firstAudio = (await store.list(SCOPE_ALICE, 'pending')).find(row => row.kind === 'audio-progress');
  await store.queueAudioProgress(SCOPE_ALICE, audioId, 6);
  const audioChanges = (await store.list(SCOPE_ALICE, 'pending')).filter(row => row.kind === 'audio-progress');
  assert.equal(audioChanges.length, 2);
  assert.equal(audioChanges.find(row => row.token !== firstAudio.token).body.revision, 4);
  await assert.rejects(store.removeMedia(SCOPE_ALICE, 'audio', audioId), /unsynced changes/);
  await assert.rejects(store.saveMedia(SCOPE_ALICE, 'audio', audioId, new Blob(['audio'], { type: 'audio/mpeg' }),
    { audio_position: 0, audio_revision: 3 }), /Sync or resolve/);
  await store.acknowledge(SCOPE_ALICE, firstAudio, 4);
  assert.equal((await store.getMedia(SCOPE_ALICE, 'audio', audioId)).audio_position, 6);
  await store.removeAudioAndChanges(SCOPE_ALICE, audioId);
  assert.equal((await store.list(SCOPE_ALICE, 'pending')).some(row => row.kind === 'audio-progress'), false);

  let saved = null, fetchCount = 0;
  window.SNFXReaderOffline = {
    saveMedia: async (...args) => { saved = args; return { bytes: args[3].size }; },
    getMedia: async () => ({ blob: new Blob(['offline'], { type: 'audio/mpeg' }), bytes: 7 }),
  };
  const audioContexts = [];
  window.AudioContext = class {
    constructor() {
      this.state = 'suspended';
      this.destination = {};
      this.gain = { value: 1 };
      this.analyser = { fftSize: 8, connect() {}, getFloatTimeDomainData(values) { values.fill(0); } };
      this.sourceCount = 0;
      this.resumeCount = 0;
      audioContexts.push(this);
    }
    createMediaElementSource() { this.sourceCount++; return { connect() {} }; }
    createGain() { return { gain: this.gain, connect() {} }; }
    createAnalyser() { return this.analyser; }
    async resume() { this.resumeCount++; this.state = 'running'; }
  };
  const frameQueue = [];
  window.requestAnimationFrame = callback => { frameQueue.push(callback); return frameQueue.length; };
  window.cancelAnimationFrame = () => {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/reader-media.js'), 'utf8'),
    { window, Blob, URL, DOMException });
  const readerMedia = window.SNFXReaderMedia;
  assert.equal(readerMedia.capabilities({ onLine: true }).wifi, false);
  assert.equal(readerMedia.shouldAutoDownload({ enabled: true, network: networkUnknown }), false);
  assert.equal(readerMedia.shouldAutoDownload({ enabled: true, network: { online: true, wifi: true, metered: false } }), true);
  assert.equal(readerMedia.shouldAutoDownload({ enabled: true, keepDownloads: 'none',
    network: { online: true, wifi: true, metered: false } }), false);
  assert.equal(readerMedia.shouldAutoDownload({ enabled: false, network: { online: true, wifi: true } }), false);
  const now = Date.now();
  assert.equal(readerMedia.newEpisodes([
    { id: 'one', created_at: new Date(now - 2 * 86400000).toISOString(), is_played: true, media_state: 'new' },
    { id: 'old', created_at: new Date(now - 15 * 86400000).toISOString(), media_state: 'new' },
    { id: 'played', created_at: new Date(now).toISOString(), media_state: 'played' },
  ], now).length, 1);
  assert.equal(readerMedia.newEpisodes([{ id: 'one', created_at: new Date(now).toISOString(), is_played: true }], now)[0].isPlayed, true);
  const progress = [];
  const download = await readerMedia.downloadEpisode({
    scope: SCOPE_ALICE, episodeId: audioId, url: `/social/api/reader/entries/${audioId}/audio`,
    fetchImpl: async (url, options) => {
      fetchCount++;
      assert.equal(url, `https://athena.example/social/api/reader/entries/${audioId}/audio`);
      assert.equal(options.credentials, 'same-origin');
      return new Response(new Blob(['audio'], { type: 'audio/mpeg' }), {
        status: 200, headers: { 'content-type': 'audio/mpeg', 'content-length': '5' },
      });
    },
    onProgress: item => progress.push(item),
  });
  assert.equal(download.bytes, 5);
  assert.equal(saved[1], 'audio');
  assert.equal(progress.at(-1).bytes, 5);
  await assert.rejects(readerMedia.downloadEpisode({
    scope: SCOPE_ALICE, episodeId: audioId, url: 'https://media.example/episode.mp3',
    fetchImpl: async () => { fetchCount++; return new Response('audio'); },
  }), /account-scoped Reader route/);
  await assert.rejects(readerMedia.downloadEpisode({
    scope: SCOPE_ALICE, episodeId: audioId, url: `/social/api/reader/entries/${audioId}/audio`, automatic: true,
    settings: { auto_downloads_enabled: true, keep_downloads: 'queue' },
    network: { online: true, wifi: true, metered: false },
    fetchImpl: async () => { fetchCount++; return new Response('audio'); },
  }), /unavailable without an opted-in Wi-Fi/);
  await assert.rejects(readerMedia.downloadEpisode({
    scope: SCOPE_ALICE, episodeId: audioId, url: `/social/api/reader/entries/${audioId}/audio`,
    fetchImpl: async () => { fetchCount++; return new Response(new Blob(['audio']), { status: 409 }); },
  }), /HTTP 409/);
  await assert.rejects(readerMedia.downloadEpisode({
    scope: SCOPE_ALICE, episodeId: audioId, url: `/social/api/reader/entries/${audioId}/audio`, maxBytes: 2,
    fetchImpl: async () => { fetchCount++; return new Response(new Blob(['audio']), { status: 200, headers: { 'content-type': 'audio/mpeg' } }); },
  }), /selected size limit/);
  const abortController = new AbortController();
  const cancelled = readerMedia.downloadEpisode({
    scope: SCOPE_ALICE, episodeId: audioId, url: `/social/api/reader/entries/${audioId}/audio`,
    signal: abortController.signal,
    fetchImpl: async (_url, options) => {
      fetchCount++;
      return new Response(new ReadableStream({
        start(controller) {
          options.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
        },
      }), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    },
  });
  abortController.abort();
  await assert.rejects(cancelled, error => error.name === 'AbortError');
  assert.equal(fetchCount, 4, 'unsafe and disallowed automatic requests never reach the network');
  window.navigator.connection = { type: 'wifi', effectiveType: '4g', saveData: false };
  const previousSaved = saved;
  await assert.rejects(readerMedia.downloadEpisode({
    scope: SCOPE_ALICE, episodeId: audioId, url: `/social/api/reader/entries/${audioId}/audio`, automatic: true,
    settings: { auto_downloads_enabled: true, keep_downloads: 'latest2' },
    fetchImpl: async () => new Response(new Blob(['audio'], { type: 'audio/mpeg' }), {
      status: 200, headers: { 'content-type': 'audio/mpeg' },
    }),
    onProgress: () => { window.navigator.connection.type = 'unknown'; },
  }), /stopped because Wi-Fi/);
  assert.equal(saved, previousSaved, 'a lost Wi-Fi capability prevents saving the automatic download');
  const artwork = await readerMedia.downloadArtwork({
    scope: SCOPE_ALICE, entryId: audioId, url: `/social/api/reader/entries/${audioId}/image`,
    fetchImpl: async (url, options) => {
      fetchCount++;
      assert.equal(url, `https://athena.example/social/api/reader/entries/${audioId}/image`);
      assert.equal(options.credentials, 'same-origin');
      return new Response(new Blob(['image-bytes'], { type: 'image/png' }), {
        status: 200, headers: { 'content-type': 'image/png' },
      });
    },
  });
  assert.equal(artwork.bytes, 11);
  assert.equal(saved[1], 'image');
  assert.equal(saved[2], audioId);
  await assert.rejects(readerMedia.downloadArtwork({
    scope: SCOPE_ALICE, entryId: audioId, url: 'https://images.example/image.png',
    fetchImpl: async () => { fetchCount++; return new Response('image'); },
  }), /account-scoped Reader route/);
  await assert.rejects(readerMedia.downloadArtwork({
    scope: SCOPE_ALICE, entryId: audioId, url: `/social/api/reader/entries/${audioId}/image`,
    fetchImpl: async () => {
      fetchCount++;
      return new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } });
    },
  }), /supported file/);
  await assert.rejects(readerMedia.downloadArtwork({
    scope: SCOPE_ALICE, entryId: audioId, url: `/social/api/reader/entries/${audioId}/image`,
    fetchImpl: async () => {
      fetchCount++;
      return new Response(new Uint8Array(2 * 1024 * 1024 + 1), {
        status: 200, headers: { 'content-type': 'image/png' },
      });
    },
  }), /selected size limit/);
  const offline = await readerMedia.offlineUrl(SCOPE_ALICE, 'audio', audioId);
  assert.equal(offline.record.bytes, 7);
  offline.release();
  assert.deepEqual(JSON.parse(JSON.stringify(await readerMedia.storageEstimate())), {
    available: false, reason: 'Browser storage estimates are unavailable.',
  });
  assert.equal(readerMedia.setMediaSession({ title: 'Unsupported' }).available, false);
  const mediaHandlers = new Map();
  window.MediaMetadata = class { constructor(data) { Object.assign(this, data); } };
  window.navigator.mediaSession = {
    metadata: null,
    setActionHandler(action, handler) {
      if (action === 'seekto') throw new Error('Unsupported action');
      mediaHandlers.set(action, handler);
    },
  };
  const firstSession = readerMedia.setMediaSession({
    title: 'First episode', handlers: { play() {}, nexttrack() {}, seekto() {} },
  });
  assert.equal(firstSession.available, true);
  assert.deepEqual(Array.from(firstSession.unsupportedActions), ['seekto']);
  assert.equal(typeof mediaHandlers.get('nexttrack'), 'function');
  const secondSession = readerMedia.setMediaSession({ title: 'Second episode', handlers: { play() {} } });
  assert.equal(mediaHandlers.get('nexttrack'), null, 'a new Reader claim removes omitted old actions');
  assert.equal(firstSession.clear(), false, 'a stale Reader handle cannot clear a newer Reader claim');
  assert.equal(window.navigator.mediaSession.metadata.title, 'Second episode');
  const spotifyMetadata = new window.MediaMetadata({ title: 'Spotify' });
  const spotifyPlay = () => {};
  window.navigator.mediaSession.metadata = spotifyMetadata;
  window.navigator.mediaSession.setActionHandler('play', spotifyPlay);
  assert.equal(secondSession.clear(), false, 'Reader teardown must not clear a subsequently claimed player');
  assert.equal(window.navigator.mediaSession.metadata, spotifyMetadata);
  assert.equal(mediaHandlers.get('play'), spotifyPlay);
  const finalSession = readerMedia.setMediaSession({ title: 'Third episode', handlers: { pause() {} } });
  assert.equal(mediaHandlers.get('play'), null, 'a new explicit Reader claim clears old player action slots');
  assert.equal(readerMedia.clearMediaSession(finalSession), true);
  assert.equal(window.navigator.mediaSession.metadata, null);
  assert.equal(mediaHandlers.get('pause'), null);
  assert.equal(finalSession.clear(), false, 'cleanup is idempotent');
  assert.equal(readerMedia.clearMediaSession(), false, 'cleanup without an ownership handle is inert');
  let audioPaused = false;
  const cancelTimer = readerMedia.createSleepTimer({ pause() { audioPaused = true; } }, 1);
  cancelTimer();
  let chapterHandler;
  const timerAudio = {
    currentTime: 10, pause() { audioPaused = true; },
    addEventListener(_name, handler) { chapterHandler = handler; },
    removeEventListener() {},
  };
  const episodeTimer = readerMedia.createSleepTimer(timerAudio, 'episode');
  let advanced = 0, removed = 0;
  async function onEpisodeEnded(timer) {
    const stopAfterEpisode = timer.consumeEpisodeEnd();
    await Promise.resolve();
    removed++;
    if (!stopAfterEpisode) advanced++;
  }
  await onEpisodeEnded(episodeTimer);
  assert.equal(audioPaused, true);
  assert.equal(removed, 1, 'sleep timer preserves normal finished-episode queue removal');
  assert.equal(advanced, 0, 'episode sleep timer gates the separate asynchronous auto-advance');
  await onEpisodeEnded(episodeTimer);
  assert.equal(advanced, 1, 'the episode gate is consumed only once');
  const cancelledEpisodeTimer = readerMedia.createSleepTimer(timerAudio, 'episode');
  cancelledEpisodeTimer();
  assert.equal(cancelledEpisodeTimer.consumeEpisodeEnd(), false, 'cancelling restores auto-advance');
  audioPaused = false;
  readerMedia.createSleepTimer(timerAudio, { mode: 'chapter', nextChapterTime: 20 });
  timerAudio.currentTime = 20;
  chapterHandler();
  assert.equal(audioPaused, true);
  audioPaused = false;
  const listeners = new Map();
  const audioElement = {
    currentTime: 0, duration: 100, readyState: 1,
    addEventListener(name, handler) { listeners.set(name, handler); },
    removeEventListener(name) { listeners.delete(name); },
  };
  const configured = await readerMedia.configureAudio(audioElement, {
    playbackRate: 1.5, skipIntroSeconds: 5, skipOutroSeconds: 10, volumeBoost: 2,
  });
  assert.equal(audioElement.currentTime, 5);
  audioElement.currentTime = 95;
  listeners.get('timeupdate')();
  assert.equal(audioElement.currentTime, 100);
  assert.equal(configured.setPlaybackRate(2), undefined);
  assert.equal(configured.setVolumeBoost(3), undefined);
  const graphContext = audioContexts[0];
  assert.equal(graphContext.gain.value, 3);
  configured.destroy();
  assert.equal(graphContext.gain.value, 1, 'destroy removes the previous boost');
  assert.equal(listeners.size, 0);
  graphContext.state = 'suspended';
  const disabled = await readerMedia.configureAudio(audioElement, { volumeBoost: 1, silenceSkip: false });
  assert.equal(graphContext.gain.value, 1);
  assert.equal(graphContext.resumeCount, 2, 'the existing graph resumes even when effects are disabled');
  const reenabled = await readerMedia.configureAudio(audioElement, { volumeBoost: 2 });
  assert.equal(graphContext.gain.value, 2);
  assert.equal(graphContext.sourceCount, 1, 'the media element source is never created twice');
  disabled.destroy();
  assert.equal(graphContext.gain.value, 2, 'a stale destroy must not change the new configuration');
  assertThrows(() => disabled.setVolumeBoost(4), /no longer active/);
  const disabledAgain = await readerMedia.configureAudio(audioElement, { volumeBoost: 1 });
  assert.equal(graphContext.gain.value, 1, 'reconfiguring directly also disables the previous boost');
  reenabled.destroy();
  assert.equal(graphContext.gain.value, 1);
  disabledAgain.destroy();
  graphContext.state = 'suspended';
  let releaseResume;
  graphContext.resume = () => new Promise(resolve => { releaseResume = resolve; });
  const pendingConfiguration = readerMedia.configureAudio(audioElement, { volumeBoost: 4 });
  graphContext.state = 'running';
  const newerConfiguration = await readerMedia.configureAudio(audioElement, { volumeBoost: 2 });
  releaseResume();
  await assert.rejects(pendingConfiguration, /configuration was superseded/);
  assert.equal(graphContext.gain.value, 2, 'a superseded pending resume cannot reset newer effects');
  newerConfiguration.destroy();
  const silenceAudio = {
    currentTime: 1, duration: 100, readyState: 1, paused: false, seeking: false, ended: false,
    addEventListener() {}, removeEventListener() {},
  };
  await readerMedia.configureAudio(silenceAudio, { silenceSkip: true, silenceDurationMs: 500, skipSeconds: 2 });
  frameQueue.shift()(0);
  frameQueue.shift()(600);
  assert.equal(silenceAudio.currentTime, 3, 'silence skipping seeks only after the measured quiet interval');
  assert.equal(audioPaused, false);
}

async function routerCases() {
  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);
    ${socialSchemaSection('READER')}`);
  await db.query('INSERT INTO social_users (id, session_username) VALUES ($1, $2), ($3, $4)', [ALICE, 'alice', BOB, 'bob']);
  await db.query(`INSERT INTO reader_feeds (id, user_id, url, title) VALUES
    ($1, $2, 'https://podcast.example/feed.xml', 'Alice show'), ($3, $4, 'https://podcast.example/bob.xml', 'Bob show')`,
  [ALICE_FEED, ALICE, BOB_FEED, BOB]);
  await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title, audio_url, media_kind) VALUES
    ($1, $2, 'ep-key', 'Episode', 'https://media.example/episode.mp3', 'audio'),
    ($3, $4, 'bob-key', 'Bob episode', 'https://media.example/bob.mp3', 'audio')`,
  [ALICE_ENTRY, ALICE_FEED, BOB_ENTRY, BOB_FEED]);
  const pool = {
    query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }),
  };
  const feed = '<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><item><guid>ep-key</guid><enclosure url="https://media.example/episode.mp3" type="audio/mpeg"/><podcast:chapters url="https://cdn.example/chapters.json" type="application/json+chapters"/><podcast:transcript url="https://cdn.example/transcript.vtt" type="text/vtt"/></item></channel></rss>';
  const requests = [];
  let readiness = { available: false, reason: 'TinyTubeQR is disabled.' };
  const resourceOpener = async (url, options) => {
    requests.push({ url, options });
    if (options.signal?.aborted) throw Object.assign(new Error('Feed request was cancelled.'), { status: 499 });
    if (url === 'https://podcast.example/feed.xml') return {
      response: new Response(feed, { headers: { 'content-type': 'application/rss+xml' } }),
      close: async () => {},
    };
    if (url === 'https://cdn.example/chapters.json') return {
      response: new Response('{"chapters":[{"startTime":0,"title":"Intro"},{"startTime":14.5,"title":"Main"}]}',
        { headers: { 'content-type': 'application/json' } }),
      close: async () => {},
    };
    if (url === 'https://cdn.example/transcript.vtt') return {
      response: new Response(`WEBVTT

00:00:00.000 --> 00:00:01.500
Hello there
`,
        { headers: { 'content-type': 'text/vtt' } }),
      close: async () => {},
    };
    if (url === 'https://private.example/chapters.json') {
      throw Object.assign(new Error('Feed addresses must be public.'), { status: 400 });
    }
    throw new Error(`Unexpected public resource: ${url}`);
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { username: 'alice' }; next(); });
  app.use('/social/api/reader/media', createReaderMediaRouter({
    getPool: () => pool,
    getUser: async session => ({ id: session.username === 'alice' ? ALICE : BOB }),
    resourceOpener,
    getTubeQrReadiness: async () => readiness,
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/social/api/reader/media`;
  const request = (url, method = 'GET', body) => fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const latest = '00000000-0000-4000-8000-000000000001';
    const tied = '00000000-0000-4000-8000-000000000002';
    const older = '00000000-0000-4000-8000-000000000003';
    await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title, audio_url, media_kind, published_at) VALUES
      ($1, $4, 'latest', 'Latest', 'https://media.example/latest.mp3', 'audio', '2030-01-01'),
      ($2, $4, 'tied', 'Tied', 'https://media.example/tied.mp3', 'audio', '2030-01-01'),
      ($3, $4, 'older', 'Older', 'https://media.example/older.mp3', 'audio', '2029-01-01')`,
    [latest, tied, older, ALICE_FEED]);
    await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title, media_kind)
      SELECT $1, 'article-' || n, 'Article', 'article' FROM generate_series(1, 201) AS n`, [ALICE_FEED]);
    let candidates = (await (await request('/download-candidates')).json()).episodes;
    assert.deepEqual(candidates.map(item => item.id), [latest, tied], 'latest two ignores newer non-audio entries and foreign shows');
    assert.ok(candidates.every(item => item.feed_id === ALICE_FEED && item.keep_downloads === 'latest2'));
    let response = await request(`/shows/${ALICE_FEED}/settings`);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).settings, {
      arrival: 'new', play_order: 'newest', speed: 1, skip_intro: 0, skip_outro: 0,
      keep_downloads: 'latest2', skip_sponsors: true, allow_shorts: false, position: 0,
      trim_silence: '', voice_boost: '',
    });
    response = await request(`/shows/${ALICE_FEED}/settings`, 'PUT', { speed: 1.5, arrival: 'up_next', keep_downloads: 'queue' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).settings.speed, 1.5);
    await db.query('INSERT INTO reader_podcast_queue (user_id, entry_id, position) VALUES ($1, $2, 1)', [ALICE, older]);
    candidates = (await (await request('/download-candidates')).json()).episodes;
    assert.deepEqual(candidates.map(item => item.id), [older], 'queue policy selects only queued episodes');
    await request(`/shows/${ALICE_FEED}/settings`, 'PUT', { keep_downloads: 'none' });
    assert.deepEqual((await (await request('/download-candidates')).json()).episodes, [], 'none disables candidates');
    response = await request(`/shows/${ALICE_FEED}/settings`, 'PUT', { speed: 5 });
    assert.equal(response.status, 400);
    response = await request(`/shows/${BOB_FEED}/settings`);
    assert.equal(response.status, 404, 'show settings never cross accounts');
    response = await request('/episodes/not-an-id/metadata');
    assert.equal(response.status, 400);
    response = await request(`/episodes/${BOB_ENTRY}/metadata`);
    assert.equal(response.status, 404, 'episode metadata never crosses accounts');
    response = await request(`/episodes/${ALICE_ENTRY}/metadata`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { chaptersAvailable: true, transcriptAvailable: true });
    assert.equal(requests.at(-1).options.headers.Accept.includes('application/rss+xml'), true);
    response = await request(`/episodes/${ALICE_ENTRY}/chapters`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { available: true, chapters: [
      { startTime: 0, title: 'Intro' }, { startTime: 14.5, title: 'Main' },
    ] });
    response = await request(`/episodes/${ALICE_ENTRY}/transcript`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { available: true, segments: [{ t: 0, end: 1.5, text: 'Hello there' }] });
    response = await request('/watch/download-readiness');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { videoDownload: { available: false, reason: 'TinyTubeQR is disabled.' } });
    readiness = { available: true };
    response = await request('/watch/download-readiness');
    assert.deepEqual(await response.json(), { videoDownload: { available: true } });
    assert.ok(requests.every(item => item.options.timeoutMs === 12000 && item.options.signal instanceof AbortSignal));

    const privateFeed = feed.replace('https://cdn.example/chapters.json', 'https://private.example/chapters.json');
    const deniedRouter = createReaderMediaRouter({
      getPool: () => pool,
      getUser: async () => ({ id: ALICE }),
      resourceOpener: async (url, options) => {
        if (url === 'https://podcast.example/feed.xml') return { response: new Response(privateFeed), close: async () => {} };
        return resourceOpener(url, options);
      },
    });
    const deniedApp = express();
    deniedApp.use(express.json());
    deniedApp.use('/media', deniedRouter);
    const deniedServer = await new Promise(resolve => {
      const listener = deniedApp.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
      const denied = await fetch(`http://127.0.0.1:${deniedServer.address().port}/media/episodes/${ALICE_ENTRY}/chapters`);
      assert.equal(denied.status, 400, 'chapter files use the same public-resource guard as audio');
    } finally { await new Promise(resolve => deniedServer.close(resolve)); }

    const unconfigured = express();
    unconfigured.use(express.json());
    unconfigured.use('/media', createReaderMediaRouter({
      getPool: () => pool, getUser: async () => ({ id: ALICE }), resourceOpener,
    }));
    const unconfiguredServer = await new Promise(resolve => {
      const listener = unconfigured.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
      const unavailable = await fetch(`http://127.0.0.1:${unconfiguredServer.address().port}/media/watch/download-readiness`);
      assert.equal(unavailable.status, 503, 'missing lifecycle readiness is an explicit unavailable capability');
    } finally { await new Promise(resolve => unconfiguredServer.close(resolve)); }
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

async function headedReaderCases() {
  const { chromium } = require('playwright-core');
  const { createReaderRouter, saveFeed, parseFeed } = require('../social/reader');
  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);
    ${socialSchemaSection('READER')}`);
  await db.query('INSERT INTO social_users (id, session_username) VALUES ($1, $2)', [ALICE, 'alice']);
  await db.query("INSERT INTO reader_feeds (id, user_id, url, title) VALUES ($1, $2, 'https://podcast.example/feed.xml', 'Fixture show')", [ALICE_FEED, ALICE]);
  await db.query("INSERT INTO reader_feeds (id, user_id, url, title, kind) VALUES ($1, $2, 'https://empty.example/feed.xml', 'Empty show', 'podcast')", [BOB_FEED, ALICE]);
  const newEntry = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const nextNewEntry = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const expiredEntry = '99999999-9999-4999-8999-999999999999';
  const offlineStoryId = '55555555-5555-4555-8555-555555555555', offlineStoryAsset = 'b'.repeat(64);
  await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title, audio_url, image_url, podcast_state) VALUES
    ($1, $2, 'ep-key', 'Fixture episode', 'https://media.example/episode.wav', 'https://media.example/image.png', 'library'),
    ($3, $2, 'next-key', 'Next episode', 'https://media.example/next.wav', 'https://media.example/image.png', 'library'),
    ($4, $2, 'new-key', 'New episode', 'https://media.example/new.wav', '', 'new'),
    ($5, $2, 'new-next', 'Next new episode', 'https://media.example/new-next.wav', 'https://media.example/image.png', 'new')`,
  [ALICE_ENTRY, ALICE_FEED, BOB_ENTRY, newEntry, nextNewEntry]);
  await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title, audio_url, podcast_state, created_at)
    VALUES ($1, $2, 'old-key', 'Expired episode', 'https://media.example/old.wav', 'new', NOW() - INTERVAL '15 days')`,
  [expiredEntry, ALICE_FEED]);
  await db.query(`UPDATE reader_entries SET media_kind = 'audio' WHERE feed_id = $1`, [ALICE_FEED]);
  await db.query(`UPDATE reader_entries SET content = 'Start 0:02 and 00:00:04. Invalid 0:75, 1:3:45 and 99:99:99. <script>bad</script>' WHERE id = $1`, [ALICE_ENTRY]);
  await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title, content, content_rich, image_url)
    VALUES ($1, $2, 'offline-story', 'Offline story fixture', 'Story offline 😀', $3::jsonb, 'https://media.example/card.png')`,
  [offlineStoryId, ALICE_FEED, JSON.stringify({
    html: `<p>Story offline 😀 ${'More story text for measured pages. '.repeat(700)}</p><img data-reader-asset="${offlineStoryAsset}" alt="Illustration" />`,
    images: { [offlineStoryAsset]: 'https://media.example/story.png' },
  })]);
  await db.query(`INSERT INTO reader_podcast_queue (user_id, entry_id, position) VALUES ($1, $2, 1), ($1, $3, 2)`, [ALICE, ALICE_ENTRY, BOB_ENTRY]);
  const pool = { query: (...args) => db.query(...args), connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  const feed = `<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><item><guid>ep-key</guid>
    <enclosure url="https://media.example/episode.wav" type="audio/wav"/>
    <podcast:chapters url="https://cdn.example/chapters.json"/><podcast:transcript url="https://cdn.example/transcript.vtt"/>
    </item></channel></rss>`;
  const resourceOpener = async url => {
    if (url.endsWith('.wav')) return { response: new Response(wav, { headers: {
      'content-type': 'audio/wav', 'content-length': String(wav.length),
    } }), close: async () => {} };
    if (url.endsWith('story.png')) return { response: new Response(image, { headers: {
      'content-type': 'image/png', 'content-length': String(image.length),
    } }), close: async () => {} };
    const body = url.includes('feed.xml') ? feed : url.includes('chapters.json')
      ? JSON.stringify({ chapters: [{ startTime: 0, title: 'Start' }, { startTime: 3, title: 'Second' }] })
      : 'WEBVTT\n\n00:00:02.000 --> 00:00:03.000\nFixture words\n';
    return { response: new Response(body), close: async () => {} };
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { username: 'alice' }; next(); });
  const samples = 8000 * 8, wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX8AAAAASUVORK5CYII=', 'base64');
  const offlineBookId = '77777777-7777-4777-8777-777777777777', offlineAssetId = 'a'.repeat(64);
  await db.query(`INSERT INTO reader_books (id, user_id, title, chapters, metadata)
    VALUES ($1, $2, 'Offline image fixture', $3::jsonb, $4::jsonb)`,
  [offlineBookId, ALICE, JSON.stringify([{ title: 'Chapter', text: 'Hello offline' }]), JSON.stringify({ cover: offlineAssetId })]);
  await db.query(`INSERT INTO reader_book_assets (user_id, book_id, asset_id, media_type, data)
    VALUES ($1, $2, $3, 'image/png', $4)`, [ALICE, offlineBookId, offlineAssetId, image]);
  let markStarted, markClosed;
  const slowStarted = new Promise(resolve => { markStarted = resolve; });
  const slowClosed = new Promise(resolve => { markClosed = resolve; });
  let holdAudioId, markAudioStarted, markAudioClosed;
  const slowAudioStarted = new Promise(resolve => { markAudioStarted = resolve; });
  const slowAudioClosed = new Promise(resolve => { markAudioClosed = resolve; });
  app.get('/social/api/reader/entries/:id/audio', (req, res, next) => {
    if (req.params.id !== holdAudioId) return next();
    res.type('audio/wav'); res.write(wav.subarray(0, 100));
    res.on('close', markAudioClosed); markAudioStarted();
  });
  app.get('/social/api/reader/entries/:id/image', (req, res) => {
    if (req.params.id !== nextNewEntry || req.get('accept') !== 'image/png, image/jpeg, image/webp, image/gif') {
      return res.type('image/png').send(image);
    }
    res.type('image/png'); res.write(image.subarray(0, 8));
    res.on('close', markClosed); markStarted();
  });
  app.use('/social/api/reader', createReaderRouter({
    getPool: () => pool, getUser: async () => ({ id: ALICE }), resourceOpener,
  }));
  app.get('/js/frost/mediaWidgets.js', (_req, res) => res.type('application/javascript').send(
    'export function createMediaWidget() { return { element: document.createElement("div"), start(){}, stop(){}, clear(){}, refresh(){} }; }'));
  app.get('/fixture', (_req, res) => res.type('html').send(`<!doctype html><div id="reader"></div>
    <script>window.SNFXAccountScope = '${SCOPE_ALICE}'</script><script src="/reader-offline/storage.js"></script>
    <script src="/js/reader-media.js"></script><script src="/js/social-reader-edition.js"></script>
    <script src="/js/social-reader-today.js"></script>
    <script src="/js/social-reader-flow.js"></script><script src="/js/social-reader-book-content.js"></script>
    <script src="/js/social-reader-book-tools.js"></script><script src="/js/social-reader-library.js"></script>
    <script src="/js/social-reader.js"></script>
    <script>SNFXSocialReader.mount(document.querySelector('#reader'))</script>`));
  app.use(express.static(path.join(__dirname, '../public')));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: false });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.fixtureConnection = { type: 'unknown', effectiveType: '4g', saveData: false };
      Object.defineProperty(navigator, 'connection', { configurable: true, value: window.fixtureConnection });
      window.fixtureUrls = { created: [], revoked: [] };
      const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = blob => { const url = create(blob); window.fixtureUrls.created.push(url); return url; };
      URL.revokeObjectURL = url => { window.fixtureUrls.revoked.push(url); revoke(url); };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
    await page.waitForSelector(`[data-podcast-play="${ALICE_ENTRY}"]`, { state: 'attached' });
    await page.evaluate(async ({ scope, bookId, storyId }) => {
      await window.SNFXReaderOffline.setActive(scope);
      const registration = await navigator.serviceWorker.register('/reader-offline/sw.js', { scope: '/reader-offline/' });
      const worker = registration.installing || registration.waiting || registration.active;
      if (worker.state !== 'activated') await new Promise((resolve, reject) => {
        worker.addEventListener('statechange', () => {
          if (worker.state === 'activated') resolve();
          else if (worker.state === 'redundant') reject(new Error('Offline worker installation failed.'));
        });
      });
      const response = await fetch(`/social/api/reader/books/${bookId}`);
      if (!response.ok) throw new Error(`Book fixture failed: ${response.status}`);
      await window.SNFXReaderOffline.saveBook(scope, await response.json());
      const storyResponse = await fetch(`/social/api/reader/entries/${storyId}`);
      if (!storyResponse.ok) throw new Error(`Story fixture failed: ${storyResponse.status}`);
      await window.SNFXReaderOffline.saveStory(scope, { ...await storyResponse.json(), annotations: [] });
      const metadata = await (await fetch('/social/api/reader/entries/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/audio-progress')).json();
      await window.SNFXReaderMedia.downloadEpisode({ scope, episodeId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        url: '/social/api/reader/entries/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/audio', metadata });
      const audio = await window.SNFXReaderOffline.getMedia(scope, 'audio', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
      await window.SNFXReaderOffline.saveMedia(scope, 'speech', storyId, audio.blob);
    }, { scope: SCOPE_ALICE, bookId: offlineBookId, storyId: offlineStoryId });
    await page.locator('[data-offline-edition]').click();
    await page.getByText('Edition saved with 1 stories.', { exact: false }).waitFor();
    const savedEditionId = await page.evaluate(async scope =>
      (await window.SNFXReaderOffline.list(scope)).find(item => item.kind === 'edition').id, SCOPE_ALICE);
    await db.query("UPDATE reader_entries SET title = 'Changed live title' WHERE id = $1", [offlineStoryId]);
    await context.setOffline(true);
    const offlineRequests = [];
    page.on('request', request => offlineRequests.push(request.url()));
    await page.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    await page.reload();
    await page.getByRole('button', { name: 'Play narration' }).click();
    await page.getByText('Narration position is not synced.').waitFor();
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.list(scope, 'pending'), SCOPE_ALICE)).length, 0);
    await page.getByRole('button', { name: 'Play Fixture episode' }).click();
    await page.waitForFunction(() => document.getElementById('player').currentTime > 0.05);
    await page.locator('#player').evaluate(audio => { audio.currentTime = 2; audio.pause(); });
    await page.waitForFunction(async scope => (await window.SNFXReaderOffline.list(scope, 'pending'))
      .some(change => change.kind === 'audio-progress' && change.body.position >= 1.9), SCOPE_ALICE);
    await page.reload();
    await page.getByRole('button', { name: 'Play Fixture episode' }).click();
    await page.waitForFunction(() => document.getElementById('player').currentTime >= 1.9);
    await page.locator('#player').evaluate(audio => audio.pause());
    await context.setOffline(false);
    const sentAudio = await page.evaluate(async ({ scope, id }) => {
      const change = (await window.SNFXReaderOffline.list(scope, 'pending')).filter(row => row.kind === 'audio-progress')
        .sort((a, b) => a.body.revision - b.body.revision)[0];
      const response = await fetch(`/social/api/reader/entries/${id}/audio-progress`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Operation': change.token },
        body: JSON.stringify(change.body),
      });
      if (!response.ok) throw new Error(`Lost podcast response fixture failed: ${response.status}`);
      return change;
    }, { scope: SCOPE_ALICE, id: ALICE_ENTRY });
    await context.setOffline(true);
    const audioTab = await context.newPage();
    await audioTab.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    await audioTab.evaluate(({ scope, id }) => window.SNFXReaderOffline.queueAudioProgress(scope, id, 4),
      { scope: SCOPE_ALICE, id: ALICE_ENTRY });
    await audioTab.close();
    const audioPending = await page.evaluate(scope => window.SNFXReaderOffline.list(scope, 'pending'), SCOPE_ALICE);
    assert.deepEqual(audioPending.find(row => row.token === sentAudio.token).body, sentAudio.body);
    assert.equal(audioPending.filter(row => row.kind === 'audio-progress').sort((a, b) => b.body.revision - a.body.revision)[0].body.position, 4);
    await context.setOffline(false);
    await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
    await page.locator('[data-offline-sync]').click();
    await page.getByText(`${audioPending.length} offline changes synced.`).waitFor();
    assert.equal((await db.query('SELECT audio_position FROM reader_entries WHERE id = $1', [ALICE_ENTRY])).rows[0].audio_position, 4);
    await page.locator('[data-offline-sync]').click();
    await page.getByText('No offline changes to sync.').waitFor();
    await context.setOffline(true);
    offlineRequests.length = 0;
    await page.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    await page.getByRole('button', { name: 'Play Fixture episode' }).click();
    await page.waitForFunction(() => document.getElementById('player').currentTime >= 3.9);
    await page.locator('#player').evaluate(audio => audio.pause());
    assert.equal(offlineRequests.some(url => url.includes('/social/api/reader/entries/') && url.endsWith('/audio')), false,
      'offline playback must not request the network audio route');
    const otherTab = await context.newPage();
    await otherTab.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    await otherTab.evaluate(scope => window.SNFXReaderOffline.setActive(scope), SCOPE_BOB);
    await page.getByText('Offline access is locked.', { exact: false }).waitFor();
    assert.equal(await page.locator('#player').isHidden(), true);
    assert.deepEqual(await page.evaluate(() => window.fixtureUrls.created), await page.evaluate(() => window.fixtureUrls.revoked),
      'account changes stop playback and revoke its Blob URL');
    await otherTab.evaluate(scope => window.SNFXReaderOffline.setActive(scope), SCOPE_ALICE);
    await otherTab.close();
    const resumedAudioChanges = (await page.evaluate(scope => window.SNFXReaderOffline.list(scope, 'pending'), SCOPE_ALICE))
      .filter(change => change.kind === 'audio-progress').length;
    if (resumedAudioChanges) {
      await context.setOffline(false);
      await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
      await page.locator('[data-offline-sync]').click();
      await page.getByText(`${resumedAudioChanges} offline changes synced.`).waitFor();
      await context.setOffline(true);
      offlineRequests.length = 0;
      await page.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    }
    await page.reload();
    await page.getByRole('button', { name: /Edition: Edition/ }).click();
    await page.getByText('Bound edition saved on this device.').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-edition-page-content] img')?.src.startsWith('blob:'));
    await page.evaluate(({ scope, editionId, storyId }) =>
      window.SNFXReaderOffline.removeMedia(scope, 'edition-asset', `${editionId}:${storyId}`),
    { scope: SCOPE_ALICE, editionId: savedEditionId, storyId: offlineStoryId });
    await page.getByRole('button', { name: 'Book: Offline image fixture' }).click();
    await page.getByRole('button', { name: /Edition: Edition/ }).click();
    await page.getByText('Image unavailable offline.').waitFor();
    await page.locator('[data-edition-page="1"]').click();
    await page.getByRole('button', { name: 'Offline story fixture', exact: true }).click();
    await page.getByText('Story offline 😀').waitFor();
    assert.equal(offlineRequests.some(url => url.includes('?edition=')), false,
      'edition artwork never contacts the network offline');
    await page.getByRole('button', { name: 'Book: Offline image fixture' }).click();
    await page.getByText('Hello offline').waitFor();
    assert.deepEqual(await page.evaluate(scope => window.SNFXReaderOffline.list(scope, 'pending'), SCOPE_ALICE), [],
      'audio operations are settled before starting independent reading changes');
    assert.equal(await page.evaluate(async ({ scope, id, asset }) =>
      (await window.SNFXReaderOffline.getMedia(scope, 'book-asset', `${id}:${asset}`)).bytes,
    { scope: SCOPE_ALICE, id: offlineBookId, asset: offlineAssetId }), image.length);
    await page.locator('[data-progress]').evaluate(input => {
      input.value = '50'; input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.getByText('1 change waiting to sync.').waitFor();
    await page.getByRole('button', { name: 'Story: Offline story fixture' }).click();
    await page.getByText('Story offline 😀').waitFor();
    await page.waitForFunction(() => document.querySelector('#content img')?.src.startsWith('blob:'));
    assert.equal(offlineRequests.some(url => url.includes(`/entries/${offlineStoryId}/assets/`)), false,
      'rendering a cached story never requests its online asset');
    await page.evaluate(({ scope, id, asset }) =>
      window.SNFXReaderOffline.removeMedia(scope, 'story-asset', `${id}:${asset}`),
    { scope: SCOPE_ALICE, id: offlineStoryId, asset: offlineStoryAsset });
    await page.getByRole('button', { name: 'Book: Offline image fixture' }).click();
    await page.getByRole('button', { name: 'Story: Offline story fixture' }).click();
    await page.getByText('1 story image(s) unavailable offline.').waitFor();
    await page.locator('[data-saved]').check();
    await page.getByText('2 changes waiting to sync.').waitFor();
    await page.locator('[data-read]').check();
    await page.getByText('3 changes waiting to sync.').waitFor();
    await page.evaluate(() => {
      const text = document.querySelector('#content [data-paragraph="rich:0"] p').firstChild;
      const range = document.createRange();
      range.setStart(text, 0); range.setEnd(text, 5);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    });
    await page.locator('[data-story-note="highlight"]').click();
    await page.getByText('4 changes waiting to sync.').waitFor();
    page.once('dialog', dialog => dialog.accept('Offline story note'));
    await page.locator('[data-story-note-edit]').click();
    await page.getByText('5 changes waiting to sync.').waitFor();
    await page.locator('[data-story-note="bookmark"]').click();
    await page.getByText('6 changes waiting to sync.').waitFor();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('[data-story-note-delete]').last().click();
    await page.getByText('7 changes waiting to sync.').waitFor();
    await page.waitForFunction(() => /Page 1 of ([2-9]|[1-9]\d+)/.test(document.querySelector('[data-flow-label]')?.textContent));
    await page.locator('[data-page="1"]').click();
    await page.getByText('8 changes waiting to sync.').waitFor();
    const turnPosition = await page.evaluate(async scope =>
      (await window.SNFXReaderOffline.list(scope, 'pending')).find(row => row.kind === 'story' && row.body.position).body.position,
    SCOPE_ALICE);
    assert.equal(turnPosition.paragraph_id, 'rich:0');
    assert.ok(turnPosition.offset > 0);
    await context.setOffline(false);
    const sentStory = await page.evaluate(async ({ scope, id }) => {
      const change = (await window.SNFXReaderOffline.list(scope, 'pending')).filter(row => row.kind === 'story')
        .sort((a, b) => a.body.revision - b.body.revision)[0];
      const response = await fetch(`/social/api/reader/entries/${id}/state`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Operation': change.token },
        body: JSON.stringify(change.body),
      });
      if (!response.ok) throw new Error(`Lost-response fixture failed: ${response.status}`);
      return change;
    }, { scope: SCOPE_ALICE, id: offlineStoryId });
    const sentBook = await page.evaluate(async ({ scope, id }) => {
      const change = (await window.SNFXReaderOffline.list(scope, 'pending')).find(row => row.kind === 'book' && row.id === id);
      const response = await fetch(`/social/api/reader/books/${id}/progress`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Operation': change.token },
        body: JSON.stringify(change.body),
      });
      if (!response.ok) throw new Error(`Lost book response fixture failed: ${response.status}`);
      return change;
    }, { scope: SCOPE_ALICE, id: offlineBookId });
    await context.setOffline(true);
    const editingTab = await context.newPage();
    await editingTab.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    await editingTab.evaluate(({ scope, id, position }) => window.SNFXReaderOffline.update(scope, 'story', id,
      { saved: true, progress: 0.25, position }), { scope: SCOPE_ALICE, id: offlineStoryId, position: turnPosition });
    await editingTab.evaluate(({ scope, id }) => window.SNFXReaderOffline.update(scope, 'book', id,
      { chapter: 0, progress: 0.75 }), { scope: SCOPE_ALICE, id: offlineBookId });
    await page.getByText('10 changes waiting to sync.').waitFor();
    await editingTab.close();
    const queued = await page.evaluate(scope => window.SNFXReaderOffline.list(scope, 'pending'), SCOPE_ALICE);
    assert.deepEqual(queued.find(row => row.token === sentStory.token).body, sentStory.body,
      'a newer edit does not alter the unacknowledged request');
    assert.deepEqual(queued.find(row => row.token === sentBook.token).body, sentBook.body,
      'a newer book edit does not alter the unacknowledged request');
    await context.setOffline(false);
    await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
    await page.locator('[data-offline-sync]').click();
    await page.getByText('10 offline changes synced.').waitFor();
    assert.equal((await db.query('SELECT progress FROM reader_books WHERE id = $1', [offlineBookId])).rows[0].progress, 0.75);
    assert.equal((await db.query('SELECT is_saved FROM reader_entries WHERE id = $1', [offlineStoryId])).rows[0].is_saved, true);
    assert.equal((await db.query('SELECT is_read FROM reader_entries WHERE id = $1', [offlineStoryId])).rows[0].is_read, true);
    assert.equal((await db.query('SELECT progress FROM reader_entries WHERE id = $1', [offlineStoryId])).rows[0].progress, 0.25);
    assert.deepEqual((await db.query('SELECT reading_position FROM reader_entries WHERE id = $1', [offlineStoryId])).rows[0].reading_position,
      turnPosition);
    const storyNotes = (await db.query('SELECT quote, body, anchor, deleted_at FROM reader_story_annotations WHERE entry_id = $1',
      [offlineStoryId])).rows;
    assert.equal(storyNotes.find(note => note.quote === 'Story').body, 'Offline story note');
    assert.deepEqual({ start: storyNotes.find(note => note.quote === 'Story').anchor.start,
      end: storyNotes.find(note => note.quote === 'Story').anchor.end }, { start: 0, end: 5 });
    assert.ok(storyNotes.find(note => note.quote === '').deleted_at);
    await page.locator('[data-offline-sync]').click();
    await page.getByText('No offline changes to sync.').waitFor();
    await db.query(`UPDATE reader_story_annotations SET body = 'Other device', revision = revision + 1
      WHERE entry_id = $1 AND quote = 'Story'`, [offlineStoryId]);
    await context.setOffline(true);
    await page.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    await page.reload();
    await page.getByRole('button', { name: 'Story: Offline story fixture' }).click();
    page.once('dialog', dialog => dialog.accept('Conflicting offline edit'));
    await page.locator('[data-story-note-edit]').click();
    await page.getByText('1 change waiting to sync.').waitFor();
    await page.locator('[data-read]').uncheck();
    await page.getByText('2 changes waiting to sync.').waitFor();
    await page.locator('[data-saved]').uncheck();
    await page.getByText('3 changes waiting to sync.').waitFor();
    await page.evaluate(async ({ scope, bookId, audioId }) => {
      await window.SNFXReaderOffline.update(scope, 'book', bookId, { chapter: 0, progress: 0.1 });
      await window.SNFXReaderOffline.update(scope, 'book', bookId, { chapter: 0, progress: 0.2 });
      await window.SNFXReaderOffline.queueAudioProgress(scope, audioId, 5);
      await window.SNFXReaderOffline.queueAudioProgress(scope, audioId, 6);
    }, { scope: SCOPE_ALICE, bookId: offlineBookId, audioId: ALICE_ENTRY });
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.list(scope, 'pending'), SCOPE_ALICE)).length, 7);
    await db.query('UPDATE reader_entries SET revision = revision + 1 WHERE id = $1', [offlineStoryId]);
    await db.query('UPDATE reader_entries SET audio_revision = audio_revision + 1 WHERE id = $1', [ALICE_ENTRY]);
    await db.query('UPDATE reader_books SET revision = revision + 1 WHERE id = $1', [offlineBookId]);
    await context.setOffline(false);
    await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
    await page.locator('[data-offline-sync]').click();
    await page.getByText('7 retained offline:', { exact: false }).waitFor();
    assert.equal((await db.query("SELECT body FROM reader_story_annotations WHERE entry_id = $1 AND quote = 'Story'",
      [offlineStoryId])).rows[0].body, 'Other device');
    const conflicting = await page.evaluate(scope => window.SNFXReaderOffline.list(scope, 'pending'), SCOPE_ALICE);
    assert.equal(conflicting.find(change => change.kind === 'story-note-edit').body.body, 'Conflicting offline edit');
    assert.equal(conflicting.filter(change => ['story', 'story-read'].includes(change.kind)).length, 2);
    assert.equal(conflicting.filter(change => change.kind === 'book').length, 2);
    assert.equal(conflicting.filter(change => change.kind === 'audio-progress').length, 2);
    assert.equal(conflicting.filter(change => ['book', 'audio-progress'].includes(change.kind)
      && change.failure?.message === 'An earlier change must be resolved first.').length, 2);
    const removalError = await page.evaluate(async ({ scope, id }) => {
      try { await window.SNFXReaderOffline.removeMedia(scope, 'audio', id); return ''; }
      catch (error) { return error.message; }
    }, { scope: SCOPE_ALICE, id: ALICE_ENTRY });
    assert.match(removalError, /unsynced changes/);
    assert.equal((await db.query('SELECT progress FROM reader_books WHERE id = $1', [offlineBookId])).rows[0].progress, 0.75);
    assert.notEqual((await db.query('SELECT audio_position FROM reader_entries WHERE id = $1', [ALICE_ENTRY])).rows[0].audio_position, 6);
    const unchangedStory = (await db.query('SELECT is_saved, is_read FROM reader_entries WHERE id = $1', [offlineStoryId])).rows[0];
    assert.equal(unchangedStory.is_saved, true, 'a later operation must not pass a failed predecessor');
    assert.equal(unchangedStory.is_read, true);
    await context.setOffline(true);
    await page.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    await page.reload();
    await page.getByText('An earlier change must be resolved first.', { exact: false }).first().waitFor();
    assert.equal(await page.getByText('An earlier change must be resolved first.', { exact: false }).count(), 3);
    await page.getByText('Story annotation changed on another device.', { exact: false }).waitFor();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Remove download' }).click();
    await page.getByText('5 changes waiting to sync.').waitFor();
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.list(scope, 'pending'), SCOPE_ALICE))
      .filter(change => change.kind === 'audio-progress').length, 0);
    const conflictTab = await context.newPage();
    await conflictTab.goto(`http://127.0.0.1:${server.address().port}/reader-offline/index.html`);
    await conflictTab.evaluate(scope => window.SNFXReaderOffline.setActive(scope), SCOPE_BOB);
    await page.getByText('Offline access is locked.', { exact: false }).waitFor();
    assert.equal(await page.locator('#sync-problems').innerText(), '');
    await conflictTab.evaluate(scope => window.SNFXReaderOffline.setActive(scope), SCOPE_ALICE);
    await conflictTab.close();
    await context.setOffline(false);
    await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
    await page.evaluate(({ scope, id }) => window.SNFXReaderOffline.remove(scope, 'book', id),
      { scope: SCOPE_ALICE, id: offlineBookId });
    await page.evaluate(({ scope, id }) => window.SNFXReaderOffline.remove(scope, 'story', id),
      { scope: SCOPE_ALICE, id: offlineStoryId });
    await page.evaluate(async scope => {
      const edition = (await window.SNFXReaderOffline.list(scope)).find(item => item.kind === 'edition');
      await window.SNFXReaderOffline.remove(scope, 'edition', edition.id);
    }, SCOPE_ALICE);
    await page.evaluate(async scope => {
      await window.SNFXReaderOffline.clear(scope);
      await window.SNFXReaderOffline.setActive(scope);
    }, SCOPE_ALICE);
    await page.evaluate(async ({ alice, bob, id }) => {
      await window.SNFXReaderOffline.setActive(bob);
      await window.SNFXReaderOffline.saveMedia(bob, 'image', id, new Blob(['other'], { type: 'image/png' }));
      await window.SNFXReaderOffline.setActive(alice);
    }, { alice: SCOPE_ALICE, bob: SCOPE_BOB, id: BOB_ENTRY });
    await page.locator('[data-view="listen"]').first().click();
    await page.locator('summary').filter({ hasText: 'Subscribed shows and settings' }).click();
    await page.locator(`[data-listen-show="${BOB_FEED}"]`).click();
    await page.locator('[data-show-settings] select[name="arrival"]').selectOption('up_next');
    await page.locator('[data-show-settings] select[name="play_order"]').selectOption('oldest');
    await page.locator('[data-show-settings] button[type="submit"]').click();
    await page.getByText('Show settings saved.').waitFor();
    const ingested = parseFeed(`<rss><channel><title>Empty show</title>
      <item><guid>newer</guid><title>Newer</title><pubDate>2026-02-01T00:00:00Z</pubDate><enclosure url="https://media.example/newer.wav" type="audio/wav"/></item>
      <item><guid>older</guid><title>Older</title><pubDate>2026-01-01T00:00:00Z</pubDate><enclosure url="https://media.example/older.wav" type="audio/wav"/></item>
      </channel></rss>`, 'https://empty.example/feed.xml');
    await saveFeed(pool, ALICE, { ...ingested, url: 'https://empty.example/feed.xml' }, { feedId: BOB_FEED });
    assert.deepEqual((await db.query(`SELECT e.title FROM reader_podcast_queue q JOIN reader_entries e ON e.id = q.entry_id
      WHERE e.feed_id = $1 ORDER BY q.position`, [BOB_FEED])).rows.map(row => row.title), ['Older', 'Newer']);
    await db.query('DELETE FROM reader_entries WHERE feed_id = $1', [BOB_FEED]);
    await page.locator('[data-listen-refresh]').click();
    await page.waitForFunction(() => document.querySelector('[data-status]').textContent !== 'Working…');
    await page.locator('[data-new-sweep]').click();
    await page.getByText('1 expired new episodes moved to library.').waitFor();
    await page.locator('[data-new-sweep-undo]').click();
    await page.getByText('1 episodes restored to New.').waitFor();
    await page.locator(`[data-episode-state="library"][data-id="${expiredEntry}"]`).click();
    await page.getByText('Episode marked library.').waitFor();
    await page.locator(`[data-podcast-enqueue="${newEntry}"]`).click();
    await page.getByText('Podcast added to the queue.').waitFor();
    await page.locator(`[data-queue-move="-1"][data-id="${newEntry}"]`).click();
    await page.getByText('Queue order saved.').waitFor();
    let order = (await db.query('SELECT entry_id FROM reader_podcast_queue WHERE user_id = $1 ORDER BY position', [ALICE])).rows.map(item => item.entry_id);
    assert.deepEqual(order, [ALICE_ENTRY, newEntry, BOB_ENTRY]);
    const changedElsewhere = await page.evaluate(async () => {
      const current = await (await fetch('/social/api/reader/podcasts/queue')).json();
      return (await fetch('/social/api/reader/podcasts/queue', { method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision: current.revision, ids: current.episodes.map(item => item.id) }) })).status;
    });
    assert.equal(changedElsewhere, 200);
    await page.locator(`[data-queue-move="1"][data-id="${newEntry}"]`).click();
    await page.getByText('Podcast queue changed on another device.').waitFor();
    assert.deepEqual((await db.query('SELECT entry_id FROM reader_podcast_queue WHERE user_id = $1 ORDER BY position', [ALICE])).rows.map(item => item.entry_id), order);
    const refreshed = page.waitForResponse(response => response.url().endsWith('/podcasts/queue') && response.request().method() === 'GET');
    await page.locator('[data-listen-refresh]').click();
    await refreshed;
    await page.waitForFunction(() => document.querySelector('[data-status]').textContent !== 'Working…');
    await page.locator(`[data-episode-state="skipped"][data-id="${newEntry}"]`).first().click();
    await page.getByText('Episode marked skipped.').waitFor();
    assert.equal((await db.query('SELECT podcast_state FROM reader_entries WHERE id = $1', [newEntry])).rows[0].podcast_state, 'skipped');
    await page.locator('[data-listen-preferences-form] input[name="continue_new"]').check();
    await page.locator('[data-listen-preferences-form] button[type="submit"]').click();
    await page.getByText('Listening defaults saved.').waitFor();
    await page.locator(`[data-podcast-details="${ALICE_ENTRY}"]`).click();
    await page.locator('[data-show-settings] input[name="speed"]').fill('1.5');
    await page.locator('[data-show-settings] button[type="submit"]').click();
    await page.getByText('Show settings saved.').waitFor();
    assert.equal((await db.query('SELECT speed FROM reader_show_media_settings WHERE feed_id = $1', [ALICE_FEED])).rows[0].speed, 1.5);
    await page.locator(`[data-podcast-download="${ALICE_ENTRY}"]`).click();
    await page.getByText(/Episode downloaded: \d+ bytes/).waitFor();
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.mediaUsage(scope), SCOPE_ALICE)).bytes, wav.length);
    await page.locator(`[data-artwork-download="${ALICE_ENTRY}"]`).click();
    await page.getByText(/Artwork downloaded: \d+ bytes/).waitFor();
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.mediaUsage(scope), SCOPE_ALICE)).bytes, wav.length + image.length);
    let blockedAudioRequests = 0;
    await page.route('**/social/api/reader/entries/*/audio', route => { blockedAudioRequests++; return route.abort(); });
    await page.locator(`[data-podcast-offline-play="${ALICE_ENTRY}"]`).click();
    await page.waitForFunction(() => document.querySelector('[data-podcast-player]').currentTime > .1);
    assert.equal(await page.locator('[data-podcast-player]').evaluate(audio => audio.playbackRate), 1.5);
    await page.locator(`[data-podcast-delete-download="${ALICE_ENTRY}"]`).click();
    await page.getByText(`Deleted ${wav.length} bytes of offline audio.`).waitFor();
    await page.locator(`[data-artwork-delete-download="${ALICE_ENTRY}"]`).click();
    await page.getByText(`Deleted ${image.length} bytes of offline image.`).waitFor();
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.mediaUsage(scope), SCOPE_ALICE)).bytes, 0);
    await page.locator('[data-load-chapters]').click();
    await page.locator('[data-episode-metadata] [data-podcast-seek="3"]').click();
    assert.ok(await page.locator('[data-podcast-player]').evaluate(audio => audio.currentTime >= 3));
    await page.locator('[data-load-transcript]').click();
    await page.locator('[data-episode-metadata] [data-podcast-seek="2"]').click();
    assert.ok(await page.locator('[data-podcast-player]').evaluate(audio => audio.currentTime >= 2 && audio.currentTime < 3));
    await page.locator('summary').filter({ hasText: 'Show notes' }).click();
    assert.deepEqual(await page.locator('[data-note-seek]').allTextContents(), ['0:02', '00:00:04']);
    assert.equal(await page.locator('.reader-show-notes script').count(), 0);
    await page.locator('[data-note-seek][data-podcast-seek="4"]').click();
    assert.ok(await page.locator('[data-podcast-player]').evaluate(audio => audio.currentTime >= 4 && audio.currentTime < 5));
    await page.locator('[data-sleep]').selectOption('episode');
    await page.locator('[data-podcast-player]').evaluate(audio => { audio.currentTime = audio.duration - .1; });
    await page.waitForFunction(() => !document.querySelector('[data-podcast-play="' + 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' + '"]'));
    order = (await db.query('SELECT entry_id FROM reader_podcast_queue WHERE user_id = $1 ORDER BY position', [ALICE])).rows.map(item => item.entry_id);
    assert.deepEqual(order, [BOB_ENTRY]);
    const finished = (await db.query('SELECT audio_revision, podcast_state FROM reader_entries WHERE id = $1', [ALICE_ENTRY])).rows[0];
    assert.ok(finished.audio_revision > 0);
    assert.equal(finished.podcast_state, 'played');
    assert.equal(await page.locator('[data-podcast-player]').evaluate(audio => audio.paused), true);
    assert.equal(blockedAudioRequests, 0, 'offline playback and episode sleep never request network audio or auto-next');
    await page.unrouteAll();
    await page.locator(`[data-podcast-play="${BOB_ENTRY}"]`).click();
    await page.waitForFunction(() => navigator.mediaSession.metadata?.title === 'Next episode');
    await page.waitForFunction(() => Number.isFinite(document.querySelector('[data-podcast-player]').duration));
    await page.locator('[data-podcast-player]').evaluate(audio => audio.pause());
    const positionBeforeWrongSeek = await page.locator('[data-podcast-player]').evaluate(audio => audio.currentTime);
    await page.locator('[data-note-seek][data-podcast-seek="4"]').click();
    await page.getByText('Play this episode before seeking.').waitFor();
    assert.equal(await page.locator('[data-podcast-player]').evaluate(audio => audio.currentTime), positionBeforeWrongSeek);
    await page.locator('[data-podcast-player]').evaluate(audio => audio.play());
    await page.locator('[data-podcast-player]').evaluate(audio => { audio.currentTime = audio.duration - .1; });
    await page.waitForFunction(() => navigator.mediaSession.metadata?.title === 'Next new episode');
    await page.locator('[data-podcast-player]').evaluate(audio => audio.pause());
    assert.equal((await db.query('SELECT podcast_state FROM reader_entries WHERE id = $1', [BOB_ENTRY])).rows[0].podcast_state, 'played');
    const retainedId = '12345678-1234-4234-8234-123456789abc';
    await page.evaluate(async ({ scope, id }) => window.SNFXReaderOffline.saveMedia(scope, 'audio', id,
      new Blob(['retained'], { type: 'audio/wav' })), { scope: SCOPE_ALICE, id: retainedId });
    await page.evaluate(() => {
      window.fixtureReceipts = [];
      const save = window.SNFXReaderOffline.saveMedia;
      window.SNFXReaderOffline.saveMedia = async (...args) => {
        const receipt = await save(...args);
        window.fixtureReceipts.push(receipt);
        return receipt;
      };
    });
    await page.locator('[data-listen-preferences-form] input[name="auto_downloads_enabled"]').check();
    await page.locator('[data-listen-status]').evaluate(node => { node.textContent = ''; });
    await page.locator('[data-listen-preferences-form] button[type="submit"]').click();
    await page.getByText('Automatic downloads require a positively identified unmetered Wi-Fi connection.').waitFor();
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.listMedia(scope), SCOPE_ALICE)).filter(row => row.kind === 'audio').length, 1);
    await page.evaluate(() => { window.fixtureConnection.type = 'wifi'; window.fixtureConnection.saveData = true; });
    await page.locator('[data-listen-status]').evaluate(node => { node.textContent = ''; });
    await page.locator('[data-listen-refresh]').click();
    await page.waitForFunction(() => document.querySelector('[data-status]').textContent !== 'Working…');
    await page.getByText('Automatic downloads require a positively identified unmetered Wi-Fi connection.').waitFor();
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.listMedia(scope), SCOPE_ALICE)).filter(row => row.kind === 'audio').length, 1);
    const receiptsAcrossTabs = [];
    await context.exposeFunction('recordFixtureReceipt', receipt => receiptsAcrossTabs.push(receipt));
    const secondPage = await context.newPage();
    await secondPage.addInitScript(() => {
      window.fixtureConnection = { type: 'unknown', effectiveType: '4g', saveData: false };
      Object.defineProperty(navigator, 'connection', { configurable: true, value: window.fixtureConnection });
    });
    await secondPage.goto(`http://127.0.0.1:${server.address().port}/fixture`);
    await secondPage.waitForSelector(`[data-podcast-play="${nextNewEntry}"]`, { state: 'attached' });
    for (const tab of [page, secondPage]) await tab.evaluate(() => {
      const save = window.SNFXReaderOffline.saveMedia;
      window.SNFXReaderOffline.saveMedia = async (...args) => {
        const receipt = await save(...args);
        await window.recordFixtureReceipt(receipt);
        return receipt;
      };
      window.fixtureConnection.type = 'wifi';
      window.fixtureConnection.saveData = false;
    });
    await page.locator('[data-view="all"]').first().click();
    await Promise.all([page.locator('[data-view="listen"]').first().click(), secondPage.locator('[data-view="listen"]').first().click()]);
    for (let attempt = 0; attempt < 100 && receiptsAcrossTabs.filter(row => row.kind === 'audio').length < 2; attempt++) {
      await page.waitForTimeout(100);
    }
    assert.equal(receiptsAcrossTabs.filter(row => row.kind === 'audio').length, 2);
    let activeLocks;
    for (let attempt = 0; attempt < 100; attempt++) {
      const locks = await page.evaluate(() => navigator.locks.query());
      activeLocks = [...locks.held, ...locks.pending].filter(lock => lock.name.startsWith('reader-media:'));
      if (!activeLocks.length) break;
      await page.waitForTimeout(100);
    }
    assert.deepEqual(activeLocks, [], 'both tabs finish their serialized download checks');
    const savedAudio = (await page.evaluate(scope => window.SNFXReaderOffline.listMedia(scope), SCOPE_ALICE)).filter(row => row.kind === 'audio');
    assert.equal(savedAudio.find(row => row.id === retainedId).bytes, 8);
    assert.deepEqual(savedAudio.filter(row => row.id !== retainedId).map(row => row.bytes), [wav.length, wav.length]);
    const actualCandidates = (await (await fetch(`http://127.0.0.1:${server.address().port}/social/api/reader/media/download-candidates`)).json()).episodes;
    assert.deepEqual(savedAudio.filter(row => row.id !== retainedId).map(row => row.id).sort(), actualCandidates.map(row => row.id).sort());
    assert.equal(receiptsAcrossTabs.filter(row => row.kind === 'audio').length, 2, 'two tabs do not duplicate or exceed the global limit');
    await secondPage.close();
    holdAudioId = savedAudio.find(row => row.id !== retainedId).id;
    await page.evaluate(async ({ scope, id }) => window.SNFXReaderOffline.removeMedia(scope, 'audio', id),
      { scope: SCOPE_ALICE, id: holdAudioId });
    await page.locator('[data-view="all"]').first().click();
    await page.locator('[data-view="listen"]').first().click();
    await Promise.race([slowAudioStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('Automatic download did not start.')), 5000))]);
    await page.locator('[data-listen-preferences-form] input[name="auto_downloads_enabled"]').uncheck();
    await page.locator('[data-listen-preferences-form] button[type="submit"]').click();
    await page.getByText('Listening defaults saved.').waitFor();
    await Promise.race([slowAudioClosed, new Promise((_, reject) => setTimeout(() => reject(new Error('Automatic download was not cancelled.')), 5000))]);
    assert.equal((await page.evaluate(scope => window.SNFXReaderOffline.listMedia(scope), SCOPE_ALICE)).some(row => row.id === holdAudioId), false);
    await page.locator(`[data-artwork-download="${nextNewEntry}"]`).click();
    await slowStarted;
    await page.evaluate(() => {
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'Spotify fixture' });
      document.dispatchEvent(new CustomEvent('snfx-auth', { detail: { authenticated: false } }));
    });
    await Promise.race([slowClosed, new Promise((_, reject) => setTimeout(() => reject(new Error('Download was not aborted on sign out.')), 5000))]);
    assert.equal(await page.evaluate(() => navigator.mediaSession.metadata.title), 'Spotify fixture');
    assert.equal(await page.evaluate(async ({ bob, id }) => {
      await window.SNFXReaderOffline.setActive(bob);
      return (await window.SNFXReaderOffline.getMedia(bob, 'image', id)).bytes;
    }, { bob: SCOPE_BOB, id: BOB_ENTRY }), 5, 'sign out does not delete another account’s media');
    const urls = await page.evaluate(() => window.fixtureUrls);
    assert.ok(urls.created.length > 0);
    assert.deepEqual(urls.created, urls.revoked);
    await context.close();
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

async function main() {
  await browserCases();
  await routerCases();
  if (process.argv.includes('--headed-ui')) await headedReaderCases();
  console.log('Reader media contracts passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
