// ============================================
// TubeQR — Frontend Logic (ES module-style IIFE)
// ============================================

(function () {
  // Base path for API calls (routed through /tubeqr/)
  const API_BASE = '/tubeqr';

  // --- SECURITY: /tubeqr rejects unsafe methods without a CSRF token.
  // This script runs in two places: embedded in the main page (where app.js
  // owns the token and keeps it fresh across login/session regeneration) and on
  // the standalone /apps/tubeqr/ page (where app.js is absent). Prefer the live
  // token when it exists, otherwise fetch our own. Not cached: a stale token
  // after a re-login would fail the request, and these are user-initiated
  // actions where one small round trip costs nothing. ---
  async function jsonHeaders() {
    let token = window.snfxCsrfToken ? window.snfxCsrfToken() : '';
    if (!token) {
      try {
        const r = await fetch('/api/csrf', { cache: 'no-store', credentials: 'same-origin' });
        token = (await r.json()).token || '';
      } catch { token = ''; }
    }
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['X-CSRF-Token'] = token;
    return headers;
  }

  // ─── Tab Navigation ───────────────────────────────────────────────────────────
  document.querySelectorAll('.tubeqr-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tubeqr-tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tubeqr-panel').forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById(`panel-${tab.dataset.tab}`).classList.add('active');
    });
  });

  // ─── Video Downloader ─────────────────────────────────────────────────────────
  const fetchBtn = document.getElementById('fetch-info-btn');
  const videoUrlInput = document.getElementById('video-url');
  const videoInfo = document.getElementById('video-info');
  const videoError = document.getElementById('video-error');
  let selectedType = 'video';

  // Format toggle
  document.querySelectorAll('.tubeqr-format-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tubeqr-format-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      selectedType = btn.dataset.type;
    });
  });

  // Fetch video info
  fetchBtn.addEventListener('click', async () => {
    const url = videoUrlInput.value.trim();
    if (!url) return;

    fetchBtn.classList.add('loading');
    videoInfo.classList.add('hidden');
    videoError.classList.add('hidden');

    try {
      const res = await fetch(`${API_BASE}/api/video/info`, {
        method: 'POST',
        headers: await jsonHeaders(),
        body: JSON.stringify({ url }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      document.getElementById('video-thumb').src = data.thumbnail;
      document.getElementById('video-title').textContent = data.title;
      document.getElementById('video-uploader').textContent = `by ${data.uploader || 'Unknown'}`;
      document.getElementById('video-duration').textContent = `Duration: ${data.duration || 'N/A'}`;

      videoInfo.classList.remove('hidden');
    } catch (err) {
      videoError.textContent = err.message || 'Failed to fetch video info';
      videoError.classList.remove('hidden');
    } finally {
      fetchBtn.classList.remove('loading');
    }
  });

  // Handle Enter key on URL input
  videoUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      fetchBtn.click();
    }
  });

  // Download video with progress
  const downloadBtn = document.getElementById('download-btn');
  downloadBtn.addEventListener('click', async () => {
    const url = videoUrlInput.value.trim();
    if (!url) return;

    const quality = document.getElementById('quality-select').value;
    downloadBtn.disabled = true;
    downloadBtn.textContent = 'Starting...';

    // Show progress bar
    let progressBar = document.getElementById('download-progress');
    if (!progressBar) {
      progressBar = document.createElement('div');
      progressBar.id = 'download-progress';
      progressBar.innerHTML = '<div class="progress-track"><div class="progress-fill"></div></div><span class="progress-text">0%</span>';
      downloadBtn.parentNode.insertBefore(progressBar, downloadBtn.nextSibling);
    }
    progressBar.style.display = 'flex';
    const fill = progressBar.querySelector('.progress-fill');
    const text = progressBar.querySelector('.progress-text');
    fill.style.width = '0%';
    text.textContent = 'Starting...';

    try {
      // Phase 1: Start download on server
      const videoTitle = document.getElementById('video-title')?.textContent || '';
      const startRes = await fetch(`${API_BASE}/api/video/download/start`, {
        method: 'POST',
        headers: await jsonHeaders(),
        body: JSON.stringify({ url, quality, type: selectedType, title: videoTitle }),
      });
      const startData = await startRes.json();
      if (!startRes.ok) throw new Error(startData.error);

      const { jobId } = startData;

      // Phase 2: Poll for progress (works behind any reverse proxy)
      await new Promise((resolve, reject) => {
        const poll = setInterval(async () => {
          try {
            const statusRes = await fetch(`${API_BASE}/api/video/download/status/${jobId}`);
            if (!statusRes.ok) { clearInterval(poll); reject(new Error('Status check failed')); return; }
            const data = await statusRes.json();

            fill.style.width = `${data.progress}%`;
            if (data.status === 'converting') {
              text.textContent = 'Converting...';
            } else if (data.status === 'merging') {
              text.textContent = 'Merging...';
            } else {
              text.textContent = `${Math.round(data.progress)}%`;
            }
            downloadBtn.textContent = data.status === 'converting'
              ? 'Converting to MP4...'
              : `Downloading ${Math.round(data.progress)}%`;

            if (data.status === 'done') {
              clearInterval(poll);
              resolve();
            } else if (data.status === 'error') {
              clearInterval(poll);
              reject(new Error(data.error || 'Download failed'));
            }
          } catch (err) {
            clearInterval(poll);
            reject(err);
          }
        }, 1000);
      });

      // Phase 3: Trigger file download
      fill.style.width = '100%';
      text.textContent = 'Saving...';
      window.location.href = `${API_BASE}/api/video/download/file/${jobId}`;

    } catch (err) {
      videoError.textContent = err.message || 'Download failed';
      videoError.classList.remove('hidden');
    } finally {
      downloadBtn.disabled = false;
      downloadBtn.textContent = 'Download';
      setTimeout(() => { if (progressBar) progressBar.style.display = 'none'; }, 3000);
    }
  });

  // ─── QR Code Generator ───────────────────────────────────────────────────────
  const generateBtn = document.getElementById('generate-qr-btn');
  const qrText = document.getElementById('qr-text');
  const qrResult = document.getElementById('qr-result');
  const qrError = document.getElementById('qr-error');
  const downloadQrBtn = document.getElementById('download-qr-btn');

  // Range sliders
  const sizeSlider = document.getElementById('qr-size');
  const marginSlider = document.getElementById('qr-margin');
  sizeSlider.addEventListener('input', () => {
    document.getElementById('qr-size-label').textContent = `${sizeSlider.value}px`;
  });
  marginSlider.addEventListener('input', () => {
    document.getElementById('qr-margin-label').textContent = marginSlider.value;
  });

  // Generate QR code
  generateBtn.addEventListener('click', async () => {
    const text = qrText.value.trim();
    if (!text) return;

    generateBtn.classList.add('loading');
    qrError.classList.add('hidden');
    downloadQrBtn.classList.add('hidden');

    try {
      const res = await fetch(`${API_BASE}/api/qr/generate`, {
        method: 'POST',
        headers: await jsonHeaders(),
        body: JSON.stringify({
          text,
          options: {
            size: parseInt(sizeSlider.value),
            errorCorrection: document.getElementById('qr-error').value,
            margin: parseInt(marginSlider.value),
            darkColor: document.getElementById('qr-dark').value,
            lightColor: document.getElementById('qr-light').value,
          },
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      qrResult.innerHTML = `<img src="${data.dataUrl}" alt="QR Code">`;
      downloadQrBtn.classList.remove('hidden');
    } catch (err) {
      qrError.textContent = err.message || 'Failed to generate QR code';
      qrError.classList.remove('hidden');
    } finally {
      generateBtn.classList.remove('loading');
    }
  });

  // Download QR code image
  downloadQrBtn.addEventListener('click', () => {
    const img = qrResult.querySelector('img');
    if (!img) return;

    const link = document.createElement('a');
    link.download = 'qrcode.png';
    link.href = img.src;
    link.click();
  });
})();
