// A TTS timeout must never start a second synthesis.
//
// WHY THIS SUITE EXISTS
//
// `_fetchWithRetry` defaults to `retryOnTimeout: true`. That default is right
// for most callers and deliberately kept (see the comment at its definition),
// but it is wrong for TTS, and it was wrong INVISIBLY: both TTS call sites
// simply omitted the option and inherited it.
//
// The consequence only became reachable when XTTS synthesis was serialised
// server-side. Serialising means a caller waits for every synthesis queued
// ahead of it, so total time grows. When it crosses the client budget, the
// client aborts -- but the far side never saw the abort and is still
// synthesising. The retry does not replace that work, it ADDS a second
// synthesis of the same text. The user hears the same sentence twice.
//
// That is precisely the defect the serialisation was built to remove, so
// shipping the two together without this is self-defeating.
//
// This suite is written against the SOURCE rather than against behaviour on
// purpose. The defect is an ABSENT option, and absence has no runtime
// signature to assert on until the exact timing that triggers it occurs.
// A missing property cannot be caught by exercising the happy path.

const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;

function ok(cond, name, detail) {
  if (cond) { passed += 1; console.log('  \u2713 ' + name); }
  else { failed += 1; console.log('  \u2717 ' + name + (detail ? '\n      ' + detail : '')); }
}

function eq(actual, expected, name) {
  ok(actual === expected, name, 'expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
}

const SRC = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'),
  'utf8',
);

console.log('tts-retry-safety');

// ---------------------------------------------------------------------------
// Locate every TTS call site by walking from the endpoint reference to the
// options object, rather than by matching a fixed literal. A fixed literal
// would stop matching the moment someone reformatted the call, and the suite
// would pass by finding nothing -- the vacuous-pass failure mode.
// ---------------------------------------------------------------------------
function findTtsCallSites(src) {
  const sites = [];
  const needle = '_fetchWithRetry(this.config.TTS_ENDPOINT';
  let from = 0;
  for (;;) {
    const at = src.indexOf(needle, from);
    if (at === -1) break;
    from = at + needle.length;

    // Walk forward balancing parentheses to find the end of the call.
    let depth = 0;
    let i = src.indexOf('(', at);
    let end = -1;
    for (; i < src.length; i += 1) {
      const ch = src[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end === -1) break;
    const call = src.slice(at, end + 1);
    const line = src.slice(0, at).split('\n').length;
    sites.push({ line, call });
  }
  return sites;
}

const sites = findTtsCallSites(SRC);

// The must-fail control: if the walker finds nothing, every assertion below
// would vacuously pass over an empty list. Two call sites are known to exist.
eq(sites.length, 2, 'both TTS call sites are found (a zero-length match would pass everything vacuously)');

sites.forEach((site) => {
  ok(
    /retryOnTimeout:\s*false/.test(site.call),
    'TTS call site at line ' + site.line + ' sets retryOnTimeout: false',
    'A TTS timeout must abandon the turn, not start a second synthesis of the same text.\n' +
    '      Omitting the option inherits the dangerous default of true.\n' +
    '      Call site was:\n' + site.call.split('\n').map((l) => '        ' + l).join('\n'),
  );

  ok(
    !/timeoutMs:\s*30000/.test(site.call),
    'TTS call site at line ' + site.line + ' no longer uses the old 30 s budget',
    'A 22.75 s gap was measured on production with NO queue. 30 s cannot cover a queued wait.',
  );

  ok(
    /timeoutMs:\s*TTS_TIMEOUT_MS/.test(site.call),
    'TTS call site at line ' + site.line + ' uses the documented TTS_TIMEOUT_MS constant',
    'The value belongs where the reason is written down, not inlined at the call.',
  );
});

// ---------------------------------------------------------------------------
// The constant itself. Two-sided: too small reintroduces the duplicate, too
// large turns a dead server into an unbounded stare.
// ---------------------------------------------------------------------------
const m = SRC.match(/const TTS_TIMEOUT_MS = (\d+);/);
ok(!!m, 'TTS_TIMEOUT_MS is defined');
if (m) {
  const value = Number(m[1]);
  ok(
    value >= 61000,
    'TTS_TIMEOUT_MS covers three worst-observed syntheses queued back to back',
    'Slowest single synthesis measured was 20.4 s; three queued is ~61 s. Got ' + value + ' ms.',
  );
  ok(
    value <= 150000,
    'TTS_TIMEOUT_MS still terminates well inside the chat budget',
    'A wedged socket must not hang playback forever. Got ' + value + ' ms.',
  );
}

// ---------------------------------------------------------------------------
// The default must stay TRUE. This suite fixes the TTS callers, it does not
// change the shared helper -- every other caller keeps the behaviour it was
// written against. Asserting this stops a later "tidy-up" from flipping the
// default and silently changing retry semantics everywhere at once.
// ---------------------------------------------------------------------------
ok(
  /retryOnTimeout\s*=\s*true/.test(SRC),
  '_fetchWithRetry still defaults retryOnTimeout to true for other callers',
  'The fix is per-call-site on purpose. Flipping the default would change every caller at once.',
);

// The chat call site is the precedent this follows; if it ever loses the
// option, the reasoning recorded there stops being load-bearing.
ok(
  /timeoutMs:\s*CHAT_TIMEOUT_MS[^)]*retryOnTimeout:\s*false/.test(SRC),
  'the chat call site still sets retryOnTimeout: false (the precedent being followed)',
);

console.log('  ' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
