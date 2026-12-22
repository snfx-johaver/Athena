// Regression probe for the Content-Security-Policy in server.js.
//
// The bug this defends against: public/index.html has, since the initial
// commit, fetched /api/settings/public and injected
// `https://www.googletagmanager.com/gtag/js?id=<gaId>`. That origin was never
// added to the CSP. `git log -S googletagmanager -- server.js` returns nothing
// for the entire history, so every page load was answered with a script-src
// violation and Google Analytics never collected a single event. Not a
// regression -- a feature that never worked once.
//
// It survived for months because nothing checked. There was no test in this
// directory that read the CSP at all, so a directive could be missing from the
// initial commit onward and no run would ever go red. That absence is the real
// defect; the missing origin is just what it let through.
//
// Two layers, because one alone would be misleading:
//
//   Layer A walks public/ and asserts every external origin the site actually
//   fetches is permitted by some directive. It catches the general shape of the
//   bug -- adding a CDN or a font host and forgetting the policy.
//
//   Layer B asserts the GA4 origins specifically, against the SERIALISED
//   header. Layer A is structurally blind to them: gtag.js synthesises the
//   collect endpoints at runtime, so `www.google-analytics.com` and friends
//   appear nowhere in public/ and no scanner over that directory can ever see
//   them. A scanner on its own would have left the connectSrc and imgSrc
//   additions completely unguarded while looking like coverage.
//
// Layer B reads the emitted header rather than the source array on purpose.
// `https://*.google-analytics.com` is load-bearing -- EU visitors are routed to
// region-specific collect endpoints such as region1.google-analytics.com, and
// this site is served from the Netherlands, so that is the ordinary path. A
// serialisation quirk that dropped or rewrote the wildcard would yield a fix
// that passes a source-level assertion and still drops every beacon. The
// directives are extracted statically from server.js and handed to the real
// helmet, so what is asserted is what helmet actually puts on the wire.
//
// Layer B was then wrong a second time, and the same way. The first fix added
// googletagmanager to script-src and the analytics hosts to connect-src and
// img-src, this suite went green, and production still logged five img-src
// violations per page load -- gtag pings itself with IMAGES aimed at the
// SCRIPT host. Layer B only ever asserts the origins somebody thought of, so
// it is exactly as complete as the imagination of whoever last edited it.
// Anything learned from a browser belongs here immediately, spelled out, or it
// will be missing again.
//
// Both layers were, until the denial assertions below, entirely one-sided:
// they proved origins were PERMITTED and never that anything was REFUSED. A
// policy widened by appending "*" satisfies every positive assertion in this
// file, so the suite would have called an allow-everything img-src correct.
// Any future origin added here should come with the matching proof that the
// directive still denies.
//
// server.js calls server.listen() inside initData().then() and requires
// PostgreSQL, so it cannot be required here. The same static-file plus
// equivalent-runtime split that tests/canonical-host.js uses applies.
//
// Layer A extracts by a whitelist of fetch-bearing contexts rather than a
// blacklist of known false positives. A blacklist needs maintenance and rots
// silently; a whitelist fails closed, and the sentinel assertions below catch
// it if it fails too closed. Metadata that merely NAMES a URL is not a
// subresource and must not be asserted -- rel=canonical, og:url, JSON-LD @id
// and url fields, schema namespaces, and the placeholder= attributes in
// public/admin/index.html that show example URLs in input fields. Asserting
// those would push someone to widen the policy for a request that is never
// made.
//
// Run: node tests/csp-external-origins.js

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const helmet = require('helmet');

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');
const PUBLIC_DIR = path.join(ROOT, 'public');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\ncsp external origins\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// The CSP, lifted out of server.js.
// ---------------------------------------------------------------------------

ok(fs.existsSync(SERVER_PATH), 'server.js is present and readable',
  `expected a file at ${SERVER_PATH}`);
ok(fs.existsSync(PUBLIC_DIR), 'public/ is present and readable',
  `expected a directory at ${PUBLIC_DIR}`);

const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');

// Take the directives object literal by brace balance rather than by regex, so
// a reformat that moves entries onto separate lines does not break parsing.
function extractDirectivesSource(src) {
  const key = 'directives: {';
  const at = src.indexOf(key);
  if (at === -1) return null;
  const open = at + key.length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

const directivesSrc = extractDirectivesSource(serverSrc);
ok(directivesSrc !== null, 'the helmet contentSecurityPolicy directives block is found in server.js',
  'expected a "directives: {" object literal -- the helmet config was probably restructured');

// Evaluating the literal keeps this honest: the values asserted below are the
// ones server.js actually passes to helmet, not a copy that can drift.
let directives = {};
if (directivesSrc) {
  // eslint-disable-next-line no-new-func
  directives = new Function('aboutImageSource', 'readJSON', `return (${directivesSrc});`)(
    require('../lib/siteMetadata').aboutImageSource, () => ({}),
  );
}

const directiveNames = Object.keys(directives);
ok(directiveNames.length >= 10,
  `the directives block parses to a plausible policy (${directiveNames.length} directives)`,
  'too few directives parsed -- the extraction probably grabbed the wrong object');

for (const required of ['defaultSrc', 'scriptSrc', 'connectSrc', 'imgSrc', 'styleSrc', 'fontSrc']) {
  ok(Object.prototype.hasOwnProperty.call(directives, required),
    `the policy defines ${required}`);
}

// ---------------------------------------------------------------------------
// The serialised header, from the real helmet.
// ---------------------------------------------------------------------------

function directiveTokens(header, name) {
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (trimmed === name || trimmed.startsWith(name + ' ')) {
      return trimmed.slice(name.length).trim().split(/\s+/).filter(Boolean);
    }
  }
  return null;
}

async function serialiseCsp(cb) {
  const app = express();
  const start = serverSrc.indexOf('app.use(helmet({');
  const end = serverSrc.indexOf('\n}));', start);
  if (start < 0 || end < start) throw new Error('Actual Helmet middleware was not found');
  // eslint-disable-next-line no-new-func
  new Function('app', 'helmet', 'aboutImageSource', 'readJSON',
    serverSrc.slice(start, end + '\n}));'.length))(
    app, helmet, require('../lib/siteMetadata').aboutImageSource, () => ({}),
  );
  app.use(express.static(PUBLIC_DIR));
  app.use((req, res) => res.type('text/plain').send('ok'));

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  let responses;
  try {
    const { port } = server.address();
    responses = await Promise.all(['/', '/ui/calendar.html?v=2', '/ui/calendar.html',
      '/frost/', '/admin/', '/ui/other.html', '/ui/calendar.html/extra'].map(async url => {
      const response = await fetch(`http://127.0.0.1:${port}${url}`, { signal: AbortSignal.timeout(5000) });
      return { url, status: response.status, headers: response.headers, body: await response.text() };
    }));
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  cb(responses[0].headers.get('content-security-policy') || '', responses);
}

// ---------------------------------------------------------------------------
// Layer A -- every origin the site fetches must be permitted.
// ---------------------------------------------------------------------------

// A CSP source permits a host if it matches exactly, or via a leading *. label
// wildcard. Scheme is ignored when comparing, since a source may or may not
// carry one and both forms permit the host.
function sourcePermits(source, host) {
  let s = String(source).trim();
  if (s.startsWith("'")) return false;
  s = s.replace(/^https?:\/\//, '').replace(/[/:].*$/, '');
  if (!s) return false;
  if (s === '*') return true;
  if (s === host) return true;
  if (s.startsWith('*.')) return host === s.slice(2) || host.endsWith(s.slice(1));
  return false;
}

function permittedAnywhere(host) {
  return Object.entries(directives).some(([name, sources]) =>
    Array.isArray(sources) && name !== 'frameAncestors' && sources.some(s => sourcePermits(s, host)));
}

const HOST_RE = /^(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$/;
function addHost(map, raw, file, line) {
  const host = String(raw).toLowerCase();
  if (!HOST_RE.test(host)) return;
  if (!map.has(host)) map.set(host, []);
  map.get(host).push(`${file}:${line}`);
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

// `rel` values that cause a browser to fetch the href. Anything else -- most
// importantly `canonical` -- names a URL without requesting it.
const FETCHING_REL = /\b(stylesheet|preconnect|dns-prefetch|preload|modulepreload|icon|apple-touch-icon|manifest)\b/i;

function scanHtml(src, file, map) {
  // JSON-LD is metadata describing the page, never a subresource. Removed
  // first so its @context and url fields cannot reach the matchers below.
  const cleaned = src.replace(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][\s\S]*?<\/script>/gi, '');

  // src= on any element is always a fetch.
  for (const m of cleaned.matchAll(/\bsrc\s*=\s*["'](https:\/\/[^"']+)["']/gi)) {
    addHost(map, new URL(m[1]).hostname, file, lineOf(cleaned, m.index));
  }

  // href= only counts on <link>, and only for a fetching rel.
  for (const tag of cleaned.matchAll(/<link\b[^>]*>/gi)) {
    const html = tag[0];
    const rel = html.match(/\brel\s*=\s*["']([^"']+)["']/i);
    const href = html.match(/\bhref\s*=\s*["'](https:\/\/[^"']+)["']/i);
    if (!rel || !href || !FETCHING_REL.test(rel[1])) continue;
    addHost(map, new URL(href[1]).hostname, file, lineOf(cleaned, tag.index));
  }

  // Inline <script> bodies, including importmaps, behave like a .js file.
  for (const block of cleaned.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    scanScript(block[1], file, map, lineOf(cleaned, block.index) - 1);
  }
}

// Only URLs inside quoted string literals are treated as fetches. That excludes
// prose in comments, and `placeholder="https://..."`-style example text never
// reaches here because attributes are matched by name above.
function scanScript(src, file, map, lineOffset = 0) {
  const anchors = [...src.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:node|(?:document|doc)\.createElement)\(\s*['"]a['"]/g)]
    .map(match => match[1]);
  const originOnlyDeclarations = [...src.matchAll(/\b[\w$.]+\.origin\s*(?:===|!==)\s*([\w$]+)\b/g)]
    .map(match => match[1]).filter(name => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return [...src.matchAll(new RegExp(`\\b${escaped}\\b`, 'g'))].length === 2;
    }).map(name => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b(?:const|let|var)\\s+${escaped}\\s*=\\s*[^;()\x60\\r\\n]+;`, 'g');
    });
  src.split(/\r?\n/).forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
    let fetching = line.replace(/\b[A-Za-z_$][\w$.]*\.placeholder\s*=\s*(["'`])https:\/\/[^"'`]*\1/g, '')
      .replace(/\b[A-Za-z_$][\w$.]*\s*(?:===|!==)\s*(["'`])https:\/\/[^"'`]*\1/g, '');
    for (const declaration of originOnlyDeclarations) fetching = fetching.replace(declaration, '');
    for (const anchor of anchors) {
      const escaped = anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      fetching = fetching.replace(new RegExp(`\\b${escaped}\\.href\\s*=\\s*(["'\`])https:\\/\\/[^"'\`]*\\1`, 'g'), '');
    }
    for (const m of fetching.matchAll(/["'`]\s*(https:\/\/[A-Za-z0-9.*-]+)/g)) {
      try { addHost(map, new URL(m[1]).hostname, file, lineOffset + i + 1); } catch { /* not a URL */ }
    }
  });
}

// url( followed directly by https:// . Structurally excludes url("data:...."),
// which is where the http://www.w3.org/2000/svg namespaces live.
function scanCss(src, file, map) {
  for (const m of src.matchAll(/url\(\s*["']?(https:\/\/[^"')]+)/gi)) {
    try { addHost(map, new URL(m[1]).hostname, file, lineOf(src, m.index)); } catch { /* not a URL */ }
  }
}

const scanned = new Map();
const placeholderControl = new Map();
scanScript("address.placeholder = 'https://placeholder.example'; fetch('https://fetch.example');", 'control.js', placeholderControl);
const comparisonControl = new Map();
scanScript("if (url.origin !== 'https://navigation.example') fetch('https://fetch.example');", 'control.js', comparisonControl);
ok(!comparisonControl.has('navigation.example'), 'a navigation-origin comparison is not a subresource request');
ok(comparisonControl.has('fetch.example'), 'excluding a comparison must not hide a real fetch on the same line');
const expectedOriginControl = new Map();
scanScript("const expected = provider === 'google' ? 'https://google.example' : 'https://microsoft.example'; if (url.origin !== expected) throw Error(); fetch('https://fetch.example');", 'control.js', expectedOriginControl);
ok(!expectedOriginControl.has('google.example') && !expectedOriginControl.has('microsoft.example'),
  'a constant used only to compare navigation origins is not a subresource request');
ok(expectedOriginControl.has('fetch.example'), 'excluding an origin constant must not hide a real fetch on the same line');
const reusedOriginControl = new Map();
scanScript("const expected = 'https://fetch.example'; if (url.origin !== expected) throw Error(); fetch(expected);", 'control.js', reusedOriginControl);
ok(reusedOriginControl.has('fetch.example'), 'an origin constant also used by a fetch must still be checked');
const fetchedOriginControl = new Map();
scanScript("const expected = fetch('https://fetch.example'); if (url.origin !== expected) throw Error();", 'control.js', fetchedOriginControl);
ok(fetchedOriginControl.has('fetch.example'), 'an origin constant initializer cannot conceal a fetch');
ok(!placeholderControl.has('placeholder.example'), 'a script input placeholder is not a network request');
ok(placeholderControl.has('fetch.example'), 'excluding a placeholder must not hide a real fetch on the same line');
const anchorControl = new Map();
scanScript("const help = document.createElement('a'); help.href = 'https://help.example'; fetch('https://fetch.example');", 'control.js', anchorControl);
ok(!anchorControl.has('help.example'), 'an anchor navigation URL is not a subresource request');
ok(anchorControl.has('fetch.example'), 'excluding anchor navigation must not hide a fetch on the same line');
const stylesheetControl = new Map();
scanScript("const sheet = document.createElement('link'); sheet.href = 'https://styles.example';", 'control.js', stylesheetControl);
ok(stylesheetControl.has('styles.example'), 'a link stylesheet href remains a subresource request');

const isolated = new Map();
const frameFile = 'public/ui/calendar.html';
const isolatedParents = new Map([
  ['public/js/frost/calendarFrame.js', frameFile],
  ['public/vendor/calendar-card-pro/calendar-card-pro.js', 'public/js/frost/calendarFrame.js'],
]);
const escapedImports = [];
const frameSource = fs.readFileSync(path.join(ROOT, frameFile), 'utf8');
const framePolicy = frameSource.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] || '';
function privateCalendarPolicy(policy) {
  return ['default-src', 'connect-src'].every(name => {
    const tokens = directiveTokens(policy, name);
    return tokens?.length === 1 && tokens[0] === "'none'";
  }) && ['script-src', 'font-src'].every(name => {
    const tokens = directiveTokens(policy, name);
    return tokens?.length === 1 && tokens[0] === "'self'";
  }) && directiveTokens(policy, 'img-src')?.every(token => ["'self'", 'data:'].includes(token)) === true
    && directiveTokens(policy, 'style-src')?.every(token => ["'self'", "'unsafe-inline'"].includes(token)) === true;
}
ok(privateCalendarPolicy(framePolicy), 'the isolated calendar denies external connections, scripts, fonts and images');
ok(!privateCalendarPolicy(framePolicy.replace("connect-src 'none'", "connect-src 'none' https://example.com")),
  'MUST-FAIL: adding an external calendar connection invalidates its privacy boundary');
ok(!privateCalendarPolicy(framePolicy.replace("img-src 'self' data:", "img-src 'self' data: https://example.com")),
  'MUST-FAIL: adding an external calendar image invalidates its privacy boundary');
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full); continue; }
    const rel = path.relative(ROOT, full).replace(/\\/g, '/');
    const src = fs.readFileSync(full, 'utf8');
    if (/\.(?:m?js|html?)$/i.test(entry.name)) {
      for (const [script, parent] of isolatedParents) {
        if (rel === script || rel === parent) continue;
        if (src.includes('/' + path.basename(script))) escapedImports.push(`${rel}: ${script}`);
      }
    }
    if (/\.html?$/i.test(entry.name)) scanHtml(src, rel, scanned);
    else if (/\.m?js$/i.test(entry.name)) scanScript(src, rel, isolatedParents.has(rel) ? isolated : scanned);
    else if (/\.css$/i.test(entry.name)) scanCss(src, rel, scanned);
  }
})(PUBLIC_DIR);
ok(escapedImports.length === 0, 'calendar scripts are not loaded outside their isolated parent chain',
  escapedImports.join(', '));
ok(isolated.has('geocoding-api.open-meteo.com') && isolated.has('www.google.com'),
  'the calendar scan sees its vendor network attempts instead of silently omitting them');
for (const [script, parent] of isolatedParents) {
  ok(fs.readFileSync(path.join(ROOT, parent), 'utf8').includes('/' + path.basename(script)),
    `${script} is loaded by its declared isolated parent`);
}

// Anti-vacuous. A scanner that matched nothing would make every assertion below
// trivially true -- the same silent-green failure as the bug being fixed.
ok(scanned.size >= 6,
  `the scanner found a plausible number of fetched origins (${scanned.size})`,
  'too few origins matched -- the extraction patterns have probably gone stale');

for (const sentinel of ['www.googletagmanager.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com']) {
  ok(scanned.has(sentinel), `the scanner sees ${sentinel} among the fetched origins`,
    'a scanner that misses a known subresource cannot be trusted to catch a new one');
}

// The false positives that must NOT be treated as subresources. Named
// explicitly so that a future loosening of the matchers fails loudly here
// rather than quietly widening the policy.
for (const metadata of ['kometa.wiki', 'snfx.nl', 'schema.org', 'yourdomain.com', 'www.w3.org']) {
  ok(!scanned.has(metadata), `${metadata} is not mistaken for a fetched subresource`,
    'this URL is metadata or example text, not a request -- the CSP must not be widened for it');
}

for (const [host, where] of [...scanned].sort()) {
  ok(permittedAnywhere(host), `the CSP permits ${host}`,
    `referenced at ${where.slice(0, 3).join(', ')} but no directive allows it`);
}

// ---------------------------------------------------------------------------
// Layer B -- the GA4 origins, asserted on the wire.
// ---------------------------------------------------------------------------

serialiseCsp((header, responses) => {
  ok(header.length > 0, 'helmet emits a Content-Security-Policy header for the policy',
    'no header came back -- the serialisation harness failed, so nothing below is meaningful');

  for (const response of responses) {
    const calendar = ['/ui/calendar.html', '/ui/calendar.html?v=2'].includes(response.url);
    const ancestors = directiveTokens(response.headers.get('content-security-policy') || '', 'frame-ancestors');
    ok(ancestors?.length === 1 && ancestors[0] === (calendar ? "'self'" : "'none'"),
      `${response.url} ${calendar ? 'allows only same-origin framing' : 'still denies all framing'} on the wire`);
    ok(response.headers.get('x-frame-options') === 'SAMEORIGIN',
      `${response.url} retains same-origin X-Frame-Options without contradicting the calendar policy`);
    if (calendar) {
      ok(response.status === 200 && response.body.includes('<title>Frost calendar</title>'),
        `${response.url} serves the actual calendar document`);
      ok(privateCalendarPolicy(response.body.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] || ''),
        `${response.url} retains its restrictive renderer privacy policy`);
    }
  }

  ok(/script-src /.test(header) && /connect-src /.test(header) && /img-src /.test(header),
    'the serialised header carries script-src, connect-src and img-src');

  const frameTokens = directiveTokens(header, 'frame-src') || [];
  for (const name of ['script-src', 'frame-src']) {
    const sources = directiveTokens(header, name) || [];
    ok(sources.includes('https://sdk.scdn.co'), `${name} permits the official Spotify SDK origin`);
    ok(!sources.some(source => sourcePermits(source, 'sdk.scdn.co.evil.example')
      || sourcePermits(source, 'unrelated.scdn.co')), `${name} refuses Spotify lookalikes and unrelated CDN subdomains`);
  }
  ok((directiveTokens(header, 'img-src') || []).includes('https://i.scdn.co'), 'Spotify album artwork has an explicit image origin');
  ok(!(directiveTokens(header, 'img-src') || []).some(source => sourcePermits(source, 'i.scdn.co.evil.example')
    || sourcePermits(source, 'unrelated.scdn.co')), 'album artwork does not allow Spotify lookalikes or unrelated CDN subdomains');
  ok(frameTokens.includes('https://www.youtube-nocookie.com'), 'frame-src permits the explicitly loaded YouTube player');
  ok(!frameTokens.some(source => sourcePermits(source, 'www.youtube-nocookie.com.evil.example')),
    'frame-src refuses YouTube lookalike domains');

  // The tag itself. Without this the script never loads and nothing else matters.
  const scriptTokens = directiveTokens(header, 'script-src') || [];
  ok(scriptTokens.includes('https://www.googletagmanager.com'),
    'script-src permits https://www.googletagmanager.com on the wire',
    `script-src was: ${scriptTokens.join(' ') || '(absent)'}`);

  // Where the measurement data actually goes.
  const connectTokens = directiveTokens(header, 'connect-src') || [];
  for (const source of ['https://www.gstatic.com/maps/', 'data:']) {
    ok(connectTokens.includes(source), `connect-src permits ${source} on the wire`,
      `connect-src was: ${connectTokens.join(' ') || '(absent)'}`);
  }
  ok(!connectTokens.some(source => sourcePermits(source, 'www.gstatic.com')
    && source !== 'https://www.gstatic.com/maps/'),
  'connect-src does not grant broader www.gstatic.com access');
  for (const origin of [
    'https://www.google-analytics.com',
    'https://*.google-analytics.com',
    'https://analytics.google.com',
    'https://www.googletagmanager.com',
  ]) {
    ok(connectTokens.includes(origin), `connect-src permits ${origin} on the wire`,
      `connect-src was: ${connectTokens.join(' ') || '(absent)'}`);
  }

  // The image-beacon transports, and the diagnostic pings.
  //
  // `www.googletagmanager.com` in img-src is the gap that f2f2444 left open and
  // that this suite went green through. gtag sends its own health pings --
  // e=gtm.init (twice), e=gtm.js, e=gtag.config, e=gtm.dom -- as IMAGES to the
  // host it was loaded from. That is an img-src request to the *script* host,
  // a combination nobody thought to enumerate, so script-src listed
  // googletagmanager and img-src did not, and five requests per page load were
  // [FAILED] csp in production. Collection itself kept working -- the
  // /g/collect beacon is a POST to the regional host and 204s -- so the site
  // looked healthy from every angle except the console.
  //
  // Layer A cannot reach this and never could: these URLs are synthesised by
  // the gtag runtime and appear in no file under public/. Only an assertion on
  // the serialised header closes it.
  const imgTokens = directiveTokens(header, 'img-src') || [];
  // Maps loads its resource/tile host internally, outside the static scanner.
  for (const [label, tokens] of [['connect-src', connectTokens], ['img-src', imgTokens]]) {
    ok(tokens.includes('https://i.imgflip.com'), `${label} permits Imgflip meme previews and downloads`);
    ok(!tokens.some(t => sourcePermits(t, 'i.imgflip.com.evil.example')),
      `${label} still refuses Imgflip lookalike domains`);
    ok(tokens.some(t => sourcePermits(t, 'mapsresources-pa.googleapis.com')),
      `${label} permits Google Maps resources and tiles on the wire`);
    for (const denied of ['mapsresources-pa.googleapis.com.evil.example', 'unrelated.googleapis.com']) {
      ok(!tokens.some(t => sourcePermits(t, denied)),
        `${label} still refuses ${denied} without widening to all Google APIs`);
    }
  }
  for (const origin of [
    'https://www.google-analytics.com',
    'https://*.google-analytics.com',
    'https://www.googletagmanager.com',
  ]) {
    ok(imgTokens.includes(origin), `img-src permits ${origin} on the wire`,
      `img-src was: ${imgTokens.join(' ') || '(absent)'}`);
  }

  // The same requirement stated as the rule rather than as a token, so it still
  // holds if the origin is ever expressed as a wildcard or gains a scheme: the
  // host the tag is fetched from must be a permitted image source too, because
  // the tag pings itself.
  const TAG_HOST = 'www.googletagmanager.com';
  ok(scriptTokens.some(t => sourcePermits(t, TAG_HOST)) && imgTokens.some(t => sourcePermits(t, TAG_HOST)),
    'the tag host is permitted as an image source, not only as a script source',
    `script-src was: ${scriptTokens.join(' ') || '(absent)'}\n      img-src was: ${imgTokens.join(' ') || '(absent)'}`);

  // An allowlist is only an allowlist if it still refuses something.
  //
  // Every assertion above is either `includes(origin)` or `!test(exact broken
  // policy)`, and ADDITIVE widening defeats both at once. Append "*" to imgSrc
  // and all three includes still hold, the tag-host rule still holds, and the
  // negative regex below stops matching because the string changed -- so its
  // `!test` returns true. The suite goes green on a policy that permits every
  // image on the internet.
  //
  // Only the additive case was undetected. REPLACING the list outright
  // (imgSrc: ["*"]) was already caught, because the includes checks go false
  // when the tokens they name disappear. That distinction matters: nobody
  // rewrites a CSP list, they append one origin to it, which is exactly how
  // this directive has grown twice already -- so the undetected case is also
  // the realistic one.
  //
  // Stated with sourcePermits rather than a token comparison so it survives the
  // wildcard being written as "*", "https://*", or a scheme form.
  //
  // The sentinels are chosen so that no legitimate policy could ever permit
  // them. `example.com` is reserved by RFC 2606 and can never be a real origin.
  // The lookalike probes the one branch in sourcePermits that could be sloppy:
  // `*.google-analytics.com` matches by endsWith, and a matcher that compared
  // without the leading dot would permit a domain someone else can register.
  // Neither is matchable by any current source -- including `data:` and
  // `blob:`, which sourcePermits reduces to the bare tokens "data" and "blob"
  // and which therefore match no dotted host. A scheme source collapses to a
  // bare label, so a sentinel must contain a dot to stay outside their reach.
  //
  // These cannot pass vacuously through a sourcePermits that always returns
  // false: the tag-host assertion directly above would go red first.
  for (const denied of ['evil.example.com', 'evil-google-analytics.com']) {
    ok(!imgTokens.some(t => sourcePermits(t, denied)),
      `img-src still refuses ${denied} on the wire`,
      `img-src was: ${imgTokens.join(' ') || '(absent)'}\n      ` +
      `permitted by: ${imgTokens.filter(t => sourcePermits(t, denied)).join(' ') || '(none)'}`);
  }

  // The same one-sidedness, for the two directives where it matters more.
  //
  // img-src got denial assertions in PR #24; script-src and connect-src did
  // not, so appending "*" to either would still have satisfied every positive
  // assertion in this file. A widened script-src is a far worse outcome than a
  // widened img-src: it turns any stored string into a script source.
  //
  // THE TRAP THAT MAKES THIS KIND OF ASSERTION LIE. If script-src ever gains
  // 'strict-dynamic', supporting browsers IGNORE the host allowlist entirely
  // and defer to nonces/hashes. A host-based denial assertion would then be a
  // TRUE statement about a policy the browser does not honour -- green while
  // asserting nothing about real behaviour. Same for a nonce- source, which
  // implies the same posture. Both are absent today, and the assertion below
  // keeps them absent rather than leaving that fact in a comment that rots.
  // If this site ever moves to a nonce-based CSP, these denial assertions must
  // be revisited BEFORE the nonce lands, not after.
  for (const forbidden of ['strict-dynamic', 'nonce-']) {
    ok(!scriptTokens.some(t => t.includes(forbidden)),
      `script-src carries no ${forbidden} source, so host-based denial still describes the browser`,
      `script-src was: ${scriptTokens.join(' ') || '(absent)'}\n      ` +
      'with this token present the host allowlist is ignored and the denial assertions below ' +
      'would pass while proving nothing -- rewrite them for the new posture');
  }

  // Quoted tokens like 'self' and 'unsafe-inline' make sourcePermits return
  // false, which is exactly what a denial assertion wants: a quoted token
  // contributes nothing to permitting a host, so the denial holds. It can
  // cause neither a false red nor a false green. img-src already contains
  // 'self' plus the scheme sources data: and blob:, so this path is already
  // exercised rather than newly trusted.
  //
  // These cannot pass vacuously through a sourcePermits that always returns
  // false: the tag-host assertion above and the wildcard assertion below would
  // both go red first.
  for (const [label, tokens] of [['script-src', scriptTokens], ['connect-src', connectTokens]]) {
    for (const denied of ['evil.example.com', 'evil-google-analytics.com']) {
      ok(!tokens.some(t => sourcePermits(t, denied)),
        `${label} still refuses ${denied} on the wire`,
        `${label} was: ${tokens.join(' ') || '(absent)'}\n      ` +
        `permitted by: ${tokens.filter(t => sourcePermits(t, denied)).join(' ') || '(none)'}`);
    }
  }

  // The wildcard is the point. EU traffic lands on regionN.google-analytics.com,
  // and this site is served from the Netherlands, so an exact-host-only policy
  // would load the tag and then silently drop every beacon.
  ok(connectTokens.some(t => t === 'https://*.google-analytics.com'),
    'the regional-endpoint wildcard survives serialisation intact in connect-src',
    'without the literal wildcard, region1.google-analytics.com is blocked');
  ok(sourcePermits('https://*.google-analytics.com', 'region1.google-analytics.com'),
    'the wildcard covers region1.google-analytics.com');

  // The directive the original violation named. Kept as a literal string so the
  // failure reads as the browser error it corresponds to.
  ok(!/script-src 'self' 'unsafe-inline' 'unsafe-eval' cdn\.jsdelivr\.net cdn\.quilljs\.com;/.test(header),
    'script-src is no longer the exact policy that blocked gtag in production');

  // Likewise for the second violation, quoted from the browser verbatim. This
  // is the exact img-src that shipped in f2f2444 and that the console reported
  // five times per page load.
  ok(!/img-src 'self' data: blob: media\.licdn\.com i\.ytimg\.com \*\.ytimg\.com https:\/\/www\.google-analytics\.com https:\/\/\*\.google-analytics\.com;/.test(header),
    'img-src is no longer the exact policy that blocked the gtag diagnostic pings in production');

  // -------------------------------------------------------------------------
  // Google Signals: the extra origins travel together
  // -------------------------------------------------------------------------
  // Signals is switched on in the GA console, not in this repo, so no test can
  // detect that it has been enabled. What a test *can* stop is the half-fix.
  //
  // With Signals on, gtag pings advertising hosts as images in addition to the
  // analytics ones. Someone who enables it will see a console violation naming
  // whichever host happened to fire first, add that one origin, watch the error
  // go away for that request, and ship -- leaving the others still blocked and
  // failing intermittently, which is exactly how the f2f2444 gap survived
  // review the first time.
  //
  // So the rule is all-or-none rather than a list of required tokens: the
  // policy must not permit a proper subset of the Signals origins. Today none
  // are present and that is deliberate -- Signals is off, and pre-emptively
  // widening img-src for a feature nobody uses would weaken the policy for no
  // benefit. This assertion costs nothing while that stays true and turns a
  // partial future addition red.
  //
  // Deliberately NOT asserted: `td.doubleclick.net`. I could not substantiate
  // it, and a required-token assertion built on a guess is worse than none --
  // it would force a future maintainer to add an origin that may do nothing.
  const SIGNALS_ORIGINS = [
    'https://stats.g.doubleclick.net',
    'https://*.g.doubleclick.net',
    'https://www.google.com',
  ];

  // Anti-vacuous: a typo'd or emptied list would make the subset check below
  // trivially true, and an unparsed header would make it true for every policy.
  ok(SIGNALS_ORIGINS.length >= 3 && imgTokens.length > 0,
    'the Signals origin set and the parsed img-src are both non-empty',
    `origins: ${SIGNALS_ORIGINS.length}, img-src tokens: ${imgTokens.length}`);

  const signalsPresent = SIGNALS_ORIGINS.filter(o => imgTokens.includes(o));
  ok(signalsPresent.length === 0 || signalsPresent.length === SIGNALS_ORIGINS.length,
    'img-src permits either all of the Google Signals origins or none of them',
    `img-src carries ${signalsPresent.length} of ${SIGNALS_ORIGINS.length}: ` +
    `${signalsPresent.join(' ') || '(none)'}\n      ` +
    `missing: ${SIGNALS_ORIGINS.filter(o => !imgTokens.includes(o)).join(' ') || '(none)'}\n      ` +
    'enabling Google Signals requires all of them; a subset fails intermittently');

  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail === 0 ? 0 : 1);
}).catch(error => { console.error(error); process.exitCode = 1; });
