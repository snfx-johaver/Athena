// ============================================
// TubeQR — YouTube Downloader & QR Code Generator
// Express Router module for SNFX
// ============================================

const express = require('express');
const QRCode = require('qrcode');
const { YtDlp } = require('ytdlp-nodejs');
const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const router = express.Router();
const dal = require('../../migrate/dal');

// Create temp dirs for yt-dlp downloads
const BIN_DIR = path.join(__dirname, '..', '..', 'bin');
const LOCAL_TEMP = path.join(BIN_DIR, 'temp');
const DOWNLOAD_TEMP = path.join(BIN_DIR, 'downloads');
if (!fs.existsSync(LOCAL_TEMP)) fs.mkdirSync(LOCAL_TEMP, { recursive: true });
if (!fs.existsSync(DOWNLOAD_TEMP)) fs.mkdirSync(DOWNLOAD_TEMP, { recursive: true });

// yt-dlp binary: prefer local exe (Windows), fall back to system PATH (Linux/Docker)
const isWindows = process.platform === 'win32';
const YTDLP_LOCAL = path.join(BIN_DIR, 'yt-dlp.exe');
const YTDLP_PATH = (isWindows && fs.existsSync(YTDLP_LOCAL)) ? YTDLP_LOCAL : 'yt-dlp';
const FFMPEG_LOCAL = path.join(BIN_DIR, 'ffmpeg.exe');
const FFMPEG_PATH = (isWindows && fs.existsSync(FFMPEG_LOCAL)) ? FFMPEG_LOCAL : 'ffmpeg';

let ytdlp;
try {
  const opts = (isWindows && fs.existsSync(YTDLP_LOCAL)) ? { binaryPath: YTDLP_LOCAL } : {};
  ytdlp = new YtDlp(opts);
} catch (err) {
  console.warn('[TubeQR] yt-dlp not available:', err.message);
  ytdlp = null;
}

// Set env for child processes so PyInstaller extracts to allowed location
process.env.TEMP = LOCAL_TEMP;
process.env.TMP = LOCAL_TEMP;

// Active download jobs: jobId -> { progress, status, filePath, title, ext, error }
const downloadJobs = new Map();

// Clean up old PyInstaller extraction dirs on startup
try {
  fs.readdirSync(LOCAL_TEMP).forEach(name => {
    if (name.startsWith('_MEI')) {
      fs.rmSync(path.join(LOCAL_TEMP, name), { recursive: true, force: true });
    }
  });
} catch {}
// Clean up old downloads on startup
try {
  fs.readdirSync(DOWNLOAD_TEMP).forEach(name => {
    fs.rmSync(path.join(DOWNLOAD_TEMP, name), { force: true });
  });
} catch {}

// Allowed YouTube hostnames
const ALLOWED_HOSTS = ['www.youtube.com', 'youtube.com', 'youtu.be', 'm.youtube.com'];

function isYouTubeURL(url) {
  try {
    const parsed = new URL(url);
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

function cleanupJobFiles(jobId, keepPath = null) {
  listJobFiles(jobId).forEach(filePath => {
    if (keepPath && path.resolve(filePath) === path.resolve(keepPath)) return;
    try { fs.unlinkSync(filePath); } catch {}
  });
}

// ─── YouTube Video Info ───────────────────────────────────────────────────────
router.post('/api/video/info', async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL is required' });
    if (!isYouTubeURL(url)) return res.status(400).json({ error: 'Only YouTube URLs are allowed' });

    const info = await ytdlp.getInfoAsync(url);

    res.json({
      title: info.title || '',
      thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${extractVideoId(url)}/hqdefault.jpg`,
      duration: info.duration_string || '',
      uploader: info.uploader || info.channel || '',
    });
  } catch (err) {
    // Fallback to oEmbed if yt-dlp fails
    try {
      const videoId = extractVideoId(req.body.url);
      const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`;
      const response = await fetch(oembedUrl);
      if (response.ok) {
        const data = await response.json();
        return res.json({
          title: data.title,
          thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          duration: '',
          uploader: data.author_name,
        });
      }
    } catch {}
    res.status(500).json({ error: String(err.message || 'Failed to fetch video info').slice(0, 500) });
  }
});

// ─── YouTube Video Download (two-phase: start + progress + serve) ────────────

// Start a download job
router.post('/api/video/download/start', async (req, res) => {
  try {
    const { url, quality, type, title: clientTitle } = req.body;
    if (!url) return res.status(400).json({ error: 'URL is required' });
    if (!isYouTubeURL(url)) return res.status(400).json({ error: 'Only YouTube URLs are allowed' });

    const jobId = crypto.randomUUID();
    const isAudio = type === 'audio';
    const ext = isAudio ? 'mp3' : 'mp4';
    const outputPath = path.join(DOWNLOAD_TEMP, `${jobId}.${ext}`);
    const outputTemplate = path.join(DOWNLOAD_TEMP, `${jobId}.%(ext)s`);
    const safeTitle = (clientTitle || 'download').replace(/[^a-zA-Z0-9_\- ]/g, '').substring(0, 100) || 'download';

    downloadJobs.set(jobId, { progress: 0, status: 'starting', filePath: outputPath, title: safeTitle, ext, error: null });

    // Build yt-dlp args
    const args = [
      '--ffmpeg-location', FFMPEG_PATH,
      '--no-part',
      '--newline',
      '--progress',
      '--paths', `temp:${DOWNLOAD_TEMP}`,
      '-o', outputTemplate,
    ];

    if (isAudio) {
      args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
    } else {
      const ALLOWED_QUALITIES = ['360', '480', '720', '1080', '1440', '2160', 'best'];
      const q = ALLOWED_QUALITIES.includes((quality || '720').replace('p', '')) ? (quality || '720') : '720';
      const height = q === 'best' ? '2160' : q.replace('p', '');
      // Prefer H.264/AAC MP4 streams, then remux/recode if YouTube only offers another container.
      args.push(
        '-f', `bestvideo[height<=${height}][ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=${height}][vcodec^=avc1]+bestaudio[acodec^=mp4a]/best[height<=${height}][ext=mp4]/bestvideo[height<=${height}]+bestaudio/best[height<=${height}]`,
        '--merge-output-format', 'mp4',
        '--remux-video', 'mp4',
        '--recode-video', 'mp4'
      );
    }
    args.push(url);

    // Spawn yt-dlp process
    const proc = spawn(YTDLP_PATH, args, {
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
      stderrBuf += data.toString();
    });

    proc.on('close', (code) => {
      const job = downloadJobs.get(jobId);
      if (!job) return;

      const completedPath = findCompletedDownload(jobId, ext);
      if (code === 0 && completedPath) {
        job.filePath = completedPath;
        job.ext = ext;
        cleanupJobFiles(jobId, completedPath);
        job.status = 'done';
        job.progress = 100;
      } else {
        const produced = listJobFiles(jobId).map(file => path.extname(file).slice(1) || 'unknown').filter(Boolean);
        cleanupJobFiles(jobId);
        job.status = 'error';
        job.error = stderrBuf.slice(-500) || `Expected ${ext.toUpperCase()} output, but yt-dlp produced ${produced.join(', ') || 'no file'}.`;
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

  req.on('close', () => clearInterval(interval));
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
    setTimeout(() => {
      try { fs.unlinkSync(job.filePath); } catch {}
      downloadJobs.delete(jobId);
    }, 5000);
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
