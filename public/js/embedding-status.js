(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.SNFXEmbeddingStatus = api;
  }
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  function format(status) {
    const embedding = status || { state: 'error' };
    const count = `${embedding.indexedSources || 0} of ${embedding.totalSources || 0} sources / ${embedding.indexedChunks || 0} chunks`;
    if (embedding.state === 'disabled') {
      return {
        text: 'Disabled — no embedding or retrieval calls are made',
        className: 'integration-status',
      };
    }
    if (embedding.state === 'indexing') {
      return { text: `Indexing — ${count}`, className: 'integration-status warning' };
    }
    if (embedding.state === 'ready') {
      return {
        text: `Ready — ${count} with ${embedding.model} (${embedding.dimensions} dimensions)`,
        className: 'integration-status connected',
      };
    }
    if (embedding.state === 'needs_rebuild') {
      return {
        text: `Rebuild required — ${count}; legacy or missing rows are not searchable`,
        className: 'integration-status warning',
      };
    }
    return {
      text: `Error — ${embedding.lastError || 'embedding index unavailable'}`,
      className: 'integration-status error',
    };
  }

  return { format };
}));
