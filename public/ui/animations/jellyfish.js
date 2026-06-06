/**
 * SNFX Canvas Jellyfish Effect
 * 2D bioluminescent jellyfish rendered on the effects canvas overlay.
 */

export class CanvasJellyfish {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.reset(true);
  }

  reset(initial) {
    const margin = this.w * 0.35;
    this.x = Math.random() < 0.5 ? Math.random() * margin : this.w - Math.random() * margin;
    this.y = initial ? Math.random() * this.h * 0.8 : this.h + 60 + Math.random() * 100;
    this.size = 20 + Math.random() * 30;
    this.speed = 8 + Math.random() * 15;
    this.wobbleAmp = 15 + Math.random() * 25;
    this.wobbleSpeed = 0.2 + Math.random() * 0.4;
    this.phase = Math.random() * Math.PI * 2;
    this.pulsePhase = Math.random() * Math.PI * 2;
    this.pulseSpeed = 1.5 + Math.random() * 1.5;
    this.hue = 220 + Math.random() * 80;
    this.alpha = 0.3 + Math.random() * 0.3;
    this.tentacles = 4 + Math.floor(Math.random() * 4);
  }

  update(dt, time) {
    this.y -= this.speed * dt;
    this.x += Math.sin(time * this.wobbleSpeed + this.phase) * this.wobbleAmp * dt;
    if (this.y < -this.size * 3) this.reset(false);
  }

  draw(ctx, time) {
    const { x, y } = this;
    const s = this.size;
    const pulse = Math.sin(time * this.pulseSpeed + this.pulsePhase) * 0.15 + 1.0;
    const bellW = s * pulse;
    const bellH = s * 0.7;

    ctx.save();
    ctx.globalAlpha = this.alpha;
    ctx.translate(x, y);

    // Bell dome
    const bellGrad = ctx.createRadialGradient(0, -bellH * 0.2, 0, 0, 0, bellW);
    bellGrad.addColorStop(0, `hsla(${this.hue}, 70%, 75%, 0.4)`);
    bellGrad.addColorStop(0.6, `hsla(${this.hue}, 60%, 60%, 0.2)`);
    bellGrad.addColorStop(1, `hsla(${this.hue}, 50%, 50%, 0)`);
    ctx.beginPath();
    ctx.ellipse(0, -bellH * 0.3, bellW, bellH, 0, Math.PI, 0);
    ctx.fillStyle = bellGrad;
    ctx.fill();

    // Inner glow
    const innerGrad = ctx.createRadialGradient(0, -bellH * 0.4, 0, 0, -bellH * 0.3, bellW * 0.5);
    innerGrad.addColorStop(0, `hsla(${this.hue + 30}, 80%, 80%, 0.3)`);
    innerGrad.addColorStop(1, `hsla(${this.hue}, 60%, 60%, 0)`);
    ctx.beginPath();
    ctx.ellipse(0, -bellH * 0.4, bellW * 0.5, bellH * 0.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = innerGrad;
    ctx.fill();

    // Tentacles
    ctx.strokeStyle = `hsla(${this.hue}, 60%, 70%, 0.3)`;
    ctx.lineWidth = 1;
    for (let i = 0; i < this.tentacles; i++) {
      const tx = ((i / (this.tentacles - 1)) - 0.5) * bellW * 1.6;
      const tLen = s * (0.8 + Math.random() * 0.4);
      ctx.beginPath();
      ctx.moveTo(tx, 0);
      const cp1x = tx + Math.sin(time * 1.5 + i) * 8;
      const cp1y = tLen * 0.4;
      const cp2x = tx + Math.sin(time * 2.0 + i * 0.7) * 12;
      const cp2y = tLen * 0.8;
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, tx + Math.sin(time + i) * 6, tLen);
      ctx.stroke();
    }

    ctx.restore();
  }
}
