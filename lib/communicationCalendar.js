'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { projectCalendar, projectEvent, projectGoogleEvent, calendarEntityId } = require('./frostCalendar');
const { communicationRequestGate } = require('./communicationRequestGate');
const { effectKey } = require('./frostEffects');
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (value, limit) => typeof value === 'string' && value.length <= limit;
const identifier = value => text(value, 2048) && value.length > 0 && !/[\u0000-\u001f]/.test(value);
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const providerRevision = value => {
  const revision = value.etag || value['@odata.etag'];
  return text(revision, 2048) && /^(?:W\/)?"[^"\r\n]+"$/.test(revision) ? revision : null;
};

function attendeeFreeOwnEvent(value, provider, eventId) {
  if (!value || value.id !== eventId || !providerRevision(value)
      || !Array.isArray(value.attendees) || value.attendees.length !== 0) return false;
  if (provider === 'microsoft') {
    return identifier(value.changeKey) && value.type === 'singleInstance'
      && value.seriesMasterId === null && value.recurrence === null
      && value.isOrganizer === true && value.hideAttendees === false
      && value.isOnlineMeeting === false && value.hasAttachments === false
      && Array.isArray(value.locations) && identifier(value.organizer?.emailAddress?.address);
  }
  if (provider === 'google') {
    return value.organizer?.self === true && value.attendeesOmitted !== true
      && value.recurringEventId === undefined && value.recurrence === undefined
      && value.originalStartTime === undefined;
  }
  return false;
}

function validateEvent(value) {
  if (!value || !text(value.summary, 1000) || !value.summary.trim()
      || !text(value.description ?? '', 16000) || !text(value.location ?? '', 2000)
      || Object.keys(value).some(key => !['summary', 'description', 'location', 'start', 'end'].includes(key))) {
    throw error('Supply an event title, start, end and supported text fields.');
  }
  for (const key of ['start', 'end']) {
    const instant = value[key];
    if (!instant || Object.keys(instant).length !== 1
        || !(/^\d{4}-\d\d-\d\d$/.test(instant.date || '')
          || /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(instant.dateTime || ''))
        || !Number.isFinite(Date.parse(instant.date || instant.dateTime))
        || instant.date && new Date(instant.date).toISOString().slice(0, 10) !== instant.date
        || instant.dateTime && (new Date(instant.dateTime.slice(0, 10)).toISOString().slice(0, 10) !== instant.dateTime.slice(0, 10)
          || Number(instant.dateTime.slice(11, 13)) > 23)) throw error('Use valid dates or timezone-qualified event times.');
  }
  if (Boolean(value.start.date) !== Boolean(value.end.date)
      || Date.parse(value.end.date || value.end.dateTime) <= Date.parse(value.start.date || value.start.dateTime)) {
    throw error('The end must be after the start. All-day events use an exclusive end date.');
  }
  return value;
}

function microsoftWritePlan(input) {
  if (!input || !['create', 'update'].includes(input.operation)
      || !identifier(input.calendarId)
      || input.operation === 'update' && (!identifier(input.eventId) || !providerRevision({ etag: input.revision }))) {
    throw error('A supported Microsoft Calendar action is required.');
  }
  const value = validateEvent(input.event);
  const path = `/v1.0/me/calendars/${encodeURIComponent(input.calendarId)}/events`
    + (input.operation === 'update' ? '/' + encodeURIComponent(input.eventId) : '');
  return { method: input.operation === 'create' ? 'POST' : 'PATCH', origin: 'https://graph.microsoft.com', path,
    headers: input.operation === 'update' ? { 'If-Match': input.revision } : {},
    effects: { mayNotifyAttendees: input.operation === 'update',
      replacesBody: input.operation === 'update', replacesLocations: input.operation === 'update' && Boolean(value.location?.trim()) },
    body: {
    subject: value.summary, body: { contentType: 'text', content: value.description || '' },
    ...(value.location?.trim() ? { location: { displayName: value.location } } : {}), isAllDay: Boolean(value.start.date),
    start: { dateTime: new Date(value.start.dateTime || value.start.date + 'T00:00:00Z').toISOString().replace(/Z$/, ''), timeZone: 'UTC' },
    end: { dateTime: new Date(value.end.dateTime || value.end.date + 'T00:00:00Z').toISOString().replace(/Z$/, ''), timeZone: 'UTC' },
  } };
}

function createCommunicationCalendarService({ accounts, fetchImpl = fetch, apple, effects = null, now = () => new Date() }) {
  const writes = new Map();
  const gate = communicationRequestGate(accounts);
  async function execute(input, signal, widgetApproval, reviewEvent = false) {
    if (!input || !['calendars', 'events', 'event', 'create', 'update', 'delete'].includes(input.operation)) throw error('Unknown Calendar operation.');
    if (reviewEvent && input.operation !== 'event') throw error('An event is required for review.', 400);
    const available = await accounts.list();
    const provider = input.provider === 'outlook' ? 'microsoft' : input.provider;
    const selected = input.accountId || available.find(account => account.provider === provider && account.capabilities.includes('calendar'))?.id;
    if (!identifier(selected)) throw error('Connect and choose a personal Calendar account in Admin > Communication.', 409);
    if (input.operation !== 'calendars' && !identifier(input.calendarId)) throw error('Select a calendar.');
    if (['event', 'update', 'delete'].includes(input.operation) && !identifier(input.eventId)) throw error('Select an event.');
    if (input.operation === 'events' && (!Number.isFinite(Date.parse(input.start))
        || !Number.isFinite(Date.parse(input.end)) || Date.parse(input.end) <= Date.parse(input.start)
        || Date.parse(input.end) - Date.parse(input.start) > 93 * 86400000)) throw error('Read at most 93 days at a time.');
    const mutate = ['create', 'update', 'delete'].includes(input.operation);
    if (widgetApproval && (!mutate || !effects || typeof effects.beginWidgetAttempt !== 'function'
        || typeof widgetApproval.assertCurrent !== 'function')) {
      throw error('Widget approval is unavailable for this calendar operation.', 503);
    }
    if (mutate && input.confirmed !== true) throw error('Review and confirm this exact event change before applying it.');
    if (effects && mutate && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.actionId || '')) {
      throw error('An action ID is required for this calendar change.');
    }
    if (['create', 'update'].includes(input.operation)) validateEvent(input.event);
    if (['update', 'delete'].includes(input.operation) && !text(input.revision, 2048)) throw error('Reload the event before changing it.');
    const run = () => accounts.withAccount(selected, 'calendar', async account => {
      signal?.throwIfAborted();
      const base = { source: 'athena-communication-calendar', provider: account.provider,
        accountId: selected, operation: input.operation, checkedAt: now().toISOString(), complete: true };
      if (reviewEvent && !['google', 'microsoft'].includes(account.provider)) throw error('A complete review source is unavailable for this provider.', 503);
      if (account.provider === 'apple') {
        if (!apple) throw error('Apple Calendar access is not configured.', 503);
        if (['update', 'delete'].includes(input.operation)) {
          throw error('Cannot verify an attendee-free owner event for this provider.', 409);
        }
        const guardArgs = { accountId: selected, provider: account.provider, calendarId: input.calendarId,
          operation: input.operation, eventId: input.eventId || null, event: input.event || null };
        const args = { ...guardArgs, revision: input.revision || null };
        const key = effects && mutate ? effectKey({ taskId: input.actionId,
          step: `calendar.${input.operation}`, args }) : null;
        if (key) {
          widgetApproval?.assertCurrent();
          const action = { actionId: input.actionId, idempotencyKey: key,
            taskId: input.eventId || input.calendarId || selected, tool: `calendar.${input.operation}`, args, guardArgs };
          if (widgetApproval) await effects.beginWidgetAttempt(action, widgetApproval);
          else {
            await effects.begin(action);
            await effects.attempting(key);
          }
        }
        let result;
        try {
          widgetApproval?.assertCurrent();
          const appleInput = { ...input };
          delete appleInput.actionId;
          result = await apple(account, appleInput, signal);
        }
        catch (failure) {
          if (key) await effects.settle(key, 'unknown', { lastError: 'Apple Calendar outcome was not confirmed' });
          throw failure;
        }
        if (key) {
          if (result?.verified !== true) {
            await effects.settle(key, 'unknown', { lastError: 'Apple Calendar readback was not confirmed' });
            throw error('Calendar change was not verified. Inspect the provider before retrying.', 502);
          }
          await effects.settle(key, 'succeeded', { externalRef: result.event?.id || result.eventId || null });
        }
        return { ...result, ...base };
      }
      if (!['google', 'microsoft'].includes(account.provider)) throw error('Unsupported Calendar provider.');
      const google = account.provider === 'google';
      const origin = google ? 'https://www.googleapis.com' : 'https://graph.microsoft.com';
      const calendar = encodeURIComponent(input.calendarId || '');
      const collection = google ? `/calendar/v3/calendars/${calendar}/events` : `/v1.0/me/calendars/${calendar}/events`;
      async function request(path, { method = 'GET', body, revision, allowMissing = false } = {}) {
        const url = new URL(path, origin);
        if (url.origin !== origin || !url.pathname.startsWith(google ? '/calendar/v3/' : '/v1.0/me/')) throw error('Invalid provider continuation.', 502);
        const send = () => {
          const fetchCurrent = current => {
            signal?.throwIfAborted();
            if (current.provider !== account.provider) throw error('The calendar account changed. Reload before retrying.', 409);
            return fetchImpl(url, {
              method, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
              headers: { Authorization: 'Bearer ' + current.accessToken, 'Content-Type': 'application/json',
                ...(google ? {} : { Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' }),
                ...(revision ? { 'If-Match': revision } : {}) },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
          };
          return google ? fetchCurrent(account) : accounts.withAccount(selected, 'calendar', fetchCurrent);
        };
        const response = google ? await send() : await gate.run(selected, send);
        if (allowMissing && [404, 410].includes(response.status)) return null;
        if (!response.ok) {
          if (response.status === 412) throw error('This event changed at the provider. Reload before editing.', 409);
          throw error(method === 'GET' ? `Calendar provider read failed (${response.status}).`
            : `Calendar write was not confirmed (${response.status}). Inspect the calendar before repeating it.`, 502);
        }
        if (response.status === 204) return null;
        const chunks = [];
        let length = 0;
        for await (const chunk of response.body) {
          length += chunk.byteLength;
          if (length > 4 * 1024 * 1024) throw error('Calendar provider response exceeded its limit.', 502);
          chunks.push(Buffer.from(chunk));
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      }
      const event = raw => ({ ...(google ? projectGoogleEvent(raw) : projectEvent(raw)),
        revision: providerRevision(raw) || digest(raw), canEdit: Boolean(providerRevision(raw)),
        providerUrl: google ? raw.htmlLink : raw.webLink,
        participants: [...(raw.organizer ? [{ role: 'organizer',
          identity: google ? raw.organizer.email : raw.organizer.emailAddress?.address,
          name: google ? raw.organizer.displayName || '' : raw.organizer.emailAddress?.name || '' }] : []),
        ...(raw.attendees || []).slice(0, 100).map(a => ({ role: 'attendee',
          identity: google ? a.email : a.emailAddress?.address,
          name: google ? a.displayName || '' : a.emailAddress?.name || '' }))].filter(p => p.identity) });
      if (input.operation === 'calendars' || input.operation === 'events') {
        const items = [];
        let next;
        if (input.operation === 'calendars') next = google
          ? '/calendar/v3/users/me/calendarList?maxResults=100' : '/v1.0/me/calendars?$top=100';
        else next = google ? collection + '?' + new URLSearchParams({ timeMin: input.start, timeMax: input.end,
          singleEvents: 'true', maxResults: '100', showDeleted: 'false' })
          : `/v1.0/me/calendars/${calendar}/calendarView?` + new URLSearchParams({
            startDateTime: input.start, endDateTime: input.end, $top: '100',
          });
        const seen = new Set();
        for (let page = 0; next && page < 10; page++) {
          if (seen.has(next)) throw error('Calendar provider repeated a continuation.', 502);
          seen.add(next);
          const result = await request(next);
          const rows = google ? result.items : result.value;
          if (!Array.isArray(rows) || rows.length > 100) throw error('Invalid calendar provider page.', 502);
          for (const raw of rows) {
            if (input.operation === 'calendars') {
              const projected = projectCalendar(raw, google ? 'google' : 'outlook', selected);
              items.push({ ...projected, entityId: calendarEntityId(raw.id, account.provider, selected), accountId: selected });
            } else if (!(google && raw.status === 'cancelled' && !raw.start)) items.push(event(raw));
          }
          next = google ? result.nextPageToken ? collection + '?' + new URLSearchParams({
            ...(input.operation === 'calendars' ? {} : { timeMin: input.start, timeMax: input.end, singleEvents: 'true', showDeleted: 'false' }),
            maxResults: '100', pageToken: result.nextPageToken,
          }) : null : result['@odata.nextLink'];
          if (google && input.operation === 'calendars' && result.nextPageToken) {
            next = '/calendar/v3/users/me/calendarList?' + new URLSearchParams({ maxResults: '100', pageToken: result.nextPageToken });
          }
        }
        if (next) throw error('Calendar results exceed the bounded read. Choose a smaller date range.', 413);
        return { ...base, [input.operation]: items };
      }
      const path = collection + '/' + encodeURIComponent(input.eventId || '');
      if (input.operation === 'event') {
        const raw = await request(path);
        const projected = event(raw);
        if (!reviewEvent) return { ...base, event: { ...projected,
          oneStepEligible: attendeeFreeOwnEvent(raw, account.provider, input.eventId) } };
        if (!google) {
          if (raw.id !== input.eventId || !providerRevision(raw) || !identifier(raw.changeKey)
              || raw.type !== 'singleInstance' || raw.seriesMasterId !== null || raw.recurrence !== null
              || raw.isOrganizer !== true || raw.hideAttendees !== false || raw.isOnlineMeeting !== false
              || raw.hasAttachments !== false || !Array.isArray(raw.locations)
              || !identifier(raw.organizer?.emailAddress?.address)
              || !Array.isArray(raw.attendees) || raw.attendees.length > 500
              || raw.attendees.some(attendee => !identifier(attendee?.emailAddress?.address))) {
            throw error('Microsoft Calendar did not provide a qualified single-event review source.', 409);
          }
          return { ...base, event: projected,
            reviewSource: { format: 'microsoft-event-v1', mutationScope: 'event', event: raw } };
        }
        const validateReview = (value, id) => {
          if (!value || value.id !== id || !providerRevision(value)
              || value.attendeesOmitted !== undefined && value.attendeesOmitted !== false
              || !identifier(value.organizer?.email)
              || value.attendees !== undefined && (!Array.isArray(value.attendees)
                || value.attendees.some(attendee => !identifier(attendee?.email)))) {
            throw error('The provider did not return complete event participants.', 409);
          }
          projectGoogleEvent(value);
        };
        validateReview(raw, input.eventId);
        let series = null;
        if (raw.recurringEventId !== undefined) {
          const original = raw.originalStartTime;
          if (!identifier(raw.recurringEventId) || !original || typeof original !== 'object'
              || !((typeof original.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(original.date)
                && !original.dateTime && Number.isFinite(Date.parse(original.date))
                && new Date(original.date).toISOString().slice(0, 10) === original.date)
                || (typeof original.dateTime === 'string' && !original.date
                  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(original.dateTime)
                  && Number.isFinite(Date.parse(original.dateTime))
                  && new Date(original.dateTime.slice(0, 10)).toISOString().slice(0, 10) === original.dateTime.slice(0, 10)
                  && Number(original.dateTime.slice(11, 13)) < 24))
              || raw.recurringEventId === raw.id) throw error('The recurrence source is incomplete.', 409);
          series = await request(collection + '/' + encodeURIComponent(raw.recurringEventId));
          validateReview(series, raw.recurringEventId);
          if (series.recurringEventId !== undefined || series.originalStartTime !== undefined
              || !Array.isArray(series.recurrence) || !series.recurrence.length
              || series.recurrence.some(rule => !text(rule, 8192) || !rule)) {
            throw error('The recurrence source is incomplete.', 409);
          }
        } else if (raw.recurrence !== undefined || raw.originalStartTime !== undefined) {
          throw error('Series changes do not have a complete review source.', 409);
        }
        return { ...base, event: projected,
          reviewSource: { format: 'google-event-v1', mutationScope: series ? 'occurrence' : 'event', event: raw, series } };
      }
      let existing;
      if (input.operation !== 'create') {
        existing = await request(path);
        if (event(existing).revision !== input.revision) throw error('The event changed. Reload before applying your edit.', 409);
        if (!providerRevision(existing)) throw error('The provider did not supply a conditional event revision. Edit this event in the provider application.', 409);
        if (!widgetApproval && !attendeeFreeOwnEvent(existing, account.provider, input.eventId)) {
          throw error('Cannot verify an attendee-free owner event. A receipt-bound confirmation is required.', 409);
        }
      }
      const body = input.event && (google ? {
        ...input.event, ...(!input.event.location?.trim() ? { location: undefined } : {}),
      } : microsoftWritePlan(input).body);
      const guardArgs = { accountId: selected, provider: account.provider, calendarId: input.calendarId,
        operation: input.operation, eventId: input.eventId || null, event: input.event || null };
      const effectArgs = { ...guardArgs, revision: input.revision || null };
      const effectKeyValue = effects ? effectKey({
        taskId: input.actionId,
        step: `calendar.${input.operation}`,
        args: effectArgs,
      }) : null;
      if (effects) {
        widgetApproval?.assertCurrent();
        const action = {
          actionId: input.actionId,
          idempotencyKey: effectKeyValue,
          taskId: input.eventId || input.calendarId || selected,
          tool: 'calendar.' + input.operation,
          args: effectArgs, guardArgs,
        };
        if (widgetApproval) await effects.beginWidgetAttempt(action, widgetApproval);
        else {
          await effects.begin(action);
          await effects.attempting(effectKeyValue);
        }
      }
      let raw;
      try {
        widgetApproval?.assertCurrent();
        raw = await request(input.operation === 'create' ? collection : path, {
          method: input.operation === 'create' ? 'POST' : input.operation === 'delete' ? 'DELETE' : 'PATCH',
          body: input.operation === 'delete' ? undefined : body,
          revision: existing && providerRevision(existing),
        });
      } catch (failure) {
        if (effects) await effects.settle(effectKeyValue, 'unknown', {
          lastError: 'Calendar provider outcome was not confirmed',
        });
        throw failure;
      }
      async function readbackRequest(path, options) {
        try { return await request(path, options); }
        catch (failure) {
          throw Object.assign(error('The calendar change was sent, but readback failed. Inspect the provider before repeating the change.', 502), {
            cause: failure, retryAfter: failure.retryAfter,
          });
        }
      }
      let verified;
      try {
        if (input.operation === 'delete') {
          const remaining = await readbackRequest(path, { allowMissing: true });
          if (remaining && remaining.status !== 'cancelled') throw error('Calendar deletion did not match readback. Inspect the event before repeating it.', 502);
          verified = { result: { ...base, deleted: true, eventId: input.eventId, verified: true }, externalRef: input.eventId };
        } else {
          if (!identifier(raw?.id)) throw error('The provider accepted a change but did not return an event ID. Inspect the calendar before repeating it.', 502);
          const readback = event(await readbackRequest(collection + '/' + encodeURIComponent(raw.id)));
          const wanted = input.event;
          if (readback.summary !== wanted.summary || (wanted.location?.trim() && readback.location !== wanted.location)
              || readback.description !== (wanted.description || '')
              || Date.parse(readback.start.date || readback.start.dateTime) !== Date.parse(wanted.start.date || wanted.start.dateTime)
              || Date.parse(readback.end.date || readback.end.dateTime) !== Date.parse(wanted.end.date || wanted.end.dateTime)) {
            throw error('The saved event did not match readback. Inspect the provider before repeating the change.', 502);
          }
          verified = { result: { ...base, event: readback, verified: true }, externalRef: raw.id };
        }
      } catch (failure) {
        if (effects) await effects.settle(effectKeyValue, 'unknown', { externalRef: raw?.id || null,
          lastError: 'Calendar provider readback was not confirmed' });
        throw failure;
      }
      if (effects) await effects.settle(effectKeyValue, 'succeeded', { externalRef: verified.externalRef });
      return verified.result;
    });
    if (!mutate) return run();
    const previous = writes.get(selected) || Promise.resolve();
    const pending = previous.catch(() => {}).then(run);
    writes.set(selected, pending);
    try { return await pending; } finally { if (writes.get(selected) === pending) writes.delete(selected); }
  }
  return { execute, reviewEvent: (input, signal) => execute(input, signal, null, true), microsoftWritePlan };
}

function createCommunicationCalendarRouter({ service, onError = console.error }) {
  const router = express.Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie, Authorization' }); next(); });
  router.post('/', async (req, res) => {
    if (req.communicationActor === 'openclaw') {
      if (typeof req.communicationAuthority !== 'function' || req.communicationAuthority() !== true) {
        return res.status(401).json({ code: 'calendar-owner-approval-unavailable' });
      }
      if (!['calendars', 'events', 'event'].includes(req.body?.operation)) {
        return res.status(403).json({ code: 'calendar-owner-approval-unavailable' });
      }
    }
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    try { res.json(await service.execute(req.body, controller.signal)); }
    catch (failure) {
      onError({ operation: req.body?.operation, status: failure.status || 502 });
      if (Number.isSafeInteger(failure.retryAfter) && failure.retryAfter > 0) res.set('Retry-After', String(failure.retryAfter));
      res.status(failure.status || 502).json({
        error: failure.status ? failure.message : 'Calendar operation was not confirmed. Inspect provider state before repeating a change.',
        ...(Number.isSafeInteger(failure.retryAfter) && failure.retryAfter > 0 ? { retryAfter: failure.retryAfter } : {}),
      });
    } finally { res.off('close', close); }
  });
  return router;
}

module.exports = { createCommunicationCalendarService, createCommunicationCalendarRouter, validateEvent };
