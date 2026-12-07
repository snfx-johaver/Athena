(function publishWidgetCoordinator(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FrostWidgetPresentation = api;
}(typeof globalThis === 'object' ? globalThis : this, function widgetCoordinatorFactory() {
  'use strict';

  const TYPE = 'widget.present';
  const UPDATE_TYPE = 'widget.update';
  const CLEAR_TYPE = 'widget.clear';
  const SOURCE_REFRESH_WIDGET_IDS = Object.freeze([
    'clock', 'infrastructure', 'github', 'section-metrics',
    ...['nexus', 'echo', 'atlas', 'sentinel', 'forge', 'keeper', 'curator', 'grid',
      'hearth', 'aureus', 'pulse', 'envoy'].map(id => `agent-${id}`),
  ]);
  const VERSION = 1;
  const FLAG_ENV = 'FROST_WIDGET_PRESENTATION_SHADOW_ENABLED';
  const CLOCK_FLAG_ENV = 'FROST_CLOCK_COORDINATOR_ENABLED';
  const WEATHER_FLAG_ENV = 'FROST_WEATHER_COORDINATOR_ENABLED';
  const HOME_ASSISTANT_FLAG_ENV = 'FROST_HOME_ASSISTANT_COORDINATOR_ENABLED';
  const BROWSER_TASKS_FLAG_ENV = 'FROST_BROWSER_TASKS_COORDINATOR_ENABLED';
  const AI_REQUEST_FLOW_FLAG_ENV = 'FROST_AI_REQUEST_FLOW_COORDINATOR_ENABLED';
  const SYSTEM_SECURITY_FLAG_ENV = 'FROST_SYSTEM_SECURITY_COORDINATOR_ENABLED';
  const ROUTING_FLOW_FLAG_ENV = 'FROST_ROUTING_FLOW_COORDINATOR_ENABLED';
  const AGENT_TASKS_FLAG_ENV = 'FROST_AGENT_TASKS_COORDINATOR_ENABLED';
  const CURATOR_GALAXY_FLAG_ENV = 'FROST_CURATOR_GALAXY_COORDINATOR_ENABLED';
  const INFRASTRUCTURE_FLAG_ENV = 'FROST_INFRASTRUCTURE_COORDINATOR_ENABLED';
  const SERVICE_FLAG_ENV = 'FROST_SERVICE_COORDINATOR_ENABLED';
  const SITE_FLAG_ENV = 'FROST_SITE_COORDINATOR_ENABLED';
  const PULSE_FLAG_ENV = 'FROST_PULSE_COORDINATOR_ENABLED';
  const ACTIVITY_FLAG_ENV = 'FROST_ACTIVITY_COORDINATOR_ENABLED';
  const SECTION_METRICS_FLAG_ENV = 'FROST_SECTION_METRICS_COORDINATOR_ENABLED';
  const GITHUB_FLAG_ENV = 'FROST_GITHUB_COORDINATOR_ENABLED';
  const AGENT_NEXUS_FLAG_ENV = 'FROST_AGENT_NEXUS_COORDINATOR_ENABLED';
  const AGENT_HUB_FLAG_ENV = 'FROST_AGENT_HUB_COORDINATOR_ENABLED';
  const AGENT_ATLAS_FLAG_ENV = 'FROST_AGENT_ATLAS_COORDINATOR_ENABLED';
  const AGENT_SENTINEL_FLAG_ENV = 'FROST_AGENT_SENTINEL_COORDINATOR_ENABLED';
  const AGENT_FORGE_FLAG_ENV = 'FROST_AGENT_FORGE_COORDINATOR_ENABLED';
  const AGENT_KEEPER_FLAG_ENV = 'FROST_AGENT_KEEPER_COORDINATOR_ENABLED';
  const AGENT_CURATOR_FLAG_ENV = 'FROST_AGENT_CURATOR_COORDINATOR_ENABLED';
  const AGENT_GRID_FLAG_ENV = 'FROST_AGENT_GRID_COORDINATOR_ENABLED';
  const AGENT_HEARTH_FLAG_ENV = 'FROST_AGENT_HEARTH_COORDINATOR_ENABLED';
  const AGENT_AUREUS_FLAG_ENV = 'FROST_AGENT_AUREUS_COORDINATOR_ENABLED';
  const AGENT_PULSE_FLAG_ENV = 'FROST_AGENT_PULSE_COORDINATOR_ENABLED';
  const AGENT_ENVOY_FLAG_ENV = 'FROST_AGENT_ENVOY_COORDINATOR_ENABLED';
  const OPENCLAW_LIFECYCLE_FLAG_ENV = 'FROST_OPENCLAW_LIFECYCLE_PROJECTION_ENABLED';
  const BROWSER_LIFECYCLE_FLAG_ENV = 'FROST_BROWSER_LIFECYCLE_PROJECTION_ENABLED';
  const HOME_ASSISTANT_LIFECYCLE_FLAG_ENV = 'FROST_HOME_ASSISTANT_LIFECYCLE_PROJECTION_ENABLED';
  const DEFAULT_SHADOW_ENABLED = false;
  const DEFAULT_CLOCK_ENABLED = true;
  const DEFAULT_WEATHER_ENABLED = false;
  const DEFAULT_HOME_ASSISTANT_ENABLED = false;
  const DEFAULT_BROWSER_TASKS_ENABLED = false;
  const DEFAULT_AI_REQUEST_FLOW_ENABLED = false;
  const DEFAULT_SYSTEM_SECURITY_ENABLED = false;
  const DEFAULT_ROUTING_FLOW_ENABLED = false;
  const DEFAULT_AGENT_TASKS_ENABLED = false;
  const DEFAULT_CURATOR_GALAXY_ENABLED = false;
  const DEFAULT_INFRASTRUCTURE_ENABLED = false;
  const DEFAULT_SERVICE_ENABLED = false;
  const DEFAULT_SITE_ENABLED = false;
  const DEFAULT_PULSE_ENABLED = false;
  const DEFAULT_ACTIVITY_ENABLED = false;
  const DEFAULT_SECTION_METRICS_ENABLED = false;
  const DEFAULT_GITHUB_ENABLED = false;
  const DEFAULT_AGENT_NEXUS_ENABLED = false;
  const DEFAULT_AGENT_HUB_ENABLED = false;
  const DEFAULT_AGENT_ATLAS_ENABLED = false;
  const DEFAULT_AGENT_SENTINEL_ENABLED = false;
  const DEFAULT_AGENT_FORGE_ENABLED = false;
  const DEFAULT_AGENT_KEEPER_ENABLED = false;
  const DEFAULT_AGENT_CURATOR_ENABLED = false;
  const DEFAULT_AGENT_GRID_ENABLED = false;
  const DEFAULT_AGENT_HEARTH_ENABLED = false;
  const DEFAULT_AGENT_AUREUS_ENABLED = false;
  const DEFAULT_AGENT_PULSE_ENABLED = false;
  const DEFAULT_AGENT_ENVOY_ENABLED = false;
  const DEFAULT_OPENCLAW_LIFECYCLE_ENABLED = false;
  const DEFAULT_BROWSER_LIFECYCLE_ENABLED = false;
  const DEFAULT_HOME_ASSISTANT_LIFECYCLE_ENABLED = false;
  const ALLOWED_KEYS = new Set([
    'type', 'version', 'requestId', 'taskId', 'runId', 'widgetId',
    'behavior', 'reason', 'source', 'ttlMs', 'calendar',
  ]);
  const ALLOWED_BEHAVIORS = new Set(['open', 'expand', 'focus', 'highlight']);
  const TOKEN = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
  const REASON = /^[a-z][a-z0-9._:-]{0,79}$/;
  const SOURCE = /^[a-z][a-z0-9-]{0,39}$/;

  function parseFlag(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (value === 1) return true;
      if (value === 0) return false;
      return undefined;
    }
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on', 'enabled'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'off', 'disabled'].includes(normalized)) return false;
    return undefined;
  }

  function resolveShadowEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_SHADOW_ENABLED;
  }

  function resolveClockEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_CLOCK_ENABLED;
  }

  function resolveWeatherEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_WEATHER_ENABLED;
  }

  function resolveHomeAssistantEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_HOME_ASSISTANT_ENABLED;
  }

  function resolveBrowserTasksEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_BROWSER_TASKS_ENABLED;
  }

  function resolveAiRequestFlowEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AI_REQUEST_FLOW_ENABLED;
  }

  function resolveSystemSecurityEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_SYSTEM_SECURITY_ENABLED;
  }

  function resolveRoutingFlowEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_ROUTING_FLOW_ENABLED;
  }

  function resolveAgentTasksEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_TASKS_ENABLED;
  }

  function resolveCuratorGalaxyEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_CURATOR_GALAXY_ENABLED;
  }

  function resolveInfrastructureEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_INFRASTRUCTURE_ENABLED;
  }

  function resolveServiceEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_SERVICE_ENABLED;
  }

  function resolveSiteEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_SITE_ENABLED;
  }

  function resolvePulseEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_PULSE_ENABLED;
  }

  function resolveActivityEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_ACTIVITY_ENABLED;
  }

  function resolveSectionMetricsEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_SECTION_METRICS_ENABLED;
  }

  function resolveGithubEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_GITHUB_ENABLED;
  }

  function resolveAgentNexusEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_NEXUS_ENABLED;
  }

  function resolveAgentHubEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_HUB_ENABLED;
  }

  function resolveAgentAtlasEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_ATLAS_ENABLED;
  }
  function resolveAgentSentinelEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_SENTINEL_ENABLED;
  }

  function resolveAgentForgeEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_FORGE_ENABLED;
  }

  function resolveAgentKeeperEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_KEEPER_ENABLED;
  }

  function resolveAgentCuratorEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_CURATOR_ENABLED;
  }

  function resolveAgentGridEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_GRID_ENABLED;
  }

  function resolveAgentHearthEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_HEARTH_ENABLED;
  }

  function resolveAgentAureusEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_AUREUS_ENABLED;
  }

  function resolveAgentPulseEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_PULSE_ENABLED;
  }

  function resolveAgentEnvoyEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_AGENT_ENVOY_ENABLED;
  }

  function resolveOpenclawLifecycleEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_OPENCLAW_LIFECYCLE_ENABLED;
  }

  function resolveBrowserLifecycleEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_BROWSER_LIFECYCLE_ENABLED;
  }

  function resolveHomeAssistantLifecycleEnabled(...candidates) {
    for (const candidate of candidates) {
      const parsed = parseFlag(candidate);
      if (parsed !== undefined) return parsed;
    }
    return DEFAULT_HOME_ASSISTANT_LIFECYCLE_ENABLED;
  }

  function failure(code, message) {
    return { ok: false, error: { code, message } };
  }

  function safeOwnDataObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    return Object.values(Object.getOwnPropertyDescriptors(value))
      .every(descriptor => !descriptor.get && !descriptor.set);
  }

  function policySet(policy, key) {
    return policy && policy[key] instanceof Set ? policy[key] : null;
  }

  function validateWidgetPresentation(value, policy = {}) {
    if (!safeOwnDataObject(value)) {
      return failure('invalid_action', 'Widget presentation must be a plain data object');
    }
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Object.keys(descriptors);
    const unexpected = keys.find(key => !ALLOWED_KEYS.has(key));
    if (unexpected) {
      return failure('unexpected_field', `Widget presentation field is not allowed: ${unexpected}`);
    }
    const read = key => descriptors[key] && descriptors[key].value;
    const type = read('type');
    if (![TYPE, UPDATE_TYPE, CLEAR_TYPE].includes(type)) {
      return failure('invalid_type', 'Widget presentation type is not supported');
    }
    if (read('version') !== VERSION) return failure('invalid_version', `Widget presentation version must be ${VERSION}`);

    const requestId = read('requestId');
    if (typeof requestId !== 'string' || !TOKEN.test(requestId)) {
      return failure('invalid_request_id', 'Widget presentation requestId is invalid');
    }
    for (const key of ['taskId', 'runId']) {
      const id = read(key);
      if (id !== undefined && (typeof id !== 'string' || !TOKEN.test(id))) {
        return failure(`invalid_${key === 'taskId' ? 'task' : 'run'}_id`, `Widget presentation ${key} is invalid`);
      }
    }

    const widgetId = read('widgetId');
    if (typeof widgetId !== 'string' || !TOKEN.test(widgetId)) {
      return failure('invalid_widget_id', 'Widget presentation widgetId is invalid');
    }
    const known = policySet(policy, 'knownWidgetIds');
    const enabled = policySet(policy, 'enabledWidgetIds');
    const authorized = policySet(policy, 'authorizedWidgetIds');
    if (!known || !known.has(widgetId)) return failure('unknown_widget', `Unknown widget id: ${widgetId}`);
    if (!enabled || !enabled.has(widgetId)) return failure('disabled_widget', `Widget is disabled: ${widgetId}`);
    if (!authorized || !authorized.has(widgetId)) {
      return failure('unauthorized_widget', `Widget is not authorized: ${widgetId}`);
    }
    if (type === UPDATE_TYPE && !SOURCE_REFRESH_WIDGET_IDS.includes(widgetId)) {
      return failure('update_unavailable', `Source refresh is unavailable for widget: ${widgetId}`);
    }
    let calendar;
    const calendarRequest = read('calendar');
    if (calendarRequest !== undefined) {
      if (type !== TYPE || widgetId !== 'calendar' || !safeOwnDataObject(calendarRequest)
          || Object.keys(calendarRequest).some(key => !['action', 'view'].includes(key))
          || !['view', 'refresh', 'next', 'previous'].includes(calendarRequest.action)
          || (calendarRequest.action === 'view'
            ? !['list', 'column', 'grid', 'month'].includes(calendarRequest.view)
            : calendarRequest.view !== undefined)) {
        return failure('invalid_calendar_command', 'Calendar display command is invalid');
      }
      calendar = Object.freeze({ action: calendarRequest.action,
        ...(calendarRequest.action === 'view' ? { view: calendarRequest.view } : {}) });
    }

    const behavior = read('behavior');
    if (type !== TYPE && behavior !== undefined) {
      return failure('invalid_behavior', 'Widget update/clear does not accept presentation behaviors');
    }
    if (type === TYPE && (!Array.isArray(behavior) || behavior.length < 1 || behavior.length > ALLOWED_BEHAVIORS.size)) {
      return failure('invalid_behavior', 'Widget presentation behavior must be a non-empty bounded array');
    }
    const normalizedBehavior = [];
    for (const item of behavior || []) {
      if (typeof item !== 'string' || !ALLOWED_BEHAVIORS.has(item)) {
        return failure('invalid_behavior', `Widget presentation behavior is not allowed: ${String(item)}`);
      }
      if (normalizedBehavior.includes(item)) {
        return failure('invalid_behavior', `Widget presentation behavior is duplicated: ${item}`);
      }
      normalizedBehavior.push(item);
    }

    const reason = read('reason');
    if (typeof reason !== 'string' || !REASON.test(reason)) {
      return failure('invalid_reason', 'Widget presentation reason is invalid');
    }
    const source = read('source');
    if (typeof source !== 'string' || !SOURCE.test(source)) {
      return failure('invalid_source', 'Widget presentation source is invalid');
    }
    const ttlMs = read('ttlMs');
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 100 || ttlMs > 30000) {
      return failure('invalid_ttl', 'Widget presentation ttlMs must be between 100 and 30000');
    }

    const action = {
      type,
      version: VERSION,
      requestId,
      widgetId,
      ...(type === TYPE ? { behavior: Object.freeze(normalizedBehavior) } : {}),
      ...(calendar ? { calendar } : {}),
      reason,
      source,
      ttlMs,
    };
    for (const key of ['taskId', 'runId']) {
      if (read(key) !== undefined) action[key] = read(key);
    }
    return { ok: true, action: Object.freeze(action) };
  }

  function createWidgetCoordinator(options = {}) {
    let shadowEnabled = options.shadowEnabled === true;
    let policy = options.policy || {};
    let activeWidgetIds = options.activeWidgetIds instanceof Set
      ? options.activeWidgetIds
      : new Set();
    let presenter = typeof options.presenter === 'function' ? options.presenter : null;
    let onShadowAction = typeof options.onShadowAction === 'function'
      ? options.onShadowAction
      : null;

    return Object.freeze({
      configure(next = {}) {
        if (Object.prototype.hasOwnProperty.call(next, 'shadowEnabled')) {
          shadowEnabled = next.shadowEnabled === true;
        }
        if (Object.prototype.hasOwnProperty.call(next, 'policy')) policy = next.policy || {};
        if (Object.prototype.hasOwnProperty.call(next, 'activeWidgetIds')) {
          activeWidgetIds = next.activeWidgetIds instanceof Set ? next.activeWidgetIds : new Set();
        }
        if (Object.prototype.hasOwnProperty.call(next, 'presenter')) {
          presenter = typeof next.presenter === 'function' ? next.presenter : null;
        }
        if (Object.prototype.hasOwnProperty.call(next, 'onShadowAction')) {
          onShadowAction = typeof next.onShadowAction === 'function' ? next.onShadowAction : null;
        }
      },
      present(action) {
        if (!shadowEnabled && activeWidgetIds.size === 0) {
          return failure('presentation_disabled', 'Widget presentation is disabled');
        }
        const validated = validateWidgetPresentation(action, policy);
        if (!validated.ok) return validated;
        if (activeWidgetIds.has(validated.action.widgetId)) {
          if (!presenter) return failure('presenter_unavailable', 'Widget presenter is unavailable');
          try {
            return {
              ok: true,
              mode: 'active',
              action: validated.action,
              result: presenter(validated.action),
            };
          } catch (error) {
            return failure(
              'presentation_failed',
              error && error.message ? String(error.message) : 'Widget presentation failed'
            );
          }
        }
        if (!shadowEnabled) {
          return failure('widget_not_active', `Widget presentation is not active: ${validated.action.widgetId}`);
        }
        if (onShadowAction) onShadowAction(validated.action);
        return { ok: true, mode: 'shadow', action: validated.action };
      },
      async apply(action) {
        const response = this.present(action);
        if (!response.ok || response.mode !== 'active') return response;
        try {
          return { ...response, result: await response.result };
        } catch (error) {
          return failure('presentation_failed', error?.message || 'Widget operation failed');
        }
      },
    });
  }

  return Object.freeze({
    TYPE,
    UPDATE_TYPE,
    CLEAR_TYPE,
    SOURCE_REFRESH_WIDGET_IDS,
    VERSION,
    FLAG_ENV,
    CLOCK_FLAG_ENV,
    WEATHER_FLAG_ENV,
    HOME_ASSISTANT_FLAG_ENV,
    BROWSER_TASKS_FLAG_ENV,
    AI_REQUEST_FLOW_FLAG_ENV,
    SYSTEM_SECURITY_FLAG_ENV,
    ROUTING_FLOW_FLAG_ENV,
    AGENT_TASKS_FLAG_ENV,
    CURATOR_GALAXY_FLAG_ENV,
    INFRASTRUCTURE_FLAG_ENV,
    SERVICE_FLAG_ENV,
    SITE_FLAG_ENV,
    PULSE_FLAG_ENV,
    ACTIVITY_FLAG_ENV,
    SECTION_METRICS_FLAG_ENV,
    GITHUB_FLAG_ENV,
    AGENT_NEXUS_FLAG_ENV,
    AGENT_HUB_FLAG_ENV,
    AGENT_ATLAS_FLAG_ENV,
    AGENT_SENTINEL_FLAG_ENV,
    AGENT_FORGE_FLAG_ENV,
    AGENT_KEEPER_FLAG_ENV,
    AGENT_CURATOR_FLAG_ENV,
    AGENT_GRID_FLAG_ENV,
    AGENT_HEARTH_FLAG_ENV,
    AGENT_AUREUS_FLAG_ENV,
    AGENT_PULSE_FLAG_ENV,
    AGENT_ENVOY_FLAG_ENV,
    OPENCLAW_LIFECYCLE_FLAG_ENV,
    BROWSER_LIFECYCLE_FLAG_ENV,
    HOME_ASSISTANT_LIFECYCLE_FLAG_ENV,
    DEFAULT_SHADOW_ENABLED,
    DEFAULT_CLOCK_ENABLED,
    DEFAULT_WEATHER_ENABLED,
    DEFAULT_HOME_ASSISTANT_ENABLED,
    DEFAULT_BROWSER_TASKS_ENABLED,
    DEFAULT_AI_REQUEST_FLOW_ENABLED,
    DEFAULT_SYSTEM_SECURITY_ENABLED,
    DEFAULT_ROUTING_FLOW_ENABLED,
    DEFAULT_AGENT_TASKS_ENABLED,
    DEFAULT_CURATOR_GALAXY_ENABLED,
    DEFAULT_INFRASTRUCTURE_ENABLED,
    DEFAULT_SERVICE_ENABLED,
    DEFAULT_SITE_ENABLED,
    DEFAULT_PULSE_ENABLED,
    DEFAULT_ACTIVITY_ENABLED,
    DEFAULT_SECTION_METRICS_ENABLED,
    DEFAULT_GITHUB_ENABLED,
    DEFAULT_AGENT_NEXUS_ENABLED,
    DEFAULT_AGENT_HUB_ENABLED,
    DEFAULT_AGENT_ATLAS_ENABLED,
    DEFAULT_AGENT_SENTINEL_ENABLED,
    DEFAULT_AGENT_FORGE_ENABLED,
    DEFAULT_AGENT_KEEPER_ENABLED,
    DEFAULT_AGENT_CURATOR_ENABLED,
    DEFAULT_AGENT_GRID_ENABLED,
    DEFAULT_AGENT_HEARTH_ENABLED,
    DEFAULT_AGENT_AUREUS_ENABLED,
    DEFAULT_AGENT_PULSE_ENABLED,
    DEFAULT_AGENT_ENVOY_ENABLED,
    DEFAULT_OPENCLAW_LIFECYCLE_ENABLED,
    DEFAULT_BROWSER_LIFECYCLE_ENABLED,
    DEFAULT_HOME_ASSISTANT_LIFECYCLE_ENABLED,
    ALLOWED_BEHAVIORS,
    parseFlag,
    resolveShadowEnabled,
    resolveClockEnabled,
    resolveWeatherEnabled,
    resolveHomeAssistantEnabled,
    resolveBrowserTasksEnabled,
    resolveAiRequestFlowEnabled,
    resolveSystemSecurityEnabled,
    resolveRoutingFlowEnabled,
    resolveAgentTasksEnabled,
    resolveCuratorGalaxyEnabled,
    resolveInfrastructureEnabled,
    resolveServiceEnabled,
    resolveSiteEnabled,
    resolvePulseEnabled,
    resolveActivityEnabled,
    resolveSectionMetricsEnabled,
    resolveGithubEnabled,
    resolveAgentNexusEnabled,
    resolveAgentHubEnabled,
    resolveAgentAtlasEnabled,
    resolveAgentSentinelEnabled,
    resolveAgentForgeEnabled,
    resolveAgentKeeperEnabled,
    resolveAgentCuratorEnabled,
    resolveAgentGridEnabled,
    resolveAgentHearthEnabled,
    resolveAgentAureusEnabled,
    resolveAgentPulseEnabled,
    resolveAgentEnvoyEnabled,
    resolveOpenclawLifecycleEnabled,
    resolveBrowserLifecycleEnabled,
    resolveHomeAssistantLifecycleEnabled,
    validateWidgetPresentation,
    createWidgetCoordinator,
  });
}));
