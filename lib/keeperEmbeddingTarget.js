'use strict';

const { createHash } = require('node:crypto');
const { connectionBase } = require('./llamaConnection');

function keeperEmbeddingTarget(env = process.env) {
  if (env.KEEPER_EMBEDDING_TARGET_ENABLED !== 'true') return null;
  const { KEEPER_EMBEDDING_TARGET_URL: url, KEEPER_EMBEDDING_TARGET_MODEL: model,
    KEEPER_EMBEDDING_TARGET_DIMENSIONS: rawDimensions, KEEPER_EMBEDDING_TARGET_GENERATION: generation } = env;
  if (!url || !model || model !== model.trim() || model.length > 200 || /[\u0000-\u001f\u007f]/.test(model)
      || !generation || !/^[a-zA-Z0-9._-]{1,100}$/.test(generation)
      || !/^[1-9]\d*$/.test(rawDimensions || '')) {
    throw new Error('keeper_embedding_target_configuration_invalid');
  }
  const dimensions = Number(rawDimensions);
  if (!Number.isSafeInteger(dimensions) || dimensions > 65535) {
    throw new Error('keeper_embedding_target_configuration_invalid');
  }
  const baseUrl = connectionBase(url).replace(/\/v1$/, '');
  const identity = createHash('sha256').update(JSON.stringify([baseUrl, model, dimensions, generation])).digest('hex');
  return { baseUrl, apiKey: env.KEEPER_EMBEDDING_TARGET_KEY || '', model, dimensions,
    indexIdentity: `keeper-generation:${identity}` };
}

function activeKeeperEmbeddingTarget(env = process.env) {
  if (env.KEEPER_EMBEDDING_TARGET_ACTIVATE !== 'true') return null;
  const target = keeperEmbeddingTarget(env);
  if (!target) throw new Error('keeper_embedding_target_configuration_invalid');
  return target;
}

module.exports = { keeperEmbeddingTarget, activeKeeperEmbeddingTarget };
