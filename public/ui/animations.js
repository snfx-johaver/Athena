/**
 * Athena Design System — Animations / Effects (Canvas-based)
 *
 * Shared ambient effects: snow, bubbles, jellyfish.
 * Uses full-screen canvas overlay matching the main site's rendering.
 *
 * Usage:
 *   <canvas id="effects-canvas" style="position:fixed;top:0;left:0;width:100%;height:100%;z-index:1;pointer-events:none;"></canvas>
 *   <script src="/ui/animations.js"></script>
 *   var fx = SNFXEffects.init({ canvas: document.getElementById('effects-canvas') });
 *   fx.toggleSnow();
 *   fx.toggleBubbles();
 *   fx.toggleJellyfish();
 */
(function () {
  'use strict';

  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- SoapBubble (same as main site) ----
  function SoapBubble(w, h) {
    this.w = w; this.h = h;
    this.popping = false;
    this.popProgress = 0;
    this.popParticles = [];
    this.reset(true);
  }
  SoapBubble.prototype.reset = function(initial) {
    var w = this.w, h = this.h;
    var margin = w * 0.35;
    this.x = Math.random() < 0.5 ? Math.random() * margin : w - Math.random() * margin;
    this.y = initial ? Math.random() * h : h + 20 + Math.random() * 100;
    this.r = 8 + Math.random() * 28;
    this.speed = 15 + Math.random() * 30;
    this.wobbleAmp = 20 + Math.random() * 40;
    this.wobbleSpeed = 0.3 + Math.random() * 0.6;
    this.phase = Math.random() * Math.PI * 2;
    this.hueBase = Math.random() * 360;
    this.hueShift = 60 + Math.random() * 80;
    this.popY = -this.r * 2 - Math.random() * 200;
    this.popping = false;
    this.popProgress = 0;
    this.popParticles = [];
  };
  SoapBubble.prototype.pop = function() {
    if (this.popping) return;
    this.popping = true;
    this.popProgress = 0;
    var count = 8 + Math.floor(Math.random() * 6);
    this.popParticles = [];
    for (var i = 0; i < count; i++) {
      var angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      var speed = 40 + Math.random() * 80;
      this.popParticles.push({
        x: this.x + Math.cos(angle) * this.r * 0.9,
        y: this.y + Math.sin(angle) * this.r * 0.9,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 20,
        size: 1 + Math.random() * 2.5,
        alpha: 0.4 + Math.random() * 0.3,
        hue: (this.hueBase + Math.random() * 120) % 360
      });
    }
  };
  SoapBubble.prototype.update = function(dt, time) {
    if (this.popping) {
      this.popProgress += dt * 3.5;
      for (var i = 0; i < this.popParticles.length; i++) {
        var p = this.popParticles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 120 * dt;
        p.alpha *= 0.94;
      }
      if (this.popProgress >= 1) this.reset(false);
      return;
    }
    this.y -= this.speed * dt;
    this.x += Math.sin(time * this.wobbleSpeed + this.phase) * this.wobbleAmp * dt;
    var centerX = this.w / 2;
    var exclusionHalf = this.w * 0.15;
    var distFromCenter = this.x - centerX;
    if (Math.abs(distFromCenter) < exclusionHalf) {
      this.x += (distFromCenter < 0 ? -1.2 : 1.2);
    }
    if (this.y < this.popY) this.reset(false);
  };
  SoapBubble.prototype.draw = function(ctx, time) {
    if (this.popping) {
      for (var i = 0; i < this.popParticles.length; i++) {
        var p = this.popParticles[i];
        if (p.alpha < 0.02) continue;
        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fillStyle = 'hsla(' + p.hue + ', 70%, 80%, 1)';
        ctx.fill();
        ctx.restore();
      }
      var ringAlpha = Math.max(0, 0.25 * (1 - this.popProgress));
      if (ringAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = ringAlpha;
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.r * (1 + this.popProgress * 1.5), 0, Math.PI * 2);
        ctx.strokeStyle = 'hsla(' + this.hueBase + ', 60%, 75%, 1)';
        ctx.lineWidth = 0.5;
        ctx.stroke();
        ctx.restore();
      }
      return;
    }
    var x = this.x, y = this.y, r = this.r, h = this.h;
    if (y > h + r || y < -r * 3) return;
    ctx.save();
    var angle = time * 0.5 + this.phase;
    var hue1 = (this.hueBase + Math.sin(angle) * this.hueShift) % 360;
    var hue2 = (hue1 + 120) % 360;
    var hue3 = (hue1 + 240) % 360;
    var grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
    grad.addColorStop(0, 'hsla(' + hue1 + ', 70%, 85%, 0.01)');
    grad.addColorStop(0.5, 'hsla(' + hue2 + ', 60%, 75%, 0.04)');
    grad.addColorStop(0.75, 'hsla(' + hue3 + ', 65%, 70%, 0.08)');
    grad.addColorStop(0.9, 'hsla(' + hue1 + ', 80%, 80%, 0.12)');
    grad.addColorStop(1, 'hsla(' + hue2 + ', 50%, 60%, 0.02)');
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'hsla(' + hue3 + ', 60%, 75%, 0.15)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    var hlGrad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, 0, x - r * 0.35, y - r * 0.35, r * 0.4);
    hlGrad.addColorStop(0, 'rgba(255, 255, 255, 0.35)');
    hlGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.08)');
    hlGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.beginPath();
    ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.4, 0, Math.PI * 2);
    ctx.fillStyle = hlGrad;
    ctx.fill();
    var hl2Grad = ctx.createRadialGradient(x + r * 0.25, y + r * 0.3, 0, x + r * 0.25, y + r * 0.3, r * 0.2);
    hl2Grad.addColorStop(0, 'rgba(255, 255, 255, 0.15)');
    hl2Grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.beginPath();
    ctx.arc(x + r * 0.25, y + r * 0.3, r * 0.2, 0, Math.PI * 2);
    ctx.fillStyle = hl2Grad;
    ctx.fill();
    ctx.restore();
  };

  // ---- Snowflake (same glass crystal rendering as main site) ----
  function SnowflakeEffect(w, h) {
    this.w = w; this.h = h;
    this.type = Math.floor(Math.random() * 4);
    this.reset(true);
    this._buildCache();
  }
  SnowflakeEffect.prototype.reset = function(initial) {
    this.x = Math.random() * this.w;
    this.y = initial ? Math.random() * this.h : -40 - Math.random() * 120;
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
  };
  SnowflakeEffect.prototype._buildCache = function() {
    var pad = 4;
    var s = Math.ceil(this.size * 2.5) + pad * 2;
    var osc = document.createElement('canvas');
    osc.width = s; osc.height = s;
    var c = osc.getContext('2d');
    var cx = s / 2, cy = s / 2;
    var arms = 6;
    var armLen = this.size * (0.75 + Math.random() * 0.25);
    var branchAngle = 0.4 + Math.random() * 0.3;
    var hasCenterPlate = this.type === 1 || Math.random() > 0.5;
    var branchDepth = this.type === 2 ? 2 : 1;
    c.translate(cx, cy);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    var glow = c.createRadialGradient(0, 0, 0, 0, 0, this.size * 1.2);
    glow.addColorStop(0, 'rgba(200, 235, 255, 0.12)');
    glow.addColorStop(0.5, 'rgba(180, 220, 255, 0.04)');
    glow.addColorStop(1, 'rgba(150, 200, 255, 0)');
    c.fillStyle = glow;
    c.beginPath();
    c.arc(0, 0, this.size * 1.2, 0, Math.PI * 2);
    c.fill();
    if (hasCenterPlate) {
      var plateR = this.size * 0.18;
      c.beginPath();
      for (var i = 0; i < 6; i++) {
        var a = (Math.PI * 2 / 6) * i - Math.PI / 6;
        var px = Math.cos(a) * plateR, py = Math.sin(a) * plateR;
        i === 0 ? c.moveTo(px, py) : c.lineTo(px, py);
      }
      c.closePath();
      var pg = c.createRadialGradient(0, 0, 0, 0, 0, plateR);
      pg.addColorStop(0, 'rgba(240, 250, 255, 0.35)');
      pg.addColorStop(1, 'rgba(200, 230, 255, 0.1)');
      c.fillStyle = pg;
      c.fill();
      c.strokeStyle = 'rgba(220, 240, 255, 0.5)';
      c.lineWidth = 0.5;
      c.stroke();
    }
    for (var i = 0; i < arms; i++) {
      var angle = (Math.PI * 2 / arms) * i;
      var thisLen = armLen * (0.9 + Math.random() * 0.2);
      var lineW = Math.max(0.5, this.size * 0.05);
      c.save();
      c.rotate(angle);
      c.strokeStyle = 'rgba(220, 240, 255, 0.85)';
      c.lineWidth = lineW;
      c.beginPath();
      c.moveTo(hasCenterPlate ? this.size * 0.14 : 0, 0);
      c.lineTo(thisLen, 0);
      c.stroke();
      var branchCount = this.type === 2 ? 3 : 2;
      for (var d = 1; d <= branchCount; d++) {
        var t = 0.3 + 0.5 * d / branchCount;
        var bPos = thisLen * t;
        var bLen = thisLen * (0.35 - 0.06 * d);
        c.lineWidth = Math.max(0.3, lineW * 0.7);
        c.strokeStyle = 'rgba(220, 240, 255, 0.65)';
        c.beginPath(); c.moveTo(bPos, 0);
        c.lineTo(bPos + Math.cos(branchAngle) * bLen, Math.sin(branchAngle) * bLen);
        c.stroke();
        c.beginPath(); c.moveTo(bPos, 0);
        c.lineTo(bPos + Math.cos(-branchAngle) * bLen, Math.sin(-branchAngle) * bLen);
        c.stroke();
        if (branchDepth > 1 && bLen > 4) {
          var subLen = bLen * 0.45;
          c.lineWidth = Math.max(0.2, lineW * 0.4);
          c.strokeStyle = 'rgba(220, 240, 255, 0.4)';
          var sp = 0.6;
          var sx = bPos + Math.cos(branchAngle) * bLen * sp;
          var sy = Math.sin(branchAngle) * bLen * sp;
          c.beginPath(); c.moveTo(sx, sy);
          c.lineTo(sx + Math.cos(branchAngle * 1.2) * subLen, sy + Math.sin(branchAngle * 1.2) * subLen);
          c.stroke();
          var sx2 = bPos + Math.cos(-branchAngle) * bLen * sp;
          var sy2 = Math.sin(-branchAngle) * bLen * sp;
          c.beginPath(); c.moveTo(sx2, sy2);
          c.lineTo(sx2 + Math.cos(-branchAngle * 1.2) * subLen, sy2 + Math.sin(-branchAngle * 1.2) * subLen);
          c.stroke();
        }
      }
      if (this.type === 3) {
        var capSize = this.size * 0.06;
        c.beginPath();
        for (var k = 0; k < 6; k++) {
          var ca = (Math.PI * 2 / 6) * k;
          var cpx = thisLen + Math.cos(ca) * capSize, cpy = Math.sin(ca) * capSize;
          k === 0 ? c.moveTo(cpx, cpy) : c.lineTo(cpx, cpy);
        }
        c.closePath();
        c.strokeStyle = 'rgba(220, 240, 255, 0.5)';
        c.lineWidth = 0.4;
        c.stroke();
      }
      c.restore();
    }
    var hl = c.createRadialGradient(-this.size * 0.08, -this.size * 0.08, 0, 0, 0, this.size * 0.25);
    hl.addColorStop(0, 'rgba(255, 255, 255, 0.5)');
    hl.addColorStop(0.5, 'rgba(230, 245, 255, 0.2)');
    hl.addColorStop(1, 'rgba(200, 230, 255, 0)');
    c.fillStyle = hl;
    c.beginPath();
    c.arc(0, 0, this.size * 0.25, 0, Math.PI * 2);
    c.fill();
    this._cache = osc;
    this._cacheSize = s;
  };
  SnowflakeEffect.prototype.update = function(dt, time) {
    var gust = Math.sin(time * 0.3) * 30 + Math.sin(time * 0.7) * 15;
    var localWind = Math.sin(time * this.windFreq + this.windPhase) * this.windAmp;
    this.x += (localWind + gust * this.gustSensitivity) * dt;
    this.y += this.fallSpeed * (0.6 + this.depth * 0.4) * dt;
    this.rotAngle += this.rotSpeed * dt;
    this.tiltX += this.tiltSpeedX * dt;
    this.tiltY += this.tiltSpeedY * dt;
    if (this.x < -this.size * 2) this.x = this.w + this.size * 2;
    if (this.x > this.w + this.size * 2) this.x = -this.size * 2;
    if (this.y > this.h + this.size * 2) this.reset(false);
  };
  SnowflakeEffect.prototype.draw = function(ctx) {
    if (this.y < -this._cacheSize || this.y > this.h + this._cacheSize) return;
    var depthScale = 0.5 + this.depth * 0.5;
    var cosX = Math.cos(this.tiltX);
    var cosY = Math.cos(this.tiltY);
    var scaleX = (Math.abs(cosY) * 0.5 + 0.5) * depthScale;
    var scaleY = (Math.abs(cosX) * 0.5 + 0.5) * depthScale;
    var depthAlpha = this.alpha * (0.4 + this.depth * 0.6);
    ctx.save();
    ctx.globalAlpha = depthAlpha;
    ctx.translate(this.x, this.y);
    ctx.rotate(this.rotAngle);
    ctx.scale(scaleX, scaleY);
    ctx.drawImage(this._cache, -this._cacheSize / 2, -this._cacheSize / 2);
    ctx.restore();
  };

  // ---- Canvas Jellyfish (2D bioluminescent) ----
  function CanvasJellyfish(w, h) {
    this.w = w; this.h = h;
    this.reset(true);
  }
  CanvasJellyfish.prototype.reset = function(initial) {
    var w = this.w, h = this.h;
    var margin = w * 0.35;
    this.x = Math.random() < 0.5 ? Math.random() * margin : w - Math.random() * margin;
    this.y = initial ? Math.random() * h * 0.8 : h + 60 + Math.random() * 100;
    this.size = 20 + Math.random() * 30;
    this.speed = 8 + Math.random() * 15;
    this.wobbleAmp = 15 + Math.random() * 25;
    this.wobbleSpeed = 0.2 + Math.random() * 0.4;
    this.phase = Math.random() * Math.PI * 2;
    this.pulsePhase = Math.random() * Math.PI * 2;
    this.pulseSpeed = 1.5 + Math.random() * 1.5;
    this.hue = 220 + Math.random() * 80; // blue-purple range
    this.alpha = 0.3 + Math.random() * 0.3;
    this.tentacles = 4 + Math.floor(Math.random() * 4);
  };
  CanvasJellyfish.prototype.update = function(dt, time) {
    this.y -= this.speed * dt;
    this.x += Math.sin(time * this.wobbleSpeed + this.phase) * this.wobbleAmp * dt;
    if (this.y < -this.size * 3) this.reset(false);
  };
  CanvasJellyfish.prototype.draw = function(ctx, time) {
    var x = this.x, y = this.y, s = this.size;
    var pulse = Math.sin(time * this.pulseSpeed + this.pulsePhase) * 0.15 + 1.0;
    var bellW = s * pulse;
    var bellH = s * 0.7;

    ctx.save();
    ctx.globalAlpha = this.alpha;
    ctx.translate(x, y);

    // Bell (dome)
    var bellGrad = ctx.createRadialGradient(0, -bellH * 0.2, 0, 0, 0, bellW);
    bellGrad.addColorStop(0, 'hsla(' + this.hue + ', 70%, 75%, 0.4)');
    bellGrad.addColorStop(0.6, 'hsla(' + this.hue + ', 60%, 60%, 0.2)');
    bellGrad.addColorStop(1, 'hsla(' + this.hue + ', 50%, 50%, 0)');
    ctx.beginPath();
    ctx.ellipse(0, -bellH * 0.3, bellW, bellH, 0, Math.PI, 0);
    ctx.fillStyle = bellGrad;
    ctx.fill();

    // Inner glow
    var innerGrad = ctx.createRadialGradient(0, -bellH * 0.4, 0, 0, -bellH * 0.3, bellW * 0.5);
    innerGrad.addColorStop(0, 'hsla(' + (this.hue + 30) + ', 80%, 80%, 0.3)');
    innerGrad.addColorStop(1, 'hsla(' + this.hue + ', 60%, 60%, 0)');
    ctx.beginPath();
    ctx.ellipse(0, -bellH * 0.4, bellW * 0.5, bellH * 0.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = innerGrad;
    ctx.fill();

    // Tentacles
    ctx.strokeStyle = 'hsla(' + this.hue + ', 60%, 70%, 0.3)';
    ctx.lineWidth = 1;
    for (var i = 0; i < this.tentacles; i++) {
      var tx = ((i / (this.tentacles - 1)) - 0.5) * bellW * 1.6;
      var tLen = s * (0.8 + Math.random() * 0.4);
      ctx.beginPath();
      ctx.moveTo(tx, 0);
      var cp1x = tx + Math.sin(time * 1.5 + i) * 8;
      var cp1y = tLen * 0.4;
      var cp2x = tx + Math.sin(time * 2.0 + i * 0.7) * 12;
      var cp2y = tLen * 0.8;
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, tx + Math.sin(time + i) * 6, tLen);
      ctx.stroke();
    }

    ctx.restore();
  };

  // ---- Main init ----
  function init(opts) {
    opts = opts || {};
    var canvas = opts.canvas || document.getElementById('effects-canvas');
    if (!canvas) {
      // Create canvas if not present
      canvas = document.createElement('canvas');
      canvas.id = 'effects-canvas';
      canvas.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:1;pointer-events:none;';
      (opts.container || document.body).appendChild(canvas);
    }
    var ctx = canvas.getContext('2d');
    var w, h;
    var bubbles = [];
    var snowflakes = [];
    var jellyfish = [];

    function resize() {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
      // Update all particle bounds
      for (var i = 0; i < bubbles.length; i++) { bubbles[i].w = w; bubbles[i].h = h; }
      for (var i = 0; i < snowflakes.length; i++) { snowflakes[i].w = w; snowflakes[i].h = h; }
      for (var i = 0; i < jellyfish.length; i++) { jellyfish[i].w = w; jellyfish[i].h = h; }
    }
    resize();
    window.addEventListener('resize', resize);

    // Create particles
    var bubbleCount = window.innerWidth > 768 ? 15 : 6;
    var snowCount = window.innerWidth > 768 ? 28 : 10;
    var jellyCount = window.innerWidth > 768 ? 6 : 3;
    for (var i = 0; i < bubbleCount; i++) bubbles.push(new SoapBubble(w, h));
    for (var i = 0; i < snowCount; i++) snowflakes.push(new SnowflakeEffect(w, h));
    for (var i = 0; i < jellyCount; i++) jellyfish.push(new CanvasJellyfish(w, h));

    var snowActive = false;
    var bubblesActive = false;
    var jellyfishActive = false;
    var lastTime = performance.now();
    var running = false;

    // Mouse tracking for bubble popping
    var mouseX = -9999, mouseY = -9999;
    document.addEventListener('mousemove', function(e) { mouseX = e.clientX; mouseY = e.clientY; });

    function animate() {
      if (!running) return;
      var now = performance.now();
      var dt = Math.min((now - lastTime) * 0.001, 0.05);
      lastTime = now;
      var time = now * 0.001;

      ctx.clearRect(0, 0, w, h);

      if (bubblesActive) {
        for (var i = 0; i < bubbles.length; i++) {
          var b = bubbles[i];
          b.update(dt, time);
          // Check mouse proximity for popping
          if (!b.popping) {
            var dx = mouseX - b.x, dy = mouseY - b.y;
            if (Math.sqrt(dx * dx + dy * dy) < b.r + 4) b.pop();
          }
          b.draw(ctx, time);
        }
      }

      if (snowActive) {
        for (var i = 0; i < snowflakes.length; i++) {
          snowflakes[i].update(dt, time);
          snowflakes[i].draw(ctx);
        }
      }

      if (jellyfishActive) {
        for (var i = 0; i < jellyfish.length; i++) {
          jellyfish[i].update(dt, time);
          jellyfish[i].draw(ctx, time);
        }
      }

      requestAnimationFrame(animate);
    }

    function ensureRunning() {
      if (!running && (snowActive || bubblesActive || jellyfishActive)) {
        running = true;
        lastTime = performance.now();
        animate();
      } else if (running && !snowActive && !bubblesActive && !jellyfishActive) {
        running = false;
        ctx.clearRect(0, 0, w, h);
      }
    }

    function toggleSnow() {
      if (reducedMotion) return snowActive;
      snowActive = !snowActive;
      ensureRunning();
      return snowActive;
    }

    function toggleBubbles() {
      if (reducedMotion) return bubblesActive;
      bubblesActive = !bubblesActive;
      ensureRunning();
      return bubblesActive;
    }

    function toggleJellyfish() {
      if (reducedMotion) return jellyfishActive;
      jellyfishActive = !jellyfishActive;
      ensureRunning();
      return jellyfishActive;
    }

    function destroy() {
      running = false;
      snowActive = false;
      bubblesActive = false;
      jellyfishActive = false;
      window.removeEventListener('resize', resize);
    }

    return {
      toggleSnow: toggleSnow,
      toggleBubbles: toggleBubbles,
      toggleJellyfish: toggleJellyfish,
      startSnow: function() { if (!snowActive) toggleSnow(); },
      stopSnow: function() { if (snowActive) toggleSnow(); },
      startBubbles: function() { if (!bubblesActive) toggleBubbles(); },
      stopBubbles: function() { if (bubblesActive) toggleBubbles(); },
      startJellyfish: function() { if (!jellyfishActive) toggleJellyfish(); },
      stopJellyfish: function() { if (jellyfishActive) toggleJellyfish(); },
      destroy: destroy,
      get snowActive() { return snowActive; },
      get bubblesActive() { return bubblesActive; },
      get jellyfishActive() { return jellyfishActive; },
    };
  }

  window.SNFXEffects = { init: init };
})();
