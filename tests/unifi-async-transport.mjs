import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createJsonTransport } from '../integrations/openclaw/snfx-unifi/client.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-unifi-async-'));
const key = path.join(dir, 'key.pem');
const cert = path.join(dir, 'cert.pem');
let server;
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-days', '1'], { stdio: 'pipe' });
  let requests = 0, httpBytes = 0;
  const connections = [];
  server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (_req, res) => {
    requests++;
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  });
  server.on('secureConnection', socket => {
    socket.on('data', bytes => { httpBytes += bytes.length; });
  });
  server.on('connection', socket => {
    connections.push(new Promise(resolve => socket.once('close', resolve)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const transport = createJsonTransport({ origin: `https://127.0.0.1:${server.address().port}`,
    fingerprint: new X509Certificate(fs.readFileSync(cert)).fingerprint256 });
  let checks = 0;
  const allow = async () => { checks++; await new Promise(resolve => setImmediate(resolve)); };
  let effects = 0;
  const withSend = async action => {
    checks++;
    await new Promise(resolve => setImmediate(resolve));
    effects++;
    action();
  };
  await transport('PUT', '/fixture', { body: { enabled: false }, beforeSend: allow, withSend });
  await Promise.all(connections);
  assert.equal(checks, 2);
  assert.equal(effects, 1);
  assert.equal(requests, 1);
  assert(httpBytes > 0, 'the byte observer must detect an admitted request');
  const admittedBytes = httpBytes;
  checks = 0;
  await assert.rejects(transport('PUT', '/fixture', { body: { enabled: false }, beforeSend: allow, withSend: async () => {
    checks++;
    await new Promise(resolve => setImmediate(resolve));
    throw new Error('revoked after TLS setup');
  } }), /transport_failed/);
  await Promise.all(connections);
  assert.equal(checks, 2);
  assert.equal(requests, 1, 'async revocation must prevent HTTP bytes');
  assert.equal(httpBytes, admittedBytes, 'revocation must prevent even partial HTTP headers');
  await assert.rejects(transport('PUT', '/fixture', { body: { enabled: false }, withSend: async () => {} }),
    /transport_failed/, 'a guard that never initiates the send must fail closed');
  await Promise.all(connections);
  assert.equal(requests, 1);
  assert.equal(httpBytes, admittedBytes, 'an unconsumed authority callback must send no HTTP bytes');
  console.log('PASS actual pinned TLS transport awaits async authority before sending bytes');
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  fs.rmSync(key, { force: true });
  fs.rmSync(cert, { force: true });
  fs.rmdirSync(dir);
}
