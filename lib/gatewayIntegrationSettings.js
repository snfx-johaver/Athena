'use strict';

const SECRET_MASK = '••••••••';

function forgeQuickTimeoutMinutes(value) {
  if (value === undefined) return 10;
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 2 || minutes > 15) {
    throw Object.assign(new Error('Quick timeout must be 2–15 minutes.'), { code: 'FORGE_INVALID_TIMEOUT' });
  }
  return minutes;
}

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
  if ('forgeQuickTimeoutMinutes' in body) {
    updated.forgeQuickTimeoutMinutes = forgeQuickTimeoutMinutes(body.forgeQuickTimeoutMinutes);
  }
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
    if (value && !value.startsWith('••')) {
      updated.hermesApiKey = value;
      updated.hermesApiKeyCleared = false;
    }
  }
  if (body.clearHermesApiKey === true) {
    updated.hermesApiKey = '';
    updated.hermesApiKeyCleared = true;
  }
  if ('hermesTimeoutMs' in body) {
    const timeout = Number.parseInt(body.hermesTimeoutMs, 10);
    updated.hermesTimeoutMs = Number.isFinite(timeout) && timeout > 0
      ? String(Math.min(timeout, 30000)) : '4000';
  }
  return updated;
}

// The enablement toggles follow the same precedence as every endpoint below
// them: the stored setting first, then whatever the environment already said.
//
// The fall-through is the load-bearing part, and it applies to BOTH flags. A
// settings file that has never been through the integrations panel carries no
// `openclawEnabled` and no `hermesEnabled` -- the copy tracked in this repo at
// data/settings.json is exactly that shape, with an `integrations` object
// present so normalizeSettingsStore leaves it alone. Coercing that absence to
// the string 'false' is not a translation, it is an opinion, and the wrong one:
// readConfig() in lib/openclawGateway.js and getHermesConfig() in
// lib/hermesAgent.js both read `!== 'false'`, so writing 'false' over a
// deployment configured purely by `.env` switches off a working upstream on the
// strength of a key nobody ever set. Harmless while nothing applied this at
// boot; live from the moment syncGatewayRuntimeEnv does. Only an explicit
// boolean in settings is treated as a decision.
function enabledFlag(value, envValue) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return envValue === 'false' ? 'false' : 'true';
}

function gatewayRuntimeEnv(integrations = {}, env = process.env) {
  return {
    ...env,
    OPENCLAW_GATEWAY_ENABLED: enabledFlag(integrations.openclawEnabled, env.OPENCLAW_GATEWAY_ENABLED),
    OPENCLAW_GATEWAY_URL: integrations.openclawUrl || env.OPENCLAW_GATEWAY_URL || '',
    OPENCLAW_GATEWAY_PASSWORD: integrations.openclawPassword || env.OPENCLAW_GATEWAY_PASSWORD || '',
    OPENCLAW_GATEWAY_TIMEOUT_MS: integrations.openclawTimeoutMs || env.OPENCLAW_GATEWAY_TIMEOUT_MS || '4000',
    OPENCLAW_FORGE_QUICK_TIMEOUT_MS: String(forgeQuickTimeoutMinutes(integrations.forgeQuickTimeoutMinutes) * 60000),
    HERMES_ENABLED: enabledFlag(integrations.hermesEnabled, env.HERMES_ENABLED),
    HERMES_BASE_URL: integrations.hermesUrl || env.HERMES_BASE_URL || '',
    HERMES_API_KEY: integrations.hermesApiKeyCleared === true
      ? '' : integrations.hermesApiKey || env.HERMES_API_KEY || '',
    HERMES_TIMEOUT_MS: integrations.hermesTimeoutMs || env.HERMES_TIMEOUT_MS || '4000',
  };
}

// Write the translated values INTO a live environment object instead of
// returning a copy of one.
//
// gatewayRuntimeEnv is a pure function, which is right for the callers that
// hand the result straight to a probe. It is useless to everybody else:
// `readConfig(env = process.env)` reads the real environment by default, so a
// copy nobody holds is a copy nobody reads. This is the one-line difference
// between "settings describe a gateway" and "the gateway client is configured".
function applyGatewayRuntimeEnv(integrations = {}, env = process.env) {
  Object.assign(env, gatewayRuntimeEnv(integrations, env));
  return env;
}

module.exports = {
  applyGatewayRuntimeEnv,
  applyGatewaySettings,
  gatewayRuntimeEnv,
  forgeQuickTimeoutMinutes,
  maskGatewaySecrets,
};
