'use strict';

// --- Chat request options for the local (Ollama) chat backend. ---
//
// This module exists because of a measured defect, and the measurement is worth
// recording next to the fix so nobody "simplifies" it away later.
//
// The configured chat model is a reasoning model (qwen3:8b). Ollama returns its
// chain-of-thought in a separate `reasoning` field rather than inline in
// `content`, so the assistant never *speaks* its own thinking -- that part was
// never broken. But the tokens are still generated on the GPU, still counted
// against `max_tokens`, and then discarded: nothing in this codebase reads
// `reasoning`. Not the server, not app.js, not VoiceController, not the
// markdown renderer.
//
// Measured against the live service (Ollama 0.33.1), model warm, timing the
// first streamed chunk carrying a NON-EMPTY delta.content, three runs each:
//
//     reasoning on   2086 ms / 2003 ms / 1729 ms
//     reasoning off    23 ms /   29 ms /   29 ms
//
// On a 400-token answer the stream carried 187 reasoning chunks against 60
// content chunks, so three quarters of the generation time produced nothing a
// listener could hear. Worse, under a token cap the reasoning can consume the
// whole budget: a 200-token request came back `finish_reason: "length"` with
// only ~35 tokens of actual answer.
//
// Note for anyone tempted to use the documented Qwen3 soft switch: appending
// `/no_think` to the system prompt was tested here and DOES NOT WORK through
// Ollama's OpenAI-compatible endpoint. Reasoning was still emitted in full.
// `reasoning_effort` on /v1/chat/completions does work, and so does `think`
// on the native /api/chat route.

const REASONING_EFFORTS = Object.freeze(['none', 'low', 'medium', 'high']);

const DEFAULT_REASONING_EFFORT = 'none';

// Resolve the configured effort from any number of candidate sources, in
// priority order, skipping ones that are absent or unusable.
//
// Deliberately NOT `a || b || default`: the meaningful value here is the string
// 'none', which is truthy, but an empty string from an untouched settings field
// is falsy and must fall through. Anything not in the allow-list falls through
// too, so a typo degrades to the safe default rather than being forwarded
// verbatim to the model server.
function resolveReasoningEffort(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const normalised = candidate.trim().toLowerCase();
    if (REASONING_EFFORTS.includes(normalised)) return normalised;
  }
  return DEFAULT_REASONING_EFFORT;
}

// Build the JSON body for a local /v1/chat/completions call.
//
// `reasoning_effort` is always sent explicitly, including when it is 'none'.
// Omitting the field is not equivalent to disabling reasoning -- the model
// default is reasoning ON, which is the defect this module exists to fix.
function buildLocalChatBody({ model, messages, stream = true, reasoningEffort } = {}) {
  const body = {
    model,
    messages,
    stream: Boolean(stream),
  };
  if (model === 'nemotron') {
    body.max_tokens = 1024;
    body.temperature = 0.2;
    body.top_k = 1;
    body.chat_template_kwargs = { enable_thinking: false };
  } else {
    body.reasoning_effort = resolveReasoningEffort(reasoningEffort);
  }
  return body;
}

function localChatEndpoint(model, { baseUrl, apiKey = '', nemotronUrl = '' } = {}) {
  if (model !== 'nemotron') return { baseUrl, apiKey };
  if (!nemotronUrl) throw new Error('Nemotron endpoint is not configured');
  const url = new URL(nemotronUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.search || url.hash || !['', '/', '/v1', '/v1/'].includes(url.pathname)) {
    throw new Error('Invalid Nemotron endpoint');
  }
  return { baseUrl: url.origin, apiKey: '' };
}

// Older Ollama builds predate `reasoning_effort`. Unknown fields are normally
// ignored, but if a server is strict enough to reject the request outright we
// would take the entire chat feature down for a latency optimisation, which is
// a bad trade. This strips the field so the caller can retry once.
function stripReasoningEffort(body) {
  const { reasoning_effort, ...rest } = body || {};
  return rest;
}

module.exports = {
  REASONING_EFFORTS,
  DEFAULT_REASONING_EFFORT,
  resolveReasoningEffort,
  buildLocalChatBody,
  stripReasoningEffort,
  localChatEndpoint,
};
