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

// scripts/ is a special case, and the Dockerfile states the reason itself at
// line 11: it is copied into the DEPS/BUILDER stage only, so that the `prepare`
// lifecycle script exists when `npm ci` runs. The final stage never copies it,
// so nothing under scripts/ is present in the running container.
//
// That makes exactly one file under scripts/ able to affect what is built --
// the entry point named by package.json's `scripts.prepare` -- and it was
// verified to require only node builtins, so it drags no siblings in with it.
//
// This is an assumption about another file, which is the kind that rots
// silently. tests/deploy-drift-rule.js reads the real Dockerfile and fails if
// the final stage ever gains a `COPY scripts/`.
const BUILD_ONLY_PREFIX = 'scripts/';
const DEFAULT_PREPARE_ENTRY = 'scripts/install-git-hooks.js';

// Build inputs. These are never COPYed into the runtime image, so the
// derived "is it in the image?" test below calls them inert -- and that is
// wrong in the most dangerous direction, because these files DEFINE the image
// and the container topology. A rewritten Dockerfile changes everything that
// runs while appearing in none of it.
//
// Found by the two must-fail tests written before the derived check existed.
// The general lesson: "not present in the artefact" and "cannot affect the
// artefact" are different predicates, and only the first one is easy to
// measure.
const BUILD_INPUTS = [
  /^Dockerfile(\..+)?$/,
  /^docker-compose(\..+)?\.ya?ml$/,
  /^\.dockerignore$/,      // changes the build context, hence the image contents
];

function isBuildInput(p) {
  return BUILD_INPUTS.some(re => re.test(p));
}

// ---------------------------------------------------------------------------
// What is actually IN the runtime image, derived rather than asserted.
//
// The hand-maintained exclusion list is the thing that failed: `package*.json`
// looked like a docs exclusion and was really the dependency set. Its
// replacement was another hand list, and that one was wrong within a day --
// readme.txt is prose, is not in `docs/`, and was therefore classified
// EXECUTABLE by a rule that had never been told the Dockerfile does not copy
// it. Same defect, second instance.
//
// So the list is read out of the Dockerfile's FINAL stage. If a file is not
// copied there, it cannot execute in the container, and no human has to
// remember to say so.
//
// The failure mode of a parser like this is silent and total: if it matches
// nothing, every path becomes "not in the image" and the rule reports "drift
// stands" for a rewritten server.js. So it THROWS rather than returning an
// empty set, and the sentinel it checks for is server.js -- the one file whose
// absence means the parse is wrong rather than the Dockerfile.
// ---------------------------------------------------------------------------
function parseRuntimeTargets(dockerfile) {
  const froms = [...dockerfile.matchAll(/^FROM\s+/gm)].map(m => m.index);
  if (froms.length < 2) throw new Error('deploy-drift: Dockerfile is not multi-stage; parser assumptions are void');
  const final = dockerfile.slice(froms[froms.length - 1]);

  const files = new Set();
  const dirs = new Set();
  let everything = false;
  // Split on /\r?\n/, not '\n'. On a CRLF checkout every line keeps a trailing
  // \r, and `\r` is a line terminator to JS regex, so /^COPY\s+(.*)$/ matches
  // NOTHING -- the parser silently returns an empty set and every path on
  // earth becomes "not in the runtime image". This is the 112 family again:
  // the bytes handled were not the bytes assumed. It was caught on first run
  // only because of the server.js sentinel below, which is the whole argument
  // for making a parser like this throw rather than return empty.
  for (const line of final.split(/\r?\n/)) {
    const m = line.match(/^COPY\s+(.*)$/);
    if (!m) continue;
    let rest = m[1].trim();
    if (rest.startsWith('--from=')) continue;         // node_modules from the builder stage
    const parts = rest.split(/\s+/).filter(Boolean);
    parts.pop();                                      // last token is the destination
    for (const src of parts) {
      if (src.startsWith('--')) continue;             // --chown=, --chmod=, etc.
      // `COPY . .` copies the whole context. Registering '.' as a FILE named
      // "." would leave every real path unmatched and therefore inert -- the
      // silent-catastrophic direction this parser throws to avoid elsewhere.
      if (src === '.' || src === './') { everything = true; continue; }
      if (src.endsWith('/')) dirs.add(src);
      else files.add(src);
    }
  }

  if (everything) return { files, dirs, everything: true };

  if (!files.has('server.js')) {
    throw new Error(
      `deploy-drift: Dockerfile parse found no server.js in the final stage ` +
      `(files=[${[...files]}] dirs=[${[...dirs]}]). Refusing to classify: an ` +
      `empty runtime set would mark every change inert.`);
  }
  return { files, dirs };
}

let _runtimeCache = null;
function loadRuntimeTargets() {
  if (!_runtimeCache) {
    _runtimeCache = parseRuntimeTargets(fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8'));
  }
  return _runtimeCache;
}

function isInRuntimeImage(p, targets) {
  if (targets.everything) return true;
  if (targets.files.has(p)) return true;
  for (const d of targets.dirs) if (p.startsWith(d)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// package.json is in the image, but almost none of it executes.
//
// The container's entrypoint is `CMD ["node", "server.js"]` -- npm is never
// invoked, so no script in this file runs in production except `prepare`,
// which runs at BUILD time inside `npm ci`. Adding a test script is therefore
// not a deployable change, and a rule that says otherwise cries wolf on every
// tooling commit. That matters: a rule nobody believes is how production came
// to sit three releases behind in the first place.
//
// Decided structurally over parsed JSON, not over diff lines -- the same
// lesson as the comments-only clause, which was undecidable line by line.
// Unknown keys default to EXECUTABLE, so a new field nobody has considered
// errs toward a redundant build rather than a missed deploy.
// ---------------------------------------------------------------------------
const PKG_INERT_KEYS = new Set([
  'version', 'description', 'keywords', 'author', 'license',
  'devDependencies',        // `npm ci --omit=dev` never installs these
  'repository', 'bugs', 'homepage', 'private',
]);
const PKG_EXECUTING_SCRIPTS = new Set(['start', 'prepare']);

function packageJsonExecutableKeys(beforeText, afterText) {
  let a, b;
  try {
    a = JSON.parse(beforeText);
    b = JSON.parse(afterText);
  } catch {
    return { keys: ['<unparseable>'], decidable: false };
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const hit = [];
  for (const k of keys) {
    const same = JSON.stringify(a[k]) === JSON.stringify(b[k]);
    if (same) continue;
    if (k === 'scripts') {
      const sa = a.scripts || {};
      const sb = b.scripts || {};
      for (const s of PKG_EXECUTING_SCRIPTS) {
        if (JSON.stringify(sa[s]) !== JSON.stringify(sb[s])) hit.push(`scripts.${s}`);
      }
      continue;
    }
    if (PKG_INERT_KEYS.has(k)) continue;
    hit.push(k);
  }
  return { keys: hit, decidable: true };
}

const CODE_EXT = new Set(['.js', '.mjs', '.cjs']);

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
function classifyDrift(files, opts = {}) {
  const prepareEntry = opts.prepareEntry || DEFAULT_PREPARE_ENTRY;
  const runtime = opts.runtime || loadRuntimeTargets();
  const executable = [];
  const inert = [];

  for (const f of files) {
    const p = f.path;
    const lines = f.changedLines || [];

    // Build inputs first: they shape the image without ever being in it.
    if (isBuildInput(p)) {
      executable.push({ path: p, reason: 'build input -- defines the image or the container topology' });
      continue;
    }

    // scripts/ is checked BEFORE the runtime-image test, because it is not in
    // the runtime image and would otherwise be blanket-inert -- hiding the one
    // file under it that runs during `npm ci` in the builder stage.
    if (p.startsWith(BUILD_ONLY_PREFIX)) {
      if (p === prepareEntry) {
        executable.push({ path: p, reason: 'npm `prepare` entry point, runs during the image build' });
      } else {
        inert.push({ path: p, reason: 'scripts/ reaches the builder stage only; absent from the runtime image' });
      }
      continue;
    }

    // Derived from the Dockerfile's final stage, not from a hand list. This
    // subsumes docs/, tests/, CHANGELOG.md and readme.txt without naming them.
    if (!isInRuntimeImage(p, runtime)) {
      inert.push({ path: p, reason: 'not copied into the runtime image by the Dockerfile' });
      continue;
    }

    if (p === 'package.json') {
      if (typeof f.before === 'string' && typeof f.after === 'string') {
        const { keys, decidable } = packageJsonExecutableKeys(f.before, f.after);
        if (!decidable) {
          executable.push({ path: p, reason: 'package.json did not parse as JSON -- cannot prove inert' });
        } else if (keys.length === 0) {
          inert.push({ path: p, reason: 'only non-executing fields changed (version/metadata/dev scripts)' });
        } else {
          executable.push({ path: p, reason: `executing fields changed: ${keys.join(', ')}` });
        }
      } else if (packageJsonChangeIsVersionOnly(lines)) {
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

function git(args, quiet) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: quiet ? ['ignore', 'pipe', 'ignore'] : undefined,
  });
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
      try { return git(['show', `${ref}:${p}`], true); } catch { return undefined; }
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
  const r = classifyDrift(files, { prepareEntry: prepareEntryFromHead(head) });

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

// Read the `prepare` entry from the ref being classified rather than trusting
// the constant. If the hook is renamed, the rule follows it; if package.json
// cannot be read, fall back to the default -- which errs toward calling that
// one path executable, the safe direction.
function prepareEntryFromHead(ref) {
  try {
    const pkg = JSON.parse(git(['show', `${ref}:package.json`], true));
    const prepare = pkg.scripts && pkg.scripts.prepare;
    if (!prepare) return null;
    const m = prepare.match(/(scripts\/[\w./-]+\.(?:js|mjs|cjs))/);
    return m ? m[1] : DEFAULT_PREPARE_ENTRY;
  } catch {
    return DEFAULT_PREPARE_ENTRY;
  }
}

module.exports = {
  classifyDrift,
  stripComments,
  codeChangeIsCommentsOnly,
  packageJsonChangeIsVersionOnly,
  packageJsonExecutableKeys,
  parseRuntimeTargets,
  loadRuntimeTargets,
  isInRuntimeImage,
  isBuildInput,
  BUILD_ONLY_PREFIX,
  DEFAULT_PREPARE_ENTRY,
};

if (require.main === module) main(process.argv.slice(2));
