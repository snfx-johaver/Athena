/**
 * SNFX Glass Snowflake Effect
 * Pre-rendered crystalline snowflakes with 3D tilt and wind physics.
 */

export class GlassSnowflake {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.type = Math.floor(Math.random() * 4);
    this.reset(true);
    this._buildCache();
  }

  reset(initial) {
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
  }

  _buildCache() {
    const pad = 4;
    const s = Math.ceil(this.size * 2.5) + pad * 2;
    const osc = document.createElement('canvas');
    osc.width = s;
    osc.height = s;
    const c = osc.getContext('2d');
    const arms = 6;
    const armLen = this.size * (0.75 + Math.random() * 0.25);
    const branchAngle = 0.4 + Math.random() * 0.3;
    const hasCenterPlate = this.type === 1 || Math.random() > 0.5;
    const branchDepth = this.type === 2 ? 2 : 1;

    c.translate(s / 2, s / 2);
    c.lineCap = 'round';
    c.lineJoin = 'round';

    // Soft glow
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
        const px = Math.cos(a) * plateR, py = Math.sin(a) * plateR;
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

    // Arms
    for (let i = 0; i < arms; i++) {
      const angle = (Math.PI * 2 / arms) * i;
      const thisLen = armLen * (0.9 + Math.random() * 0.2);
      const lineW = Math.max(0.5, this.size * 0.05);

      c.save();
      c.rotate(angle);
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
        c.beginPath(); c.moveTo(bPos, 0);
        c.lineTo(bPos + Math.cos(branchAngle) * bLen, Math.sin(branchAngle) * bLen);
        c.stroke();
        c.beginPath(); c.moveTo(bPos, 0);
        c.lineTo(bPos + Math.cos(-branchAngle) * bLen, Math.sin(-branchAngle) * bLen);
        c.stroke();

        if (branchDepth > 1 && bLen > 4) {
          const subLen = bLen * 0.45;
          c.lineWidth = Math.max(0.2, lineW * 0.4);
          c.strokeStyle = 'rgba(220, 240, 255, 0.4)';
          const sp = 0.6;
          const sx = bPos + Math.cos(branchAngle) * bLen * sp;
          const sy = Math.sin(branchAngle) * bLen * sp;
          c.beginPath(); c.moveTo(sx, sy);
          c.lineTo(sx + Math.cos(branchAngle * 1.2) * subLen, sy + Math.sin(branchAngle * 1.2) * subLen);
          c.stroke();
          const sx2 = bPos + Math.cos(-branchAngle) * bLen * sp;
          const sy2 = Math.sin(-branchAngle) * bLen * sp;
          c.beginPath(); c.moveTo(sx2, sy2);
          c.lineTo(sx2 + Math.cos(-branchAngle * 1.2) * subLen, sy2 + Math.sin(-branchAngle * 1.2) * subLen);
          c.stroke();
        }
      }

      // Tip cap
      if (this.type === 3) {
        const capSize = this.size * 0.06;
        c.beginPath();
        for (let k = 0; k < 6; k++) {
          const ca = (Math.PI * 2 / 6) * k;
          const cpx = thisLen + Math.cos(ca) * capSize, cpy = Math.sin(ca) * capSize;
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
    if (this.x < -this.size * 2) this.x = this.w + this.size * 2;
    if (this.x > this.w + this.size * 2) this.x = -this.size * 2;
    if (this.y > this.h + this.size * 2) this.reset(false);
  }

  draw(ctx) {
    if (this.y < -this._cacheSize || this.y > this.h + this._cacheSize) return;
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
