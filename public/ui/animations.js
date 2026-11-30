// Shared front-page and Admin controls, including the front-page effects renderer.
(function () {
  'use strict';
  const host = document.currentScript.closest('.snfx-nav-controls');
  if (host) {
    host.innerHTML = `
      <button id="themeSelectorToggle" class="theme-toggle" type="button" popovertarget="homeThemeSelector" aria-controls="homeThemeSelector" aria-expanded="false" aria-label="Theme & Visuals" title="Theme & Visuals">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><path d="M12 3v3m9 6h-3m-6 9v-3m-9-6h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1"/>
        </svg>
      </button>
      <button id="jellyToggle" class="jelly-toggle active" aria-label="Toggle jellyfish" title="Toggle jellyfish">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M12 3c-3 0-6 2.5-6 6 0 2 1 3.5 2 4.5l-1 7M12 3c3 0 6 2.5 6 6 0 2-1 3.5-2 4.5l1 7M12 3c-1.5 0-3 1.5-3 4s1 4 1.5 5l-.5 6M12 3c1.5 0 3 1.5 3 4s-1 4-1.5 5l.5 6"/>
        </svg>
      </button>
      <button id="bubbleToggle" class="bubble-toggle" aria-label="Toggle bubbles" title="Toggle bubbles">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5">
          <circle cx="12" cy="8" r="5"/>
          <circle cx="6" cy="17" r="3"/>
          <circle cx="17" cy="15" r="2.5"/>
        </svg>
      </button>
      <button id="snowToggle" class="snow-toggle" aria-label="Toggle snowflakes" title="Toggle snowflakes">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93L4.93 19.07"/>
          <path d="M12 5l-1.5 1.5M12 5l1.5 1.5M12 19l-1.5-1.5M12 19l1.5-1.5M5 12l1.5-1.5M5 12l1.5 1.5M19 12l-1.5-1.5M19 12l-1.5 1.5"/>
        </svg>
      </button>
      <button id="codeRainToggle" class="code-rain-toggle" type="button" aria-label="Toggle Code Rain" aria-pressed="false" title="Toggle Code Rain">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="M8 5 3 10l5 5m8-10 5 5-5 5M13 3l-2 14M5 19v2m7-1v2m7-4v3"/>
        </svg>
      </button>
      <div class="music-wrapper">
        <div id="songSelector" class="song-selector">
          <div class="song-selector-header">Now Playing</div>
          <div id="songList" class="song-list"></div>
        </div>
        <button id="musicToggle" class="music-toggle" aria-label="Toggle music" title="Play / Pause music">
          <svg class="music-icon music-icon--play" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2">
            <polygon points="5,3 19,12 5,21"></polygon>
          </svg>
          <svg class="music-icon music-icon--pause" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="6" y="4" width="4" height="16"></rect>
            <rect x="14" y="4" width="4" height="16"></rect>
          </svg>
          <span class="music-bars">
            <span class="bar"></span><span class="bar"></span><span class="bar"></span><span class="bar"></span>
          </span>
        </button>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', `
  <div id="homeThemeSelector" class="home-theme-selector" popover aria-label="Theme & Visuals">
    <button class="home-theme-close" type="button" popovertarget="homeThemeSelector" popovertargetaction="hide" aria-label="Close Theme & Visuals">&times;</button>
    <div id="homeThemeSelectorContent"></div>
  </div>
  <audio id="bgMusic" preload="none"></audio>
    `);
  }

  let initialized = false;
  window.SNFXNavigation = { init };
  function init(defaults) {
    if (initialized) return;
    initialized = true;
    let featureDefaults;
    const defaultsReady = Promise.resolve(defaults).then(value => {
      featureDefaults = { jellyfish: true, bubbles: false, snowflakes: false,
        coderain: false, theme: 'dark', music: 'off', ...value };
      localStorage.setItem('snfx-theme-default', featureDefaults.theme);
      window.snfxTheme = window.SNFXTheme.init({
        storageKey: 'snfx-theme',
        attribute: 'data-theme',
        defaultTheme: featureDefaults.theme,
      });
    });
    defaultsReady.then(() => {
      if (window.SNFXCodeRain) window.SNFXCodeRain.init({
        button: document.getElementById('codeRainToggle'),
        defaultEnabled: featureDefaults.coderain === true,
      });
    });

    // ---- AUDIO ANALYSER (bridge to shared SNFXAudio for scene.js compatibility) ----
    // scene.js reads window.snfxAudio.{bass,mid,high,energy,isPlaying,update()}
    // SNFXAudio.init() creates the shared player; we expose its analyser here.
    const _audioPlayer = window.SNFXAudio ? SNFXAudio.init({
      audioEl: document.getElementById('bgMusic'),
      volume: 0.4,
      loop: false,
      autoplay: false,
      songListUrl: '/api/songs',
    }) : null;

    // Backward-compat bridge for scene.js
    window.snfxAudio = _audioPlayer ? _audioPlayer.analyser : {
      bass: 0, mid: 0, high: 0, energy: 0, isPlaying: false,
      connect: function(){}, update: function(){}, resume: function(){}
    };

    // ---- MUSIC PLAYER (autoplay + song selector) ----
    const musicToggle = document.getElementById('musicToggle');
    const bgMusic = document.getElementById('bgMusic');
    const songSelector = document.getElementById('songSelector');
    const songList = document.getElementById('songList');

    if (musicToggle && bgMusic && songSelector && songList) {
      bgMusic.volume = 0.4;
      let songs = [];
      let currentSong = '';
      let selectorOpen = false;

      // Audio analyser is now managed by the shared SNFXAudio module
      // (connects automatically on first play via the audioEl events)

      function formatSongName(filename) {
        if (window.SNFXMusicTracks) return window.SNFXMusicTracks.title(filename);
        return filename
          .replace(/\.mp3$/i, '')
          .replace(/_/g, ' ')
          .replace(/\s+-\s+/g, ' – ')
          .replace(/\s+/g, ' ')
          .trim();
      }

      function renderSongList() {
        songList.replaceChildren(...songs.map(song => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'song-item' + (song === currentSong ? ' active' : '');
          button.dataset.song = song;
          const icon = document.createElement('span');
          icon.className = 'song-item-icon';
          icon.textContent = song === currentSong ? '♫' : '♪';
          const title = document.createElement('span');
          title.className = 'song-item-name';
          title.textContent = formatSongName(song);
          button.append(icon, title);
          return button;
        }));
      }

      function playSong(filename, origin = 'selection') {
        currentSong = filename;
        bgMusic.src = '/audio/' + encodeURIComponent(filename);
        bgMusic.load();
        startMusic(origin);
        renderSongList();
      }

      let musicDefaultEnabled = false;
      let musicDefaultSong = null; // null = random, string = specific filename
      // The logged-in music setting. Off (false) is the default and means music is
      // suppressed once the visitor authenticates.
      let musicLoggedInEnabled = false;
      // True while a logged-in session is suppressing music. Kept separate from
      // musicDefaultEnabled so logging out restores the anonymous behaviour the
      // `music` setting describes, rather than permanently clearing it.
      let musicAuthSuppressed = false;

      let musicUnlockRegistered = false;
      function registerMusicUnlock() {
        if (musicUnlockRegistered) return;
        musicUnlockRegistered = true;
        const events = ['click', 'keydown', 'touchstart', 'scroll'];
        function unlock() {
          if (!musicDefaultEnabled || musicAuthSuppressed || !songSourceReady) return;
          startMusic('default').then((started) => {
            if (!started) return;
            events.forEach((eventName) => document.removeEventListener(eventName, unlock));
          });
        }
        events.forEach((eventName) => {
          document.addEventListener(eventName, unlock, { passive: true });
        });
      }

      function startMusic(origin) {
        if (!['default', 'toggle', 'selection', 'ended'].includes(origin) || !songSourceReady) {
          return Promise.resolve(false);
        }
        if (origin === 'default' && (!musicDefaultEnabled || musicAuthSuppressed)) {
          return Promise.resolve(false);
        }
        return bgMusic.play().then(() => {
          musicToggle.classList.add('playing');
          return true;
        }).catch(() => {
          if (origin === 'default') registerMusicUnlock();
          return false;
        });
      }

      // Apply server music default
      defaultsReady.then(() => {
        // Backward compat: boolean true → 'random', false → 'off'
        let musicSetting = featureDefaults.music;
        if (musicSetting === true) musicSetting = 'random';
        else if (musicSetting === false) musicSetting = 'off';

        musicDefaultEnabled = musicSetting !== 'off';

        // Separate setting, separate meaning: this one governs logged-in visitors
        // only. Anything other than an explicit true reads as off, so a missing
        // key gives the documented default rather than inheriting `music`.
        musicLoggedInEnabled = featureDefaults.musicLoggedIn === true;

        if (musicSetting !== 'off' && musicSetting !== 'random') {
          musicDefaultSong = musicSetting; // specific song filename
        }
      });

      // What a change in login state should do to the music.
      //
      // showAuthState() dispatches `snfx-auth` on every auth refresh, not only at
      // the moment of login: queueAuthRefresh() runs on initial load and again on
      // every `snfx-content-ready`. A listener that paused whenever it saw
      // `authenticated: true` would therefore re-pause music a logged-in user had
      // deliberately started, every time content re-rendered, and the player would
      // look broken. Only the TRANSITION into the authenticated state suppresses.
      //
      // When the logged-in setting is on this returns 'none' for every combination
      // of inputs. That is the whole contract of the control: it is a pure
      // suppressor, and when it is on it must leave the behaviour the existing
      // `music` setting produces exactly as it was.
      function musicAuthDecision(prevAuthed, nextAuthed, loggedInEnabled) {
        if (loggedInEnabled) return 'none';
        if (nextAuthed && !prevAuthed) return 'suppress';
        if (prevAuthed && !nextAuthed) return 'release';
        return 'none';
      }

      let musicPrevAuthed = false;
      document.addEventListener('snfx-auth', (e) => {
        const authed = !!(e && e.detail && e.detail.authenticated);
        const prevAuthed = musicPrevAuthed;
        // Recorded synchronously: the action below waits on defaultsReady, and a
        // second event must compare against this event's state, not a stale one.
        musicPrevAuthed = authed;
        // `snfx-auth` can fire before /api/settings/public resolves, which would
        // read musicLoggedInEnabled while it still held its pre-fetch default.
        defaultsReady.then(() => {
          const action = musicAuthDecision(prevAuthed, authed, musicLoggedInEnabled);
          if (action === 'suppress') {
            // Set before pausing: the unlock listeners retry play() on the next
            // click/keydown/scroll and would otherwise restart what we just paused.
            musicAuthSuppressed = true;
            if (!bgMusic.paused) bgMusic.pause();
            musicToggle.classList.remove('playing');
          } else if (action === 'release') {
            musicAuthSuppressed = false;
          }
        });
      });

      // Load song list
      let songSourceReady = false;
      let catalogueUpdated = false;
      window.addEventListener('snfx:music-catalogue', event => {
        catalogueUpdated = true;
        songs = event.detail;
        if (!songs.includes(currentSong)) {
          bgMusic.pause();
          musicToggle.classList.remove('playing');
          currentSong = songs[0] || '';
          songSourceReady = !!currentSong;
          if (currentSong) bgMusic.src = '/audio/' + encodeURIComponent(currentSong);
          else bgMusic.removeAttribute('src');
          bgMusic.load();
        }
        renderSongList();
      });
      fetch('/api/songs')
        .then(r => {
          if (!r.ok) throw new Error('Music catalogue HTTP ' + r.status);
          return r.json();
        })
        .then(list => {
          if (catalogueUpdated) return;
          songs = list;
          if (songs.length > 0) {
            defaultsReady.then(() => {
              if (musicDefaultSong && songs.includes(musicDefaultSong)) {
                currentSong = musicDefaultSong;
              } else {
                currentSong = songs[Math.floor(Math.random() * songs.length)];
              }
              bgMusic.src = '/audio/' + encodeURIComponent(currentSong);
              songSourceReady = true;
              renderSongList();
              startMusic('default');
            });
          } else {
            renderSongList();
          }
        })
        .catch(error => {
          musicToggle.title = 'Music unavailable: ' + error.message;
          console.warn('[Navigation] Music catalogue unavailable:', error);
        });

      // Song selection
      songList.addEventListener('click', (e) => {
        const item = e.target.closest('.song-item');
        if (!item) return;
        const song = item.dataset.song;
        if (song && song !== currentSong) {
          playSong(song);
        }
        // Close selector after pick
        selectorOpen = false;
        songSelector.classList.remove('open');
      });

      // Toggle selector on right-click or long press, play/pause on normal click
      let longPressTimer = null;
      let didLongPress = false;

      musicToggle.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        selectorOpen = !selectorOpen;
        songSelector.classList.toggle('open', selectorOpen);
      });

      musicToggle.addEventListener('pointerdown', () => {
        didLongPress = false;
        clearTimeout(longPressTimer);
        longPressTimer = setTimeout(() => {
          didLongPress = true;
          selectorOpen = !selectorOpen;
          songSelector.classList.toggle('open', selectorOpen);
        }, 500);
      });

      ['pointerup', 'pointercancel', 'pointerleave'].forEach(eventName => {
        musicToggle.addEventListener(eventName, () => clearTimeout(longPressTimer));
      });

      musicToggle.addEventListener('click', (e) => {
        if (didLongPress) { didLongPress = false; return; }
        // If selector is open, close it
        if (selectorOpen) {
          selectorOpen = false;
          songSelector.classList.remove('open');
          return;
        }
        // Toggle play/pause
        if (bgMusic.paused) {
          startMusic('toggle');
        } else {
          bgMusic.pause();
          musicToggle.classList.remove('playing');
        }
      });

      // Close selector when clicking outside
      document.addEventListener('click', (e) => {
        if (selectorOpen && !e.target.closest('.music-wrapper')) {
          selectorOpen = false;
          songSelector.classList.remove('open');
        }
      });

      // Auto-play next song when current ends
      bgMusic.addEventListener('ended', () => {
        if (!songs.length) return;
        const idx = songs.indexOf(currentSong);
        const next = songs[(idx + 1) % songs.length];
        playSong(next, 'ended');
      });
    }


    // ---- JELLYFISH (3D — rendered in WebGL scene via scene.js) ----
    (function initJellyfish() {
      const canvas = document.createElement('canvas');
      canvas.id = 'jellyfish-canvas';
      canvas.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:1;pointer-events:none;';
      document.body.appendChild(canvas);
      const ctx = canvas.getContext('2d');
      let w, h;

      function resize() {
        w = canvas.width = window.innerWidth;
        h = canvas.height = window.innerHeight;
      }
      resize();
      window.addEventListener('resize', resize);

      // No 2D jellyfish — they live in the 3D scene now.
      // This canvas is kept for bubbles and snowflakes only.

      let lastTime = performance.now();
      let jellyEnabled = true;

      // Toggle button
      const toggleBtn = document.getElementById('jellyToggle');

      // Apply server defaults (localStorage overrides)
      defaultsReady.then(() => {
        if (localStorage.getItem('snfx-jelly') !== null) {
          jellyEnabled = localStorage.getItem('snfx-jelly') === 'true';
        } else {
          jellyEnabled = featureDefaults.jellyfish;
        }
        if (toggleBtn) toggleBtn.classList.toggle('active', jellyEnabled);
        // Tell the 3D scene
        window.dispatchEvent(new CustomEvent('snfx-jellyfish-toggle', { detail: jellyEnabled }));
      });

      if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
          jellyEnabled = !jellyEnabled;
          toggleBtn.classList.toggle('active', jellyEnabled);
          localStorage.setItem('snfx-jelly', jellyEnabled);
          window.dispatchEvent(new CustomEvent('snfx-jellyfish-toggle', { detail: jellyEnabled }));
        });
      }

      function animateJellyfish() {
        const now = performance.now();
        const dt = Math.min((now - lastTime) * 0.001, 0.05);
        lastTime = now;
        const time = now * 0.001;

        ctx.clearRect(0, 0, w, h);

        if (bubblesEnabled) {
          for (const b of bubbles) {
            b.update(dt, time);
            b.draw(ctx, time);
          }
        }

        if (snowEnabled) {
          for (const s of snowflakes) {
            s.update(dt, time);
            s.draw(ctx);
          }
        }

        requestAnimationFrame(animateJellyfish);
      }

      // ---- Soap Bubbles ----
      // Track mouse for bubble popping
      let mouseX = -9999, mouseY = -9999;
      document.addEventListener('mousemove', (e) => {
        mouseX = e.clientX;
        mouseY = e.clientY;
      });

      class SoapBubble {
        constructor() {
          this.popping = false;
          this.popProgress = 0;
          this.popParticles = [];
          this.reset(true);
        }

        reset(initial) {
          // Spawn in left/right margins like jellyfish
          const margin = w * 0.35;
          this.x = Math.random() < 0.5
            ? Math.random() * margin
            : w - Math.random() * margin;
          this.y = initial ? Math.random() * h : h + 20 + Math.random() * 100;
          this.r = 8 + Math.random() * 28;
          this.speed = 15 + Math.random() * 30;
          this.wobbleAmp = 20 + Math.random() * 40;
          this.wobbleSpeed = 0.3 + Math.random() * 0.6;
          this.phase = Math.random() * Math.PI * 2;
          this.hueBase = Math.random() * 360;
          this.hueShift = 60 + Math.random() * 80;
          this.life = 1;
          this.popY = -this.r * 2 - Math.random() * 200;
          this.popping = false;
          this.popProgress = 0;
          this.popParticles = [];
        }

        pop() {
          if (this.popping) return;
          this.popping = true;
          this.popProgress = 0;
          // Create pop fragments — tiny droplets flying outward
          const count = 8 + Math.floor(Math.random() * 6);
          this.popParticles = [];
          for (let i = 0; i < count; i++) {
            const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
            const speed = 40 + Math.random() * 80;
            this.popParticles.push({
              x: this.x + Math.cos(angle) * this.r * 0.9,
              y: this.y + Math.sin(angle) * this.r * 0.9,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed - 20,
              size: 1 + Math.random() * 2.5,
              alpha: 0.4 + Math.random() * 0.3,
              hue: (this.hueBase + Math.random() * 120) % 360,
            });
          }
        }

        update(dt, time) {
          if (this.popping) {
            this.popProgress += dt * 3.5;
            for (const p of this.popParticles) {
              p.x += p.vx * dt;
              p.y += p.vy * dt;
              p.vy += 120 * dt; // gravity
              p.alpha *= 0.94;
            }
            if (this.popProgress >= 1) this.reset(false);
            return;
          }

          this.y -= this.speed * dt;
          this.x += Math.sin(time * this.wobbleSpeed + this.phase) * this.wobbleAmp * dt;

          // Push away from center
          const centerX = w / 2;
          const exclusionHalf = w * 0.15;
          const distFromCenter = this.x - centerX;
          if (Math.abs(distFromCenter) < exclusionHalf) {
            this.x += (distFromCenter < 0 ? -1.2 : 1.2);
          }

          // Check mouse proximity for popping
          const dx = mouseX - this.x;
          const dy = mouseY - this.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < this.r + 4) {
            this.pop();
            return;
          }

          if (this.y < this.popY) this.reset(false);
        }

        draw(ctx, time) {
          if (this.popping) {
            // Draw pop fragments
            for (const p of this.popParticles) {
              if (p.alpha < 0.02) continue;
              ctx.save();
              ctx.globalAlpha = p.alpha;
              ctx.beginPath();
              ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
              ctx.fillStyle = `hsla(${p.hue}, 70%, 80%, 1)`;
              ctx.fill();
              ctx.restore();
            }
            // Expanding ring
            const ringAlpha = Math.max(0, 0.25 * (1 - this.popProgress));
            if (ringAlpha > 0.01) {
              ctx.save();
              ctx.globalAlpha = ringAlpha;
              ctx.beginPath();
              ctx.arc(this.x, this.y, this.r * (1 + this.popProgress * 1.5), 0, Math.PI * 2);
              ctx.strokeStyle = `hsla(${this.hueBase}, 60%, 75%, 1)`;
              ctx.lineWidth = 0.5;
              ctx.stroke();
              ctx.restore();
            }
            return;
          }

          const { x, y, r } = this;
          if (y > h + r || y < -r * 3) return;

          ctx.save();

          // Iridescent rainbow gradient rotating over time
          const angle = time * 0.5 + this.phase;
          const hue1 = (this.hueBase + Math.sin(angle) * this.hueShift) % 360;
          const hue2 = (hue1 + 120) % 360;
          const hue3 = (hue1 + 240) % 360;

          // Main bubble ring
          const grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
          grad.addColorStop(0, `hsla(${hue1}, 70%, 85%, 0.01)`);
          grad.addColorStop(0.5, `hsla(${hue2}, 60%, 75%, 0.04)`);
          grad.addColorStop(0.75, `hsla(${hue3}, 65%, 70%, 0.08)`);
          grad.addColorStop(0.9, `hsla(${hue1}, 80%, 80%, 0.12)`);
          grad.addColorStop(1, `hsla(${hue2}, 50%, 60%, 0.02)`);

          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = grad;
          ctx.fill();

          // Thin iridescent rim
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.strokeStyle = `hsla(${hue3}, 60%, 75%, 0.15)`;
          ctx.lineWidth = 0.8;
          ctx.stroke();

          // Specular highlight (top-left)
          const hlGrad = ctx.createRadialGradient(
            x - r * 0.35, y - r * 0.35, 0,
            x - r * 0.35, y - r * 0.35, r * 0.4
          );
          hlGrad.addColorStop(0, 'rgba(255, 255, 255, 0.35)');
          hlGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.08)');
          hlGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.beginPath();
          ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.4, 0, Math.PI * 2);
          ctx.fillStyle = hlGrad;
          ctx.fill();

          // Secondary smaller highlight (bottom-right)
          const hl2Grad = ctx.createRadialGradient(
            x + r * 0.25, y + r * 0.3, 0,
            x + r * 0.25, y + r * 0.3, r * 0.2
          );
          hl2Grad.addColorStop(0, 'rgba(255, 255, 255, 0.15)');
          hl2Grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.beginPath();
          ctx.arc(x + r * 0.25, y + r * 0.3, r * 0.2, 0, Math.PI * 2);
          ctx.fillStyle = hl2Grad;
          ctx.fill();

          ctx.restore();
        }
      }

      const bubbles = [];
      const bubbleCount = window.innerWidth > 768 ? 15 : 6;
      for (let i = 0; i < bubbleCount; i++) {
        bubbles.push(new SoapBubble());
      }

      let bubblesEnabled = false;

      // Bubble toggle
      const bubbleBtn = document.getElementById('bubbleToggle');

      // Apply server defaults (always reset on refresh)
      defaultsReady.then(() => {
        bubblesEnabled = featureDefaults.bubbles;
        if (bubbleBtn) bubbleBtn.classList.toggle('active', bubblesEnabled);
      });

      if (bubbleBtn) {
        bubbleBtn.addEventListener('click', () => {
          bubblesEnabled = !bubblesEnabled;
          bubbleBtn.classList.toggle('active', bubblesEnabled);
        });
      }

      // ---- 3D Glass Snowflakes (Cached) ----
      // Pre-render snowflakes to offscreen canvases for performance
      class Snowflake {
        constructor() {
          this.type = Math.floor(Math.random() * 4);
          this.reset(true);
          this._buildCache();
        }

        reset(initial) {
          this.x = Math.random() * w;
          this.y = initial ? Math.random() * h : -40 - Math.random() * 120;
          this.size = 10 + Math.random() * 18;
          this.fallSpeed = 18 + Math.random() * 30;
          this.rotAngle = Math.random() * Math.PI * 2;
          this.rotSpeed = (Math.random() - 0.5) * 1.2;
          this.tiltX = Math.random() * Math.PI * 2;
          this.tiltY = Math.random() * Math.PI * 2;
          this.tiltSpeedX = (Math.random() - 0.5) * 0.6;
          this.tiltSpeedY = (Math.random() - 0.5) * 0.5;
          this.depth = Math.random();
          this.windPhase = Math.random() * Math.PI * 2;
          this.windAmp = 20 + Math.random() * 40;
          this.windFreq = 0.15 + Math.random() * 0.3;
          this.gustSensitivity = 0.4 + Math.random() * 0.6;
          this.alpha = 0.3 + Math.random() * 0.4;
        }

        _buildCache() {
          // Pre-render the snowflake crystal to an offscreen canvas
          const pad = 4;
          const s = Math.ceil(this.size * 2.5) + pad * 2;
          const osc = document.createElement('canvas');
          osc.width = s;
          osc.height = s;
          const c = osc.getContext('2d');
          const cx = s / 2;
          const cy = s / 2;
          const arms = 6;
          const armLen = this.size * (0.75 + Math.random() * 0.25);
          const branchAngle = 0.4 + Math.random() * 0.3;
          const hasCenterPlate = this.type === 1 || Math.random() > 0.5;
          const branchDepth = this.type === 2 ? 2 : 1;

          c.translate(cx, cy);
          c.lineCap = 'round';
          c.lineJoin = 'round';

          // Soft glow behind
          const glow = c.createRadialGradient(0, 0, 0, 0, 0, this.size * 1.2);
          glow.addColorStop(0, 'rgba(200, 235, 255, 0.12)');
          glow.addColorStop(0.5, 'rgba(180, 220, 255, 0.04)');
          glow.addColorStop(1, 'rgba(150, 200, 255, 0)');
          c.fillStyle = glow;
          c.beginPath();
          c.arc(0, 0, this.size * 1.2, 0, Math.PI * 2);
          c.fill();

          // Center plate
          if (hasCenterPlate) {
            const plateR = this.size * 0.18;
            c.beginPath();
            for (let i = 0; i < 6; i++) {
              const a = (Math.PI * 2 / 6) * i - Math.PI / 6;
              const px = Math.cos(a) * plateR;
              const py = Math.sin(a) * plateR;
              i === 0 ? c.moveTo(px, py) : c.lineTo(px, py);
            }
            c.closePath();
            const pg = c.createRadialGradient(0, 0, 0, 0, 0, plateR);
            pg.addColorStop(0, 'rgba(240, 250, 255, 0.35)');
            pg.addColorStop(1, 'rgba(200, 230, 255, 0.1)');
            c.fillStyle = pg;
            c.fill();
            c.strokeStyle = 'rgba(220, 240, 255, 0.5)';
            c.lineWidth = 0.5;
            c.stroke();
          }

          // Arms with branches
          for (let i = 0; i < arms; i++) {
            const angle = (Math.PI * 2 / arms) * i;
            const lenMult = 0.9 + Math.random() * 0.2;
            const thisLen = armLen * lenMult;
            const lineW = Math.max(0.5, this.size * 0.05);

            c.save();
            c.rotate(angle);

            // Main arm
            c.strokeStyle = 'rgba(220, 240, 255, 0.85)';
            c.lineWidth = lineW;
            c.beginPath();
            c.moveTo(hasCenterPlate ? this.size * 0.14 : 0, 0);
            c.lineTo(thisLen, 0);
            c.stroke();

            // Branches
            const branchCount = this.type === 2 ? 3 : 2;
            for (let d = 1; d <= branchCount; d++) {
              const t = 0.3 + 0.5 * d / branchCount;
              const bPos = thisLen * t;
              const bLen = thisLen * (0.35 - 0.06 * d);
              c.lineWidth = Math.max(0.3, lineW * 0.7);
              c.strokeStyle = 'rgba(220, 240, 255, 0.65)';
              c.beginPath();
              c.moveTo(bPos, 0);
              c.lineTo(bPos + Math.cos(branchAngle) * bLen, Math.sin(branchAngle) * bLen);
              c.stroke();
              c.beginPath();
              c.moveTo(bPos, 0);
              c.lineTo(bPos + Math.cos(-branchAngle) * bLen, Math.sin(-branchAngle) * bLen);
              c.stroke();

              // Sub-branches for fern types
              if (branchDepth > 1 && bLen > 4) {
                const subLen = bLen * 0.45;
                c.lineWidth = Math.max(0.2, lineW * 0.4);
                c.strokeStyle = 'rgba(220, 240, 255, 0.4)';
                const sp = 0.6;
                const sx = bPos + Math.cos(branchAngle) * bLen * sp;
                const sy = Math.sin(branchAngle) * bLen * sp;
                c.beginPath();
                c.moveTo(sx, sy);
                c.lineTo(sx + Math.cos(branchAngle * 1.2) * subLen, sy + Math.sin(branchAngle * 1.2) * subLen);
                c.stroke();
                const sx2 = bPos + Math.cos(-branchAngle) * bLen * sp;
                const sy2 = Math.sin(-branchAngle) * bLen * sp;
                c.beginPath();
                c.moveTo(sx2, sy2);
                c.lineTo(sx2 + Math.cos(-branchAngle * 1.2) * subLen, sy2 + Math.sin(-branchAngle * 1.2) * subLen);
                c.stroke();
              }
            }

            // Arm tip cap for capped column type
            if (this.type === 3) {
              const capSize = this.size * 0.06;
              c.beginPath();
              for (let k = 0; k < 6; k++) {
                const ca = (Math.PI * 2 / 6) * k;
                const cpx = thisLen + Math.cos(ca) * capSize;
                const cpy = Math.sin(ca) * capSize;
                k === 0 ? c.moveTo(cpx, cpy) : c.lineTo(cpx, cpy);
              }
              c.closePath();
              c.strokeStyle = 'rgba(220, 240, 255, 0.5)';
              c.lineWidth = 0.4;
              c.stroke();
            }

            c.restore();
          }

          // Center highlight
          const hl = c.createRadialGradient(-this.size * 0.08, -this.size * 0.08, 0, 0, 0, this.size * 0.25);
          hl.addColorStop(0, 'rgba(255, 255, 255, 0.5)');
          hl.addColorStop(0.5, 'rgba(230, 245, 255, 0.2)');
          hl.addColorStop(1, 'rgba(200, 230, 255, 0)');
          c.fillStyle = hl;
          c.beginPath();
          c.arc(0, 0, this.size * 0.25, 0, Math.PI * 2);
          c.fill();

          this._cache = osc;
          this._cacheSize = s;
        }

        update(dt, time) {
          const gust = Math.sin(time * 0.3) * 30 + Math.sin(time * 0.7) * 15;
          const localWind = Math.sin(time * this.windFreq + this.windPhase) * this.windAmp;
          this.x += (localWind + gust * this.gustSensitivity) * dt;
          this.y += this.fallSpeed * (0.6 + this.depth * 0.4) * dt;
          this.rotAngle += this.rotSpeed * dt;
          this.tiltX += this.tiltSpeedX * dt;
          this.tiltY += this.tiltSpeedY * dt;
          if (this.x < -this.size * 2) this.x = w + this.size * 2;
          if (this.x > w + this.size * 2) this.x = -this.size * 2;
          if (this.y > h + this.size * 2) this.reset(false);
        }

        draw(ctx) {
          if (this.y < -this._cacheSize || this.y > h + this._cacheSize) return;
          const depthScale = 0.5 + this.depth * 0.5;
          const cosX = Math.cos(this.tiltX);
          const cosY = Math.cos(this.tiltY);
          const scaleX = (Math.abs(cosY) * 0.5 + 0.5) * depthScale;
          const scaleY = (Math.abs(cosX) * 0.5 + 0.5) * depthScale;
          const depthAlpha = this.alpha * (0.4 + this.depth * 0.6);

          ctx.save();
          ctx.globalAlpha = depthAlpha;
          ctx.translate(this.x, this.y);
          ctx.rotate(this.rotAngle);
          ctx.scale(scaleX, scaleY);
          ctx.drawImage(this._cache, -this._cacheSize / 2, -this._cacheSize / 2);
          ctx.restore();
        }
      }

      const snowflakes = [];
      const snowCount = window.innerWidth > 768 ? 28 : 10;
      for (let i = 0; i < snowCount; i++) {
        snowflakes.push(new Snowflake());
      }

      let snowEnabled = false;

      // Snow toggle
      const snowBtn = document.getElementById('snowToggle');

      // Apply server defaults (always reset on refresh)
      defaultsReady.then(() => {
        snowEnabled = featureDefaults.snowflakes || false;
        if (snowBtn) snowBtn.classList.toggle('active', snowEnabled);
      });

      if (snowBtn) {
        snowBtn.addEventListener('click', () => {
          snowEnabled = !snowEnabled;
          snowBtn.classList.toggle('active', snowEnabled);
        });
      }

      animateJellyfish();
    })();


  }
})();
