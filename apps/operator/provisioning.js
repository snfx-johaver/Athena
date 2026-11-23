'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');

async function run(file) {
  let stopping = false, timer, wake;
  const stop = () => { stopping = true; clearTimeout(timer); wake?.(); };
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, stop);
  while (!stopping) {
    await new Promise(resolve => {
      const child = spawn(process.execPath, [path.resolve(__dirname, '../../scripts/athena-module-deployment.cjs'), 'dispatch', file],
        { shell: false, stdio: 'inherit' });
      child.once('error', error => console.error('Operator module deployment launch failed:', error.message));
      child.once('close', code => {
        if (code !== 0) console.error(`Operator module deployment tick failed (${code})`);
        resolve();
      });
    });
    if (!stopping) await new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, 2000); });
  }
}
if (require.main === module) run(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { run };
