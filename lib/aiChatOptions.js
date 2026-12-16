'use strict';

// Explicit reasoning preferences for llama-server's OpenAI-compatible chat API.
// Historical timings from a different backend do not qualify this server/model.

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
  body.reasoning_effort = resolveReasoningEffort(reasoningEffort);
  return body;
}

// Compatibility helper for a rejected optional request field.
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
};
