'use strict';

const SECRET_MASK = '••••••••';

function maskSecret(value) {
  const secret = String(value || '');
  if (!secret) return '';
  return secret.length > 4 ? SECRET_MASK + secret.slice(-4) : '••••';
}

function applyCopilotSettings(current = {}, body = {}) {
  const updated = { ...current };
  if ('copilotEnabled' in body) updated.copilotEnabled = body.copilotEnabled === true;
  if ('copilotUrl' in body || 'scoutUrl' in body) {
    const value = String(body.copilotUrl ?? body.scoutUrl ?? '').trim().slice(0, 300);
    if (!value || /^https?:\/\//i.test(value)) updated.copilotUrl = value;
  }
  if ('copilotToken' in body || 'scoutToken' in body) {
    const value = String(body.copilotToken ?? body.scoutToken ?? '').trim().slice(0, 500);
    if (value && !value.startsWith('••')) updated.copilotToken = value;
  }
  return updated;
}

function resolveCopilotConfig(integrations = {}, env = process.env) {
  const url = integrations.copilotUrl || integrations.scoutUrl
    || env.COPILOT_AGENT_URL || env.SCOUT_URL || '';
  const token = integrations.copilotToken || integrations.scoutToken
    || env.COPILOT_AGENT_TOKEN || env.SCOUT_TOKEN || '';
  const storedEnabled = typeof integrations.copilotEnabled === 'boolean'
    ? integrations.copilotEnabled
    : integrations.scoutEnabled;
  const enabled = typeof storedEnabled === 'boolean'
    ? storedEnabled
    : env.COPILOT_AGENT_ENABLED !== 'false' && env.SCOUT_ENABLED !== 'false';
  return { enabled, url, token, configured: enabled && Boolean(url && token) };
}

function maskCopilotSecrets(integrations = {}) {
  return {
    copilotToken: maskSecret(integrations.copilotToken || integrations.scoutToken),
  };
}

module.exports = {
  applyCopilotSettings,
  maskCopilotSecrets,
  resolveCopilotConfig,
};
