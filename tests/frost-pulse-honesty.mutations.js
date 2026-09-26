'use strict';

// Mutation verification for tests/frost-pulse-honesty.js.
//
// The honesty suite passing proves nothing on its own -- a suite that asserts
// only things that cannot fail is green forever. This file breaks the shipped
// code in the specific ways the panel is meant to forbid, and requires the
// suite to go red for every one of them.
//
// Each mutant is a real dishonesty that a reasonable-looking edit could
// introduce: a zero standing in for an absence, a percentage invented from a
// denominator that was never measured, an idle queue rendered as dead, a dead
// feed rendered as idle, host facts published anonymously, or a decorative
// animation running over data that is not there.
//
// Follows tests/wake-word-secure-context.mutations.js, including its NO-OP
// detector: a mutation whose pattern fails to match would otherwise report as
// a pass, which is the same false-negative this project keeps cataloguing.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const FROST = path.join(ROOT, 'public', 'js', 'frost', 'Frost.js');
const SERVER = path.join(ROOT, 'server.js');
const CSS = path.join(ROOT, 'public', 'ui', 'styles', 'frost-command-center.css');
const TEST = path.join(__dirname, 'frost-pulse-honesty.js');

const originals = {
  [FROST]: fs.readFileSync(FROST, 'utf8'),
  [SERVER]: fs.readFileSync(SERVER, 'utf8'),
  [CSS]: fs.readFileSync(CSS, 'utf8'),
};

function runSuite() {
  try {
    const out = execFileSync(process.execPath, [TEST], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status === undefined ? 'CRASH' : e.status, out: (e.stdout || '') + (e.stderr || '') };
  }
}

// The working tree may be CRLF (git normalises to LF in the repo, but
// core.autocrlf=true expands on checkout). Multi-line patterns written with \n
// would silently match nothing, which the NO-OP detector reports as a SURVIVOR.
const EOL = originals[FROST].includes('\r\n') ? '\r\n' : '\n';
const nl = (s) => s.replace(/\n/g, EOL);

// Apply a mutation ONLY inside the pulse route body.
//
// Written after two mutants survived for reasons that had nothing to do with
// the code under test. `String.prototype.replace` with a string argument
// replaces the FIRST occurrence in the whole file, and the Cache-Control line
// this suite wanted to delete appears nine times in server.js -- so the mutant
// dutifully deleted it from an unrelated route six hundred lines earlier, the
// file changed, the NO-OP detector saw a change, and the pulse route was left
// perfectly intact. "The mutation applied" is not the same claim as "the
// mutation applied where I aimed it", and only the second one makes a survivor
// meaningful.
function inPulseRoute(s, fn) {
  const start = s.indexOf("app.get('/api/frost/pulse'");
  if (start === -1) return s;
  const end = s.indexOf(nl('\n});'), start);
  if (end === -1) return s;
  return s.slice(0, start) + fn(s.slice(start, end + 4)) + s.slice(end + 4);
}

// Replace every occurrence, not just the first. The absence flag is passed at
// more than one call site (the else-branch and the catch), and a mutant that
// flips only one of them can be killed by a test that happens to exercise the
// other -- which reports a pass the suite has not actually earned.
function replaceAll(s, find, sub) {
  return s.split(find).join(sub);
}

const mutants = [
  // --- the client renders an absence as a number ---------------------------
  [FROST, 'render "0" instead of "no data" when the route is unreachable', (s) =>
    s.replace(
      nl("      rows.load.set('no data', true);\n      rows.queue.set('no data', true);\n      rows.agents.set('no data', true);\n      rows.gateway.set('no data', true);"),
      nl("      rows.load.set('0', true);\n      rows.queue.set('0', true);\n      rows.agents.set('0', true);\n      rows.gateway.set('0', true);")
    )],

  [FROST, 'invent a percentage for load (a denominator that was never measured)', (s) =>
    s.replace(
      '`${load.avg1.toFixed(2)} · ${load.avg5.toFixed(2)} · ${load.avg15.toFixed(2)}`',
      '`${Math.round(load.avg1 * 100)}%`'
    )],

  // --- idle and dead become the same picture -------------------------------
  [FROST, 'flag an absent queue as measured, making a dead feed look idle', (s) =>
    replaceAll(s,
      'surfaceEls.renderMarks(surfaceEls.queueMarks, 0, 39, false);',
      'surfaceEls.renderMarks(surfaceEls.queueMarks, 0, 39, true);')],

  [FROST, 'treat a measured zero as an absence, hiding a working idle queue', (s) =>
    s.replace(
      '&& typeof q.depth === \'number\' && isFinite(q.depth)',
      '&& typeof q.depth === \'number\' && isFinite(q.depth) && q.depth > 0'
    )],

  // --- decoration over an absence ------------------------------------------
  [FROST, 'attach and animate the panel even when nothing was measured', (s) =>
    s.replace(nl('      if (measured) {\n        surfaceEls.attachPulse();'), nl('      if (true) {\n        surfaceEls.attachPulse();'))],

  // --- a partial reading presented as a complete one -----------------------
  [FROST, 'accept a load triple missing avg5 and avg15', (s) =>
    s.replace(
      nl("        && typeof load.avg5 === 'number' && isFinite(load.avg5)\n        && typeof load.avg15 === 'number' && isFinite(load.avg15);"),
      ';'
    )],

  [FROST, 'accept a queue payload with no high-water mark', (s) =>
    s.replace(
      nl("        && typeof q.maxDepth === 'number' && isFinite(q.maxDepth);"),
      ';'
    )],

  // --- a label that implies a recency the number does not have -------------
  [FROST, 'relabel the undecaying high-water mark as a bare "peak"', (s) =>
    s.replace('${q.maxDepth} peak since restart', '${q.maxDepth} peak')],

  // --- the route publishes host facts anonymously --------------------------
  [SERVER, 'drop requireAuth, publishing host load average to anyone', (s) =>
    s.replace(
      "app.get('/api/frost/pulse', requireAuth, async (req, res) => {",
      "app.get('/api/frost/pulse', async (req, res) => {"
    )],

  [SERVER, 'ship a core count, handing the client a denominator to divide by', (s) =>
    s.replace(
      '  res.json({ load, queue, agents });',
      '  res.json({ load, queue, agents, cores: os.cpus().length });'
    )],

  [SERVER, 'report os.loadavg() on every platform, including its Windows fake zero', (s) =>
    s.replace("const loadSupported = process.platform === 'linux';", 'const loadSupported = true;')],

  [SERVER, 'allow the vitals reading to be cached and served stale', (s) =>
    inPulseRoute(s, (body) =>
      body.replace(nl("  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');\n"), ''))],

  // --- the instrument costs more than the thing it measures ----------------
  [CSS, 'make the glitch run forever in an always-present panel', (s) =>
    s.replace(
      'animation: frost-cc-pulse-glitch 420ms steps(4, end) 1;',
      'animation: frost-cc-pulse-glitch 420ms steps(4, end) infinite;'
    )],

  [CSS, 'animate a filter per frame inside the glitch keyframes', (s) =>
    s.replace(
      '18%  { transform: translate3d(-0.8%, 0, 0);  opacity: 0.78; }',
      '18%  { transform: translate3d(-0.8%, 0, 0);  opacity: 0.78; filter: blur(2px); }'
    )],

  [CSS, 'stop honouring prefers-reduced-motion for the pulse glitch', (s) =>
    s.replace(
      nl("  .frost-cc-pulse.is-glitching .frost-cc-pulse-marks[data-reading='measured'] {\n    animation: none;\n  }\n"),
      ''
    )],
];

console.log('\nfrost-pulse-honesty.mutations');
console.log('baseline ...');
const base = runSuite();
const bm = base.out.match(/(\d+) checks passed/);
console.log('  exit', base.code, '-', bm ? bm[0] : '(no summary)');
if (base.code !== 0) {
  console.log(base.out);
  console.log('BASELINE RED -- fix the suite before trusting any mutant result');
  process.exit(1);
}

let survivors = 0;
for (const [file, name, fn] of mutants) {
  const orig = originals[file];
  const mutated = fn(orig);
  if (mutated === orig) {
    console.log('  NO-OP (counts as SURVIVOR -- the mutation did not apply):', name);
    survivors++;
    continue;
  }
  writeMutation(file, mutated, { restoreTo: orig });
  const r = runSuite();
  // Retried and read back. A bare writeFileSync here can throw on a transient
  // OneDrive lock and leave the mutant in the working tree.
  restoreFile(file, orig);
  const killed = r.code !== 0;
  const how = r.code === 'CRASH' ? 'CRASHED (weak kill)' : 'exit ' + r.code;
  console.log('  ' + (killed ? 'KILLED  ' : 'SURVIVED') + '  ' + name + '  [' + how + ']');
  if (!killed) survivors++;
}

// Restore is asserted, not assumed. A mutation suite that leaves a mutant in
// the tree would hand the next reader a poisoned working copy.
let restored = true;
for (const file of Object.keys(originals)) {
  if (fs.readFileSync(file, 'utf8') !== originals[file]) {
    restored = false;
    console.log('  NOT RESTORED:', path.relative(ROOT, file));
  }
}
console.log('\nsources restored byte-for-byte:', restored);
console.log(survivors === 0
  ? 'all ' + mutants.length + ' mutants killed'
  : survivors + ' of ' + mutants.length + ' SURVIVED');
process.exit(survivors === 0 && restored ? 0 : 1);
