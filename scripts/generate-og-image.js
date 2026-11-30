const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const outPath = path.resolve(__dirname, '../public/images/og-image.png');
const foxPath = path.resolve(__dirname, '../public/images/fox.png');
const tokensPath = path.resolve(__dirname, '../public/ui/styles/tokens.css');

const W = 1200;
const H = 630;

function parseCssVar(text, name) {
  const re = new RegExp(`--${name}\\s*:\\s*([^;]+);`);
  const m = text.match(re);
  if (!m) throw new Error(`Missing CSS var --${name}`);
  return m[1].trim();
}

function hexToRgb(hex) {
  const h = hex.replace('#', '').trim();
  if (h.length !== 6) throw new Error(`Expected #RRGGBB hex, got ${hex}`);
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

function blend(a, b, t) {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typ = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.concat([typ, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcBuf), 0);
  return Buffer.concat([len, typ, data, crc]);
}

function encodePngRgb(width, height, rgbData) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const rowLen = width * 3;
  const raw = Buffer.alloc((rowLen + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const off = y * (rowLen + 1);
    raw[off] = 1;
    let leftR = 0; let leftG = 0; let leftB = 0;
    for (let x = 0; x < width; x += 1) {
      const si = (y * width + x) * 3;
      const di = off + 1 + x * 3;
      const r = rgbData[si];
      const g = rgbData[si + 1];
      const b = rgbData[si + 2];
      raw[di] = (r - leftR + 256) & 255;
      raw[di + 1] = (g - leftG + 256) & 255;
      raw[di + 2] = (b - leftB + 256) & 255;
      leftR = r; leftG = g; leftB = b;
    }
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function gaussianKernel(radius) {
  const sigma = Math.max(1, radius / 2);
  const size = radius * 2 + 1;
  const k = new Float64Array(size);
  let sum = 0;
  for (let i = 0; i < size; i += 1) {
    const x = i - radius;
    const v = Math.exp(-(x * x) / (2 * sigma * sigma));
    k[i] = v;
    sum += v;
  }
  for (let i = 0; i < size; i += 1) k[i] /= sum;
  return k;
}

function blurRgb(rgb, width, height, radius) {
  if (radius <= 0) return rgb;
  const k = gaussianKernel(radius);
  const tmp = new Uint8Array(rgb.length);
  const out = new Uint8Array(rgb.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let rr = 0; let gg = 0; let bb = 0;
      for (let i = -radius; i <= radius; i += 1) {
        const xx = Math.min(width - 1, Math.max(0, x + i));
        const idx = (y * width + xx) * 3;
        const w = k[i + radius];
        rr += rgb[idx] * w;
        gg += rgb[idx + 1] * w;
        bb += rgb[idx + 2] * w;
      }
      const di = (y * width + x) * 3;
      tmp[di] = Math.round(rr);
      tmp[di + 1] = Math.round(gg);
      tmp[di + 2] = Math.round(bb);
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let rr = 0; let gg = 0; let bb = 0;
      for (let i = -radius; i <= radius; i += 1) {
        const yy = Math.min(height - 1, Math.max(0, y + i));
        const idx = (yy * width + x) * 3;
        const w = k[i + radius];
        rr += tmp[idx] * w;
        gg += tmp[idx + 1] * w;
        bb += tmp[idx + 2] * w;
      }
      const di = (y * width + x) * 3;
      out[di] = Math.round(rr);
      out[di + 1] = Math.round(gg);
      out[di + 2] = Math.round(bb);
    }
  }
  return out;
}

function parsePngRgba(buf) {
  const sig = buf.slice(0, 8);
  if (!sig.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('Not a PNG');
  let p = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p); p += 4;
    const type = buf.slice(p, p + 4).toString('ascii'); p += 4;
    const data = buf.slice(p, p + len); p += len;
    p += 4;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8) throw new Error(`Unsupported bit depth ${bitDepth}`);
  if (![2, 6].includes(colorType)) throw new Error(`Unsupported color type ${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const stride = width * bpp;
  const out = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);
  let src = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src++];
    for (let i = 0; i < stride; i += 1) {
      const x = raw[src++];
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prev[i];
      const upLeft = i >= bpp ? prev[i - bpp] : 0;
      let v = 0;
      if (filter === 0) v = x;
      else if (filter === 1) v = (x + left) & 255;
      else if (filter === 2) v = (x + up) & 255;
      else if (filter === 3) v = (x + Math.floor((left + up) / 2)) & 255;
      else {
        const p0 = left + up - upLeft;
        const pa = Math.abs(p0 - left);
        const pb = Math.abs(p0 - up);
        const pc = Math.abs(p0 - upLeft);
        const pred = pa <= pb && pa <= pc ? left : (pb <= pc ? up : upLeft);
        v = (x + pred) & 255;
      }
      cur[i] = v;
    }
    for (let x = 0; x < width; x += 1) {
      const si = x * bpp;
      const di = (y * width + x) * 4;
      out[di] = cur[si];
      out[di + 1] = cur[si + 1];
      out[di + 2] = cur[si + 2];
      out[di + 3] = bpp === 4 ? cur[si + 3] : 255;
    }
    prev.set(cur);
  }
  return { width, height, data: out };
}

function drawRect(rgb, width, x0, y0, x1, y1, color) {
  const sx = Math.max(0, Math.floor(x0));
  const sy = Math.max(0, Math.floor(y0));
  const ex = Math.min(width, Math.ceil(x1));
  const ey = Math.min(H, Math.ceil(y1));
  for (let y = sy; y < ey; y += 1) {
    for (let x = sx; x < ex; x += 1) {
      const i = (y * width + x) * 3;
      rgb[i] = color.r;
      rgb[i + 1] = color.g;
      rgb[i + 2] = color.b;
    }
  }
}

function posterizeRgb(rgb, step) {
  for (let i = 0; i < rgb.length; i += 1) {
    rgb[i] = Math.round(rgb[i] / step) * step;
  }
}

function main() {
  const css = fs.readFileSync(tokensPath, 'utf8');
  const bg = hexToRgb(parseCssVar(css, 'bg'));
  const bg2 = hexToRgb(parseCssVar(css, 'bg2'));
  const accent = hexToRgb(parseCssVar(css, 'accent'));
  const accent2 = hexToRgb(parseCssVar(css, 'accent2'));
  const accent3 = hexToRgb(parseCssVar(css, 'accent3'));
  const text = hexToRgb(parseCssVar(css, 'text'));

  const rgb = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y += 1) {
    const t = y / (H - 1);
    const col = blend(bg, bg2, t * 0.8);
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 3;
      rgb[i] = col.r;
      rgb[i + 1] = col.g;
      rgb[i + 2] = col.b;
    }
  }

  const fox = parsePngRgba(fs.readFileSync(foxPath));
  const targetH = Math.round(H * 1.45);
  const targetW = Math.round((fox.width * targetH) / fox.height);
  const left = W - targetW + 120;
  const top = Math.round((H - targetH) * 0.5);

  for (let y = 0; y < targetH; y += 1) {
    const sy = Math.min(fox.height - 1, Math.floor((y / targetH) * fox.height));
    for (let x = 0; x < targetW; x += 1) {
      const sx = Math.min(fox.width - 1, Math.floor((x / targetW) * fox.width));
      const dx = left + x;
      const dy = top + y;
      if (dx < 0 || dx >= W || dy < 0 || dy >= H) continue;
      const si = (sy * fox.width + sx) * 4;
      const di = (dy * W + dx) * 3;
      const a = fox.data[si + 3] / 255;
      const r = fox.data[si];
      const g = fox.data[si + 1];
      const b = fox.data[si + 2];
      rgb[di] = Math.round(r * a + rgb[di] * (1 - a));
      rgb[di + 1] = Math.round(g * a + rgb[di + 1] * (1 - a));
      rgb[di + 2] = Math.round(b * a + rgb[di + 2] * (1 - a));
    }
  }

  const glowLayer = new Uint8Array(W * H * 3);
  drawRect(glowLayer, W, 100, 90, 620, 540, blend(accent, accent2, 0.35));
  const blurred = blurRgb(glowLayer, W, H, 42);
  for (let i = 0; i < rgb.length; i += 3) {
    rgb[i] = Math.min(255, Math.round(rgb[i] + blurred[i] * 0.22));
    rgb[i + 1] = Math.min(255, Math.round(rgb[i + 1] + blurred[i + 1] * 0.22));
    rgb[i + 2] = Math.min(255, Math.round(rgb[i + 2] + blurred[i + 2] * 0.22));
  }

  const textAreaX = 95;
  const textAreaY = 130;
  const textAreaW = 560;
  const textAreaH = 380;
  drawRect(rgb, W, textAreaX, textAreaY, textAreaX + textAreaW, textAreaY + textAreaH, { r: 15, g: 15, b: 24 });

  const barY = textAreaY + 255;
  drawRect(rgb, W, textAreaX, barY, textAreaX + textAreaW, barY + 3, accent2);
  drawRect(rgb, W, textAreaX + 4, barY + 3, textAreaX + textAreaW - 6, barY + 5, accent3);

  function drawGlyph5x7(x, y, ch, color, scale) {
    const glyphs = {
      S: ['01110','10001','10000','01110','00001','10001','01110'],
      N: ['10001','11001','10101','10011','10001','10001','10001'],
      F: ['11111','10000','10000','11110','10000','10000','10000'],
      X: ['10001','10001','01010','00100','01010','10001','10001'],
      '.': ['00000','00000','00000','00000','00000','00110','00110'],
      D: ['11110','10001','10001','10001','10001','10001','11110'],
      I: ['11111','00100','00100','00100','00100','00100','11111'],
      G: ['01110','10001','10000','10111','10001','10001','01110'],
      T: ['11111','00100','00100','00100','00100','00100','00100'],
      A: ['01110','10001','10001','11111','10001','10001','10001'],
      B: ['11110','10001','10001','11110','10001','10001','11110'],
      L: ['10000','10000','10000','10000','10000','10000','11111'],
      E: ['11111','10000','10000','11110','10000','10000','11111'],
      R: ['11110','10001','10001','11110','10100','10010','10001'],
      M: ['10001','11011','10101','10101','10001','10001','10001'],
      P: ['11110','10001','10001','11110','10000','10000','10000'],
      C: ['01110','10001','10000','10000','10000','10001','01110'],
      H: ['10001','10001','10001','11111','10001','10001','10001'],
      W: ['10001','10001','10101','10101','10101','11011','10001'],
      O: ['01110','10001','10001','10001','10001','10001','01110'],
      Y: ['10001','10001','01010','00100','00100','00100','00100'],
      U: ['10001','10001','10001','10001','10001','10001','01110'],
      K: ['10001','10010','10100','11000','10100','10010','10001'],
    };
    const g = glyphs[ch];
    if (!g) throw new Error(`Missing poster glyph: ${ch}`);
    for (let gy = 0; gy < 7; gy += 1) {
      const row = g[gy];
      for (let gx = 0; gx < 5; gx += 1) {
        if (row[gx] !== '1') continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const px = x + gx * scale + sx;
            const py = y + gy * scale + sy;
            if (px < 0 || px >= W || py < 0 || py >= H) continue;
            const i = (py * W + px) * 3;
            rgb[i] = color.r;
            rgb[i + 1] = color.g;
            rgb[i + 2] = color.b;
          }
        }
      }
    }
  }

  function drawWord(x, y, word, color, scale, spacing = 2) {
    let cx = x;
    for (const ch of word) {
      if (ch === ' ') {
        cx += 4 * scale;
      } else {
        drawGlyph5x7(cx, y, ch, color, scale);
        cx += 6 * scale + spacing;
      }
    }
  }

  drawWord(130, 170, 'ATHENA', text, 11, 3);
  drawWord(132, 305, 'AI TOOL ENABLED', blend(text, accent2, 0.35), 4, 2);
  drawWord(132, 345, 'NETWORK ARCHITECTURE', blend(text, accent, 0.25), 4, 2);
  posterizeRgb(rgb, 4);

  const png = encodePngRgb(W, H, rgb);
  fs.writeFileSync(outPath, png);
  const stat = fs.statSync(outPath);
  process.stdout.write(`WROTE ${outPath} ${W}x${H} ${stat.size} bytes\n`);
}

main();
