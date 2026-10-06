'use strict';

const assert = require('assert');
const { createChatStreamParser } = require('../public/js/frost/chatStream');
const { createSpeechChunker } = require('../public/js/frost/speechChunker');
const { createSpeechPipeline } = require('../public/js/frost/speechPipeline');

function sseDelta(content) {
  return `data: ${JSON.stringify({
    choices: [{ delta: { content }, index: 0, finish_reason: null }],
  })}\n\n`;
}

function splitBytes(text, widths) {
  const bytes = Buffer.from(text);
  const parts = [];
  let offset = 0;
  let index = 0;
  while (offset < bytes.length) {
    const width = widths[index % widths.length];
    parts.push(bytes.subarray(offset, Math.min(offset + width, bytes.length)));
    offset += width;
    index += 1;
  }
  return parts;
}

async function main() {
  console.log('openclaw-talk-voice-pipeline');

  const synthesized = [];
  const played = [];
  const chunker = createSpeechChunker();
  const pipeline = createSpeechPipeline({
    lookahead: 1,
    synthesize: async (text) => {
      synthesized.push(text);
      return { text };
    },
    play: async (handle) => {
      played.push(handle.text);
    },
  });
  const parser = createChatStreamParser({
    onDelta: (text) => {
      for (const chunk of chunker.push(text)) pipeline.enqueue(chunk);
    },
  });

  for (const part of splitBytes(sseDelta('Hallo daar. '), [1, 2, 5, 3])) {
    parser.push(part);
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(
    synthesized,
    ['Hallo daar.'],
    'the first complete sentence must reach TTS before the agent finishes'
  );

  const tail = sseDelta('Dit is de tweede zin.')
    + 'data: {"choices":[{"delta":{},"index":0,"finish_reason":"stop"}]}\n\n'
    + 'data: [DONE]\n\n';
  for (const part of splitBytes(tail, [4, 1, 7, 2])) parser.push(part);
  parser.finish();
  for (const chunk of chunker.flush()) pipeline.enqueue(chunk);
  pipeline.end();
  await pipeline.done;

  assert.strictEqual(parser.done, true);
  assert.deepStrictEqual(synthesized, ['Hallo daar.', 'Dit is de tweede zin.']);
  assert.deepStrictEqual(played, synthesized);

  const failed = createChatStreamParser({ onDelta: () => {} });
  const failureFrame = `data: ${JSON.stringify({
    error: 'OpenClaw Talk failed',
    reason: 'timeout',
    provider: 'openclaw-talk',
  })}\n\n`;
  assert.throws(
    () => {
      for (const part of splitBytes(failureFrame, [2, 3, 1])) failed.push(part);
    },
    (error) => (
      error.message === 'OpenClaw Talk failed'
      && error.reason === 'timeout'
      && error.provider === 'openclaw-talk'
    ),
    'a terminal Gateway failure after partial output must not look successful'
  );

  const truncated = createChatStreamParser({ onDelta: () => {} });
  truncated.push(sseDelta('Dit antwoord is afgebroken.'));
  assert.throws(
    () => truncated.finish(),
    (error) => (
      error.message === 'Chat stream ended before completion'
      && error.reason === 'incomplete_stream'
    ),
    'a transport close without [DONE] must not look like a completed answer'
  );

  const empty = createChatStreamParser({ provider: 'hermes', onDelta: () => {} });
  empty.push('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: [DONE]\n\n');
  assert.throws(
    () => empty.finish(),
    error => error
      && error.reason === 'empty_response'
      && error.provider === 'hermes',
    'a syntactically complete stream with no content must fail honestly',
  );

  console.log('  ok  Gateway SSE reaches sentence TTS before final');
  console.log('  ok  split network frames are reassembled');
  console.log('  ok  streamed terminal failures remain explicit');
  console.log('  ok  truncated streams remain explicit');
  console.log('\n4 passed, 0 failed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
