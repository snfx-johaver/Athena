// ============================================
// TinyTubeQR — Frontend Logic (ES module-style IIFE)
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
      if (tab.dataset.tab === 'shortlinks') loadShortLinks();
      if (tab.dataset.tab === 'memes' && !memeTemplates.length) loadMemes();
    });
  });

  // Short-link inventory is fetched only on demand; the API remains authenticated.
  const slList = document.getElementById('sl-list');
  const slListStatus = document.getElementById('sl-list-status');
  const slCreateStatus = document.getElementById('sl-create-status');
  let slLoadVersion = 0;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }

  function slSetStatus(el, message, kind) {
    el.textContent = message || '';
    el.className = 'tubeqr-status' + (kind ? ' ' + kind : '');
  }

  function slFormatLastUsed(value) {
    if (!value) return '<span class="sl-never">never used</span>';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '<span class="sl-never">unreadable timestamp</span>';
    return escapeHtml(window.SNFXTime.dateTime(d));
  }

  function slFormatHits(value) {
    if (value === null || value === undefined) return '<span class="sl-never">not recorded</span>';
    const n = Number(value);
    if (!Number.isFinite(n)) return '<span class="sl-never">not recorded</span>';
    return String(n);
  }

  function slRenderLinks(links) {
    if (!links.length) {
      slList.innerHTML = '<p class="sl-empty">No short links yet.</p>';
      return;
    }
    slList.innerHTML = links.map(link => {
      const slug = escapeHtml(link.slug);
      const shortUrl = window.location.origin + '/' + link.slug;
      return `
        <div class="sl-row${link.enabled ? '' : ' sl-row--disabled'}" data-id="${escapeHtml(String(link.id))}">
          <div class="sl-row-main">
            <span class="sl-name" title="${escapeHtml(link.note || link.slug)}">${escapeHtml(link.note || link.slug)}</span>
            <a class="sl-short" href="/${slug}" target="_blank" rel="noopener noreferrer">${escapeHtml(shortUrl)}</a>
            <span class="sl-arrow">&rarr;</span>
            <span class="sl-target" title="${escapeHtml(link.target_url)}">${escapeHtml(link.target_url)}</span>
          </div>
          <div class="sl-meta">
            <span>Hits: <strong>${slFormatHits(link.hit_count)}</strong></span>
            <span>Last used: ${slFormatLastUsed(link.last_used_at)}</span>
            ${link.enabled ? '' : '<span class="sl-disabled-tag">disabled</span>'}
          </div>
          <div class="sl-actions">
            <button type="button" class="tubeqr-format-btn" data-sl-action="copy" data-sl-url="${escapeHtml(shortUrl)}">Copy</button>
            <button type="button" class="tubeqr-format-btn" data-sl-action="toggle">${link.enabled ? 'Disable' : 'Enable'}</button>
            <button type="button" class="tubeqr-format-btn" data-sl-action="edit">Edit</button>
            <button type="button" class="tubeqr-format-btn sl-delete" data-sl-action="delete">Delete</button>
          </div>
        </div>`;
    }).join('');
  }

  async function loadShortLinks() {
    const version = ++slLoadVersion;
    slList.innerHTML = '';
    slSetStatus(slListStatus, 'Loading links...');
    try {
      await window.SNFXTime.ready;
      if (version !== slLoadVersion) return;
      const res = await fetch('/api/admin/shortlinks', { cache: 'no-store', credentials: 'same-origin' });
      if (version !== slLoadVersion) return;
      if (!res.ok) {
        slList.innerHTML = '';
        const detail = res.status === 503
          ? 'The link store is unreachable, so your links could not be read. They have not been lost.'
          : res.status === 401
            ? 'Sign in to create and manage short links.'
            : `Could not load short links (HTTP ${res.status}).`;
        slSetStatus(slListStatus, detail, 'error');
        return;
      }
      const data = await res.json();
      if (version !== slLoadVersion) return;
      if (!Array.isArray(data.links)) throw new Error('The server returned an invalid short-link inventory.');
      slRenderLinks(data.links);
      slSetStatus(slListStatus, '');
    } catch (err) {
      if (version !== slLoadVersion) return;
      slList.innerHTML = '';
      slSetStatus(slListStatus, `Could not load short links: ${err.message}`, 'error');
    }
  }

  document.getElementById('sl-form').addEventListener('submit', async event => {
    event.preventDefault();
    const slugEl = document.getElementById('sl-slug');
    const targetEl = document.getElementById('sl-target');
    const noteEl = document.getElementById('sl-note');
    const btn = document.getElementById('sl-create-btn');
    btn.disabled = true;
    slSetStatus(slCreateStatus, 'Creating...');
    try {
      const res = await fetch('/api/admin/shortlinks', {
        method: 'POST',
        headers: await jsonHeaders(),
        credentials: 'same-origin',
        body: JSON.stringify({ slug: slugEl.value, targetUrl: targetEl.value, note: noteEl.value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Create failed (HTTP ${res.status}).`);
      document.getElementById('sl-form').reset();
      slSetStatus(slCreateStatus, `Created ${window.location.host}/${data.slug}`, 'success');
      await loadShortLinks();
    } catch (err) {
      slSetStatus(slCreateStatus, err.message || 'Could not reach the server.', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('sl-generate-btn').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/admin/shortlinks/suggest', { cache: 'no-store', credentials: 'same-origin' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not generate a slug.');
      const slugEl = document.getElementById('sl-slug');
      slugEl.value = data.slug;
      slugEl.focus();
      slSetStatus(slCreateStatus, '');
    } catch (err) {
      slSetStatus(slCreateStatus, err.message || 'Could not reach the server.', 'error');
    }
  });

  async function updateShortLink(id, patch) {
    const res = await fetch(`/api/admin/shortlinks/${id}`, {
      method: 'PUT',
      headers: await jsonHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Update failed (HTTP ${res.status}).`);
  }

  slList.addEventListener('click', async event => {
    const btn = event.target.closest('[data-sl-action]');
    if (!btn) return;
    const row = btn.closest('.sl-row');
    const id = row.dataset.id;
    const action = btn.dataset.slAction;
    if (action === 'copy') {
      const url = btn.dataset.slUrl;
      try {
        await navigator.clipboard.writeText(url);
        slSetStatus(slListStatus, `Copied ${url}`, 'success');
      } catch {
        slSetStatus(slListStatus, `Could not copy automatically. The link is ${url}`, 'error');
      }
      return;
    }
    btn.disabled = true;
    try {
      if (action === 'toggle') {
        await updateShortLink(id, { enabled: btn.textContent.trim() === 'Enable' });
      } else if (action === 'edit') {
        const current = row.querySelector('.sl-target').title;
        const next = prompt('New destination URL:', current);
        if (next === null || next.trim() === current) return;
        await updateShortLink(id, { targetUrl: next });
      } else if (action === 'delete') {
        const label = row.querySelector('.sl-short').textContent;
        if (!confirm(`Delete ${label}? Anyone who already has it will get a 404.`)) return;
        const res = await fetch(`/api/admin/shortlinks/${id}`, {
          method: 'DELETE', headers: await jsonHeaders(), credentials: 'same-origin',
        });
        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || `Delete failed (HTTP ${res.status}).`);
        }
      }
      await loadShortLinks();
    } catch (err) {
      slSetStatus(slListStatus, err.message || 'Could not reach the server.', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.addEventListener('snfx-auth', event => {
    ++slLoadVersion;
    slList.innerHTML = '';
    slSetStatus(slCreateStatus, '');
    slSetStatus(slListStatus, '');
    if (event.detail.authenticated && document.getElementById('panel-shortlinks').classList.contains('active')) {
      loadShortLinks();
    }
  });

  const memeGrid = document.getElementById('meme-templates');
  const memeSearch = document.getElementById('meme-search');
  const memeForm = document.getElementById('meme-form');
  const memeCaptions = document.getElementById('meme-captions');
  const memeGenerate = document.getElementById('meme-generate');
  const memeResult = document.getElementById('meme-result');
  const memeStatus = document.getElementById('meme-status');
  let memeTemplates = [];
  let memeSelected = null;
  let memeConfigured = false;
  let memeLoading = false;
  let memeGenerating = false;
  let memeRevision = 0;
  let memeUrl = '';

  function renderMemes() {
    const query = memeSearch.value.trim().toLowerCase();
    const matches = memeTemplates.filter(template => template.name.toLowerCase().includes(query));
    memeGrid.innerHTML = matches.map(template => `
      <button type="button" class="tubeqr-meme-template" data-meme-id="${escapeHtml(template.id)}"
        aria-pressed="${template.id === memeSelected?.id}">
        <img src="${escapeHtml(template.url)}" alt="" loading="lazy" decoding="async" />
        <span>${escapeHtml(template.name)}</span>
      </button>`).join('') || '<p class="tubeqr-help">No matching templates.</p>';
  }

  async function loadMemes() {
    if (memeLoading) return;
    memeLoading = true;
    document.getElementById('meme-reload').disabled = true;
    slSetStatus(memeStatus, 'Loading Imgflip templates...');
    try {
      const response = await fetch(`${API_BASE}/api/memes/templates`, {
        credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(25000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Could not load templates (HTTP ${response.status}).`);
      if (!Array.isArray(data.templates) || !data.templates.length) throw new Error('No templates returned by Imgflip.');
      memeTemplates = data.templates;
      memeConfigured = data.configured === true;
      document.getElementById('meme-setup').textContent = memeConfigured ? ''
        : 'Templates are available. To generate memes, the administrator must configure IMGFLIP_API_KEY in the private app runtime environment.';
      memeGenerate.disabled = !memeConfigured || memeGenerating;
      renderMemes();
      slSetStatus(memeStatus, '');
    } catch (error) {
      slSetStatus(memeStatus, error.message || 'Could not load Imgflip templates.', 'error');
    } finally {
      memeLoading = false;
      document.getElementById('meme-reload').disabled = false;
    }
  }

  function clearMemeResult() {
    ++memeRevision;
    memeUrl = '';
    memeResult.classList.add('hidden');
    slSetStatus(memeStatus, '');
  }

  memeSearch.addEventListener('input', renderMemes);
  document.getElementById('meme-reload').addEventListener('click', loadMemes);
  memeGrid.addEventListener('click', event => {
    const button = event.target.closest('[data-meme-id]');
    if (!button) return;
    const template = memeTemplates.find(item => item.id === button.dataset.memeId);
    if (!template) return;
    memeSelected = template;
    clearMemeResult();
    document.getElementById('meme-name').textContent = template.name;
    const preview = document.getElementById('meme-preview');
    preview.src = template.url;
    preview.alt = template.name;
    memeCaptions.innerHTML = Array.from({ length: template.box_count }, (_, index) => `
      <div class="tubeqr-input-group vertical">
        <label for="meme-caption-${index}">Caption ${index + 1}</label>
        <textarea id="meme-caption-${index}" rows="2" maxlength="500" placeholder="Caption ${index + 1}"></textarea>
      </div>`).join('');
    memeForm.classList.remove('hidden');
    renderMemes();
  });
  memeCaptions.addEventListener('input', clearMemeResult);
  memeForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!memeSelected || !memeConfigured || memeGenerating) return;
    const captions = Array.from(memeCaptions.querySelectorAll('textarea'), input => input.value);
    if (!captions.some(text => text.trim())) {
      slSetStatus(memeStatus, 'Enter at least one caption.', 'error');
      return;
    }
    clearMemeResult();
    const revision = memeRevision;
    const templateId = memeSelected.id;
    memeGenerating = true;
    memeGenerate.disabled = true;
    memeGenerate.textContent = 'Generating...';
    slSetStatus(memeStatus, 'Generating with Imgflip...');
    try {
      const response = await fetch(`${API_BASE}/api/memes/generate`, {
        method: 'POST', credentials: 'same-origin', headers: await jsonHeaders(),
        body: JSON.stringify({ templateId, captions }),
        signal: AbortSignal.timeout(45000),
      });
      const data = await response.json();
      if (revision !== memeRevision) return;
      if (!response.ok) throw new Error(data.error || `Generation failed (HTTP ${response.status}).`);
      if (typeof data.url !== 'string' || !/^https:\/\/i\.imgflip\.com\/[a-z0-9]+\.(jpg|png)$/.test(data.url)) {
        throw new Error('Imgflip returned an invalid image URL.');
      }
      memeUrl = data.url;
      document.getElementById('meme-image').src = memeUrl;
      document.getElementById('meme-open').href = memeUrl;
      memeResult.classList.remove('hidden');
      slSetStatus(memeStatus, 'Meme generated.', 'success');
    } catch (error) {
      if (revision === memeRevision) slSetStatus(memeStatus,
        error.name === 'TimeoutError'
          ? 'Generation timed out; an image may already exist on Imgflip. Check your account before trying again.'
          : error.message || 'Could not confirm meme generation.', 'error');
    } finally {
      memeGenerating = false;
      memeGenerate.disabled = !memeConfigured;
      memeGenerate.textContent = 'Generate Meme';
    }
  });
  document.getElementById('meme-copy').addEventListener('click', async () => {
    if (!memeUrl) return;
    try {
      await navigator.clipboard.writeText(memeUrl);
      slSetStatus(memeStatus, 'Image link copied.', 'success');
    } catch {
      slSetStatus(memeStatus, 'Could not copy automatically. Use Open image and copy its address.', 'error');
    }
  });
  document.getElementById('meme-download').addEventListener('click', async () => {
    if (!memeUrl) return;
    const url = memeUrl;
    const button = document.getElementById('meme-download');
    button.disabled = true;
    try {
      const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error('Image download failed.');
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) throw new Error('Imgflip did not return an image.');
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = `meme.${url.split('.').pop()}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      slSetStatus(memeStatus, 'Could not download automatically. Use Open image, then save the image.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  // ─── Video Downloader ─────────────────────────────────────────────────────────
  const fetchBtn = document.getElementById('fetch-info-btn');
  const videoUrlInput = document.getElementById('video-url');
  const videoInfo = document.getElementById('video-info');
  const videoError = document.getElementById('video-error');
  let selectedType = 'video';

  // Format toggle
  document.querySelectorAll('.tubeqr-format-btn[data-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tubeqr-format-btn[data-type]').forEach(b => b.classList.remove('active'));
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
