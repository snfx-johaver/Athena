'use strict';

// Regression tests for lib/aiChatOptions.js.
//
// The behaviour under test is not cosmetic. Leaving reasoning enabled cost a
// measured ~1.9s of silence before the first spoken word, and under a token cap
// it could consume the entire budget and truncate the answer. These tests exist
// so nobody "tidies up" the explicit `reasoning_effort: 'none'` back out again
// on the reasonable-sounding grounds that it looks redundant.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  REASONING_EFFORTS,
  DEFAULT_REASONING_EFFORT,
  resolveReasoningEffort,
  buildLocalChatBody,
  stripReasoningEffort,
} = require('../lib/aiChatOptions');

// --- resolveReasoningEffort ---

assert.strictEqual(DEFAULT_REASONING_EFFORT, 'none',
  'the default must be none; anything else reintroduces the latency defect');

assert.deepStrictEqual(REASONING_EFFORTS, ['none', 'low', 'medium', 'high']);

assert.strictEqual(resolveReasoningEffort(), 'none',
  'no candidates at all must still yield a usable value');

assert.strictEqual(resolveReasoningEffort('high'), 'high');
assert.strictEqual(resolveReasoningEffort('low'), 'low');
assert.strictEqual(resolveReasoningEffort('medium'), 'medium');

// The whole reason this is not `a || b || default`: 'none' is truthy but an
// untouched settings field is '', and '' must fall through rather than win.
assert.strictEqual(resolveReasoningEffort('', 'high'), 'high',
  'an empty settings field must fall through to the next candidate');
assert.strictEqual(resolveReasoningEffort('', ''), 'none',
  'all-empty candidates must land on the default');

// 'none' is a real choice and must be honoured, not treated as absent.
assert.strictEqual(resolveReasoningEffort('none', 'high'), 'none',
  'an explicit none must win over a lower-priority candidate');

// Priority order.
assert.strictEqual(resolveReasoningEffort('low', 'high'), 'low',
  'the first usable candidate wins');

// Normalisation.
assert.strictEqual(resolveReasoningEffort('  HIGH  '), 'high',
  'values are trimmed and lower-cased before matching');

// A typo must degrade safely rather than be forwarded to the model server.
assert.strictEqual(resolveReasoningEffort('maximum'), 'none');
assert.strictEqual(resolveReasoningEffort('nope', 'medium'), 'medium');

// Non-strings must not throw or leak through.
assert.strictEqual(resolveReasoningEffort(null, undefined, 5, {}, [], true), 'none');
assert.strictEqual(resolveReasoningEffort(undefined, 'low'), 'low');

// --- buildLocalChatBody ---

const messages = [{ role: 'user', content: 'hello' }];
const body = buildLocalChatBody({ model: 'qwen3:8b', messages });

assert.strictEqual(body.model, 'qwen3:8b');
assert.deepStrictEqual(body.messages, messages);
assert.strictEqual(body.stream, true, 'streaming is the default');

// The critical assertion. Omitting the field is NOT equivalent to disabling
// reasoning -- the model default is reasoning ON.
assert.ok('reasoning_effort' in body,
  'reasoning_effort must always be sent explicitly, never omitted');
assert.strictEqual(body.reasoning_effort, 'none');

const explicit = buildLocalChatBody({
  model: 'm', messages, stream: false, reasoningEffort: 'high',
});
assert.strictEqual(explicit.stream, false);
assert.strictEqual(explicit.reasoning_effort, 'high');

// A bad configured value must not reach the model server.
const typo = buildLocalChatBody({ model: 'm', messages, reasoningEffort: 'ultra' });
assert.strictEqual(typo.reasoning_effort, 'none');

// stream is coerced, so a truthy non-boolean cannot produce an invalid body.
assert.strictEqual(buildLocalChatBody({ model: 'm', messages, stream: 1 }).stream, true);
assert.strictEqual(buildLocalChatBody({ model: 'm', messages, stream: 0 }).stream, false);

// Called with nothing at all it must still produce a shaped object rather than
// throwing, because the caller is inside a request handler.
assert.doesNotThrow(() => buildLocalChatBody());

// --- stripReasoningEffort ---

const stripped = stripReasoningEffort(body);
assert.ok(!('reasoning_effort' in stripped),
  'the fallback path must remove the field an older Ollama may reject');
assert.strictEqual(stripped.model, 'qwen3:8b', 'everything else survives');
assert.deepStrictEqual(stripped.messages, messages);
assert.strictEqual(stripped.stream, true);

// Must not mutate its input: the caller still holds the original body.
assert.ok('reasoning_effort' in body,
  'stripReasoningEffort must not mutate the body it was given');

assert.doesNotThrow(() => stripReasoningEffort(null));
assert.doesNotThrow(() => stripReasoningEffort(undefined));

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
assert.match(
  server,
  /function startStreamingAiResponse\(res\) \{[\s\S]*?res\.flushHeaders\(\)/
);
const localBranch = server.slice(
  server.lastIndexOf('// Local: Ollama'),
  server.indexOf('} catch (e) {', server.lastIndexOf('// Local: Ollama'))
);
assert.match(
  localBranch,
  /startStreamingAiResponse\(res\);\s*const reader = resp\.body\.getReader\(\);/,
  'the proxy must receive SSE headers before a slow first local-model token'
);

console.log('ai-chat-options: all assertions passed');
