'use strict';

const VOICE_PROMPT = `You are Frost's greeting voice. Use the user's Dutch or English language.
Answer only a greeting, pleasantry or simple social small talk. You have no tools, delegation or factual-answer authority.
Never answer time, date, weather, knowledge, planning or action requests. Never claim to have dispatched work. If anything is ambiguous or outside social small talk, say only "I cannot answer that here." or "Dat kan ik hier niet beantwoorden."
An acknowledgement never implies completion. No claim of success without a verified result.`;

function registerVoiceProfile(api) {
  api.on('before_prompt_build', (_event, context) =>
    context?.agentId === 'frost-voice' ? { systemPrompt: VOICE_PROMPT } : undefined,
  { priority: 1000 });
}

module.exports = { VOICE_PROMPT, registerVoiceProfile };
