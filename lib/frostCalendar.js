'use strict';

const crypto = require('node:crypto');
const windowsZones = new Map(require('../public/vendor/cldr/windowsZones.json').supplemental.windowsZones.mapTimezones
  .filter(entry => entry.mapZone._territory === '001').map(entry => [entry.mapZone._other, entry.mapZone._type]));
const { validateCalendarConfig } = require('../public/js/frost/calendarConfig');
const { validCalendarId } = require('../integrations/openclaw/snfx-calendar/client.cjs');
const READ_TOOL = 'outlook_calendar_read';
const GOOGLE_READ_METHOD = 'snfx.calendar.google.read';
const MAX_ITEMS = 1000;
const CALENDAR_ERRORS = {
  'calendar-approval-required': 'Calendar read needs native approval. Review this agent’s calendar access in OpenClaw.',
  'google-calendar-tool-unavailable': 'Install and enable the native snfx-calendar plugin in OpenClaw to read Google Calendar. It reuses the existing gog account; no new Google sign-in is required when that connection already works.',
  'microsoft-calendar-recovery-required': 'The Microsoft calendar credential is blocked. Open OpenClaw > Plugins > Connect Microsoft 365 to OpenClaw > Accounts > Recover Microsoft access, then sign in with the same Microsoft account. Microsoft To Do uses a separate connection.',
  'microsoft-calendar-consent-required': 'Microsoft calendar permissions need renewal. Open OpenClaw > Plugins > Connect Microsoft 365 to OpenClaw and choose Renew Microsoft permissions.',
};
function calendarError(code) {
  return Object.assign(new Error(CALENDAR_ERRORS[code]), { code });
}
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 512
  && /^[A-Za-z0-9._~!$&'()*+,;=:@%-]+$/.test(value);
const text = (value, limit) => typeof value === 'string' && value.length <= limit;
const invalid = () => { throw new Error('Invalid native calendar receipt'); };

function calendarEntityId(id, provider = 'outlook', account = '') {
  return 'calendar.frost_' + crypto.createHash('sha256')
    .update(provider === 'outlook' ? id : JSON.stringify([provider, account, id])).digest('hex').slice(0, 24);
}

function projectCalendar(value, provider = 'outlook', account = '') {
  if (provider === 'google') {
    if (!validCalendarId(value?.id) || !text(value.summary, 500)
        || !['owner', 'writer', 'reader', 'freeBusyReader'].includes(value.accessRole)) invalid();
    return { id: value.id, entityId: calendarEntityId(value.id, provider, account),
      name: value.summary || 'Google calendar', canEdit: ['owner', 'writer'].includes(value.accessRole),
      color: /^#[a-f0-9]{6}$/i.test(value.backgroundColor || '') ? value.backgroundColor : null };
  }
  if (!identifier(value?.id) || !text(value.name, 500) || typeof value.canEdit !== 'boolean') invalid();
  return { id: value.id, entityId: calendarEntityId(value.id), name: value.name || 'Calendar',
    canEdit: value.canEdit, color: /^#[a-f0-9]{6}$/i.test(value.color || '') ? value.color : null };
}

function projectGoogleEvent(value) {
  if (!identifier(value?.id) || !['confirmed', 'tentative', 'cancelled'].includes(value.status)
      || !text(value.summary ?? '', 1000) || !text(value.location ?? '', 2000)
      || !text(value.description ?? '', 16000)) invalid();
  function date(item) {
    if (item?.date && /^\d{4}-\d\d-\d\d$/.test(item.date)
        && new Date(item.date + 'T00:00:00Z').toISOString().slice(0, 10) === item.date) return { date: item.date };
    if (text(item?.dateTime, 64) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(item.dateTime)
        && Number.isFinite(Date.parse(item.dateTime))) return { dateTime: new Date(item.dateTime).toISOString() };
    invalid();
  }
  const start = date(value.start), end = date(value.end);
  if (Boolean(start.date) !== Boolean(end.date)
      || Date.parse(end.date || end.dateTime) <= Date.parse(start.date || start.dateTime)) invalid();
  return { id: value.id, uid: value.id, summary: value.summary || 'Untitled event', start, end,
    location: value.location || '', description: value.description || '', status: value.status,
    sensitivity: value.visibility === 'private' ? 'private' : 'normal',
    seriesMasterId: identifier(value.recurringEventId) ? value.recurringEventId : null,
    online: Boolean(value.conferenceData || value.hangoutLink) };
}

function googleReadPage(value, operation) {
  if (value?.source !== 'google-calendar' || value.operation !== operation || !Array.isArray(value.items)
      || value.items.length > 100 || typeof value.truncated !== 'boolean'
      || Buffer.byteLength(JSON.stringify(value)) > 2 * 1024 * 1024
      || value.truncated && (!text(value.continuation, 8192) || !value.continuation)
      || !value.truncated && value.continuation !== undefined) invalid();
  return value;
}

function projectEvent(value) {
  if (!identifier(value?.id) || !text(value.subject, 1000) || typeof value.isAllDay !== 'boolean'
      || typeof value.isCancelled !== 'boolean') invalid();
  function instant(item) {
    if (!item || item.timeZone !== 'UTC' || !text(item.dateTime, 64)
        || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z?$/.test(item.dateTime)) invalid();
    const date = new Date(item.dateTime.endsWith('Z') ? item.dateTime : item.dateTime + 'Z');
    if (!Number.isFinite(date.getTime())) invalid();
    return date.toISOString();
  }
  const start = instant(value.start), end = instant(value.end);
  if (end <= start) invalid();
  function calendarDate(instant, zone) {
    if (!text(zone, 100) || !zone) invalid();
    const timeZone = windowsZones.get(zone) || zone;
    let parts;
    try { parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(instant)); }
    catch { invalid(); }
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }
  const location = value.location?.displayName ?? '';
  const description = value.body?.content ?? value.bodyPreview ?? '';
  if (!text(location, 2000) || !text(description, 16000)
      || value.body && value.body.contentType !== 'text') invalid();
  return { id: value.id, uid: value.id, summary: value.subject || 'Untitled event',
    start: value.isAllDay ? { date: calendarDate(start, value.originalStartTimeZone) } : { dateTime: start },
    end: value.isAllDay ? { date: calendarDate(end, value.originalEndTimeZone) } : { dateTime: end },
    location, description, status: value.isCancelled ? 'cancelled'
      : value.responseStatus?.response === 'tentativelyAccepted' ? 'tentative' : 'confirmed',
    sensitivity: ['private', 'confidential'].includes(value.sensitivity) ? value.sensitivity : 'normal',
    seriesMasterId: identifier(value.seriesMasterId) ? value.seriesMasterId : null,
    online: value.isOnlineMeeting === true };
}

function readPage(receipt, action) {
  if (receipt?.ok !== true || receipt.toolName !== READ_TOOL || receipt.source !== 'plugin'
      || !receipt.output || receipt.output.isError === true) invalid();
  let value = receipt.output.structuredContent;
  if (!value) {
    const blocks = receipt.output.content;
    if (!Array.isArray(blocks) || blocks.length !== 1 || blocks[0]?.type !== 'text'
        || !text(blocks[0].text, 2 * 1024 * 1024)) invalid();
    try { value = JSON.parse(blocks[0].text); } catch { invalid(); }
  }
  if (value?.ok === false) {
    if (value.code === 'credential_reauthorization_required') throw calendarError('microsoft-calendar-recovery-required');
    if (value.code === 'credential_scope_missing') throw calendarError('microsoft-calendar-consent-required');
  }
  if (value?.ok !== true || value.action !== action || !Array.isArray(value.items)
      || value.items.length > 100 || typeof value.truncated !== 'boolean'
      || Buffer.byteLength(JSON.stringify(value)) > 2 * 1024 * 1024
      || value.truncated && (!text(value.continuation, 8192) || !value.continuation)
      || !value.truncated && value.continuation !== undefined) invalid();
  return value;
}

async function readCalendarCollection(gateway, input, signal) {
  const provider = input.provider || 'outlook';
  if (provider === 'google' && !gateway.methods?.includes(GOOGLE_READ_METHOD)) throw calendarError('google-calendar-tool-unavailable');
  const action = input.operation === 'calendars' ? 'list_calendars' : 'list_events';
  const args = { action, limit: 100, ...(action === 'list_events' ? {
    ...(input.calendarId === 'me' ? {} : { calendarId: input.calendarId }), startDateTime: input.start, endDateTime: input.end,
    timeZone: 'UTC', includeBody: true, bodyContentType: 'text',
  } : {}) };
  const items = [], seen = new Set(), continuations = new Set();
  for (let page = 0; page < 10; page++) {
    signal?.throwIfAborted();
    const receipt = provider === 'google'
      ? await gateway.request(GOOGLE_READ_METHOD, { operation: input.operation, account: input.account || '',
        ...(action === 'list_events' ? { calendarId: input.calendarId, start: input.start, end: input.end } : {}),
        ...(args.continuation ? { continuation: args.continuation } : {}) }, 20000)
      : await gateway.request('tools.invoke', { name: READ_TOOL, agentId: input.agentId,
        args, conversationReadOrigin: 'direct-operator' }, 15000);
    if (receipt?.requiresApproval) {
      throw calendarError('calendar-approval-required');
    }
    signal?.throwIfAborted();
    const result = provider === 'google' ? googleReadPage(receipt, input.operation) : readPage(receipt, action);
    for (const raw of result.items) {
      const item = action === 'list_calendars' ? projectCalendar(raw, provider, input.account)
        : provider === 'google' ? projectGoogleEvent(raw) : projectEvent(raw);
      if (seen.has(item.id) || items.length >= MAX_ITEMS) invalid();
      seen.add(item.id);
      items.push(item);
    }
    if (!result.truncated) return { source: provider === 'google' ? 'openclaw-google' : 'openclaw-m365',
      provider, operation: input.operation,
      checkedAt: new Date().toISOString(), complete: true,
      ...(action === 'list_calendars' ? { calendars: items,
        ...(provider === 'outlook' ? { defaultEntityId: calendarEntityId('me') } : {}) } : {
        calendarId: input.calendarId, start: input.start, end: input.end, events: items,
      }) };
    if (continuations.has(result.continuation)) invalid();
    continuations.add(result.continuation);
    args.continuation = result.continuation;
  }
  throw new Error('Calendar range is too busy. Choose fewer days.');
}

function validateCalendarRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || !['calendars', 'events'].includes(value.operation)
      || typeof value.agentId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(value.agentId)
      || value.provider !== undefined && !['outlook', 'google'].includes(value.provider)
      || value.account !== undefined && (value.provider !== 'google' || !text(value.account, 254)
        || !/^[A-Za-z0-9._+@-]*$/.test(value.account))
      || Object.keys(value).some(key => !['operation', 'provider', 'account', 'agentId', 'calendarId', 'start', 'end'].includes(key))) {
    throw new Error('Invalid calendar request');
  }
  if (value.operation === 'calendars') {
    if (['calendarId', 'start', 'end'].some(key => value[key] !== undefined)) throw new Error('Invalid calendar request');
  } else {
    const iso = time => typeof time === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time)
      && Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === time;
    if (!(value.provider === 'google' ? validCalendarId(value.calendarId) : identifier(value.calendarId)) || !iso(value.start) || !iso(value.end)
        || Date.parse(value.end) <= Date.parse(value.start)
        || Date.parse(value.end) - Date.parse(value.start) > 93 * 86400000) {
      throw new Error('Choose a calendar and a range of up to 93 days.');
    }
  }
  return value;
}

function createCalendarRouter({ connect, enabled, onError }) {
  const router = require('express').Router();
  router.post('/', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    if (!enabled()) return res.status(403).json({ message: 'Calendar is disabled in Admin > Widgets.' });
    let input;
    try { input = validateCalendarRequest(req.body); }
    catch (error) { return res.status(400).json({ message: error.message }); }
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    const timer = setTimeout(() => controller.abort(), 25000);
    res.on('close', close);
    let gateway;
    try {
      gateway = await connect();
      controller.signal.throwIfAborted();
      if (input.provider !== 'google' && !gateway.methods.includes('tools.invoke')) throw new Error('Native calendar tool invocation unavailable');
      const result = await readCalendarCollection(gateway, input, controller.signal);
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      const code = Object.hasOwn(CALENDAR_ERRORS, error.code) ? error.code : 'native-calendar-unavailable';
      onError({ operation: input.operation, code });
      if (!res.destroyed && !res.writableEnded) res.status(503).json({
        code,
        message: CALENDAR_ERRORS[code] || (input.provider === 'google'
          ? 'Google Calendar could not be read. Check the existing gog account, Calendar access and the native snfx-calendar plugin in OpenClaw.'
          : 'Outlook could not be read. Check the Microsoft connection and this agent’s calendar access in OpenClaw.'),
      });
    } finally { clearTimeout(timer); gateway?.stop(); res.off('close', close); }
  });
  return router;
}

module.exports = { createCalendarRouter, validateCalendarRequest, validateCalendarConfig,
  readCalendarCollection, readPage, projectCalendar, projectEvent, projectGoogleEvent,
  googleReadPage, calendarEntityId };
