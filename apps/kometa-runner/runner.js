'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { createStats, accumulateLine, finalizeStats } = require('../../lib/kometaLog');

const STATE_DIR = process.env.KOMETA_JOB_DIR || '/state';
const CONTAINER = process.env.KOMETA_CONTAINER || 'kometa';
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const LOG_TRUNCATED = '\n=== Runner log limit reached; further output discarded ===\n';
if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(CONTAINER)) {
  throw new Error('KOMETA_CONTAINER must be a Docker container name, not a command');
}
const LIBRARIES = process.env.KOMETA_LIBRARIES || 'HN-Movies';
if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,127}$/.test(LIBRARIES)) {
  throw new Error('KOMETA_LIBRARIES must be a Plex library name, not a flag or command');
}
const TIMEOUT_MS = Math.min(
  6 * 60 * 60 * 1000,
  Math.max(60 * 1000, Number(process.env.KOMETA_JOB_TIMEOUT_MS) || 6 * 60 * 60 * 1000)
);
const COMMANDS = Object.freeze({
  collections: [
    'exec', CONTAINER, 'python3', 'kometa.py',
    '--config', '/config/config.yml',
    '--run-libraries', LIBRARIES,
    '--ignore-schedules',
    '--collections-only',
  ],
  overlays: [
    'exec', CONTAINER, 'python3', 'kometa.py',
    '--config', '/config/config.yml',
    '--run-libraries', LIBRARIES,
    '--ignore-schedules',
    '--overlays-only',
  ],
});

function now() {
  return new Date().toISOString();
}

async function atomicJson(filePath, value) {
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let handle;
  try {
    handle = await fs.promises.open(temporary, 'wx', 0o666);
    await handle.writeFile(JSON.stringify(value, null, 2) + '\n', 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(temporary, filePath);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(temporary).catch(() => {});
  }
}

async function execute(filePath) {
  const job = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
  const args = COMMANDS[job.kind];
  if (job.status !== 'queued' || !args) return;
  job.status = 'running';
  job.startedAt = now();
  await atomicJson(filePath, job);

  const logPath = path.join(STATE_DIR, `${job.id}.log`);
  const cancelPath = path.join(STATE_DIR, `${job.id}.cancel`);
  const output = fs.createWriteStream(logPath, { flags: 'a', mode: 0o666 });
  let logBytes = 0;
  let logTruncated = false;
  const writeLog = (value) => {
    if (logTruncated) return;
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    const remaining = MAX_LOG_BYTES - LOG_TRUNCATED.length - logBytes;
    if (chunk.length <= remaining) {
      output.write(chunk);
      logBytes += chunk.length;
      return;
    }
    if (remaining > 0) output.write(chunk.subarray(0, remaining));
    output.write(LOG_TRUNCATED);
    logBytes = MAX_LOG_BYTES;
    logTruncated = true;
  };
  writeLog(`=== Kometa ${job.kind} run started at ${job.startedAt} ===\n\n`);
  const child = spawn('docker', args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  // Classify all output, including lines beyond the persisted log's size cap.
  const logStats = createStats();
  for (const input of [child.stdout, child.stderr]) {
    readline.createInterface({ input, crlfDelay: Infinity })
      .on('line', (line) => accumulateLine(logStats, line));
  }
  child.stdout.on('data', writeLog);
  child.stderr.on('data', writeLog);

  let timedOut = false;
  let canceled = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
  }, TIMEOUT_MS);
  const cancelTimer = setInterval(async () => {
    try {
      await fs.promises.access(cancelPath);
      canceled = true;
      child.kill('SIGTERM');
    } catch {}
  }, 1000);

  const exitCode = await new Promise((resolve) => {
    child.once('error', (error) => {
      writeLog(`\n=== Runner execution error: ${error.message} ===\n`);
    });
    child.once('close', (code) => resolve(code));
  });
  clearTimeout(timeout);
  clearInterval(cancelTimer);
  await fs.promises.unlink(cancelPath).catch(() => {});

  job.status = canceled ? 'canceled'
    : timedOut ? 'timed_out'
      : exitCode === 0 && finalizeStats(logStats).errors === 0 ? 'succeeded' : 'failed';
  job.exitCode = exitCode;
  job.finishedAt = now();
  writeLog(`\n=== Kometa ${job.kind} run ${job.status} at ${job.finishedAt}` +
    `${exitCode === null ? '' : ` (exit ${exitCode})`} ===\n`);
  await new Promise((resolve) => output.end(resolve));
  await atomicJson(filePath, job);
}

async function loop() {
  await fs.promises.mkdir(STATE_DIR, { recursive: true });
  await fs.promises.chmod(STATE_DIR, 0o777);
  while (true) {
    const files = (await fs.promises.readdir(STATE_DIR))
      .filter((name) => /^[A-Za-z0-9_.-]+\.json$/.test(name)).sort();
    for (const name of files) {
      try {
        await execute(path.join(STATE_DIR, name));
      } catch (error) {
        console.error(`Unable to process ${name}: ${error.message}`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

if (require.main === module) {
  loop().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { execute };
