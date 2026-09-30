'use strict';

function buildClockContext(timeZone, now = new Date()) {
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
  const utc = now.toISOString();
  return {
    timeZone: canonicalZone, utc, localDate, localTime,
    message: {
      role: 'system',
      content: `Live clock for this request: ${localDate} ${localTime} ${parts.timeZoneName} (${canonicalZone}). `
        + `Server instant: ${utc}. `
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
  const english = /^(?:frost[, ]+)?(?:what(?:'s| is) (?:the )?(?:current |local )?time(?: (?:now|right now))?|what time is it(?: (?:now|right now))?|tell me (?:the )?(?:current |local )?time)[?.!]*$/i;
  const dutch = /^(?:frost[, ]+)?(?:hoe laat is het(?: nu)?|wat is de tijd)[?.!]*$/i;
  if (!english.test(text) && !dutch.test(text)) return null;
  const time = clock.localTime.slice(0, 5);
  return dutch.test(text)
    ? `Het is ${time} (${clock.timeZone}).`
    : `It is ${time} (${clock.timeZone}).`;
}

module.exports = { buildClockContext, currentTimeAnswer };
