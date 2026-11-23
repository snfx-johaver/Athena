'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const { SocialWs } = require('../social/ws');

const originalOrigins = process.env.ALLOWED_ORIGINS;
let server;
let socialWs;
let alice;
let bob;

function waitFor(predicate, timeout = 2000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeout) return reject(new Error('Timed out waiting for socket event'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

function connect(port, username, messages) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/social/ws`, {
    headers: {
      Origin: `http://localhost:${port}`,
      Cookie: `user=${username}`,
    },
  });
  ws.on('message', data => messages.push(JSON.parse(String(data))));
  return ws;
}

(async () => {
  console.log('\nsocial WebSocket account isolation\n' + '\u2500'.repeat(52));

  const indexSource = fs.readFileSync(path.join(__dirname, '..', 'social', 'index.js'), 'utf8');
  assert.match(indexSource, /getOrCreateSocialUser\(username\)/);
  assert.match(indexSource, /return user\.id/);
  console.log('  \u2713 production wiring resolves sessions to social_users.id');

  server = http.createServer();
  socialWs = new SocialWs();
  const identities = new Map([['alice', 'user-a'], ['bob', 'user-b']]);
  const sessionParser = (req, _res, next) => {
    const username = /(?:^|;\s*)user=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    req.session = {
      authenticated: true,
      username,
      createdAt: Date.now(),
    };
    next();
  };
  socialWs.init(server, sessionParser, async username => identities.get(username));

  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  process.env.ALLOWED_ORIGINS = `http://localhost:${port}`;

  const aliceMessages = [];
  const bobMessages = [];
  alice = connect(port, 'alice', aliceMessages);
  bob = connect(port, 'bob', bobMessages);
  await waitFor(() => aliceMessages.some(m => m.event === 'connected')
    && bobMessages.some(m => m.event === 'connected'));

  socialWs.emit('user-a', 'post_scheduled', { postId: 'alice-post' });
  await waitFor(() => aliceMessages.some(m => m.event === 'post_scheduled'));
  await new Promise(resolve => setTimeout(resolve, 50));

  const aliceEvents = aliceMessages.filter(m => m.event === 'post_scheduled');
  const bobEvents = bobMessages.filter(m => m.event === 'post_scheduled');
  assert.deepStrictEqual(aliceEvents, [
    { event: 'post_scheduled', data: { postId: 'alice-post' } },
  ]);
  assert.deepStrictEqual(bobEvents, []);
  console.log('  \u2713 an event for user-a reaches only user-a sockets');

  socialWs.emit('missing-user', 'post_failed', { postId: 'nobody' });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.strictEqual(aliceMessages.some(m => m.data?.postId === 'nobody'), false);
  assert.strictEqual(bobMessages.some(m => m.data?.postId === 'nobody'), false);
  console.log('  \u2713 an unknown canonical user id broadcasts to nobody');

  assert.deepStrictEqual([...socialWs.clients.keys()].sort(), ['user-a', 'user-b']);
  console.log('  \u2713 connection buckets use canonical database user ids');

  await socialWs.stop();
  assert.strictEqual(server.listenerCount('upgrade'), 0);
  assert.strictEqual(socialWs.clients.size, 0);
  socialWs.init(server, sessionParser, async username => identities.get(username));
  assert.strictEqual(server.listenerCount('upgrade'), 1);
  await socialWs.stop();
  assert.strictEqual(server.listenerCount('upgrade'), 0);
  console.log('  \u2713 disable closes sockets and removes listeners; re-enable registers exactly once');

  console.log('\n5 checks passed');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
}).finally(async () => {
  const sockets = [alice, bob].filter(Boolean);
  await Promise.all(sockets.map(ws => new Promise(resolve => {
    if (ws.readyState === WebSocket.CLOSED) return resolve();
    ws.once('close', resolve);
    ws.close();
  })));
  if (socialWs?.wss) await new Promise(resolve => socialWs.wss.close(resolve));
  if (server) await new Promise(resolve => server.close(resolve));
  if (originalOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
  else process.env.ALLOWED_ORIGINS = originalOrigins;
});
