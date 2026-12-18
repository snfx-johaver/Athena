'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTerminalValidator } = require('../scripts/validate-chat-terminal.cjs');

const terminal = outcome => `data: ${JSON.stringify({ snfx: { terminalOutcome: outcome } })}\n\n`;
const done = 'data: [DONE]\n\n';
const content = 'data: {"choices":[{"delta":{"content":"SYNTHETIC_PRIVATE_SENTINEL"},"finish_reason":null}]}\n\n';

function validate(input, split = false) {
  const parser = createTerminalValidator();
  const bytes = Buffer.from(input);
  if (split) {
    for (const byte of bytes) parser.write(Buffer.from([byte]));
  } else parser.write(bytes);
  return parser.finish();
}

test('accepts one successful outcome followed by DONE without exposing content', () => {
  const result = validate(': keepalive\n\n' + content + terminal('success') + done);
  assert.deepEqual(result, { outcome: 'success', reason: null, terminalOutcome: 'success', done: true });
  assert(!JSON.stringify(result).includes('SYNTHETIC_PRIVATE_SENTINEL'));
});

test('handles byte-split UTF-8 and CRLF frames', () => {
  const stream = (content.replace('SYNTHETIC_PRIVATE_SENTINEL', '\u00e9') + terminal('success') + done)
    .replaceAll('\n', '\r\n');
  assert.equal(validate(stream, true).outcome, 'success');
});

test('rejects explicit failed outcome even with content and DONE', () => {
  assert.equal(validate(content + terminal('failed') + done).outcome, 'failed');
});

test('does not infer success from content, finish reason or DONE', () => {
  assert.equal(validate(content + done).reason, 'missing_terminal');
  assert.equal(validate('data: {"choices":[{"finish_reason":"stop"}]}\n\n' + done).reason, 'missing_terminal');
  assert.equal(validate('').outcome, 'unknown');
});

test('rejects success without DONE and incomplete final frames', () => {
  assert.equal(validate(terminal('success')).reason, 'missing_done');
  assert.equal(validate(terminal('success') + 'data: [DONE]\n').reason, 'truncated_frame');
});

test('rejects duplicate and conflicting outcomes', () => {
  for (const second of ['success', 'failed']) {
    assert.equal(validate(terminal('success') + terminal(second) + done).reason, 'duplicate_terminal');
  }
});

test('rejects an error before a success outcome', () => {
  assert.equal(validate('data: {"error":"SYNTHETIC_PRIVATE_SENTINEL","status":424}\n\n'
    + terminal('success') + done).reason, 'upstream_error');
});

test('rejects malformed, unrecognized and trailing frames', () => {
  assert.equal(validate('data: broken\n\n' + terminal('success') + done).reason, 'invalid_json');
  assert.equal(validate(terminal('pending') + done).reason, 'invalid_terminal');
  assert.equal(validate(terminal('success') + done + content).reason, 'data_after_done');
  assert.equal(validate(terminal('success') + done + done).reason, 'data_after_done');
});

test('bounds line and multiline frame storage', () => {
  assert.equal(validate('data: ' + 'x'.repeat(1024 * 1024 + 1)).reason, 'line_too_large');
  assert.equal(validate(('data: ' + 'x'.repeat(600000) + '\n').repeat(2)).reason, 'frame_too_large');
});

test('CLI exposes only safe metadata and uses nonzero exits for failure or missing terminals', () => {
  for (const [stream, status] of [
    [content + terminal('success') + done, 0],
    [content + terminal('failed') + done, 1],
    [content + done, 1],
    [terminal('success'), 1],
  ]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'validate-chat-terminal.cjs')],
      { input: stream, encoding: 'utf8' });
    assert.equal(result.status, status);
    assert.equal(status === 0 ? result.stderr : result.stdout, '');
    assert(!result.stdout.includes('SYNTHETIC_PRIVATE_SENTINEL'));
    assert(!result.stderr.includes('SYNTHETIC_PRIVATE_SENTINEL'));
    assert(['success', 'failed', 'unknown'].includes(JSON.parse(status === 0 ? result.stdout : result.stderr).outcome));
  }
});

test('real measurement script rejects HTTP-200 failures, missing terminals and curl failure without networking', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-terminal-'));
  const cookie = path.join(directory, 'cookie');
  const calls = path.join(directory, 'calls');
  fs.writeFileSync(cookie, '');
  const command = `
    curl() {
      printf x >> "$CALLS_FILE"
      printf '%s' "$SYNTHETIC_SSE"
      return "$SYNTHETIC_CURL_EXIT"
    }
    export -f curl
    bash --noprofile --norc "$MEASUREMENT_SCRIPT"
  `;
  try {
    for (const [stream, curlExit, expectedStatus, expectedCalls] of [
      [content + terminal('success') + done, '0', 0, 3],
      [content + terminal('failed') + done, '0', 1, 1],
      [content + done, '0', 1, 1],
      [terminal('success'), '0', 1, 1],
      [terminal('success') + done, '22', 22, 1],
    ]) {
      fs.writeFileSync(calls, '');
      const result = spawnSync('bash', ['--noprofile', '--norc', '-c', command], {
        encoding: 'utf8',
        timeout: 15000,
        env: {
          ...process.env,
          ATHENA_SESSION_COOKIE_FILE: cookie,
          ATHENA_CHAT_BASE_URL: 'https://invalid.invalid',
          MEASUREMENT_SCRIPT: path.join(__dirname, '..', 'scripts', 'measure-first-three-chat-turns.sh'),
          CALLS_FILE: calls,
          SYNTHETIC_SSE: stream,
          SYNTHETIC_CURL_EXIT: curlExit,
        },
      });
      assert.ifError(result.error);
      assert.equal(result.status, expectedStatus, result.stderr);
      if (expectedStatus !== 0) assert.equal(result.stdout, '');
      assert.equal(fs.readFileSync(calls, 'utf8').length, expectedCalls);
      assert(!result.stdout.includes('SYNTHETIC_PRIVATE_SENTINEL'));
      assert(!result.stderr.includes('SYNTHETIC_PRIVATE_SENTINEL'));
    }
  } finally {
    fs.rmSync(calls, { force: true });
    fs.rmSync(cookie, { force: true });
    fs.rmdirSync(directory);
  }
});
