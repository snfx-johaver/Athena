'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream, constants } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);
const ID = /^[a-f0-9]{32}$/;
const OPERATIONS = new Set(['transcode', 'compatibility', 'remux', 'dv7-to-p8', 'subtitle-pipeline', 'extract', 'clean', 'sync']);
const ENCODERS = new Set(['transcode', 'compatibility']);

function reject(message, status = 400) { return Object.assign(new Error(message), { status }); }
function inside(root, file) {
  const separator = root.includes('\\') ? '\\' : '/';
  return file.startsWith(root.replace(/[\\/]$/, '') + separator);
}
function bind(source, destination, readonly = false) {
  const entry = 'src=' + source;
  return `type=bind,"${entry.replace(/"/g, '""')}",dst=${destination}${readonly ? ',readonly' : ''}`;
}
async function hash(file) {
  const result = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) result.update(chunk);
  return result.digest('hex');
}
async function atomic(file, value) {
  const temporary = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  const handle = await fs.open(temporary, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
  finally { await handle.close(); }
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(temporary, file); break; }
    catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
      await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}
async function regular(file) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw reject('Source must be a regular, non-symbolic file');
  return info;
}
function project(job) {
  return {
    id: job.id, title: job.title, operation: job.operation, status: job.status, phase: job.phase,
    percent: job.percent ?? null, profile: job.profile, language: job.language,
    createdAt: job.createdAt, finishedAt: job.finishedAt || null,
    message: job.message || null,
    result: job.result ? { sourceBytes: job.result.sourceBytes, outputBytes: job.result.outputBytes,
      sourceSha256: job.result.sourceSha256, outputSha256: job.result.outputSha256,
      metrics: job.result.metrics, elapsedSeconds: job.result.elapsedSeconds } : null,
    originalPreserved: true,
  };
}
function configuration(value) {
  if (!value || !Array.isArray(value.roots) || !value.roots.length
      || !value.roots.every(root => ['provider', 'local', 'host'].every(key =>
        typeof root[key] === 'string' && (key === 'local' ? path.isAbsolute(root[key]) : root[key].startsWith('/'))
        && root[key].length > 1 && !root[key].includes(',') && !root[key].split(/[\\/]/).includes('..')))
      || !['state', 'scratch', 'hostScratch', 'models', 'hostModels'].every(key =>
        typeof value[key] === 'string' && (key.startsWith('host') ? value[key].startsWith('/') : path.isAbsolute(value[key])) && value[key].length > 1
        && !value[key].includes(',') && !value[key].split('/').includes('..'))
      || !/^(?:sha256:|[a-zA-Z0-9][a-zA-Z0-9._:/-]*@sha256:)[a-f0-9]{64}$/.test(value.image || '')
      || !['cpu', 'nvenc-1080-sdr'].includes(value.profile)) {
    throw reject('Invalid private media-worker configuration');
  }
  if (value.roots.some(root => inside(root.local, value.scratch) || root.local === value.scratch
      || inside(root.host, value.hostScratch) || root.host === value.hostScratch)) {
    throw reject('Media scratch must be isolated from original media');
  }
  return value;
}
async function hostMemoryAvailable() {
  const memory = await fs.readFile('/proc/meminfo', 'utf8');
  const match = memory.match(/^MemAvailable:\s+(\d+)\s+kB$/m);
  if (!match) throw reject('Host memory availability could not be established', 503);
  return Number(match[1]) * 1024;
}

function createWorker(rawConfig, { command = execute, launch = spawn, now = () => new Date().toISOString(),
  memoryAvailable = hostMemoryAvailable } = {}) {
  const config = configuration(rawConfig);
  const records = new Map();
  const remember = job => {
    if (records.size >= 128 && !records.has(job.id)) records.delete(records.keys().next().value);
    records.set(job.id, JSON.stringify(job));
  };
  let active = null;
  const recordPath = id => path.join(config.state, id + '.json');
  async function save(job) { await atomic(recordPath(job.id), job); remember(job); }
  async function read(id) {
    if (!ID.test(id)) throw reject('Invalid job identity');
    if (records.has(id)) return JSON.parse(records.get(id));
    let job;
    try { job = JSON.parse(await fs.readFile(recordPath(id), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') throw reject('Job not found', 404); throw error; }
    if (job.id !== id) throw reject('Job receipt identity changed', 409);
    remember(job);
    return job;
  }
  async function resolveSource(providerPath) {
    if (typeof providerPath !== 'string' || providerPath.length > 2000 || /[\0\r\n]/.test(providerPath)) {
      throw reject('Invalid source path');
    }
    const root = config.roots.filter(item => inside(item.provider, providerPath))
      .sort((a, b) => b.provider.length - a.provider.length)[0];
    if (!root) throw reject('Provider file is outside the configured media roots', 409);
    const relative = providerPath.slice(root.provider.replace(/\/$/, '').length + 1);
    if (relative.split('/').some(part => !part || part === '.' || part === '..')) throw reject('Invalid source path');
    const local = path.join(root.local, relative);
    const actualRoot = await fs.realpath(root.local);
    const actual = await fs.realpath(local);
    if (!inside(actualRoot, actual) || actual !== local) throw reject('Media path contains an unsupported symbolic link');
    await regular(local);
    return { local, host: path.posix.join(root.host, relative), root: actualRoot, provider: providerPath };
  }
  async function gpu() {
    const { stdout } = await command('nvidia-smi', [
      '--query-gpu=memory.free,utilization.encoder', '--format=csv,noheader,nounits',
    ], { timeout: 5000, maxBuffer: 4096 });
    const rows = stdout.trim().split('\n');
    const match = rows.length === 1 && rows[0].match(/^\s*(\d+)\s*,\s*(\d+)\s*$/);
    if (!match) throw reject('Single-GPU capacity evidence unavailable; no work started', 503);
    return { freeMiB: Number(match[1]), encoderPercent: Number(match[2]) };
  }
  async function init() {
    await fs.mkdir(config.state, { recursive: true, mode: 0o700 });
    await fs.mkdir(config.scratch, { recursive: true, mode: 0o700 });
    if (await fs.realpath(config.scratch) !== config.scratch) throw reject('Scratch cannot be a symbolic link');
    for (const name of await fs.readdir(config.state)) {
      if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
      const job = await read(name.slice(0, -5));
      if (['running', 'starting', 'canceling', 'accepting'].includes(job.status)) {
        await command('docker', ['rm', '-f', '-v', 'athena-media-' + job.id], { timeout: 20000, maxBuffer: 4096 })
          .catch(error => {
            if (!String(error.stderr).includes('No such container')) throw error;
          });
        job.status = 'interrupted';
        job.finishedAt = now();
        job.message = 'Worker restarted. Nothing was resumed; inspect the retained output and any acceptance backup.';
        await save(job);
      }
    }
  }
  async function list(owner) {
    if (!/^[a-f0-9]{64}$/.test(owner || '')) throw reject('Authenticated job owner required', 403);
    const names = (await fs.readdir(config.state)).filter(name => /^[a-f0-9]{32}\.json$/.test(name));
    const jobs = await Promise.all(names.map(name => read(name.slice(0, -5))));
    return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30).map(project);
  }
  async function authorized(id, owner) {
    if (!/^[a-f0-9]{64}$/.test(owner || '')) throw reject('Authenticated operator required', 403);
    return read(id);
  }
  async function snapshot(file, destination, signal) {
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = await handle.stat();
      const current = await regular(file);
      if (!before.isFile() || await fs.realpath(file) !== file || before.ino !== current.ino) {
        throw reject('Source path changed before snapshot', 409);
      }
      await pipeline(handle.createReadStream({ autoClose: false }),
        createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
      const after = await handle.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) {
        throw reject('Source changed during snapshot; no processing started', 409);
      }
    } finally { await handle.close(); }
  }
  async function start(input, owner) {
    if (active) throw reject('One media operation is already active; no second job started', 409);
    if (!/^[a-f0-9]{64}$/.test(owner || '') || !input || Object.keys(input).some(key => !['source', 'subtitle', 'subtitleLanguage', 'title', 'operation', 'language', 'confirm'].includes(key))
        || input.confirm !== true || !OPERATIONS.has(input.operation)
        || !/^[a-z]{2}$/.test(input.language || '') || typeof input.title !== 'string' || input.title.length > 300) {
      throw reject('Invalid confirmed media request');
    }
    active = { id: crypto.randomBytes(16).toString('hex'), canceled: false, abort: new AbortController() };
    const current = active;
    try {
      const source = await resolveSource(input.source);
      if (await memoryAvailable() < 8 * 1024 ** 3) {
        throw reject('Media not started: less than 8 GiB host memory available. Frost was not changed.', 409);
      }
      const subtitle = input.subtitle ? await resolveSource(input.subtitle) : null;
      if (subtitle && (!/\.srt$/i.test(subtitle.local) || !/^[a-z]{2}$/.test(input.subtitleLanguage || ''))) {
        throw reject('Subtitle sidecar must be a configured-language SRT file');
      }
      const encoding = ENCODERS.has(input.operation) && config.profile === 'nvenc-1080-sdr';
      if (encoding) {
        const capacity = await gpu();
        if (capacity.freeMiB < 1280 || capacity.encoderPercent > 0) {
          throw reject('Media not started: need 1280 MiB free GPU memory and an idle encoder. Frost was not changed.', 409);
        }
      }
      const directory = path.join(config.scratch, current.id);
      await fs.mkdir(directory, { mode: 0o700 });
      const capacity = await fs.statfs(config.scratch);
      const sourceInfo = await regular(source.local);
      if (Number(capacity.bavail) * Number(capacity.bsize) < sourceInfo.size * 3 + 2 * 1024 ** 3) {
        throw reject('Insufficient isolated scratch for input, output and safety reserve; original unchanged', 409);
      }
      const target = ENCODERS.has(input.operation) || ['remux', 'dv7-to-p8'].includes(input.operation)
        ? source.local : source.local.replace(/\.[^.]+$/, '') + '.' + input.language + '.srt';
      const existing = target === source.local ? null : await fs.lstat(target).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (existing) await regular(target);
      const job = { id: current.id, owner, title: input.title, operation: input.operation, language: input.language,
        profile: encoding ? 'nvenc-1080-sdr' : 'cpu', createdAt: now(), status: 'starting', phase: 'preparing',
        source, subtitle, subtitleLanguage: input.subtitleLanguage, directory, target,
        expectedTargetSha256: existing ? await hash(target) : null };
      await save(job);
      current.job = job;
      current.promise = processJob(current);
      current.promise.catch(error => { console.error('Media job persistence/cleanup failed:', error.message); });
      return project(job);
    } catch (error) { active = null; throw error; }
  }
  function dockerArgs(job) {
    const args = ['create', '--pull', 'never', '--name', 'athena-media-' + job.id, '--label', 'athena.media.job=' + job.id,
      '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--cpus', '2', '--memory', '6g', '--pids-limit', '128', '--tmpfs', '/tmp:size=256m,noexec,nosuid',
      '--mount', bind(path.posix.join(config.hostScratch, job.id, 'source'), '/input/source', true),
      '--mount', bind(path.posix.join(config.hostScratch, job.id), '/work'),
      '--mount', bind(config.hostModels, '/models', true)];
    if (job.subtitle) args.push('--mount', bind(path.posix.join(config.hostScratch, job.id, 'subtitle.srt'), '/input/subtitle.srt', true),
      '-e', 'MEDIA_SUBTITLE_SOURCE_LANGUAGE=' + job.subtitleLanguage);
    if (job.profile === 'nvenc-1080-sdr') {
      args.push('--gpus', 'device=0', '-e', 'NVIDIA_DRIVER_CAPABILITIES=compute,video,utility');
    }
    args.push(config.image, job.operation, job.language, job.profile);
    return args;
  }
  async function stopContainer(current, reason) {
    current.canceled = true;
    current.reason = reason;
    current.abort.abort();
    if (current.containerCreated) {
      await command('docker', ['rm', '-f', '-v', 'athena-media-' + current.id], { timeout: 15000, maxBuffer: 4096 });
    }
  }
  async function processJob(current) {
    const job = current.job;
    let monitor, deadline, diagnostic = 0, pending = '', cleanupFailed = false;
    let checking = null, saving = Promise.resolve();
    let log;
    const stop = reason => stopContainer(current, reason).catch(error => {
      current.reason = 'Worker stop could not be confirmed';
      console.error('Media stop failed:', error.message);
    });
    try {
      log = await fs.open(path.join(job.directory, 'worker.log'), 'a', 0o600);
      job.status = 'running';
      job.phase = 'snapshotting-source';
      await save(job);
      deadline = setTimeout(() => { void stop('Operation exceeded its eight-hour deadline'); }, 8 * 3600000);
      await snapshot(job.source.local, path.join(job.directory, 'source'), current.abort.signal);
      if (job.subtitle) await snapshot(job.subtitle.local, path.join(job.directory, 'subtitle.srt'), current.abort.signal);
      current.abort.signal.throwIfAborted();
      if (await memoryAvailable() < 8 * 1024 ** 3) throw reject('Host memory headroom changed; no processor started', 409);
      if (job.profile === 'nvenc-1080-sdr') {
        const capacity = await gpu();
        if (capacity.freeMiB < 1280 || capacity.encoderPercent > 0) {
          throw reject('GPU headroom changed while preparing; no encoder started', 409);
        }
      }
      await command('docker', dockerArgs(job), { timeout: 30000, maxBuffer: 4096 });
      current.containerCreated = true;
      current.abort.signal.throwIfAborted();
      const child = launch('docker', ['start', '--attach', 'athena-media-' + job.id],
        { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stderr.on('data', chunk => {
        if (diagnostic < 1024 * 1024) {
          const value = chunk.subarray(0, 1024 * 1024 - diagnostic);
          diagnostic += value.length;
          saving = saving.then(() => log.write(value));
        }
      });
      child.stdout.on('data', chunk => {
        pending += chunk.toString('utf8');
        if (pending.length > 16384) { pending = ''; return; }
        let newline;
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
          let value;
          try { value = JSON.parse(line); } catch { continue; }
          if (!/^[a-z-]{1,40}$/.test(value.phase || '')) continue;
          job.phase = value.phase;
          if (typeof value.percent === 'number' && value.percent >= 0 && value.percent <= 100) job.percent = value.percent;
          saving = saving.then(() => save(job));
        }
      });
      {
        monitor = setInterval(() => {
          if (checking || current.canceled) return;
          checking = (async () => {
            try {
            if (await memoryAvailable() < 2 * 1024 ** 3) await stop('Host memory reserve fell below 2 GiB; only this media job was stopped');
            const capacity = await fs.statfs(config.scratch);
            if (Number(capacity.bavail) * Number(capacity.bsize) < 1024 ** 3) {
              await stop('Private scratch reserve fell below 1 GiB; only this media job was stopped');
            }
            if (job.profile === 'nvenc-1080-sdr' && (await gpu()).freeMiB < 768) {
              await stop('GPU reserve fell below 768 MiB; only this media job was stopped');
            }
            }
            catch { await stop('Resource capacity could not be observed; only this media job was stopped'); }
          })().finally(() => { checking = null; });
        }, job.profile === 'nvenc-1080-sdr' ? 500 : 2000);
      }
      const exit = await new Promise((resolve, rejectPromise) => {
        child.once('error', rejectPromise);
        child.once('close', resolve);
      });
      clearInterval(monitor); clearTimeout(deadline);
      if (checking) await checking;
      await saving;
      if (current.canceled) {
        job.status = 'canceled'; job.message = current.reason;
      } else if (exit !== 0) {
        job.status = 'failed'; job.message = 'Processing failed. Original preserved; private diagnostics retained.';
      } else {
        const result = JSON.parse(await fs.readFile(path.join(job.directory, 'result.json'), 'utf8'));
        if (!['output.mkv', 'output.mp4', 'output.srt'].includes(result.output)
            || !/^[a-f0-9]{64}$/.test(result.sourceSha256 || '') || !/^[a-f0-9]{64}$/.test(result.outputSha256 || '')
            || !Number.isSafeInteger(result.outputBytes) || result.outputBytes <= 0) {
          throw reject('Worker returned invalid output evidence');
        }
        const output = path.join(job.directory, result.output);
        await regular(output);
        if (await hash(output) !== result.outputSha256) throw reject('Output checksum changed');
        job.result = result; job.status = 'review'; job.percent = 100;
        job.message = 'Output ready for review, not applied. Preview and explicitly accept or decline.';
      }
    } catch (error) {
      job.status = current.canceled ? 'canceled' : 'failed';
      job.message = current.canceled ? current.reason : 'Processing or output validation failed. Original preserved.';
      if (!current.canceled) console.error('Media processing failed:', error.message);
    } finally {
      clearInterval(monitor); clearTimeout(deadline);
      if (checking) await checking;
      await saving.catch(error => { cleanupFailed = true; console.error('Progress persistence failed:', error.message); });
      if (log) await log.close();
      try {
        await command('docker', ['rm', '-f', '-v', 'athena-media-' + job.id], { timeout: 20000, maxBuffer: 4096 });
      } catch (error) {
        if (!String(error.stderr).includes('No such container')) {
          cleanupFailed = true;
          console.error('Media container cleanup failed:', error.message);
        }
      }
      if (!cleanupFailed) for (const name of ['source', 'subtitle.srt', 'audio.wav', 'initial.srt', 'prepared.srt', 'dv7.hevc', 'dv81.hevc', 'timestamps.txt']) {
        try { await fs.unlink(path.join(job.directory, name)); }
        catch (error) {
          if (error.code !== 'ENOENT') {
            cleanupFailed = true;
            console.error('Media scratch cleanup failed:', error.message);
          }
        }
      }
      if (cleanupFailed) {
        job.status = 'failed';
        job.message = 'Worker cleanup or persistence not confirmed. Inspect this job before starting another.';
      }
      job.finishedAt = now();
      await save(job);
      if (!cleanupFailed && active === current) active = null;
    }
  }
  async function cancel(id, owner) {
    await authorized(id, owner);
    if (!active || active.id !== id || !active.job || !['running', 'starting'].includes(active.job.status)) {
      throw reject('This job is not currently running', 409);
    }
    await stopContainer(active, 'Stopped by user; original preserved');
    await active.promise;
    return project(await read(id));
  }
  async function review(id, action, expectedSha256, owner) {
    if (active) throw reject('Another media operation is active', 409);
    const lock = { id };
    active = lock;
    try {
      const job = await authorized(id, owner);
      if (job.status !== 'review' || !job.result || job.result.outputSha256 !== expectedSha256
          || !['accept', 'decline'].includes(action)) throw reject('Review receipt changed; refresh before deciding', 409);
      if (action === 'decline') {
        if (job.directory !== path.join(config.scratch, job.id)) throw reject('Invalid private output directory');
        await fs.rm(job.directory, { recursive: true });
        job.status = 'declined'; job.message = 'Output discarded. Original unchanged.';
      } else {
        const source = await resolveSource(job.source.provider);
        if (source.local !== job.source.local || await hash(source.local) !== job.result.sourceSha256) {
          throw reject('Original changed since processing; acceptance refused', 409);
        }
        const target = ENCODERS.has(job.operation) || ['remux', 'dv7-to-p8'].includes(job.operation) ? source.local
          : source.local.replace(/\.[^.]+$/, '') + '.' + job.language + '.srt';
        if (job.target !== target || job.directory !== path.join(config.scratch, job.id)) {
          throw reject('Stored destination identity changed', 409);
        }
        const output = path.join(job.directory, job.result.output);
        await regular(output);
        if (await hash(output) !== expectedSha256) throw reject('Reviewed output changed; acceptance refused', 409);
        const existing = await fs.lstat(job.target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        const replacingSource = job.target === job.source.local;
        if (existing) await regular(job.target);
        const expected = replacingSource ? job.result.sourceSha256 : job.expectedTargetSha256;
        if (Boolean(existing) !== Boolean(replacingSource || expected)
            || existing && await hash(job.target) !== expected) throw reject('Destination changed; acceptance refused', 409);
        job.status = 'accepting';
        await save(job);
        const temporary = job.target + '.athena-' + job.id + '.tmp';
        await fs.copyFile(output, temporary, require('node:fs').constants.COPYFILE_EXCL);
        if (await hash(temporary) !== expectedSha256) throw reject('Staged output checksum mismatch');
        const backup = path.basename(job.target) + '.athena-' + job.id + '.original';
        const committed = await command('python3', [path.join(__dirname, 'accept.py'), JSON.stringify({
          directory: path.dirname(job.target), source: path.basename(job.source.local),
          target: path.basename(job.target), temporary: path.basename(temporary), backup,
          sourceSha256: job.result.sourceSha256, outputSha256: expectedSha256, targetSha256: expected,
        })], { timeout: 3600000, maxBuffer: 4096 });
        if (JSON.parse(committed.stdout).applied !== true) throw reject('Acceptance not confirmed', 409);
        job.backup = existing ? path.join(path.dirname(job.target), backup, 'original') : null;
        job.status = 'accepted';
        await fs.unlink(output);
        job.message = existing ? 'Reviewed output applied. Previous file retained beside it as a private backup.'
          : 'Reviewed subtitle sidecar saved. Original video unchanged.';
      }
      job.finishedAt = now();
      await save(job);
      return project(job);
    } catch (error) {
      const current = await read(id).catch(() => null);
      if (current?.status === 'accepting') {
        current.status = 'interrupted';
        current.message = 'Acceptance not confirmed. Inspect this job and its retained original/output before any new decision.';
        await save(current);
      }
      throw error;
    } finally { if (active === lock) active = null; }
  }
  async function preview(id, owner) {
    const job = await authorized(id, owner);
    if (job.status !== 'review' || !job.result) throw reject('No retained review output', 409);
    if (job.directory !== path.join(config.scratch, job.id)) throw reject('Stored output identity changed', 409);
    const file = path.join(job.directory, job.result.output);
    await regular(file);
    return { file, type: job.result.output === 'output.srt' ? 'text/plain; charset=utf-8'
      : job.result.output === 'output.mp4' ? 'video/mp4' : 'video/x-matroska' };
  }
  async function capabilities() {
    const installed = async file => fs.stat(file).then(info => info.isFile()).catch(error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    return { profile: config.profile, operations: [...OPERATIONS],
      cpuTranscription: await installed(path.join(config.models, 'whisper', 'model.bin')) };
  }
  return { init, start, list, read, cancel, review, preview, gpu, dockerArgs, resolveSource, capabilities };
}

async function serve(configFile, token) {
  if (!/^[a-f0-9]{64}$/.test(token || '')) throw reject('Media worker needs a private 32-byte token');
  const worker = createWorker(JSON.parse(await fs.readFile(configFile, 'utf8')));
  await worker.init();
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authorization = req.headers.authorization || '';
    const expected = 'Bearer ' + token;
    if (Buffer.byteLength(authorization) !== Buffer.byteLength(expected)
        || !crypto.timingSafeEqual(Buffer.from(authorization), Buffer.from(expected))) {
      res.writeHead(401); return res.end();
    }
    try {
      const url = new URL(req.url, 'http://worker');
      let result;
      const owner = req.headers['x-media-owner'];
      if (req.method === 'GET' && url.pathname === '/jobs') {
        result = { jobs: await worker.list(owner), capabilities: await worker.capabilities() };
      }
      else if (req.method === 'POST' && url.pathname === '/jobs') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 8192) throw reject('Media request too large', 413);
        }
        result = await worker.start(JSON.parse(body), owner);
      } else {
        const match = url.pathname.match(/^\/jobs\/([a-f0-9]{32})\/(cancel|accept|decline|preview)$/);
        if (!match) throw reject('Unknown worker operation', 404);
        if (req.method === 'GET' && match[2] === 'preview') {
          const output = await worker.preview(match[1], owner);
          const stat = await fs.stat(output.file);
          let start = 0, end = stat.size - 1;
          if (req.headers.range) {
            const range = req.headers.range.match(/^bytes=(\d*)-(\d*)$/);
            if (!range || !range[1] && !range[2]) throw reject('Unsupported review range', 416);
            start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
            end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end) {
              throw reject('Review range outside retained output', 416);
            }
          }
          res.writeHead(req.headers.range ? 206 : 200, { 'Content-Type': output.type,
            'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
            ...(req.headers.range ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}),
            'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'attachment; filename="media-review.'
              + (output.type.startsWith('text/') ? 'srt' : output.type === 'video/mp4' ? 'mp4' : 'mkv') + '"' });
          const stream = createReadStream(output.file, { start, end });
          res.once('close', () => stream.destroy());
          stream.once('error', error => { console.error('Media review read failed:', error.message); res.destroy(); });
          return stream.pipe(res);
        }
        if (req.method !== 'POST' || req.headers['x-media-confirm'] !== 'true') throw reject('Explicit review confirmation required');
        result = match[2] === 'cancel' ? await worker.cancel(match[1], owner)
          : await worker.review(match[1], match[2], req.headers['x-media-output-sha256'], owner);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(result));
    } catch (error) {
      console.error('Media worker request failed:', error.message);
      res.writeHead(error.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.status ? error.message : 'Media worker operation failed; inspect private diagnostics' }));
    }
  });
  server.listen(9084, '0.0.0.0');
  return server;
}

module.exports = { createWorker, configuration, hash, project, serve, OPERATIONS, bind };
if (require.main === module) {
  serve(process.env.MEDIA_WORKER_CONFIG || '/config/worker.json', process.env.MEDIA_WORKER_TOKEN)
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
