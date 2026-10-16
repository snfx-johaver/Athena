'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const zlib = require('zlib');
const { once } = require('events');
const { execFileSync } = require('child_process');
const express = require('express');
const compression = require('compression');

const root = path.join(__dirname, '..');
const source = process.env.SSE_COMPRESSION_REF
  ? execFileSync('git', ['show', `${process.env.SSE_COMPRESSION_REF}:server.js`],
    { cwd: root, encoding: 'utf8' })
  : fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const start = source.indexOf('app.use(compression(');
const end = source.indexOf('\n// ---- HELPERS ----', start);
assert.ok(start >= 0 && end > start, 'actual compression middleware must be extractable');
const app = express();
vm.runInNewContext(source.slice(start, end), { app, compression });

const frame = 'data: {"snfx":{"requestPath":{"toolNodeIds":["media-tool"]}}}\n\n';
const body = 'ordinary compressible response '.repeat(200);
let releaseStream = null;
let streamEnded = false;

app.get('/stream', (req, res) => {
  res.setHeader('Content-Type', req.query.type || 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.write(frame);
  releaseStream = () => {
    streamEnded = true;
    if (!res.destroyed) res.end('data: [DONE]\n\n');
  };
});
app.get('/ordinary', (req, res) => {
  res.setHeader('Content-Type', req.query.type || 'application/json');
  if (req.query.optOut) res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.end(body);
});
app.get('/failure', (_req, res) => res.status(502).json({ error: 'offline fixture unavailable' }));

async function streamCase(server, encoding, type) {
  let response;
  let timer;
  let request;
  streamEnded = false;
  releaseStream = null;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(
        `first SSE frame withheld until end (${encoding}, ${type})`)), 1000);
      request = http.get({
        host: '127.0.0.1', port: server.address().port,
        path: '/stream?type=' + encodeURIComponent(type),
        headers: { 'Accept-Encoding': encoding },
      }, incoming => {
        response = incoming;
        try {
          assert.strictEqual(incoming.statusCode, 200);
          assert.strictEqual(incoming.headers['content-encoding'], undefined);
        } catch (error) { reject(error); }
        let received = '';
        incoming.on('data', chunk => {
          received += chunk.toString();
          if (!received.includes(frame)) return;
          try {
            assert.strictEqual(streamEnded, false, 'first frame must arrive before held end');
            resolve();
          } catch (error) { reject(error); }
        });
        incoming.on('error', reject);
      });
      request.on('error', reject);
    });
  } finally {
    clearTimeout(timer);
    releaseStream?.();
    response?.destroy();
    request?.destroy();
  }
}

async function ordinaryCase(server, type, optOut, compressible = true) {
  await new Promise((resolve, reject) => {
    const request = http.get({
      host: '127.0.0.1', port: server.address().port,
      path: '/ordinary?type=' + encodeURIComponent(type) + (optOut ? '&optOut=1' : ''),
      headers: { 'Accept-Encoding': 'gzip, br' },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        try {
          assert.strictEqual(response.statusCode, 200);
          const compressed = !optOut && compressible;
          assert.strictEqual(response.headers['content-encoding'], compressed ? 'br' : undefined);
          const bytes = Buffer.concat(chunks);
          assert.strictEqual((compressed ? zlib.brotliDecompressSync(bytes) : bytes).toString(), body);
          resolve();
        } catch (error) { reject(error); }
      });
    });
    request.setTimeout(2000, () => request.destroy(new Error('ordinary response stalled')));
    request.on('error', reject);
  });
}

async function main() {
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let passed = 0;
  let failed = 0;
  async function check(name, fn) {
    try { await fn(); passed++; console.log('  ok ' + name); }
    catch (error) { failed++; console.error('  FAIL ' + name + '\n' + error.stack); }
  }
  try {
    for (const encoding of ['identity', 'gzip', 'br', 'gzip, br']) {
      await check('SSE first frame arrives before held end: ' + encoding,
        () => streamCase(server, encoding, 'text/event-stream'));
    }
    for (const type of ['text/event-stream; charset=utf-8', 'Text/Event-Stream; Charset=UTF-8']) {
      await check('SSE MIME parameters/casing: ' + type,
        () => streamCase(server, 'gzip, br', type));
    }
    for (const type of ['application/json', 'text/plain', 'text/event-stream-not-sse']) {
      await check('ordinary type retains compression: ' + type,
        () => ordinaryCase(server, type, false));
    }
    await check('existing no-transform opt-out remains honored',
      () => ordinaryCase(server, 'text/plain', true));
    await check('noncompressible types retain the default filter decision',
      () => ordinaryCase(server, 'image/png', false, false));
    await check('pre-stream failure retains JSON HTTP error status', async () => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/failure`, {
        signal: AbortSignal.timeout(2000),
      });
      assert.strictEqual(response.status, 502);
      assert.match(response.headers.get('content-type'), /^application\/json/);
      assert.strictEqual((await response.json()).error, 'offline fixture unavailable');
    });
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
