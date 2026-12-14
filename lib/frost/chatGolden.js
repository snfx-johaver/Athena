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
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (earlierAnswers.some(prior => normalize(prior.answer) === normalize(answer))) {
    failures.push('reused-answer');
  }
  if (expected.answerPattern && !new RegExp(expected.answerPattern, 'i').test(answer)) failures.push('answer-shape');
  if (expected.forbiddenAnswerPattern && new RegExp(expected.forbiddenAnswerPattern, 'i').test(answer)) failures.push('stale-answer');
  if (expected.category !== 'energy' && expected.tools.some(name =>
    !record?.tools?.some(tool => tool.name === name && tool.ok === true))) failures.push('unsuccessful-tool');
  if (expected.category === 'current') {
    const sources = (result.grounding || []).filter(item => {
      try { return ['http:', 'https:'].includes(new URL(item.url).protocol) && item.title?.trim() && item.content?.trim(); }
      catch { return false; }
    });
    if (!record?.grounded || !sources.length) failures.push('missing-current-sources');
    if (!sources.some(source => normalize(answer).includes(normalize(source.title))
      || normalize(answer).includes(new URL(source.url).hostname.toLowerCase()))) failures.push('unnamed-current-source');
  }
  if (expected.category === 'weather' && (!record?.grounded || !(result.grounding || []).some(item =>
    item.kind === 'weather' && item.stale === false && Number.isFinite(item.current?.temperatureC)
      && Array.isArray(item.days) && item.days.length > 0))) failures.push('missing-weather-data');
  if (expected.category === 'weather' && !/\d/.test(answer)) failures.push('missing-weather-answer');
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
