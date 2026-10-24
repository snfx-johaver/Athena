'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');

const PALETTES = {
  space: [[6, 16, 40], [56, 164, 244], [208, 246, 255]],
  gaia: [[3, 38, 28], [28, 198, 117], [184, 255, 217]],
  technology: [[9, 18, 34], [48, 132, 185], [136, 255, 237]],
};

function generate(theme) {
  const palette = PALETTES[theme];
  if (!palette) throw new Error(`Unknown texture palette: ${theme}`);
  const png = new PNG({ width: 256, height: 256 });
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const nx = (x + 0.5) / 128 - 1;
      const ny = 1 - (y + 0.5) / 128;
      const radius = nx * nx + ny * ny;
      const nz = Math.sqrt(Math.max(0, 1 - radius));
      const diffuse = Math.max(0, -0.42 * nx + 0.55 * ny + 0.72 * nz);
      const highlight = Math.pow(Math.max(0, -0.3 * nx + 0.4 * ny + 0.866 * nz), 34);
      const rim = Math.pow(1 - nz, 3) * 0.28;
      const light = Math.min(1, 0.08 + diffuse * 0.68 + rim);
      const band = theme === 'technology' ? Math.pow(Math.max(0, Math.cos((ny + nx * 0.15) * 48)), 16) * 0.08 : 0;
      const offset = (y * png.width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const shade = palette[0][channel] * (1 - light) + palette[1][channel] * light;
        png.data[offset + channel] = Math.round(Math.min(255,
          shade * (1 - highlight) + palette[2][channel] * (highlight + band)));
      }
      png.data[offset + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

if (require.main === module) {
  for (const theme of Object.keys(PALETTES)) {
    const filename = path.join(__dirname, '..', 'public', 'images', `theme-${theme}-matcap.png`);
    const bytes = generate(theme);
    if (process.argv.includes('--check')) {
      if (!fs.readFileSync(filename).equals(bytes)) throw new Error(`Texture is not reproducible: ${filename}`);
    } else {
      fs.writeFileSync(filename, bytes);
    }
    console.log(`${theme}: ${bytes.length} bytes${process.argv.includes('--check') ? ' verified' : ' generated'}`);
  }
}

module.exports = { generate, PALETTES };
