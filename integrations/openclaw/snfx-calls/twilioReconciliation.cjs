'use strict';

const TERMINAL_SUCCESS = new Set(['completed']);
const TERMINAL_FAILURE = new Set(['failed', 'busy', 'no-answer', 'canceled']);

function reconcileTwilioCall({ row, voiceConfig, fetchImpl = globalThis.fetch, env = process.env }) {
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
      const sid = /^CA[0-9a-f]{32}$/i.test(row.twilioSid || '') ? row.twilioSid
        : /^CA[0-9a-f]{32}$/i.test(row.callId || '') ? row.callId : null;
      if (sid) {
        const response = await fetchImpl(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls/${encodeURIComponent(sid)}.json`,
          { headers: { Authorization: authorization }, redirect: 'error', signal: AbortSignal.timeout(10000) }
        );
        const record = await read(response);
        return record?.sid === sid ? evidence(record) : null;
      }
      const from = voice.fromNumber || env.TWILIO_FROM_NUMBER || '';
      const to = row.request?.telephoneNumber || '';
      const dispatchedAt = Number(row.dispatchedAt);
      if (!/^\+[1-9][0-9]{7,14}$/.test(from) || !/^\+[1-9][0-9]{7,14}$/.test(to)
          || !Number.isFinite(dispatchedAt)) return null;
      const after = new Date(dispatchedAt - 5 * 60000).toISOString();
      const before = new Date(dispatchedAt + 30 * 60000).toISOString();
      const params = new URLSearchParams({ From: from, To: to, StartTimeAfter: after, StartTimeBefore: before, PageSize: '50' });
      const response = await fetchImpl(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls.json?${params}`,
        { headers: { Authorization: authorization }, redirect: 'error', signal: AbortSignal.timeout(10000) }
      );
      const result = await read(response);
      if (!result || result.next_page_uri !== null || !Array.isArray(result.calls)
          || result.calls.some(record => typeof record?.from !== 'string' || typeof record?.to !== 'string')) return null;
      const candidates = result.calls.filter(record => record.from === from && record.to === to);
      if (candidates.some(record => !Number.isFinite(Date.parse(record.start_time || '')))) return null;
      const exact = candidates.filter(record =>
        Date.parse(record.start_time) >= Date.parse(after) && Date.parse(record.start_time) <= Date.parse(before));
      return exact.length === 1 ? evidence(exact[0]) : null;
    } catch {
      return null;
    }
  }
  return run();
}

module.exports = { reconcileTwilioCall };
