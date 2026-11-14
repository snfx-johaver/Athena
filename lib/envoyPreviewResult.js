'use strict';

const { isIP } = require('node:net');
const FIELDS = ['agent', 'status', 'title', 'body', 'sources', 'approval_required', 'scheduled_at', 'published'];

function fail(reason) {
  throw new Error(`Invalid ENVOY preview: ${reason}`);
}

function rejectDuplicateKeys(source) {
  const seen = new Set();
  let depth = 0;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') depth -= 1;
    else if (char === '"') {
      const start = index;
      index += 1;
      while (index < source.length && source[index] !== '"') {
        if (source[index] === '\\') index += 1;
        index += 1;
      }
      let next = index + 1;
      while (/\s/u.test(source[next] || '') && next < source.length) next += 1;
      if (depth === 1 && source[next] === ':') {
        const key = JSON.parse(source.slice(start, index + 1));
        if (seen.has(key)) fail('duplicate field');
        seen.add(key);
      }
    }
  }
}

function publicUrl(value) {
  if (typeof value !== 'string' || /[\s\u0000-\u001f\u007f]/u.test(value)) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && !url.username && !url.password
    && !isIP(url.hostname) && !url.hostname.startsWith('[')
    && url.hostname.includes('.') && !url.hostname.endsWith('.')
    && !/\.(?:local|internal|localhost)$/i.test(url.hostname);
}

function normaliseEnvoyPreview(text, evidence, expectedModel) {
  if (typeof expectedModel !== 'string' || !expectedModel.trim()
      || expectedModel !== expectedModel.trim()) fail('configured model');
  if (typeof text !== 'string' || Array.from(text).length > 1200) fail('text bound');
  const raw = text.trim();
  const fence = /^```json\r?\n([\s\S]*?)\r?\n```$/u.exec(raw);
  const source = fence ? fence[1] : raw;
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    fail('closed JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== FIELDS.length
      || FIELDS.some(key => !Object.hasOwn(value, key))) fail('closed fields');
  rejectDuplicateKeys(source);
  if (value.agent !== 'envoy' || value.status !== 'preview'
      || value.approval_required !== true || value.scheduled_at !== null
      || value.published !== false) fail('approval state');
  if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 160
      || /AI Loop|#\d|\b(?:episode|part|edition)\s+\d/i.test(value.title)) fail('unverified series');
  if (typeof value.body !== 'string' || !value.body.trim()
      || value.body.trim().split(/\s+/u).length > 120) fail('body bound');
  if (/AI Loop|#\d|\b(?:episode|part|edition)\s+\d/i.test(value.body)) fail('unverified series');
  if (!Array.isArray(value.sources) || value.sources.length < 1 || value.sources.length > 2
      || new Set(value.sources).size !== value.sources.length
      || value.sources.some(url => !publicUrl(url))) fail('public sources');
  if (!evidence || evidence.runtimeId !== 'openclaw' || evidence.agentId !== 'envoy'
      || evidence.provider !== 'ollama' || evidence.model !== expectedModel
      || !Array.isArray(evidence.toolCalls) || !Array.isArray(evidence.toolResults)) fail('runtime evidence');
  const calls = evidence.toolCalls;
  const results = evidence.toolResults;
  if (calls.length < 1 || calls.length > 3
      || new Set(calls.map(call => call.id)).size !== calls.length
      || calls.some(call => typeof call.id !== 'string' || !call.id || call.name !== 'web_search')
      || results.length !== calls.length) fail('actual tool boundary');
  const resultIds = new Set();
  for (const result of results) {
    if (!calls.some(call => call.id === result.toolCallId) || resultIds.has(result.toolCallId)
        || result.toolName !== 'web_search' || result.isError !== false
        || typeof result.text !== 'string') fail('tool result evidence');
    resultIds.add(result.toolCallId);
  }
  const returnedUrls = new Set(results.flatMap(result =>
    result.text.match(/https:\/\/[^\s"'<>`\\]+/gu) || []));
  if (value.sources.some(url => !returnedUrls.has(url))) fail('unreturned source');
  return {
    preview: value,
    normalization: fence ? 'single-json-fence' : 'none',
    rawCharacters: Array.from(text).length,
    actualSearchCalls: calls.length,
    runtimeId: evidence.runtimeId,
    agentId: evidence.agentId,
    provider: evidence.provider,
    model: evidence.model,
  };
}

module.exports = { normaliseEnvoyPreview, publicUrl, rejectDuplicateKeys };
