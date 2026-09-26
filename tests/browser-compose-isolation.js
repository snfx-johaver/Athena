'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const compose = fs.readFileSync(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8');
const start = compose.indexOf('\n  browser-worker:');
const end = compose.indexOf('\n  redis:', start);
assert.ok(start >= 0 && end > start, 'browser-worker service must exist before redis');
const worker = compose.slice(start, end);

console.log('\nbrowser worker compose isolation');
assert.doesNotMatch(worker, /^\s+ports:/m, 'browser-worker must not publish a host port');
assert.doesNotMatch(worker, /^\s+volumes:/m, 'browser-worker must not mount host files or Docker socket');
assert.doesNotMatch(worker, /^\s+env_file:/m, 'browser-worker must not inherit the application environment');
assert.doesNotMatch(worker, /docker\.sock|MCP_|HOME_ASSISTANT|HA_TOKEN/i, 'browser-worker must not receive privileged integrations');
assert.match(worker, /read_only:\s*true/);
assert.match(worker, /no-new-privileges:true/);
assert.match(worker, /pids_limit:/);
assert.match(worker, /BROWSER_MAX_STEPS=/);
assert.match(worker, /BROWSER_TASK_DEADLINE_MS=/);
assert.match(worker, /BROWSER_WORKER_TOKEN=\$\{BROWSER_WORKER_TOKEN:\?/);
assert.match(compose, /BROWSER_WORKER_URL=http:\/\/browser-worker:3210/);
console.log('  ok  browser worker has a private, bounded runtime\n');
