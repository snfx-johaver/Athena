'use strict';

const { Queue, Worker } = require('bullmq');

const QUEUE_NAME = 'frost-agent-dispatch';

function createAgentDispatcher(options = {}) {
  const connection = options.connection;
  const service = options.service;
  const logger = options.logger || console;
  let queue = null;
  let worker = null;

  function getQueue() {
    if (!queue) {
      queue = new Queue(QUEUE_NAME, {
        connection: { ...connection, maxRetriesPerRequest: 1, enableOfflineQueue: false },
      });
    }
    return queue;
  }

  async function enqueue(taskId) {
    const target = getQueue();
    const existing = await target.getJob(taskId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'completed' || state === 'failed') {
        if (!await service.canDispatchTask(taskId)) {
          throw new Error('Retained dispatch job cannot replay a claimed or non-queued task');
        }
        await existing.remove();
      } else if (['active', 'waiting', 'delayed', 'prioritized', 'waiting-children'].includes(state)) {
        return existing;
      } else {
        throw new Error(`Dispatch job state is unavailable: ${state}`);
      }
    }
    const job = await target.add('run-agent-task', { taskId }, {
      jobId: taskId,
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 200,
    });
    const state = await job.getState();
    if ((state === 'completed' || state === 'failed') && await service.canDispatchTask(taskId)) {
      throw new Error('Queued task was not admitted to dispatch');
    }
    if (!['active', 'waiting', 'delayed', 'prioritized', 'waiting-children', 'completed', 'failed'].includes(state)) {
      throw new Error(`Dispatch job state is unavailable: ${state}`);
    }
    return job;
  }

  function start() {
    if (worker) return worker;
    worker = new Worker(QUEUE_NAME, async (job) => {
      await service.executeTask(job.data.taskId);
    }, { connection, concurrency: 2 });
    worker.on('error', (error) => logger.error('[Agent Worker] Error:', error.message));
    worker.on('failed', (job, error) => {
      logger.error(`[Agent Worker] Task ${job && job.id ? job.id : 'unknown'} failed:`, error.message);
    });
    return worker;
  }

  async function cancel(taskId) {
    const job = await getQueue().getJob(taskId);
    if (!job) return false;
    const state = await job.getState();
    if (state === 'active') return false;
    await job.remove();
    return true;
  }

  async function close() {
    if (worker) await worker.close();
    if (queue) await queue.close();
    worker = null;
    queue = null;
  }

  return { enqueue, start, cancel, close };
}

module.exports = { QUEUE_NAME, createAgentDispatcher };
