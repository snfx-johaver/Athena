'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { once } = require('events');
const { bindClientAbandonment } = require('../lib/clientAbandonment');

async function listen(handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function closeServer(server) {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function normalCompletion() {
  let aborted = null;
  const server = await listen(async (req, res) => {
    req.resume();
    await once(req, 'end');
    const controller = new AbortController();
    const unbind = bindClientAbandonment(req, res, controller);
    await new Promise((resolve) => setTimeout(resolve, 30));
    aborted = controller.signal.aborted;
    res.end('ok');
    unbind();
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`, {
      method: 'POST',
      body: 'complete body',
    });
    assert.strictEqual(await response.text(), 'ok');
    assert.strictEqual(aborted, false,
      'normal request-body completion must not cancel a live OpenClaw turn');
  } finally {
    await closeServer(server);
  }
}

async function genuineAbandonment() {
  let bound;
  const ready = new Promise((resolve) => { bound = resolve; });
  let observedAbort;
  const server = await listen(async (req, res) => {
    req.resume();
    await once(req, 'end');
    const controller = new AbortController();
    const unbind = bindClientAbandonment(req, res, controller);
    bound();
    await once(controller.signal, 'abort');
    observedAbort = controller.signal.aborted;
    unbind();
  });

  try {
    const request = http.request({
      host: '127.0.0.1',
      port: server.address().port,
      method: 'POST',
    });
    request.on('error', () => {});
    request.end('complete body');
    await ready;
    request.destroy();
    for (let attempt = 0; attempt < 20 && !observedAbort; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.strictEqual(observedAbort, true,
      'a response socket abandoned before writableEnded must cancel the turn');
  } finally {
    await closeServer(server);
  }
}

async function main() {
  await normalCompletion();
  await genuineAbandonment();
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const chatRoute = serverSource.slice(
    serverSource.indexOf("app.post('/api/ai/chat'"),
    serverSource.indexOf("app.post('/api/ai/transcribe'"),
  );
  const relaySource = fs.readFileSync(path.join(__dirname, '..', 'lib', 'aiStreamRelay.js'), 'utf8');
  assert.match(chatRoute, /const unbindClientAbandonment = bindClientAbandonment\(req, res, abort\)/);
  assert.match(chatRoute, /if \(abort\.signal\.aborted \|\| res\.destroyed\) return/);
  assert.doesNotMatch(chatRoute, /req\.on\('close'/,
    'normal request-body completion must never cancel a chat provider or MCP turn');
  assert.match(chatRoute, /const chatRequestAbort = new AbortController\(\)/);
  assert.match(chatRoute, /bindClientAbandonment\(req, res, chatRequestAbort\)/);
  assert.match(chatRoute, /const chatRequestSignal = AbortSignal\.any\(/);
  assert.strictEqual(
    (chatRoute.match(/signal: chatRequestSignal/g) || []).length,
    7,
    'direct provider fetches, relays and the native UniFi turn must share the request-scoped abort deadline',
  );
  assert.match(chatRoute, /runUnifiTurn\(\{[^]*?signal: chatRequestSignal/);
  assert.match(relaySource, /while \(!isCancelled\(\)/);
  assert.match(relaySource, /signal\.addEventListener\('abort', cancelReader/);
  assert.match(relaySource, /await reader\.cancel\(\)/,
    'the shared relay must cancel the upstream reader after abandonment');
  console.log('Client abandonment lifecycle: 2 real HTTP checks and chat route wiring passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
