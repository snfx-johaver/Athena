// ============================================
// TubeQR — YouTube Downloader & QR Code Generator
// Express Router module for SNFX
// ============================================

const express = require('express');
const QRCode = require('qrcode');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const router = express.Router();
const dal = require('../../migrate/dal');

// Private tool directories are created only when the module is enabled.
const BIN_DIR = path.join(__dirname, '..', '..', 'bin');
const LOCAL_TEMP = path.join(BIN_DIR, 'temp');
const DOWNLOAD_TEMP = path.join(BIN_DIR, 'downloads');

// yt-dlp binary: prefer local exe (Windows), fall back to system PATH (Linux/Docker)
const isWindows = process.platform === 'win32';
const YTDLP_LOCAL = path.join(BIN_DIR, 'yt-dlp.exe');
const YTDLP_PATH = process.env.YTDLP_BINARY_PATH
  || ((isWindows && fs.existsSync(YTDLP_LOCAL)) ? YTDLP_LOCAL : 'yt-dlp');
const FFMPEG_LOCAL = path.join(BIN_DIR, 'ffmpeg.exe');
const FFPROBE_LOCAL = path.join(BIN_DIR, 'ffprobe.exe');

function resolveFfmpegTools() {
  const exe = isWindows ? '.exe' : '';
  const envLocation = process.env.FFMPEG_LOCATION || '';
  const localLocation = isWindows && (fs.existsSync(FFMPEG_LOCAL) || fs.existsSync(FFPROBE_LOCAL)) ? BIN_DIR : '';
  const location = envLocation || localLocation;

  if (location) {
    try {
      const stat = fs.statSync(location);
      const dir = stat.isDirectory() ? location : path.dirname(location);
      return {
        ffmpeg: process.env.FFMPEG_PATH || (stat.isDirectory() ? path.join(dir, `ffmpeg${exe}`) : location),
        ffprobe: process.env.FFPROBE_PATH || path.join(dir, `ffprobe${exe}`),
        location: dir,
      };
    } catch {}
  }

  return {
    ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg',
    ffprobe: process.env.FFPROBE_PATH || 'ffprobe',
    location: '',
  };
}

const FFMPEG_TOOLS = resolveFfmpegTools();
const FFMPEG_PATH = FFMPEG_TOOLS.ffmpeg;
const FFPROBE_PATH = FFMPEG_TOOLS.ffprobe;
const FFMPEG_LOCATION = FFMPEG_TOOLS.location;
const YTDLP_JS_RUNTIME = process.env.YTDLP_JS_RUNTIME || `node:${process.execPath}`;

let active = false;
let activityGeneration = 0;
let activityController = null;
const processes = new Set();
const progressStreams = new Set();
const cleanupTimers = new Set();

function start() {
  if (active) return;
  fs.mkdirSync(LOCAL_TEMP, { recursive: true });
  fs.mkdirSync(DOWNLOAD_TEMP, { recursive: true });
  active = true;
  activityGeneration++;
  activityController = new AbortController();
}

function spawnTool(command, args, options = {}) {
  if (!active) throw new Error('TubeQR is disabled; no tool started');
  const proc = spawn(command, args, {
    ...options, env: { ...process.env, TEMP: LOCAL_TEMP, TMP: LOCAL_TEMP }, windowsHide: true, detached: !isWindows,
  });
  processes.add(proc);
  proc.once('close', () => processes.delete(proc));
  return proc;
}

async function terminateProcess(proc) {
  let timer, onClose;
  const closed = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('TubeQR process termination not confirmed')), 5000);
    onClose = resolve;
    proc.once('close', onClose);
  });
  const killTree = async () => {
    if (!Number.isSafeInteger(proc.pid) || proc.pid < 1) {
      if (!proc.kill('SIGKILL')) throw new Error('TubeQR process cancellation failed');
      return;
    }
    if (!isWindows) {
      try { process.kill(-proc.pid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
      return;
    }
    await new Promise((resolve, reject) => {
      const killer = spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      const deadline = setTimeout(() => {
        killer.kill('SIGKILL');
        reject(new Error('TubeQR process-tree cancellation not confirmed'));
      }, 5000);
      killer.once('error', error => { clearTimeout(deadline); reject(error); });
      killer.once('close', code => {
        clearTimeout(deadline);
        if (code !== 0) reject(new Error('TubeQR process-tree cancellation failed'));
        else resolve();
      });
    });
  };
  try { await Promise.all([closed, killTree()]); }
  finally { clearTimeout(timer); proc.removeListener('close', onClose); }
}

async function stop() {
  active = false;
  activityGeneration++;
  activityController?.abort();
  for (const { interval, res } of progressStreams) { clearInterval(interval); res.end(); }
  progressStreams.clear();
  for (const timer of cleanupTimers) clearTimeout(timer);
  cleanupTimers.clear();
  for (const job of downloadJobs.values()) {
    if (!['done', 'error'].includes(job.status)) {
      job.status = 'error';
      job.error = 'Module disabled; download interrupted, not replayed';
    }
  }
  await Promise.all([...processes].map(terminateProcess));
}

router.use((req, res, next) => active ? next() : res.status(409).json({
  error: 'TubeQR is disabled', code: 'MODULE_DISABLED',
}));

// Active download jobs: jobId -> { progress, status, filePath, title, ext, error }
const downloadJobs = new Map();


// Allowed YouTube hostnames
const ALLOWED_HOSTS = ['www.youtube.com', 'youtube.com', 'youtu.be', 'm.youtube.com'];

function isYouTubeURL(url) {
  try {
    const parsed = new URL(url);
    // --- SECURITY: Check the protocol too. Hostname alone accepts
    // javascript://www.youtube.com/%0aalert(1), file://www.youtube.com/etc/passwd
    // and gopher://www.youtube.com/, all of which reach yt-dlp. ---
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return ALLOWED_HOSTS.includes(parsed.hostname);
  } catch { return false; }
}

function extractVideoId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'youtu.be') return parsed.pathname.slice(1).split('/')[0];
    return parsed.searchParams.get('v') || '';
  } catch { return ''; }
}

function normalizeVideoChapters(chapters, duration) {
  if (!Array.isArray(chapters)) return [];
  const maxTime = Number.isFinite(duration) && duration > 0 ? Math.min(duration, 604800) : 604800;
  const result = [];
  for (const chapter of chapters.slice(0, 500)) {
    if (!chapter || typeof chapter !== 'object' || Array.isArray(chapter)
        || typeof chapter.title !== 'string' || !chapter.title.trim()
        || !Number.isFinite(chapter.start_time) || chapter.start_time < 0 || chapter.start_time > maxTime) continue;
    const hasEnd = chapter.end_time !== undefined && chapter.end_time !== null;
    if (hasEnd && (!Number.isFinite(chapter.end_time) || chapter.end_time <= chapter.start_time
        || chapter.end_time > maxTime)) continue;
    const previous = result[result.length - 1];
    if (previous && (chapter.start_time <= previous.startTime
        || previous.endTime !== null && chapter.start_time < previous.endTime)) continue;
    result.push({
      startTime: chapter.start_time,
      endTime: hasEnd ? chapter.end_time : null,
      title: chapter.title.trim().slice(0, 500),
    });
  }
  return result;
}

function videoDescription(info) {
  return typeof info?.description === 'string' ? info.description.slice(0, 20000) : '';
}

function listJobFiles(jobId) {
  try {
    return fs.readdirSync(DOWNLOAD_TEMP)
      .filter(file => file === jobId || file.startsWith(`${jobId}.`))
      .map(file => path.join(DOWNLOAD_TEMP, file));
  } catch {
    return [];
  }
}

function findCompletedDownload(jobId, expectedExt) {
  const expected = `.${expectedExt.toLowerCase()}`;
  return listJobFiles(jobId)
    .filter(filePath => path.extname(filePath).toLowerCase() === expected)
    .filter(filePath => {
      try { return fs.statSync(filePath).size > 0; } catch { return false; }
    })
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
}

function findLatestJobFile(jobId, predicate) {
  return listJobFiles(jobId)
    .filter(filePath => {
      try { return fs.statSync(filePath).size > 0 && (!predicate || predicate(filePath)); } catch { return false; }
    })
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
}

function toolAvailable(command, versionArgs = ['-version']) {
  try {
    const result = spawnSync(command, versionArgs, { stdio: 'ignore', windowsHide: true });
    return !result.error && result.status === 0;
  } catch {
    return false;
  }
}

function getMissingMediaTools() {
  const missing = [];
  if (!toolAvailable(YTDLP_PATH, ['--version'])) missing.push('yt-dlp');
  if (!toolAvailable(FFMPEG_PATH)) missing.push('ffmpeg');
  if (!toolAvailable(FFPROBE_PATH)) missing.push('ffprobe');
  return missing;
}

function addFfmpegLocation(args) {
  if (FFMPEG_LOCATION) args.push('--ffmpeg-location', FFMPEG_LOCATION);
}

function removeFileIfExists(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

function formatFfmpegError(stderr, fallback) {
  const details = String(stderr || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !/^(ffmpeg version|built with|configuration:|Input #|Output #|Metadata:|Duration:|Stream #|Side data:|Press \[q\])/i.test(line))
    .filter(line => !/^(libav|libsw|libpostproc)/i.test(line))
    .slice(-4)
    .join(' ');
  return details || fallback;
}

function runFfmpeg(args, outputPath, action) {
  return new Promise((resolve, reject) => {
    const proc = spawnTool(FFMPEG_PATH, args);
    let stderr = '';
    proc.stderr.on('data', data => { stderr += data.toString(); });
    proc.on('error', err => reject(new Error(`${action} failed to start: ${err.message}`)));
    proc.on('close', (code, signal) => {
      if (code === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
        resolve();
        return;
      }
      removeFileIfExists(outputPath);
      const exitDetails = signal ? `signal ${signal}` : `code ${code}`;
      reject(new Error(formatFfmpegError(stderr, `${action} failed with ${exitDetails}`)));
    });
  });
}

function remuxToPlayableMp4(inputPath, outputPath) {
  const args = [
    '-hide_banner',
    '-loglevel', 'error',
    '-nostdin',
    '-y',
    '-i', inputPath,
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-c', 'copy',
    '-movflags', '+faststart',
    '-f', 'mp4',
    outputPath,
  ];
  return runFfmpeg(args, outputPath, 'MP4 remux');
}

function transcodeToPlayableMp4(inputPath, outputPath) {
  return new Promise((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-nostdin',
      '-y',
      '-i', inputPath,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '160k',
      '-movflags', '+faststart',
      '-f', 'mp4',
      outputPath,
    ];
    runFfmpeg(args, outputPath, 'MP4 conversion').then(resolve, reject);
  });
}

async function createPlayableMp4(inputPath, outputPath) {
  const remuxPath = outputPath.replace(/\.mp4$/i, '.remux.mp4');
  removeFileIfExists(remuxPath);
  removeFileIfExists(outputPath);

  try {
    await remuxToPlayableMp4(inputPath, remuxPath);
    if (probePlayableMp4(remuxPath)) {
      fs.renameSync(remuxPath, outputPath);
      return;
    }
  } catch {}

  removeFileIfExists(remuxPath);
  await transcodeToPlayableMp4(inputPath, outputPath);
  if (!probePlayableMp4(outputPath)) throw new Error('Final MP4 is not H.264/AAC compatible.');
}

function probePlayableMp4(filePath) {
  try {
    const result = spawnSync(FFPROBE_PATH, [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,pix_fmt',
      '-of', 'json',
      filePath,
    ], { encoding: 'utf8', windowsHide: true });
    if (result.error || result.status !== 0) return false;
    const info = JSON.parse(result.stdout || '{}');
    const streams = Array.isArray(info.streams) ? info.streams : [];
    const video = streams.find(stream => stream.codec_type === 'video');
    const audio = streams.find(stream => stream.codec_type === 'audio');
    if (!video || video.codec_name !== 'h264') return false;
    if (video.pix_fmt && video.pix_fmt !== 'yuv420p') return false;
    return !audio || audio.codec_name === 'aac';
  } catch {
    return false;
  }
}

function cleanupJobFiles(jobId, keepPath = null) {
  listJobFiles(jobId).forEach(filePath => {
    if (keepPath && path.resolve(filePath) === path.resolve(keepPath)) return;
    try { fs.unlinkSync(filePath); } catch {}
  });
}

// ─── YouTube Video Info ───────────────────────────────────────────────────────
router.post('/api/video/info', async (req, res) => {
  const generation = activityGeneration;
  const signal = activityController?.signal;
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL is required' });
    if (!isYouTubeURL(url)) return res.status(400).json({ error: 'Only YouTube URLs are allowed' });

    const info = await new Promise((resolve, reject) => {
      const proc = spawnTool(YTDLP_PATH, ['--dump-single-json', '--skip-download', '--js-runtimes', YTDLP_JS_RUNTIME, url]);
      const chunks = [];
      let bytes = 0, error = '', stopping = false;
      const cancel = message => {
        if (stopping) return;
        stopping = true;
        void terminateProcess(proc).then(() => reject(new Error(message)),
          failure => reject(new Error(`${message}; ${failure.message}`)));
      };
      const timer = setTimeout(() => cancel('Video information timed out'), 20000);
      const clearDeadline = () => { clearTimeout(timer); cleanupTimers.delete(timer); };
      cleanupTimers.add(timer);
      proc.stdout.on('data', chunk => {
        if (stopping) return;
        const data = Buffer.from(chunk);
        bytes += data.length;
        if (bytes > 8 * 1024 * 1024) return cancel('Video information exceeded its bound');
        chunks.push(data);
      });
      proc.stderr.on('data', chunk => { error = (error + chunk.toString()).slice(-16384); });
      proc.once('error', failure => { clearDeadline(); reject(failure); });
      proc.once('close', code => {
        clearDeadline();
        if (stopping) return;
        if (code !== 0) return reject(new Error(error.slice(-500) || 'Video information failed'));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (parseError) { reject(parseError); }
      });
    });

    if (!active || generation !== activityGeneration) return res.status(409).json({ error: 'TubeQR disabled during video request' });
    const description = videoDescription(info);
    const chapters = normalizeVideoChapters(info.chapters, info.duration);
    res.json({
      title: info.title || '',
      thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${extractVideoId(url)}/hqdefault.jpg`,
      duration: info.duration_string || '',
      uploader: info.uploader || info.channel || '',
      metadataSource: 'yt-dlp',
      description,
      descriptionAvailable: Boolean(description),
      ...(description ? {} : { descriptionUnavailableReason: 'yt-dlp did not return description metadata.' }),
      chapters,
      chaptersAvailable: chapters.length > 0,
      ...(chapters.length ? {} : { chaptersUnavailableReason: 'yt-dlp did not return valid chapter metadata.' }),
    });
  } catch (err) {
    if (!active || generation !== activityGeneration) return res.status(409).json({ error: 'TubeQR disabled during video request' });
    // Fallback to oEmbed if yt-dlp fails
    try {
      const videoId = extractVideoId(req.body.url);
      const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`;
      const response = await fetch(oembedUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
      if (response.ok) {
        const data = await response.json();
        if (!active || generation !== activityGeneration) return res.status(409).json({ error: 'TubeQR disabled during video request' });
        return res.json({
          title: data.title,
          thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          duration: '',
          uploader: data.author_name,
          metadataSource: 'oembed',
          description: '',
          descriptionAvailable: false,
          descriptionUnavailableReason: 'YouTube oEmbed does not provide video description metadata.',
          chapters: [],
          chaptersAvailable: false,
          chaptersUnavailableReason: 'YouTube oEmbed does not provide chapter metadata.',
        });
      }
    } catch {}
    if (!active || generation !== activityGeneration) return res.status(409).json({ error: 'TubeQR disabled during video request' });
    res.status(500).json({ error: String(err.message || 'Failed to fetch video info').slice(0, 500) });
  }
});

// ─── YouTube Video Download (two-phase: start + progress + serve) ────────────

// Start a download job
router.post('/api/video/download/start', async (req, res) => {
  const generation = activityGeneration;
  try {
    const { url, quality, type, title: clientTitle } = req.body;
    if (!url) return res.status(400).json({ error: 'URL is required' });
    if (!isYouTubeURL(url)) return res.status(400).json({ error: 'Only YouTube URLs are allowed' });

    const missingTools = getMissingMediaTools();
    if (missingTools.length) {
      return res.status(500).json({
        error: `Server media tooling is incomplete: ${missingTools.join(', ')} not found. Rebuild the Docker image from the Dockerfile at the application root, or install ffmpeg/ffprobe/yt-dlp on the host.`,
      });
    }

    const jobId = crypto.randomUUID();
    const isAudio = type === 'audio';
    const ext = isAudio ? 'mp3' : 'mp4';
    const outputPath = path.join(DOWNLOAD_TEMP, `${jobId}.${ext}`);
    const outputTemplate = isAudio
      ? path.join(DOWNLOAD_TEMP, `${jobId}.%(ext)s`)
      : path.join(DOWNLOAD_TEMP, `${jobId}.source.%(ext)s`);
    const safeTitle = (clientTitle || 'download').replace(/[^a-zA-Z0-9_\- ]/g, '').substring(0, 100) || 'download';

    downloadJobs.set(jobId, { progress: 0, status: 'starting', filePath: outputPath, title: safeTitle, ext, error: null });

    // Build yt-dlp args
    const args = [
      '--no-part',
      '--newline',
      '--progress',
      '--js-runtimes', YTDLP_JS_RUNTIME,
      '-o', outputTemplate,
    ];
    addFfmpegLocation(args);

    if (isAudio) {
      args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
    } else {
      const ALLOWED_QUALITIES = ['360', '480', '720', '1080', '1440', '2160', 'best'];
      const q = ALLOWED_QUALITIES.includes((quality || '720').replace('p', '')) ? (quality || '720') : '720';
      const height = q === 'best' ? '2160' : q.replace('p', '');
      const heightFilter = q === 'best' ? '' : `[height<=${height}]`;
      const videoFormat = `bestvideo${heightFilter}[ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo${heightFilter}[vcodec^=avc1]+bestaudio[acodec^=mp4a]/best${heightFilter}[ext=mp4]/bestvideo${heightFilter}+bestaudio/best${heightFilter}/best`;
      // Prefer H.264/AAC streams so most MP4 downloads only need a fast remux.
      args.push(
        '-f', videoFormat,
        '--merge-output-format', 'mkv'
      );
    }
    args.push(url);

    // Spawn yt-dlp process
    const proc = spawnTool(YTDLP_PATH, args, {
      cwd: DOWNLOAD_TEMP,
      env: { ...process.env, TEMP: LOCAL_TEMP, TMP: LOCAL_TEMP },
      windowsHide: true,
    });

    let stderrBuf = '';

    proc.on('error', (err) => {
      const job = downloadJobs.get(jobId);
      if (job) { job.status = 'error'; job.error = `Failed to start yt-dlp: ${err.message}`; }
    });

    function parseOutput(data) {
      if (!active || generation !== activityGeneration) return;
      const line = data.toString();
      // Parse progress: [download]  45.2% of ~10.00MiB ...
      const match = line.match(/\[download\]\s+([\d.]+)%/);
      if (match) {
        const job = downloadJobs.get(jobId);
        if (job) { job.progress = parseFloat(match[1]); job.status = 'downloading'; }
      }
      // Merging phase
      if (line.includes('[Merger]') || line.includes('[ExtractAudio]')) {
        const job = downloadJobs.get(jobId);
        if (job) { job.status = 'merging'; job.progress = 99; }
      }
    }

    proc.stdout.on('data', parseOutput);
    proc.stderr.on('data', (data) => {
      parseOutput(data);
      stderrBuf = (stderrBuf + data.toString()).slice(-16384);
    });

    proc.on('close', async (code) => {
      const job = downloadJobs.get(jobId);
      if (!job || !active || generation !== activityGeneration) return;

      const completedPath = isAudio
        ? findCompletedDownload(jobId, ext)
        : findLatestJobFile(jobId, filePath => path.basename(filePath).startsWith(`${jobId}.source.`));

      if (code !== 0 || !completedPath) {
        const produced = listJobFiles(jobId).map(file => path.extname(file).slice(1) || 'unknown').filter(Boolean);
        cleanupJobFiles(jobId);
        job.status = 'error';
        job.error = stderrBuf.slice(-500) || `Expected ${ext.toUpperCase()} output, but yt-dlp produced ${produced.join(', ') || 'no file'}.`;
        return;
      }

      try {
        if (isAudio) {
          job.filePath = completedPath;
        } else {
          job.status = 'converting';
          job.progress = 99;
          await createPlayableMp4(completedPath, outputPath);
          job.filePath = outputPath;
        }
        if (!active || generation !== activityGeneration) return;
        job.ext = ext;
        cleanupJobFiles(jobId, job.filePath);
        job.status = 'done';
        job.progress = 100;
      } catch (err) {
        if (!active || generation !== activityGeneration) return;
        cleanupJobFiles(jobId);
        job.status = 'error';
        job.error = String(err.message || 'Media conversion failed').slice(-800);
      }
    });

    const job = downloadJobs.get(jobId);
    job.status = 'downloading';

    res.json({ jobId });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Download failed' });
  }
});

// SSE progress endpoint
router.get('/api/video/download/progress/:jobId', (req, res) => {
  const { jobId } = req.params;
  const job = downloadJobs.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const interval = setInterval(() => {
    const j = downloadJobs.get(jobId);
    if (!j) { clearInterval(interval); res.end(); return; }

    res.write(`data: ${JSON.stringify({ status: j.status, progress: j.progress, error: j.error })}\n\n`);

    if (j.status === 'done' || j.status === 'error') {
      clearInterval(interval);
      res.end();
    }
  }, 500);
  const progress = { interval, res };
  progressStreams.add(progress);
  res.on('close', () => { clearInterval(interval); progressStreams.delete(progress); });
});

// JSON poll endpoint (fallback for proxies that buffer SSE)
router.get('/api/video/download/status/:jobId', (req, res) => {
  const { jobId } = req.params;
  const job = downloadJobs.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json({ status: job.status, progress: job.progress, error: job.error });
});

// Serve completed download
router.get('/api/video/download/file/:jobId', (req, res) => {
  const { jobId } = req.params;
  const job = downloadJobs.get(jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Download not ready' });

  const stat = fs.statSync(job.filePath);
  const mime = job.ext === 'mp3' ? 'audio/mpeg' : 'video/mp4';
  const filename = `${job.title}.${job.ext}`;

  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', stat.size);

  const stream = fs.createReadStream(job.filePath);
  stream.pipe(res);
  stream.on('end', () => {
    dal.audit.log(req.session?.username || 'anonymous', 'tubeqr_download', { title: job.title, ext: job.ext }, req.ip);
    // Clean up file and job after serving
    const timer = setTimeout(() => {
      cleanupTimers.delete(timer);
      try { fs.unlinkSync(job.filePath); } catch {}
      downloadJobs.delete(jobId);
    }, 5000);
    cleanupTimers.add(timer);
  });
});

// ─── QR Code Generation ──────────────────────────────────────────────────────
router.post('/api/qr/generate', async (req, res) => {
  try {
    const { text, options } = req.body;
    if (!text) return res.status(400).json({ error: 'Text/URL is required' });

    // --- SECURITY: Limit input length ---
    const sanitized = String(text).slice(0, 2000);

    const qrOptions = {
      errorCorrectionLevel: options?.errorCorrection || 'M',
      type: 'image/png',
      margin: Math.min(Math.max(options?.margin ?? 2, 0), 10),
      width: Math.min(Math.max(options?.size || 400, 100), 1000),
      color: {
        dark: /^#[0-9a-fA-F]{6}$/.test(options?.darkColor) ? options.darkColor : '#000000',
        light: /^#[0-9a-fA-F]{6}$/.test(options?.lightColor) ? options.lightColor : '#ffffff',
      },
    };

    const dataUrl = await QRCode.toDataURL(sanitized, qrOptions);
    res.json({ dataUrl });
  } catch (err) {
    res.status(500).json({ error: err.message || 'QR generation failed' });
  }
});

// Imgflip owns the template library, caption layout and rendered images.
let memeTemplates = [];
let memeTemplatesExpireAt = 0;

function isImgflipImage(value) {
  return typeof value === 'string' && /^https:\/\/i\.imgflip\.com\/[a-z0-9]+\.(jpg|png)$/.test(value);
}

async function imgflipRequest(endpoint, options = {}) {
  const response = await fetch(`https://api.imgflip.com/${endpoint}`, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.any([activityController.signal, AbortSignal.timeout(20000)]),
  });
  if (!response.ok) throw new Error('Imgflip is unavailable.');
  const result = await response.json();
  if (result.success !== true || !result.data) throw new Error('Imgflip rejected the request.');
  return result.data;
}

async function loadMemeTemplates() {
  if (Date.now() < memeTemplatesExpireAt) return memeTemplates;
  const { memes } = await imgflipRequest('get_memes');
  if (!Array.isArray(memes) || !memes.length || memes.some(template =>
    !/^\d+$/.test(template.id) || typeof template.name !== 'string' ||
    !isImgflipImage(template.url) || !Number.isInteger(template.box_count) ||
    template.box_count < 1 || template.box_count > 20)) {
    throw new Error('Imgflip returned an invalid template library.');
  }
  memeTemplates = memes.map(({ id, name, url, box_count }) => ({ id, name, url, box_count }));
  memeTemplatesExpireAt = Date.now() + 60 * 60 * 1000;
  return memeTemplates;
}

router.get('/api/memes/templates', async (req, res) => {
  try {
    const templates = await loadMemeTemplates();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ templates, configured: Boolean(process.env.IMGFLIP_API_KEY?.trim()) });
  } catch {
    res.status(502).json({ error: 'Could not load Imgflip templates. Please try again.' });
  }
});

router.post('/api/memes/generate', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.IMGFLIP_API_KEY?.trim();
  if (!key) return res.status(503).json({
    error: 'Meme generation is not configured. Set IMGFLIP_API_KEY in the private app runtime environment.',
  });
  const { templateId, captions } = req.body || {};
  if (typeof templateId !== 'string' || !/^\d+$/.test(templateId) ||
    !Array.isArray(captions) || captions.length < 1 || captions.length > 20 ||
    captions.some(text => typeof text !== 'string' || text.length > 500) ||
    !captions.some(text => text.trim())) {
    return res.status(400).json({ error: 'Choose a template and enter at least one caption (up to 500 characters each).' });
  }
  try {
    const template = (await loadMemeTemplates()).find(item => item.id === templateId);
    if (!template || captions.length !== template.box_count) {
      return res.status(400).json({ error: 'Choose a current template and use its caption fields.' });
    }
    const body = new URLSearchParams({ template_id: templateId });
    captions.forEach((text, index) => body.set(`boxes[${index}][text]`, text));
    const result = await imgflipRequest('caption_image', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!isImgflipImage(result.url)) throw new Error('Invalid Imgflip image.');
    res.json({ url: result.url });
  } catch {
    res.status(502).json({
      error: 'Imgflip could not confirm generation. Check the API key and Imgflip account before trying again; an image may already have been created.',
    });
  }
});

// ─── Helpers ──────────────────────────────────────────────────────────────────
function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return 'N/A';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

module.exports = router;
module.exports.start = start;
module.exports.stop = stop;
module.exports.readiness = () => {
  const missing = getMissingMediaTools();
  return { status: missing.length ? 'degraded' : 'ready', missing, qrReady: true };
};
