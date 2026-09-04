#!/usr/bin/env node
// Deploy-drift classifier: decides whether the gap between what is DEPLOYED and
// what is on main contains anything that can execute.
//
// WHY THIS IS CODE AND NOT A PARAGRAPH
//
// This rule was first written as prose in docs/releases/snfx-5.0-final-report.md
// section 13b:
//
//     "diff deployed against main excluding docs/, tests/, CHANGELOG.md and
//      package*.json; if what remains is empty, or is comments only, the drift
//      is cosmetic and stands."
//
// A reviewer found a hole in it within the hour, and the hole was the worst
// possible one: `package*.json` also matches `package-lock.json`, which IS the
// dependency set. Dockerfile:18 runs `npm ci --omit=dev`, so the lockfile
// determines, exactly, which 479 packages execute in production. `npm audit fix`
// produces a diff that touches nothing but the lockfile. Under the prose rule
// that diff is empty after exclusion, the verdict is "drift stands", and a
// vulnerable dependency keeps serving -- arriving through the one path the rule
// had been told to ignore.
//
// That is the same shape as the security fix that sat undeployed for three
// releases, which is the failure this rule was written to prevent. A rule that
// reproduces the failure it was written to prevent is not a small defect.
//
// The prose could not have caught it, because prose has no must-fail control.
// Nobody can run a paragraph against a lockfile-only change and watch it return
// the wrong answer. So the rule now lives here, where tests/deploy-drift-rule.js
// feeds it exactly that input and asserts it says DEPLOY.
//
// WHICH DIRECTION THIS IS ALLOWED TO BE WRONG IN
//
// Deliberately biased toward deploying. A false "deploy" costs a redundant
// build; a false "stands" leaves a real change -- possibly a security fix --
// serving nothing. Every ambiguous case below resolves to executable.
//
// Run: node scripts/deploy-drift.js --deployed <ref> [--head <ref>]
//      node scripts/deploy-drift.js --manifest <file> --head <ref>

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Carriers that cannot execute in the container. `tests/` is not copied by the
// Dockerfile at all; `docs/` and CHANGELOG.md are prose. Note what is NOT here:
// package.json, package-lock.json, Dockerfile, docker-compose.yml, scripts/.
const NON_EXECUTABLE_PREFIXES = ['docs/', 'tests/'];
const NON_EXECUTABLE_FILES = ['CHANGELOG.md'];

const CODE_EXT = new Set(['.js', '.mjs', '.cjs']);

function isDocPath(p) {
  return NON_EXECUTABLE_PREFIXES.some(d => p.startsWith(d)) ||
    NON_EXECUTABLE_FILES.includes(p);
}

// Comment-stripping, done over the WHOLE FILE rather than line by line.
//
// The first implementation classified each changed line on its own: trimmed
// text starting with `//` was inert. That is not soundly decidable from a
// single line, and the guard I bolted on for it -- bail out if the changed set
// contains a backtick -- was wrong in both directions at once:
//
//   MISSES the real hazard. Adding one line inside an ALREADY-EXISTING
//   template literal puts no backtick in the changed set:
//       const help = `
//     +  // not a comment -- this is string content the user sees
//       `;
//   The line reads as inert, the file reads as comments-only, and a real
//   change to shipped output is classified as drift that stands.
//
//   FIRES on the harmless case. The 5.5.3 comment says `uptime` in backticks,
//   which is prose about a monotonic counter, and the whole file was ruled
//   executable because of a pair of grave accents inside a `//` line.
//
// Tracking string and template state across the entire file removes both. A
// `//` inside any quoted context is now simply never seen as a comment.
//
// Regex literals are deliberately NOT tracked. They cannot contain an
// unescaped `/`, so `//` and `/*` cannot appear inside one except within a
// character class -- and every way that misparse can go wrong makes the two
// stripped texts DIFFER, which resolves to "executable". The one case that
// could go the other way is a scanner that runs off the end still inside a
// comment or string, so that is reported as unsafe and forces the same answer.
function stripComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  let state = 'code'; // code | line | block | single | double | template
  let templateDepth = 0;

  while (i < n) {
    const c = source[i];
    const d = source[i + 1];

    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && d === '*') { state = 'block'; i += 2; continue; }
      if (c === "'") { state = 'single'; out += c; i += 1; continue; }
      if (c === '"') { state = 'double'; out += c; i += 1; continue; }
      if (c === '`') { state = 'template'; templateDepth = 0; out += c; i += 1; continue; }
      out += c; i += 1; continue;
    }

    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c; }
      i += 1; continue;
    }

    if (state === 'block') {
      if (c === '*' && d === '/') { state = 'code'; i += 2; continue; }
      if (c === '\n') out += c; // keep line structure so diffs stay legible
      i += 1; continue;
    }

    // Quoted contexts: copy verbatim, honour escapes, never look for comments.
    if (c === '\\') { out += c + (d === undefined ? '' : d); i += 2; continue; }

    if (state === 'single' && c === "'") { state = 'code'; out += c; i += 1; continue; }
    if (state === 'double' && c === '"') { state = 'code'; out += c; i += 1; continue; }
    if (state === 'template') {
      if (c === '$' && d === '{') { templateDepth += 1; out += '${'; i += 2; continue; }
      if (c === '}' && templateDepth > 0) { templateDepth -= 1; out += c; i += 1; continue; }
      if (c === '`' && templateDepth === 0) { state = 'code'; out += c; i += 1; continue; }
    }
    out += c; i += 1;
  }

  // Running off the end inside a comment or a string means the scan lost sync.
  // Both versions would then be truncated at the same place and could compare
  // equal while differing in the discarded tail -- the one way this can produce
  // a false "stands". Report it and let the caller resolve to executable.
  return { text: out, safe: state === 'code' };
}

// Two versions of a code file differ only in comments when their
// comment-stripped forms are identical once whitespace is normalised.
function codeChangeIsCommentsOnly(before, after) {
  const a = stripComments(before);
  const b = stripComments(after);
  if (!a.safe || !b.safe) return { commentsOnly: false, reason: 'comment scan lost sync (unterminated string or comment)' };
  const norm = s => s.replace(/[ \t]+/g, ' ').replace(/[ \t]*\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  return { commentsOnly: norm(a.text) === norm(b.text), reason: null };
}

// package.json is executable -- scripts.start is `node server.js`, and the
// dependency ranges feed the lockfile. Only ONE field in it is inert: the
// version, which the release workflow bumps on every push to main.
//
// Excluding the whole FILE (the original bug) hides scripts and dependency
// edits. Excluding the FIELD keeps the termination property that motivated the
// exclusion -- docs-only releases still cannot trigger a deploy, forever --
// without hiding anything else.
function packageJsonChangeIsVersionOnly(changedLines) {
  if (changedLines.length === 0) return true;
  return changedLines.every(l => /^\s*"version"\s*:/.test(l.replace(/^[+-]/, '')));
}

/**
 * Pure core. Takes a description of a diff and returns a verdict.
 *
 * @param {Array<{path: string, changedLines: string[]}>} files
 *        changedLines are the +/- lines for that file, prefix included.
 * @returns {{verdict: 'deploy'|'stands', executable: Array<{path,reason}>, inert: Array<{path,reason}>}}
 */
function classifyDrift(files) {
  const executable = [];
  const inert = [];

  for (const f of files) {
    const p = f.path;
    const lines = f.changedLines || [];

    if (isDocPath(p)) {
      inert.push({ path: p, reason: 'documentation carrier, not copied into the image' });
      continue;
    }

    if (p === 'package.json') {
      if (packageJsonChangeIsVersionOnly(lines)) {
        inert.push({ path: p, reason: 'version field only (release bump)' });
      } else {
        executable.push({ path: p, reason: 'package.json changed beyond the version field' });
      }
      continue;
    }

    // The hole. Named explicitly so that anyone re-adding it to an exclusion
    // list has to delete this comment to do it.
    if (p === 'package-lock.json') {
      executable.push({ path: p, reason: 'lockfile IS the dependency set (npm ci --omit=dev)' });
      continue;
    }

    if (CODE_EXT.has(path.extname(p))) {
      // Requires both blobs. There is deliberately no line-based fallback: a
      // second path through this decision would be the one nobody's fixture
      // reaches, and it is the path that would ship.
      if (typeof f.before !== 'string' || typeof f.after !== 'string') {
        executable.push({ path: p, reason: 'file contents unavailable -- cannot prove comments-only' });
        continue;
      }
      const verdict = codeChangeIsCommentsOnly(f.before, f.after);
      if (verdict.commentsOnly) {
        inert.push({ path: p, reason: 'identical once comments are stripped' });
      } else {
        executable.push({ path: p, reason: verdict.reason || 'differs outside comments' });
      }
      continue;
    }

    // Everything else -- Dockerfile, compose files, public assets, shell
    // scripts, SQL. No way to call these inert without inspecting them.
    executable.push({ path: p, reason: 'non-code asset or config; any change may execute' });
  }

  return { verdict: executable.length ? 'deploy' : 'stands', executable, inert };
}

// ---------------------------------------------------------------------------
// git plumbing (not exercised by the unit tests; the pure core above is)
// ---------------------------------------------------------------------------

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function collectDiff(from, to) {
  const names = git(['diff', '--name-only', from, to]).split('\n').map(s => s.trim()).filter(Boolean);
  return names.map(p => {
    let changedLines = [];
    try {
      const patch = git(['diff', '--unified=0', from, to, '--', p]);
      changedLines = patch.split('\n')
        .filter(l => (l.startsWith('+') || l.startsWith('-')) &&
          !l.startsWith('+++') && !l.startsWith('---'));
    } catch {
      changedLines = ['<binary or unreadable>'];
    }
    const blob = (ref) => {
      try { return git(['show', `${ref}:${p}`]); } catch { return undefined; }
    };
    return { path: p, changedLines, before: blob(from), after: blob(to) };
  });
}

// The rule's INPUT is the word "deployed", and getting it from belief rather
// than from the artefact is how production sat three releases behind while
// everyone believed otherwise. This compares a manifest of `git hash-object`
// values taken INSIDE the running container against a ref, so "what is
// deployed" becomes a measurement.
//
// Produce the manifest on the host with:
//   docker exec snfx-online sh -c 'cd /app && find . -type f \
//     -not -path "./node_modules/*" -not -path "./data/*" \
//     -exec sh -c "printf \"%s\\t\" \"{}\"; git hash-object \"{}\"" \;'
function compareManifest(manifestPath, ref) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const rows = raw.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const [p, sha] = l.split(/\t+|\s{2,}|\s+(?=[0-9a-f]{40}$)/);
    return { path: p.replace(/^\.\//, ''), sha: (sha || '').trim() };
  });

  const tree = new Map();
  for (const line of git(['ls-tree', '-r', ref]).split('\n')) {
    const m = line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/);
    if (m) tree.set(m[2].replace(/^"|"$/g, ''), m[1]);
  }

  const differ = [];
  let identical = 0;
  let absent = 0;
  for (const r of rows) {
    if (!tree.has(r.path)) { absent += 1; continue; }
    if (tree.get(r.path) === r.sha) identical += 1;
    else differ.push(r.path);
  }
  return { checked: rows.length, identical, differ, absent };
}

function main(argv) {
  const arg = k => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : null;
  };

  const head = arg('--head') || 'HEAD';
  const manifest = arg('--manifest');
  const deployed = arg('--deployed');

  if (manifest) {
    const r = compareManifest(manifest, head);
    console.log(`\nartefact vs ${head}\n${'\u2500'.repeat(52)}`);
    console.log(`  checked        : ${r.checked}`);
    console.log(`  identical      : ${r.identical}`);
    console.log(`  not in ref     : ${r.absent}`);
    console.log(`  DIFFER         : ${r.differ.length}`);
    for (const p of r.differ) console.log(`      ! ${p}`);
    process.exit(r.differ.length ? 1 : 0);
  }

  if (!deployed) {
    console.error('usage: deploy-drift.js --deployed <ref> [--head <ref>]');
    console.error('       deploy-drift.js --manifest <file> --head <ref>');
    console.error('');
    console.error('<ref> for --deployed must be established by measuring the running');
    console.error('artefact (--manifest), not by trusting /api/version.');
    process.exit(2);
  }

  const files = collectDiff(deployed, head);
  const r = classifyDrift(files);

  console.log(`\ndeploy drift  ${deployed}..${head}\n${'\u2500'.repeat(52)}`);
  for (const e of r.inert) console.log(`  inert       ${e.path}  -- ${e.reason}`);
  for (const e of r.executable) console.log(`  EXECUTABLE  ${e.path}  -- ${e.reason}`);
  console.log('');
  if (r.verdict === 'deploy') {
    console.log(`VERDICT: DEPLOY -- ${r.executable.length} path(s) can execute.`);
    process.exit(1);
  }
  console.log('VERDICT: drift stands -- nothing in the gap can execute.');
  process.exit(0);
}

module.exports = {
  classifyDrift,
  stripComments,
  codeChangeIsCommentsOnly,
  packageJsonChangeIsVersionOnly,
  isDocPath,
};

if (require.main === module) main(process.argv.slice(2));
