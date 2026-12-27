(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.SNFXAgentTaskRecovery = api;
  }
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
  const CHAT_HANDOFF_TARGETS = new Set(['atlas', 'envoy', 'curator', 'nexus']);
  const PROGRESS_EVENTS = [
    'task.created',
    'task.queued',
    'task.started',
    'task.progress',
    'task.cancellation_requested',
    'task.reconciliation_required',
    'task.cancellation_unconfirmed',
  ];
  const TERMINAL_EVENTS = ['task.completed', 'task.failed', 'task.cancelled'];
  const PASSIVE_EVENTS = [
    'task.answer_delta',
    'task.approval_requested',
    'task.action_unavailable',
    'task.approved',
    'task.rejected',
    'task.artifact_created',
    'task.handoff_received',
    'task.presentation_requested',
    'task.presentation_unavailable',
  ];
  const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
  const TASK_RECONCILE_MS = 5000;
  const CONTINUATION_RECONCILE_MS = 30000;
  const BROWSER_TASK_POLL_MS = 1500;
  const BROWSER_TASK_BACKGROUND_POLL_MS = 15000;
  const CHAT_TURN_KEY = 'snfx-native-chat-turn:';
  const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

  function createChatTurnRegistry(storage) {
    function key(conversationId, turnId) {
      if (!UUID.test(conversationId || '') || !UUID.test(turnId || '')) {
        throw new Error('Invalid Chat turn identity');
      }
      return CHAT_TURN_KEY + conversationId + ':' + turnId;
    }
    return {
      save(conversationId, turnId) {
        storage.setItem(key(conversationId, turnId), '1');
      },
      remove(conversationId, turnId) {
        storage.removeItem(key(conversationId, turnId));
      },
      list(conversationId) {
        if (!UUID.test(conversationId || '')) throw new Error('Invalid Chat conversation');
        const prefix = CHAT_TURN_KEY + conversationId + ':';
        const turns = [];
        for (let i = 0; i < storage.length; i++) {
          const entry = storage.key(i);
          if (entry && entry.startsWith(prefix) && UUID.test(entry.slice(prefix.length))) {
            turns.push(entry.slice(prefix.length));
          }
        }
        return turns;
      },
    };
  }

  function createChatTurnLookup(options) {
    if (!UUID.test(options.conversationId || '') || !UUID.test(options.turnId || '')) {
      throw new Error('Invalid Chat turn identity');
    }
    const poller = createPoller({
      schedule: options.schedule,
      cancelSchedule: options.cancelSchedule,
      visibility: options.visibility,
      activeDelayMs: options.activeDelayMs,
      backgroundDelayMs: options.backgroundDelayMs,
      onError: options.onError,
      async poll() {
        const url = '/api/frost/tasks/chat-turn?conversationId=' + encodeURIComponent(options.conversationId)
          + '&turnId=' + encodeURIComponent(options.turnId);
        const response = await options.fetch(url, { cache: 'no-store', credentials: 'same-origin' });
        if (response.status === 404) return true;
        if (!response.ok) throw new Error('Chat turn lookup returned HTTP ' + response.status);
        const task = (await response.json())?.task;
        const native = task?.repository_context?.nativeAgent;
        if (!task?.id || typeof task.objective !== 'string' || task.correlation_id !== options.turnId
            || native?.origin !== 'openclaw-native-v1' || native.binding !== 'native-chat-turn-v1'
            || native.conversationId !== options.conversationId) {
          throw new Error('Chat turn lookup returned a mismatched task');
        }
        if (options.isCurrent && !options.isCurrent()) return false;
        return await options.onFound(task) === false;
      },
    });
    return poller;
  }

  function retryAfterMs(response, now = Date.now()) {
    const header = response.headers?.get('Retry-After')?.trim();
    const delay = !header ? NaN : /^\d+$/.test(header)
      ? Number(header) * 1000 : Date.parse(header) - now;
    return Number.isFinite(delay) ? Math.min(2147483647, Math.max(1000, delay)) : 30000;
  }

  function createPoller(options) {
    const schedule = options.schedule || setTimeout;
    const cancelSchedule = options.cancelSchedule || clearTimeout;
    const visibility = options.visibility || function() { return 'visible'; };
    const activeDelayMs = options.activeDelayMs || BROWSER_TASK_POLL_MS;
    const backgroundDelayMs = options.backgroundDelayMs || BROWSER_TASK_BACKGROUND_POLL_MS;
    let timer = null;
    let active = false;
    let generation = 0;
    let inFlightGeneration = null;

    function delay() {
      return visibility() === 'hidden' ? backgroundDelayMs : activeDelayMs;
    }

    function clearTimer() {
      if (timer !== null) cancelSchedule(timer);
      timer = null;
    }

    function stop() {
      if (!active && timer === null && inFlightGeneration === null) return;
      active = false;
      generation += 1;
      clearTimer();
      inFlightGeneration = null;
    }

    function scheduleNext(runGeneration) {
      if (!active || runGeneration !== generation || timer !== null) return;
      timer = schedule(function() {
        timer = null;
        tick();
      }, delay());
    }

    function settle(runGeneration, keepPolling, error) {
      if (runGeneration !== generation) return;
      inFlightGeneration = null;
      if (!active) return;
      if (error && typeof options.onError === 'function') options.onError(error);
      if (keepPolling === false) {
        stop();
        return;
      }
      scheduleNext(runGeneration);
    }

    function tick() {
      if (!active || inFlightGeneration === generation) return;
      const runGeneration = generation;
      inFlightGeneration = runGeneration;
      Promise.resolve()
        .then(options.poll)
        .then(function(keepPolling) {
          settle(runGeneration, keepPolling);
        }, function(error) {
          settle(runGeneration, true, error);
        });
    }

    function start() {
      if (active) return;
      active = true;
      generation += 1;
      clearTimer();
      tick();
    }

    function visibilityChanged() {
      if (!active) return;
      clearTimer();
      if (visibility() === 'visible') {
        tick();
      } else if (inFlightGeneration !== generation) {
        scheduleNext(generation);
      }
    }

    return { start, stop, visibilityChanged };
  }

  function createAgentModelChoicePoller(options) {
    const cursors = new Map();
    return createPoller({
      ...options,
      async poll() {
        const context = options.getContext();
        if (!context) return true;
        const key = context.accountScope + ':' + context.conversationId;
        const cursor = cursors.get(key) || null;
        const response = await options.fetch(context, cursor);
        if (!response.ok) throw new Error('Agent model choices returned HTTP ' + response.status);
        const payload = await response.json();
        if (!Array.isArray(payload?.choices) || !Array.isArray(payload.coverage?.taskIds)
            || payload.choices.some(choice => typeof choice?.taskId !== 'string'
              || typeof choice.correlationId !== 'string' || typeof choice.localModel !== 'string'
              || typeof choice.targetAgentId !== 'string'
              || !/^[a-z0-9_-]{1,80}$/i.test(choice.targetAgentId))) {
          throw new Error('Agent model-choice response is invalid');
        }
        const nextCursor = payload.coverage.nextCursor ?? null;
        if (nextCursor !== null && (typeof nextCursor !== 'string'
            || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(nextCursor)
            || cursor && nextCursor >= cursor)) throw new Error('Agent choice cursor did not advance');
        const current = options.getContext();
        if (!current || current.accountScope !== context.accountScope
            || current.conversationId !== context.conversationId || current.generation !== context.generation) return true;
        await options.onChoices(payload.choices, context, payload.coverage);
        cursors.set(key, nextCursor);
        return true;
      },
    });
  }

  function createHandoffReportPoller(options) {
    const pending = new Set();
    const retryAfter = new Map();
    const deliveredByKey = new Map();
    const unavailableKeys = new Set();
    const cursors = new Map();
    const capacityWarnings = new Set();
    const storage = options.storage;
    const now = options.now || Date.now;

    function storageKey(context) {
      return 'snfx-chat-handoff-reports:' + context.accountScope + ':' + context.conversationId;
    }

    function readDelivered(context) {
      const key = storageKey(context);
      if (unavailableKeys.has(key)) return null;
      if (!options.withReceiptLock && deliveredByKey.has(key)) return deliveredByKey.get(key);
      try {
        const value = JSON.parse(storage.getItem(key) || '[]');
        if (!Array.isArray(value) || value.length > 200 || value.some(id => typeof id !== 'string')) {
          throw new Error('Stored Chat handoff report receipts are invalid');
        }
        const ids = new Set(value);
        deliveredByKey.set(key, ids);
        return ids;
      } catch (error) {
        unavailableKeys.add(key);
        if (typeof options.onError === 'function') options.onError(error);
        return null;
      }
    }

    function writeDelivered(context, ids) {
      const key = storageKey(context);
      deliveredByKey.set(key, ids);
      try {
        storage.setItem(key, JSON.stringify(Array.from(ids)));
      } catch (error) {
        unavailableKeys.add(key);
        if (typeof options.onError === 'function') options.onError(error);
      }
    }

    function isPaused(context) {
      const current = options.getContext();
      return current?.paused === true && current.accountScope === context.accountScope
        && current.conversationId === context.conversationId && current.generation === context.generation;
    }

    async function acknowledgeStored(report, context, delivered, key) {
      try {
        await options.acknowledge(report, context);
        delivered.delete(report.taskId);
        writeDelivered(context, delivered);
        retryAfter.delete(key);
      } catch (error) {
        retryAfter.set(key, now() + 15000);
        if (typeof options.onError === 'function') options.onError(error);
      } finally {
        pending.delete(key);
      }
    }

    async function poll() {
      const context = options.getContext();
      if (!context || context.paused !== true || !context.accountScope || !context.conversationId) return true;
      if (typeof options.withReceiptLock === 'function') {
        return options.withReceiptLock(context, (speechEnabled = true) => pollPage(context, speechEnabled));
      }
      return pollPage(context);
    }

    async function pollPage(context, speechEnabled = true) {
      if (!isPaused(context)) return true;
      const pageKey = storageKey(context);
      const cursor = cursors.get(pageKey) || null;
      const response = await options.fetch(context, cursor);
      if (!response.ok) throw new Error('Chat handoff report read returned HTTP ' + response.status);
      const payload = await response.json();
      if (!Array.isArray(payload?.choices) || !Array.isArray(payload?.reports)) {
        throw new Error('Chat handoff report response is invalid');
      }
      const nextCursor = payload.coverage?.nextCursor ?? null;
      if (nextCursor !== null && (typeof nextCursor !== 'string'
          || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(nextCursor)
          || cursor && nextCursor >= cursor)) {
        throw new Error('Chat handoff report cursor did not advance');
      }
      if (payload.choices.some(choice => !choice || typeof choice.taskId !== 'string'
          || typeof choice.correlationId !== 'string' || !CHAT_HANDOFF_TARGETS.has(choice.targetAgentId)
          || typeof choice.localModel !== 'string')) {
        throw new Error('Chat handoff model-choice receipt is invalid');
      }
      if (!isPaused(context)) return true;
      if (typeof options.onChoices === 'function') {
        await options.onChoices(payload.choices, context, payload.coverage || {});
      }
      if (!isPaused(context)) return true;
      if (!speechEnabled) {
        cursors.set(pageKey, nextCursor);
        return true;
      }
      const delivered = readDelivered(context);
      if (!delivered) return true;
      const confirmed = payload.coverage?.deliveredTaskIds || [];
      if (!Array.isArray(confirmed) || confirmed.some(id => typeof id !== 'string')) {
        throw new Error('Chat handoff server delivery receipts are invalid');
      }
      let changed = false;
      for (const id of confirmed) {
        if (delivered.delete(id)) changed = true;
      }
      if (changed) writeDelivered(context, delivered);
      for (const report of payload.reports) {
        if (typeof options.canSpeak === 'function' && !options.canSpeak()) return true;
        if (!report || typeof report.taskId !== 'string' || typeof report.correlationId !== 'string'
            || !TERMINAL_STATUSES.has(report.status)) {
          throw new Error('Chat handoff report receipt is invalid');
        }
        const key = storageKey(context) + ':' + report.taskId;
        if (pending.has(key) || (retryAfter.get(key) || 0) > now()) continue;
        if (delivered.has(report.taskId)) {
          if (typeof options.acknowledge === 'function') {
            pending.add(key);
            const acknowledgment = acknowledgeStored(report, context, delivered, key);
            if (options.withReceiptLock) await acknowledgment;
          }
          continue;
        }
        if (delivered.size + pending.size >= 200) {
          if (!capacityWarnings.has(pageKey)) {
            capacityWarnings.add(pageKey);
            if (typeof options.onError === 'function') {
              options.onError(new Error('Chat handoff speech is paused until pending delivery receipts are confirmed'));
            }
          }
          continue;
        }
        capacityWarnings.delete(pageKey);
        pending.add(key);
        let complete;
        const completion = new Promise(resolve => { complete = resolve; });
        const onComplete = async status => {
          try {
            if (status === 'spoken' && isPaused(context)) {
              delivered.add(report.taskId);
              writeDelivered(context, delivered);
              if (typeof options.acknowledge === 'function') {
                await acknowledgeStored(report, context, delivered, key);
                return;
              }
            }
            pending.delete(key);
            if (status === 'failed') {
              retryAfter.set(key, now() + 15000);
              return;
            }
            retryAfter.delete(key);
          } finally {
            complete();
          }
        };
        let accepted;
        try {
          accepted = options.onReport(report, context, onComplete) === true;
        } catch (error) {
          pending.delete(key);
          throw error;
        }
        if (!accepted) pending.delete(key);
        else if (options.withReceiptLock) {
          await completion;
          if (!isPaused(context)) return true;
        }
      }
      if (isPaused(context)) cursors.set(pageKey, nextCursor);
      return true;
    }

    return createPoller({
      poll,
      schedule: options.schedule,
      cancelSchedule: options.cancelSchedule,
      visibility: options.visibility,
      activeDelayMs: options.activeDelayMs,
      backgroundDelayMs: options.backgroundDelayMs,
      onError: options.onError,
    });
  }

  function create(options) {
    const task = options.task;
    const fetchImpl = options.fetch;
    const EventSourceImpl = options.EventSource;
    const schedule = options.schedule || setTimeout;
    const cancelSchedule = options.cancelSchedule || clearTimeout;
    let source = null;
    let timer = null;
    let stopped = false;
    let terminalHintSeen = false;
    let retryIndex = 0;
    let reconciliation = null;
    let reconnecting = false;
    let streamDown = false;
    let readFailed = false;
    let latestTask = task;
    let rateLimitDelay = 0;
    let backingOff = false;
    let replaying = true;

    function taskUrl() {
      return '/api/frost/tasks/' + encodeURIComponent(task.id);
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) cancelSchedule(timer);
      timer = null;
      if (source) source.close();
    }

    function finish(latest) {
      if (stopped) return;
      stop();
      options.onTerminal(latest);
    }

    function scheduleReconciliation(immediate) {
      if (stopped || timer !== null) return;
      const awaitingContinuation = latestTask.error_code === 'native_continuation_unavailable';
      const delay = Math.max(rateLimitDelay, immediate ? 0 : awaitingContinuation
        ? CONTINUATION_RECONCILE_MS : reconnecting
        ? RETRY_DELAYS_MS[Math.min(retryIndex, RETRY_DELAYS_MS.length - 1)]
        : TASK_RECONCILE_MS);
      if (reconnecting && !immediate) retryIndex += 1;
      backingOff = delay > 0 && (rateLimitDelay > 0 || reconnecting || awaitingContinuation);
      timer = schedule(function() {
        timer = null;
        backingOff = false;
        rateLimitDelay = 0;
        terminalHintSeen = false;
        void reconcile(false);
      }, delay);
    }

    function reconcile(terminalHint) {
      if (stopped) return Promise.resolve(null);
      terminalHintSeen = terminalHintSeen || terminalHint;
      if (reconciliation) return reconciliation;
      if (backingOff) return Promise.resolve(null);
      if (timer !== null) cancelSchedule(timer);
      timer = null;

      let retryImmediately = false;
      reconciliation = fetchImpl(taskUrl() + (terminalHint ? '?terminal=true' : ''), { cache: 'no-store' })
        .then(function(response) {
          if (response.status === 429) rateLimitDelay = retryAfterMs(response);
          if (!response.ok) throw new Error('Task reconciliation returned HTTP ' + response.status);
          return response.json();
        })
        .then(function(payload) {
          if (stopped) return null;
          const latest = payload && payload.task;
          if (!latest) throw new Error('Task reconciliation returned no task');
          latestTask = latest;
          readFailed = false;
          reconnecting = streamDown;
          if (!reconnecting) retryIndex = 0;
          if (typeof options.onSnapshot === 'function') options.onSnapshot(latest);
          if (TERMINAL_STATUSES.has(latest.status)) {
            finish(latest);
            return latest;
          }
          if (reconnecting) options.onReconnecting(latest);
          if (terminalHintSeen) {
            terminalHintSeen = false;
            retryImmediately = true;
          }
          return latest;
        })
        .catch(function(error) {
          if (stopped) {
            console.error('[Agent task recovery] terminal callback failed:', error);
          } else {
            readFailed = true;
            reconnecting = true;
            options.onReconnecting(latestTask, error);
          }
          return null;
        })
        .finally(function() {
          reconciliation = null;
          if (stopped) return;
          if (retryImmediately || terminalHintSeen) {
            terminalHintSeen = false;
            if (timer !== null) cancelSchedule(timer);
            timer = null;
            scheduleReconciliation(!readFailed);
          } else {
            scheduleReconciliation();
          }
        });
      return reconciliation;
    }

    function start() {
      source = new EventSourceImpl(taskUrl() + '/events/stream');
      source.addEventListener('task.replay_started', function() {
        if (stopped) return;
        replaying = true;
        if (typeof options.onReplayStart === 'function') options.onReplayStart();
      });
      source.addEventListener('task.replay_complete', function(event) {
        if (stopped || !replaying) return;
        let complete = false;
        try {
          complete = JSON.parse(event.data).complete === true;
        } catch (error) {
          console.error('[Agent task recovery] invalid replay boundary:', error);
        }
        replaying = false;
        if (typeof options.onReplayComplete === 'function') options.onReplayComplete({ complete });
      });
      source.onopen = function() {
        if (stopped) return;
        streamDown = false;
        if (!readFailed) {
          reconnecting = false;
          retryIndex = 0;
        }
        scheduleReconciliation();
      };
      PROGRESS_EVENTS.forEach(function(eventType) {
        source.addEventListener(eventType, function(event) {
          if (stopped) return;
          try {
            const data = JSON.parse(event.data);
            if (typeof options.onEvent === 'function') options.onEvent(eventType, data, replaying);
            options.onProgress(data);
          } catch (_) {
            void reconcile(false);
          }
        });
      });
      PASSIVE_EVENTS.forEach(function(eventType) {
        source.addEventListener(eventType, function(event) {
          if (stopped || typeof options.onEvent !== 'function') return;
          try {
            options.onEvent(eventType, JSON.parse(event.data), replaying);
          } catch (_) {
            void reconcile(false);
          }
        });
      });
      TERMINAL_EVENTS.forEach(function(eventType) {
        source.addEventListener(eventType, function(event) {
          if (stopped) return;
          if (typeof options.onEvent === 'function') {
            try {
              options.onEvent(eventType, JSON.parse(event.data), replaying);
            } catch (_) {}
          }
          void reconcile(true);
        });
      });
      source.onerror = function() {
        if (stopped || streamDown) return;
        streamDown = true;
        replaying = true;
        reconnecting = true;
        options.onReconnecting(latestTask);
        void reconcile(false);
      };
      return { stop, reconcile };
    }

    return { start };
  }

  return {
    create,
    createChatTurnRegistry,
    createChatTurnLookup,
    createPoller,
    createAgentModelChoicePoller,
    createHandoffReportPoller,
    retryAfterMs,
    TERMINAL_STATUSES,
    PROGRESS_EVENTS,
    PASSIVE_EVENTS,
    TERMINAL_EVENTS,
    BROWSER_TASK_POLL_MS,
    BROWSER_TASK_BACKGROUND_POLL_MS,
  };
}));
