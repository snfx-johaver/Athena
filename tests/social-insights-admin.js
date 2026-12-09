'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function main() {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/admin.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../public/admin/index.html'), 'utf8');
  const dashboard = fs.readFileSync(path.join(__dirname, '../public/js/social-insights.js'), 'utf8');
  const begin = source.indexOf('  const socialReportState = {');
  const end = source.indexOf('  // ---- DATABASE & SERVICES PANEL ----', begin);
  assert.ok(begin > 0 && end > begin, 'lift the actual report-settings controller');
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', checked: false, disabled: true, textContent: '', className: '',
      listeners: new Map(), addEventListener(name, fn) { this.listeners.set(name, fn); },
    });
    return elements.get(id);
  };
  let saved = { propertyId: '12345', credentialsConfigured: true, linkedinAnalyticsEnabled: false };
  let linkedin = { clientId: 'fixture-id', clientSecret: '••••••••', redirectUri: 'https://fixture.invalid/callback',
    profileAccess: 'openid', analyticsEnabled: false, sharedConnection: false };
  let failure = null, invalidResponse = false, confirm = true;
  let connectionRefreshes = 0, closeHelp;
  let helpHovered = false;
  const requests = [];
  const help = { open: false, dataset: {}, listeners: new Map(),
    matches: () => helpHovered,
    offsetWidth: 26.4,
    getBoundingClientRect: () => ({ left: 110, right: 131.12, width: 21.12 }),
    addEventListener(name, fn) { this.listeners.set(name, fn); },
    querySelector: selector => selector === 'div' ? helpBody : summary };
  const helpBody = { style: {}, getBoundingClientRect: () => ({ width: 261.6 }) };
  const summary = { focused: false, listeners: new Map(),
    addEventListener(name, fn) { this.listeners.set(name, fn); },
    focus() { this.focused = true; } };
  const context = {
    compactAdminHelp() {}, initAdminActions() {},
    setTimeout: fn => { closeHelp = fn; }, clearTimeout() {},
    document: { getElementById: element, querySelectorAll: () => [help] },
    window: { confirm: () => confirm, innerWidth: 375 },
    csrfToken: '',
    headers: () => ({ 'X-CSRF-Token': context.csrfToken }),
    fetchCsrf: async () => { context.csrfToken = 'fixture-csrf'; },
    checkDbStatus: async () => { connectionRefreshes++; },
    fetch: async (url, init) => {
      requests.push({ url, ...init });
      const body = init.body && JSON.parse(init.body);
      if (!failure && body?.linkedin) linkedin = { ...linkedin, ...body.linkedin, clientSecret: '••••••••' };
      if (!failure && body) {
        if (body.propertyId !== undefined) saved.propertyId = body.propertyId;
        if (body.serviceAccountJson) saved.credentialsConfigured = true;
        if (body.clearCredentials) saved.credentialsConfigured = false;
        if (body.linkedinAnalyticsEnabled !== undefined) saved.linkedinAnalyticsEnabled = body.linkedinAnalyticsEnabled;
      }
      return { ok: !failure, json: async () => invalidResponse ? {} : failure ? { error: failure }
        : url.endsWith('/admin/settings') ? { linkedin: { ...linkedin } } : { ...saved } };
    },
  };
  vm.createContext(context);
  const helpSource = source.match(/^  function initAdminHelp\(root = document\)[\s\S]*?^  \}/m)?.[0];
  assert.ok(helpSource, 'execute the shared help controller');
  vm.runInContext(helpSource, context);
  vm.runInContext(source.slice(begin, end), context);
  context.initAdminHelp();
  help.listeners.get('pointerenter')({ pointerType: 'touch' });
  assert.equal(help.open, false, 'touch uses native disclosure activation, not hover');
  help.listeners.get('pointerenter')({ pointerType: 'mouse' });
  assert.equal(help.open, true, 'mouse hover opens help');
  help.listeners.get('toggle')();
  assert.ok(Math.abs(Number.parseFloat(helpBody.style.left) + 107.5) < 0.01,
    'mobile tooltip positioning compensates for the shared 80% root zoom');
  help.listeners.get('pointerleave')();
  assert.equal(help.open, true, 'a brief pointer gap must not close help before its portal links can be reached');
  helpHovered = true;
  closeHelp();
  assert.equal(help.open, true, 'hovering the help content keeps portal links available');
  helpHovered = false;
  closeHelp();
  assert.equal(help.open, false, 'leaving hover closes unpinned help');
  help.listeners.get('pointerenter')({ pointerType: 'mouse' });
  let prevented = false;
  summary.listeners.get('click')({ preventDefault() { prevented = true; } });
  help.listeners.get('pointerleave')();
  closeHelp();
  assert.equal(prevented, true);
  assert.equal(help.open, true, 'click pins hovered help for reading');
  help.listeners.get('keydown')({ key: 'Escape' });
  assert.equal(help.open, false);
  assert.equal(summary.focused, true, 'Escape restores help-button focus');
  const run = code => vm.runInContext(code, context);
  const state = group => run(`socialReportState.${group}`);
  const googleKey = element('int-ga-report-key');
  await run("saveSocialReportAccess('google')");
  assert.equal(requests.length, 0, 'cannot save before settings have loaded');
  await run("loadSocialReportAccess('google')");
  assert.equal(element('int-ga-property').value, '12345');
  assert.equal(googleKey.value, '', 'stored credentials are never filled into the browser');
  assert.match(element('int-ga-report-key-state').textContent, /stored/);
  await run("loadSocialReportAccess('linkedin')");
  assert.equal(element('db-li-analytics').checked, false);
  assert.equal(element('db-li-client-id').value, linkedin.clientId);
  assert.equal(element('db-li-profile-access').value, 'openid');
  assert.equal(element('db-li-shared').checked, false);

  element('int-ga-property').value = '67890';
  googleKey.value = 'fixture-replacement';
  googleKey.listeners.get('input')();
  await run("loadSocialReportAccess('google')");
  assert.equal(googleKey.value, 'fixture-replacement', 'automatic reload preserves dirty input');
  await run("saveSocialReportAccess('google')");
  assert.deepEqual(JSON.parse(requests.at(-1).body),
    { propertyId: '67890', serviceAccountJson: 'fixture-replacement' });
  assert.equal(requests.at(-1).headers['X-CSRF-Token'], 'fixture-csrf');
  assert.equal(googleKey.value, '', 'successful writes clear the pasted key');
  assert.equal(saved.linkedinAnalyticsEnabled, false, 'Google saves never change LinkedIn permission');

  element('db-li-analytics').checked = true;
  element('db-li-shared').checked = true;
  element('db-li-client-id').value = 'unified-app';
  element('db-li-client-secret').value = 'fixture-new-secret';
  element('db-li-profile-access').value = 'basic';
  element('db-li-profile-access').listeners.get('input')();
  await run("loadSocialReportAccess('linkedin')");
  assert.equal(element('db-li-client-id').value, 'unified-app', 'automatic reload preserves connection edits');
  await run("saveSocialReportAccess('linkedin')");
  assert.equal(requests.at(-1).url, '/social/api/admin/settings');
  assert.deepEqual(JSON.parse(requests.at(-1).body), { linkedin: {
    clientId: 'unified-app', clientSecret: 'fixture-new-secret', redirectUri: linkedin.redirectUri,
    profileAccess: 'basic', analyticsEnabled: true, sharedConnection: true,
  } }, 'credentials, profile mode and analytics preference use a single provider-only save');
  assert.equal(element('db-li-client-secret').value, '••••••••', 'successful writes replace the pasted secret with its mask');
  assert.equal(element('db-li-shared').checked, true, 'shared scope persists through the same provider-only save');
  assert.equal(connectionRefreshes, 1, 'saving the connection refreshes the actual status table immediately');
  assert.equal(state('linkedin').dirty, false);
  assert.equal(saved.propertyId, '67890', 'LinkedIn saves never change Google property/key');
  assert.match(element('db-li-report-status').textContent, /Reconnect.*permissions/);
  googleKey.value = '';
  await run("saveSocialReportAccess('google')");
  assert.equal(saved.credentialsConfigured, true, 'blank key preserves saved access');
  confirm = false;
  const beforeClear = requests.length;
  await run("saveSocialReportAccess('google', true)");
  assert.equal(requests.length, beforeClear, 'removal requires confirmation');
  confirm = true;
  await run("saveSocialReportAccess('google', true)");
  assert.deepEqual(JSON.parse(requests.at(-1).body), { clearCredentials: true });
  assert.equal(saved.credentialsConfigured, false);
  assert.equal(linkedin.analyticsEnabled, true);

  failure = 'Storage unavailable';
  element('db-li-client-secret').value = 'keep-on-failure';
  element('db-li-client-secret').listeners.get('input')();
  await run("saveSocialReportAccess('linkedin')");
  assert.equal(element('db-li-client-secret').value, 'keep-on-failure');
  assert.equal(state('linkedin').dirty, true);
  assert.equal(element('db-li-report-status').className, 'status-msg error');
  state('linkedin').dirty = false;
  await run("loadSocialReportAccess('linkedin')");
  assert.equal(element('db-li-report-save').disabled, true);
  assert.equal(element('db-li-link-btn').disabled, true, 'unreadable credentials cannot start consent');
  assert.equal(element('db-li-shared').disabled, true, 'unreadable scope cannot be overwritten');
  assert.equal(element('db-li-report-reload').disabled, false);
  failure = null;
  invalidResponse = true;
  await run("loadSocialReportAccess('linkedin')");
  assert.equal(state('linkedin').loaded, false, 'a successful malformed response cannot overwrite LinkedIn credentials');
  invalidResponse = false;
  await run("loadSocialReportAccess('linkedin')");
  assert.equal(element('db-li-link-btn').disabled, false);
  failure = 'Storage unavailable';
  googleKey.value = 'keep-on-failure';
  await run("saveSocialReportAccess('google')");
  assert.equal(googleKey.value, 'keep-on-failure');
  assert.equal(element('int-ga-report-status').className, 'status-msg error');
  assert.equal(state('google').busy, false);
  state('google').dirty = false;
  await run("loadSocialReportAccess('google')");
  assert.equal(element('int-ga-report-save').disabled, true, 'unreadable settings cannot be overwritten');
  assert.equal(element('int-ga-report-reload').disabled, false, 'failed reads remain recoverable');
  failure = null;
  invalidResponse = true;
  await run("loadSocialReportAccess('google')");
  assert.equal(state('google').loaded, false, 'success-shaped invalid responses do not enable writes');
  assert.match(element('int-ga-report-status').textContent, /Invalid report settings/);
  invalidResponse = false;
  await run("loadSocialReportAccess('google')");
  assert.equal(element('int-ga-report-save').disabled, false);

  for (const label of ['Google measurement ID', 'GA4 property ID', 'Google report key', 'LinkedIn analytics permission']) {
    assert.ok(html.includes(`aria-label="Help: ${label}"`), 'keyboard/touch help: ' + label);
  }
  for (const guidance of ['Property Details', 'Data Streams', 'Google Analytics Data API',
    'Property Access Management', 'Viewer', 'OAuth 2.0 scopes', 'r_member_postAnalytics']) {
    assert.ok(html.includes(guidance), 'provider setup location: ' + guidance);
  }
  const setup = html.match(/<ol[^>]+aria-label="Google reporting setup">([\s\S]*?)<\/ol>/)?.[1];
  assert.ok(setup, 'Google setup steps are retained');
  assert.match(html, /aria-label="Help: Google reporting setup"[\s\S]*?<ol[^>]+aria-label="Google reporting setup">/,
    'verbose Google steps belong to inline help');
  for (const url of ['https://analytics.google.com/analytics/web/',
    'https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com',
    'https://console.cloud.google.com/iam-admin/serviceaccounts']) {
    assert.ok(setup.includes(`href="${url}" target="_blank" rel="noopener noreferrer"`),
      'safe, direct Google setup link: ' + url);
  }
  assert.ok(setup.includes('without Google Cloud project roles'));
  assert.match(html, /href="\/\?socialView=insights&amp;insightTab=website#social"/);
  const linkedinSetup = html.match(/<ol[^>]+aria-label="LinkedIn connection setup">([\s\S]*?)<\/ol>/)?.[1];
  assert.ok(linkedinSetup, 'LinkedIn setup steps are retained');
  assert.match(html, /aria-label="Help: LinkedIn connection setup"[\s\S]*?<ol[^>]+aria-label="LinkedIn connection setup">/,
    'verbose LinkedIn steps belong to inline help');
  for (const url of ['https://www.linkedin.com/developers/apps',
    'https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access',
    'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics']) {
    assert.ok(linkedinSetup.includes(`href="${url}" target="_blank" rel="noopener noreferrer"`),
      'safe official LinkedIn setup link: ' + url);
  }
  assert.ok(linkedinSetup.includes('same app') && linkedinSetup.includes('OAuth 2.0 scopes'));
  assert.ok(linkedinSetup.includes('Leave analytics off while approval is pending'));
  assert.ok(linkedinSetup.includes("does not renew Athena's saved access token"));
  assert.ok(source.includes("void loadSocialReportAccess('google');"));
  assert.ok(source.includes("void loadSocialReportAccess('linkedin');"));
  assert.ok(dashboard.includes('/admin/#integrations/analytics'));
  assert.ok(dashboard.includes('/admin/#integrations/social'));
  assert.ok(!dashboard.includes('id="siCredentials"'), 'Admin is the sole report-credentials UI');
  console.log('Social insights Admin: provider-isolated encrypted-settings requests, CSRF, retention, failure/retry controls and accessible setup guidance passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
