'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');

function generateGalaxyTexture() {
  const png = new PNG({ width: 1024, height: 1024 });
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const nx = (x + 0.5) / 512 - 1, ny = (y + 0.5) / 512 - 1;
      const radius = Math.hypot(nx, ny), angle = Math.atan2(ny, nx);
      const noise = Math.sin(nx * 71 + Math.sin(ny * 43) * 3)
        * Math.sin(ny * 83 + Math.cos(nx * 37) * 4);
      const spiral = Math.pow(0.5 + 0.5 * Math.cos(angle * 3 - radius * 14 + noise * 0.45), 5);
      const cloud = Math.exp(-radius * radius * 3.2) * (0.14 + spiral * 0.62)
        * (0.75 + noise * 0.25);
      const core = Math.exp(-radius * radius * 90);
      const edge = Math.max(0, 1 - radius) ** 1.5;
      const offset = (y * png.width + x) * 4;
      const warm = Math.min(1, core * 1.5);
      const colors = [125 + warm * 130, 143 + warm * 87, 255 - warm * 70];
      for (let channel = 0; channel < 3; channel++) {
        png.data[offset + channel] = Math.round(colors[channel]);
      }
      png.data[offset + 3] = Math.round(Math.min(1, (cloud + core * 0.7) * edge) * 255);
    }
  }
  return PNG.sync.write(png);
}

if (require.main === module) {
  const filename = path.join(__dirname, '..', 'public', 'images', 'galaxy-nebula.png');
  const bytes = generateGalaxyTexture();
  if (process.argv.includes('--check')) {
    if (!fs.readFileSync(filename).equals(bytes)) throw new Error('Galaxy texture is not reproducible');
  } else {
    fs.writeFileSync(filename, bytes);
  }
  console.log(`Galaxy texture: ${bytes.length} bytes${process.argv.includes('--check') ? ' verified' : ' generated'}`);
}

module.exports = { generateGalaxyTexture };
