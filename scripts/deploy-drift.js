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
// empty set. But an emptiness sentinel only proves the parse produced OUTPUT,
// not that the output is right, so `verifyRuntimeTargets` checks every source
// the parse claims against the actual repo tree.
// ---------------------------------------------------------------------------
function globToRe(g) {
  const body = g.split('').map(ch => {
    if (ch === '*') return '[^/]*';
    if (ch === '?') return '[^/]';
    return /[.+^${}()|[\]\\]/.test(ch) ? '\\' + ch : ch;
  }).join('');
  return new RegExp('^' + body + '$');
}

function parseRuntimeTargets(dockerfile) {
  const froms = [...dockerfile.matchAll(/^FROM\s+/gm)].map(m => m.index);
  if (froms.length < 2) throw new Error('deploy-drift: Dockerfile is not multi-stage; parser assumptions are void');
  const final = dockerfile.slice(froms[froms.length - 1]);

  const files = new Set();
  const dirs = new Set();
  const globs = [];
  const sources = [];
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
      // A glob source (`COPY package*.json ./`) is an ordinary way to write
      // this Dockerfile, and treating it as a literal filename made
      // package-lock.json "not in the image" -- which reopened the #104 hole
      // through a path that never touches the exclusion list it guards.
      if (/[*?[]/.test(src)) { globs.push(globToRe(src)); sources.push(src); continue; }
      sources.push(src);
      if (src.endsWith('/')) dirs.add(src);
      else {
        files.add(src);
        // `COPY lib ./lib` copies a DIRECTORY without a trailing slash, and
        // nothing in the name says which it is. Registering it as both is the
        // conservative reading: it can only ever move paths INTO the image,
        // and "in the image" is the direction that leads to executable.
        if (!path.extname(src)) dirs.add(src.replace(/\/*$/, '') + '/');
      }
    }
  }

  if (everything) return { files, dirs, globs, sources, everything: true };

  // The sentinel used to be `files.has('server.js')`, and that was chosen for
  // how easy it was to check rather than for what breaks. A guard that fires
  // only on an EMPTY parse certifies every wrong non-empty answer -- and
  // server.js is structurally the last thing to break, because globs get
  // written for `package*.json` and trailing slashes get dropped on
  // directories, never on a single explicit filename. Non-empty is not
  // evidence. So keep the cheap emptiness check, and let callers with a real
  // filesystem verify every claim the parse makes (see verifyRuntimeTargets).
  if (!files.has('server.js')) {
    throw new Error(
      `deploy-drift: Dockerfile parse found no server.js in the final stage ` +
      `(files=[${[...files]}] dirs=[${[...dirs]}]). Refusing to classify: an ` +
      `empty runtime set would mark every change inert.`);
  }
  return { files, dirs, globs, sources, everything: false };
}

// Check the parse against the tree it claims to describe. Every literal source
// must exist, and must be the KIND the parser recorded; every glob must match
// something. This is derivable from the repo rather than asserted by hand, so
// unlike the filename sentinel it stays true when the Dockerfile is rewritten.
//
// `tree` is an accessor, not a directory, because "the tree it claims to
// describe" is not always the working checkout. A manifest describes a
// container built from some ref, so the Dockerfile that describes that
// container is that ref's Dockerfile, and the tree it must agree with is that
// ref's tree. Passing a string keeps the filesystem behaviour.
function fsTree(rootDir) {
  return {
    what: `the working tree at ${rootDir}`,
    kind(p) {
      try {
        const st = fs.statSync(path.join(rootDir, p));
        return st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
      } catch { return null; }
    },
    names(dir) {
      try { return fs.readdirSync(path.join(rootDir, dir)); } catch { return []; }
    },
  };
}

// The same accessor over a git ref. Built from `ls-tree -r`, so it sees exactly
// what a build from that ref would have had, and cannot be moved by an edit to
// the working checkout.
function refTree(ref) {
  const blobs = new Set();
  for (const line of git(['ls-tree', '-r', '--name-only', ref]).split('\n')) {
    const p = unquoteGitPath(line.trim());
    if (p) blobs.add(p);
  }
  return {
    what: `the tree at ${ref}`,
    blobs,
    kind(p) {
      if (blobs.has(p)) return 'file';
      const pre = p.replace(/\/+$/, '') + '/';
      for (const b of blobs) if (b.startsWith(pre)) return 'dir';
      return null;
    },
    names(dir) {
      const pre = dir === '.' || dir === '' ? '' : dir.replace(/\/+$/, '') + '/';
      const out = [];
      for (const b of blobs) {
        if (!b.startsWith(pre)) continue;
        const rest = b.slice(pre.length);
        if (rest) out.push(rest.split('/')[0]);
      }
      return out;
    },
  };
}

function verifyRuntimeTargets(targets, tree) {
  if (typeof tree === 'string') tree = fsTree(tree);
  const problems = [];
  for (const src of targets.sources || []) {
    if (/[*?[]/.test(src)) {
      const re = globToRe(path.basename(src));
      const dir = path.dirname(src);
      if (!tree.names(dir === '.' ? '' : dir).some(n => re.test(n))) {
        problems.push(`glob '${src}' matches nothing in ${tree.what}`);
      }
      continue;
    }
    const clean = src.replace(/\/+$/, '');
    const kind = tree.kind(clean);
    if (!kind) { problems.push(`COPY source '${src}' does not exist in ${tree.what}`); continue; }
    if (kind === 'dir' && !targets.dirs.has(clean + '/')) {
      problems.push(`'${src}' is a directory but was not registered as one`);
    }
    if (kind === 'file' && !targets.files.has(src)) {
      problems.push(`'${src}' is a file but was not registered as one`);
    }
  }
  if (problems.length) {
    throw new Error(`deploy-drift: Dockerfile parse disagrees with ${tree.what}:\n  - ${problems.join('\n  - ')}`);
  }
  return targets;
}

let _runtimeCache = null;
function loadRuntimeTargets() {
  if (!_runtimeCache) {
    const root = path.join(__dirname, '..');
    _runtimeCache = verifyRuntimeTargets(parseRuntimeTargets(fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8')), root);
  }
  return _runtimeCache;
}

// The predicate a manifest comparison must use. Reading the Dockerfile off disk
// while comparing against a ref lets an edit to the working checkout move the
// coverage requirement for a container that edit cannot possibly have affected
// -- and it moves in BOTH directions. Deleting a `COPY social/ ./social/` line
// drops ten paths out of the required set, so coverage gets quietly weaker
// against a container that still ships them; adding a `COPY wakeword/` line
// adds twelve the container cannot contain, so a correct manifest is rejected
// with "the manifest does not cover the image" when the truth is that the
// Dockerfile moved. Both were measured, not argued.
//
// The silent-weakening direction is the one that matters: this control exists
// precisely so that "the instrument did not run" cannot read as a pass, and
// reading the wrong Dockerfile is another way for the instrument not to run.
function loadRuntimeTargetsForRef(ref) {
  let text;
  try {
    text = git(['show', `${ref}:Dockerfile`], true);
  } catch {
    throw new Error(
      `deploy-drift: ${ref} has no Dockerfile, so there is nothing to derive the ` +
      `runtime-image predicate from. Refusing to certify a manifest against a ref ` +
      `whose image contents cannot be described.`);
  }
  return verifyRuntimeTargets(parseRuntimeTargets(text), refTree(ref));
}

function isInRuntimeImage(p, targets) {
  if (targets.everything) return true;
  if (targets.files.has(p)) return true;
  for (const d of targets.dirs) if (p.startsWith(d)) return true;
  for (const re of targets.globs || []) if (re.test(p)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// CI workflows. The verdict "inert" is right today -- ci.yml runs tests and
// lints commit messages (the former commit-lint.yml was folded into it as a
// step), release.yml runs commit-and-tag-version and pushes a
// tag; nothing builds or pushes an image, and deployment is a hand-run SSH
// script. But the justification used to be PRESENCE ("not in the image, not a
// build input"), and presence is the easy predicate rather than the true one.
// release.yml already holds credentials and already writes to main; one
// `docker build --push` step makes workflows a build input in exactly the
// .dockerignore sense while isBuildInput() still returns false.
//
// So the predicate is what the workflow DOES, read from the workflow itself.
// A workflow that can build, push or deploy is a build input; one that cannot
// is inert, and the reason says which was measured.
const WORKFLOW_PREFIX = '.github/workflows/';
const WORKFLOW_DEPLOY_PATTERNS = [
  [/\bdocker\s+(build|buildx|push|compose)\b/, 'runs docker'],
  [/docker\/(build-push|login)-action\b/, 'uses a docker build/login action'],
  [/\b(docker\s+login|registry\s+login|az\s+acr\s+login)\b/, 'logs into a registry'],
  [/\bssh(-action)?\b|\bscp\b|appleboy\/ssh-action/, 'opens an ssh/scp session'],
  [/\bkubectl\b|\bhelm\s+upgrade\b/, 'drives a cluster'],
];

function workflowDeployCapability(text) {
  const hits = [];
  for (const [re, why] of WORKFLOW_DEPLOY_PATTERNS) if (re.test(text)) hits.push(why);
  return hits;
}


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

// Scripts. The enclosing rule enumerates the INERT keys and defaults unknown
// ones to executable. Descending into `scripts` originally inverted that -- it
// enumerated the DANGEROUS names (`start`, `prepare`) and let everything else
// through -- and nobody decided to invert it. That reversed default faced npm's
// semantics, which are not stated anywhere in this repo and move with the npm
// version. Measured in node:24-alpine, `npm ci --omit=dev` fires FIVE root
// hooks: preinstall, install, postinstall, prepublish, prepare. Four were
// classified inert, so a `postinstall` running arbitrary code at image-build
// time read as "drift stands".
//
// There is nothing in the repo to derive this from, so the only safe form is
// inversion: name the scripts that demonstrably never run, and let everything
// else -- including hooks npm has not invented yet -- be executable.
const PKG_INERT_SCRIPT_RE = /^(pre|post)?(test|lint|format|dev|watch|probe|coverage|docs)\b/;

function scriptIsInert(name) {
  return PKG_INERT_SCRIPT_RE.test(name);
}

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
      for (const s of new Set([...Object.keys(sa), ...Object.keys(sb)])) {
        if (JSON.stringify(sa[s]) === JSON.stringify(sb[s])) continue;
        if (scriptIsInert(s)) continue;
        hit.push(`scripts.${s}`);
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
// Regex literals are still not tracked as their own state, and the paragraph
// that used to sit here claimed that was safe because "every way that misparse
// can go wrong makes the two stripped texts DIFFER". That was FALSE, and it was
// false on live code. `/^https?:\/\//i` contains escaped delimiters; escapes
// were only honoured in the quoted states, so the scanner saw a bare `//` and
// ate the rest of the line -- 25 bytes each on five URL validators in
// server.js. Both versions were eaten IDENTICALLY, so a real statement change
// in the discarded tail compared equal and classified as comments-only. The
// argument was wrong in exactly the direction that produces a false "drift
// stands".
//
// Two things fix it, and both are kept because they fail independently:
//   1. escapes are honoured in code state (see the `code` branch below), which
//      handles the escaped-delimiter case directly; and
//   2. codeChangeIsCommentsOnly re-parses both texts, so any strip that breaks
//      the grammar -- an unclosed regex from a `/` inside a character class,
//      say -- is caught by a tool that does not share this scanner's beliefs.
// A scanner that runs off the end still inside a comment or string is reported
// unsafe, which forces the same answer.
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
      // Escapes must be honoured HERE, not only in the quoted states below.
      // The original code fell through to the `//` test, so `/^https?:\/\//`
      // presented a literal `//` at its escaped delimiters and the rest of the
      // line was eaten as a comment -- 25 bytes on each of five live URL
      // validators in server.js. Both versions were eaten identically, so a
      // real statement change in the discarded tail compared EQUAL and
      // classified as comments-only: a false "drift stands" for a code change.
      //
      // A backslash in true code position is not valid JS anyway, so consuming
      // it with its successor cannot damage a well-formed file; it only rescues
      // the regex-literal case the scanner deliberately does not track.
      if (c === '\\') { out += c + (d === undefined ? '' : d); i += 2; continue; }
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
  // A line comment is TERMINATED by end-of-input; that is not a lost sync.
  // Reporting it as unsafe was not merely over-strict, it was a second
  // mechanism that could answer a question meant for another guard: a one-line
  // regex fixture with no trailing newline goes red through THIS branch, for a
  // reason no real file can produce, and its author concludes the regex path is
  // covered. Only genuinely unterminated states -- block comments and the three
  // quoted forms -- mean the scan lost sync.
  return { text: out, safe: state === 'code' || state === 'line' };
}

// An independent instrument for the scanner, because a scanner should not be
// the only judge of its own output. If the ORIGINAL parses and the stripped
// form does not, stripping removed something structural -- an unclosed regex
// literal, a swallowed delimiter -- and the comparison downstream is
// meaningless. It only fires when the source itself parses, so ES modules and
// non-parseable fragments simply opt out rather than being reported broken.
function parsesAsScript(src) {
  try { new Function(src); return true; } catch { return false; }
}

// Two versions of a code file differ only in comments when their
// comment-stripped forms are identical once whitespace is normalised.
function codeChangeIsCommentsOnly(before, after) {
  const a = stripComments(before);
  const b = stripComments(after);
  if (!a.safe || !b.safe) return { commentsOnly: false, reason: 'comment scan lost sync (unterminated string or comment)' };
  for (const [src, stripped] of [[before, a.text], [after, b.text]]) {
    if (parsesAsScript(src) && !parsesAsScript(stripped)) {
      return { commentsOnly: false, reason: 'stripping broke the parse -- scanner misread this file' };
    }
  }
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

    // Workflows: classified by what they do, not by where they sit.
    if (p.startsWith(WORKFLOW_PREFIX)) {
      const text = typeof f.after === 'string' ? f.after : null;
      if (text === null) {
        executable.push({ path: p, reason: 'workflow contents unavailable -- cannot prove it does not build or deploy' });
      } else {
        const hits = workflowDeployCapability(text);
        if (hits.length) executable.push({ path: p, reason: `workflow is a build/deploy input: ${hits.join('; ')}` });
        else inert.push({ path: p, reason: 'workflow neither builds an image nor deploys (measured, not assumed)' });
      }
      continue;
    }

    // The manifest pair is classified BEFORE the runtime-image test, and that
    // order is load-bearing. When the parser read `COPY package*.json ./` as a
    // literal filename, package-lock.json came back "not in the image" and went
    // inert at the test above -- never reaching the explicit guard below whose
    // comment demands that anyone re-adding the exclusion delete it first.
    // Nobody deletes anything; the guard was simply unreachable. Classifying
    // these two first makes the guard's reachability independent of the parser.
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

    // Derived from the Dockerfile's final stage, not from a hand list. This
    // subsumes docs/, tests/, CHANGELOG.md and readme.txt without naming them.
    if (!isInRuntimeImage(p, runtime)) {
      inert.push({ path: p, reason: 'not copied into the runtime image by the Dockerfile' });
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
//
// Either column order is accepted -- see parseManifestRow. The generator's
// exclusions need no mirroring here: `node_modules/` is not in the ref at all
// and `data/` is not COPYed by the Dockerfile, so the runtime-image predicate
// already excludes both. That is derived rather than listed, deliberately.

// git ls-tree C-quotes any path containing non-ASCII or special bytes. Merely
// stripping the quotes leaves `\303\251` in the key, so such a path can never
// match a manifest row -- and, worse, can never be REQUIRED to appear by the
// coverage check below. One audio file in this repo has that shape; it was
// reported as an unverified caveat rather than found by the tool, which is the
// wrong way round.
function unquoteGitPath(p) {
  if (!(p.startsWith('"') && p.endsWith('"'))) return p;
  const inner = p.slice(1, -1);
  const bytes = [];
  const esc = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, '"': 34 };
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] !== '\\') { bytes.push(...Buffer.from(inner[i], 'utf8')); continue; }
    const oct = inner.slice(i + 1, i + 4);
    if (/^[0-7]{3}$/.test(oct)) { bytes.push(parseInt(oct, 8)); i += 3; continue; }
    const n = inner[i + 1];
    bytes.push(esc[n] !== undefined ? esc[n] : n.charCodeAt(0));
    i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

// A manifest must declare what it did NOT measure.
//
// The generator excludes two trees, and both exclusions are justified:
// `node_modules` is an `npm ci` product with no ref to compare shas against,
// and `data/` is the bind-mounted live content that is deliberately not from
// the image. But "justified" and "invisible" are different things, and the
// output said `checked 305` without ever saying that 2380 files had been
// skipped -- of which 952 are `.js` and `require.resolve('express')` lands in
// there, so they are live, reachable code. A hand patch inside `node_modules`
// changed the running program and this tool called the artefact a match.
//
// That is the same shape as scoring an empty manifest as a pass: a number that
// means "the instrument did not look" reading as a number that means "nothing
// was wrong". So the exclusion has to be stated in the artefact rather than
// known by the person who wrote the generator. Each declaration carries a count
// and a digest over the excluded tree's own `<sha> <path>` listing, which is
// measured to be stable, sensitive to a single character and sensitive to a
// missing row. Nothing can be compared to a ref, so nothing is claimed -- but a
// later manifest of the same image can be compared to an earlier one, and an
// undeclared exclusion is now indistinguishable from a generator that silently
// dropped a tree, which is what it always was.
const EXCLUSION_RE = /^#excluded\s+(\S+)\s+(\d+)\s+([0-9a-f]{40})$/;

// `#source <object> <construction>` records WHAT WAS HASHED. Without it a
// manifest is a list of paths and shas with no statement of what the shas are
// shas OF, and a reader supplies the missing half from context: working tree,
// git index, the tarball payload, or the running container are all plausible and
// they are not the same claim. "Every row matches the tag" means something
// different for each. The artefact could not distinguish them, so two readers
// could agree on the bytes and disagree on the finding.
//
// Both fields are DERIVED FROM THE GENERATOR, not described in prose. The
// distinction is not pedantic: the exclusion digest at deploy-snfx-5.0.sh:863
// was documented as hashing a sorted listing and in fact hashes file CONTENTS
// (`sha1sum {} +` over found files, then sort, then sha1sum). The description
// and the artefact disagreed, and a #source header that misdescribes its own
// construction is worse than no header -- it converts an unstated assumption
// into a stated falsehood, which is harder to catch because it reads as evidence.
//
// So the two values this parser accepts were settled by MEASUREMENT against the
// live container, not by reading either the code comments or anyone's summary:
//
//   docker exec snfx-online, /app/package.json
//     blob-prefixed  { printf "blob %d\000" size; cat f; } | sha1sum
//                                       -> 303cbb55e83af68a658b576f6d7decbdf33dd64a
//     plain          sha1sum f          -> 74b4e5dc54b06572a34972d4442b0df2f1a6bdaf
//     manifest row   package.json       -> 303cbb55e83af68a658b576f6d7decbdf33dd64a
//     git rev-parse  v5.7.5:package.json-> 303cbb55e83af68a658b576f6d7decbdf33dd64a
//
// Three-way agreement, and the control DISCRIMINATES: the plain construction
// gives a different answer, so this is a test that could have failed. The rows
// are git-blob-equal, which is why compareManifest can compare them to
// `git ls-tree` output with no conversion -- a property the file relied on
// before anything asserted it.
const SOURCE_RE = /^#source\s+(\S+)\s+(\S+)\s*$/;

// The object the generator read. `container-fs` is the only value the shipped
// generator can produce -- it runs `find .` under `docker exec ... cd /app`, so
// it reads the CONTAINER FILESYSTEM, which is the union of image layers and bind
// mounts. That union is exactly why `#mounted` has to exist, and stating the
// object here is what makes that non-obvious fact legible rather than folklore.
//
// The set is closed. An unrecognised value is refused rather than passed through
// as a string nobody validates, for the same reason an unrecognised `#` line is
// untrusted: accepting a directive from a newer generator while not understanding
// it reads as a clean comparison over a population you cannot describe.
const SOURCE_OBJECTS = new Set(['container-fs', 'image', 'worktree', 'index', 'payload']);

// The row construction. `git-blob-sha1` is the shipped one, measured above.
// `raw-sha1` is named because it is the plausible WRONG answer -- it is what
// `sha1sum` alone produces, and a generator rewritten to use it would still emit
// 40-hex rows that parse perfectly and compare to nothing. Naming it means such
// a manifest is REFUSED with a reason rather than scoring 306 rows as DIFFER,
// which is the failure that reads as catastrophic drift when it is a format
// change.
const SOURCE_CONSTRUCTIONS = new Set(['git-blob-sha1', 'raw-sha1']);

function parseSourceRow(line) {
  const m = line.match(SOURCE_RE);
  if (!m) return null;
  const [, object, construction] = m;
  if (!SOURCE_OBJECTS.has(object)) return { object, construction, ok: false };
  if (!SOURCE_CONSTRUCTIONS.has(construction)) return { object, construction, ok: false };
  return { object, construction, ok: true };
}

function parseExclusionRow(line) {
  const m = line.match(EXCLUSION_RE);
  return m ? { tree: m[1], count: Number(m[2]), digest: m[3] } : null;
}

// `printf '' | sha1sum`. The digest the generator emits for a tree that is not
// there, which is the whole reason this constant is worth naming.
const EMPTY_SHA1 = 'da39a3ee5e6b4b0d3255bfef95601890afd80709';

// Does the runtime image install node_modules at all? The floor below is only
// sound while that COPY exists, so read it rather than assume it. Same
// final-stage slice as parseRuntimeTargets, and the same CRLF discipline:
// tested per line after splitting on /\r?\n/, never with `.*` across a `\r`.
function runtimeInstallsNodeModules(dockerfile) {
  const froms = [...dockerfile.matchAll(/^FROM\s+/gm)].map(m => m.index);
  if (froms.length < 2) return false;
  const final = dockerfile.slice(froms[froms.length - 1]);
  return final.split(/\r?\n/).some(
    l => /^COPY\s/.test(l) && /(^|[\s/])node_modules(\s|\/|$)/.test(l));
}

// The minimum number of packages `npm ci --omit=dev` must install, derived from
// the ref's own lockfile. Returns null when it cannot be derived, which is a
// different answer from zero and is reported as such.
//
// The predicate is `not dev and not optional`, and that is a MEASUREMENT, not a
// preference. Against the live 5.5.2 container:
//
//   not dev                   168  -- UNSOUND. Demands five darwin/win32/arm
//                                    builds of msgpackr-extract that npm
//                                    correctly skipped on linux-x64.
//   not dev, not optional     158  -- sound subset. All 158 present, 0 missing.
//   container package dirs    165
//
// So exact set equality is NOT derivable, and it is worth being precise about
// why: the seven extra are optional deps that DID match this platform, and two
// of them -- `luxon/src`, `tslib/modules` -- appear in no lockfile category at
// all, because a vendor shipped a `package.json` marker inside a subdirectory.
// Both facts live outside the repo (which host, what a vendor packs), which is
// Lesson 135's shape: when the deciding fact is not in the ref you cannot
// derive it. A floor can be derived. Equality cannot, so it is not claimed.
//
// Each package occupies a directory containing at least its own package.json,
// so a file count below the package count is impossible. Headroom on the real
// artefact is 2380 - 158.
function lockfileFloor(ref) {
  let dockerfile;
  try { dockerfile = git(['show', `${ref}:Dockerfile`]); } catch { return null; }
  if (!runtimeInstallsNodeModules(dockerfile)) return null;

  let lock;
  try { lock = JSON.parse(git(['show', `${ref}:package-lock.json`])); } catch { return null; }
  if (!lock || typeof lock.packages !== 'object' || lock.packages === null) return null;

  let n = 0;
  for (const [p, meta] of Object.entries(lock.packages)) {
    if (!p.startsWith('node_modules/')) continue;
    if (!meta || meta.dev || meta.optional || meta.devOptional) continue;
    n += 1;
  }
  return n;
}

// Column order is DETECTED, not assumed. `sha1sum`, `shasum` and
// `git hash-object -- *` all emit `<sha>  <path>`; the generator documented
// above emits `<path>\t<sha>`. There is no canonical manifest format, so the
// format is whatever the first person guesses -- and guessing wrong used to
// score every single row as "not in ref", which was reported and then scored as
// a PASS. Whichever token is a 40-hex is the sha. If both are or neither is,
// the row is UNTRUSTED rather than silently dropped: a row we cannot read is
// not a row that agrees with us.
function parseManifestRow(line) {
  const parts = line.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const hex = s => /^[0-9a-f]{40}$/.test(s);
  const first = parts[0];
  const last = parts[parts.length - 1];
  let sha;
  let p;
  if (hex(last) && !hex(first)) { sha = last; p = parts.slice(0, -1).join(' '); }
  else if (hex(first) && !hex(last)) { sha = first; p = parts.slice(1).join(' '); }
  else return null;
  p = unquoteGitPath(p)
    .replace(/^\*/, '')        // sha1sum binary-mode marker
    .replace(/^\/app\//, '')   // container-absolute paths
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
  return p ? { path: p, sha } : null;
}

// A floor for ANY declared tree, not only the one whose collapse happened to be
// imagined first.
//
// The original keyed on `e.tree === 'node_modules'`, which left every other
// declared tree with no floor at all -- and `data` is the one that matters most,
// because it is bind-mounted LIVE SITE CONTENT. A failed mount presents an empty
// directory, the generator emits `#excluded data 0 da39a3ee...`, and that row is
// perfectly COHERENT: zero files really does agree with the empty digest. So the
// coherence check passes it, the floor never looks at it, and an audit of a site
// whose content has vanished exits 0.
//
// Derived per tree rather than declared, for the reason that keeps recurring: a
// name in a condition covers the offender already known. node_modules gets its
// floor from the lockfile; every other tree gets it from the ref, which is the
// only repo-local fact about how full a directory ought to be. A tree the ref
// tracks nothing under gets no floor and is bounded only by coherence.
//
// Measured at main rather than assumed: node_modules 158 (from the lockfile),
// data 3, public/uploads 1. That last one is not the exception it looks like --
// .gitkeep IS tracked and IS extracted by a deploy, so a floor of 1 there is
// correct. An earlier draft of this comment claimed uploads got no floor, which
// was a guess about a number the code was already able to print.
function treeFloor(tree, ref) {
  if (tree === 'node_modules') return lockfileFloor(ref);
  let out;
  try { out = git(['ls-tree', '-r', '--name-only', ref, '--', tree]); } catch { return null; }
  const n = out.split('\n').map(s => s.trim()).filter(Boolean).length;
  return n > 0 ? n : null;
}

// Files that must never appear in the container without appearing in the ref.
// A .js present in the artefact and absent from the tag is the signature of a
// hand patch, which is precisely what this comparison exists to detect -- and
// it used to be counted into `absent` and scored as a pass.
//
// INVERTED to a denylist, because an allowlist of dangerous extensions answers
// the wrong question. `.mjs` was covered and `.cjs` was covered, but `.wasm`,
// `.node`, `.yml`, `.env`, a Dockerfile and any extensionless script were all
// "not on the list" and therefore silently fine. The list enumerated what
// someone had thought of; the artefact contains whatever it contains.
//
// So: everything is a hot-patch signature UNLESS it is inert. The inert set is
// the one that can be justified item by item -- raster images, fonts, audio,
// meshes and sourcemaps do not execute -- and an extension nobody has considered
// now errs toward reporting a file that turns out to be harmless rather than
// staying quiet about one that is not.
//
// `.svg` was on this list and is NOT inert. The inversion above was done
// correctly and then carried a wrong member across, because the justification
// written for it was "images do not execute" and SVG is an image that does. An
// SVG navigated to directly is a document, not a picture: inline <script> inside
// it runs in this origin, `scriptSrc` here is `'self' 'unsafe-inline'` (server.js
// :559), and `nosniff` does not stop it. server.js already says exactly this at
// :732 and forces `Content-Disposition: attachment` for uploaded SVGs -- but only
// for uploads. A non-upload `.svg` under public/ is served `image/svg+xml`
// INLINE at :744, deliberately, because the site's own SVG assets must render.
// So two files in this repo held opposite beliefs about the same file type and
// this one held the wrong one. The blast radius of the fix is nil in the
// direction that matters: `isHotPatchSignature` is only consulted for paths
// ABSENT from the ref, exactly 1 `.svg` is tracked at HEAD, and a tracked file is
// compared by sha and never reaches here.
const INERT_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.mp4', '.webm',
  '.glb', '.gltf', '.onnx',
  '.map', '.txt', '.log', '.md', '.csv', '.pdf',
]);

// `#mounted <path>` declares a bind mount, container-absolute or /app-relative.
// A bind mount is the one thing that is present in the container, absent from
// the ref, and completely legitimate -- so the generator states them rather than
// leaving the comparator to recognise them by name.
//
// This returns null for "not a mount directive" and '' for a malformed one, so
// the caller can tell those apart: an unparseable directive is a generator that
// guessed the format, which is untrusted, not a comment.
function parseMountRow(line) {
  const m = line.match(/^#mounted\s+(\S.*?)\s*$/);
  if (!m) return null;
  const p = m[1].replace(/^\/app(?=\/|$)/, '').replace(/^\.?\/+/, '').replace(/\/+$/, '');
  // `#mounted /app` would declare the entire image exempt from hot-patch
  // detection with one line. Refuse it: a declaration that turns the check off
  // is not a declaration.
  return p;
}

// `#probe <name> <status> <detail...>` records a self-test the GENERATOR ran
// inside the image, on the binary that actually does the work. It exists because
// of a specific near-miss: the symlink walk rests on `-type f` and `-type l`
// being disjoint, that could not be measured on the authoring machine, and the
// obvious workaround -- measure it on any Linux to hand -- would have produced a
// TRUE RESULT ABOUT THE WRONG BINARY. The find(1) in this image is BusyBox, not
// GNU findutils: a different program sharing a name and a standard. The only
// measurement that transfers is the one taken in the image.
//
// So the premise is not documented, and not asserted here. It is re-measured on
// every manifest, and this side refuses the manifest if the answer is not `ok`.
// That also covers the hazard nothing else would notice: `FROM node:...` is a
// moving target, so a base bump can change find's behaviour with no commit in
// this repository to hang a test on.
//
// Returns null for "not a probe directive" and a row with status 'MALFORMED'
// for one that is, but does not parse -- the same distinction the mount parser
// draws, because a generator guessing the format is untrusted, not a comment.
function parseProbeRow(line) {
  if (!/^#probe(\s|$)/.test(line)) return null;
  const m = line.match(/^#probe\s+(\S+)\s+(\S+)(?:\s+(\S.*?))?\s*$/);
  if (!m) return { name: null, status: 'MALFORMED', detail: '' };
  return { name: m[1], status: m[2], detail: m[3] || '' };
}

// `#base <key> <value...>` records the IDENTITY of the toolchain that generated
// the manifest -- the find(1) banner first, because that is the binary the
// symlink walk and the type-disjoint probe both run on.
//
// This is a RECORD, not a pin, and the distinction is why it exists at all. The
// probe re-measures find's BEHAVIOUR every run and this side refuses anything
// but `ok`, so a base bump that breaks disjointness is already loud. But
// disjointness holds in both major find families, so the probe passes across a
// base change and two manifests are then indistinguishable on whether the
// ground moved. Pinning a version in this file would assert a premise nothing
// here can check -- `FROM node:...` moves with no commit in this repository to
// hang a failure on. A recorded fact cannot drift, because nothing is being
// carried forward.
//
// ABSENCE IS NOT A REFUSAL, and this is the one place the rule that governs
// `#excluded` and `#probe` deliberately does not apply. Those two are required
// because their absence makes the measurement unreadable: an undeclared
// exclusion cannot be told from a dropped tree, and a missing probe cannot be
// told from a walk that double-counted. An absent `#base` leaves every row
// exactly as sound as the probe already certified it. Refusing here would be
// applying the shape of the rule past its reason -- and would strand every
// manifest captured before the directive existed for no gain in trust.
//
// A MALFORMED one is still untrusted, on the same argument as every other
// directive: a generator guessing the format is the failure this section exists
// for, and is not a comment.
//
// The VALUE is a byte string capped at 100 bytes by BusyBox `cut -c`, which is
// byte-oriented (measured in the container: 248 bytes / 127 characters in, 100
// bytes out). It can therefore end mid-character, and Node will have replaced
// the partial sequence with U+FFFD by the time it reaches here. That is
// tolerable and is why nothing digests it: the substitution is DETERMINISTIC,
// so two manifests carrying the same bytes still compare equal, which is all
// the oracle asks. It is not tolerable to treat the value as round-trippable
// text -- do not re-encode it, and do not hash it.
function parseBaseRow(line) {
  if (!/^#base(\s|$)/.test(line)) return null;
  const m = line.match(/^#base\s+(\S+)\s+(\S.*?)\s*$/);
  if (!m) return { key: null, value: '', malformed: true };
  return { key: m[1], value: m[2], malformed: false };
}

function isHotPatchSignature(p, mounts = []) {
  const base = path.basename(p);
  // Runtime state, not a patch: paths the artefact is EXPECTED to carry beyond
  // the ref.
  //
  // These were derived from the 29 `absent` rows on the real 5.5.2 image and
  // recorded as three directory names. Measured again against the running 5.7.5
  // container, `docker inspect` reports FOUR bind mounts:
  //
  //   /app/data                                            declared here
  //   /app/public/uploads                                  declared here
  //   /app/kometa/logs                                     declared here
  //   /app/kometa/workit/MovieDefaultCollection-People.yml  NOT declared
  //
  // The fourth is a bind-mounted FILE, and it is why the first real production
  // manifest this comparator ever read reported `hot-patched: 1` with
  // `DIFFER: 0` -- an artefact that matches its own tag exactly, called
  // modified, on the strength of a file the host mounts into it.
  //
  // The list was accurate about what it enumerated and silent about the fourth
  // member, which is the same signature as every other defect this release:
  // `kometa/logs` names a directory where the property is the whole `kometa/`
  // tree. Nothing under `kometa/` is tracked at any release ref -- measured, 0
  // files at v5.7.5 -- so no legitimate ref file can ever live there and
  // widening to the tree cannot mask a real patch.
  //
  // `mounts` is the authoritative answer when the generator supplies it, and it
  // is UNIONED with the list below rather than replacing it: every entry below
  // is itself a verified bind mount, so keeping them cannot introduce a false
  // negative, while dropping them would change how declaration-less manifests
  // read for no gain. A partial declaration then degrades toward today's
  // behaviour instead of flagging 28 files at once.
  for (const m of mounts) {
    if (p === m || p.startsWith(m + '/')) return false;
  }
  if (/^(kometa|public\/uploads|data)\//.test(p)) return false;
  const ext = path.extname(base).toLowerCase();
  return !INERT_EXT.has(ext);
}

function compareManifest(manifestPath, ref, targets = loadRuntimeTargetsForRef(ref)) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
  const rows = [];
  const excluded = [];
  const mounts = [];
  const probes = [];
  const base = [];
  let source = null;
  let untrusted = 0;
  for (const l of lines) {
    // Directives are read before rows, because `#excluded node_modules 2380
    // <40hex>` parses as a perfectly good file row otherwise -- the sha is a
    // 40-hex in the last column, which is exactly what the detector looks for.
    if (l.startsWith('#')) {
      // `#mounted` is tried first and, crucially, an unrecognised `#` line is
      // still untrusted. A comparator that silently ignored directives it did
      // not understand would accept a manifest from a NEWER generator while
      // dropping the half it could not read -- which reads as a clean
      // comparison over a smaller population. Refusing is the safe direction.
      const mt = parseMountRow(l);
      if (mt !== null) {
        if (mt) mounts.push(mt); else untrusted += 1;
        continue;
      }
      const pr = parseProbeRow(l);
      if (pr !== null) {
        if (pr.status === 'MALFORMED') untrusted += 1; else probes.push(pr);
        continue;
      }
      const br = parseBaseRow(l);
      if (br !== null) {
        if (br.malformed) untrusted += 1; else base.push(br);
        continue;
      }
      // `#source` before `#excluded`: both start with `#` and only the regexes
      // tell them apart, so order is documentation rather than logic -- but a
      // malformed #source must not fall through to parseExclusionRow and be
      // counted as a malformed EXCLUSION, which would name the wrong mechanism.
      const s = parseSourceRow(l);
      if (s) {
        if (s.ok) source = s; else untrusted += 1;
        continue;
      }
      const e = parseExclusionRow(l);
      // A malformed directive is not a comment. It is a generator that guessed
      // the format, which is the failure this whole section exists for.
      if (e) excluded.push(e); else untrusted += 1;
      continue;
    }
    const r = parseManifestRow(l);
    if (r) rows.push(r); else untrusted += 1;
  }

  // A path may appear at most once. This is not tidiness -- it is the guard on a
  // premise the generator cannot verify where it is written. The manifest is now
  // produced by TWO walks, `-type f` and `-type l`, which POSIX says are disjoint
  // sets. If that is ever false on some host's find(1), every symlink is emitted
  // twice, `checked` and `identical` both inflate, and the comparison reads as
  // MORE thorough than it was -- a larger population agreeing with itself.
  //
  // That is the silent direction, so it is refused. Two walks that overlap is a
  // generator fault, and a manifest that carries the same path twice cannot be
  // trusted about anything, including the rows that are fine.
  const duplicates = [];
  const firstSeen = new Set();
  for (const r of rows) {
    if (firstSeen.has(r.path)) duplicates.push(r.path);
    else firstSeen.add(r.path);
  }

  const tree = new Map();
  for (const line of git(['ls-tree', '-r', ref]).split('\n')) {
    const m = line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/);
    if (m) tree.set(unquoteGitPath(m[2]), m[1]);
  }

  const differ = [];
  const hotPatched = [];
  let identical = 0;
  let absent = 0;
  for (const r of rows) {
    if (!tree.has(r.path)) {
      absent += 1;
      if (isHotPatchSignature(r.path, mounts)) hotPatched.push(r.path);
      continue;
    }
    if (tree.get(r.path) === r.sha) identical += 1;
    else differ.push(r.path);
  }

  // `differ` is the only counter with authority, and it is the only one a
  // broken generator cannot inflate: a wrong root, a wrong column order, a
  // truncated run and an empty file all route into `absent` or into a smaller
  // `checked`, both of which used to be printed and neither of which reached
  // the exit code. The guarded zero was the one meaning "no disagreement"; the
  // unguarded ones meant "the instrument did not run".
  //
  // The control is derived from the Dockerfile rather than hand-listed: every
  // ref path the runtime-image predicate says is IN the image must appear in
  // the manifest. Measured against the real v5.5.2 artefact this is 277, in
  // agreement with `find(1)` inside the container once the one C-quoted path is
  // unquoted -- the earlier 276 was the same file missing from both counts, so
  // the agreement was two reports of one instrument. Zero false positives, and
  // it rejects all four ways of measuring nothing.
  const seen = new Set(rows.map(r => r.path));
  const unmeasured = [];
  for (const p of tree.keys()) {
    if (isInRuntimeImage(p, targets) && !seen.has(p)) unmeasured.push(p);
  }

  // `unmeasured` is derived from the Dockerfile parse, and so is the set it is
  // measured against -- which makes it CIRCULAR. It answers "did the manifest
  // cover everything the Dockerfile says is in the image", and a Dockerfile that
  // says almost nothing is in the image is satisfied by a manifest that covers
  // almost nothing. Zero is then vacuously true rather than earned.
  //
  // This is not hypothetical and it is not caught by anything upstream. MEASURED
  // against the real v5.7.5 artefact, replacing the final stage with
  //
  //   FROM node:20-alpine
  //   WORKDIR /app
  //   COPY server.js ./
  //   COPY package.json ./
  //
  // yields: every COPY source exists in the ref, so verifyRuntimeTargets has no
  // complaint; the parse is non-empty and contains server.js, so the sentinel in
  // parseRuntimeTargets is satisfied; required collapses 278 -> 2; unmeasured is
  // 0; reasons is empty; trustworthy is TRUE. A manifest certified against a
  // description of a two-file image. Every existing guard passes.
  //
  // The fix is not a threshold. A ratio or a minimum count would be another
  // number written here by the same person who wrote the parser, and it would
  // have to be re-tuned every time the image legitimately shrinks. The fix is to
  // find a SECOND, INDEPENDENT source of truth about what the image contains and
  // check the two against each other.
  //
  // That source is the artefact. A manifest row whose sha equals the ref's blob
  // for that path is POSITIVE EVIDENCE that the file was in the container -- the
  // generator read it out of /app and it hashed to the tracked content. If the
  // predicate simultaneously says that path is NOT in the image, the two sources
  // contradict each other, and coverage computed from the predicate is not a
  // measurement of anything.
  //
  // Note the asymmetry, because it is what makes this sound rather than merely
  // symmetrical: `identical` is evidence of PRESENCE only. A path the predicate
  // includes and the artefact lacks is already `unmeasured`; this is the other
  // direction, which nothing checked. Neither direction is a ratio, and neither
  // needs a tuned constant -- both are exact disagreements between two sources.
  //
  // MEASURED, real v5.7.5 artefact: real Dockerfile -> 0 under-claimed.
  // Collapsed Dockerfile -> 276, naming package-lock.json, config.js,
  // THIRD_PARTY_NOTICES.md, apps/tubeqr/router.js. So it is silent on the true
  // input and loud on the degenerate one, which is the discrimination a floor
  // has to demonstrate before it is worth having.
  const underclaimed = [];
  for (const r of rows) {
    // ONE condition, deliberately, and it is worth saying why there is not a
    // separate `tree.has(r.path)` guard above it. The first version had both.
    // The mutation harness scored the `has` check as an EQUIVALENT MUTANT --
    // deleting it changed no behaviour and no test could tell, because
    // `tree.get()` on a missing path returns undefined and undefined never
    // equals a 40-hex sha. Two lines, one of them decorative, reading as two
    // independent guards. Absent rows and differing rows are both excluded by
    // this single comparison, which is the whole predicate: only a row that
    // EQUALS the ref blob is evidence the file was in the container.
    if (tree.get(r.path) !== r.sha) continue;
    if (!isInRuntimeImage(r.path, targets)) underclaimed.push(r.path);
  }

  // Three independent mechanisms can reject, and they are reported separately
  // rather than collapsed into one boolean. Redundant guards that answer as a
  // single yes/no are how a guard silently stops working while its neighbour
  // covers for it: the suite stays green and nobody learns which one answered.
  // A test asserting `trustworthy === false` proves something was rejected; a
  // test asserting `reasons` proves the mechanism it was written for is the one
  // that fired.
  //
  // The two below check the declarations themselves, which until now were
  // simply believed. This is not a hypothetical attack: the generator shipped
  // in deploy-snfx-5.0.sh has an `else n=0` branch for when /app/node_modules
  // is absent, and its emission -- `#excluded node_modules 0 da39a3ee...` --
  // was accepted as a valid declaration. My own code produces the lie I
  // described to the reviewer as adversarial, and a manifest carrying it reads
  // as a clean comparison.
  //
  // Coherence needs no ref: `count` and `digest` describe the same tree, so
  // `count === 0` and `digest === sha1("")` have to agree. They disagree when a
  // row was hand-edited or assembled from two different runs.
  //
  // The floor does need one, and it is derived from the ref rather than
  // written down here -- both from the lockfile and from the Dockerfile line
  // that puts node_modules in the image at all.
  const floor = lockfileFloor(ref);
  const incoherent = [];
  const belowFloor = [];
  for (const e of excluded) {
    const empty = e.digest === EMPTY_SHA1;
    if ((e.count === 0) !== empty) {
      incoherent.push(`${e.tree}: count ${e.count} disagrees with ${empty ? 'an empty' : 'a non-empty'} digest`);
    }
    const treeFl = treeFloor(e.tree, ref);
    // Carried on the entry so the PASSING path can print it. A bound that only
    // ever surfaces through `belowFloor` -- which is only read inside the
    // not-trustworthy branch -- is a bound the operator sees exactly when it
    // has already failed, which is the state this file exists to distinguish
    // from "the check ran and was satisfied". The comment at the printer said
    // so before the printer did.
    e.floor = treeFl;
    if (treeFl !== null && e.count < treeFl) {
      belowFloor.push(`${e.tree}: ${e.count} files, but ${ref} requires `
        + `${treeFl} ${e.tree === 'node_modules' ? 'packages' : 'tracked files'}`);
    }
  }

  // Adjudicate the generator's in-image self-tests. `type-disjoint` is REQUIRED,
  // not merely honoured when present: a manifest that does not carry it is
  // indistinguishable from one produced by a generator that dropped the probe,
  // which is the identical argument that makes an undeclared exclusion a
  // refusal. There are no stored manifests predating this directive -- measured,
  // no .deploy-manifest directory exists anywhere on the host -- so requiring it
  // strands nothing.
  //
  // A failing probe is the interesting case and it must not read as a lesser
  // problem than a missing one. If `-type f` and `-type l` ever overlap, every
  // symlink is emitted TWICE, `checked` and `identical` both inflate, and the
  // comparison reads as BROADER rather than broken. More agreement out of the
  // same evidence, which is the direction that gets believed.
  const REQUIRED_PROBES = ['type-disjoint'];
  const probeFailures = [];
  for (const p of probes) {
    if (p.status !== 'ok') {
      probeFailures.push(`${p.name}: ${p.status}${p.detail ? ` (${p.detail})` : ''}`);
    }
  }
  for (const name of REQUIRED_PROBES) {
    if (!probes.some(p => p.name === name)) {
      probeFailures.push(`${name}: NOT DECLARED -- the generator did not run it, `
        + 'or ran an older generator that could not');
    }
  }

  const reasons = [];
  if (unmeasured.length) reasons.push('unmeasured');
  if (underclaimed.length) reasons.push('coverage-contradiction');
  if (untrusted) reasons.push('untrusted');
  if (duplicates.length) reasons.push('duplicate-row');
  if (probeFailures.length) reasons.push('probe-failed');
  if (!excluded.length) reasons.push('undeclared-exclusions');
  if (incoherent.length) reasons.push('incoherent-exclusion');
  if (belowFloor.length) reasons.push('below-tree-floor');
  // ONE arm, deliberately. The obvious design was "has #source OR is the known
  // legacy artefact", and it is unfalsifiable on the only real sample that
  // exists: the v5.7.5 manifest is the legacy artefact, so it would be accepted
  // by the legacy arm and the new arm would never be exercised by the input
  // cited as evidence the guard works. A union of two predicates cannot be
  // tested through an input both halves cover -- every such input passes on the
  // strength of the half you were not testing.
  //
  // So there is no legacy arm. Every manifest without a well-formed #source gets
  // this reason, including the real one, whose output CHANGES OBSERVABLY as a
  // result: it goes from `reasons: []` to `reasons: ['source-unstated']`. That
  // change is the evidence the guard runs, and it is visible on the sample in
  // hand rather than on a hypothetical future one.
  //
  // Non-fatal by construction. This does not mean the artefact is wrong; it
  // means the artefact does not say what it is, which is a defect of the RECORD
  // and is fixed by regenerating with the current script. It routes to exit 2
  // (NOT A MEASUREMENT) alongside the other declaration checks, never to exit 1
  // (ARTEFACT DIFFERS) -- calling an unstated source a difference would be the
  // same category error the exit codes exist to prevent.
  if (!source) reasons.push('source-unstated');

  // A declaration nobody checks is not better than no declaration; it is worse,
  // because it reads as evidence. This was caught by my own must-find control
  // rather than by review: a manifest carrying `#source container-fs raw-sha1`
  // in front of the real v5.7.5 rows was ACCEPTED, trustworthy, 278 identical --
  // while every one of those 278 rows had just been proven equal to a git blob
  // sha, which raw sha1sum cannot produce. The header was decorative.
  //
  // The evidence is already computed. `identical` counts rows whose sha equals
  // `git ls-tree`'s blob sha for that path, so any non-zero `identical` is a
  // demonstration that the rows ARE git-blob-sha1, whatever the header claims.
  //
  // Only one direction is checkable and the asymmetry is stated rather than
  // papered over. `identical > 0` disproves `raw-sha1`. The converse does not
  // hold: `identical === 0` is equally consistent with raw-sha1 rows and with a
  // git-blob-sha1 manifest of a completely different ref, so a declared
  // `git-blob-sha1` with no matches is NOT contradicted here -- it is left to
  // the DIFFER and unmeasured counters, which is their job.
  if (source && source.construction === 'raw-sha1' && identical > 0) {
    reasons.push('source-misdeclared');
  }

  return {
    checked: rows.length, identical, differ, absent, unmeasured, untrusted, hotPatched,
    excluded, mounts, source, underclaimed, reasons, floor, incoherent, belowFloor, duplicates,
    probes, probeFailures, base,
    trustworthy: reasons.length === 0,
  };
}

// --- corroborating declared exclusions against the box ----------------------
//
// WHAT `docker diff` CAN AND CANNOT SEE. This is written out because the
// obvious reading of it is wrong in a way that manufactures a vacuous pass.
//
// `docker diff` reports the container's WRITABLE LAYER relative to the image.
// Two consequences follow, and both cut against using it as a presence check:
//
//   1. A file present in the image and never modified DOES NOT APPEAR. Silence
//      is the healthy state, not evidence of absence.
//   2. Bind-mount contents DO NOT APPEAR AT ALL. docker-compose.yml binds
//      ./data -> /app/data and ./public/uploads -> /app/public/uploads, so the
//      two trees we care most about are structurally invisible here.
//
// So `docker diff` ALONE CANNOT ANSWER "is this tree present and non-empty".
// Reading an empty diff as corroboration would be precisely the failure this
// whole exercise is about: a green result that means "didn't look".
//
// Presence is therefore answered by `docker exec <c> find <tree> -type f`,
// which runs inside the namespace and does see through bind mounts. `docker
// diff` contributes the one signal it is actually authoritative for: that
// something was WRITTEN into the tree after the image was built -- a hot patch.
//
// This is a REPORTING instrument, not a gate. CI has no docker daemon for the
// app (.github/workflows/ci.yml), so anything that hard-failed here would fail
// for "the instrument was absent", which must never wear the same colour as
// "the box disagrees".

// Rows are '<verb> <path>' with verb in A/C/D. Anything else is kept in
// `unparsed` rather than dropped: a parser that silently discards what it does
// not understand reports a clean diff for output it could not read.
function parseDockerDiff(text) {
  const entries = [];
  const unparsed = [];
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([ACD])\s+(\/.*)$/.exec(line);
    if (m) entries.push({ verb: m[1], path: m[2] });
    else unparsed.push(line);
  }
  return { entries, unparsed };
}

// Scope the noise to one declared tree. The boundary is the point: `public/models`
// must not swallow `public/models-alternative`, which is a different 128M tree
// with its own exclusion row. Matching the tree itself or anything beneath it,
// and nothing that merely shares its prefix.
function diffEntriesUnder(entries, tree, prefix = '/app') {
  const base = `${prefix.replace(/\/+$/, '')}/${String(tree).replace(/^\.?\/+/, '').replace(/\/+$/, '')}`;
  return (entries || []).filter(e => e.path === base || e.path.startsWith(`${base}/`));
}

// `declared` : rows the manifest asserts are excluded -> { tree, entries }
// `onBox`    : what `docker exec find` actually counted -> { tree, entries, checked }
//
// `checked:false` means the tree could not be inspected. That is reported as
// `unverifiable`, never folded in with agreement. `corroborated` is true only
// if at least one tree was genuinely compared -- otherwise a run where nothing
// could be checked would return an all-clear.
function corroborateExcluded(declared, onBox) {
  const byTree = new Map();
  for (const d of onBox || []) byTree.set(d.tree, d);

  const agree = [];
  const contradictions = [];
  const unverifiable = [];

  for (const d of declared || []) {
    const seen = byTree.get(d.tree);
    if (!seen || seen.checked === false) {
      unverifiable.push({ tree: d.tree, why: seen ? 'inspection failed' : 'not inspected' });
      continue;
    }
    const claimed = Number(d.entries) || 0;
    const actual = Number(seen.entries) || 0;
    // The `data/` hole in comparator form: a CONTENT tree declared empty while
    // the box is carrying it. Declared-empty + populated is the contradiction
    // that must not pass.
    if (claimed === 0 && actual > 0) {
      contradictions.push({ tree: d.tree, claimed, actual, why: 'declared empty, populated on the box' });
    } else if (claimed > 0 && actual === 0) {
      contradictions.push({ tree: d.tree, claimed, actual, why: 'declared populated, absent on the box' });
    } else {
      agree.push({ tree: d.tree, entries: actual });
    }
  }

  return {
    agree,
    contradictions,
    unverifiable,
    checkedCount: agree.length + contradictions.length,
    corroborated: contradictions.length === 0 && (agree.length + contradictions.length) > 0,
  };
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
    console.log(`  unmeasured     : ${r.unmeasured.length}`);
    for (const p of r.unmeasured.slice(0, 10)) console.log(`      ? ${p}`);
    if (r.unmeasured.length > 10) console.log(`      ? ... and ${r.unmeasured.length - 10} more`);
    console.log(`  unreadable rows: ${r.untrusted}`);
    // Printed on every run, pass or fail. "The manifest did not say what it
    // hashed" and "the manifest said container-fs/git-blob-sha1" are different
    // facts and a reader who sees neither cannot tell which run they had.
    console.log(`  source         : ${r.source
      ? `${r.source.object}, rows are ${r.source.construction}`
      : 'UNSTATED -- the manifest does not say what it hashed'}`);
    // Same discipline as the tree floors below: a coverage control that only
    // surfaces when it fires is one nobody can distinguish from a coverage
    // control that was never reached.
    console.log(`  coverage       : ${r.underclaimed.length === 0
      ? `consistent -- ${r.identical} file(s) proven present, all claimed by the Dockerfile`
      : `CONTRADICTED -- ${r.underclaimed.length} file(s) proven present but not claimed`}`);
    for (const p of r.underclaimed.slice(0, 10)) console.log(`      x ${p}`);
    if (r.underclaimed.length > 10) console.log(`      x ... and ${r.underclaimed.length - 10} more`);
    console.log(`  hot-patched    : ${r.hotPatched.length}`);
    for (const p of r.hotPatched) console.log(`      ! ${p}  -- in the container, not in the ref`);
    if (r.excluded.length) {
      console.log(`  NOT measured   : ${r.excluded.length} declared tree(s)`);
      for (const e of r.excluded) {
        // The floor rides on the same line as the tree it bounds, on every run.
        // "no floor" and "floor satisfied" are different facts and printing
        // neither made them the same fact.
        const fl = e.floor === null || e.floor === undefined
          ? 'no floor derivable from the ref'
          : `floor ${e.floor}, ${e.count >= e.floor ? 'met' : 'BREACHED'}`;
        console.log(`      ~ ${e.tree}  ${e.count} files  agg ${e.digest.slice(0, 16)}  -- no ref to compare against; ${fl}`);
      }
      // Print the floor even when it passes. A derived bound that only ever
      // appears on failure is a bound nobody can tell ran, and "the check was
      // skipped" and "the check was satisfied" are the two states this file
      // exists to keep apart.
      console.log(`  lockfile floor : ${r.floor === null ? 'not derivable from this ref' : `${r.floor} packages`}`);
    } else {
      console.log('  NOT measured   : UNDECLARED');
    }
    // Print the probes on a PASSING run, for the same reason the floor is
    // printed when it is met: a self-test that only ever surfaces on failure
    // cannot be distinguished from one that never ran, and those are the two
    // states this file exists to keep apart. The detail is carried through
    // rather than summarised, because `f=1 l=1 both=2` is the evidence and "ok"
    // is only the conclusion.
    if (r.probes.length) {
      for (const p of r.probes) {
        console.log(`  probe          : ${p.name} ${p.status}${p.detail ? `  ${p.detail}` : ''}`);
      }
    } else {
      console.log('  probe          : NONE DECLARED');
    }
    // Printed on PASSING runs for the same reason the probes and the floor are:
    // a fact that only ever surfaces on failure cannot be told apart from one
    // that was never recorded. This one is printed for a second reason as well.
    // It has no ref to be adjudicated against -- nothing can say which BusyBox
    // is CORRECT -- so its oracle is comparison between two runs, and a value
    // that is never displayed is a value nobody can compare. The deploy script
    // does the automated half against the previous manifest; this makes the
    // same fact available to whoever reads a verification by hand.
    if (r.base.length) {
      for (const b of r.base) {
        console.log(`  base           : ${b.key} ${b.value}`);
      }
    } else {
      console.log('  base           : NONE DECLARED  -- rows are still sound; the probe covers that');
    }
    console.log('');
    if (!r.trustworthy) {
      console.log(`VERDICT: NOT A MEASUREMENT -- ${r.reasons.join(', ')}`);
      console.log('         An uncovered path is not agreement; it is an instrument that did not run.');
      if (r.reasons.includes('undeclared-exclusions')) {
        console.log('         A manifest that does not say what it skipped is indistinguishable');
        console.log('         from a generator that silently dropped a tree.');
      }
      for (const m of r.incoherent) console.log(`         ! ${m}`);
      for (const m of r.belowFloor) console.log(`         ! ${m}  -- the tree cannot be that small`);
      for (const p of r.duplicates) {
        console.log(`         ! ${p} appears more than once  -- two walks overlapped, so`);
        console.log('           `checked` and `identical` are both inflated and the comparison');
        console.log('           reads as broader than it was');
      }
      for (const m of r.probeFailures) {
        console.log(`         ! probe ${m}`);
        console.log('           the generator self-tests this premise INSIDE the image, because');
        console.log('           find(1) here is BusyBox and a result from any other host would');
        console.log('           be a true answer about the wrong binary');
      }
      if (r.reasons.includes('coverage-contradiction')) {
        console.log('         The manifest proves these files were in the container -- their');
        console.log('         shas equal the ref blobs -- while the Dockerfile parse says they');
        console.log('         are not in the image. Two sources disagree, so the coverage');
        console.log('         figure derived from one of them is not a measurement.');
      }
      if (r.reasons.includes('source-unstated')) {
        console.log('         No #source directive. A list of shas with no statement of what');
        console.log('         was hashed lets two readers agree on the bytes and disagree on');
        console.log('         the finding. Regenerate with the current deploy script.');
      }
      if (r.reasons.includes('source-misdeclared')) {
        console.log(`         #source declares raw-sha1, but ${r.identical} row(s) equal the ref's`);
        console.log('         git blob shas, which raw sha1sum cannot produce. The header and');
        console.log('         the rows describe different constructions; one of them is wrong.');
      }
      process.exit(2);
    }
    if (r.differ.length || r.hotPatched.length) {
      console.log('VERDICT: ARTEFACT DIFFERS from the ref.');
      process.exit(1);
    }
    // Deliberately not "every file the image contains". The declared exclusions
    // above are files the image contains and this run did not compare.
    console.log('VERDICT: artefact matches -- every measured file is byte-identical to the ref.');
    process.exit(0);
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
  collectDiff,
  stripComments,
  compareManifest,
  parseManifestRow,
  parseExclusionRow,
  parseMountRow,
  parseBaseRow,
  parseSourceRow,
  SOURCE_OBJECTS,
  SOURCE_CONSTRUCTIONS,
  lockfileFloor,
  treeFloor,
  parseDockerDiff,
  diffEntriesUnder,
  corroborateExcluded,
  isHotPatchSignature,
  runtimeInstallsNodeModules,
  EMPTY_SHA1,
  unquoteGitPath,
  codeChangeIsCommentsOnly,
  packageJsonChangeIsVersionOnly,
  packageJsonExecutableKeys,
  parseRuntimeTargets,
  verifyRuntimeTargets,
  loadRuntimeTargetsForRef,
  refTree,
  fsTree,
  loadRuntimeTargets,
  isInRuntimeImage,
  isBuildInput,
  scriptIsInert,
  workflowDeployCapability,
  WORKFLOW_PREFIX,
  parsesAsScript,
  globToRe,
  BUILD_ONLY_PREFIX,
  DEFAULT_PREPARE_ENTRY,
};

if (require.main === module) main(process.argv.slice(2));
