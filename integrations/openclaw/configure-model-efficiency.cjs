'use strict';

const NATIVE_DEFERRED_TOOL_CONTRACT = [
  '## Native deferred tool contract',
  'Use a directly visible tool when available. In Code Mode, use the provided global catalog.search, inspect the callable handle with handle.describe(), then await handle(object). Do not shadow catalog, assume ambient fetch/import/require, or mix Code Mode with Tool Search dispatch.',
  'Use only declared functions. In Tool Search mode, for a deferred capability, search once and invoke the dispatcher declared in the current function schemas with the exact returned ID and args matching its declared schema; reuse that ID and schema for related calls in this run.',
  'Never call a deferred name directly or flatten/stringify args. After an argument error, correct the call from the schema instead of retrying it unchanged.',
].join('\n');

const NATIVE_TOOL_GUIDANCE = [
  '## Efficient native tool use',
  'Answer ordinary knowledge questions directly; do not discover tools unless the request needs them.',
  'Prefer current native capabilities, bundled skills and already configured official or maintained service integrations over duplicate custom implementations. Use Athena-specific bridges where its widgets, external knowledge store or effect receipts require them. A replacement must preserve the selected account and target, required features, privacy, current authority, approvals and recovery semantics; a similar tool name is not equivalence. Do not install a replacement, reauthenticate, widen permissions or switch local access to cloud access merely to follow this preference.',
  'Outside Code Mode, only names in the current function schemas are directly callable. In Tool Search tools mode, listed deferred names are not callable functions.',
  'Use directly visible tools without discovery. In Code Mode, discover with the global catalog.search, inspect handle.describe() and await the callable handle with an argument object; never shadow catalog or assume ambient fetch, import or require. Otherwise use the Tool Search contract actually declared by the current runtime.',
  'Search in English for the capability or exact tool name. Read the returned input signature; in Tool Search mode, use tool_describe when nested arguments are unclear.',
  'In Tool Search mode, call a deferred tool through the dispatcher declared in the current function schemas with {id: the exact discovered ID, args: an object matching its schema}. Reuse that ID and schema for related calls in this run; search or describe again only if the needed capability or schema changes. Do not call the bare deferred name, flatten args, or stringify nested objects.',
  'A tool-not-found or argument-validation error is not evidence that the source is unavailable. Correct the call using its schema before reporting source availability; do not repeat the same invalid call.',
  'Browser is Agent-only: HEARTH Chat hands Browser work to an Agent through agent_handoff, default NEXUS/local 27B, without a queue/frontier question. For browser interaction in Agent by text or voice, use the visible native browser tool or discover it through the current native catalogue contract and read its schema. In Tool Search mode, use tool_describe when necessary and invoke deferred browser actions through the dispatcher declared in the current function schemas. In Code Mode, use catalog.search and the callable handle. Do not use computer or require desktop-node pairing to control a Browser view: computer controls a separate paired desktop, and its availability says nothing about native Browser availability. Native clicks and typing use action "act" with a supported kind and its schema-defined fields, not invented top-level actions "click", "type" or "accept".',
  'Use current snapshot refs, never visible button labels as refs, and preserve the invocation-bound browser tab or dashboard. Consent-page buttons are ordinary clicks; JavaScript dialogs use the separate schema-defined dialog action. A CAPTCHA requires manual verification, not a claim that normal browser interaction is unsupported.',
  'Use the least work sufficient for the request: answer from adequate context, obtain a focused fresh observation when needed, or investigate unresolved evidence. These are choices inside this reasoning loop, not separate agents or mandatory stages.',
  'Resolve the intended target and relevant time before lookup or action. Use authorized context or a focused read; ask when essential context is missing. A place or object in a search result is not the user-selected target.',
  'Start with small result counts and focused excerpts; expand only to resolve a specific gap. Stop when sufficient evidence answers the request. Do not fetch more sources merely to lengthen an adequate answer.',
  'HEARTH Chat current facts (office holders, prices, scores, news) require one web_search with only query: answer in 1-2 spoken sentences from the top results, no spoken URLs; web_fetch only when results conflict or are empty. Never answer those facts from memory. Time/date come from runtime context or session_status.',
  'For Agent web or documentation research, obtain evidence before drafting points: use the configured web_search, then web_fetch on the relevant source. Derive the points from the fetched page text, cite its actual finalUrl or url and end with Source: <URL>. A search snippet, prepared key-points string or memory is not fetched-page evidence. Never call ambient fetch in the Code Mode sandbox.',
  'After one failed tool invocation, change the approach or stop; never resend an identical failed tool name and arguments. Correct a schema error from the advertised schema, use a different supported read, or report the blocker. Do not describe a single attempt as repeated errors.',
  'Keep ordinary answers brief. Investigation may use more context and steps, but must make evidence-driven progress. Correct a failed call once using its schema; report a persistent blocker instead of repeating an unchanged attempt.',
  'Complete requested presentation and effects through the existing native tools and lifecycle on both short and long turns. Preserve widgets, real browser interaction, voice, attachments, approvals, cancellation and durable continuation. Widget creation is not browser navigation, a UI request is not rendering proof, and a reply is not action evidence.',
  'When the selected model is local (Ollama or vLLM), do not offer or discover image, audio, video or document generation services, switch to a cloud model, or attempt unavailable generation tools. If asked, explain briefly that generation is unavailable in local-model mode and a capable frontier model must be selected explicitly. Ordinary local replies, existing attachments and application voice playback remain usable.',
  'For requested images, audio, video or documents with a non-local model, discover and use the available native generation or file tools and return their actual media attachments or artifacts. A caption, emoji or description is not the requested file. If the required provider or capability is unavailable, state that explicitly; selecting a frontier chat model does not configure a media provider or authorize new access.',
].join('\n');

function configureExecutionEfficiency(source, {
  searchMaxResults = 3, fetchMaxChars = 6000, midTurnPrecheck,
} = {}) {
  if (!source || typeof source !== 'object' || Array.isArray(source)
      || !source.agents?.defaults || !source.tools
      || !Number.isSafeInteger(searchMaxResults) || searchMaxResults < 1 || searchMaxResults > 10
      || !Number.isSafeInteger(fetchMaxChars) || fetchMaxChars < 1000 || fetchMaxChars > 20000
      || midTurnPrecheck !== undefined && typeof midTurnPrecheck !== 'boolean') {
    throw new Error('Require native defaults/tools and bounded search/fetch defaults');
  }
  const resolved = value => !value || typeof value !== 'object'
    || !Object.hasOwn(value, '$include') && Object.values(value).every(resolved);
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!resolved(source) || !record(source.agents.defaults) || !record(source.tools)
      || ['compaction'].some(key => source.agents.defaults[key] !== undefined && !record(source.agents.defaults[key]))
      || ['web', 'loopDetection'].some(key => source.tools[key] !== undefined && !record(source.tools[key]))
      || ['search', 'fetch'].some(key => source.tools.web?.[key] !== undefined && !record(source.tools.web[key]))
      || source.agents.defaults.compaction?.midTurnPrecheck !== undefined
        && !record(source.agents.defaults.compaction.midTurnPrecheck)) {
    throw new Error('Require resolved object-valued native execution settings');
  }
  for (const [label, value] of [
    ['search maxResults', source.tools.web?.search?.maxResults],
    ['fetch maxChars', source.tools.web?.fetch?.maxChars],
    ['fetch maxCharsCap', source.tools.web?.fetch?.maxCharsCap],
  ]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
      throw new Error(`Invalid native ${label}`);
    }
  }
  const compaction = source.agents.defaults.compaction;
  for (const [label, value] of [
    ['compaction enabled', compaction?.enabled],
    ['mid-turn precheck enabled', compaction?.midTurnPrecheck?.enabled],
  ]) {
    if (value !== undefined && typeof value !== 'boolean') throw new Error(`Invalid native ${label}`);
  }
  if (midTurnPrecheck === true && compaction?.enabled === false) {
    throw new Error('Mid-turn context safety requires enabled native compaction');
  }
  const config = structuredClone(source);
  if (midTurnPrecheck !== undefined) {
    const compaction = config.agents.defaults.compaction ||= {};
    compaction.midTurnPrecheck = { ...compaction.midTurnPrecheck, enabled: midTurnPrecheck };
  }
  config.tools.loopDetection = { ...config.tools.loopDetection, enabled: true };
  const web = config.tools.web ||= {};
  web.search = { ...web.search, maxResults: Math.min(web.search?.maxResults ?? searchMaxResults, searchMaxResults) };
  web.fetch = { ...web.fetch, maxChars: Math.min(web.fetch?.maxChars ?? fetchMaxChars,
    web.fetch?.maxCharsCap ?? fetchMaxChars, fetchMaxChars) };
  for (const [label, value] of [['search maxResults', web.search.maxResults], ['fetch maxChars', web.fetch.maxChars]]) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid native ${label}`);
  }
  return config;
}

function configureModelEfficiency(source, { model, thinking = 'off', searchDefaultLimit = 3 } = {}) {
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  function resolved(value) {
    if (!value || typeof value !== 'object') return true;
    return !Object.hasOwn(value, '$include') && Object.values(value).every(resolved);
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)
      || !resolved(source)
      || typeof model !== 'string' || !/^[a-z0-9_-]+\/[^/\s]+$/i.test(model)
      || !['off', 'low'].includes(thinking)
      || !Number.isSafeInteger(searchDefaultLimit) || searchDefaultLimit < 1 || searchDefaultLimit > 20) {
    throw new Error('Supply a resolved configuration, explicit provider/model, off or low thinking, and a bounded search limit');
  }
  const [provider, id] = model.split('/');
  const definitions = source.models?.providers?.[provider]?.models;
  const matches = Array.isArray(definitions) ? definitions.filter(entry => record(entry) && entry.id === id) : [];
  if (matches.length !== 1 || !matches[0].reasoning
      || matches[0].compat?.thinkingFormat !== 'qwen-chat-template') {
    throw new Error('Require one configured reasoning model with native qwen-chat-template compatibility');
  }
  if (!record(source.agents?.defaults) || !record(source.tools?.toolSearch)
      || source.tools.toolSearch.enabled !== true || source.tools.toolSearch.mode !== 'tools') {
    throw new Error('Require existing native agent defaults and enabled tools-mode discovery');
  }
  const config = structuredClone(source);
  if (config.agents.defaults.models !== undefined && !record(config.agents.defaults.models)) {
    throw new Error('Native model defaults must be an object');
  }
  const models = config.agents.defaults.models ||= {};
  if (Object.hasOwn(models, model) && !record(models[model])) {
    throw new Error('Native model defaults must contain objects');
  }
  const entry = models[model] ||= {};
  if (!record(entry) || entry.params !== undefined && !record(entry.params)) {
    throw new Error('Native model parameters must be an object');
  }
  const params = entry.params ||= {};
  params.thinking = thinking;
  for (const key of ['chat_template_kwargs', 'chatTemplateKwargs']) {
    if (params[key] !== undefined) {
      if (!params[key] || typeof params[key] !== 'object' || Array.isArray(params[key])) {
        throw new Error('Template parameters must be an object');
      }
      delete params[key].enable_thinking;
    }
  }
  for (const key of ['extra_body', 'extraBody']) {
    if (params[key] !== undefined) {
      if (!record(params[key])) throw new Error('Extra-body parameters must be an object');
      for (const alias of ['chat_template_kwargs', 'chatTemplateKwargs']) {
        const kwargs = params[key][alias];
        if (kwargs !== undefined) {
          if (!record(kwargs)) throw new Error('Extra-body template parameters must be an object');
          delete kwargs.enable_thinking;
        }
      }
    }
  }
  const maximum = config.tools.toolSearch.maxSearchLimit ?? 20;
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 50 || searchDefaultLimit > maximum) {
    throw new Error('Default search limit must fit the existing native maximum');
  }
  config.tools.toolSearch.searchDefaultLimit = searchDefaultLimit;
  return config;
}

module.exports = {
  configureModelEfficiency, configureExecutionEfficiency, NATIVE_DEFERRED_TOOL_CONTRACT, NATIVE_TOOL_GUIDANCE,
};
