'use strict';

function createLlamaModelManager() {
  function unsupported() {
    throw Object.assign(new Error('model_management_not_supported'), {
      code: 'model_management_not_supported', status: 501,
    });
  }
  return {
    status: async () => ({ status: 'unsupported', reason: 'model_management_not_supported' }),
    start: async () => unsupported(),
    cancel: async () => unsupported(),
    stop: async () => {},
  };
}

module.exports = { createLlamaModelManager };
