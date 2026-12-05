'use strict';

// Manual browser acceptance: serves the real /frost app with synthetic APIs.
// Never connects to a deployed Frost, home, vehicle, gateway or model service.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const fixtures = require('./fixtures/control-widgets.cjs');
const { publicCatalog } = require('../lib/widgetCatalog');
const root = path.join(__dirname, '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let state = 'current', revision = 1, savedLayout = null;
const scope = 'a'.repeat(64);
const baseIds = ['clock', 'weather', 'site', 'agent-tasks'];
const widgetIds = ['frost-awareness', 'autonomous-actions', 'ai-cost-usage', 'network', 'audi'];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };

function fixtureData(id) {
  if (state === 'unavailable-vehicle' && id === 'audi') {
    return require('../lib/controlWidgetModels').vehicleSnapshot(new Map(), {}, fixtures.now, 900);
  }
  const data = fixtures.snapshots()[id];
  if (state === 'stale') {
    if (data.freshness) data.freshness.state = 'stale';
    if (data.dataFreshness) data.dataFreshness.state = 'stale';
    if (id === 'frost-awareness') data.expiresAt = '2026-11-14T11:00:00Z';
  }
  return data;
}
async function serve(req, res) {
  const url = new URL(req.url, 'http://fixture.invalid');
  const json = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
  if (url.pathname.startsWith('/api/')) {
    const popupFixture = new URL(req.headers.referer || 'http://fixture.invalid').searchParams.has('popup-fixture');
    const baseline = new URL(req.headers.referer || 'http://fixture.invalid').searchParams.has('baseline');
    const enabled = baseline ? baseIds : [...baseIds, ...widgetIds];
    if (url.pathname === '/api/auth/check') return json({ authenticated: true, username: 'Browser fixture', accountScope: scope });
    if (url.pathname === '/api/csrf') return json({ token: 'fixture-csrf-not-a-live-credential' });
    if (url.pathname === '/api/settings/public') return json({
      defaults: { theme: 'dark', frostMicEnabled: false }, frostCommandCenter: { enabled: true },
      instancePresentation: { identity: { name: 'Frost' } },
    });
    if (url.pathname === '/api/ai/config') return json({ enabled: true, cloudProvider: 'openclaw', chatProvider: 'openclaw', nativeAgentModeEnabled: true });
    if (url.pathname === '/api/ai/models') return json({ models: [] });
    if (url.pathname === '/api/frost/widgets') return json({
      catalog: publicCatalog(enabled), enabled, settings: { controlWidgets: fixtures.settings }, presentation: {}, lifecycleProjection: {},
    });
    if (url.pathname === '/api/frost/widgets/layout') {
      if (req.method === 'PUT') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const payload = JSON.parse(body);
        savedLayout = payload.layout; revision++;
        return json({ accountScope: scope, revision, layout: savedLayout });
      }
      return json({ accountScope: scope, revision: savedLayout ? revision : 0, layout: savedLayout });
    }
    const match = /^\/api\/frost\/widgets\/control\/([^/]+)(?:\/refresh)?$/.exec(url.pathname);
    if (match) {
      if (state === 'offline') return json({ error: 'Planted offline integration' }, 503);
      if (!widgetIds.includes(match[1])) return json({ error: 'Unknown fixture' }, 404);
      return json({ id: match[1], data: fixtureData(match[1]), settings: fixtures.settings });
    }
    if (url.pathname === '/api/frost/widgets/data') return json({ checkedAt: new Date(fixtures.now).toISOString(), sections: [], infrastructure: {}, github: {}, homeAssistant: {} });
    if (url.pathname === '/api/frost/weather') return json({
      enabled: true, location: 'Fixture city', timezone: 'UTC',
      current: { temperatureC: 3, apparentC: 1, condition: 'Rain', icon: '\u{1F327}', humidityPercent: 100, windKmh: 12 },
      days: Array.from({ length: 5 }, (_, index) => ({
        date: new Date(fixtures.now + index * 86400000).toISOString().slice(0, 10),
        maxC: index === 1 ? -12 : 3 + index, minC: index === 1 ? -14 : 1,
        precipitationPercent: 100, condition: 'Rain', icon: '\u{1F327}',
      })),
      hours: Array.from({ length: 5 }, (_, index) => ({
        time: new Date(fixtures.now + index * 3600000).toISOString().slice(0, 16),
        temperatureC: 3, precipitationPercent: 100, condition: 'Rain', icon: '\u{1F327}',
      })),
    });
    if (url.pathname === '/api/frost/boards') return json({ boards: [], agents: [] });
    if (url.pathname === '/api/frost/tasks') return json({ tasks: [], accountScope: scope });
    if (url.pathname === '/api/frost/actions') return json({ actions: [] });
    if (url.pathname === '/api/frost/runtimes') return json({ runtimes: [] });
    if (url.pathname === '/api/frost/capabilities') return json({ profiles: [], tools: [] });
    if (url.pathname === '/api/frost/conversations') return json({ conversations: [], accountScope: scope });
    if (url.pathname === '/api/content') return json({ authenticated: true,
      sections: popupFixture ? [{ id: 'blog', label: 'Articles', visible: true },
        { id: 'household', template: 'heart', label: 'Home', visible: true, authOnly: true }] : [] });
    if (url.pathname === '/api/posts') return json(popupFixture ? [{ id: 'synthetic-article', title: 'Example article',
      date: '2026-11-14', content: Array(100).fill('Synthetic article text for scrolling.').join('\n'), published: true }] : []);
    if (/^\/api\/frost\/home-automation\/vehicle-images\//.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' });
      res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYZkAAAAASUVORK5CYII=', 'base64'));
      return;
    }
    return json({ error: 'No live service in browser fixture' }, 503);
  }
  const relative = decodeURIComponent(url.pathname === '/frost' || url.pathname === '/frost/' ? '/frost/index.html' : url.pathname).replace(/^\/+/, '');
  const filename = path.resolve(root, 'public', relative);
  if (!filename.startsWith(path.join(root, 'public') + path.sep)) { res.writeHead(403); res.end(); return; }
  try {
    const bytes = await fs.readFile(filename);
    res.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream' });
    res.end(bytes);
  } catch { res.writeHead(404); res.end(); }
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  let sequence = 0;
  const pending = new Map(), exceptions = [];
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails);
    if (!message.id) return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 30000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = async (expression, label) => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await pause(150); }
    throw new Error('Browser condition failed: ' + label + '\n' + JSON.stringify({
      page: await evaluate('({url:location.href,readyState:document.readyState,html:document.body.innerText.slice(0,4000),widgets:[...document.querySelectorAll("[data-widget-id]")].map(x=>x.dataset.widgetId)})'),
      exceptions: exceptions.slice(-5),
    }));
  };
  return { send, evaluate, wait, exceptions, close: () => socket.close() };
}

async function verifyRefinements(client, capture) {
  await client.evaluate(`(async()=>{
    const [{createThemeSelectorWidget},{createMediaWidget},{mountFrostRequestFlowWidget}]=await Promise.all([
      import('/js/frost/themeSelectorWidget.js'),import('/js/frost/mediaWidgets.js'),import('/js/frost/requestFlowWidget.js')]);
    const holder=document.createElement('div');holder.id='refinements-fixture';
    holder.style.cssText='position:fixed;inset:20px auto auto 20px;z-index:99999;display:flex;gap:12px;align-items:start;zoom:1.25';
    document.body.append(holder);
    const themes=['fox','star','leaf','cpu'].map(id=>({id,name:id,icons:{site:id}}));
    let selected='fox';
    window.fixtureTheme=createThemeSelectorWidget({fetch:async(url,options)=>{
      if(options?.method==='PUT')selected=JSON.parse(options.body).themeId;
      return {ok:true,json:async()=>url.endsWith('/themes')?themes:{design:{themeId:selected}}};
    }});
    window.fixtureMusic=createMediaWidget('spotify',{fetch:async(url,options)=>{
      const operation=url.split('/').at(-1);
      return {ok:true,json:async()=>({provider:'spotify',operation,...(operation==='library'?{items:[],nextOffset:null}:
        {devices:[],status:{title:'Synthetic song',artist:'Fixture',state:'Paused',playing:false,volume:null},checkedAt:new Date().toISOString()})})};
    }});
    const activity=document.createElement('section');activity.className='frost-cc-widget frost-cc-panel';
    activity.innerHTML='<h2 class="frost-cc-title">Activity</h2><div class="flow-host"></div>';
    for(const panel of [fixtureTheme.element,fixtureMusic.element,activity]){
      panel.classList.add('frost-cc-widget');panel.style.cssText='width:320px;padding:14px;background:#12121c;container-type:inline-size';holder.append(panel);
    }
    window.fixtureFlow=mountFrostRequestFlowWidget(activity.querySelector('.flow-host'),new AbortController().signal,{native:true});
    fixtureMusic.start();
    const disclosure=activity.querySelector('.frost-request-evidence');
    disclosure.querySelector('p').textContent='Actual model was not reported. No native tool calls were observed. Effects and delegated work are not confirmed.';
    document.querySelector('[data-widget-id="clock"] .frost-cc-clock-face').click();
    window.fixtureTickContexts=0;window.fixtureTicks=0;
    window.fixtureOriginalAudio=window.AudioContext;
    window.AudioContext=class extends fixtureOriginalAudio {
      constructor(...args){super(...args);fixtureTickContexts++}
      createOscillator(){fixtureTicks++;return super.createOscillator()}
    };
    localStorage.setItem('frost:audio-muted','true');
  })()`);
  await client.wait(`document.querySelectorAll('#refinements-fixture .frost-theme-choice').length===4`, 'theme fixture loaded');
  const geometry = await client.evaluate(`(()=>{
    const dial=document.querySelector('#refinements-fixture .frost-theme-dial'),r=dial.getBoundingClientRect();
    const choices=[...dial.querySelectorAll('button')];
    const info=document.querySelector('#refinements-fixture .frost-request-evidence');
    return {x:r.x+r.width/2,y:r.y+r.height/2,
      targets:choices.every(x=>x.getBoundingClientRect().width>=44 && x.getBoundingClientRect().height>=44),
      icons:new Set(choices.map(x=>x.querySelector('path').getAttribute('d'))).size,
      touch:getComputedStyle(dial).touchAction,
      evidenceHidden:!info.open && info.querySelector('p').getBoundingClientRect().height===0,
      evidenceDisplay:getComputedStyle(info.querySelector('p')).display,
      gradient:getComputedStyle(document.querySelector('.frost-cc-clock-colon')).backgroundImage};
  })()`);
  assert(geometry.targets, JSON.stringify(geometry));
  assert.equal(geometry.icons, 4);
  assert.equal(geometry.touch, 'none');
  assert(geometry.evidenceHidden, JSON.stringify(geometry));
  assert.match(geometry.gradient, /linear-gradient/);
  const spin = async () => {
    const points = [ {x:geometry.x+65,y:geometry.y}, {x:geometry.x+40,y:geometry.y+50}, {x:geometry.x,y:geometry.y+65} ];
    await client.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[points[0]]});
    for(const point of points.slice(1))await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point]});
    await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await pause(250);
  };
  assert.equal(await client.evaluate('fixtureTicks'),0,'Load never plays sound');
  await spin();
  assert.equal(await client.evaluate('fixtureTicks'),0,'Trusted touch respects Frost mute');
  await client.evaluate(`localStorage.setItem('frost:audio-muted','false')`);
  await spin();
  assert(await client.evaluate('fixtureTicks>0'),'Trusted touch crossing a detent produces a native oscillator tick');
  const minimized = await client.evaluate(`(()=>{
    const panel=fixtureMusic.element,body=panel.querySelector('.frost-media-library-body');
    const hidden=body.getBoundingClientRect().height===0 && panel.querySelector('.frost-media-now').getBoundingClientRect().height>0;
    panel.querySelector('[aria-label="Expand music library"]').click();
    const restored=body.getBoundingClientRect().height>0;
    document.querySelector('#refinements-fixture .frost-request-evidence summary').click();
    return {hidden,restored,evidenceVisible:document.querySelector('#refinements-fixture .frost-request-evidence p').getBoundingClientRect().height>0};
  })()`);
  assert(minimized.hidden && minimized.restored && minimized.evidenceVisible);
  await capture('theme-music-evidence-refinements');
  await client.evaluate(`fixtureMusic.stop();fixtureFlow.destroy();document.getElementById('refinements-fixture').remove();window.AudioContext=fixtureOriginalAudio`);
  await client.wait(`document.querySelector('[data-widget-id="network"] .frost-control-widget')?.getAttribute('aria-busy')==='false'`, 'network reading');
  const cleanup = await client.evaluate(`(async()=>{
    const panel=document.querySelector('[data-widget-id="network"]'),body=panel.querySelector('.frost-cc-visual-body');
    const original=panel.style.cssText,scale=document.documentElement.style.getPropertyValue('--site-font-scale'),sizes=[];
    try {
      for(const width of [280,320,400])for(const fontScale of [1,1.5]){
        panel.style.width=width+'px';document.documentElement.style.setProperty('--site-font-scale',fontScale);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        sizes.push({width,fontScale,client:body.clientHeight,scroll:body.scrollHeight,
          panelClient:panel.clientHeight,panelScroll:panel.scrollHeight});
      }
      const text=[...document.querySelectorAll('.frost-control-widget')].map(x=>x.innerText).join(' ');
      return {sizes,redundant:/Ambient particles, not live traffic|Illustrative vehicle, not live movement|Controller snapshot|Estimated native model cost|Read-only telemetry/.test(text),
        removedNotes:['network','ai-cost-usage','audi','frost-awareness'].every(id=>!document.querySelector('[data-widget-id="'+id+'"] .frost-control-visual-note'))};
    } finally {panel.style.cssText=original;if(scale)document.documentElement.style.setProperty('--site-font-scale',scale);else document.documentElement.style.removeProperty('--site-font-scale');}
  })()`);
  assert.equal(cleanup.redundant, false);
  assert.equal(cleanup.removedNotes, true);
  for (const size of cleanup.sizes) {
    assert(size.client > 0, 'Measure a rendered Network card');
    assert(size.scroll <= size.client + 1, 'Default Network body must not scroll: ' + JSON.stringify(size));
    assert(size.panelScroll <= size.panelClient + 1, 'Default Network card must fit its content: ' + JSON.stringify(size));
  }
  const footerLayout = await client.evaluate(`(async()=>{
    const result=[];
    for (const id of ['ai-cost-usage','network','frost-awareness','audi']) {
      const panel=document.querySelector('[data-widget-id="'+id+'"]'), original=panel.style.cssText;
      try {
        panel.style.width='320px';
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const footer=panel.querySelector('.frost-control-footer'), refresh=footer.querySelector('[aria-label^="Refresh"]');
        const details=footer.lastElementChild, fallback=panel.querySelector('.frost-cc-visual-refresh');
        const rect=element=>element.getBoundingClientRect();
        const hidden=getComputedStyle(fallback).display;
        fallback.hidden=false; const retry=getComputedStyle(fallback).display; fallback.hidden=true;
        result.push({id,refresh:!!refresh,aligned:!!refresh && Math.abs((rect(refresh).top+rect(refresh).bottom-rect(details).top-rect(details).bottom)/2)<1,
          bottomGap:rect(panel).bottom-rect(footer).bottom,hidden,retry});
      } finally { panel.style.cssText=original; }
    }
    return result;
  })()`);
  for (const item of footerLayout) {
    assert(item.refresh && item.aligned, 'Refresh and details share a footer row: ' + JSON.stringify(item));
    assert(item.bottomGap >= 0 && item.bottomGap <= 18, 'Default card ends after its footer: ' + JSON.stringify(item));
    assert.equal(item.hidden, 'none', 'Loaded cards hide their fallback retry control');
    assert.notEqual(item.retry, 'none', 'Failed cards can still show their retry control');
  }
  const journey = await client.evaluate(`(()=>{
    const panel=document.createElement('section');
    panel.className='frost-cc-widget frost-cc-panel';
    panel.innerHTML='<div class="frost-request-flow" data-native="true"><div class="frost-request-flow-track" style="width:220px"><div class="frost-request-flow-node" style="box-sizing:border-box"><span class="frost-request-flow-icon">x</span><div class="frost-request-flow-copy"><span class="frost-request-flow-label">whatsapp_search_messages_in_long_history</span><span class="frost-request-flow-time">+35.6 s</span></div></div></div></div>';
    document.querySelector('.frost-cc-surface').append(panel);
    try {
      const label=panel.querySelector('.frost-request-flow-label'), time=panel.querySelector('.frost-request-flow-time');
      const node=panel.querySelector('.frost-request-flow-node');
      const labelSize=parseFloat(getComputedStyle(label).fontSize),timeSize=parseFloat(getComputedStyle(time).fontSize),
        compact=node.offsetHeight,clipped=label.scrollHeight>label.clientHeight+1;
      const baseline=panel.querySelector('.frost-request-flow').cloneNode(true);
      baseline.dataset.native='false';panel.append(baseline);
      const baseLabel=parseFloat(getComputedStyle(baseline.querySelector('.frost-request-flow-label')).fontSize),
        baseTime=parseFloat(getComputedStyle(baseline.querySelector('.frost-request-flow-time')).fontSize);
      label.style.transition='none';time.style.transition='none';
      label.style.setProperty('font-size',baseLabel+'px','important');label.style.lineHeight='1.5';
      time.style.setProperty('font-size',baseTime+'px','important');time.style.lineHeight='1.5';
      return {labelSize,timeSize,baseLabel,baseTime,compact,original:node.offsetHeight,clipped,
        overriddenLabel:parseFloat(getComputedStyle(label).fontSize),labelHeight:label.offsetHeight};
    } finally {panel.remove();}
  })()`);
  assert(Math.abs(journey.labelSize - journey.baseLabel * .6) < .02, JSON.stringify(journey));
  assert(Math.abs(journey.timeSize - (journey.baseTime - 2 * 96 / 72)) < .02, JSON.stringify(journey));
  assert.equal(journey.clipped, false, 'Long request labels must not be clipped');
  assert(journey.compact < journey.original, 'Smaller text reduces a wrapped request tile: ' + JSON.stringify(journey));
  return { ...geometry, ...minimized, cleanup, footerLayout, journey, trustedTouchTick: true, mutedTouchSilent: true };
}

async function verifyClockWeather(client) {
  await client.wait(`document.querySelectorAll('.frost-control-widget').length===5 &&
    [...document.querySelectorAll('.frost-control-widget')].every(x=>x.getAttribute('aria-busy')==='false')`,
  'fixture startup has completed');
  await client.wait(`!!document.querySelector('.frost-cc-clock-seconds') &&
    document.querySelectorAll('.frost-cc-weather-day').length===5`, 'real clock and five-day weather');
  await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const saved = await client.evaluate(`({
    mode:localStorage.getItem('snfx-visual-mode'), time:SNFXTime.preferences,
    weatherStyle:document.querySelector('[data-widget-id="weather"]').style.cssText
  })`);
  try {
    await client.evaluate(`(async()=>{const {setVisualMode}=await import('/js/frost/visualMode.js');setVisualMode('balanced')})()`);
    await client.wait(`document.querySelector('.frost-cc-clock-colon').getAnimations()[0]?.currentTime>=100`, 'clock pulse is advancing');
    const clock = await client.evaluate(`(()=>{
      const digits=document.querySelector('.frost-cc-clock-digital'),font=x=>parseFloat(getComputedStyle(x).fontSize);
      window.fixtureClockNodes=[...digits.querySelectorAll('.frost-cc-clock-colon')];
      window.fixtureClockAnimations=fixtureClockNodes.map(x=>x.getAnimations()[0]);
      window.fixtureClockStart=fixtureClockAnimations[0].currentTime;
      return {secondsRatio:font(digits.querySelector('.frost-cc-clock-seconds'))/font(digits.children[0]),
        minuteRatio:font(digits.children[2])/font(digits.children[0]),
        duration:getComputedStyle(fixtureClockNodes[0]).animationDuration,
        gradient:getComputedStyle(fixtureClockNodes[0]).backgroundImage,
        opacity:parseFloat(getComputedStyle(fixtureClockNodes[0]).opacity)};
    })()`);
    assert(Math.abs(clock.secondsRatio - .6) < .001, JSON.stringify(clock));
    assert.equal(clock.minuteRatio, 1, 'Hours and minutes keep their existing size');
    assert.equal(clock.duration, '4s');
    assert.match(clock.gradient, /linear-gradient/);
    await pause(1400);
    const pulse = await client.evaluate(`(()=>{
      const current=[...document.querySelectorAll('.frost-cc-clock-colon')];
      return {retained:current.every((x,i)=>x===fixtureClockNodes[i] && x.getAnimations()[0]===fixtureClockAnimations[i]),
        elapsed:fixtureClockAnimations[0].currentTime-fixtureClockStart,
        opacity:parseFloat(getComputedStyle(current[0]).opacity)};
    })()`);
    assert(pulse.retained && pulse.elapsed >= 1000,
      `A slow pulse must not restart on the one-second clock tick: ${JSON.stringify(pulse)}`);
    assert(Math.abs(pulse.opacity - clock.opacity) > .05, 'The active pulse visibly changes opacity');
    await client.evaluate(`SNFXTime.configure({siteTimeZone:'UTC',siteTimeFormat:'12'});
      window.dispatchEvent(new Event('snfx:time-settings'))`);
    const format = await client.evaluate(`(()=>{
      const digits=document.querySelector('.frost-cc-clock-digital'),expected=SNFXTime.time(new Date());
      return {matches:digits.textContent===expected && digits.parentElement.getAttribute('aria-label').startsWith(expected+'.'),
        period:digits.children[5].textContent,
        periodRatio:parseFloat(getComputedStyle(digits.children[5]).fontSize)/parseFloat(getComputedStyle(digits).fontSize)};
    })()`);
    assert(format.matches && /[AP]M$/.test(format.period), JSON.stringify(format));
    assert.equal(format.periodRatio, 1, 'AM/PM remains full size');
    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    assert.equal(await client.evaluate(`getComputedStyle(document.querySelector('.frost-cc-clock-colon')).animationName`), 'none');
    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await client.evaluate(`(async()=>{const {setVisualMode}=await import('/js/frost/visualMode.js');setVisualMode('eco')})()`);
    const eco = await client.evaluate(`(()=>{
      const colon=document.querySelector('.frost-cc-clock-colon');
      return {mode:document.documentElement.dataset.visualMode,name:getComputedStyle(colon).animationName,
        animations:colon.getAnimations().map(x=>({type:x.constructor.name,name:x.animationName,property:x.transitionProperty}))};
    })()`);
    assert.equal(eco.name, 'none', `Eco disables the clock pulse: ${JSON.stringify(eco)}`);
    const weather = [];
    for (const mode of ['daily', 'hourly']) {
      await client.evaluate(`document.querySelectorAll('.frost-cc-weather-view button')[${mode === 'daily' ? 0 : 1}].click()`);
      for (const width of [280, 320, 344, 640]) {
        const layout = await client.evaluate(`(()=>{
          const panel=document.querySelector('[data-widget-id="weather"]');
          panel.style.cssText='position:fixed;left:24px;top:24px;z-index:99998;width:${width}px;max-width:none';
          const forecast=panel.querySelector('.frost-cc-weather-forecast');
          const measure=()=>{const boxes=[...forecast.children].map(x=>x.getBoundingClientRect());
            return {oneRow:boxes.length===5 && boxes.every(x=>Math.abs(x.top-boxes[0].top)<1),
              fits:[...forecast.querySelectorAll('.frost-cc-weather-day')].every(x=>x.scrollWidth<=x.clientWidth+1),
              overflow:[...forecast.children].filter(x=>x.scrollWidth>x.clientWidth+1)
                .map(x=>({width:x.clientWidth,scroll:x.scrollWidth,text:x.textContent})),
              rain:[...forecast.querySelectorAll('.frost-cc-weather-day-rain')].every(x=>x.textContent.includes('100%'))}};
          const result=measure();
          forecast.style.gridTemplateColumns='repeat(auto-fit,minmax(min(64px,100%),1fr))';
          const control=measure();
          forecast.style.removeProperty('grid-template-columns');
          return {...result,controlWrapped:!control.oneRow};
        })()`);
        assert(layout.oneRow && layout.fits && layout.rain, `${mode} ${width}px: ${JSON.stringify(layout)}`);
        if (width === 344) assert(layout.controlWrapped, 'Original minimum widths must fail the screenshot-sized one-row control');
        weather.push({ mode, width, ...layout });
      }
    }
    return { clock, pulse, reducedMotionStatic: true, weather };
  } finally {
    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await client.evaluate(`(async()=>{SNFXTime.configure(${JSON.stringify(saved.time)});window.dispatchEvent(new Event('snfx:time-settings'));
      const {setVisualMode}=await import('/js/frost/visualMode.js');setVisualMode(${JSON.stringify(saved.mode)});
      document.querySelector('[data-widget-id="weather"]').style.cssText=${JSON.stringify(saved.weatherStyle)};
      document.querySelector('.frost-cc-weather-view button').click();
      delete window.fixtureClockNodes;delete window.fixtureClockAnimations;delete window.fixtureClockStart})()`);
  }
}

async function verifySceneSizing(client) {
  await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const enlargedIds = ['frost-awareness', 'ai-cost-usage', 'network'];
  const results = [];
  for (const width of [280, 320, 640]) {
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: width === 320 ? 390 : 1920, height: 1200, deviceScaleFactor: 1, mobile: width === 320,
    });
    for (const id of widgetIds) {
      const result = await client.evaluate(`(async()=>{
        const [{mountControlWidget},{sceneNodes}]=await Promise.all([
          import('/js/frost/controlWidgets.js'),import('/js/frost/controlWidgetScene.js?v=4')]);
        const data=${JSON.stringify(fixtures.snapshots())}[${JSON.stringify(id)}];
        const panel=document.createElement('section');
        panel.className='frost-cc-widget frost-cc-panel';
        panel.style.cssText='position:fixed;left:0;top:0;z-index:99999;padding:16px;container:frost-widget / inline-size;width:${width}px';
        const host=document.createElement('div');panel.append(host);
        document.querySelector('.frost-cc-surface').append(panel);
        const widget=await mountControlWidget(host,new AbortController().signal,${JSON.stringify(id)});
        const graphic=panel.querySelector('.frost-control-graphic');
        const scene=panel.querySelector('.frost-control-scene');
        const anchors=panel.querySelector('.frost-control-anchors');
        const composition=panel.querySelector('.frost-control-composition');
        for(const element of [scene,anchors,graphic,composition])element.style.transitionProperty='none';
        const savedTheme=document.documentElement.dataset.theme;
        const savedScale=document.documentElement.style.getPropertyValue('--site-font-scale');
        const waitForPaint=async()=>{
          for(let i=0;i<100;i++){
            const canvas=scene.querySelector('canvas');
            if(scene.classList.contains('has-control-webgl')&&canvas?.width===Math.ceil(scene.clientWidth)
              &&canvas.height===Math.ceil(scene.clientHeight)) return canvas;
            await new Promise(resolve=>setTimeout(resolve,30));
          }
          throw Error('Resized scene did not paint');
        };
        const measure=async()=>{
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const canvas=await waitForPaint(),s=scene.getBoundingClientRect(),g=graphic.getBoundingClientRect();
          const button=panel.querySelector('[aria-pressed]').getBoundingClientRect();
          const svg=scene.querySelector('svg'),matrix=svg.getScreenCTM();
          const nodes=sceneNodes(${JSON.stringify(id)},data);
          const aligned=[...anchors.children].every((anchor,index)=>{
            const r=anchor.getBoundingClientRect(),node=nodes[index];
            const point=new DOMPoint(node.x*400,node.y*240).matrixTransform(matrix);
            return Math.abs(r.x+r.width/2-point.x)<.5&&Math.abs(r.y+r.height/2-point.y)<.5
              &&point.x>=g.left&&point.x<=g.right&&point.y>=g.top&&point.y<=g.bottom;
          });
          const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
          const overlaps=(a,b)=>a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1;
          return {width:s.width,height:s.height,graphicWidth:g.width,aligned,
            contained:s.left>=g.left-.5&&s.right<=g.right+.5&&s.top>=g.top-.5&&s.bottom<=g.bottom+.5,
            overlap:[...panel.querySelectorAll('.frost-control-metric, .frost-control-primary, .frost-control-briefing')]
              .some(element=>overlaps(element.getBoundingClientRect(),s)),
            metricSize:getComputedStyle(panel.querySelector('.frost-control-metric dd')).fontSize,
            buttonWidth:button.width,buttonHeight:button.height,
            painted:pixels.some((value,index)=>index%4===3&&value>30)};
        };
        try{
          composition.style.gridTemplateColumns='minmax(0,.8fr) minmax(0,${width >= 542 ? 1.7 : 1.4}fr) minmax(0,.8fr)';
          const baseline=await measure();
          composition.style.removeProperty('grid-template-columns');
          const enlarged=await measure();
          const layouts=[];
          for(const theme of ['dark','light'])for(const scale of [1,1.5]){
            document.documentElement.dataset.theme=theme;document.documentElement.style.setProperty('--site-font-scale',scale);
            const layout=await measure();
            const typography=[...panel.querySelectorAll('.frost-control-metric dt, .frost-control-metric dd, .frost-control-primary')].map(element=>{
              element.style.transition='none';
              const actual=parseFloat(getComputedStyle(element).fontSize);
              element.style.fontSize='max(var(--site-min-font-size),var(--widget-'+(element.tagName==='DT'?'secondary':'text')+'-size))';
              const original=parseFloat(getComputedStyle(element).fontSize);
              element.style.removeProperty('font-size');
              element.style.removeProperty('transition');
              const reduced=${JSON.stringify(id)}!=='autonomous-actions'&&
                (!element.classList.contains('frost-control-primary')||['ai-cost-usage','audi'].includes(${JSON.stringify(id)}));
              return {tag:element.tagName,actual,expected:original-(reduced?2*96/72*scale:0)};
            });
            layouts.push({...layout,theme,scale,typography});
          }
          if(savedScale)document.documentElement.style.setProperty('--site-font-scale',savedScale);
          else document.documentElement.style.removeProperty('--site-font-scale');
          if(savedTheme)document.documentElement.dataset.theme=savedTheme;
          else delete document.documentElement.dataset.theme;
          scene.style.inset=anchors.style.inset='0 -12.5%';
          const clipped=await measure();
          scene.style.removeProperty('inset');anchors.style.removeProperty('inset');
          let motion=null;
          if(['network','frost-awareness'].includes(${JSON.stringify(id)})){
            window.dispatchEvent(new CustomEvent('snfx-visual-mode-change',{detail:'balanced'}));
            const canvas=await waitForPaint(),context=canvas.getContext('2d');
            await new Promise(resolve=>setTimeout(resolve,250));
            const before=context.getImageData(0,0,canvas.width,canvas.height).data;
            await new Promise(resolve=>setTimeout(resolve,600));
            const after=context.getImageData(0,0,canvas.width,canvas.height).data;
            let visible=0,changed=0;
            for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
              if(Math.hypot((x-canvas.width/2)/canvas.width,(y-canvas.height/2)/canvas.height)<.24)continue;
              const i=(y*canvas.width+x)*4;
              if(after[i+3]>80)visible++;
              if(Math.abs(after[i+3]-before[i+3])>40)changed++;
            }
            motion={visible,changed};
            window.dispatchEvent(new CustomEvent('snfx-visual-mode-change',{detail:'eco'}));
          }
          return {baseline,enlarged,layouts,clipped,motion};
        }finally{
          widget.destroy();panel.remove();
          if(savedScale)document.documentElement.style.setProperty('--site-font-scale',savedScale);
          else document.documentElement.style.removeProperty('--site-font-scale');
          if(savedTheme)document.documentElement.dataset.theme=savedTheme;
          else delete document.documentElement.dataset.theme;
        }
      })()`);
      const check = ({ baseline, enlarged }) => {
        const factor = enlargedIds.includes(id) ? 1.25 : 1;
        for (const dimension of ['width', 'height']) {
          assert(Math.abs(enlarged[dimension] / baseline[dimension] - factor) < .005,
            `${id} ${width}px: scene ${dimension} must scale by ${factor}: ${JSON.stringify({baseline,enlarged})}`);
        }
        for (const key of ['metricSize', 'buttonWidth', 'buttonHeight']) {
          assert.equal(enlarged[key], baseline[key], `${id}: ${key} must stay unchanged`);
        }
        assert(baseline.aligned && enlarged.aligned, `${id}: source nodes and hit targets stay aligned and visible`);
        assert(baseline.painted && enlarged.painted, `${id}: measure rendered visuals, not empty canvases`);
      };
      check(result);
      const checkLayout = layout => {
        assert(layout.contained, `${id} ${width}px: the full animation must fit its graphic cell`);
        assert.equal(layout.overlap, false, `${id} ${width}px: animation must not overlap text`);
      };
      for (const layout of result.layouts) {
        checkLayout(layout);
        for (const text of layout.typography) {
          assert(Math.abs(text.actual - text.expected) < .02,
            `${id} ${width}px ${layout.theme} ${layout.scale}: exact 2pt text reduction: ${JSON.stringify(text)}`);
        }
      }
      assert.throws(() => checkLayout(result.clipped), /full animation/,
        'CONTROL: overflowing scene bounds must fail even when the canvas paints successfully: '+id+' '+JSON.stringify(result.clipped));
      if (result.motion) {
        assert(result.motion.visible >= 150, `${id} ${width}px: particles must be clearly visible outside the core: ${JSON.stringify(result.motion)}`);
        assert(result.motion.changed >= 150, `${id} ${width}px: substantial visible motion within 600ms: ${JSON.stringify(result.motion)}`);
      }
      if (enlargedIds.includes(id)) {
        assert.throws(() => check({ baseline: result.baseline, enlarged: result.baseline }),
          /must scale/, 'CONTROL: unchanged visuals must fail the size requirement');
      }
      results.push({ id, width, motion: result.motion, widthRatio: result.enlarged.width / result.baseline.width,
        heightRatio: result.enlarged.height / result.baseline.height });
    }
  }
  return results;
}

async function checkPopupLayouts(client, capture) {
  await client.evaluate(`(async()=>{
    const {attachHomeAutomationEditor}=await import('/js/frost/homeAutomationEditor.js');
    window.popupSaves=[];
    const host=document.createElement('main'); host.id='popup-fixture'; document.body.append(host);
    for(const kind of ['home','lights','energy','car','security','cameras']){
      const panel=document.createElement('section'),title=document.createElement('h2');
      title.textContent=kind;panel.append(title);host.append(panel);
      const editor=attachHomeAutomationEditor({element:panel,kind,
        sections:Array.from({length:25},(_,i)=>({id:'section-'+i,label:'Section '+i})),
        getConfig:()=>({}),onSave:value=>popupSaves.push({kind,value})});
      editor.button.dataset.popupKind=kind;
    }
  })()`);
  const evidence = [];
  for (const [width, height] of [[1440, 1000], [390, 844]]) {
    await client.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    for (const kind of ['home', 'lights', 'energy', 'car', 'security', 'cameras']) {
      await client.evaluate(`document.querySelector('[data-popup-kind="${kind}"]').click()`);
      await client.wait(`!!document.querySelector('.frost-ha-editor[open]')`, kind + ' editor opens');
      const layout = await client.evaluate(`(()=>{
        const dialog=document.querySelector('.frost-ha-editor[open]'),body=dialog.querySelector('.frost-dialog-body'),
          header=dialog.querySelector('.frost-dialog-heading'),footer=dialog.querySelector('.frost-dialog-footer');
        const r=dialog.getBoundingClientRect(),h=header.getBoundingClientRect(),f=footer.getBoundingClientRect();
        body.scrollTop=body.scrollHeight;
        const after=footer.getBoundingClientRect();
        return {x:r.x,y:r.y,width:r.width,height:r.height,viewport:innerWidth,
          bodyScrolls:body.scrollHeight>body.clientHeight,outerScrolls:dialog.scrollHeight>dialog.clientHeight+1,
          footerVisible:f.bottom<=r.bottom&&f.top>=h.bottom,footerStable:Math.abs(after.y-f.y)<1,
          fontSize:parseFloat(getComputedStyle(dialog.querySelector('input')).fontSize),
          named:!!document.getElementById(dialog.getAttribute('aria-labelledby')),
          min:dialog.querySelector('[aria-label="Minimize window"]')!==null};
      })()`);
      assert(layout.x >= 0 && layout.y >= 0 && layout.x + layout.width <= width + 1
        && layout.y + layout.height <= height + 1, JSON.stringify(layout));
      assert(Math.abs(layout.x - (width - layout.width) / 2) <= 1, 'Editor is centered: ' + JSON.stringify(layout));
      assert(layout.bodyScrolls && !layout.outerScrolls && layout.footerVisible && layout.footerStable,
        'Only the body scrolls; header/footer remain reachable: ' + JSON.stringify(layout));
      assert(layout.fontSize >= 13 && layout.named && layout.min, JSON.stringify(layout));
      if (width === 1440 && kind === 'home') {
        await client.evaluate(`document.querySelector('.frost-ha-editor[open] .frost-dialog-heading')
          .dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',altKey:true,bubbles:true}))`);
        await client.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
        const moved = await client.evaluate(`(()=>{
          const dialog=document.querySelector('.frost-ha-editor[open]'),r=dialog.getBoundingClientRect(),css=getComputedStyle(dialog);
          return {x:r.x,width:r.width,height:r.height,style:dialog.style.cssText,left:css.left,top:css.top,zoom:css.zoom,
            offsetWidth:dialog.offsetWidth,position:css.position,transform:css.transform,
            area:css.positionArea,anchor:css.positionAnchor,animation:css.animationName,transition:css.transitionProperty,
            inline:css.insetInline,block:css.insetBlock};
        })()`);
        assert(Math.abs(moved.x - layout.x - 20) <= 1 && Math.abs(moved.width - layout.width) <= 1
          && Math.abs(moved.height - layout.height) <= 1, 'Moving a density-scaled dialog does not shrink it: ' + JSON.stringify({layout,moved}));
      }
      if (kind === 'security') await capture('shared-popup-security-' + width);
      await client.evaluate(`document.querySelector('.frost-ha-editor[open] [aria-label="Minimize window"]').click()`);
      assert.equal(await client.evaluate(`document.querySelector('.frost-ha-editor[open] .frost-dialog-footer').hidden`), true);
      await client.evaluate(`document.querySelector('.frost-ha-editor[open] [aria-label="Restore window"]').click();
        document.querySelector('.frost-ha-editor[open] button[type="submit"]').click()`);
      await client.wait(`!document.querySelector('.frost-ha-editor[open]')`, 'Apply submits the external form');
      await client.wait(`document.activeElement.dataset.popupKind==="${kind}"`, 'Focus returns to the editor launcher');
      evidence.push({ kind, width, ...layout });
    }
  }
  assert.equal(await client.evaluate('popupSaves.length'), 12);
  const origin = await client.evaluate('location.origin');
  await client.send('Page.navigate', { url: origin + '/admin/index.html' });
  await client.wait(`document.readyState === 'complete' && !!document.querySelector('#add-page-btn')`,
    'Actual site Admin template launcher and module controller');
  for (const [width, height] of [[1440, 1000], [390, 844]]) {
    await client.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await client.evaluate(`document.querySelector('#add-page-btn').click()`);
    await client.wait(`document.querySelector('#template-modal').open`, 'Actual template controller opens the popup');
    const site = await client.evaluate(`(()=>{
      const dialog=document.querySelector('#template-modal'),r=dialog.getBoundingClientRect(),
        body=dialog.querySelector('.frost-dialog-body');
      return {x:r.x,y:r.y,width:r.width,height:r.height,viewport:document.documentElement.clientWidth,bodyScrolls:body.scrollHeight>body.clientHeight,
        border:getComputedStyle(dialog).borderRadius,background:getComputedStyle(dialog).backgroundColor};
    })()`);
    assert(site.x >= 0 && site.y >= 0 && site.x + site.width <= width + 1 && site.y + site.height <= height + 1,
      'Site dialog also uses the shared viewport bounds: ' + JSON.stringify(site));
    assert(Math.abs(site.x - (site.viewport - site.width) / 2) <= 1, 'Site dialog is centered: ' + JSON.stringify(site));
    await capture('shared-popup-site-' + width);
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await client.wait(`!document.querySelector('#template-modal').open`, 'Native Escape closes the site popup');
    await client.evaluate(`(()=>{
      if(!window.writingFixture){
        const field=document.createElement('textarea');field.value='Synthetic editable draft';
        document.body.append(field);
        window.writingFixture=snfxWritingAssistant.attachTextControl(field,{label:'Synthetic draft'});
      }
      writingFixture.host.querySelector('.writing-assistant-trigger').click();
    })()`);
    const writing = await client.evaluate(`(()=>{
      const dialog=writingFixture.host.querySelector('.writing-assistant-panel'),r=dialog.getBoundingClientRect();
      return {open:dialog.open,x:r.x,y:r.y,right:r.right,bottom:r.bottom,
        header:!!dialog.querySelector('.frost-dialog-heading'),footer:!!dialog.querySelector('.frost-dialog-footer')};
    })()`);
    assert(writing.open && writing.header && writing.footer && writing.x >= 0 && writing.y >= 0
      && writing.right <= width && writing.bottom <= height, 'Writing uses the common bounded shell: ' + JSON.stringify(writing));
    await client.evaluate(`writingFixture.host.querySelector('.writing-assistant-cancel').click()`);
  }
  await client.send('Page.navigate', { url: origin + '/index.html?popup-fixture' });
  await client.wait(`document.readyState === 'complete' && !!document.querySelector('.blog-card')`, 'Actual article reader launcher');
  await client.wait(`window.SNFXAuthenticated===true && !!document.querySelector('.heart-domain-experience')`,
    'Authenticated homepage initializes the real Home integration');
  await client.evaluate(`window.loadHeart();window.resetHeart();window.loadHeart()`);
  assert.equal(await client.evaluate('window.SNFXAuthenticated'), true, 'Home startup and teardown cannot turn a verified login anonymous');
  await client.evaluate(`window.articleClosed=0;document.addEventListener('snfx-article-close',()=>articleClosed++)`);
  for (const [width, height] of [[1440, 1000], [390, 844]]) {
    await client.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await client.evaluate(`document.querySelector('.blog-card').click()`);
    await client.wait(`document.querySelector('#blogReaderOverlay').open`, 'Actual article opens a native modal');
    const article = await client.evaluate(`(()=>{
      const dialog=document.querySelector('#blogReaderOverlay'),body=dialog.querySelector('.frost-dialog-body'),
        footer=dialog.querySelector('.frost-dialog-footer'),r=dialog.getBoundingClientRect(),f=footer.getBoundingClientRect();
      body.scrollTop=body.scrollHeight;
      return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,scrolls:body.scrollHeight>body.clientHeight,
        footerVisible:f.top>=r.top&&f.bottom<=r.bottom,footerStable:Math.abs(footer.getBoundingClientRect().y-f.y)<1};
    })()`);
    assert(article.x >= 0 && article.y >= 0 && article.right <= width && article.bottom <= height
      && article.scrolls && article.footerVisible && article.footerStable, 'Article shares bounded shell and fixed footer: ' + JSON.stringify(article));
    await capture('shared-popup-article-' + width);
    await client.evaluate(`document.querySelector('#blogReaderBack').click()`);
    await client.wait(`!document.querySelector('#blogReaderOverlay').open`, 'Article closes through its normal Back action');
  }
  assert.equal(await client.evaluate('articleClosed'), 2, 'Article analytics receive one close event per dismissal');
  return evidence;
}

async function checkHomeAutomationLayouts(client, capture) {
  await client.evaluate(`(async()=>{
    const {createHomeAutomationDomainWidget,createHomeSecurityWidget}=await import('/js/frost/homeAutomationRuntime.js?v=6');
    const attrs={vehicleId:'synthetic-vehicle',vehicleLabel:'Example vehicle',stale:false};
    const cap=(id,kind,state,unit=null,attributes={})=>({id,kind,label:id.replace(/-/g,' '),state,unit,
      available:true,observedAt:new Date().toISOString(),attributes:{stale:false,...attributes},controls:[]});
    const vehicles=[
      ['mileage','mileage',12345,'km'],['movement','movement','off'],['locks','lock_state','locked'],
      ['charging','charging','on'],['charge-time','charging_time','1:20'],['openings','opening','off'],
      ['battery','battery',60,'%'],['range','range',250,'km'],['climate','climate','off'],
      ['tyres','indicator','Normal'],['location','location','home'],['picture','image',null]
    ].map(([id,role,state,unit])=>cap(id,'vehicle.'+role,state,unit??null,
      {...attrs,...(role==='location'?{latitude:0,longitude:0}:{})}));
    const coverage={configured:1,total:1,available:1};
    const security=[
      cap('alarm','security.alarm','disarmed'),cap('front-door','security.lock','locked'),
      cap('door','security.opening','on',null,{deviceClass:'door',coverage}),
      cap('window','security.opening','off',null,{deviceClass:'window',coverage}),
      cap('hall','security.motion','off'),cap('entry','security.motion','on'),
      cap('camera-one','security.camera_privacy','on'),cap('camera-two','security.camera_privacy','off')
    ];
    const lightControls=[{action:'turn_on'},{action:'turn_off'},{action:'set_brightness'},{action:'set_rgb_color'},
      {action:'set_color_temperature',parameters:{color_temp_kelvin:{min:2200,max:6500}}}];
    const scenes=Array.from({length:14},(_,i)=>({...cap('scene-'+i,'light.scene','unknown'),controls:[{action:'activate_scene'}]}));
    const lights=[{...cap('room','light.group','on',null,{brightness:128,rgb_color:[255,0,0],
      color_temp_kelvin:4000,sceneIds:scenes.map(x=>x.id)}),controls:lightControls},...scenes];
    lights.forEach(x=>x.observedAt=new Date(Date.now()-48*3600000).toISOString());
    window.haFixture={version:1,revision:'synthetic-exposure',generatedAt:new Date().toISOString(),
      capabilities:[...vehicles,...security,...lights],groups:{vehicles:vehicles.map(x=>x.id),security:security.map(x=>x.id),
        lights:lights.map(x=>x.id)},stale:false};
    window.haActions=[];
    const listeners=new Set(),source={subscribe(fn){listeners.add(fn);fn(haFixture,'','');return()=>listeners.delete(fn)},refresh(){},
      async action(input){haActions.push(input);const item=haFixture.capabilities.find(x=>x.id===input.capabilityId);
        if(input.action==='set_brightness')item.attributes.brightness=input.parameters.brightness;
        if(input.action==='set_rgb_color')item.attributes.rgb_color=input.parameters.rgb_color;
        if(input.action==='set_color_temperature')item.attributes.color_temp_kelvin=input.parameters.color_temp_kelvin;
        haPublish();return {success:true}}};
    window.haPublish=()=>listeners.forEach(fn=>fn(haFixture,'',''));
    for(const node of [...document.body.children]) node.hidden=true;
    const host=document.createElement('main');host.id='ha-layout-fixture';
    host.style.cssText='position:fixed;inset:0;z-index:2147483640;overflow:auto;background:var(--bg);display:flex;gap:16px;flex-wrap:wrap;align-content:start;align-items:flex-start;padding:16px';
    document.body.append(host);window.haViews=[];
    for(const kind of ['car','security','lights']){
      const card=document.createElement('article');card.className='frost-cc-widget';card.dataset.haFixture=kind;
      card.style.cssText='position:relative;inset:auto;display:block;width:440px;height:auto;flex:none;container-type:inline-size;padding:12px;border:1px solid var(--border);border-radius:var(--radius)';
      const view=kind==='security'?createHomeSecurityWidget({source}):createHomeAutomationDomainWidget(kind,{source});
      card.append(view.element);host.append(card);view.configure(kind==='lights'?{showColorControl:true,showColorTempControl:true}:{});
      view.start();haViews.push(view);
    }
  })()`);
  const evidence = [];
  for (const [width, cardWidth] of [[1200, 440], [390, 332]]) {
    await client.send('Emulation.setDeviceMetricsOverride', { width, height: 1100, deviceScaleFactor: 1, mobile: width < 600 });
    await client.evaluate(`document.querySelectorAll('[data-ha-fixture]').forEach(x=>x.style.width='${cardWidth}px')`);
    await client.wait(`document.querySelector('.frost-ha-vehicle-image img').complete`, 'Configured Companion picture');
    const layout = await client.evaluate(`(()=>{
      const car=document.querySelector('[data-ha-fixture="car"]'),security=document.querySelector('[data-ha-fixture="security"]'),
        indicators=car.querySelector('.frost-ha-indicators'),buttons=car.querySelector('.frost-ha-button-grid');
      return {carHeight:car.clientHeight,carOverflow:car.scrollWidth>car.clientWidth,
        sections:[...car.querySelectorAll('.frost-ha-section')].map(x=>[x.dataset.section,x.offsetHeight]),
        securityOverflow:security.scrollWidth>security.clientWidth,securityHeight:security.clientHeight,
        indicators:getComputedStyle(indicators).gridTemplateColumns.split(' ').length,
        tiles:getComputedStyle(buttons).gridTemplateColumns.split(' ').length,
        readings:indicators.children.length,pills:car.querySelectorAll('.frost-ha-range-pill').length,
        redundantStatus:car.textContent.includes('Companion connected. Readings refresh automatically.'),
        image:car.querySelector('img').getAttribute('src'),imageLoaded:car.querySelector('img').naturalWidth>0,
        counts:[...security.querySelectorAll('.frost-ha-opening-chip')].map(x=>x.textContent),
        unauthorized:[...security.querySelectorAll('.frost-ha-security-controls button')].some(x=>!x.disabled)};
    })()`);
    await capture('home-automation-layout-' + width);
    assert(!layout.carOverflow && !layout.securityOverflow, JSON.stringify(layout));
    assert(layout.carHeight < (width > 600 ? 800 : 1000) && layout.securityHeight < 950,
      'Reference composition stays compact: ' + JSON.stringify(layout));
    assert.equal(layout.indicators, width > 600 ? 3 : 2);
    assert.equal(layout.tiles, width > 600 ? 3 : 2);
    assert.equal(layout.readings, 6);
    assert.equal(layout.pills, 1);
    assert(!layout.redundantStatus && !layout.unauthorized);
    assert(layout.imageLoaded, 'The authenticated picture must decode, not merely finish an error load');
    assert.deepEqual(layout.counts, ['1', '0']);
    assert.match(layout.image, /^\/api\/frost\/home-automation\/vehicle-images\/picture\?revision=/);
    await client.evaluate(`(()=>{const light=document.querySelector('[data-ha-fixture="lights"]');light.scrollIntoView({block:'start'});
      light.querySelector('.frost-ha-light').open=true;light.querySelector('[data-ha-disclosure="scenes"]').open=true;})()`);
    const scenes = await client.evaluate(`(()=>{
      const card=document.querySelector('[data-ha-fixture="lights"]'),track=card.querySelector('[data-ha-scene-track]');
      return {overflow:card.scrollWidth>card.clientWidth,scrolls:track.scrollWidth>track.clientWidth,
        count:track.children.length,disabled:[...track.children].some(x=>x.disabled),
        transforms:[...track.children].map(x=>getComputedStyle(x).transform),
        stale:card.textContent.includes('Stale data source')};
    })()`);
    assert(!scenes.overflow && scenes.scrolls && !scenes.disabled && !scenes.stale, JSON.stringify(scenes));
    assert.equal(scenes.count, 14);
    assert(scenes.transforms.every(value => value !== 'none') && new Set(scenes.transforms).size > 1,
      'Coverflow applies measured depth, rather than displaying a flat row');
    await capture('home-automation-lights-' + width);
    await client.evaluate(`document.querySelector('[data-ha-fixture="car"]').scrollIntoView({block:'start'})`);
    await capture('home-automation-car-' + width);
    await client.evaluate(`document.querySelector('[data-ha-fixture="security"]').scrollIntoView({block:'start'})`);
    await capture('home-automation-security-' + width);
    evidence.push({ width, ...layout });
  }
  await client.evaluate(`(()=>{const input=document.querySelector('[data-ha-controls="room"] input[data-ha-percent]');
    input.value='25';input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  assert.equal(await client.evaluate(`document.querySelector('[data-ha-controls="room"] output').textContent`), '25%');
  assert.equal(await client.evaluate('haActions.length'), 0, 'Dragging a slider does not execute before change');
  await client.evaluate(`document.querySelector('[data-ha-controls="room"] input[data-ha-percent]').dispatchEvent(new Event('change',{bubbles:true}));`);
  await client.wait('haActions.length===1', 'Percent brightness command');
  assert.deepEqual(await client.evaluate('haActions[0].parameters'), { brightness: 64 });
  await client.evaluate(`document.querySelector('[data-ha-slider-select="color"]').click();haPublish();`);
  assert.equal(await client.evaluate(`document.querySelector('[data-ha-slider-select="color"]').getAttribute('aria-pressed')`), 'true');
  assert.equal(await client.evaluate(`document.querySelector('[data-ha-slider="color"]').hidden`), false);
  await client.evaluate(`(()=>{const input=document.querySelector('input[data-ha-hue]');input.value='120';input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await client.wait('haActions.length===2', 'Hue slider uses the existing RGB action');
  assert.deepEqual(await client.evaluate('haActions[1].parameters'), { rgb_color: [0, 255, 0] });
  await client.evaluate(`(()=>{document.querySelector('[data-ha-slider-select="temperature"]').click();
    const input=document.querySelector('.frost-ha-temperature');input.value='5000';input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await client.wait('haActions.length===3', 'Temperature slider command');
  assert.deepEqual(await client.evaluate('haActions[2].parameters'), { color_temp_kelvin: 5000 });
  await client.evaluate(`document.querySelector('[data-ha-scene-step="1"]').click();`);
  const scroll = await client.evaluate(`document.querySelector('[data-ha-scene-track]').scrollLeft`);
  assert(scroll > 0, 'Next scene scrolls the real coverflow');
  assert.equal(await client.evaluate('haActions.length'), 3, 'Browsing scenes does not activate them');
  await client.evaluate('haPublish()');
  assert(Math.abs(await client.evaluate(`document.querySelector('[data-ha-scene-track]').scrollLeft`) - scroll) <= 2,
    'Scene position survives confirmed snapshot refresh within browser snap rounding');
  const point = await client.evaluate(`(()=>{
    const track=document.querySelector('[data-ha-scene-track]');track.scrollIntoView({block:'center'});
    const box=track.getBoundingClientRect();return {x:box.x+box.width/2,y:box.y+box.height/2};
  })()`);
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x - 100, y: point.y, button: 'left', buttons: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x - 100, y: point.y, button: 'left', clickCount: 1 });
  assert.equal(await client.evaluate('haActions.length'), 3, 'Dragging the coverflow never activates a scene');
  assert(await client.evaluate(`document.querySelector('[data-ha-scene-track]').scrollLeft`) > scroll);
  await client.evaluate(`document.querySelector('[data-ha-scene-track] button').click()`);
  await client.wait('haActions.length===4', 'A deliberate scene activation still works after a drag');
  assert.equal(await client.evaluate('haActions[3].action'), 'activate_scene');
  await client.evaluate(`document.querySelector('[data-ha-vehicle-detail="charging"]').click()`);
  await client.wait(`!!document.querySelector('.frost-ha-capability-detail[open]')`, 'Vehicle tile opens the shared details modal');
  assert.equal(await client.evaluate(`document.querySelector('.frost-ha-capability-detail').textContent.includes('60 %')`), true);
  await client.evaluate(`haFixture.capabilities.find(x=>x.id==='battery').state=61;haPublish()`);
  assert.equal(await client.evaluate(`document.querySelector('.frost-ha-capability-detail').textContent.includes('61 %')`), true);
  await client.evaluate(`haFixture.groups.vehicles=[];haPublish()`);
  assert.equal(await client.evaluate(`!!document.querySelector('.frost-ha-capability-detail[open]')`), false,
    'Removing exposure clears the private detail modal');
  await client.evaluate(`haViews.forEach(view=>view.clear());document.querySelector('#ha-layout-fixture').remove()`);
  return evidence;
}

async function main() {
  const browserPath = process.env.CONTROL_WIDGET_BROWSER || (process.platform === 'win32'
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : '/usr/bin/chromium');
  await fs.access(browserPath);
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-control-browser-'));
  const server = http.createServer((req, res) => { serve(req, res).catch(error => { console.error(error); res.writeHead(500); res.end(); }); });
  server.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const browser = spawn(browserPath, ['--headless=new', '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let client;
  try {
    let debugPort;
    for (let i = 0; i < 100; i++) {
      try { debugPort = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); if (debugPort) break; }
      catch (error) { if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error; }
      await pause(100);
    }
    assert(debugPort, 'Headless browser must expose its own isolated debugger');
    const target = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(item => item.type === 'page');
    client = await connect(target.webSocketDebuggerUrl);
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1200, deviceScaleFactor: 1, mobile: false });
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      const OriginalDate = Date;
      window.Date = class extends OriginalDate { constructor(...args) { super(...(args.length ? args : [${fixtures.now}])); } static now() { return ${fixtures.now}; } };
      localStorage.setItem('snfx-visual-mode', 'eco');
      localStorage.setItem('frost-muted', 'true');
      const getContext=HTMLCanvasElement.prototype.getContext, observed=new WeakSet();
      window.fixtureGPUContexts=[];
      HTMLCanvasElement.prototype.getContext=function(...args){
        const context=getContext.apply(this,args);
        if(context && /^webgl/.test(args[0]) && !observed.has(context)){
          observed.add(context); window.fixtureGPUContexts.push(new WeakRef(context));
        }
        return context;
      };
    ` });
    const base = `http://127.0.0.1:${server.address().port}/frost`;
    const directory = process.env.CONTROL_WIDGET_CAPTURE_DIR ? path.resolve(process.env.CONTROL_WIDGET_CAPTURE_DIR) : null;
    if (directory) await fs.mkdir(directory, { recursive: true });
    const capture = async (name, clip) => {
      if (!directory) return;
      const shot = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, ...(clip ? { clip } : {}) });
      await fs.writeFile(path.join(directory, name + '.png'), Buffer.from(shot.data, 'base64'));
    };
    if (process.argv.includes('--popup-layout') || process.argv.includes('--home-automation-layout')) {
      await client.send('Page.navigate', { url: base });
      await client.wait('document.readyState === "complete"', 'offline popup fixture page');
      const result = process.argv.includes('--popup-layout')
        ? await checkPopupLayouts(client, capture) : await checkHomeAutomationLayouts(client, capture);
      console.log(JSON.stringify({ passed: true, result, captures: directory }, null, 2));
      return;
    }
    const measure = () => client.evaluate(`(async()=>{
      const samples=[]; let previous=performance.now(); const start=previous;
      await new Promise(resolve=>{function frame(now){samples.push(now-previous);previous=now;if(now-start<3000)requestAnimationFrame(frame);else resolve()}requestAnimationFrame(frame)});
      samples.sort((a,b)=>a-b);
      return {dashboardFrames:samples.length,medianFrameMs:samples[Math.floor(samples.length*.5)],p95FrameMs:samples[Math.floor(samples.length*.95)],
        heapBytes:performance.memory?.usedJSHeapSize || null,widgets:document.querySelectorAll('[data-widget-id]').length,
        gpuContexts:fixtureGPUContexts.map(x=>x.deref()).filter(x=>x&&!x.isContextLost()).length,
        visualCards:document.querySelectorAll('.has-control-webgl').length};
    })()`);
    const cardCaptures = async theme => {
      await client.evaluate(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);
      for (const id of widgetIds) {
        await client.evaluate(`document.querySelector('[data-widget-id="${id}"]').scrollIntoView({block:'center'})`);
        await client.wait(`!!document.querySelector('[data-widget-id="${id}"] .has-control-webgl')`, id + ' visible scene');
        await pause(150);
        const clip = await client.evaluate(`(()=>{const x=document.querySelector('[data-widget-id="${id}"]'),r=x.getBoundingClientRect();
          let badge=document.getElementById('card-fixture'); if(badge)badge.remove();
          badge=document.createElement('span');badge.id='card-fixture';badge.textContent='Synthetic fixture · not live';badge.style.cssText='font:10px sans-serif;color:var(--text);display:block;margin-top:8px';x.append(badge);
          const b=x.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:Math.min(b.height,innerHeight-b.y),scale:1}})()`);
        await capture(id + '-' + theme, clip);
        await client.evaluate(`document.getElementById('card-fixture')?.remove()`);
      }
      await client.evaluate(`[...document.querySelectorAll('.frost-control-widget')].forEach(x=>x.closest('[data-widget-id]').parentElement.scrollTop=0)`);
    };
    const badge = `let badge=document.getElementById('fixture-badge'); if(!badge){badge=document.createElement('span');badge.id='fixture-badge';badge.style.cssText='position:fixed;right:16px;bottom:12px;z-index:99999;background:#202a3c;color:white;font:12px sans-serif;padding:8px;border-radius:6px';badge.textContent='Synthetic fixture data · not live';document.body.append(badge)}`;
    if (process.env.CONTROL_WIDGET_CONTACTS_ONLY === 'true') {
      await client.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
      await client.send('Page.navigate', { url: base });
      await client.wait('document.readyState === "complete"', 'fixture page');
      await client.evaluate(`(async()=>{
        const css=document.createElement('link');css.rel='stylesheet';css.href='/ui/styles/communication-contacts.css';
        document.head.append(css);await new Promise((resolve,reject)=>{css.onload=resolve;css.onerror=reject});
        const {createContactsView}=await import('/js/communication/contacts.js');
        const host=document.createElement('div');host.id='contacts-fixture';
        host.style.cssText='position:fixed;inset:0;z-index:99999;overflow:auto;background:#111';document.body.append(host);
        const caps={fields:['givenName','company'],create:true,update:true,delete:true,moveSource:true,limits:{}};
        const accounts=[{id:'one',provider:'apple',label:'One',capabilities:caps},{id:'two',provider:'microsoft',label:'Two',capabilities:caps}];
        const contacts=Array.from({length:120},(_,i)=>({id:'c'+i,revision:'"r"',data:{givenName:(i<60?'A':'B')+String(i).padStart(3,'0'),company:'Fixture company'}}));
        window.contactFixtureCalls=[];
        const view=createContactsView({document,request:async input=>{
          contactFixtureCalls.push(input);
          if(input.operation==='accounts')return {accounts};
          if(input.operation==='list')return {contacts:input.accountId==='one'?contacts:[],continuation:''};
          if(input.operation==='get')return {contact:contacts.find(item=>item.id===input.contactId)};
          if(input.operation==='transfer-plan')return {planId:input.contactId,issues:[],capabilities:caps};
          throw Error('Unexpected request '+input.operation);
        }});
        host.append(view.element);window.contactFixture=view;await view.start();
      })()`);
      const before = await client.evaluate(`(()=>{const pane=document.querySelector('#contacts-fixture .communication-contacts__table-scroll');
        return {height:pane.clientHeight,scrollHeight:pane.scrollHeight,rows:pane.querySelectorAll('tbody tr').length,
          requests:contactFixtureCalls.filter(x=>x.operation==='list').length}})()`);
      assert(before.height > 0 && before.scrollHeight > before.height && before.rows === 50, JSON.stringify(before));
      await client.evaluate(`(()=>{const pane=document.querySelector('#contacts-fixture .communication-contacts__table-scroll');pane.scrollTop=pane.scrollHeight})()`);
      await client.wait(`document.querySelectorAll('#contacts-fixture tbody tr').length===100`, 'contacts append while scrolling');
      await client.evaluate(`(()=>{const pane=document.querySelector('#contacts-fixture .communication-contacts__table-scroll');pane.scrollTop=pane.scrollHeight})()`);
      await client.wait(`document.querySelector('#contacts-fixture .communication-contacts__letter').textContent==='B'`, 'scroll letter follows visible contact');
      assert.equal(await client.evaluate(`contactFixtureCalls.filter(x=>x.operation==='list').length`), before.requests);
      await client.evaluate(`document.querySelector('#contacts-fixture .communication-contacts__cell').click()`);
      await client.wait(`document.querySelector('#contacts-fixture [role="dialog"]')?.textContent.includes('Fixture company')`, 'contact details viewer');
      await client.wait(`Math.abs(parseFloat(getComputedStyle(document.querySelector('#contacts-fixture .frost-dialog-resize')).width)-14)<.02`,
        'resize grip transition settles');
      const resize = await client.evaluate(`(()=>{const button=document.querySelector('#contacts-fixture .frost-dialog-resize'),style=getComputedStyle(button);
        return {width:parseFloat(style.width),height:parseFloat(style.height),path:button.querySelector('path').getAttribute('d')}})()`);
      assert.equal(resize.path, 'M4 4 20 20 M4 11V4h7 M13 20h7v-7');
      assert(Math.abs(resize.width - 14) < .02 && Math.abs(resize.height - 14) < .02, JSON.stringify(resize));
      await client.evaluate('window.contactFixture.stop()');
      console.log(JSON.stringify({passed:true,before,resize},null,2));
      return;
    }
    if (process.env.CONTROL_WIDGET_MAIL_SCROLL_ONLY === 'true') {
      await client.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
      await client.send('Page.navigate', { url: base });
      await client.wait('document.readyState === "complete"', 'fixture page');
      await client.evaluate(`(async()=>{
        const css=document.createElement('link'); css.rel='stylesheet'; css.href='/ui/styles/communication-mail.css';
        document.head.append(css); await new Promise((resolve,reject)=>{css.onload=resolve;css.onerror=reject});
        const {createMailView}=await import('/js/communication/mail.js');
        const host=document.createElement('div'); host.id='mail-scroll-fixture';
        host.style.cssText='position:fixed;inset:0;z-index:99999;overflow:auto;background:#111';
        document.body.append(host); window.mailFixtureCalls=[];
        window.makeMailFixture=firstCount=>{
          window.mailFixture?.stop();host.replaceChildren();window.mailFixtureCalls=[];
          const view=createMailView({surface:'page',request:async input=>{
            window.mailFixtureCalls.push(input);
            const base={source:'communication-mail',operation:input.operation};
            if(input.operation==='accounts')return {...base,accounts:[{id:'fixture',provider:'google',label:'Fixture',
              capabilities:{list:true,search:true,sort:true}}]};
            if(input.operation==='folders')return {...base,folders:[]};
            if(input.operation==='list'){
              const start=input.cursor?firstCount:0,count=input.cursor?25:firstCount;
              return {...base,messages:Array.from({length:count},(_,i)=>({id:'m'+(start+i),
                subject:'Fixture '+(start+i),from:[],date:'2026-12-02T10:00:00Z'})),nextCursor:input.cursor?null:'next-page'};
            }
            throw Error('Unexpected request '+input.operation);
          }});
          host.append(view.element);window.mailFixture=view;view.start();
        };
        window.makeMailFixture(25);
      })()`);
      await client.wait(`document.querySelectorAll('#mail-scroll-fixture .communication-mail-message').length===25`, 'first email page');
      const before = await client.evaluate(`(()=>{const pane=document.querySelector('#mail-scroll-fixture .communication-mail-list');
        return {height:pane.clientHeight,scrollHeight:pane.scrollHeight,requests:mailFixtureCalls.filter(x=>x.operation==='list').length}})()`);
      assert(before.height > 0 && before.scrollHeight > before.height, 'Email list must have real overflow: ' + JSON.stringify(before));
      assert.equal(before.requests, 1, 'Opening does not download the full mailbox');
      await client.evaluate(`(()=>{const pane=document.querySelector('#mail-scroll-fixture .communication-mail-list');pane.scrollTop=pane.scrollHeight})()`);
      await client.wait(`document.querySelectorAll('#mail-scroll-fixture .communication-mail-message').length===50`, 'scroll loads next page');
      assert.equal(await client.evaluate(`mailFixtureCalls.filter(x=>x.operation==='list')[1].cursor`), 'next-page');
      await client.send('Emulation.setDeviceMetricsOverride', { width: 440, height: 700, deviceScaleFactor: 1, mobile: false });
      const mobile = await client.evaluate(`(()=>{const pane=document.querySelector('#mail-scroll-fixture .communication-mail-list');
        return {height:pane.clientHeight,scrollHeight:pane.scrollHeight}})()`);
      assert(mobile.height > 0 && mobile.scrollHeight > mobile.height, 'Narrow email list remains scrollable: ' + JSON.stringify(mobile));
      await client.evaluate('window.makeMailFixture(2)');
      await client.wait(`document.querySelectorAll('#mail-scroll-fixture .communication-mail-message').length===27`, 'short first page fills viewport');
      assert.equal(await client.evaluate(`mailFixtureCalls.filter(x=>x.operation==='list').length`), 2);
      await client.evaluate('window.mailFixture.stop()');
      console.log(JSON.stringify({ passed: true, before, mobile }, null, 2));
      return;
    }
    if (process.env.CONTROL_WIDGET_CLOCK_WEATHER_ONLY === 'true') {
      await client.send('Page.navigate', { url: base });
      console.log(JSON.stringify({ passed: true, clockWeather: await verifyClockWeather(client) }, null, 2));
      return;
    }
    if (process.env.CONTROL_WIDGET_SCENE_SIZE_ONLY === 'true') {
      await client.send('Page.navigate', { url: base });
      await client.wait('document.querySelectorAll(".frost-control-widget").length === 5', 'real widget fixture');
      const sceneSizing = await verifySceneSizing(client);
      if (directory) {
        await cardCaptures('dark');
        await cardCaptures('light');
      }
      console.log(JSON.stringify({ passed: true, sceneSizing }, null, 2));
      return;
    }
    if (process.env.CONTROL_WIDGET_REFINEMENTS_ONLY === 'true') {
      await client.send('Page.navigate', { url: base });
      await client.wait('document.querySelectorAll(".frost-control-widget").length === 5', 'real widget fixture');
      console.log(JSON.stringify({ passed: true, refinements: await verifyRefinements(client, capture) }, null, 2));
      return;
    }
    if (process.env.CONTROL_WIDGET_PRESENTATION_ONLY === 'true') {
      await client.send('Page.navigate', { url: base });
      await client.wait('document.querySelectorAll(".frost-control-widget").length === 5', 'real widget fixture');
      const sceneSizing = await verifySceneSizing(client);
      const refinements = await verifyRefinements(client, capture);
      const visuals = await verifyVisuals();
      console.log(JSON.stringify({ passed: true, sceneSizing, refinements, visuals }, null, 2));
      return;
    }
    await client.send('Page.navigate', { url: base + '?baseline=1' });
    await client.wait('!!window.Frost && !!document.querySelector(".frost-cc-surface")', 'real Frost baseline');
    await client.evaluate(badge);
    await pause(700); await capture('dashboard-before-dark');
    await pause(3000);
    const baseline = await measure();
    await client.evaluate(`document.documentElement.dataset.theme='light'`);
    await pause(200); await capture('dashboard-before-light');
    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const visuals = await verifyVisuals();
    await client.send('Page.navigate', { url: base });
    await client.wait('document.querySelectorAll(".frost-control-widget").length === 5 && [...document.querySelectorAll(".frost-control-widget")].every(x=>x.getAttribute("aria-busy")==="false")', 'five native cards');
    const sceneSizing = await verifySceneSizing(client);
    const clockWeather = await verifyClockWeather(client);
    const refinements = await verifyRefinements(client, capture);
    await client.evaluate(badge);
    assert.equal(await client.evaluate('document.querySelectorAll(".frost-control-widget").length'), 5);
    const typography = async theme => {
      await client.evaluate(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);
      await client.wait(`[...document.querySelectorAll('[data-widget-id] .frost-cc-title')].every(x=>
        getComputedStyle(x).color===${JSON.stringify(theme === 'light' ? 'rgb(86, 97, 118)' : 'rgb(102, 102, 102)')})`,
      'mounted headings finish their theme transition');
      await client.evaluate(`(()=>{
        const probe=document.createElement('section');
        probe.id='typography-fixture';
        probe.className='frost-cc-widget frost-cc-panel';
        probe.style.cssText='position:fixed;left:24px;top:24px;width:360px;z-index:99998;padding:16px;background:var(--card-bg)';
        probe.innerHTML=\`
          <h2 class="frost-cc-title">Synthetic typography fixture</h2>
          <div class="frost-cc-widget-heading"><h2 class="frost-cc-title">Widget heading</h2></div>
          <div class="frost-cc-system"><h3>Infrastructure item</h3></div>
          <a class="frost-cc-github-repo-link">Repository item</a>
          <div class="frost-todo-row"><button class="frost-todo-task-copy"><span class="frost-todo-task-title">Task item</span><small>Task subitem</small></button></div>
          <div class="frost-media-widget"><div class="frost-media-result"><div><strong>Music item</strong><span>Music subitem</span></div></div></div>
          <div class="frost-cc-agent-metrics"><div class="frost-cc-agent-metric"><span class="frost-cc-agent-metric-value">Agent value</span></div></div>
          <div class="frost-cc-agent-briefing"><span class="frost-cc-agent-metric-value">Supporting agent briefing</span></div>
          <dl class="frost-cc-kv"><dt>Field label</dt><dd>Field value</dd></dl>
          <p class="frost-request-flow-request">Actual model was not reported in this request evidence. No native tool calls were observed. This does not confirm that a requested action ran.</p>
          <p class="frost-media-help">Supporting playback text</p>
          <div class="frost-media-track"><span class="frost-media-album">Album subitem</span></div>
          <p class="frost-native-message" data-state="error">Visible error</p>
          <div class="frost-cc-weather-view"><button>Daily</button><button aria-pressed="true">Hourly</button></div>
          <div class="frost-control-widget" data-kind="network"><div class="frost-control-toolbar"><button class="frost-control-button">Refresh</button><select><option>Balanced</option></select></div></div>
          <div class="frost-native-toolbar"><input aria-label="Synthetic field" placeholder="Search"><select><option>List</option></select><button data-widget-icon="refresh" aria-label="Synthetic refresh"></button></div>
          <div class="frost-native-field"><textarea aria-label="Synthetic multiline field"></textarea></div>
          <pre><code>const sample = true;</code></pre>\`;
        document.querySelector('.frost-cc-surface').append(probe);
      })()`);
      const readTypography = () => client.evaluate(`(()=>{
        const root=document.getElementById('typography-fixture');
        const style=x=>{const s=getComputedStyle(x);return {className:x.className,family:s.fontFamily,size:s.fontSize,weight:s.fontWeight,
          style:s.fontStyle,line:s.lineHeight,color:s.color,opacity:s.opacity,tracking:s.letterSpacing,transform:s.textTransform,
          height:s.height,border:s.borderTopWidth,background:s.backgroundColor}};
        return {
          headings:[...document.querySelectorAll('[data-widget-id] .frost-cc-title, #typography-fixture .frost-cc-title')].map(style),
          primary:[...root.querySelectorAll('.frost-cc-system h3,.frost-cc-github-repo-link,.frost-todo-task-title,.frost-media-result strong,.frost-cc-agent-metric-value,.frost-cc-kv dd')].filter(x=>!x.closest('.frost-cc-agent-briefing')).map(style),
          controlStatuses:[...document.querySelectorAll('[data-widget-id] .frost-control-primary')].map(x=>({...style(x),kind:x.closest('.frost-control-widget').dataset.kind})),
          secondary:[...root.querySelectorAll('.frost-todo-task-copy small,.frost-media-result span,.frost-cc-kv dt,.frost-media-album')].map(style),
          supporting:[...root.querySelectorAll('.frost-request-flow-request,.frost-media-help,.frost-cc-agent-briefing .frost-cc-agent-metric-value')].map(style),
          buttons:[...root.querySelectorAll('.frost-cc-weather-view button,.frost-control-button')].map(style),
          fields:[...root.querySelectorAll('input,select')].map(style),
          textarea:style(root.querySelector('textarea')),code:style(root.querySelector('code')),
          error:style(root.querySelector('.frost-native-message')),
          selected:style(root.querySelector('[aria-pressed="true"]')),
          icon:style(root.querySelector('[data-widget-icon]')),
          supportingWidth:root.querySelector('.frost-request-flow-request').scrollWidth,
          cardWidth:root.clientWidth
        };
      })()`);
      const assertTypography = (result, mobile = false) => {
        const heading = result.headings[0];
        assert.equal(heading.weight, '700', 'Clock heading weight remains the baseline');
        for (const h of result.headings) for (const key of ['family', 'size', 'weight', 'style', 'line', 'color', 'tracking', 'transform']) {
          assert.equal(h[key], heading[key], 'Every mounted widget heading matches Clock: ' + key);
        }
        for (const item of result.primary) {
          assert.equal(item.family, result.primary[0].family, 'Primary items share one UI family');
          assert.equal(item.size, '13px'); assert.equal(item.weight, '500');
          assert.equal(item.style, 'normal'); assert.equal(item.color, result.primary[0].color);
        }
        assert.equal(result.controlStatuses.length, widgetIds.length, 'Measure every mounted control widget status');
        for (const item of result.controlStatuses) {
          for (const key of ['family', 'size', 'weight', 'style', 'line', 'tracking', 'transform']) {
            if (['ai-cost-usage', 'audi'].includes(item.kind) && ['size', 'line'].includes(key)) {
              const expected = (13 - 2 * 96 / 72) * (key === 'line' ? 1.5 : 1);
              assert(Math.abs(parseFloat(item[key]) - expected) < .02, 'Cost and battery totals are 2pt smaller: ' + key);
              continue;
            }
            assert.equal(item[key], result.primary[0][key], 'Control statuses use the shared primary text role: ' + key);
          }
        }
        for (const item of [...result.secondary, ...result.supporting]) {
          assert.equal(item.family, result.primary[0].family);
          assert.equal(item.size, '12px', item.className); assert.equal(item.weight, '400');
          assert.equal(item.color, heading.color, 'Subitems and supporting evidence use header grey');
          assert.equal(item.style, 'normal'); assert.equal(item.opacity, '1');
        }
        for (const item of result.supporting) assert.equal(item.line, '19.2px', 'Supporting evidence has consistent reading leading');
        for (const button of result.buttons) {
          assert.equal(button.family, result.primary[0].family);
          assert.equal(button.size, '13px'); assert.equal(button.weight, '500');
          assert.equal(button.tracking, 'normal'); assert.equal(button.transform, 'none');
          assert.equal(button.height, mobile ? '44px' : '28px');
        }
        for (const field of [...result.fields, result.textarea]) {
          assert.equal(field.family, result.primary[0].family);
          assert.equal(field.size, mobile ? '16px' : '13px');
          assert.equal(field.background, result.fields[0].background);
        }
        for (const field of result.fields) assert.equal(field.height, mobile ? '44px' : '28px');
        assert.notEqual(result.code.family, result.primary[0].family, 'Native/code text stays monospace');
        assert.notEqual(result.error.color, heading.color, 'Errors are not demoted to supporting grey');
        assert.notEqual(result.selected.background, result.buttons[0].background, 'Selected state stays visible');
        assert.equal(result.icon.height, mobile ? '44px' : '20px', 'Icon geometry is independent from text fields');
        assert(result.supportingWidth <= result.cardWidth, 'Evidence wraps within the card');
        assert.equal(heading.color, theme === 'light' ? 'rgb(86, 97, 118)' : 'rgb(102, 102, 102)',
          'Clock grey remains unchanged in each theme');
      };
      try {
        assertTypography(await readTypography());
        await capture('typography-' + theme);
        await client.evaluate(`document.querySelector('#typography-fixture .frost-todo-task-title').style.fontSize='9px'`);
        await client.wait(`getComputedStyle(document.querySelector('#typography-fixture .frost-todo-task-title')).fontSize==='9px'`,
          'planted typography mutation reaches computed style');
        const broken = await readTypography();
        assert.equal(broken.primary.find(x => x.className === 'frost-todo-task-title')?.size, '9px',
          'CONTROL: the planted size must reach the measured element');
        assert.throws(() => assertTypography(broken), /13px/, 'CONTROL: actual cascade inconsistency must fail');
        await client.evaluate(`document.querySelector('#typography-fixture .frost-todo-task-title').style.removeProperty('font-size')`);
        await client.wait(`getComputedStyle(document.querySelector('#typography-fixture .frost-todo-task-title')).fontSize==='13px'`,
          'typography restored after control');
        await client.evaluate(`document.querySelector('[data-widget-id="network"] .frost-control-primary').style.fontSize='18px'`);
        await client.wait(`getComputedStyle(document.querySelector('[data-widget-id="network"] .frost-control-primary')).fontSize==='18px'`,
          'planted oversized status reaches computed style');
        const oversized = await readTypography();
        assert.throws(() => assertTypography(oversized), /Control statuses use the shared primary text role: size/,
          'CONTROL: oversized mounted status must fail');
        await client.evaluate(`document.querySelector('[data-widget-id="network"] .frost-control-primary').style.removeProperty('font-size')`);
        await client.wait(`getComputedStyle(document.querySelector('[data-widget-id="network"] .frost-control-primary')).fontSize==='13px'`,
          'status typography restored after control');
        await client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await client.wait(`getComputedStyle(document.querySelector('#typography-fixture input')).fontSize==='16px'`,
          'mobile field sizing finishes after viewport emulation');
        assertTypography(await readTypography(), true);
        await capture('typography-mobile-' + theme);
      } finally {
        await client.evaluate(`document.getElementById('typography-fixture')?.remove()`);
        await client.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1200, deviceScaleFactor: 1, mobile: false });
      }
    };
    await typography('dark');
    await typography('light');
    await client.evaluate(`document.documentElement.dataset.theme='dark'`);
    await client.wait(`getComputedStyle(document.querySelector('[data-widget-id="clock"] .frost-cc-title')).color==='rgb(102, 102, 102)'`,
      'restore dark theme before labelled dashboard captures');
    const navigation = await client.evaluate(`(async()=>{
      const calls=[], dashboard={name:'fixture-browser',instanceId:'fixture-instance',running:true,paused:false,url:'https://fixture.invalid/'};
      const view=SNFXNativeBrowser.mount({document,accountScope:'fixture',fetch:async(url,options)=>{
        calls.push({operation:url.split('/').at(-1),body:JSON.parse(options.body)});
        return {ok:true,json:async()=>({available:true,dashboards:[dashboard],dashboard})};
      }});
      try{
        await view.open({conversationId:'fixture-browser-conversation',isCurrent:()=>true});
        const address=document.querySelector('.frost-native-browser input[aria-label="Native browser address"]');
        address.value='aka.ms/something';
        const valid=address.checkValidity();
        address.form.requestSubmit();
        await new Promise(resolve=>setTimeout(resolve,0));
        return {valid,last:calls.at(-1)};
      }finally{view.destroy()}
    })()`);
    assert.equal(navigation.valid, true, 'Actual address form must accept a scheme-less shortlink without HTML validity blocking submit');
    assert.equal(navigation.last.operation, 'navigate');
    assert.equal(navigation.last.body.url, 'https://aka.ms/something');
    const chrome = await client.evaluate(`(${JSON.stringify(widgetIds)}).map(id=>[...document.querySelector('[data-widget-id="'+id+'"]').querySelectorAll('[data-widget-action]')].map(x=>x.dataset.widgetAction))`);
    for (const controls of chrome) for (const action of ['toggle', 'detach', 'resize', 'remove']) assert(controls.includes(action));
    const visibleScenes = `[...document.querySelectorAll('.frost-control-scene')].every(x=>{const r=x.getBoundingClientRect();return r.bottom<=0 || r.top>=innerHeight || x.classList.contains('has-control-webgl')}) && !!document.querySelector('.has-control-webgl')`;
    await client.wait(visibleScenes, 'visible shared GPU scenes');
    assert.equal(await client.evaluate(`fixtureGPUContexts.map(x=>x.deref()).filter(x=>x&&!x.isContextLost()).length`), baseline.gpuContexts + 1,
      'Five cards add exactly one live GPU context');
    await pause(700); await capture('dashboard-after-dark');
    await client.evaluate(`document.documentElement.dataset.theme='light'`);
    await pause(300); await capture('dashboard-after-light');
    await cardCaptures('dark'); await cardCaptures('light');
    const layoutEvidence = [];
    for (const width of [240, 320, 560, 800]) {
      const layout = await client.evaluate(`(()=>{
        const overlap=(a,b)=>a.left<b.right-1 && b.left<a.right-1 && a.top<b.bottom-1 && b.top<a.bottom-1;
        return [...document.querySelectorAll('.frost-control-widget')].map(root=>{
          const panel=root.closest('[data-widget-id]');panel.style.width='${width}px';
          const graphic=root.querySelector('.frost-control-graphic').getBoundingClientRect();
          const metrics=[...root.querySelectorAll('.frost-control-metrics > div')];
          return {id:root.dataset.kind,width:panel.getBoundingClientRect().width,
            metrics:metrics.length,sceneWidth:graphic.width,
            overlap:metrics.some(x=>overlap(x.getBoundingClientRect(),graphic)),
            noteOverlap:!!root.querySelector('.frost-control-visual-note') && overlap(root.querySelector('.frost-control-visual-note').getBoundingClientRect(),graphic),
            overflow:metrics.some(x=>x.scrollWidth>x.clientWidth+1),
            icons:[...root.querySelectorAll('.frost-control-toolbar button')].every(x=>x.querySelector('svg') && x.getAttribute('aria-label'))};
        });
      })()`);
      for (const item of layout) {
        assert.equal(item.width, width);
        assert(item.metrics > 0 && item.sceneWidth > 0, 'Measure actual rendered metric and scene cells');
        assert.equal(item.overlap, false, item.id + ' metrics must occupy cells outside the scene at ' + width);
        assert.equal(item.noteOverlap, false, 'Decorative disclaimer must not cover the illustration');
        assert.equal(item.overflow, false, item.id + ' metric values must wrap at ' + width);
        assert.equal(item.icons, true, 'Pause and refresh use labelled icon buttons');
      }
      layoutEvidence.push({ requestedWidth: width, cards: layout });
    }
    await client.evaluate(`[...document.querySelectorAll('.frost-control-widget')].forEach(x=>x.closest('[data-widget-id]').style.removeProperty('width'))`);
    async function verifyVisuals() {
      const visuals = await client.evaluate(`(async()=>{
      const {mountControlScene}=await import('/js/frost/controlWidgetScene.js?v=3');
      const prototype=WebGL2RenderingContext.prototype;
      const original=prototype.drawArrays, uploads={}, draws=[];
      const originalNow=performance.now.bind(performance), nowDescriptor=Object.getOwnPropertyDescriptor(performance,'now');
      const originalFrame=window.requestAnimationFrame;
      let clockOffset=0, simulatedCost=0, slow=false;
      performance.now=()=>originalNow()+clockOffset+simulatedCost;
      window.requestAnimationFrame=callback=>originalFrame.call(window,time=>callback(time+clockOffset+simulatedCost));
      let texture=null;
      prototype.drawArrays=function(mode,first,count){
        if(!this.canvas.isConnected && mode===this.POINTS) {
          draws.push({antialias:this.getContextAttributes().antialias,count});
          if(slow)simulatedCost+=50;
        }
        return original.call(this,mode,first,count);
      };
      for(const name of ['texImage2D','texSubImage2D']){
        uploads[name]=prototype[name];
        prototype[name]=function(...args){
          const image=args.at(-1);
          if(!this.canvas.isConnected && image instanceof HTMLCanvasElement && image.width===64)texture=image;
          return uploads[name].apply(this,args);
        };
      }
      const panel=document.createElement('div');
      panel.style.cssText='position:fixed;inset:30px auto auto 30px;width:320px;height:190px;z-index:99999;background:#0d0e18';
      panel.className='frost-control-widget';
      const host=document.createElement('div');host.style.cssText='width:320px;height:190px';panel.append(host);
      document.body.append(panel);
      const states=[];
      const scene=mountControlScene(host,'network',{wan:{state:'unknown'},deviceGroups:[]},
        {quality:'balanced',onMotionState:state=>states.push(state)});
      const wait=async(test)=>{for(let i=0;i<100;i++){if(test())return;await new Promise(r=>setTimeout(r,30))}
        throw new Error('Visual probe did not render: '+JSON.stringify({draws:draws.length,metrics:scene.metrics(),painted:host.className}))};
      try{
        await wait(()=>host.classList.contains('has-control-webgl') && draws.length>1);
        const first=host.querySelector('canvas').toDataURL();
        await wait(()=>host.querySelector('canvas').toDataURL()!==first);
        clockOffset+=61000;
        const idleFrame=host.querySelector('canvas').toDataURL(), idleDraws=draws.length;
        await wait(()=>draws.length>idleDraws+1 && host.querySelector('canvas').toDataURL()!==idleFrame);
        const survivesIdle=true;
        slow=true;
        await wait(()=>scene.metrics().degraded);
        slow=false;
        const adaptiveFrame=host.querySelector('canvas').toDataURL(), adaptiveDraws=draws.length;
        await wait(()=>draws.length>adaptiveDraws+1 && host.querySelector('canvas').toDataURL()!==adaptiveFrame);
        const adaptiveAnimated=states.at(-1).state==='animated' && states.at(-1).degraded
          && host.dataset.qualityFallback==='adaptive';
        scene.pause(true);
        await new Promise(r=>setTimeout(r,1000));
        const frozen=host.querySelector('canvas').toDataURL(), drawCount=draws.length;
        await new Promise(r=>setTimeout(r,180));
        const paused=host.querySelector('canvas').toDataURL()===frozen && draws.length===drawCount;
        const draw=draws.at(-1);
        const sample=texture?.getContext('2d').getImageData(0,0,texture.width,texture.height);
        const alpha=(x,y)=>sample?.data[(y*texture.width+x)*4+3] ?? null;
        const pixels=host.querySelector('canvas').getContext('2d').getImageData(0,0,host.querySelector('canvas').width,host.querySelector('canvas').height).data;
        let visible=0;for(let i=3;i<pixels.length;i+=4) if(pixels[i]>30)visible++;
        const result={animated:true,survivesIdle,adaptiveAnimated,paused,antialias:draw.antialias,particles:draw.count,
          roundGlow:!!texture && alpha(0,0)===0 && alpha(texture.width/2,texture.height/2)>200,
          visiblePixels:visible,contexts:scene.metrics().contexts};
        const beforeEco=draws.length;
        scene.quality('eco');scene.pause(false);
        await wait(()=>draws.length>beforeEco);
        const eco=host.querySelector('canvas').toDataURL(), ecoDraws=draws.length;
        await new Promise(r=>setTimeout(r,180));
        result.ecoStatic=host.querySelector('canvas').toDataURL()===eco && draws.length===ecoDraws;
        scene.quality('cinematic');
        await wait(()=>!scene.metrics().degraded && draws.at(-1).count===256);
        const cinematic=host.querySelector('canvas').toDataURL();
        await wait(()=>host.querySelector('canvas').toDataURL()!==cinematic);
        result.cinematicAnimated=states.at(-1).state==='animated' && !states.at(-1).degraded;
        return result;
      }finally{
        scene.destroy();panel.remove();prototype.drawArrays=original;
        for(const name of Object.keys(uploads))prototype[name]=uploads[name];
        window.requestAnimationFrame=originalFrame;
        if(nowDescriptor)Object.defineProperty(performance,'now',nowDescriptor);else delete performance.now;
      }
    })()`);
      assert.equal(visuals.animated, true, 'An unknown-traffic snapshot still has explicitly decorative motion');
      assert.equal(visuals.survivesIdle, true, 'Painted animation continues beyond the old one-minute idle cutoff');
      assert.equal(visuals.adaptiveAnimated, true, 'Slow rendering reduces quality without permanently freezing motion');
      assert.equal(visuals.cinematicAnimated, true, 'Selecting Cinematic recovers the requested animated quality');
      assert.equal(visuals.paused, true, 'Pause freezes the painted frame and stops scheduling');
      assert.equal(visuals.ecoStatic, true, 'Eco keeps the detailed constellation without animation');
      assert.equal(visuals.antialias, true, 'Shared renderer requests actual multisample edges');
      assert.equal(visuals.roundGlow, true, 'Particle texture has a bright center and transparent corners, not squares');
      assert(visuals.particles > 0 && visuals.particles <= 256, 'Ambient particles are present and bounded');
      assert(visuals.visiblePixels > 500, 'The actual copied canvas must contain a substantial painted scene');
      assert.equal(visuals.contexts, 1, 'Visual improvements reuse the shared WebGL context');
      return visuals;
    }
    assert.equal(await client.evaluate(`document.querySelectorAll('.frost-control-quality').length`), 0,
      'visual quality is no longer set independently in control widgets');
    await client.evaluate(`localStorage.setItem('snfx-visual-mode','balanced');
      window.dispatchEvent(new CustomEvent('snfx-visual-mode-change',{detail:'balanced'}))`);
    const mountedMotion = async id => {
      await client.evaluate(`document.querySelector('[data-widget-id="${id}"]').scrollIntoView({block:'center'})`);
      await client.wait(`document.querySelector('[data-widget-id="${id}"] .frost-control-motion').textContent.startsWith('Motion active')
        && !!document.querySelector('[data-widget-id="${id}"] .frost-control-canvas')`, id + ' reports effective animated mode');
      if (id === 'audi') assert.equal(await client.evaluate(`document.querySelector('[data-widget-id="audi"] .frost-control-motion').hidden`), true);
      const before = await client.evaluate(`document.querySelector('[data-widget-id="${id}"] .frost-control-canvas').toDataURL()`);
      await client.wait(`document.querySelector('[data-widget-id="${id}"] .frost-control-canvas').toDataURL()!==${JSON.stringify(before)}`,
        id + ' actually changes painted pixels');
    };
    for (const id of widgetIds) await mountedMotion(id);
    await client.evaluate(`localStorage.setItem('snfx-visual-mode','cinematic');
      window.dispatchEvent(new CustomEvent('snfx-visual-mode-change',{detail:'cinematic'}))`);
    for (const id of widgetIds) await mountedMotion(id);
    await cardCaptures('dark');
    state = 'unavailable-vehicle';
    await client.evaluate(`document.querySelector('[data-widget-id="audi"] .frost-control-footer button[aria-label^="Refresh"]').click()`);
    await client.wait(`document.querySelector('[data-widget-id="audi"] .frost-control-widget').dataset.state==='unavailable'`, 'no vehicle readings remain unavailable');
    assert.equal(await client.evaluate(`document.querySelector('[data-widget-id="audi"] .frost-control-primary').textContent`), 'Unavailable');
    await mountedMotion('audi');
    assert(await client.evaluate(`(()=>{const buttons=[...document.querySelectorAll('[data-widget-id="audi"] .frost-control-vehicle-actions button')];return buttons.length===3 && buttons.every(x=>x.disabled)})()`),
      'Decorative vehicle cannot acquire action authority');
    await client.evaluate(`const fixtureLabel=document.createElement('small');fixtureLabel.id='unavailable-fixture';fixtureLabel.textContent='Synthetic fixture · not live';document.querySelector('[data-widget-id="audi"]').append(fixtureLabel)`);
    await capture('audi-unavailable-dark', await client.evaluate(`(()=>{const r=document.querySelector('[data-widget-id="audi"]').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`));
    await client.evaluate(`document.getElementById('unavailable-fixture').remove()`);
    state = 'current';
    await client.evaluate(`document.querySelector('[data-widget-id="audi"] .frost-control-footer button[aria-label^="Refresh"]').click()`);
    await client.wait(`document.querySelector('[data-widget-id="audi"] .frost-control-widget').dataset.state!=='unavailable'`, 'vehicle fixture restored');
    await client.evaluate(`localStorage.setItem('snfx-visual-mode','eco');
      window.dispatchEvent(new CustomEvent('snfx-visual-mode-change',{detail:'eco'}))`);
    assert.equal(await client.evaluate(`getComputedStyle(document.querySelector('.frost-control-sentence')).borderTopWidth`), '0px',
      'Native generic button styling must not box the briefing');
    await client.evaluate(`document.querySelector('[data-widget-id="audi"] [data-widget-action="toggle"]').click()`);
    await client.wait(`document.querySelector('[data-widget-id="audi"]').classList.contains('is-minimized') && !document.querySelector('[data-widget-id="audi"] .frost-control-widget')`, 'collapse tears down scene');
    await client.evaluate(`document.querySelector('[data-widget-id="audi"] [data-widget-action="toggle"]').click()`);
    await client.wait(`!!document.querySelector('[data-widget-id="audi"] .has-control-webgl')`, 'expand remounts scene');
    await client.evaluate(`document.querySelector('[data-widget-id="audi"] [data-widget-action="detach"]').click()`);
    await client.wait(`document.querySelector('[data-widget-id="audi"]').classList.contains('frost-media-float')`, 'native detach');
    await client.evaluate(`const floated=document.querySelector('[data-widget-id="audi"]');floated.style.top='150px'`);
    await pause(100);
    await capture('audi-detached-light');
    await client.evaluate(`document.querySelector('[data-widget-id="audi"] [data-widget-action="detach"]').click()`);
    await client.wait(`!document.querySelector('[data-widget-id="audi"]').classList.contains('frost-media-float')`, 'native reattach');
    await client.evaluate(`document.querySelector('[data-widget-id="frost-awareness"] .frost-control-sentence').click()`);
    await client.wait('!!document.querySelector(".frost-control-detail[open]")', 'evidence modal');
    assert(await client.evaluate('document.querySelector(".frost-control-detail[open]").innerText.includes("Development fixture")'));
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await client.wait('!document.querySelector(".frost-control-detail[open]")', 'keyboard close');
    await client.evaluate(`document.querySelector('[data-widget-id="audi"] [data-widget-action="detach"]').click()`);
    await client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await pause(400); await capture('dashboard-mobile-light');
    assert(await client.evaluate(`document.documentElement.scrollWidth <= innerWidth+1`), 'No horizontal overflow on mobile');
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1200, deviceScaleFactor: 1, mobile: false });
    await client.evaluate(`document.querySelector('[data-widget-id="audi"] [data-widget-action="detach"]').click()`);
    const context = `fixtureGPUContexts.map(x=>x.deref()).find(x=>x&&!x.isContextLost()&&!x.canvas.isConnected)`;
    await client.evaluate(`window.fixtureLoseExtension=${context}.getExtension('WEBGL_lose_context');fixtureLoseExtension.loseContext()`);
    await client.wait(`document.querySelectorAll('.has-control-webgl').length===0 && document.querySelectorAll('.frost-control-fallback').length===5`, 'lost GPU context reveals SVG');
    await capture('dashboard-context-lost-light');
    assert(await client.evaluate(`getComputedStyle(document.querySelector('.frost-control-fallback')).visibility!=='hidden'`), 'Fallback is actually painted');
    await client.evaluate(`fixtureLoseExtension.restoreContext();delete window.fixtureLoseExtension`);
    await client.wait(visibleScenes, 'restored GPU context');
    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await client.evaluate(`localStorage.setItem('snfx-visual-mode','cinematic');
      window.dispatchEvent(new CustomEvent('snfx-visual-mode-change',{detail:'cinematic'}))`);
    await pause(200); await capture('dashboard-reduced-motion-light');
    for (const id of widgetIds) {
      await client.evaluate(`document.querySelector('[data-widget-id="${id}"]').scrollIntoView({block:'center'})`);
      await client.wait(`document.querySelector('[data-widget-id="${id}"] .frost-control-motion').textContent.includes('reduced motion')`, 'reduced motion suppression: ' + id);
      await pause(250);
      const frozen = await client.evaluate(`document.querySelector('[data-widget-id="${id}"] .frost-control-canvas').toDataURL()`);
      await pause(250);
      assert.equal(await client.evaluate(`document.querySelector('[data-widget-id="${id}"] .frost-control-canvas').toDataURL()`), frozen,
        'Reduced motion freezes actual cinematic pixels: ' + id);
    }
    state = 'offline';
    await client.evaluate(`[...document.querySelectorAll('.frost-control-widget button')].filter(x=>x.getAttribute('aria-label')?.startsWith('Refresh')).forEach(x=>x.click())`);
    await client.wait(`[...document.querySelectorAll('.frost-control-widget')].every(x=>x.dataset.state==='unavailable')`, 'failed refresh visibly retains last-known state');
    await capture('dashboard-offline-light');
    state = 'current';
    await client.evaluate(`[...document.querySelectorAll('.frost-control-widget button')].filter(x=>x.getAttribute('aria-label')?.startsWith('Refresh')).forEach(x=>x.click())`);
    await client.wait(`[...document.querySelectorAll('.frost-control-widget')].every(x=>x.dataset.state!=='unavailable' && x.getAttribute('aria-busy')==='false')`, 'refresh recovery');
    state = 'stale';
    await client.evaluate(`[...document.querySelectorAll('.frost-control-widget button')].filter(x=>x.getAttribute('aria-label')?.startsWith('Refresh')).forEach(x=>x.click())`);
    await client.wait(`document.querySelector('[data-widget-id="audi"] .frost-control-widget').dataset.state==='stale'`, 'stale telemetry never current');
    await capture('dashboard-stale-light');
    state = 'current';
    for (let i = 0; i < 5; i++) {
      await client.evaluate(`[...document.querySelectorAll('.frost-control-widget')].map(x=>x.closest('[data-widget-id]')).forEach(x=>x.querySelector('[data-widget-action="toggle"]').click())`);
      await client.wait('document.querySelectorAll(".frost-control-widget").length===0', 'all scenes unmounted');
      assert.equal(await client.evaluate(`fixtureGPUContexts.map(x=>x.deref()).filter(x=>x&&!x.isContextLost()).length`), baseline.gpuContexts, 'Last unmount releases shared GPU context');
      await client.evaluate(`(${JSON.stringify(widgetIds)}).forEach(id=>document.querySelector('[data-widget-id="'+id+'"] [data-widget-action="toggle"]').click())`);
      await client.wait('document.querySelectorAll(".frost-control-widget").length===5', 'repeated complete remount');
      await client.wait(visibleScenes, 'visible scenes resume');
    }
    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const performance = { baseline, renderer: 'Headless Edge, software WebGL; complete eight-card fixture dashboard, not deployed hardware' };
    await client.evaluate(`document.activeElement?.blur()`);
    for (const quality of ['eco', 'balanced', 'cinematic']) {
      await client.evaluate(`localStorage.setItem('snfx-visual-mode','${quality}');
        window.dispatchEvent(new CustomEvent('snfx-visual-mode-change',{detail:'${quality}'}))`);
      await pause(100);
      performance[quality] = await measure();
    }
    const related = client.exceptions.filter(error => /controlWidget/.test(JSON.stringify(error)));
    assert.equal(related.length, 0, JSON.stringify(related));
    if (directory) await fs.writeFile(path.join(directory, 'dashboard-performance.json'), JSON.stringify(performance, null, 2));
    console.log(JSON.stringify({ passed: true, captures: directory, visuals, refinements, sceneSizing, clockWeather, layoutEvidence, reducedMotionStatic: true, performance, pageExceptions: client.exceptions.length }, null, 2));
  } finally {
    if (client) {
      try { await client.send('Browser.close'); } catch { browser.kill(); }
      client.close();
    } else browser.kill();
    await new Promise(resolve => { if (browser.exitCode !== null) resolve(); else { browser.once('exit', resolve); setTimeout(resolve, 3000); } });
    await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
module.exports = { serve, connect };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
