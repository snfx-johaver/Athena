'use strict';

function capability(model, name) {
  return Array.isArray(model.capabilities) ? model.capabilities.includes(name)
    : model.capabilities?.[name] === true;
}
function eligible(model) {
  return model && typeof model.id === 'string'
    && model.available !== false && (!model.runtime || model.runtime === 'openclaw')
    && !['unhealthy', 'unavailable'].includes(model.health);
}
function tools(model) {
  if (model.toolSupport === false || model.supportsTools === false
      || model.capabilities?.tools === false || model.capabilities?.['tool-use'] === false) return -1;
  return model.toolSupport === true || model.supportsTools === true
    || capability(model, 'tools') || capability(model, 'tool-use') ? 1 : 0;
}
function specialist(model) {
  if (capability(model, 'coding') || capability(model, 'code')) return true;
  if (model.capabilities?.coding === false || model.capabilities?.code === false) return false;
  return /(?:^|[-_/ .])cod(?:e|er|ing|ex)(?:$|[-_/ .])/i.test(model.id + ' ' + model.name);
}
function rank(model) {
  return [
    model.health === 'degraded' ? 0 : 1,
    tools(model),
    model.codingPriority ?? 0,
    specialist(model) ? 1 : 0,
    model.contextWindow ?? model.contextLength ?? 0,
  ];
}
// The only Auto Code ordering: native health/tools, native coding priority,
// native coding capability (name fallback), context, then stable catalogue ID.
function selectCodeModel(models, { manualModel } = {}) {
  if (!Array.isArray(models)) throw new Error('Invalid OpenClaw model catalogue');
  const manual = manualModel && models.find(model => model.id === manualModel && eligible(model));
  if (manual) return { selectedModel: manual.id };
  const candidates = models.filter(model => eligible(model) && tools(model) !== -1).sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return right[i] - left[i];
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const selectedModel = candidates[0]?.id || null;
  const fallback = manualModel ? 'The explicit model is unavailable or unhealthy; Auto Code selected an available native model.'
    : !selectedModel ? 'No available native model with usable tool support is exposed.' : undefined;
  return { selectedModel, ...(fallback ? { fallback } : {}) };
}

module.exports = { selectCodeModel };
