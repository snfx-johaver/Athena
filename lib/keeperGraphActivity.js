'use strict';

const { KeeperError } = require('./keeperKnowledge');
const http = require('node:http');
const path = require('node:path');
const { lstat } = require('node:fs/promises');

function activityPaused(message) {
  const error = new KeeperError(message, 409);
  error.code = 'GRAPH_REBUILD_PAUSED';
  return error;
}

async function socketSnapshot(socketPath, timeoutMs) {
  if (typeof process.getuid !== 'function') throw activityPaused('OS-authenticated activity socket requires Unix');
  const [directory, socket] = await Promise.all([lstat(path.dirname(socketPath)), lstat(socketPath)]);
  if (!directory.isDirectory() || !socket.isSocket() || directory.uid !== process.getuid()
      || socket.uid !== process.getuid() || (directory.mode & 0o777) !== 0o700 || (socket.mode & 0o777) !== 0o600) {
    throw activityPaused('Activity socket ownership or permissions are unsafe');
  }
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, path: '/api/frost/activity', method: 'GET', agent: false,
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 4096) response.destroy(activityPaused('Activity snapshot exceeds its bound'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({
        ok: response.statusCode === 200,
        headers: new Headers({ 'Content-Type': response.headers['content-type'] || '' }),
        json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }));
    });
    request.on('error', reject);
    request.end();
  });
}

function createGraphActivityPoller({ url, socketPath, headers, fetchImpl = fetch, pollIntervalMs = 1000,
  timeoutMs = 2000, timers = globalThis }) {
  if (socketPath && (url || !path.isAbsolute(socketPath))) {
    throw new KeeperError('Graph activity requires one absolute private socket path or loopback URL');
  }
  const endpoint = socketPath ? null : new URL(url);
  if (endpoint && (!['http:', 'https:'].includes(endpoint.protocol)
      || !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
      || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || typeof headers !== 'function')) {
    throw new KeeperError('Graph activity requires a loopback URL and private authentication injection');
  }
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 100
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) {
    throw new KeeperError('Invalid graph activity polling bounds');
  }
  const listeners = new Set();
  let pending = null, timer = null;
  async function read() {
    try {
      const requestHeaders = new Headers(socketPath ? {} : await headers());
      if (!socketPath && !requestHeaders.get('Authorization') && !requestHeaders.get('Cookie')) {
        throw activityPaused('Graph activity authentication is unavailable');
      }
      requestHeaders.set('Accept', 'application/json');
      const response = socketPath ? await socketSnapshot(socketPath, timeoutMs)
        : await fetchImpl(endpoint, { method: 'GET', headers: requestHeaders,
          redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') || '')) {
        throw activityPaused('Graph activity endpoint is unavailable or unauthenticated');
      }
      const state = await response.json();
      if (!state || typeof state !== 'object' || Array.isArray(state)
          || ['chat', 'voice', 'agent'].some(key => typeof state[key] !== 'boolean')
          || state.idleSinceMs !== null && (!Number.isFinite(state.idleSinceMs) || state.idleSinceMs < 0)
          || !state.chat && !state.voice && !state.agent && state.idleSinceMs === null) {
        throw activityPaused('Graph activity is unknown or malformed');
      }
      return { chat: state.chat, voice: state.voice, agent: state.agent };
    } catch (error) {
      if (error.code === 'GRAPH_REBUILD_PAUSED') throw error;
      throw activityPaused('Graph activity request failed; graph work is paused');
    }
  }
  function snapshot() {
    if (!pending) pending = read().finally(() => { pending = null; });
    return pending;
  }
  function subscribe(listener) {
    if (typeof listener !== 'function') throw new KeeperError('Graph activity listener is required');
    listeners.add(listener);
    if (timer === null) {
      timer = timers.setInterval(() => {
        void snapshot().then(state => {
          for (const notify of listeners) notify(state);
        }, error => {
          for (const notify of listeners) notify(null, error);
        });
      }, pollIntervalMs);
      timer.unref?.();
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size && timer !== null) {
        timers.clearInterval(timer);
        timer = null;
      }
    };
  }
  return { snapshot, subscribe };
}

module.exports = { createGraphActivityPoller };
