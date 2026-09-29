(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SNFXMcpPreference = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const PREFIX = 'frost:mcp-preference:v1:';
  const PROVIDERS = new Set(['local', 'openai', 'anthropic', 'hermes', 'openclaw']);
  const validScope = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

  function read(storage, accountScope) {
    if (!validScope(accountScope)) return {};
    try {
      const parsed = JSON.parse(storage?.getItem(PREFIX + accountScope) || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const preferences = {};
      for (const provider of PROVIDERS) {
        if (typeof parsed[provider] === 'boolean') preferences[provider] = parsed[provider];
      }
      return preferences;
    } catch (_) {
      return {};
    }
  }

  function write(storage, accountScope, preferences) {
    if (!validScope(accountScope)) return false;
    const safe = {};
    for (const provider of PROVIDERS) {
      if (typeof preferences?.[provider] === 'boolean') safe[provider] = preferences[provider];
    }
    try {
      storage?.setItem(PREFIX + accountScope, JSON.stringify(safe));
      return true;
    } catch (_) {
      return false;
    }
  }

  function selected(preferences, provider) {
    return PROVIDERS.has(provider) && typeof preferences?.[provider] === 'boolean'
      ? preferences[provider]
      : null;
  }

  function resolve({ direct, available, defaultEnabled, preference }) {
    if (direct !== true || available !== true) return false;
    return typeof preference === 'boolean' ? preference : defaultEnabled === true;
  }

  return { read, resolve, selected, write };
});
