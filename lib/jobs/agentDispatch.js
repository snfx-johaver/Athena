'use strict';

const BACKGROUND_CONCURRENCY = 2;

function createAgentDispatcher(options = {}) {
  const service = options.service;
  const logger = options.logger || console;
  const pending = new Map();
  const background = new Map();
  const foreground = new Map();
  const nativePending = new Map();
  const nativeActive = new Map();
  const admissions = new Map();
  let recoveryTimer = null;
  let nativeQueueTimer = null;
  let recovery = null;
  let started = false;
  let closing = false;
  let pumping = false;
  let nativePumping = false;

  function queueNativeModelTask(taskId, key, foregroundTask) {
    nativePending.set(taskId, { key, foregroundTask });
  }

  function recover() {
    if (recovery) return recovery;
    recovery = (async () => {
      await service.recoverStaleTasks();
      if (options.recoverActions) {
        const actions = await options.recoverActions();
        if (actions.length) {
          logger.warn(`[Agent Dispatcher] Recovered ${actions.length} stale board actions without replay`);
        }
      }
    })().catch((error) => {
      logger.error('[Agent Dispatcher] Stale recovery failed:', error.message);
    }).finally(() => { recovery = null; });
    return recovery;
  }

  function execute(taskId, foregroundTask, nativeQueueKey = null) {
    const active = foregroundTask ? foreground : background;
    const execution = Promise.resolve().then(() => service.executeTask(taskId)).catch((error) => {
      logger.error(`[Agent Dispatcher] Task ${taskId} failed:`, error.message);
    }).finally(() => {
      active.delete(taskId);
      if (nativeQueueKey && nativeActive.get(nativeQueueKey) === taskId) {
        nativeActive.delete(nativeQueueKey);
      }
      pump();
    });
    active.set(taskId, execution);
    return execution;
  }

  function pumpNative() {
    if (!started || closing || nativePumping || !nativePending.size) return;
    nativePumping = true;
    void (async () => {
      for (const [taskId, queued] of [...nativePending]) {
        const { key, foregroundTask } = queued;
        if (nativeActive.has(key)) continue;
        if (!foregroundTask && background.size >= BACKGROUND_CONCURRENCY) continue;
        let dispatchable;
        try {
          dispatchable = await service.canDispatchTask(taskId);
        } catch (error) {
          logger.warn(`[Agent Dispatcher] Native queue state is unconfirmed for ${taskId}:`, error.message);
          continue;
        }
        if (closing || nativePending.get(taskId) !== queued) continue;
        if (!dispatchable) {
          nativePending.delete(taskId);
          continue;
        }
        let available = true;
        try {
          if (service.isNativeForegroundModelAvailable) {
            available = await service.isNativeForegroundModelAvailable(taskId, key);
          }
        } catch (error) {
          available = false;
          logger.warn(`[Agent Dispatcher] Native model availability is unconfirmed for ${taskId}:`, error.message);
        }
        if (closing || !available || nativeActive.has(key) || nativePending.get(taskId) !== queued) continue;
        if (!foregroundTask && background.size >= BACKGROUND_CONCURRENCY) continue;
        nativePending.delete(taskId);
        nativeActive.set(key, taskId);
        execute(taskId, foregroundTask, key);
      }
    })().finally(() => { nativePumping = false; });
  }

  function pump() {
    if (!started || closing || pumping) return;
    pumping = true;
    queueMicrotask(() => {
      pumping = false;
      while (started && !closing && background.size < BACKGROUND_CONCURRENCY && pending.size) {
        const taskId = pending.keys().next().value;
        pending.delete(taskId);
        if (!background.has(taskId) && !foreground.has(taskId)) execute(taskId, false);
      }
      pumpNative();
    });
  }

  async function enqueue(taskId) {
    if (closing) throw new Error('Task dispatcher is closing');
    if (ownsTask(taskId)) return true;
    let admission = admissions.get(taskId);
    if (!admission) {
      admission = { pending: 0 };
      admissions.set(taskId, admission);
    }
    admission.pending += 1;
    const isCurrent = () => !closing && admissions.get(taskId) === admission;
    try {
      const nativeQueueKey = await service.nativeForegroundQueueKey?.(taskId);
      const foregroundTask = await service.isNativeForegroundTask?.(taskId);
      const nativeForegroundTask = service.isNativeForegroundTask ? foregroundTask : true;
      if (!isCurrent()) return false;
      if (ownsTask(taskId)) return true;
      const dispatchable = await service.canDispatchTask(taskId);
      if (!isCurrent()) return false;
      if (ownsTask(taskId)) return true;
      if (!dispatchable) return false;
      if (nativeQueueKey) {
        if (nativeActive.has(nativeQueueKey)) {
          queueNativeModelTask(taskId, nativeQueueKey, nativeForegroundTask);
          return true;
        }
        if (!nativeForegroundTask && background.size >= BACKGROUND_CONCURRENCY) {
          queueNativeModelTask(taskId, nativeQueueKey, nativeForegroundTask);
          return true;
        }
        let available = true;
        try {
          if (service.isNativeForegroundModelAvailable) {
            available = await service.isNativeForegroundModelAvailable(taskId, nativeQueueKey);
          }
        } catch (error) {
          available = false;
          logger.warn(`[Agent Dispatcher] Native model availability is unconfirmed for ${taskId}:`, error.message);
        }
        if (!isCurrent()) return false;
        if (ownsTask(taskId)) return true;
        if (nativeActive.has(nativeQueueKey) || !available
            || !nativeForegroundTask && background.size >= BACKGROUND_CONCURRENCY) {
          queueNativeModelTask(taskId, nativeQueueKey, nativeForegroundTask);
          return true;
        }
        nativeActive.set(nativeQueueKey, taskId);
        execute(taskId, nativeForegroundTask, nativeQueueKey);
        return true;
      }
      if (foregroundTask) {
        execute(taskId, true);
        return true;
      }
      pending.set(taskId, true);
      pump();
      return true;
    } finally {
      admission.pending -= 1;
      if (!admission.pending && admissions.get(taskId) === admission) admissions.delete(taskId);
    }
  }

  function start() {
    if (started) return dispatcher;
    if (closing) throw new Error('Task dispatcher is closing');
    started = true;
    recoveryTimer = setInterval(recover, 60_000);
    recoveryTimer.unref();
    nativeQueueTimer = setInterval(pumpNative, options.nativeQueuePollMs || 15_000);
    nativeQueueTimer.unref();
    pump();
    void recover();
    return dispatcher;
  }

  async function cancel(taskId) {
    admissions.delete(taskId);
    if (background.has(taskId) || foreground.has(taskId)) return false;
    if (nativePending.delete(taskId)) return true;
    return pending.delete(taskId);
  }

  function ownsTask(taskId) {
    return background.has(taskId) || foreground.has(taskId) || pending.has(taskId) || nativePending.has(taskId);
  }

  async function close() {
    closing = true;
    admissions.clear();
    started = false;
    if (recoveryTimer) clearInterval(recoveryTimer);
    if (nativeQueueTimer) clearInterval(nativeQueueTimer);
    recoveryTimer = null;
    nativeQueueTimer = null;
    if (recovery) await recovery;
    await Promise.all([...background.values(), ...foreground.values()]);
    pending.clear();
    nativePending.clear();
  }

  function queueState(taskId) {
    const queued = nativePending.get(taskId);
    return queued ? { kind: 'native-model', model: queued.key } : null;
  }

  const dispatcher = { enqueue, start, cancel, ownsTask, close, queueState };
  return dispatcher;
}

module.exports = { createAgentDispatcher };
