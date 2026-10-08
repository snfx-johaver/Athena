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
  ];
  const TERMINAL_EVENTS = ['task.completed', 'task.failed', 'task.cancelled'];
  const PASSIVE_EVENTS = [
    'task.approval_requested',
    'task.approved',
    'task.rejected',
    'task.artifact_created',
    'task.handoff_received',
  ];
  const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];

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

    function scheduleReconciliation() {
      if (stopped || timer !== null) return;
      const delay = RETRY_DELAYS_MS[Math.min(retryIndex, RETRY_DELAYS_MS.length - 1)];
      retryIndex += 1;
      timer = schedule(function() {
        timer = null;
        void reconcile(false);
      }, delay);
    }

    function reconcile(terminalHint) {
      if (stopped) return Promise.resolve(null);
      terminalHintSeen = terminalHintSeen || terminalHint;
      if (reconciliation) return reconciliation;

      reconciliation = fetchImpl(taskUrl(), { cache: 'no-store' })
        .then(function(response) {
          if (!response.ok) throw new Error('Task reconciliation returned HTTP ' + response.status);
          return response.json();
        })
        .then(function(payload) {
          if (stopped) return null;
          const latest = payload && payload.task;
          if (!latest) throw new Error('Task reconciliation returned no task');
          if (TERMINAL_STATUSES.has(latest.status)) {
            finish(latest);
            return latest;
          }
          options.onReconnecting(latest);
          if (terminalHintSeen) {
            terminalHintSeen = false;
            schedule(function() { void reconcile(false); }, 0);
          } else {
            scheduleReconciliation();
          }
          return latest;
        })
        .catch(function(error) {
          if (!stopped) {
            options.onReconnecting(task, error);
            scheduleReconciliation();
          }
          return null;
        })
        .finally(function() {
          reconciliation = null;
        });
      return reconciliation;
    }

    function start() {
      source = new EventSourceImpl(taskUrl() + '/events/stream');
      source.onopen = function() {
        retryIndex = 0;
        if (timer !== null) cancelSchedule(timer);
        timer = null;
      };
      PROGRESS_EVENTS.forEach(function(eventType) {
        source.addEventListener(eventType, function(event) {
          if (stopped) return;
          try {
            const data = JSON.parse(event.data);
            if (typeof options.onEvent === 'function') options.onEvent(eventType, data);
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
            options.onEvent(eventType, JSON.parse(event.data));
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
              options.onEvent(eventType, JSON.parse(event.data));
            } catch (_) {}
          }
          void reconcile(true);
        });
      });
      source.onerror = function() {
        if (stopped) return;
        options.onReconnecting(task);
        void reconcile(false);
      };
      return { stop, reconcile };
    }

    return { start };
  }

  return { create, TERMINAL_STATUSES, PROGRESS_EVENTS, PASSIVE_EVENTS, TERMINAL_EVENTS };
}));
