'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { parseDiskUsage, parseGpuMetrics } = require('../unraid-metrics/worker');

const root = path.join(__dirname, '..');
const compose = fs.readFileSync(path.join(root, 'docker-compose.legacy.yml'), 'utf8');
const deploy = fs.readFileSync(path.join(root, 'scripts', 'deploy-snfx-5.0.sh'), 'utf8');
let passed = 0;
function check(label, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nUnraid metrics');

check('disk usage combines active storage pools and excludes flash and absent parity slots', () => {
  const result = parseDiskUsage(`
["parity"]
name="parity"
status="DISK_NP"
fsSize="0"
fsFree="0"
["bulk-cache"]
name="bulk-cache"
status="DISK_OK"
fsSize="800"
fsFree="600"
["fast-cache"]
name="fast-cache"
status="DISK_OK"
fsSize="200"
fsFree="100"
["flash"]
name="flash"
status="DISK_OK"
fsSize="100"
fsFree="0"
`);
  assert.strictEqual(result, 30);
});

check('disk usage is unavailable without measured active storage', () => {
  assert.strictEqual(parseDiskUsage('["parity"]\nstatus="DISK_NP"\nfsSize="0"\nfsFree="0"'), null);
});

check('GPU utilization and memory are parsed from nvidia-smi output', () => {
  assert.deepStrictEqual(parseGpuMetrics('20, 3000, 12000\n40, 1000, 4000\n'), {
    gpuPercent: 30,
    gpuMemoryPercent: 25,
  });
});

check('malformed GPU output stays unavailable', () => {
  assert.deepStrictEqual(parseGpuMetrics('not available'), {
    gpuPercent: null,
    gpuMemoryPercent: null,
  });
});

check('metrics helper is private, read-only, authenticated, and deployment-verified', () => {
  assert.match(compose, /\n  unraid-metrics:\n/);
  assert.match(compose, /container_name: snfx-unraid-metrics/);
  assert.match(compose, /runtime: nvidia/);
  assert.match(compose, /\/var\/local\/emhttp\/disks\.ini:\/run\/unraid\/disks\.ini:ro/);
  const service = compose.split('\n  unraid-metrics:')[1].split('\n  browser-worker:')[0];
  assert.doesNotMatch(service, /^\s+ports:/m);
  assert.match(service, /read_only: true/);
  assert.match(service, /UNRAID_METRICS_TOKEN=\$\{BROWSER_WORKER_TOKEN:/);
  assert.match(compose, /UNRAID_METRICS_URL=http:\/\/unraid-metrics:3211\/metrics/);
  assert.match(deploy, /UNRAID_METRICS_SERVICE="unraid-metrics"/);
  assert.match(deploy,
    /worker_is_healthy "\$UNRAID_METRICS_CONTAINER" "Unraid metrics worker"/);
});

console.log(`\n${passed} Unraid metric checks passed.`);
