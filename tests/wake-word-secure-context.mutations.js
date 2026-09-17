const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const WWD = path.join(__dirname, '..', 'public', 'js', 'frost', 'WakeWordDetector.js');
const TEST = path.join(__dirname, 'wake-word-secure-context.js');
const src0 = fs.readFileSync(WWD, 'utf8');
const orig = src0;

function runSuite() {
  try {
    const out = execFileSync(process.execPath, [TEST], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status === undefined ? 'CRASH' : e.status, out: (e.stdout || '') + (e.stderr || '') };
  }
}

const GUARD = `if (!window.isSecureContext) {`;

// The working tree is CRLF (git normalises to LF in the repo via .gitattributes,
// but core.autocrlf=true expands on checkout). Multi-line patterns written with
// \n silently match nothing, which the no-op detector below reports as a
// SURVIVOR rather than a pass — that is how this was caught.
const EOL = src0.includes('\r\n') ? '\r\n' : '\n';
const nl = s => s.replace(/\n/g, EOL);

const INSECURE_TAIL = nl('      source.connect(this.analyser);\n      return;');

const mutants = [
  ['remove the secure-context guard entirely', s =>
    s.replace(
      new RegExp('if \\(!window\\.isSecureContext\\) \\{[\\s\\S]*?' + EOL.replace('\r', '\\r') + '      return;' + EOL.replace('\r', '\\r') + '    \\}' + EOL.replace('\r', '\\r')),
      '')],
  ['claim running=true on the insecure path (the exact forbidden lie)', s =>
    s.replace(INSECURE_TAIL, nl('      source.connect(this.analyser);\n      this.running = true;\n      return;'))],
  ['drop the early return so the insecure path falls through', s =>
    s.replace(INSECURE_TAIL, nl('      source.connect(this.analyser);'))],
  ['remove the analyser fallback, killing the mic level', s =>
    s.replace(nl('      this.analyser = this.audioContext.createAnalyser();\n      source.connect(this.analyser);\n'), '')],
  ['un-version the worklet URL (the 7-day immutable-cache trap)', s =>
    s.replace("'/js/frost/wake-word-processor.js?v=1'", "'/js/frost/wake-word-processor.js'")],
  ['invert the guard', s => s.replace(GUARD, 'if (window.isSecureContext) {')],
  ['stamp listeningSince on the insecure path', s =>
    s.replace(INSECURE_TAIL, nl('      source.connect(this.analyser);\n      this.listeningSince = Date.now();\n      return;'))],
];

console.log('baseline ...');
const base = runSuite();
const bm = base.out.match(/(\d+) checks, (\d+) failed/);
console.log('  exit', base.code, '-', bm ? bm[0] : '(no summary)');
if (base.code !== 0) { console.log('BASELINE RED — fix first'); process.exit(1); }

let survivors = 0;
for (const [name, fn] of mutants) {
  const mutated = fn(orig);
  if (mutated === orig) {
    console.log('  NO-OP (counts as SURVIVOR — the mutation did not apply):', name);
    survivors++; continue;
  }
  writeMutation(WWD, mutated, { restoreTo: orig });
  const r = runSuite();
  // Retried and read back: a restore write that throws on a transient
  // OneDrive lock would leave this mutant in the working tree.
  restoreFile(WWD, orig);
  const m = r.out.match(/(\d+) checks, (\d+) failed/);
  const killed = r.code !== 0;
  const how = r.code === 'CRASH' ? 'CRASHED (weak kill)' : m ? m[2] + ' failed' : 'exit ' + r.code + ', NO SUMMARY';
  console.log('  ' + (killed ? 'KILLED ' : 'SURVIVED') + '  ' + name + '  [' + how + ']');
  if (!killed) survivors++;
}

// Restore is asserted, not assumed.
const restored = fs.readFileSync(WWD, 'utf8') === orig;
console.log('\nsource restored byte-for-byte:', restored);
console.log(survivors === 0 ? 'all ' + mutants.length + ' mutants killed' : survivors + ' of ' + mutants.length + ' SURVIVED');
process.exit(survivors === 0 && restored ? 0 : 1);
