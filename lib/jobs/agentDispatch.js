'use strict';

const BACKGROUND_CONCURRENCY = 2;

function createAgentDispatcher(options = {}) {
  const service = options.service;
  const logger = options.logger || console;
  const pending = new Map();
  const background = new Map();
  const foreground = new Map();
  let recoveryTimer = null;
  let recovery = null;
  let started = false;
  let closing = false;
  let pumping = false;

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

  function execute(taskId, foregroundTask) {
    const active = foregroundTask ? foreground : background;
    const execution = Promise.resolve().then(() => service.executeTask(taskId)).catch((error) => {
      logger.error(`[Agent Dispatcher] Task ${taskId} failed:`, error.message);
    }).finally(() => {
      active.delete(taskId);
      pump();
    });
    active.set(taskId, execution);
    return execution;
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
    });
  }

  async function enqueue(taskId) {
    if (closing) throw new Error('Task dispatcher is closing');
    if (background.has(taskId) || foreground.has(taskId) || pending.has(taskId)) return true;
    const foregroundTask = await service.isNativeForegroundTask?.(taskId);
    if (background.has(taskId) || foreground.has(taskId) || pending.has(taskId)) return true;
    if (!await service.canDispatchTask(taskId)) return false;
    if (foregroundTask) {
      execute(taskId, true);
      return true;
    }
    pending.set(taskId, true);
    pump();
    return true;
  }

  function start() {
    if (started) return dispatcher;
    if (closing) throw new Error('Task dispatcher is closing');
    started = true;
    recoveryTimer = setInterval(recover, 60_000);
    recoveryTimer.unref();
    pump();
    void recover();
    return dispatcher;
  }

  async function cancel(taskId) {
    if (background.has(taskId) || foreground.has(taskId)) return false;
    return pending.delete(taskId);
  }

  async function ownsTask(taskId) {
    return background.has(taskId) || foreground.has(taskId) || pending.has(taskId);
  }

  async function close() {
    closing = true;
    started = false;
    if (recoveryTimer) clearInterval(recoveryTimer);
    recoveryTimer = null;
    if (recovery) await recovery;
    await Promise.all([...background.values(), ...foreground.values()]);
    pending.clear();
  }

  const dispatcher = { enqueue, start, cancel, ownsTask, close };
  return dispatcher;
}

module.exports = { createAgentDispatcher };
