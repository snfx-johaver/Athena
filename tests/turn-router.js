'use strict';

const assert = require('node:assert/strict');
const { classifyTurn, normalize } = require('../lib/turnRouter');

assert.match(normalize(' Frost, uh WHAT’S THE WEATHER, please! '), /^what.s the weather$/);
assert.equal(classifyTurn('Hello').route, 'fast-path');
assert.equal(classifyTurn('What time is it?').route, 'fast-path');
assert.equal(classifyTurn('what’s the weather going to be tomorrow').route, 'fast-path');
assert.equal(classifyTurn('Do I need an umbrella tomorrow?').route, 'fast-path');
assert.equal(classifyTurn('What is the temperature in the office?').route, 'fast-path');
assert.equal(classifyTurn('What’s on my calendar tomorrow?').route, 'fast-path');
assert.equal(classifyTurn("What's my next event?").reason, 'calendar-read');
assert.equal(classifyTurn("What's my next appointment?").reason, 'calendar-read');
assert.equal(classifyTurn('').agentId, 'frost');
assert.equal(classifyTurn('').route, 'frost');
for (const text of ['Calendar tomorrow: create a meeting', 'Add an event to my calendar tomorrow',
  'Schedule an event tomorrow', 'Cancel the next calendar event']) {
  assert.equal(classifyTurn(text).agentId, 'frost', text);
}
assert.equal(classifyTurn('Tell me a short joke').agentId, 'frost');
assert.equal(classifyTurn('Why is the sky blue, in two sentences?').agentId, 'frost');
assert.equal(classifyTurn('Turn off the office light').agentId, 'frost');
assert.equal(classifyTurn('Send an email to Joris').agentId, 'frost');
assert.equal(classifyTurn('Plan my afternoon around the meeting').agentId, 'frost');
console.log('turn-router: PASS');
