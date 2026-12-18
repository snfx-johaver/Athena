'use strict';

const { StringDecoder } = require('node:string_decoder');

const MAX_FRAME_CHARS = 1024 * 1024;

function createTerminalValidator() {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let data = [];
  let frameChars = 0;
  let terminal = null;
  let done = false;
  let invalid = null;
  let upstreamError = false;
  let finished = false;

  function dispatch() {
    if (!data.length) return;
    const value = data.join('\n');
    data = [];
    frameChars = 0;
    if (done) {
      invalid = 'data_after_done';
      return;
    }
    if (value === '[DONE]') {
      done = true;
      return;
    }
    let frame;
    try {
      frame = JSON.parse(value);
    } catch {
      invalid = 'invalid_json';
      return;
    }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
      invalid = 'invalid_frame';
      return;
    }
    if (Object.hasOwn(frame, 'error')) upstreamError = true;
    if (frame.snfx && Object.hasOwn(frame.snfx, 'terminalOutcome')) {
      const outcome = frame.snfx.terminalOutcome;
      if (terminal !== null) invalid = 'duplicate_terminal';
      else if (!['success', 'failed'].includes(outcome)) invalid = 'invalid_terminal';
      else terminal = outcome;
    }
  }

  function line(value) {
    if (invalid) return;
    if (value.endsWith('\r')) value = value.slice(0, -1);
    if (value === '') {
      dispatch();
      return;
    }
    if (value.startsWith(':')) return;
    const colon = value.indexOf(':');
    const name = colon < 0 ? value : value.slice(0, colon);
    if (name !== 'data') return;
    let field = colon < 0 ? '' : value.slice(colon + 1);
    if (field.startsWith(' ')) field = field.slice(1);
    frameChars += field.length;
    if (frameChars > MAX_FRAME_CHARS) {
      invalid = 'frame_too_large';
      data = [];
    } else data.push(field);
  }

  function consume(text) {
    if (invalid) return;
    let start = 0;
    let end;
    while ((end = text.indexOf('\n', start)) !== -1) {
      if (pending.length + end - start > MAX_FRAME_CHARS) {
        invalid = 'line_too_large';
        pending = '';
        return;
      }
      line(pending + text.slice(start, end));
      pending = '';
      start = end + 1;
      if (invalid) return;
    }
    pending += text.slice(start);
    if (pending.length > MAX_FRAME_CHARS) {
      invalid = 'line_too_large';
      pending = '';
    }
  }

  return {
    write(chunk) {
      if (finished) throw new Error('Terminal validator already finished');
      consume(decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    },
    finish() {
      if (finished) throw new Error('Terminal validator already finished');
      finished = true;
      consume(decoder.end());
      const reason = invalid || (pending || data.length ? 'truncated_frame'
        : !done ? 'missing_done' : terminal === null ? 'missing_terminal'
          : upstreamError ? 'upstream_error' : terminal === 'failed' ? 'terminal_failed' : null);
      pending = '';
      data = [];
      return {
        outcome: reason === null ? 'success'
          : !invalid && (terminal === 'failed' || upstreamError) ? 'failed' : 'unknown',
        reason,
        terminalOutcome: terminal,
        done,
      };
    },
  };
}

if (require.main === module) {
  const validator = createTerminalValidator();
  process.stdin.on('data', chunk => validator.write(chunk));
  process.stdin.on('end', () => {
    const result = validator.finish();
    const output = result.outcome === 'success' ? process.stdout : process.stderr;
    output.write(JSON.stringify(result) + '\n');
    if (result.outcome !== 'success') process.exitCode = 1;
  });
  process.stdin.on('error', () => {
    process.stderr.write('Terminal input stream failed.\n');
    process.exitCode = 1;
  });
}

module.exports = { createTerminalValidator };
