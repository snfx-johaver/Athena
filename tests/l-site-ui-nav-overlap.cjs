'use strict';
// Browser check (not part of test:unit): screenshots the public top menu at five widths and
// fails when any nav child overlaps a sibling or is clipped by the viewport.
// Usage: SITE_URL=http://127.0.0.1:3000 node tests/l-site-ui-nav-overlap.cjs [outDir]
const fs = require('node:fs');
const path = require('node:path');

const WIDTHS = [1440, 1280, 1024, 900, 768];

function overlaps(a, b) {
  return a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
}

async function measure(page) {
  return page.evaluate(() => {
    const visible = element => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const items = [...document.querySelectorAll('#nav .snfx-nav-brand, #nav .snfx-nav-links > a, #nav .snfx-nav-controls > *')]
      .filter(visible)
      .map(element => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { label: (element.textContent || element.className || element.id).trim().slice(0, 24), left, right, top, bottom };
      });
    return { items, viewport: document.documentElement.clientWidth };
  });
}

(async () => {
  const { chromium } = require('playwright');
  const base = process.env.SITE_URL || 'http://127.0.0.1:3000';
  const outDir = path.resolve(process.argv[2] || 'nav-overlap');
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  const failures = [];
  for (const width of WIDTHS) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.screenshot({ path: path.join(outDir, `nav-${width}.png`), clip: { x: 0, y: 0, width, height: 260 } });
    const { items, viewport } = await measure(page);
    if (items.length < 2) failures.push(`${width}: no nav items measured`);
    items.forEach((item, index) => {
      if (item.left < -0.5 || item.right > viewport + 0.5) failures.push(`${width}: ${item.label} clipped`);
      for (const other of items.slice(index + 1)) {
        if (overlaps(item, other)) failures.push(`${width}: ${item.label} overlaps ${other.label}`);
      }
    });
    await page.close();
  }
  await browser.close();
  if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
  console.log('nav overlap: ok at ' + WIDTHS.join('/'));
})().catch(error => { console.error(error); process.exit(1); });
