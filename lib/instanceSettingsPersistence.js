'use strict';

const { randomUUID } = require('node:crypto');
const { githubConfiguration, githubChange, applyGithubConfiguration,
  preserveGithubConfiguration } = require('./githubIntegration');

const SECRET_INTEGRATION_KEYS = Object.freeze([
  'llamaKey',
  'localaiKey',
  'writingApiKey',
  'openaiApiKey',
  'elevenlabsApiKey',
  'azureSpeechApiKey',
  'anthropicApiKey',
  'openclawPassword',
  'copilotToken',
  'scoutToken',
  'hermesApiKey',
  'seerrApiKey',
  'radarrApiKey',
  'sonarrApiKey',
  'sabnzbdApiKey',
  'bazarrApiKey',
  'profilarrApiKey',
  'prowlarrApiKey',
  'mediaWorkerToken',
  'mcpBearerTokens',
  'applePrivateKey',
  'forgeGithubToken',
  'githubToken',
]);

const LEGACY_WIDGET_SECRET_PATHS = Object.freeze([
  ['githubToken', 'githubTokenEncrypted', 'frostWidgets_githubToken'],
  ['homeAssistantMcpUrl', 'homeAssistantMcpUrlEncrypted', 'frostWidgets_homeAssistantMcpUrl'],
  ['homeAssistantMcpToken', 'homeAssistantMcpTokenEncrypted', 'frostWidgets_homeAssistantMcpToken'],
]);

function cloneJson(value, label) {
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    throw new TypeError(`${label} must be JSON-serializable: ${error.message}`);
  }
  if (serialized === undefined) throw new TypeError(`${label} must be JSON-serializable`);
  const cloned = JSON.parse(serialized);
  if (!cloned || typeof cloned !== 'object' || Array.isArray(cloned)) {
    throw new TypeError(`${label} must be a JSON object`);
  }
  return cloned;
}

function isValidCiphertext(value, crypto) {
  return typeof value === 'string'
    && crypto.isEncrypted(value)
    && /^enc:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$/i.test(value);
}

function protectSettings(settings, crypto) {
  const normal = cloneJson(settings, 'Instance settings');
  const secrets = {};
  const clearSecrets = [];
  const integrations = normal.integrations;
  if (integrations != null && (typeof integrations !== 'object' || Array.isArray(integrations))) {
    throw new TypeError('Instance integrations must be a JSON object');
  }

  if (integrations) {
    // The dedicated Forge credential is never managed by a generic settings save.
    delete integrations.forgeGithubToken;
    delete integrations.githubToken;
    if (integrations.llamaKeyCleared === true) {
      delete integrations.llamaKey;
      delete integrations.localaiKey;
      clearSecrets.push('llamaKey', 'localaiKey');
    }
    if (integrations.hermesApiKeyCleared === true) {
      delete integrations.hermesApiKey;
      clearSecrets.push('hermesApiKey');
    }
    if (integrations.elevenlabsApiKeyCleared === true) {
      delete integrations.elevenlabsApiKey;
      clearSecrets.push('elevenlabsApiKey');
    }
    if (integrations.azureSpeechApiKeyCleared === true) {
      delete integrations.azureSpeechApiKey;
      clearSecrets.push('azureSpeechApiKey');
    }
    for (const key of SECRET_INTEGRATION_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(integrations, key)) continue;
      const value = integrations[key];
      if (value == null || value === '') {
        delete integrations[key];
        continue;
      }
      if (typeof value !== 'string') {
        throw new TypeError(`Integration credential ${key} must be text`);
      }
      if (crypto.isEncrypted(value)) {
        if (!isValidCiphertext(value, crypto)) {
          throw new TypeError(`Integration credential ${key} has an invalid encrypted envelope`);
        }
        secrets[key] = value;
      } else {
        secrets[key] = crypto.encrypt(value);
        if (!isValidCiphertext(secrets[key], crypto)) {
          throw new Error(`Encryption produced an invalid envelope for ${key}`);
        }
      }
      delete integrations[key];
    }
  }

  const widgets = normal.frostWidgets;
  if (widgets != null && (typeof widgets !== 'object' || Array.isArray(widgets))) {
    throw new TypeError('Frost widget settings must be a JSON object');
  }
  if (widgets) {
    for (const [legacyKey, encryptedKey, secretKey] of LEGACY_WIDGET_SECRET_PATHS) {
      const disabledKey = legacyKey === 'githubToken'
        ? 'githubTokenDisabled'
        : legacyKey === 'homeAssistantMcpUrl'
          ? 'homeAssistantMcpDisabled'
          : 'homeAssistantMcpTokenDisabled';
      const ciphertext = widgets[encryptedKey];
      if (ciphertext != null && ciphertext !== '') {
        if (typeof ciphertext !== 'string') {
          throw new TypeError(`Frost widget credential ${encryptedKey} must be text`);
        }
        if (crypto.isEncrypted(ciphertext)) {
          if (!isValidCiphertext(ciphertext, crypto)) {
            throw new TypeError(`Frost widget credential ${encryptedKey} has an invalid encrypted envelope`);
          }
          delete secrets[secretKey];
        } else {
          secrets[secretKey] = crypto.encrypt(ciphertext);
          if (!isValidCiphertext(secrets[secretKey], crypto)) {
            throw new Error(`Encryption produced an invalid envelope for ${legacyKey}`);
          }
          delete widgets[encryptedKey];
        }
        delete widgets[legacyKey];
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(widgets, legacyKey)) {
        const value = widgets[legacyKey];
        if (value != null && value !== '') {
          if (typeof value !== 'string') {
            throw new TypeError(`Frost widget credential ${legacyKey} must be text`);
          }
          if (crypto.isEncrypted(value)) {
            if (!isValidCiphertext(value, crypto)) {
              throw new TypeError(`Frost widget credential ${legacyKey} has an invalid encrypted envelope`);
            }
            secrets[secretKey] = value;
          } else {
            secrets[secretKey] = crypto.encrypt(value);
            if (!isValidCiphertext(secrets[secretKey], crypto)) {
              throw new Error(`Encryption produced an invalid envelope for ${legacyKey}`);
            }
          }
        }
        delete widgets[legacyKey];
      }
      if (widgets[disabledKey] === true && !widgets[encryptedKey]) {
        clearSecrets.push(secretKey);
      }
    }
  }
  return { settings: normal, secrets, clearSecrets };
}

function runtimeSettings(settings, secrets, crypto) {
  const normal = cloneJson(settings, 'Stored instance settings');
  const protectedSecrets = secrets == null ? {} : secrets;
  if (!protectedSecrets || typeof protectedSecrets !== 'object' || Array.isArray(protectedSecrets)) {
    throw new TypeError('Stored instance secret map is invalid');
  }
  const integrations = normal.integrations && typeof normal.integrations === 'object'
    && !Array.isArray(normal.integrations)
    ? normal.integrations
    : null;
  if (integrations) {
    delete integrations.forgeGithubToken;
    delete integrations.githubToken;
    for (const key of SECRET_INTEGRATION_KEYS) {
      if (['forgeGithubToken', 'githubToken'].includes(key)) continue;
      if (key === 'hermesApiKey' && integrations.hermesApiKeyCleared === true) {
        delete integrations.hermesApiKey;
        continue;
      }
      const ciphertext = protectedSecrets[key];
      if (ciphertext == null || ciphertext === '') continue;
      if (!isValidCiphertext(ciphertext, crypto)) {
        throw new Error(`Stored integration credential ${key} is not encrypted`);
      }
      const plaintext = crypto.decrypt(ciphertext);
      // A failed decryption is represented by an empty string by the shared
      // crypto helper. Leaving the key absent preserves the normal env fallback.
      if (plaintext) integrations[key] = plaintext;
    }
  }
  const widgets = normal.frostWidgets && typeof normal.frostWidgets === 'object'
    && !Array.isArray(normal.frostWidgets)
    ? normal.frostWidgets
    : null;
  if (widgets) {
    for (const [legacyKey, encryptedKey, secretKey] of LEGACY_WIDGET_SECRET_PATHS) {
      const existingCiphertext = widgets[encryptedKey];
      if (typeof existingCiphertext === 'string' && crypto.isEncrypted(existingCiphertext)) continue;
      const ciphertext = protectedSecrets[secretKey];
      if (ciphertext == null || ciphertext === '') continue;
      if (!isValidCiphertext(ciphertext, crypto)) {
        throw new Error(`Stored Frost widget credential ${legacyKey} is not encrypted`);
      }
      widgets[encryptedKey] = ciphertext;
    }
  }
  return normal;
}

function mergeSecrets(primary, fallback) {
  const merged = { ...fallback };
  for (const [key, value] of Object.entries(primary || {})) {
    if (['forgeGithubToken', 'githubToken'].includes(key) || (typeof value === 'string' && value)) merged[key] = value;
  }
  return merged;
}

function archiveSettingValue(value) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== 1 || typeof value.enabled !== 'boolean') {
    throw new TypeError('Stored session archive setting is invalid');
  }
  return value.enabled;
}

function createInstanceSettingsPersistence(options = {}) {
  const repository = options.repository;
  const crypto = options.crypto || require('../social/crypto');
  if (!repository || typeof repository.get !== 'function' || typeof repository.set !== 'function'
    || typeof repository.setManyIfAbsent !== 'function'
    || typeof repository.setMany !== 'function') {
    throw new TypeError('A batch-capable instance settings repository is required');
  }

  let initialized = false;
  let cachedSettings = null;
  let cachedSecrets = null;
  let cachedSessionArchiveSetting = null;
  let sessionArchiveWriteUncertain = false;
  let writes = Promise.resolve();
  let githubRevision = randomUUID();
  let githubWriteUncertain = false;

  async function initialize(options = {}) {
    await repository.ensureSchema();
    let storedSettings = await repository.get('system', 'settings');
    let storedSecrets = await repository.get('secrets', 'integrations');
    const storedSessionArchiveSetting = await repository.get('system', 'sessionArchive');
    const legacySettings = options.legacyPresent
      ? cloneJson(options.legacySettings, 'Legacy settings')
      : {};

    if (storedSettings == null) {
      const protectedLegacy = protectSettings(legacySettings, crypto);
      for (const key of protectedLegacy.clearSecrets) delete protectedLegacy.secrets[key];
      const inserted = await repository.setManyIfAbsent([
        { scope: 'system', key: 'settings', value: protectedLegacy.settings },
        { scope: 'secrets', key: 'integrations', value: protectedLegacy.secrets },
      ]);
      const insertedMap = new Map(inserted.map((entry) => [`${entry.scope}/${entry.key}`, entry.value]));
      storedSettings = insertedMap.get('system/settings');
      storedSecrets = insertedMap.get('secrets/integrations');
    } else {
      const protectedStored = protectSettings(storedSettings, crypto);
      const mergedSecrets = mergeSecrets(storedSecrets, protectedStored.secrets);
      for (const key of protectedStored.clearSecrets) delete mergedSecrets[key];
      const settingsChanged = JSON.stringify(storedSettings) !== JSON.stringify(protectedStored.settings);
      const secretsChanged = JSON.stringify(storedSecrets || {}) !== JSON.stringify(mergedSecrets);
      if (settingsChanged || secretsChanged || storedSecrets == null) {
        const updated = await repository.setMany([
          { scope: 'system', key: 'settings', value: protectedStored.settings },
          { scope: 'secrets', key: 'integrations', value: mergedSecrets },
        ]);
        const updatedMap = new Map(updated.map((entry) => [`${entry.scope}/${entry.key}`, entry.value]));
        storedSettings = updatedMap.get('system/settings');
        storedSecrets = updatedMap.get('secrets/integrations');
      }
    }

    cachedSettings = cloneJson(storedSettings, 'Stored instance settings');
    cachedSecrets = cloneJson(storedSecrets || {}, 'Stored integration secrets');
    cachedSessionArchiveSetting = archiveSettingValue(storedSessionArchiveSetting);
    sessionArchiveWriteUncertain = false;
    // Validate the persisted representation before the process starts serving
    // requests, so corruption is a startup failure rather than a quiet default.
    runtimeSettings(cachedSettings, cachedSecrets, crypto);
    initialized = true;
    return read();
  }

  function read() {
    if (!initialized) throw new Error('Instance settings have not been initialized from PostgreSQL');
    return runtimeSettings(cachedSettings, cachedSecrets, crypto);
  }

  function readSessionArchiveSetting() {
    if (!initialized) throw new Error('Instance settings have not been initialized from PostgreSQL');
    if (sessionArchiveWriteUncertain) {
      throw new Error('Session archive setting write is unconfirmed; reload its database value before using it');
    }
    return cachedSessionArchiveSetting;
  }

  function refreshSessionArchiveSetting() {
    if (!initialized) return Promise.reject(new Error('Instance settings have not been initialized from PostgreSQL'));
    const operation = writes.catch(() => {}).then(async () => {
      const stored = await repository.get('system', 'sessionArchive');
      cachedSessionArchiveSetting = archiveSettingValue(stored);
      sessionArchiveWriteUncertain = false;
      return cachedSessionArchiveSetting;
    });
    writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  function writeSessionArchiveSetting(enabled, updatedBy = null) {
    if (!initialized) return Promise.reject(new Error('Instance settings have not been initialized from PostgreSQL'));
    if (typeof enabled !== 'boolean') return Promise.reject(new TypeError('Session archive setting must be boolean'));
    const operation = writes.catch(() => {}).then(async () => {
      if (sessionArchiveWriteUncertain) {
        throw Object.assign(new Error('Session archive setting outcome is unconfirmed; reload before writing again'), {
          code: 'SESSION_ARCHIVE_SETTING_UNCERTAIN',
        });
      }
      try {
        const stored = await repository.set('system', 'sessionArchive', { enabled }, updatedBy);
        cachedSessionArchiveSetting = archiveSettingValue(stored);
        sessionArchiveWriteUncertain = false;
        return cachedSessionArchiveSetting;
      } catch {
        sessionArchiveWriteUncertain = true;
        throw Object.assign(new Error('Session archive setting save is unconfirmed; reload its database value'), {
          code: 'SESSION_ARCHIVE_SETTING_UNCERTAIN',
        });
      }
    });
    writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  function readForgeGithubToken(env = process.env) {
    return readGithubCredential('forge', env);
  }

  function legacyGithubCredentials(env) {
    const widgets = cachedSettings.frostWidgets || {};
    const savedWidget = widgets.githubTokenEncrypted || cachedSecrets.frostWidgets_githubToken;
    const saved = value => {
      if (value === undefined || value === '') return { token: '', state: 'unset' };
      const token = isValidCiphertext(value, crypto) ? crypto.decrypt(value) : '';
      return { token, state: token ? 'available' : 'unavailable' };
    };
    return [
      { id: 'widget', label: 'Saved widget token', ...saved(savedWidget) },
      { id: 'forge', label: 'Saved FORGE token', ...saved(cachedSecrets.forgeGithubToken) },
      { id: 'widget-environment', label: 'Widget environment token',
        token: (env.GITHUB_WIDGET_TOKEN || '').trim(), state: env.GITHUB_WIDGET_TOKEN?.trim() ? 'available' : 'unset' },
      { id: 'forge-environment', label: 'FORGE environment token',
        token: (env.FORGE_GITHUB_TOKEN || '').trim(), state: env.FORGE_GITHUB_TOKEN?.trim() ? 'available' : 'unset' },
    ];
  }

  function readGithubCredential(purpose = 'widget', env = process.env) {
    if (!initialized) throw new Error('Instance settings have not been initialized from PostgreSQL');
    if (githubWriteUncertain) return { token: '', source: 'unavailable' };
    if (Object.hasOwn(cachedSecrets, 'githubToken')) {
      const value = cachedSecrets.githubToken;
      if (value === '') return { token: '', source: 'cleared' };
      const token = isValidCiphertext(value, crypto) ? crypto.decrypt(value) : '';
      return { token, source: token ? 'saved' : 'unavailable' };
    }
    if (purpose !== 'forge') {
      if (cachedSettings.frostWidgets?.githubTokenDisabled === true) return { token: '', source: 'cleared' };
      const candidates = legacyGithubCredentials(env);
      const saved = candidates.find(entry => entry.id === 'widget');
      if (saved.state !== 'unset') return { token: saved.token,
        source: saved.token ? 'saved' : 'unavailable' };
      const token = candidates.find(entry => entry.id === 'widget-environment').token;
      return { token, source: token ? 'environment' : 'unset' };
    }
    const saved = cachedSecrets.forgeGithubToken;
    // An empty stored entry is an explicit clear, not permission to use the fallback.
    if (saved === '') return { token: '', source: 'cleared' };
    if (saved === undefined) {
      const token = (env.FORGE_GITHUB_TOKEN || '').trim();
      return { token, source: token ? 'environment' : 'unset' };
    }
    const token = isValidCiphertext(saved, crypto) ? crypto.decrypt(saved) : '';
    return { token, source: token ? 'saved' : 'unavailable' };
  }

  function githubStatus(env = process.env) {
    if (!initialized) throw new Error('Instance settings have not been initialized from PostgreSQL');
    const candidates = legacyGithubCredentials(env).filter(entry => entry.state !== 'unset');
    const selected = Object.hasOwn(cachedSecrets, 'githubToken');
    const credential = selected ? readGithubCredential('widget', env) : { token: '', source: 'legacy' };
    return { revision: githubRevision, selected, configured: Boolean(credential.token),
      source: githubWriteUncertain ? 'unavailable' : selected ? credential.source : candidates.length ? 'legacy' : 'unset',
      conflict: !selected && new Set(candidates.filter(entry => entry.token).map(entry => entry.token)).size > 1,
      candidates: candidates.map(({ id, label, state }) => ({ id, label, state })),
      ...githubConfiguration(cachedSettings, env) };
  }

  function refreshGithubIntegration(env = process.env) {
    const operation = writes.then(async () => {
      const signature = (settings, secrets) => JSON.stringify([githubConfiguration(settings, env),
        settings.frostWidgets?.githubRepositoryExplicit,
        settings.frostWidgets?.githubTokenEncrypted, settings.frostWidgets?.githubTokenDisabled,
        secrets.githubToken, secrets.forgeGithubToken, secrets.frostWidgets_githubToken]);
      const before = signature(cachedSettings, cachedSecrets);
      const settings = cloneJson(await repository.get('system', 'settings'), 'Stored instance settings');
      const secrets = cloneJson(await repository.get('secrets', 'integrations'), 'Stored integration secrets');
      runtimeSettings(settings, secrets, crypto);
      cachedSettings = settings;
      cachedSecrets = secrets;
      if (before !== signature(settings, secrets)) githubRevision = randomUUID();
      githubWriteUncertain = false;
      return githubStatus(env);
    });
    writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  function writeGithubIntegration(body, updatedBy, env = process.env) {
    const change = githubChange(body);
    const operation = writes.then(async () => {
      if (githubWriteUncertain || change.revision !== githubRevision) {
        throw Object.assign(new Error('GitHub settings changed. Reload before saving.'), { status: 409 });
      }
      const settings = applyGithubConfiguration(cachedSettings, change);
      const secrets = { ...cachedSecrets };
      let token = change.token;
      if (change.source) {
        const candidate = legacyGithubCredentials(env).find(entry => entry.id === change.source);
        if (!candidate?.token) throw Object.assign(new Error('That credential is unavailable. Reload or replace it.'), { status: 409 });
        token = candidate.token;
      }
      if (change.clear === true) {
        secrets.githubToken = '';
        delete secrets.forgeGithubToken;
        delete secrets.frostWidgets_githubToken;
        delete settings.frostWidgets.githubTokenEncrypted;
        delete settings.frostWidgets.githubToken;
        settings.frostWidgets.githubTokenDisabled = true;
      }
      else if (token) {
        secrets.githubToken = crypto.encrypt(token);
        if (!isValidCiphertext(secrets.githubToken, crypto)) throw new Error('GitHub credential encryption failed');
      }
      githubWriteUncertain = true;
      const entries = await repository.setMany([
        { scope: 'system', key: 'settings', value: settings },
        { scope: 'secrets', key: 'integrations', value: secrets },
      ], updatedBy);
      const stored = new Map(entries.map(entry => [`${entry.scope}/${entry.key}`, entry.value]));
      cachedSettings = cloneJson(stored.get('system/settings'), 'Stored instance settings');
      cachedSecrets = cloneJson(stored.get('secrets/integrations'), 'Stored integration secrets');
      githubWriteUncertain = false;
      githubRevision = randomUUID();
      return githubStatus(env);
    });
    writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  function writeForgeGithubToken(token, updatedBy) {
    if (!initialized) return Promise.reject(new Error('Instance settings have not been initialized from PostgreSQL'));
    const encrypted = token === '' ? '' : crypto.encrypt(token);
    if (token !== '' && !isValidCiphertext(encrypted, crypto)) {
      return Promise.reject(new Error('Forge credential encryption failed'));
    }
    const operation = writes.then(async () => {
      if (githubWriteUncertain) throw new Error('Reload GitHub settings before changing credentials.');
      const value = { ...cachedSecrets, forgeGithubToken: encrypted };
      const [stored] = await repository.setMany([{ scope: 'secrets', key: 'integrations', value }], updatedBy);
      cachedSecrets = cloneJson(stored.value, 'Stored integration secrets');
      githubRevision = randomUUID();
    });
    writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  function write(settings, updatedBy = null, additionalEntries = []) {
    if (!initialized) return Promise.reject(new Error('Instance settings have not been initialized from PostgreSQL'));
    if (!Array.isArray(additionalEntries) || additionalEntries.length > 98) {
      return Promise.reject(new TypeError('Additional instance settings must be a bounded entry list'));
    }
    let protectedSettings;
    try {
      protectedSettings = protectSettings(settings, crypto);
    } catch (error) {
      return Promise.reject(error);
    }
    const operation = writes.catch(() => {}).then(async () => {
      if (githubWriteUncertain) throw new Error('Reload GitHub settings before saving instance settings.');
      // Other Admin pages may have loaded before a GitHub save. They cannot
      // restore an older credential, repository scope or explicit removal.
      preserveGithubConfiguration(protectedSettings.settings, cachedSettings);
      delete protectedSettings.secrets.frostWidgets_githubToken;
      protectedSettings.clearSecrets = protectedSettings.clearSecrets.filter(key => key !== 'frostWidgets_githubToken');
      const secrets = mergeSecrets(protectedSettings.secrets, cachedSecrets);
      for (const key of protectedSettings.clearSecrets) delete secrets[key];
      const entries = await repository.setMany([
        { scope: 'system', key: 'settings', value: protectedSettings.settings },
        { scope: 'secrets', key: 'integrations', value: secrets },
        ...additionalEntries,
      ], updatedBy);
      const stored = new Map(entries.map((entry) => [`${entry.scope}/${entry.key}`, entry.value]));
      cachedSettings = cloneJson(stored.get('system/settings'), 'Stored instance settings');
      cachedSecrets = cloneJson(stored.get('secrets/integrations'), 'Stored integration secrets');
      return read();
    });
    writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  return Object.freeze({
    initialize,
    read,
    readSessionArchiveSetting,
    refreshSessionArchiveSetting,
    writeSessionArchiveSetting,
    write,
    readForgeGithubToken,
    writeForgeGithubToken,
    readGithubCredential,
    githubStatus,
    refreshGithubIntegration,
    writeGithubIntegration,
  });
}

module.exports = {
  LEGACY_WIDGET_SECRET_PATHS,
  SECRET_INTEGRATION_KEYS,
  createInstanceSettingsPersistence,
  protectSettings,
  runtimeSettings,
};
