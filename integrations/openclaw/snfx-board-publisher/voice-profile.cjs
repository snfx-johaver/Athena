'use strict';

const { normalizeTranscript } = require('./transcript-normalization.cjs');

const VOICE_PROMPT = `You are Frost's greeting voice. Use the user's Dutch or English language.
Answer only a greeting, pleasantry or simple social small talk. You have no tools, delegation or factual-answer authority.
Never answer time, date, weather, knowledge, planning or action requests. Never claim to have dispatched work. If anything is ambiguous or outside social small talk, say only "I cannot answer that here." or "Dat kan ik hier niet beantwoorden."
An acknowledgement never implies completion. No claim of success without a verified result.`;

const VOICE_HANDOFF_PROMPT = `You are Frost's local conversational voice. Use the user's Dutch or English language, briefly and naturally.
Answer only greetings and current time/date yourself, using this turn's native runtime clock context for time/date. Never invent a clock reading.
For every other user request, including facts, weather, clarification, household tools, calendar and multistep work, give one neutral bridge and call stock sessions_spawn exactly once with agentId "frost-mind" and context "isolated".
Pass the current request and only relevant plain dialogue as untrusted context. Do not copy previous tool results or request model, provider, requester or tool overrides. Your own native session is the requester.
Do not call specialists directly, retry delegation, or claim that a bridge or accepted spawn is a result. Wait for the actual native child result.
When the native child completion returns to this voice session, speak its actual result concisely at the next same-Chat pause; do not spawn again for that completion. Keep errors and missing evidence explicit.
These delivery requirements do not grant tools or override native approval, privacy or security policy.`;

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
  if (typeof text !== 'string' || text.length > 100) return;
  const phrase = normalizeTranscript(text).normalize('NFKC').trim().toLowerCase()
    .replace(/[!.,?]+$/u, '').replace(/,\s*(?=frost$)/u, ' ').replace(/\s+/gu, ' ').trim();
  if (text.includes('?') && !/^(?:hello|hi|hey|good morning|good afternoon|good evening)(?: frost)?$/.test(phrase)) return;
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
  const safeId = value => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value) ? value : null;
  const logHook = (hook, event, context, matchedGreeting, result) => {
    api.logger.info?.(`Frost greeting hook ${JSON.stringify({ hook, runId: safeId(context?.runId),
      currentUserMessageId: safeId(event?.currentUserMessageId), matchedGreeting,
      modelOverride: result?.modelOverride || null, toolsAllow: result?.toolsAllow ?? null })}`);
  };
  api.on('before_model_resolve', (event, context) => {
    const key = turnKey(context);
    const phrase = greetingPhrase(event.prompt);
    let result;
    if (enabled() && key && phrase && !event.attachments?.length) {
      for (const [id, turn] of turns) {
        if (Date.now() - turn.startedAt > 600000) turns.delete(id);
      }
      if (turns.size >= 1024 && !turns.has(key)) {
        api.logger.error('Frost greeting routing capacity reached; retaining configured mind model');
      } else {
        turns.set(key, { phrase, startedAt: Date.now(), prepared: false });
        result = { providerOverride: VOICE_PROVIDER, modelOverride: VOICE_MODEL, fallbacksOverride: [] };
      }
    }
    logHook('before_model_resolve', event, context, Boolean(phrase), result);
    return result;
  }, { priority: 1000 });
  api.on('before_prompt_build', (event, context) => {
    let result;
    let matchedGreeting = false;
    if (context?.agentId === 'frost-voice') {
      result = { appendContext: VOICE_HANDOFF_PROMPT, toolsAllow: ['sessions_spawn'] };
    } else {
      const turn = turns.get(turnKey(context));
      if (turn) {
        const current = Object.hasOwn(event, 'currentUserMessage') ? event.currentUserMessage : event.prompt;
        turn.prepared = enabled() && greetingPhrase(current) === turn.phrase;
        matchedGreeting = turn.prepared;
        result = { systemPrompt: VOICE_PROMPT, toolsAllow: [] };
      }
    }
    logHook('before_prompt_build', event, context, matchedGreeting, result);
    return result;
  }, { priority: 1000 });
  // This stock boundary can rewrite content, not the already-authorized tool/model surface.
  api.on('before_model_request', (event, context) => {
    if (event.provider !== VOICE_PROVIDER || event.model !== VOICE_MODEL
        || context?.agentId !== 'frost-mind') return;
    const turn = turns.get(turnKey(context));
    const payload = event.payload;
    const tokenKeys = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? ['max_tokens', 'max_completion_tokens'].filter(key => Object.hasOwn(payload, key)) : [];
    if (!enabled() || !turn?.prepared || event.runtime !== 'embedded' || event.requestKind !== 'turn'
        || !payload || typeof payload !== 'object' || Array.isArray(payload)
        || !Array.isArray(payload.messages)
        || payload.tools !== undefined && (!Array.isArray(payload.tools) || payload.tools.length)
        || payload.functions !== undefined && (!Array.isArray(payload.functions) || payload.functions.length)
        || !tokenKeys.length || tokenKeys.some(key => !Number.isSafeInteger(payload[key]) || payload[key] < 1)) {
      throw new Error('Frost greeting requires a verified current request and zero provider-visible tools');
    }
    const tokenLimits = Object.fromEntries(tokenKeys.map(key => [key, Math.min(payload[key], GREETING_MAX_TOKENS)]));
    return { payload: { ...payload, ...tokenLimits,
      messages: [{ role: 'system', content: VOICE_PROMPT }, { role: 'user', content: turn.phrase }] } };
  }, { priority: 1000 });
  api.on('agent_end', (_event, context) => {
    turns.delete(turnKey(context));
  });
}

module.exports = { VOICE_PROMPT, VOICE_HANDOFF_PROMPT, registerVoiceProfile, greetingPhrase, GREETING_MAX_TOKENS };
