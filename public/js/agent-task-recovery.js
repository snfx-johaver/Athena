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

  function createChatReports(options) {
    const delivered = new Set();
    let pageContext = '';
    let offset = 0;
    return createPoller({
      ...options,
      activeDelayMs: 3000,
      async poll() {
        const context = options.context();
        if (!context) return;
        const key = JSON.stringify([context.account, context.conversationId]);
        if (key !== pageContext) { pageContext = key; offset = 0; }
        const response = await options.fetch('/api/frost/tasks?limit=100&chatReports='
          + encodeURIComponent(context.conversationId) + '&offset=' + offset,
        { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error('Chat task reports unavailable: HTTP ' + response.status);
        const payload = await response.json();
        const current = options.context();
        if (!current || current.account !== context.account || current.conversationId !== context.conversationId) return;
        if (!Array.isArray(payload.tasks)) throw new Error('Chat task report response is invalid');
        for (const task of payload.tasks) {
          const native = task.repository_context?.nativeAgent;
          if (native?.chatHandoff?.conversationId !== context.conversationId
              || native.envelope?.experience !== 'agent' || native.executionMode !== 'background'
              || !TERMINAL_STATUSES.has(task.status)) continue;
          const receipt = 'frost:chat-report:' + JSON.stringify([context.account, task.id]);
          if (delivered.has(receipt) || options.storage.getItem(receipt)) continue;
          options.onReport(task, context);
          delivered.add(receipt);
          options.storage.setItem(receipt, task.status);
        }
        offset = payload.tasks.length === 100 ? offset + 100 : 0;
      },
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
    createPoller,
    createChatReports,
    retryAfterMs,
    TERMINAL_STATUSES,
    PROGRESS_EVENTS,
    PASSIVE_EVENTS,
    TERMINAL_EVENTS,
    BROWSER_TASK_POLL_MS,
    BROWSER_TASK_BACKGROUND_POLL_MS,
  };
}));
