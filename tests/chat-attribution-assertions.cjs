'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = function assertChatAttribution(route) {
  assert.match(route, /res\.setHeader\('X-SNFX-AI-Label', 'Athena \/ template'\)/);
  const start = route.indexOf("res.setHeader('X-SNFX-AI-Label', greeting");
  assert.notEqual(start, -1, 'chat label header not found');
  const end = route.indexOf(';', start);
  assert.notEqual(end, -1, 'chat label header statement is incomplete');
  const statement = route.slice(start, end + 1);
  function assertLabels(source) {
    for (const [greeting, recallTemplate, fastReply, expected] of [
      [false, false, null, 'OpenClaw / Frost'],
      [true, false, { text: 'greeting' }, 'Athena / greeting template'],
      [false, true, null, 'Athena / Keeper recall template'],
      [true, true, { text: 'greeting' }, 'Athena / greeting template'],
      [false, false, { text: 'weather' }, 'Athena / template'],
    ]) {
      const headers = {};
      vm.runInNewContext(source, {
        greeting, recallTemplate, fastReply,
        res: { setHeader: (name, value) => { headers[name] = value; } },
      });
      assert.equal(headers['X-SNFX-AI-Label'], expected);
    }
  }
  assertLabels(statement);
  for (const label of [
    'OpenClaw / Frost',
    'Athena / greeting template',
    'Athena / Keeper recall template',
    'Athena / template',
  ]) {
    const mutated = statement.replace(label, 'incorrect attribution');
    assert.notEqual(mutated, statement, `missing mutation target: ${label}`);
    assert.throws(() => assertLabels(mutated), assert.AssertionError);
  }
};
