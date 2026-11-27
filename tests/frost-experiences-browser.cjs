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
const visionModel = { id: 'fixture/vision', name: 'Fixture Vision', dataBoundary: 'runtime',
  input: ['text', 'image'], supportsTools: true };
let conversation = null, content = '<h1>Fixture project</h1>', hash = 'fixture-original', saveAttempts = 0;
let sourceRejects = 1;
const requests = [];
const imageTurns = [];

async function fixture(req, res) {
  const url = new URL(req.url, 'http://fixture.invalid');
  const json = (body, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  requests.push({ path: url.pathname, method: req.method });
  if (url.pathname === '/api/ai/config') return json({ enabled: true, cloudProvider: 'openclaw',
    chatProvider: 'openclaw', nativeAgentModeEnabled: true, configuredProviders: ['openclaw'], openclawExclusive: true });
  if (url.pathname === '/api/frost/widgets') {
    const enabled = ['clock', 'agent-tasks', 'code-project', 'theme-selector'];
    return json({ catalog: publicCatalog(enabled), enabled, settings: {}, presentation: {}, lifecycleProjection: {} });
  }
  if (url.pathname === '/api/ai/models') return json({ data: [model, visionModel] });
  if (url.pathname === '/api/ai/transcribe') {
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.equal(JSON.parse(body).source, 'chat-mic');
    return json({ text: 'Fixture dictation' });
  }
  if (url.pathname === '/api/frost/tasks' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    if (input.attachments?.length) imageTurns.push(input);
    return json({ error: 'Fixture refuses execution after inspecting the native request.' }, 422);
  }
  if (url.pathname === '/api/frost/runtimes') return json({ runtimes: [{
    id: 'openclaw', runtimeType: 'agent-runtime', configured: true, enabled: true, canStartTasks: true,
  }] });
  if (url.pathname === '/api/frost/native-conversations') {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      if (input.experience !== 'code') {
        conversation = { id: projectId, native: true, mode: 'agent', provider: 'openclaw',
          experience: input.experience, agentId: input.agentId, title: 'Fixture image conversation',
          model: input.model, messages: [] };
        return json({ conversation });
      }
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
  if (url.pathname === '/api/frost/native-conversations/' + projectId) {
    if (req.method === 'PATCH') {
      let body = '';
      for await (const chunk of req) body += chunk;
      conversation.model = JSON.parse(body).model;
      return json({ ok: true, conversation });
    }
    return json({ conversation });
  }
  if (url.pathname === '/api/frost/code/models') return json({ models: [model, visionModel], selectedModel: model.id });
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
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--user-data-dir=' + profile, 'about:blank'],
  { stdio: 'ignore' });
  let client;
  try {
    let port;
    for (let i = 0; i < 100; i++) {
      try { port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
      catch (error) { if (error.code !== 'ENOENT' && error.code !== 'EBUSY') throw error; }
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
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: `if(window===window.top){
      window.fixtureCaptureCalls=[];window.fixtureStreams=[];
      const nativeCapture=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      const source=async constraints=>{
        fixtureCaptureCalls.push(constraints);
        const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
        const context=canvas.getContext('2d');
        context.fillStyle='#146';context.fillRect(0,0,640,360);
        context.fillStyle='white';context.font='24px sans-serif';context.fillText('Fixture screen',20,60);
        const stream=canvas.captureStream(5);fixtureStreams.push(stream);
        let frame=0;
        const timer=setInterval(()=>{
          if(stream.getTracks().every(track=>track.readyState==='ended')){clearInterval(timer);return}
          context.fillStyle=frame++%2?'#258':'#369';
          context.fillRect(0,100,20,20);
          stream.getVideoTracks()[0].requestFrame();
        },100);
        if(constraints.audio){
          const audio=new AudioContext(),destination=audio.createMediaStreamDestination();
          const oscillator=audio.createOscillator();oscillator.connect(destination);oscillator.start();
          destination.stream.getAudioTracks().forEach(track=>stream.addTrack(track));
        }
        return stream;
      };
      navigator.mediaDevices.getUserMedia=async constraints=>{
        fixtureCaptureCalls.push(constraints);
        const stream=await nativeCapture(constraints);
        fixtureStreams.push(stream);
        return stream;
      };
      navigator.mediaDevices.getDisplayMedia=source;
      const query=navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query=descriptor=>['camera','microphone'].includes(descriptor.name)
        ?Promise.resolve({state:'prompt'}):query(descriptor);
      window.MediaRecorder=class extends EventTarget{
        constructor(stream){super();this.stream=stream;this.state='inactive';this.mimeType='audio/webm'}
        start(){this.state='recording'}
        stop(){this.state='inactive';this.dispatchEvent(new MessageEvent('dataavailable',{data:new Blob(['fixture audio'])}));this.dispatchEvent(new Event('stop'))}
      };
    }` });
    await client.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/frost` });
    await client.wait('!!document.querySelector(".frost-experience-selector") && !!window.Frost', 'real Frost experience controls');
    const pill = await client.evaluate(`(()=>{
      const group=document.querySelector('.frost-experience-selector'),r=group.getBoundingClientRect(),s=getComputedStyle(group);
      return {width:r.width,height:r.height,radius:parseFloat(s.borderRadius),border:parseFloat(s.borderTopWidth),
        children:[...group.children].map(x=>x.getBoundingClientRect().width)};
    })()`);
    assert(pill.radius >= pill.height / 2 && pill.border > 0, 'one shared pill outline surrounds the controls');
    assert(pill.width < 400 && pill.children.length === 3, 'the outline fits the three buttons, not the panel width');
    const captureControls = await client.evaluate(`(()=>{
      const controls=[...document.querySelectorAll('.frost-media-controls button,.frost-dictation-btn,.frost-mic-btn')];
      return controls.map(button=>{
        const icon=button.querySelector('svg'),label=button.querySelector('.frost-control-label,.frost-voice-label');
        const i=icon?.getBoundingClientRect(),l=label?.getBoundingClientRect();
        return {path:icon?.querySelector('path')?.getAttribute('d'),label:label?.textContent,
          below:!!i&&!!l&&l.top>=i.bottom-.5,fontSize:label?parseFloat(getComputedStyle(label).fontSize):0};
      });
    })()`);
    assert.equal(captureControls.length, 4);
    assert.equal(new Set(captureControls.map(control => control.path)).size, 4,
      'Screen, camera, dictation and voice have distinct icons');
    assert.deepEqual(captureControls.map(control => control.label), ['SCREEN', 'CAM', 'DICTATE', 'VOICE']);
    assert(captureControls.every(control => control.path && control.below && control.fontSize <= 10),
      'Every capture control has a small label below its icon');
    assert.equal(requests.some(request => request.path.startsWith('/api/frost/code/')), false, 'Chat does not initialize Code APIs');
    assert.equal(requests.some(request => request.path === '/api/frost/native-conversations/' + heavyId), false, 'fresh Chat does not adopt historical main');
    await client.wait('fixtureCaptureCalls.length>0 && fixtureStreams.length>0 && fixtureStreams[0].getTracks().every(track=>track.readyState==="ended")',
      'startup combines camera/microphone permission and immediately releases the probe');
    assert.deepEqual(await client.evaluate('fixtureCaptureCalls[0]'), { video: true, audio: true });
    await client.evaluate('document.querySelector(".frost-media-controls button:first-child").click()');
    await client.wait('document.querySelector(".frost-screen-picker").open', 'screen picker popup');
    await client.evaluate('document.querySelector(\'button[aria-label="Choose another screen or window"]\').click()');
    await client.wait('document.querySelector(".frost-media-controls button").textContent==="SCREEN 1"', 'first screen');
    await client.evaluate('document.querySelector(\'button[aria-label="Choose another screen or window"]\').click()');
    await client.wait('document.querySelector(".frost-media-controls button").textContent==="SCREEN 2"', 'second screen');
    await client.wait(`(()=>{
      const videos=[...document.querySelectorAll('.frost-screen-previews video')];
      return videos.length===2&&videos.every(video=>video.videoWidth>0&&video.readyState>=2);
    })()`, 'both screen previews contain actual frames before the picker closes');
    assert.equal(await client.evaluate('document.querySelectorAll(".frost-media-controls button:first-child svg").length'), 1,
      'Updating the shared-screen count preserves the screen icon');
    await client.evaluate('document.querySelector(\'button[aria-label="Close screen picker"]\').click()');
    await client.evaluate(`(()=>{
      const register=window.Frost.registerCameraWidget;let ready=false;
      window.Frost.registerCameraWidget=element=>{
        if(!ready){ready=true;throw new Error('Fixture camera widget still loading')}
        return register(element);
      };
    })()`);
    await client.evaluate('document.querySelector(".frost-media-controls button:last-child").click()');
    await client.wait('document.querySelector(".frost-composer-status").textContent.includes("Fixture camera widget still loading")',
      'camera registry readiness failures are explicit');
    await client.wait('fixtureStreams.at(-1).getTracks().every(track=>track.readyState==="ended")',
      'camera registry failure releases the acquired stream');
    await client.evaluate('document.querySelector(".frost-media-controls button:last-child").click()');
    await client.wait('!!document.querySelector(".frost-camera-video")?.videoWidth', 'local camera companion widget');
    assert.equal(await client.evaluate('document.querySelector(".frost-model-select").value'), visionModel.id,
      'native input metadata selects a vision model automatically');
    await client.evaluate('document.querySelector(".frost-input").value="Describe these screens and my camera";document.querySelector(".frost-send-btn").click()');
    await client.wait('document.querySelector(".frost-messages").textContent.includes("Fixture refuses execution")',
      'native request is inspected without running a model/tool');
    assert.equal(imageTurns.length, 1);
    assert.equal(imageTurns[0].model, visionModel.id);
    assert.deepEqual(imageTurns[0].attachments.map(file => file.fileName), ['screen-1.jpg', 'screen-2.jpg', 'camera.jpg']);
    assert(imageTurns[0].attachments.every(file => file.type === 'image' && file.sizeBytes > 0), 'real captured image bytes');
    await client.evaluate('document.querySelector(\'[data-widget-id="camera-preview"] [data-widget-action="remove"]\').click()');
    await client.wait('document.querySelector(".frost-media-controls button:last-child").getAttribute("aria-pressed")==="false"',
      'closing camera widget stops camera capture');
    await client.evaluate('document.querySelector(".frost-media-controls button:last-child").click()');
    await client.wait('document.querySelector(".frost-media-controls button:last-child").getAttribute("aria-pressed")==="true"',
      'camera can reopen through the standard widget registry');
    await client.evaluate('window.fixtureOldCamera=fixtureStreams.at(-1);document.querySelector(".frost-media-controls button:last-child").click();document.querySelector(".frost-media-controls button:last-child").click()');
    try {
      await client.wait('document.querySelector(".frost-media-controls button:last-child").getAttribute("aria-pressed")==="true"',
        'a new camera stream replaces the stopped stream');
    } catch (error) {
      error.message += '\nCamera state: ' + JSON.stringify(await client.evaluate(`(()=>{
        const video=document.querySelector('.frost-camera-video');
        return {readyState:video?.readyState,width:video?.videoWidth,paused:video?.paused,
          source:video?.srcObject?.id,streams:fixtureStreams.map(stream=>({id:stream.id,tracks:stream.getTracks().map(track=>({state:track.readyState,muted:track.muted}))})),
          status:document.querySelector('.frost-composer-status').textContent};
      })()`));
      throw error;
    }
    assert.equal(await client.evaluate(`(()=>{
      fixtureOldCamera.getVideoTracks()[0].dispatchEvent(new Event('ended'));
      return fixtureStreams.at(-1).getVideoTracks()[0].readyState==='live'
        && document.querySelector('.frost-media-controls button:last-child').getAttribute('aria-pressed')==='true';
    })()`), true, 'an old camera ended event cannot stop its replacement');
    await client.evaluate(`(()=>{
      document.querySelector('.frost-media-controls button:last-child').click();
      const video=document.querySelector('.frost-camera-video'),play=video.play;
      video.play=()=>new Promise(resolve=>{window.fixtureReleaseCameraPlay=resolve});
      window.fixtureRestoreCameraPlay=()=>{video.play=play};
      document.querySelector('.frost-media-controls button:last-child').click();
    })()`);
    await client.wait('typeof fixtureReleaseCameraPlay==="function"', 'reopened camera waits for preview playback');
    await client.evaluate('document.querySelector(".frost-experience-selector button:nth-child(2)").click()');
    await client.wait('document.querySelector(".frost-panel").dataset.experience==="agent"', 'experience changes during camera startup');
    await client.evaluate('fixtureReleaseCameraPlay();fixtureRestoreCameraPlay()');
    await client.wait('fixtureStreams.at(-1).getTracks().every(track=>track.readyState==="ended")',
      'late preview playback cannot reactivate capture in another experience');
    assert.equal(await client.evaluate('document.querySelector(".frost-media-controls button:last-child").getAttribute("aria-pressed")'), 'false');
    await client.evaluate('document.querySelector(".frost-experience-selector button:first-child").click()');
    await client.wait('document.querySelector(".frost-panel").dataset.experience==="chat"&&!document.querySelector(".frost-experience-selector button:first-child").disabled',
      'Chat restores after the cancelled camera startup');
    await client.evaluate('document.querySelector(\'button[aria-label="Enable microphone"]\').click()');
    await client.wait('!window.Frost.voiceController.muted&&!document.querySelector(".frost-mic-btn").disabled', 'existing master microphone control enables voice input');
    await client.evaluate('document.querySelector(".frost-input").value="Draft";document.querySelector(".frost-dictation-btn").click()');
    await client.wait('document.querySelector(".frost-dictation-btn").textContent==="STOP"', 'separate dictation recording');
    await client.evaluate('document.querySelector(".frost-dictation-btn").click()');
    await client.wait('document.querySelector(".frost-input").value==="Draft Fixture dictation"', 'dictation appends without sending');
    assert.equal(imageTurns.length, 1, 'dictation does not send a second native turn');
    await client.evaluate(`(()=>{
      const voice=window.Frost.voiceController,fetch=window.snfxCsrfFetch;
      const begin=voice.beginConversation,record=voice.startRecording;
      window.fixtureVoiceStarts=0;window.fixtureVoiceRecordings=0;
      voice.beginConversation=()=>{window.fixtureVoiceStarts++;voice.conversationActive=true};
      voice.startRecording=()=>{window.fixtureVoiceRecordings++};
      window.snfxCsrfFetch=(url,options)=>url==='/api/frost/native-conversations'&&options?.method==='POST'
        ?new Promise((resolve,reject)=>{window.fixtureReleaseVoiceCreate=()=>fetch(url,options).then(resolve,reject)})
        :fetch(url,options);
      window.fixtureRestoreVoice=()=>{voice.stopResponse();voice.beginConversation=begin;voice.startRecording=record;window.snfxCsrfFetch=fetch};
    })()`);
    const voicePoint = await client.evaluate(`(()=>{const r=document.querySelector('.frost-mic-btn').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...voicePoint });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...voicePoint });
    await client.wait('typeof fixtureReleaseVoiceCreate==="function"', 'new voice chat waits for native session creation');
    assert.equal(await client.evaluate('fixtureVoiceStarts+fixtureVoiceRecordings'), 0, 'no recording before native conversation creation');
    await client.evaluate('document.querySelector(".frost-mic-btn").click();fixtureReleaseVoiceCreate()');
    await client.wait('fixtureVoiceStarts===1&&fixtureVoiceRecordings===1', 'one new native voice chat after creation and open');
    assert.equal(await client.evaluate('document.querySelector(".frost-mic-icon svg path")?.getAttribute("d")'),
      'M6 6h12v12H6z', 'native voice startup retains the SVG and shows its stop glyph');
    await client.evaluate('document.querySelector(".frost-mic-btn").click()');
    assert.equal(await client.evaluate('document.querySelector(".frost-mic-icon svg path")?.getAttribute("d")'),
      captureControls[3].path, 'stopping native voice restores the microphone SVG');
    await client.evaluate(`(()=>{
      const voice=window.Frost.voiceController,resume=voice.resumeListening,restore=fixtureRestoreVoice;
      voice.conversationActive=false;window.fixtureListeningResumes=0;
      voice.resumeListening=()=>{fixtureListeningResumes++};
      fixtureRestoreVoice=()=>{restore();voice.resumeListening=resume};
      window.snfxCsrfFetch=(url,options)=>url==='/api/frost/native-conversations'&&options?.method==='POST'
        ?Promise.reject(new Error('Fixture voice session unavailable')):fetch(url,options);
      document.querySelector('.frost-dictation-btn').click();
    })()`);
    await client.wait('document.querySelector(".frost-dictation-btn").textContent==="STOP"', 'dictation precedes failed voice startup');
    await client.evaluate('window.fixtureListeningResumesBeforeVoice=fixtureListeningResumes;document.querySelector(".frost-mic-btn").click()');
    await client.wait('fixtureListeningResumes===fixtureListeningResumesBeforeVoice+1', 'failed voice startup restores listening after cancelling dictation');
    assert.equal(await client.evaluate('fixtureVoiceStarts+fixtureVoiceRecordings'), 2, 'failed native creation never starts another voice recording');
    await client.evaluate('fixtureRestoreVoice()');
    await client.evaluate('document.querySelector(".frost-input").value=""');
    await client.evaluate('document.querySelector(".frost-experience-selector button:last-child").click()');
    await client.wait('!!document.querySelector(\'select[aria-label="Source for a new Code project"] option[value="workspace:fixture-main"]\')', 'native repository/folder picker');
    await client.wait('fixtureStreams.slice(0,4).every(stream=>stream.getTracks().every(track=>track.readyState==="ended"))',
      'switching experience releases previous screen and camera sources');
    conversation = null;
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
    for (const theme of ['light', 'dark']) {
      await client.evaluate(`[...document.querySelectorAll('.frost-theme-option')].find(button=>button.textContent.trim()==='${theme === 'light' ? 'Light' : 'Dark'}').click()`);
      await client.wait(`window.snfxTheme.resolve()==='${theme}' && ace.edit(document.querySelector('.frost-code-editor')).getTheme()==='ace/theme/${theme === 'light' ? 'tomorrow' : 'tomorrow_night'}'`, 'native editor follows actual site color mode');
      await client.wait(`(()=>{
        const controls=[...document.querySelectorAll('.frost-experience-selector button,.frost-control-label,.frost-voice-label')];
        for(const control of controls) for(let node=control;node;node=node.parentElement) {
          const style=getComputedStyle(node); void style.color; void style.backgroundColor;
        }
        return controls.every(control=>getComputedStyle(control).color==='${theme === 'light' ? 'rgb(23, 32, 51)' : 'rgb(232, 230, 227)'}')
          && getComputedStyle(document.querySelector('.frost-media-controls button')).backgroundColor==='${theme === 'light' ? 'rgb(247, 249, 252)' : 'rgb(26, 26, 40)'}'
          && controls.every(control=>{
            for(let node=control;node;node=node.parentElement)
              if(node.getAnimations().some(animation=>animation instanceof CSSTransition&&animation.playState==='running')) return false;
            return true;
          });
      })()`,
        'the actual control palette finishes its theme transition');
      const contrasts = await client.evaluate(`(()=>{
        const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
        const ctx=canvas.getContext('2d');
        const luminance=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)})
          .reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
        return [...document.querySelectorAll('.frost-experience-selector button,.frost-control-label,.frost-voice-label')].map(button=>{
          const ancestors=[];for(let node=button;node;node=node.parentElement) ancestors.unshift(node);
          ctx.fillStyle='white';ctx.fillRect(0,0,1,1);
          for(const node of ancestors){ctx.fillStyle=getComputedStyle(node).backgroundColor;ctx.fillRect(0,0,1,1)}
          const background=luminance([...ctx.getImageData(0,0,1,1).data]);
          ctx.fillStyle=getComputedStyle(button).color;ctx.fillRect(0,0,1,1);
          const foreground=luminance([...ctx.getImageData(0,0,1,1).data]);
          return {label:button.textContent,color:getComputedStyle(button).color,
            theme:document.documentElement.getAttribute('data-theme'),
            ratio:(Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05)};
        });
      })()`);
      assert(contrasts.every(entry => entry.ratio >= 4.5), theme + ' experience/control-label text contrast: ' + JSON.stringify(contrasts));
    }
    await client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await client.wait(`(()=>{
      const r=document.querySelector('${widgetSelector}').getBoundingClientRect();
      return innerWidth===390 && r.x>=0 && r.right<=391;
    })()`, 'shared floating geometry settles after viewport resize');
    geometry = await layout();
    assert(geometry.workspace.x >= 0 && geometry.workspace.x + geometry.workspace.width <= 391
      && geometry.workspace.height > 150, 'floating project remains inside the narrow viewport: ' + JSON.stringify(geometry));
    await client.wait(`[...document.querySelectorAll('.frost-composer-toolbar button,.frost-composer-toolbar select')].filter(node=>!node.hidden&&node.getBoundingClientRect().width).every(node=>{const r=node.getBoundingClientRect();return r.x>=0&&r.right<=391&&r.bottom<=innerHeight})`, 'all composer controls settle inside the narrow viewport');
    const controls = await client.evaluate(`[...document.querySelectorAll('.frost-composer-toolbar button,.frost-composer-toolbar select')].filter(node=>!node.hidden&&node.getBoundingClientRect().width).map(node=>{const r=node.getBoundingClientRect();return {label:node.getAttribute('aria-label')||node.textContent,x:r.x,right:r.right,bottom:r.bottom}})`);
    assert(controls.length >= 7 && controls.every(control => control.x >= 0 && control.right <= 391 && control.bottom <= 844),
      'all composer controls remain visible at a narrow viewport: ' + JSON.stringify(controls));
    await client.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 844, deviceScaleFactor: 1, mobile: true });
    await client.wait(`innerWidth===320&&[...document.querySelectorAll('.frost-composer-toolbar button,.frost-composer-toolbar select')].filter(node=>!node.hidden&&node.getBoundingClientRect().width).every(node=>{const r=node.getBoundingClientRect();return r.x>=0&&r.right<=321&&r.bottom<=innerHeight})`,
      'all composer controls remain visible in a 320-pixel phone viewport');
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
