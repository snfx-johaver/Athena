'use strict';

// Uploads audit: what the database points at, what is on disk, and what is
// stored twice.
//
// WHY THIS EXISTS. On 2 September five blog images were recorded in
// blog_posts.metadata->>'image' and were not on disk -- not in public/uploads,
// not in any of 36 backup archives, not anywhere on /mnt/user. The site served
// 404s for weeks with nothing reporting it. Nothing in this repo could have told
// anyone, because nothing ever compared the two sides. The upload path is fixed
// (lib/uploadsMount.js refuses a write that would not be durable), but a fix
// that prevents new damage does not detect old damage, and it does not detect
// damage arriving by a route nobody predicted. This closes that gap.
//
// THREE CATEGORIES, ONE OF THEM FATAL.
//
//   dangling      a post references a file that is not on disk. This is the
//                 2 September failure. It is a broken page on a live site, it
//                 is not self-healing, and it EXITS NON-ZERO.
//
//   unreferenced  a file on disk that no post points at. Reported only. These
//                 are usually harmless -- an image swapped during editing, or
//                 the four May originals that the September re-uploads replaced
//                 -- and deleting them is exactly how the 2 September evidence
//                 would have been destroyed. Never remediated here.
//
//   duplicate     byte-identical files under different names, grouped by md5.
//                 Measured on the NAS: 32d391d289eaa1d473234eaa07522476 appears
//                 4x at 2,362,130 bytes each, 50df248c3ac3e7e9393b10b90ddf4ebd
//                 appears 2x -- roughly 7 MB stored for no reason. Reported
//                 only. Image WEIGHT is a separate piece of work with its own
//                 owner; this script must not resize, re-encode or delete
//                 anything. It reports so that work can be scoped, and stops.
//
// The asymmetry in exit codes is deliberate. A gate that fails on the merely
// untidy gets switched off, and then it is not there for the one thing that
// actually breaks the site.
//
// Run: node scripts/uploads-audit.js [--json] [--uploads DIR]
// Requires DATABASE_URL (or the PG* environment) unless --no-db is passed.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

// Files that are infrastructure, not content. .gitkeep keeps the directory in
// git; .mount-ok is the durability sentinel the deploy script plants. Counting
// either as an unreferenced upload would put a permanent line in every report,
// and a report with permanent noise in it stops being read.
const NOT_CONTENT = new Set(['.gitkeep', '.mount-ok', '.DS_Store']);

function parseArgs(argv) {
  const args = { json: false, db: true, uploads: path.join(ROOT, 'public', 'uploads') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') args.json = true;
    else if (argv[i] === '--no-db') args.db = false;
    else if (argv[i] === '--uploads') args.uploads = path.resolve(argv[++i]);
  }
  return args;
}

// Every way a post can name an image. The cover lives at metadata->>'image';
// the gallery is an array of {src, caption} objects at metadata->>'gallery'.
// Both are read, because the gallery multiplied the blast radius of this bug by
// about eight and a cover-only audit would have reported the September posts as
// healthy.
function referencesFromMetadata(metadata) {
  const out = [];
  if (!metadata || typeof metadata !== 'object') return out;

  if (typeof metadata.image === 'string' && metadata.image.trim()) {
    out.push({ ref: metadata.image.trim(), where: 'image' });
  }
  if (Array.isArray(metadata.gallery)) {
    metadata.gallery.forEach((entry, i) => {
      const src = entry && typeof entry === 'object' ? entry.src : entry;
      if (typeof src === 'string' && src.trim()) {
        out.push({ ref: src.trim(), where: `gallery[${i}]` });
      }
    });
  }
  return out;
}

// A reference is only ours if it points into /uploads/. External URLs and
// bundled assets under public/ are somebody else's problem, and reporting them
// as dangling would be a false positive -- the failure mode that gets a gate
// disabled.
function uploadBasename(ref) {
  if (/^https?:\/\//i.test(ref)) return null;
  const clean = ref.split('?')[0].split('#')[0];
  const m = /(?:^|\/)uploads\/([^/]+)$/.exec(clean);
  return m ? decodeURIComponent(m[1]) : null;
}

function listUploads(dir) {
  let names;
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return { error: err.code || String(err), files: [] };
  }
  const files = names
    .filter((d) => d.isFile() && !NOT_CONTENT.has(d.name))
    .map((d) => {
      const full = path.join(dir, d.name);
      const buf = fs.readFileSync(full);
      return {
        name: d.name,
        size: buf.length,
        md5: crypto.createHash('md5').update(buf).digest('hex'),
      };
    });
  return { error: null, files };
}

async function loadReferences() {
  const { Pool } = require('pg');
  const pool = new Pool(
    process.env.DATABASE_URL
      ? { connectionString: process.env.DATABASE_URL }
      : {
        host: process.env.PGHOST || process.env.DB_HOST || 'localhost',
        port: Number(process.env.PGPORT || process.env.DB_PORT || 5432),
        user: process.env.PGUSER || process.env.DB_USER,
        password: process.env.PGPASSWORD || process.env.DB_PASSWORD,
        database: process.env.PGDATABASE || process.env.DB_NAME,
      },
  );
  try {
    const { rows } = await pool.query('SELECT id, title, metadata FROM blog_posts');
    const refs = [];
    for (const row of rows) {
      const meta = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
      for (const r of referencesFromMetadata(meta)) {
        refs.push({ postId: row.id, title: row.title, ...r });
      }
    }
    return { rows: rows.length, refs };
  } finally {
    await pool.end();
  }
}

function audit(refs, files) {
  const onDisk = new Set(files.map((f) => f.name));

  const dangling = [];
  const referenced = new Set();
  for (const r of refs) {
    const base = uploadBasename(r.ref);
    if (!base) continue;                       // external or non-upload: not ours
    if (onDisk.has(base)) referenced.add(base);
    else dangling.push({ ...r, missing: base });
  }

  const unreferenced = files
    .filter((f) => !referenced.has(f.name))
    .map((f) => ({ name: f.name, size: f.size }));

  const byHash = new Map();
  for (const f of files) {
    if (!byHash.has(f.md5)) byHash.set(f.md5, []);
    byHash.get(f.md5).push(f);
  }
  const duplicates = [...byHash.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([md5, group]) => ({
      md5,
      size: group[0].size,
      wasted: group[0].size * (group.length - 1),
      names: group.map((g) => g.name).sort(),
    }))
    .sort((a, b) => b.wasted - a.wasted);

  return { dangling, unreferenced, duplicates };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const listing = listUploads(args.uploads);
  if (listing.error) {
    console.error(`uploads directory unreadable: ${args.uploads} (${listing.error})`);
    process.exit(2);
  }

  let refs = [];
  let rowCount = 0;
  if (args.db) {
    try {
      const loaded = await loadReferences();
      refs = loaded.refs;
      rowCount = loaded.rows;
    } catch (err) {
      // Refuse rather than report zero dangling references. A database that
      // cannot be reached produces exactly the same "0 dangling" line as a
      // database in perfect health, and a green result that means "measured
      // nothing" is the failure this project keeps finding.
      console.error(`cannot read blog_posts: ${err.message}`);
      console.error('refusing to report -- an unreachable database and a healthy one both yield zero dangling references.');
      process.exit(2);
    }
  }

  const result = audit(refs, listing.files);

  if (args.json) {
    console.log(JSON.stringify({ ...result, files: listing.files.length, posts: rowCount }, null, 2));
  } else {
    console.log(`\nuploads audit\n${'\u2500'.repeat(52)}`);
    console.log(`  ${listing.files.length} files in ${args.uploads}`);
    console.log(`  ${refs.length} image reference(s) across ${rowCount} post(s)\n`);

    console.log(`DANGLING REFERENCES (${result.dangling.length})  -- a live 404`);
    for (const d of result.dangling) {
      console.log(`  \u2717 ${d.missing}  <- post ${d.postId} ${JSON.stringify(d.title)} (${d.where})`);
    }
    if (!result.dangling.length) console.log('  none');

    console.log(`\nUNREFERENCED FILES (${result.unreferenced.length})  -- reported only, never deleted`);
    for (const u of result.unreferenced) console.log(`  \u00b7 ${u.name}  ${u.size} B`);
    if (!result.unreferenced.length) console.log('  none');

    const wasted = result.duplicates.reduce((n, d) => n + d.wasted, 0);
    console.log(`\nCONTENT DUPLICATES (${result.duplicates.length} group(s), ${wasted} B recoverable)  -- reported only`);
    for (const d of result.duplicates) {
      console.log(`  \u00b7 ${d.md5.slice(0, 8)}  ${d.names.length}x ${d.size} B: ${d.names.join(', ')}`);
    }
    if (!result.duplicates.length) console.log('  none');

    console.log(`\n${result.dangling.length ? 'FAIL' : 'ok'} -- dangling references are fatal; duplicates and unreferenced files are not.\n`);
  }

  process.exit(result.dangling.length ? 1 : 0);
}

module.exports = { referencesFromMetadata, uploadBasename, audit, NOT_CONTENT };

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(2);
  });
}
