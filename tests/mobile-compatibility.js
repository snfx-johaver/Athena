'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const site = read('public/css/style.css');
const index = read('public/index.html');
const admin = read('public/css/admin.css');
const frost = read('public/ui/styles/frost-command-center.css');
const architecture = read('public/apps/architecture/architecture.css');
const tubeqr = read('public/apps/tubeqr/tubeqr.css');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nmobile compatibility');

check('the root clips accidental horizontal overflow', () => {
  assert.match(site, /html\s*\{[^}]*overflow-x:\s*clip/);
});

check('mobile sections use the dynamic viewport and safe areas', () => {
  assert.match(site, /min-height:\s*100dvh/);
  assert.match(site, /env\(safe-area-inset-top/);
  assert.match(site, /env\(safe-area-inset-bottom/);
});

check('public mobile navigation has 44px targets', () => {
  assert.match(site, /\.nav-menu\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
  assert.match(site, /\.mobile-menu a\s*\{[^}]*min-height:\s*44px/);
});

check('login and reader controls have 44px targets', () => {
  assert.match(site, /\.login-modal input,[^]*?\.contact-links a\s*\{[^}]*min-height:\s*44px/);
  assert.match(admin, /\.login-back,[^]*?\.login-card \.btn,[^]*?\{[^}]*min-height:\s*44px/);
});

check('long contact links fit and wrap on narrow phones', () => {
  assert.match(site, /@media \(max-width: 480px\)[^]*?\.contact-links a\s*\{[^}]*max-width:\s*100%[^}]*overflow-wrap:\s*anywhere/);
});

check('the social scheduler releases intrinsic widths on phones', () => {
  assert.match(site, /\.social-main,[^]*?\.social-formatter-preview\s*\{[^}]*min-width:\s*0/);
  assert.match(site, /@media \(max-width: 768px\)[^]*?\.social-stats-grid\s*\{[^}]*grid-template-columns:\s*1fr/);
  assert.match(site, /@media \(max-width: 768px\)[^]*?\.social-picker-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(site, /@media \(max-width: 768px\)[^]*?\.social-recent-item \.content\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

check('scheduler icon controls and fields are labelled', () => {
  assert.match(index, /id="socialCalPrev" aria-label="Previous month"/);
  assert.match(index, /id="socialCalNext" aria-label="Next month"/);
  assert.match(index, /id="socialRemoveImg"[^>]*aria-label="Remove uploaded image"/);
  for (const id of ['socialPostTitle', 'socialPostLinkedInUrl', 'socialPickDate', 'socialPickTime', 'socialFileInput']) {
    assert.match(index, new RegExp(`id="${id}"[^>]*aria-label=`), `${id} lacks an accessible name`);
  }
});

check('Frost keeps safe areas and usable controls on phones', () => {
  assert.match(frost, /\.frost-cc-surface\s*\{[^}]*safe-area-inset-top/);
  assert.match(frost, /\.frost-cc-widget-control\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-widget-heading\s*\{[^}]*padding-right:\s*0[^}]*margin-bottom:\s*60px/);
  assert.match(frost, /@media \(max-width: 900px\)[^]*?grid-template-rows:\s*minmax\(clamp\(360px, 58dvh, 560px\), auto\) auto auto/);
  assert.doesNotMatch(frost, /@media \(max-width: 900px\)[^]*?max-height:\s*34vh/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-main\s*\{[^}]*min-height:\s*clamp\(360px, 58dvh, 520px\)/);
  assert.match(frost, /\.frost-cc-active \.frost-search-toggle,[^]*?\.frost-cc-active \.frost-panel > \.frost-close-btn\s*\{[^}]*min-height:\s*44px/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-catalog\s*\{[^}]*width:\s*100%[^}]*max-height:\s*100dvh/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-catalog-item\s*\{[^}]*grid-template-columns:\s*1fr/);
});

check('CONTROL: the prior chat-dominant mobile grid fails discoverability', () => {
  const prior = frost
    .replace('minmax(clamp(360px, 58dvh, 560px), auto) auto auto', 'minmax(70vh, 1fr) auto auto')
    .replace('max-height: none;', 'max-height: 34vh;');
  assert.doesNotMatch(prior, /grid-template-rows:\s*minmax\(clamp\(360px, 58dvh, 560px\), auto\) auto auto/);
  assert.match(prior, /max-height:\s*34vh/);
});

check('embedded apps retain mobile-sized controls', () => {
  assert.match(architecture, /\.arch-expand-all\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
  assert.match(architecture, /\.arch-tab\s*\{[^}]*min-height:\s*44px/);
  assert.match(tubeqr, /\.tubeqr-back\s*\{[^}]*min-height:\s*44px/);
});

console.log(`\n  ${checks} checks passed\n`);
