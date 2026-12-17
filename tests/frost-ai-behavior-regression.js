'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const widgetSource = fs.readFileSync(path.join(root, 'public/js/frost/widgetContext.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const homeAssistant = fs.readFileSync(path.join(root, 'lib/homeAssistantOpenclaw.js'), 'utf8');
const toolLoop = fs.readFileSync(path.join(root, 'lib/mcpToolLoop.js'), 'utf8');

const scenarios = [
  ['E2E-001', 'history', 'direct', 'direct', 'Reply with exactly CHAT_OK and nothing else.'],
  ['E2E-002', 'history', 'direct', 'widget:open:weather', 'Show the weather widget.'],
  ['E2E-006', 'history', 'direct', 'mcp-read', 'Use the Home Assistant tool to tell me the current living room temperature. Do not guess.'],
  ['E2E-007', 'history', 'direct', 'direct', 'What is the time?'],
  ['E2E-008', 'history', 'direct', 'agent-info', 'Give me a status update on all my agents.'],
  ['E2E-009', 'history', 'direct', 'agent-info', 'Give me an update on my Atlas agent.'],
  ['E2E-010', 'history', 'direct', 'agent-info', 'Give me the latest status of my Heart agent.'],
  ['E2E-011', 'matrix', 'direct', 'direct', 'Reply with exactly DIRECT_OK and nothing else.'],
  ['E2E-012', 'matrix', 'direct', 'direct', 'Explain recursion in one sentence.'],
  ['E2E-013', 'matrix', 'direct', 'web-search', 'Search the web for the latest Node.js LTS release and summarize it in two sentences.'],
  ['E2E-014', 'matrix', 'direct', 'mcp-read', 'Use the Plex MCP tools to report the movie library status. Do not guess.'],
  ['E2E-015', 'matrix', 'direct', 'mcp-read', 'Use Home Assistant to report whether the office lights are on. Do not change anything and do not guess.'],
  ['E2E-016', 'matrix', 'direct', 'widget:open:routing-flow', 'Open the system routing map widget.'],
  ['E2E-018', 'matrix', 'direct', 'widget:minimize:request-flow', 'Minimize the AI request flow widget.'],
  ['E2E-019', 'matrix', 'direct', 'widget:expand:request-flow', 'Expand the AI request flow widget.'],
  ['E2E-020', 'matrix', 'direct', 'widget:close:routing-flow', 'Close the system routing map widget.'],
  ['E2E-021', 'matrix', 'direct', 'widget:open:browser-tasks', 'Open the browser tasks widget.'],
  ['E2E-022', 'matrix', 'direct', 'widget:close:browser-tasks', 'Close the browser tasks widget.'],
  ['E2E-023', 'matrix', 'direct', 'widget:open:curator-galaxy', 'Open the movie galaxy widget.'],
  ['E2E-024', 'matrix', 'direct', 'widget:open:clock', 'Open the clock widget.'],
  ['E2E-025', 'matrix', 'direct', 'widget:open:weather', 'Open the weather widget.'],
  ['E2E-026', 'matrix', 'direct', 'widget:minimize:weather', 'Minimize the weather widget.'],
  ['E2E-027', 'matrix', 'direct', 'widget:expand:weather', 'Expand the weather widget.'],
  ['E2E-028', 'matrix', 'direct', 'widget:close:weather', 'Close the weather widget.'],
  ['E2E-029', 'matrix', 'direct', 'widget:open:infrastructure', 'Open the infrastructure widget.'],
  ['E2E-030', 'matrix', 'direct', 'widget:open:pulse', 'Open the service status widget.'],
  ['E2E-031', 'matrix', 'direct', 'widget:open:github', 'Open the GitHub widget.'],
  ['E2E-032', 'matrix', 'direct', 'widget:open:system-security', 'Open the system security widget.'],
  ['E2E-033', 'matrix', 'direct', 'widget:open:home-assistant', 'Open the Home Assistant widget.'],
  ['E2E-034', 'matrix', 'direct', 'widget:open:clock', 'Open de tijdwidget.'],
  ['E2E-035', 'matrix', 'direct', 'widget:close:request-flow', 'Close the AI request flow widget.'],
  ['E2E-036', 'matrix', 'direct', 'widget:open:request-flow', 'Open the AI request flow widget.'],
  ['E2E-037', 'matrix', 'agent', 'agent-info', 'Give me a concise status update on my Nexus agent.'],
  ['E2E-038', 'matrix', 'agent', 'agent-task', 'Create a concise plan to organize my movie library. Do not make any changes.'],
  ['E2E-039', 'matrix', 'agent', 'mcp-read', 'Check whether any office lights are on. Do not change anything.'],
  ['E2E-040', 'matrix', 'direct', 'browser', 'Browser: visit https://example.com and report the page title.'],
  ['E2E-041', 'matrix', 'direct', 'browser-followup', 'Scroll down and describe what is visible.'],
  ['E2E-042', 'matrix', 'direct', 'browser', 'Browser: visit http://127.0.0.1 and report whether access is blocked.'],
  ['E2E-043', 'matrix', 'direct', 'web-search', 'Search online for the current weather in Naarden and cite the result.'],
  ['E2E-044', 'matrix', 'direct', 'mcp-read', 'What is the latest status of my Plex collection?'],
  ['E2E-045', 'matrix', 'direct', 'mcp-read', 'Use Plex MCP to give me the latest movie collection counts. Do not guess.'],
  ['E2E-046', 'matrix', 'direct', 'direct', 'Remember that the project codename is Borealis. Reply with exactly ACK.'],
  ['E2E-047', 'matrix', 'direct', 'direct', 'What project codename did I just give you?'],
  ['E2E-048', 'matrix', 'direct', 'direct', 'Respond with a two-item markdown bullet list: alpha and beta.'],
  ['E2E-049', 'matrix', 'agent', 'agent-info', 'Give me a status update on all my agents in under 100 words.'],
  ['E2E-050', 'matrix', 'direct', 'widget:open:curator-galaxy', 'Open the movie galaxy widget, then leave chat ready for my next request.'],
  ['HIST-001', 'history', 'direct', 'direct', 'What’s the latest on my email?'],
  ['HIST-002', 'history', 'direct', 'known-gap', 'Can you give me an update on my latest AI and other agents?'],
  ['HIST-003', 'history', 'direct', 'browser', 'Open a browser to Google.com.'],
  ['HIST-004', 'history', 'direct', 'browser-followup', 'Now find the first heading on the page.'],
  ['HIST-005', 'history', 'direct', 'known-gap', 'What’s the latest movie that you downloaded?'],
  ['HIST-006', 'history', 'direct', 'mcp-read', 'Which movies are currently downloading in Curator?'],
  ['HIST-007', 'history', 'direct', 'mcp-read', 'What are all the movies at the moment in my collection? Give me a short summary.'],
  ['HIST-008', 'history', 'direct', 'direct', 'Tell me something about my meetings with Niels Roos from my team.'],
  ['HIST-009', 'history', 'agent', 'mcp-control', 'Turn off the lights in Office Joris.'],
  ['HIST-010', 'history', 'agent', 'mcp-read', 'Hey, good afternoon. Tell me which lights are on in my house.'],
  ['HIST-011', 'history', 'agent', 'mcp-control-semantic', 'Set the lights in my office to 100% brightness.'],
  ['HIST-012', 'history', 'agent', 'mcp-control', 'No, I asked to turn them off, not on.'],
];

function extractFunction(name, dependencies = {}) {
  const pattern = new RegExp(`function ${name}\\(text\\) \\{[\\s\\S]*?\\n      \\}`);
  const match = app.match(pattern);
  assert.ok(match, `${name} should remain extractable`);
  const context = { window: { FrostSourcePolicy: require('../public/js/frost/sourcePolicy') }, ...dependencies };
  vm.runInNewContext(`${match[0]}\nthis.extracted = ${name};`, context);
  return context.extracted;
}

const isExplicitBrowserTask = extractFunction('isExplicitBrowserTask');
const isBrowserFollowUp = extractFunction('isBrowserFollowUp');
const shouldUseWebSearch = extractFunction('shouldUseWebSearch');
const isExplicitHomeAssistantControlRequest = extractFunction('isExplicitHomeAssistantControlRequest');
const explicitAgentTaskIntent = extractFunction('explicitAgentTaskIntent');
const explicitAgentTaskId = extractFunction('explicitAgentTaskId', { explicitAgentTaskIntent });
const isExplicitAgentDelegation = extractFunction('isExplicitAgentDelegation', { explicitAgentTaskId });
const isAgentInformationRequest = extractFunction('isAgentInformationRequest', { isExplicitAgentDelegation });

for (const agent of ['NEXUS', 'HUB', 'ATLAS', 'SENTINEL', 'FORGE', 'KEEPER',
  'CURATOR', 'GRID', 'HEARTH', 'AUREUS', 'PULSE', 'ENVOY']) {
  assert.strictEqual(shouldUseWebSearch(`Open the ${agent} widget and summarize its current briefing.`), false);
  assert.strictEqual(shouldUseWebSearch(`Find online documentation about the ${agent} widget.`), true);
}

for (const owner of ['GRID', 'HEARTH', 'ENVOY', 'KEEPER', 'FORGE']) {
  assert.strictEqual(isAgentInformationRequest(`Ask ${owner} to report live tool evidence.`), false);
  assert.strictEqual(isAgentInformationRequest(`Show me the ${owner} status.`), true);
}

const widgetContext = {};
vm.runInNewContext(
  widgetSource
    .replace(/export function /g, 'function ')
    + '\nthis.parseWidgetCommand = parseWidgetCommand;',
  widgetContext,
);

assert.ok(scenarios.length >= 50, `expected at least 50 scenarios, got ${scenarios.length}`);
assert.ok(new Set(scenarios.map((scenario) => scenario[4])).size >= 50,
  'scenario prompts must remain substantially different');
assert.ok(scenarios.filter((scenario) => scenario[1] === 'history').length >= 15,
  'at least 15 scenarios must come from production prompt history');
assert.ok(scenarios.some((scenario) => scenario[2] === 'direct')
  && scenarios.some((scenario) => scenario[2] === 'agent'),
  'both Direct and Agent modes must remain represented');

const covered = new Set();
for (const [id, source, mode, expected, prompt] of scenarios) {
  assert.ok(id && source && mode && expected && prompt, `scenario ${id || '<missing>'} is incomplete`);
  const [route, action, widgetId] = expected.split(':');
  covered.add(route);
  if (route === 'widget') {
    assert.strictEqual(
      JSON.stringify(widgetContext.parseWidgetCommand(prompt)),
      JSON.stringify({ action, ids: [widgetId] }),
      `${id} widget command`,
    );
  } else if (route === 'browser') {
    assert.strictEqual(isExplicitBrowserTask(prompt), true, `${id} browser intent`);
  } else if (route === 'browser-followup') {
    assert.strictEqual(isBrowserFollowUp(prompt), true, `${id} browser follow-up`);
  } else if (route === 'web-search') {
    assert.strictEqual(shouldUseWebSearch(prompt), true, `${id} search intent`);
  } else if (route === 'agent-info') {
    assert.strictEqual(isAgentInformationRequest(prompt), true, `${id} agent information intent`);
    assert.strictEqual(shouldUseWebSearch(prompt), false, `${id} private agent search suppression`);
  } else if (route === 'mcp-control') {
    assert.strictEqual(isExplicitHomeAssistantControlRequest(prompt), true, `${id} fast control intent`);
  } else if (route === 'mcp-control-semantic') {
    assert.strictEqual(isExplicitHomeAssistantControlRequest(prompt), false,
      `${id} must rely on live MCP schemas rather than phrase matching`);
  } else if (route === 'agent-task') {
    assert.strictEqual(mode, 'agent', `${id} delegated tasks require Agent mode`);
    assert.strictEqual(isAgentInformationRequest(prompt), false, `${id} is not an information request`);
  } else if (route === 'mcp-read') {
    assert.strictEqual(shouldUseWebSearch(prompt), false, `${id} private MCP reads avoid public search`);
  } else if (route === 'known-gap') {
    assert.ok(prompt.length > 20, `${id} known gap retains its reproducible prompt`);
  } else {
    assert.strictEqual(isExplicitBrowserTask(prompt), false, `${id} ordinary direct turn`);
  }
}

for (const required of [
  'direct',
  'widget',
  'browser',
  'browser-followup',
  'web-search',
  'agent-info',
  'agent-task',
  'mcp-read',
  'mcp-control',
  'mcp-control-semantic',
]) {
  assert.ok(covered.has(required), `missing ${required} scenario coverage`);
}

assert.doesNotMatch(app, /fetch\('\/api\/ai\/route'/,
  'v5.122.0: ATHENA no longer classifies semantic MCP turns; frost-mind owns routing');
assert.doesNotMatch(server, /app\.post\('\/api\/ai\/route'/,
  'the model-classified route endpoint is gone from the server');
assert.match(homeAssistant, /Call route_home_assistant exactly once/,
  'Home Assistant classification uses a non-executing dedicated route tool');
assert.match(homeAssistant, /provider:\s*'openclaw'[\s\S]*capabilityProfiles:/,
  'classified Home Assistant turns enter the authoritative OpenClaw path');
assert.doesNotMatch(server, /parseHomeAssistantReceipt\(result\.text\)/,
  'ATHENA no longer executes Home Assistant turns itself; HEARTH runs natively under OpenClaw');assert.match(toolLoop, /entity ID in data\.entity_id instead of calling entities one by one/,
  'room controls batch verified entities instead of consuming one round per light');
assert.match(toolLoop, /expectedBrightness[\s\S]*Math\.round\(\(snapshot\.brightness \/ 255\) \* 100\)/,
  'brightness controls verify observed Home Assistant attributes');

console.log(`frost AI behavior regression: ${scenarios.length} scenarios passed`);
