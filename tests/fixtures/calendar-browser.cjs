'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const { projectEvent, calendarEntityId } = require('../../lib/frostCalendar');
const repository = path.resolve(__dirname, '..', '..');
const day = new Date().toISOString().slice(0, 10);
const event = projectEvent({ id: 'fixture-event', subject: 'Planning', isAllDay: false, isCancelled: false,
  start: { dateTime: day + 'T09:00:00', timeZone: 'UTC' }, end: { dateTime: day + 'T10:30:00', timeZone: 'UTC' },
  location: { displayName: 'Meeting room' }, body: { content: 'Synthetic calendar fixture.', contentType: 'text' } });
const calendar = { id: 'me', entityId: calendarEntityId('me'), name: 'Fixture calendar', canEdit: true, color: '#8ccaff' };
const google = { id: 'fixture-google', entityId: calendarEntityId('fixture-google', 'google'),
  name: 'Fixture Google calendar', canEdit: false, color: '#00aa88' };
const app = express();
async function start() {
  const source = await fs.readFile(path.join(repository, 'server.js'), 'utf8');
  const start = source.indexOf('app.use(helmet({');
  const end = source.indexOf('\n}));', start);
  if (start < 0 || end < start) throw new Error('Actual Helmet middleware was not found');
  // eslint-disable-next-line no-new-func
  new Function('app', 'helmet', 'aboutImageSource', 'readJSON',
    source.slice(start, end + '\n}));'.length))(
    app, helmet, require('../../lib/siteMetadata').aboutImageSource, () => ({}),
  );
  const staticStart = source.indexOf('const calendarFrameAssets = ');
  const staticEnd = source.indexOf('\n}));', staticStart);
  if (staticStart < 0 || staticEnd < staticStart) throw new Error('Actual Calendar static middleware was not found');
  // eslint-disable-next-line no-new-func
  new Function('app', 'express', 'path', '__dirname', source.slice(staticStart, staticEnd + '\n}));'.length))(
    app, express, path, repository,
  );
  app.use(handleRequest);
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1', () => console.log('Calendar fixture: http://127.0.0.1:' + server.address().port + '/fixture'));
}
async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, 'http://fixture.invalid');
    if (url.pathname === '/fixture') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<!doctype html><html lang="en"><head><link rel="stylesheet" href="/ui/styles/frost-native-widgets.css"><link rel="stylesheet" href="/ui/styles/frost-dialog.css">
      <style>:root{--accent:#8ccaff;--text:#e6edf3;--text-muted:#9aa9b8;--border:#344252;--card-bg:#161d27;--surface-control:#202a36;--font-mono:ui-monospace,monospace}body{background:#101720;color:var(--text);font:13px system-ui;margin:20px}.frost-calendar-widget{width:min(950px,calc(100vw - 64px));padding:16px;border:1px solid var(--border);border-radius:16px}.frost-input{width:80%;margin-top:20px}</style>
      <script type="module" src="/fixture.js"></script></head><body><main id="host"></main><textarea class="frost-input" aria-label="Frost draft"></textarea></body></html>`);
      return;
    }
    if (url.pathname === '/fixture.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(`import {createCalendarWidget} from '/js/frost/calendarWidget.js';
      window.snfxCsrfFetch=fetch; window.SNFXTime={preferences:{siteTimeZone:'UTC',siteTimeFormat:'24'}};
      const scenario=new URL(location.href).searchParams.get('scenario');
      window.fixtureRequests=[];
      window.fixtureCalendar=createCalendarWidget({onConfig:config=>window.savedCalendarConfig=config,
        fetch:(url,init)=>{
          if(url!=='/api/frost/calendar')return fetch(url,init);
          const request=JSON.parse(init.body); window.fixtureRequests.push(request);
          const params=new URLSearchParams();
          if(window.fixtureCalendarFailure)params.set('fail','1');
          if(scenario&&!window.fixtureDiscoveryRecovered)params.set('partial','1');
          return fetch(url+'?'+params,init);
        },
        propose:text=>{document.querySelector('textarea.frost-input').value=text;return true;}});
      fixtureCalendar.configure({view:new URL(location.href).searchParams.get('view')||'list',
        sources:scenario?['outlook','google']:['outlook'],
        entities:scenario==='zero'?['${google.entityId}']:scenario==='mixed'?['${calendar.entityId}','${google.entityId}']:['${calendar.entityId}'],
        show_past_events:true});
      document.querySelector('textarea.frost-input').focus();
      document.getElementById('host').append(fixtureCalendar.element);fixtureCalendar.start();`);
      return;
    }
    if (url.pathname === '/api/communication/accounts') {
      res.json({ accounts: [] }); return;
    }
    if (url.pathname === '/api/frost/calendar') {
      let bytes = ''; for await (const chunk of req) bytes += chunk;
      const input = JSON.parse(bytes);
      res.setHeader('Content-Type', 'application/json');
      if (input.operation === 'events' && url.searchParams.has('fail')) {
        res.status(503).json({ message: 'Synthetic calendar provider denial.' }); return;
      }
      if (input.operation === 'calendars' && input.provider === 'google' && url.searchParams.has('partial')) {
        res.status(503).json({ message: 'Synthetic Google discovery failure.' }); return;
      }
      const isGoogle = input.provider === 'google';
      res.end(JSON.stringify({ source: isGoogle ? 'openclaw-google' : 'openclaw-m365', operation: input.operation, complete: true,
        checkedAt: new Date().toISOString(), ...(input.operation === 'calendars'
          ? { calendars: [isGoogle ? google : calendar], defaultEntityId: calendar.entityId }
          : { calendarId: input.calendarId, events: [isGoogle ? { ...event, summary: 'Google planning' } : event] }) }));
      return;
    }
    res.writeHead(404); res.end();
  } catch { res.writeHead(404); res.end(); }
}
start().catch(error => { console.error(error); process.exitCode = 1; });
