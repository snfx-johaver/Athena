'use strict';

const assert = require('node:assert/strict');
const { createIsolatedTalkProfile } = require('../integrations/openclaw/isolated-talk-profile.cjs');

const modelBaseUrl = 'http://talk-model:8000/v1';
const profile = createIsolatedTalkProfile({ workspace: '/tmp/snfx-talk-test/workspace', modelBaseUrl });
assert.equal(profile.models.providers.llama.baseUrl, modelBaseUrl);
assert.equal(profile.gateway.bind, 'loopback');
assert.notEqual(profile.gateway.port, 18789);
assert.equal(profile.agents.defaults.heartbeat.every, '0m');
assert.equal(profile.cron.enabled, false);
assert.equal(profile.cron.triggers.enabled, false);
assert.equal(profile.plugins.slots.memory, 'none');
assert.deepEqual(profile.tools, { deny: ['*'] });
assert.equal(profile.models.providers.llama.models[0].contextWindow, 8192);
assert.equal(profile.agents.defaults.models['llama/local-fixture'].params.chat_template_kwargs.enable_thinking, false);
assert.equal(profile.agents.defaults.compaction.qualityGuard.enabled, true);
assert.equal(profile.agents.defaults.compaction.identifierPolicy, 'strict');
assert.equal(profile.agents.defaults.compaction.midTurnPrecheck.enabled, true);
assert.equal(profile.agents.defaults.model.fallbacks, undefined);
const fixture = createIsolatedTalkProfile({
  workspace: '/tmp/snfx-talk-test/workspace',
  fixturePlugin: '/tmp/snfx-talk-test/fixture',
  modelBaseUrl,
});
assert.deepEqual(fixture.tools, { allow: ['synthetic_lookup'] });
assert.deepEqual(fixture.plugins.load.paths, ['/tmp/snfx-talk-test/fixture']);
for (const workspace of ['/home/node/.openclaw/workspace', '/tmp/snfx-talk-test/../live', '', null]) {
  assert.throws(() => createIsolatedTalkProfile({ workspace }));
}
for (const port of [18789, 0, 65536, 18790.5]) {
  assert.throws(() => createIsolatedTalkProfile({ workspace: '/tmp/snfx-talk-test/workspace', port }));
}
assert.throws(() => createIsolatedTalkProfile({
  workspace: '/tmp/snfx-talk-test/workspace', fixturePlugin: '/home/node/.openclaw/extensions',
}));
for (const modelBaseUrl of [undefined, '', 'http://public.example.test/v1', 'http://talk-model/v2',
  'http://user:secret@talk-model/v1', 'http://talk-model/v1?key=secret', 'http://talk-model/v1#hash']) {
  assert.throws(() => createIsolatedTalkProfile({ workspace: '/tmp/snfx-talk-test/workspace', modelBaseUrl }));
}
assert.equal(createIsolatedTalkProfile({
  workspace: '/tmp/snfx-talk-test/workspace', modelBaseUrl: 'https://10.23.45.68:8443/v1/',
}).models.providers.llama.baseUrl, 'https://10.23.45.68:8443/v1');
console.log('isolated-talk-profile: isolation, fixed context, scheduler, memory, fixture and invalid-input controls passed');
