'use strict';

const { simpleCommandKind } = require('../public/js/frost/persona');
const { normalizeTranscript } = require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs');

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

function clockQueryKind(query) {
  if (typeof query !== 'string') return null;
  const text = normalizeTranscript(query, { removeFillers: true }).replace(/[’]/g, "'")
    .replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const dutch = /^(?:frost[, ]+)?(?:hoe laat is het(?: nu)?|wat is de tijd)[?.!]*$/i;
  const dateNl = /^(?:frost[, ]+)?(?:wat is de datum(?: vandaag)?|welke datum is het(?: vandaag)?|welke dag is het(?: vandaag)?)[?.!]*$/i;
  const dateEn = /^(?:frost[, ]+)?(?:what(?:'s| is) (?:the date|today's date|the date today)|what day is it(?: today)?)[?.!]*$/i;
  if (dateNl.test(text)) return 'date-nl';
  if (dateEn.test(text)) return 'date-en';
  if (simpleCommandKind(text) !== 'time' && !/^(?:frost[, ]+)?current time[?.!]*$/i.test(text)) return null;
  return dutch.test(text) ? 'time-nl' : 'time-en';
}

function currentTimeAnswer(messages, clock) {
  if (!Array.isArray(messages)) throw new TypeError('Clock messages must be an array');
  const query = [...messages].reverse().find(message => message?.role === 'user')?.content;
  const kind = clockQueryKind(query);
  if (!kind) return null;
  if (kind.startsWith('date-')) {
    const formatted = new Intl.DateTimeFormat(kind === 'date-nl' ? 'nl-NL' : 'en-GB', {
      timeZone: clock.timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    }).format(new Date(clock.utc));
    return kind === 'date-nl' ? `Het is ${formatted} (${clock.timeZone}).` : `It is ${formatted} (${clock.timeZone}).`;
  }
  const time = clock.displayTime;
  return kind === 'time-nl'
    ? `Het is ${time} (${clock.timeZone}).`
    : `It is ${time} (${clock.timeZone}).`;
}

function createClockFastPath({ settings, now = () => new Date() }) {
  return query => {
    if (!clockQueryKind(query)) return null;
    const { siteTimeZone, siteTimeFormat } = require('../public/utils/siteTime').resolve(settings());
    return { text: currentTimeAnswer([{ role: 'user', content: query }],
      buildClockContext(siteTimeZone, now(), siteTimeFormat)) };
  };
}

module.exports = { buildClockContext, clockQueryKind, currentTimeAnswer, createClockFastPath };
