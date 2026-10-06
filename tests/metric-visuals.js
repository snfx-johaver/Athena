'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const adminJs = fs.readFileSync(path.join(root, 'public', 'js', 'admin.js'), 'utf8');
const adminCss = fs.readFileSync(path.join(root, 'public', 'css', 'admin.css'), 'utf8');
const siteCss = fs.readFileSync(path.join(root, 'public', 'css', 'style.css'), 'utf8');
const frostCss = fs.readFileSync(path.join(root, 'public', 'ui', 'styles', 'frost-command-center.css'), 'utf8');
const tubeqrCss = fs.readFileSync(path.join(root, 'public', 'apps', 'tubeqr', 'tubeqr.css'), 'utf8');
const adminHtml = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8');
const siteHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const tubeqrHtml = fs.readFileSync(path.join(root, 'public', 'apps', 'tubeqr', 'index.html'), 'utf8');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    throw error;
  }
}

console.log('metric visual system');

check('both Admin doughnuts use the shared glow plugin and motion preference', () => {
  assert.match(adminJs, /const snfxChartGlow = \{/);
  assert.strictEqual((adminJs.match(/plugins: \[snfxChartGlow\]/g) || []).length, 2);
  assert.match(adminJs, /prefers-reduced-motion: reduce/);
  assert.strictEqual((adminJs.match(/animation: chartMotionAllowed/g) || []).length, 2);
  assert.strictEqual((adminJs.match(/\bborderColor: 'transparent'/g) || []).length, 2);
  assert.strictEqual((adminJs.match(/hoverBorderColor: 'transparent'/g) || []).length, 2);
  assert.strictEqual((adminJs.match(/\bborderWidth: 0/g) || []).length, 2);
  assert.strictEqual((adminJs.match(/hoverBorderWidth: 0/g) || []).length, 2);
  assert.doesNotMatch(adminJs, /borderColor: 'rgba\(12, 12, 20/);
});

check('Admin charts and measured bars share glow and restrained animation', () => {
  assert.match(adminCss, /\.dash-chart-wrap::before[\s\S]*animation: chartAura/);
  assert.match(adminCss, /\.dash-bar-fill[\s\S]*box-shadow:/);
  assert.match(adminCss, /\.dash-bar-fill::after[\s\S]*animation: barShimmer/);
  assert.doesNotMatch(adminJs, /generateSparkData|drawSparkline|setRing\(/);
  assert.doesNotMatch(adminHtml, /dash-stat-spark|dash-stat-ring/);
  assert.doesNotMatch(adminJs, /memRss\s*\/\s*512/);
});

check('Admin dashboard visualizes only measured values and real proportions', () => {
  assert.doesNotMatch(adminJs, /generateSparkData|drawSparkline|spark-(?:posts|published|drafts|pages)/);
  assert.doesNotMatch(adminHtml, /class="dash-stat-spark"/);
  assert.doesNotMatch(adminJs, /memRss\s*\/\s*512|animateBar\('bar-rss'/);
  assert.doesNotMatch(adminHtml, /id="bar-rss"/);
  assert.match(adminHtml, /Current process resident set; no memory limit reported\./);
  assert.match(adminHtml, /id="dash-server-badge" data-state="checking"/);
  assert.match(adminJs, /setDashboardServerState\('online', 'Online', uptime\)/);
  assert.match(adminJs, /setDashboardServerState\('unavailable', 'Unavailable', 'No dashboard data'\)/);
  assert.match(adminJs, /animateCounter\('ds-pages', data\.pages\.visible\)/);
  assert.match(adminJs, /`\$\{data\.pages\.visible\} of \$\{data\.pages\.total\} pages visible`/);
  assert.doesNotMatch(adminHtml, /id="(?:dash-db-posts|dash-db-accounts|db-size-total|db-size-tables|db-size-indexes)">—</);
  assert.match(adminJs, /Database storage metrics unavailable\./);
});

check('Admin chart and ring neutrals follow theme tokens', () => {
  assert.doesNotMatch(adminJs, /labels:\s*\{\s*color:\s*'#999'/);
  assert.strictEqual((adminJs.match(/labels: \{ color: themeMutedColor\(\)/g) || []).length, 2);
  assert.match(adminCss, /\.dash-ring-bg\s*\{[^}]*var\(--text\)/s);
  assert.match(adminJs, /window\.addEventListener\('snfx-theme-change'/);
});

check('Admin dashboard visualizes only measured values and real proportions', () => {
  assert.doesNotMatch(adminJs, /generateSparkData|drawSparkline|spark-(?:posts|published|drafts|pages)/);
  assert.doesNotMatch(adminHtml, /class="dash-stat-spark"/);
  assert.doesNotMatch(adminJs, /memRss\s*\/\s*512|animateBar\('bar-rss'/);
  assert.doesNotMatch(adminHtml, /id="bar-rss"/);
  assert.match(adminHtml, /Current process resident set; no memory limit reported\./);
  assert.match(adminHtml, /id="dash-server-badge" data-state="checking"/);
  assert.match(adminJs, /setDashboardServerState\('online', 'Online', uptime\)/);
  assert.match(adminJs, /setDashboardServerState\('unavailable', 'Unavailable', 'No dashboard data'\)/);
  assert.match(adminJs, /animateCounter\('ds-pages', data\.pages\.visible\)/);
  assert.match(adminJs, /`\$\{data\.pages\.visible\} of \$\{data\.pages\.total\} pages visible`/);
  assert.doesNotMatch(adminHtml, /id="(?:dash-db-posts|dash-db-accounts|db-size-total|db-size-tables|db-size-indexes)">—</);
  assert.match(adminJs, /Database storage metrics unavailable\./);
});

check('Admin chart and ring neutrals follow theme tokens', () => {
  assert.doesNotMatch(adminJs, /labels:\s*\{\s*color:\s*'#999'/);
  assert.strictEqual((adminJs.match(/labels: \{ color: themeMutedColor\(\)/g) || []).length, 2);
  assert.match(adminCss, /\.dash-ring-bg\s*\{[^}]*var\(--text\)/s);
  assert.match(adminJs, /window\.addEventListener\('snfx-theme-change'/);
});

check('public rings and progress bars use the same visual language', () => {
  assert.match(siteCss, /\.social-ring-fill[\s\S]*animation: metricGlow/);
  assert.match(siteCss, /\.loader-fill::after[\s\S]*animation: metricShimmer/);
  assert.match(frostCss, /\.frost-cc-metric-ring[\s\S]*animation: frost-cc-metric-glow/);
  assert.match(tubeqrCss, /#download-progress \.progress-fill::after[\s\S]*tubeqrMetricShimmer/);
});

check('every ambient metric animation has a reduced-motion override', () => {
  assert.match(adminCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.dash-chart-wrap::before/);
  assert.match(siteCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.social-ring-fill/);
  assert.match(frostCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.frost-cc-metric-ring/);
  assert.match(tubeqrCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.progress-fill::after/);
});

check('all changed visual assets advance their cache versions', () => {
  for (const [html, asset, minimum] of [
    [adminHtml, 'admin.css', 37],
    [adminHtml, 'admin.js', 85],
    [siteHtml, 'style.css', 46],
    [siteHtml, 'frost-command-center.css', 15],
    [siteHtml, 'tubeqr.css', 3],
    [tubeqrHtml, 'style.css', 46],
    [tubeqrHtml, 'tubeqr.css', 3],
  ]) {
    const match = html.match(new RegExp(`${asset.replace(/\./g, '\\.')}\\?v=(\\d+)`));
    assert.ok(match, `${asset} must have a cache version`);
    assert.ok(Number(match[1]) >= minimum, `${asset} must be at least v${minimum}`);
  }
});

console.log(`\n${passed} metric visual checks passed.`);
