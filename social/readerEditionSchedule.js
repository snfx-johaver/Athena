'use strict';

const siteTime = require('../public/utils/siteTime');

function dueEdition(now, timezone, options, state) {
  const { siteTimeZone } = siteTime.resolve({ siteTimeZone: timezone });
  const parts = siteTime.parts(now, siteTimeZone);
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const hour = Number(parts.hour);
  if (hour < 6) return null;
  if (!state.hasMorning) {
    const saturday = new Date(`${date}T12:00:00Z`).getUTCDay() === 6;
    return { date, kind: options.weekend && saturday ? 'weekend' : 'morning' };
  }
  if (hour >= 17 && options.evening && !state.hasEvening && state.newCount >= 3) {
    return { date, kind: 'evening' };
  }
  return null;
}

module.exports = { dueEdition };
