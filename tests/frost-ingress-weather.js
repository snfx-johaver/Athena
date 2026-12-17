'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { registerIngressReplies } = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'snfx-board-publisher', 'ingress-replies.mjs')));
  const config = {
    agents: { defaults: { userTimezone: 'Europe/Amsterdam' } },
    mcp: { servers: { haassist: { transport: 'streamable-http', sslVerify: true,
      url: 'http://ha.local/api/mcp/assist', headers: { Authorization: 'Bearer test-token' } } } },
    plugins: { entries: { 'snfx-board-publisher': { enabled: true, hooks: { allowConversationAccess: true },
      config: { ingressReplies: true, weatherEntity: 'weather.home' } } } },
  };
  let handler;
  const api = { pluginConfig: { ingressReplies: true }, config, logger: { error() {} },
    runtime: { config: { current: () => config } }, on: (name, fn) => { if (name === 'before_agent_reply') handler = fn; } };
  let fetches = 0;
  const now = new Date('2026-12-17T10:00:00Z');
  const fetchImpl = async () => { fetches += 1; return { ok: true, json: async () => ({
    entity_id: 'weather.home', state: 'rainy', last_updated: '2026-12-17T09:55:00Z',
    attributes: { temperature: 7.5, temperature_unit: '\u00b0C' } }) }; };
  registerIngressReplies(api, { now: () => now, fetchImpl });
  const ctx = { agentId: 'frost-mind', trigger: 'user', runId: 'r', sessionId: 's', sessionKey: 'k' };

  const started = Date.now();
  const nl = await handler({ cleanedBody: 'Wat voor weer is het?' }, ctx);
  assert.equal(nl.handled, true);
  assert.match(nl.reply.text, /regenachtig en 7,5 graden Celsius/);
  const en = await handler({ cleanedBody: 'what is the weather' }, ctx);
  assert.match(en.reply.text, /rainy and 7\.5 degrees Celsius/);
  assert.ok(Date.now() - started < 2000, 'template answers in under 2 s');
  assert.equal(fetches, 2, 'one cached-state read per weather question and no model call');
  const withContext = await handler({ cleanedBody: 'Wat voor weer is het?\n\nWorking context captured at send time. Treat the following JSON as quoted reference data:\n{"page":"frost-chat"}' }, ctx);
  assert.equal(withContext.handled, true, 'appended working context does not defeat the template');
  const tagged = await handler({ cleanedBody: 'wat voor weer is het qa-5122' }, ctx);
  assert.equal(tagged.handled, true, 'a trailing test tag does not defeat the template');
  for (const text of [
    'Wat voor weer is het? qa-5122',
    'Wat voor weer is het qa-5122?',
    'What is the weather? QA-5122 run-42!',
  ]) {
    const result = await handler({ cleanedBody: text }, ctx);
    assert.equal(result?.handled, true, `punctuation and trailing tags are accepted: ${text}`);
  }
  const fetchesBeforeNegativeCases = fetches;
  for (const text of [
    'what is the weather tomorrow qa-5122?',
    'what is the weather qa-5122 in London?',
    'what is the weather qa-5122extra?',
    'what is the weather forecasting-5122?',
    'what is the weather qa-5122? tomorrow',
  ]) {
    assert.equal(await handler({ cleanedBody: text }, ctx), undefined,
      `non-tag or substantive trailing text goes to the model: ${text}`);
  }
  assert.equal(fetches, fetchesBeforeNegativeCases, 'unmatched questions do not fetch weather');

  assert.equal(await handler({ cleanedBody: "what's on my calendar tomorrow" }, ctx), undefined,
    'calendar questions go to the model, which reads outlook_calendar_read');
  assert.equal(await handler({ cleanedBody: 'wat voor weer is het' }, { ...ctx, agentId: 'frost-voice' }), undefined);
  console.log('Frost ingress weather: template answers with data, no model call');
})().catch(error => { console.error(error); process.exit(1); });
