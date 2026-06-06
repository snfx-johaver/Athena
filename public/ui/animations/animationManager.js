/**
 * SNFX Animation Manager
 * ======================
 * Coordinates all ambient visual effects across the site.
 * Both the main page and admin load this module.
 *
 * Responsibilities:
 * - Manages lifecycle of all canvas-based 2D effects (bubbles, snow, jellyfish)
 * - Provides toggle API for UI controls
 * - Respects prefers-reduced-motion
 * - Pauses when tab is hidden
 * - Shares a single canvas overlay
 *
 * IMPORTANT SEPARATION:
 * - The 3D helix (DigitalSpine in scene.js) is VISUAL-ONLY — never audio-reactive
 * - The 3D particle swirl (SpineFlowParticles in scene.js) is AUDIO-REACTIVE
 * - This manager handles ONLY the 2D overlay effects (bubbles, snow, jellyfish)
 *
 * Usage:
 *   import { AnimationManager } from '/ui/animations/animationManager.js';
 *   const mgr = new AnimationManager({ canvas: document.getElementById('effects-canvas') });
 *   mgr.toggleSnow();
 *   mgr.toggleBubbles();
 *   mgr.toggleJellyfish();
 */

import { SoapBubble } from './bubbles.js';
import { GlassSnowflake } from './snowflakes.js';
import { CanvasJellyfish } from './jellyfish.js';

export class AnimationManager {
  constructor(opts = {}) {
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.canvas = opts.canvas || document.getElementById('effects-canvas');
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.id = 'effects-canvas';
      this.canvas.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:1;pointer-events:none;';
      (opts.container || document.body).appendChild(this.canvas);
    }
    this.ctx = this.canvas.getContext('2d');
    this.w = 0;
    this.h = 0;
    this._resize();

    // State
    this.snowActive = false;
    this.bubblesActive = false;
    this.jellyfishActive = false;
    this.running = false;
    this.lastTime = performance.now();

    // Particle arrays
    const isMobile = window.innerWidth < 768;
    this.bubbleCount = isMobile ? 6 : 15;
    this.snowCount = isMobile ? 10 : 28;
    this.jellyCount = isMobile ? 3 : 6;

    this.bubbles = [];
    this.snowflakes = [];
    this.jellyfish = [];

    for (let i = 0; i < this.bubbleCount; i++) this.bubbles.push(new SoapBubble(this.w, this.h));
    for (let i = 0; i < this.snowCount; i++) this.snowflakes.push(new GlassSnowflake(this.w, this.h));
    for (let i = 0; i < this.jellyCount; i++) this.jellyfish.push(new CanvasJellyfish(this.w, this.h));

    // Mouse tracking (for bubble popping)
    this.mouseX = -9999;
    this.mouseY = -9999;
    document.addEventListener('mousemove', (e) => { this.mouseX = e.clientX; this.mouseY = e.clientY; });

    // Resize handler
    this._resizeBound = this._resize.bind(this);
    window.addEventListener('resize', this._resizeBound);

    // Visibility API — pause when tab hidden
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.running = false;
      } else if (this.snowActive || this.bubblesActive || this.jellyfishActive) {
        this.lastTime = performance.now();
        this._ensureRunning();
      }
    });
  }

  _resize() {
    this.w = this.canvas.width = window.innerWidth;
    this.h = this.canvas.height = window.innerHeight;
    for (const b of this.bubbles) { b.w = this.w; b.h = this.h; }
    for (const s of this.snowflakes) { s.w = this.w; s.h = this.h; }
    for (const j of this.jellyfish) { j.w = this.w; j.h = this.h; }
  }

  _ensureRunning() {
    if (!this.running && (this.snowActive || this.bubblesActive || this.jellyfishActive)) {
      this.running = true;
      this.lastTime = performance.now();
      this._animate();
    } else if (this.running && !this.snowActive && !this.bubblesActive && !this.jellyfishActive) {
      this.running = false;
      this.ctx.clearRect(0, 0, this.w, this.h);
    }
  }

  _animate() {
    if (!this.running) return;
    const now = performance.now();
    const dt = Math.min((now - this.lastTime) * 0.001, 0.05);
    this.lastTime = now;
    const time = now * 0.001;

    this.ctx.clearRect(0, 0, this.w, this.h);

    if (this.bubblesActive) {
      for (const b of this.bubbles) {
        b.update(dt, time);
        if (!b.popping) {
          const dx = this.mouseX - b.x, dy = this.mouseY - b.y;
          if (Math.sqrt(dx * dx + dy * dy) < b.r + 4) b.pop();
        }
        b.draw(this.ctx, time);
      }
    }

    if (this.snowActive) {
      for (const s of this.snowflakes) {
        s.update(dt, time);
        s.draw(this.ctx);
      }
    }

    if (this.jellyfishActive) {
      for (const j of this.jellyfish) {
        j.update(dt, time);
        j.draw(this.ctx, time);
      }
    }

    requestAnimationFrame(() => this._animate());
  }

  toggleSnow() {
    if (this.reducedMotion) return this.snowActive;
    this.snowActive = !this.snowActive;
    this._ensureRunning();
    return this.snowActive;
  }

  toggleBubbles() {
    if (this.reducedMotion) return this.bubblesActive;
    this.bubblesActive = !this.bubblesActive;
    this._ensureRunning();
    return this.bubblesActive;
  }

  toggleJellyfish() {
    if (this.reducedMotion) return this.jellyfishActive;
    this.jellyfishActive = !this.jellyfishActive;
    this._ensureRunning();
    return this.jellyfishActive;
  }

  destroy() {
    this.running = false;
    this.snowActive = false;
    this.bubblesActive = false;
    this.jellyfishActive = false;
    window.removeEventListener('resize', this._resizeBound);
  }
}
