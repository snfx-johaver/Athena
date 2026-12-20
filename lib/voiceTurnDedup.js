'use strict';

const WINDOW_MS = 4000;
const RETENTION_MS = 35000;
const MAX_TURNS = 1024;
const MAX_VARIANTS = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validVoiceTurnId(value) {
  return typeof value === 'string' && UUID.test(value);
}

function words(text) {
  if (typeof text !== 'string' || text.length > 20000) throw new Error('Invalid voice transcript');
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

function overlap(a, b) {
  if (!a.length || !b.length) return 0;
  const counts = new Map();
  for (const word of a) counts.set(word, (counts.get(word) || 0) + 1);
  let common = 0;
  for (const word of b) {
    const remaining = counts.get(word) || 0;
    if (remaining) {
      common++;
      counts.set(word, remaining - 1);
    }
  }
  return 2 * common / (a.length + b.length);
}

function createVoiceTurnDedup({ now = Date.now } = {}) {
  const turns = new Map();
  function remove(key, entry) {
    if (turns.get(key) !== entry) return;
    clearTimeout(entry.timer);
    turns.delete(key);
  }
  return {
    check({ sessionId, turnId, text, startedAt }) {
      if (typeof sessionId !== 'string' || !sessionId || !validVoiceTurnId(turnId)
          || !Number.isFinite(startedAt)) throw new Error('Invalid voice turn identity');
      const current = now();
      const key = JSON.stringify([sessionId, turnId.toLowerCase()]);
      for (const [otherKey, entry] of turns) {
        entry.variants = entry.variants.filter(item => current - item.completedAt < RETENTION_MS);
        if (!entry.variants.length) remove(otherKey, entry);
      }
      let entry = turns.get(key);
      const tokens = words(text);
      if (!tokens.length) return false;
      if (entry?.variants.some(item => Math.abs(startedAt - item.startedAt) <= WINDOW_MS
          && overlap(tokens, item.tokens) >= 0.8)) return true;
      if (!entry) {
        if (turns.size >= MAX_TURNS) throw new Error('Voice duplicate guard capacity exceeded');
        entry = { variants: [], timer: null };
        turns.set(key, entry);
      }
      if (entry.variants.length >= MAX_VARIANTS) throw new Error('Voice turn variant capacity exceeded');
      entry.variants.push({ startedAt, completedAt: current, tokens });
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => remove(key, entry), RETENTION_MS);
      entry.timer.unref?.();
      return false;
    },
  };
}

module.exports = { createVoiceTurnDedup, validVoiceTurnId };
