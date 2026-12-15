'use strict';

const VOICE_PROMPT = `You are Frost's greeting voice. Use the user's Dutch or English language.
Answer only a greeting, pleasantry or simple social small talk. You have no tools, delegation or factual-answer authority.
Never answer time, date, weather, knowledge, planning or action requests. Never claim to have dispatched work. If anything is ambiguous or outside social small talk, say only "I cannot answer that here." or "Dat kan ik hier niet beantwoorden."
An acknowledgement never implies completion. No claim of success without a verified result.`;

const GREETINGS = new Set([
  'hoi', 'hoi frost', 'hallo', 'hallo frost', 'hey', 'hey frost',
  'goedemorgen', 'goedemiddag', 'goedenavond', 'welterusten',
  'dankjewel', 'dank je wel', 'bedankt', 'heel erg bedankt',
  'hoe gaat het', 'hoe gaat het met je', 'goedemorgen hoe gaat het',
  'tot ziens', 'tot later', 'fijne dag',
  'hello', 'hello frost', 'hi', 'hi frost', 'good morning', 'good afternoon',
  'good evening', 'good night', 'thanks', 'thank you', 'thanks for your help',
  'how are you', 'good morning how are you', 'goodbye', 'see you later', 'have a nice day',
]);
const VOICE_PROVIDER = 'llama-voice';
const VOICE_MODEL = 'qwen3-4b-instruct-2507';
const GREETING_MAX_TOKENS = 256;

function greetingPhrase(text) {
  if (typeof text !== 'string' || text.length > 100 || text.includes('?')) return;
  const phrase = text.normalize('NFKC').trim().toLowerCase()
    .replace(/[!.,]+$/u, '').replace(/\s+/gu, ' ').trim();
  return GREETINGS.has(phrase) ? phrase : undefined;
}

function turnKey(context) {
  if (context?.agentId !== 'frost-mind' || context.trigger !== 'user'
      || context.inputProvenance && context.inputProvenance.kind !== 'external_user'
      || [context.runId, context.sessionKey, context.sessionId].some(value =>
        typeof value !== 'string' || !value)) return;
  return JSON.stringify([context.runId, context.sessionKey, context.sessionId]);
}

function registerVoiceProfile(api) {
  const turns = new Map();
  const enabled = () => api.runtime?.config?.current?.()?.plugins?.entries?.['snfx-board-publisher']
    ?.config?.greetingModelRouting === true;
  api.on('before_model_resolve', (event, context) => {
    if (!enabled()) return;
    const key = turnKey(context);
    const phrase = greetingPhrase(event.prompt);
    if (!key || !phrase || event.attachments?.length) return;
    for (const [id, turn] of turns) {
      if (Date.now() - turn.startedAt > 600000) turns.delete(id);
    }
    if (turns.size >= 1024 && !turns.has(key)) {
      api.logger.error('Frost greeting routing capacity reached; retaining configured mind model');
      return;
    }
    turns.set(key, { phrase, startedAt: Date.now(), prepared: false });
    return { providerOverride: VOICE_PROVIDER, modelOverride: VOICE_MODEL, fallbacksOverride: [] };
  }, { priority: 1000 });
  api.on('before_prompt_build', (event, context) => {
    if (context?.agentId === 'frost-voice') return { systemPrompt: VOICE_PROMPT, toolsAllow: [] };
    const turn = turns.get(turnKey(context));
    if (!turn) return;
    const current = Object.hasOwn(event, 'currentUserMessage') ? event.currentUserMessage : event.prompt;
    turn.prepared = enabled() && greetingPhrase(current) === turn.phrase;
    return { systemPrompt: VOICE_PROMPT, toolsAllow: [] };
  }, { priority: 1000 });
  // This stock boundary can rewrite content, not the already-authorized tool/model surface.
  api.on('before_model_request', (event, context) => {
    if (event.provider !== VOICE_PROVIDER || event.model !== VOICE_MODEL
        || context?.agentId !== 'frost-mind') return;
    const turn = turns.get(turnKey(context));
    const payload = event.payload;
    if (!enabled() || !turn?.prepared || event.runtime !== 'embedded' || event.requestKind !== 'turn'
        || !payload || typeof payload !== 'object' || Array.isArray(payload)
        || !Array.isArray(payload.messages)
        || payload.tools !== undefined && (!Array.isArray(payload.tools) || payload.tools.length)
        || payload.functions !== undefined && (!Array.isArray(payload.functions) || payload.functions.length)
        || !Number.isSafeInteger(payload.max_tokens) || payload.max_tokens < 1) {
      throw new Error('Frost greeting requires a verified current request and zero provider-visible tools');
    }
    return { payload: { ...payload, max_tokens: Math.min(payload.max_tokens, GREETING_MAX_TOKENS),
      messages: [{ role: 'system', content: VOICE_PROMPT }, { role: 'user', content: turn.phrase }] } };
  }, { priority: 1000 });
  api.on('agent_end', (_event, context) => {
    turns.delete(turnKey(context));
  });
}

module.exports = { VOICE_PROMPT, registerVoiceProfile, greetingPhrase, GREETING_MAX_TOKENS };
