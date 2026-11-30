'use strict';

const DEFAULT_POLICY = Object.freeze({ automatic: false, dailyLimit: null, concurrency: 1, timeZone: 'UTC',
  maxRuntimeHours: 0, stallMinutes: 60, inputReadRate: 2,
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
      || Object.keys(value).some(key => !['automatic', 'dailyLimit', 'concurrency', 'timeZone', 'weekdays', 'weekend',
        'maxRuntimeHours', 'stallMinutes', 'inputReadRate'].includes(key))
      || typeof value.automatic !== 'boolean'
      || (value.dailyLimit !== null && (!Number.isSafeInteger(value.dailyLimit) || value.dailyLimit < 0 || value.dailyLimit > 500))
      || value.concurrency !== 1
      || typeof value.timeZone !== 'string' || value.timeZone.length > 80) {
    throw Object.assign(new Error('Choose no daily cap or 0-500 starts, and the qualified single-processor limit'), { status: 400 });
  }
  // Existing persisted policies lack execution limits; their daily allowance is not reinterpreted.
  const maxRuntimeHours = value.maxRuntimeHours === undefined ? DEFAULT_POLICY.maxRuntimeHours : value.maxRuntimeHours;
  const stallMinutes = value.stallMinutes === undefined ? DEFAULT_POLICY.stallMinutes : value.stallMinutes;
  const inputReadRate = value.inputReadRate === undefined ? DEFAULT_POLICY.inputReadRate : value.inputReadRate;
  if (![2, 4].includes(inputReadRate)) throw Object.assign(new Error('Choose bounded 2x or 4x Media input pacing'), { status: 400 });
  if (!Number.isSafeInteger(maxRuntimeHours) || maxRuntimeHours < 0 || maxRuntimeHours > 168
      || !Number.isSafeInteger(stallMinutes) || stallMinutes < 1 || stallMinutes > 1440) {
    throw Object.assign(new Error('Choose a runtime of 0-168 hours (0: no deadline) and a stall interval of 1-1440 minutes'), { status: 400 });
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
    maxRuntimeHours, stallMinutes, inputReadRate,
    weekdays: { ...value.weekdays }, weekend: { ...value.weekend } };
}
module.exports = { DEFAULT_POLICY, validatePolicy, validateStages, SUBTITLE_STAGES };
