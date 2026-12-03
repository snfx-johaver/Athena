(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXMediaCapture = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const MAX_SCREENS = 4;
  const MAX_FRAME_BYTES = 512 * 1024;
  function frame(video, name, doc) {
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) {
      throw new Error(name + ' is not ready. Wait for the preview before asking.');
    }
    const canvas = doc.createElement('canvas');
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image capture is unavailable in this browser.');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const content = canvas.toDataURL('image/jpeg', .8).split(',')[1];
    const sizeBytes = content.length / 4 * 3
      - (content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0);
    if (!sizeBytes || sizeBytes > MAX_FRAME_BYTES) {
      throw new Error(name + ' exceeds the frame limit. Reduce the shared resolution.');
    }
    return { type: 'image', origin: 'file', fileName: name, mimeType: 'image/jpeg', content, sizeBytes };
  }
  function mount(panel, { report, ensureVisionModel, registerWidget, win = window } = {}) {
    const doc = panel.ownerDocument;
    const assistantText = text => win.FrostPersona?.displayText(text) ?? text;
    const screens = [];
    let camera = null;
    let cameraWidget = null;
    let cameraVideo = null;
    let cameraRegistration = null;
    let generation = 0;
    let screenSequence = 0;
    let pending = false;
    let disposed = false;
    let permissionAsked = false;
    let permissionPending = false;
    const controls = doc.createElement('div');
    controls.className = 'frost-media-controls';
    const screenButton = button('Share screen', 'Share screen', 'M3 4h18v12H3zM8 20h8M12 16v4');
    const cameraButton = button('Share camera', 'Share camera', 'M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0');
    screenButton.setAttribute('role', 'menuitem');
    cameraButton.setAttribute('role', 'menuitem');
    screenButton.tabIndex = cameraButton.tabIndex = -1;
    screenButton.setAttribute('aria-haspopup', 'dialog');
    controls.append(screenButton, cameraButton);
    const dialog = doc.createElement('dialog');
    dialog.className = 'frost-screen-picker frost-dialog';
    dialog.setAttribute('aria-label', assistantText('Share screens with Frost'));
    const heading = doc.createElement('h2');
    heading.textContent = 'Share screens';
    const explanation = doc.createElement('p');
    explanation.textContent = assistantText('Pick a screen or window in your browser. Add another to share up to four. Frost receives a snapshot of each only when you ask a question.');
    const rows = doc.createElement('div');
    rows.className = 'frost-screen-previews';
    const add = button('Add screen', 'Choose another screen or window');
    const stop = button('Stop sharing', 'Stop sharing all screens');
    const close = button('Done', 'Close screen picker');
    const header = doc.createElement('header');
    header.className = 'frost-dialog-heading';
    header.append(heading);
    const body = doc.createElement('div');
    body.className = 'frost-dialog-body';
    body.append(explanation, rows);
    const actions = doc.createElement('footer');
    actions.className = 'frost-dialog-footer frost-dialog-actions';
    actions.append(add, stop, close);
    dialog.append(header, body, actions);
    doc.body.append(dialog);
    function button(text, label, iconPath) {
      const element = doc.createElement('button');
      element.type = 'button';
      if (iconPath) {
        element.innerHTML = '<svg class="frost-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="' + iconPath + '"></path></svg>';
        const caption = doc.createElement('span');
        caption.className = 'frost-control-label';
        caption.textContent = text;
        element.append(caption);
      } else element.textContent = text;
      element.setAttribute('aria-label', label);
      element.title = label;
      return element;
    }
    function stopTracks(stream) { stream.getTracks().forEach(track => track.stop()); }
    function preview(stream, deferPlayback = false) {
      const video = doc.createElement('video');
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      if (!deferPlayback) void video.play().catch(error => report('Preview playback failed: ' + error.message));
      return video;
    }
    function render() {
      screenButton.querySelector('.frost-control-label').textContent = screens.length ? 'Share screen (' + screens.length + ')' : 'Share screen';
      screenButton.setAttribute('data-active', String(screens.length > 0));
      cameraButton.setAttribute('data-active', String(Boolean(camera)));
      const cameraLabel = camera ? 'Stop camera' : 'Share camera';
      cameraButton.querySelector('.frost-control-label').textContent = cameraLabel;
      cameraButton.setAttribute('aria-label', cameraLabel);
      cameraButton.title = cameraLabel;
      add.disabled = pending || screens.length >= MAX_SCREENS;
      stop.disabled = !screens.length;
      rows.replaceChildren();
      for (const source of screens) {
        const card = doc.createElement('div');
        const label = doc.createElement('span');
        label.textContent = 'Screen ' + source.id;
        const remove = button('Remove', 'Stop sharing screen ' + source.id);
        remove.addEventListener('click', () => removeScreen(source));
        card.append(label, source.video, remove);
        rows.append(card);
      }
    }
    function removeScreen(source) {
      const index = screens.indexOf(source);
      if (index === -1) return;
      screens.splice(index, 1);
      stopTracks(source.stream);
      source.video.srcObject = null;
      render();
    }
    function stopCamera() {
      if (camera) stopTracks(camera);
      camera = null;
      if (cameraVideo) cameraVideo.srcObject = null;
      render();
    }
    function stopAll() {
      generation++;
      for (const source of [...screens]) removeScreen(source);
      stopCamera();
      if (dialog.open) dialog.close();
    }
    async function addScreen() {
      if (pending || screens.length >= MAX_SCREENS || disposed) return;
      if (!win.navigator.mediaDevices?.getDisplayMedia) {
        report('Screen sharing requires a supported desktop browser and HTTPS.');
        return;
      }
      const version = generation;
      pending = true;
      render();
      let stream;
      try {
        // The native picker must be called within this click's user activation.
        stream = await win.navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        if (version !== generation || disposed) return;
        await ensureVisionModel();
        if (version !== generation || disposed) return;
        const source = { id: ++screenSequence, stream, video: preview(stream) };
        screens.push(source);
        stream = null;
        source.stream.getVideoTracks()[0].addEventListener('ended', () => removeScreen(source), { once: true });
        report('Screen sharing active. Snapshots are sent only with your questions.');
      } catch (error) {
        report(error.name === 'NotAllowedError' ? 'Screen sharing was cancelled or denied.' : error.message);
      } finally {
        if (stream) stopTracks(stream);
        pending = false;
        render();
      }
    }
    async function startCamera() {
      if (pending || disposed) return;
      if (camera) { stopCamera(); report('Camera stopped.'); return; }
      if (!win.navigator.mediaDevices?.getUserMedia) {
        report('Camera access requires HTTPS and a supported browser.');
        return;
      }
      const version = generation;
      pending = true;
      let stream;
      try {
        await ensureVisionModel();
        if (version !== generation || disposed) return;
        stream = await win.navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        if (version !== generation || disposed) return;
        if (!cameraWidget) {
          cameraWidget = doc.createElement('section');
          cameraWidget.className = 'frost-cc-panel frost-camera-preview';
          const title = doc.createElement('h2');
          title.className = 'frost-cc-title';
          title.textContent = 'Camera vision';
          const notice = doc.createElement('p');
          notice.textContent = assistantText('Local live preview. Frost receives a snapshot only when you ask. Closing this widget stops the camera.');
          const off = button('Stop camera', 'Stop camera vision');
          off.addEventListener('click', () => { stopCamera(); report('Camera stopped.'); });
          cameraVideo = preview(stream, true);
          cameraVideo.className = 'frost-camera-video';
          cameraWidget.append(title, cameraVideo, notice, off);
        } else {
          cameraVideo.srcObject = stream;
        }
        if (version !== generation || disposed) return;
        if (!cameraRegistration) cameraRegistration = registerWidget(cameraWidget);
        if (!cameraRegistration.show()) throw new Error('Camera widget is unavailable. Wait for widget settings and retry.');
        camera = stream;
        const activeCamera = camera;
        activeCamera.getVideoTracks()[0].addEventListener('ended', () => {
          if (camera === activeCamera) stopCamera();
        }, { once: true });
        await cameraVideo.play();
        if (version !== generation || disposed || camera !== stream) return;
        stream = null;
        report('Camera active. Snapshots are sent only with your questions.');
      } catch (error) {
        if (camera === stream) stopCamera();
        if (version === generation && !disposed) {
          report(error.name === 'NotAllowedError' ? 'Camera access denied. Enable it in your browser site permissions.' : error.message);
        }
      } finally {
        if (stream) {
          stopTracks(stream);
          if (cameraVideo?.srcObject === stream) cameraVideo.srcObject = null;
        }
        pending = false;
        render();
      }
    }
    async function requestPermissions() {
      if (!win.navigator.mediaDevices?.getUserMedia || disposed || permissionAsked || permissionPending) return;
      permissionPending = true;
      const version = generation;
      let stream;
      try {
        const response = await win.fetch('/api/auth/check', { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw new Error(assistantText('Sign in before granting Frost camera access.'));
        if ((await response.json()).authenticated !== true || version !== generation || disposed) return;
        const permissions = win.navigator.permissions;
        const state = async name => {
          if (!permissions) return 'prompt';
          try { return (await permissions.query({ name })).state; }
          catch { return 'prompt'; }
        };
        const [cameraState, micState] = await Promise.all([state('camera'), state('microphone')]);
        if (cameraState !== 'prompt' || disposed || version !== generation) return;
        permissionAsked = true;
        stream = await win.navigator.mediaDevices.getUserMedia({
          video: true, audio: micState === 'prompt',
        });
        if (disposed || version !== generation) return;
        report('Camera permission granted. Use + > Share camera to start the local preview. Location permission is separate in browsers.');
      } catch (error) {
        report('Camera permission was not granted: ' + error.message + '. You can retry with + > Share camera; voice remains separate.');
      } finally {
        if (stream) stopTracks(stream);
        permissionPending = false;
      }
    }
    screenButton.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
    });
    cameraButton.addEventListener('click', () => { void startCamera(); });
    add.addEventListener('click', () => { void addScreen(); });
    stop.addEventListener('click', () => { for (const source of [...screens]) removeScreen(source); report('Screen sharing stopped.'); });
    close.addEventListener('click', () => dialog.close());
    const observer = new win.MutationObserver(() => {
      if (camera && !cameraWidget.isConnected) { stopCamera(); report('Camera stopped when its widget closed.'); }
      if (!panel.isConnected) dispose();
    });
    observer.observe(doc.body, { childList: true, subtree: true });
    win.addEventListener('pagehide', stopAll);
    function dispose() {
      if (disposed) return;
      disposed = true;
      stopAll();
      observer.disconnect();
      dialog.remove();
      controls.remove();
      win.removeEventListener('pagehide', stopAll);
    }
    render();
    return {
      element: controls, requestPermissions, stopAll, dispose,
      active: () => Boolean(camera || screens.length),
      snapshots: () => {
        if (pending) throw new Error('A capture source is still opening. Wait before asking.');
        return [...screens.map(source => frame(source.video, 'screen-' + source.id + '.jpg', doc)),
          ...(camera ? [frame(cameraVideo, 'camera.jpg', doc)] : [])];
      },
    };
  }
  return { mount, frame, MAX_SCREENS, MAX_FRAME_BYTES };
}));
