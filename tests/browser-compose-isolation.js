'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const compose = fs.readFileSync(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8');
const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'browser-worker', 'Dockerfile'), 'utf8');
const entrypoint = fs.readFileSync(path.join(__dirname, '..', 'browser-worker', 'entrypoint.sh'), 'utf8');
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
assert.match(worker, /cap_drop:\s*\n\s+- ALL/);
assert.match(worker, /cap_add:\s*\n\s+- NET_ADMIN[\s\S]*?\n\s+- SETPCAP\s*\n\s+- SETGID\s*\n\s+- SETUID/);
assert.match(compose, /BROWSER_WORKER_URL=http:\/\/browser-worker:3210/);
assert.match(dockerfile, /apt-get install -y --no-install-recommends iptables/);
assert.match(dockerfile, /ENTRYPOINT \["\/app\/entrypoint\.sh"\]/);
assert.match(entrypoint, /ESTABLISHED,RELATED/);
assert.match(entrypoint, /BROWSER_LLM_BASE_URL did not resolve/);
assert.match(entrypoint, /192\.168\.0\.0\/16/);
assert.match(entrypoint, /fc00::\/7/);
assert.match(entrypoint, /--bounding-set=-all/);
console.log('  ok  browser worker has a private, bounded runtime\n');
