'use strict';

const { simpleCommandKind } = require('../public/js/frost/persona');

function buildClockContext(timeZone, now = new Date(), timeFormat = '24') {
  if (!['12', '24'].includes(timeFormat)) throw new RangeError('Invalid clock format');
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError('Clock instant must be a valid Date');
  }
  const zone = timeZone === undefined ? 'UTC' : timeZone;
  if (typeof zone !== 'string' || !zone.trim() || zone.length > 100) {
    throw new RangeError('Invalid clock time zone');
  }
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      timeZoneName: 'longOffset',
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new RangeError('Invalid clock time zone');
  }
  const parts = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
  const canonicalZone = formatter.resolvedOptions().timeZone;
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  const localTime = `${parts.hour}:${parts.minute}:${parts.second}`;
  const displayTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: canonicalZone, hour: '2-digit', minute: '2-digit',
    hourCycle: timeFormat === '12' ? 'h12' : 'h23',
  }).format(now).replace(/\b(am|pm)\b/gi, part => part.toUpperCase());
  const utc = now.toISOString();
  return {
    timeZone: canonicalZone, utc, localDate, localTime, displayTime,
    message: {
      role: 'system',
      content: `Live clock for this request: ${localDate} ${localTime} ${parts.timeZoneName} (${canonicalZone}). `
        + `Server instant: ${utc}. `
        + `Site clock display: ${displayTime} (${timeFormat}-hour). `
        + (timeZone === undefined ? 'Browser time zone was not supplied; this is UTC, not an inferred local time. ' : '')
        + 'Use this fresh clock for current date/time questions, not examples, earlier chat replies or retrieved documents. '
        + 'This clock does not establish calendar events or other live service state.',
    },
  };
}

function currentTimeAnswer(messages, clock) {
  if (!Array.isArray(messages)) throw new TypeError('Clock messages must be an array');
  const query = [...messages].reverse().find(message => message?.role === 'user')?.content;
  if (typeof query !== 'string') return null;
  const text = query.trim().replace(/[’]/g, "'");
  const dutch = /^(?:frost[, ]+)?(?:hoe laat is het(?: nu)?|wat is de tijd)[?.!]*$/i;
  if (simpleCommandKind(text) !== 'time') return null;
  const time = clock.displayTime;
  return dutch.test(text)
    ? `Het is ${time} (${clock.timeZone}).`
    : `It is ${time} (${clock.timeZone}).`;
}

module.exports = { buildClockContext, currentTimeAnswer };
