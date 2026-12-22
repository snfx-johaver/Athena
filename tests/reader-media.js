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
  createReaderMediaRouter, normalizeShowSettings, extractEpisodeMetadata, parseChapterIndex, parseTranscript,
} = require('../social/readerMedia');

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
    ${socialSchemaSection('READER')}
    CREATE TABLE reader_show_media_settings (
      feed_id UUID PRIMARY KEY REFERENCES reader_feeds(id) ON DELETE CASCADE,
      arrival TEXT NOT NULL DEFAULT 'new' CHECK (arrival IN ('up_next','new','library')),
      play_order TEXT NOT NULL DEFAULT 'newest' CHECK (play_order IN ('newest','oldest')),
      speed REAL NOT NULL DEFAULT 1 CHECK (speed >= 0.5 AND speed <= 3),
      skip_intro INTEGER NOT NULL DEFAULT 0 CHECK (skip_intro BETWEEN 0 AND 600),
      skip_outro INTEGER NOT NULL DEFAULT 0 CHECK (skip_outro BETWEEN 0 AND 600),
      keep_downloads TEXT NOT NULL DEFAULT 'latest2' CHECK (keep_downloads IN ('none','latest2','queue')),
      skip_sponsors BOOLEAN NOT NULL DEFAULT true,
      allow_shorts BOOLEAN NOT NULL DEFAULT false,
      position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
      trim_silence TEXT NOT NULL DEFAULT '' CHECK (trim_silence IN ('','on','off')),
      voice_boost TEXT NOT NULL DEFAULT '' CHECK (voice_boost IN ('','on','off')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`);
  await db.query('INSERT INTO social_users (id, session_username) VALUES ($1, $2), ($3, $4)', [ALICE, 'alice', BOB, 'bob']);
  await db.query(`INSERT INTO reader_feeds (id, user_id, url, title) VALUES
    ($1, $2, 'https://podcast.example/feed.xml', 'Alice show'), ($3, $4, 'https://podcast.example/bob.xml', 'Bob show')`,
  [ALICE_FEED, ALICE, BOB_FEED, BOB]);
  await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title, audio_url) VALUES
    ($1, $2, 'ep-key', 'Episode', 'https://media.example/episode.mp3'),
    ($3, $4, 'bob-key', 'Bob episode', 'https://media.example/bob.mp3')`,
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

async function main() {
  await browserCases();
  await routerCases();
  console.log('Reader media contracts passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
