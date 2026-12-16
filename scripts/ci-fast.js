'use strict';

const { spawn, spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const CI_BUDGET_MS = 240000;
const checks = ['build', 'check:server-js', 'lint', 'test:fast', 'validate:schema', 'scan:secrets', 'test:ci-fast-controls', 'check:model-source'];

async function runChecks(commands, budgetMs) {
  const start = performance.now();
  for (let index = 0; index < commands.length; index += 2) {
    const results = await Promise.allSettled(commands.slice(index, index + 2).map(async ({ name, args }) => {
      const remaining = budgetMs - (performance.now() - start);
      if (remaining <= 0) throw new Error(`Fast CI exceeded ${budgetMs}ms total budget before ${name}`);
      const stageStart = performance.now();
      console.log(`Fast CI starting ${name} (${Math.ceil(remaining)}ms remaining)`);
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, { stdio: 'inherit', detached: process.platform !== 'win32' });
        let expired = false;
        let cleanupError = '';
        const timer = setTimeout(() => {
          expired = true;
          if (process.platform === 'win32') {
            const killed = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'],
              { encoding: 'utf8', timeout: 5000 });
            if (killed.error || killed.status !== 0) {
              cleanupError = `; process-tree cleanup failed: ${killed.error?.message || killed.stderr || killed.stdout}`;
              child.kill('SIGKILL');
            }
          } else {
            try { process.kill(-child.pid, 'SIGKILL'); }
            catch (error) {
              cleanupError = `; process-tree cleanup failed: ${error.message}`;
              child.kill('SIGKILL');
            }
          }
        }, remaining);
        child.once('error', error => {
          clearTimeout(timer);
          reject(error);
        });
        child.once('close', (code, signal) => {
          clearTimeout(timer);
          const elapsed = performance.now() - start;
          if (expired || elapsed >= budgetMs) {
            reject(new Error(`Fast CI exceeded ${budgetMs}ms total budget during ${name}${cleanupError}`));
          } else if (code !== 0) {
            reject(new Error(`Fast CI failed: ${name} (exit ${code}, signal ${signal || 'none'})`));
          } else {
            console.log(`Fast CI finished ${name} in ${((performance.now() - stageStart) / 1000).toFixed(2)}s`);
            resolve();
          }
        });
      });
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
  console.log(`Fast CI passed in ${((performance.now() - start) / 1000).toFixed(2)}s (budget ${budgetMs / 1000}s)`);
}

if (require.main === module) {
  if (!process.env.npm_execpath) throw new Error('Run this gate with npm run ci:fast');
  runChecks(checks.map(name => ({ name, args: [process.env.npm_execpath, 'run', name] })), CI_BUDGET_MS)
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}

module.exports = { CI_BUDGET_MS, checks, runChecks };
