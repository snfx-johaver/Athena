'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const { execFile } = require('child_process');

const PORT = Number.parseInt(process.env.PORT || '3211', 10);
const TOKEN = String(process.env.UNRAID_METRICS_TOKEN || '');
const DISKS_FILE = process.env.UNRAID_DISKS_FILE || '/run/unraid/disks.ini';

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function percent(value) {
  const number = finite(value);
  return number === null ? null : Math.max(0, Math.min(100, number));
}

function parseDiskUsage(text) {
  const sections = [];
  let current = null;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    const section = /^\["([^"]+)"\]$/.exec(line);
    if (section) {
      current = { name: section[1] };
      sections.push(current);
      continue;
    }
    const field = /^([A-Za-z][A-Za-z0-9]*)="([^"]*)"$/.exec(line);
    if (current && field) current[field[1]] = field[2];
  }

  const storage = sections.filter((disk) =>
    disk.status === 'DISK_OK' &&
    disk.name !== 'flash' &&
    finite(disk.fsSize) > 0 &&
    finite(disk.fsFree) !== null
  );
  const total = storage.reduce((sum, disk) => sum + finite(disk.fsSize), 0);
  const free = storage.reduce((sum, disk) => sum + finite(disk.fsFree), 0);
  return total > 0 ? percent(((total - free) / total) * 100) : null;
}

function parseGpuMetrics(text) {
  const rows = String(text || '').trim().split(/\r?\n/).map((line) =>
    line.split(',').map((value) => finite(value.trim()))
  ).filter((row) => row.length === 3 && row.every((value) => value !== null));
  if (!rows.length) return { gpuPercent: null, gpuMemoryPercent: null };
  const memoryTotal = rows.reduce((sum, row) => sum + row[2], 0);
  const memoryUsed = rows.reduce((sum, row) => sum + row[1], 0);
  return {
    gpuPercent: percent(rows.reduce((sum, row) => sum + row[0], 0) / rows.length),
    gpuMemoryPercent: memoryTotal > 0 ? percent(memoryUsed / memoryTotal * 100) : null,
  };
}

function readGpuMetrics() {
  return new Promise((resolve) => {
    execFile('nvidia-smi', [
      '--query-gpu=utilization.gpu,memory.used,memory.total',
      '--format=csv,noheader,nounits',
    ], { timeout: 2500, maxBuffer: 32 * 1024 }, (error, stdout) => {
      if (error) {
        console.warn(`Unable to read NVIDIA metrics: ${error.message}`);
        resolve({ gpuPercent: null, gpuMemoryPercent: null });
        return;
      }
      resolve(parseGpuMetrics(stdout));
    });
  });
}

function authorized(request) {
  if (!TOKEN) return false;
  const header = String(request.headers.authorization || '');
  const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
  const expectedBuffer = Buffer.from(TOKEN);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
}

const server = http.createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  if (request.method === 'GET' && request.url === '/health') {
    response.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (request.method !== 'GET' || request.url !== '/metrics') {
    response.statusCode = 404;
    response.end(JSON.stringify({ error: 'Not found' }));
    return;
  }
  if (!authorized(request)) {
    response.statusCode = 401;
    response.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  let diskPercent = null;
  try {
    diskPercent = parseDiskUsage(fs.readFileSync(DISKS_FILE, 'utf8'));
  } catch (error) {
    console.warn(`Unable to read Unraid disk metrics: ${error.message}`);
    diskPercent = null;
  }
  const gpu = await readGpuMetrics();
  response.end(JSON.stringify({ ...gpu, diskPercent }));
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0');
}

module.exports = { parseDiskUsage, parseGpuMetrics };
