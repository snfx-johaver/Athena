import { assertCaller, fail, object, personal, sameBinding, within } from './access.mjs';

const DAY = 86400000;
export const HISTORY_SCHEMA = { type: 'object', additionalProperties: false, properties: {
  after: { type: 'string', format: 'date-time' }, before: { type: 'string', format: 'date-time' },
  limit: { type: 'integer', minimum: 1, maximum: 20 },
  metadataOnly: { type: 'boolean', description: 'Return coverage and counts only, without message text.' },
} };

export function isSignalSource(entry, channel, origin) {
  const source = origin(entry);
  return personal(entry) && entry.chatType === 'direct' && source?.chatType === 'direct'
    && source.provider === 'signal' && channel(entry) === 'signal';
}

export function createSignalReader({ store, getEntry, channel, origin, readPage, now = Date.now }) {
  return async function read(context, input = {}, signal) {
    if (!object(input) || Object.keys(input).some(key => !Object.hasOwn(HISTORY_SCHEMA.properties, key))) {
      fail('invalid-signal-history-request');
    }
    const before = input.before === undefined ? now() : Date.parse(input.before);
    const after = input.after === undefined ? before - DAY : Date.parse(input.after);
    const limit = input.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !Number.isFinite(before)
        || !Number.isFinite(after) || after >= before || before - after > 7 * DAY || before > now() + 1000
        || ['after', 'before'].some(key => input[key] !== undefined
          && (typeof input[key] !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(input[key])))
        || input.metadataOnly !== undefined && typeof input.metadataOnly !== 'boolean') fail('invalid-signal-history-window');
    const captured = store.read();
    function current() {
      signal?.throwIfAborted();
      if (typeof context?.assertInvocationCurrent !== 'function') fail('native-invocation-required');
      context.assertInvocationCurrent();
      const state = store.read();
      if (state.revision !== captured.revision) fail('communications-grant-changed');
      const grant = assertCaller(context, state, getEntry);
      if (!grant.signalRead) fail('signal-history-not-authorized');
      const runtime = context.getRuntimeConfig?.();
      if (runtime?.plugins?.entries?.['snfx-communications']?.enabled !== true) fail('communications-plugin-disabled');
      return grant;
    }
    const grant = current();
    const messages = [], deadline = now() + 8000;
    let scanned = 0, pageCount = 0, scanLimited = false, textTruncated = false;
    for (let sourceIndex = 0; sourceIndex < grant.signalSources.length; sourceIndex++) {
      const binding = grant.signalSources[sourceIndex];
      function sourceCurrent() {
        current();
        const entry = getEntry(grant.agentId, binding.sessionKey);
        if (!sameBinding(binding, entry) || !isSignalSource(entry, channel, origin)) fail('signal-source-changed');
      }
      let cursor;
      sourceCurrent();
      for (let pageIndex = 0; pageIndex < 5; pageIndex++) {
        if (pageCount >= 5) { scanLimited = true; break; }
        sourceCurrent();
        if (now() >= deadline) fail('signal-history-read-timeout');
        pageCount++;
        const page = await within(readPage({ agentId: grant.agentId, sessionKey: binding.sessionKey,
          sessionId: binding.sessionId, limit: 20, ...(cursor ? { cursor } : {}) }),
        Math.min(2000, deadline - now()), 'signal-history-read-timeout');
        sourceCurrent();
        if (!object(page) || !Array.isArray(page.items) || page.items.length > 20
            || page.nextCursor !== undefined && (typeof page.nextCursor !== 'string' || page.nextCursor.length > 1200)) {
          fail('invalid-native-history-page');
        }
        for (const item of page.items) {
          scanned++;
          if (!object(item)) fail('invalid-native-history-item');
          if (!['userMessage', 'agentMessage'].includes(item.type)) continue;
          const timestamp = Date.parse(item.timestamp);
          if (!Number.isFinite(timestamp)) fail('invalid-native-message-time');
          if (timestamp < after || timestamp >= before) continue;
          if (typeof item.text !== 'string' || item.text.length > 6000) fail('invalid-native-message-text');
          const text = [...item.text].slice(0, 1000).join('');
          const truncated = item.truncated === true || text.length !== item.text.length;
          textTruncated ||= truncated;
          messages.push({ source: sourceIndex + 1, direction: item.type === 'userMessage' ? 'received' : 'assistant',
            timestamp: new Date(timestamp).toISOString(),
            ...(input.metadataOnly ? {} : { text, truncated }) });
        }
        if (!page.nextCursor) break;
        if (pageIndex === 4) scanLimited = true;
        cursor = page.nextCursor;
      }
    }
    current();
    messages.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const selected = messages.slice(0, limit);
    const result = { source: 'signal-ingested-personal-transcripts', coverage: {
      scope: 'Explicitly authorized personal Signal conversations already ingested by this agent, not the account inbox.',
      missingHistory: true, groupsExcluded: true, earlierOrUnreceivedMessagesExcluded: true,
      after: new Date(after).toISOString(), before: new Date(before).toISOString(),
      sourceCount: grant.signalSources.length, scannedItems: scanned,
      scanLimited, resultLimited: messages.length > limit, textTruncated,
    }, count: selected.length, ...(input.metadataOnly ? {} : { messages: selected }) };
    if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 96 * 1024) fail('signal-history-output-too-large');
    return result;
  };
}
