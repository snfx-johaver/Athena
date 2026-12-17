#!/usr/bin/env node
'use strict';

// v5.122.0 sends chat only to the native OpenClaw route. The browser no longer
// resends web-search excerpts to a model, so the old per-turn bounding pass is
// replaced by a stricter property: search context never reaches the wire, and
// the resent history is capped. The shipped request-body expression is lifted
// from app.js and executed against a history full of search blocks.
//
// Run: node tests/frost-search-context-bound.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_JS = fs.readFileSync(process.env.SEARCH_CONTEXT_SRC
  || path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');

const match = /body: JSON\.stringify\(\{\n\s+messages: (chatHistory\.filter\([^]*?\)),\n\s+surface:/.exec(APP_JS);
assert.ok(match, 'the native chat request body anchor must match; otherwise this suite tests a fiction');
const wire = history => JSON.parse(JSON.stringify(vm.runInNewContext(match[1], { chatHistory: history })));

function history(turns, searchEvery) {
  const out = [{ role: 'system', content: 'SYSTEM' }];
  for (let turn = 1; turn <= turns; turn++) {
    out.push({ role: 'user', content: `question ${turn}`, channel: 'agent' });
    if (turn % searchEvery === 0) {
      out.push({ role: 'user', content: 'x'.repeat(2000), searchContext: true });
    }
    out.push({ role: 'assistant', content: `answer ${turn}` });
  }
  return out;
}

let checks = 0;
function check(label, fn) {
  fn();
  checks++;
  console.log('  ok  ' + label);
}

console.log('frost-search-context-bound');

check('search context never reaches the native chat wire', () => {
  const sent = wire(history(40, 2));
  assert.strictEqual(sent.filter(message => /^x+$/.test(message.content)).length, 0);
});

check('the resent history is flat in conversation length', () => {
  const short = JSON.stringify(wire(history(20, 1))).length;
  const long = JSON.stringify(wire(history(80, 1))).length;
  assert.ok(Math.abs(long - short) < 200, `short ${short}, long ${long}`);
  assert.strictEqual(wire(history(80, 1)).length, 13);
});

check('the most recent question and answer are still sent, in order', () => {
  const sent = wire(history(30, 3));
  assert.deepStrictEqual(sent.slice(-2), [
    { role: 'user', content: 'question 30' }, { role: 'assistant', content: 'answer 30' }]);
  assert.ok(sent.every(message => Object.keys(message).join() === 'role,content'),
    'only role and content are forwarded, so provenance markers never leak');
});

check('system messages are not forwarded from the browser', () => {
  assert.ok(wire(history(3, 1)).every(message => message.role !== 'system'));
});

console.log(`\n${checks} checks, 0 failed`);
console.log('frost-search-context-bound: all checks passed');
