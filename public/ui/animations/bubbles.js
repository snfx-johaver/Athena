/**
 * SNFX Soap Bubble Effect
 * Iridescent soap bubbles that float upward and can be popped by mouse.
 */

export class SoapBubble {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.popping = false;
    this.popProgress = 0;
    this.popParticles = [];
    this.reset(true);
  }

  reset(initial) {
    const margin = this.w * 0.35;
    this.x = Math.random() < 0.5 ? Math.random() * margin : this.w - Math.random() * margin;
    this.y = initial ? Math.random() * this.h : this.h + 20 + Math.random() * 100;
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
  }

  pop() {
    if (this.popping) return;
    this.popping = true;
    this.popProgress = 0;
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
        p.vy += 120 * dt;
        p.alpha *= 0.94;
      }
      if (this.popProgress >= 1) this.reset(false);
      return;
    }
    this.y -= this.speed * dt;
    this.x += Math.sin(time * this.wobbleSpeed + this.phase) * this.wobbleAmp * dt;
    const centerX = this.w / 2;
    const exclusionHalf = this.w * 0.15;
    const distFromCenter = this.x - centerX;
    if (Math.abs(distFromCenter) < exclusionHalf) {
      this.x += (distFromCenter < 0 ? -1.2 : 1.2);
    }
    if (this.y < this.popY) this.reset(false);
  }

  draw(ctx, time) {
    if (this.popping) {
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
    if (y > this.h + r || y < -r * 3) return;
    ctx.save();
    const angle = time * 0.5 + this.phase;
    const hue1 = (this.hueBase + Math.sin(angle) * this.hueShift) % 360;
    const hue2 = (hue1 + 120) % 360;
    const hue3 = (hue1 + 240) % 360;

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

    // Specular highlight
    const hlGrad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, 0, x - r * 0.35, y - r * 0.35, r * 0.4);
    hlGrad.addColorStop(0, 'rgba(255, 255, 255, 0.35)');
    hlGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.08)');
    hlGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.beginPath();
    ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.4, 0, Math.PI * 2);
    ctx.fillStyle = hlGrad;
    ctx.fill();

    // Secondary highlight
    const hl2Grad = ctx.createRadialGradient(x + r * 0.25, y + r * 0.3, 0, x + r * 0.25, y + r * 0.3, r * 0.2);
    hl2Grad.addColorStop(0, 'rgba(255, 255, 255, 0.15)');
    hl2Grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.beginPath();
    ctx.arc(x + r * 0.25, y + r * 0.3, r * 0.2, 0, Math.PI * 2);
    ctx.fillStyle = hl2Grad;
    ctx.fill();
    ctx.restore();
  }
}
