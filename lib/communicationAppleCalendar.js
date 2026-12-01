'use strict';

const { XMLParser, XMLValidator } = require('fast-xml-parser');
const crypto = require('node:crypto');
const { calendarEntityId } = require('./frostCalendar');
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 500;
const many = value => value === undefined ? [] : Array.isArray(value) ? value : [value];
const escape = value => String(value).replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
const parser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, processEntities: true,
  isArray: name => ['response', 'propstat', 'comp'].includes(name), parseTagValue: false });

function icloudUrl(value, base = 'https://caldav.icloud.com/') {
  let url;
  try { url = new URL(value, base); } catch { fail(502, 'invalid-icloud-calendar-url'); }
  if (url.protocol !== 'https:' || !/(^|\.)icloud\.com$/.test(url.hostname)
      || url.port || url.username || url.password || url.search || url.hash
      || url.href.length > 4096) fail(502, 'invalid-icloud-calendar-url');
  return url.href;
}

function parseMultistatus(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > MAX_BYTES || /<!DOCTYPE|<!ENTITY/i.test(raw)
      || XMLValidator.validate(raw) !== true) fail(502, 'invalid-icloud-calendar-response');
  const parsed = parser.parse(raw);
  if (!Object.hasOwn(parsed, 'multistatus')) fail(502, 'invalid-icloud-calendar-response');
  const responses = many(parsed.multistatus?.response);
  if (responses.length > 1000) fail(502, 'icloud-calendar-response-too-large');
  return responses.map(response => {
    if (typeof response.href !== 'string') fail(502, 'invalid-icloud-calendar-response');
    let prop = {};
    for (const result of many(response.propstat)) {
      if (typeof result.status !== 'string') fail(502, 'invalid-icloud-calendar-response');
      if (/^HTTP\/[\d.]+ 200(?: |$)/.test(result.status)) prop = { ...prop, ...result.prop };
      else if (!/^HTTP\/[\d.]+ 404(?: |$)/.test(result.status)) fail(502, 'icloud-calendar-partial-response');
    }
    if (response.status && !/^HTTP\/[\d.]+ 200(?: |$)/.test(response.status)) fail(502, 'icloud-calendar-partial-response');
    return { href: response.href, prop };
  });
}

function validateCalendarRequest(input) {
  const iso = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === (value.length === 20 ? value.replace(/Z$/, '.000Z') : value);
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['operation', 'calendarId', 'start', 'end'].includes(key))
      || !['calendars', 'events'].includes(input.operation)) fail(400, 'invalid-apple-calendar-request');
  if (input.operation === 'calendars') {
    if (['calendarId', 'start', 'end'].some(key => input[key] !== undefined)) fail(400, 'invalid-apple-calendar-request');
  } else if (typeof input.calendarId !== 'string' || input.calendarId.length > 4096 || !iso(input.start) || !iso(input.end)
      || Date.parse(input.end) <= Date.parse(input.start)
      || Date.parse(input.end) - Date.parse(input.start) > 93 * 86400000) fail(400, 'invalid-apple-calendar-request');
  return input;
}

function validateExecution(input) {
  if (['calendars', 'events'].includes(input?.operation)) return validateCalendarRequest(input);
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || !['event', 'create', 'update', 'delete'].includes(input.operation)
      || Object.keys(input).some(key => !['operation', 'calendarId', 'eventId', 'event', 'revision', 'confirmed'].includes(key))
      || typeof input.calendarId !== 'string' || input.calendarId.length > 4096) fail(400, 'invalid-apple-calendar-request');
  if (input.operation !== 'create' && !/^[a-f0-9]{64}$/.test(input.eventId || '')) fail(400, 'reload-apple-calendar-event-selection');
  if (input.operation !== 'event' && input.confirmed !== true) fail(400, 'confirm-exact-apple-calendar-change');
  if (['update', 'delete'].includes(input.operation) && !/^[a-f0-9]{64}$/.test(input.revision || '')) {
    fail(400, 'apple-calendar-revision-required');
  }
  if (['create', 'update'].includes(input.operation)) {
    const event = input.event;
    const text = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
    if (!event || !text(event.summary, 1000) || !event.summary.trim()
        || !text(event.description || '', 16000) || !text(event.location || '', 2000)
        || Object.keys(event).some(key => !['summary', 'description', 'location', 'start', 'end'].includes(key))) {
      fail(400, 'invalid-apple-calendar-event');
    }
    for (const field of ['start', 'end']) {
      const value = event[field];
      if (!value || Object.keys(value).length !== 1) fail(400, 'invalid-apple-calendar-time');
      if (value.date) {
        if (!/^\d{4}-\d\d-\d\d$/.test(value.date) || !Number.isFinite(Date.parse(value.date))
            || new Date(value.date).toISOString().slice(0, 10) !== value.date) fail(400, 'invalid-apple-calendar-time');
      } else if (typeof value.dateTime !== 'string'
          || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value.dateTime)
          || !Number.isFinite(Date.parse(value.dateTime)) || new Date(value.dateTime).getUTCMilliseconds() !== 0) {
        fail(400, 'invalid-apple-calendar-time');
      }
    }
    if (Boolean(event.start.date) !== Boolean(event.end.date)
        || Date.parse(event.end.date || event.end.dateTime) <= Date.parse(event.start.date || event.start.dateTime)) {
      fail(400, 'invalid-apple-calendar-time-range');
    }
  }
  return input;
}

function operationInput(accountId, input) {
  if (!input || input.accountId !== undefined && input.accountId !== accountId
      || input.provider !== undefined && input.provider !== 'apple') fail(400, 'invalid-apple-calendar-account-context');
  const result = { ...input };
  delete result.accountId;
  delete result.provider;
  return result;
}

function timeMillis(time) {
  if (!time) fail(502, 'invalid-icloud-icalendar');
  if (time.isDate) return Date.parse(time.toString() + 'T00:00:00.000Z');
  if (time.zone?.tzid === 'floating') fail(502, 'icloud-floating-timezone-unsupported');
  return time.toJSDate().getTime();
}

function componentEvent(event, occurrence) {
  const component = occurrence?.item?.component || event.component;
  if (component.getFirstPropertyValue('status') === 'CANCELLED') return null;
  const first = occurrence?.startDate || event.startDate;
  const last = occurrence?.endDate || event.endDate;
  const from = timeMillis(first), to = timeMillis(last);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) fail(502, 'invalid-icloud-icalendar');
  const recurrence = occurrence?.recurrenceId || component.getFirstPropertyValue('recurrence-id');
  const instant = time => time.isDate ? { date: time.toString() } : { dateTime: new Date(timeMillis(time)).toISOString() };
  const uid = event.uid;
  return { id: crypto.createHash('sha256').update(uid + ':' + (recurrence || first).toString()).digest('hex'),
    uid, iCalUID: uid, summary: String(component.getFirstPropertyValue('summary') || '').slice(0, 1000),
    description: String(component.getFirstPropertyValue('description') || '').slice(0, 16000),
    location: String(component.getFirstPropertyValue('location') || '').slice(0, 2000),
    start: instant(first), end: instant(last), status: 'confirmed', provider: 'apple',
    sensitivity: ['PRIVATE', 'CONFIDENTIAL'].includes(component.getFirstPropertyValue('class'))
      ? component.getFirstPropertyValue('class').toLowerCase() : 'normal',
    online: false, seriesMasterId: recurrence ? uid : null,
    ...(recurrence ? { recurrenceId: recurrence.toString(), mutationScope: 'occurrence' } : {}) };
}

function projectEvents(calendarData, start, end, ICAL, budget = { remaining: 20000 }) {
  let root;
  try { root = new ICAL.Component(ICAL.parse(calendarData)); } catch { fail(502, 'invalid-icloud-icalendar'); }
  if (root.name !== 'vcalendar') fail(502, 'invalid-icloud-icalendar');
  // ICAL resolves VTIMEZONE through the enclosing component, without a global registry.
  const components = root.getAllSubcomponents('vevent');
  if (components.length > 1000) fail(502, 'icloud-calendar-response-too-large');
  const groups = new Map();
  for (const component of components) {
    const uid = component.getFirstPropertyValue('uid');
    if (typeof uid !== 'string' || !uid || uid.length > 1024) fail(502, 'invalid-icloud-icalendar');
    if (!groups.has(uid)) groups.set(uid, []);
    groups.get(uid).push(component);
  }
  const items = [];
  let truncated = false;
  function push(event, occurrence) {
    const item = componentEvent(event, occurrence);
    if (!item) return;
    const from = Date.parse(item.start.date || item.start.dateTime), to = Date.parse(item.end.date || item.end.dateTime);
    if (from >= end || to <= start && to !== from || from === to && from < start) return;
    if (items.length >= MAX_EVENTS) { truncated = true; return; }
    if (!items.some(existing => existing.id === item.id)) items.push(item);
  }
  for (const components of groups.values()) {
    const master = components.find(component => !component.hasProperty('recurrence-id'));
    if (!master) {
      for (const component of components) push(new ICAL.Event(component));
      continue;
    }
    const exceptions = components.filter(component => component !== master);
    const event = new ICAL.Event(master, { exceptions });
    if (!event.isRecurring()) { push(event); continue; }
    const iterator = event.iterator();
    const shifts = exceptions.filter(component => component.getFirstProperty('recurrence-id')?.getParameter('range'))
      .map(component => timeMillis(component.getFirstPropertyValue('recurrence-id')) - timeMillis(component.getFirstPropertyValue('dtstart')));
    const iterationEnd = end + Math.max(0, ...shifts) + (shifts.length ? 2 * 86400000 : 0);
    let count = 0, occurrence;
    while ((occurrence = iterator.next())) {
      if (++count > 10000 || --budget.remaining < 0) { truncated = true; break; }
      const details = event.getOccurrenceDetails(occurrence);
      if (timeMillis(occurrence) >= iterationEnd) break;
      push(event, details);
      if (truncated) break;
    }
    for (const component of exceptions) {
      const exception = new ICAL.Event(component);
      push(event, { item: exception, startDate: exception.startDate, endDate: exception.endDate, recurrenceId: exception.recurrenceId });
    }
    if (truncated) break;
  }
  return { items, truncated };
}

function createAppleCalendarClient({ accounts, fetchImpl = global.fetch, ical, now = Date.now } = {}) {
  if (!accounts?.withAccount) throw new TypeError('Apple Calendar requires the shared Athena account hub');
  const selections = new Map(), writes = new Map();
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  const strongEtag = value => typeof value === 'string' && /^"[\x21\x23-\x7e]{1,250}"$/.test(value);
  const revision = (href, etag, raw = '') => hash(href + '\0' + (strongEtag(etag) ? etag : raw));
  const selectionKey = (accountId, calendarId, eventId) => JSON.stringify([accountId, calendarId, eventId]);
  function remember(accountId, calendar, resource, item) {
    const id = hash(resource.url + '\0' + item.iCalUID + '\0' + (item.recurrenceId || 'single'));
    const result = { ...item, id, revision: revision(resource.url, resource.etag, resource.raw),
      canEdit: calendar.canEdit && strongEtag(resource.etag) && resource.writable !== false };
    const key = selectionKey(accountId, calendar.id, id);
    selections.delete(key);
    selections.set(key, { href: resource.url, uid: item.iCalUID, recurrenceId: item.recurrenceId,
      expires: now() + 20 * 60000 });
    while (selections.size > 5000) selections.delete(selections.keys().next().value);
    return result;
  }
  function resourceState(resource, selection, ICAL) {
    let root;
    try { root = new ICAL.Component(ICAL.parse(resource.raw)); } catch { fail(502, 'invalid-icloud-icalendar'); }
    const components = root.getAllSubcomponents('vevent');
    if (root.name !== 'vcalendar' || !components.length || components.length > 1000
        || components.some(component => component.getFirstPropertyValue('uid') !== selection.uid)) fail(502, 'invalid-icloud-event-resource');
    const masters = components.filter(component => !component.hasProperty('recurrence-id'));
    if (masters.length > 1) fail(502, 'ambiguous-icloud-event-resource');
    const master = masters[0];
    const hasRange = components.some(component => component.getFirstProperty('recurrence-id')?.getParameter('range'));
    let event, occurrence, recurrenceTime;
    if (selection.recurrenceId && master) {
      event = new ICAL.Event(master, { strictExceptions: true, exceptions: components.filter(component => component !== master) });
      recurrenceTime = ICAL.Time.fromString(selection.recurrenceId, master.getFirstProperty('dtstart'));
      const iterator = event.iterator();
      let found = false;
      for (let count = 0; count <= 20000; count++) {
        const next = iterator.next();
        if (!next || next.compare(recurrenceTime) > 0) break;
        if (next.compare(recurrenceTime) === 0) { occurrence = event.getOccurrenceDetails(next); found = true; break; }
        if (count === 20000) fail(413, 'icloud-calendar-recurrence-limit');
      }
      if (!found) return { root, components, master, item: null, hasRange };
    } else {
      const component = selection.recurrenceId ? components.find(item =>
        item.getFirstPropertyValue('recurrence-id')?.toString() === selection.recurrenceId) : master;
      if (!component) return { root, components, master, item: null, hasRange };
      event = new ICAL.Event(component);
      if (!selection.recurrenceId && event.isRecurring()) fail(409, 'icloud-event-recurrence-changed-reload-required');
    }
    return { root, components, master, event, occurrence, recurrenceTime,
      item: componentEvent(event, occurrence), hasRange };
  }
  function changeFields(component, event, ICAL, sequence) {
    for (const key of ['dtstart', 'dtend', 'duration']) component.removeAllProperties(key);
    for (const field of ['start', 'end']) {
      const value = event[field];
      component.addPropertyWithValue(field === 'start' ? 'dtstart' : 'dtend', value.date
        ? ICAL.Time.fromString(value.date) : ICAL.Time.fromJSDate(new Date(value.dateTime), true));
    }
    if ((component.getFirstPropertyValue('description') || '') !== (event.description || '')) component.removeAllProperties('x-alt-desc');
    if ((component.getFirstPropertyValue('location') || '') !== (event.location || '')) component.removeAllProperties('x-apple-structured-location');
    component.updatePropertyWithValue('summary', event.summary);
    component.updatePropertyWithValue('description', event.description || '');
    component.updatePropertyWithValue('location', event.location || '');
    component.updatePropertyWithValue('sequence', sequence);
    component.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(now()), true));
  }
  function addRecurrenceProperty(component, name, time, ICAL) {
    const property = new ICAL.Property(name);
    property.setValue(time.clone());
    if (!time.isDate && !['UTC', 'floating'].includes(time.zone.tzid)) property.setParameter('tzid', time.zone.tzid);
    component.addProperty(property);
  }
  function matchesWanted(actual, wanted) {
    const normalize = value => String(value || '').replace(/\r\n/g, '\n');
    return actual && actual.summary === wanted.summary && normalize(actual.description) === normalize(wanted.description)
      && normalize(actual.location) === normalize(wanted.location) && Boolean(actual.start.date) === Boolean(wanted.start.date)
      && ['start', 'end'].every(key => Date.parse(actual[key].date || actual[key].dateTime)
        === Date.parse(wanted[key].date || wanted[key].dateTime));
  }
  async function mutateOrDetail(accountId, input, calendar, request, ICAL, signal, assertCurrent) {
    const output = { source: 'apple-calendar', operation: input.operation };
    if (input.operation !== 'event' && !calendar.canEdit) fail(403, 'icloud-calendar-write-privileges-required');
    const get = async (href, allowMissing = false) => {
      const resource = await request(href, 'GET', undefined, undefined, { raw: true, allowMissing });
      if (resource && resource.url !== href) fail(409, 'icloud-event-resource-moved-reload-required');
      return resource;
    };
    const save = async (url, raw, etag, creating = false) => {
      if (Buffer.byteLength(raw) > MAX_BYTES) fail(413, 'icloud-calendar-resource-too-large');
      signal?.throwIfAborted(); assertCurrent();
      await request(url, 'PUT', raw, undefined, { raw: true, write: true,
        headers: { 'Content-Type': 'text/calendar; charset=utf-8', ...(creating ? { 'If-None-Match': '*' } : { 'If-Match': etag }) } });
      let resource;
      try { resource = await get(url); }
      catch { fail(502, 'icloud-calendar-write-readback-unavailable-inspect-provider-before-retry'); }
      if (!resource) fail(502, 'icloud-calendar-write-readback-missing-inspect-provider-before-retry');
      return resource;
    };
    if (input.operation === 'create') {
      const id = crypto.randomUUID();
      const uid = id + '@athena';
      const href = icloudUrl(id + '.ics', calendar.id.endsWith('/') ? calendar.id : calendar.id + '/');
      const root = new ICAL.Component('vcalendar');
      root.updatePropertyWithValue('version', '2.0');
      root.updatePropertyWithValue('prodid', '-//Athena//Personal Calendar//EN');
      const component = new ICAL.Component('vevent');
      component.updatePropertyWithValue('uid', uid);
      changeFields(component, input.event, ICAL, 0);
      root.addSubcomponent(component);
      const resource = await save(href, root.toString(), null, true);
      const state = resourceState(resource, { uid }, ICAL);
      if (!matchesWanted(state.item, input.event)) fail(502, 'icloud-calendar-write-readback-mismatch-inspect-provider-before-retry');
      return { ...output, event: remember(accountId, calendar, resource, state.item), verified: true };
    }
    const selected = selections.get(selectionKey(accountId, calendar.id, input.eventId));
    if (!selected || selected.expires < now()) fail(409, 'reload-apple-calendar-event-selection');
    const resource = await get(selected.href, true);
    if (!resource) fail(404, 'icloud-calendar-event-not-found');
    const state = resourceState(resource, selected, ICAL);
    if (!state.item) fail(404, 'icloud-calendar-event-not-found');
    resource.writable = !state.hasRange;
    if (input.operation === 'event') return { ...output, event: remember(accountId, calendar, resource, state.item) };
    if (!strongEtag(resource.etag)) fail(409, 'icloud-calendar-strong-revision-required');
    if (revision(resource.url, resource.etag) !== input.revision) fail(409, 'icloud-calendar-event-changed-reload-required');
    if (state.hasRange) fail(409, 'icloud-calendar-range-exception-requires-explicit-series-editor');
    const recurring = Boolean(selected.recurrenceId && state.master);
    if (input.operation === 'delete' && !recurring) {
      await request(resource.url, 'DELETE', undefined, undefined, { raw: true, write: true, headers: { 'If-Match': resource.etag } });
      let remaining;
      try { remaining = await get(resource.url, true); }
      catch { fail(502, 'icloud-calendar-delete-readback-unavailable-inspect-provider-before-retry'); }
      if (remaining) fail(502, 'icloud-calendar-delete-readback-mismatch-inspect-provider-before-retry');
      selections.delete(selectionKey(accountId, calendar.id, input.eventId));
      return { ...output, deleted: true, eventId: input.eventId, verified: true };
    }
    const sequence = Math.max(0, ...state.components.map(component => Number(component.getFirstPropertyValue('sequence')) || 0)) + 1;
    if (input.operation === 'delete') {
      for (const component of state.components.filter(component =>
        component.getFirstPropertyValue('recurrence-id')?.compare(state.recurrenceTime) === 0)) state.root.removeSubcomponent(component);
      addRecurrenceProperty(state.master, 'exdate', state.recurrenceTime, ICAL);
      state.master.updatePropertyWithValue('sequence', sequence);
      state.master.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(now()), true));
    } else {
      let component = state.occurrence?.item?.component || state.event.component;
      if (recurring && component === state.master) {
        component = new ICAL.Component(structuredClone(state.master.toJSON()));
        for (const key of ['rrule', 'rdate', 'exdate', 'exrule', 'recurrence-id']) component.removeAllProperties(key);
        addRecurrenceProperty(component, 'recurrence-id', state.recurrenceTime, ICAL);
        state.root.addSubcomponent(component);
      }
      changeFields(component, input.event, ICAL, sequence);
    }
    const saved = await save(resource.url, state.root.toString(), resource.etag);
    const observed = resourceState(saved, selected, ICAL);
    if (input.operation === 'delete') {
      if (observed.item) fail(502, 'icloud-calendar-delete-readback-mismatch-inspect-provider-before-retry');
      selections.delete(selectionKey(accountId, calendar.id, input.eventId));
      return { ...output, deleted: true, eventId: input.eventId, verified: true, mutationScope: 'occurrence' };
    }
    if (!matchesWanted(observed.item, input.event)) fail(502, 'icloud-calendar-write-readback-mismatch-inspect-provider-before-retry');
    return { ...output, event: remember(accountId, calendar, saved, observed.item), verified: true,
      ...(recurring ? { mutationScope: 'occurrence' } : {}) };
  }
  async function performRead(accountId, input, { signal, assertCurrent = () => {} } = {}) {
    signal?.throwIfAborted();
    assertCurrent();
    const request = async (target, method, body, depth, extra = {}) => {
      let url = icloudUrl(target);
      for (let redirects = 0; redirects < 4; redirects++) {
        signal?.throwIfAborted();
        assertCurrent();
        let response, dispatched = false;
        try { response = await accounts.withAccount(accountId, 'calendar', async account => {
          if (account.provider !== 'apple') fail(400, 'apple-calendar-account-required');
          const basic = Buffer.from(account.apple.username + ':' + account.apple.password).toString('base64');
          dispatched = true;
          return fetchImpl(url, { method, redirect: 'manual',
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
            headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/xml; charset=utf-8',
              ...(depth === undefined ? {} : { Depth: String(depth) }), ...extra.headers }, body });
        }); } catch (error) {
          if (extra.write && dispatched) fail(502, 'icloud-calendar-write-unconfirmed-inspect-provider-before-retry');
          throw error;
        }
        signal?.throwIfAborted();
        assertCurrent();
        if ([301, 302, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          await response.body?.cancel();
          if (extra.write) fail(502, 'icloud-calendar-write-redirected-inspect-provider-before-retry');
          if (!location) fail(502, 'invalid-icloud-calendar-redirect');
          url = icloudUrl(location, url);
          continue;
        }
        if (response.status === 412) {
          await response.body?.cancel();
          fail(409, 'icloud-calendar-event-changed-reload-required');
        }
        if (extra.allowMissing && [404, 410].includes(response.status)) {
          await response.body?.cancel();
          return null;
        }
        const acceptable = extra.raw ? extra.write ? [200, 201, 204].includes(response.status) : response.status === 200 : response.status === 207;
        if (!acceptable) {
          await response.body?.cancel();
          fail(response.status === 401 ? 401 : response.status === 403 ? 403 : 502,
            response.status === 401 ? 'apple-reconnect-required' : extra.write
              ? 'icloud-calendar-write-not-confirmed-inspect-provider-before-retry' : 'icloud-calendar-read-failed');
        }
        if (!response.body?.getReader) {
          const raw = await response.text();
          if (Buffer.byteLength(raw) > MAX_BYTES) fail(502, 'icloud-calendar-response-too-large');
          return extra.raw ? { url, raw, etag: response.headers.get('etag'), status: response.status } : { url, responses: parseMultistatus(raw) };
        }
        const reader = response.body.getReader(), chunks = [];
        let length = 0;
        try {
          for (;;) {
            signal?.throwIfAborted();
            assertCurrent();
            const result = await reader.read();
            if (result.done) break;
            length += result.value.byteLength;
            if (length > MAX_BYTES) fail(502, 'icloud-calendar-response-too-large');
            chunks.push(Buffer.from(result.value));
          }
        } finally { await reader.cancel().catch(() => {}); }
        const raw = Buffer.concat(chunks).toString('utf8');
        return extra.raw ? { url, raw, etag: response.headers.get('etag'), status: response.status } : { url, responses: parseMultistatus(raw) };
      }
      fail(502, 'icloud-calendar-redirect-limit');
    };
    const propfind = (url, properties, depth = 0) => request(url, 'PROPFIND',
      `<?xml version="1.0" encoding="UTF-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>${properties}</d:prop></d:propfind>`, depth);
    const root = await propfind('https://caldav.icloud.com/', '<d:current-user-principal/>');
    const principal = root.responses.find(response => response.prop['current-user-principal']?.href);
    if (!principal) fail(502, 'icloud-calendar-principal-missing');
    const principalUrl = icloudUrl(principal.prop['current-user-principal'].href, root.url);
    const user = await propfind(principalUrl, '<c:calendar-home-set/>');
    const home = user.responses.find(response => response.prop['calendar-home-set']?.href);
    if (!home) fail(502, 'icloud-calendar-home-missing');
    const homeUrl = icloudUrl(home.prop['calendar-home-set'].href, user.url);
    const collection = await propfind(homeUrl, '<d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><d:current-user-privilege-set/>', 1);
    const calendars = collection.responses.filter(({ prop }) => prop.resourcetype
      && Object.hasOwn(prop.resourcetype, 'calendar')).filter(({ prop }) => {
      const supported = prop['supported-calendar-component-set'];
      if (!supported) fail(502, 'icloud-calendar-components-unverified');
      return many(supported.comp).some(component => component['@_name'] === 'VEVENT');
    }).map(({ href, prop }) => {
      const privileges = new Set(many(prop['current-user-privilege-set']?.privilege).flatMap(value => Object.keys(value || {})));
      const canEdit = privileges.has('all') || privileges.has('write')
        || ['write-content', 'bind', 'unbind'].every(value => privileges.has(value));
      const id = icloudUrl(href, collection.url);
      return { id, entityId: calendarEntityId(id, 'apple', accountId), accountId,
        summary: String(prop.displayname || 'iCloud Calendar').slice(0, 1000),
        name: String(prop.displayname || 'iCloud Calendar').slice(0, 1000), canEdit, color: '',
        accessRole: canEdit ? 'writer' : 'reader', primary: false, provider: 'apple' };
    });
    if (new Set(calendars.map(calendar => calendar.id)).size !== calendars.length) fail(502, 'invalid-icloud-calendar-response');
    if (input.operation === 'calendars') {
      assertCurrent();
      return { source: 'apple-calendar', operation: 'calendars', items: calendars, truncated: false };
    }
    const calendar = calendars.find(item => item.id === input.calendarId);
    if (!calendar) fail(403, 'apple-calendar-not-discovered');
    const ICAL = ical || require('ical.js');
    if (input.operation !== 'events') return mutateOrDetail(accountId, input, calendar, request, ICAL, signal, assertCurrent);
    const compact = value => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
<d:prop><d:getetag/><c:calendar-data/></d:prop>
<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${escape(compact(input.start))}" end="${escape(compact(input.end))}"/></c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`;
    const events = await request(calendar.id, 'REPORT', body, 1);
    const items = [];
    const budget = { remaining: 20000 };
    let truncated = false;
    for (const response of events.responses) {
      const href = icloudUrl(response.href, events.url);
      if (!href.startsWith(calendar.id.endsWith('/') ? calendar.id : calendar.id + '/')
          || typeof response.prop['calendar-data'] !== 'string') fail(502, 'invalid-icloud-calendar-response');
      const output = projectEvents(response.prop['calendar-data'], Date.parse(input.start), Date.parse(input.end), ICAL, budget);
      const raw = response.prop['calendar-data'];
      const components = new ICAL.Component(ICAL.parse(raw)).getAllSubcomponents('vevent');
      const writable = new Set(components.map(component => component.getFirstPropertyValue('uid'))).size === 1
        && components.filter(component => !component.hasProperty('recurrence-id')).length <= 1
        && !components.some(component => component.getFirstProperty('recurrence-id')?.getParameter('range'));
      for (const item of output.items) {
        if (items.length >= MAX_EVENTS) { truncated = true; break; }
        items.push(remember(accountId, calendar, { url: href, etag: response.prop.getetag, raw, writable }, item));
      }
      truncated ||= output.truncated;
      if (truncated) break;
    }
    if (new Set(items.map(item => item.id)).size !== items.length) fail(502, 'duplicate-icloud-calendar-event');
    signal?.throwIfAborted();
    assertCurrent();
    return { source: 'apple-calendar', operation: 'events', items, truncated };
  }
  return {
    read(accountId, input, options) {
      input = operationInput(accountId, input);
      validateCalendarRequest(input);
      return accounts.withAccount(accountId, 'calendar', account => {
        if (account.provider !== 'apple') fail(400, 'apple-calendar-account-required');
        return performRead(accountId, input, options);
      });
    },
    execute(accountId, input, options) {
      input = operationInput(accountId, input);
      validateExecution(input);
      const run = () => accounts.withAccount(accountId, 'calendar', account => {
        if (account.provider !== 'apple') fail(400, 'apple-calendar-account-required');
        return performRead(accountId, input, options);
      });
      if (!['create', 'update', 'delete'].includes(input.operation)) return run();
      const previous = writes.get(accountId) || Promise.resolve();
      const operation = previous.catch(() => {}).then(run);
      writes.set(accountId, operation);
      return operation.finally(() => { if (writes.get(accountId) === operation) writes.delete(accountId); });
    },
  };
}

function createAppleCalendarAdapter(options) {
  const client = createAppleCalendarClient(options);
  return async function appleCalendar(account, input, signal) {
    if (account?.provider !== 'apple' || typeof account.id !== 'string') fail(400, 'apple-calendar-account-required');
    const result = await client.execute(account.id, input, { signal });
    if (result.truncated) fail(413, 'icloud-calendar-results-truncated-narrow-date-range');
    if (['calendars', 'events'].includes(result.operation)) {
      return { [result.operation]: result.items, complete: true };
    }
    return result;
  };
}

module.exports = { createAppleCalendarClient, createAppleCalendarAdapter, validateCalendarRequest, validateExecution,
  parseMultistatus, projectEvents, icloudUrl };
