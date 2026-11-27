(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXMediaModelPolicy = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  function supportsImages(model) {
    return !!model && Array.isArray(model.input) && model.input.includes('image');
  }

  function eligible(model, experience) {
    return supportsImages(model) && typeof model.id === 'string'
      && model.available !== false && (!model.runtime || model.runtime === 'openclaw')
      && !['unhealthy', 'unavailable'].includes(model.health)
      && (experience === 'chat' || !(model.toolSupport === false || model.supportsTools === false
        || model.capabilities?.tools === false || model.capabilities?.['tool-use'] === false));
  }

  // Call only for image turns. Text selection remains owned by the existing policies.
  function selectMediaModel(models, { manualModel, experience = 'chat' } = {}) {
    if (!Array.isArray(models)) throw new Error('Invalid OpenClaw model catalogue');
    if (!['chat', 'agent', 'code'].includes(experience)) throw new Error('Invalid Frost experience');
    const manual = manualModel && models.find(model => model?.id === manualModel);
    if (manual && eligible(manual, experience)) return { selectedModel: manual.id };
    const provider = manual?.owned_by || (typeof manualModel === 'string' ? manualModel.split('/')[0] : '');
    const candidates = models.filter(model => eligible(model, experience)).sort((a, b) => {
      const rank = model => [
        provider && (model.owned_by || model.id.split('/')[0]) === provider ? 1 : 0,
        manual?.dataBoundary && model.dataBoundary === manual.dataBoundary ? 1 : 0,
        model.health === 'degraded' ? 0 : 1,
        experience === 'code' ? model.codingPriority ?? 0 : 0,
      ];
      const left = rank(a);
      const right = rank(b);
      for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return right[i] - left[i];
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const selected = candidates[0];
    if (!selected) return { selectedModel: null,
      fallback: 'No available native image-input model supports this experience. Configure one in the OpenClaw catalogue.' };
    const changedBoundary = manual?.dataBoundary && selected.dataBoundary !== manual.dataBoundary;
    return { selectedModel: selected.id, ...(manualModel ? {
      fallback: `The selected model cannot accept images in ${experience}; selected ${selected.id} instead.`
        + (changedBoundary ? ` Data boundary changes to ${selected.dataBoundary}.` : ''),
    } : {}) };
  }

  return { supportsImages, selectMediaModel };
}));
