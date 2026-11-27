'use strict';

// Manual acceptance on the real Frost page, using the existing offline browser fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { serve, connect } = require('./control-widgets-browser.cjs');
const { publicCatalog } = require('../lib/widgetCatalog');
const root = path.join(__dirname, '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const heavyId = '392d747b-b4b3-4622-97ee-a9e9b86820c1';
const projectId = '415f3dde-30b2-4e36-bbd6-edc9aec35c94';
const childId = '3477f23a-4f37-4e63-870b-90fbe4d530f1';
const model = { id: 'fixture/code', name: 'Fixture Code', dataBoundary: 'runtime' };
let conversation = null, content = '<h1>Fixture project</h1>', hash = 'fixture-original', saveAttempts = 0;
let sourceRejects = 1;
const requests = [];

async function fixture(req, res) {
  const url = new URL(req.url, 'http://fixture.invalid');
  const json = (body, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  requests.push({ path: url.pathname, method: req.method });
  if (url.pathname === '/api/frost/widgets') {
    const enabled = ['clock', 'agent-tasks', 'code-project'];
    return json({ catalog: publicCatalog(enabled), enabled, settings: {}, presentation: {}, lifecycleProjection: {} });
  }
  if (url.pathname === '/api/ai/models') return json({ data: [model] });
  if (url.pathname === '/api/frost/runtimes') return json({ runtimes: [{
    id: 'openclaw', runtimeType: 'agent-runtime', configured: true, enabled: true, canStartTasks: true,
  }] });
  if (url.pathname === '/api/frost/native-conversations') {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      assert.equal(input.experience, 'code');
      assert.equal(input.projectId, 'workspace:fixture-main', 'Code must create from its selected native source');
      if (sourceRejects-- > 0) return json({ error: 'Fixture project checkout is refreshing. Retry Code.' }, 503);
      conversation = { id: projectId, native: true, mode: 'agent', provider: 'openclaw',
        experience: 'code', agentId: 'main', title: 'Fixture Code project', model: input.model, messages: [],
        project: { id: projectId, isolated: true, sourceId: input.projectId, sourceName: 'Fixture repository' } };
      return json({ conversation });
    }
    const children = url.searchParams.get('includeBackground') === 'true' ? [{ id: childId, native: true,
      experience: 'chat', agentId: 'main', title: 'Fixture native child', classification: 'subagent', parentId: projectId }] : [];
    return json({ conversations: conversation ? [conversation, ...children] : [],
      agents: [{ id: 'main', name: 'Frost' }], frostAgentId: 'main', hasMore: false,
      latestFrost: { id: heavyId, agentId: 'main', title: 'Heavy historical main', isMain: true } });
  }
  if (url.pathname === '/api/frost/native-conversations/' + projectId) return json({ conversation });
  if (url.pathname === '/api/frost/code/models') return json({ models: [model], selectedModel: model.id });
  if (url.pathname === '/api/frost/native-projects') return json({ projects: [
    { id: 'workspace:fixture-main', name: 'Fixture repository', source: 'workspace' },
  ] });
  const operation = /^\/api\/frost\/code\/(list|read|save|changes|output|preview)$/.exec(url.pathname);
  if (operation) {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    assert.equal(input.conversationId, projectId);
    if (['preview', 'changes', 'output'].includes(operation[1])) {
      assert.deepEqual(input, { conversationId: projectId });
    }
    if (operation[1] === 'list') return json({ entries: [{ path: 'index.html', name: 'index.html', kind: 'file' }], nextOffset: null });
    if (operation[1] === 'read') return json({ path: 'index.html', content, hash });
    if (operation[1] === 'save') {
      if (++saveAttempts === 1) return json({ error: 'code_file_conflict', message: 'Fixture file changed. Your draft is retained.' }, 409);
      content = input.content; hash = 'fixture-saved';
      return json({ path: input.path, content, hash });
    }
    if (operation[1] === 'preview') return json({ supported: true, content:
      '<!doctype html><body><!--' + 'x'.repeat(700000) + '--><h1>Untruncated preview tail</h1><script>'
      + 'let isolated=false;try{parent.document.body.dataset.projectEscaped="yes"}catch(e){isolated=true}'
      + 'fetch("/api/preview-network-probe").catch(()=>{});'
      + 'parent.postMessage({fixturePreview:true,isolated,tail:document.querySelector("h1").textContent},"*");'
      + '</script></body>' });
    return json({ unsupported: true, message: 'No native fixture record is available.' });
  }
  if (/^\/vendor\/ace\/[a-z0-9_.-]+\.js$/.test(url.pathname)) {
    const bytes = await fs.readFile(path.join(root, 'node_modules', 'ace-builds', 'src-min-noconflict', path.basename(url.pathname)));
    res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(bytes); return;
  }
  return serve(req, res);
}

async function main() {
  const browserPath = process.env.FROST_EXPERIENCE_BROWSER || (process.platform === 'win32'
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : '/usr/bin/chromium');
  await fs.access(browserPath);
  const profile = path.join(root, '.frost-experience-browser-' + process.pid);
  await fs.mkdir(profile);
  const server = http.createServer((req, res) => fixture(req, res).catch(error => {
    console.error(error); res.writeHead(500); res.end();
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = spawn(browserPath, ['--headless=new', '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--user-data-dir=' + profile, 'about:blank'],
  { stdio: 'ignore' });
  let client;
  try {
    let port;
    for (let i = 0; i < 100; i++) {
      try { port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (port) break;
      await pause(100);
    }
    assert(port, 'isolated browser debugger is available');
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(item => item.type === 'page');
    client = await connect(target.webSocketDebuggerUrl);
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', { urls: ['https://*'] });
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source:
      'if(window===window.top){localStorage.setItem("snfx-visual-mode","eco");localStorage.setItem("frost-muted","true");'
      + 'window.addEventListener("message",e=>{if(e.data?.fixturePreview)window.fixturePreview=e.data});}' });
    await client.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/frost` });
    await client.wait('!!document.querySelector(".frost-experience-selector") && !!window.Frost', 'real Frost experience controls');
    const pill = await client.evaluate(`(()=>{
      const group=document.querySelector('.frost-experience-selector'),r=group.getBoundingClientRect(),s=getComputedStyle(group);
      return {width:r.width,height:r.height,radius:parseFloat(s.borderRadius),border:parseFloat(s.borderTopWidth),
        children:[...group.children].map(x=>x.getBoundingClientRect().width)};
    })()`);
    assert(pill.radius >= pill.height / 2 && pill.border > 0, 'one shared pill outline surrounds the controls');
    assert(pill.width < 400 && pill.children.length === 3, 'the outline fits the three buttons, not the panel width');
    assert.equal(requests.some(request => request.path.startsWith('/api/frost/code/')), false, 'Chat does not initialize Code APIs');
    assert.equal(requests.some(request => request.path === '/api/frost/native-conversations/' + heavyId), false, 'fresh Chat does not adopt historical main');
    await client.evaluate('document.querySelector(".frost-experience-selector button:last-child").click()');
    await client.wait('!!document.querySelector(\'select[aria-label="Source for a new Code project"] option[value="workspace:fixture-main"]\')', 'native repository/folder picker');
    await client.evaluate('document.querySelector(\'select[aria-label="Source for a new Code project"]\').value = "workspace:fixture-main"');
    await client.wait('document.querySelector(".frost-panel").dataset.experience==="code" && document.querySelector(".frost-code-workspace")', 'lazy Code workspace');
    await client.wait('!!window.ace', 'upstream Ace loads only in Code');
    await client.evaluate('document.querySelector(".frost-new-conversation").click()');
    await client.wait('document.querySelector(".frost-history-status").textContent.includes("checkout is refreshing")', 'native source refusal is shown without empty-project fallback');
    assert.equal(conversation, null, 'a refused checkout must not create a fixture project');
    await client.evaluate('document.querySelector(".frost-experience-selector button:last-child").click()');
    await client.wait('!!document.querySelector(\'select[aria-label="Source for a new Code project"] option[value="workspace:fixture-main"]\') && !document.querySelector(".frost-experience-selector button:last-child").disabled', 'Code retries the native project directory');
    await client.evaluate('document.querySelector(\'select[aria-label="Source for a new Code project"]\').value = "workspace:fixture-main"');
    await client.evaluate('document.querySelector(".frost-new-conversation").click()');
    await client.wait('!!document.querySelector(".frost-code-file-list button[title=\\"index.html\\"]")', 'native project listing');
    await client.evaluate('document.querySelector(".frost-history-toggle").click()');
    await client.evaluate('document.querySelector(".frost-history-filter input[type=checkbox]").click()');
    await client.wait(`!!document.querySelector('.frost-history-project .frost-history-child-sessions [data-conversation-id="${childId}"]')`, 'native repository grouping and child-session nesting');
    assert.equal(await client.evaluate('document.querySelector(".frost-history-project > h3").textContent'), 'Fixture repository');
    await client.evaluate('document.querySelector(".frost-history-toggle").click()');
    await client.evaluate('document.querySelector(".frost-code-file-list button[title=\\"index.html\\"]").click()');
    await client.wait('document.querySelector(".frost-code-editor-heading span").textContent==="index.html"', 'native file editor');
    await client.evaluate('ace.edit(document.querySelector(".frost-code-editor")).setValue("<h1>Updated fixture</h1>",-1)');
    await client.evaluate('document.querySelector(".frost-code-editor-heading button").click()');
    await client.wait('document.querySelector(".frost-code-status").textContent.includes("Your draft is retained")', 'human conflict message');
    await client.evaluate('document.querySelector(".frost-code-editor-heading button").click()');
    await client.wait('document.querySelector(".frost-code-status").textContent.startsWith("Saved.")', 'draft retry saves');
    await client.evaluate('document.querySelector(".frost-code-tabs button:nth-child(2)").click()');
    await client.wait('!!window.fixturePreview', 'full preview script runs inside opaque sandbox');
    assert.deepEqual(await client.evaluate('window.fixturePreview'), {
      fixturePreview: true, isolated: true, tail: 'Untruncated preview tail',
    });
    assert.equal(requests.some(request => request.path === '/api/preview-network-probe'), false, 'preview networking is blocked');
    const widgetSelector = '[data-widget-id="code-project"]';
    const control = action => client.evaluate(`document.querySelector('${widgetSelector} [data-widget-action="${action}"]').click()`);
    const keyboard = async (selector, key, modifiers = 0) => {
      await client.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key, modifiers });
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers });
    };
    const layout = () => client.evaluate(`(()=>{
      const panel=document.querySelector('.frost-panel'),m=panel.querySelector('.frost-messages'),
        w=document.querySelector('.frost-code-workspace'),composer=panel.querySelector('.frost-input-row');
      const rect=x=>{const r=x.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom}};
      return {messages:rect(m),workspace:rect(w),composer:rect(composer),viewport:{width:innerWidth,height:innerHeight},
        insideChat:panel.contains(w),floating:w.classList.contains('frost-media-float')};
    })()`);
    let geometry = await layout();
    assert.equal(geometry.insideChat, false, 'Code uses the shared widget rail, not a fixed pane inside chat');
    assert(geometry.workspace.width > 100 && geometry.workspace.height >= 260, 'the project is a visible docked widget');
    const dockedHeight = geometry.workspace.height;
    await keyboard(widgetSelector + ' [data-widget-action="resize"]', 'ArrowDown');
    await pause(150);
    geometry = await layout();
    assert(geometry.workspace.height > dockedHeight + 10, 'shared docked resize changes the actual project height');
    await control('toggle');
    assert.equal(await client.evaluate(`document.querySelector('${widgetSelector}').classList.contains('is-minimized')`), true);
    await control('toggle');
    await control('detach');
    await client.wait(`document.querySelector('${widgetSelector}').classList.contains('frost-media-float')`, 'shared detach control');
    geometry = await layout();
    const floatingHeight = geometry.workspace.height;
    await keyboard(widgetSelector + ' [data-floating-resize]', 'ArrowDown');
    await pause(150);
    geometry = await layout();
    assert(geometry.workspace.height > floatingHeight + 10, 'shared floating resize changes project geometry');
    const beforeDrag = geometry.workspace;
    const heading = await client.evaluate(`(()=>{
      const r=document.querySelector('${widgetSelector} .frost-cc-widget-heading').getBoundingClientRect();
      return {x:r.x+30,y:r.y+r.height/2};
    })()`);
    const dragTarget = await client.evaluate(`document.elementFromPoint(${heading.x},${heading.y})?.outerHTML.slice(0,500)`);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...heading });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...heading });
    await pause(50);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: heading.x - 70, y: heading.y + 40 });
    await pause(100);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: heading.x - 70, y: heading.y + 40 });
    await pause(50);
    geometry = await layout();
    assert(Math.abs(geometry.workspace.x - beforeDrag.x) >= 50, 'real pointer drag moves the detached project: '
      + JSON.stringify({ beforeDrag, afterDrag: geometry.workspace, heading, dragTarget,
        exceptions: client.exceptions }));
    await client.evaluate('document.querySelector(".frost-code-tabs button:first-child").click()');
    await client.evaluate('ace.edit(document.querySelector(".frost-code-editor")).setValue("Retained widget draft",-1)');
    await control('remove');
    assert.equal(await client.evaluate(`!!document.querySelector('${widgetSelector}')`), false, 'shared close control removes the project');
    await client.evaluate('document.querySelector(".frost-experience-selector button:first-child").click()');
    await client.wait('document.querySelector(".frost-panel").dataset.experience==="chat"', 'Chat after closing Code');
    await client.evaluate('document.querySelector(".frost-experience-selector button:last-child").click()');
    await client.wait(`!!document.querySelector('${widgetSelector}') && !document.querySelector('.frost-experience-selector button:last-child').disabled`, 'Code can reopen its existing project');
    assert.equal(await client.evaluate('ace.edit(document.querySelector(".frost-code-editor")).getValue()'), 'Retained widget draft');
    assert.equal((await layout()).floating, true, 'reopening restores the saved floating placement');
    await client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await client.wait(`(()=>{
      const r=document.querySelector('${widgetSelector}').getBoundingClientRect();
      return innerWidth===390 && r.x>=0 && r.right<=391;
    })()`, 'shared floating geometry settles after viewport resize');
    geometry = await layout();
    assert(geometry.workspace.x >= 0 && geometry.workspace.x + geometry.workspace.width <= 391
      && geometry.workspace.height > 150, 'floating project remains inside the narrow viewport: ' + JSON.stringify(geometry));
    await client.evaluate('document.querySelector(".frost-experience-selector button:first-child").click()');
    await client.wait('document.querySelector(".frost-panel").dataset.experience==="chat"', 'Chat session restored');
    assert.equal(await client.evaluate('!!document.querySelector(".frost-code-workspace")'), false);
    const failures = client.exceptions.filter(error => /(?:codeWorkspace|Frost)\.js/.test(JSON.stringify(error)));
    assert.equal(failures.length, 0, JSON.stringify(failures));
    console.log('Real Frost browser smoke passed: shared pill, lazy Code, Ace edits/conflicts, opaque preview, docked/floating resize, pointer drag, close/reopen, retained draft and narrow viewport.');
  } finally {
    if (client) {
      try { await client.send('Browser.close'); } catch { browser.kill(); }
      client.close();
    } else browser.kill();
    await new Promise(resolve => {
      if (browser.exitCode !== null) return resolve();
      browser.once('exit', resolve); setTimeout(resolve, 3000);
    });
    await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
