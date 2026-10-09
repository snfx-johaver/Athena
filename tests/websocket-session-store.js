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

check('one persistent session store is created for HTTP and WebSocket authentication', () => {
  assert.strictEqual(
    (server.match(/const sessionStore = new PgSession\(\{/g) || []).length,
    1,
  );
  assert.doesNotMatch(server, /new session\.MemoryStore\(/);
  assert.match(server, /pool:\s*dal\.getPool\(\)/);
  assert.match(server, /tableName:\s*'user_sessions'/);
  assert.doesNotMatch(server, /createTableIfMissing:\s*true/);
});

check('the persistent store schema is required before the server listens', () => {
  assert.match(server, /const SESSION_STORE_SCHEMA_SQL = `[\s\S]*?CREATE TABLE IF NOT EXISTS user_sessions/);
  const schemaReady = server.indexOf('await dal.getPool().query(SESSION_STORE_SCHEMA_SQL)');
  const listen = server.indexOf('server.listen(PORT');
  assert.ok(schemaReady >= 0 && listen > schemaReady);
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
