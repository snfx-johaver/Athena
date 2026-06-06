/**
 * SNFX Design System — Animations / Effects
 *
 * Shared ambient effects: snow, bubbles, jellyfish.
 * Both the main site and admin panel use the same engine.
 *
 * Usage:
 *   <script src="/ui/animations.js"></script>
 *   var fx = SNFXEffects.init({
 *     container: document.body,
 *     snow:      { enabled: false, count: 60 },
 *     bubbles:   { enabled: false, interval: 400 },
 *     jellyfish: { enabled: false }
 *   });
 *   fx.toggleSnow();
 *   fx.toggleBubbles();
 *   fx.toggleJellyfish();
 */
(function () {
  'use strict';

  // Respect prefers-reduced-motion
  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Inject keyframes once
  var styleId = 'snfx-effects-keyframes';
  if (!document.getElementById(styleId)) {
    var s = document.createElement('style');
    s.id = styleId;
    s.textContent = [
      '@keyframes snfxSnowFall{0%{transform:translateY(-10px) translateX(0);opacity:1}100%{transform:translateY(100vh) translateX(30px);opacity:0}}',
      '@keyframes snfxBubbleRise{0%{transform:translateY(0) scale(1);opacity:0.7}100%{transform:translateY(-110vh) scale(0.5);opacity:0}}',
      '@keyframes snfxJellyfishFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-20px)}}',
    ].join('\n');
    document.head.appendChild(s);
  }

  function init(opts) {
    opts = opts || {};
    var container = opts.container || document.body;
    var snowOpts      = opts.snow      || {};
    var bubblesOpts   = opts.bubbles   || {};
    var jellyfishOpts = opts.jellyfish || {};

    // ---- State ----
    var snowActive      = false;
    var bubblesActive   = false;
    var jellyfishActive = false;
    var snowFlakes      = [];
    var bubblesInterval = null;
    var jellyfishEl     = null;

    // ---- Snow ----
    var snowCount = snowOpts.count || 60;

    function startSnow() {
      if (reducedMotion || snowActive) return;
      snowActive = true;
      for (var i = 0; i < snowCount; i++) {
        var f = document.createElement('div');
        f.className = 'snfx-snow';
        var size = Math.random() * 4 + 2;
        f.style.cssText =
          'position:fixed;border-radius:50%;pointer-events:none;z-index:98;' +
          'width:' + size + 'px;height:' + size + 'px;' +
          'left:' + (Math.random() * 100) + 'vw;top:-10px;' +
          'background:rgba(255,255,255,0.8);' +
          'animation:snfxSnowFall ' + (Math.random() * 5 + 5) + 's linear infinite;' +
          'animation-delay:' + (Math.random() * 5) + 's;';
        container.appendChild(f);
        snowFlakes.push(f);
      }
    }

    function stopSnow() {
      snowActive = false;
      snowFlakes.forEach(function (f) { f.remove(); });
      snowFlakes = [];
    }

    function toggleSnow() {
      if (snowActive) stopSnow(); else startSnow();
      return snowActive;
    }

    // ---- Bubbles ----
    var bubbleInterval = bubblesOpts.interval || 400;

    function createBubble() {
      var b = document.createElement('div');
      b.className = 'snfx-bubble';
      var size = Math.random() * 20 + 10;
      b.style.cssText =
        'position:fixed;border-radius:50%;pointer-events:none;z-index:98;' +
        'width:' + size + 'px;height:' + size + 'px;' +
        'left:' + (Math.random() * 100) + 'vw;bottom:-30px;' +
        'background:radial-gradient(circle at 30% 30%, rgba(108,99,255,0.15), rgba(0,212,170,0.08));' +
        'border:1px solid rgba(108,99,255,0.2);' +
        'animation:snfxBubbleRise ' + (Math.random() * 4 + 4) + 's ease-in forwards;';
      container.appendChild(b);
      setTimeout(function () { b.remove(); }, 8000);
    }

    function startBubbles() {
      if (reducedMotion || bubblesActive) return;
      bubblesActive = true;
      bubblesInterval = setInterval(createBubble, bubbleInterval);
    }

    function stopBubbles() {
      bubblesActive = false;
      clearInterval(bubblesInterval);
      container.querySelectorAll('.snfx-bubble').forEach(function (b) { b.remove(); });
    }

    function toggleBubbles() {
      if (bubblesActive) stopBubbles(); else startBubbles();
      return bubblesActive;
    }

    // ---- Jellyfish ----
    function startJellyfish() {
      if (reducedMotion || jellyfishActive) return;
      jellyfishActive = true;
      jellyfishEl = document.createElement('div');
      jellyfishEl.className = 'snfx-jellyfish';
      jellyfishEl.style.cssText =
        'position:fixed;bottom:80px;right:80px;font-size:48px;z-index:98;' +
        'animation:snfxJellyfishFloat 4s ease-in-out infinite;pointer-events:none;opacity:0.7;';
      jellyfishEl.textContent = '\uD83E\uDEBC'; // 🪼
      container.appendChild(jellyfishEl);
    }

    function stopJellyfish() {
      jellyfishActive = false;
      if (jellyfishEl) { jellyfishEl.remove(); jellyfishEl = null; }
    }

    function toggleJellyfish() {
      if (jellyfishActive) stopJellyfish(); else startJellyfish();
      return jellyfishActive;
    }

    // ---- Destroy all ----
    function destroy() {
      stopSnow();
      stopBubbles();
      stopJellyfish();
    }

    // ---- Auto-start from opts ----
    if (snowOpts.enabled)      startSnow();
    if (bubblesOpts.enabled)   startBubbles();
    if (jellyfishOpts.enabled) startJellyfish();

    return {
      toggleSnow:      toggleSnow,
      toggleBubbles:   toggleBubbles,
      toggleJellyfish: toggleJellyfish,
      startSnow:       startSnow,
      stopSnow:        stopSnow,
      startBubbles:    startBubbles,
      stopBubbles:     stopBubbles,
      startJellyfish:  startJellyfish,
      stopJellyfish:   stopJellyfish,
      destroy:         destroy,
      get snowActive()      { return snowActive; },
      get bubblesActive()   { return bubblesActive; },
      get jellyfishActive() { return jellyfishActive; },
    };
  }

  window.SNFXEffects = { init: init };
})();
