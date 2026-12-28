'use strict';

const { formatWakeDateTime, normalizeWakeSpeech } = require('../public/js/frost/wakeProfiles');

const DAY = 86400000;
const spoken = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
const shortSubject = value => spoken(value).split(/\s+/).slice(0, 4).join(' ');

function createWakeCommunicationBrief({ accounts, mail, calendar, todo, enabled = () => true,
  now = Date.now, onError = details => console.warn('[WAKE] Communication briefing unavailable:', details) }) {
  return async function readBrief(signal, selection = { calendar: true, mail: true, openLoops: true }) {
    const checkedAt = new Date(now()).toISOString();
    const start = checkedAt, end = new Date(Date.parse(start) + 7 * DAY).toISOString();
    let connected;
    const getConnected = () => connected ||= Promise.resolve().then(async () => {
      if (!enabled()) throw new Error('communication-disabled');
      const entries = await accounts.list();
      if (!Array.isArray(entries)) throw new Error('invalid-communication-accounts');
      return entries;
    });
    const selected = async capability => {
      const entries = (await getConnected()).filter(account => account.capabilities?.includes(capability));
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
          const result = await mail.execute({ operation: 'list', accountId: account.id, unread: true }, { signal });
          if (!Array.isArray(result.messages)) throw new Error('invalid-mail-brief');
          messages.push(...result.messages);
          more ||= Boolean(result.nextCursor);
        }
        messages.sort((left, right) => (Date.parse(right.date) || 0) - (Date.parse(left.date) || 0));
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
      if (!selection[name]) {
        sources[name] = { available: false, disabled: true };
        return;
      }
      try { sources[name] = await read(); }
      catch {
        onError({ source: name, code: 'wake-communication-source-unavailable' });
        sources[name] = { available: false };
      }
    }));
    const items = [];
    if (sources.calendar.available && sources.calendar.upcoming.length) {
      const next = sources.calendar.upcoming[0];
      const when = formatWakeDateTime(next.start, Date.parse(checkedAt));
      const title = shortSubject(next.title) || 'an event';
      items.push(`${title}${when ? ' is ' + when : ' is your next calendar item'}.`);
    }
    if (sources.mail.available && sources.mail.sampledMessages > 0) {
      const count = sources.mail.sampledMessages;
      const subject = shortSubject(sources.mail.subjects[0]);
      items.push(`You have ${sources.mail.more ? 'at least ' : ''}${count} unread ${count === 1 ? 'email' : 'emails'}`
        + (subject ? `, latest ${subject}.` : '.'));
    }
    if (sources.openLoops.available && sources.openLoops.count > 0) {
      items.push(`${sources.openLoops.count} open ${sources.openLoops.count === 1 ? 'task' : 'tasks'}.`);
    }
    const naturalItems = items.map(item => normalizeWakeSpeech(item, Date.parse(checkedAt)));
    return { source: 'athena-wake-communication', checkedAt, sources, items: naturalItems,
      text: naturalItems.join(' ') };
  };
}

module.exports = { createWakeCommunicationBrief };
