'use strict';

const BACKGROUND_CONCURRENCY = 1;
const PRIORITIES = { live: 0, task: 1, board: 2, graph: 3 };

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
  let pumpAgain = false;
  let unsubscribeSupervisor = null;

  function queueNativeModelTask(taskId, key, foregroundTask, priority) {
    nativePending.set(taskId, { key, foregroundTask, priority });
  }

  function backgroundHeld() {
    return foreground.size > 0 || service.canStartBackgroundModelCall?.() === false
      || background.size >= BACKGROUND_CONCURRENCY;
  }

  function nativeSlotHeld(key, foregroundTask) {
    const taskId = nativeActive.get(key);
    return taskId && (!foregroundTask || foreground.has(taskId));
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
    pump();
  }

  function pump() {
    if (!started || closing) return;
    if (pumping) { pumpAgain = true; return; }
    pumping = true;
    void (async () => {
      const candidates = [
        ...[...pending].map(([taskId, priority]) => ({ taskId, priority })),
        ...[...nativePending].map(([taskId, queued]) => ({ taskId, priority: queued.priority, queued })),
      ].sort((a, b) => a.priority - b.priority);
      for (const { taskId, queued } of candidates) {
        const key = queued?.key;
        const foregroundTask = queued?.foregroundTask || false;
        const current = () => queued ? nativePending.get(taskId) === queued : pending.has(taskId);
        if (!current() || !foregroundTask && backgroundHeld() || key && nativeSlotHeld(key, foregroundTask)) continue;
        try {
          if (!await service.canDispatchTask(taskId)) {
            if (queued) nativePending.delete(taskId);
            else pending.delete(taskId);
            continue;
          }
          if (key && service.isNativeForegroundModelAvailable
              && !await service.isNativeForegroundModelAvailable(taskId, key)) continue;
        } catch (error) {
          logger.warn(`[Agent Dispatcher] Queue state is unconfirmed for ${taskId}:`, error.message);
          continue;
        }
        if (closing || !current() || !foregroundTask && backgroundHeld()
            || key && nativeSlotHeld(key, foregroundTask)) continue;
        if (queued) nativePending.delete(taskId);
        else pending.delete(taskId);
        if (key) nativeActive.set(key, taskId);
        execute(taskId, foregroundTask, key);
      }
    })().finally(() => {
      pumping = false;
      if (pumpAgain) { pumpAgain = false; pump(); }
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
      const priorityClass = await service.taskPriorityClass?.(taskId);
      const priority = foregroundTask ? PRIORITIES.live : PRIORITIES[priorityClass] ?? PRIORITIES.task;
      const nativeForegroundTask = service.isNativeForegroundTask ? foregroundTask : true;
      if (!isCurrent()) return false;
      if (ownsTask(taskId)) return true;
      const dispatchable = await service.canDispatchTask(taskId);
      if (!isCurrent()) return false;
      if (ownsTask(taskId)) return true;
      if (!dispatchable) return false;
      if (nativeQueueKey) {
        if (!nativeForegroundTask) {
          queueNativeModelTask(taskId, nativeQueueKey, false, priority);
          pump();
          return true;
        }
        if (nativeSlotHeld(nativeQueueKey, nativeForegroundTask)) {
          queueNativeModelTask(taskId, nativeQueueKey, nativeForegroundTask, priority);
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
        if (nativeSlotHeld(nativeQueueKey, nativeForegroundTask) || !available) {
          queueNativeModelTask(taskId, nativeQueueKey, nativeForegroundTask, priority);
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
      pending.set(taskId, priority);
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
    unsubscribeSupervisor = service.onSupervisorChange?.(pump);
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
    unsubscribeSupervisor?.();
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
