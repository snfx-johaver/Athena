'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
function uncertain(message) {
  const error = new Error(message);
  error.uncertain = true;
  return error;
}
function run(executable, args, timeout, limit) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    const chunks = [];
    let size = 0, settled = false;
    const finish = (error, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill('SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
        reject(error);
      } else resolve(output);
    };
    const timer = setTimeout(() => finish(uncertain('timeout')), timeout);
    child.on('error', () => finish(uncertain('spawn')));
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > limit) finish(uncertain('output limit'));
      else chunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      size += chunk.length;
      if (size > limit) finish(uncertain('output limit'));
    });
    child.on('close', (code, signal) => code === 0
      ? finish(null, Buffer.concat(chunks).toString('utf8'))
      : finish(signal ? uncertain('signal') : new Error('exit')));
  });
}
async function main() {
  const fail = () => { throw new Error('invalid inventory'); };
  const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : fail();
  const name = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(value) ? value : fail();
  const optionalName = value => value == null ? null : name(value);
  const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : fail();
  const input = [];
  for await (const chunk of process.stdin) {
    input.push(chunk);
    if (input.reduce((sum, item) => sum + item.length, 0) > 4096) fail();
  }
  const request = object(JSON.parse(Buffer.concat(input).toString('utf8')));
  if (typeof request.docker !== 'string' || !path.isAbsolute(request.docker)
      || request.docker.includes('\0')) fail();
  const docker = args => run(request.docker, args, 5000, 4 * 1024 * 1024);
  async function ids() {
    const text = await docker(['ps', '--all', '--quiet', '--no-trunc']);
    const result = text.trim() ? text.trim().split(/\r?\n/).map(id).sort() : [];
    if (!result.length || result.length > 256 || new Set(result).size !== result.length) fail();
    return result;
  }
  function project(raw) {
    const item = object(raw), state = object(item.State), config = object(item.Config);
    const labels = config.Labels == null ? {} : object(config.Labels);
    const networkSettings = object(item.NetworkSettings);
    const nets = networkSettings.Networks == null ? {} : object(networkSettings.Networks);
    const networks = Object.entries(nets).map(([key, value]) => {
      const aliases = object(value).Aliases;
      if (aliases != null && !Array.isArray(aliases)) fail();
      return { name: name(key), aliases: (aliases || []).map(name).sort() };
    }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    if (typeof item.Name !== 'string' || !item.Name.startsWith('/')) fail();
    const image = item.Image;
    if (typeof image !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(image)) fail();
    if (typeof state.Running !== 'boolean') fail();
    const health = state.Health == null ? null : object(state.Health).Status;
    if (health !== null && !['starting', 'healthy', 'unhealthy'].includes(health)) fail();
    const startedAt = state.StartedAt;
    if (typeof startedAt !== 'string'
        || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(startedAt)
        || Number.isNaN(Date.parse(startedAt))) fail();
    const rawIcon = labels['net.unraid.docker.icon'] == null ? null : labels['net.unraid.docker.icon'];
    if (rawIcon !== null && typeof rawIcon !== 'string') fail();
    const safeLocal = rawIcon !== null && /^file:\/\/\/[A-Za-z0-9._/-]{1,2048}$/.test(rawIcon)
      && !rawIcon.slice(7).split('/').includes('..');
    const icon = rawIcon === null ? null : safeLocal
      ? { kind: 'local-file', path: rawIcon.slice(7) } : { kind: 'other' };
    const record = { id: id(item.Id), name: name(item.Name.slice(1)), imageId: image,
      running: state.Running, health, startedAt,
      composeProject: optionalName(labels['com.docker.compose.project']),
      composeService: optionalName(labels['com.docker.compose.service']), icon, networks };
    return { record, iconIdentity: rawIcon === null ? null : crypto.createHash('sha256').update(rawIcon).digest('hex') };
  }
  async function snapshot() {
    const before = await ids();
    const raw = before.length ? JSON.parse(await docker(['inspect', '--type', 'container', ...before])) : [];
    if (!Array.isArray(raw)) fail();
    const items = raw.map(project).sort((a, b) => a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0);
    if (JSON.stringify(items.map(item => item.record.id)) !== JSON.stringify(before)) fail();
    if (JSON.stringify(await ids()) !== JSON.stringify(before)) fail();
    return items;
  }
  const first = await snapshot();
  const second = await snapshot();
  if (JSON.stringify(first) !== JSON.stringify(second)) fail();
  process.stdout.write(JSON.stringify({ containers: first.map(item => item.record) }));
}
main().catch(error => {
  process.stderr.write(error.uncertain ? 'UNCERTAIN_FAILURE\n' : 'ROUTINE_FAILURE\n');
  process.exitCode = error.uncertain ? 2 : 3;
});
