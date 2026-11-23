'use strict';

const fs = require('node:fs/promises');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const readline = require('node:readline');
const { configuration } = require('./runtime');
const execute = promisify(execFile);

function hoststat(text, timestamp = new Date().toISOString()) {
  const values = {};
  for (const key of ['MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree']) {
    const match = text.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB$`, 'm'));
    if (!match || !Number.isSafeInteger(Number(match[1]) * 1024)) throw new Error(`Host memory evidence missing ${key}`);
    values[key] = Number(match[1]) * 1024;
  }
  if (!values.MemTotal || values.MemAvailable > values.MemTotal || values.SwapFree > values.SwapTotal) throw new Error('Inconsistent host memory evidence');
  return { timestamp, memoryTotalBytes: values.MemTotal, memoryAvailableBytes: values.MemAvailable,
    memoryUsedBytes: values.MemTotal - values.MemAvailable, swapTotalBytes: values.SwapTotal,
    swapUsedBytes: values.SwapTotal - values.SwapFree };
}

async function imageReport(container, command = execute) {
  const options = { timeout: 30000, maxBuffer: 1024 * 1024 };
  const { stdout } = await command('docker', ['inspect', '--format', '{{json .}}', container], options);
  const info = JSON.parse(stdout);
  const image = info.Config?.Image;
  if (typeof image !== 'string' || !image || image.startsWith('-') || /\s/.test(image)) throw new Error('Container image identity unavailable');
  if (/^sha256:/.test(image) || image.includes('@sha256:')) return { container, image, status: 'pinned' };
  const installed = JSON.parse((await command('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', info.Image], options)).stdout);
  if (!Array.isArray(installed)) throw new Error('Installed registry digest unavailable');
  if (!installed.length) return { container, image, status: 'local' };
  const remote = (await command('docker', ['buildx', 'imagetools', 'inspect', image, '--format', '{{.Manifest.Digest}}'], options)).stdout;
  const match = remote.trim().match(/^(sha256:[a-f0-9]{64})$/);
  if (!match) throw new Error('Registry manifest digest unavailable');
  return { container, image, digest: match[1],
    status: installed.some(value => typeof value === 'string' && value.endsWith('@' + match[1])) ? 'current' : 'update_available' };
}

async function run(config, { launch = spawn, command = execute, read = fs.readFile,
  emit = console.log, error = console.error, hostIntervalMs = 60000, imageIntervalMs = 7 * 24 * 3600000,
  imageFirstDelayMs = 300000 } = {}) {
  configuration(config);
  const timers = [], pending = new Set(), abort = new AbortController();
  let child, eventClosed = false, stopped = false;
  const host = config.telemetry?.host || 'docker-host';
  const output = (kind, value) => emit(kind + ' ' + JSON.stringify(value));
  function periodic(action, interval) {
    let busy = false;
    const tick = () => {
      if (busy || stopped) return;
      busy = true;
      const promise = action().catch(reason => error('Operator telemetry failed:', reason.message))
        .finally(() => { busy = false; pending.delete(promise); });
      pending.add(promise);
    };
    tick(); timers.push(setInterval(tick, interval));
  }
  if (config.capabilities.hoststats) periodic(async () => {
    const stat = hoststat(await read(config.telemetry.meminfo, 'utf8'));
    emit(`HOSTSTAT mem_pct=${Math.floor(stat.memoryUsedBytes * 100 / stat.memoryTotalBytes)} ` +
      `swap_pct=${stat.swapTotalBytes ? Math.floor(stat.swapUsedBytes * 100 / stat.swapTotalBytes) : 0} ` +
      `host=${host} timestamp=${stat.timestamp}`);
  }, hostIntervalMs);
  if (config.capabilities.imageReports) timers.push(setTimeout(() => periodic(async () => {
    for (const container of config.telemetry.containers) {
      if (stopped) break;
      try {
        output('IMAGESTAT', { timestamp: new Date().toISOString(),
          ...await imageReport(container, (program, args, options) => command(program, args, { ...options, signal: abort.signal })) });
      } catch (reason) {
        output('IMAGESTAT', { timestamp: new Date().toISOString(), container, status: 'unknown', error: reason.message });
      }
    }
  }, imageIntervalMs), imageFirstDelayMs));
  if (config.capabilities.events) {
    child = launch('docker', ['events', '--filter', 'type=container', '--filter', 'event=die',
      '--filter', 'event=oom', '--format', '{{json .}}'], { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      try {
        const event = JSON.parse(line), attributes = event.Actor?.Attributes;
        if (!['die', 'oom'].includes(event.Action) || !attributes
            || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(attributes.name || '')
            || attributes.exitCode !== undefined && !/^\d{1,3}$/.test(attributes.exitCode)) {
          throw new Error('Incomplete container lifecycle event');
        }
        emit(`EVENT ${event.Action} container=${attributes.name} exit=${attributes.exitCode ?? '0'} ` +
          `host=${host} timestamp=${new Date().toISOString()}`);
      }
      catch (reason) { error('Operator Docker event evidence invalid:', reason.message); }
    });
    child.stderr.on('data', bytes => error('Operator Docker events:', bytes.toString().trim()));
    child.on('error', reason => error('Operator Docker event launch failed:', reason.message));
    child.once('close', code => {
      eventClosed = true;
      if (!stopped) { error(`Operator Docker event stream ended (${code})`); process.exitCode = 1; void stop(); }
    });
  }
  let shutdown;
  function stop() {
    if (shutdown) return shutdown;
    stopped = true; abort.abort();
    for (const timer of timers) clearInterval(timer);
    const closed = child ? new Promise(resolve => {
      if (eventClosed) return resolve();
      const force = setTimeout(() => child.kill('SIGKILL'), 2000);
      child.once('close', () => { clearTimeout(force); resolve(); });
      child.kill('SIGTERM');
    }) : Promise.resolve();
    shutdown = Promise.all([closed, ...pending]);
    return shutdown;
  }
  return { stop };
}
if (require.main === module) {
  fs.readFile(process.argv[2], 'utf8').then(text => run(JSON.parse(text))).then(controller => {
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
      controller.stop().catch(error => { console.error(error.message); process.exitCode = 1; });
    });
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { hoststat, imageReport, run };
