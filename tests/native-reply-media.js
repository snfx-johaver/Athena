'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
const { createAgentFabric } = require('../lib/agentFabric');
const { createNativeConversations } = require('../lib/nativeConversations');
const { createChatHistoryRouter } = require('../lib/chatHistoryRouter');
const { artifactMedia, messageMedia, downloadReplyMedia } = require('../lib/nativeReplyMedia');
const renderer = require('../public/js/frost/nativeReplyMedia');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK5sAAAAASUVORK5CYII=', 'base64');
const sessionKey = 'agent:main:media-test';
const runId = crypto.randomUUID();
const artifact = { id: 'native-image', title: 'Dinosaur riding a bike', type: 'image',
  mimeType: 'image/png', sizeBytes: png.length, sessionKey, runId, download: { mode: 'bytes' } };
const inline = { type: 'image', mimeType: 'image/png', data: png.toString('base64') };

class Element {
  constructor(tag, document) { this.tagName = tag; this.ownerDocument = document; this.children = []; this.listeners = {}; }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
}

async function run() {
  const media = artifactMedia([artifact], { sessionKey, runId });
  assert.throws(() => artifactMedia([{ ...artifact, runId: 'foreign' }], { sessionKey, runId }));
  assert.throws(() => artifactMedia([{ ...artifact, sessionKey: 'foreign' }], { sessionKey, runId }));
  assert.throws(() => artifactMedia([{ ...artifact, mimeType: 123 }], { sessionKey, runId }));
  assert.equal(messageMedia({ content: [inline, { type: 'thinking', thinking: 'PRIVATE_REASONING' }] }).length, 1);
  assert.equal(messageMedia({ content: [{ type: 'attachment', attachment: { kind: 'document',
    url: 'file:///private/secrets.html', label: 'File' } }] })[0].status, 'unavailable');
  assert(!JSON.stringify(messageMedia({ content: [inline] })).includes('PRIVATE_REASONING'));
  const raw = { artifact, encoding: 'base64', data: png.toString('base64') };
  assert.deepEqual((await downloadReplyMedia(raw, 'ws://gateway.invalid')).body, png);
  await assert.rejects(downloadReplyMedia({ ...raw, data: 'not-base64' }, 'ws://gateway.invalid'));
  await assert.rejects(downloadReplyMedia({ ...raw, artifact: { ...artifact, sizeBytes: png.length + 1 } },
    'ws://gateway.invalid'));
  const ticket = { artifact, url: '/__openclaw__/artifact-download?ticket=inert-fixture',
    expiresAt: new Date(Date.now() + 60000).toISOString() };
  let fetches = 0;
  const fetchMedia = async (url, options) => {
    fetches++;
    assert.equal(url.origin, 'https://gateway.invalid');
    assert.equal(options.redirect, 'error');
    assert(!options.headers.Authorization, 'Gateway credentials must never be sent to a media URL');
    return new Response(png, { headers: { 'Content-Type': 'image/png' } });
  };
  assert.deepEqual((await downloadReplyMedia(ticket, 'wss://gateway.invalid', { fetch: fetchMedia })).body, png);
  const remote = await downloadReplyMedia({ ...ticket, url: 'https://cdn.invalid/image.png' },
    'wss://gateway.invalid', { fetch: fetchMedia });
  assert.equal(remote.redirectUrl, 'https://cdn.invalid/image.png');
  assert.equal(fetches, 1, 'Remote media must never be fetched by Athena');
  for (const url of ['https://user:password@foreign.invalid/image.png', '/admin/settings', '//foreign.invalid/media/image.png']) {
    await assert.rejects(downloadReplyMedia({ ...ticket, url }, 'wss://gateway.invalid', { fetch: fetchMedia }));
  }
  await assert.rejects(downloadReplyMedia({ ...ticket, expiresAt: '2000-01-01' },
    'wss://gateway.invalid', { fetch: fetchMedia }));
  await assert.rejects(downloadReplyMedia({ ...ticket, url: remote.redirectUrl, expiresAt: '2000-01-01' },
    'wss://gateway.invalid', { fetch: fetchMedia }));
  assert.equal(fetches, 1, 'Rejected tickets must not perform HTTP requests');
  await assert.rejects(downloadReplyMedia(ticket, 'wss://gateway.invalid', {
    fetch: async () => new Response(null, { status: 302, headers: { Location: 'http://foreign.invalid/' } }),
  }));

  const conversationId = crypto.randomUUID();
  let sessionId = 'physical-media-session';
  let replaced = false;
  let remoteDownload = false;
  let modelProvider = 'github-copilot';
  let historyMedia = true;
  const calls = [];
  const service = createNativeConversations({
    repository: { getMetadata: async (owner, id) => owner === 'alice' && id === conversationId ? {
      id, native_session_key: sessionKey, native_agent_id: 'main', native_session_id: 'physical-media-session',
    } : null },
    downloadMedia: async payload => {
      const file = await downloadReplyMedia(payload, 'ws://gateway.invalid');
      if (replaced) sessionId = 'replacement-session';
      return file;
    },
    connect: async () => ({
      methods: ['sessions.describe', 'chat.history', 'artifacts.list', 'artifacts.download'], stop() {},
      request: async (method, params) => {
        calls.push({ method, params });
        if (method === 'sessions.describe') return { session: { agentId: 'main', key: sessionKey,
          sessionId, archived: false, modelProvider } };
        assert.equal(params.sessionKey, sessionKey);
        if (method === 'chat.history') return { sessionKey, sessionId, hasMore: false, messages: [
          { role: 'assistant', content: historyMedia ? [inline] : 'A local text reply',
            __openclaw: { runId, id: 'image-only' } },
        ] };
        assert.equal(params.messageRole, 'assistant');
        if (method === 'artifacts.list') return { artifacts: [artifact] };
        if (method === 'artifacts.download') {
          assert.equal(params.runId, runId);
          assert.equal(params.artifactId, artifact.id);
          return remoteDownload ? { ...ticket, url: remote.redirectUrl } : raw;
        }
        throw new Error('Unexpected native media RPC');
      },
    }),
  });
  const history = await service.get('alice', conversationId);
  assert.equal(history.messages.length, 1, 'Media-only native history must not be filtered out');
  assert.equal(history.messages[0].content, '');
  assert.equal(history.messages[0].metadata.replyMedia[0].artifactId, artifact.id);
  assert.equal(history.messages[0].metadata.nativeConversationId, conversationId);
  modelProvider = 'ollama';
  assert.equal((await service.get('alice', conversationId)).messages[0].metadata.replyMedia[0].artifactId,
    artifact.id, 'Switching to a local model must not hide existing native attachments');
  historyMedia = false;
  const beforeLocalHistory = calls.filter(call => call.method === 'artifacts.list').length;
  const localHistory = await service.get('alice', conversationId);
  assert.equal(localHistory.messages[0].content, 'A local text reply');
  assert.equal(localHistory.messages[0].metadata.replyMedia, undefined);
  assert.equal(calls.filter(call => call.method === 'artifacts.list').length, beforeLocalHistory,
    'Text-only local history must not probe media capabilities or show discovery errors');
  historyMedia = true;
  modelProvider = 'github-copilot';
  const beforeForeign = calls.length;
  await assert.rejects(service.media('bob', conversationId, { artifactId: artifact.id, runId }),
    error => error.status === 404);
  assert.equal(calls.length, beforeForeign, 'Foreign owners must not read native files');
  assert.deepEqual((await service.media('alice', conversationId, { artifactId: artifact.id, runId })).body, png);
  replaced = true;
  await assert.rejects(service.media('alice', conversationId, { artifactId: artifact.id, runId }),
    error => error.status === 409);
  replaced = false;
  sessionId = 'physical-media-session';
  const app = express();
  app.use((req, _res, next) => { req.session = { username: req.headers['x-test-owner'] }; next(); });
  app.use(createChatHistoryRouter({ nativeConversations: service }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = `http://127.0.0.1:${server.address().port}/native-conversations/${conversationId}/media`
      + `?artifactId=${artifact.id}&runId=${runId}`;
    const response = await fetch(url, { headers: { 'x-test-owner': 'alice' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.match(response.headers.get('cache-control'), /private/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png, 'The actual HTTP route delivers complete image bytes');
    assert.equal((await fetch(url, { headers: { 'x-test-owner': 'bob' } })).status, 404);
    remoteDownload = true;
    const redirected = await fetch(url, { headers: { 'x-test-owner': 'alice' }, redirect: 'manual' });
    assert.equal(redirected.status, 302);
    assert.equal(redirected.headers.get('location'), remote.redirectUrl);
    assert.equal(redirected.headers.get('referrer-policy'), 'no-referrer');
    assert.match(redirected.headers.get('cache-control'), /private/);
  } finally { await new Promise(resolve => server.close(resolve)); }

  const doc = { createElement: tag => new Element(tag, doc) };
  const bubble = doc.createElement('div');
  renderer.append(bubble, history.messages[0].metadata);
  const tile = bubble.children[0].children[0];
  assert.equal(tile.children[0].tagName, 'img');
  const url = new URL(tile.children[0].src, 'https://athena.invalid');
  assert.equal(url.pathname, `/api/frost/native-conversations/${conversationId}/media`);
  assert.equal(url.searchParams.get('artifactId'), artifact.id);
  assert.equal(url.searchParams.get('runId'), runId);
  assert(!tile.children[0].src.includes('gateway.invalid'), 'Native tickets stay out of browser markup');
  for (const kind of ['audio', 'video', 'document']) {
    const output = doc.createElement('div');
    renderer.append(output, { replyMedia: [{ ...media[0], kind }], nativeConversationId: conversationId });
    const children = output.children[0].children[0].children;
    if (kind !== 'document') assert.equal(children[0].controls, true);
    assert(children.some(child => child.tagName === 'a'), 'Every deliverable has an open/download link');
  }
  assert.equal(renderer.source({ url: 'javascript:alert(1)' }, {}), null);
  const unavailable = doc.createElement('div');
  renderer.append(unavailable, { replyMedia: [{ kind: 'image', status: 'unavailable', error: 'Generation unavailable' }] });
  assert.equal(unavailable.children[0].children[0].children[0].textContent, 'Generation unavailable');
  const shipped = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8')
    .match(/^      function appendMessage\([^]*?^      \}/m);
  assert(shipped);
  const context = { document: doc, window: { SNFXNativeReplyMedia: renderer,
    SNFXNativeExecutionDetails: { append() {} } },
  messagesEl: doc.createElement('div'), formatMarkdown: value => value, stripAssistantStatusBlocks: value => value };
  vm.runInNewContext(shipped[0], context);
  const shippedBubble = context.appendMessage('assistant', '', history.messages[0].metadata);
  assert.equal(shippedBubble.children[0].children[0].children[0].tagName, 'img',
    'The shipped chat bubble must actually invoke the media renderer');
  for (const entry of [path.join('public', 'index.html'), path.join('public', 'frost', 'index.html')]) {
    const html = fs.readFileSync(path.join(__dirname, '..', entry), 'utf8');
    const mediaScript = html.indexOf('/js/frost/nativeReplyMedia.js?');
    assert(mediaScript > 0 && mediaScript < html.indexOf('/js/app.js?'),
      'Every chat entry point must load its renderer before app.js executes');
  }

  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    const repository = createAgentFabricRepository(db);
    const fabric = createAgentFabric({
      env: { SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' }, repository,
      readConversation: async owner => owner === 'alice' ? { mode: 'agent', provider: 'openclaw' } : null,
      adapters: new Map([['openclaw', {
        admitNativeTurn: async () => ({ ok: true }),
        startNativeTurn: async task => ({ ok: true, protocol: 'openclaw-chat-v1', text: '',
          nativeSubmission: { runId: task.repository_context.nativeAgent.runId, state: 'terminal' },
          replyMedia: media }),
      }]]),
    });
    fabric.setDispatcher({ enqueue: async () => {} });
    const created = await fabric.createTask({ mode: 'native-agent', runtimeId: 'openclaw',
      conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(), objective: 'Create a picture' }, 'alice');
    assert.equal(created.ok, true);
    await fabric.executeTask(created.task.id);
    const persisted = await repository.getTask(created.task.id, 'alice');
    assert.equal(persisted.status, 'completed', 'Image-only replies must not fail the Fabric text guard');
    assert.deepEqual(persisted.repository_context.nativeReplyMedia, media);
    assert.equal(persisted.result_summary, '');
    assert.equal(persisted.repository_context.nativeAgent.runId, created.task.repository_context.nativeAgent.runId);
    const result = (await repository.listArtifacts(created.task.id))[0];
    assert.deepEqual(result.metadata.replyMedia, media, 'The durable artifact retains the output references');
    assert.equal(await repository.getTask(created.task.id, 'bob'), null);
  } finally { await db.close(); }
  console.log('Native reply media: image-only history, durable completion, native downloads, rendering and rejecting controls passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
