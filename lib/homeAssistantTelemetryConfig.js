'use strict';

function resolveHomeAssistantTelemetryConfig({
  settings,
  env = process.env,
  decrypt,
  resolveMcpServers,
}) {
  const widgetSettings = settings.frostWidgets || {};
  const integrations = settings.integrations || {};
  const encryptedMcpUrl = String(widgetSettings.homeAssistantMcpUrlEncrypted || '');
  const directMcpUrl = widgetSettings.homeAssistantMcpDisabled === true
    ? ''
    : String(
      (encryptedMcpUrl ? decrypt(encryptedMcpUrl) : '')
        || env.HOME_ASSISTANT_WIDGET_MCP_URL
        || ''
    ).trim();
  const encryptedMcpToken = String(widgetSettings.homeAssistantMcpTokenEncrypted || '');
  const directMcpToken = !directMcpUrl || widgetSettings.homeAssistantMcpTokenDisabled === true
    ? ''
    : String(
      (encryptedMcpToken ? decrypt(encryptedMcpToken) : '')
        || env.HOME_ASSISTANT_WIDGET_MCP_TOKEN
        || ''
    ).trim();

  return {
    mapping: widgetSettings.homeAssistantMapping || {},
    servers: directMcpUrl
      ? [{
        id: 'home-assistant-widget',
        name: 'Home Assistant widget',
        url: directMcpUrl,
        enabled: true,
      }]
      : resolveMcpServers(integrations),
    mcpToken: directMcpUrl ? directMcpToken : '',
    homeUrl: widgetSettings.homeAssistantUrl
      || integrations.homeAssistantUrl
      || env.HOME_ASSISTANT_URL
      || '',
  };
}

module.exports = { resolveHomeAssistantTelemetryConfig };
