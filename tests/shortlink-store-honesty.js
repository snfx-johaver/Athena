'use strict';

/**
 * SHORT LINK STORE HONESTY.
 *
 * The same commitment as tests/frost-telemetry-honesty.js and
 * tests/frost-error-honesty.js, applied to the TinyTubeQR short-link panel, and
 * written to the standard those files set rather than a new one:
 *
 *   - extract the REAL function from the shipped source by brace-matching and
 *     run it, never re-type a copy of the logic, so a future edit to the real
 *     function is what this test exercises;
 *   - assert on the rendered output, not on "it returned something";
 *   - include a MUST-FAIL CONTROL for every property, so a reader can see the
 *     check is not vacuously green.
 *
 * The property under test, stated once: this panel must show a value it
 * actually has, or say plainly that it does not have one. It must never show a
 * zero, a dash, an empty list, or a plausible-looking date standing in for
 * "unknown" -- each of those reads as a real measurement to the one person who
 * will act on it.
 *
 * Two values here are genuinely different from each other and the difference is
 * the entire point:
 *
 *   hit_count is NOT NULL DEFAULT 0, so 0 is a true measurement: "followed zero
 *   times". Rendering it as 0 is honest.
 *
 *   last_used_at is nullable, and NULL means "never followed". There is no
 *   number that means that. Rendering it as a date -- any date, including the
 *   creation date -- would be a fabrication, and rendering it as a dash would
 *   read as "no data available" rather than "this has never happened".
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const adminSrc = fs.readFileSync(path.join(ROOT, 'public/apps/tubeqr/tubeqr.js'), 'utf8');
const schemaSrc = fs.readFileSync(path.join(ROOT, 'migrate/schema.sql'), 'utf8');
const dalSrc = fs.readFileSync(path.join(ROOT, 'migrate/dal.js'), 'utf8');

let checks = 0;
function check(label, fn) {
  fn();
  checks++;
  console.log('  ok  ' + label);
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

// Brace-matching extractor. Mirrors tests/frost-telemetry-honesty.js `extract`:
// if the function is renamed or removed this returns null and the suite fails
// loudly instead of quietly testing an empty string.
function extract(src, fnName) {
  const start = src.indexOf(`function ${fnName}(`);
  if (start === -1) return null;
  let depth = 0;
  let seenBrace = false;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') { depth++; seenBrace = true; }
    else if (src[i] === '}') {
      depth--;
      if (seenBrace && depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

const adminCode = stripComments(adminSrc);

console.log('\nshortlink-store-honesty');
console.log('  --- controls: the extractor finds real code, not nothing ---');

check('CONTROL: stripping comments left the TinyTubeQR client intact', function () {
  assert.ok(
    adminCode.includes('slFormatLastUsed') && adminCode.includes('/api/admin/shortlinks'),
    `stripped source is ${adminCode.length} bytes -- an over-eager strip would ` +
    'make every extraction below run against nothing'
  );
});

const lastUsedSrc = extract(adminCode, 'slFormatLastUsed');
const hitsSrc = extract(adminCode, 'slFormatHits');
const renderSrc = extract(adminCode, 'slRenderLinks');
const loadSrc = extract(adminCode, 'loadShortLinks');

check('CONTROL: all four real functions were extracted', function () {
  assert.ok(lastUsedSrc, 'slFormatLastUsed not found in tubeqr.js');
  assert.ok(hitsSrc, 'slFormatHits not found in tubeqr.js');
  assert.ok(renderSrc, 'slRenderLinks not found in tubeqr.js');
  assert.ok(loadSrc, 'loadShortLinks not found in tubeqr.js');
  // Guard against a brace-match that terminated a character in.
  assert.ok(lastUsedSrc.length > 80, `slFormatLastUsed extracted only ${lastUsedSrc.length} bytes`);
  assert.ok(renderSrc.length > 400, `slRenderLinks extracted only ${renderSrc.length} bytes`);
});

// Build the real functions with their browser collaborators.
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const slFormatLastUsed = new Function('escapeHtml', 'window', `${lastUsedSrc}; return slFormatLastUsed;`)(
  escapeHtml, { SNFXTime: require('../public/utils/siteTime') },
);
const slFormatHits = new Function(`${hitsSrc}; return slFormatHits;`)();

console.log('\n  --- last_used_at: never-followed is stated, never fabricated ---');

check('NULL last_used_at says "never used" in words', function () {
  const out = slFormatLastUsed(null);
  assert.match(out, /never used/i, `got ${JSON.stringify(out)}`);
});

check('undefined and empty-string last_used_at behave the same as NULL', function () {
  assert.match(slFormatLastUsed(undefined), /never used/i);
  assert.match(slFormatLastUsed(''), /never used/i);
});

check('NULL last_used_at is NOT rendered as a dash, a zero, or blank', function () {
  const out = slFormatLastUsed(null);
  assert.notStrictEqual(out.trim(), '', 'a blank cell reads as "loading" or "nothing to see"');
  assert.notStrictEqual(out.trim(), '-', 'a dash reads as "no data available"');
  assert.notStrictEqual(out.trim(), '\u2014');
  assert.ok(!/^0$/.test(out.trim()), 'a zero reads as a real measurement');
});

check('NULL last_used_at produces NO date-like text whatsoever', function () {
  const out = slFormatLastUsed(null);
  // The fabrication this guards against is rendering the creation date, or
  // new Date(null) -- which is the epoch, and looks entirely plausible.
  assert.ok(!/\d{4}/.test(out), `a 4-digit year leaked into "${out}"`);
  assert.ok(!/1970/.test(out), 'new Date(null) is the epoch and would look like a real visit');
});

check('an unreadable timestamp is stated, not silently dropped', function () {
  const out = slFormatLastUsed('not-a-date');
  assert.match(out, /unreadable/i, `got ${JSON.stringify(out)}`);
  assert.ok(!/Invalid Date/.test(out), 'raw "Invalid Date" leaked to the UI');
});

check('CONTROL: a REAL timestamp does render as a date', function () {
  // Without this, every assertion above would pass on a function that returned
  // "never used" for absolutely everything.
  const out = slFormatLastUsed('2024-03-05T10:00:00Z');
  assert.ok(!/never used/i.test(out), `a real timestamp was reported as never used: ${out}`);
  assert.match(out, /\d/, `a real timestamp rendered with no digits: ${out}`);
});

console.log('\n  --- hit_count: 0 is a measurement, missing is not ---');

check('a missing hit_count says "not recorded", not 0', function () {
  assert.match(slFormatHits(null), /not recorded/i);
  assert.match(slFormatHits(undefined), /not recorded/i);
  assert.ok(!/^0$/.test(slFormatHits(null).trim()),
    'rendering an absent count as 0 is exactly the claim this repo forbids');
});

check('a non-numeric hit_count says "not recorded" rather than NaN', function () {
  const out = slFormatHits('banana');
  assert.match(out, /not recorded/i, `got ${JSON.stringify(out)}`);
  assert.ok(!/NaN/.test(out), 'raw NaN leaked to the UI');
});

check('a genuine zero DOES render as 0', function () {
  // The counterpart honesty: 0 hits is a real, measured fact. Softening it to
  // "not recorded" would be dishonest in the other direction.
  assert.strictEqual(slFormatHits(0).trim(), '0');
  assert.strictEqual(slFormatHits('0').trim(), '0');
});

check('CONTROL: real counts render as themselves', function () {
  assert.strictEqual(slFormatHits(42).trim(), '42');
  assert.strictEqual(slFormatHits('7').trim(), '7');
});

console.log('\n  --- the schema is what makes the distinction above true ---');

// The two rules above are only correct if the columns are actually declared
// the way they claim. If hit_count ever became nullable, rendering 0 for a
// NULL would start being a lie and slFormatHits would need to change.
const block = schemaSrc.match(/-- >>> SHORT LINKS BEGIN([\s\S]*?)-- <<< SHORT LINKS END/);

check('CONTROL: the SHORT LINKS schema block was located', function () {
  assert.ok(block, 'delimited SHORT LINKS block not found in migrate/schema.sql');
  assert.ok(block[1].includes('short_links'),
    'the block was found but does not mention short_links -- wrong match');
});

check('hit_count is NOT NULL DEFAULT 0, so 0 is genuinely a measurement', function () {
  assert.match(block[1], /hit_count[^,]*NOT NULL/i,
    'hit_count is nullable -- slFormatHits rendering 0 would then be a fabrication');
  assert.match(block[1], /hit_count[^,]*DEFAULT\s+0/i);
});

check('last_used_at is nullable, so NULL genuinely means never followed', function () {
  assert.match(block[1], /last_used_at\s+TIMESTAMPTZ/i);
  assert.ok(!/last_used_at[^,]*NOT NULL/i.test(block[1]),
    'last_used_at is NOT NULL -- then it would need a fabricated initial value');
  assert.ok(!/last_used_at[^,]*DEFAULT\s+(now|CURRENT)/i.test(block[1]),
    'defaulting last_used_at to now() would claim every new link had just been visited');
});

check('recordHit sets last_used_at, so "never used" stops being true once it is', function () {
  const rec = extract(stripComments(dalSrc), 'recordHit')
    || dalSrc.match(/recordHit[\s\S]{0,400}/)?.[0];
  assert.ok(rec, 'recordHit not found in migrate/dal.js');
  assert.match(rec, /last_used_at/,
    'recordHit does not touch last_used_at -- the field would read "never used" forever');
  assert.match(rec, /hit_count\s*=\s*hit_count\s*\+\s*1/,
    'the counter must increment in SQL, or concurrent hits silently lose counts');
});

console.log('\n  --- an unreachable store must not look like an empty one ---');

check('CONTROL: the non-OK branch exists in loadShortLinks', function () {
  assert.match(loadSrc, /res\.ok/,
    'loadShortLinks does not check res.ok -- a 503 would be parsed as data');
});

check('a failed read renders NO list, rather than an empty one', function () {
  // An empty list after a failed read is a claim: "you have no short links".
  // That is a different statement from "I could not find out", and the wrong
  // one -- an admin would reasonably conclude their links were gone.
  const failBranch = loadSrc.slice(loadSrc.indexOf('res.ok'), loadSrc.indexOf('const data'));
  assert.ok(failBranch.length > 40, 'failed to slice the non-OK branch -- assertions below would be vacuous');
  assert.match(failBranch, /slList\.innerHTML\s*=\s*''/,
    'the failure branch does not clear the list');
  assert.ok(!/No short links yet/.test(failBranch),
    'the failure branch renders the empty state, claiming the links do not exist');
  assert.match(failBranch, /error/,
    'the failure branch does not surface an error status');
});

check('the failure message does not claim the links were lost', function () {
  assert.match(loadSrc, /unreachable/i,
    'the 503 path should name the store as unreachable rather than blaming the data');
  assert.match(loadSrc, /not been lost|have not been lost/i,
    'an admin seeing an empty panel needs to be told their links still exist');
});

check('the network-throw path also clears the list rather than leaving stale rows', function () {
  const catchBranch = loadSrc.slice(loadSrc.lastIndexOf('catch'));
  assert.ok(catchBranch.length > 40, 'failed to slice the catch branch');
  assert.match(catchBranch, /slList\.innerHTML\s*=\s*''/,
    'a network failure leaves the previous list on screen, which then reads as current');
  assert.ok(!/No short links yet/.test(catchBranch));
});

check('CONTROL: the genuine empty state DOES exist on the success path', function () {
  // Otherwise "renders no empty state" above could pass simply because the
  // panel has no empty state at all, which would be its own dishonesty.
  assert.match(renderSrc, /No short links yet/,
    'there is no true empty state -- a real zero-link account would show nothing at all');
});

async function checkTinyTubeQR() {
  const vm = require('node:vm');
  const standalone = fs.readFileSync(path.join(ROOT, 'public/apps/tubeqr/index.html'), 'utf8');
  const embedded = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const admin = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');
  assert.doesNotMatch(admin, /data-panel="shortlinks"|id="sl-list"/);
  for (const html of [standalone, embedded]) {
    assert.deepStrictEqual([...html.matchAll(/class="tubeqr-tab[^"]*" data-tab="([^"]+)"/g)]
      .map(match => match[1]), ['downloader', 'qrcode', 'shortlinks', 'memes']);
    assert.match(html, /id="panel-shortlinks"/);
    assert.match(html, /TinyTubeQR/);
    assert.match(html, /src="\/utils\/siteTime\.js/);
    assert.match(html, /id="sl-form"/);
  }
  const nodes = new Map();
  for (const [, id] of standalone.matchAll(/id="([^"]+)"/g)) {
    const classes = new Set(id === 'panel-downloader' ? ['active'] : []);
    nodes.set(id, {
      value: '', innerHTML: '', textContent: '', disabled: false, handlers: {},
      classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) },
      addEventListener(type, handler) { this.handlers[type] = handler; },
      reset() { for (const id of ['sl-slug', 'sl-target', 'sl-note']) nodes.get(id).value = ''; },
      focus() {},
    });
  }
  const tabs = ['downloader', 'qrcode', 'shortlinks', 'memes'].map(tab => ({
    dataset: { tab }, classList: { add() {}, remove() {} },
    addEventListener(_type, handler) { this.click = handler; },
  }));
  const requests = [];
  const events = {};
  let reply = { ok: true, json: async () => ({ links: [] }) };
  const nextTarget = 'https://example.com/edited';
  const context = {
    document: {
      getElementById: id => nodes.get(id),
      querySelectorAll: selector => selector === '.tubeqr-tab' ? tabs
        : selector === '.tubeqr-panel' ? ['downloader', 'qrcode', 'shortlinks', 'memes'].map(id => nodes.get('panel-' + id)) : [],
      addEventListener: (type, handler) => { events[type] = handler; },
    },
    window: { SNFXTime: { ready: Promise.resolve(), dateTime: value => value.toISOString() },
      snfxCsrfToken: () => 'live-token', location: { origin: 'https://example.com', host: 'example.com' } },
    fetch: async (url, init) => { requests.push({ url, ...init }); return reply; },
    navigator: { clipboard: { writeText: async () => {} } },
    prompt: () => nextTarget, confirm: () => true, AbortSignal,
  };
  vm.runInNewContext(adminSrc, context);
  assert.strictEqual(requests.length, 0, 'loading either page must not fetch private inventory');
  tabs[2].click();
  await new Promise(resolve => setImmediate(resolve));
  assert(nodes.get('panel-shortlinks').classList.contains('active'));
  assert(!nodes.get('panel-downloader').classList.contains('active'));
  assert.match(nodes.get('sl-list').innerHTML, /No short links yet/);
  assert.strictEqual(requests[0].credentials, 'same-origin');

  reply = { ok: true, json: async () => ({ links: [
    { id: 1, slug: 'news', note: '<News & updates>', target_url: 'https://example.com/news', enabled: true },
    { id: 2, slug: 'unnamed', note: '', target_url: 'https://example.com/other', enabled: true },
  ] }) };
  tabs[2].click();
  await new Promise(resolve => setImmediate(resolve));
  const rows = nodes.get('sl-list').innerHTML;
  assert.match(rows, /class="sl-row-main">\s*<span class="sl-name" title="&lt;News &amp; updates&gt;">&lt;News &amp; updates&gt;<\/span>\s*<a class="sl-short"/);
  assert.match(rows, /class="sl-name" title="unnamed">unnamed<\/span>/);
  assert.doesNotMatch(rows, /class="sl-note"/);

  reply = { ok: false, status: 401 };
  tabs[2].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(nodes.get('sl-list').innerHTML, '');
  assert.match(nodes.get('sl-list-status').textContent, /Sign in/);
  reply = { ok: true, json: async () => ({}) };
  tabs[2].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(nodes.get('sl-list').innerHTML, '');
  assert.match(nodes.get('sl-list-status').textContent, /invalid short-link inventory/);

  reply = { ok: true, json: async () => ({ slug: 'fixture', links: [] }) };
  nodes.get('sl-slug').value = 'fixture';
  nodes.get('sl-target').value = 'https://example.com/long';
  await nodes.get('sl-form').handlers.submit({ preventDefault() {} });
  const created = requests.find(request => request.method === 'POST');
  assert.strictEqual(created.headers['X-CSRF-Token'], 'live-token');
  assert.strictEqual(JSON.parse(created.body).slug, 'fixture');
  assert.strictEqual(nodes.get('sl-create-btn').disabled, false);
  assert.match(nodes.get('sl-create-status').textContent, /Created example.com\/fixture/);
  await nodes.get('sl-generate-btn').handlers.click();
  assert.strictEqual(nodes.get('sl-slug').value, 'fixture');

  const row = { dataset: { id: '7' }, querySelector: selector =>
    selector === '.sl-target' ? { title: 'https://example.com/long' } : { textContent: 'example.com/fixture' } };
  const btn = { dataset: {}, textContent: 'Enable', closest: () => row, disabled: false };
  const clickAction = action => {
    btn.dataset.slAction = action;
    return nodes.get('sl-list').handlers.click({ target: { closest: () => btn } });
  };
  await clickAction('toggle');
  await clickAction('edit');
  await clickAction('delete');
  assert(requests.some(request => request.method === 'PUT' && JSON.parse(request.body).enabled === true));
  assert(requests.some(request => request.method === 'PUT' && JSON.parse(request.body).targetUrl === nextTarget));
  assert(requests.some(request => request.method === 'DELETE' && request.url.endsWith('/7')));
  for (const request of requests.filter(request => ['PUT', 'DELETE'].includes(request.method))) {
    assert.strictEqual(request.headers['X-CSRF-Token'], 'live-token');
  }
  context.fetch = async () => { throw new Error('Offline'); };
  await clickAction('toggle');
  assert.strictEqual(btn.disabled, false);
  assert.match(nodes.get('sl-list-status').textContent, /Offline/);

  let resolveRead;
  context.fetch = () => new Promise(resolve => { resolveRead = resolve; });
  tabs[2].click();
  await new Promise(resolve => setImmediate(resolve));
  events['snfx-auth']({ detail: { authenticated: false } });
  resolveRead({ ok: true, json: async () => ({ links: [{ slug: 'private' }] }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(nodes.get('sl-list').innerHTML, '', 'an in-flight read must not restore private rows after logout');
  context.fetch = async (url, init) => {
    requests.push({ url, ...init });
    return { ok: true, json: async () => url.endsWith('/templates')
      ? { configured: true, templates: [
        { id: '1', name: 'First template', url: 'https://i.imgflip.com/first.jpg', box_count: 2 },
        { id: '2', name: 'Second template', url: 'https://i.imgflip.com/second.jpg', box_count: 3 },
      ] } : { url: 'https://i.imgflip.com/result.jpg' } };
  };
  tabs[3].click();
  await new Promise(resolve => setImmediate(resolve));
  const selectMeme = id => nodes.get('meme-templates').handlers.click({
    target: { closest: () => ({ dataset: { memeId: id } }) },
  });
  selectMeme('1');
  nodes.get('meme-captions').querySelectorAll = () => [{ value: 'Original caption' }, { value: '' }];
  const generation = nodes.get('meme-form').handlers.submit({ preventDefault() {} });
  selectMeme('2');
  await generation;
  const generated = requests.find(request => request.url.endsWith('/memes/generate'));
  assert.equal(JSON.parse(generated.body).templateId, '1',
    'changing selection during CSRF preparation must not attach old captions to the new template');
  assert(nodes.get('meme-result').classList.contains('hidden'), 'an old result must not replace the new selection');
  console.log('  ok  TinyTubeQR tab placement, authenticated CRUD, errors and logout race');
  console.log(`\n  ${checks + 1} checks passed\n`);
}

checkTinyTubeQR().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
