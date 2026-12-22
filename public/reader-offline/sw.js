'use strict';
const CACHE = 'athena-reader-offline-static-v8';
const ASSETS = ['/reader-offline/index.html', '/reader-offline/offline.css?v=2',
  '/reader-offline/offline.js?v=5', '/reader-offline/storage.js?v=5',
  '/js/social-reader-flow.js?v=1', '/js/social-reader-book-content.js?v=2'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS.map(url =>
    new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('athena-reader-offline-static-') && key !== CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !ASSETS.includes(url.pathname + url.search)) return;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(event.request)).then(response => response || fetch(event.request)));
});
