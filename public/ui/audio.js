/**
 * Athena Design System — Audio Engine
 *
 * Shared background music player with Web Audio analyser.
 * The main site uses the analyser for WebGL reactivity;
 * the admin panel uses the player for ambient music.
 *
 * Usage:
 *   <script src="/ui/audio.js"></script>
 *   var player = SNFXAudio.init({
 *     volume:    0.4,
 *     loop:      true,
 *     autoplay:  false,
 *     songListUrl: '/api/songs'
 *   });
 *
 *   player.play();
 *   player.pause();
 *   player.toggle();
 *   player.setSong('filename.mp3');
 *   player.next();
 *
 *   // Analyser data (for WebGL scenes):
 *   player.analyser.bass   // 0..1
 *   player.analyser.mid    // 0..1
 *   player.analyser.high   // 0..1
 *   player.analyser.energy // 0..1
 */
(function () {
  'use strict';

  function init(opts) {
    opts = opts || {};
    var volume      = opts.volume      != null ? opts.volume : 0.4;
    var loop        = opts.loop        != null ? opts.loop : true;
    var autoplay    = opts.autoplay    != null ? opts.autoplay : false;
    var songListUrl = opts.songListUrl || '/api/songs';
    var audioEl     = opts.audioEl     || null;
    var onPlay      = opts.onPlay      || null;
    var onPause     = opts.onPause     || null;
    var onSongChange = opts.onSongChange || null;

    // Create audio element if not provided
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.preload = 'auto';
    }
    audioEl.volume = volume;
    audioEl.loop = false; // We handle looping manually via next()

    var songs       = [];
    var currentSong = '';
    var isPlaying   = false;
    var songsLoaded = false;
    var _unlockRegistered = false;

    // ---- Web Audio Analyser ----
    var analyser = {
      bass: 0, mid: 0, high: 0, energy: 0, isPlaying: false,
      _ctx: null, _analyser: null, _source: null, _freqData: null, _connected: false,
      connect: function () {
        if (this._connected) return;
        try {
          this._ctx = new (window.AudioContext || window.webkitAudioContext)();
          this._analyser = this._ctx.createAnalyser();
          this._analyser.fftSize = 256;
          this._analyser.smoothingTimeConstant = 0.8;
          this._source = this._ctx.createMediaElementSource(audioEl);
          this._source.connect(this._analyser);
          this._analyser.connect(this._ctx.destination);
          this._freqData = new Uint8Array(this._analyser.frequencyBinCount);
          this._connected = true;
        } catch (e) { console.warn('[SNFXAudio] Analyser init failed:', e); }
      },
      update: function () {
        if (!this._connected || !this._analyser) return;
        this._analyser.getByteFrequencyData(this._freqData);
        var bins = this._freqData.length;
        var bassSum = 0, midSum = 0, highSum = 0;
        for (var i = 0; i < 10; i++) bassSum += this._freqData[i];
        for (var i = 10; i < 50; i++) midSum += this._freqData[i];
        for (var i = 50; i < bins; i++) highSum += this._freqData[i];
        this.bass   = bassSum / (10 * 255);
        this.mid    = midSum  / (40 * 255);
        this.high   = highSum / (78 * 255);
        this.energy = (this.bass * 0.5 + this.mid * 0.3 + this.high * 0.2);
      },
      resume: function () {
        if (this._ctx && this._ctx.state === 'suspended') this._ctx.resume();
      }
    };

    // Wire audio element events
    audioEl.addEventListener('play', function () {
      isPlaying = true;
      analyser.connect();
      analyser.resume();
      analyser.isPlaying = true;
      if (onPlay) onPlay();
    });
    audioEl.addEventListener('pause', function () {
      isPlaying = false;
      analyser.isPlaying = false;
      if (onPause) onPause();
    });
    audioEl.addEventListener('ended', function () {
      isPlaying = false;
      analyser.isPlaying = false;
      // Auto-advance to next song
      nextSong();
    });

    function loadSongs() {
      return fetch(songListUrl)
        .then(function (r) { return r.json(); })
        .then(function (list) {
          songs = list;
          songsLoaded = true;
          return list;
        })
        .catch(function () { songs = []; songsLoaded = true; return []; });
    }

    function setSong(filename) {
      currentSong = filename;
      audioEl.src = '/audio/' + encodeURIComponent(filename);
      audioEl.load();
      if (onSongChange) onSongChange(filename);
    }

    function setSongs(list) {
      if (!Array.isArray(list) || list.some(function (song) { return typeof song !== 'string' || !song; })) {
        throw new TypeError('Music catalogue must contain song filenames');
      }
      songs = list.slice();
      songsLoaded = true;
      if (currentSong && songs.indexOf(currentSong) === -1) {
        pause();
        currentSong = '';
        audioEl.removeAttribute('src');
        audioEl.load();
        if (onSongChange) onSongChange('');
      }
      return songs;
    }

    function play() {
      return audioEl.play()
        .then(function () { isPlaying = true; })
        .catch(function () {
          // Autoplay blocked — register unlock
          _registerUnlock();
        });
    }

    function pause() {
      audioEl.pause();
      isPlaying = false;
    }

    function toggle() {
      if (audioEl.paused) { play(); } else { pause(); }
    }

    function nextSong() {
      if (songs.length === 0) return;
      var idx = songs.indexOf(currentSong);
      var next = songs[(idx + 1) % songs.length];
      setSong(next);
      play();
    }

    function randomSong() {
      if (songs.length === 0) return '';
      return songs[Math.floor(Math.random() * songs.length)];
    }

    // Autoplay unlock: retry on first user interaction
    function _registerUnlock() {
      if (_unlockRegistered) return;
      _unlockRegistered = true;
      var events = ['click', 'keydown', 'touchstart', 'scroll'];
      function unlock() {
        if (isPlaying) return;
        audioEl.play().then(function () {
          isPlaying = true;
          events.forEach(function (ev) { document.removeEventListener(ev, unlock); });
        }).catch(function () {});
      }
      events.forEach(function (ev) {
        document.addEventListener(ev, unlock, { passive: true });
      });
    }

    // Public API
    var api = {
      audioEl:    audioEl,
      analyser:   analyser,
      loadSongs:  loadSongs,
      setSong:    setSong,
      setSongs:   setSongs,
      play:       play,
      pause:      pause,
      toggle:     toggle,
      next:       nextSong,
      randomSong: randomSong,
      getSongs:   function () { return songs; },
      getCurrentSong: function () { return currentSong; },
      get isPlaying() { return isPlaying; },
    };

    // If autoplay requested, load songs and start
    if (autoplay) {
      loadSongs().then(function (list) {
        if (list.length > 0) {
          setSong(randomSong());
          play();
        }
      });
    }

    return api;
  }

  window.SNFXAudio = { init: init };
})();
