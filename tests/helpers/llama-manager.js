'use strict';

const assert = require('node:assert/strict');
const { createLlamaModelManager } = require('../../lib/llamaModelManager');

module.exports = async function llamaManagerContracts() {
  const manager = createLlamaModelManager({
    fetchImpl: () => assert.fail('Unsupported management must not send an upstream request'),
  });
  assert.deepEqual(await manager.status(), { status: 'unsupported', reason: 'model_management_not_supported' });
  for (const kind of ['pull', 'copy', 'delete', 'load', 'unload', 'gpu-mode']) {
    await assert.rejects(manager.start({ confirmed: true, kind, model: 'served' }),
      error => error.status === 501 && error.code === 'model_management_not_supported');
  }
  await assert.rejects(manager.cancel('fixture'), error => error.status === 501);
  await manager.stop();
  console.log('  ok  model management is unsupported and makes no upstream requests');
};
