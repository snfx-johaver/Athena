'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

async function connectPinnedCamera(source, signal) {
  signal?.throwIfAborted();
  const url = new URL(source.url);
  if (url.protocol !== 'rtsps:' || url.username || url.password || url.search || url.hash
      || !/^\/[A-Za-z0-9_-]{1,160}$/.test(url.pathname)
      || !/^[a-f0-9]{64}$/.test(source.certificateSha256 || '')) throw new Error('Invalid native camera stream source');
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: url.hostname, port: Number(url.port) || 7441, rejectUnauthorized: false });
    const abort = () => socket.destroy(new Error('Camera stream start cancelled'));
    signal?.addEventListener('abort', abort, { once: true });
    socket.setTimeout(10000, () => socket.destroy(new Error('Camera TLS handshake timed out')));
    socket.once('error', reject);
    socket.once('close', () => signal?.removeEventListener('abort', abort));
    socket.once('secureConnect', () => {
      try {
        signal?.throwIfAborted();
        const cert = socket.getPeerCertificate(true);
        if (!cert.raw || crypto.createHash('sha256').update(cert.raw).digest('hex') !== source.certificateSha256) {
          throw new Error('Camera stream TLS certificate does not match the trusted console');
        }
        const x509 = new crypto.X509Certificate(cert.raw);
        if (!(Date.parse(x509.validFrom) <= Date.now() && Date.now() <= Date.parse(x509.validTo))) {
          throw new Error('Camera stream TLS certificate is outside its validity period');
        }
        socket.setTimeout(0);
        resolve(socket);
      } catch (error) { socket.destroy(); reject(error); }
    });
  });
}
async function createPinnedTunnel(source, signal) {
  const upstream = await connectPinnedCamera(source, signal);
  let local;
  const server = net.createServer(socket => {
    if (local) { socket.destroy(); return; }
    local = socket;
    server.close();
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  const closed = new Promise(resolve => server.once('close', resolve));
  const close = async () => {
    local?.destroy();
    upstream.destroy();
    if (server.listening) server.close();
    await closed;
  };
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    signal?.throwIfAborted();
    return { url: `rtsp://127.0.0.1:${server.address().port}${new URL(source.url).pathname}`, close };
  } catch (error) {
    upstream.destroy();
    if (server.listening) await close();
    throw error;
  }
}

function createCameraLiveStreams({ spawnProcess = spawn, tunnel = createPinnedTunnel,
  now = Date.now, onError = () => {} } = {}) {
  const sessions = new Map();
  const pendingOwners = new Map();
  let generation = 0;
  async function stop(stream) {
    if (!stream || stream.stopped) return;
    stream.stopped = true;
    sessions.delete(stream.id);
    clearTimeout(stream.idleTimer);
    clearTimeout(stream.expiryTimer);
    await stream.tunnel?.close();
    if (stream.process && !stream.closed && stream.process.exitCode === null && stream.process.signalCode === null) {
      const exited = new Promise(resolve => stream.process.once('close', resolve));
      stream.process.kill('SIGTERM');
      const kill = setTimeout(() => stream.process.kill('SIGKILL'), 3000);
      kill.unref?.();
      await exited;
      clearTimeout(kill);
    }
    if (stream.directory) await fs.rm(stream.directory, { recursive: true, force: true });
  }
  function touch(stream) {
    clearTimeout(stream.idleTimer);
    stream.idleTimer = setTimeout(() => { void stop(stream).catch(() => onError({ operation: 'stream-cleanup' })); }, 20000);
    stream.idleTimer.unref?.();
  }
  async function start({ owner, cameraId, revision, expiresAt, source, signal }) {
    const version = generation;
    if (!owner || !/^[a-f0-9]{24}$/.test(cameraId) || typeof revision !== 'string'
        || !Number.isSafeInteger(expiresAt) || expiresAt <= now()) throw new Error('Invalid stream authority');
    const owned = [...sessions.values()].filter(s => s.owner === owner);
    const pending = pendingOwners.get(owner) || 0;
    if (sessions.size + [...pendingOwners.values()].reduce((a, b) => a + b, 0) >= 24
        || owned.length + pending >= 6) throw new Error('Camera stream limit reached; close unused views');
    pendingOwners.set(owner, pending + 1);
    const stream = { id: crypto.randomBytes(24).toString('hex'), owner, cameraId, revision, expiresAt,
      stopped: false, failed: false };
    try {
      signal?.throwIfAborted();
      stream.tunnel = await tunnel(source, signal);
      signal?.throwIfAborted();
      if (version !== generation) throw new Error('Camera viewer closed during stream startup');
      stream.directory = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-camera-'));
      await fs.chmod(stream.directory, 0o700);
      signal?.throwIfAborted();
      if (version !== generation) throw new Error('Camera viewer closed during stream startup');
      const grid = source.grid === true;
      const fps = grid ? 6 : 12, width = grid ? 640 : 1280, height = grid ? 360 : 720;
      // FFmpeg cannot validate a leaf pin; only this per-connection pinned TLS tunnel reaches Protect.
      stream.process = spawnProcess('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error',
        '-rtsp_transport', 'tcp', '-timeout', '15000000', '-threads', '1',
        '-i', stream.tunnel.url, '-map', '0:v:0', '-an', '-filter_threads', '1',
        '-vf', `fps=${fps},scale=w=min(iw\\,${width}):h=min(ih\\,${height}):force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv`,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
        '-profile:v', 'baseline', '-level:v', '3.1', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-threads', '1',
        '-crf', '26', '-maxrate', grid ? '600k' : '1500k', '-bufsize', grid ? '1200k' : '3000k',
        '-g', String(fps), '-keyint_min', String(fps), '-sc_threshold', '0',
        '-f', 'hls', '-hls_time', '1', '-hls_list_size', '4',
        '-hls_flags', 'delete_segments+independent_segments+temp_file',
        '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4',
        '-hls_segment_filename', path.join(stream.directory, 'segment-%d.m4s'),
        path.join(stream.directory, 'live.m3u8')], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      // FFmpeg diagnostics can contain bearer-like RTSP aliases; log only a fixed event.
      stream.process.stderr?.resume();
      stream.process.on('close', () => { stream.closed = true; });
      stream.process.on('error', () => { stream.failed = true; onError({ operation: 'stream-process' }); });
      stream.process.on('exit', code => {
        if (!stream.stopped) { stream.failed = true; onError({ operation: 'stream-exit', code }); }
      });
      sessions.set(stream.id, stream);
      stream.expiryTimer = setTimeout(() => { void stop(stream).catch(() => onError({ operation: 'stream-cleanup' })); },
        Math.max(0, expiresAt - now()));
      stream.expiryTimer.unref?.();
      touch(stream);
      return stream;
    } catch (error) { await stop(stream); throw error; }
    finally {
      const count = (pendingOwners.get(owner) || 1) - 1;
      if (count) pendingOwners.set(owner, count); else pendingOwners.delete(owner);
    }
  }
  function get(id, owner) {
    const stream = sessions.get(id);
    if (!stream || stream.owner !== owner || stream.stopped || stream.expiresAt <= now()) return null;
    return stream;
  }
  async function read(stream, filename, signal) {
    if (!/^(?:live\.m3u8|init\.mp4|segment-\d{1,12}\.m4s)$/.test(filename)) throw new Error('Invalid stream file');
    const deadline = now() + 18000;
    while (true) {
      signal?.throwIfAborted();
      if (stream.stopped || stream.failed) throw new Error('Camera stream stopped or unavailable');
      try {
        const target = path.join(stream.directory, filename);
        const info = await fs.stat(target);
        if (info.size > 16 * 1024 * 1024) throw new Error('Camera stream segment exceeded limit');
        const bytes = await fs.readFile(target);
        if (filename === 'live.m3u8') {
          const text = bytes.toString('utf8');
          if (!text.startsWith('#EXTM3U') || text.length > 65536
              || text.split('\n').some(line => line && !/^(?:#EXTM3U|#EXT-X-VERSION:\d+|#EXT-X-TARGETDURATION:\d+|#EXT-X-MEDIA-SEQUENCE:\d+|#EXT-X-INDEPENDENT-SEGMENTS|#EXT-X-MAP:URI="init\.mp4"|#EXTINF:\d+(?:\.\d+)?,|#EXT-X-ENDLIST|segment-\d{1,12}\.m4s)$/.test(line))
              || !text.includes('#EXT-X-MAP:URI="init.mp4"')) throw new Error('Invalid camera stream playlist');
        }
        touch(stream);
        return bytes;
      } catch (error) {
        if (error.code !== 'ENOENT' || filename !== 'live.m3u8' || now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
  }
  return { start, get, stop, read, close: () => {
    generation++;
    return Promise.all([...sessions.values()].map(stop));
  } };
}
module.exports = { createCameraLiveStreams, connectPinnedCamera, createPinnedTunnel };
