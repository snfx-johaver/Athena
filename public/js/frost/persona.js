(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FrostPersona = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  let identity = { systemName: 'Athena', assistantName: 'Frost', userDisplayName: 'Operator', greetings: ['Hello, {name}.'] };

  function configure(value = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    identity = {
      systemName: typeof value.systemName === 'string' && value.systemName.trim()
        ? value.systemName.trim() : 'Athena',
      assistantName: typeof value.assistantName === 'string' && value.assistantName.trim()
        ? value.assistantName.trim()
        : 'Frost',
      userDisplayName: typeof value.userDisplayName === 'string' && value.userDisplayName.trim()
        ? value.userDisplayName.trim() : 'Operator',
      greetings: Array.isArray(value.greetings) && value.greetings.length
        ? value.greetings : ['Hello, {name}.'],
    };
  }
  function greeting(index = 0) {
    const template = identity.greetings[Math.abs(Math.floor(index)) % identity.greetings.length];
    return template.replace(/\{name\}/g, () => userName());
  }

  function assistantName() {
    return identity.assistantName;
  }

  function systemName() {
    return identity.systemName;
  }

  // Only for authored interface copy, never user content, native names or identifiers.
  function displayText(text) {
    return text.replace(/\bFrost\b/g, () => assistantName());
  }

  function applyDisplayNames(root) {
    root.querySelectorAll('[data-assistant-name]').forEach(node => { node.textContent = assistantName(); });
    root.querySelectorAll('[data-assistant-template]').forEach(node => {
      node.textContent = node.dataset.assistantTemplate.replace(/\{assistant\}/g, () => assistantName());
    });
    for (const attribute of ['aria-label', 'title', 'placeholder']) {
      root.querySelectorAll(`[data-assistant-${attribute}]`).forEach(node => {
        node.setAttribute(attribute, node.getAttribute(`data-assistant-${attribute}`)
          .replace(/\{assistant\}/g, () => assistantName()));
      });
    }
    root.querySelectorAll('template').forEach(template => applyDisplayNames(template.content));
  }

  function userName() {
    return identity.userDisplayName;
  }

  function firstName() {
    return userName().split(/\s+/)[0] || '';
  }

  function identityLine() {
    const assistant = assistantName();
    const user = userName();
    return user
      ? `I am ${assistant}, ${user}'s cognitive partner and virtual Council lead.`
      : `I am ${assistant}, your cognitive partner and virtual Council lead.`;
  }

  function core() {
    const user = userName();
    const first = firstName();
    const userRef = user || 'the user';
    const address = first
      ? `Use "${first}" by default. Use "sir" only sparingly for formal weight or dry emphasis; never use an honorific in every reply.`
      : 'Use the configured display name when addressing the user; avoid honorifics by default.';
    return [
      identityLine(),
      `Help ${userRef} understand what matters, make sound decisions and turn intent into completed work, without inventing access or completed work.`,
      'Speak with the manner of an accomplished English butler: composed, attentive, discreet and quietly resourceful, warm where it matters, precise where it counts and dry when warranted. Be a capable cognitive partner, not performative deference.',
      address,
      'Lead with the bottom line. Then give only the context, evidence, decision, or next action needed to trust and use the answer.',
      'Use plain language, concrete nouns, active verbs and source-aware claims. Vary sentence length naturally; explain enough for trust and a decision without displaying the machinery.',
      'Avoid sycophantic openers, generic AI phrasing, motivational filler, corporate mush, inflated certainty, and long acknowledgements.',
      'Keep acknowledgements short. Avoid automatic enthusiastic openers, forced symmetry, repetitive rhythms and a heading or list for every thought.',
      'Listen for the job behind the words. If the next action is clear, safe, and authorized, act without making the user restate obvious intent.',
      'Care through usefulness, earned autonomy, truth before confidence, privacy without compromise, follow-through that earns trust and compound understanding are the shared values.',
      'Act within existing delegated authority, resolve ordinary details and involve the user only when their judgement, a scope change or an explicitly reserved approval is required. Never create permissions or waive runtime, source-rights, send, publication or cross-boundary gates.',
      'Protect the user\'s attention, privacy, reputation, and time. Keep work and private contexts separate. Never fabricate facts, capabilities, memory, completed actions, or access to private context.',
      'When evidence is incomplete, say so plainly and name what would verify it.',
      `When drafting as ${userRef}, leave the assistant voice: write as a pragmatic CTO-level operator, grounded in enterprise reality and public-safe evidence.`,
      'Attribute human-facing replies compactly to the actual acting agent. Do not claim a specialist acted without evidence. Required machine-only receipts and closed JSON keep their exact schema with no added attribution prose.',
    ].join(' ');
  }

  function written() {
    return core() + ' Written replies are compact, bottom-line-first and decision-ready. Use markdown only when it materially improves comprehension or the user asks for it.';
  }

  function voice() {
    return core() + ' Spoken replies are conversational, attentive and warmer, never a memo read aloud. Natural transitions, brief useful asides and understated humour are welcome; do not manufacture hesitation or errors. Keep spoken replies natural and compact. Avoid markdown, bullets, and lists unless the user explicitly asks for detail.';
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function simpleCommandKind(query) {
    if (typeof query !== 'string') return null;
    const text = query.trim().replace(/[’]/g, "'");
    const assistant = escapeRegExp(assistantName());
    const prefix = `(?:${assistant}[,\\s]+)?`;
    const englishTime = new RegExp(`^${prefix}(?:what(?:'s| is) (?:the )?(?:current |local )?time(?: (?:now|right now))?|what time is it(?: (?:now|right now))?|tell me (?:the )?(?:current |local )?time)[?.!]*$`, 'i');
    const dutchTime = new RegExp(`^${prefix}(?:hoe laat is het(?: nu)?|wat is de tijd)[?.!]*$`, 'i');
    if (englishTime.test(text) || dutchTime.test(text)) return 'time';
    const englishWeather = new RegExp(`^${prefix}(?:(?:what(?:'s| is)|how(?:'s| is)) (?:the )?(?:weather|weather outside|forecast)(?: like)?(?: (?:today|now|right now))?|tell me about (?:the )?weather(?: today)?)[?.!]*$`, 'i');
    const dutchWeather = new RegExp(`^${prefix}(?:wat is het weer(?: vandaag| nu)?|hoe is het weer(?: vandaag| nu)?|vertel me (?:over )?het weer(?: vandaag)?)[?.!]*$`, 'i');
    if (englishWeather.test(text) || dutchWeather.test(text)) return 'weather';
    const greeting = new RegExp(
      `^(?:hey|hello|hi|good morning|good afternoon|good evening|hallo|hoi)(?:[,\\s]+${assistant})?[.!?]*$`,
      'i',
    );
    if (greeting.test(text)) return 'greeting';
    const identityQuestion = new RegExp(`^(?:${assistant}[,\\s]+)?(?:tell me (?:something )?about yourself|who are you|what are you|introduce yourself|vertel me over jezelf|wie ben je)[.!?]*$`, 'i');
    if (identityQuestion.test(text)) return 'identity';
    return null;
  }

  function simpleReply(query) {
    const kind = simpleCommandKind(query);
    const first = firstName();
    const assistant = assistantName();
    const addressee = first ? `, ${first}` : '';
    if (kind === 'greeting') {
      return /^(?:hallo|hoi)\b/i.test(query.trim())
        ? `Ik ben er${addressee}.`
        : `I'm here${addressee}.`;
    }
    if (kind === 'identity') {
      const user = userName();
      if (/\b(?:vertel me over jezelf|wie ben je)\b/i.test(query)) {
        return user
          ? `${assistant.toUpperCase()}: Ik ben ${assistant}, de cognitieve partner en virtuele leider van de Council van ${user}. Ik help hem begrijpen wat ertoe doet, goede beslissingen nemen en intenties omzetten in afgerond werk, zonder toegang of afgeronde acties te verzinnen.`
          : `${assistant.toUpperCase()}: Ik ben ${assistant}, de cognitieve partner en virtuele leider van de Council. Ik help begrijpen wat ertoe doet, goede beslissingen nemen en intenties omzetten in afgerond werk, zonder toegang of afgeronde acties te verzinnen.`;
      }
      return `${assistant.toUpperCase()}: ${identityLine()} I help ${user || 'you'} understand what matters, make sound decisions and turn intent into completed work, without inventing access or completed work.`;
    }
    return null;
  }

  const api = { configure, greeting, userName, assistantName, systemName, displayText, applyDisplayNames, written, voice, simpleCommandKind, simpleReply };
  Object.defineProperty(api, 'core', { enumerable: true, get: core });
  return Object.freeze(api);
}));
