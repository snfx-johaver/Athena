'use strict';

const TERMINAL_SUCCESS = new Set(['completed']);
const TERMINAL_FAILURE = new Set(['failed', 'busy', 'no-answer', 'canceled']);

function reconcileTwilioCall({ sid, voiceConfig, fetchImpl = globalThis.fetch, env = process.env }) {
  const voice = voiceConfig?.() || {};
  const twilio = voice.twilio || {};
  const accountSid = typeof twilio.accountSid === 'string' ? twilio.accountSid : env.TWILIO_ACCOUNT_SID;
  let authToken = twilio.authToken;
  if (authToken && typeof authToken === 'object') authToken = env[authToken.id] || env.TWILIO_AUTH_TOKEN;
  if (typeof authToken !== 'string') authToken = env.TWILIO_AUTH_TOKEN;
  if (!/^AC[a-f0-9]{32}$/i.test(accountSid || '') || typeof authToken !== 'string' || !authToken) {
    return Promise.resolve(null);
  }
  const authorization = 'Basic ' + Buffer.from(accountSid + ':' + authToken).toString('base64');
  async function read(response) {
    if (!response.ok) return null;
    try { return await response.json(); } catch { return null; }
  }
  function evidence(record) {
    if (!/^CA[0-9a-f]{32}$/i.test(record?.sid || '')) return null;
    if (TERMINAL_SUCCESS.has(record.status)) {
      return { confirmed: true, externalRef: record.sid, state: 'succeeded' };
    }
    if (TERMINAL_FAILURE.has(record.status)) {
      return { confirmed: true, externalRef: record.sid, state: 'failed',
        lastError: `Twilio status ${record.status}` };
    }
    return null;
  }
  async function run() {
    try {
      if (!/^CA[0-9a-f]{32}$/i.test(sid || '')) return null;
      const response = await fetchImpl(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls/${encodeURIComponent(sid)}.json`,
        { headers: { Authorization: authorization }, redirect: 'error', signal: AbortSignal.timeout(10000) }
      );
      const record = await read(response);
      return record?.sid === sid ? evidence(record) : null;
    } catch {
      return null;
    }
  }
  return run();
}

module.exports = { reconcileTwilioCall };
