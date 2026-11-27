'use strict';

const { spawn } = require('node:child_process');
const DRAIN_MS = 20000;

function run(args, { launch = spawn, signals = process, dwellMs = DRAIN_MS } = {}) {
  return new Promise((resolve) => {
    const child = launch(process.execPath, args, { shell: false, stdio: 'inherit' });
    let timer, stopped = false, completed = false, result;
    const finish = () => {
      clearTimeout(timer);
      signals.removeListener('SIGINT', interrupt);
      signals.removeListener('SIGTERM', terminate);
      resolve(result);
    };
    const stop = signal => {
      stopped = true;
      if (completed) finish();
      else child.kill(signal);
    };
    const interrupt = () => stop('SIGINT');
    const terminate = () => stop('SIGTERM');
    const complete = (code, signal) => {
      if (completed) return;
      completed = true;
      result = code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1);
      // The tick has released its locks; keep the helper alive only for log collection.
      if (stopped) finish();
      else timer = setTimeout(finish, dwellMs);
    };
    signals.once('SIGINT', interrupt);
    signals.once('SIGTERM', terminate);
    child.once('error', error => {
      console.error('Update helper launch failed:', error.message);
      complete(1);
    });
    child.once('close', complete);
  });
}

if (require.main === module) {
  run(process.argv.slice(2)).then(code => { process.exitCode = code; })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { run, DRAIN_MS };
