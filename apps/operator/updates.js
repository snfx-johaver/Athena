'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { loadConfig, createHostUpdater } = require('../../scripts/athena-host');
const { validateReview } = require('../../scripts/athena-existing-driver');
const { DRAIN_MS } = require('./update-helper');

function updateJob(config, file, parent) {
  const review = validateReview(config);
  if (!/^[a-f0-9]{64}$/.test(parent.Id) || !/^sha256:[a-f0-9]{64}$/.test(parent.Image)
      || parent.Config?.Labels?.['com.docker.compose.project'] !== config.project
      || parent.Config.Labels['com.docker.compose.service'] !== 'operator') {
    throw new Error('Cannot bind update helper to the installed operator image');
  }
  const checkpointParents = [...new Set(review.mounts.filter(mount => mount.policy === 'checkpoint')
    .map(mount => path.dirname(mount.source)))].sort();
  if (!Array.isArray(review.checkpointParents)
      || JSON.stringify([...review.checkpointParents].sort()) !== JSON.stringify(checkpointParents)) {
    throw new Error('Explicit reviewed checkpoint parent mounts are required for the containerized updater');
  }
  const parents = [...new Set([config.root, ...checkpointParents])];
  if (parents.some(directory => !path.isAbsolute(directory) || directory === path.parse(directory).root || /[,\r\n]/.test(directory))) {
    throw new Error('Unsupported reviewed checkpoint parent');
  }
  const roots = parents.filter(directory => !parents.some(other =>
    other !== directory && directory.startsWith(other + path.sep)));
  const name = `${config.project}-update-${crypto.randomUUID()}`;
  const args = ['run', '--rm', '--name', name, '--network', 'host', '--pid', `container:${parent.Id}`,
    '--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'DAC_OVERRIDE', '--cap-add', 'FOWNER',
    '--label', `com.athena.project=${config.project}`, '--label', 'com.athena.role=update-job',
    '--label', 'net.unraid.docker.managed=dockerman'];
  const icon = parent.Config.Labels['net.unraid.docker.icon'];
  if (icon) args.push('--label', `net.unraid.docker.icon=${icon}`);
  for (const directory of roots) args.push('--mount', `type=bind,source=${directory},target=${directory}`);
  args.push('--mount', 'type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock',
    '--entrypoint', 'node', parent.Image, '/opt/athena/apps/operator/update-helper.js',
    '/opt/athena/scripts/athena-host.js', 'tick', file);
  return { name, args };
}

async function run(file, { intervalMs = 30000 } = {}) {
  const config = loadConfig(file);
  const updater = config.driver === 'existing-compose' ? null : createHostUpdater(config);
  let stopping = false, timer, wake, active, cancellation;
  const stop = () => {
    if (stopping) return;
    stopping = true; clearTimeout(timer); wake?.();
    if (active) cancellation = new Promise((resolve, reject) => {
      execFile('docker', ['stop', '--timeout', '30', active], (error) => {
        if (error) reject(error); else resolve();
      });
    });
    cancellation?.catch(error => { console.error('Operator update cancellation failed:', error.message); process.exitCode = 1; });
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  try {
    while (!stopping) {
      let nextDelayMs = intervalMs;
      try {
        if (updater) await updater.tick();
        else {
          const parent = JSON.parse(execFileSync('docker', ['inspect', fs.readFileSync('/etc/hostname', 'utf8').trim()],
            { encoding: 'utf8', timeout: 30000 }))[0];
          const job = updateJob(config, file, parent);
          active = job.name;
          await new Promise((resolve, reject) => {
            const child = spawn('docker', job.args, { shell: false, stdio: ['ignore', 'inherit', 'inherit'] });
            child.once('error', reject);
            child.once('close', (code, signal) => {
              nextDelayMs = Math.max(0, intervalMs - DRAIN_MS);
              if (code === 0) resolve();
              else reject(new Error(`Reviewed update helper exited ${code ?? signal}`));
            });
          });
        }
      }
      catch (error) { console.error('Operator update tick failed:', error.message); }
      finally { active = null; }
      if (!stopping) await new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, nextDelayMs); });
    }
  } finally {
    if (cancellation) await cancellation;
    for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, stop);
  }
}
if (require.main === module) run(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { run, updateJob };
