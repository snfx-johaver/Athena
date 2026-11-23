'use strict';

const { spawn, execFile } = require('child_process');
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
const LIBRARIES = process.env.KOMETA_LIBRARIES || 'Movies';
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

const REMOTE_CONTROL = process.env.KOMETA_REMOTE_CONTROL === 'true';
const REMOTE_START = `import os,sys,subprocess,signal
f="/tmp/athena-kometa-"+sys.argv[1]+".pid"
c=f+".cancel"
if os.path.exists(c): sys.exit(1)
with os.fdopen(os.open(f,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),"w") as h:
 p=subprocess.Popen(sys.argv[2:],start_new_session=True)
 with open("/proc/"+str(p.pid)+"/stat") as s: started=s.read().rsplit(")",1)[1].split()[19]
 h.write(str(p.pid)+":"+started); h.flush(); os.fsync(h.fileno())
try:
 if os.path.exists(c): os.killpg(p.pid,signal.SIGTERM)
 sys.exit(p.wait())
finally:
 os.unlink(f)
 if os.path.exists(c): os.unlink(c)`;
const REMOTE_STOP = `import os,sys,signal,time
f="/tmp/athena-kometa-"+sys.argv[1]+".pid"
os.close(os.open(f+".cancel",os.O_WRONLY|os.O_CREAT,0o600))
for attempt in range(50):
 try:
  with open(f) as h: value=h.read()
 except FileNotFoundError: sys.exit(0)
 if value: break
 time.sleep(0.1)
else: raise RuntimeError("Kometa PID publication unconfirmed")
identity=value.split(":")
pid=int(identity[0])
def verify():
 with open("/proc/"+str(pid)+"/stat") as h: started=h.read().rsplit(")",1)[1].split()[19]
 if len(identity)!=2 or started!=identity[1]: raise RuntimeError("Kometa process lifetime changed")
try:
 verify()
 with open("/proc/"+str(pid)+"/cmdline","rb") as h: cmd=h.read().split(b"\\x00")
 if b"kometa.py" not in cmd: raise RuntimeError("Kometa process identity changed")
 os.killpg(pid,signal.SIGTERM)
 time.sleep(2)
 if os.path.exists("/proc/"+str(pid)):
  verify()
  os.killpg(pid,signal.SIGKILL)
except (ProcessLookupError,FileNotFoundError): pass`;

async function execute(filePath, { signal, admitted = () => true } = {}) {
  const job = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
  const args = COMMANDS[job.kind];
  if (job.status !== 'queued' || !args || signal?.aborted || !await admitted()) return;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(job.id || '')
      || path.basename(filePath) !== job.id + '.json') throw new Error('Kometa job identity changed');
  job.status = 'running';
  job.startedAt = now();
  await atomicJson(filePath, job);
  const mayStart = await admitted();
  if (!mayStart || signal?.aborted) {
    job.status = 'canceled';
    job.finishedAt = now();
    job.message = 'Controller stopped or module disabled before remote execution; nothing was launched.';
    await atomicJson(filePath, job);
    return;
  }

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
  const command = REMOTE_CONTROL
    ? ['exec', CONTAINER, 'python3', '-c', REMOTE_START, job.id, ...args.slice(2)] : args;
  const child = spawn('docker', command, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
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
  let stopping, stopError;
  const stop = () => {
    if (stopping) return stopping;
    stopping = (REMOTE_CONTROL ? new Promise((resolve, reject) => {
      execFile('docker', ['exec', CONTAINER, 'python3', '-c', REMOTE_STOP, job.id],
        { timeout: 15000, maxBuffer: 4096 }, error => error ? reject(error) : resolve());
    }) : Promise.resolve()).catch(error => {
      stopError = error;
      writeLog(`\n=== Remote Kometa stop unconfirmed: ${error.message} ===\n`);
    }).finally(() => child.kill('SIGTERM'));
    return stopping;
  };
  const abort = () => { canceled = true; void stop(); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timeout = setTimeout(() => {
    timedOut = true;
    void stop();
  }, TIMEOUT_MS);
  const cancelTimer = setInterval(async () => {
    try {
      if (!await admitted()) { canceled = true; await stop(); return; }
      await fs.promises.access(cancelPath);
      canceled = true;
      await stop();
    } catch (error) {
      if (error.code !== 'ENOENT') {
        stopError = error; canceled = true; await stop();
        writeLog(`\n=== Cancellation evidence unreadable: ${error.message} ===\n`);
      }
    }
  }, 1000);

  const exitCode = await new Promise((resolve) => {
    child.once('error', (error) => {
      writeLog(`\n=== Runner execution error: ${error.message} ===\n`);
    });
    child.once('close', (code) => resolve(code));
  });
  clearTimeout(timeout);
  clearInterval(cancelTimer);
  signal?.removeEventListener('abort', abort);
  if (stopping) await stopping;
  await fs.promises.unlink(cancelPath).catch(() => {});

  job.status = stopError ? 'interrupted' : canceled ? 'canceled'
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
  const abort = new AbortController();
  const stop = () => abort.abort();
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, stop);
  const admitted = async () => {
    try { await fs.promises.access(path.join(STATE_DIR, '.disabled')); return false; }
    catch (error) { if (error.code === 'ENOENT') return true; throw error; }
  };
  for (const name of await fs.promises.readdir(STATE_DIR)) {
    if (!/^[A-Za-z0-9_.-]+\.json$/.test(name)) continue;
    const file = path.join(STATE_DIR, name);
    const job = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    if (job.status !== 'running') continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(job.id || '') || name !== job.id + '.json') {
      throw new Error('Interrupted Kometa job identity changed');
    }
    if (REMOTE_CONTROL) await new Promise((resolve, reject) => {
      execFile('docker', ['exec', CONTAINER, 'python3', '-c', REMOTE_STOP, job.id],
        { timeout: 15000, maxBuffer: 4096 }, error => error ? reject(error) : resolve());
    });
    job.status = 'interrupted';
    job.finishedAt = now();
    job.message = 'Controller restarted. Previous remote outcome and effects remain UNKNOWN. Nothing was replayed.';
    await atomicJson(file, job);
  }
  while (!abort.signal.aborted) {
    const files = (await fs.promises.readdir(STATE_DIR))
      .filter((name) => /^[A-Za-z0-9_.-]+\.json$/.test(name)).sort();
    for (const name of files) {
      try {
        await execute(path.join(STATE_DIR, name), { signal: abort.signal, admitted });
      } catch (error) {
        console.error(`Unable to process ${name}: ${error.message}`);
      }
    }
    if (!abort.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

if (require.main === module) {
  loop().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { execute };
