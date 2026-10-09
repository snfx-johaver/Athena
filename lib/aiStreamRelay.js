'use strict';

function contentChunk(content) {
  return `data: ${JSON.stringify({
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  })}\n\n`;
}

function stopChunk() {
  return `data: ${JSON.stringify({
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  })}\n\n`;
}

function failureChunk(provider, reason, message) {
  return `data: ${JSON.stringify({
    error: { message, reason, provider },
    reason,
    provider,
  })}\n\n`;
}

async function writeChunk(destination, chunk, isCancelled, signal) {
  if (isCancelled()) return false;
  if (destination.write(chunk) !== false) return !isCancelled();
  await new Promise((resolve) => {
    const finish = () => {
      destination.removeListener('drain', finish);
      destination.removeListener('close', finish);
      destination.removeListener('error', finish);
      if (signal) signal.removeEventListener('abort', finish);
      resolve();
    };
    destination.once('drain', finish);
    destination.once('close', finish);
    destination.once('error', finish);
    if (signal) {
      if (signal.aborted) finish();
      else signal.addEventListener('abort', finish, { once: true });
    }
  });
  return !isCancelled() && !(signal && signal.aborted);
}

function eventPayload(frame) {
  const lines = String(frame).split(/\r?\n/);
  const data = [];
  for (const line of lines) {
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  return data.length ? data.join('\n') : null;
}

function readVisibleContent(event, sawVisibleContent) {
  const choice = event && Array.isArray(event.choices) ? event.choices[0] : null;
  if (!choice) return null;
  if (choice.delta && typeof choice.delta.content === 'string') {
    return { content: choice.delta.content, alternate: false };
  }
  if (!sawVisibleContent && choice.message && typeof choice.message.content === 'string') {
    return { content: choice.message.content, alternate: true };
  }
  return null;
}

function readFailureReason(error, serviceName) {
  if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return {
      reason: 'timeout',
      message: `${serviceName} stream timed out`,
    };
  }
  return {
    reason: 'upstream_error',
    message: `${serviceName} stream failed`,
  };
}

function createCompletionState() {
  return {
    contentSeen: false,
    terminalSeen: false,
    error: null,
  };
}

function isTimeoutError(error) {
  return Boolean(error && error.name === 'TimeoutError');
}

function openAiPayload(payload, state) {
  if (payload === '[DONE]') {
    return {
      terminal: true,
      chunks: ['data: [DONE]\n\n'],
    };
  }

  let event;
  try {
    event = JSON.parse(payload);
  } catch {
    return {
      error: {
        reason: 'malformed_stream',
        message: 'returned a malformed stream event',
      },
    };
  }
  if (event && event.error) {
    return {
      error: {
        reason: 'upstream_error',
        message: 'reported a stream failure',
      },
    };
  }

  const visible = readVisibleContent(event, state.contentSeen);
  if (visible) {
    return {
      content: visible.content,
      chunks: [visible.alternate ? contentChunk(visible.content) : `data: ${payload}\n\n`],
    };
  }
  return { chunks: [`data: ${payload}\n\n`] };
}

function anthropicPayload(payload) {
  let event;
  try {
    event = JSON.parse(payload);
  } catch {
    return {
      error: {
        reason: 'malformed_stream',
        message: 'returned a malformed stream event',
      },
    };
  }
  if (event && event.type === 'error') {
    return {
      error: {
        reason: 'upstream_error',
        message: 'reported a stream failure',
      },
    };
  }
  if (event && event.type === 'message_stop') {
    return {
      terminal: true,
      chunks: [stopChunk(), 'data: [DONE]\n\n'],
    };
  }
  if (event && event.type === 'content_block_delta'
      && event.delta && typeof event.delta.text === 'string') {
    return {
      content: event.delta.text,
      chunks: [contentChunk(event.delta.text)],
    };
  }
  if (event && event.type === 'content_block_start'
      && event.content_block && event.content_block.type === 'text'
      && typeof event.content_block.text === 'string'
      && event.content_block.text) {
    return {
      content: event.content_block.text,
      chunks: [contentChunk(event.content_block.text)],
    };
  }
  return { chunks: [] };
}

async function relaySemanticStream(options) {
  const {
    body,
    destination,
    provider,
    serviceName,
    parsePayload,
    signal,
    isCancelled = () => false,
  } = options || {};
  if (!body || typeof body.getReader !== 'function') {
    throw new TypeError('relaySemanticStream requires a readable response body');
  }
  if (!destination || typeof destination.write !== 'function') {
    throw new TypeError('relaySemanticStream requires a writable destination');
  }
  if (!provider || !serviceName || typeof parsePayload !== 'function') {
    throw new TypeError('relaySemanticStream requires provider, serviceName and parsePayload');
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let outputBlocked = false;
  const state = createCompletionState();
  const cancelReader = () => {
    Promise.resolve(reader.cancel()).catch(() => {});
  };
  if (signal) {
    if (signal.aborted) cancelReader();
    else signal.addEventListener('abort', cancelReader, { once: true });
  }

  const fail = async (reason, message) => {
    state.error = { reason, message };
    if (isCancelled() || outputBlocked) return;
    if (!await writeChunk(destination, failureChunk(provider, reason, message), isCancelled, signal)) {
      outputBlocked = true;
      return;
    }
    if (!await writeChunk(destination, 'data: [DONE]\n\n', isCancelled, signal)) {
      outputBlocked = true;
    }
  };

  const consume = async (frame) => {
    const payload = eventPayload(frame);
    if (payload === null || state.error || state.terminalSeen) return;
    const result = parsePayload(payload, state);
    if (result.error) {
      await fail(result.error.reason, `${serviceName} ${result.error.message}`);
      return;
    }
    if (typeof result.content === 'string' && result.content.trim()) {
      state.contentSeen = true;
    }
    if (result.terminal) {
      state.terminalSeen = true;
      if (!state.contentSeen) {
        await fail('empty_response', `${serviceName} returned an empty response`);
        return;
      }
    }
    for (const chunk of result.chunks || []) {
      if (!await writeChunk(destination, chunk, isCancelled, signal)) {
        outputBlocked = true;
        return;
      }
    }
  };

  try {
    while (!isCancelled() && !state.error && !state.terminalSeen) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let boundary = pending.search(/\r?\n\r?\n/);
      while (boundary !== -1 && !state.error && !state.terminalSeen) {
        const frame = pending.slice(0, boundary);
        const delimiter = /^\r\n\r\n/.test(pending.slice(boundary)) ? 4 : 2;
        pending = pending.slice(boundary + delimiter);
        await consume(frame);
        boundary = pending.search(/\r?\n\r?\n/);
      }
    }

    if (isCancelled()) {
      state.error = { reason: 'cancelled', message: 'client cancelled' };
      return state;
    }
    if (signal && signal.aborted) {
      const detail = readFailureReason(signal.reason, serviceName);
      await fail(detail.reason, detail.message);
      return state;
    }
    if (!state.error && !state.terminalSeen) {
      pending += decoder.decode();
      if (pending.trim()) await consume(pending);
    }
    if (!state.error && !state.terminalSeen) {
      await fail('incomplete_stream', `${serviceName} stream ended before completion`);
    }
  } catch (error) {
    if (isCancelled()) {
      state.error = { reason: 'cancelled', message: 'client cancelled' };
      return state;
    }
    const detail = readFailureReason(error, serviceName);
    await fail(detail.reason, detail.message);
  } finally {
    if (signal) signal.removeEventListener('abort', cancelReader);
    try {
      await reader.cancel();
    } catch {
      // The upstream may already be closed or aborted.
    }
  }

  return state;
}

function relayOpenAiCompatibleStream(options) {
  return relaySemanticStream({
    ...options,
    serviceName: options.serviceName,
    parsePayload: openAiPayload,
  });
}

function relayAnthropicStream(options) {
  return relaySemanticStream({
    ...options,
    serviceName: options.serviceName || 'Anthropic',
    parsePayload: anthropicPayload,
  });
}

module.exports = {
  anthropicPayload,
  contentChunk,
  createCompletionState,
  eventPayload,
  failureChunk,
  isTimeoutError,
  openAiPayload,
  relayAnthropicStream,
  relayOpenAiCompatibleStream,
  relaySemanticStream,
  stopChunk,
};
