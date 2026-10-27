'use strict';

const NATIVE_TOOL_GUIDANCE = [
  '## Efficient native tool use',
  'Answer ordinary knowledge questions directly; do not discover tools unless the request needs them.',
  'Only names in the current function schemas are directly callable. In Tool Search tools mode, listed deferred names are not callable functions.',
  'Search in English for the capability or exact tool name. Read the returned input signature; use tool_describe when nested arguments are unclear.',
  'Call a deferred tool through tool_call with {id: the exact discovered ID, args: an object matching its schema}. Do not call the bare deferred name, flatten args, or stringify nested objects.',
  'A tool-not-found or argument-validation error is not evidence that the source is unavailable. Correct the call using its schema before reporting source availability; do not repeat the same invalid call.',
].join('\n');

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

module.exports = { configureModelEfficiency, NATIVE_TOOL_GUIDANCE };
