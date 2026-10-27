// Regression probe for UPLOAD DURABILITY.
//
// The bug this defends against was live in production and cost a file:
//
//   Dockerfile:  COPY public/ ./public/
//   compose:     (no mount for public/uploads)
//
// so `public/uploads` was part of the IMAGE, not the host. An image uploaded
// through the admin UI landed inside the running container and nowhere else,
// and the next `docker compose up -d --build` replaced that filesystem with a
// fresh copy of the build context. Verified on the NAS: the host directory held
// 9 files, the container held 10, and the extra one --
// 1788385914721-patterns_deepdive.png, uploaded 2 September -- existed nowhere
// outside the container. It was one rebuild away from being gone.
//
// What makes it worth a test rather than a fix-and-forget is the shape of the
// failure. The upload endpoint answers 200. The admin UI shows the picture. The
// post saves, and the URL is recorded in the post's metadata. Every visible
// signal says the work succeeded, and it did -- until the next deploy, which is
// typically days later and looks unrelated. The site then serves a post whose
// image 404s, with nothing in the logs tying the two events together. It is the
// same class as the "reports success while discarding the author's data" bug
// that server.js documents above resolvePostImage(): the confirmation is real,
// the durability is not.
//
// The blog's inline image gallery raises the stakes by roughly eight, since a
// single illustrated post now depends on eight uploaded files surviving a
// rebuild rather than one.
//
// SHADOWING, and why this test also checks the .dockerignore entry.
// A bind mount replaces whatever the image holds at that path, so once this
// line exists the host directory is the sole source of truth and whatever the
// build baked in is invisible. The bind mount fixes durability; the
// .dockerignore rule additionally keeps user content out of every image layer.
// tests/docker-build-context.js checks the rule's last-match semantics, while
// this test keeps the intended rule and .gitkeep exception explicit here beside
// the mount contract.
//
// Run: node tests/uploads-volume.js

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const COMPOSE_PATH = path.join(ROOT, 'docker-compose.legacy.yml');
const DOCKERFILE_PATH = path.join(ROOT, 'Dockerfile');
const DOCKERIGNORE_PATH = path.join(ROOT, '.dockerignore');
const UPLOADS_DIR = path.join(ROOT, 'public', 'uploads');

console.log('\nuploads volume durability\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Anti-vacuous guards. A test that reads a missing file passes by reading
// nothing, which is worse than no test.
// ---------------------------------------------------------------------------
ok(fs.existsSync(COMPOSE_PATH), 'docker-compose.legacy.yml is tracked at the repo root');
ok(fs.existsSync(DOCKERFILE_PATH), 'Dockerfile is tracked at the repo root');
ok(fs.existsSync(DOCKERIGNORE_PATH), '.dockerignore is tracked at the repo root');
if (!fs.existsSync(COMPOSE_PATH) || !fs.existsSync(DOCKERFILE_PATH) || !fs.existsSync(DOCKERIGNORE_PATH)) {
  console.error('\n  cannot continue without the Docker deployment files\n');
  process.exit(1);
}

const COMPOSE = fs.readFileSync(COMPOSE_PATH, 'utf8');
const DOCKERFILE = fs.readFileSync(DOCKERFILE_PATH, 'utf8');
const DOCKERIGNORE = fs.readFileSync(DOCKERIGNORE_PATH, 'utf8');

// ---------------------------------------------------------------------------
// The premise. If the Dockerfile ever stops copying public/ into the image the
// durability problem disappears and this whole file becomes theatre -- so state
// the premise as an assertion rather than leaving it in a comment. A red line
// here means "re-read this test", not "add the COPY back".
// ---------------------------------------------------------------------------
const copiesPublic = /^\s*COPY\s+public\/\s+\.\/public\//m.test(DOCKERFILE);
ok(copiesPublic,
  'the Dockerfile still bakes public/ into the image (the premise of this test)',
  'if this COPY is gone, uploads are no longer shadowed by the image and this file needs rewriting rather than the Dockerfile');

ok(/^public\/uploads\/\*\*$/m.test(DOCKERIGNORE),
  '.dockerignore excludes uploaded files from the image context');
ok(/^!public\/uploads\/\.gitkeep$/m.test(DOCKERIGNORE),
  '.dockerignore keeps the tracked uploads mount point');

// ---------------------------------------------------------------------------
// Minimal compose reader.
//
// Dependency-free on purpose: the repo has no YAML parser and this needs to
// read exactly one list. Indentation-based, which is enough for a file written
// in a single consistent style, and the anti-vacuous checks below catch it if
// the file's shape ever drifts far enough to break the reader.
// ---------------------------------------------------------------------------
function serviceVolumes(text, serviceName) {
  const lines = text.split(/\r?\n/);
  let inServices = false;
  let serviceIndent = -1;
  let inService = false;
  let inVolumes = false;
  let volumesIndent = -1;
  const out = [];

  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.replace(/^\s*/, '').length;
    const line = raw.trim();

    if (indent === 0) {
      inServices = /^services:/.test(line);
      inService = false;
      inVolumes = false;
      continue;
    }
    if (!inServices) continue;

    // A service header: `  name:` at the first indent level under services.
    if (serviceIndent === -1 && /^[A-Za-z0-9_.-]+:$/.test(line)) serviceIndent = indent;
    if (indent === serviceIndent && /^[A-Za-z0-9_.-]+:$/.test(line)) {
      inService = line.slice(0, -1) === serviceName;
      inVolumes = false;
      continue;
    }
    if (!inService) continue;

    if (/^volumes:$/.test(line)) { inVolumes = true; volumesIndent = indent; continue; }
    if (inVolumes) {
      if (indent <= volumesIndent) { inVolumes = false; continue; }
      if (line.startsWith('- ')) out.push(line.slice(2).trim());
    }
  }
  return out;
}

const volumes = serviceVolumes(COMPOSE, 'snfx-online');

// If the reader returns nothing the assertions below would all pass by
// vacuously finding no counter-example, so floor it against what is known to be
// there. ./data has been mounted since long before this feature.
ok(volumes.length >= 2,
  `the compose reader found the snfx-online volumes (${volumes.length})`,
  'zero or one entries means the reader is broken, not that the mounts are missing');
ok(volumes.some(v => v.startsWith('./data:/app/data')),
  'the reader can see the long-standing ./data mount (sanity floor)');

// ---------------------------------------------------------------------------
// THE FIX.
// ---------------------------------------------------------------------------
const uploadMount = volumes.find(v => /:\/app\/public\/uploads(:|$)/.test(v));

ok(!!uploadMount,
  'snfx-online mounts a host directory at /app/public/uploads',
  'without this, every image uploaded through the admin UI is destroyed by the next `up -d --build`');

ok(!!uploadMount && uploadMount.startsWith('./public/uploads:'),
  'the mount source is ./public/uploads, beside the app',
  `got ${JSON.stringify(uploadMount)} -- the source must be the repo's own uploads directory so a deploy and a backup see the same files`);

ok(!uploadMount || !/:ro$/.test(uploadMount),
  'the uploads mount is writable',
  'a read-only mount would make every upload fail at 500 instead of succeeding and vanishing');

// ---------------------------------------------------------------------------
// Supporting conditions. These are what make the mount actually work.
// ---------------------------------------------------------------------------

// The directory has to exist in the repo, or Docker creates it root-owned on
// first start and the app (which does not run as root) cannot write into it.
ok(fs.existsSync(UPLOADS_DIR) && fs.statSync(UPLOADS_DIR).isDirectory(),
  'public/uploads exists in the repo');
ok(fs.existsSync(path.join(UPLOADS_DIR, '.gitkeep')),
  'public/uploads/.gitkeep keeps the directory tracked',
  'git stores no empty directories, so without this the deploy target would not exist');

// Uploaded files must stay OUT of version control -- otherwise a deploy that
// extracts a git archive over the application root would start overwriting user
// content, which is the mirror image of the bug being fixed.
const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
ok(/^public\/uploads\/\*$/m.test(gitignore),
  '.gitignore excludes uploaded files from version control');
ok(/^!public\/uploads\/\.gitkeep$/m.test(gitignore),
  '.gitignore re-includes .gitkeep so the directory survives a clone');

// The mount deserves an explanation in the file itself. Someone tidying the
// compose file a year from now will delete an unexplained line; they will not
// delete one that says what it is load-bearing for.
const mountBlock = /(?:^[ \t]*#[^\n]*\n)+[ \t]*- \.\/public\/uploads:\/app\/public\/uploads/m.exec(COMPOSE);
ok(!!mountBlock,
  'the uploads mount is commented in the style of the surrounding entries',
  'an unexplained volume line is a line someone removes during a cleanup');
ok(!!mountBlock && /COPY public\//.test(mountBlock[0]),
  'the comment names the COPY that makes the mount necessary');

// The mount is necessary but not sufficient, and the missing half is invisible
// from inside the repo. A bind mount inherits the HOST directory's owner and
// mode, and this app does not run as root, so a host directory the app cannot
// write into turns "uploads vanish at the next rebuild" into "uploads fail at
// once" -- louder, still broken. That was the second half of the fix on the
// NAS and nothing in the tree can assert it, so require it to be written down.
ok(!!mountBlock && /chown/.test(mountBlock[0]),
  'the comment records that the host directory must be writable by the container user',
  'a mount the app cannot write into fails every upload with EACCES, which looks nothing like the bug it was meant to fix');

// The premise of that paragraph: the app runs as somebody other than root. If
// this ever stops being true the ownership note is noise and should go.
ok(/^\s*USER\s+(?!root\b)\S+/m.test(DOCKERFILE),
  'the Dockerfile still drops to a non-root user (the premise of the ownership note)',
  'running as root would make host ownership irrelevant -- and would be a much larger problem than uploads');

// The endpoint that writes into this directory must actually write into it. A
// mount at the wrong path is indistinguishable from no mount at all.
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
ok(/['"]public['"],\s*['"]uploads['"]/.test(SERVER) || /public\/uploads/.test(SERVER),
  'server.js writes uploads into public/uploads',
  'if the upload destination moves, this mount silently stops protecting anything');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
