'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
  constructor() { this.children = []; this.events = {}; this.value = ''; this.disabled = false; }
  append(...items) { this.children.push(...items); }
  appendChild(item) { this.children.push(item); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, callback) { this.events[name] = callback; }
  remove() { this.removed = true; }
}

async function main() {
  const loadButton = new Element(), status = new Element(), list = new Element();
  const panel = { querySelector(selector) {
    return { '[data-review-load]': loadButton, '[data-review-status]': status, '[data-review-list]': list }[selector];
  } };
  const calls = [];
  let indexFailed = true;
  const candidate = { id: 'fixture', claim: 'Original fact', source_agent: 'frost-mind',
    source_turn: 'turn', created_at: 'fixture time', confidence: 0.9 };
  const fetch = async (url, options) => {
    calls.push({ url, options });
    const data = options.method === 'POST'
      ? { indexing: indexFailed ? 'unavailable' : 'indexed' }
      : { candidates: [candidate] };
    return { ok: true, json: async () => data };
  };
  const document = { querySelector: () => panel, createElement: () => new Element() };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'keeper-review.js'), 'utf8'),
    { document, window: { snfxAuthSession: { csrf: async () => 'fixture-csrf' } }, fetch, encodeURIComponent });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  loadButton.events.click(); await settle();
  assert.equal(list.children.length, 1);
  const article = list.children[0];
  const [, label, approve, reject] = article.children;
  const claim = label.children[0];
  claim.value = 'Edited fact';
  approve.events.click(); await settle();
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { decision: 'approved', claim: 'Edited fact' });
  assert.equal(calls.at(-1).options.headers['X-CSRF-Token'], 'fixture-csrf');
  assert.equal(claim.disabled, true);
  assert.equal(reject.disabled, true);
  assert.equal(approve.textContent, 'Retry indexing');
  assert.match(status.textContent, /indexing is unavailable/);
  indexFailed = false;
  approve.events.click(); await settle();
  assert.equal(article.removed, true);
  assert.equal(status.textContent, 'Approved and indexed.');
  console.log('keeper review UI controls passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
