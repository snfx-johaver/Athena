'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const permissions = require('../public/js/frost/sitePermissions.js');

function fakeWindow(states, { stream } = {}) {
  const asked = { media: [], location: 0, queries: [] };
  const win = {
    asked,
    navigator: {
      permissions: { query: async ({ name }) => { asked.queries.push(name); return { state: states[name] }; } },
      mediaDevices: { getUserMedia: async constraints => { asked.media.push(constraints); return stream; } },
      geolocation: { getCurrentPosition: success => { asked.location += 1; success({ coords: {} }); } },
    },
  };
  return win;
}
function fakeStream() {
  const stream = { stopped: 0, getTracks() { return [{ stop: () => { stream.stopped += 1; } }, { stop: () => { stream.stopped += 1; } }]; } };
  return stream;
}

(async () => {
  const promptStates = { geolocation: 'prompt', microphone: 'prompt', camera: 'prompt' };
  const initial = fakeWindow(promptStates);
  let event;
  let elementsCreated = 0;
  initial.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  initial.dispatchEvent = value => { event = value; };
  initial.document = { createElement: () => { elementsCreated += 1; throw new Error('unexpected banner'); } };
  await permissions.start(initial);
  assert.deepEqual(initial.asked.media, [], 'page load must not request media');
  assert.equal(initial.asked.location, 0, 'page load must not request location');
  assert.equal(elementsCreated, 0, 'page load must not display a permission banner');
  assert.equal(event.type, 'snfx:site-permissions');
  assert.deepEqual(event.detail, promptStates);

  // Only "prompt" states are requested, in one media call, and captured tracks stop at once.
  const stream = fakeStream();
  const win = fakeWindow({ geolocation: 'prompt', microphone: 'prompt', camera: 'prompt' }, { stream });
  await permissions.requestPrompted(win, await permissions.queryStates(win));
  assert.deepEqual(win.asked.media, [{ audio: true, video: true }]);
  assert.equal(win.asked.location, 1);
  assert.equal(stream.stopped, 2);

  // Granted and denied are never asked again.
  const settled = fakeWindow({ geolocation: 'granted', microphone: 'denied', camera: 'granted' }, { stream });
  await permissions.requestPrompted(settled, await permissions.queryStates(settled));
  assert.deepEqual(settled.asked.media, []);
  assert.equal(settled.asked.location, 0);

  // Only the still-prompting kind is requested.
  const partial = fakeWindow({ geolocation: 'granted', microphone: 'granted', camera: 'prompt' }, { stream });
  await permissions.requestPrompted(partial, await permissions.queryStates(partial));
  assert.deepEqual(partial.asked.media, [{ audio: false, video: true }]);

  // A missing camera falls back to microphone only instead of failing the whole request.
  const calls = [];
  const noCamera = fakeWindow({ geolocation: 'granted', microphone: 'prompt', camera: 'prompt' });
  noCamera.navigator.mediaDevices.getUserMedia = async constraints => {
    calls.push(constraints);
    if (constraints.video) throw Object.assign(new Error('none'), { name: 'NotFoundError' });
    return stream;
  };
  await permissions.requestMedia(noCamera, true, true);
  assert.deepEqual(calls, [{ audio: true, video: true }, { audio: true, video: false }]);

  // The root Permissions-Policy must allow all three.
  const server = read('server.js');
  const block = server.slice(server.indexOf('permissionsPolicy: {'), server.indexOf('}', server.indexOf('permissionsPolicy: {')));
  for (const name of ['microphone', 'camera', 'geolocation']) {
    assert.match(block, new RegExp(`${name}: \\['self'\\]`), `${name} must be allowed for self`);
  }

  // No user-facing "Audi": the capitalised brand never appears in shipped UI, prompts or server text.
  const hits = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(rel); continue; }
      if (!/\.(js|mjs|cjs|html|css|json|md|txt)$/.test(entry.name) || /package-lock|runtime-lock/.test(entry.name)) continue;
      if (/\bAudi\b/.test(read(rel))) hits.push(rel);
    }
  };
  for (const dir of ['public', 'lib', 'integrations', 'config', 'apps']) if (fs.existsSync(path.join(root, dir))) walk(dir);
  if (/\bAudi\b/.test(server)) hits.push('server.js');
  assert.deepEqual(hits, [], 'user-facing Audi remains');
  assert.match(read('lib/widgetCatalog.js'), /\['audi', 'Car'/);

  // Menu wraps across rows; only phones collapse to the menu button.
  const nav = read('public/ui/styles/navigation.css');
  assert.match(nav, /#nav\.snfx-nav-shell \{[^}]*flex-wrap: wrap/);
  assert.match(nav, /#nav \.snfx-nav-links \{[^}]*flex-wrap: wrap/);
  assert.doesNotMatch(nav, /#nav \.snfx-nav-links \{[^}]*position: absolute/);
  assert.match(nav, /@media \(min-width: 601px\) and \(max-width: 768px\)/);

  // The Cameras chat-header button is gone but the widget and its command remain.
  const frost = read('public/js/frost/Frost.js');
  assert.doesNotMatch(frost, /cameraLauncher/);
  assert.doesNotMatch(read('public/admin/index.html'), /Cameras shortcut beside Widgets/);
  assert.match(read('public/js/frost/widgetContext.js'), /'unifi-cameras', 'Cameras'/);
  console.log('l-site-ui: ok');
})().catch(error => { console.error(error); process.exit(1); });
