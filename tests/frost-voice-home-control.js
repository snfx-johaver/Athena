'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { classify } = require('../public/js/frost/voiceHomeControl');
const { createVoiceHomeControl } = require('../lib/voiceHomeControl');

const controls = [
  'lights in my office off',
  'office alex on',
  'turn off the lights in my office',
  'can you turn off the lights in my office?',
  'turn the office lights on',
  'switch on the kitchen light',
  'switch the bedroom lamp off',
  'dim the living room lights to 30 percent',
  'set the office light to 50%',
  'zet het licht in de woonkamer aan',
  'schakel de lamp in de keuken uit',
  'kantoor licht uit',
];
const nonControls = [
  'how much energy did we use this week',
  'what time is it',
  'who is president of France',
  'what lights are on',
  'are the office lights on',
  'which office lights are on',
  'is the lamp in the office on',
  'turn the office lights and the garage door off',
  'turn the office lock light on',
  'turn the office alarm off',
  'do not turn the office lights off',
  'remind me to turn the office light off',
  'the office lights are on',
  'office light status on',
  'zet de deur en het licht uit',
  'welke lampen staan aan',
];
async function main() {
  for (const file of ['index.html', path.join('frost', 'index.html')]) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
    const matcher = html.indexOf('/js/frost/voiceHomeControl.js');
    assert(matcher >= 0 && matcher < html.indexOf('/js/app.js'), `${file} loads the matcher before app.js`);
  }
  for (const text of controls) assert.equal(classify(text)?.kind, 'control', text);
  for (const text of nonControls) assert.equal(classify(text), null, text);
  assert.equal(classify('turn it off again')?.kind, 'followup');
  assert.equal(classify('zet hem weer uit')?.kind, 'followup');
  assert.equal(classify('turn it and the garage door off'), null);

  const first = crypto.randomUUID(), second = crypto.randomUUID();
  let allowed = true, calls = [], failed = false;
  let homeUrl = 'https://ha.invalid';
  const service = createVoiceHomeControl({
    readConversation: async (owner, id) => owner === 'owner' && [first, second].includes(id)
      ? { mode: 'agent', provider: 'openclaw', native_agent_id: 'hearth',
        native_session_key: `agent:hearth:${id}`, native_session_id: id } : null,
    resolveConnection: () => ({ homeUrl,
      servers: [{ url: 'https://ha.invalid/api/mcp/assist' }], mcpToken: 'SYNTHETIC' }),
    enabled: () => true, qualified: () => allowed,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (failed) throw new Error('fixture network failure');
      return new Response(JSON.stringify({ conversation_id: 'fixture-ha-conversation', response: {
        response_type: 'action_done', speech: { plain: { speech: 'Done.' } },
        data: { success: [{ type: 'entity', id: 'light.fixture', name: 'office alex light' }], failed: [] },
      } }));
    },
  });
  const turn = (text, conversationId = first) => ({ conversationId, turnId: crypto.randomUUID(), text });
  for (const text of nonControls) {
    await assert.rejects(() => service.execute('owner', turn(text)), /not-recognized/, text);
  }
  assert.equal(calls.length, 0, 'Non-control phrases never reach Assist');
  allowed = false;
  await assert.rejects(() => service.execute('owner', turn(controls[0])), /not-qualified/);
  assert.equal(calls.length, 0);
  allowed = true;
  await assert.rejects(() => service.execute('other', turn(controls[0])), /conversation-unavailable/);
  await assert.rejects(() => service.execute('owner', turn('turn it off again', second)), /target-unavailable/);
  homeUrl = 'https://other.invalid';
  await assert.rejects(() => service.execute('owner', turn(controls[0])), /connection-unavailable/);
  homeUrl = 'https://ha.invalid';
  assert.equal(calls.length, 0);
  for (const text of controls) {
    const result = await service.execute('owner', turn(text));
    assert.equal(result.result_summary, 'Done.');
  }
  const followup = turn('turn it off again');
  await service.execute('owner', followup);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body),
    { text: 'turn it off again', conversation_id: 'fixture-ha-conversation' });
  const before = calls.length;
  await service.execute('owner', followup);
  assert.equal(calls.length, before, 'A repeated turn ID is not dispatched again');
  await assert.rejects(() => service.execute('owner', { ...followup, text: controls[0] }), /turn-conflict/);
  failed = true;
  const uncertain = turn('office alex on');
  await assert.rejects(() => service.execute('owner', uncertain), /outcome-unknown/);
  const count = calls.length;
  await assert.rejects(() => service.execute('owner', uncertain), /outcome-unknown/);
  assert.equal(calls.length, count, 'Uncertain action outcomes are not retried');
  await assert.rejects(() => service.execute('owner', turn('turn it off again')), /target-unavailable/);
  assert(calls.every(call => call.url === 'https://ha.invalid/api/conversation/process'
    && call.options.redirect === 'error'));
  console.log('  ok  voice home control: matcher, authorization, session follow-up, and no retry');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
