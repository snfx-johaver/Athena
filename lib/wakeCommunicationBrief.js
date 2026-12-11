'use strict';

const DAY = 86400000;
const spoken = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);

function createWakeCommunicationBrief({ accounts, mail, calendar, todo, enabled = () => true,
  now = Date.now, onError = details => console.warn('[WAKE] Communication briefing unavailable:', details) }) {
  return async function readBrief(signal) {
    const checkedAt = new Date(now()).toISOString();
    const start = checkedAt, end = new Date(Date.parse(start) + 7 * DAY).toISOString();
    const connected = Promise.resolve().then(async () => {
      if (!enabled()) throw new Error('communication-disabled');
      const entries = await accounts.list();
      if (!Array.isArray(entries)) throw new Error('invalid-communication-accounts');
      return entries;
    });
    const selected = async capability => {
      const entries = (await connected).filter(account => account.capabilities?.includes(capability));
      if (!entries.length) throw new Error('communication-source-not-configured');
      signal?.throwIfAborted();
      return entries;
    };
    const reads = {
      async mail() {
        const entries = await selected('mail');
        const messages = [];
        let more = false;
        for (const account of entries) {
          const result = await mail.execute({ operation: 'list', accountId: account.id }, { signal });
          if (!Array.isArray(result.messages)) throw new Error('invalid-mail-brief');
          messages.push(...result.messages);
          more ||= Boolean(result.nextCursor);
        }
        return { available: true, accountCount: entries.length, sampledMessages: messages.length, more,
          subjects: messages.slice(0, 2).map(message => spoken(message.subject)).filter(Boolean) };
      },
      async calendar() {
        const entries = await selected('calendar');
        const events = [];
        let calendarCount = 0;
        for (const account of entries) {
          const calendars = await calendar.execute({ operation: 'calendars', accountId: account.id }, signal);
          if (!Array.isArray(calendars.calendars) || calendars.complete !== true) throw new Error('incomplete-calendar-brief');
          for (const item of calendars.calendars) {
            const result = await calendar.execute({ operation: 'events', accountId: account.id,
              calendarId: item.id, start, end }, signal);
            if (!Array.isArray(result.events) || result.complete !== true) throw new Error('incomplete-calendar-brief');
            events.push(...result.events.filter(event => event.status !== 'cancelled'));
            calendarCount++;
          }
        }
        events.sort((left, right) => Date.parse(left.start?.dateTime || left.start?.date)
          - Date.parse(right.start?.dateTime || right.start?.date));
        return { available: true, accountCount: entries.length, calendarCount, eventCount: events.length, start, end,
          upcoming: events.slice(0, 2).map(event => ({ title: spoken(event.summary),
            start: event.start?.dateTime || event.start?.date })) };
      },
      async openLoops() {
        const entries = await selected('todo');
        let count = 0, listCount = 0;
        for (const account of entries) {
          const result = await todo.countIncomplete(account.id, signal);
          if (result.complete !== true || !Number.isSafeInteger(result.count) || result.count < 0
              || !Number.isSafeInteger(result.listCount) || result.listCount < 0) throw new Error('invalid-open-loop-count');
          count += result.count;
          listCount += result.listCount;
        }
        return { available: true, accountCount: entries.length, listCount, count };
      },
    };
    const sources = {};
    await Promise.all(Object.entries(reads).map(async ([name, read]) => {
      try { sources[name] = await read(); }
      catch {
        onError({ source: name, code: 'wake-communication-source-unavailable' });
        sources[name] = { available: false };
      }
    }));
    const mailText = sources.mail.available
      ? `Mail: ${sources.mail.sampledMessages} recent messages sampled across ${sources.mail.accountCount} connected accounts.`
        + (sources.mail.subjects.length ? ` Sample subjects: ${sources.mail.subjects.join('; ')}.` : '')
      : 'Mail unavailable.';
    const calendarText = sources.calendar.available
      ? `Calendar: ${sources.calendar.eventCount} events in the next seven days across ${sources.calendar.calendarCount} calendars.`
        + (sources.calendar.upcoming.length ? ' Next: ' + sources.calendar.upcoming
          .map(event => `${event.title}, ${event.start}`).join('; ') + '.' : '')
      : 'Calendar unavailable.';
    const loopText = sources.openLoops.available
      ? `Open loops: ${sources.openLoops.count} incomplete Microsoft To Do tasks across ${sources.openLoops.listCount} lists.`
      : 'Open-loop count unavailable.';
    return { source: 'athena-wake-communication', checkedAt, sources,
      text: [mailText, calendarText, loopText].join(' ') };
  };
}

module.exports = { createWakeCommunicationBrief };
