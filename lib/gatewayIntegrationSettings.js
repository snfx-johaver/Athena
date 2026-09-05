'use strict';

const SECRET_MASK = '••••••••';

function maskSecret(value) {
  if (!value) return value;
  return value.length > 4 ? SECRET_MASK + value.slice(-4) : '••••';
}

function maskGatewaySecrets(integrations = {}) {
  return {
    openclawPassword: maskSecret(integrations.openclawPassword),
    hermesApiKey: maskSecret(integrations.hermesApiKey),
  };
}

function applyGatewaySettings(current = {}, body = {}) {
  const updated = { ...current };
  if ('openclawEnabled' in body) updated.openclawEnabled = body.openclawEnabled === true;
  if ('openclawUrl' in body) {
    const url = String(body.openclawUrl || '').slice(0, 300).trim();
    updated.openclawUrl = url && /^wss?:\/\//i.test(url) ? url : '';
  }
  if ('openclawPassword' in body) {
    const value = String(body.openclawPassword || '').slice(0, 500).trim();
    if (value && !value.startsWith('••')) updated.openclawPassword = value;
  }
  if ('openclawTimeoutMs' in body) {
    const timeout = Number.parseInt(body.openclawTimeoutMs, 10);
    updated.openclawTimeoutMs = Number.isFinite(timeout) && timeout > 0
      ? String(Math.min(timeout, 30000)) : '4000';
  }
  if ('hermesEnabled' in body) updated.hermesEnabled = body.hermesEnabled === true;
  if ('hermesUrl' in body) {
    const url = String(body.hermesUrl || '').slice(0, 300).trim();
    updated.hermesUrl = url && /^https?:\/\//i.test(url) ? url : '';
  }
  if ('hermesApiKey' in body) {
    const value = String(body.hermesApiKey || '').slice(0, 500).trim();
    if (value && !value.startsWith('••')) updated.hermesApiKey = value;
  }
  if ('hermesTimeoutMs' in body) {
    const timeout = Number.parseInt(body.hermesTimeoutMs, 10);
    updated.hermesTimeoutMs = Number.isFinite(timeout) && timeout > 0
      ? String(Math.min(timeout, 30000)) : '4000';
  }
  return updated;
}

function gatewayRuntimeEnv(integrations = {}, env = process.env) {
  return {
    ...env,
    OPENCLAW_GATEWAY_ENABLED: integrations.openclawEnabled === true ? 'true' : 'false',
    OPENCLAW_GATEWAY_URL: integrations.openclawUrl || env.OPENCLAW_GATEWAY_URL || '',
    OPENCLAW_GATEWAY_PASSWORD: integrations.openclawPassword || env.OPENCLAW_GATEWAY_PASSWORD || '',
    OPENCLAW_GATEWAY_TIMEOUT_MS: integrations.openclawTimeoutMs || env.OPENCLAW_GATEWAY_TIMEOUT_MS || '4000',
    HERMES_ENABLED: integrations.hermesEnabled === true ? 'true' : 'false',
    HERMES_BASE_URL: integrations.hermesUrl || env.HERMES_BASE_URL || '',
    HERMES_API_KEY: integrations.hermesApiKey || env.HERMES_API_KEY || '',
    HERMES_TIMEOUT_MS: integrations.hermesTimeoutMs || env.HERMES_TIMEOUT_MS || '4000',
  };
}

module.exports = {
  applyGatewaySettings,
  gatewayRuntimeEnv,
  maskGatewaySecrets,
};
