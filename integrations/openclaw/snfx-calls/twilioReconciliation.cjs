'use strict';

const TERMINAL_SUCCESS = new Set(['completed']);
const TERMINAL_FAILURE = new Set(['failed', 'busy', 'no-answer', 'canceled']);
const CALL_STATUSES = new Set(['queued', 'initiated', 'ringing', 'in-progress', 'completed', 'busy', 'failed', 'no-answer', 'canceled']);

function credentials(voiceConfig, env) {
  const voice = voiceConfig?.() || {};
  const twilio = voice.twilio || {};
  const accountSid = typeof twilio.accountSid === 'string' ? twilio.accountSid : env.TWILIO_ACCOUNT_SID;
  let authToken = twilio.authToken;
  if (authToken && typeof authToken === 'object') authToken = env[authToken.id] || env.TWILIO_AUTH_TOKEN;
  if (typeof authToken !== 'string') authToken = env.TWILIO_AUTH_TOKEN;
  if (!/^AC[a-f0-9]{32}$/i.test(accountSid || '') || typeof authToken !== 'string' || !authToken) return null;
  return { accountSid, authorization: 'Basic ' + Buffer.from(accountSid + ':' + authToken).toString('base64'),
    region: twilio.region };
}

function reconcileTwilioCall({ sid, voiceConfig, fetchImpl = globalThis.fetch, env = process.env }) {
  const resolved = credentials(voiceConfig, env);
  if (!resolved) return Promise.resolve(null);
  const { accountSid, authorization } = resolved;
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

async function readTwilioCallEvidence({ sid, voiceConfig, fetchImpl = globalThis.fetch, env = process.env, signal }) {
  const unavailable = () => Object.assign(new Error('call-provider-evidence-unavailable'), { code: 'call-provider-evidence-unavailable' });
  try {
    const resolved = credentials(voiceConfig, env);
    if (!resolved || resolved.region && resolved.region !== 'us1' || !/^CA[a-f0-9]{32}$/i.test(sid || '')) throw unavailable();
    const response = await fetchImpl(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(resolved.accountSid)}/Calls/${encodeURIComponent(sid)}.json`,
      { method: 'GET', headers: { Authorization: resolved.authorization }, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000) }
    );
    if (!response.ok || !response.body?.getReader) throw unavailable();
    const reader = response.body.getReader(), chunks = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 64 * 1024) { await reader.cancel(); throw unavailable(); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const record = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (record?.sid !== sid || record.account_sid !== resolved.accountSid || record.direction !== 'outbound-api'
        || !CALL_STATUSES.has(record.status)
        || record.duration !== null && (typeof record.duration !== 'string' || !/^(?:0|[1-9]\d{0,7})$/.test(record.duration))) throw unavailable();
    return { sid, status: record.status, durationSeconds: record.duration === null ? null : Number(record.duration) };
  } catch {
    throw unavailable();
  }
}

module.exports = { reconcileTwilioCall, readTwilioCallEvidence };
