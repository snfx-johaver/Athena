'use strict';

// Manual offline acceptance: real entry pages and browser cookies, synthetic APIs only.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { serve, connect } = require('./control-widgets-browser.cjs');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const browserPath = process.env.CONTROL_WIDGET_BROWSER || (process.platform === 'win32'
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : '/usr/bin/chromium');
  await fs.access(browserPath);
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-auth-browser-'));
  let unavailable = false, logins = 0, logouts = 0;
  const server = http.createServer((req, res) => {
    const json = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const authed = /(?:^|; )fixture_session=authenticated(?:;|$)/.test(req.headers.cookie || '');
    if (req.url === '/api/auth/check') {
      return unavailable ? json({ error: 'Planted auth rate limit' }, 429)
        : json({ authenticated: authed, accountScope: authed ? 'a'.repeat(64) : null });
    }
    if (req.url === '/api/login') {
      assert.equal(req.method, 'POST');
      assert.equal(req.headers['x-csrf-token'], 'fixture-csrf-not-a-live-credential');
      logins++;
      res.setHeader('Set-Cookie', 'fixture_session=authenticated; Path=/; HttpOnly; SameSite=Lax');
      return json({ success: true });
    }
    if (req.url === '/api/logout') {
      logouts++;
      res.setHeader('Set-Cookie', 'fixture_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
      return json({ success: true });
    }
    if (req.url === '/api/content') return json({ authenticated: authed, sections: [] });
    if (req.url === '/api/infra') return json([]);
    if (req.url === '/') req.url = '/index.html';
    serve(req, res).catch(error => { console.error(error); res.writeHead(500); res.end(); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = spawn(browserPath, ['--headless=new', '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
    '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let client;
  try {
    let debugPort;
    for (let i = 0; i < 100; i++) {
      try {
        debugPort = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
        if (debugPort) break;
      } catch (error) { if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error; }
      await pause(100);
    }
    assert(debugPort, 'Isolated browser exposes a debugger');
    const target = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(item => item.type === 'page');
    client = await connect(target.webSocketDebuggerUrl);
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', { urls: ['*://cdn.jsdelivr.net/*', '*://cdn.quilljs.com/*', '*://fonts.googleapis.com/*', '*://fonts.gstatic.com/*'] });
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('snfx-visual-mode','eco');
      localStorage.setItem('frost-muted','true');
      window.fixtureAuthResponses=0;
      const originalFetch=window.fetch;
      window.fetch=async(...args)=>{
        const response=await originalFetch(...args);
        if(args[0]==='/api/auth/check')window.fixtureAuthResponses++;
        return response;
      };
    ` });
    await client.send('Network.setCookie', { name: 'fixture_session', value: 'authenticated', url: origin, httpOnly: true, sameSite: 'Lax' });
    await client.send('Page.navigate', { url: origin + '/frost' });
    await client.wait(`window.SNFXAuthenticated===true&&!!window.Frost&&document.querySelector('.frost-panel.open')`, 'standalone Frost initialized from the page auth owner');
    assert.equal(await client.evaluate(`document.querySelectorAll('.frost-cc-surface').length`), 1,
      'Cleanup control starts with a real standalone widget surface');
    await client.evaluate(`document.querySelector('.frost-cc-surface').insertAdjacentHTML('beforeend','<p id="fixture-private-widget">Private fixture widget</p>');
      document.querySelector('.frost-media-layer').insertAdjacentHTML('beforeend','<p id="fixture-floating-widget">Private floating widget</p>')`);
    await client.send('Network.deleteCookies', { name: 'fixture_session', url: origin });
    await client.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await client.wait(`window.SNFXAuthenticated===false&&!document.querySelector('.frost-panel,.frost-cc-surface,.frost-cc-scrim,.frost-media-layer,#fixture-private-widget,#fixture-floating-widget')`, 'standalone expiry removes all private widget surfaces');
    await client.send('Network.setCookie', { name: 'fixture_session', value: 'authenticated', url: origin, httpOnly: true, sameSite: 'Lax' });
    await client.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await client.wait(`window.SNFXAuthenticated===true&&!!window.Frost&&document.querySelector('.frost-panel.open')`, 'standalone reauthentication builds fresh voice and widget state');
    assert.equal(await client.evaluate(`document.querySelectorAll('.frost-cc-surface').length`), 1,
      'Reauthentication builds one fresh surface, not a second copy beside stale private widgets');
    await client.evaluate(`document.querySelector('.frost-close-btn').click()`);
    await client.wait(`location.pathname==='/'&&window.SNFXAuthenticated===true&&!!document.querySelector('.frost-orb')`, 'closing Frost preserves sign-in on the homepage');
    assert.equal(logouts, 0, 'Closing Frost never requests logout');
    assert.equal(await client.evaluate(`document.getElementById('mainLoginForm').style.display`), 'none');

    unavailable = true;
    let before = await client.evaluate('fixtureAuthResponses');
    await client.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await client.wait(`fixtureAuthResponses>${before}`, 'failed focus probe completed');
    assert.equal(await client.evaluate(`SNFXAuthenticated&&!!document.querySelector('.frost-orb')&&document.getElementById('mainLoginForm').style.display==='none'`), true,
      'A rate-limited probe cannot create the reported signed-out homepage with a live Frost orb');

    unavailable = false;
    await client.evaluate(`document.querySelector('.frost-messages').insertAdjacentHTML('beforeend','<p id="fixture-private-message">Private fixture</p>')`);
    await client.send('Network.deleteCookies', { name: 'fixture_session', url: origin });
    await client.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await client.wait(`window.SNFXAuthenticated===false&&!document.querySelector('.frost-orb')&&!document.querySelector('.frost-panel')`, 'confirmed missing session clears Frost');
    assert.equal(await client.evaluate(`!!document.getElementById('fixture-private-message')`), false);
    assert.equal(await client.evaluate(`!!document.querySelector('.frost-cc-surface,.frost-cc-scrim,.frost-heard')`), false,
      'Private command-center widgets and voice transcript surfaces must also be removed');
    assert.equal(await client.evaluate(`document.getElementById('mainLoginForm').style.display`), '');

    unavailable = true;
    await client.evaluate(`document.getElementById('loginUser').value='fixture';
      document.getElementById('loginPass').value='synthetic-offline-password';
      document.getElementById('mainLoginForm').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))`);
    await client.wait(`document.getElementById('loginModalError').textContent.includes('verification is unavailable')`, 'accepted login with unavailable confirmation reports the real uncertainty');
    assert.doesNotMatch(await client.evaluate(`document.getElementById('loginModalError').textContent`), /proxy|did not keep/);
    assert.equal(logins, 1, 'Accepted credentials are never automatically replayed');
    unavailable = false;
    await client.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await client.wait(`window.SNFXAuthenticated===true&&!!document.querySelector('.frost-orb')&&!!window.Frost`, 'recovering verification restores the retained browser session without another login');
    assert.equal(await client.evaluate(`document.querySelectorAll('.frost-cc-surface').length`), 0,
      'The homepage does not resurrect standalone command-center widgets');
    assert.equal(logins, 1);
    await client.evaluate(`document.getElementById('mainLogoutBtn').click()`);
    await client.wait(`window.SNFXAuthenticated===false&&!document.querySelector('.frost-orb')`, 'explicit logout removes the launcher');
    assert.equal(logouts, 1);

    await client.send('Page.navigate', { url: origin + '/frost' });
    await client.wait(`window.SNFXAuthenticated===false&&document.querySelector('.frost-page-loading a')`, 'signed-out standalone entry offers sign-in instead of private widgets');
    assert.equal(await client.evaluate(`document.querySelector('.frost-orb')===null`), true);
    console.log('Auth browser: Frost close, shared homepage state, 429 probe, cookie loss, login confirmation recovery, logout and signed-out standalone entry passed');
  } finally {
    if (client) {
      try { await client.send('Browser.close'); } catch { browser.kill(); }
      client.close();
    } else browser.kill();
    await new Promise(resolve => {
      if (browser.exitCode !== null) resolve();
      else { browser.once('exit', resolve); setTimeout(resolve, 3000); }
    });
    await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
