(function publishLifecycleEvents(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXLifecycleEvents = api;
}(typeof globalThis === 'object' ? globalThis : this, function lifecycleEventsFactory() {
  'use strict';

  const TYPE = 'frost.lifecycle';
  const VERSION = 1;
  const EVENT_NAME = 'frost:lifecycle';
  const SOURCES = new Set(['agent-fabric', 'browser-worker', 'home-assistant']);
  const KINDS = new Set(['agent-task', 'browser-task', 'home-assistant-turn']);
  const TOKEN = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
  const STATES = new Set([
    'created', 'queued', 'running', 'waiting', 'completed', 'failed',
    'cancelled', 'interrupted', 'approved', 'rejected', 'recorded',
  ]);
  const MAX_SUMMARY = 160;
  const MAX_SEEN = 2048;

  function bounded(value, maximum) {
    if (typeof value !== 'string') return null;
    const clean = value.replace(/\s+/g, ' ').trim();
    return clean ? clean.slice(0, maximum) : null;
  }

  function token(value) {
    const clean = bounded(value, 128);
    return clean && TOKEN.test(clean) ? clean : null;
  }

  function duration(value) {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }

  function timestamp(value) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
  }

  function stateFor(value, fallback) {
    const normalized = String(value || '').toLowerCase().replace(/^task\./, '').replace(/_/g, '-');
    const aliases = {
      started: 'running',
      progress: 'running',
      cancellation_requested: 'waiting',
      'cancellation-requested': 'waiting',
      approval_requested: 'waiting',
      'approval-requested': 'waiting',
      artifact_created: 'recorded',
      'artifact-created': 'recorded',
      handoff_received: 'recorded',
      'handoff-received': 'recorded',
      stopped: 'cancelled',
      awaiting_approval: 'waiting',
      'awaiting-approval': 'waiting',
      awaiting_followup: 'waiting',
      'awaiting-followup': 'waiting',
      paused: 'waiting',
      denied: 'rejected',
      verified: 'completed',
      needs_clarification: 'waiting',
      'needs-clarification': 'waiting',
    };
    const state = aliases[normalized] || normalized;
    return STATES.has(state) ? state : fallback;
  }

  function phaseFor(value, fallback) {
    const raw = String(value || '').toLowerCase().replace(/^task\./, '').replace(/_/g, '-');
    return token(raw) || fallback;
  }

  function correlation(input) {
    const result = {};
    const requestId = token(input && input.requestId);
    const taskId = token(input && input.taskId);
    const runId = token(input && input.runId);
    if (requestId) result.requestId = requestId;
    if (taskId) result.taskId = taskId;
    if (runId) result.runId = runId;
    return result;
  }

  function envelope(input) {
    const eventId = token(input.eventId);
    const source = SOURCES.has(input.source) ? input.source : null;
    const kind = input.entity && KINDS.has(input.entity.kind) ? input.entity.kind : null;
    const entityId = token(input.entity && input.entity.id);
    const phase = token(input.phase);
    const state = stateFor(input.state, null);
    const summary = bounded(input.summary, MAX_SUMMARY);
    if (!eventId || !source || !kind || !entityId || !phase || !state || !summary) return null;
    return Object.freeze({
      type: TYPE,
      version: VERSION,
      eventId,
      source,
      entity: Object.freeze({ kind, id: entityId }),
      phase,
      state,
      summary,
      occurredAt: timestamp(input.occurredAt),
      durationMs: duration(input.durationMs),
      correlation: Object.freeze(correlation(input.correlation)),
      privacy: Object.freeze({ sensitivity: 'private' }),
      projection: Object.freeze({
        activity: input.projection && input.projection.activity === true,
        requestFlow: input.projection && input.projection.requestFlow === true,
        refreshAgentTasks: input.projection && input.projection.refreshAgentTasks === true,
      }),
    });
  }

  function browserSummary(type, state) {
    const summaries = {
      created: 'Browser task created',
      started: 'Browser task started',
      navigate: 'Browser navigation updated',
      approval: 'Browser task is waiting for approval',
      approved: 'Browser task approval recorded',
      denied: 'Browser task approval rejected',
      paused: 'Browser task paused',
      resumed: 'Browser task resumed',
      takeover: 'Browser task control changed',
      completed: 'Browser task completed',
      failed: 'Browser task failed',
      stopped: 'Browser task stopped',
    };
    return summaries[type] || ('Browser task ' + state);
  }

  function homeAssistantSummary(phase, state, result) {
    if (result) return state === 'completed'
      ? 'Home Assistant turn completed'
      : 'Home Assistant turn finished with ' + state;
    return 'Home Assistant ' + phase.replace(/-/g, ' ') + ' ' + state;
  }

  function createProjector(options) {
    const dispatch = options && options.dispatch;
    const seen = new Set();
    const order = [];
    let flags = {
      agentFabric: false,
      browserWorker: false,
      homeAssistant: false,
    };

    function configure(next) {
      flags = {
        agentFabric: next && next.agentFabric === true,
        browserWorker: next && next.browserWorker === true,
        homeAssistant: next && next.homeAssistant === true,
      };
      return { ...flags };
    }

    function emit(candidate) {
      if (!candidate || seen.has(candidate.eventId)) return null;
      seen.add(candidate.eventId);
      order.push(candidate.eventId);
      if (order.length > MAX_SEEN) seen.delete(order.shift());
      if (typeof dispatch === 'function') dispatch(candidate);
      return candidate;
    }

    function projectAgentFabric(raw, context) {
      if (!flags.agentFabric || !raw || typeof raw !== 'object') return null;
      const eventType = token(raw.event_type || raw.type);
      const eventId = token(raw.id);
      const taskId = token(raw.task_id || (context && context.taskId));
      if (!eventType || !eventId || !taskId) return null;
      const phase = phaseFor(eventType, 'update');
      const state = stateFor(eventType, 'recorded');
      return emit(envelope({
        eventId: 'agent:' + eventId,
        source: 'agent-fabric',
        entity: { kind: 'agent-task', id: taskId },
        phase,
        state,
        summary: bounded(raw.safe_summary, MAX_SUMMARY) || ('Agent task ' + phase.replace(/-/g, ' ')),
        occurredAt: raw.created_at,
        durationMs: null,
        correlation: {
          requestId: context && context.requestId,
          taskId,
          runId: raw.run_id || (context && context.runId),
        },
        projection: { activity: true, requestFlow: true, refreshAgentTasks: true },
      }));
    }

    function projectBrowserSnapshot(task, context) {
      if (!flags.browserWorker || !task || typeof task !== 'object') return [];
      const taskId = token(task.id);
      if (!taskId) return [];
      const events = Array.isArray(task.events) ? task.events : [];
      const projected = [];
      events.forEach(function(item) {
        const eventId = token(item && item.id);
        const phase = phaseFor(item && item.type, 'update');
        if (!eventId) return;
        const state = stateFor(item && item.type, stateFor(task.status, 'running'));
        const result = emit(envelope({
          eventId: 'browser:' + eventId,
          source: 'browser-worker',
          entity: { kind: 'browser-task', id: taskId },
          phase,
          state,
          summary: browserSummary(phase, state),
          occurredAt: item && item.at || task.updatedAt,
          durationMs: null,
          correlation: {
            requestId: context && context.requestId,
            taskId,
            runId: context && context.runId,
          },
          projection: { activity: true, requestFlow: true, refreshAgentTasks: false },
        }));
        if (result) projected.push(result);
      });
      return projected;
    }

    function projectHomeAssistant(metadata, context) {
      if (!flags.homeAssistant || !metadata || typeof metadata !== 'object') return null;
      const detail = metadata.homeAssistant;
      const requestId = token(context && context.requestId);
      if (!requestId || !detail || typeof detail !== 'object') return null;
      const isResult = detail.type === 'result';
      const progressIndex = Number.isInteger(context && context.progressIndex)
        ? context.progressIndex : 0;
      const phase = isResult ? 'result' : phaseFor(detail.stage, 'progress');
      const state = isResult
        ? stateFor(detail.receipt && detail.receipt.status, 'completed')
        : stateFor(detail.status, 'running');
      const eventId = isResult
        ? 'ha:' + requestId + ':result'
        : 'ha:' + requestId + ':' + progressIndex + ':' + phase;
      return emit(envelope({
        eventId,
        source: 'home-assistant',
        entity: { kind: 'home-assistant-turn', id: requestId },
        phase,
        state,
        summary: homeAssistantSummary(phase, state, isResult),
        occurredAt: context && context.occurredAt,
        durationMs: isResult ? null : detail.durationMs,
        correlation: { requestId },
        projection: { activity: true, requestFlow: true, refreshAgentTasks: false },
      }));
    }

    return {
      configure,
      projectAgentFabric,
      projectBrowserSnapshot,
      projectHomeAssistant,
    };
  }

  function createBrowserProjector(rootObject) {
    return createProjector({
      dispatch(detail) {
        if (!rootObject || typeof rootObject.dispatchEvent !== 'function'
            || typeof rootObject.CustomEvent !== 'function') return;
        rootObject.dispatchEvent(new rootObject.CustomEvent(EVENT_NAME, { detail }));
      },
    });
  }

  return {
    TYPE,
    VERSION,
    EVENT_NAME,
    createProjector,
    createBrowserProjector,
  };
}));
