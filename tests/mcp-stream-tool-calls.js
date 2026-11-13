'use strict';

// Regression probe for reassembling tool calls out of a streamed response.
//
// ---------------------------------------------------------------------------
// TWO BACKENDS, TWO DIFFERENT WIRE SHAPES, ONE ACCUMULATOR
// ---------------------------------------------------------------------------
// The tool loop runs inside an open stream, so the tool call has to be rebuilt
// from deltas. The trap is that the two backends this site talks to do not
// stream tool calls the same way, and each shape looks complete on its own.
//
// MEASURED, against the then-configured local reasoning model on the LocalAI host, sending 175 tools:
//
//   delta: {"content":"","tool_calls":[{"id":"call_hl9lwbzb","index":0,
//           "type":"function","function":{"name":"homeassistant__get_version",
//           "arguments":"{}"}}]}
//   delta: {} finish_reason:"tool_calls"
//
// Ollama emits the ENTIRE call in ONE chunk — id, name and complete arguments.
// Write the accumulator against that and it is four lines, it works, and it is
// wrong: OpenAI fragments `arguments` across many deltas and sends
// `function.name` only in the first one. An implementation that assumes the
// single-chunk shape produces, against OpenAI, a call whose arguments are the
// LAST fragment only — `"ars"` instead of `{"query":"mars"}` — which still
// parses as a string and still gets sent.
//
// So both shapes are pinned here, and they are asserted to produce the
// IDENTICAL call. Neither backend can be verified from the other.
//
// ---------------------------------------------------------------------------
// AND THE SEAM NOBODY SEES IN TESTING
// ---------------------------------------------------------------------------
// Network chunks do not respect line boundaries. A `data:` line arrives split
// across two reads whenever the response is big enough, and a 175-tool
// conversation is. A parser that handles each chunk independently silently
// drops whatever straddled the seam. In a tool call that means losing part of
// the arguments — which does not throw, because the remaining fragment is often
// still valid JSON. It just calls the tool with the wrong thing.
//
// This is untestable by hand and trivially testable here: the same byte stream
// is fed in one piece and then split at every single offset.
//
// Run: node tests/mcp-stream-tool-calls.js

const {
  createSseLineReader,
  createToolCallAccumulator,
  contentChunk,
  stopChunk,
} = require('../lib/mcpToolLoop');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nMCP stream tool calls\n');

// A tiny harness: feed a raw SSE string through the reader + accumulator the
// way the loop does, and report what came out.
function drain(rawChunks) {
  const reader = createSseLineReader();
  const accumulator = createToolCallAccumulator();
  let content = '';
  let finishReason = null;
  const handle = (payload) => {
    if (payload === '[DONE]') return;
    let json;
    try { json = JSON.parse(payload); } catch (e) { return; }
    const choice = json && json.choices && json.choices[0];
    if (!choice) return;
    const delta = choice.delta || {};
    if (typeof delta.content === 'string' && delta.content) content += delta.content;
    if (delta.tool_calls) accumulator.ingest(delta.tool_calls);
    if (choice.finish_reason) finishReason = choice.finish_reason;
  };
  for (const chunk of rawChunks) for (const p of reader.feed(chunk)) handle(p);
  for (const p of reader.flush()) handle(p);
  return { content, finishReason, calls: accumulator.calls() };
}

// ---------------------------------------------------------------------------
// The Ollama shape — verbatim from the live measurement
// ---------------------------------------------------------------------------
const OLLAMA = [
  'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning":"Okay"},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"content":"","tool_calls":[{"id":"call_hl9lwbzb","index":0,"type":"function","function":{"name":"homeassistant__get_version","arguments":"{}"}}]},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  'data: [DONE]\n\n',
].join('');

const ollama = drain([OLLAMA]);
ok(ollama.calls.length === 1, 'the single-chunk (Ollama) shape yields one call', JSON.stringify(ollama.calls));
ok(ollama.calls[0].name === 'homeassistant__get_version', 'the name survives');
ok(ollama.calls[0].arguments === '{}', 'the arguments survive', ollama.calls[0].arguments);
ok(ollama.calls[0].id === 'call_hl9lwbzb', 'the id survives');
ok(ollama.finishReason === 'tool_calls', 'finish_reason is read');

// The `reasoning` field the then-configured local reasoning model ships alongside `content` must be ignored
// rather than treated as text. A parser that assumed a closed delta shape would
// break on a model this site already runs, and would do it by emitting the
// model's private thinking into the chat.
ok(ollama.content === '', 'the `reasoning` field is not rendered as content', JSON.stringify(ollama.content));

// ---------------------------------------------------------------------------
// The OpenAI shape — name once, arguments in fragments
// ---------------------------------------------------------------------------
const OPENAI = [
  'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_abc","type":"function","function":{"name":"searxng__search","arguments":""}}]},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"qu"}}]},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ery\\":\\"m"}}]},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ars\\"}"}}]},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  'data: [DONE]\n\n',
].join('');

const openai = drain([OPENAI]);
ok(openai.calls.length === 1, 'the fragmented (OpenAI) shape yields one call', JSON.stringify(openai.calls));
ok(openai.calls[0].name === 'searxng__search', 'the name from the first delta survives the fragments');
ok(openai.calls[0].arguments === '{"query":"mars"}',
  'the fragmented arguments reassemble exactly',
  JSON.stringify(openai.calls[0].arguments));
let parsedArgs = null;
try { parsedArgs = JSON.parse(openai.calls[0].arguments); } catch (e) { /* reported below */ }
ok(parsedArgs && parsedArgs.query === 'mars', 'the reassembled arguments parse to the intended object');

// ---------------------------------------------------------------------------
// Two tools at once, deltas interleaved
// ---------------------------------------------------------------------------
// Keyed by `index`, not by arrival order. A model asking for two tools sends
// their fragments interleaved; an accumulator keyed by position concatenates
// one tool's arguments onto the other's.
const INTERLEAVED = [
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"a","function":{"name":"ollama__list_models","arguments":"{"}}]}}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"b","function":{"name":"searxng__search","arguments":"{\\"query\\":"}}]}}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]}}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"function":{"arguments":"\\"mars\\"}"}}]}}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
].join('');

const interleaved = drain([INTERLEAVED]);
ok(interleaved.calls.length === 2, 'two interleaved calls stay two calls', JSON.stringify(interleaved.calls));
ok(interleaved.calls[0].name === 'ollama__list_models' && interleaved.calls[0].arguments === '{}',
  'the first call is assembled from its own fragments only',
  JSON.stringify(interleaved.calls[0]));
ok(interleaved.calls[1].name === 'searxng__search' && interleaved.calls[1].arguments === '{"query":"mars"}',
  'the second call is assembled from its own fragments only',
  JSON.stringify(interleaved.calls[1]));

// ---------------------------------------------------------------------------
// THE SEAM: the same stream split at every byte offset
// ---------------------------------------------------------------------------
// If the reader ever drops a straddling line, one of these offsets finds it.
// Asserted against the whole-stream result rather than a literal, so this stays
// true if the fixture above is ever edited.
const expected = JSON.stringify(openai.calls);
let seamFailures = [];
for (let cut = 1; cut < OPENAI.length; cut += 1) {
  const split = drain([OPENAI.slice(0, cut), OPENAI.slice(cut)]);
  if (JSON.stringify(split.calls) !== expected) seamFailures.push(cut);
}
ok(OPENAI.length > 100, 'the seam fixture is long enough to be a real test', String(OPENAI.length));
ok(seamFailures.length === 0,
  `splitting the stream at any of ${OPENAI.length - 1} offsets changes nothing`,
  `failed at offsets: ${seamFailures.slice(0, 10).join(', ')}${seamFailures.length > 10 ? ' ...' : ''}`);

// Byte-at-a-time, the worst case.
const oneByteAtATime = drain(OPENAI.split(''));
ok(JSON.stringify(oneByteAtATime.calls) === expected,
  'a one-byte-per-chunk stream reassembles identically',
  JSON.stringify(oneByteAtATime.calls));

// ---------------------------------------------------------------------------
// Content passes through untouched
// ---------------------------------------------------------------------------
const TEXT = [
  'data: {"choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"content":", world"},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
].join('');
const text = drain([TEXT]);
ok(text.content === 'Hello, world', 'plain content accumulates in order', JSON.stringify(text.content));
ok(text.calls.length === 0, 'a plain answer produces no tool calls');
ok(text.finishReason === 'stop', 'a plain answer finishes with stop');

// Content containing the SSE delimiter itself. The re-emitted chunk is
// JSON-encoded, so a newline inside the text cannot split the frame it travels
// in — worth pinning, because "forward the bytes" would break here.
const tricky = contentChunk('line one\ndata: not a frame\n');
ok(tricky.split('\n\n').length === 2, 'a re-emitted chunk is exactly one SSE frame', JSON.stringify(tricky));
const trickyPayload = JSON.parse(tricky.replace(/^data: /, '').trim());
ok(trickyPayload.choices[0].delta.content === 'line one\ndata: not a frame\n',
  'newlines and a literal "data: " inside the content survive re-emission');

// ---------------------------------------------------------------------------
// Shapes the client must still be able to read
// ---------------------------------------------------------------------------
// public/js/app.js reads exactly choices[0].delta.content and treats
// 'data: [DONE]' as the terminator. Anything this module emits has to satisfy
// that parser, which is a different file with its own release cadence.
const stop = JSON.parse(stopChunk().replace(/^data: /, '').trim());
ok(stop.choices[0].finish_reason === 'stop', 'the stop chunk carries finish_reason stop');
ok(stop.choices[0].delta && Object.keys(stop.choices[0].delta).length === 0,
  'the stop chunk carries an empty delta rather than a null one');
ok(contentChunk('x').startsWith('data: ') && contentChunk('x').endsWith('\n\n'),
  'a content chunk is framed the way the client parser expects');

// ---------------------------------------------------------------------------
// Malformed input degrades, never throws
// ---------------------------------------------------------------------------
const junk = drain(['data: {not json}\n\n', 'event: ping\n\n', ': comment\n\n', '\n\n', 'data: {"choices":[]}\n\n']);
ok(junk.calls.length === 0 && junk.content === '', 'unparseable and irrelevant frames are skipped silently');

const noIndex = drain(['data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"x","arguments":"{}"}}]}}]}\n\n']);
ok(noIndex.calls.length === 1 && noIndex.calls[0].name === 'x', 'a tool call with no index still assembles');
ok(noIndex.calls[0].id, 'a tool call with no id is given a synthetic one', JSON.stringify(noIndex.calls[0]));

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
