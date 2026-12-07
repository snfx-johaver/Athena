'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const {
  relayAnthropicStream,
  relayOpenAiCompatibleStream,
} = require('../lib/aiStreamRelay');
const {
  createChatStreamParser,
} = require('../public/js/frost/chatStream');
const {
  chatFailureMessage,
} = require('../public/js/chat-failure');

const encoder = new TextEncoder();

function bodyFrom(chunks, options = {}) {
  let index = 0;
  let cancelled = false;
  let releasePending = null;
  return {
    get cancelled() { return cancelled; },
    getReader() {
      return {
        async read() {
          if (typeof options.beforeRead === 'function') options.beforeRead(index);
          if (options.errorAt === index) throw options.error || new Error('upstream failed');
          if (options.pendingAt === index) {
            return new Promise((resolve) => {
              releasePending = resolve;
            });
          }
          if (index >= chunks.length) return { done: true, value: undefined };
          const chunk = chunks[index++];
          return {
            done: false,
            value: chunk instanceof Uint8Array ? chunk : encoder.encode(chunk),
          };
        },
        async cancel() {
          cancelled = true;
          if (releasePending) {
            releasePending({ done: true, value: undefined });
            releasePending = null;
          }
        },
      };
    },
  };
}

class Destination extends EventEmitter {
  constructor(options = {}) {
    super();
    this.output = '';
    this.blockAt = options.blockAt;
    this.noDrain = options.noDrain;
    this.writes = 0;
  }

  write(chunk) {
    this.output += String(chunk);
    this.writes += 1;
    if (this.writes === this.blockAt) {
      if (!this.noDrain) queueMicrotask(() => this.emit('drain'));
      return false;
    }
    return true;
  }
}

function rendered(output) {
  let text = '';
  let error = null;
  const parser = createChatStreamParser({
    provider: 'hermes',
    onDelta: (content) => { text += content; },
  });
  try {
    parser.push(output);
    parser.finish();
  } catch (err) {
    error = err;
  }
  return { text, error };
}

async function relay(chunks, options = {}) {
  const body = bodyFrom(chunks, options.body);
  const destination = new Destination(options.destination);
  const relayStream = options.protocol === 'anthropic'
    ? relayAnthropicStream
    : relayOpenAiCompatibleStream;
  const result = await relayStream({
    body,
    destination,
    provider: options.provider || 'hermes',
    serviceName: options.serviceName || 'Hermes',
    signal: options.signal,
    maxPendingBytes: options.maxPendingBytes,
    backpressureTimeoutMs: options.backpressureTimeoutMs,
    isCancelled: options.isCancelled || (() => false),
  });
  return { body, destination, result, rendered: rendered(destination.output) };
}

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  \u2717 ${name}\n      ${error.stack || error}`);
  }
}

(async () => {
  console.log('\nDirect provider stream honesty\n');

  await check('optional Ollama durations preserve stream semantics and are never invented', async () => {
    const timings = [];
    let text = '';
    const parser = createChatStreamParser({
      onDelta: delta => { text += delta; },
      onOllamaTimings: value => timings.push(value),
    });
    parser.push(': keepalive\n\ndata: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\n');
    assert.equal(timings.length, 0);
    parser.push('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"load_duration":8600000000,"prompt_eval_duration":123}\n\ndata: [DONE]\n\n');
    parser.finish();
    assert.equal(text, 'hi');
    assert.deepStrictEqual(timings, [{ load_duration: 8600000000, prompt_eval_duration: 123 }]);
    const throwing = createChatStreamParser({ onDelta() {}, onOllamaTimings() { throw new Error('logger'); } });
    throwing.push('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}],"load_duration":1}\n\ndata: [DONE]\n\n');
    assert.doesNotThrow(() => throwing.finish());
  });

  await check('Hermes role-only EOF becomes an explicit incomplete stream failure', async () => {
    const outcome = await relay([
      'data: {"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
    ]);
    assert.strictEqual(outcome.result.contentSeen, false);
    assert.strictEqual(outcome.result.terminalSeen, false);
    assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
    assert.match(outcome.destination.output, /"reason":"incomplete_stream"/);
    assert.match(outcome.destination.output, /data: \[DONE\]\n\n$/);
    assert.strictEqual(outcome.rendered.text, '');
    assert.strictEqual(outcome.rendered.error.reason, 'incomplete_stream');
    assert.match(
      chatFailureMessage(undefined, outcome.rendered.error.reason, 'hermes'),
      /Hermes ended the response before it completed/,
    );
  });

  await check('local content without a terminal marker is not accepted as success', async () => {
    const outcome = await relay([
      'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
    ], { provider: 'local', serviceName: 'Ollama' });
    assert.strictEqual(outcome.result.contentSeen, true);
    assert.strictEqual(outcome.result.terminalSeen, false);
    assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
    assert.strictEqual(outcome.rendered.text, 'partial');
    assert.strictEqual(outcome.rendered.error.reason, 'incomplete_stream');
  });

  await check('normal delta stream preserves content and done semantics', async () => {
    const outcome = await relay([
      'data: {"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"content":"SNFX-E2E "},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"content":"conversational control OK"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ], { destination: { blockAt: 2 } });
    assert.deepStrictEqual(outcome.result, {
      contentSeen: true,
      terminalSeen: true,
      error: null,
    });
    assert.strictEqual(outcome.rendered.text, 'SNFX-E2E conversational control OK');
    assert.strictEqual(outcome.rendered.error, null);
  });

  for (const finishReason of ['length', 'tool_calls', 'function_call', 'content_filter']) {
    await check(`${finishReason} cannot become a successful direct-provider response`, async () => {
      const outcome = await relay([
        'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
        `data: {"choices":[{"delta":{},"finish_reason":"${finishReason}"}]}\n\n`,
        'data: [DONE]\n\n',
      ]);
      assert.strictEqual(outcome.result.terminalSeen, false);
      assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
      assert.match(outcome.destination.output, /"reason":"incomplete_stream"/);
    });
  }

  await check('bare DONE cannot prove successful completion', async () => {
    const outcome = await relay([
      'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    assert.strictEqual(outcome.result.terminalSeen, false);
    assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
  });

  await check('stop without DONE remains incomplete', async () => {
    const outcome = await relay([
      'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    ]);
    assert.strictEqual(outcome.result.terminalSeen, false);
    assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
  });

  await check('duplicate or conflicting finish reasons are malformed', async () => {
    for (const secondReason of ['stop', 'length']) {
      const outcome = await relay([
        'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        `data: {"choices":[{"delta":{},"finish_reason":"${secondReason}"}]}\n\n`,
        'data: [DONE]\n\n',
      ]);
      assert.strictEqual(outcome.result.terminalSeen, false);
      assert.strictEqual(outcome.result.error.reason, 'malformed_stream');
    }
  });

  await check('a final chat-completion message is adapted when no deltas carried content', async () => {
    const outcome = await relay([
      'data: {"choices":[{"message":{"role":"assistant","content":"final shape"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    assert.deepStrictEqual(outcome.result, {
      contentSeen: true,
      terminalSeen: true,
      error: null,
    });
    assert.strictEqual(outcome.rendered.text, 'final shape');
    let buffered = false;
    const parser = createChatStreamParser({ onDelta: (_content, info) => { buffered = info.buffered; } });
    parser.push(outcome.destination.output);
    parser.finish();
    assert.equal(buffered, true, 'a completed message is not a streamed first token');
    assert.strictEqual(outcome.rendered.error, null);
  });

  await check('an upstream error is sanitized and terminated in-stream', async () => {
    const outcome = await relay([
      'data: {"error":{"message":"secret internal path /srv/hermes"}}\n\n',
    ]);
    assert.strictEqual(outcome.result.contentSeen, false);
    assert.strictEqual(outcome.result.terminalSeen, false);
    assert.strictEqual(outcome.result.error.reason, 'upstream_error');
    assert.doesNotMatch(outcome.destination.output, /secret|\/srv\//);
    assert.match(outcome.destination.output, /"provider":"hermes"/);
    assert.match(outcome.destination.output, /data: \[DONE\]\n\n$/);
    assert.strictEqual(outcome.rendered.error.reason, 'upstream_error');
    assert.match(
      chatFailureMessage(undefined, outcome.rendered.error.reason, 'hermes'),
      /Hermes returned a response that could not be completed/,
    );
  });

  await check('a timed-out body read is explicit rather than clean EOF', async () => {
    const error = new Error('deadline');
    error.name = 'TimeoutError';
    const outcome = await relay([], { body: { errorAt: 0, error } });
    assert.strictEqual(outcome.result.error.reason, 'timeout');
    assert.match(outcome.destination.output, /"reason":"timeout"/);
    assert.match(outcome.destination.output, /data: \[DONE\]\n\n$/);
    assert.match(
      chatFailureMessage(undefined, outcome.rendered.error.reason, 'hermes'),
      /Hermes timed out before the response completed/,
    );
  });

  await check('a timeout signal interrupts a pending body read with timeout semantics', async () => {
    const controller = new AbortController();
    const outcomePromise = relay([], {
      body: { pendingAt: 0 },
      signal: controller.signal,
    });
    const error = new Error('deadline');
    error.name = 'TimeoutError';
    controller.abort(error);
    const outcome = await outcomePromise;
    assert.strictEqual(outcome.body.cancelled, true);
    assert.strictEqual(outcome.result.error.reason, 'timeout');
    assert.match(outcome.destination.output, /"reason":"timeout"/);
    assert.match(outcome.destination.output, /data: \[DONE\]\n\n$/);
  });

  await check('a timeout signal interrupts client backpressure that never drains', async () => {
    const controller = new AbortController();
    const outcomePromise = relay([
      'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
    ], {
      destination: { blockAt: 1, noDrain: true },
      signal: controller.signal,
    });
    const error = new Error('deadline');
    error.name = 'TimeoutError';
    controller.abort(error);
    const outcome = await outcomePromise;
    assert.strictEqual(outcome.result.error.reason, 'timeout');
    assert.strictEqual(outcome.destination.writes, 3);
    assert.match(outcome.destination.output, /"reason":"timeout"/);
    assert.match(outcome.destination.output, /data: \[DONE\]\n\n$/);
  });

  await check('all direct providers bound backpressure that never drains', async () => {
    const outcome = await relay([
      'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
    ], {
      destination: { blockAt: 1, noDrain: true },
      backpressureTimeoutMs: 10,
    });
    assert.strictEqual(outcome.result.error.reason, 'timeout');
    assert.match(outcome.destination.output, /"reason":"timeout"/);
    assert.match(outcome.destination.output, /data: \[DONE\]\n\n$/);
  });

  await check('unterminated stream events have a byte ceiling', async () => {
    const below = await relay(['1234567'], { maxPendingBytes: 7 });
    assert.strictEqual(below.result.error.reason, 'incomplete_stream');

    const above = await relay(['12345678'], { maxPendingBytes: 7 });
    assert.strictEqual(above.result.error.reason, 'malformed_stream');
    assert.match(above.destination.output, /"reason":"malformed_stream"/);

    const unicode = await relay(['\u{1F600}\u{1F600}'], { maxPendingBytes: 7 });
    assert.strictEqual(unicode.result.error.reason, 'malformed_stream');
  });

  await check('chunked event boundaries do not count completed frames as pending bytes', async () => {
    const outcome = await relay([
      'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":null}]}\n',
      '\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ], { maxPendingBytes: 80 });
    assert.strictEqual(outcome.result.error, null);
    assert.strictEqual(outcome.rendered.text, 'OK');
  });

  await check('invalid UTF-8 cannot corrupt pending-byte accounting', async () => {
    const invalidFrame = new Uint8Array([
      0x64, 0x61, 0x74, 0x61, 0x3a, 0x20, 0xff, 0x0a, 0x0a,
    ]);
    const outcome = await relay([
      invalidFrame,
      '123456789',
    ], { maxPendingBytes: 5 });
    assert.strictEqual(outcome.result.error.reason, 'malformed_stream');
    assert.match(outcome.destination.output, /"reason":"malformed_stream"/);
  });

  await check('client cancellation cancels upstream without manufacturing a failure', async () => {
    let cancelled = false;
    const outcome = await relay([
      'data: {"choices":[{"delta":{"content":"ignored"},"finish_reason":null}]}\n\n',
    ], {
      isCancelled: () => cancelled,
      body: { beforeRead: () => { cancelled = true; } },
    });
    assert.strictEqual(outcome.result.error.reason, 'cancelled');
    assert.strictEqual(outcome.destination.output, '');
    assert.strictEqual(outcome.body.cancelled, true);
  });

  await check('client cancellation interrupts an already-pending upstream read', async () => {
    const controller = new AbortController();
    const pending = relay([], {
      signal: controller.signal,
      isCancelled: () => controller.signal.aborted,
      body: { pendingAt: 0 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    const outcome = await Promise.race([
      pending,
      new Promise((_, reject) => setTimeout(
        () => reject(new Error('pending upstream read was not interrupted')),
        100,
      )),
    ]);
    assert.strictEqual(outcome.result.error.reason, 'cancelled');
    assert.strictEqual(outcome.destination.output, '');
    assert.strictEqual(outcome.body.cancelled, true);
  });

  await check('DONE with no visible content produces a user-visible empty-response failure', async () => {
    const outcome = await relay([
      'data: {"choices":[{"delta":{"content":"   "},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    assert.strictEqual(outcome.result.contentSeen, false);
    assert.strictEqual(outcome.result.terminalSeen, true);
    assert.strictEqual(outcome.result.error.reason, 'empty_response');
    assert.strictEqual(outcome.rendered.error.reason, 'empty_response');
    assert.match(outcome.destination.output, /"reason":"empty_response"/);
  });

  await check('Anthropic content and message_stop convert to a valid OpenAI stream', async () => {
    const outcome = await relay([
      'event: message_start\ndata: {"type":"message_start","message":{"role":"assistant"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Anthropic OK"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ], {
      protocol: 'anthropic',
      provider: 'anthropic',
      serviceName: 'Anthropic',
    });
    assert.deepStrictEqual(outcome.result, {
      contentSeen: true,
      terminalSeen: true,
      error: null,
    });
    assert.strictEqual(outcome.rendered.text, 'Anthropic OK');
    assert.strictEqual(outcome.rendered.error, null);
  });

  for (const stopReason of ['max_tokens', 'tool_use', 'pause_turn', 'stop_sequence']) {
    await check(`Anthropic ${stopReason} cannot become successful completion`, async () => {
      const outcome = await relay([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
        `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"${stopReason}"}}\n\n`,
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ], {
        protocol: 'anthropic',
        provider: 'anthropic',
        serviceName: 'Anthropic',
      });
      assert.strictEqual(outcome.result.terminalSeen, false);
      assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
    });
  }

  await check('Anthropic visible refusal is a complete user-facing answer', async () => {
    const outcome = await relay([
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"I cannot help with that."}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"refusal"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ], {
      protocol: 'anthropic',
      provider: 'anthropic',
      serviceName: 'Anthropic',
    });
    assert.strictEqual(outcome.result.error, null);
    assert.strictEqual(outcome.result.terminalSeen, true);
    assert.strictEqual(outcome.rendered.text, 'I cannot help with that.');
  });

  await check('Anthropic ping after a successful stop reason remains valid', async () => {
    const outcome = await relay([
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"pong"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
      'event: ping\ndata: {"type":"ping"}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ], {
      protocol: 'anthropic',
      provider: 'anthropic',
      serviceName: 'Anthropic',
    });
    assert.strictEqual(outcome.result.error, null);
    assert.strictEqual(outcome.result.terminalSeen, true);
    assert.strictEqual(outcome.rendered.text, 'pong');
  });

  await check('Anthropic message_stop without end_turn is incomplete', async () => {
    const outcome = await relay([
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ], {
      protocol: 'anthropic',
      provider: 'anthropic',
      serviceName: 'Anthropic',
    });
    assert.strictEqual(outcome.result.terminalSeen, false);
    assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
  });

  await check('Anthropic end_turn without message_stop remains incomplete', async () => {
    const outcome = await relay([
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
    ], {
      protocol: 'anthropic',
      provider: 'anthropic',
      serviceName: 'Anthropic',
    });
    assert.strictEqual(outcome.result.terminalSeen, false);
    assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
  });

  await check('Anthropic duplicate or conflicting stop reasons are malformed', async () => {
    for (const secondReason of ['end_turn', 'max_tokens']) {
      const outcome = await relay([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"${secondReason}"}}\n\n`,
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ], {
        protocol: 'anthropic',
        provider: 'anthropic',
        serviceName: 'Anthropic',
      });
      assert.strictEqual(outcome.result.terminalSeen, false);
      assert.strictEqual(outcome.result.error.reason, 'malformed_stream');
    }
  });

  await check('Anthropic EOF cannot invent message_stop or DONE', async () => {
    const outcome = await relay([
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
    ], {
      protocol: 'anthropic',
      provider: 'anthropic',
      serviceName: 'Anthropic',
    });
    assert.strictEqual(outcome.result.contentSeen, true);
    assert.strictEqual(outcome.result.terminalSeen, false);
    assert.strictEqual(outcome.result.error.reason, 'incomplete_stream');
    assert.strictEqual(outcome.rendered.text, 'partial');
    assert.strictEqual(outcome.rendered.error.reason, 'incomplete_stream');
  });

  await check('Anthropic message_stop without text is an empty response failure', async () => {
    const outcome = await relay([
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ], {
      protocol: 'anthropic',
      provider: 'anthropic',
      serviceName: 'Anthropic',
    });
    assert.strictEqual(outcome.result.contentSeen, false);
    assert.strictEqual(outcome.result.terminalSeen, true);
    assert.strictEqual(outcome.result.error.reason, 'empty_response');
    assert.strictEqual(outcome.rendered.error.reason, 'empty_response');
  });

  await check('Anthropic explicit errors are sanitized and terminally framed', async () => {
    const outcome = await relay([
      'event: error\ndata: {"type":"error","error":{"message":"secret anthropic detail"}}\n\n',
    ], {
      protocol: 'anthropic',
      provider: 'anthropic',
      serviceName: 'Anthropic',
    });
    assert.strictEqual(outcome.result.error.reason, 'upstream_error');
    assert.doesNotMatch(outcome.destination.output, /secret anthropic detail/);
    assert.match(outcome.destination.output, /data: \[DONE\]\n\n$/);
  });

  await check('all four direct provider branches use the semantic relay contract', async () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const routeStart = server.indexOf("app.post('/api/ai/chat'");
    const routeEnd = server.indexOf("app.post('/api/ai/tts'", routeStart);
    assert.ok(routeStart >= 0 && routeEnd > routeStart, 'chat route must be extractable');
    const route = server.slice(routeStart, routeEnd);
    assert.strictEqual((route.match(/await relayOpenAiCompatibleStream\(\{/g) || []).length, 3);
    assert.strictEqual((route.match(/await relayAnthropicStream\(\{/g) || []).length, 1);
    assert.doesNotMatch(route, /pumpAnthropic|function pumpHermes/);
    assert.match(route, /const chatRequestAbort = new AbortController\(\);/);
    assert.match(route, /bindClientAbandonment\(req, res, chatRequestAbort\)/);
    assert.match(route, /const chatRequestSignal = AbortSignal\.any\(/);
    assert.strictEqual((route.match(/signal: chatRequestSignal/g) || []).length, 7);
    assert.strictEqual((route.match(/hasReadableAiResponseBody\(resp\)/g) || []).length, 4);
    assert.ok(
      route.indexOf('const chatRequestSignal = AbortSignal.any(')
        < route.indexOf('await resolveRequestChatModel('),
      'the request deadline must start before model resolution and other preprocessing',
    );
    assert.match(
      route,
      /classifyHomeAssistantTurn\([^]*?AbortSignal\.any\(\[\s*chatRequestSignal,\s*AbortSignal\.timeout\(resolveMcpTimeoutMs\(providerIntegrations\)\)/,
      'Home Assistant classification must preserve the request deadline and add its narrower server deadline',
    );
    for (const marker of [
      "if (provider === 'openai')",
      "} else if (provider === 'anthropic')",
      "} else if (provider === 'hermes')",
      '// Local: Ollama',
    ]) {
      const start = route.indexOf(marker);
      const next = route.indexOf('} else if (provider ===', start + marker.length);
      const branch = route.slice(start, next < 0 ? route.length : next);
      assert.ok(
        branch.indexOf('hasReadableAiResponseBody(resp)')
          < branch.indexOf('startStreamingAiResponse(res)'),
        `${marker} must reject a bodyless 2xx before committing SSE headers`,
      );
    }
    assert.match(server, /const DIRECT_CHAT_TIMEOUT_MS = 140_000;/);
    const voiceController = fs.readFileSync(
      path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'),
      'utf8',
    );
    const voiceTimeout = Number(
      voiceController.match(/const CHAT_TIMEOUT_MS = ([\d_]+);/)[1].replace(/_/g, ''),
    );
    assert.ok(voiceTimeout > 140_000, 'client deadline must leave room for server timeout framing');
    assert.match(route, /const hermesSignal = AbortSignal\.any\([^]*?chatRequestSignal[^]*?signal: hermesSignal,/);
    assert.match(route, /if \(isTimeoutError\(e\)\)[^]*?status\(504\)[^]*?reason: 'timeout'/);
  });

  console.log(`\npassed ${passed}   failed ${failed}\n`);
  process.exit(failed === 0 ? 0 : 1);
})();
