'use strict';

/**
 * Mutation harness for tests/frost-transcribing-pill.js.
 *
 * A suite that passes proves nothing until it has been shown to FAIL on the
 * defect it was written for. Every check in that file is a "found zero"
 * assertion about an event sequence, and a found-zero is the easiest kind of
 * test to write wrong: a driver that silently produced no events would pass
 * all of them. The suite carries its own inline positive controls for the
 * PREDICATES; this file is the positive control for the FIX.
 *
 * Each mutant below reintroduces one of the three shipped defects into the
 * real source, runs the real suite, and requires a non-zero exit. A mutant
 * that survives means the suite is decorative for that defect and says so.
 *
 * RESTORATION IS PART OF THE MEASUREMENT. The originals are held in memory and
 * written back after every mutant -- never `git checkout`, which in this repo
 * has destroyed uncommitted work -- and the final state is compared
 * BYTE-FOR-BYTE, not by length. A harness that cannot prove it put the tree
 * back is a harness that has corrupted the next suite to run.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const root = path.resolve(__dirname, '..');
const SUITE = path.join(__dirname, 'frost-transcribing-pill.js');

const FILES = {
  vc: path.join(root, 'public', 'js', 'frost', 'VoiceController.js'),
  pl: path.join(root, 'public', 'js', 'frost', 'PreListener.js'),
  frost: path.join(root, 'public', 'js', 'frost', 'Frost.js'),
};

const MUTANTS = [
  {
    name: 'D2: the pre-listener handler writes its two fields separately again '
      + '(the shipped 5.24.7 defect)',
    file: 'vc',
    from: `          this._setStates({
            isListening:
              state === PRE_LISTENER_STATES.IDLE
              || state === PRE_LISTENER_STATES.CAPTURING
              || state === PRE_LISTENER_STATES.TRANSCRIBING,
            preListenerState: state,
          });`,
    to: `          this._setState('isListening',
            state === PRE_LISTENER_STATES.IDLE
            || state === PRE_LISTENER_STATES.CAPTURING
            || state === PRE_LISTENER_STATES.TRANSCRIBING);
          this._setState('preListenerState', state);`,
  },
  {
    name: 'D2: _setStates emits once per field instead of once per transition',
    file: 'vc',
    from: `  _setStates(patch) {
    Object.assign(this, patch);
    this._emitState();
  }`,
    to: `  _setStates(patch) {
    for (const k of Object.keys(patch)) { this[k] = patch[k]; this._emitState(); }
  }`,
  },
  {
    name: 'D2: STRICTLY WORSE -- the field order is swapped rather than batched '
      + '(a plausible "fix" that only moves which snapshot is stale)',
    file: 'vc',
    from: `          this._setStates({
            isListening:
              state === PRE_LISTENER_STATES.IDLE
              || state === PRE_LISTENER_STATES.CAPTURING
              || state === PRE_LISTENER_STATES.TRANSCRIBING,
            preListenerState: state,
          });`,
    to: `          this._setState('preListenerState', state);
          this._setState('isListening',
            state === PRE_LISTENER_STATES.IDLE
            || state === PRE_LISTENER_STATES.CAPTURING
            || state === PRE_LISTENER_STATES.TRANSCRIBING);`,
  },
  {
    name: 'D2: the pending pill is level-triggered again in Frost.js',
    file: 'frost',
    from: `      if (state.preListenerState !== lastPreListenerState) {
        lastPreListenerState = state.preListenerState;
        if (state.preListenerState === 'transcribing') renderHeard({ pending: true });
      }`,
    to: `      if (state.preListenerState === 'transcribing') renderHeard({ pending: true });`,
  },
  {
    name: 'D3: the transcribe fetch loses its deadline (bare fetch, as on main)',
    file: 'pl',
    from: `      const res = await fetchWithDeadline(async (url, options) => {
        const response = await fetch(url, options);
        return { ok: response.ok, status: response.status,
          retryAfter: response.headers?.get('Retry-After'), data: response.ok ? await response.json() : null };
      }, VOICE_CONFIG.WHISPER_ENDPOINT, {`,
    to: `      const res = await (async (url, options) => {
        const response = await fetch(url, options);
        return { ok: response.ok, status: response.status,
          retryAfter: response.headers?.get('Retry-After'), data: response.ok ? await response.json() : null };
      })(VOICE_CONFIG.WHISPER_ENDPOINT, {`,
  },
  {
    name: 'D3: the deadline argument is dropped, so the wrapper bounds nothing '
      + 'meaningful',
    file: 'pl',
    from: `      }, VOICE_CONFIG.PRE_LISTENER_TRANSCRIBE_TIMEOUT_MS);`,
    to: `      });`,
  },
  {
    name: 'D2: the onHeard failure is swallowed again',
    file: 'pl',
    from: `      console.error('[Frost] Pre-listener onHeard handler failed:', err && err.message);`,
    to: `      /* a display must not break the mic */`,
  },
];

function runSuite() {
  try {
    const out = execFileSync(process.execPath, [SUITE], {
      encoding: 'utf8', cwd: root, timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (e) {
    return {
      code: e.status === null || e.status === undefined ? 'KILLED-BY-SIGNAL' : e.status,
      out: (e.stdout || '') + (e.stderr || ''),
    };
  }
}

console.log('\nMutation harness -- the stuck transcribing pill, and the '
  + 'unbounded transcribe fetch\n');

// ---------------------------------------------------------------------------
// Hold the originals, and refuse to run on a tree that is already mixed.
// ---------------------------------------------------------------------------
const originals = {};
for (const [key, file] of Object.entries(FILES)) {
  const src = fs.readFileSync(file, 'utf8');
  const nCrlf = (src.match(/\r\n/g) || []).length;
  const nLf = (src.match(/\n/g) || []).length - nCrlf;
  if (nCrlf > 0 && nLf > 0) {
    console.log(`MIXED LINE ENDINGS in ${file} (${nCrlf} CRLF, ${nLf} LF). Every `
      + 'multi-line anchor below would be silently unmatchable and every mutant '
      + 'would report NO-OP.');
    process.exit(1);
  }
  originals[key] = { src, eol: nCrlf > 0 ? '\r\n' : '\n' };
}

function restoreAll() {
  for (const [key, file] of Object.entries(FILES)) {
    // Verified and retried. "writeFileSync did not throw" is not the same
    // claim as "the original bytes are on disk", and only the second one keeps
    // a mutant out of the working tree.
    restoreFile(file, originals[key].src);
  }
}

// ---------------------------------------------------------------------------
// Baseline, then a planted failure. A clean run means nothing until the runner
// has been shown able to SEE a failure.
// ---------------------------------------------------------------------------
console.log('baseline ...');
const base = runSuite();
if (base.code !== 0) {
  console.log(base.out);
  console.log('\nBASELINE IS NOT GREEN -- nothing below would mean anything.\n');
  process.exit(1);
}
console.log('  exit 0 -- suite green');

console.log('positive control (a deliberately broken source) ...');
writeMutation(FILES.frost, originals.frost.src.replace(
  'renderHeard({ pending: true })', 'renderHeard({ pending: 1 })'),
  { restoreTo: originals.frost.src });
const planted = runSuite();
restoreAll();
if (planted.code === 0) {
  console.log('\nPOSITIVE CONTROL FAILED: a deliberately broken source still '
    + 'produced exit 0, so every KILLED below would be meaningless.\n');
  process.exit(1);
}
console.log(`  exit ${planted.code} -- the runner can see a failure`);

// ---------------------------------------------------------------------------
let survivors = 0;

for (const m of MUTANTS) {
  const { src, eol } = originals[m.file];
  const from = m.from.split('\n').join(eol);
  const to = m.to.split('\n').join(eol);

  // Exactly once. A prose comment quoting the code would otherwise be mutated
  // instead of the code, and the harness would report a real guard as missing
  // a defect it was never actually shown.
  const hits = src.split(from).length - 1;
  console.log('\n  ' + m.name);
  if (hits !== 1) {
    console.log(`    SURVIVOR (NO-OP, anchor matched ${hits} times, not 1)`);
    survivors++;
    continue;
  }

  writeMutation(FILES[m.file], src.replace(from, to), { restoreTo: originals[m.file].src });
  const r = runSuite();
  restoreAll();

  if (r.code === 0) {
    console.log('    SURVIVOR -- the suite did not notice');
    survivors++;
  } else {
    const failedLines = r.out.split(/\r?\n/).filter((l) => l.includes('\u2717'));
    console.log(`    KILLED (exit ${r.code})`
      + (failedLines.length ? ' by ' + failedLines.length + ' check(s):' : ' by a crash'));
    failedLines.slice(0, 4).forEach((l) => console.log('      ' + l.trim()));
  }
}

// ---------------------------------------------------------------------------
// Restoration, verified by content rather than by length.
// ---------------------------------------------------------------------------
let restored = true;
for (const [key, file] of Object.entries(FILES)) {
  if (fs.readFileSync(file, 'utf8') !== originals[key].src) {
    restored = false;
    restoreFile(file, originals[key].src);
  }
}

console.log('\nsource restored byte-for-byte: ' + restored);
console.log(survivors === 0
  ? `all ${MUTANTS.length} mutants killed\n`
  : `${survivors} of ${MUTANTS.length} SURVIVED\n`);
process.exit(survivors === 0 && restored ? 0 : 1);
