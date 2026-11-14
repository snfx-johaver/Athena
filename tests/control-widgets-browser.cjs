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
const baseIds = ['clock', 'site', 'agent-tasks'];
const widgetIds = ['frost-awareness', 'autonomous-actions', 'ai-cost-usage', 'network', 'audi'];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };

function fixtureData(id) {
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
    if (url.pathname === '/api/frost/boards') return json({ boards: [], agents: [] });
    if (url.pathname === '/api/frost/tasks') return json({ tasks: [], accountScope: scope });
    if (url.pathname === '/api/frost/actions') return json({ actions: [] });
    if (url.pathname === '/api/frost/runtimes') return json({ runtimes: [] });
    if (url.pathname === '/api/frost/capabilities') return json({ profiles: [], tools: [] });
    if (url.pathname === '/api/frost/conversations') return json({ conversations: [], accountScope: scope });
    if (url.pathname === '/api/content') return json({ sections: [] });
    if (url.pathname === '/api/posts') return json([]);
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
    throw new Error('Browser condition failed: ' + label + '\n' + JSON.stringify(await evaluate('({html:document.body.innerText.slice(0,4000),widgets:[...document.querySelectorAll("[data-widget-id]")].map(x=>x.dataset.widgetId)})')));
  };
  return { send, evaluate, wait, exceptions, close: () => socket.close() };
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
      catch (error) { if (error.code !== 'ENOENT') throw error; }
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
      localStorage.setItem('frost-control-quality', 'eco');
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
    await client.send('Page.navigate', { url: base + '?baseline=1' });
    await client.wait('!!window.Frost && !!document.querySelector(".frost-cc-surface")', 'real Frost baseline');
    await client.evaluate(badge);
    await pause(700); await capture('dashboard-before-dark');
    await pause(3000);
    const baseline = await measure();
    await client.evaluate(`document.documentElement.dataset.theme='light'`);
    await pause(200); await capture('dashboard-before-light');
    await client.send('Page.navigate', { url: base });
    await client.wait('document.querySelectorAll(".frost-control-widget").length === 5 && [...document.querySelectorAll(".frost-control-widget")].every(x=>x.getAttribute("aria-busy")==="false")', 'five native cards');
    await client.evaluate(badge);
    assert.equal(await client.evaluate('document.querySelectorAll(".frost-control-widget").length'), 5);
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
    await client.evaluate(`window.dispatchEvent(new CustomEvent('frost:control-quality',{detail:{quality:'cinematic'}}))`);
    await pause(200); await capture('dashboard-reduced-motion-light');
    state = 'offline';
    await client.evaluate(`[...document.querySelectorAll('.frost-control-toolbar button')].filter(x=>x.textContent==='Refresh').forEach(x=>x.click())`);
    await client.wait(`[...document.querySelectorAll('.frost-control-widget')].every(x=>x.dataset.state==='unavailable')`, 'failed refresh visibly retains last-known state');
    await capture('dashboard-offline-light');
    state = 'current';
    await client.evaluate(`[...document.querySelectorAll('.frost-control-toolbar button')].filter(x=>x.textContent==='Refresh').forEach(x=>x.click())`);
    await client.wait(`[...document.querySelectorAll('.frost-control-widget')].every(x=>x.dataset.state!=='unavailable' && x.getAttribute('aria-busy')==='false')`, 'refresh recovery');
    state = 'stale';
    await client.evaluate(`[...document.querySelectorAll('.frost-control-toolbar button')].filter(x=>x.textContent==='Refresh').forEach(x=>x.click())`);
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
      await client.evaluate(`(()=>{const select=document.querySelector('.frost-control-quality');select.value='${quality}';select.dispatchEvent(new Event('change'))})()`);
      await pause(100);
      performance[quality] = await measure();
    }
    const related = client.exceptions.filter(error => /controlWidget/.test(JSON.stringify(error)));
    assert.equal(related.length, 0, JSON.stringify(related));
    if (directory) await fs.writeFile(path.join(directory, 'dashboard-performance.json'), JSON.stringify(performance, null, 2));
    console.log(JSON.stringify({ passed: true, captures: directory, performance, pageExceptions: client.exceptions.length }, null, 2));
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
main().catch(error => { console.error(error); process.exitCode = 1; });
