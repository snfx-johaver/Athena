'use strict';

const { loadConfig, createHostUpdater } = require('../../scripts/athena-host');

async function run(file, { intervalMs = 30000 } = {}) {
  const updater = createHostUpdater(loadConfig(file));
  let stopping = false, timer, wake;
  const stop = () => { stopping = true; clearTimeout(timer); wake?.(); };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  try {
    while (!stopping) {
      try { await updater.tick(); }
      catch (error) { console.error('Operator update tick failed:', error.message); }
      if (!stopping) await new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, intervalMs); });
    }
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, stop);
  }
}
if (require.main === module) run(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { run };
