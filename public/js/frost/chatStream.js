'use strict';
(function () {

function streamError(message, details) {
  const error = new Error(message);
  if (details && details.reason) error.reason = details.reason;
  if (details && details.provider) error.provider = details.provider;
  if (details && Number.isInteger(details.status)) error.status = details.status;
  return error;
}

function createChatStreamParser(options) {
  const opts = options || {};
  if (typeof opts.onDelta !== 'function') {
    throw new TypeError('createChatStreamParser requires an onDelta function');
  }

  const decoder = new TextDecoder();
  let pending = '';
  let done = false;
  let sawContent = false;

  function consumeLine(rawLine) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trimStart();
    if (!data) return;
    if (data === '[DONE]') {
      done = true;
      return;
    }

    let event;
    try {
      event = JSON.parse(data);
    } catch {
      throw streamError('Chat returned a malformed stream event', {
        reason: 'malformed_stream',
      });
    }

    if (event && event.error) {
      const message = typeof event.error === 'string'
        ? event.error
        : event.error.message || 'Chat stream failed';
      throw streamError(message, {
        reason: event.reason || event.error.reason,
        provider: event.provider || event.error.provider,
        status: event.status || event.error.status,
      });
    }
    if (event && event.snfx && typeof opts.onMetadata === 'function') {
      opts.onMetadata(event.snfx);
      return;
    }

    const choice = event && event.choices && event.choices[0];
    if (choice && choice.finish_reason != null && typeof opts.onOllamaTimings === 'function'
        && (Number.isFinite(event.load_duration) || Number.isFinite(event.prompt_eval_duration))) {
      try {
        opts.onOllamaTimings({
          load_duration: Number.isFinite(event.load_duration) && event.load_duration >= 0
            ? event.load_duration : 'unavailable',
          prompt_eval_duration: Number.isFinite(event.prompt_eval_duration) && event.prompt_eval_duration >= 0
            ? event.prompt_eval_duration : 'unavailable',
        });
      } catch { /* telemetry must not affect the stream */ }
    }

    const content = event
      && event.choices
      && event.choices[0]
      && event.choices[0].delta
      && event.choices[0].delta.content;
    if (typeof content === 'string' && content) {
      if (content.trim()) sawContent = true;
      opts.onDelta(content, {
        buffered: event.snfxBuffered === true,
        modelDelta: event.snfxModelDelta === true,
      });
    }
  }

  function drainCompleteLines() {
    let newline = pending.indexOf('\n');
    while (newline !== -1) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      consumeLine(line);
      newline = pending.indexOf('\n');
    }
  }

  return {
    push(value) {
      if (done || value == null) return;
      pending += typeof value === 'string'
        ? value
        : decoder.decode(value, { stream: true });
      drainCompleteLines();
    },

    finish() {
      if (!done) {
        pending += decoder.decode();
        drainCompleteLines();
        if (pending) consumeLine(pending);
        pending = '';
      }
      if (!done) {
        throw streamError('Chat stream ended before completion', {
          reason: 'incomplete_stream',
          provider: opts.provider,
        });
      }
      if (!sawContent) {
        throw streamError('Chat returned an empty response', {
          reason: 'empty_response',
          provider: opts.provider,
        });
      }
    },

    get done() { return done; },
  };
}

const api = { createChatStreamParser };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostChatStream = api;
}
})();
