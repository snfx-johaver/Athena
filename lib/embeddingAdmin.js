'use strict';

const DEFAULT_EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || 'nomic-embed-text:latest';
const configuredDimensions = Number.parseInt(process.env.EMBEDDING_DIMENSIONS || '768', 10);
const DEFAULT_EMBEDDING_DIMENSIONS = Number.isInteger(configuredDimensions)
  && configuredDimensions > 0
  && configuredDimensions <= 65535
  ? configuredDimensions
  : 768;
const PROBE_TEXT = 'Athena embedding compatibility probe';

function normaliseEmbeddingSettings(update = {}, current = {}) {
  const model = String(update.model || current.model || DEFAULT_EMBEDDING_MODEL).trim().slice(0, 200);
  const dimensions = Number.parseInt(
    update.dimensions ?? current.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS,
    10
  );
  if (!model) throw new Error('Embedding model is required');
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 65535) {
    throw new Error('Embedding dimensions must be between 1 and 65535');
  }
  return {
    ...current,
    enabled: update.enabled === true,
    model,
    dimensions,
  };
}

function needsCompatibilityProbe(current = {}, next = {}) {
  return next.enabled === true && (
    current.enabled !== true
    || String(current.model || '') !== next.model
    || Number.parseInt(current.dimensions, 10) !== next.dimensions
  );
}

function safeProbeError(error, next) {
  const message = String(error && error.message || '');
  const mismatch = message.match(/Embedding dimension mismatch: expected (\d+), received ([\w-]+)/);
  if (mismatch) {
    return `Embedding compatibility check failed: expected ${mismatch[1]} dimensions but model "${next.model}" returned ${mismatch[2]}`;
  }
  const status = message.match(/Embedding generation failed \(HTTP (\d{3})\)/);
  if (status) {
    return `Embedding model "${next.model}" is unavailable or rejected (HTTP ${status[1]})`;
  }
  if (/non-finite/i.test(message)) {
    return `Embedding model "${next.model}" returned invalid numeric values`;
  }
  return `Embedding compatibility check failed for model "${next.model}"`;
}

function deriveEmbeddingState({ enabled, indexing, lastError, status = {} }) {
  if (!enabled) return 'disabled';
  if (indexing) return 'indexing';
  if (lastError) return 'error';
  return status.indexedSources === status.totalSources && status.legacyRows === 0
    ? 'ready'
    : 'needs_rebuild';
}

async function applyEmbeddingUpdate({
  current,
  update,
  runtime,
  probe,
  persist,
  startRebuild,
}) {
  const next = normaliseEmbeddingSettings(update, current);
  const shouldRebuild = needsCompatibilityProbe(current, next);
  if (shouldRebuild && runtime.indexing) {
    const error = new Error('Embedding rebuild already in progress; wait before changing embedding configuration');
    error.statusCode = 409;
    throw error;
  }
  if (shouldRebuild) {
    try {
      await probe(next, PROBE_TEXT);
    } catch (cause) {
      const error = new Error(safeProbeError(cause, next));
      error.statusCode = 400;
      throw error;
    }
  }
  await persist(next);
  if (shouldRebuild) startRebuild(next);
  return { next, rebuildStarted: shouldRebuild };
}

function createRebuildController({ runtime, rebuild, logError = () => {} }) {
  function start(config, limit = 100) {
    if (runtime.indexing) return false;
    runtime.indexing = true;
    runtime.lastError = '';
    runtime.lastRun = null;
    runtime.promise = Promise.resolve()
      .then(() => rebuild(config, limit))
      .then((stats) => {
        runtime.lastRunAt = new Date().toISOString();
        runtime.lastRun = stats;
        if (stats.failed > 0) {
          runtime.lastError = `${stats.failed} source${stats.failed === 1 ? '' : 's'} failed to index`;
        }
        return stats;
      })
      .catch((error) => {
        runtime.lastError = String(error && error.message || 'Embedding rebuild failed');
        logError(error);
        return null;
      })
      .finally(() => {
        runtime.indexing = false;
      });
    return true;
  }
  return {
    start,
    waitForIdle() {
      return runtime.promise || Promise.resolve(null);
    },
  };
}

module.exports = {
  DEFAULT_EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL,
  PROBE_TEXT,
  applyEmbeddingUpdate,
  createRebuildController,
  deriveEmbeddingState,
  needsCompatibilityProbe,
  normaliseEmbeddingSettings,
  safeProbeError,
};
