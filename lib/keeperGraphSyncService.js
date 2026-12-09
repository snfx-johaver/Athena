'use strict';

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

function createKeeperGraphSyncService({
  syncGraph,
  syncEmbeddings,
  owner,
  enabled = () => true,
  onError,
  intervalMs = DEFAULT_INTERVAL_MS,
  timers = globalThis,
}) {
  if (typeof syncGraph !== 'function') throw new TypeError('Keeper graph sync requires a syncGraph function');
  if (syncEmbeddings !== undefined && typeof syncEmbeddings !== 'function') {
    throw new TypeError('Keeper embedding sync requires a syncEmbeddings function');
  }
  if (typeof owner !== 'string' || !owner.trim()) throw new TypeError('Keeper graph sync requires an owner');
  if (typeof enabled !== 'function') throw new TypeError('Keeper graph sync requires an enabled predicate');
  if (typeof onError !== 'function') throw new TypeError('Keeper graph sync requires an error reporter');
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new TypeError('Keeper graph sync interval must be a positive integer');
  if (typeof timers.setInterval !== 'function' || typeof timers.clearInterval !== 'function') {
    throw new TypeError('Keeper graph sync requires interval timers');
  }

  let started = false;
  let timer = null;
  let inFlight = null;

  function report(error, context) {
    try {
      onError(error, context);
    } catch (reportError) {
      console.error('[Keeper] Graph synchronization error reporter failed:', reportError.message);
    }
  }

  function run(trigger) {
    if (!started) return Promise.resolve(null);
    let shouldSync;
    try {
      shouldSync = enabled();
    } catch (error) {
      report(error, { trigger, stage: 'enabled-check' });
      return Promise.resolve(null);
    }
    if (typeof shouldSync !== 'boolean') {
      report(new TypeError('Keeper graph sync enabled predicate must return a boolean'),
        { trigger, stage: 'enabled-check' });
      return Promise.resolve(null);
    }
    if (!shouldSync) return Promise.resolve(null);
    if (inFlight) return inFlight;

    let task;
    task = Promise.resolve()
      .then(() => syncGraph(owner))
      .catch(error => {
        report(error, { trigger, stage: 'sync' });
        return null;
      })
      .then(async result => {
        if (syncEmbeddings && started) {
          try {
            await syncEmbeddings(owner);
          } catch (error) {
            report(error, { trigger, stage: 'embeddings' });
          }
        }
        return result;
      })
      .finally(() => {
        if (inFlight === task) inFlight = null;
      });
    inFlight = task;
    return task;
  }

  function start() {
    if (started) return false;
    timer = timers.setInterval(() => { void run('interval'); }, intervalMs);
    started = true;
    void run('startup');
    return true;
  }

  async function stop() {
    started = false;
    if (timer !== null) timers.clearInterval(timer);
    timer = null;
    if (inFlight) await inFlight;
  }

  return { start, stop, refresh: () => run('manual') };
}

module.exports = { createKeeperGraphSyncService, DEFAULT_INTERVAL_MS };
