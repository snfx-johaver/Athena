'use strict';

/*
 * Guards the interaction between package.json's `prepare` lifecycle script and
 * the Dockerfile's dependency stage.
 *
 * Why this exists: npm runs `prepare` during `npm ci` EVEN WITH --omit=dev.
 * Verified empirically - a package.json whose prepare points at a missing file
 * fails `npm ci --omit=dev` with exit 1, not a warning.
 *
 * The deps stage historically did:
 *     COPY package*.json ./
 *     RUN npm ci --omit=dev
 *
 * so the ONLY files present were package.json and package-lock.json. The
 * original prepare was an inline `node -e` with an existsSync guard, which
 * survived that. Replacing it with `node scripts/install-git-hooks.js` broke
 * the image build, because that file was not copied - and was additionally
 * listed in .dockerignore. The break was invisible in CI (which does not build
 * the image) and would only have surfaced at deploy time.
 *
 * The rule these assertions encode: if `prepare` executes a file from the
 * repository, that file must be present in the deps stage before the install
 * runs. The fix is to copy it, NOT to wrap prepare in a try/catch - a silent
 * catch would restore the exact failure mode this repo has been removing
 * elsewhere (a guard that cannot report that it did nothing).
 */

const fs = require('fs');
const path = require('path');
const os = require('node:os');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
let passed = 0;
let failed = 0;

function check(name, condition, detail) {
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

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
const dockerignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8');

/**
 * Pull repo-relative script paths out of a lifecycle command. Only paths that
 * actually exist on disk are returned, so `node -e "..."` inline programs and
 * bare binary names do not produce false positives.
 */
function referencedFiles(command) {
  if (!command) return [];
  const tokens = command.split(/[\s"']+/).filter(Boolean);
  const found = [];
  for (const token of tokens) {
    if (!/[./]/.test(token)) continue;
    if (token.startsWith('-')) continue;
    const rel = token.replace(/^\.\//, '');
    if (!/\.(js|cjs|mjs|sh)$/.test(rel)) continue;
    if (fs.existsSync(path.join(ROOT, rel))) found.push(rel);
  }
  return found;
}

// ---------------------------------------------------------------------------
section('1. the prepare script and the file it runs');

const prepare = pkg.scripts && pkg.scripts.prepare;
check('package.json defines a prepare script', typeof prepare === 'string' && prepare.length > 0);

const prepareFiles = referencedFiles(prepare);
check(
  'prepare references at least one real file in the repo',
  prepareFiles.length > 0,
  `parsed nothing out of: ${prepare}`
);
check(
  'prepare runs scripts/install-git-hooks.js',
  prepareFiles.includes('scripts/install-git-hooks.js'),
  `found: ${JSON.stringify(prepareFiles)}`
);

// Regression: the Windows-broken form must not come back. Node refuses to
// spawn a .cmd without a shell, which is what made npm ci fail with EINVAL.
check(
  'prepare does not spawn a .cmd shim',
  !/husky\.cmd/.test(prepare),
  'a .cmd shim cannot be spawned by Node without a shell (EINVAL)'
);

// ---------------------------------------------------------------------------
section('2. the deps stage copies it before installing');

const lines = dockerfile.split(/\r?\n/);
const installIndex = lines.findIndex((l) => /^\s*RUN\b.*\bnpm (ci|install)\b/.test(l));
check('Dockerfile has a line that runs npm ci/install', installIndex !== -1);

const copiesBeforeInstall = lines
  .slice(0, installIndex === -1 ? 0 : installIndex)
  .filter((l) => /^\s*COPY\b/.test(l))
  .map((l) => l.replace(/^\s*COPY\s+/, '').split(/\s+/).slice(0, -1))
  .flat();

check(
  'something is copied before the install runs',
  copiesBeforeInstall.length > 0,
  'no COPY precedes the install, so only an empty context is available'
);

function copiedBeforeInstall(relFile) {
  return copiesBeforeInstall.some((pattern) => {
    const p = pattern.replace(/^\.\//, '').replace(/\/$/, '');
    if (p === relFile) return true;
    if (relFile.startsWith(`${p}/`)) return true;
    // package*.json style globs
    if (p.includes('*')) {
      const rx = new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*')}$`);
      return rx.test(relFile);
    }
    return false;
  });
}

for (const file of prepareFiles) {
  check(
    `deps stage copies ${file} before npm ci`,
    copiedBeforeInstall(file),
    `COPY targets before install were: ${JSON.stringify(copiesBeforeInstall)}`
  );
}

// The historical bug in one assertion: package*.json alone is not enough.
check(
  'the deps stage copies more than just package*.json',
  copiesBeforeInstall.some((p) => !/package\*?\.json/.test(p)),
  'with only package*.json present, prepare cannot find its script'
);

// ---------------------------------------------------------------------------
section('3. .dockerignore does not exclude the prepare script');

const ignorePatterns = dockerignore
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));

function ignoredBy(relFile) {
  return ignorePatterns.filter((pattern) => {
    if (pattern.startsWith('!')) return false;
    const p = pattern.replace(/^\.\//, '').replace(/\/$/, '');
    if (!p) return false;
    if (p === relFile) return true;
    if (relFile.startsWith(`${p}/`)) return true;
    return false;
  });
}

for (const file of prepareFiles) {
  const hits = ignoredBy(file);
  check(
    `.dockerignore does not exclude ${file}`,
    hits.length === 0,
    `excluded by: ${JSON.stringify(hits)}`
  );
}

// Directly name the mistake that was made, so re-adding it fails loudly rather
// than only failing the generic rule above.
check(
  '.dockerignore has no bare scripts/ entry',
  !ignorePatterns.includes('scripts/') && !ignorePatterns.includes('scripts'),
  'scripts/ was ignored once and broke the image build'
);

// ---------------------------------------------------------------------------
section('4. the copied script is safe to run in the image build context');

const installer = fs.readFileSync(path.join(ROOT, 'scripts', 'install-git-hooks.js'), 'utf8');

// In the deps stage husky is omitted (--omit=dev) and .git is not in the build
// context, so both of the installer's intentional skip paths are taken. If
// either became a hard failure, the image build would break.
check(
  'installer treats a missing husky as a skip, not an error',
  /husky/i.test(installer) && /skip/i.test(installer)
);
check(
  'installer treats a missing .git as a skip, not an error',
  /\.git/.test(installer) && /skip/i.test(installer)
);
check(
  'installer sets process.exitCode rather than calling process.exit',
  /process\.exitCode/.test(installer) && !/process\.exit\(/.test(installer),
  'process.exit would truncate pending stdout during npm ci'
);

section('5. production hooks exclude only the redundant yt-dlp downloader');

const installLine = lines[installIndex].replace(/^\s*RUN\s+/, '');
const installCommands = installLine.split(/\s+&&\s+/).map(command => command.split(/\s+/));
check('locked dependency installation skips automatic hooks',
  installCommands[0].join(' ') === 'npm ci --omit=dev --ignore-scripts');
check('required native hooks are explicitly rebuilt',
  installCommands[1]?.join(' ') === 'npm rebuild --omit=dev bcrypt msgpackr-extract');
check('root prepare remains explicit', installCommands[2]?.join(' ') === 'npm run prepare');
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
const hooks = packages => Object.entries(packages)
  .filter(([, entry]) => entry.hasInstallScript && !entry.dev)
  .map(([name]) => name.replace(/^node_modules\//, '')).sort();
const expectedHooks = ['bcrypt', 'msgpackr-extract', 'ytdlp-nodejs'];
const reviewedHooks = packages => JSON.stringify(hooks(packages)) === JSON.stringify(expectedHooks);
check('every production install hook is covered by the explicit Docker policy', reviewedHooks(lock.packages));
check('new production hooks cannot be silently omitted', !reviewedHooks({
  ...lock.packages, 'node_modules/planted-native-addon': { hasInstallScript: true },
}));
check('Docker wrapper uses the pinned system executable',
  /YTDLP_BINARY_PATH=\/usr\/local\/bin\/yt-dlp/.test(dockerfile));

const router = fs.readFileSync(path.join(ROOT, 'apps', 'tubeqr', 'router.js'), 'utf8');
const binarySource = router.slice(router.indexOf('const isWindows ='), router.indexOf('const FFMPEG_LOCAL ='));
const wrapperSource = router.slice(router.indexOf('let ytdlp;'), router.indexOf('// Set env for child processes'));
check('actual wrapper initializer is present', binarySource.length > 100 && wrapperSource.length > 100);
for (const [platform, env, localExists, expected] of [
  ['linux', { YTDLP_BINARY_PATH: '/usr/local/bin/yt-dlp' }, false, '/usr/local/bin/yt-dlp'],
  ['win32', {}, true, path.join('fixture-bin', 'yt-dlp.exe')],
  ['linux', {}, false, undefined],
]) {
  let selected;
  const context = {
    process: { platform, env }, path, fs: { existsSync: () => localExists }, BIN_DIR: 'fixture-bin',
    YtDlp: class { constructor(options) { selected = options.binaryPath; } },
    console: { warn() { throw new Error('Unexpected wrapper initialization failure'); } },
  };
  vm.runInNewContext(`${binarySource}\n${wrapperSource}`, context);
  check(`wrapper binary selection preserves ${platform} ${expected || 'package default'}`, selected === expected);
}

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-install-hooks-'));
try {
  const dependencies = {};
  for (const name of expectedHooks) {
    const directory = path.join(fixture, 'deps', name);
    fs.mkdirSync(directory, { recursive: true });
    const script = name === 'ytdlp-nodejs'
      ? 'throw new Error("planted-unverified-download-hook")'
      : 'require("node:fs").writeFileSync("hook-ran", "yes")';
    fs.writeFileSync(path.join(directory, 'hook.js'), script);
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
      name, version: '1.0.0', scripts: { [name === 'ytdlp-nodejs' ? 'postinstall' : 'install']: 'node hook.js' },
    }));
    dependencies[name] = `file:deps/${name}`;
  }
  fs.writeFileSync(path.join(fixture, 'prepare.js'), 'require("node:fs").writeFileSync("prepare-ran", "yes")');
  fs.writeFileSync(path.join(fixture, '.npmrc'), 'install-links=true\n');
  fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({
    name: 'offline-hook-fixture', version: '1.0.0', private: true, dependencies,
    scripts: { prepare: 'node prepare.js' },
  }));
  const npmCli = process.env.npm_execpath
    || path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  function npm(args) {
    return spawnSync(process.execPath, [npmCli, ...args], { cwd: fixture, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, npm_config_offline: 'true', npm_config_audit: 'false',
        npm_config_fund: 'false', npm_config_cache: path.join(fixture, 'cache') } });
  }
  const locked = npm(['install', '--package-lock-only', '--ignore-scripts']);
  check('synthetic offline dependency lock is generated', locked.status === 0, locked.stderr);
  for (const command of installCommands) {
    const result = npm(command.slice(1));
    check(`actual Docker lifecycle command succeeds offline: ${command.join(' ')}`,
      result.status === 0, result.stderr);
  }
  for (const name of ['bcrypt', 'msgpackr-extract']) {
    check(`${name} lifecycle really executed`, fs.existsSync(path.join(fixture, 'node_modules', name, 'hook-ran')));
  }
  check('root prepare really executed', fs.existsSync(path.join(fixture, 'prepare-ran')));
  const rejected = npm(['rebuild', 'ytdlp-nodejs']);
  check('planted downloader hook would fail if invoked',
    rejected.status !== 0 && rejected.stderr.includes('planted-unverified-download-hook'));
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
