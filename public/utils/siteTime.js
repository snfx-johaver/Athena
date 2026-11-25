(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.SNFXTime = api;
    api.ready = fetch('/api/settings/public', { cache: 'no-store' }).then(response => {
      if (!response.ok) throw new Error(`Could not load site time settings (${response.status})`);
      return response.json();
    }).then(settings => {
      api.configure(settings);
      root.dispatchEvent(new CustomEvent('snfx:time-settings'));
      return settings;
    });
    api.ready.catch(error => console.error('[Site time]', error));
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  let preferences = { siteTimeZone: 'UTC', siteTimeFormat: '24' };
  const cache = new Map();
  function resolve(settings = {}) {
    const zone = settings.siteTimeZone === undefined ? 'UTC' : settings.siteTimeZone;
    const format = settings.siteTimeFormat === undefined ? '24' : settings.siteTimeFormat;
    if (typeof zone !== 'string' || !zone || zone.length > 100 || /^[+-]/.test(zone)) {
      throw new RangeError('Site timezone must be a valid IANA timezone');
    }
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); }
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new RangeError('Site timezone must be a valid IANA timezone');
    }
    if (!['12', '24'].includes(format)) throw new RangeError('Site clock format must be 12 or 24');
    return { siteTimeZone: zone, siteTimeFormat: format };
  }
  function configure(settings) {
    preferences = resolve(settings);
    cache.clear();
    return { ...preferences };
  }
  function formatter(locale, options) {
    const key = JSON.stringify([locale, options]);
    if (!cache.has(key)) {
      if (cache.size >= 100) cache.clear();
      cache.set(key, new Intl.DateTimeFormat(locale, options));
    }
    return cache.get(key);
  }
  function instant(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) throw new RangeError('Time must be a valid instant');
    return date;
  }
  function format(value, options = {}, locale) {
    const hasTime = options.hour !== undefined || options.timeStyle !== undefined;
    const resolved = { ...options, timeZone: preferences.siteTimeZone };
    if (hasTime) {
      delete resolved.hour12;
      resolved.hourCycle = preferences.siteTimeFormat === '12' ? 'h12' : 'h23';
    }
    // A calendar date is not an instant and must never shift to another day.
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      resolved.timeZone = 'UTC';
      value += 'T12:00:00Z';
    }
    return formatter(locale, resolved).format(instant(value)).replace(/\b(am|pm)\b/gi, part => part.toUpperCase());
  }
  function date(value, options = { year: 'numeric', month: 'numeric', day: 'numeric' }, locale) {
    return format(value, options, locale);
  }
  function time(value, options = { hour: '2-digit', minute: '2-digit', second: '2-digit' }, locale) {
    return format(value, options, locale || 'en-GB');
  }
  function dateTime(value, options = {
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }, locale) {
    return format(value, options, locale);
  }
  function parts(value, zone = preferences.siteTimeZone) {
    return Object.fromEntries(formatter('en-GB-u-ca-gregory-nu-latn', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(instant(value)).filter(part => part.type !== 'literal')
      .map(part => [part.type, part.value]));
  }
  function dateInput(value) {
    const p = parts(value);
    return `${p.year}-${p.month}-${p.day}`;
  }
  function timeInput(value) {
    const p = parts(value);
    return `${p.hour}:${p.minute}`;
  }
  function clockInput(value) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new RangeError('Enter a valid clock time');
    if (preferences.siteTimeFormat === '24') return value;
    const hour = Number(value.slice(0, 2));
    return `${hour % 12 || 12}:${value.slice(3)} ${hour < 12 ? 'AM' : 'PM'}`;
  }
  function parseClockInput(value) {
    const text = String(value).trim();
    if (preferences.siteTimeFormat === '24' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text)) return text;
    const match = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)$/i.exec(text);
    if (!match) throw new RangeError(preferences.siteTimeFormat === '12'
      ? 'Enter a time with AM or PM, for example 2:30 PM' : 'Enter a 24-hour time, for example 14:30');
    const hour = Number(match[1]) % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
    return `${String(hour).padStart(2, '0')}:${match[2]}`;
  }
  function fromWallTime(date, time = '09:00', zone = preferences.siteTimeZone) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}(?::\d{2})?$/.test(time)) {
      throw new RangeError('Enter a valid date and time');
    }
    const wall = `${date}T${time.length === 5 ? time + ':00' : time}`;
    const target = Date.parse(wall + 'Z');
    if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 19) !== wall) {
      throw new RangeError('Enter a valid date and time');
    }
    // Sample both sides of timezone transitions; accept only exact inverses.
    // Gaps and repeated hours cannot silently become a different appointment.
    const offsets = new Set();
    for (let hours = -36; hours <= 36; hours += 6) {
      const sample = target + hours * 3600000;
      const p = parts(sample, zone);
      offsets.add(Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - sample);
    }
    const matches = [];
    for (const offset of offsets) {
      const candidate = new Date(target - offset);
      const p = parts(candidate, zone);
      if (`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}` === wall) matches.push(candidate);
    }
    if (matches.length !== 1) {
      throw new RangeError(matches.length
        ? 'This time occurs twice during a timezone change. Choose an unambiguous time.'
        : 'This time does not exist during a timezone change. Choose another time.');
    }
    return matches[0];
  }
  function dayAfter(value, days) {
    const day = new Date(dateInput(value) + 'T12:00:00Z');
    day.setUTCDate(day.getUTCDate() + days);
    return day.toISOString().slice(0, 10);
  }
  return { resolve, configure, format, date, time, dateTime, parts, dateInput, timeInput,
    clockInput, parseClockInput, fromWallTime, dayAfter,
    get preferences() { return { ...preferences }; } };
});
