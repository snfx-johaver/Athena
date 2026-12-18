'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = function assertChatAttribution(route) {
  const start = route.indexOf("res.setHeader('X-SNFX-AI-Label'");
  assert.notEqual(start, -1, 'chat label header not found');
  const end = route.indexOf(';', start);
  assert.notEqual(end, -1, 'chat label header statement is incomplete');
  const statement = route.slice(start, end + 1);
  function assertLabels(source) {
    for (const [greeting, recallTemplate, expected] of [
      [false, false, 'OpenClaw / frost-mind'],
      [true, false, 'Athena / greeting template'],
      [false, true, 'Athena / Keeper recall template'],
      [true, true, 'Athena / greeting template'],
    ]) {
      const headers = {};
      vm.runInNewContext(source, {
        greeting, recallTemplate,
        res: { setHeader: (name, value) => { headers[name] = value; } },
      });
      assert.equal(headers['X-SNFX-AI-Label'], expected);
    }
  }
  assertLabels(statement);
  for (const label of [
    'OpenClaw / frost-mind',
    'Athena / greeting template',
    'Athena / Keeper recall template',
  ]) {
    const mutated = statement.replace(label, 'incorrect attribution');
    assert.notEqual(mutated, statement, `missing mutation target: ${label}`);
    assert.throws(() => assertLabels(mutated), assert.AssertionError);
  }
};
