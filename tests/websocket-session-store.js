'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
let passed = 0;

function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

check('one explicit session store is created for HTTP and WebSocket authentication', () => {
  assert.strictEqual(
    (server.match(/const sessionStore = new session\.MemoryStore\(\);/g) || []).length,
    1,
  );
});

check('both session middleware instances use the shared store', () => {
  assert.strictEqual((server.match(/store:\s*sessionStore/g) || []).length, 2);
});

check('the HTTP session middleware uses the shared store', () => {
  assert.match(server, /app\.use\(session\(\{\s*store:\s*sessionStore,/);
});

check('the WebSocket parser uses the shared store', () => {
  assert.match(server, /const sessionParser = session\(\{\s*store:\s*sessionStore,/);
});

console.log(`\n${passed} checks passed`);
