'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');

const source = fs.readFileSync(process.env.STATIC_HTML_CACHE_SERVER
  || path.join(__dirname, '..', 'server.js'), 'utf8').replace(/\r\n/g, '\n');
const staticStart = source.indexOf('const calendarFrameAssets = ');
const staticMount = source.indexOf("app.use(express.static(path.join(__dirname, 'public'), {", staticStart);
const staticEnd = source.indexOf('\n}));', staticStart);
const helpersStart = source.indexOf('function sendNoStoreHtml(');
const helpersEnd = source.indexOf('// --- The static mount above', helpersStart);
assert.ok(staticStart >= 0 && staticMount > staticStart && staticEnd > staticMount
  && helpersStart > staticEnd && helpersEnd > helpersStart);
const staticCode = source.slice(staticStart, staticEnd + '\n}));'.length);
const helpers = source.slice(helpersStart, helpersEnd);
const route = pattern => {
  const found = source.match(pattern);
  assert.ok(found, 'Actual entry route must be found');
  return found[0];
};
const routes = [
  route(/function moduleContentView\(content\) \{[\s\S]*?\n\}/),
  route(/app\.get\(\['\/', '\/index.html'\], \(req, res\) => \{[\s\S]*?\n\}\);/),
  route(/app\.get\('\/frost', requireAuthOrRedirect, \(req, res\) => \{[\s\S]*?\n\}\);/),
].join('\n');

function get(port, url, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path: url, headers }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    request.setTimeout(5000, () => request.destroy(new Error('Local cache test timed out')));
    request.on('error', reject);
  });
}

async function probe(code, directory, environment) {
  const app = express();
  let content = { seo: { title: 'entry-fixture' } };
  vm.runInNewContext(routes + '\n' + code + '\n' + helpers, {
    app, express, path, __dirname: directory,
    fs, renderSiteIndex: require('../lib/siteMetadata').renderSiteIndex,
    readJSON: () => content, instancePresentationSettings: {},
    productModules: { templateEnabled: () => true },
    process: { env: { NODE_ENV: environment } },
    requireAuthOrRedirect(req, res, next) {
      if (req.headers['x-test-auth'] === 'yes') next();
      else res.redirect('/login');
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  try {
    const port = server.address().port;
    for (const url of ['/', '/index.html', '/index.html?v=1', '/frost', '/frost/', '/frost/index.html']) {
      const response = await get(port, url, { 'x-test-auth': 'yes' });
      assert.equal(response.status, 200, url);
      assert.match(response.headers['content-type'], /^text\/html/);
      assert.equal(response.headers['cache-control'], 'no-store, no-cache, must-revalidate, private',
        'HTML_CACHE_POLICY ' + environment + ' ' + url);
      assert.equal(response.headers.pragma, 'no-cache', url);
      assert.match(response.body, /entry-fixture/);
      const conditional = await get(port, url, {
        'x-test-auth': 'yes', 'if-none-match': response.headers.etag,
      });
      assert.ok([200, 304].includes(conditional.status));
      assert.equal(conditional.headers['cache-control'], response.headers['cache-control']);
      assert.equal(conditional.headers.pragma, 'no-cache');
    }
    assert.equal((await get(port, '/frost')).status, 302, 'Explicit Frost route keeps auth boundary');
    content = { seo: { title: 'Changed <local> name', siteUrl: 'https://site.example.test' } };
    for (const url of ['/', '/index.html']) {
      const rendered = await get(port, url, { host: 'spoofed.example.test' });
      assert.match(rendered.body, /<title>Changed &lt;local&gt; name<\/title>/);
      assert.match(rendered.body, /href="https:\/\/site.example.test\/"/);
      assert.doesNotMatch(rendered.body, /spoofed\.example\.test|snfx\.nl/);
    }
    for (const url of ['/js/app.js?v=190', '/style.css?v=7', '/js/frost/calendarFrame.js?v=1']) {
      const response = await get(port, url);
      assert.equal(response.status, 200, url);
      assert.equal(response.headers['cache-control'], environment === 'production'
        ? 'public, max-age=604800, immutable' : 'public, max-age=0', url);
      assert.equal(response.headers.pragma, undefined);
      assert.equal(response.headers['access-control-allow-origin'],
        url.startsWith('/js/frost/calendarFrame.js') ? 'null' : undefined,
        'Only the sandboxed Calendar dependency receives opaque-origin access');
      const conditional = await get(port, url, { 'if-none-match': response.headers.etag });
      assert.equal(conditional.status, 304);
      assert.equal(conditional.headers['cache-control'], response.headers['cache-control']);
    }
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-html-cache-'));
  try {
    fs.mkdirSync(path.join(directory, 'public', 'frost'), { recursive: true });
    fs.mkdirSync(path.join(directory, 'public', 'js', 'frost'), { recursive: true });
    for (const file of ['index.html', path.join('frost', 'index.html')]) {
      fs.writeFileSync(path.join(directory, 'public', file),
        '<!doctype html><!-- INSTANCE_METADATA_START --><title>entry-fixture</title><!-- INSTANCE_METADATA_END -->');
    }
    fs.writeFileSync(path.join(directory, 'public', 'js', 'app.js'), 'window.entryFixture = true;');
    fs.writeFileSync(path.join(directory, 'public', 'js', 'frost', 'calendarFrame.js'), 'export {};');
    fs.writeFileSync(path.join(directory, 'public', 'style.css'), 'body { color: black; }');
    await probe(staticCode, directory, 'production');
    await probe(staticCode, directory, 'development');
    const header = "      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');";
    assert.equal(staticCode.split(header).length - 1, 1, 'Mutation must target the real static HTML override');
    await assert.rejects(probe(staticCode.replace(header, ''), directory, 'production'),
      error => error.code === 'ERR_ASSERTION' && error.message.includes('HTML_CACHE_POLICY'),
      'Removing static HTML protection must fail on an actual HTTP response');
    console.log('Static HTML cache: production/development entry routes, conditional requests, immutable assets and must-fail control passed');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
