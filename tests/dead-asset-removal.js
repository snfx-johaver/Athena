'use strict';

/*
 * Two related facts about dead front-end code, locked in.
 *
 * FIRST: eleven files under public/ were reachable from no page at all -
 * public/js/FoxHead.js, public/js/theme.js, and six public/ui/animations/*.js
 * ES modules. The modules were a third parallel implementation of the same
 * three effects (snow, bubbles, jellyfish). They were deleted after a live
 * browser confirmed none of them was ever requested by www.snfx.nl.
 *
 * SECOND, and the more interesting one: public/index.html LOADED
 * /ui/animations.js and never used it. That file exposes exactly one global,
 * SNFXEffects, with one entry point, init(). Only admin.js ever calls init.
 * The proof was that init() self-creates #effects-canvas when it is missing,
 * and the live main page had no such canvas - so init had demonstrably never
 * run there. Every visitor downloaded ~20KB of animation code that did
 * nothing. The main page's snow, bubbles and jellyfish come from
 * public/js/app.js, which has its own canvas and its own implementation.
 *
 * The central assertion below is therefore not "index.html must not contain
 * this string". It is the rule that was actually broken: a page that loads
 * animations.js must also call SNFXEffects.init. That stays true if the file
 * is ever legitimately reintroduced, and fails if it is added back as dead
 * weight. The remaining animations.js entry now owns the front-page effects
 * and shared navigation runtime; both pages load and initialize it.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let passed = 0;
let failed = 0;

function ok(name, condition, detail) {
  if (condition) {
    passed += 1;
  } else {
    failed += 1;
    console.error(`  FAIL: ${name}${detail ? ` - ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n-- ${title}`);
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

const DELETED = [
  'public/js/FoxHead.js',
  'public/js/theme.js',
  'public/ui/animations/animationManager.js',
  'public/ui/animations/bubbles.js',
  'public/ui/animations/snowflakes.js',
  'public/ui/animations/jellyfish.js',
  'public/ui/animations/helix.js',
  'public/ui/animations/particleSwirl.js',
  'public/js/frost/agentVisuals.js',
  'public/audio/frost-ack-en.mp3',
  'public/audio/frost-ack-nl.mp3',
];

const PAGES = ['public/index.html', 'public/admin/index.html'];

// ---------------------------------------------------------------------------
section('1. the eleven unreachable files are gone and stay gone');

for (const rel of DELETED) {
  ok(`${rel} is deleted`, !exists(rel), 'it was reachable from no page; if it is needed, load it from one');
}
ok(
  'the public/ui/animations/ directory is gone entirely',
  !exists('public/ui/animations'),
  'an empty or partial directory invites the parallel implementation back'
);

// public/ui/theme.js is the LIVE design-system file. Only the public/js/theme.js
// shim was removed, and confusing the two would delete a served asset.
ok('public/ui/theme.js still exists (the live one)', exists('public/ui/theme.js'));
ok('the shared navigation runtime exists', exists('public/ui/animations.js'));
ok('public/js/scene.js still exists', exists('public/js/scene.js'));

// ---------------------------------------------------------------------------
section('2. nothing references the deleted files');

/** Local script/module sources referenced by an HTML page. */
function localScripts(html) {
  const out = [];
  const rx = /<script[^>]*\ssrc=["']([^"']+)["']/g;
  let m;
  while ((m = rx.exec(html)) !== null) {
    if (!/^https?:/i.test(m[1])) out.push(m[1].split('?')[0]);
  }
  return out;
}

const pageHtml = Object.fromEntries(PAGES.map((p) => [p, read(p)]));

for (const rel of DELETED) {
  const web = `/${rel.replace(/^public\//, '')}`;
  for (const page of PAGES) {
    ok(
      `${page} does not load ${web}`,
      !localScripts(pageHtml[page]).includes(web),
      'the file no longer exists, so this would 404'
    );
  }
}

// Also catch an import from JS rather than a script tag, which is how the
// module graph referenced them in the first place.
function allSourceFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'models') continue;
      allSourceFiles(rel, acc);
    } else if (/\.(js|html)$/.test(entry.name)) {
      acc.push(rel);
    }
  }
  return acc;
}

const publicSources = allSourceFiles('public');
ok('the walker found public sources to scan', publicSources.length > 10, `found ${publicSources.length}`);

for (const rel of DELETED) {
  const web = rel.replace(/^public\//, '');
  const referrers = publicSources.filter((src) => {
    const body = read(src);
    // a load, not a passing mention in a comment
    return new RegExp(`(src|from|import\\()\\s*=?\\s*["'\`][^"'\`]*${web.replace(/[.]/g, '\\.')}`).test(body);
  });
  ok(
    `no public/ source loads ${web}`,
    referrers.length === 0,
    `referenced by: ${referrers.join(', ')}`
  );
}

// ---------------------------------------------------------------------------
section('3. both pages initialize the shared animations.js control runtime');

// This is the rule that was broken. Loading a library and never calling its
// only entry point is a silent no-op: the bytes ship, nothing happens, and
// nothing reports it.
for (const page of PAGES) {
  const scripts = localScripts(pageHtml[page]);
  const loadsAnimations = scripts.includes('/ui/animations.js');
  const callsInit = scripts.some((src) => {
    const rel = `public${src}`;
    return exists(rel) && /SNFXNavigation\s*\.\s*init\s*\(/.test(read(rel));
  });
  ok(
    `${page}: loads animations.js (${loadsAnimations}) matches calls SNFXNavigation.init (${callsInit})`,
    loadsAnimations === callsInit,
    loadsAnimations
      ? 'this page ships ~20KB of animation code and never starts it'
      : 'this page calls SNFXNavigation.init but never loads the file that defines it'
  );
}

// State the current expected answer explicitly too, so a change of intent has
// to be deliberate rather than accidental.
ok(
  'the main page loads /ui/animations.js',
  localScripts(pageHtml['public/index.html']).includes('/ui/animations.js'),
  'its effects come from the shared navigation runtime'
);
ok(
  'the admin page loads /ui/animations.js',
  localScripts(pageHtml['public/admin/index.html']).includes('/ui/animations.js'),
  'Admin must use the front-page effects, not a parallel implementation'
);

// The canvas init() needs, and the reason we can prove it never ran on main.
ok(
  'neither page declares the legacy #effects-canvas',
  !/id=["']effects-canvas["']/.test(pageHtml['public/admin/index.html']) &&
    !/id=["']effects-canvas["']/.test(pageHtml['public/index.html'])
);

// ---------------------------------------------------------------------------
section('4. both pages use the front-page effects in the shared runtime');

// If this section ever fails, the wrong implementation was deleted. These
// match the exact statements rather than the bare name: a substring test
// passes against 'jellyfish-canvas-x' and would assert almost nothing.
const appJs = read('public/js/app.js');
const navigationJs = read('public/ui/animations.js');
ok(
  'the shared runtime creates the effects canvas',
  /canvas\.id\s*=\s*['"]jellyfish-canvas['"]/.test(navigationJs),
  'both pages use the same canvas renderer'
);
ok(
  'app.js drives the nav particle canvas',
  /getElementById\(\s*['"]nav-particles['"]\s*\)/.test(appJs)
);
ok(
  'app.js knows about bubbles and snowflakes as features',
  /featureDefaults\s*=\s*\{[^}]*bubbles[^}]*\}/.test(appJs) &&
    /featureDefaults\s*=\s*\{[^}]*snowflakes[^}]*\}/.test(appJs),
  'the main page owns these effects, not the design-system file'
);
ok(
  'the shared runtime contains the bubble and snow render branches',
  /bubblesEnabled/.test(navigationJs) && /snowEnabled/.test(navigationJs),
  'a feature flag with no renderer behind it would be the same silent no-op'
);
// Deliberate boundary: this is a static text check, so it proves the branches
// EXIST, not that they execute. `if (false && bubblesEnabled)` would still
// pass it. That gap is not closable from a unit test with no browser; it was
// closed once, on 2026-09-02, by loading www.snfx.nl and reading the live DOM
// (canvases #webgl, #nav-particles, #jellyfish-canvas present, no
// #effects-canvas). Naming this assertion "actually renders" would have
// claimed evidence it does not have.
ok(
  'app.js does not depend on SNFXEffects',
  !/SNFXEffects/.test(appJs),
  'the main page must not need the file it no longer loads'
);
ok(
  'the main page loads app.js',
  localScripts(pageHtml['public/index.html']).some((s) => s.startsWith('/js/app.js'))
);

const adminJs = read('public/js/admin.js');
for (const [page, source] of [['public/index.html', appJs], ['public/admin/index.html', adminJs]]) {
  ok(`${page} loads the shared runtime`, localScripts(pageHtml[page]).includes('/ui/animations.js'));
  ok(`${page} initializes the shared runtime`, /SNFXNavigation\.init\(/.test(source));
  ok(`${page} has no parallel effects`, !/SNFXEffects\.init\(|class (SoapBubble|Snowflake)/.test(source));
}

// ---------------------------------------------------------------------------
section('5. every public/ui module a page loads must actually be used there');

// Section 3 encodes this rule for animations.js by name. That only catches the
// one instance somebody already found. This derives the rule instead: each
// public/ui/*.js registers a browser global, directly or through UMD, so for any
// page that loads the module, some OTHER script on that page must mention X.
// Written by hand this would have caught public/ui/utils.js -- 2,009 bytes
// exposing SNFXUtils, loaded by both pages, referenced by nothing, while its
// four helpers sat duplicated inline in app.js and admin.js. It was deleted.
const uiDir = path.join(ROOT, 'public/ui');
const uiModules = fs
  .readdirSync(uiDir)
  .filter((f) => f.endsWith('.js'))
  .map((f) => {
    const rel = `public/ui/${f}`;
    const source = read(rel);
    const m = source.match(/window\.(\w+)\s*=/);
    const browser = {};
    if (!m && /^\(function \(root, factory\)/.test(source)) {
      require('node:vm').runInNewContext(source, { window: browser }, { timeout: 1000 });
    }
    return { rel, web: `/ui/${f}`, global: m ? m[1] : Object.keys(browser)[0] || null };
  });

ok(
  'the ui/ module scan found modules to check',
  uiModules.length >= 3,
  `found ${uiModules.length} -- a scan that matched nothing would pass every assertion below`
);

for (const mod of uiModules) {
  ok(
    `${mod.rel} registers a global`,
    mod.global !== null,
    'a ui module with no browser global is not addressable and cannot be shown to be used'
  );
  if (!mod.global) continue;

  for (const page of PAGES) {
    const scripts = localScripts(pageHtml[page]);
    if (!scripts.some((s) => s.split('?')[0] === mod.web)) continue;
    const usedBy = scripts
      .filter((s) => s.split('?')[0] !== mod.web)
      .filter((s) => {
        const rel = `public${s.split('?')[0]}`;
        return exists(rel) && new RegExp(`\\b${mod.global}\\b`).test(read(rel));
      });
    ok(
      `${page} loads ${mod.web} and uses ${mod.global}`,
      usedBy.length > 0,
      `nothing on this page references ${mod.global} -- the file ships and does nothing`
    );
  }
}

ok(
  'public/ui/utils.js is gone',
  !exists('public/ui/utils.js'),
  'it registered SNFXUtils, which no file in the repo ever referenced'
);

// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
