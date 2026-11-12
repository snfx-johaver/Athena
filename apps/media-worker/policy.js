'use strict';

const DEFAULT_POLICY = Object.freeze({ automatic: false, dailyLimit: 20, concurrency: 1, timeZone: 'UTC',
  weekdays: { start: '01:00', end: '07:00' }, weekend: { start: '01:00', end: '07:00' } });
const SUBTITLE_STAGES = ['extract', 'transcribe', 'clean', 'translate', 'sync'];
function validateStages(stages, operation) {
  if (stages === undefined) return undefined;
  if (operation !== 'subtitle-pipeline' || !Array.isArray(stages) || !stages.length
      || stages.some(stage => !SUBTITLE_STAGES.includes(stage)) || new Set(stages).size !== stages.length) {
    throw Object.assign(new Error('Choose unique supported stages for the single-file subtitle pipeline'), { status: 400 });
  }
  return SUBTITLE_STAGES.filter(stage => stages.includes(stage));
}
function validatePolicy(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['automatic', 'dailyLimit', 'concurrency', 'timeZone', 'weekdays', 'weekend'].includes(key))
      || typeof value.automatic !== 'boolean' || !Number.isSafeInteger(value.dailyLimit)
      || value.dailyLimit < 0 || value.dailyLimit > 500 || value.concurrency !== 1
      || typeof value.timeZone !== 'string' || value.timeZone.length > 80) {
    throw Object.assign(new Error('Choose a daily cap of 0-500 and the qualified single-processor limit'), { status: 400 });
  }
  try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).format(); }
  catch { throw Object.assign(new Error('Choose a valid IANA scheduling time zone'), { status: 400 }); }
  for (const key of ['weekdays', 'weekend']) {
    const window = value[key];
    if (!window || Object.keys(window).some(field => !['start', 'end'].includes(field))
        || ![window.start, window.end].every(time => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
      throw Object.assign(new Error('Choose valid weekday/weekend HH:MM windows'), { status: 400 });
    }
  }
  return { automatic: value.automatic, dailyLimit: value.dailyLimit, concurrency: 1, timeZone: value.timeZone,
    weekdays: { ...value.weekdays }, weekend: { ...value.weekend } };
}
module.exports = { DEFAULT_POLICY, validatePolicy, validateStages, SUBTITLE_STAGES };
