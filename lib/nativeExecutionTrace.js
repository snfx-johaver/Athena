'use strict';

const MAX_STEPS = 80;
const MAX_TEXT = 6000;
const MAX_BYTES = 160000;
const SECRET_KEY = /password|passwd|secret|token|authorization|cookie|private.?key|api.?key|credential/i;

function displayValue(value, state, depth = 0) {
  if (depth > 12) { state.truncated = true; return '[depth limit]'; }
  if (typeof value === 'string') {
    let result = value
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[^]*?-----END [^-]*PRIVATE KEY-----/g, '[redacted private key]')
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/_.=-]+/gi, '$1 [redacted]')
      .replace(/((?:password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|authorization|cookie)\s*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi, '$1[redacted]')
      .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@');
    if (result.length > MAX_TEXT) { result = result.slice(0, MAX_TEXT) + '\n[truncated]'; state.truncated = true; }
    return result;
  }
  if (Array.isArray(value)) {
    if (value.length > 100) state.truncated = true;
    return value.slice(0, 100).map(item => displayValue(item, state, depth + 1));
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length > 100) state.truncated = true;
    return Object.fromEntries(entries.slice(0, 100).map(([key, item]) => [
      key, SECRET_KEY.test(key) ? '[redacted]' : displayValue(item, state, depth + 1),
    ]));
  }
  return value ?? null;
}

function displayText(value, state) {
  if (typeof value === 'string' && /^[\s]*[{\[]/.test(value)) {
    try { value = JSON.parse(value); } catch { /* Non-JSON tool text is displayed as text. */ }
  }
  const safe = displayValue(value, state);
  const text = typeof safe === 'string' ? safe : JSON.stringify(safe, null, 2);
  if (text.length <= MAX_TEXT) return text;
  state.truncated = true;
  return text.slice(0, MAX_TEXT) + '\n[truncated]';
}

function projectExecutionTrace(history, runId, sessionKey) {
  if (typeof runId !== 'string' || !runId || history?.sessionKey !== sessionKey || typeof history.sessionId !== 'string'
      || !Array.isArray(history.messages) || typeof history.hasMore !== 'boolean') {
    throw new Error('Native execution history identity or coverage is unavailable');
  }
  const steps = [];
  const calls = new Map();
  let observed = false;
  let truncated = history.hasMore;
  for (const message of history.messages) {
    if (message?.__openclaw?.runId !== runId) continue;
    observed = true;
    if (message.__openclaw.truncated === true) truncated = true;
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== 'toolCall' || typeof block.id !== 'string' || !block.id
            || typeof block.name !== 'string' || calls.has(block.id)) continue;
        if (steps.length >= MAX_STEPS) { truncated = true; continue; }
        const state = { truncated: false };
        const step = { id: block.id.slice(0, 256), tool: block.name.slice(0, 256),
          status: 'result_unavailable', input: displayText(block.arguments, state), output: '',
          truncated: state.truncated };
        calls.set(block.id, step);
        steps.push(step);
      }
    }
    if (message.role === 'toolResult' && typeof message.toolCallId === 'string') {
      let step = calls.get(message.toolCallId);
      if (!step) {
        if (steps.length >= MAX_STEPS) { truncated = true; continue; }
        step = { id: message.toolCallId.slice(0, 256),
          tool: String(message.toolName || 'Native tool').slice(0, 256),
          input: 'Input not retained in this history window.', output: '', status: 'result_unavailable' };
        calls.set(message.toolCallId, step);
        steps.push(step);
        truncated = true;
      }
      const state = { truncated: false };
      // Only public tool output is relayed, never thinking blocks or system prompts.
      step.output = displayText(typeof message.content === 'string' ? message.content
        : (message.content || []).filter(block => block?.type === 'text').map(block => block.text).join('\n'), state);
      step.status = message.isError === true ? 'failed' : 'result_received';
      step.truncated = step.truncated || state.truncated || message.__openclaw.truncated === true;
    }
  }
  const bounded = [];
  let bytes = 0;
  for (const step of steps) {
    const size = Buffer.byteLength(JSON.stringify(step));
    if (bytes + size > MAX_BYTES) { truncated = true; break; }
    bytes += size;
    bounded.push(step);
    if (step.truncated || step.status === 'result_unavailable') truncated = true;
  }
  return { status: observed ? 'available' : 'unavailable', runId, steps: bounded,
    truncated, reason: observed ? null : 'run_not_retained_in_history_window',
    scope: 'This reply’s recorded tool operations only; background descendants and physical effects are not verified.' };
}

module.exports = { projectExecutionTrace };
