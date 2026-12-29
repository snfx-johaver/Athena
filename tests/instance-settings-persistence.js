'use strict';

const assert = require('assert');
const {
  createInstanceSettingsPersistence,
  SECRET_INTEGRATION_KEYS,
} = require('../lib/instanceSettingsPersistence');
const { createInstanceSettingsRepository } = require('../lib/instanceSettingsRepository');
const {
  applyGatewaySettings, applyGatewayRuntimeEnv, gatewayRuntimeEnv,
} = require('../lib/gatewayIntegrationSettings');
const { applyMcpSettings, resolveServers } = require('../lib/mcpSettings');

class MemoryPool {
  constructor() {
    this.rows = new Map();
    this.sql = [];
  }

  async query(sql, parameters = []) {
    this.sql.push(sql);
    if (sql.startsWith('CREATE TABLE') || sql.startsWith('CREATE INDEX')) {
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO instance_settings')) {
      const insertOnly = /ON CONFLICT[\s\S]*DO NOTHING/.test(sql);
      const returned = [];
      for (let index = 0; index < parameters.length; index += 4) {
        const scope = parameters[index];
        const key = parameters[index + 1];
        const compound = `${scope}/${key}`;
        const row = {
          scope,
          setting_key: key,
          value: JSON.parse(parameters[index + 2]),
          updated_by: parameters[index + 3],
        };
        if (insertOnly && this.rows.has(compound)) continue;
        this.rows.set(compound, row);
        returned.push(row);
      }
      return { rows: returned };
    }
    if (sql.includes('SELECT value FROM instance_settings')) {
      const row = this.rows.get(`${parameters[0]}/${parameters[1]}`);
      return { rows: row ? [{ value: row.value }] : [] };
    }
    if (sql.includes('SELECT setting_key, value FROM instance_settings')) {
      const rows = [...this.rows.values()]
        .filter((row) => row.scope === parameters[0])
        .map((row) => ({ setting_key: row.setting_key, value: row.value }));
      return { rows };
    }
    throw new Error(`Unexpected SQL in test: ${sql}`);
  }
}

function testCrypto() {
  return {
    encrypt(value) {
      return `enc:${'1'.repeat(24)}:${'2'.repeat(32)}:${Buffer.from(value, 'utf8').toString('hex')}`;
    },
    decrypt(value) {
      return value.startsWith('enc:')
        ? Buffer.from(value.split(':')[3] || '', 'hex').toString('utf8')
        : value;
    },
    isEncrypted(value) {
      return typeof value === 'string' && value.startsWith('enc:');
    },
  };
}

async function main() {
  const pool = new MemoryPool();
  const repository = createInstanceSettingsRepository(pool);
  const crypto = testCrypto();
  const existingApiKeyCiphertext = crypto.encrypt('already-encrypted');
  const existingWidgetCiphertext = crypto.encrypt('existing-widget-token');
  let shouldDelayWrite = false;
  let releaseWrite;
  const persistenceRepository = {
    ...repository,
    setMany: async (...args) => {
      if (shouldDelayWrite) {
        await new Promise((resolve) => { releaseWrite = resolve; });
        shouldDelayWrite = false;
      }
      return repository.setMany(...args);
    },
  };
  const persistence = createInstanceSettingsPersistence({
    repository: persistenceRepository,
    crypto,
  });
  const legacySettings = {
    siteName: 'Legacy station',
    unknownFutureField: { retained: true },
    integrations: {
      localaiKey: 'local-secret-for-test',
      sabnzbdApiKey: 'sab-secret-for-test',
      bazarrApiKey: 'baz-secret-for-test',
      profilarrApiKey: 'profile-secret-for-test',
      prowlarrApiKey: 'index-secret-for-test',
      openaiApiKey: existingApiKeyCiphertext,
      weatherLocation: 'Existing location',
    },
    frostWidgets: {
      githubTokenEncrypted: existingWidgetCiphertext,
      githubToken: 'legacy-widget-token',
    },
  };

  await persistence.initialize({ legacyPresent: true, legacySettings });
  assert.strictEqual(persistence.readSessionArchiveSetting(), null);
  const storedNormal = await repository.get('system', 'settings');
  const storedSecrets = await repository.get('secrets', 'integrations');
  assert.strictEqual(storedNormal.siteName, 'Legacy station');
  assert.deepStrictEqual(storedNormal.unknownFutureField, { retained: true });
  assert.strictEqual(storedNormal.integrations.localaiKey, undefined);
  assert.strictEqual(storedNormal.integrations.openaiApiKey, undefined);
  for (const id of ['sabnzbd', 'bazarr', 'profilarr', 'prowlarr']) {
    assert.strictEqual(storedNormal.integrations[`${id}ApiKey`], undefined);
    assert.ok(storedSecrets[`${id}ApiKey`].startsWith('enc:'));
    assert.strictEqual(persistence.read().integrations[`${id}ApiKey`], legacySettings.integrations[`${id}ApiKey`]);
  }
  assert.strictEqual(storedNormal.frostWidgets.githubToken, undefined);
  assert.strictEqual(storedNormal.frostWidgets.githubTokenEncrypted, existingWidgetCiphertext);
  assert.ok(storedSecrets.localaiKey.startsWith('enc:'));
  assert.strictEqual(storedSecrets.openaiApiKey, existingApiKeyCiphertext);
  assert.strictEqual(storedSecrets.frostWidgets_githubToken, undefined);
  assert.strictEqual(legacySettings.integrations.localaiKey, 'local-secret-for-test');
  assert.strictEqual(SECRET_INTEGRATION_KEYS.includes('localaiKey'), true);

  const runtime = persistence.read();
  assert.strictEqual(runtime.integrations.localaiKey, 'local-secret-for-test');
  assert.strictEqual(runtime.integrations.openaiApiKey, 'already-encrypted');
  assert.strictEqual(runtime.frostWidgets.githubTokenEncrypted, existingWidgetCiphertext);
  runtime.siteName = 'mutated outside the store';
  assert.strictEqual(persistence.read().siteName, 'Legacy station');
  assert.strictEqual(await persistence.writeSessionArchiveSetting(true, 'admin-test'), true);
  assert.deepStrictEqual(await repository.get('system', 'sessionArchive'), { enabled: true });
  assert.strictEqual(persistence.readSessionArchiveSetting(), true);
  await persistence.write(persistence.read(), 'admin-test');
  assert.strictEqual(persistence.readSessionArchiveSetting(), true,
    'ordinary settings saves do not overwrite the separately stored archive opt-in');
  await repository.set('system', 'sessionArchive', { enabled: false }, 'external-test');
  assert.strictEqual(await persistence.refreshSessionArchiveSetting(), false);

  const updated = persistence.read();
  updated.integrations.localaiUrl = 'http://localhost:1234';
  shouldDelayWrite = true;
  const pendingWrite = persistence.write(updated, 'admin-test');
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(persistence.read().integrations.localaiUrl, undefined);
  assert.strictEqual(typeof releaseWrite, 'function');
  releaseWrite();
  await pendingWrite;
  assert.strictEqual(persistence.read().integrations.localaiUrl, 'http://localhost:1234');
  const afterWriteNormal = await repository.get('system', 'settings');
  assert.strictEqual(afterWriteNormal.integrations.localaiKey, undefined);
  assert.strictEqual((await repository.get('secrets', 'integrations')).localaiKey.startsWith('enc:'), true);
  const atomicIdentity = { assistantName: 'Astra' };
  await persistence.write(persistence.read(), 'admin-test', [
    { scope: 'system', key: 'identity', value: atomicIdentity },
  ]);
  assert.deepStrictEqual(await repository.get('system', 'identity'), atomicIdentity);

  const failedPool = new MemoryPool();
  const failedRepository = createInstanceSettingsRepository(failedPool);
  let failWrites = false;
  const failedPersistence = createInstanceSettingsPersistence({
    repository: {
      ...failedRepository,
      setMany: async (...args) => {
        if (failWrites) throw new Error('database unavailable');
        return failedRepository.setMany(...args);
      },
    },
    crypto,
  });
  await failedPersistence.initialize({ legacyPresent: false });
  const beforeFailure = failedPersistence.read();
  failWrites = true;
  await assert.rejects(
    failedPersistence.write(
      { ...beforeFailure, siteName: 'not saved' },
      null,
      [{ scope: 'system', key: 'identity', value: atomicIdentity }],
    ),
    /database unavailable/,
  );
  assert.deepStrictEqual(failedPersistence.read(), beforeFailure);
  assert.strictEqual(await failedRepository.get('system', 'identity'), null);
  failWrites = false;
  await failedPersistence.write({ ...beforeFailure, siteName: 'saved after retry' });
  assert.strictEqual(failedPersistence.read().siteName, 'saved after retry');

  const batchRepository = createInstanceSettingsRepository(new MemoryPool());
  const inserted = await batchRepository.setManyIfAbsent([
    { scope: 'system', key: 'settings', value: { untouched: true } },
    { scope: 'secrets', key: 'integrations', value: {} },
  ]);
  assert.strictEqual(inserted.length, 2);
  const existing = await batchRepository.setManyIfAbsent([
    { scope: 'system', key: 'settings', value: { replaced: true } },
  ]);
  assert.deepStrictEqual(existing[0].value, { untouched: true });
  await assert.rejects(
    batchRepository.setMany([
      { scope: 'system', key: 'same', value: 1 },
      { scope: 'system', key: 'same', value: 2 },
    ]),
    /duplicate keys/,
  );

  const unreadablePool = new MemoryPool();
  const unreadableRepository = createInstanceSettingsRepository(unreadablePool);
  const unreadableCiphertext = crypto.encrypt('keep-even-when-unreadable');
  await unreadableRepository.setMany([
    { scope: 'system', key: 'settings', value: { integrations: {}, siteName: 'Current' } },
    { scope: 'secrets', key: 'integrations', value: { localaiKey: unreadableCiphertext } },
  ]);
  const unreadableCrypto = {
    ...crypto,
    decrypt(value) {
      return value === unreadableCiphertext ? '' : crypto.decrypt(value);
    },
  };
  const unreadablePersistence = createInstanceSettingsPersistence({
    repository: unreadableRepository,
    crypto: unreadableCrypto,
  });
  await unreadablePersistence.initialize({ legacyPresent: false });
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(unreadablePersistence.read().integrations, 'localaiKey'),
    false,
  );
  const unrelatedSettings = unreadablePersistence.read();
  unrelatedSettings.siteName = 'Still saved';
  await unreadablePersistence.write(unrelatedSettings);
  assert.strictEqual(
    (await unreadableRepository.get('secrets', 'integrations')).localaiKey,
    unreadableCiphertext,
  );

  await assert.rejects(
    createInstanceSettingsPersistence({
      repository: createInstanceSettingsRepository(new MemoryPool()),
      crypto,
    }).initialize({
      legacyPresent: true,
      legacySettings: { integrations: { localaiKey: 'enc:not-a-valid-envelope' } },
    }),
    /invalid encrypted envelope/,
  );

  const freshPersistence = createInstanceSettingsPersistence({
    repository: createInstanceSettingsRepository(new MemoryPool()),
    crypto,
  });
  await freshPersistence.initialize({ legacyPresent: false, legacySettings: { siteName: 'ignored' } });
  assert.deepStrictEqual(freshPersistence.read(), {});

  const hermesRepository = createInstanceSettingsRepository(new MemoryPool());
  let rejectHermesWrite = false;
  const hermesPersistence = createInstanceSettingsPersistence({
    repository: {
      ...hermesRepository,
      setMany: (...args) => {
        if (rejectHermesWrite) return Promise.reject(new Error('credential save unavailable'));
        return hermesRepository.setMany(...args);
      },
    },
    crypto,
  });
  const legacyHermesSettings = {
    integrations: {
      hermesEnabled: true, hermesUrl: 'http://hermes.invalid',
      hermesApiKey: 'fixture-hermes-secret', openclawPassword: 'fixture-openclaw-secret',
    },
  };
  await hermesPersistence.initialize({ legacyPresent: true, legacySettings: legacyHermesSettings });
  const originalSecrets = await hermesRepository.get('secrets', 'integrations');
  for (const body of [{}, { hermesApiKey: '' }, { hermesApiKey: '••••••••cret' },
    { clearHermesApiKey: 'true' }]) {
    const settings = hermesPersistence.read();
    settings.integrations = applyGatewaySettings(settings.integrations, body);
    await hermesPersistence.write(settings);
    assert.strictEqual(hermesPersistence.read().integrations.hermesApiKey, 'fixture-hermes-secret');
  }
  const cleared = hermesPersistence.read();
  cleared.integrations = applyGatewaySettings(cleared.integrations, {
    hermesEnabled: false, hermesUrl: '', hermesApiKey: 'ignored-replacement',
    clearHermesApiKey: true,
  });
  const runtimeEnv = { HERMES_API_KEY: 'old-process-value', OPENCLAW_GATEWAY_PASSWORD: 'unchanged' };
  applyGatewayRuntimeEnv(cleared.integrations, runtimeEnv);
  assert.strictEqual(runtimeEnv.HERMES_API_KEY, '');
  assert.strictEqual(runtimeEnv.OPENCLAW_GATEWAY_PASSWORD, 'fixture-openclaw-secret');
  rejectHermesWrite = true;
  await assert.rejects(hermesPersistence.write(cleared), /credential save unavailable/);
  assert.strictEqual(hermesPersistence.read().integrations.hermesApiKey, 'fixture-hermes-secret');
  assert.deepStrictEqual(await hermesRepository.get('secrets', 'integrations'), originalSecrets);
  rejectHermesWrite = false;
  await hermesPersistence.write(cleared);
  assert.strictEqual(hermesPersistence.read().integrations.hermesApiKey, undefined);
  assert.strictEqual((await hermesRepository.get('secrets', 'integrations')).hermesApiKey, undefined);
  assert.strictEqual((await hermesRepository.get('secrets', 'integrations')).openclawPassword,
    originalSecrets.openclawPassword);
  const restarted = createInstanceSettingsPersistence({ repository: hermesRepository, crypto });
  await restarted.initialize({ legacyPresent: true, legacySettings: legacyHermesSettings });
  await restarted.write(restarted.read());
  assert.strictEqual(restarted.read().integrations.hermesApiKey, undefined);
  assert.strictEqual(gatewayRuntimeEnv(restarted.read().integrations,
    { HERMES_API_KEY: 'environment-fallback' }).HERMES_API_KEY, '');
  assert.strictEqual((await hermesRepository.get('secrets', 'integrations')).hermesApiKey, undefined);
  const reconfigured = restarted.read();
  reconfigured.integrations = applyGatewaySettings(reconfigured.integrations, {
    hermesApiKey: 'fixture-new-secret',
  });
  await restarted.write(reconfigured);
  assert.strictEqual(restarted.read().integrations.hermesApiKey, 'fixture-new-secret');
  assert.strictEqual(restarted.read().integrations.hermesApiKeyCleared, false);
  const clearedLegacy = createInstanceSettingsPersistence({
    repository: createInstanceSettingsRepository(new MemoryPool()), crypto,
  });
  await clearedLegacy.initialize({
    legacyPresent: true,
    legacySettings: {
      integrations: { hermesApiKey: 'stale-import-secret', hermesApiKeyCleared: true },
    },
  });
  assert.strictEqual(clearedLegacy.read().integrations.hermesApiKey, undefined);

  const forgeRepository = createInstanceSettingsRepository(new MemoryPool());
  const forge = createInstanceSettingsPersistence({ repository: forgeRepository, crypto });
  const env = { FORGE_GITHUB_TOKEN: 'fixture-environment', GITHUB_WIDGET_TOKEN: 'fixture-widget-environment' };
  await forge.initialize({ legacyPresent: true, legacySettings: {
    integrations: {}, frostWidgets: { githubToken: 'fixture-widget' },
  } });
  assert.deepStrictEqual(forge.readForgeGithubToken(env), { token: 'fixture-environment', source: 'environment' });
  await forge.writeForgeGithubToken('fixture-forge-first', 'admin');
  const stale = forge.read();
  assert.strictEqual(stale.integrations.forgeGithubToken, undefined);
  const first = await forgeRepository.get('secrets', 'integrations');
  assert.strictEqual(crypto.decrypt(first.forgeGithubToken), 'fixture-forge-first');
  assert.strictEqual(crypto.decrypt(first.frostWidgets_githubToken), 'fixture-widget');
  assert(!JSON.stringify(first).includes('fixture-forge-first'));
  assert(!JSON.stringify(await forgeRepository.get('system', 'settings')).includes('fixture-forge-first'));
  await Promise.all([forge.writeForgeGithubToken('fixture-forge-next', 'admin'), forge.write(stale)]);
  assert.deepStrictEqual(forge.readForgeGithubToken(env), { token: 'fixture-forge-next', source: 'saved' });
  await Promise.all([forge.writeForgeGithubToken('', 'admin'), forge.write(stale)]);
  const reloadedForge = createInstanceSettingsPersistence({ repository: forgeRepository, crypto });
  await reloadedForge.initialize();
  assert.deepStrictEqual(reloadedForge.readForgeGithubToken(env), { token: '', source: 'cleared' });
  await reloadedForge.writeForgeGithubToken('fixture-forge-reenabled', 'admin');
  assert.deepStrictEqual(reloadedForge.readForgeGithubToken(env), { token: 'fixture-forge-reenabled', source: 'saved' });
  const finalSecrets = await forgeRepository.get('secrets', 'integrations');
  assert.strictEqual(finalSecrets.frostWidgets_githubToken, first.frostWidgets_githubToken);
  const unreadableForge = createInstanceSettingsPersistence({
    repository: forgeRepository, crypto: { ...crypto, decrypt: () => '' },
  });
  await unreadableForge.initialize();
  assert.deepStrictEqual(unreadableForge.readForgeGithubToken(env), { token: '', source: 'unavailable' });
  await forgeRepository.setMany([
    { scope: 'secrets', key: 'integrations', value: { ...finalSecrets, forgeGithubToken: null } },
  ]);
  const malformedForge = createInstanceSettingsPersistence({ repository: forgeRepository, crypto });
  await malformedForge.initialize();
  assert.deepStrictEqual(malformedForge.readForgeGithubToken(env), { token: '', source: 'unavailable' });

  const mcpRepository = createInstanceSettingsRepository(new MemoryPool());
  const mcpPersistence = createInstanceSettingsPersistence({ repository: mcpRepository, crypto });
  const server = { id: 'private', name: 'Private', url: 'https://mcp.invalid/mcp', enabled: true };
  await mcpPersistence.initialize({ legacyPresent: false });
  await mcpPersistence.write({ integrations: applyMcpSettings({}, {
    mcpServers: [{ ...server, bearerToken: 'fixture-mcp-secret' }],
  }) });
  const publicSettings = await mcpRepository.get('system', 'settings');
  const encryptedSecrets = await mcpRepository.get('secrets', 'integrations');
  assert.strictEqual(publicSettings.integrations.mcpBearerTokens, undefined);
  assert.ok(!JSON.stringify(publicSettings).includes('fixture-mcp-secret'));
  assert.ok(encryptedSecrets.mcpBearerTokens.startsWith('enc:'));
  assert.ok(!JSON.stringify(encryptedSecrets).includes('fixture-mcp-secret'));
  const mcpRestart = createInstanceSettingsPersistence({ repository: mcpRepository, crypto });
  await mcpRestart.initialize({ legacyPresent: false });
  assert.strictEqual(resolveServers(mcpRestart.read().integrations)[0].bearerToken, 'fixture-mcp-secret');
  for (const servers of [[server], [{ ...server, clearBearerToken: true }], []]) {
    const settings = mcpRestart.read();
    settings.integrations = applyMcpSettings(settings.integrations, { mcpServers: servers });
    await mcpRestart.write(settings);
    assert.ok(!JSON.stringify(await mcpRepository.get('system', 'settings')).includes('fixture-mcp-secret'));
  }
  const mcpCleared = createInstanceSettingsPersistence({ repository: mcpRepository, crypto });
  await mcpCleared.initialize({ legacyPresent: false });
  assert.deepStrictEqual(resolveServers(mcpCleared.read().integrations), []);
  assert.strictEqual(mcpCleared.read().integrations.mcpBearerTokens, '{}');

  const speech = require('../lib/elevenlabsSpeech');
  const voiceRepository = createInstanceSettingsRepository(new MemoryPool());
  const voicePersistence = createInstanceSettingsPersistence({ repository: voiceRepository, crypto });
  await voicePersistence.initialize({ legacyPresent: false });
  const voiceSettings = { integrations: { ttsProvider: 'coqui', sttProvider: 'local',
    ...speech.settingsPatch({ elevenlabsApiKey: 'offline-voice-secret', elevenlabsVoiceId: 'offline-voice' }) } };
  await voicePersistence.write(voiceSettings);
  assert.ok(!JSON.stringify(await voiceRepository.get('system', 'settings')).includes('offline-voice-secret'));
  const voiceSecrets = await voiceRepository.get('secrets', 'integrations');
  assert.ok(voiceSecrets.elevenlabsApiKey.startsWith('enc:'));
  assert.ok(!JSON.stringify(voiceSecrets).includes('offline-voice-secret'));
  const voiceRestart = createInstanceSettingsPersistence({ repository: voiceRepository, crypto });
  await voiceRestart.initialize({ legacyPresent: false });
  assert.strictEqual(voiceRestart.read().integrations.elevenlabsApiKey, 'offline-voice-secret');
  const blankSave = voiceRestart.read();
  Object.assign(blankSave.integrations, speech.settingsPatch({ elevenlabsApiKey: '' }));
  await voiceRestart.write(blankSave);
  assert.strictEqual(voiceRestart.read().integrations.elevenlabsApiKey, 'offline-voice-secret');
  const removeKey = voiceRestart.read();
  Object.assign(removeKey.integrations, speech.settingsPatch({ elevenlabsApiKeyCleared: true }));
  await voiceRestart.write(removeKey);
  assert.strictEqual((await voiceRepository.get('secrets', 'integrations')).elevenlabsApiKey, undefined);
  const removedRestart = createInstanceSettingsPersistence({ repository: voiceRepository, crypto });
  await removedRestart.initialize({ legacyPresent: false });
  assert.strictEqual(speech.configuration(removedRestart.read().integrations,
    { ELEVENLABS_API_KEY: 'offline-env-secret' }).apiKey, '');
  assert.strictEqual(removedRestart.read().integrations.ttsProvider, 'coqui');
  assert.strictEqual(removedRestart.read().integrations.sttProvider, 'local');

  const azure = require('../lib/azureSpeech');
  const azureSettings = removedRestart.read();
  Object.assign(azureSettings.integrations, azure.settingsPatch({
    azureSpeechApiKey: 'offline-azure-secret', azureSpeechRegion: 'westeurope', sttFallbackProvider: 'azure',
  }));
  await removedRestart.write(azureSettings);
  assert.ok(!JSON.stringify(await voiceRepository.get('system', 'settings')).includes('offline-azure-secret'));
  assert.ok((await voiceRepository.get('secrets', 'integrations')).azureSpeechApiKey.startsWith('enc:'));
  const azureRestart = createInstanceSettingsPersistence({ repository: voiceRepository, crypto });
  await azureRestart.initialize({ legacyPresent: false });
  assert.strictEqual(azureRestart.read().integrations.azureSpeechApiKey, 'offline-azure-secret');
  const azureBlank = azureRestart.read();
  Object.assign(azureBlank.integrations, azure.settingsPatch({ azureSpeechApiKey: '' }));
  await azureRestart.write(azureBlank);
  assert.strictEqual(azureRestart.read().integrations.azureSpeechApiKey, 'offline-azure-secret');
  const azureRemove = azureRestart.read();
  Object.assign(azureRemove.integrations, azure.settingsPatch({ azureSpeechApiKeyCleared: true }));
  await azureRestart.write(azureRemove);
  assert.strictEqual((await voiceRepository.get('secrets', 'integrations')).azureSpeechApiKey, undefined);
  assert.strictEqual(azure.configuration(azureRestart.read().integrations,
    { AZURE_SPEECH_KEY: 'offline-env-secret' }).apiKey, '');
  assert.strictEqual(azureRestart.read().integrations.sttProvider, 'local');

  console.log('instance settings persistence: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
