'use strict';

const { validateRouteRecord } = require('./routeRecord');

function checkTurn(question, result, earlierAnswers) {
  const failures = [];
  const { expected } = question;
  const record = result.record;
  try { validateRouteRecord(record); } catch { failures.push('missing-or-invalid-record'); }
  if (result.source !== 'telemetry' && result.source !== 'browser-events') failures.push('unproven-source');
  if (/^sample-/.test(record?.turnId || '') || record?.sessionId === 'sample-route-session') failures.push('sample-record');
  if (record?.category !== expected.category) failures.push('category');
  if (record?.status !== 'ok' || record?.stage !== 'done' || !record?.finishedAt) failures.push('outcome');
  if (record?.foreground !== true) failures.push('unexpected-background');
  if (record?.path?.includes('main')) failures.push('main');
  if (record?.deviceChanges !== 0 && expected.category !== 'device') failures.push('unintended-device-change');
  const tools = (record?.tools || []).map(tool => tool.name);
  for (const name of expected.tools) if (!tools.includes(name)) failures.push('missing-tool:' + name);
  if (!expected.tools.length && tools.length) failures.push('unexpected-tools');
  if (expected.noModel && record?.model !== null) failures.push('unexpected-model');
  const answer = String(result.answer || '').trim();
  if (!answer) failures.push('empty-answer');
  if (earlierAnswers.some(prior => prior.category !== expected.category && prior.answer === answer)) {
    failures.push('reused-answer');
  }
  if (expected.answerPattern && !new RegExp(expected.answerPattern, 'i').test(answer)) failures.push('answer-shape');
  if (expected.forbiddenAnswerPattern && new RegExp(expected.forbiddenAnswerPattern, 'i').test(answer)) failures.push('stale-answer');
  if (expected.category === 'current' && (!record?.grounded || !result.grounding?.length)) failures.push('missing-current-sources');
  if (expected.deviceAction && result.deviceVerified !== true) failures.push('device-effect-unverified');
  if (expected.amsterdamHour) {
    const finished = Date.parse(record?.finishedAt);
    if (!Number.isFinite(finished)) failures.push('missing-clock-measurement');
    else {
      const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', hour: '2-digit',
        hourCycle: 'h23' }).format(new Date(finished));
      if (!new RegExp('\\b' + hour + '[:.]\\d{2}\\b').test(answer)) failures.push('amsterdam-hour');
    }
  }
  return failures;
}

module.exports = { checkTurn };
