'use strict';

const assert = require('assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const adapter = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-xtts.mjs');
const oversizedAudio = Buffer.alloc(25 * 1024 * 1024 + 1);

function runAdapter(url, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [adapter], {
      env: {
        ...process.env,
        SNFX_XTTS_URL: url,
        SNFX_XTTS_MODEL: 'tts-1',
        SNFX_XTTS_VOICE: 'frost',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('close', (code) => resolve({
      code,
      stdout: Buffer.concat(stdout),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }));
    child.stdin.end(input);
  });
}

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    return await run(`http://127.0.0.1:${server.address().port}/v1`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  let requestBody;
  const audio = Buffer.from('RIFF0000WAVEfixture-audio');
  const success = await withServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      requestBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': String(audio.length),
      });
      res.end(audio);
    });
  }, (url) => runAdapter(url, 'Speak this sentence.'));

  assert.strictEqual(success.code, 0);
  assert.deepStrictEqual(success.stdout, audio);
  assert.deepStrictEqual(requestBody, {
    model: 'tts-1',
    input: 'Speak this sentence.',
    voice: 'frost',
    response_format: 'wav',
  });

  const invalid = await withServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  }, (url) => runAdapter(url, 'This must fail.'));
  assert.notStrictEqual(invalid.code, 0);
  assert.match(invalid.stderr, /non-audio content type/);
  assert.strictEqual(invalid.stdout.length, 0);

  const oversized = await withServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'audio/wav' });
    res.end(oversizedAudio);
  }, (url) => runAdapter(url, 'This response must be bounded.'));
  assert.notStrictEqual(oversized.code, 0);
  assert.match(oversized.stderr, /response exceeds/);
  assert.strictEqual(oversized.stdout.length, 0);

  const empty = await runAdapter('http://127.0.0.1:1/v1', '   ');
  assert.notStrictEqual(empty.code, 0);
  assert.match(empty.stderr, /input is empty/);

  console.log('OpenClaw local voice adapter: 4 checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
