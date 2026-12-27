'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
  DEFAULT_ENABLED,
  normalizeHttpUrl,
  normalizeEnabled,
  normalizeEnabledForCatalog,
  publicCatalog,
} = require('../lib/widgetCatalog');
const { finite, homeAssistant, parseJson, percent } = require('../lib/widgetData');
const { marketSnapshot, normalizeSymbol, quoteFromChart } = require('../lib/marketData');
const {
  TYPE,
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
  validateWidgetPresentation,
  createWidgetCoordinator,
} = require('../public/js/frost/widgetCoordinator');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nfrost widget backend');

check('unknown and duplicate widget ids cannot be persisted', () => {
  assert.deepStrictEqual(normalizeEnabled(['clock', 'unknown', 'clock', 'github']), ['clock', 'github']);
  assert.deepStrictEqual(normalizeEnabled(null), [...DEFAULT_ENABLED]);
  assert(DEFAULT_ENABLED.includes('graph-explorer'));
  assert.deepStrictEqual(normalizeEnabledForCatalog(['clock'], 0), ['clock', 'graph-explorer']);
  assert.deepStrictEqual(normalizeEnabledForCatalog(['clock'], 1), ['clock']);
  assert.deepStrictEqual(
    normalizeEnabled(['clock', 'agent-keeper-life', 'agent-keeper']),
    ['clock', 'agent-keeper', 'agent-aureus', 'agent-pulse', 'agent-envoy'],
  );
});

check('catalogue enabled flags are derived from the normalized server list', () => {
  const catalog = publicCatalog(['clock']);
  assert.strictEqual(catalog.find((item) => item.id === 'clock').enabled, true);
  assert.strictEqual(catalog.find((item) => item.id === 'github').enabled, false);
  assert.ok(catalog.some((item) => item.id === 'section-metrics'));
});

check('widget navigation URLs accept only credential-free HTTP origins', () => {
  assert.strictEqual(normalizeHttpUrl('javascript:alert(1)'), '');
  assert.strictEqual(normalizeHttpUrl('https://user:pass@example.com'), '');
  assert.strictEqual(normalizeHttpUrl('https://home.example.com'), 'https://home.example.com/');
  assert.strictEqual(normalizeHttpUrl('https://home.example.com/' + 'x'.repeat(500)), '');
});

check('metric helpers preserve unavailable values rather than inventing zero', () => {
  assert.strictEqual(finite(undefined), null);
  assert.strictEqual(finite(null), null);
  assert.strictEqual(finite(''), null);
  assert.strictEqual(finite('not-a-number'), null);
  assert.strictEqual(finite(false), null);
  assert.strictEqual(finite('  '), null);
  assert.strictEqual(percent(undefined), null);
  assert.strictEqual(percent(120), 100);
  assert.strictEqual(parseJson('not json'), null);
});

check('widget routes are authenticated and widget writes are CSRF protected', () => {
  assert.match(server, /app\.get\(\['\/api\/frost\/widgets', '\/api\/admin\/frost\/widgets'\], requireAuth,/);
  assert.match(server, /app\.get\('\/api\/frost\/widgets\/data', requireAuth,/);
  assert.match(server, /app\.get\('\/api\/frost\/widgets\/market', requireAuth,/);
  assert.match(server, /app\.put\('\/api\/admin\/frost\/widgets', requireAuth, verifyCsrf,/);
  assert.match(server, /Unknown widget id:/);
  assert.match(server, /Home Assistant URL must be an HTTP or HTTPS URL/);
});

check('presentation shadow mode is independently server-controlled and defaults off', () => {
  assert.strictEqual(FLAG_ENV, 'FROST_WIDGET_PRESENTATION_SHADOW_ENABLED');
  assert.strictEqual(DEFAULT_SHADOW_ENABLED, false);
  assert.strictEqual(resolveShadowEnabled(undefined), false);
  assert.strictEqual(resolveShadowEnabled('true'), true);
  assert.strictEqual(resolveShadowEnabled('false', 'true'), false);
  assert.match(server, /shadowEnabled:\s*resolveWidgetPresentationShadowEnabled\(\s*process\.env\.FROST_WIDGET_PRESENTATION_SHADOW_ENABLED/);
});

check('Clock coordinator is on by default and still supports an explicit server opt-out', () => {
  assert.strictEqual(CLOCK_FLAG_ENV, 'FROST_CLOCK_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_CLOCK_ENABLED, true);
  assert.strictEqual(resolveClockEnabled(undefined), true);
  assert.strictEqual(resolveClockEnabled('true'), true);
  assert.strictEqual(resolveClockEnabled('false', 'true'), false);
  assert.match(server, /clockEnabled:\s*resolveClockCoordinatorEnabled\(\s*process\.env\.FROST_CLOCK_COORDINATOR_ENABLED/);
});

check('Weather coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(WEATHER_FLAG_ENV, 'FROST_WEATHER_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_WEATHER_ENABLED, false);
  assert.strictEqual(resolveWeatherEnabled(undefined), false);
  assert.strictEqual(resolveWeatherEnabled('true'), true);
  assert.strictEqual(resolveWeatherEnabled('false', 'true'), false);
  assert.match(server, /weatherEnabled:\s*resolveWeatherCoordinatorEnabled\(\s*process\.env\.FROST_WEATHER_COORDINATOR_ENABLED/);
});

check('Home Assistant coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(HOME_ASSISTANT_FLAG_ENV, 'FROST_HOME_ASSISTANT_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_HOME_ASSISTANT_ENABLED, false);
  assert.strictEqual(resolveHomeAssistantEnabled(undefined), false);
  assert.strictEqual(resolveHomeAssistantEnabled('true'), true);
  assert.strictEqual(resolveHomeAssistantEnabled('false', 'true'), false);
  assert.match(server, /homeAssistantEnabled:\s*productModules\.isEnabled\('home-automation'\) && resolveHomeAssistantCoordinatorEnabled\(\s*process\.env\.FROST_HOME_ASSISTANT_COORDINATOR_ENABLED/);
});

check('Browser Tasks coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(BROWSER_TASKS_FLAG_ENV, 'FROST_BROWSER_TASKS_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_BROWSER_TASKS_ENABLED, false);
  assert.strictEqual(resolveBrowserTasksEnabled(undefined), false);
  assert.strictEqual(resolveBrowserTasksEnabled('true'), true);
  assert.strictEqual(resolveBrowserTasksEnabled('false', 'true'), false);
  assert.match(server, /browserTasksEnabled:\s*resolveBrowserTasksCoordinatorEnabled\(\s*process\.env\.FROST_BROWSER_TASKS_COORDINATOR_ENABLED/);
});

check('AI Request Flow coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AI_REQUEST_FLOW_FLAG_ENV, 'FROST_AI_REQUEST_FLOW_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AI_REQUEST_FLOW_ENABLED, false);
  assert.strictEqual(resolveAiRequestFlowEnabled(undefined), false);
  assert.strictEqual(resolveAiRequestFlowEnabled('true'), true);
  assert.strictEqual(resolveAiRequestFlowEnabled('false', 'true'), false);
  assert.match(server, /aiRequestFlowEnabled:\s*resolveAiRequestFlowCoordinatorEnabled\(\s*process\.env\.FROST_AI_REQUEST_FLOW_COORDINATOR_ENABLED/);
});

check('System Security coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(SYSTEM_SECURITY_FLAG_ENV, 'FROST_SYSTEM_SECURITY_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_SYSTEM_SECURITY_ENABLED, false);
  assert.strictEqual(resolveSystemSecurityEnabled(undefined), false);
  assert.strictEqual(resolveSystemSecurityEnabled('true'), true);
  assert.strictEqual(resolveSystemSecurityEnabled('false', 'true'), false);
  assert.match(server, /systemSecurityEnabled:\s*productModules\.isEnabled\('home-automation'\) && resolveSystemSecurityCoordinatorEnabled\(\s*process\.env\.FROST_SYSTEM_SECURITY_COORDINATOR_ENABLED/);
});

check('System Routing coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(ROUTING_FLOW_FLAG_ENV, 'FROST_ROUTING_FLOW_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_ROUTING_FLOW_ENABLED, false);
  assert.strictEqual(resolveRoutingFlowEnabled(undefined), false);
  assert.strictEqual(resolveRoutingFlowEnabled('true'), true);
  assert.strictEqual(resolveRoutingFlowEnabled('false', 'true'), false);
  assert.match(server, /routingFlowEnabled:\s*resolveRoutingFlowCoordinatorEnabled\(\s*process\.env\.FROST_ROUTING_FLOW_COORDINATOR_ENABLED/);
});

check('Agent Tasks coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_TASKS_FLAG_ENV, 'FROST_AGENT_TASKS_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_TASKS_ENABLED, false);
  assert.strictEqual(resolveAgentTasksEnabled(undefined), false);
  assert.strictEqual(resolveAgentTasksEnabled('true'), true);
  assert.strictEqual(resolveAgentTasksEnabled('false', 'true'), false);
  assert.match(server, /agentTasksEnabled:\s*resolveAgentTasksCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_TASKS_COORDINATOR_ENABLED/);
});

check('Curator Galaxy coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(CURATOR_GALAXY_FLAG_ENV, 'FROST_CURATOR_GALAXY_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_CURATOR_GALAXY_ENABLED, false);
  assert.strictEqual(resolveCuratorGalaxyEnabled(undefined), false);
  assert.strictEqual(resolveCuratorGalaxyEnabled('true'), true);
  assert.strictEqual(resolveCuratorGalaxyEnabled('false', 'true'), false);
  assert.match(server, /curatorGalaxyEnabled:\s*resolveCuratorGalaxyCoordinatorEnabled\(\s*process\.env\.FROST_CURATOR_GALAXY_COORDINATOR_ENABLED/);
});
check('Infrastructure coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(INFRASTRUCTURE_FLAG_ENV, 'FROST_INFRASTRUCTURE_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_INFRASTRUCTURE_ENABLED, false);
  assert.strictEqual(resolveInfrastructureEnabled(undefined), false);
  assert.strictEqual(resolveInfrastructureEnabled('true'), true);
  assert.strictEqual(resolveInfrastructureEnabled('false', 'true'), false);
  assert.match(server, /infrastructureEnabled:\s*resolveInfrastructureCoordinatorEnabled\(\s*process\.env\.FROST_INFRASTRUCTURE_COORDINATOR_ENABLED/);
});
check('Agent Services coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(SERVICE_FLAG_ENV, 'FROST_SERVICE_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_SERVICE_ENABLED, false);
  assert.strictEqual(resolveServiceEnabled(undefined), false);
  assert.strictEqual(resolveServiceEnabled('true'), true);
  assert.strictEqual(resolveServiceEnabled('false', 'true'), false);
  assert.match(server, /serviceEnabled:\s*resolveServiceCoordinatorEnabled\(\s*process\.env\.FROST_SERVICE_COORDINATOR_ENABLED/);
});
check('Site Status coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(SITE_FLAG_ENV, 'FROST_SITE_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_SITE_ENABLED, false);
  assert.strictEqual(resolveSiteEnabled(undefined), false);
  assert.strictEqual(resolveSiteEnabled('true'), true);
  assert.strictEqual(resolveSiteEnabled('false', 'true'), false);
  assert.match(server, /siteEnabled:\s*resolveSiteCoordinatorEnabled\(\s*process\.env\.FROST_SITE_COORDINATOR_ENABLED/);
});
check('Stack Pulse coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(PULSE_FLAG_ENV, 'FROST_PULSE_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_PULSE_ENABLED, false);
  assert.strictEqual(resolvePulseEnabled(undefined), false);
  assert.strictEqual(resolvePulseEnabled('true'), true);
  assert.strictEqual(resolvePulseEnabled('false', 'true'), false);
  assert.match(server, /pulseEnabled:\s*resolvePulseCoordinatorEnabled\(\s*process\.env\.FROST_PULSE_COORDINATOR_ENABLED/);
});
check('Frost Activity coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(ACTIVITY_FLAG_ENV, 'FROST_ACTIVITY_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_ACTIVITY_ENABLED, false);
  assert.strictEqual(resolveActivityEnabled(undefined), false);
  assert.strictEqual(resolveActivityEnabled('true'), true);
  assert.strictEqual(resolveActivityEnabled('false', 'true'), false);
  assert.match(server, /activityEnabled:\s*resolveActivityCoordinatorEnabled\(\s*process\.env\.FROST_ACTIVITY_COORDINATOR_ENABLED/);
});
check('Website Sections coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(SECTION_METRICS_FLAG_ENV, 'FROST_SECTION_METRICS_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_SECTION_METRICS_ENABLED, false);
  assert.strictEqual(resolveSectionMetricsEnabled(undefined), false);
  assert.strictEqual(resolveSectionMetricsEnabled('true'), true);
  assert.strictEqual(resolveSectionMetricsEnabled('false', 'true'), false);
  assert.match(server, /sectionMetricsEnabled:\s*resolveSectionMetricsCoordinatorEnabled\(\s*process\.env\.FROST_SECTION_METRICS_COORDINATOR_ENABLED/);
});
check('GitHub coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(GITHUB_FLAG_ENV, 'FROST_GITHUB_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_GITHUB_ENABLED, false);
  assert.strictEqual(resolveGithubEnabled(undefined), false);
  assert.strictEqual(resolveGithubEnabled('true'), true);
  assert.strictEqual(resolveGithubEnabled('false', 'true'), false);
  assert.match(server, /githubEnabled:\s*resolveGithubCoordinatorEnabled\(\s*process\.env\.FROST_GITHUB_COORDINATOR_ENABLED/);
});
check('Nexus Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_NEXUS_FLAG_ENV, 'FROST_AGENT_NEXUS_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_NEXUS_ENABLED, false);
  assert.strictEqual(resolveAgentNexusEnabled(undefined), false);
  assert.strictEqual(resolveAgentNexusEnabled('true'), true);
  assert.strictEqual(resolveAgentNexusEnabled('false', 'true'), false);
  assert.match(server, /agentNexusEnabled:\s*resolveAgentNexusCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_NEXUS_COORDINATOR_ENABLED/);
});
check('Hub Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_HUB_FLAG_ENV, 'FROST_AGENT_HUB_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_HUB_ENABLED, false);
  assert.strictEqual(resolveAgentHubEnabled(undefined), false);
  assert.strictEqual(resolveAgentHubEnabled('true'), true);
  assert.strictEqual(resolveAgentHubEnabled('false', 'true'), false);
  assert.match(server, /agentHubEnabled:\s*resolveAgentHubCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_HUB_COORDINATOR_ENABLED/);
});
check('Atlas Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_ATLAS_FLAG_ENV, 'FROST_AGENT_ATLAS_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_ATLAS_ENABLED, false);
  assert.strictEqual(resolveAgentAtlasEnabled(undefined), false);
  assert.strictEqual(resolveAgentAtlasEnabled('true'), true);
  assert.strictEqual(resolveAgentAtlasEnabled('false', 'true'), false);
  assert.match(server, /agentAtlasEnabled:\s*resolveAgentAtlasCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_ATLAS_COORDINATOR_ENABLED/);
});
check('Sentinel Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_SENTINEL_FLAG_ENV, 'FROST_AGENT_SENTINEL_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_SENTINEL_ENABLED, false);
  assert.strictEqual(resolveAgentSentinelEnabled(undefined), false);
  assert.strictEqual(resolveAgentSentinelEnabled('true'), true);
  assert.strictEqual(resolveAgentSentinelEnabled('false', 'true'), false);
  assert.match(server, /agentSentinelEnabled:\s*resolveAgentSentinelCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_SENTINEL_COORDINATOR_ENABLED/);
});

check('Forge Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_FORGE_FLAG_ENV, 'FROST_AGENT_FORGE_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_FORGE_ENABLED, false);
  assert.strictEqual(resolveAgentForgeEnabled(undefined), false);
  assert.strictEqual(resolveAgentForgeEnabled('true'), true);
  assert.strictEqual(resolveAgentForgeEnabled('false', 'true'), false);
  assert.match(server, /agentForgeEnabled:\s*resolveAgentForgeCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_FORGE_COORDINATOR_ENABLED/);
});

check('Keeper Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_KEEPER_FLAG_ENV, 'FROST_AGENT_KEEPER_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_KEEPER_ENABLED, false);
  assert.strictEqual(resolveAgentKeeperEnabled(undefined), false);
  assert.strictEqual(resolveAgentKeeperEnabled('true'), true);
  assert.strictEqual(resolveAgentKeeperEnabled('false', 'true'), false);
  assert.match(server, /agentKeeperEnabled:\s*resolveAgentKeeperCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_KEEPER_COORDINATOR_ENABLED/);
});

check('Curator Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_CURATOR_FLAG_ENV, 'FROST_AGENT_CURATOR_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_CURATOR_ENABLED, false);
  assert.strictEqual(resolveAgentCuratorEnabled(undefined), false);
  assert.strictEqual(resolveAgentCuratorEnabled('true'), true);
  assert.strictEqual(resolveAgentCuratorEnabled('false', 'true'), false);
  assert.match(server, /agentCuratorEnabled:\s*resolveAgentCuratorCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_CURATOR_COORDINATOR_ENABLED/);
});

check('Grid Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_GRID_FLAG_ENV, 'FROST_AGENT_GRID_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_GRID_ENABLED, false);
  assert.strictEqual(resolveAgentGridEnabled(undefined), false);
  assert.strictEqual(resolveAgentGridEnabled('true'), true);
  assert.strictEqual(resolveAgentGridEnabled('false', 'true'), false);
  assert.match(server, /agentGridEnabled:\s*resolveAgentGridCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_GRID_COORDINATOR_ENABLED/);
});

check('Hearth Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_HEARTH_FLAG_ENV, 'FROST_AGENT_HEARTH_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_HEARTH_ENABLED, false);
  assert.strictEqual(resolveAgentHearthEnabled(undefined), false);
  assert.strictEqual(resolveAgentHearthEnabled('true'), true);
  assert.strictEqual(resolveAgentHearthEnabled('false', 'true'), false);
  assert.match(server, /agentHearthEnabled:\s*resolveAgentHearthCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_HEARTH_COORDINATOR_ENABLED/);
});

check('Aureus Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_AUREUS_FLAG_ENV, 'FROST_AGENT_AUREUS_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_AUREUS_ENABLED, false);
  assert.strictEqual(resolveAgentAureusEnabled(undefined), false);
  assert.strictEqual(resolveAgentAureusEnabled('true'), true);
  assert.strictEqual(resolveAgentAureusEnabled('false', 'true'), false);
  assert.match(server, /agentAureusEnabled:\s*resolveAgentAureusCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_AUREUS_COORDINATOR_ENABLED/);
});

check('Pulse Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_PULSE_FLAG_ENV, 'FROST_AGENT_PULSE_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_PULSE_ENABLED, false);
  assert.strictEqual(resolveAgentPulseEnabled(undefined), false);
  assert.strictEqual(resolveAgentPulseEnabled('true'), true);
  assert.strictEqual(resolveAgentPulseEnabled('false', 'true'), false);
  assert.match(server, /agentPulseEnabled:\s*resolveAgentPulseCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_PULSE_COORDINATOR_ENABLED/);
});

check('Envoy Agent coordinator activation is an independent default-off server flag', () => {
  assert.strictEqual(AGENT_ENVOY_FLAG_ENV, 'FROST_AGENT_ENVOY_COORDINATOR_ENABLED');
  assert.strictEqual(DEFAULT_AGENT_ENVOY_ENABLED, false);
  assert.strictEqual(resolveAgentEnvoyEnabled(undefined), false);
  assert.strictEqual(resolveAgentEnvoyEnabled('true'), true);
  assert.strictEqual(resolveAgentEnvoyEnabled('false', 'true'), false);
  assert.match(server, /agentEnvoyEnabled:\s*resolveAgentEnvoyCoordinatorEnabled\(\s*process\.env\.FROST_AGENT_ENVOY_COORDINATOR_ENABLED/);
});

check('presentation validation accepts only registered enabled authorized widgets', () => {
  const knownWidgetIds = new Set(['clock', 'weather', 'system-security']);
  const enabledWidgetIds = new Set(['clock', 'system-security']);
  const authorizedWidgetIds = new Set(['clock']);
  const base = {
    type: TYPE,
    version: VERSION,
    requestId: 'req-123',
    widgetId: 'clock',
    behavior: ['open', 'expand', 'focus', 'highlight'],
    reason: 'current_time_requested',
    source: 'local-intent',
    ttlMs: 4000,
  };
  const policy = { knownWidgetIds, enabledWidgetIds, authorizedWidgetIds };
  assert.deepStrictEqual(validateWidgetPresentation(base, policy).action, base);
  assert.strictEqual(
    validateWidgetPresentation({ ...base, widgetId: 'selector:#clock' }, policy).error.code,
    'invalid_widget_id'
  );
  assert.strictEqual(
    validateWidgetPresentation({ ...base, widgetId: 'unknown-widget' }, policy).error.code,
    'unknown_widget'
  );
  assert.strictEqual(
    validateWidgetPresentation({ ...base, widgetId: 'weather' }, policy).error.code,
    'disabled_widget'
  );
  assert.strictEqual(
    validateWidgetPresentation({ ...base, widgetId: 'system-security' }, policy).error.code,
    'unauthorized_widget'
  );
});

check('presentation validation rejects selectors HTML scripts executable fields and malformed correlation', () => {
  const policy = {
    knownWidgetIds: new Set(['clock']),
    enabledWidgetIds: new Set(['clock']),
    authorizedWidgetIds: new Set(['clock']),
  };
  const base = {
    type: TYPE, version: VERSION, requestId: 'req-123', widgetId: 'clock',
    behavior: ['open'], reason: 'current_time_requested', source: 'local-intent', ttlMs: 4000,
  };
  for (const [field, value] of [
    ['selector', '#clock'],
    ['html', '<img src=x onerror=alert(1)>'],
    ['script', 'alert(1)'],
    ['payload', { execute: true }],
    ['onPresent', () => {}],
  ]) {
    assert.strictEqual(
      validateWidgetPresentation({ ...base, [field]: value }, policy).error.code,
      'unexpected_field',
      field
    );
  }
  assert.strictEqual(
    validateWidgetPresentation({ ...base, behavior: ['open', 'execute'] }, policy).error.code,
    'invalid_behavior'
  );
  assert.strictEqual(
    validateWidgetPresentation({ ...base, requestId: '<script>' }, policy).error.code,
    'invalid_request_id'
  );
  const getterPayload = {};
  Object.defineProperty(getterPayload, 'type', { enumerable: true, get() { throw new Error('executed'); } });
  assert.strictEqual(validateWidgetPresentation(getterPayload, policy).error.code, 'invalid_action');
});

check('the coordinator is inert while off and validates without presenting in shadow mode', () => {
  const policy = {
    knownWidgetIds: new Set(['clock']),
    enabledWidgetIds: new Set(['clock']),
    authorizedWidgetIds: new Set(['clock']),
  };
  const action = {
    type: TYPE, version: VERSION, requestId: 'req-123', widgetId: 'clock',
    behavior: ['open'], reason: 'current_time_requested', source: 'local-intent', ttlMs: 4000,
  };
  const observed = [];
  const coordinator = createWidgetCoordinator({ policy, onShadowAction: value => observed.push(value) });
  assert.strictEqual(coordinator.present(action).error.code, 'presentation_disabled');
  assert.strictEqual(observed.length, 0);
  coordinator.configure({ shadowEnabled: true });
  assert.strictEqual(coordinator.present(action).mode, 'shadow');
  assert.strictEqual(observed.length, 1);
  assert.strictEqual(coordinator.present({ ...action, html: '<b>x</b>' }).error.code, 'unexpected_field');
  assert.strictEqual(observed.length, 1);
});

check('active presentation is limited to the independently enabled widget set', () => {
  const policy = {
    knownWidgetIds: new Set(['clock', 'weather']),
    enabledWidgetIds: new Set(['clock', 'weather']),
    authorizedWidgetIds: new Set(['clock', 'weather']),
  };
  const calls = [];
  const coordinator = createWidgetCoordinator({
    policy,
    activeWidgetIds: new Set(['clock']),
    presenter: action => {
      calls.push(action.widgetId);
      return { temporary: true };
    },
  });
  const action = {
    type: TYPE, version: VERSION, requestId: 'req-123', widgetId: 'clock',
    behavior: ['open'], reason: 'current_time_requested', source: 'local-intent', ttlMs: 4000,
  };
  const active = coordinator.present(action);
  assert.strictEqual(active.mode, 'active');
  assert.deepStrictEqual(active.result, { temporary: true });
  assert.deepStrictEqual(calls, ['clock']);
  assert.strictEqual(
    coordinator.present({ ...action, widgetId: 'weather' }).error.code,
    'widget_not_active'
  );
  assert.deepStrictEqual(calls, ['clock']);
});

check('must-fail controls prove forbidden operations are not accepted accidentally', () => {
  const policy = {
    knownWidgetIds: new Set(['clock']),
    enabledWidgetIds: new Set(['clock']),
    authorizedWidgetIds: new Set(['clock']),
  };
  const unsafe = {
    type: TYPE, version: VERSION, requestId: 'req-123', widgetId: 'clock',
    behavior: ['execute'], reason: 'current_time_requested', source: 'local-intent',
    ttlMs: 4000, selector: '#clock',
  };
  assert.throws(() => {
    assert.strictEqual(validateWidgetPresentation(unsafe, policy).ok, true);
  }, /false !== true/);
  assert.throws(() => {
    assert.strictEqual(resolveShadowEnabled(undefined), true);
  }, /false !== true/);
});

check('market symbols are bounded and quote changes are derived from provider evidence', () => {
  assert.strictEqual(normalizeSymbol('msft'), 'MSFT');
  assert.strictEqual(normalizeSymbol('MSFT; rm -rf'), '');
  const quote = quoteFromChart('MSFT', { chart: { result: [{ meta: {
    regularMarketPrice: 420, previousClose: 400, regularMarketTime: 1_700_000_000,
    currency: 'USD', regularMarketDayLow: 395, regularMarketDayHigh: 425,
    fiftyTwoWeekLow: 300, fiftyTwoWeekHigh: 450,
  } }] } }, 1_700_000_100_000);
  assert.strictEqual(quote.change, 20);
  assert.strictEqual(quote.changePercent, 5);
  assert.strictEqual(quote.stale, false);
});

check('browser routes are separate from chat and preserve request-scoped providers', () => {
  const limiterDefinition = server.indexOf('const browserTaskLimiter = rateLimit({');
  const browserRoute = server.indexOf("app.post('/api/frost/browser/tasks', browserTaskLimiter, requireAuth, verifyCsrf,");
  assert.ok(limiterDefinition >= 0, 'browser task limiter must be defined');
  assert.ok(browserRoute > limiterDefinition, 'browser task limiter must be initialized before route registration');
  assert.match(server, /app\.post\('\/api\/ai\/chat', aiLimiter, requireAuth,/);
  const chatRoute = server.slice(server.indexOf("app.post('/api/ai/chat'"),
    server.indexOf("app.post('/api/frost/voice/events'"));
  assert.doesNotMatch(chatRoute, /'provider' in req\.body|req\.body\??\.provider/,
    'native Chat ignores request-scoped provider selection');
});

check('browser task creation rejects invalid initial URLs before ownership lookup or worker dispatch', () => {
  const routeStart = server.indexOf("app.post('/api/frost/browser/tasks', browserTaskLimiter, requireAuth, verifyCsrf,");
  const routeEnd = server.indexOf("app.get('/api/frost/browser/tasks/:id'", routeStart);
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /createBrowserTaskRequestHandler\(\{/);
  assert.match(route, /activeBrowserTasks,/);
  assert.match(route, /browserTasks,/);
  assert.match(route, /isCutoverEnabled: isBrowserWorkerCutoverEnabled/);
});

(async () => {
  const visibilityStart = server.indexOf('function setExecutionVisibilityHeaders(res, metadata) {');
  const visibilityEnd = server.indexOf('\n}', visibilityStart);
  assert(visibilityStart >= 0 && visibilityEnd > visibilityStart, 'execution visibility header writer must exist');
  const setExecutionVisibilityHeaders = vm.runInNewContext(
    `(${server.slice(visibilityStart, visibilityEnd + 2)})`);
  const routeStart = server.indexOf("app.post('/api/ai/chat',");
  const routeEnd = server.indexOf("\n});\n\napp.post('/api/frost/voice/events'", routeStart);
  assert(routeStart >= 0 && routeEnd > routeStart, 'native Chat route must exist');
  const route = server.slice(routeStart, routeEnd) + '\n});';
  let handler;
  let recall;
  let nativeResult;
  let nativeCalls;
  let nativeThrows;
  const errors = [];
  const keeper = require('../lib/keeperChatContext');
  const { classifyTurn } = require('../lib/turnRouter');
  const environment = {
    app: { post(_path, ...handlers) { handler = handlers.at(-1); } },
    aiLimiter() {}, requireAuth() {}, AbortController, AbortSignal,
    crypto: { randomUUID: () => 'attribution-fixture' },
    DIRECT_CHAT_TIMEOUT_MS: 60000,
    KEEPER_RECALL_TURN_TIMEOUT_MS: keeper.KEEPER_RECALL_TURN_TIMEOUT_MS,
    shouldRecall: keeper.shouldRecall,
    classifyTurn,
    handleFastPath: async () => null,
    logger: { warn() {}, info() {} },
    safeRecallDiagnostic: keeper.safeRecallDiagnostic,
    buildKeeperRecallWorkContext: keeper.buildKeeperRecallWorkContext,
    keeperChatContext: async () => recall,
    greetingTemplate: require('../lib/frostGreetingTemplate').greetingTemplate,
    resolveResponseLanguage: require('../lib/responseLanguage').resolveResponseLanguage,
    localizeKeeperRecall: require('../lib/responseLanguage').localizeKeeperRecall,
    handoverHoldingAnswer: require('../lib/responseLanguage').handoverHoldingAnswer,
    responseLanguageFailure: require('../lib/responseLanguage').responseLanguageFailure,
    responseLanguageInstruction: require('../lib/responseLanguage').responseLanguageInstruction,
    responseLanguageUnavailable: require('../lib/responseLanguage').responseLanguageUnavailable,
    validateResponseLanguage: require('../lib/responseLanguage').validateResponseLanguage,
    executionVisibility: require('../lib/runtimeRegistry').executionVisibility,
    setExecutionVisibilityHeaders,
    bindClientAbandonment: () => () => {},
    startStreamingAiResponse() {},
    mcpContentChunk: text => `data: ${JSON.stringify({ text })}\n\n`,
    runOpenclawConversation: async () => {
      nativeCalls++;
      if (nativeThrows) throw new Error('fixture failure');
      return nativeResult;
    },
    getGatewayEnv: () => ({}), pkg: { version: 'fixture' },
    console: { log() {}, error(...args) { errors.push(args); } }, setInterval, clearInterval,
  };
  vm.runInNewContext(route, environment);
  assert.strictEqual(typeof handler, 'function');
  const scenarios = [
    { prompt: 'Hallo', expected: 'greeting', calls: 0 },
    { prompt: 'What do you remember about the boiler',
      recall: { status: 'injected', context: 'fact', answer: 'The boiler is serviced annually.' },
      expected: 'keeper-recall', calls: 0 },
    { prompt: 'tell me something keeper knows', recall: { status: 'empty', context: '' },
      expected: 'keeper-recall', calls: 0 },
    { prompt: 'tell me something keeper knows', recall: { status: 'unavailable', context: '' },
      expected: 'keeper-recall', calls: 0 },
    { prompt: 'tell me something keeper knows', recall: { status: 'timeout', context: '' },
      expected: 'keeper-recall', calls: 0 },
    { prompt: 'tell me something keeper knows', recall: { status: 'injected', context: 'fact' },
      result: { ok: true, text: 'The native answer is ready.' }, expected: 'native-binding', calls: 1 },
    { prompt: 'tell me something keeper knows', recall: { status: 'injected', context: 'fact' },
      result: { ok: false, reason: 'fixture_failure' }, expected: 'native-binding', calls: 1 },
    { prompt: 'What time is it?', result: { ok: true, text: 'The native answer is ready.' }, expected: 'native-binding', calls: 1 },
    { prompt: 'What time is it?', result: { ok: false, reason: 'fixture_failure' },
      expected: 'native-binding', calls: 1 },
    { prompt: 'What time is it?', throws: true, expected: 'native-binding', calls: 1 },
  ];
  for (const scenario of scenarios) {
    recall = scenario.recall;
    nativeResult = scenario.result;
    nativeCalls = 0;
    nativeThrows = scenario.throws;
    errors.length = 0;
    const headers = {};
    const frames = [];
    const response = {
      setHeader(name, value) { headers[name] = value; },
      write(frame) { frames.push(frame); },
      end() { this.writableEnded = true; },
    };
    await handler({ sessionID: 'fixture', app: { locals: {} },
      body: { messages: [{ role: 'user', content: scenario.prompt }] } }, response);
    const outcome = scenario.outcome || (scenario.throws || scenario.result?.ok === false
      || ['unavailable', 'timeout'].includes(scenario.recall?.status) ? 'failed' : 'success');
    if (scenario.recall?.answer) {
      check('What do you remember about the boiler returns a Keeper answer without throwing', () => {
        assert.match(frames.join(''), /The boiler is serviced annually\./);
        assert.deepStrictEqual(errors, []);
      });
    }
    check(`Chat attribution reflects ${scenario.expected} with ${outcome}`, () => {
      const local = scenario.expected !== 'native-binding';
      assert.strictEqual(nativeCalls, scenario.calls);
      assert.strictEqual(response.writableEnded, true);
      assert.match(frames.join(''), new RegExp(`"terminalOutcome":"${outcome}"`));
      assert.strictEqual(headers['X-SNFX-Runtime-Id'], local ? 'athena-template' : 'openclaw');
      assert.strictEqual(headers['X-SNFX-Execution-Class'], local ? 'template' : 'agent-runtime');
      assert.strictEqual(headers['X-SNFX-Data-Boundary'], local ? 'local' : 'runtime');
      assert.strictEqual(headers['X-SNFX-Privacy-Label'], local ? 'Local template' : 'Agent runtime');
      assert.strictEqual(headers['X-SNFX-Routing-Reason'], scenario.expected);
      assert.strictEqual(headers['X-SNFX-AI-Label'], scenario.expected === 'greeting'
        ? 'Athena / greeting template' : local ? 'Athena / Keeper recall template' : 'OpenClaw / Frost');
    });
  }
  const mutated = route.replace('setExecutionVisibilityHeaders(res, fastReply?.text || recallTemplate ?',
    'setExecutionVisibilityHeaders(res, fastReply?.text ?');
  assert.notStrictEqual(mutated, route, 'the negative control must change the route');
  vm.runInNewContext(mutated, environment);
  recall = { status: 'injected', context: 'fact', answer: 'Keeper fact' };
  nativeCalls = 0;
  nativeThrows = false;
  const mutatedHeaders = {};
  await handler({ sessionID: 'fixture', app: { locals: {} },
    body: { messages: [{ role: 'user', content: 'tell me something keeper knows' }] } }, {
    setHeader(name, value) { mutatedHeaders[name] = value; }, write() {}, end() {},
  });
  check('Chat attribution control detects a Keeper template mislabeled as native', () => {
    assert.throws(() => assert.strictEqual(mutatedHeaders['X-SNFX-Runtime-Id'], 'athena-template'));
    assert.strictEqual(nativeCalls, 0);
  });
  const market = await marketSnapshot(['MSFT'], {
    now: 1_700_000_100_000,
    fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify({ chart: { result: [{ meta: {
      regularMarketPrice: 420, previousClose: 400, regularMarketTime: 1_700_000_000,
      currency: 'USD', regularMarketDayLow: 395, regularMarketDayHigh: 425,
      fiftyTwoWeekLow: 300, fiftyTwoWeekHigh: 450,
    } }] } }) }),
  });
  check('market snapshots expose an explicit available count and timestamp', () => {
    assert.strictEqual(market.available, 1);
    assert.strictEqual(market.requested, 1);
    assert.strictEqual(market.quotes[0].symbol, 'MSFT');
    assert.strictEqual(market.checkedAt, new Date(1_700_000_100_000).toISOString());
  });
  const responses = {
    homeassistant__get_version: '2026.9.2',
    'homeassistant__domain_summary_tool:light': JSON.stringify({ state_distribution: { on: 3, off: 7, unavailable: 2 } }),
    'homeassistant__domain_summary_tool:person': JSON.stringify({ state_distribution: { home: 2, not_home: 1, unavailable: 1 } }),
    'homeassistant__domain_summary_tool:alarm_control_panel': JSON.stringify({ state_distribution: { armed_home: 1 } }),
    'homeassistant__domain_summary_tool:media_player': JSON.stringify({ state_distribution: { playing: 1 } }),
    'homeassistant__search_entities_tool:window': JSON.stringify({ results: Array.from({ length: 100 }, () => ({ state: 'on' })) }),
    'homeassistant__list_entities:binary_sensor': [
      { entity_id: 'binary_sensor.all_windows', state: 'on' },
      { entity_id: 'binary_sensor.all_windows_bedroom', state: 'on' },
      { entity_id: 'binary_sensor.kitchen_window', state: 'on' },
      { entity_id: 'binary_sensor.bedroom_window', state: 'off' },
    ].map((entity) => JSON.stringify(entity, null, 2)).join('\n'),
    'homeassistant__search_entities_tool:sensor.temperature': JSON.stringify({ results: [{ entity_id: 'sensor.temperature', state: '21.5', attributes: { unit_of_measurement: '°C' } }] }),
    'homeassistant__search_entities_tool:sensor.p1_meter_5c2faf1124ce_active_power': JSON.stringify({ results: [
      { entity_id: 'sensor.p1_meter_5c2faf1124ce_l1_active_power', state: '999', unit: 'W' },
      { entity_id: 'sensor.p1_meter_5c2faf1124ce_active_power', state: '482', unit: 'W' },
    ] }),
    'homeassistant__list_entities:weather': [
      { entity_id: 'weather.home', state: 'cloudy' },
      { entity_id: 'weather.buienradar', state: 'rainy' },
    ].map((entity) => JSON.stringify(entity, null, 2)).join('\n'),
    'homeassistant__search_entities_tool:sensor.speedtest_download': JSON.stringify({ results: [
      { entity_id: 'sensor.speedtest_download', state: '930', unit: 'Mbit/s' },
    ] }),
    'homeassistant__search_entities_tool:synology': JSON.stringify({
      results: [
        { entity_id: 'sensor.hcn_nas_cpu_utilization_total', state: '12' },
        { entity_id: 'sensor.hcn_nas_memory_usage_real', state: '34' },
        { entity_id: 'sensor.hcn_nas_volume_2_volume_used', state: '56.8' },
      ],
    }),
    'homeassistant__search_entities_tool:sensor.hcn_nas_last_boot': JSON.stringify({
      results: [{ entity_id: 'sensor.hcn_nas_last_boot', state: new Date(Date.now() - 3600_000).toISOString() }],
    }),
  };
  const names = [
    'homeassistant__get_version',
    'homeassistant__domain_summary_tool',
    'homeassistant__search_entities_tool',
    'homeassistant__list_entities',
    'ha_get_state',
  ];
  const homeOptions = {
    mapping: {
      temperatureEntity: 'sensor.temperature', energyEntity: 'sensor.p1_meter_5c2faf1124ce_active_power',
      downloadsEntity: 'sensor.speedtest_download', infrastructureQuery: 'synology',
      infrastructureUptimeEntity: 'sensor.hcn_nas_last_boot',
    },
    servers: [{ enabled: true, url: 'http://hub' }],
    listTools: async () => ({
      ok: true,
      routes: Object.fromEntries(names.map((name) => [name, { url: 'http://hub' }])),
    }),
    callTool: async (_route, name, args) => {
      const key = name + (args.domain ? ':' + args.domain : args.query ? ':' + args.query : '');
      return { ok: true, text: responses[key] || responses[name] || '{}' };
    },
    homeUrl: 'https://home.example.com/',
  };
  const result = await homeAssistant(homeOptions);
  check('Home Assistant aggregation preserves measured zeroes and NAS metrics', () => {
    assert.strictEqual(result.status, 'Connected');
    assert.strictEqual(result.lightsOn, 3);
    assert.strictEqual(result.windowsOpen, 1);
    assert.strictEqual(result.livingRoomTemperature, 21.5);
    assert.strictEqual(result.energyWatts, 482);
    assert.strictEqual(result.downloadsMbps, 930);
    assert.strictEqual(result.partial.lights, true);
    assert.strictEqual(result.partial.people, true);
    assert.strictEqual(result.partial.windows, false);
    assert.strictEqual(result.infrastructure.synology.cpuPercent, 12);
    assert.strictEqual(result.infrastructure.synology.diskPercent, 56.8);
    assert.ok(result.infrastructure.synology.uptimeSeconds >= 3500);
  });
  const groupedLightIds = ['light.strip_parent', 'light.strip_segment_1', 'light.strip_segment_2'];
  const groupedLightResult = await homeAssistant({
    ...homeOptions,
    homeUrl: 'https://home.example.com/grouped-light-test',
    mapping: { ...homeOptions.mapping, badges: groupedLightIds.map(entity => ({ entity })),
      physicalLightGroups: [groupedLightIds] },
    callTool: async (_route, name, args) => {
      if (name === 'ha_get_state') return { ok: true, text: JSON.stringify({
        results: groupedLightIds.map(entity_id => ({ entity_id, state: 'on' })),
      }) };
      const key = name + (args.domain ? ':' + args.domain : args.query ? ':' + args.query : '');
      if (key === 'homeassistant__domain_summary_tool:light') {
        return { ok: true, text: JSON.stringify({ state_distribution: { on: 5, off: 7 } }) };
      }
      return { ok: true, text: responses[key] || responses[name] || '{}' };
    },
  });
  check('Home Assistant counts grouped lightstrip entities as one physical light', () => {
    assert.strictEqual(groupedLightResult.lightsOn, 3);
    assert.strictEqual(groupedLightResult.partial.lights, false);
  });
  const partialGroupedLightResult = await homeAssistant({
    ...homeOptions,
    homeUrl: 'https://home.example.com/grouped-light-partial-test',
    mapping: { ...homeOptions.mapping, badges: groupedLightIds.map(entity => ({ entity })),
      physicalLightGroups: [groupedLightIds] },
    callTool: async (_route, name, args) => {
      if (name === 'ha_get_state') return { ok: true, text: JSON.stringify({
        results: groupedLightIds.slice(1).map(entity_id => ({ entity_id, state: 'on' })),
      }) };
      const key = name + (args.domain ? ':' + args.domain : args.query ? ':' + args.query : '');
      if (key === 'homeassistant__domain_summary_tool:light') {
        return { ok: true, text: JSON.stringify({ state_distribution: { on: 5, off: 7 } }) };
      }
      return { ok: true, text: responses[key] || responses[name] || '{}' };
    },
  });
  check('Home Assistant withholds grouped light counts when a member state is missing', () => {
    assert.strictEqual(partialGroupedLightResult.lightsOn, null);
    assert.strictEqual(partialGroupedLightResult.partial.lights, true);
  });
  const bearerCalls = [];
  const directResult = await homeAssistant({
    ...homeOptions,
    homeUrl: 'https://home.example.com/direct-token-test',
    mcpToken: 'fixture-token',
    listTools: async (servers, callOptions) => {
      bearerCalls.push({ operation: 'listTools', servers, callOptions });
      return {
        ok: true,
        routes: Object.fromEntries(names.map((name) => [name, servers[0]])),
      };
    },
    callTool: async (route, name, args, callOptions) => {
      bearerCalls.push({ operation: 'callTool', route, name, callOptions });
      const key = name + (args.domain ? ':' + args.domain : args.query ? ':' + args.query : '');
      return { ok: true, text: responses[key] || responses[name] || '{}' };
    },
  });
  check('direct Home Assistant enrichment forwards bounded bearer options and extracts Synology uptime', () => {
    assert.strictEqual(directResult.infrastructure.synology.cpuPercent, 12);
    assert.strictEqual(directResult.infrastructure.synology.memoryPercent, 34);
    assert.strictEqual(directResult.infrastructure.synology.diskPercent, 56.8);
    assert.ok(directResult.infrastructure.synology.uptimeSeconds >= 3500);
    assert.ok(bearerCalls.some(call => call.operation === 'listTools'));
    assert.ok(bearerCalls.some(call => call.operation === 'callTool'));
    for (const call of bearerCalls) {
      assert.deepStrictEqual(call.callOptions, {
        timeoutMs: 4000,
        bearerToken: 'fixture-token',
      });
    }
    assert.doesNotMatch(JSON.stringify(directResult), /fixture-token/);
  });
  const liveCalls = [];
  const liveSearchTool = {
    name: 'ha_search',
    inputSchema: {
      properties: {
        query: { type: 'str | None', default: null },
        domain_filter: { type: 'str | None', default: null },
        limit: { type: 'int', default: 10 },
        result_fields: { type: 'str | list[str] | None', default: null },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  };
  const liveStateTool = {
    name: 'ha_get_state',
    inputSchema: {
      properties: {
        entity_id: { type: 'str | list[str]' },
        fields: { type: 'str | list[str] | None', default: null },
        attribute_keys: { type: 'str | list[str] | None', default: null },
      },
      required: ['entity_id'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  };
  const liveResult = await homeAssistant({
    ...homeOptions,
    homeUrl: 'https://home.example.com/live-ha-schema',
    mcpToken: 'live-fixture-token',
    listTools: async servers => ({
      ok: true,
      tools: [liveSearchTool, liveStateTool],
      routes: { ha_search: servers[0], ha_get_state: servers[0] },
    }),
    callTool: async (_route, name, args, callOptions) => {
      liveCalls.push({ name, args, callOptions });
      if (name === 'ha_get_state') {
        const states = Object.fromEntries(args.entity_id.map(entityId => {
          const state = {
            sensor_hcn_nas_cpu_utilization_total: '17.2',
            sensor_hcn_nas_memory_usage_real: '41',
            sensor_hcn_nas_volume_2_volume_used: '63.4',
            sensor_hcn_nas_last_boot: new Date(Date.now() - 7200_000).toISOString(),
          }[entityId.replace(/\./g, '_')];
          return [entityId, { entity_id: entityId, state }];
        }));
        return {
          ok: true,
          text: JSON.stringify({ data: { success: true, count: args.entity_id.length, states } }),
        };
      }
      let entities = [];
      if (args.query === 'sensor.temperature') {
        entities = [{ entity_id: 'sensor.temperature', state: '20', attributes: { unit_of_measurement: '°C' } }];
      } else if (args.query === 'sensor.p1_meter_5c2faf1124ce_active_power') {
        entities = [{ entity_id: 'sensor.p1_meter_5c2faf1124ce_active_power', state: '0.5', attributes: { unit_of_measurement: 'kW' } }];
      } else if (args.query === 'sensor.speedtest_download') {
        entities = [{ entity_id: 'sensor.speedtest_download', state: '100', attributes: { unit_of_measurement: 'Mbit/s' } }];
      } else if (args.query === 'synology') {
        entities = [
          { entity_id: 'sensor.hcn_nas_cpu_utilization_total', friendly_name: 'HN-NAS CPU utilization (total)', state: '17.2' },
          { entity_id: 'sensor.hcn_nas_memory_usage_real', friendly_name: 'HN-NAS Memory usage (real)', state: '41' },
          { entity_id: 'sensor.hcn_nas_volume_2_volume_used', friendly_name: 'HN-NAS Volume 2 volume used', state: '63.4' },
        ];
      } else if (args.query === 'sensor.hcn_nas_last_boot') {
        entities = [{
          entity_id: 'sensor.hcn_nas_last_boot',
          friendly_name: 'HN-NAS uptime',
          state: new Date(Date.now() - 7200_000).toISOString(),
        }];
      } else if (args.domain_filter === 'weather') {
        entities = [{ entity_id: 'weather.home', state: 'cloudy' }];
      } else if (args.domain_filter === 'binary_sensor') {
        entities = [{ entity_id: 'binary_sensor.kitchen_window', state: 'off' }];
      }
      return {
        ok: true,
        text: JSON.stringify({
          data: {
            success: true,
            entities,
            count: entities.length,
            partial: false,
          },
        }),
      };
    },
  });
  check('live ha_search catalog schema drives direct read-only Synology telemetry', () => {
    assert.strictEqual(liveResult.status, 'Connected');
    assert.strictEqual(liveResult.infrastructure.synology.cpuPercent, 17.2);
    assert.strictEqual(liveResult.infrastructure.synology.memoryPercent, 41);
    assert.strictEqual(liveResult.infrastructure.synology.diskPercent, 63.4);
    assert.ok(liveResult.infrastructure.synology.uptimeSeconds >= 7100);
    assert.strictEqual(liveResult.livingRoomTemperature, 20);
    assert.strictEqual(liveResult.energyWatts, 500);
    assert.strictEqual(liveResult.downloadsMbps, 100);
    assert.ok(liveCalls.length > 0);
    assert.ok(liveCalls.every(call => ['ha_search', 'ha_get_state'].includes(call.name)));
    assert.ok(liveCalls.filter(call => call.name === 'ha_search')
      .every(call => !Object.prototype.hasOwnProperty.call(call.args, 'domain')));
    assert.ok(liveCalls.some(call => call.args.domain_filter === 'weather'));
    assert.deepStrictEqual(liveCalls.find(call => call.args.query === 'synology').args.result_fields,
      ['entity_id', 'friendly_name', 'state']);
    const stateCall = liveCalls.find(call => call.name === 'ha_get_state');
    assert.deepStrictEqual(stateCall.args.fields,
      ['entity_id', 'state', 'attributes', 'last_changed', 'last_updated']);
    assert.deepStrictEqual(stateCall.args.entity_id.sort(), [
      'sensor.hcn_nas_cpu_utilization_total',
      'sensor.hcn_nas_last_boot',
      'sensor.hcn_nas_memory_usage_real',
      'sensor.hcn_nas_volume_2_volume_used',
    ]);
    assert.ok(liveCalls.every(call => call.callOptions.bearerToken === 'live-fixture-token'));
    assert.doesNotMatch(JSON.stringify(liveResult), /live-fixture-token/);
  });
  const failureDiagnostics = [];
  const failedLiveResult = await homeAssistant({
    ...homeOptions,
    homeUrl: 'https://home.example.com/live-ha-failure',
    mcpToken: 'failure-fixture-token',
    listTools: async servers => ({
      ok: true,
      tools: [liveSearchTool],
      routes: { ha_search: servers[0] },
    }),
    callTool: async () => ({
      ok: false,
      reason: 'rpc_error',
      text: 'upstream rejected failure-fixture-token',
    }),
    onError: (message, details) => failureDiagnostics.push({ message, details }),
  });
  check('configured live tools that fail are diagnosed without leaking bearer tokens', () => {
    assert.strictEqual(failedLiveResult.status, 'Unavailable');
    assert.ok(failureDiagnostics.length > 0);
    assert.ok(failureDiagnostics.every(item => item.message === 'Home Assistant widget tool call failed'));
    assert.ok(failureDiagnostics.every(item => item.details.tool === 'ha_search'));
    assert.ok(failureDiagnostics.every(item => item.details.reason === 'rpc_error'));
    assert.doesNotMatch(JSON.stringify(failureDiagnostics), /failure-fixture-token|upstream rejected/);
    assert.doesNotMatch(JSON.stringify(failedLiveResult), /failure-fixture-token/);
  });
  delete result.infrastructure;
  const cached = await homeAssistant(homeOptions);
  check('mutating one response cannot erase the cached NAS metrics', () => {
    assert.strictEqual(cached.infrastructure.synology.cpuPercent, 12);
  });

  for (const [distribution, expected] of [
    [{}, null],
    [{ unavailable: 1 }, null],
    [{ armed_home: 1, unavailable: 1 }, null],
    [{ triggered: 1 }, 'Triggered'],
    [{ disarmed: 1 }, 'Disarmed'],
  ]) {
    responses['homeassistant__domain_summary_tool:alarm_control_panel'] = JSON.stringify({ state_distribution: distribution });
    responses['homeassistant__search_entities_tool:window'] = '{}';
    responses['homeassistant__list_entities:binary_sensor'] = '{}';
    const unavailable = await homeAssistant({ ...homeOptions, homeUrl: `https://home.example.com/${checks}` });
    check(`alarm states ${JSON.stringify(distribution)} are not fabricated as safe`, () => {
      assert.strictEqual(unavailable.security, expected);
      assert.strictEqual(unavailable.windowsOpen, null);
    });
  }

  responses['homeassistant__search_entities_tool:sensor.temperature'] = JSON.stringify({ results: [{ entity_id: 'sensor.temperature', state: '68', unit_of_measurement: '°F' }] });
  responses['homeassistant__search_entities_tool:sensor.p1_meter_5c2faf1124ce_active_power'] = JSON.stringify({ results: [
    { entity_id: 'sensor.p1_meter_5c2faf1124ce_active_power', state: '2', unit: 'kW' },
  ] });
  responses['homeassistant__search_entities_tool:sensor.speedtest_download'] = JSON.stringify({ results: [
    { entity_id: 'sensor.speedtest_download', state: '10', unit: 'MB/s' },
  ] });
  const converted = await homeAssistant({ ...homeOptions, homeUrl: 'https://home.example.com/converted' });
  check('sensor values are converted from reported units, not relabelled', () => {
    assert.strictEqual(converted.livingRoomTemperature, 20);
    assert.strictEqual(converted.energyWatts, 2000);
    assert.strictEqual(converted.downloadsMbps, 80);
    assert.strictEqual(converted.url, 'https://home.example.com/converted');
  });
  responses['homeassistant__list_entities:weather'] = '{"entity_id":"weather.home","state":"sunny"}\nnot-json';
  const malformedWeather = await homeAssistant({ ...homeOptions, homeUrl: 'https://home.example.com/malformed-weather' });
  check('malformed list_entities streams do not become a successful weather reading', () => {
    assert.strictEqual(malformedWeather.status, 'Connected');
    assert.strictEqual(malformedWeather.weather, null);
  });
  responses['homeassistant__list_entities:weather'] = [
    { entity_id: 'weather.home', state: 'cloudy' },
  ].map((entity) => JSON.stringify(entity, null, 2)).join('\n');
  responses['homeassistant__search_entities_tool:sensor.p1_meter_5c2faf1124ce_active_power'] = JSON.stringify({ results: [
    { entity_id: 'sensor.p1_meter_5c2faf1124ce_active_power', state: '2', unit: 'kWh' },
  ] });
  responses['homeassistant__search_entities_tool:sensor.speedtest_download'] = JSON.stringify({ results: [
    { entity_id: 'sensor.speedtest_download', state: '10' },
  ] });
  responses['homeassistant__domain_summary_tool:person'] = JSON.stringify({ state_distribution: { unavailable: 1 } });
  const unknownUnits = await homeAssistant({ ...homeOptions, homeUrl: 'https://home.example.com/unknown-units' });
  check('unknown units stay unavailable while measured counts preserve partial evidence', () => {
    assert.strictEqual(unknownUnits.energyWatts, null);
    assert.strictEqual(unknownUnits.downloadsMbps, null);
    assert.strictEqual(unknownUnits.people, '0 home');
    assert.strictEqual(unknownUnits.partial.people, true);
  });

  const moduleSource = fs.readFileSync(path.join(root, 'lib', 'widgetData.js'), 'utf8');
  const isolated = { exports: {} };
  const requested = [];
  const requestHeaders = [];
  let complete = true;
  const fakeFetch = async (url, init = {}) => {
    requested.push(url);
    requestHeaders.push({ url, headers: init.headers || {} });
    const data = url === 'https://api.github.com/graphql' ? {
      data: {
        viewer: {
          login: 'owner',
          url: 'https://github.com/owner',
          followers: { totalCount: 17 },
          following: { totalCount: 3 },
          repositories: {
            nodes: [
              {
                name: 'repo',
                nameWithOwner: 'owner/repo',
                url: 'https://github.com/owner/repo',
                stargazerCount: 17,
                issues: { totalCount: 4 },
                pullRequests: { totalCount: 2 },
              },
            ],
          },
        },
      },
    }
      : url === 'https://metrics.example.com' ? { cpuPercent: 9, memoryPercent: 21, diskPercent: 42, uptimeSeconds: 60 }
      : url.includes('/search/issues?') ? { total_count: url.includes('is%3Apr') ? 123 : 456, incomplete_results: !complete }
        : url.includes('/repos/') ? { full_name: 'owner/repo', workflow_runs: [{ conclusion: 'success' }] }
          : { status: { description: 'Operational' } };
    return { ok: true, text: async () => JSON.stringify(data), json: async () => data };
  };
  new Function('require', 'module', 'fetch', moduleSource)(
    name => name === '../social/db'
      ? { getPool: () => ({ query: async () => ({ rows: [{ status: 'scheduled', count: 2 }] }) }) }
      : name === './widgetCatalog' ? require('../lib/widgetCatalog')
        : name === './homeAssistantWidgetConfig' ? require('../lib/homeAssistantWidgetConfig') : require(name),
    isolated, fakeFetch
  );
  const options = {
    env: {
      GITHUB_WIDGET_REPOSITORY: 'owner/repo',
      GITHUB_WIDGET_TOKEN: 'test-token',
      UNRAID_METRICS_URL: 'https://metrics.example.com',
      SYNOLOGY_METRICS_URL: 'https://metrics.example.com',
    },
    username: 'widget-test',
    dal: { posts: { list: async () => [{ published: true }, { published: false }] } },
    homeAssistant: {
      ...homeOptions,
      servers: [{ url: 'http://no-tools' }],
      listTools: async () => ({ ok: true, routes: {} }),
    },
  };
  const first = await isolated.exports.buildWidgetData(options);
  const second = await isolated.exports.buildWidgetData(options);
  const noUnraidProbe = await isolated.exports.buildWidgetData({
    ...options, env: { ...options.env, UNRAID_METRICS_URL: '' }, includeHomeAutomation: false,
  });
  check('absent NAS probe readings are not replaced with app-host CPU or uptime', () => {
    assert.strictEqual(noUnraidProbe.infrastructure.unraid.cpuPercent, null);
    assert.strictEqual(noUnraidProbe.infrastructure.unraid.memoryPercent, null);
    assert.strictEqual(noUnraidProbe.infrastructure.unraid.uptimeSeconds, null);
  });
  const disabledHome = await isolated.exports.buildWidgetData({
    ...options, includeHomeAutomation: false,
    homeAssistant: { ...options.homeAssistant, listTools: () => assert.fail('disabled household source was read') },
  });
  check('disabling Home Automation skips household reads without losing infrastructure or GitHub', () => {
    assert.strictEqual(disabledHome.homeAssistant.status, 'Disabled');
    assert.strictEqual(disabledHome.infrastructure.synology.cpuPercent, 9);
    assert.strictEqual(disabledHome.github.openPullRequests, 123);
  });
  check('repeated aggregate polls preserve external NAS values when MCP has no metrics', () => {
    assert.deepStrictEqual(first.infrastructure.synology, second.infrastructure.synology);
    assert.strictEqual(second.infrastructure.synology.cpuPercent, 9);
    assert.strictEqual(second.infrastructure.synology.diskPercent, 42);
    assert.strictEqual(second.infrastructure.unraid.cpuPercent, 9);
    assert.strictEqual(second.infrastructure.unraid.memoryPercent, 21);
    assert.strictEqual(second.infrastructure.unraid.uptimeSeconds, 60);
  });
  check('GitHub totals count beyond a first page and keep issue and PR counts separate', () => {
    assert.strictEqual(second.github.openPullRequests, 123);
    assert.strictEqual(second.github.openIssues, 456);
    assert.ok(requested.some(url => url.includes('is%3Aissue')));
    assert.ok(requested.some(url => url.includes('is%3Apr')));
  });
  check('GitHub profile and repository rows include exact linked metric counts', () => {
    assert.deepStrictEqual(second.github.profile, {
      login: 'owner',
      url: 'https://github.com/owner',
      followers: 17,
      following: 3,
    });
    assert.deepStrictEqual(second.github.repositories, [{
      name: 'repo',
      fullName: 'owner/repo',
      url: 'https://github.com/owner/repo',
      openIssues: 4,
      openPullRequests: 2,
      stars: 17,
    }]);
    assert.ok(requested.includes('https://api.github.com/graphql'));
    assert.ok(requestHeaders.some(request =>
      request.url === 'https://api.github.com/graphql'
      && request.headers.Authorization === 'Bearer test-token'));
  });
  const savedGithub = await isolated.exports.buildWidgetData({
    ...options,
    github: {
      repository: 'saved/private',
      token: 'saved-token',
    },
  });
  check('saved GitHub widget settings override environment defaults', () => {
    assert.ok(savedGithub.github);
    assert.ok(requested.some(url => url.includes('/repos/saved/private')));
    assert.ok(requested.some(url => url.includes('repo%3Asaved%2Fprivate')));
    assert.ok(requestHeaders.some(request =>
      request.url.includes('/repos/saved/private')
      && request.headers.Authorization === 'Bearer saved-token'));
  });
  const githubRequestCount = requested.filter(url => url.includes('api.github.com')).length;
  const explicitlyRemoved = await isolated.exports.buildWidgetData({
    ...options, github: { repository: 'owner/private', token: '' },
  });
  check('an explicitly removed token cannot fall back to the environment', () => {
    assert.strictEqual(explicitlyRemoved.github.profile, null);
    assert.strictEqual(requested.filter(url => url.includes('api.github.com')).length, githubRequestCount);
  });
  const withoutGithubToken = await isolated.exports.buildWidgetData({
    ...options,
    env: {
      GITHUB_WIDGET_REPOSITORY: 'owner/private',
      SYNOLOGY_METRICS_URL: 'https://metrics.example.com',
    },
  });
  check('private GitHub metrics stay unavailable without a configured token', () => {
    assert.strictEqual(withoutGithubToken.github.repository, null);
    assert.strictEqual(withoutGithubToken.github.openPullRequests, null);
    assert.strictEqual(withoutGithubToken.github.openIssues, null);
    assert.strictEqual(withoutGithubToken.github.profile, null);
    assert.strictEqual(withoutGithubToken.github.repositories, null);
    assert.strictEqual(
      requested.filter(url => url.includes('api.github.com')).length,
      githubRequestCount
    );
  });
  check('section metrics retain measured zeroes and actual blog counts', () => {
    assert.deepStrictEqual(second.sections[0].metrics, [
      { label: 'Published', value: 0 },
      { label: 'Scheduled', value: 2 },
      { label: 'Failed', value: 0 },
    ]);
    const homepage = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    assert.deepStrictEqual(
      [...homepage.matchAll(/class="social-stat-label">([^<]+)</g)].map(match => match[1]),
      second.sections[0].metrics.map(item => item.label)
    );
    assert.deepStrictEqual(second.sections[1].metrics.map(item => item.value), [1, 1, 2]);
  });
  complete = false;
  const changedConfig = await isolated.exports.buildWidgetData({
    ...options, env: { ...options.env, GITHUB_WIDGET_REPOSITORY: 'owner/changed' },
  });
  check('changed configuration bypasses cache and incomplete GitHub searches are unavailable', () => {
    assert.strictEqual(changedConfig.github.openPullRequests, null);
    assert.strictEqual(changedConfig.github.openIssues, null);
    assert.ok(requested.some(url => url.includes('owner%2Fchanged')));
  });
  const beforeUnconfigured = requested.length;
  const unconfigured = await isolated.exports.buildWidgetData({
    ...options, env: { GITHUB_WIDGET_TOKEN: 'test-token' },
  });
  check('an unconfigured instance never queries an inherited personal GitHub repository', () => {
    assert.strictEqual(unconfigured.github.repository, null);
    assert.strictEqual(unconfigured.github.profile, null);
    assert.ok(!requested.slice(beforeUnconfigured).some(url => url.startsWith('https://api.github.com/')));
  });
  console.log(`\n  ${checks} checks passed\n`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
