'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { discoverSource } = require('../social/readerDiscovery');
const { parseFeed, createReaderRouter, openPublicResource } = require('../social/reader');

async function main() {
  const rss = '<rss><channel><title>News</title></channel></rss>';
  const routes = new Map([
    ['https://site.example/start', { url: 'https://site.example/news/index', body:
      '<html><head><link rel="alternate" type="application/rss+xml" href="../feed.xml"></head></html>' }],
    ['https://site.example/feed.xml', { url: 'https://feeds.example/final.xml', body: rss }],
    ['https://www.reddit.com/r/node/.rss', { body: rss }],
    ['https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv', { body: rss }],
  ]);
  const calls = [];
  const opener = async url => {
    calls.push(url);
    const item = routes.get(url);
    if (!item) return { url, response: new Response('missing', { status: 404 }), close: async () => {} };
    return { url: item.url || url, response: new Response(item.body), close: async () => {} };
  };
  const options = { opener, parseFeed };
  assert.deepEqual((await discoverSource('https://site.example/start', options)).feeds,
    [{ url: 'https://feeds.example/final.xml', title: 'News', kind: 'article' }]);
  assert.deepEqual(calls, ['https://site.example/start', 'https://site.example/feed.xml']);
  assert.equal((await discoverSource('https://www.reddit.com/r/node', options)).feeds[0].title, 'News');
  assert.equal((await discoverSource('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv', options)).feeds[0].kind, 'youtube');
  routes.set('https://www.youtube.com/@creator', { body: '<meta itemprop="channelId" content="UCabcdefghijklmnopqrstuv">' });
  assert.equal((await discoverSource('https://www.youtube.com/@creator', options)).feeds[0].kind, 'youtube');
  routes.set('https://www.youtube.com/playlist?list=123', { body: '<meta itemprop="channelId" content="UCabcdefghijklmnopqrstuv">' });
  await assert.rejects(discoverSource('https://www.youtube.com/playlist?list=123', options), /No accessible/);
  routes.set('https://www.youtube.com/feeds/videos.xml?playlist_id=PLabcdefghijk', { body: rss });
  assert.deepEqual((await discoverSource('https://www.youtube.com/playlist?list=PLabcdefghijk', options)).feeds,
    [{ url: 'https://www.youtube.com/feeds/videos.xml?playlist_id=PLabcdefghijk', title: 'News', kind: 'youtube' }]);
  assert.equal(calls.at(-1), 'https://www.youtube.com/feeds/videos.xml?playlist_id=PLabcdefghijk');
  await assert.rejects(discoverSource('https://www.youtube.com/playlist?list=PLabcdefghijk%26extra', options), /HTTP 404/);
  routes.set('https://site.example/json', { body: JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'JSON', items: [] }) });
  assert.equal((await discoverSource('https://site.example/json', options)).feeds[0].title, 'JSON');
  routes.set('https://site.example/atom', { body: '<feed><title>Atom</title></feed>' });
  assert.equal((await discoverSource('https://site.example/atom', options)).feeds[0].title, 'Atom');
  routes.set('https://site.example/empty', { body: '<html><body>No feed</body></html>' });
  await assert.rejects(discoverSource('https://site.example/empty', options), /No accessible/);
  await assert.rejects(discoverSource('https://site.example/failure', {
    opener: async () => { throw new Error('DNS unavailable'); }, parseFeed,
  }), /publisher could not be reached/);
  routes.set('https://site.example/bad', { body: '<link rel="alternate" type="application/rss+xml" href="http://127.0.0.1/feed">' });
  const checked = async url => {
    if (url.startsWith('http://127.0.0.1')) throw Object.assign(new Error('private'), { status: 400 });
    return opener(url);
  };
  await assert.rejects(discoverSource('https://site.example/bad', { opener: checked, parseFeed }), /No accessible/);
  routes.set('https://site.example/large', { body: 'x'.repeat(2 * 1024 * 1024 + 1) });
  await assert.rejects(discoverSource('https://site.example/large', options), /too large/);
  let requests = 0;
  const guarded = (url, opts) => openPublicResource(url, { ...opts,
    resolve: async host => [{ address: host === 'site.example' ? '8.8.8.8' : '127.0.0.1', family: 4 }],
    fetchImpl: async () => { requests++; return new Response(null, { status: 302, headers: { location: 'http://private.example/feed' } }); },
  });
  await assert.rejects(discoverSource('https://site.example/start', { opener: guarded, parseFeed }), /public/);
  assert.equal(requests, 1, 'redirect must be checked before connecting');

  const app = express();
  app.use(express.json());
  app.use('/reader', createReaderRouter({ getPool: () => { throw new Error('preview wrote to database'); },
    getUser: async () => ({ id: 'owner' }), resourceOpener: opener }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/reader/discover`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://site.example/start' }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).feeds[0].url, 'https://feeds.example/final.xml');
  } finally { await new Promise(resolve => server.close(resolve)); }
  console.log('Reader discovery tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
